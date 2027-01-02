import type { CanvasAgentChatMessage, CanvasVideo } from "./model";
import { videoCourseKey } from "./video_courses";
import { type VideoSession } from "./video_library";
import { currentDataAccount, defineDataCollection } from "./app_data";
import { validSummarySources, type VideoSummarySource } from "./video_summary_sources";
import { isCourseScope, type AgentReferenceScope } from "./agent_references";
import { isExternalAgentProvider, type ExternalAgentProvider, type NativeWorkspace } from "./external_agents";

export interface VideoPreparedContext { sourceHash: string; text: string }

export interface VideoSummaryCache {
  unread?: boolean;
  pinned?: boolean;
  archived?: boolean;
  key: string;
  namespace: string;
  title: string;
  provider?: ExternalAgentProvider;
  workspaceCourseId?: number;
  nativeSessionId?: string;
  nativeWorkspace?: NativeWorkspace;
  manualTitle?: boolean;
  titleSyncPending?: boolean;
  nativeTitle?: string;
  selectionKey?: string;
  scopes: VideoSession[];
  organization: string;
  messages: CanvasAgentChatMessage[];
  text: string;
  coverage: string;
  sources?: VideoSummarySource[];
  savedAt: string;
  summaryOptions?: { prompt: string; contextTokens: number; outputTokens: number };
  preparedContext?: VideoPreparedContext;
  canvasModelProfile?: string | null;
  initialPrompt?: string;
  transcribeMissing?: boolean;
  generateTopics?: boolean;
  courseId?: number | null;
  courseScope?: AgentReferenceScope | null;
}
// Rebuild contexts with concise chronological OCR evidence, without processing metadata.
const STORAGE_KEY = "video-material-summaries-v7";
export const PPT_CLEANUP_POLICY = "ppt-cleanup-v9";

function isRecording(value: unknown, depth = 0): value is CanvasVideo {
  if (!value || typeof value !== "object") return false;
  const v = value as CanvasVideo;
  return ["canvas", "videoSpace", "legacy"].includes(v.source) && typeof v.videoId === "string"
    && [v.videoName, v.courseBeginTime, v.courseEndTime].every((field) => typeof field === "string") && typeof v.playable === "boolean"
    && (v.alternatives === undefined || (depth < 2 && Array.isArray(v.alternatives) && v.alternatives.every((item) => isRecording(item, depth + 1))));
}

export function isSummaryCache(value: unknown): value is VideoSummaryCache {
    if (!value || typeof value !== "object") return false;
    const item = value as VideoSummaryCache;
    return typeof item.key === "string" && typeof item.namespace === "string" && typeof item.text === "string" && typeof item.title === "string" && typeof item.coverage === "string" && typeof item.savedAt === "string" && ["combined", "sessions"].includes(item.organization)
      && (item.provider === undefined || (typeof item.provider === "string" && isExternalAgentProvider(item.provider)))
      && (item.archived === undefined || typeof item.archived === "boolean")
      && (item.pinned === undefined || typeof item.pinned === "boolean")
      && (item.workspaceCourseId === undefined || (Number.isSafeInteger(item.workspaceCourseId) && item.workspaceCourseId > 0))
      && (item.nativeSessionId === undefined || typeof item.nativeSessionId === "string")
      && (item.selectionKey === undefined || typeof item.selectionKey === "string")
      && (item.summaryOptions === undefined || (typeof item.summaryOptions?.prompt === "string"
        && Number.isInteger(item.summaryOptions.contextTokens) && Number.isInteger(item.summaryOptions.outputTokens)))
      && (item.preparedContext === undefined || (typeof item.preparedContext?.sourceHash === "string" && typeof item.preparedContext?.text === "string"))
      && (item.canvasModelProfile == null || typeof item.canvasModelProfile === "string")
      && (item.initialPrompt === undefined || typeof item.initialPrompt === "string")
      && (item.transcribeMissing === undefined || typeof item.transcribeMissing === "boolean")
      && (item.generateTopics === undefined || typeof item.generateTopics === "boolean")
      && (item.courseScope == null || isCourseScope(item.courseScope))
      && (item.courseId == null || (Number.isSafeInteger(item.courseId) && item.courseId > 0))
      && (item.sources === undefined || validSummarySources(item.sources))
      && Array.isArray(item.messages) && item.messages.every((m) => m && typeof m.content === "string" && typeof m.id === "string" && typeof m.createdAt === "string" && ["user", "assistant"].includes(m.role))
      && Array.isArray(item.scopes) && item.scopes.length > 0 && item.scopes.every((s: VideoSession) => s && typeof s.id === "string" && typeof s.title === "string" && Array.isArray(s.videos) && s.videos.length > 0 && s.videos.every((v) => isRecording(v)));
}

export const videoSummaryHistory = defineDataCollection<VideoSummaryCache>({
  category: "history", name: "video-summaries", version: 1, validate: isSummaryCache,
});

function summaryNamespaceParts(namespace: string): unknown[] | undefined {
  try {
    const match = /^(.*):ppt-(?:animation|cleanup)(?:-v\d+)?=[01]$/.exec(namespace);
    const parts: unknown = match && JSON.parse(match[1]);
    if (Array.isArray(parts)) return parts;
  } catch { /* Unrecognized legacy entries stay in localStorage for recovery. */ }
}

export function summaryAccount(namespace: string): string | undefined {
  const account = summaryNamespaceParts(namespace)?.[0];
  if (typeof account === "string") return account;
}

export function summaryCourseIds(namespace: string) {
  const [, canvasId, teachingClassId] = summaryNamespaceParts(namespace) ?? [];
  return { canvasId: typeof canvasId === "number" ? canvasId : undefined, teachingClassId: typeof teachingClassId === "number" ? teachingClassId : undefined };
}

export function summaryCourseKey(namespace: string): string | undefined {
  const { canvasId, teachingClassId } = summaryCourseIds(namespace);
  return videoCourseKey(canvasId, teachingClassId);
}

const migrations = new Map<string, Promise<void>>();
/** Import only this account, without replacing newer disk records. Remove each
 * legacy entry only after its complete context has been durably acknowledged.
 * Malformed/unknown entries and other accounts remain available for recovery.
 */
export function migrateSummaryHistory(account: string): Promise<void> {
  const existing = migrations.get(account);
  if (existing) return existing;
  const task = (async () => {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    let entries: unknown;
    try { entries = JSON.parse(raw); } catch { throw new Error("旧视频总结数据损坏，原数据已保留"); }
    if (!Array.isArray(entries)) throw new Error("旧视频总结格式无效，原数据已保留");
    const store = videoSummaryHistory.forAccount(account);
    for (const entry of entries) {
      if (!isSummaryCache(entry) || summaryAccount(entry.namespace) !== account) continue;
      await store.set(entry.key, entry, true);
      // Re-read so concurrent imports of a different account never resurrect data.
      const remaining: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
      if (!Array.isArray(remaining)) throw new Error("旧视频总结格式发生变化，原数据已保留");
      const next = remaining.filter((item) => JSON.stringify(item) !== JSON.stringify(entry));
      if (next.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      else localStorage.removeItem(STORAGE_KEY);
    }
  })().finally(() => { migrations.delete(account); });
  migrations.set(account, task);
  return task;
}

export async function readSummaryCache(account?: string): Promise<VideoSummaryCache[]> {
  account ??= await currentDataAccount();
  await migrateSummaryHistory(account);
  return (await videoSummaryHistory.forAccount(account).list()).map((record) => record.value)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
/** Histories are retained until explicitly deleted; no cache quota evicts them. */
export async function writeSummaryCache(entry: VideoSummaryCache, account?: string): Promise<boolean> {
  try {
    account ??= await currentDataAccount();
    const owner = summaryAccount(entry.namespace);
    if (owner && owner !== account) return false;
    await videoSummaryHistory.forAccount(account).set(entry.key, entry);
    return true;
  } catch { return false; }
}
export async function deleteSummaryCache(key: string, account?: string): Promise<boolean> {
  try {
    account ??= await currentDataAccount();
    // Prevent a deleted legacy entry from being reimported later.
    await migrateSummaryHistory(account);
    await videoSummaryHistory.forAccount(account).remove(key);
    return true;
  } catch { return false; }
}
