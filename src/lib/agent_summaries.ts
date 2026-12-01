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

export function isVideoSummaryPlaceholder(title: string, courseName?: string) {
  const label = summaryTitleWithoutCourse(title.trim(), courseName);
  return !label || /^(?:课堂总结|所选录像|时间待确认|日期待确认)$/.test(label)
    || /^(?:总结\s*)?(?:所选\s*)?[\d０-９零〇一二两三四五六七八九十百]+\s*(?:个\s*)?小节(?:\s*(?:的\s*)?(?:总结|摘要))?$/.test(label);
}

export function videoSummaryFallbackTitle(scopes: VideoSession[]) {
  const videos = scopes.flatMap((scope) => scope.videos);
  const times = videos.flatMap((video) => {
    const start = recordingTime(video.courseBeginTime ?? "");
    return start === undefined ? [] : [{ start, end: Math.max(start, recordingTime(video.courseEndTime ?? "") ?? start) }];
  });
  if (!times.length) {
    const labels = [...scopes.map((scope) => scope.title), ...videos.map((video) => video.videoName)];
    return labels.find((label) => label && !isVideoSummaryPlaceholder(label.replace(/（部分小节）$/, ""))) ?? "课堂总结";
  }
  const start = new Date(Math.min(...times.map((time) => time.start)));
  const end = new Date(Math.max(...times.map((time) => time.end)));
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const day = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
  const first = `${day.format(start)} ${clock.format(start)}`;
  if (start.toDateString() !== end.toDateString()) return `${first}–${day.format(end)} ${clock.format(end)}`;
  return end > start ? `${first}–${clock.format(end)}` : first;
}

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
