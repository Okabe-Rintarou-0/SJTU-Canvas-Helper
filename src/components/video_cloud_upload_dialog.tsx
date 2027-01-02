import { SaveToCloudIcon } from "../lib/action_icons";
import { CompositionTrack } from "./video_composition";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Alert, Button, Checkbox, FormControlLabel, Stack, Typography,
} from "@mui/material";
import { lastMaterials, rememberMaterials } from "../lib/video_export_preferences";
import type { DownloadCourse } from "../lib/downloads";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import { useVideoTrackAvailability } from "../lib/use_video_track_availability";
import { videoErrorMessage } from "../lib/video_errors";
import { recordingKey, recordingTrackLabel, type SubtitleEmbedMode, type VideoSession } from "../lib/video_library";
import { recordingRequest } from "../lib/video_library_tasks";
import { videoSyncKeys, type VideoAsset, type VideoSyncRequest, type VideoSyncSettings, type VideoSyncStatus } from "../lib/video_sync";
import { enqueueVideoSyncItems, selectedVideoSyncItems } from "../lib/video_sync_tasks";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";
import VideoProcessingOptions from "./video_dubbing_option";
import { useExportScope } from "../lib/use_export_scope";
import VideoTransferDialog from "./video_export_scope";
import VideoMaterialCard, { TrackCheck, VideoMaterialReadiness } from "./video_material_card";
import { VideoSyncConflictSelect } from "./video_sync_fields";

export default function VideoCloudUploadDialog({ defaults, labels, account, course, scopes: source, syncStatus = {}, close, onQueued }: {
  account: string;
  course: DownloadCourse;
  scopes: VideoSession[];
  defaults?: import("../lib/model").VideoComposition;
  labels?: Map<string, { day: string; section: number }>;
  syncStatus?: VideoSyncStatus;
  close: () => void;
  onQueued: (count: number) => void;
}) {
  const [settings, setSettings] = useState<VideoSyncSettings>();
  const [kinds, setKinds] = useState(() => lastMaterials("cloud"));
  const [excludedTracks, setExcludedTracks] = useState(new Set<number>());
  const [dub, setDub] = useState(false);
  const [subtitleEmbed, setSubtitleEmbed] = useState<SubtitleEmbedMode>("none");
  const [picker, setPicker] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const { id, name, term } = course;
  const { scopes = [], excluded, setExcluded } = useExportScope(source);
  const probe = useVideoTrackAvailability(kinds.video ? scopes : undefined);
  const { availability } = probe;
  const [composition, setComposition] = useState<import("../lib/model").VideoComposition>();
  const ffmpeg = useVideoFfmpeg(kinds.video || !!composition);
  const recordings = [...new Map(scopes.flatMap(({ videos }) => videos.map((video) => [recordingKey(video), video] as const))).values()];
  const localTracks = recordings.flatMap((video) => videoSyncKeys(video).flatMap((key) => syncStatus[key] ?? []))
    .filter(({ target, asset }) => target === "local" && asset.kind === "video")
    .map(({ asset }) => asset.track);
  const tracks = [...new Set([...localTracks, ...Array.from({ length: availability?.count ?? 0 }, (_, index) => index + 1)])]
    .sort((a, b) => a - b);
  const selectedTracks = tracks.filter((track) => !excludedTracks.has(track));
  const offerDubbing = kinds.video && selectedTracks.some((track) => track > 1);
  const changeMaterial = (kind: keyof typeof kinds, checked: boolean) => {
    if (kind === "video" && !checked) setComposition(undefined);
    setKinds(previous => ({ ...previous, [kind]: checked }));
  };

  useEffect(() => {
    let current = true;
    void invoke<VideoSyncSettings>("get_video_sync_settings", { account, course: { id, name, term } })
      .then((value) => { if (current) setSettings(value); })
      .catch((reason) => { if (current) setError(videoErrorMessage(reason)); });
    return () => { current = false; };
  }, [account, id, name, term]);

  const assets: VideoAsset[] = [
    ...(kinds.video ? selectedTracks.map((track): VideoAsset => ({ kind: "video", track })) : []),
    ...(composition ? [{ kind: "composite", track: 0 } as const] : []),
    ...(kinds.ppt ? [{ kind: "ppt", track: 0 } as const] : []),
    ...(kinds.subtitle ? [{ kind: "subtitle", track: 0 } as const] : []),
  ];
  const canSubmit = !!settings && recordings.length > 0 && assets.length > 0 && (!composition || ffmpeg.available === true) && (!kinds.video || (!availability?.loading && (selectedTracks.length > 0 || !!composition)));
  const submit = async () => {
    if (!settings || !canSubmit || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const request: VideoSyncRequest = {
        account, course, settings, target: "cloud", assets, composition,
        recordings: recordings.map((video) => recordingRequest(video, video.courseBeginTime || video.videoName)),
        dubSilentTracks: offerDubbing && ffmpeg.available === true && dub,
        subtitleEmbed: kinds.video && ffmpeg.available === true ? subtitleEmbed : "none",
      };
      const entries = enqueueVideoSyncItems(request, selectedVideoSyncItems(request));
      if (kinds.video || kinds.ppt || kinds.subtitle) rememberMaterials("cloud", kinds);
      onQueued(entries.length);
      close();
    } catch (reason) {
      setError(videoErrorMessage(reason));
      setSubmitting(false);
    }
  };

  return <>
    <VideoTransferDialog target="cloud" source={source} labels={labels} excluded={excluded} setExcluded={setExcluded} disabled={submitting}
      title={recordings.length === 1 ? "小节资料存到交大云盘" : "将 " + scopes.length + " 堂课 · " + recordings.length + " 小节存到交大云盘"}
      directory={settings?.cloudDir ?? (error ? "" : undefined)} changeDirectory={() => setPicker(true)} close={close}
      conflict={settings && <VideoSyncConflictSelect value={settings.conflict} disabled={submitting}
        onChange={(conflict) => setSettings({ ...settings, conflict })} />}
      actions={<Button startIcon={<SaveToCloudIcon size={16} />} variant="contained" disabled={!canSubmit || submitting}
        onClick={() => void submit()}>{submitting ? "正在加入队列…" : "存到云盘"}</Button>}>
        <VideoMaterialCard kind="video" checked={kinds.video} onChange={(checked) => changeMaterial("video", checked)}
          summary={composition ? (selectedTracks.length ? "原机位 + 合成" : "仅合成") : kinds.video && selectedTracks.length ? `已选 ${selectedTracks.length} 个机位` : "按机位保存 MP4"}>
          <TrackCheck {...probe} />
          {availability && !availability.loading && !tracks.length && !availability.failed && <Typography variant="body2">所选录像暂无可用机位。</Typography>}
          <Stack direction="row" flexWrap="wrap" gap={0.5} role="group" aria-label="选择云盘机位">
            {tracks.map((track) => <FormControlLabel key={track} sx={{ m: 0 }} label={recordingTrackLabel(track)}
              control={<Checkbox size="small" checked={!excludedTracks.has(track)} onChange={(_, checked) => setExcludedTracks((previous) => {
                const next = new Set(previous);
                if (checked) next.delete(track); else next.add(track);
                return next;
              })} />} />)}
            <CompositionTrack available={ffmpeg.available} defaults={defaults} value={composition} onChange={setComposition} />
          </Stack>
          <VideoProcessingOptions {...ffmpeg} offerDubbing={offerDubbing} dub={dub} onDub={setDub}
            subtitleEmbed={subtitleEmbed} onSubtitleEmbed={setSubtitleEmbed} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="ppt" checked={kinds.ppt} onChange={(checked) => changeMaterial("ppt", checked)} summary="每小节一个 PDF">
          <VideoMaterialReadiness kind="ppt" recordings={recordings} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="subtitle" checked={kinds.subtitle} onChange={(checked) => changeMaterial("subtitle", checked)} summary="每小节一个 SRT">
          <VideoMaterialReadiness kind="subtitle" recordings={recordings} />
        </VideoMaterialCard>
        {error && <Alert severity="error">{error}</Alert>}
    </VideoTransferDialog>
    {picker && <JBoxDirPickerDialog initialPath={settings?.cloudDir} close={() => setPicker(false)}
      select={(cloudDir) => { setSettings((previous) => previous && { ...previous, cloudDir }); setPicker(false); }} />}
  </>;
}
