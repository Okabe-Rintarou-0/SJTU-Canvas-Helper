import type { CanvasVideo } from "./model";

export const recordingKey = (video: CanvasVideo) => `${video.source}:${video.videoId}`;
export interface VideoSession { id: string; title: string; videos: CanvasVideo[] }

export function groupSessionsByDate<T extends { session: VideoSession }>(items: T[]) {
  const dates = new Map<string, { id: string; title: string; items: T[] }>();
  for (const item of items) {
    const time = recordingTime(item.session.videos[0].courseBeginTime);
    const date = time === undefined ? undefined : new Date(time);
    const id = date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "unknown";
    const group = dates.get(id) ?? { id, title: date ? `${id} 周${"日一二三四五六"[date.getDay()]}` : "日期待确认", items: [] };
    group.items.push(item);
    dates.set(id, group);
  }
  return [...dates.values()].sort((a, b) => a.id === "unknown" ? 1 : b.id === "unknown" ? -1 : b.id.localeCompare(a.id));
}

// Parse service-local time explicitly; WebView's parsing of slash/space dates varies.
export function recordingTime(value: string): number | undefined {
  const m = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s = "0"] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return date.getFullYear() === +y && date.getMonth() === +mo - 1 && date.getDate() === +d
    && +h < 24 && +mi < 60 && +s < 60 ? date.getTime() : undefined;
}

export function groupVideoSessions(videos: CanvasVideo[]): VideoSession[] {
  const ordered = [...videos].sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity)
    - (recordingTime(b.courseBeginTime) ?? Infinity) || recordingKey(a).localeCompare(recordingKey(b)));
  const groups: VideoSession[] = [];
  for (const video of ordered) {
    const group = groups[groups.length - 1];
    const previous = group?.videos[group.videos.length - 1];
    const start = recordingTime(video.courseBeginTime);
    const end = previous && recordingTime(previous.courseEndTime);
    const priorStart = previous && recordingTime(previous.courseBeginTime);
    const sameDay = start !== undefined && priorStart !== undefined
      && new Date(start).toDateString() === new Date(priorStart).toDateString();
    const compatible = previous && (!previous.userName || !video.userName || previous.userName === video.userName)
      && (!previous.classroomName || !video.classroomName || previous.classroomName === video.classroomName);
    // dailyLessonNumber is a daily ordinal, not proof of contiguous scheduled lessons.
    const adjacent = start !== undefined && end !== undefined && priorStart !== undefined
      && end > priorStart && start >= end && start - end <= 25 * 60_000;
    if (group && sameDay && compatible && adjacent) group.videos.push(video);
    else groups.push({ id: recordingKey(video), title: "", videos: [video] });
  }
  for (const group of groups) {
    const first = group.videos[0];
    const last = group.videos[group.videos.length - 1];
    const start = recordingTime(first.courseBeginTime);
    const end = recordingTime(last.courseEndTime);
    const hm = (time: number) => new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    group.title = start === undefined ? first.videoName || "时间待确认"
      : `${new Date(start).toLocaleDateString("zh-CN")} ${hm(start)}${end === undefined ? "" : `–${hm(end)}`}`;
  }
  return groups.sort((a, b) => (recordingTime(b.videos[0].courseBeginTime) ?? -Infinity)
    - (recordingTime(a.videos[0].courseBeginTime) ?? -Infinity));
}

export function toggleRecordings(selected: Set<string>, videos: CanvasVideo[]): Set<string> {
  const next = new Set(selected);
  const remove = videos.every((v) => selected.has(recordingKey(v)));
  videos.forEach((v) => remove ? next.delete(recordingKey(v)) : next.add(recordingKey(v)));
  return next;
}

export function selectedSessionScopes(sessions: VideoSession[], selected: Set<string>): VideoSession[] {
  return sessions.flatMap((session) => {
    const videos = session.videos.filter((video) => selected.has(recordingKey(video)));
    return videos.length ? [{ ...session, videos,
      title: session.title + (videos.length < session.videos.length ? "（部分小节）" : "") }] : [];
  }).reverse();
}

export interface VideoMaterial {
  key: string;
  title: string;
  text: string;
  warnings: string[];
  srt: string;
  subtitleAvailable: boolean;
  summarySubtitleAvailable?: boolean;
  ocrAvailable?: boolean;
  transcriptAvailable?: boolean;
  proofreadAvailable?: boolean;
  subtitleSource?: "canvas" | "canvasAi" | "local" | null;
}

export interface SubtitleProofreadResult {
  material: VideoMaterial;
  track?: VideoSubtitleTrack;
  report: {
    model: string;
    lineCount: number;
    changedLines: number;
    batches: number;
    elapsedMs: number;
    promptTokens: number;
    completionTokens: number;
    cached: boolean;
    glossary?: string[];
    displayCues?: number;
    excludeFromSummary?: { id: number; reason: "chatter" }[];
    topic?: string | null;
  };
}

export interface VideoSubtitleTrack {
  source: "canvas" | "canvasAi" | "local";
  srt: string;
  fullSrt: string;
  chatterCount: number;
  contentStartMs?: number;
  contentEndMs?: number;
  hasLeadingExcluded?: boolean;
  hasTrailingExcluded?: boolean;
}
export interface VideoSubtitleVersions { tracks: VideoSubtitleTrack[]; warnings: string[] }

export function recordingMaterialAvailability(video: CanvasVideo, kind: "ppt" | "subtitle") {
  const sources = [video, ...(video.alternatives ?? [])].filter((candidate) => candidate.source !== "legacy");
  if (!sources.length) return "legacy";
  const key = kind === "ppt" ? "pptAvailable" : "subtitleAvailable";
  if (sources.some((candidate) => candidate[key] === true)) return "ready";
  return sources.every((candidate) => candidate[key] === false) ? "pending" : "unknown";
}

export const videoMaterialMessages = {
  legacy: "旧版课堂视频来源不提供 PPT 或字幕",
  pptPending: "PPT 切片暂未生成，可能仍在处理或没有可用切片",
  subtitlePending: "字幕暂未生成，请稍后刷新录像列表",
};

export function readyRecordingMaterials(video: CanvasVideo): string {
  return [
    recordingMaterialAvailability(video, "ppt") === "ready" && "PPT 已就绪",
    recordingMaterialAvailability(video, "subtitle") === "ready" && "字幕已就绪",
  ].filter(Boolean).join(" · ");
}

// Playable recordings can also supply audio for transcription.
export const canSummarizeRecording = (video: CanvasVideo) => [video, ...(video.alternatives ?? [])]
  .some((candidate) => candidate.playable || (candidate.source !== "legacy" && (
    candidate.pptAvailable === true || candidate.subtitleAvailable === true
    || (candidate.aiAvailable !== false && (candidate.pptAvailable !== false || candidate.subtitleAvailable !== false))
  )));

export type SubtitleEmbedMode = "none" | "soft" | "hard";

export interface VideoExportOptions {
  composition?: import("./model").VideoComposition;
  transcribeMissing?: boolean;
  dubSilentTracks?: boolean;
  subtitleEmbed?: SubtitleEmbedMode;
  video: boolean;
  ppt: boolean;
  subtitle: boolean;
  pptPerSession: boolean;
  tracks: "all" | number[];
}

export interface VideoChapterSegment {
  title: string;
  overview?: string;
  startSec: number;
  endSec: number;
}

export function recordingTrackLabel(number: number): string {
  const role = number === 1 ? "教师" : number === 2 ? "屏幕" : "";
  return role ? `机位 ${number}（${role}）` : `机位 ${number}`;
}

export function parseVideoCitation(href: string | undefined): { key: string; seconds: number } | undefined {
  const match = href?.match(/^#video=([^&]+)&t=(\d+)$/);
  if (!match) return undefined;
  try {
    const key = decodeURIComponent(match[1]);
    const seconds = Number(match[2]);
    return Number.isSafeInteger(seconds) ? { key, seconds } : undefined;
  } catch { return undefined; }
}

export function formatVideoTimestamp(seconds: number): string {
  const milliseconds = Math.round(seconds * 1000);
  const wholeSeconds = Math.floor(milliseconds / 1000);
  const time = [Math.floor(wholeSeconds / 3600), Math.floor(wholeSeconds / 60) % 60, wholeSeconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
  const fraction = milliseconds % 1000;
  return fraction ? `${time}.${String(fraction).padStart(3, "0")}` : time;
}
