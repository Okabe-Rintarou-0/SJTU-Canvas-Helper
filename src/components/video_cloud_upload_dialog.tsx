import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, Stack, Typography,
} from "@mui/material";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import CloudUploadRoundedIcon from "@mui/icons-material/CloudUploadRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import type { DownloadCourse } from "../lib/downloads";
import type { CanvasVideo } from "../lib/model";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import { useVideoTrackAvailability } from "../lib/use_video_track_availability";
import { videoErrorMessage } from "../lib/video_errors";
import { recordingKey, recordingTrackLabel, type SubtitleEmbedMode, type VideoSession } from "../lib/video_library";
import { recordingRequest } from "../lib/video_library_tasks";
import { videoSyncKeys, type VideoAsset, type VideoSyncRequest, type VideoSyncSettings, type VideoSyncStatus } from "../lib/video_sync";
import { enqueueVideoSyncItems, saveVideoSyncSettings, selectedVideoSyncItems } from "../lib/video_sync_tasks";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";
import VideoProcessingOptions from "./video_dubbing_option";
import VideoMaterialCard, { VideoMaterialReadiness } from "./video_material_card";
import { PathSegments, VideoSyncConflictSelect } from "./video_sync_fields";

export default function VideoCloudUploadDialog({ account, course, scopes, syncStatus = {}, close, batchSync, onQueued }: {
  account: string;
  course: DownloadCourse;
  scopes: VideoSession[];
  syncStatus?: VideoSyncStatus;
  close: () => void;
  batchSync: (recordings: CanvasVideo[]) => void;
  onQueued: (count: number) => void;
}) {
  const [settings, setSettings] = useState<VideoSyncSettings>();
  const [kinds, setKinds] = useState({ video: true, ppt: false, subtitle: false });
  const [excludedTracks, setExcludedTracks] = useState(new Set<number>());
  const [dub, setDub] = useState(false);
  const [subtitleEmbed, setSubtitleEmbed] = useState<SubtitleEmbedMode>("none");
  const [picker, setPicker] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const { id, name, term } = course;
  const { availability, retry } = useVideoTrackAvailability(kinds.video ? scopes : undefined);
  const ffmpeg = useVideoFfmpeg(kinds.video);
  const recordings = [...new Map(scopes.flatMap(({ videos }) => videos.map((video) => [recordingKey(video), video] as const))).values()];
  const localTracks = recordings.flatMap((video) => videoSyncKeys(video).flatMap((key) => syncStatus[key] ?? []))
    .filter(({ target, asset }) => target === "local" && asset.kind === "video")
    .map(({ asset }) => asset.track);
  const tracks = [...new Set([...localTracks, ...Array.from({ length: availability?.count ?? 0 }, (_, index) => index + 1)])]
    .sort((a, b) => a - b);
  const selectedTracks = tracks.filter((track) => !excludedTracks.has(track));
  const offerDubbing = kinds.video && selectedTracks.some((track) => track > 1);
  const changeMaterial = (kind: keyof typeof kinds, checked: boolean) => setKinds((previous) => ({ ...previous, [kind]: checked }));

  useEffect(() => {
    let current = true;
    void invoke<VideoSyncSettings>("get_video_sync_settings", { account, course: { id, name, term } })
      .then((value) => { if (current) setSettings(value); })
      .catch((reason) => { if (current) setError(videoErrorMessage(reason)); });
    return () => { current = false; };
  }, [account, id, name, term]);

  const assets: VideoAsset[] = [
    ...(kinds.video ? selectedTracks.map((track): VideoAsset => ({ kind: "video", track })) : []),
    ...(kinds.ppt ? [{ kind: "ppt", track: 0 } as const] : []),
    ...(kinds.subtitle ? [{ kind: "subtitle", track: 0 } as const] : []),
  ];
  const canSubmit = !!settings && recordings.length > 0 && assets.length > 0 && (!kinds.video || selectedTracks.length > 0);
  const submit = async () => {
    if (!settings || !canSubmit || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const request: VideoSyncRequest = {
        account, course, settings, target: "cloud", assets,
        recordings: recordings.map((video) => recordingRequest(video, video.courseBeginTime || video.videoName)),
        dubSilentTracks: offerDubbing && ffmpeg.available === true && dub,
        subtitleEmbed: kinds.video && ffmpeg.available === true ? subtitleEmbed : "none",
      };
      await saveVideoSyncSettings(request);
      const entries = enqueueVideoSyncItems(request, selectedVideoSyncItems(request));
      onQueued(entries.length);
      close();
    } catch (reason) {
      setError(videoErrorMessage(reason));
      setSubmitting(false);
    }
  };

  return <>
    <Dialog open onClose={() => { if (!submitting) close(); }} fullWidth maxWidth="sm"
      slotProps={{ paper: { sx: { maxHeight: "calc(100vh - 32px)" } } }}>
      <DialogTitle sx={{ pb: 0.75 }}>
        {recordings.length === 1 ? "上传小节到交大云盘" : `上传 ${scopes.length} 堂课 · ${recordings.length} 小节到交大云盘`}
      </DialogTitle>
      <DialogContent><Stack spacing={1.25} sx={{ pt: 0.5 }}>
        <Typography variant="body2" color="text.secondary">{scopes.map(({ title }) => title).join("；")}</Typography>
        <Stack direction="row" alignItems="center" gap={1} sx={{ px: 1.25, py: 0.5, border: 1, borderColor: "divider", borderRadius: "8px" }}>
          <FolderOpenRoundedIcon color="action" fontSize="small" />
          <Box sx={{ flex: 1, minWidth: 0 }}><PathSegments target="cloud" path={settings?.cloudDir ?? ""} /></Box>
          <Button size="small" disabled={!settings || submitting} onClick={() => setPicker(true)} sx={{ flexShrink: 0 }}>更改目录</Button>
        </Stack>
        <VideoMaterialCard kind="video" checked={kinds.video} onChange={(checked) => changeMaterial("video", checked)}
          summary={kinds.video && selectedTracks.length ? `已选 ${selectedTracks.length} 个机位` : "按机位保存 MP4"}>
          {!availability && <LinearProgress aria-label="正在读取可用机位" />}
          {!!availability?.failed && <Alert severity="warning" action={<Button onClick={retry}>重试</Button>}>
            {availability.failed} 小节的机位读取失败。{tracks.length ? "可重试，或上传所选机位。" : "可重试，或取消勾选视频以上传其他资料。"}
          </Alert>}
          {availability && !tracks.length && !availability.failed && <Typography variant="body2">所选录像暂无可用机位。</Typography>}
          {tracks.length > 0 && <Stack direction="row" flexWrap="wrap" gap={0.5} role="group" aria-label="选择上传机位">
            {tracks.map((track) => <FormControlLabel key={track} sx={{ m: 0 }} label={recordingTrackLabel(track)}
              control={<Checkbox size="small" checked={!excludedTracks.has(track)} onChange={(_, checked) => setExcludedTracks((previous) => {
                const next = new Set(previous);
                if (checked) next.delete(track); else next.add(track);
                return next;
              })} />} />)}
          </Stack>}
          <VideoProcessingOptions {...ffmpeg} offerDubbing={offerDubbing} dub={dub} onDub={setDub}
            subtitleEmbed={subtitleEmbed} onSubtitleEmbed={setSubtitleEmbed} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="ppt" checked={kinds.ppt} onChange={(checked) => changeMaterial("ppt", checked)} summary="每小节一个 PDF">
          <VideoMaterialReadiness kind="ppt" recordings={recordings} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="subtitle" checked={kinds.subtitle} onChange={(checked) => changeMaterial("subtitle", checked)} summary="每小节一个 SRT">
          <VideoMaterialReadiness kind="subtitle" recordings={recordings} />
        </VideoMaterialCard>
        {settings && <VideoSyncConflictSelect value={settings.conflict} disabled={submitting}
          onChange={(conflict) => setSettings({ ...settings, conflict })} />}
        {error && <Alert severity="error">{error}</Alert>}
      </Stack></DialogContent>
      <DialogActions sx={{ flexWrap: "wrap", gap: 0.5, px: 2.5 }}>
        <Button startIcon={<SyncRoundedIcon />} endIcon={<ArrowForwardRoundedIcon sx={{ fontSize: 15 }} />}
          sx={{ mr: "auto" }} disabled={submitting} onClick={() => { close(); batchSync(recordings); }}>批量同步…</Button>
        <Button disabled={submitting} onClick={close}>取消</Button>
        <Button startIcon={<CloudUploadRoundedIcon />} variant="contained" disabled={!canSubmit || submitting}
          onClick={() => void submit()}>{submitting ? "正在加入队列…" : "上传云盘"}</Button>
      </DialogActions>
    </Dialog>
    {picker && <JBoxDirPickerDialog initialPath={settings?.cloudDir} close={() => setPicker(false)}
      select={(cloudDir) => { setSettings((previous) => previous && { ...previous, cloudDir }); setPicker(false); }} />}
  </>;
}
