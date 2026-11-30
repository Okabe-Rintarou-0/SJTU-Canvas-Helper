import { Channel, invoke } from "@tauri-apps/api/core";
import { AISessionStore, aiMessage, aiPayload } from "./ai_session_store";
import { currentDataAccount, defineDataCollection } from "./app_data";
import type { CanvasAgentActivity, CanvasAgentChatMessage, CanvasAgentPlanStep, CanvasAgentSubagent, CanvasAgentToolCall } from "./model";
import { isAccountTransitioning } from "./account_transition";
import { canvasReferenceCourseId, isCourseScope, referenceAttachmentKey, referencePrompt, referenceWindowKey,
  storedCanvasCourseId, type AgentReference, type AgentReferenceScope } from "./agent_references";
import { EXTERNAL_AGENT_NAMES, isExternalAgentProvider, type ExternalAgentProvider } from "./external_agents";
import { externalFileSummaryPrompt, externalVideoSummaryPrompt, fileSummaryOpening, isVideoSummaryPlaceholder,
  videoSummaryFallbackTitle, videoSummaryId, videoSummaryReferences, type FileSummaryReference } from "./agent_summaries";
import { validConversationUpdate, type AgentArtifacts, type InitialMetadata } from "./agent_presentation";
import { deleteSummaryCache, readSummaryCache, summaryAccount, summaryCourseIds, summaryCourseName, videoSummaryHistory, withSummaryModelIdentity, writeSummaryCache, type VideoPreparedContext, type VideoSummaryCache } from "./video_summary_cache";
import { recordingKey } from "./video_library";
import { clearVideoSummaryMaterials, prepareVideoSummary, restoreVideoSummaryContext, saveSummaryTopics, videoSummaryContext, type VideoSummaryContext, type VideoSummaryRequest } from "./video_summary_task";
import { videoSummaryOptions } from "./video_summary_config";
import { summaryBody } from "./video_topics";

export type AgentProvider = "canvas" | ExternalAgentProvider;
type OptionKind = "model" | "effort";
export type AgentEvent =
  | { type: "ready" }
  | { type: "text" | "status"; text: string }
  | { type: "reasoning"; id: string; text: string }
  | { type: "tool"; tool: CanvasAgentToolCall }
  | { type: "references"; references: AgentReference[] }
  | { type: "subagent"; subagent: CanvasAgentSubagent; replaces?: string | null }
  | { type: "plan"; steps: CanvasAgentPlanStep[] };
type AgentReply = { text: string; references: AgentReference[]; preparedContext?: VideoPreparedContext; artifacts?: AgentArtifacts };
type AgentTurnResult = AgentReply & {
  activities: CanvasAgentActivity[]; stopped: boolean; sessionEnded: boolean;
  stopSource?: CanvasAgentChatMessage["stopSource"];
};
type Choice = { value: string; label: string; group?: { id: string; label: string } };
type AgentOptions = { model: string | null; effort: string | null };
type AgentPreferences = { provider: AgentProvider; options: Partial<Record<ExternalAgentProvider, AgentOptions>>;
  canvasModelProfile?: string | null };

export interface ReplyProgress {
  startedAt: number;
  lastActivityAt: number;
  steps: string[];
}

interface AgentDetails {
  nativeSessionId: string;
  terminalCommand: string;
  models: Choice[];
  efforts: Choice[];
  model: string | null;
  effort: string | null;
  replay: Pick<CanvasAgentChatMessage, "role" | "content">[] | null;
}

export interface AgentConversation {
  id: string;
  title: string;
  provider: AgentProvider;
  updatedAt: string;
  courseId?: number | null;
  nativeSessionId?: string;
  canvasModelProfile?: string | null;
  fileSummary?: FileSummaryReference;
  videoSummaryKey?: string;
  videoSummaryNamespace?: string;
  messages: CanvasAgentChatMessage[];
}

export type SummaryDraft = { kind: "file"; file: FileSummaryReference }
  | { kind: "video"; request: VideoSummaryRequest; account: string };

interface AgentState {
  conversations: AgentConversation[];
  runningIds: string[];
  currentId?: string;
  historyLoading: boolean;
  managingData: boolean;
  historyError?: string;
  preferencesError?: string;
  messages: CanvasAgentChatMessage[];
  input: string;
  draftReferences: AgentReference[];
  draftCourseId?: number | null;
  summaryDraft?: SummaryDraft;
  sidebarPending: AgentReference[];
  loading: boolean;
  provider: AgentProvider;
  canvasModelProfile: string | null;
  canStop: boolean;
  connecting: boolean;
  configuring: boolean;
  details?: AgentDetails;
  connectionError?: string;
  progress?: ReplyProgress;
  videoSummary?: VideoSummaryContext;
}

function externalMessagePrompt(message: CanvasAgentChatMessage, legacyReplay = false) {
  return referencePrompt(message.externalPrompt ?? message.content, message.references, "user", legacyReplay);
}

function mergeReplay(
  local: CanvasAgentChatMessage[],
  replay: NonNullable<AgentDetails["replay"]>,
  provider: AgentProvider,
) {
  const native: typeof replay = [];
  for (const message of replay) {
    const last = native[native.length - 1];
    if (last?.role === "assistant" && message.role === "assistant") {
      last.content += (provider === "codex" ? "\n\n" : "") + message.content;
    } else {
      native.push({ ...message });
    }
  }
  let cursor = 0;
  const messages: CanvasAgentChatMessage[] = [];
  for (let index = 0; index < native.length; index++) {
    const { role, content } = native[index];
    const match = role === "user"
      ? local.findIndex((message, i) => i >= cursor && message.role === role
          && (message.content === content || externalMessagePrompt(message) === content
            || externalMessagePrompt(message, true) === content))
      : -1;
    if (match < 0) {
      messages.push(aiMessage(role, content));
      continue;
    }
    messages.push(...local.slice(cursor, match + 1));
    const previous = local[match + 1]?.role === "assistant" ? local[match + 1] : undefined;
    const answer = native[index + 1]?.role === "assistant" ? native[++index] : undefined;
    if (previous && (!answer || previous.content === answer.content || previous.error || previous.stopped)) {
      messages.push(previous);
    } else if (answer) {
      messages.push(previous ? { ...previous, content: answer.content } : aiMessage("assistant", answer.content));
    }
    cursor = match + (previous ? 2 : 1);
  }
  messages.push(...local.slice(cursor));
  return messages;
}

const retiredAgentProviders = ["codex-acp", "antigravity", "pi"] as const;
type RetiredAgentProvider = typeof retiredAgentProviders[number];
type StoredCanvasConversation = AgentConversation & { courseScope?: AgentReferenceScope | null };
type StoredConversation = StoredCanvasConversation | { provider: RetiredAgentProvider };
type StoredAgentPreferences = {
  provider: AgentProvider | RetiredAgentProvider;
  options: AgentPreferences["options"] & Partial<Record<RetiredAgentProvider, unknown>>;
  canvasModelProfile?: string | null;
};

function isRetiredAgentProvider(provider: unknown): provider is RetiredAgentProvider {
  return retiredAgentProviders.some((id) => id === provider);
}

function isConversation(value: unknown): value is StoredConversation {
  if (!value || typeof value !== "object") return false;
  // Read retired entries without depending on a provider payload the app no longer uses.
  if (isRetiredAgentProvider((value as StoredConversation).provider)) return true;
  const item = value as StoredCanvasConversation;
  return typeof item.id === "string" && typeof item.title === "string"
    && typeof item.updatedAt === "string" && typeof item.provider === "string"
    && (item.provider === "canvas" || isExternalAgentProvider(item.provider))
    && (item.nativeSessionId === undefined || typeof item.nativeSessionId === "string")
    && (item.canvasModelProfile == null || typeof item.canvasModelProfile === "string")
    && (item.fileSummary === undefined || (item.fileSummary?.kind === "file"
      && Number.isSafeInteger(item.fileSummary.fileId) && item.fileSummary.fileId > 0
      && typeof item.fileSummary.id === "string" && typeof item.fileSummary.label === "string"))
    && item.videoSummaryKey === undefined
    && (item.courseScope == null || isCourseScope(item.courseScope))
    && (item.courseId == null || validCourseId(item.courseId))
    && Array.isArray(item.messages) && item.messages.every((message) => message
      && ["user", "assistant"].includes(message.role) && typeof message.id === "string"
      && typeof message.content === "string" && typeof message.createdAt === "string"
      && (message.references === undefined || Array.isArray(message.references))
      && (message.activities === undefined || Array.isArray(message.activities)));
}

function validCourseId(id: number) {
  return Number.isSafeInteger(id) && id > 0;
}

function singleCanvasCourse(references: readonly AgentReference[]) {
  const ids = new Set(references.map(canvasReferenceCourseId).filter((id) => id !== undefined && validCourseId(id)));
  return ids.size === 1 ? ids.values().next().value : undefined;
}

function isSupportedConversation(conversation: StoredConversation): conversation is StoredCanvasConversation {
  return !isRetiredAgentProvider(conversation.provider);
}

function restoreConversation({ courseScope, ...conversation }: StoredCanvasConversation): AgentConversation {
  const courseId = storedCanvasCourseId({ courseId: conversation.courseId, courseScope });
  const [replayedPrompt, replayedReply, originalPrompt, originalReply] = conversation.messages;
  const separator = "\n\nCanvas user message:\n";
  // A replay used to prepend the first turn with its host wrapper still attached.
  // Drop the replayed pair only when the original question and answer both match.
  if (conversation.nativeSessionId && replayedPrompt?.role === "user" && replayedReply?.role === "assistant"
    && originalPrompt?.role === "user" && originalReply?.role === "assistant"
    && replayedPrompt.content.startsWith("You are assisting the user with SJTU Canvas. ")
    && replayedPrompt.content.includes(separator)
    && (replayedPrompt.content.endsWith(separator + externalMessagePrompt(originalPrompt))
      || replayedPrompt.content.endsWith(separator + externalMessagePrompt(originalPrompt, true)))
    && replayedReply.content === originalReply.content
    && !replayedReply.activities?.length && !replayedReply.references?.length && !replayedReply.conversationUpdate) {
    return {
      ...conversation, messages: conversation.messages.slice(2),
      courseId: courseId !== undefined ? courseId : singleCanvasCourse([...(originalPrompt.references ?? []), ...(originalReply.references ?? [])]),
    };
  }
  return { ...conversation, courseId };
}

const history = defineDataCollection({
  category: "history", name: "canvas-agent", version: 1, validate: isConversation,
});
const fileHistory = defineDataCollection({
  category: "history", name: "file-summaries", version: 1, validate: isConversation,
});

export const clearFileSummaryHistory = (account: string) => fileHistory.forAccount(account).clear();

const preferences = defineDataCollection({
  category: "state", name: "canvas-agent", version: 1,
  validate(value: unknown): value is StoredAgentPreferences {
    if (!value || typeof value !== "object") return false;
    const { provider, options, canvasModelProfile } = value as StoredAgentPreferences;
    return (typeof provider === "string"
        && (provider === "canvas" || isExternalAgentProvider(provider) || isRetiredAgentProvider(provider)))
      && (canvasModelProfile == null || typeof canvasModelProfile === "string")
      && !!options && typeof options === "object" && !Array.isArray(options)
      && Object.entries(options).every(([id, choice]) => {
        if (isRetiredAgentProvider(id)) return true;
        if (!isExternalAgentProvider(id) || !choice || typeof choice !== "object") return false;
        const { model, effort } = choice as Partial<AgentOptions>;
        return (model === null || typeof model === "string") && (effort === null || typeof effort === "string");
      });
  },
});

type ConversationView = Pick<AgentState, "currentId" | "messages" | "input" | "loading" |
  "provider" | "canvasModelProfile" | "canStop" | "connecting" | "configuring" | "details" | "connectionError" | "progress" | "draftReferences" | "draftCourseId" | "summaryDraft" | "videoSummary">;

function createConversationView(provider: AgentProvider, conversation?: AgentConversation, videoSummary?: VideoSummaryContext): ConversationView {
  return {
    currentId: conversation?.id, messages: conversation?.messages ?? [], input: "", draftReferences: [], provider,
    canvasModelProfile: conversation?.canvasModelProfile ?? null,
    loading: false, canStop: false, connecting: false, configuring: false,
    details: undefined, connectionError: undefined, progress: undefined, draftCourseId: undefined, summaryDraft: undefined, videoSummary,
  };
}

interface ConversationRuntime {
  view: ConversationView;
  epoch: number;
  disposed?: boolean;
  externalId?: string;
  connectionTask?: Promise<{ id: string; replay?: CanvasAgentChatMessage[] } | undefined>;
  stopping?: boolean;
  manualTitle?: boolean;
  options?: AgentOptions;
  draftKey?: string;
}

const defaultTitle = (message: string) => message.trim().split(/\r?\n/, 1)[0].slice(0, 60);
const videoSummaryOpening = (request: VideoSummaryRequest) => `总结所选 ${request.scopes.reduce((total, { videos }) => total + videos.length, 0)} 小节`;
const hasDraftContent = (runtime?: ConversationRuntime) => !!(runtime?.view.input || runtime?.view.draftReferences.length || runtime?.view.draftCourseId);
type SidebarSelection = { sidebar?: boolean; reference?: AgentReference; preservePending?: boolean };

function mergeDraftReferences(current: readonly AgentReference[], added: readonly AgentReference[]) {
  const byResource = new Map(current.map((reference) => [referenceAttachmentKey(reference), reference]));
  for (const reference of added) {
    const key = referenceAttachmentKey(reference);
    if (!byResource.has(key)) byResource.set(key, reference);
  }
  return [...byResource.values()];
}

export class CanvasAgentSession extends AISessionStore<AgentState> {
  private active: ConversationRuntime = { view: createConversationView("canvas"), epoch: 0 };
  private draft: ConversationRuntime | undefined = this.active;
  private summaryDrafts = new Map<string, ConversationRuntime>();
  private sidebarRuntime?: ConversationRuntime;
  private runtimes = new Map<string, ConversationRuntime>();
  private videoEntries = new Map<string, VideoSummaryCache>();
  private historyDeletionRevision = 0;
  private idleOpenCode?: { runtime: ConversationRuntime; timer: ReturnType<typeof setTimeout> };
  private storage?: { account: string; history: ReturnType<typeof history.forAccount>; files: ReturnType<typeof fileHistory.forAccount>;
    preferences: ReturnType<typeof preferences.forAccount> };
  private preferences: AgentPreferences = { provider: "canvas", options: {} };
  private preferenceWrite = Promise.resolve();
  private historyLoad?: Promise<void>;
  private writes = new Map<string, Promise<void>>();
  private removingId?: string;

  constructor() {
    super(() => ({
      ...createConversationView("canvas"), conversations: [], runningIds: [], historyLoading: false, sidebarPending: [],
      managingData: false,
    }));
  }

  override update(patch: Partial<AgentState>) {
    this.active.view = { ...this.active.view, ...patch };
    super.update(patch);
  }

  private alive(runtime: ConversationRuntime) {
    return !runtime.disposed && runtime.epoch === this.generation;
  }

  private patch(runtime: ConversationRuntime, patch: Partial<ConversationView>) {
    if (!this.alive(runtime)) return;
    const loadingChanged = patch.loading !== undefined && patch.loading !== runtime.view.loading;
    runtime.view = { ...runtime.view, ...patch };
    const running = loadingChanged
      ? { runningIds: [...this.runtimes].filter(([, item]) => item.view.loading).map(([id]) => id) }
      : undefined;
    if (runtime === this.active) super.update({ ...runtime.view, ...running });
    else if (running) super.update(running);
  }

  loadHistory = () => {
    if (this.storage || this.historyLoad || this.state.managingData || isAccountTransitioning()) return this.historyLoad;
    const generation = this.generation;
    super.update({ historyLoading: true, historyError: undefined });
    const load = async () => {
      try {
        const account = await currentDataAccount();
        const accountHistory = history.forAccount(account);
        const accountPreferences = preferences.forAccount(account);
        const files = fileHistory.forAccount(account);
        const [records, saved, summaries, fileRecords] = await Promise.allSettled([
          accountHistory.list(), accountPreferences.get("selection"), readSummaryCache(account), files.list(),
        ]);
        if (generation !== this.generation) return;
        if (saved.status === "fulfilled" && saved.value) {
          const { provider, canvasModelProfile } = saved.value;
          const options = { ...saved.value.options };
          for (const id of retiredAgentProviders) delete options[id];
          this.preferences = { provider: isRetiredAgentProvider(provider) ? "canvas" : provider, options, canvasModelProfile };
          if (this.draft?.view.provider === "canvas") this.patch(this.draft, { canvasModelProfile: this.preferredCanvasModelProfile() });
          if (this.active === this.draft && !hasDraftContent(this.draft)) this.openDraft(this.preferences.provider);
        }
        super.update({ preferencesError: saved.status === "rejected" ? "无法读取 Agent 偏好：" + String(saved.reason) : undefined });
        this.storage = { account, history: accountHistory, preferences: accountPreferences, files };
        const entries = summaries.status === "fulfilled" ? summaries.value.filter(({ namespace }) => {
          const owner = summaryAccount(namespace);
          return !owner || owner === account;
        }) : [];
        const fileEntries = fileRecords.status === "fulfilled" ? fileRecords.value.map(({ value }) => value).filter(isSupportedConversation).map(restoreConversation) : [];
        const agentEntries = records.status === "fulfilled" ? records.value.map(({ value }) => value).filter(isSupportedConversation).map(restoreConversation) : [];
        this.videoEntries = new Map(entries.map((entry) => [entry.key, entry]));
        const errors = [records.status === "rejected" && "无法读取会话历史：" + String(records.reason),
          summaries.status === "rejected" && "无法读取课堂总结历史：" + String(summaries.reason),
          fileRecords.status === "rejected" && "无法读取文件总结历史：" + String(fileRecords.reason)].filter(Boolean);
        super.update({ conversations: this.sort([...agentEntries, ...entries.map(videoConversation), ...fileEntries]),
          historyError: errors.length ? errors.join("\n") : undefined });
      } catch (error) {
        if (generation === this.generation) super.update({ historyError: "无法读取会话历史：" + String(error) });
      } finally {
        if (generation === this.generation) {
          this.historyLoad = undefined;
          super.update({ historyLoading: false });
        }
      }
    };
    this.historyLoad = load();
    return this.historyLoad;
  };

  private savePreferences(value: AgentPreferences) {
    this.preferences = value;
    const storage = this.storage;
    if (!storage) return Promise.resolve();
    this.preferenceWrite = this.preferenceWrite.then(async () => {
      if (storage !== this.storage) return;
      try {
        await storage.preferences.set("selection", value);
        if (storage === this.storage && this.state.preferencesError) super.update({ preferencesError: undefined });
      } catch (error) {
        if (storage === this.storage) super.update({ preferencesError: "无法保存 Agent 偏好：" + String(error) });
      }
    });
    return this.preferenceWrite;
  }

  private sort(conversations: AgentConversation[]) {
    return conversations.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private conversation(id?: string) {
    return this.state.conversations.find((item) => item.id === id);
  }

  openSummaryDraft = async (summaryDraft: SummaryDraft, selection: SidebarSelection = {}) => {
    const generation = this.generation;
    await this.loadHistory();
    if (generation !== this.generation || this.navigationBlocked || this.state.managingData) return false;
    const video = summaryDraft.kind === "video" ? summaryDraft : undefined;
    if (video && (this.storage?.account !== video.account || summaryAccount(video.request.namespace) !== video.account)) return false;
    const draftKey = summaryDraft.kind === "file" ? referenceWindowKey(summaryDraft.file)
      : JSON.stringify([summaryCourseIds(summaryDraft.request.namespace), summaryDraft.request.scopes.map(({ videos }) => videos.map(recordingKey))]);
    let runtime = this.summaryDrafts.get(draftKey);
    if (!runtime?.view.summaryDraft) {
      if (runtime) {
        runtime.disposed = true;
        this.closeExternalSession(runtime);
      }
      const view = createConversationView(this.preferredProvider());
      view.canvasModelProfile = view.provider === "canvas" ? this.preferredCanvasModelProfile() : null;
      view.summaryDraft = summaryDraft;
      if (summaryDraft.kind === "file") {
        view.input = fileSummaryOpening;
        view.draftReferences = [summaryDraft.file];
        view.draftCourseId = summaryDraft.file.courseId;
      } else {
        view.input = videoSummaryOpening(summaryDraft.request);
        view.draftReferences = [...videoSummaryReferences(summaryDraft.request.namespace, summaryDraft.request.scopes).values()];
        view.draftCourseId = summaryCourseIds(summaryDraft.request.namespace).canvasId ?? null;
      }
      runtime = { view, epoch: generation, draftKey };
      this.summaryDrafts.set(draftKey, runtime);
    }
    this.activate(runtime, { ...selection, preservePending: true });
    return true;
  };

  setVideoSummaryDraftOptions = (options: Partial<Pick<VideoSummaryRequest, "organization" | "transcribeMissing">>) => {
    const draft = this.active.view.summaryDraft;
    if (draft?.kind === "video" && !this.blocked) this.patch(this.active, { summaryDraft: {
      ...draft, request: { ...draft.request, ...options },
    } });
  };

  startVideoSummary = async (request: VideoSummaryRequest, account: string, selection: SidebarSelection = {}) => {
    const generation = this.generation;
    await this.loadHistory();
    if (generation !== this.generation || this.navigationBlocked || this.state.managingData || !request.scopes.length || this.storage?.account !== account
      || summaryAccount(request.namespace) !== account) return;
    const context = videoSummaryContext(request);
    const { key, namespace } = context;
    const provider = context.provider ?? "canvas";
    const id = videoSummaryId(key);
    const existing = this.conversation(id);
    const entry = this.videoEntries.get(key);
    const runtime = this.runtimes.get(id);
    if (runtime?.view.loading || runtime?.view.configuring || (entry && !request.force)) {
      await this.selectConversation(id, selection);
      return;
    }
    const canvasModelProfile = provider === "canvas" ? request.canvasModelProfile === undefined
      ? this.preferredCanvasModelProfile() : request.canvasModelProfile : null;
    const title = isVideoSummaryPlaceholder(request.title, summaryCourseName(namespace)) ? videoSummaryFallbackTitle(request.scopes) : request.title;
    const conversation: AgentConversation = { ...(existing ?? { id, title, provider, videoSummaryKey: key,
      courseId: summaryCourseIds(namespace).canvasId ?? null, updatedAt: new Date().toISOString(), messages: [] }),
    videoSummaryNamespace: namespace, canvasModelProfile };
    this.upsert(conversation);
    const next = runtime ?? { view: createConversationView(provider, conversation, entry && restoreVideoSummaryContext(entry)), epoch: generation };
    this.patch(next, { canvasModelProfile });
    this.runtimes.set(id, next);
    this.activate(next, { ...selection, preservePending: true });
    if (request.force) clearVideoSummaryMaterials();
    await this.runTurn(next, request.userPrompt ?? videoSummaryOpening(request), { context, cleanUpPpt: request.cleanUpPpt });
  };

  openVideoSummary = async (entry: VideoSummaryCache, account: string, selection: SidebarSelection = {}) => {
    const generation = this.generation;
    await this.loadHistory();
    const id = videoSummaryId(entry.key);
    const revision = this.historyDeletionRevision;
    const canOpen = () => generation === this.generation && revision === this.historyDeletionRevision && !this.navigationBlocked
      && !this.state.managingData && this.storage?.account === account && this.removingId !== id;
    if (!canOpen()) return;
    if (!this.conversation(id)) {
      try {
        const saved = await videoSummaryHistory.forAccount(account).get(entry.key);
        if (!canOpen() || !saved) return;
        const owner = summaryAccount(saved.namespace);
        if (owner && owner !== account) return;
        this.videoEntries.set(saved.key, saved);
        this.upsert(videoConversation(saved));
      } catch (error) {
        if (canOpen()) super.update({ historyError: "无法读取课堂总结：" + String(error) });
        return;
      }
    }
    await this.selectConversation(id, selection);
  };

  private upsert(conversation: AgentConversation) {
    super.update({
      conversations: this.sort([
        conversation, ...this.state.conversations.filter(({ id }) => id !== conversation.id),
      ]),
    });
  }

  private async save(conversation: AgentConversation, videoContext?: VideoSummaryContext) {
    const generation = this.generation;
    this.upsert(conversation);
    const storage = this.storage;
    if (!storage) return;
    const { id } = conversation;
    const videoKey = conversation.videoSummaryKey;
    const write = (this.writes.get(id) ?? Promise.resolve()).then(async () => {
      if (storage !== this.storage) return;
      try {
        if (videoKey !== undefined) {
          const previousVideo = this.videoEntries.get(videoKey);
          const video = videoContext ?? previousVideo;
          if (!video) return;
          const entry: VideoSummaryCache & Pick<VideoSummaryContext, "cacheNotice" | "saved"> = {
            ...video, title: conversation.title, courseId: conversation.courseId, canvasModelProfile: conversation.canvasModelProfile,
            nativeSessionId: conversation.nativeSessionId, messages: conversation.messages,
            savedAt: conversation.updatedAt,
          };
          delete entry.cacheNotice;
          delete entry.saved;
          delete entry.courseScope;
          const saved = await writeSummaryCache(entry, storage.account);
          if (storage !== this.storage) return;
          if (saved) this.videoEntries.set(entry.key, entry);
          const runtime = this.runtimes.get(id);
          if (runtime && videoContext && runtime.view.videoSummary === videoContext) {
            this.patch(runtime, { videoSummary: { ...videoContext, saved: saved || !!previousVideo, cacheNotice: saved
              ? `已保存到本地 · ${new Date(entry.savedAt).toLocaleString("zh-CN")}`
              : "本次结果保留在当前应用会话中，未能保存到应用数据目录" } });
          }
          if (!saved && !videoContext) throw new Error("无法更新课堂总结");
        } else {
          await (conversation.fileSummary ? storage.files : storage.history).set(id, conversation);
        }
      } catch (error) {
        if (generation === this.generation) super.update({ historyError: "会话未能写入本地历史：" + String(error) });
      }
    });
    this.writes.set(id, write);
    await write;
    if (this.writes.get(id) === write) this.writes.delete(id);
  }

  private saveMessages(conversation: AgentConversation, videoContext?: VideoSummaryContext, update?: Partial<Pick<AgentConversation, "title" | "courseId">>) {
    const latest = this.conversation(conversation.id);
    const metadata = latest && { title: latest.title, courseId: latest.courseId };
    return this.save({ ...conversation, ...metadata, ...update }, videoContext);
  }

  private async conversationHistoryAccess(messages: readonly CanvasAgentChatMessage[], currentId: string) {
    const account = this.storage?.account;
    if (!account) return;
    const references = new Map<string, { refId: string; collection: string; key: string; throughMessageId: string }>();
    const pendingWrites = new Set<Promise<void>>();
    let hasConversationReference = false;
    for (const message of messages) {
      if (message.role !== "user") continue;
      for (const ref of message.references ?? []) {
        if (ref.kind !== "conversation" || !ref.throughMessageId || ref.conversationId === currentId || references.has(ref.id)) continue;
        hasConversationReference = true;
        const source = this.conversation(ref.conversationId);
        if (!source) continue;
        const write = this.writes.get(source.id);
        if (write) pendingWrites.add(write);
        references.set(ref.id, {
          refId: ref.id, throughMessageId: ref.throughMessageId, key: source.videoSummaryKey ?? source.id,
          collection: source.videoSummaryKey !== undefined ? "video-summaries" : source.fileSummary ? "file-summaries" : "canvas-agent",
        });
      }
    }
    if (hasConversationReference) {
      await Promise.all(pendingWrites);
      return { account, references: [...references.values()] };
    }
  }

  private closeExternalSession(runtime: ConversationRuntime) {
    if (this.idleOpenCode?.runtime === runtime) {
      clearTimeout(this.idleOpenCode.timer);
      this.idleOpenCode = undefined;
    }
    const id = runtime.externalId;
    runtime.externalId = undefined;
    if (id) return invoke("close_external_agent", { id }).catch(() => undefined);
  }

  private releaseInactive(runtime: ConversationRuntime) {
    if (runtime === this.active || !this.alive(runtime) || runtime.view.loading || runtime.view.connecting || runtime.view.configuring) return;
    if (runtime.view.provider === "opencode" && runtime.externalId && runtime.view.details) {
      const previous = this.idleOpenCode?.runtime;
      if (previous === runtime) return;
      if (previous) this.disconnectInactive(previous);
      const timer = setTimeout(() => this.disconnectInactive(runtime), 60_000);
      this.idleOpenCode = { runtime, timer };
      return;
    }
    this.disconnectInactive(runtime);
  }

  private disconnectInactive(runtime: ConversationRuntime) {
    this.closeExternalSession(runtime);
    this.patch(runtime, { details: undefined });
  }

  override reset() {
    for (const runtime of new Set([this.active, this.draft, this.sidebarRuntime, ...this.summaryDrafts.values(), ...this.runtimes.values()])) {
      if (runtime) this.closeExternalSession(runtime);
    }
    clearVideoSummaryMaterials();
    this.sidebarRuntime = undefined;
    this.summaryDrafts.clear();
    this.runtimes.clear();
    this.videoEntries.clear();
    this.storage = undefined;
    this.preferences = { provider: "canvas", options: {} };
    this.preferenceWrite = Promise.resolve();
    this.historyLoad = undefined;
    this.writes.clear();
    this.removingId = undefined;
    this.active = { view: createConversationView("canvas"), epoch: this.generation + 1 };
    this.draft = this.active;
    super.reset();
  }

  private get navigationBlocked() {
    return this.state.historyLoading || isAccountTransitioning();
  }

  private get blocked() {
    return this.navigationBlocked || this.state.managingData || this.active.view.loading || this.active.view.configuring;
  }

  private activate(runtime: ConversationRuntime, selection: SidebarSelection = {}) {
    if (this.idleOpenCode?.runtime === runtime) {
      clearTimeout(this.idleOpenCode.timer);
      this.idleOpenCode = undefined;
    }
    const previousSidebar = this.sidebarRuntime;
    if (selection.sidebar) this.sidebarRuntime = runtime;
    const usePending = selection.sidebar && !selection.preservePending;
    const references = usePending ? [...this.state.sidebarPending] : [];
    if (selection.reference) references.push(selection.reference);
    if (references.length) {
      runtime.view = { ...runtime.view, draftReferences: mergeDraftReferences(runtime.view.draftReferences, references) };
    }
    const previous = this.active;
    this.active = runtime;
    super.update({ ...runtime.view, ...(usePending && { sidebarPending: [] }) });
    for (const item of new Set([previous, previousSidebar])) {
      if (item && item !== runtime) this.releaseInactive(item);
    }
  }

  sidebarIsActive = () => this.sidebarRuntime === this.active;

  sidebarConversationId = () => this.sidebarRuntime?.view.currentId;

  removeSidebarReference = (id: string) =>
    super.update({ sidebarPending: this.state.sidebarPending.filter((reference) => reference.id !== id) });

  openSidebar = (reference?: AgentReference) => {
    if (isAccountTransitioning()) return;
    const runtime = this.sidebarRuntime;
    if (!runtime || !this.alive(runtime) || (this.removingId && this.removingId === runtime.view.currentId)
      || (runtime.view.videoSummary && reference && reference.kind !== "file")) {
      if (runtime?.view.videoSummary && reference && reference.kind !== "file") this.sidebarRuntime = undefined;
      if (reference) super.update({ sidebarPending: mergeDraftReferences(this.state.sidebarPending, [reference]) });
      void this.loadHistory();
      return;
    }
    this.activate(runtime, { sidebar: true, reference });
    void this.prepare();
  };

  openVideoQuestion = async (reference: Extract<AgentReference, { kind: "video" }>) => {
    const generation = this.generation;
    await this.loadHistory();
    if (this.generation !== generation || this.navigationBlocked || this.state.managingData) return "unavailable";
    const courseId = canvasReferenceCourseId(reference);
    const runtime = this.sidebarRuntime;
    const chat = this.conversation(runtime?.view.currentId);
    const matchesCourse = (boundCourse?: number | null) => !courseId || boundCourse == null || boundCourse === courseId;
    if (runtime && this.alive(runtime) && !runtime.view.videoSummary && !runtime.view.summaryDraft && !chat?.fileSummary
      && (!chat || chat.id !== this.removingId) && matchesCourse(chat?.courseId ?? runtime.view.draftCourseId)) {
      this.activate(runtime, { sidebar: true, reference, preservePending: true });
      if (runtime === this.draft && courseId && runtime.view.draftCourseId === undefined) this.setDraftCourse(courseId);
      void this.prepare();
      return "composer";
    }
    if (hasDraftContent(this.draft) && !matchesCourse(this.draft?.view.draftCourseId)) {
      super.update({ sidebarPending: mergeDraftReferences(this.state.sidebarPending, [reference]) });
      return "list";
    }
    this.openDraft(hasDraftContent(this.draft) && this.draft ? this.draft.view.provider : this.preferredProvider(),
      { sidebar: true, reference, preservePending: true });
    if (courseId && this.active.view.draftCourseId === undefined) this.setDraftCourse(courseId);
    void this.prepare();
    return "composer";
  };

  addDraftReference = (reference: AgentReference, range?: [number, number]) => {
    const { input, draftReferences } = this.active.view;
    this.update({
      input: range ? input.slice(0, range[0]) + input.slice(range[1]) : input,
      draftReferences: mergeDraftReferences(draftReferences, [reference]),
    });
  };

  removeDraftReference = (id: string) => {
    const { summaryDraft, input, draftReferences } = this.active.view;
    const remaining = draftReferences.filter((reference) => reference.id !== id);
    if (summaryDraft?.kind === "file" && id === summaryDraft.file.id) {
      this.update({ draftReferences: remaining, summaryDraft: undefined, input: input === fileSummaryOpening ? "" : input });
      return;
    }
    const reference = draftReferences.find((item) => item.id === id);
    if (summaryDraft?.kind === "video" && reference?.kind === "video" && reference.timeMs == null
      && summaryDraft.request.scopes.some(({ videos }) => videos.some((video) => recordingKey(video) === reference.recordingKey))) {
      const { request } = summaryDraft;
      const scopes = request.scopes.flatMap((scope) => {
        const videos = scope.videos.filter((video) => recordingKey(video) !== reference.recordingKey);
        if (videos.length === scope.videos.length) return [scope];
        return videos.length ? [{ ...scope, videos, title: `${scope.title.replace(/（部分小节）$/, "")}（部分小节）` }] : [];
      });
      const next = { ...request, scopes, title: videoSummaryFallbackTitle(scopes), transcribeMissing: false };
      const opening = scopes.length ? videoSummaryOpening(next) : "";
      this.update({ draftReferences: remaining, summaryDraft: scopes.length ? { ...summaryDraft, request: next } : undefined,
        input: input === videoSummaryOpening(request) ? opening : input });
      return;
    }
    this.update({ draftReferences: remaining });
  };

  hasUnsentDraft = () => hasDraftContent(this.draft);

  private openDraft(provider: AgentProvider, selection?: SidebarSelection, draftKey?: string) {
    const previous = draftKey ? this.summaryDrafts.get(draftKey) : this.draft;
    if (previous?.view.provider === provider) {
      this.activate(previous, selection);
      return;
    }
    const view = createConversationView(provider);
    if (provider === "canvas") view.canvasModelProfile = this.preferredCanvasModelProfile();
    if (previous) {
      view.input = previous.view.input;
      view.draftReferences = previous.view.draftReferences;
      view.draftCourseId = previous.view.draftCourseId;
      view.summaryDraft = previous.view.summaryDraft;
      previous.disposed = true;
      this.closeExternalSession(previous);
    }
    const runtime = { view, epoch: this.generation, draftKey };
    if (draftKey) this.summaryDrafts.set(draftKey, runtime);
    else this.draft = runtime;
    if (previous && this.sidebarRuntime === previous) this.sidebarRuntime = runtime;
    this.activate(runtime, selection);
  }

  preferredProvider = () => this.preferences.provider;

  preferredCanvasModelProfile = () => this.preferences.canvasModelProfile ?? null;

  setCanvasModelProfile = (canvasModelProfile: string | null) => {
    const runtime = this.active;
    if (this.blocked || runtime.view.provider !== "canvas" || runtime.view.canvasModelProfile === canvasModelProfile) return;
    const preference = this.savePreferences({ ...this.preferences, canvasModelProfile });
    this.patch(runtime, { canvasModelProfile });
    if (this.draft?.view.provider === "canvas" && this.draft !== runtime && !hasDraftContent(this.draft)) {
      this.patch(this.draft, { canvasModelProfile });
    }
    const conversation = this.conversation(runtime.view.currentId);
    return conversation ? Promise.all([preference, this.save({ ...conversation, canvasModelProfile })]) : preference;
  };

  newConversation = (provider = this.preferredProvider(), selection?: SidebarSelection) => {
    if (this.navigationBlocked) return;
    const draft = this.draft;
    this.openDraft(draft && hasDraftContent(draft) ? draft.view.provider : provider, selection);
  };

  changeProvider = (provider: AgentProvider, sidebar = false) => {
    if ((this.active !== this.draft && !this.active.draftKey) || this.blocked || provider === this.active.view.provider) return;
    this.openDraft(provider, { sidebar, preservePending: !!this.active.draftKey }, this.active.draftKey);
    return this.savePreferences({ ...this.preferences, provider });
  };

  selectConversation = async (id: string, selection?: SidebarSelection) => {
    if (this.navigationBlocked || this.removingId === id) return;
    const item = this.conversation(id);
    if (!item) return;
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      const entry = item.videoSummaryKey === undefined ? undefined : this.videoEntries.get(item.videoSummaryKey);
      runtime = { view: createConversationView(item.provider, item, entry && restoreVideoSummaryContext(entry)), epoch: this.generation };
      this.runtimes.set(id, runtime);
    }
    this.activate(runtime, selection);
    await this.prepare();
  };

  renameConversation = async (id: string, title: string) => {
    const item = this.conversation(id);
    if (this.navigationBlocked || this.state.managingData || !item || this.removingId === id || !title.trim()) return;
    const runtime = this.runtimes.get(id);
    if (runtime) runtime.manualTitle = true;
    await this.save({ ...item, title: title.trim().slice(0, 120) });
  };

  setConversationCourse = async (id: string, courseId: number | null) => {
    const item = this.conversation(id);
    if (!item || this.navigationBlocked || this.state.managingData || this.removingId === id) return;
    if (courseId !== null && !validCourseId(courseId)) return;
    await this.save({ ...item, courseId });
  };

  setDraftCourse = (courseId: number | null) => {
    if ((this.active !== this.draft && !this.active.draftKey) || this.navigationBlocked || this.state.managingData
      || (courseId !== null && !validCourseId(courseId))) return;
    this.update({ draftCourseId: courseId });
  };

  resolveConversationUpdate = async (messageId: string, accept: boolean) => {
    const runtime = this.active;
    const conversation = this.conversation(runtime.view.currentId);
    if (!conversation || this.blocked || this.removingId === conversation.id) return;
    const messages = runtime.view.messages;
    const message = messages.find(({ id, role }) => id === messageId && role === "assistant");
    const update = message?.conversationUpdate;
    if (!validConversationUpdate(update)) return;
    const next = messages.map((item) => item === message ? { ...item, conversationUpdate: undefined } : item);
    this.patch(runtime, { messages: next });
    await this.saveMessages({ ...conversation, messages: next }, runtime.view.videoSummary,
      accept ? {
        ...(update.title !== undefined && { title: update.title }),
        ...(update.unbindCourse ? { courseId: null } : update.courseId !== undefined ? { courseId: update.courseId } : {}),
      } : undefined);
  };

  removeConversation = async (id: string) => {
    const runtime = this.runtimes.get(id);
    if (this.navigationBlocked || this.state.managingData || this.removingId || runtime?.view.loading || runtime?.view.connecting || runtime?.view.configuring) return;
    const generation = this.generation;
    const storage = this.storage;
    const item = this.conversation(id);
    const videoKey = item?.videoSummaryKey;
    this.removingId = id;
    if (runtime) this.patch(runtime, { configuring: true });
    try {
      await this.writes.get(id);
      if (generation !== this.generation) return;
      if (videoKey === undefined) await (item?.fileSummary ? storage?.files : storage?.history)?.remove(id);
      else if (this.videoEntries.has(videoKey) && storage && !await deleteSummaryCache(videoKey, storage.account)) throw new Error("无法删除课堂总结");
      if (generation !== this.generation) return;
      this.discardConversations([id]);
    } catch (error) {
      if (generation === this.generation) super.update({ historyError: "无法移除会话：" + String(error) });
    } finally {
      if (this.removingId === id) this.removingId = undefined;
      if (runtime) this.patch(runtime, { configuring: false });
    }
  };

  discardSummaries = (account: string, kind: "file" | "video", key?: string) => {
    if (this.storage?.account !== account) return;
    const ids = this.state.conversations.filter((item) => kind === "file" ? !!item.fileSummary
      : item.videoSummaryKey !== undefined && (key === undefined || item.videoSummaryKey === key)).map(({ id }) => id);
    this.discardConversations(ids);
  };

  busy = () => this.state.managingData || [...this.runtimes.values(), this.active].some(({ view }) => view.loading || view.configuring);

  manageData = async (operation: () => Promise<void>) => {
    if (this.busy() || isAccountTransitioning()) throw new Error("AI 正在处理，请稍后重试");
    const generation = this.generation;
    super.update({ managingData: true });
    try { await this.historyLoad; await operation(); }
    finally { if (generation === this.generation) super.update({ managingData: false }); }
  };

  private discardConversations(ids: string[]) {
    this.historyDeletionRevision++;
    if (!ids.length) return;
    const discarded = new Set(ids);
    const activeWasDiscarded = this.active.view.currentId !== undefined && discarded.has(this.active.view.currentId);
    const sidebar = this.active === this.sidebarRuntime;
    for (const id of ids) {
      const videoKey = this.conversation(id)?.videoSummaryKey;
      if (videoKey !== undefined) this.videoEntries.delete(videoKey);
      const runtime = this.runtimes.get(id);
      if (!runtime) continue;
      if (runtime === this.sidebarRuntime) this.sidebarRuntime = undefined;
      runtime.disposed = true;
      this.closeExternalSession(runtime);
      this.runtimes.delete(id);
    }
    super.update({ conversations: this.state.conversations.filter(({ id }) => !discarded.has(id)),
      runningIds: this.state.runningIds.filter((id) => !discarded.has(id)) });
    if (activeWasDiscarded) this.newConversation(undefined, { sidebar });
  }

  private connect(runtime: ConversationRuntime) {
    if (runtime.connectionTask) return runtime.connectionTask;
    const task = this.openConnection(runtime).finally(() => {
      runtime.connectionTask = undefined;
      this.patch(runtime, { connecting: false });
    });
    runtime.connectionTask = task;
    this.patch(runtime, { connecting: true, connectionError: undefined });
    return task;
  }

  private async openConnection(runtime: ConversationRuntime) {
    const active = this.conversation(runtime.view.currentId);
    const provider = runtime.view.provider as ExternalAgentProvider;
    const id = await invoke<string>("start_external_agent", {
      provider, nativeSessionId: active?.nativeSessionId ?? null,
      ...(provider === "opencode" && active?.nativeSessionId && { conversationId: active.id }),
    });
    if (!this.alive(runtime)) {
      void invoke("close_external_agent", { id }).catch(() => undefined);
      return;
    }
    runtime.externalId = id;
    let details = await invoke<AgentDetails>("prepare_external_agent", { id });
    const history = details.replay;
    const options = runtime.options ?? this.preferences.options[provider];
    for (const kind of ["model", "effort"] as const) {
      if (!this.alive(runtime)) return;
      const value = options?.[kind];
      const choices = kind === "model" ? details.models : details.efforts;
      if (value && details[kind] !== value && choices.some((choice) => choice.value === value)) {
        details = await invoke<AgentDetails>("set_external_agent_option", { id, kind, value });
      }
    }
    if (!this.alive(runtime)) return;
    this.patch(runtime, { details, connectionError: undefined });
    if (active && history?.length) {
      const messages = mergeReplay(active.messages, history, active.provider);
      if (messages.some((message, index) => message !== active.messages[index]) || messages.length !== active.messages.length) {
        return { id, replay: messages };
      }
    }
    return { id };
  }

  prepare = async () => {
    const runtime = this.active;
    if (this.blocked || runtime.connectionTask || runtime.externalId || runtime.view.provider === "canvas") return;
    try {
      const connected = await this.connect(runtime);
      // A turn submitted during startup applies the replay before appending its prompt.
      if (!this.alive(runtime) || runtime.view.loading || !connected?.replay) return;
      const conversation = this.conversation(runtime.view.currentId);
      if (!conversation) return;
      this.patch(runtime, { messages: connected.replay });
      await this.saveMessages({ ...conversation, messages: connected.replay, updatedAt: new Date().toISOString() });
    } catch (error) {
      if (this.alive(runtime) && !runtime.view.loading) {
        this.closeExternalSession(runtime);
        this.patch(runtime, { details: undefined, connectionError: String(error) });
      }
    } finally {
      this.releaseInactive(runtime);
    }
  };

  setOption = async (kind: OptionKind, value: string) => {
    const runtime = this.active;
    const { provider } = runtime.view;
    if (this.blocked || runtime.view.connecting || provider === "canvas" || !runtime.view.details) return;
    let connected = false;
    this.patch(runtime, { configuring: true, connectionError: undefined });
    try {
      const id = runtime.externalId ?? (await this.connect(runtime))?.id;
      if (!id || !this.alive(runtime)) return;
      connected = true;
      const details = await invoke<AgentDetails>("set_external_agent_option", { id, kind, value });
      if (!this.alive(runtime)) return;
      const options = { model: details.model, effort: details.effort };
      runtime.options = options;
      this.patch(runtime, { details });
      await this.savePreferences({ ...this.preferences, options: { ...this.preferences.options, [provider]: options } });
    } catch (error) {
      if (this.alive(runtime)) {
        if (!connected) this.closeExternalSession(runtime);
        this.patch(runtime, { connectionError: String(error) });
      }
    } finally {
      this.patch(runtime, { configuring: false });
      this.releaseInactive(runtime);
    }
  };

  handOff = async (nativeSessionId: string) => {
    const runtime = this.active;
    if (!this.blocked && !runtime.view.connecting && runtime.view.details?.nativeSessionId === nativeSessionId) {
      const closing = this.closeExternalSession(runtime);
      this.patch(runtime, { details: undefined });
      await closing;
    }
  };

  stop = async () => {
    const runtime = this.active;
    const id = runtime.externalId;
    if (!id || !runtime.view.canStop) return;
    runtime.stopping = true;
    this.patch(runtime, { canStop: false });
    this.report(runtime, "正在停止外部 Agent…");
    try {
      await invoke("stop_external_agent", { id });
    } catch {
      if (this.alive(runtime) && runtime.externalId === id && runtime.view.loading) {
        runtime.stopping = false;
        this.patch(runtime, { canStop: true });
        this.report(runtime, "停止未成功，请重试。");
      }
    }
  };

  private report(runtime: ConversationRuntime, step: string) {
    const progress = runtime.view.progress;
    if (!progress) return;
    const steps = progress.steps[progress.steps.length - 1] === step ? progress.steps : [...progress.steps.slice(-3), step];
    this.patch(runtime, { progress: { ...progress, lastActivityAt: Date.now(), steps } });
  }

  send = async (content: string, canvasModelIdentity?: string) => {
    const runtime = this.active;
    const { summaryDraft, provider, canvasModelProfile, draftCourseId: courseId, draftReferences } = runtime.view;
    if (!summaryDraft) return this.runTurn(runtime, content);
    if (this.blocked || !content.trim()) return;
    let videoStart: { context: VideoSummaryContext; cleanUpPpt: boolean } | undefined;
    let fields: Partial<AgentConversation>;
    if (summaryDraft.kind === "video") {
      const { request } = summaryDraft;
      if (this.storage?.account !== summaryDraft.account) return;
      const modelIdentity = provider === "canvas" ? canvasModelIdentity : provider;
      const context = videoSummaryContext({ ...request, provider: provider === "canvas" ? undefined : provider,
        namespace: modelIdentity ? withSummaryModelIdentity(request.namespace, modelIdentity) : request.namespace });
      context.key = JSON.stringify([context.key, crypto.randomUUID()]);
      videoStart = { context, cleanUpPpt: request.cleanUpPpt };
      fields = { id: videoSummaryId(context.key), title: context.title, videoSummaryKey: context.key, videoSummaryNamespace: context.namespace };
    } else {
      const { file } = summaryDraft;
      if (!draftReferences.some(({ id }) => id === file.id)) return this.runTurn(runtime, content);
      fields = { title: file.label, fileSummary: file };
    }
    const id = fields.id ?? crypto.randomUUID();
    this.upsert({ title: defaultTitle(content), ...fields, id, provider, courseId, updatedAt: new Date().toISOString(),
      messages: [], ...(provider === "canvas" && { canvasModelProfile }) });
    this.patch(runtime, { currentId: id });
    return this.runTurn(runtime, content, videoStart);
  };

  private async runTurn(runtime: ConversationRuntime, content: string, videoStart?: { context: VideoSummaryContext; cleanUpPpt: boolean }) {
    const initial = this.conversation(runtime.view.currentId);
    const source = initial?.fileSummary;
    const previousVideo = runtime.view.videoSummary;
    let video = videoStart?.context ?? previousVideo;
    const previousMessages = runtime.view.messages;
    const { provider, canvasModelProfile } = runtime.view;
    const videoOpening = !!(videoStart && video && provider !== "canvas");
    const submittedDraft = !!runtime.draftKey;
    const attached = videoStart && video ? submittedDraft ? runtime.view.draftReferences
      : [...videoSummaryReferences(video.namespace, video.scopes).values()]
      : source && (content === fileSummaryOpening || !previousMessages.some((message) => message.references?.some(({ id }) => id === source.id)))
      ? mergeDraftReferences(runtime.view.draftReferences, [source]) : runtime.view.draftReferences;
    if (!this.alive(runtime) || this.navigationBlocked || this.state.managingData || runtime.view.loading || runtime.view.configuring
      || (!content.trim() && !attached.length) || (video && !videoStart && provider === "canvas" && !video.text)) return;
    const needsConnection = provider !== "canvas" && (!!runtime.connectionTask || !runtime.externalId);
    const restoreHistory = !runtime.view.details || !!runtime.connectionTask;
    runtime.stopping = false;
    const externalPrompt = videoOpening && video ? externalVideoSummaryPrompt(video, content)
      : provider !== "canvas" && source && (content === fileSummaryOpening
        || !previousMessages.some(({ role, content, error, stopped }) => role === "assistant" && !!content && !error && !stopped))
        ? [externalFileSummaryPrompt, content === fileSummaryOpening ? "" : content.trim()].filter(Boolean).join("\n\n") : undefined;
    const user = aiMessage("user", content.trim(), { ...(attached.length && { references: attached }), ...(externalPrompt && { externalPrompt }) });
    const pending = aiMessage("assistant", "", { pending: true });
    let messages = videoStart ? [user] : [...previousMessages, user];
    let response = "";
    let activities: CanvasAgentActivity[] = [];
    const references = new Map<string, AgentReference>();
    let referenceList: AgentReference[] = [];
    const collectReferences = (items: readonly AgentReference[]) => {
      for (const item of items) if (!references.has(item.id)) references.set(item.id, item);
      if (referenceList.length !== references.size) referenceList = [...references.values()];
    };
    let stopped = false;
    let stopSource: CanvasAgentChatMessage["stopSource"];
    let artifacts: AgentArtifacts | undefined;
    const startedAt = Date.now();
    let conversation: AgentConversation = initial ?? {
      id: crypto.randomUUID(), title: defaultTitle(content.trim() || attached[0]?.label || ""),
      provider, updatedAt: user.createdAt, messages: [],
      courseId: runtime.view.draftCourseId,
      ...(provider === "canvas" && { canvasModelProfile }),
    };
    this.runtimes.set(conversation.id, runtime);
    if (runtime === this.draft) this.draft = undefined;
    if (runtime.draftKey) {
      this.summaryDrafts.delete(runtime.draftKey);
      runtime.draftKey = undefined;
    }
    if (!initial) this.upsert(conversation);
    this.patch(runtime, {
      currentId: conversation.id,
      ...(!videoStart || submittedDraft ? { input: runtime.view.input.trim() === user.content ? "" : runtime.view.input, draftReferences: [] } : {}),
      summaryDraft: undefined,
      videoSummary: video,
      messages: [...messages, pending], loading: true, canStop: false, connectionError: undefined,
      progress: {
        startedAt, lastActivityAt: startedAt,
        steps: [videoStart && provider === "canvas" ? "正在准备资料" : provider === "canvas" ? "正在分析 Canvas 数据…"
          : needsConnection ? `正在连接 ${EXTERNAL_AGENT_NAMES[provider]}…` : "正在发送消息…"],
      },
    });
    try {
      let prepared: Awaited<ReturnType<typeof prepareVideoSummary>>;
      if (videoStart && video && provider === "canvas") {
        prepared = await prepareVideoSummary(video, videoStart.cleanUpPpt, () => this.alive(runtime), (step) => this.report(runtime, step));
        if (!prepared || !this.alive(runtime)) return;
        video = { ...video, text: prepared.text, coverage: prepared.coverage, sources: prepared.sources,
          initialPrompt: [content.trim(), prepared.instructions].join("\n\n") };
        this.patch(runtime, { videoSummary: video });
        if (!video.text) throw new Error("所选小节均无可用字幕、音视频转录或 PPT OCR，无法生成总结");
        this.report(runtime, "正在准备总结");
      }
      let id = runtime.externalId;
      if (needsConnection) {
        const connected = await this.connect(runtime);
        if (!connected || !this.alive(runtime)) return;
        id = connected.id;
        if (restoreHistory && connected.replay) {
          messages = [...connected.replay, user];
          this.patch(runtime, { messages: [...messages, pending] });
        }
        this.report(runtime, "正在发送消息…");
      }
      conversation = {
        ...conversation, nativeSessionId: runtime.view.details?.nativeSessionId ?? conversation.nativeSessionId,
        updatedAt: user.createdAt, messages,
      };
      if (!video) await this.saveMessages(conversation);
      if (!this.alive(runtime)) return;
      const setActivity = (activity: CanvasAgentActivity) => {
        const index = activities.findIndex(({ id }) => id === activity.id);
        activities = index < 0
          ? [...activities, activity]
          : activities.map((item, i) => i === index ? activity : item);
      };
      let frame: number | undefined;
      let lastActivityAt = Date.now();
      const cancelPaint = () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
      };
      const publish = () => {
        cancelPaint();
        if (!this.alive(runtime) || !runtime.view.loading) return;
        const progress = runtime.view.progress;
        this.patch(runtime, {
          messages: [...messages, { ...pending, content: videoStart ? summaryBody(response) : response, activities, references: referenceList }],
          progress: progress && { ...progress, lastActivityAt },
        });
      };
      const onEvent = new Channel<AgentEvent>();
      onEvent.onmessage = (event) => {
        if (!this.alive(runtime) || !runtime.view.loading) return;
        if (event.type === "ready") {
          this.patch(runtime, { canStop: true });
          return;
        }
        if (event.type === "status") {
          if (!runtime.stopping) this.report(runtime, event.text);
          return;
        }
        lastActivityAt = Date.now();
        const firstText = event.type === "text" && !response;
        if (event.type === "text") {
          response += event.text;
          if (firstText && provider === "canvas") this.report(runtime, video ? "正在生成正文" : "正在生成回复…");
        }
        if (event.type === "reasoning") {
          const previous = activities.find((item) => item.id === event.id);
          setActivity({ kind: "reasoning", id: event.id, text: (previous?.kind === "reasoning" ? previous.text : "") + event.text });
        }
        if (event.type === "plan" && (event.steps.length || activities.some(({ kind }) => kind === "plan"))) {
          setActivity({ kind: "plan", id: "plan", steps: event.steps });
        }
        if (event.type === "tool") {
          setActivity({ kind: "tool", ...event.tool });
          if (provider === "canvas") this.report(runtime, event.tool.status === "running" ? event.tool.label + "…" : "正在处理 Canvas 查询结果…");
        }
        if (event.type === "references") collectReferences(event.references);
        if (event.type === "subagent") {
          if (event.replaces) activities = activities.filter(({ id }) => id !== event.replaces);
          setActivity({ kind: "subagent", ...event.subagent });
        }
        if ((event.type === "text" && !firstText) || event.type === "reasoning") {
          frame ??= requestAnimationFrame(publish);
        } else {
          publish();
        }
      };
      const initialMetadata: InitialMetadata | undefined = previousMessages.length === 0 && messages.length === 1
        ? { title: !runtime.manualTitle, course: this.conversation(conversation.id)?.courseId === undefined } : undefined;
      try {
        const historyAccess = await this.conversationHistoryAccess(messages, conversation.id);
        if (!this.alive(runtime)) return;
        if (provider === "canvas") {
          const payload = aiPayload(messages.map((item, index) => {
            const sources = item.role === "user" ? item.references
              : item.references?.filter(({ id }) => item.content.includes(`#ref=${id}`));
            const question = index === 0 && video?.initialPrompt ? video.initialPrompt : item.content;
            return { ...item, content: referencePrompt(question, sources, item.role) };
          }));
          const task = video ? {
            kind: "videoSummary", text: video.text, options: video.summaryOptions ?? videoSummaryOptions(),
            preparedContext: video.preparedContext,
            hasFileReferences: messages.some((message) => message.references?.some(({ kind }) => kind === "file")),
          } : source ? { kind: "fileSummary" } : undefined;
          const result = await invoke<AgentReply>("canvas_agent_chat", {
            messages: payload, options: source ? { max_turns: 12 } : null, onEvent, ...(task && { task }),
            ...(canvasModelProfile && { modelProfile: canvasModelProfile }), ...(historyAccess && { historyAccess }),
          });
          response = result.text;
          artifacts = result.artifacts;
          collectReferences(result.references);
          if (video) video = { ...video, preparedContext: result.preparedContext };
        } else {
          const result = await invoke<AgentTurnResult>("prompt_external_agent", {
            id, prompt: externalMessagePrompt(user), onEvent, ...(initialMetadata && { initialMetadata }),
            ...(historyAccess && { historyAccess }),
          });
          if (!this.alive(runtime)) return;
          response = result.text;
          artifacts = result.artifacts;
          activities = result.activities;
          collectReferences(result.references);
          stopped = result.stopped;
          stopSource = result.stopSource;
          if (result.sessionEnded) this.closeExternalSession(runtime);
        }
      } finally {
        cancelPaint();
        onEvent.onmessage = () => {};
      }
      if (!this.alive(runtime)) return;
      const body = videoStart ? summaryBody(response) : response;
      if (video && !body.trim() && !stopped) throw new Error("模型未返回有效正文，请重试");
      const proposed = !stopped && validConversationUpdate(artifacts?.update) ? artifacts.update : undefined;
      const answer = body || (stopped ? "" : "Agent 未返回文字回复。");
      const reply = {
        ...pending, content: answer, activities: finishActivities(activities), pending: false, stopped,
        references: referenceList, stopSource, conversationUpdate: initialMetadata || videoStart ? undefined : proposed,
      };
      const final = [...messages, reply];
      const restore = stopped && !response && !activities.length && !runtime.view.input.trim();
      this.patch(runtime, { messages: final, videoSummary: video,
        ...(restore ? { input: user.content, draftReferences: mergeDraftReferences(runtime.view.draftReferences, attached) } : {}),
      });
      const metadata: Partial<Pick<AgentConversation, "title" | "courseId">> = {};
      if (!stopped && initialMetadata && body.trim()) {
        if (initialMetadata.title && !runtime.manualTitle && proposed?.title
          && (!video || !isVideoSummaryPlaceholder(proposed.title, summaryCourseName(video.namespace)))) {
          metadata.title = proposed.title;
        }
        if (initialMetadata.course && this.conversation(conversation.id)?.courseId === undefined) {
          metadata.courseId = proposed?.courseId ?? singleCanvasCourse([...attached, ...referenceList]);
        }
      }
      if (!videoStart || !stopped || body.trim()) {
        await this.saveMessages({ ...conversation, updatedAt: video ? new Date().toISOString() : user.createdAt, messages: final }, video, metadata);
      }
      const account = this.storage?.account;
      if (video && prepared?.topicKeys.size && account && this.alive(runtime)) {
        const notice = await saveSummaryTopics(response, prepared.topicKeys, video, account, () => this.alive(runtime));
        if (notice && runtime.view.videoSummary) this.patch(runtime, { videoSummary: {
          ...runtime.view.videoSummary, cacheNotice: [runtime.view.videoSummary.cacheNotice, notice].filter(Boolean).join(" · "),
        } });
      }
    } catch (error) {
      if (!this.alive(runtime)) return;
      if (provider !== "canvas") this.closeExternalSession(runtime);
      const detail = (provider === "canvas" ? "Canvas Agent" : "外部 Agent") + " 调用失败：" + String(error);
      if (videoStart && previousVideo?.saved) {
        this.patch(runtime, { messages: previousMessages, videoSummary: { ...previousVideo, cacheNotice: detail } });
      } else if (provider !== "canvas" && !videoStart && !conversation.nativeSessionId) {
        this.patch(runtime, { messages: messages.slice(0, -1), input: runtime.view.input || content,
          draftReferences: mergeDraftReferences(runtime.view.draftReferences, attached), connectionError: detail });
      } else {
        const final = [...messages, {
          ...pending, content: [videoStart ? summaryBody(response) : response, detail].filter(Boolean).join("\n\n"),
          activities: finishActivities(activities), pending: false, error: true,
          references: referenceList,
        }];
        this.patch(runtime, { messages: final });
        if (!video) await this.saveMessages({ ...conversation, messages: final });
      }
    } finally {
      this.patch(runtime, { loading: false, canStop: false, progress: undefined });
      this.releaseInactive(runtime);
    }
  }
}

function videoConversation(entry: VideoSummaryCache): AgentConversation {
  const courseId = storedCanvasCourseId(entry, summaryCourseIds(entry.namespace).canvasId ?? null);
  const courseName = summaryCourseName(entry.namespace) ?? "课程";
  const firstScope = entry.scopes[0];
  const sections = entry.scopes.reduce((count, scope) => count + scope.videos.length, 0);
  const oldLabel = entry.scopes.length === 1 ? firstScope.title : firstScope && `${firstScope.title} 等 ${sections} 小节`;
  const title = isVideoSummaryPlaceholder(entry.title, courseName) || (oldLabel && entry.title === `${courseName} · ${oldLabel}`)
    ? videoSummaryFallbackTitle(entry.scopes) : entry.title;
  return { id: videoSummaryId(entry.key), videoSummaryKey: entry.key, title, provider: entry.provider ?? "canvas",
    nativeSessionId: entry.nativeSessionId,
    videoSummaryNamespace: entry.namespace, courseId, canvasModelProfile: entry.canvasModelProfile,
    updatedAt: entry.savedAt, messages: entry.messages };
}

function finishActivities(activities: CanvasAgentActivity[]): CanvasAgentActivity[] {
  return activities.map((item) => (item.kind === "tool" || item.kind === "subagent") && item.status === "running"
    ? { ...item, status: "interrupted" }
    : item);
}

export const canvasAgentSession = new CanvasAgentSession();
