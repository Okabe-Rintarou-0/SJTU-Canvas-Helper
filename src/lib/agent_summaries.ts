import type { AgentReference } from "./agent_references";
import { recordingKey } from "./video_library";
import { summaryCourseIds, type VideoSummaryCache } from "./video_summary_cache";

export type FileSummaryReference = Extract<AgentReference, { kind: "file" }>;

export const VIDEO_SUMMARY_REQUEST = "总结所附课堂录像。";

export function conversationSummaryKind(conversation: {
  proofreadKey?: string; fileSummary?: FileSummaryReference; videoSummaryKey?: string; summaryKind?: "videoSummary";
}) {
  if (conversation.proofreadKey) return "subtitleProofread";
  if (conversation.fileSummary) return "fileSummary";
  if (conversation.summaryKind === "videoSummary" || conversation.videoSummaryKey !== undefined) return "videoSummary";
}

export const SUMMARY_KIND_LABELS = { fileSummary: "文件总结", videoSummary: "课堂总结", subtitleProofread: "字幕精校" };

export function summaryTitleWithoutCourse(title: string, courseName?: string) {
  if (!courseName || !title.startsWith(courseName)) return title;
  const prefix = title.slice(courseName.length).match(/^\s*[·–—:：-]+\s*(\S.*)$/);
  return prefix?.[1] || title;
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
