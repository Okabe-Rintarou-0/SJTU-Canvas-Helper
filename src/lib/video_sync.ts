import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";
import type { CanvasVideo } from "./model";
import { recordingKey, type SubtitleEmbedMode } from "./video_library";
import type { DownloadCourse } from "./downloads";
import type { recordingRequest } from "./video_library_tasks";

export type VideoSyncTarget = "local" | "cloud";
export type PlaybackSource = VideoSyncTarget | "online";
export type VideoAsset = { kind: "video" | "composite" | "ppt" | "subtitle"; track: number };
export type SyncedAsset = { asset: VideoAsset; target: VideoSyncTarget; path: string; size: number; modifiedAt: string };
export type VideoMediaUrl = Pick<SyncedAsset, "asset" | "target"> & { url: string; needsAudio: boolean };
export type VideoSyncStatus = Record<string, SyncedAsset[]>;
export type VideoSyncSettings = { localDir: string; cloudDir: string; conflict: "rename" | "overwrite" | "ask" };
export type VideoSyncRequest = {
  account: string;
  course: DownloadCourse;
  settings: VideoSyncSettings;
  target: VideoSyncTarget;
  recordings: ReturnType<typeof recordingRequest>[];
  assets: VideoAsset[];
  composition?: import("./model").VideoComposition;
  dubSilentTracks?: boolean;
  subtitleEmbed?: SubtitleEmbedMode;
};
export type VideoSyncPlanItem = { key: string; title: string; asset: VideoAsset; state: "new" | "current" | "unavailable"; reason?: string };
export type VideoSyncPlan = { items: VideoSyncPlanItem[]; cancelled: boolean };
export type VideoSyncProgress = {
  item: number; count: number; title: string; stage: string; processed: number; total: number;
  fraction?: number;
  transfer?: "download" | "teacher" | "screen" | "upload";
};
export type VideoSyncItemResult =
  | { status: "completed"; path: string; notes: string[] }
  | { status: "skipped"; reason: string }
  | { status: "cancelled" };
export type VideoSyncResult = { completed: number; failures: string[]; skipped: string[]; notes?: string[]; cancelled: boolean };

export const playbackSources = ["local", "online", "cloud"] as const;
export const sourceLabels = { local: "本地", online: "在线", cloud: "云盘" };
export const assetLabel = ({ kind, track }: VideoAsset) => kind === "composite" ? "合成机位" : kind === "video" ? "机位 " + track : kind === "ppt" ? "PPT PDF" : "字幕 SRT";

export const videoSyncConflicts = {
  rename: "保留两份", overwrite: "覆盖已有文件", ask: "跳过并报告冲突",
} satisfies Record<VideoSyncSettings["conflict"], string>;
export const videoSyncItemKey = ({ key, asset }: VideoSyncPlanItem) => JSON.stringify([key, asset.kind, asset.track]);

const changes = new EventTarget();
export const notifyVideoSync = () => changes.dispatchEvent(new Event("changed"));
export function subscribeVideoSync(update: () => void) {
  changes.addEventListener("changed", update);
  return () => changes.removeEventListener("changed", update);
}

export function videoSyncKeys(video: CanvasVideo): string[] {
  return [...new Set([video, ...(video.alternatives ?? [])].map(recordingKey))];
}

export function canPlayRecording(video: CanvasVideo, status: VideoSyncStatus = {}) {
  return video.playable || !!video.alternatives?.some((item) => item.playable)
    || !!status[recordingKey(video)]?.some((file) => file.asset.kind === "video" || file.asset.kind === "composite");
}

export function bestPlaybackSource(available: readonly PlaybackSource[], preferred?: PlaybackSource) {
  return preferred && available.includes(preferred) ? preferred : playbackSources.find((source) => available.includes(source));
}

export async function openVideoSyncDestination(target: VideoSyncTarget, path: string, file = false) {
  if (target === "local") {
    await invoke(file ? "reveal_local_path" : "open_local_path", { path });
  } else {
    const url = await invoke<string>("get_jbox_folder_open_url", {
      path: file ? path.slice(0, Math.max(0, path.lastIndexOf("/"))) : path, fallbackToAncestor: true,
    });
    await open(url);
  }
}

export async function openVideoCloudFile(path: string) {
  const url = await invoke<string>("get_jbox_file_open_url", { path });
  await open(url);
}

