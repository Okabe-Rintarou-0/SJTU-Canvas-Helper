import { useEffect, useId, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Alert, Box, Button, ButtonBase, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  IconButton, LinearProgress, Stack, Step, StepButton, StepLabel, Stepper, TextField, Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import CloudUploadRoundedIcon from "@mui/icons-material/CloudUploadRounded";
import ComputerRoundedIcon from "@mui/icons-material/ComputerRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import type { CanvasVideo, VideoInfo } from "../lib/model";
import type { DownloadCourse } from "../lib/downloads";
import { recordingRequest } from "../lib/video_library_tasks";
import { recordingKey, recordingTrackLabel, type SubtitleEmbedMode } from "../lib/video_library";
import { recordingTopic } from "../lib/video_topics";
import { videoErrorMessage } from "../lib/video_errors";
import {
  openVideoSyncDestination, videoSyncItemKey, type VideoAsset, type VideoSyncPlan, type VideoSyncPlanItem, type VideoSyncProgress, type VideoSyncRequest,
  type VideoSyncSettings, type VideoSyncTarget,
} from "../lib/video_sync";
import { PathSegments, VideoSyncConflictSelect } from "./video_sync_fields";
import VideoSyncReview from "./video_sync_review";
import VideoSyncProgressPanel from "./video_sync_progress";
import { enqueueVideoSyncItems, saveVideoSyncSettings, useVideoSyncBatch, type VideoSyncTaskEntry } from "../lib/video_sync_tasks";
import { taskManager } from "../lib/task_manager";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";
import VideoProcessingOptions from "./video_dubbing_option";
import VideoMaterialCard, { VideoMaterialReadiness } from "./video_material_card";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";

interface Props {
  account: string;
  course: DownloadCourse;
  recordings: CanvasVideo[];
  selected: CanvasVideo[];
  activeVideo?: CanvasVideo;
  dates: { id: string; label: string; recordings: CanvasVideo[] }[];
  topics?: Record<string, string>;
  initialTarget?: VideoSyncTarget;
  close: () => void;
  visible: boolean;
}

const defaultTracks = [1, 2];
const targetOptions = [
  { value: "local", Icon: ComputerRoundedIcon, title: "同步到本地目录", description: "按课程归档，可离线播放" },
  { value: "cloud", Icon: CloudUploadRoundedIcon, title: "同步到交大云盘", description: "可云端播放，优先复用本地资料" },
] as const;
const sectionSx = { border: 1, borderColor: "divider", borderRadius: "8px", p: 1.25, minWidth: 0 };
const keysFor = (recordings: CanvasVideo[]) => new Set(recordings.map(recordingKey));
const timeLabel = (value: string) => value?.split(/[ T]/)[1]?.slice(0, 5);

function suggestedExpansion(dates: Props["dates"], keys: Set<string>, initial = false) {
  const counts = dates.map(({ id, recordings }) => ({
    id, total: recordings.length, count: recordings.filter((video) => keys.has(recordingKey(video))).length,
  })).filter(({ count }) => count > 0);
  const expanded = new Set(counts.filter(({ count, total }) => count < total).map(({ id }) => id));
  if (counts[0] && (initial || counts.length <= 2)) expanded.add(counts[0].id);
  return expanded;
}

export default function VideoSyncDialog({ account, course, recordings, selected, activeVideo, dates, topics, initialTarget = "local", close, visible }: Props) {
  const listKeys = keysFor(selected);
  const selectedDates = dates.filter((date) => date.recordings.some((video) => listKeys.has(recordingKey(video))));
  const dateRecordings = selectedDates.flatMap((date) => date.recordings);
  const activeKey = activeVideo && recordingKey(activeVideo);
  const activeDate = activeKey ? dates.find((date) => date.recordings.some((video) => recordingKey(video) === activeKey)) : undefined;
  const [settings, setSettings] = useState<VideoSyncSettings>();
  const [target, setTarget] = useState<VideoSyncTarget>(initialTarget);
  const [selectedKeys, setSelectedKeys] = useState(() => selected.length ? listKeys : keysFor((activeDate ?? dates[0])?.recordings ?? []));
  const [preferredPreset, setPreferredPreset] = useState<string>();
  const [expandedDates, setExpandedDates] = useState(() => suggestedExpansion(dates, selectedKeys, true));
  const dateListId = useId();
  const [kinds, setKinds] = useState({ video: true, ppt: false, subtitle: false });
  const [dubSilentTracks, setDubSilentTracks] = useState(false);
  const [subtitleEmbed, setSubtitleEmbed] = useState<SubtitleEmbedMode>("none");
  const ffmpeg = useVideoFfmpeg(visible && kinds.video);
  const [step, setStep] = useState(0);
  const [editingPath, setEditingPath] = useState(false);
  const radioRefs = useRef<Partial<Record<VideoSyncTarget, HTMLButtonElement | null>>>({});
  const radioId = useId();
  const [tracks, setTracks] = useState([1]);
  const [trackOptions, setTrackOptions] = useState(defaultTracks);
  const [trackCheck, setTrackCheck] = useState<"checking" | "done" | "failed">();
  const lastTrackProbe = useRef<string>();
  const [cloudPicker, setCloudPicker] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const operation = useRef<string>();
  const [cancelled, setCancelled] = useState(false);
  const [plan, setPlan] = useState<VideoSyncPlanItem[]>();
  const [progress, setProgress] = useState<VideoSyncProgress>();
  const [choices, setChoices] = useState(new Set<string>());
  const [entries, setEntries] = useState<VideoSyncTaskEntry[]>([]);
  const batch = useVideoSyncBatch(entries);
  const [error, setError] = useState("");

  const { id, name, term } = course;
  useEffect(() => {
    let current = true;
    void invoke<VideoSyncSettings>("get_video_sync_settings", { account, course: { id, name, term } })
      .then((response) => { if (current) setSettings(response); })
      .catch((reason) => { if (current) setError(videoErrorMessage(reason)); });
    return () => { current = false; };
  }, [account, id, name, term]);

  useEffect(() => () => {
    lastTrackProbe.current = undefined;
    const operationId = operation.current;
    operation.current = undefined;
    if (operationId) void invoke("cancel_video_sync", { operationId }).catch(() => {});
  }, []);

  const reset = () => { setPlan(undefined); setError(""); setCancelled(false); };
  const changeSelection = (keys: Set<string>, preset?: string) => {
    reset();
    setSelectedKeys(keys);
    setPreferredPreset(preset);
    setExpandedDates((previous) => new Set([...previous, ...suggestedExpansion(dates, keys)]));
  };
  const checkRecordings = (videos: CanvasVideo[], checked: boolean) => {
    const next = new Set(selectedKeys);
    videos.forEach((video) => checked ? next.add(recordingKey(video)) : next.delete(recordingKey(video)));
    changeSelection(next);
  };
  const changeMaterial = (kind: keyof typeof kinds, checked: boolean) => {
    reset();
    setKinds((previous) => ({ ...previous, [kind]: checked }));
  };
  const backToConfig = () => { reset(); setStep(0); };
  const changeTarget = (next: VideoSyncTarget) => { reset(); setTarget(next); setEditingPath(false); };
  const setPath = (path: string) => {
    reset();
    setSettings((previous) => previous && { ...previous, [target === "local" ? "localDir" : "cloudDir"]: path });
  };
  const pick = async () => {
    if (target === "cloud") { setCloudPicker(true); return; }
    try {
      const path = await open({ directory: true, defaultPath: settings?.localDir });
      if (typeof path === "string") setPath(path);
    } catch (reason) { setError(videoErrorMessage(reason)); }
  };

  const assets: VideoAsset[] = [
    ...(kinds.video ? trackOptions.filter((track) => tracks.includes(track)).map((track): VideoAsset => ({ kind: "video", track })) : []),
    ...(kinds.ppt ? [{ kind: "ppt", track: 0 } as const] : []),
    ...(kinds.subtitle ? [{ kind: "subtitle", track: 0 } as const] : []),
  ];
  const presets = [
    ...(selected.length ? [{ label: `列表已选（${selected.length}）`, keys: listKeys }] : []),
    ...(dateRecordings.some((video) => !listKeys.has(recordingKey(video))) ? [{ label: "已选对应日期", keys: keysFor(dateRecordings) }] : []),
    ...(activeDate ? [{ label: "当前播放日", keys: keysFor(activeDate.recordings) }] : []),
    ...[1, 3].map((count) => ({ label: `最近 ${count} 次课`, keys: keysFor(dates.slice(0, count).flatMap((date) => date.recordings)) })),
    { label: "当前课程全部", keys: keysFor(recordings) },
    { label: "清空", keys: new Set<string>() },
  ];
  const matchingPresets = presets.filter(({ keys }) => keys.size === selectedKeys.size && [...keys].every((key) => selectedKeys.has(key)));
  const matchingPreset = matchingPresets.find(({ label }) => label === preferredPreset) ?? matchingPresets[0];
  const items = recordings.filter((video) => selectedKeys.has(recordingKey(video)));
  const selectedDayCount = dates.filter((date) => date.recordings.some((video) => selectedKeys.has(recordingKey(video)))).length;
  const probeVideo = items.flatMap((video) => [video, ...(video.alternatives ?? [])]).find((video) => video.playable);
  const probeKey = probeVideo && recordingKey(probeVideo);
  const checkTracks = async () => {
    if (!probeVideo || !probeKey) return;
    lastTrackProbe.current = probeKey;
    setTrackCheck("checking");
    try {
      const info = await invoke<VideoInfo>("get_video_play_info", { source: probeVideo.source, videoId: probeVideo.videoId });
      if (lastTrackProbe.current !== probeKey) return;
      const count = Math.min(100, info.videoPlayResponseVoList.length);
      setTrackOptions((previous) => count <= previous.length ? previous : Array.from({ length: count }, (_, index) => index + 1));
      setTrackCheck("done");
    } catch {
      if (lastTrackProbe.current === probeKey) setTrackCheck("failed");
    }
  };
  const offerDubbing = kinds.video && tracks.some((track) => track > 1);
  const request: VideoSyncRequest | undefined = settings && {
    account, course, settings, target,
    recordings: items.map((video) => recordingRequest(video, video.courseBeginTime || video.videoName)),
    assets, dubSilentTracks: offerDubbing && ffmpeg.available === true && dubSilentTracks,
    subtitleEmbed: kinds.video && ffmpeg.available === true ? subtitleEmbed : "none",
  };
  const preview = async () => {
    if (operation.current || !request) return;
    const operationId = crypto.randomUUID();
    operation.current = operationId;
    setStep(1);
    setError(""); setPlanning(true); setPlan(undefined); setProgress(undefined); setCancelled(false);
    const onProgress = new Channel<VideoSyncProgress>();
    onProgress.onmessage = (update) => { if (operation.current === operationId) setProgress(update); };
    try {
      const response = await invoke<VideoSyncPlan>("plan_video_sync", { request, operationId, onProgress });
      if (operation.current !== operationId) return;
      if (response.cancelled) {
        setCancelled(true);
        setStep(0);
      } else {
        setPlan(response.items);
        setChoices(new Set(response.items.filter(({ state }) => state === "new").map(videoSyncItemKey)));
      }
    } catch (reason) {
      if (operation.current === operationId) setError(videoErrorMessage(reason));
    } finally {
      if (operation.current === operationId) {
        operation.current = undefined;
        setPlanning(false);
      }
    }
  };
  const cancelPlan = () => {
    const operationId = operation.current;
    if (!operationId) return;
    operation.current = undefined;
    setCancelled(true);
    setPlanning(false);
    setProgress(undefined);
    setStep(0);
    void invoke("cancel_video_sync", { operationId }).catch(() => {});
  };
  const newItems = plan?.filter(({ state }) => state === "new") ?? [];
  const chosenItems = newItems.filter((item) => choices.has(videoSyncItemKey(item)));
  const start = async () => {
    if (!request || saving || (newItems.length > 0 && !chosenItems.length)) return;
    setSaving(true);
    setError("");
    try {
      await saveVideoSyncSettings(request);
      setEntries(enqueueVideoSyncItems(request, chosenItems));
      setStep(2);
    } catch (reason) {
      setError(videoErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };
  const cancelTasks = (includeRunning: boolean) => {
    void taskManager.cancelTasks(entries.map(({ id }) => id), includeRunning)
      .catch((reason) => setError(videoErrorMessage(reason)));
  };
  const dismiss = () => { if (!saving) close(); };
  const path = settings?.[target === "local" ? "localDir" : "cloudDir"] ?? "";
  const enabled = !!settings && !!items.length && !!assets.length && (!kinds.video || !!tracks.length) && (target === "cloud" || !!settings.localDir.trim());
  const percentage = progress?.total ? Math.min(100, Math.floor(progress.processed / progress.total * 100)) : undefined;
  return <>
    <Dialog open={visible} onClose={dismiss} maxWidth="md" fullWidth
      slotProps={{ paper: { sx: { m: { xs: 2, sm: 3 }, width: "calc(100% - 32px)", maxHeight: "calc(100vh - 32px)" } } }}>
      <DialogTitle sx={{ px: { xs: 2, sm: 2.5 }, py: 1.25 }}>同步课堂录像与资料</DialogTitle>
      <DialogContent dividers sx={{ px: { xs: 2, sm: 2.5 }, py: 1.25 }}>
        <Stack spacing={1.25}>
          <Stepper activeStep={step} sx={{ "& .MuiStep-root": { px: { xs: 0.25, sm: 0.75 } }, "& .MuiStepLabel-iconContainer": { pr: 0.5 },
            "& .MuiStepLabel-label": { fontSize: { xs: 12, sm: 14 } }, "& .MuiStepIcon-root": { fontSize: 20 }, "& .MuiStepButton-root": { m: 0, p: 0 } }}>
            <Step completed={step > 0}>
              {step === 1 && !planning && !saving ? <StepButton onClick={backToConfig}>配置同步选项</StepButton> : <StepLabel>配置同步选项</StepLabel>}
            </Step>
            <Step><StepLabel>检查差异并确认</StepLabel></Step>
            <Step><StepLabel>执行同步</StepLabel></Step>
          </Stepper>
          {step === 0 && <>
          <Stack role="radiogroup" aria-label="同步目标" direction={{ xs: "column", sm: "row" }} gap={1}>
            {targetOptions.map(({ value, Icon, title, description }) => {
              const selected = target === value;
              return <ButtonBase key={value} role="radio" aria-label={title} aria-describedby={`${radioId}-${value}`}
                aria-checked={selected} tabIndex={selected ? 0 : -1} ref={(element) => { radioRefs.current[value] = element; }}
                onClick={() => changeTarget(value)}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                  event.preventDefault();
                  const next = value === "local" ? "cloud" : "local";
                  changeTarget(next);
                  radioRefs.current[next]?.focus();
                }}
                sx={(theme) => ({ ...sectionSx, py: 0.9, px: 1.25, flex: 1, gap: 1, alignItems: "center", justifyContent: "flex-start",
                  textAlign: "left", borderColor: selected ? "primary.main" : "divider",
                  bgcolor: selected ? alpha(theme.palette.primary.main, 0.08) : "background.paper",
                  "&:hover": { borderColor: "primary.main" },
                  "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
                })}>
                <Icon color={selected ? "primary" : "action"} />
                <Box component="span" sx={{ flex: 1 }}>
                  <Typography component="span" display="block" variant="body2" fontWeight={700}>{title}</Typography>
                  <Typography component="span" id={`${radioId}-${value}`} sx={{ display: { xs: "none", sm: "block" }, "@media (max-height: 740px)": { display: "none" } }} variant="caption" color="text.secondary">{description}</Typography>
                </Box>
                {selected && <CheckCircleRoundedIcon color="primary" fontSize="small" />}
              </ButtonBase>;
            })}
          </Stack>
          <Box sx={{ display: "grid", gap: 1, alignItems: "start", gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "minmax(0, 1fr) minmax(200px, 30%)" } }}>
          <Stack sx={{ ...sectionSx, py: 0.5, bgcolor: "action.hover" }} gap={0.75}>
            <Stack direction="row" gap={1} alignItems="center">
              <FolderOpenRoundedIcon color="action" fontSize="small" />
              <Box sx={{ flex: 1, minWidth: 0 }}><PathSegments target={target} path={path} /></Box>
              <Button size="small" disabled={!settings} sx={{ flexShrink: 0 }} aria-expanded={editingPath}
                onClick={() => setEditingPath((previous) => !previous)}>{editingPath ? "完成编辑" : "更改目录"}</Button>
            </Stack>
            {editingPath && <Stack direction="row" gap={1}>
              <TextField autoFocus size="small" fullWidth label={target === "local" ? "本地目录" : "云盘目录"} value={path} onChange={(event) => setPath(event.target.value)} />
              <Button sx={{ flexShrink: 0 }} onClick={() => void pick()}>{target === "local" ? "浏览本机" : "浏览云盘"}</Button>
            </Stack>}
          </Stack>
          {settings && <VideoSyncConflictSelect value={settings.conflict} onChange={(conflict) => {
            reset(); setSettings({ ...settings, conflict });
          }} />}
          </Box>
          <Box sx={{ display: "grid", gap: 1.25, alignItems: "start",
            gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 1.05fr) minmax(0, 1fr)" } }}>
          <Stack sx={sectionSx} spacing={1}>
            <Typography variant="subtitle2">同步范围</Typography>
            <Stack direction="row" gap={0.5} flexWrap="wrap" role="group" aria-label="快捷范围预设">
              {presets.map((preset) => <Chip key={preset.label} size="small" label={preset.label}
                aria-pressed={matchingPreset === preset} variant={matchingPreset === preset ? "filled" : "outlined"}
                color={matchingPreset === preset ? "primary" : "default"} disabled={!recordings.length}
                onClick={() => changeSelection(preset.keys, preset.label)} />)}
            </Stack>
            <Stack role="group" aria-label="日期与小节" sx={{ maxHeight: { xs: 170, md: 280 }, overflowY: "auto" }}>
              {dates.map(({ id, label, recordings }) => {
                const count = recordings.filter((video) => selectedKeys.has(recordingKey(video))).length;
                const expanded = expandedDates.has(id);
                const sectionId = `${dateListId}-${id}`;
                const partial = count > 0 && count < recordings.length;
                return <Box key={id} sx={{ borderBottom: 1, borderColor: "divider", "&:last-child": { borderBottom: 0 } }}>
                  <Stack direction="row" alignItems="center" gap={0.25} sx={{ pr: 0.75, bgcolor: "action.hover" }}>
                    <IconButton size="small" aria-label={`${expanded ? "收起" : "展开"}日期 ${label}`} aria-expanded={expanded}
                      aria-controls={sectionId} onClick={() => setExpandedDates((previous) => {
                        const next = new Set(previous);
                        if (expanded) next.delete(id); else next.add(id);
                        return next;
                      })}>{expanded ? <ExpandMoreRoundedIcon fontSize="small" /> : <ChevronRightRoundedIcon fontSize="small" />}</IconButton>
                    <FormControlLabel sx={{ m: 0, flex: 1 }} label={<Typography variant="body2" fontWeight={600}>{label}</Typography>}
                      control={<Checkbox size="small" sx={{ p: 0.5 }} checked={recordings.length > 0 && count === recordings.length}
                        indeterminate={partial} slotProps={{ input: { "aria-checked": partial ? "mixed" : undefined } }}
                        onChange={(_, checked) => checkRecordings(recordings, checked)} />} />
                    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>{count} / {recordings.length} 节</Typography>
                  </Stack>
                  <Box id={sectionId} hidden={!expanded} sx={{ pl: 4, pr: 1, py: 0.25 }}>
                    {recordings.map((video, index) => {
                      const key = recordingKey(video);
                      const range = [timeLabel(video.courseBeginTime), timeLabel(video.courseEndTime)].filter(Boolean).join("–");
                      const topic = topics && recordingTopic(video, topics);
                      const title = `第 ${index + 1} 节 · ${range || "时间待确认"}`;
                      return <FormControlLabel key={key} sx={{ m: 0, display: "flex", "& .MuiFormControlLabel-label": { minWidth: 0 } }}
                        label={<Typography variant="body2" noWrap title={topic || undefined}>{title}{topic && ` · ${topic}`}</Typography>}
                        control={<Checkbox size="small" sx={{ p: 0.5 }} checked={selectedKeys.has(key)}
                          onChange={(_, checked) => checkRecordings([video], checked)} />} />;
                    })}
                  </Box>
                </Box>;
              })}
            </Stack>
            <Typography variant="caption" color="text.secondary" aria-live="polite">
              {items.length ? `已选 ${selectedDayCount} 天 · ${items.length} 小节` : recordings.length ? "请选择要同步的日期或小节。" : "当前课程没有录像小节。"}
            </Typography>
          </Stack>
          <Stack spacing={1}>
          <Typography variant="subtitle2">同步资料</Typography>
          <VideoMaterialCard kind="video" checked={kinds.video} onChange={(checked) => changeMaterial("video", checked)}
            summary={kinds.video && tracks.length ? `已选 ${tracks.length} 个机位` : "按机位保存 MP4"}>
          <Box role="group" aria-label="视频机位">
            <Stack direction="row" gap={0.5} flexWrap="wrap">
              {trackOptions.map((track) => <FormControlLabel key={track} label={recordingTrackLabel(track)}
                control={<Checkbox size="small" checked={tracks.includes(track)} onChange={(_, checked) => {
                  reset(); setTracks((previous) => checked ? [...previous, track] : previous.filter((value) => value !== track));
                }} />} />)}
              {probeKey && <Button size="small" disabled={trackCheck === "checking" || (lastTrackProbe.current === probeKey && trackCheck === "done")}
                onClick={() => void checkTracks()}>{trackCheck === "checking" ? "正在检查机位" : "检查更多机位"}</Button>}
            </Stack>
            <Typography variant="caption" color="text.secondary">教师和屏幕为常见机位，缺少所选机位的小节会自动跳过。</Typography>
            {lastTrackProbe.current === probeKey && trackCheck === "failed" && <Typography display="block" variant="caption" color="error">机位检查失败，可重试或继续同步。</Typography>}
            {lastTrackProbe.current === probeKey && trackCheck === "done" && <Typography display="block" variant="caption" color="text.secondary">已检查首个可播放小节。</Typography>}
          </Box>
          <VideoProcessingOptions {...ffmpeg} offerDubbing={offerDubbing} dub={dubSilentTracks} onDub={(checked) => { reset(); setDubSilentTracks(checked); }}
            subtitleEmbed={subtitleEmbed} onSubtitleEmbed={(mode) => { reset(); setSubtitleEmbed(mode); }} />
          </VideoMaterialCard>
          <VideoMaterialCard kind="ppt" checked={kinds.ppt} onChange={(checked) => changeMaterial("ppt", checked)} summary="每小节一个 PDF">
            <VideoMaterialReadiness kind="ppt" recordings={items} />
          </VideoMaterialCard>
          <VideoMaterialCard kind="subtitle" checked={kinds.subtitle} onChange={(checked) => changeMaterial("subtitle", checked)} summary="字幕 SRT">
            <VideoMaterialReadiness kind="subtitle" recordings={items} />
          </VideoMaterialCard>
          </Stack>
          </Box>
          </>}
          {error && <Alert severity="error">{error}</Alert>}
          {cancelled && <Alert severity="info">已取消比对</Alert>}
          {step === 1 && plan && request && <VideoSyncReview request={request} path={path} plan={plan} selected={choices}
            onSelect={(keys, checked) => setChoices((previous) => {
              const next = new Set(previous);
              keys.forEach((key) => checked ? next.add(key) : next.delete(key));
              return next;
            })} />}
          {planning && <Box>
            <Typography variant="caption">{progress ? [progress.stage, `${progress.item}/${progress.count}`, progress.title,
              percentage === undefined ? "" : `${percentage}%`].filter(Boolean).join(" · ") : "正在比对资料"}</Typography>
            <LinearProgress aria-label="比对进度" variant={percentage === undefined ? "indeterminate" : "determinate"} value={percentage} />
          </Box>}
          {step === 2 && <VideoSyncProgressPanel entries={entries} batch={batch} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 2.5 }, py: 1, flexWrap: "wrap", gap: 0.5 }}>
        {step !== 2 && <Button onClick={dismiss} disabled={saving}>关闭</Button>}
        {planning && <Button onClick={cancelPlan}>取消比对</Button>}
        {step === 0 && <Button variant="contained" endIcon={<ArrowForwardRoundedIcon />} onClick={() => void preview()} disabled={!enabled}>预览差异</Button>}
        {step === 1 && !planning && <>
          {newItems.length > 0 && <Typography variant="body2" color="text.secondary" sx={{ mr: "auto" }} aria-live="polite">已选 {chosenItems.length} 项待同步</Typography>}
          <Button onClick={backToConfig} disabled={saving}>返回上一步</Button>
          {plan
            ? <Button variant="contained" disabled={saving || (newItems.length > 0 && !chosenItems.length)} onClick={() => void start()}>
              {saving ? "正在保存…" : newItems.length ? `开始同步（${chosenItems.length}）` : "保存目标设置"}
            </Button>
            : <Button variant="contained" onClick={() => void preview()}>重试比对</Button>}
        </>}
        {step === 2 && (batch.active ? <>
          {batch.queued > 0 && <Button onClick={() => cancelTasks(false)}>取消排队中任务</Button>}
          <Button onClick={() => cancelTasks(true)}>取消同步</Button>
          <Button variant="contained" onClick={dismiss}>后台运行并关闭</Button>
        </> : <>
          <Button startIcon={<FolderOpenRoundedIcon />} onClick={() => {
            void openVideoSyncDestination(target, path).catch((reason) => setError(videoErrorMessage(reason)));
          }}>{target === "local" ? "打开本地目录" : "打开交大云盘"}</Button>
          {batch.failed.length > 0 && <Button onClick={() => batch.failed.forEach((id) => taskManager.retry(id))}>重试失败项</Button>}
          <Button variant="contained" onClick={dismiss}>完成</Button>
        </>)}
      </DialogActions>
    </Dialog>
    {cloudPicker && visible && <JBoxDirPickerDialog initialPath={settings?.cloudDir} close={() => setCloudPicker(false)} select={(path) => { setPath(path); setCloudPicker(false); }} />}
  </>;
}

