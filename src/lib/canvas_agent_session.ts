import type { VideoSubtitleTrack } from "./video_library";
import { Channel, invoke } from "@tauri-apps/api/core";
import { mergeNativeHistory, type NativeTurn } from "./native_agent_history";
import { configStore } from "./store";
import { AISessionStore, aiMessage, aiPayload } from "./ai_session_store";
import { currentDataAccount, defineDataCollection } from "./app_data";
import type { AgentInteraction, AgentInteractionRecord, AgentInteractionResponse, CanvasAgentActivity, CanvasAgentChatMessage, CanvasAgentPlanStep, CanvasAgentSubagent, CanvasAgentToolCall } from "./model";
import { isAccountTransitioning } from "./account_transition";
import { canQuoteConversationMessage, canvasReferenceCourseId, courseScopeKey, isCourseScope, referenceAttachmentKey, referencePrompt,
  storedCanvasCourseId, type AgentReference, type AgentReferenceScope } from "./agent_references";
import { EXTERNAL_AGENT_NAMES, isExternalAgentProvider, type ExternalAgentProvider } from "./external_agents";
import { conversationSummaryKind, VIDEO_SUMMARY_REQUEST, videoSummaryId, videoSummaryReferences, type FileSummaryReference } from "./agent_summaries";
import { validConversationUpdate, type AgentArtifacts, type InitialMetadata } from "./agent_presentation";
import { deleteSummaryCache, readSummaryCache, summaryAccount, summaryCourseIds, videoSummaryHistory, writeSummaryCache, type VideoSummaryCache } from "./video_summary_cache";
import { RECORDING_TOPIC_PROMPT } from "./video_summary_prompt";
import { videoErrorMessage } from "./video_errors";
import { validVideoTopic, videoTopicIndex } from "./video_topics";

export type AgentProvider = "canvas" | ExternalAgentProvider;
type OptionKind = "model" | "effort";
type SubtitleUpdate = { type: "subtitle_update"; key: string; track: VideoSubtitleTrack; topic?: string | null };
export type AgentEvent =
  | SubtitleUpdate
  | { type: "ready" }
  | { type: "text" | "status"; text: string }
  | { type: "reasoning"; id: string; text: string }
  | { type: "tool"; tool: CanvasAgentToolCall }
  | { type: "references"; references: AgentReference[] }
  | { type: "subagent"; subagent: CanvasAgentSubagent; replaces?: string | null }
  | { type: "plan"; steps: CanvasAgentPlanStep[] }
  | ({ type: "interaction" } & AgentInteraction)
  | { type: "interaction_closed"; id: string; response: AgentInteractionResponse };
type AgentReply = { text: string; references: AgentReference[]; artifacts?: AgentArtifacts };
type CanvasAgentReply = AgentReply & { stopped: boolean };
type AgentTurnResult = AgentReply & {
  activities: CanvasAgentActivity[]; stopped: boolean; sessionEnded: boolean;
  stopSource?: CanvasAgentChatMessage["stopSource"];
  nativeTitle?: string | null;
  nativeTurnId?: string | null;
};
type Choice = { value: string; label: string; group?: { id: string; label: string } };
type AgentOptions = { model: string | null; effort: string | null };
type AgentPreferences = { provider: AgentProvider; options: Partial<Record<ExternalAgentProvider, AgentOptions>>;
  canvasModelProfile?: string | null };
export type VideoSummaryDraftOptions = { draftInstruction?: string; draftGenerateVideoTopics?: boolean };
export type VideoSummaryChoices = {
  matches: ReadonlyMap<string, "exact" | "overlap">;
  openDraft: () => boolean;
};

export interface ReplyProgress {
  startedAt: number;
  lastActivityAt: number;
  steps: string[];
}

interface AgentDetails {
  nativeSessionId: string;
  terminalCommand: string;
  nativeTitle?: string | null;
  canSetTitle?: boolean;
  history?: NativeTurn[];
  models: Choice[];
  efforts: Choice[];
  model: string | null;
  effort: string | null;
}

export interface AgentConversation {
  unread?: boolean;
  id: string;
  title: string;
  provider: AgentProvider;
  updatedAt: string;
  courseId?: number | null;
  nativeSessionId?: string;
  manualTitle?: boolean;
  titleSyncPending?: boolean;
  nativeTitle?: string;
  canvasModelProfile?: string | null;
  fileSummary?: FileSummaryReference;
  summaryKind?: "videoSummary";
  videoSummaryKey?: string;
  videoSummaryNamespace?: string;
  proofreadKey?: string;
  proofreadAt?: string;
  messages: CanvasAgentChatMessage[];
}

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
  draftInstruction?: string;
  draftGenerateVideoTopics?: boolean;
  draftCourseId?: number | null;
  sidebarPending: AgentReference[];
  loading: boolean;
  provider: AgentProvider;
  canvasModelProfile: string | null;
  canStop: boolean;
  connecting: boolean;
  configuring: boolean;
  details?: AgentDetails;
  connectionError?: string;
  nativeHistoryNotice?: string;
  progress?: ReplyProgress;
  interactions: AgentInteraction[];
}

const retiredAgentProviders = ["codex-acp", "pi", "antigravity", "qoder"] as const;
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
    && (item.proofreadAt === undefined || typeof item.proofreadAt === "string")
    && (item.unread === undefined || typeof item.unread === "boolean")
    && (item.proofreadKey === undefined || typeof item.proofreadKey === "string")
    && (item.courseScope == null || isCourseScope(item.courseScope))
    && (item.courseId == null || validCourseId(item.courseId))
    && Array.isArray(item.messages) && item.messages.every((message) => message
      && ["user", "assistant"].includes(message.role) && typeof message.id === "string"
      && typeof message.content === "string" && typeof message.createdAt === "string"
      && (message.references === undefined || Array.isArray(message.references))
      && (message.proofread === undefined || typeof message.proofread === "boolean")
      && (message.proofreadSteps === undefined || (Array.isArray(message.proofreadSteps)
        && message.proofreadSteps.every((step) => typeof step === "string")))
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
  const messages = conversation.fileSummary
    ? restoreSourceReferences(conversation.messages, [conversation.fileSummary]) : conversation.messages;
  return { ...conversation, messages, courseId };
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
  "provider" | "canvasModelProfile" | "canStop" | "connecting" | "configuring" | "details" | "connectionError" | "progress" | "draftReferences" | "draftCourseId" |
  "draftInstruction" | "draftGenerateVideoTopics" | "interactions" | "nativeHistoryNotice">;

function createConversationView(provider: AgentProvider, conversation?: AgentConversation): ConversationView {
  return {
    currentId: conversation?.id, messages: conversation?.messages ?? [], input: "", draftReferences: [], provider,
    canvasModelProfile: conversation?.canvasModelProfile ?? null,
    loading: false, canStop: false, connecting: false, configuring: false,
    details: undefined, connectionError: undefined, nativeHistoryNotice: undefined, progress: undefined, draftCourseId: undefined,
    draftInstruction: undefined, draftGenerateVideoTopics: undefined,
    interactions: [],
  };
}

interface ConversationRuntime {
  view: ConversationView;
  epoch: number;
  summaryKind?: "videoSummary";
  disposed?: boolean;
  externalId?: string;
  canvasTurnId?: string;
  connectionTask?: Promise<string | undefined>;
  nativeHistoryStatus?: "available" | "unavailable" | "conflict";
  stopping?: boolean;
  manualTitle?: boolean;
  options?: AgentOptions;
  draftKey?: string;
}

const defaultTitle = (message: string) => message.trim().split(/\r?\n/, 1)[0].slice(0, 60);
const EMPTY_REPLY = "Agent 未返回文字回复。";
const hasDraftContent = (runtime?: ConversationRuntime) => !!(runtime?.view.input || runtime?.view.draftReferences.length
  || runtime?.view.draftCourseId || runtime?.view.draftInstruction);

function referencedRecordings(references: readonly AgentReference[]) {
  return references.flatMap((reference) => {
    if (reference.kind === "video" && reference.timeMs == null) return [reference];
    if (reference.kind === "videoLesson") return reference.recordings;
    return [];
  });
}

export function recordingTopicKeys(references: readonly AgentReference[]) {
  return [...new Set(referencedRecordings(references).map(({ recordingKey }) => recordingKey))];
}

function recordingSelection(references: readonly AgentReference[]) {
  return new Set(referencedRecordings(references).map(({ scope, recordingKey }) => `${courseScopeKey(scope)}/${recordingKey}`));
}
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
  private prefilledDrafts = new Map<string, ConversationRuntime>();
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

  openVideoSummaryForRecordings = async (references: AgentReference[], courseId: number | undefined,
    options: VideoSummaryDraftOptions): Promise<"conversation" | "draft" | VideoSummaryChoices | undefined> => {
    const generation = this.generation;
    await this.loadHistory();
    const canOpen = () => generation === this.generation && !this.navigationBlocked && !this.state.managingData;
    if (!canOpen()) return;
    const selection = { sidebar: true, preservePending: true };
    const openDraft = () => {
      if (!canOpen()) return false;
      const draftKey = JSON.stringify([courseId, referencePrompt(VIDEO_SUMMARY_REQUEST, references), options]);
      const existing = this.prefilledDrafts.get(draftKey);
      this.openDraft(existing?.view.provider ?? this.preferredProvider(), selection, draftKey,
        { input: VIDEO_SUMMARY_REQUEST, draftReferences: references, draftCourseId: courseId, ...options, summaryKind: "videoSummary" });
      return true;
    };
    const requested = recordingSelection(references);
    const matches = new Map<string, "exact" | "overlap">();
    for (const chat of this.state.conversations) {
      if (chat.id === this.removingId || conversationSummaryKind(chat) !== "videoSummary") continue;
      const view = this.runtimes.get(chat.id)?.view;
      const messages = view?.loading ? view.messages : chat.messages;
      const firstUserMessage = messages.find(({ role }) => role === "user");
      const covered = recordingSelection(firstUserMessage?.references ?? []);
      const overlap = [...covered].filter((recording) => requested.has(recording)).length;
      if (!overlap || (!view?.loading && !messages.some((message) =>
        message.role === "assistant" && canQuoteConversationMessage(message) && message.content !== EMPTY_REPLY))) continue;
      matches.set(chat.id, overlap === requested.size && overlap === covered.size ? "exact" : "overlap");
    }
    if (matches.size > 1) return { matches, openDraft };
    const [match] = matches;
    if (match?.[1] === "exact") {
      void this.selectConversation(match[0], selection);
      return "conversation";
    }
    if (openDraft()) return "draft";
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

  private async save(conversation: AgentConversation) {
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
          const previous = this.videoEntries.get(videoKey);
          if (!previous) throw new Error("找不到课堂总结历史");
          const entry = { ...previous, unread: conversation.unread, title: conversation.title, courseId: conversation.courseId,
            canvasModelProfile: conversation.canvasModelProfile, nativeSessionId: conversation.nativeSessionId,
            manualTitle: conversation.manualTitle, titleSyncPending: conversation.titleSyncPending, nativeTitle: conversation.nativeTitle,
            messages: conversation.messages, savedAt: conversation.updatedAt };
          if (!await writeSummaryCache(entry, storage.account)) throw new Error("无法更新课堂总结历史");
          if (storage === this.storage) this.videoEntries.set(videoKey, entry);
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

  markRead(id: string) {
    const chat = this.conversation(id);
    if (!chat?.unread || this.removingId === id || this.state.managingData || isAccountTransitioning()) return;
    return this.save({ ...chat, unread: false });
  }

  private saveMessages(conversation: AgentConversation, update?: Partial<Pick<AgentConversation, "title" | "courseId" | "nativeTitle" | "manualTitle" | "titleSyncPending">>) {
    const latest = this.conversation(conversation.id);
    const metadata = latest && { title: latest.title, courseId: latest.courseId, manualTitle: latest.manualTitle,
      titleSyncPending: latest.titleSyncPending, nativeTitle: latest.nativeTitle };
    return this.save({ ...conversation, ...metadata, ...update });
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
    for (const runtime of new Set([this.active, this.draft, this.sidebarRuntime, ...this.prefilledDrafts.values(), ...this.runtimes.values()])) {
      if (runtime) this.closeExternalSession(runtime);
    }
    this.sidebarRuntime = undefined;
    this.prefilledDrafts.clear();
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

  // A split Agents pane also serves as the companion for the other page.
  // Reopening the drawer should resume that editor without consuming pending drops.
  rememberCompanion = () => {
    if (!this.navigationBlocked && !this.state.managingData) this.sidebarRuntime = this.active;
  };

  sidebarIsActive = () => this.sidebarRuntime === this.active;

  sidebarConversationId = () => this.sidebarRuntime?.view.currentId;

  removeSidebarReference = (id: string) =>
    super.update({ sidebarPending: this.state.sidebarPending.filter((reference) => reference.id !== id) });

  openSidebar = (reference?: AgentReference) => {
    if (isAccountTransitioning()) return;
    const runtime = this.sidebarRuntime;
    if (!runtime || !this.alive(runtime) || (this.removingId && this.removingId === runtime.view.currentId)) {
      if (reference) super.update({ sidebarPending: mergeDraftReferences(this.state.sidebarPending, [reference]) });
      void this.loadHistory();
      return;
    }
    this.activate(runtime, { sidebar: true, reference });
    void this.prepare();
  };

  openReferenceDraft = async (reference: AgentReference, sidebar = false) => {
    const generation = this.generation;
    await this.loadHistory();
    if (this.generation !== generation || this.navigationBlocked || this.state.managingData) return false;
    this.newConversation(undefined, { sidebar, reference, preservePending: true });
    return true;
  };

  openSidebarQuestion = async (reference: AgentReference, reuse: "matchingCourse" | "active" | "visible" | "draft" = "matchingCourse") => {
    const generation = this.generation;
    await this.loadHistory();
    if (this.generation !== generation || this.navigationBlocked || this.state.managingData) return "unavailable";
    const courseId = canvasReferenceCourseId(reference);
    const runtime = reuse === "draft" ? undefined : reuse === "visible" ? this.active : this.sidebarRuntime;
    const chat = this.conversation(runtime?.view.currentId);
    const matchesCourse = (boundCourse?: number | null) => !courseId || boundCourse == null || boundCourse === courseId;
    if (runtime && this.alive(runtime)
      && (!chat || chat.id !== this.removingId) && (reuse === "active" || matchesCourse(chat?.courseId ?? runtime.view.draftCourseId))) {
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
    const runtime = this.active;
    const { draftReferences, input, draftInstruction, draftGenerateVideoTopics } = runtime.view;
    const remaining = draftReferences.filter(reference => reference.id !== id);
    if (remaining.length === draftReferences.length) return;
    const summary = !!runtime.draftKey || draftInstruction !== undefined || draftGenerateVideoTopics !== undefined;
    if (!summary || referencedRecordings(remaining).length) {
      this.update({ draftReferences: remaining });
      return;
    }

    // Forget the per-recording draft so the next Summary click starts with
    // its recordings attached. Never overwrite an unrelated unsent message.
    if (runtime.draftKey) {
      this.prefilledDrafts.delete(runtime.draftKey);
      runtime.draftKey = undefined;
      runtime.summaryKind = undefined;
      if (!hasDraftContent(this.draft)) this.draft = runtime;
    }
    this.update({
      draftReferences: remaining, draftInstruction: undefined, draftGenerateVideoTopics: undefined,
      input: input.startsWith(VIDEO_SUMMARY_REQUEST) ? input.slice(VIDEO_SUMMARY_REQUEST.length).trimStart() : input,
    });
  };

  hasUnsentDraft = () => hasDraftContent(this.draft);

  private openDraft(provider: AgentProvider, selection?: SidebarSelection, draftKey?: string,
    initial?: Pick<ConversationView, "input" | "draftReferences" | "draftCourseId"> & VideoSummaryDraftOptions & Pick<ConversationRuntime, "summaryKind">,
    previous: ConversationRuntime | undefined = draftKey ? this.prefilledDrafts.get(draftKey) : this.draft) {
    if (previous?.view.provider === provider) {
      this.activate(previous, selection);
      return;
    }
    const view = createConversationView(provider);
    if (provider === "canvas") view.canvasModelProfile = this.preferredCanvasModelProfile();
    const { summaryKind, ...draft } = initial ?? {};
    if (!previous && initial) Object.assign(view, draft);
    if (previous) {
      view.input = previous.view.input;
      view.draftReferences = previous.view.draftReferences;
      view.draftCourseId = previous.view.draftCourseId;
      view.draftInstruction = previous.view.draftInstruction;
      view.draftGenerateVideoTopics = previous.view.draftGenerateVideoTopics;
      previous.disposed = true;
      this.closeExternalSession(previous);
    }
    const runtime = { view, epoch: this.generation, draftKey, summaryKind: previous?.summaryKind ?? summaryKind };
    if (draftKey) this.prefilledDrafts.set(draftKey, runtime);
    else if (previous === this.draft) this.draft = runtime;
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
    if (this.active.view.currentId || this.blocked || provider === this.active.view.provider) return;
    this.openDraft(provider, { sidebar, preservePending: this.active !== this.draft }, this.active.draftKey, undefined, this.active);
    return this.savePreferences({ ...this.preferences, provider });
  };

  selectConversation = async (id: string, selection?: SidebarSelection) => {
    if (this.navigationBlocked || this.removingId === id) return;
    const item = this.conversation(id);
    if (!item) return;
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      runtime = { view: createConversationView(item.provider, item), epoch: this.generation };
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
    const renamed = { ...item, title: title.trim().slice(0, 120), manualTitle: true, titleSyncPending: !!item.nativeSessionId };
    await this.save(renamed);
    if (runtime?.externalId && runtime.view.details?.canSetTitle && !runtime.view.loading) {
      await this.syncNativeTitle(runtime, renamed);
    }
  };

  private async syncNativeTitle(runtime: ConversationRuntime, conversation: AgentConversation) {
    if (!runtime.externalId || !conversation.titleSyncPending) return;
    try {
      const title = await invoke<string>("set_external_agent_title", { id: runtime.externalId, title: conversation.title });
      const latest = this.conversation(conversation.id);
      if (this.alive(runtime) && latest?.title === conversation.title) {
        await this.save({ ...latest, title, nativeTitle: title, titleSyncPending: false });
      }
    } catch (error) {
      if (this.alive(runtime)) this.patch(runtime, { nativeHistoryNotice: "原生会话标题同步失败：" + String(error) });
    }
  }

  setConversationCourse = async (id: string, courseId: number | null) => {
    const item = this.conversation(id);
    if (!item || this.navigationBlocked || this.state.managingData || this.removingId === id) return;
    if (courseId !== null && !validCourseId(courseId)) return;
    await this.save({ ...item, courseId });
  };

  setDraftCourse = (courseId: number | null) => {
    if (this.active.view.currentId || this.navigationBlocked || this.state.managingData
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
    await this.saveMessages({ ...conversation, messages: next },
      accept ? {
        ...(update.title !== undefined && { title: update.title, manualTitle: true, titleSyncPending: !!conversation.nativeSessionId }),
        ...(update.unbindCourse ? { courseId: null } : update.courseId !== undefined ? { courseId: update.courseId } : {}),
      } : undefined);
    if (accept && update.title !== undefined && runtime.view.details?.canSetTitle) {
      const renamed = this.conversation(conversation.id);
      if (renamed) await this.syncNativeTitle(runtime, renamed);
    }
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
    if (active?.nativeSessionId) await this.writes.get(active.id);
    if (!this.alive(runtime)) return;
    const id = await invoke<string>("start_external_agent", {
      provider, nativeSessionId: active?.nativeSessionId ?? null,
      ...(active?.nativeSessionId && { conversationId: active.id }),
    });
    if (!this.alive(runtime)) {
      void invoke("close_external_agent", { id }).catch(() => undefined);
      return;
    }
    runtime.externalId = id;
    let details = await invoke<AgentDetails>("prepare_external_agent", { id });
    const replay = details.history;
    delete details.history;
    if (this.alive(runtime) && active?.nativeSessionId) {
      const latest = this.conversation(active.id);
      if (latest) {
        const merged = replay && mergeNativeHistory(latest.messages, replay);
        runtime.nativeHistoryStatus = merged ? merged.conflict ? "conflict" : "available" : "unavailable";
        const nativeTitle = details.nativeTitle || undefined;
        const autoTitle = configStore.getState().config.data?.agent_auto_title ?? true;
        const nativeOwnsTitle = latest.nativeTitle === latest.title && !latest.titleSyncPending;
        const useTitle = nativeTitle && !latest.titleSyncPending && (nativeOwnsTitle && !!latest.manualTitle || autoTitle && !latest.manualTitle
          && (latest.manualTitle === false || nativeOwnsTitle || latest.title === defaultTitle(latest.messages[0]?.content ?? "") || !latest.messages.length));
        const next = { ...latest, ...(merged && !merged.conflict && { messages: merged.messages,
          ...(merged.messages.length > latest.messages.length && { updatedAt: new Date().toISOString() }) }),
          ...(useTitle && { title: nativeTitle }), ...(nativeTitle && { nativeTitle }) };
        this.patch(runtime, { nativeHistoryNotice: merged?.conflict ? "原生会话历史与本地记录存在差异，保留了本地记录。" : undefined });
        if (next.title !== latest.title || next.nativeTitle !== latest.nativeTitle || next.messages.length !== latest.messages.length
          || next.messages.some((message, index) => message !== latest.messages[index])) {
          await this.save(next);
          if (!runtime.view.loading) this.patch(runtime, { messages: next.messages });
        }
        if (details.canSetTitle && next.titleSyncPending) await this.syncNativeTitle(runtime, next);
      }
    }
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
    return id;
  }

  prepare = async () => {
    const runtime = this.active;
    if (this.blocked || runtime.connectionTask || runtime.externalId || runtime.view.provider === "canvas") return;
    try {
      await this.connect(runtime);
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
      const id = runtime.externalId ?? await this.connect(runtime);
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

  refreshNativeHistory = async () => {
    const runtime = this.active;
    if (this.blocked || runtime.view.connecting || !this.conversation(runtime.view.currentId)?.nativeSessionId) return;
    this.patch(runtime, { configuring: true, nativeHistoryNotice: undefined });
    try {
      await this.closeExternalSession(runtime);
      if (!this.alive(runtime)) return;
      await this.connect(runtime);
      if (this.alive(runtime) && runtime.nativeHistoryStatus === "unavailable") {
        this.patch(runtime, { nativeHistoryNotice: "当前 Agent 未返回原生会话历史，可继续在此会话中对话。" });
      }
    } catch (error) {
      if (this.alive(runtime)) {
        this.closeExternalSession(runtime);
        this.patch(runtime, { details: undefined, connectionError: String(error) });
      }
    } finally {
      this.patch(runtime, { configuring: false });
      this.releaseInactive(runtime);
    }
  };

  stop = async () => {
    const runtime = this.active;
    const canvas = runtime.view.provider === "canvas";
    const id = canvas ? runtime.canvasTurnId : runtime.externalId;
    if (!id || !runtime.view.canStop) return;
    runtime.stopping = true;
    this.patch(runtime, { canStop: false });
    this.report(runtime, canvas ? "正在停止 Canvas Agent…" : "正在停止外部 Agent…");
    try {
      if (canvas) await invoke("stop_canvas_agent", { requestId: id });
      else await invoke("stop_external_agent", { id });
    } catch {
      if (this.alive(runtime) && (canvas ? runtime.canvasTurnId : runtime.externalId) === id && runtime.view.loading) {
        runtime.stopping = false;
        this.patch(runtime, { canStop: true });
        this.report(runtime, "停止未成功，请重试。");
      }
    }
  };

  // Keep the player in control of the subtitle track. The conversation owns
  // progress, stop and history even when its player has been unmounted.
  beginProofread = async (requestId: string, key: string, reference: AgentReference, title: string, account?: string) => {
    const epoch = this.generation;
    await this.loadHistory();
    if (epoch !== this.generation || this.state.managingData || isAccountTransitioning()
        || (account && this.storage && account !== this.storage.account)) throw new Error("账号或数据正在切换，请稍后重试");
    if (this.state.conversations.some(chat => chat.proofreadKey === key && this.state.runningIds.includes(chat.id))) {
      throw new Error("本节已有任务进行中，请打开精校记录");
    }
    const prompt = "精校本节字幕，按需查阅本课资料核对术语。";
    const user = aiMessage("user", prompt, { references: [reference] });
    const chat: AgentConversation = {
      id: requestId, provider: "canvas", title, courseId: singleCanvasCourse([reference]), proofreadKey: key,
      proofreadAt: user.createdAt, updatedAt: user.createdAt, messages: [user],
    };
    const runtime: ConversationRuntime = { view: createConversationView("canvas", chat), epoch };
    runtime.canvasTurnId = requestId;
    runtime.stopping = false;
    this.runtimes.set(chat.id, runtime);
    this.upsert(chat);
    const startedAt = Date.now();
    const pending = aiMessage("assistant", "", { pending: true });
    let activities: CanvasAgentActivity[] = [];
    this.patch(runtime, { messages: [...chat.messages, pending], loading: true, canStop: true,
      progress: { startedAt, lastActivityAt: startedAt, steps: ["正在准备字幕精校"] } });
    return {
      event: (event: AgentEvent) => {
        if (!this.alive(runtime) || runtime.canvasTurnId !== requestId) return;
        if (event.type === "status" && !runtime.stopping) this.report(runtime, event.text);
        const next = updateActivities(activities, event);
        if (next === activities) return;
        activities = next;
        this.patch(runtime, { messages: [...chat.messages, { ...pending, activities }] });
        if (event.type === "tool" && !runtime.stopping) this.report(runtime, toolProgress(event.tool));
      },
      finish: async (content: string, outcome: "success" | "error" | "cancelled") => {
        if (!this.alive(runtime) || runtime.canvasTurnId !== requestId) return;
        runtime.canvasTurnId = undefined;
        const reply = aiMessage("assistant", content, { proofread: true, activities: finishActivities(activities), error: outcome === "error",
          stopped: outcome === "cancelled", stopSource: outcome === "cancelled" ? "app" : undefined });
        const messages = [...chat.messages, reply];
        this.patch(runtime, { messages, loading: false, canStop: false, progress: undefined });
        await this.saveMessages({ ...chat, messages, unread: outcome !== "cancelled", updatedAt: reply.createdAt });
        this.releaseInactive(runtime);
      },
    };
  };

  private subtitleListeners = new Set<(event: SubtitleUpdate) => void>();

  subscribeSubtitles = (listener: (event: SubtitleUpdate) => void) => {
    this.subtitleListeners.add(listener);
    return () => { this.subtitleListeners.delete(listener); };
  };

  private report(runtime: ConversationRuntime, step: string) {
    const progress = runtime.view.progress;
    if (!progress) return;
    if (runtime.view.interactions.length && !runtime.stopping) step = "等待你的回复…";
    const steps = progress.steps[progress.steps.length - 1] === step ? progress.steps : [...progress.steps.slice(-3), step];
    this.patch(runtime, { progress: { ...progress, lastActivityAt: Date.now(), steps } });
  }

  send = async (content: string, autoTitle = true, replacingPromptId?: string) => {
    const runtime = this.active;
    const initial = this.conversation(runtime.view.currentId);
    const { provider, canvasModelProfile, draftReferences, draftInstruction, draftGenerateVideoTopics } = runtime.view;
    const lastPrompt = runtime.view.messages[runtime.view.messages.length - 2];
    const lastReply = runtime.view.messages[runtime.view.messages.length - 1];
    const replacing = replacingPromptId !== undefined;
    if (replacing && (lastReply?.proofread || lastReply?.proofreadSteps || provider !== "canvas" || !initial || this.removingId === initial.id
      || lastPrompt?.role !== "user" || lastPrompt.id !== replacingPromptId
      || lastReply?.role !== "assistant" || lastReply.pending)) return;
    let previousMessages = replacing ? runtime.view.messages.slice(0, -2) : runtime.view.messages;
    const attached = replacing ? lastPrompt?.references ?? [] : draftReferences;
    const generateRecordingTopics = replacing ? lastPrompt?.generateRecordingTopics : draftGenerateVideoTopics;
    const topicKeys = generateRecordingTopics ? recordingTopicKeys(attached) : [];
    const prompt = replacing ? content.trim()
      : [content.trim(), draftInstruction?.trim(), topicKeys.length ? RECORDING_TOPIC_PROMPT : undefined].filter(Boolean).join("\n\n");
    if (this.blocked || (!prompt && !attached.length)) return;
    const turnOptions = topicKeys.length ? { recordingTopicKeys: topicKeys } : {};
    const storage = this.storage;
    const needsConnection = provider !== "canvas" && (!!runtime.connectionTask || !runtime.externalId);
    runtime.stopping = false;
    let user = aiMessage("user", prompt, { ...(attached.length && { references: attached }),
      ...(topicKeys.length && { generateRecordingTopics: true }) });
    const pending = aiMessage("assistant", "", { pending: true });
    let messages = [...previousMessages, user];
    let response = "";
    let activities: CanvasAgentActivity[] = [];
    let completedInteractions: AgentInteractionRecord[] = [];
    const references = new Map<string, AgentReference>();
    let referenceList: AgentReference[] = [];
    const collectReferences = (items: readonly AgentReference[]) => {
      for (const item of items) if (!references.has(item.id)) references.set(item.id, item);
      if (referenceList.length !== references.size) referenceList = [...references.values()];
    };
    let stopped: boolean;
    let stopSource: CanvasAgentChatMessage["stopSource"];
    let artifacts: AgentArtifacts | undefined;
    let nativeTitle: string | undefined;
    const startedAt = Date.now();
    let conversation: AgentConversation = initial ?? {
      id: crypto.randomUUID(), title: defaultTitle(content.trim() || attached[0]?.label || ""),
      provider, updatedAt: user.createdAt, messages: [],
      manualTitle: false,
      courseId: runtime.view.draftCourseId,
      ...(provider === "canvas" && { canvasModelProfile }),
      ...(runtime.summaryKind && { summaryKind: runtime.summaryKind }),
    };
    this.runtimes.set(conversation.id, runtime);
    if (runtime === this.draft) this.draft = undefined;
    if (runtime.draftKey) {
      this.prefilledDrafts.delete(runtime.draftKey);
      runtime.draftKey = undefined;
    }
    if (!initial) this.upsert(conversation);
    this.patch(runtime, {
      currentId: conversation.id,
      ...(!replacing && {
        input: runtime.view.input.trim() === content.trim() ? "" : runtime.view.input, draftReferences: [],
        draftInstruction: undefined, draftGenerateVideoTopics: undefined,
      }),
      messages: [...messages, pending], loading: true, canStop: false, connectionError: undefined,
      progress: {
        startedAt, lastActivityAt: startedAt,
        steps: [provider === "canvas" ? "正在分析 Canvas 数据…"
          : needsConnection ? `正在连接 ${EXTERNAL_AGENT_NAMES[provider]}…` : "正在发送消息…"],
      },
    });
    try {
      let id = runtime.externalId;
      if (needsConnection) {
        id = await this.connect(runtime);
        if (!id || !this.alive(runtime)) return;
        if (initial) {
          const synced = this.conversation(initial.id);
          if (synced) {
            conversation = synced;
            previousMessages = synced.messages;
            messages = [...previousMessages, user];
            this.patch(runtime, { messages: [...messages, pending] });
          }
        }
        this.report(runtime, "正在发送消息…");
      }
      conversation = {
        ...conversation, nativeSessionId: runtime.view.details?.nativeSessionId ?? conversation.nativeSessionId,
        updatedAt: user.createdAt, messages,
      };
      await this.saveMessages(conversation);
      if (!this.alive(runtime)) return;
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
          messages: [...messages, { ...pending, content: response, activities, interactions: completedInteractions, references: referenceList }],
          progress: progress && { ...progress, lastActivityAt },
        });
      };
      const source = conversation.proofreadKey && messages[0]?.references?.find(
        ref => ref.kind === "video" && ref.recordingKey === conversation.proofreadKey);
      const proofreadTarget = source && source.kind === "video"
        ? { scope: source.scope, recordingKey: source.recordingKey, canvasCourseId: source.canvasCourseId } : undefined;
      const onEvent = new Channel<AgentEvent>();
      onEvent.onmessage = (event) => {
        if (!this.alive(runtime) || !runtime.view.loading) return;
        if (event.type === "subtitle_update") {
          if (event.key === proofreadTarget?.recordingKey) {
            conversation = { ...conversation, proofreadAt: new Date().toISOString() };
            this.subtitleListeners.forEach(listener => listener(event));
          }
          return;
        }
        if (event.type === "interaction") {
          const { id, message, schema, approval } = event;
          const interaction = { id, message, schema, approval };
          this.patch(runtime, { interactions: [...runtime.view.interactions.filter(({ id }) => id !== interaction.id), interaction] });
          this.report(runtime, "等待你的回复…");
          return;
        }
        if (event.type === "interaction_closed") {
          const request = runtime.view.interactions.find(({ id }) => id === event.id);
          if (request) completedInteractions = [...completedInteractions, { ...request, response: event.response }];
          this.patch(runtime, { interactions: runtime.view.interactions.filter(({ id }) => id !== event.id) });
          if (!runtime.view.interactions.length && !runtime.stopping) this.report(runtime, "正在继续处理…");
          publish();
          return;
        }
        if (event.type === "ready") {
          if (!runtime.stopping) this.patch(runtime, { canStop: true });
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
          if (firstText && provider === "canvas" && !runtime.stopping) this.report(runtime, "正在生成回复…");
        }
        activities = updateActivities(activities, event);
        if (event.type === "tool" && provider === "canvas" && !runtime.stopping) this.report(runtime, toolProgress(event.tool));
        if (event.type === "references") collectReferences(event.references);
        if ((event.type === "text" && !firstText) || event.type === "reasoning") {
          frame ??= requestAnimationFrame(publish);
        } else {
          publish();
        }
      };
      const initialMetadata: InitialMetadata | undefined = !replacing && previousMessages.length === 0 && messages.length === 1
        ? { title: autoTitle && !runtime.manualTitle && !conversation.manualTitle, course: this.conversation(conversation.id)?.courseId === undefined } : undefined;
      try {
        const historyAccess = await this.conversationHistoryAccess(messages, conversation.id);
        if (!this.alive(runtime)) return;
        if (provider === "canvas") {
          const payload = aiPayload(messages.map((item) => {
            const sources = item.role === "user" ? item.references
              : item.references?.filter(({ id }) => item.content.includes(`#ref=${id}`));
            return { ...item, content: referencePrompt(item.content, sources, item.role) };
          }));
          runtime.canvasTurnId = pending.id;
          const result = await invoke<CanvasAgentReply>("canvas_agent_chat", {
            requestId: pending.id, messages: payload, onEvent, ...turnOptions, ...(proofreadTarget && { proofreadTarget }),
            ...(canvasModelProfile && { modelProfile: canvasModelProfile }), ...(historyAccess && { historyAccess }),
          });
          response = result.text;
          artifacts = result.artifacts;
          collectReferences(result.references);
          stopped = result.stopped === true;
          if (stopped && runtime.stopping) stopSource = "app";
        } else {
          const result = await invoke<AgentTurnResult>("prompt_external_agent", {
            id, prompt: referencePrompt(user.content, user.references), onEvent, ...turnOptions, ...(initialMetadata && { initialMetadata }),
            ...(historyAccess && { historyAccess }),
          });
          if (!this.alive(runtime)) return;
          response = result.text;
          artifacts = result.artifacts;
          activities = result.activities;
          collectReferences(result.references);
          stopped = result.stopped;
          stopSource = result.stopSource;
          nativeTitle = result.nativeTitle || undefined;
          if (result.nativeTurnId) {
            user = { ...user, nativeTurnId: result.nativeTurnId };
            messages = [...previousMessages, user];
          }
          if (result.sessionEnded) this.closeExternalSession(runtime);
        }
      } finally {
        cancelPaint();
        onEvent.onmessage = () => {};
        if (provider === "canvas") {
          runtime.canvasTurnId = undefined;
          this.patch(runtime, { canStop: false });
        }
      }
      if (!this.alive(runtime)) return;
      const proposed = !stopped && validConversationUpdate(artifacts?.update) ? artifacts.update : undefined;
      const answer = response || (stopped ? "" : EMPTY_REPLY);
      const reply = {
        ...pending, content: answer, activities: finishActivities(activities), interactions: completedInteractions, pending: false, stopped,
        references: referenceList, stopSource, conversationUpdate: initialMetadata ? undefined : proposed,
      };
      const final = [...messages, reply];
      const restore = !replacing && stopped && !response && !activities.length && !runtime.view.input.trim();
      this.patch(runtime, { messages: final,
        ...(restore ? { input: content, draftInstruction, draftGenerateVideoTopics,
          draftReferences: mergeDraftReferences(runtime.view.draftReferences, attached) } : {}),
      });
      const metadata: Partial<Pick<AgentConversation, "title" | "courseId" | "nativeTitle" | "titleSyncPending">> = {};
      if (!stopped && initialMetadata && response.trim()) {
        if (initialMetadata.title && !runtime.manualTitle && !conversation.manualTitle && (nativeTitle || proposed?.title)) {
          metadata.title = nativeTitle || proposed?.title;
          if (!nativeTitle && conversation.nativeSessionId && runtime.view.details?.canSetTitle) metadata.titleSyncPending = true;
        }
        if (initialMetadata.course && this.conversation(conversation.id)?.courseId === undefined) {
          metadata.courseId = proposed?.courseId ?? singleCanvasCourse([...attached, ...referenceList]);
        }
      }
      if (nativeTitle) {
        metadata.nativeTitle = nativeTitle;
        if (!stopped && autoTitle && !conversation.manualTitle && !runtime.manualTitle && conversation.nativeTitle === conversation.title) metadata.title = nativeTitle;
      }
      await this.saveMessages({ ...conversation, messages: final, unread: !stopped }, metadata);
      const saved = this.conversation(conversation.id);
      if (saved?.titleSyncPending && runtime.view.details?.canSetTitle && this.alive(runtime)) {
        await this.syncNativeTitle(runtime, saved);
      }
      const recordingTopics = artifacts?.recordingTopics;
      if (!stopped && response.trim() && topicKeys.length && recordingTopics && storage && storage === this.storage && this.alive(runtime)) {
        const index = videoTopicIndex.forAccount(storage.account);
        const results = await Promise.allSettled(topicKeys.flatMap((key) => {
          const topic = recordingTopics[key];
          return validVideoTopic(topic) ? [index.set(key, { topic, policy: "agent-conversation-topic-v1" })] : [];
        }));
        if (this.alive(runtime) && results.some((result) => result.status === "rejected")) {
          super.update({ historyError: "部分课堂主题未能保存，可从视频中心重新发起总结。" });
        }
      }
    } catch (error) {
      if (!this.alive(runtime)) return;
      if (provider !== "canvas") this.closeExternalSession(runtime);
      const detail = (provider === "canvas" ? "Canvas Agent" : "外部 Agent") + " 调用失败："
        + (conversation.summaryKind === "videoSummary" ? videoErrorMessage(error) : String(error));
      if (provider !== "canvas" && !conversation.nativeSessionId) {
        this.patch(runtime, { messages: messages.slice(0, -1), input: runtime.view.input || content,
          draftInstruction, draftGenerateVideoTopics,
          draftReferences: mergeDraftReferences(runtime.view.draftReferences, attached), connectionError: detail });
      } else {
        const final = [...messages, {
          ...pending, content: [response, detail].filter(Boolean).join("\n\n"),
          activities: finishActivities(activities), interactions: completedInteractions, pending: false, error: true,
          references: referenceList,
        }];
        this.patch(runtime, { messages: final });
        await this.saveMessages({ ...conversation, messages: final, unread: true });
      }
    } finally {
      this.patch(runtime, { loading: false, canStop: false, progress: undefined, interactions: [] });
      this.releaseInactive(runtime);
    }
  };
}

function restoreSourceReferences(messages: CanvasAgentChatMessage[], references: readonly AgentReference[]) {
  if (!references.length || !messages.length) return messages;
  const first = messages[0];
  if (first.role === "user") {
    const restored = mergeDraftReferences(first.references ?? [], references);
    return restored.length === (first.references?.length ?? 0) ? messages : [{ ...first, references: restored }, ...messages.slice(1)];
  }
  return [{ ...aiMessage("user", "", { references: [...references] }), id: `${first.id}:sources`, createdAt: first.createdAt }, ...messages];
}

function videoConversation(entry: VideoSummaryCache): AgentConversation {
  const courseId = storedCanvasCourseId(entry, summaryCourseIds(entry.namespace).canvasId ?? null);
  return { id: videoSummaryId(entry.key), videoSummaryKey: entry.key, unread: entry.unread, title: entry.title, provider: entry.provider ?? "canvas",
    nativeSessionId: entry.nativeSessionId, manualTitle: entry.manualTitle, titleSyncPending: entry.titleSyncPending, nativeTitle: entry.nativeTitle,
    videoSummaryNamespace: entry.namespace, courseId, canvasModelProfile: entry.canvasModelProfile,
    updatedAt: entry.savedAt, messages: restoreSourceReferences(entry.messages,
      [...videoSummaryReferences(entry.namespace, entry.scopes).values()]) };
}

function toolProgress(tool: CanvasAgentToolCall) {
  return tool.status === "running" ? tool.label + "…" : "正在处理查询结果…";
}

function updateActivities(activities: CanvasAgentActivity[], event: AgentEvent): CanvasAgentActivity[] {
  let activity: CanvasAgentActivity;
  switch (event.type) {
    case "reasoning": {
      const previous = activities.find(item => item.id === event.id);
      activity = { kind: "reasoning", id: event.id, text: (previous?.kind === "reasoning" ? previous.text : "") + event.text };
      break;
    }
    case "plan":
      if (!event.steps.length && !activities.some(item => item.kind === "plan")) return activities;
      activity = { kind: "plan", id: "plan", steps: event.steps };
      break;
    case "tool":
      activity = { kind: "tool", ...event.tool };
      break;
    case "subagent":
      if (event.replaces) activities = activities.filter(item => item.id !== event.replaces);
      activity = { kind: "subagent", ...event.subagent };
      break;
    default:
      return activities;
  }
  const index = activities.findIndex(item => item.id === activity.id);
  if (index < 0) return [...activities, activity];
  return activities.map((item, i) => i === index ? activity : item);
}

function finishActivities(activities: CanvasAgentActivity[]): CanvasAgentActivity[] {
  return activities.map((item) => (item.kind === "tool" || item.kind === "subagent") && item.status === "running"
    ? { ...item, status: "interrupted" }
    : item);
}

export const canvasAgentSession = new CanvasAgentSession();
