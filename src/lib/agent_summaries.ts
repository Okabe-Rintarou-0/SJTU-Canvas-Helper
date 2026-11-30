import type { AgentReference } from "./agent_references";
import { recordingKey, recordingTime, type VideoSession } from "./video_library";
import { summaryCourseIds, type VideoSummaryCache } from "./video_summary_cache";

export type FileSummaryReference = Extract<AgentReference, { kind: "file" }>;

export function conversationSummaryKind(conversation: { fileSummary?: FileSummaryReference; videoSummaryKey?: string }) {
  return conversation.fileSummary ? "fileSummary" : conversation.videoSummaryKey !== undefined ? "videoSummary" : undefined;
}

export const SUMMARY_KIND_LABELS = { fileSummary: "文件总结", videoSummary: "课堂总结" };

export function summaryTitleWithoutCourse(title: string, courseName?: string) {
  if (!courseName || !title.startsWith(courseName)) return title;
  const prefix = title.slice(courseName.length).match(/^\s*[·–—:：-]+\s*(\S.*)$/);
  return prefix?.[1] || title;
}

export function videoSummaryFallbackTitle(scopes: VideoSession[]) {
  const videos = scopes.flatMap((scope) => scope.videos);
  const times = videos.flatMap((video) => {
    const start = recordingTime(video.courseBeginTime);
    return start === undefined ? [] : [{ start, end: recordingTime(video.courseEndTime) ?? start }];
  });
  if (!times.length) return scopes[0]?.title || "课堂总结";
  const start = new Date(Math.min(...times.map((time) => time.start)));
  const end = new Date(Math.max(...times.map((time) => time.end)));
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const day = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
  const first = `${day.format(start)} ${clock.format(start)}`;
  if (start.toDateString() !== end.toDateString()) return `${first} 起 · ${videos.length} 小节`;
  return end > start ? `${first}–${clock.format(end)}` : first;
}

export const fileSummaryOpening = "总结这份文件";

export const fileSummarySuggestions = [
  "提炼需要记住的重点和关键术语",
  "按提交前检查清单整理这份文件中的作业要求",
  "根据这份文件出几道自测题，最后附答案",
];

export const videoSummaryId = (key: string) => `video-summary:${key}`;

export function videoSummaryReferences(namespace: string, scopes: VideoSummaryCache["scopes"]) {
  const { canvasId, teachingClassId } = summaryCourseIds(namespace);
  return new Map(scopes.flatMap((scope) => scope.videos.flatMap((video) => {
    const key = recordingKey(video);
    const source = video.source === "videoSpace" ? "videoSpace" : "canvas";
    const id = source === "videoSpace" ? teachingClassId : canvasId;
    if (!id) return [];
    const reference: Extract<AgentReference, { kind: "video" }> = {
      id: `ui-video-${key}`, kind: "video", scope: { source, id }, recordingKey: key,
      label: video.videoName || video.courseBeginTime || scope.title,
      ...(source === "videoSpace" && canvasId && { canvasCourseId: canvasId }),
    };
    return [[key, reference] as const];
  })));
}
