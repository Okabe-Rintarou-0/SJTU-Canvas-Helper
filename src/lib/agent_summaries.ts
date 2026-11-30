import type { AgentReference } from "./agent_references";
import { recordingKey, recordingTime, type VideoSession } from "./video_library";
import { summaryCourseIds, type VideoSummaryCache } from "./video_summary_cache";
import { videoSummaryOptions } from "./video_summary_config";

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

export const fileSummaryOpening = "总结这份文件";
export const externalFileSummaryPrompt = [
  fileSummaryOpening + "。请用 Canvas MCP 的 read_course_file 读取所附文件，按 next_offset 继续读取。",
  "用中文写出便于学习的 Markdown 总结，解释核心概念和例子。对于作业说明，整理文件明确列出的评分点、提交内容及格式、截止时间和容易遗漏的要求。资料读取不完整时说明范围。",
].join("\n");

export const fileSummarySuggestions = [
  "提炼需要记住的重点和关键术语",
  "按提交前检查清单整理这份文件中的作业要求",
  "根据这份文件出几道自测题，最后附答案",
];

export const videoSummaryId = (key: string) => `video-summary:${key}`;

type VideoSummaryInstructions = Pick<VideoSummaryCache, "organization" | "summaryOptions" | "transcribeMissing">;

export function externalVideoSummaryInstructions(summary: VideoSummaryInstructions) {
  return [
    "请用中文总结所附课堂录像。",
    "对每个所附录像，用 Canvas MCP 读取字幕和课件 OCR，按 next_offset 继续读取。没有字幕时使用工具返回的已有转录。综合讲解和幻灯片，说明缺失资料，避免推测。",
    summary.transcribeMissing
      ? "用户已确认：仅对既无字幕也无已有转录的所选录像，可以将音频送至校内 SJTU AI 转录服务。"
      : "仅使用已有资料；本次未授权发起音频转录。",
    summary.organization === "sessions" ? "按堂课分别组织笔记。" : "将所选内容合并为一份笔记。",
    (summary.summaryOptions ?? videoSummaryOptions()).prompt,
    "关键内容请以 Markdown 链接引用所附录像的 ref_id 和真实毫秒时间戳，例如 [12:30](#ref=ID&timeMs=750000)。无时间的资料可引用录像本身。",
  ].join("\n");
}

export function externalVideoSummaryPrompt(summary: VideoSummaryInstructions & Pick<VideoSummaryCache, "scopes">, content: string) {
  const scope = summary.scopes.map(({ title, videos }) => ({ title, recordings: videos.map(recordingKey) }));
  return [`课堂范围及分组：${JSON.stringify(scope)}`, externalVideoSummaryInstructions(summary), content.trim()].join("\n");
}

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
