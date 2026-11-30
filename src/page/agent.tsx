import AddRoundedIcon from "@mui/icons-material/AddRounded";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import NorthWestRoundedIcon from "@mui/icons-material/NorthWestRounded";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import AttachFileRoundedIcon from "@mui/icons-material/AttachFileRounded";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SchoolOutlinedIcon from "@mui/icons-material/SchoolOutlined";
import MemoryRoundedIcon from "@mui/icons-material/MemoryRounded";
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, IconButton, InputBase, List, ListItemButton, ListItemIcon, ListItemText,
  Menu, MenuItem, Select, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Components } from "react-markdown";
import { Link as RouterLink, useInRouterContext } from "react-router-dom";

import BasicLayout from "../components/layout";
import AgentTurnActivity from "../components/agent_turn_activity";
import AgentReferencePanel, { type ReferenceWindow } from "../components/agent_reference_panel";
import AgentReferencePicker from "../components/agent_reference_picker";
import AgentConversationPicker from "../components/agent_conversation_picker";
import AgentModelMenu from "../components/agent_model_menu";
import MarkdownContent from "../components/markdown_content";
import InlineCitation from "../components/inline_citation";
import SummaryDraftControls from "../components/summary_draft_controls";
import VideoSummarySources from "../components/video_summary_sources";
import { videoSummaryMarkdownComponents } from "../components/video_summary_citations";
import AgentProviderIcon, { AgentConversationProvider, AgentConversationTitle } from "../components/agent_provider_icon";
import { useAccountTransitioning } from "../lib/account_transition";
import { useAISession } from "../lib/ai_session_store";
import { conversationSummaryKind, fileSummaryOpening, fileSummarySuggestions, SUMMARY_KIND_LABELS, summaryTitleWithoutCourse,
  videoSummaryReferences } from "../lib/agent_summaries";
import { summaryAccount, withSummaryModelIdentity } from "../lib/video_summary_cache";
import { videoSummaryModelIdentity, videoSummaryOptions } from "../lib/video_summary_config";
import {
  canvasAgentSession as session,
  type AgentConversation, type AgentProvider, type ReplyProgress,
} from "../lib/canvas_agent_session";
import { externalAgentEnabled, EXTERNAL_AGENT_NAMES, type ExternalAgentProvider } from "../lib/external_agents";
import { useConfigSelector } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import { DEFAULT_LLM_BASE_URL, normalizeLlmModel } from "../lib/llm_config";
import type { CanvasAgentChatMessage } from "../lib/model";
import { referenceAttachmentKey, referenceWindowKey, resolveReferenceLink, type AgentReference } from "../lib/agent_references";
import { useAgentCourses } from "../lib/use_agent_courses";
import { validConversationUpdate } from "../lib/agent_presentation";

const AGENT_NAMES: Record<AgentProvider, string> = { canvas: "Canvas Agent", ...EXTERNAL_AGENT_NAMES };
const UNBOUND_COURSE = "unbound";

function courseSelection(courseId?: number | null) {
  return courseId?.toString() ?? UNBOUND_COURSE;
}

function missingCourseLabel(courseId: number) {
  return `Canvas 课程 ${courseId}`;
}
const SUGGESTIONS = [
  "列出当前课程，并标出最需要关注的几门。",
  "整理未来 7 天截止的作业。",
  "总结我还没提交的作业。",
];

const chatWidth = 760;
const defaultModelLabel = "CLI 默认";
const controlSx = {
  minWidth: 0, minHeight: 28, borderRadius: "999px", color: "text.secondary",
  fontSize: "0.8125rem", fontWeight: 600, lineHeight: 1.5,
  "&:not(.Mui-disabled):hover, &.Mui-focused, &.Mui-focusVisible": { bgcolor: "action.hover" },
} as const;
const controlIconSx = { fontSize: 18, flexShrink: 0 } as const;
const controlContentSx = { display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 } as const;
const iconButtonSx = { ...controlSx, width: 28, p: 0 } as const;
const labelButtonSx = { ...controlSx, gap: 0.75, px: 0.75, py: 0.25, maxWidth: "100%" } as const;
const modelLabelSx = { minWidth: 0, overflowWrap: "anywhere", whiteSpace: "normal", userSelect: "none" } as const;
const selectControlSx = {
  ...controlSx, maxWidth: "100%",
  "& .MuiSelect-select.MuiSelect-select": { px: 0.75, py: 0.25, borderRadius: "inherit" },
  "& .MuiSelect-icon": { display: "none" },
} as const;
const iconSelectSx = {
  ...selectControlSx, width: 28, height: 28, flexShrink: 0,
  "& .MuiSelect-select.MuiSelect-select.MuiSelect-select": {
    p: 0, width: "100%", height: "100%", boxSizing: "border-box", borderRadius: "inherit", display: "grid", placeItems: "center",
  },
} as const;
const optionTextSlots = { primary: { variant: "body2" }, secondary: { variant: "caption", component: "div" } } as const;
const modelMenuProps = { slotProps: { paper: { sx: { maxWidth: "calc(100vw - 32px)", userSelect: "none" } } } };
const effortMenuProps = { slotProps: { list: { sx: { py: 0.5 } } } };
const draftAgentSelectSx = {
  ...selectControlSx,
  "& .MuiSelect-select.MuiSelect-select": { pl: 0.75, pr: 3, py: 0.25, borderRadius: "inherit" },
  "& .MuiSelect-icon": { fontSize: 17, right: 3 },
};

const ReferenceContext = createContext<{
  references: ReadonlyMap<string, AgentReference>; open: (reference: AgentReference) => void;
} | null>(null);

function ReferenceLink({ href, children }: { href: string; children: React.ReactNode }) {
  const context = useContext(ReferenceContext);
  const reference = context && resolveReferenceLink(href, context.references);
  if (!context || !reference) return <>{children}</>;
  return <InlineCitation title={reference.label} onClick={() => context.open(reference)}>{children}</InlineCitation>;
}

const replyMarkdown: Components = {
  a: ({ node: _node, href, children, ...props }) => href?.startsWith("#ref=")
    ? <ReferenceLink href={href}>{children}</ReferenceLink> : <a href={href} {...props}>{children}</a>,
  table: ({ children }: { children?: React.ReactNode }) => (
    <Box sx={{
      overflowX: "auto",
      "& table": { minWidth: "min(100%, 420px)", borderCollapse: "collapse", textAlign: "left" },
      "& th, & td": { py: 0.65, pr: 2, borderBottom: 1, borderColor: "divider", verticalAlign: "top" },
    }}>
      <table>{children}</table>
    </Box>
  ),
};

function ReplyActivity({ progress, canStop }: { progress: ReplyProgress; canStop: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const current = progress.steps[progress.steps.length - 1];
  const elapsed = Math.max(0, Math.floor((now - progress.startedAt) / 1000));
  const quiet = Math.floor((now - progress.lastActivityAt) / 1000);
  return (
    <Stack spacing={0.5} sx={{ py: 0.75 }}>
      <Stack direction="row" spacing={1.25} alignItems="center">
        <CircularProgress size={14} aria-hidden="true" />
        <Typography variant="body2" role="status" color="text.secondary">{current}</Typography>
        <Typography variant="caption" color="text.secondary" aria-hidden="true" sx={{ fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
          {elapsed} 秒
        </Typography>
      </Stack>
      {canStop && quiet >= 45 && (
        <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>
          已 {quiet} 秒未收到更新。可以继续等待，或停止后在当前会话重试。
        </Typography>
      )}
    </Stack>
  );
}

const AssistantText = memo(function AssistantText({ content, components, fileSummary, pending }: {
  content: string; components?: Components; fileSummary?: boolean; pending?: boolean;
}) {
  return <MarkdownContent components={components ?? replyMarkdown} recoverWrappedMath recoverCjkStrong={fileSummary} renderMermaid={!pending}>{content}</MarkdownContent>;
});

function MessageReferences({ references, onOpenReference, afterText = false }: {
  references?: readonly AgentReference[]; onOpenReference: (reference: AgentReference) => void; afterText?: boolean;
}) {
  if (!references?.length) return null;
  return <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: afterText ? 0.75 : 0 }}>
    {references.map((reference) => <InlineCitation key={reference.id} title={reference.label}
      onClick={() => onOpenReference(reference)}>{reference.label}</InlineCitation>)}
  </Stack>;
}

const Message = memo(function Message({ message, progress, canStop, onOpenReference, markdown, fileSummary,
  references = message.references, proposedCourseName, changesDisabled, onResolveUpdate }: {
  message: CanvasAgentChatMessage; progress?: ReplyProgress; canStop: boolean;
  onOpenReference: (reference: AgentReference) => void;
  markdown?: Components; fileSummary?: boolean; references?: readonly AgentReference[];
  proposedCourseName?: string; changesDisabled: boolean;
  onResolveUpdate: (messageId: string, accept: boolean) => void;
}) {
  if (message.role === "user") {
    return (
      <Box sx={{
        alignSelf: "flex-end", maxWidth: { xs: "94%", sm: "82%" }, px: 1.75, py: 1,
        borderRadius: "6px", bgcolor: "action.hover", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
      }}>
        {message.content}
        <MessageReferences references={references} onOpenReference={onOpenReference} afterText={!!message.content} />
      </Box>
    );
  }
  const update = validConversationUpdate(message.conversationUpdate) ? message.conversationUpdate : undefined;
  return (
    <Box sx={{ minWidth: 0, overflowWrap: "anywhere", "& p:first-of-type": { mt: 0 }, "& pre": { overflow: "auto" } }}>
      <AgentTurnActivity message={message} />
      {message.content && (
        <Box sx={{ color: message.error ? "error.main" : "text.primary" }}>
          <AssistantText content={message.content} components={markdown} fileSummary={fileSummary} pending={message.pending} />
        </Box>
      )}
      {update && <Alert severity="info" variant="outlined" icon={false} sx={{ mt: 1.5 }}>
        <Stack spacing={0.5}>
          <Typography variant="subtitle2">Agent 建议更新当前会话</Typography>
          {update.title && <Typography variant="body2">新标题 · {update.title}</Typography>}
          {update.unbindCourse && <Typography variant="body2">取消课程绑定</Typography>}
          {update.courseId !== undefined && <Typography variant="body2">
            绑定课程 · {proposedCourseName || missingCourseLabel(update.courseId)}
          </Typography>}
          <Stack direction="row" gap={0.5}>
            <Button size="small" onClick={() => onResolveUpdate(message.id, true)} disabled={changesDisabled}>应用更改</Button>
            <Button size="small" color="inherit" onClick={() => onResolveUpdate(message.id, false)} disabled={changesDisabled}>忽略</Button>
          </Stack>
        </Stack>
      </Alert>}
      {message.stopped && message.content !== "已停止回答。" && (
        <Typography variant="body2" color="text.secondary">
          {message.stopSource === "app" ? "已通过应用的停止按钮结束。"
            : message.stopSource === "agent" ? "Agent 中断了本次回复。" : "已停止回答。"}
        </Typography>
      )}
      {message.pending && progress && <ReplyActivity progress={progress} canStop={canStop} />}
    </Box>
  );
});

type ReferenceWorkspace = { windows: ReferenceWindow[]; activeKey: string; visible: boolean };
const emptyWorkspace: ReferenceWorkspace = { windows: [], activeKey: "", visible: false };

export default function CanvasAgentPage() {
  return <BasicLayout fillHeight><CanvasAgentWorkspace /></BasicLayout>;
}

export function CanvasAgentWorkspace({ embedded = false, visible = true, composerFocus = 0, onVideoCitation, onBackToConversations, headerAction }: { embedded?: boolean;
  visible?: boolean;
  composerFocus?: number;
  onVideoCitation?: (reference: Extract<AgentReference, { kind: "video" }>) => boolean;
  onBackToConversations?: () => void;
  headerAction?: React.ReactNode;
}) {
  const state = useAISession(session);
  const { messages, input, provider, currentId, conversations, details, connecting, configuring, loading, progress,
    draftReferences, summaryDraft, videoSummary } = state;
  const changingAccount = useAccountTransitioning();
  const [message] = useAppMessage();
  const [available, setAvailable] = useState<ExternalAgentProvider[] | null>(null);
  const config = useConfigSelector((state) => state.config.data);
  const inRouter = useInRouterContext();
  const [showHistory, setShowHistory] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [modelAnchor, setModelAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<"rename" | "remove" | "terminal" | "regenerate" | "course">();
  const [title, setTitle] = useState("");
  const [collapsedCourses, setCollapsedCourses] = useState(() => new Set<string>());
  const [courseToBind, setCourseToBind] = useState(UNBOUND_COURSE);
  const [referencePicker, setReferencePicker] = useState<{ kind: "canvas" | "conversation"; query: string; range?: [number, number] }>();
  const [workspace, setWorkspace] = useState(emptyWorkspace);
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const handledComposerFocus = useRef(0);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const canvasModelInputRef = useRef<{ focus(): void }>(null);
  const stickToBottom = useRef(true);
  const historyId = useId();
  const current = conversations.find(({ id }) => id === currentId);
  const currentCourseId = current ? current.courseId : state.draftCourseId;
  const conversationsByCourse = useMemo(() => {
    const result = new Map<string, AgentConversation[]>();
    for (const chat of conversations) {
      const key = courseSelection(chat.courseId);
      const group = result.get(key);
      if (group) group.push(chat);
      else result.set(key, [chat]);
    }
    return result;
  }, [conversations]);
  const { options: courses } = useAgentCourses();
  const knownCourses = useMemo(() => new Map(courses.map((course) => [String(course.id), course])), [courses]);
  const courseGroups = useMemo(() => [
    ...knownCourses.keys(),
    ...[...conversationsByCourse.keys()].filter((key) => key !== UNBOUND_COURSE && !knownCourses.has(key)),
    UNBOUND_COURSE,
  ].flatMap((key) => {
    const chats = conversationsByCourse.get(key);
    if (!chats) return [];
    const course = knownCourses.get(key);
    const name = course?.name ?? (key === UNBOUND_COURSE ? "未绑定课程" : missingCourseLabel(Number(key)));
    return [{ key, name, courseName: course?.name, subtitle: course?.term, label: course?.label ?? name, chats }];
  }), [knownCourses, conversationsByCourse]);
  const currentCourseOption = knownCourses.get(courseSelection(currentCourseId));
  const currentCourseLabel = currentCourseId && (currentCourseOption?.label ?? missingCourseLabel(currentCourseId));
  const currentTitle = current && summaryTitleWithoutCourse(current.title, conversationSummaryKind(current) ? currentCourseOption?.name : undefined);
  const openCoursePicker = () => { setCourseToBind(courseSelection(currentCourseId)); setDialog("course"); };
  const bindCourse = (courseId: number | null) => {
    if (currentId) void session.setConversationCourse(currentId, courseId);
    else session.setDraftCourse(courseId);
  };
  const fileSummary = current?.fileSummary;
  const summaryOwner = videoSummary && summaryAccount(videoSummary.namespace);
  const returningToDraft = !!currentId && session.hasUnsentDraft();
  const navigationDisabled = state.historyLoading || changingAccount;
  const busy = loading || configuring || navigationDisabled || state.managingData;
  const providerDisabled = provider !== "canvas" && !externalAgentEnabled(provider, config);
  const lastReply = messages[messages.length - 1];
  const lastPrompt = messages[messages.length - 2];
  const failedPrompt = lastReply?.error && lastPrompt?.role === "user" ? lastPrompt : undefined;
  const modelProfiles = config?.llm_api_keys ?? [];
  const canvasModels = modelProfiles.filter(({ key }) => !!key.trim()).map(({ name, model, base_url }) => ({
    name, model: normalizeLlmModel(model.trim() || config?.llm_model || "",
      base_url.trim() || config?.llm_base_url || DEFAULT_LLM_BASE_URL),
  }));
  const defaultProfile = modelProfiles.find(({ name }) => name === config?.llm_active_api_key);
  const defaultCanvasModel = normalizeLlmModel(defaultProfile?.model.trim() || config?.llm_model || "",
    defaultProfile?.base_url.trim() || config?.llm_base_url || DEFAULT_LLM_BASE_URL);
  const canvasModelLabel = state.canvasModelProfile
    ? canvasModels.find((entry) => entry.name === state.canvasModelProfile)?.model || "模型配置已不可用"
    : defaultCanvasModel;
  const canChangeModel = provider === "canvas" ? canvasModels.length > 0 : !!details?.models.length;
  const modelOptions = useMemo(() => {
    const options = details?.models ?? [];
    const groups = new Map<string, typeof options>();
    for (const option of options) {
      const id = option.group?.id ?? "";
      const group = groups.get(id);
      if (group) group.push(option);
      else groups.set(id, [option]);
    }
    return Array.from(groups.values()).flat();
  }, [details?.models]);
  const selectedModel = modelOptions.find(({ value }) => value === details?.model) ?? null;
  const modelLabel = selectedModel?.label ?? details?.model ?? defaultModelLabel;
  const effortOptions = details?.efforts.map((option) =>
    option.value === "default" ? { ...option, label: "默认档位" } : option) ?? [];
  const selectedEffort = effortOptions.find(({ value }) => value === details?.effort);
  const effortLabel = selectedEffort?.label ?? "推理档位";
  const externalSummaryReady = provider !== "canvas" && !!videoSummary && (videoSummary.saved
    || messages.some(({ role, content, pending, error }) => role === "assistant" && !!content && !pending && !error));
  const timedVideoDraft = draftReferences.some((reference) => reference.kind === "video" && reference.timeMs != null);
  const canSend = (!videoSummary || !!videoSummary.text || externalSummaryReady)
    && (!!input.trim() || (!summaryDraft && !timedVideoDraft && draftReferences.length > 0));
  const summaryNamespace = videoSummary?.namespace;
  const summaryScopes = videoSummary?.scopes;
  const summaryReferences = useMemo(() => summaryNamespace && summaryScopes ? videoSummaryReferences(summaryNamespace, summaryScopes) : undefined,
    [summaryNamespace, summaryScopes]);
  const firstAttachments = messages[0]?.role === "user" ? messages[0].references : undefined;
  const summaryAttachments = useMemo(() => {
    if (!summaryReferences?.size) return firstAttachments;
    const existing = new Set(firstAttachments?.map(referenceAttachmentKey));
    const missing = [...summaryReferences.values()].filter((reference) => !existing.has(referenceAttachmentKey(reference)));
    return missing.length ? [...(firstAttachments ?? []), ...missing] : firstAttachments;
  }, [firstAttachments, summaryReferences]);
  const knownReferences = useMemo(() => {
    const references = new Map<string, AgentReference>();
    for (const reference of summaryAttachments ?? []) references.set(reference.id, reference);
    for (const item of messages) {
      for (const reference of item.references ?? []) {
        if (!references.has(reference.id)) references.set(reference.id, reference);
      }
    }
    return references;
  }, [messages, summaryAttachments]);
  const openReference = useCallback((reference: AgentReference) => {
    if (reference.kind === "conversation") {
      if (session.getSnapshot().conversations.some(({ id }) => id === reference.conversationId)) {
        setShowHistory(false);
        void session.selectConversation(reference.conversationId, { sidebar: embedded, preservePending: true });
      } else message.info("该会话已从历史中移除。");
      return;
    }
    const timed = reference.kind === "video" && reference.timeMs != null;
    if (timed && onVideoCitation?.(reference)) return;
    const key = referenceWindowKey(reference);
    const seekRequest = timed ? crypto.randomUUID() : undefined;
    setWorkspace((previous) => {
      const index = previous.windows.findIndex((window) => window.key === key);
      const nextWindow = { key, reference, seekRequest };
      const windows = index === -1 ? [...previous.windows, nextWindow] : timed
        ? previous.windows.map((item, position) => position === index ? nextWindow : item)
        : previous.windows;
      return { windows, activeKey: key, visible: true };
    });
  }, [embedded, message, onVideoCitation]);
  const summaryMarkdown = useMemo(() => {
    if (!summaryScopes?.length) return undefined;
    const markdown = videoSummaryMarkdownComponents(summaryScopes, summaryReferences?.size ? (_scope, key, seconds) => {
      const recording = summaryReferences.get(key);
      if (!recording) return;
      openReference({ ...recording, timeMs: seconds * 1000 });
    } : undefined);
    const VideoCitation = markdown.a;
    return {
      ...replyMarkdown,
      a: (props) => props.href?.startsWith("#ref=") && props.href
        ? <ReferenceLink href={props.href}>{props.children}</ReferenceLink> : <VideoCitation {...props} />,
    } satisfies Components;
  }, [openReference, summaryReferences, summaryScopes]);
  const closeReference = (key: string) => setWorkspace((previous) => {
    const index = previous.windows.findIndex((window) => window.key === key);
    if (index === -1) return previous;
    const windows = previous.windows.filter((window) => window.key !== key);
    if (!windows.length) return emptyWorkspace;
    const activeKey = key === previous.activeKey ? windows[Math.min(index, windows.length - 1)].key : previous.activeKey;
    return { ...previous, windows, activeKey };
  });

  useEffect(() => {
    if (!changingAccount) void session.loadHistory();
  }, [changingAccount]);
  useLayoutEffect(() => {
    if (!visible || composerFocus <= handledComposerFocus.current) return;
    handledComposerFocus.current = composerFocus;
    composerRef.current?.focus({ preventScroll: true });
  }, [composerFocus, visible]);
  useEffect(() => {
    let active = true;
    void invoke<ExternalAgentProvider[]>("list_external_agents").then(
      (agents) => { if (active) setAvailable(agents); },
      () => { if (active) setAvailable([]); },
    );
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!currentId && provider !== "canvas" && !providerDisabled && !navigationDisabled
      && !state.connectionError && available?.includes(provider)) void session.prepare();
  }, [available, currentId, navigationDisabled, provider, providerDisabled, state.connectionError, summaryDraft]);
  useLayoutEffect(() => {
    stickToBottom.current = true;
    setMenuAnchor(null);
    setModelAnchor(null);
    setDialog(undefined);
  }, [currentId, provider]);
  useLayoutEffect(() => {
    setReferencePicker(undefined);
  }, [currentId, provider, changingAccount]);
  useLayoutEffect(() => {
    if (changingAccount) {
      setWorkspace(emptyWorkspace);
      setCollapsedCourses(new Set());
    }
  }, [changingAccount]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && visible && stickToBottom.current) body.scrollTo?.({ top: body.scrollHeight, behavior: "instant" });
  }, [messages, progress?.steps, workspace.visible, showHistory, visible]);

  const start = () => {
    const preferred = session.preferredProvider();
    session.newConversation(preferred !== "canvas" && !externalAgentEnabled(preferred, config) ? "canvas" : preferred,
      { sidebar: embedded });
    void session.prepare();
    setShowHistory(false);
  };
  const send = () => {
    if (busy || providerDisabled || !canSend) return;
    stickToBottom.current = true;
    const modelIdentity = summaryDraft?.kind === "video" && provider === "canvas"
      ? videoSummaryModelIdentity(config, state.canvasModelProfile) : undefined;
    void session.send(input, modelIdentity);
  };
  const regenerate = (transcribeMissing: boolean) => {
    if (!videoSummary || !summaryOwner || busy) return;
    setDialog(undefined);
    void session.startVideoSummary({ scopes: videoSummary.scopes, title: current?.title ?? videoSummary.title,
      namespace: videoSummary.provider ? videoSummary.namespace
        : withSummaryModelIdentity(videoSummary.namespace, videoSummaryModelIdentity(config, state.canvasModelProfile)),
      provider: videoSummary.provider,
      canvasModelProfile: state.canvasModelProfile,
      userPrompt: messages.find(({ role }) => role === "user")?.content,
      sessionKey: !videoSummary.provider || !videoSummary.saved ? videoSummary.key : undefined,
      organization: videoSummary.organization, cleanUpPpt: config?.experimental_ppt_cleanup === true,
      summaryOptions: videoSummaryOptions(config ?? undefined), generateTopics: config?.experimental_video_topics === true,
      force: !videoSummary.provider || !!videoSummary.saved, transcribeMissing }, summaryOwner, { sidebar: embedded });
  };
  const changeInput = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const { value, selectionStart } = event.target;
    session.update({ input: value });
    if (busy || selectionStart == null || (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)) return;
    const mention = /(?:^|[^a-z0-9_@$\\])([@$])([^\s@$]*)$/i.exec(value.slice(0, selectionStart));
    if (!mention) return;
    const [, trigger, query] = mention;
    const start = selectionStart - query.length - 1;
    if (input[start] !== trigger) setReferencePicker({ kind: trigger === "$" ? "conversation" : "canvas", query, range: [start, selectionStart] });
  };
  const attachReference = (reference: AgentReference) => {
    session.addDraftReference(reference, referencePicker?.range);
    setReferencePicker(undefined);
  };
  const changeModelAndRetry = () => {
    if (failedPrompt && !input.trim() && !draftReferences.length) {
      session.update({ input: failedPrompt.content, draftReferences: failedPrompt.references ?? [] });
    }
    if (provider === "canvas") canvasModelInputRef.current?.focus();
    else setModelAnchor(modelButtonRef.current);
  };
  const copyTerminal = async () => {
    if (!details?.terminalCommand) return;
    try {
      await navigator.clipboard.writeText(details.terminalCommand);
      await session.handOff(details.nativeSessionId);
      setDialog(undefined);
      message.success("终端命令已复制");
    } catch {
      message.error("复制失败，可以在对话框中手动复制命令。");
    }
  };
  const referencePanel = !!workspace.windows.length && <AgentReferencePanel {...workspace} overlay={embedded}
    conversationId={currentId} onClose={closeReference} onHide={() => setWorkspace((previous) => ({ ...previous, visible: false }))}
    onSelect={(activeKey) => setWorkspace((previous) => ({ ...previous, activeKey }))} />;

  return (
    <>
      <Box sx={{
        display: "grid", position: "relative",
        flex: 1, minHeight: 0, minWidth: 0,
        gridTemplateColumns: embedded ? "minmax(0, 1fr)" : { xs: "minmax(0, 1fr)", md: "204px minmax(0, 1fr)",
          lg: workspace.visible ? "204px minmax(0, 1fr) minmax(320px, 34%)" : "228px minmax(0, 1fr)" },
        gridTemplateRows: "minmax(0, 1fr)",
      }}>
        {!embedded && <Stack component="aside" aria-label="会话历史" sx={{
          display: { xs: showHistory ? "flex" : "none", md: "flex" }, minHeight: 0,
          borderStyle: "solid", borderWidth: { xs: 0, md: "0 1px 0 0" },
          borderColor: "divider", pr: { md: 1.5 },
        }}>
          <Stack direction="row" alignItems="center" gap={0.5} sx={{ pl: 1, pb: 1 }}>
            <Typography variant="subtitle2" color="text.secondary" sx={{ flex: 1 }}>会话</Typography>
            <Button size="small" color="inherit" onClick={() => setShowHistory(false)} sx={{ display: { md: "none" } }}>返回会话</Button>
            <Button size="small" startIcon={<AddRoundedIcon />} onClick={() => start()} disabled={navigationDisabled}
              sx={{ borderRadius: "6px" }}>{returningToDraft ? "继续草稿" : "新会话"}</Button>
          </Stack>
          {state.historyLoading && <CircularProgress size={18} sx={{ mx: 2, my: 1 }} aria-label="正在读取会话" />}
          {!state.historyLoading && !courseGroups.length && (
            <Typography variant="body2" color="text.secondary" sx={{ px: 2, pt: 1 }}>还没有历史会话</Typography>
          )}
          <List dense disablePadding sx={{ minHeight: 0, overflow: "auto", overscrollBehaviorY: "none", pb: 1, scrollbarGutter: "stable" }}>
            {courseGroups.map(({ key, name, courseName, subtitle, label, chats }) => {
              const collapsed = collapsedCourses.has(key);
              const listId = `${historyId}-${key}`;
              return <Box component="li" key={key} sx={{ mb: 0.5 }}>
                <ListItemButton component="button" type="button" title={label} aria-label={label}
                  aria-expanded={!collapsed} aria-controls={listId}
                  onClick={() => setCollapsedCourses((previous) => {
                    const next = new Set(previous);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })}
                  sx={{ width: "100%", gap: 0.5, px: 0.5, py: 0.5, minHeight: 32, borderRadius: "6px" }}>
                  <ChevronRightRoundedIcon aria-hidden="true" sx={{ flexShrink: 0, fontSize: 17, color: "text.secondary",
                    transform: collapsed ? undefined : "rotate(90deg)" }} />
                  <ListItemText primary={name} secondary={subtitle || undefined} sx={{ m: 0 }}
                    slotProps={{ primary: { noWrap: true, fontWeight: 600 }, secondary: { noWrap: true, variant: "caption" } }} />
                </ListItemButton>
                <List id={listId} hidden={collapsed} dense disablePadding sx={{ pl: 2 }}>
                  {chats.map((item) => {
                    const summaryKind = conversationSummaryKind(item);
                    const title = summaryTitleWithoutCourse(item.title, summaryKind ? courseName : undefined);
                    return <ListItemButton component="li"
                      key={item.id} selected={currentId === item.id} disabled={navigationDisabled}
                      onClick={() => { setShowHistory(false); void session.selectConversation(item.id); }}
                      aria-label={`${title} · ${summaryKind ? SUMMARY_KIND_LABELS[summaryKind] : AGENT_NAMES[item.provider]}`}
                      aria-current={currentId === item.id ? "true" : undefined}
                      sx={{ gap: 0.75, mb: 0.25, px: 0.75, py: 0.5, minHeight: 30, borderRadius: "6px" }}
                    >
                      <AgentConversationProvider provider={item.provider} agentLabel={AGENT_NAMES[item.provider]} />
                      <ListItemText primary={<AgentConversationTitle title={title} summaryKind={summaryKind} />} sx={{ m: 0 }} slotProps={{
                        primary: { title, fontWeight: currentId === item.id ? 600 : 400, sx: {
                          lineHeight: 1.35, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2,
                          overflow: "hidden", overflowWrap: "anywhere",
                        } },
                      }} />
                      {state.runningIds.includes(item.id) && <CircularProgress size={13} aria-label="会话进行中" sx={{ flexShrink: 0 }} />}
                    </ListItemButton>;
                  })}
                </List>
              </Box>;
            })}
          </List>
        </Stack>}

        <Box sx={{ display: { xs: showHistory ? "none" : "grid", md: "grid" }, position: embedded ? "relative" : undefined,
          gridTemplateRows: "auto auto minmax(0, 1fr) auto", minWidth: 0, minHeight: 0 }}>
          <Stack component="header" direction="row" alignItems="center" spacing={0.75} sx={{ pl: embedded ? 0.5 : { xs: 0, md: 2.5 }, pr: 0.5,
            pt: embedded ? 0.5 : 0, pb: embedded ? 0.25 : 1, minHeight: 40, minWidth: 0 }}>
            <Tooltip title="返回会话列表">
              <IconButton size="small" aria-label="返回会话列表"
                onClick={onBackToConversations ?? (() => {
                  setShowHistory(true);
                  setWorkspace((previous) => ({ ...previous, visible: false }));
                })} sx={{ display: embedded ? "inline-flex" : { md: "none" } }}>
                <ArrowBackRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="subtitle1" component="h1" fontWeight={650} noWrap>
                {currentTitle ?? (summaryDraft?.kind === "file" ? "文件总结" : summaryDraft?.kind === "video" ? "课堂总结" : "新会话")}
              </Typography>
              {currentCourseLabel && <Typography variant="caption" color="text.secondary" display="block" title={currentCourseLabel} noWrap>
                {currentCourseLabel}
              </Typography>}
            </Box>
            {(currentId || videoSummary) && (
              <Box sx={{ ...controlContentSx, color: "text.secondary", flexShrink: 0, px: 0.75 }}>
                <AgentProviderIcon provider={provider} size={16} />
                <Typography variant="caption" noWrap>{AGENT_NAMES[provider]}</Typography>
              </Box>
            )}
            {!!workspace.windows.length && <Tooltip title="引用窗口">
              <IconButton size="small" aria-label="引用窗口" aria-expanded={workspace.visible}
                onClick={() => setWorkspace((previous) => ({ ...previous, visible: !previous.visible }))}>
                <ViewSidebarOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>}
            {current && (
              <>
                <Tooltip title="会话操作">
                  <span><IconButton size="small" aria-label="会话操作" aria-haspopup="menu" aria-expanded={!!menuAnchor}
                    disabled={busy || connecting} onClick={(event) => setMenuAnchor(event.currentTarget)}>
                    <MoreHorizRoundedIcon fontSize="small" />
                  </IconButton></span>
                </Tooltip>
                <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)} disableScrollLock={embedded}
                  anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}>
                  {current.nativeSessionId && details?.terminalCommand && (
                    <MenuItem onClick={() => { setMenuAnchor(null); setDialog("terminal"); }}>
                      <ListItemIcon><TerminalRoundedIcon fontSize="small" /></ListItemIcon>在终端继续
                    </MenuItem>
                  )}
                  {videoSummary && summaryOwner && <MenuItem disabled={providerDisabled}
                    onClick={() => { setMenuAnchor(null); setDialog("regenerate"); }}>
                    重新生成总结
                  </MenuItem>}
                  <MenuItem onClick={() => { setMenuAnchor(null); setTitle(current.title); setDialog("rename"); }}>
                    <ListItemIcon><EditOutlinedIcon fontSize="small" /></ListItemIcon>重命名会话
                  </MenuItem>
                  <MenuItem onClick={() => { setMenuAnchor(null); openCoursePicker(); }}>
                    <ListItemIcon><SchoolOutlinedIcon fontSize="small" /></ListItemIcon>设置会话课程
                  </MenuItem>
                  <MenuItem onClick={() => { setMenuAnchor(null); setDialog("remove"); }}>
                    <ListItemIcon><DeleteOutlineRoundedIcon fontSize="small" /></ListItemIcon>{videoSummary || fileSummary ? "删除总结" : "从列表移除"}
                  </MenuItem>
                </Menu>
              </>
            )}
            {headerAction}
          </Stack>
          <Box>
            {state.historyError && <Alert severity="warning">{state.historyError}</Alert>}
            {state.preferencesError && <Alert severity="warning">{state.preferencesError}</Alert>}
            {providerDisabled ? <Alert severity="info">此 Agent 已停用，可在设置中重新启用。</Alert>
              : state.connectionError && <Alert severity="error">{state.connectionError}</Alert>}
          </Box>
          <Box
            ref={bodyRef} role="log" aria-label="Agent 对话"
            onScroll={({ currentTarget }) => {
              stickToBottom.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 80;
            }}
            onLoadCapture={({ currentTarget, target }) => {
              if (stickToBottom.current && target instanceof HTMLImageElement) {
                currentTarget.scrollTo?.({ top: currentTarget.scrollHeight, behavior: "instant" });
              }
            }}
            sx={{ overflowY: "auto", overscrollBehaviorY: "none", px: { xs: 0.5, md: 3 }, py: { xs: 1.5, md: 3 }, scrollbarGutter: "stable" }}
          >
            {messages.length ? (
              <ReferenceContext.Provider value={{ references: knownReferences, open: openReference }}>
                <Stack spacing={3} sx={{ maxWidth: chatWidth, mx: "auto" }}>
                  {videoSummary && <Stack spacing={0.75} sx={{ pb: 1, borderBottom: 1, borderColor: "divider" }}>
                    <Typography variant="caption" color="text.secondary">课堂总结 · {AGENT_NAMES[provider]}</Typography>
                    {messages[0].role !== "user" && <MessageReferences references={summaryAttachments} onOpenReference={openReference} />}
                    <VideoSummarySources sources={videoSummary.sources} legacyCoverage={videoSummary.coverage} />
                    {videoSummary.cacheNotice && <Typography variant="caption" color="text.secondary">{videoSummary.cacheNotice}</Typography>}
                  </Stack>}
                  {messages.map((item, index) => <Message key={item.id} message={item} progress={item.pending ? progress : undefined}
                    canStop={!!item.pending && state.canStop} onOpenReference={openReference} markdown={summaryMarkdown} fileSummary={!!fileSummary}
                    references={index === 0 ? summaryAttachments : undefined}
                    proposedCourseName={knownCourses.get(String(item.conversationUpdate?.courseId))?.name}
                    changesDisabled={busy || connecting} onResolveUpdate={session.resolveConversationUpdate} />)}
                  {videoSummary && (lastReply?.error || lastReply?.stopped) && !videoSummary.saved && summaryOwner && <Button size="small" disabled={busy || providerDisabled}
                    onClick={() => setDialog("regenerate")} sx={{ alignSelf: "flex-start" }}>重试总结</Button>}
                  {fileSummary && failedPrompt && (failedPrompt === messages[0] || failedPrompt.content === fileSummaryOpening)
                    && <Button size="small" disabled={busy || providerDisabled}
                      onClick={() => void session.send(failedPrompt.content)} sx={{ alignSelf: "flex-start" }}>重试总结</Button>}
                  {failedPrompt && canChangeModel && !providerDisabled && (!videoSummary || videoSummary.saved) && (
                    <Button size="small" disabled={busy} onClick={changeModelAndRetry} sx={{ alignSelf: "flex-start" }}>
                      换模型重试
                    </Button>
                  )}
                </Stack>
              </ReferenceContext.Provider>
            ) : !summaryDraft && (
              <Stack justifyContent="center" sx={{ minHeight: "100%", mx: "auto", maxWidth: 460, px: { xs: 1, sm: 2 } }}>
                <Typography component="h2" variant="h5" fontWeight={650} sx={{ mb: 2 }}>想了解哪些课程或作业？</Typography>
                <Stack sx={{ "& > :first-of-type": { borderTop: 1, borderColor: "divider" } }}>
                  {SUGGESTIONS.map((text) => (
                    <Button key={text} size="small" color="inherit" disabled={busy} endIcon={<NorthWestRoundedIcon />}
                      sx={{ justifyContent: "space-between", textAlign: "left", py: 1, px: 0.75, borderRadius: 0,
                        borderBottom: 1, borderColor: "divider", color: "text.secondary" }}
                      onClick={() => { session.update({ input: text }); composerRef.current?.focus(); }}>{text}</Button>
                  ))}
                </Stack>
              </Stack>
            )}
          </Box>

          <Box component="form" onSubmit={(event) => { event.preventDefault(); send(); }} sx={{
            px: { xs: 0, md: 3 }, pt: 1,
          }}>
            {!currentId && !videoSummary && <Box sx={{ maxWidth: chatWidth, mx: "auto", mb: 0.5 }}>
              <Select input={<InputBase />} inputProps={{ "aria-label": "Agent" }} MenuProps={{ disableScrollLock: embedded }}
                value={provider} disabled={busy || (connecting && !summaryDraft)} sx={draftAgentSelectSx}
                renderValue={(value) => <Box component="span" sx={controlContentSx}>
                  <AgentProviderIcon provider={value} size={16} />{AGENT_NAMES[value]}
                </Box>}
                onChange={(event) => {
                  if (!event.target.value) return;
                  void session.changeProvider(event.target.value, embedded);
                  void session.prepare();
                  setShowHistory(false);
                }}>
                {(Object.keys(AGENT_NAMES) as AgentProvider[]).filter((value) => value === "canvas" || value === provider
                  || externalAgentEnabled(value, config)).map((value) => (
                  <MenuItem key={value} value={value} dense sx={{ gap: 1 }}
                    disabled={value !== "canvas" && value !== provider && !available?.includes(value)}>
                    <AgentProviderIcon provider={value} size={16} />
                    {AGENT_NAMES[value]}{value === provider && providerDisabled ? "（已停用）"
                      : value !== "canvas" && available && !available.includes(value) ? "（未安装）" : ""}
                  </MenuItem>
                ))}
                {inRouter && <MenuItem component={RouterLink} to="/settings?section=ai" dense
                  sx={{ gap: 1, mt: 0.5, pt: 0.75, borderTop: 1, borderColor: "divider" }}>
                  <SettingsOutlinedIcon sx={{ fontSize: 16 }} />配置更多 Agent
                </MenuItem>}
              </Select>
            </Box>}
            <Stack spacing={0.75} sx={{
              maxWidth: chatWidth, mx: "auto", p: { xs: 0.75, sm: 1 }, border: 1, borderColor: "divider", borderRadius: "8px",
              "&:focus-within": { borderColor: "text.secondary" },
            }}>
              {!!draftReferences.length && <Stack direction="row" flexWrap="wrap" gap={0.5} aria-label="已添加的引用"
                sx={{ maxHeight: 96, overflowY: "auto", alignContent: "flex-start", scrollbarWidth: "thin" }}>
                {draftReferences.map((reference) => <Chip key={reference.id} size="small" variant="outlined"
                  icon={reference.kind === "conversation" ? <ChatBubbleOutlineRoundedIcon sx={{ fontSize: 14 }} /> : undefined}
                  label={reference.label} title={reference.label} sx={{ maxWidth: "100%", borderRadius: "4px", height: 22 }} onClick={() => openReference(reference)}
                  onDelete={() => session.removeDraftReference(reference.id)} />)}
              </Stack>}
              <InputBase
                inputRef={composerRef}
                value={input} onChange={changeInput}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                  const modified = event.ctrlKey || event.metaKey;
                  if (modified === !!config?.agent_send_with_modifier) {
                    event.preventDefault();
                    if (!event.repeat) send();
                    return;
                  }
                  if (!modified || !composerRef.current) return;
                  event.preventDefault();
                  const composer = composerRef.current;
                  const { selectionStart, selectionEnd } = composer;
                  const next = input.slice(0, selectionStart) + "\n" + input.slice(selectionEnd);
                  session.update({ input: next });
                  requestAnimationFrame(() => {
                    if (document.activeElement === composer && composer.value === next) composer.setSelectionRange(selectionStart + 1, selectionStart + 1);
                  });
                }}
                multiline minRows={2} maxRows={6} fullWidth disabled={changingAccount} sx={{ p: 0.5, typography: "body2" }}
                placeholder={timedVideoDraft ? "想问这个时间点附近的什么？" : "描述你的需求，@ 引用资料，$ 引用会话"}
                inputProps={{ "aria-label": "消息" }}
              />
              {summaryDraft && <SummaryDraftControls draft={summaryDraft} provider={provider} onChange={session.setVideoSummaryDraftOptions} />}
              <Stack direction="row" flexWrap="wrap" alignItems="center" gap={0.5}>
                {fileSummary && !busy && <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ width: "100%" }}>
                  {fileSummarySuggestions.map((suggestion) => (
                    <Chip key={suggestion} size="small" variant="outlined" label={suggestion}
                      onClick={() => { session.update({ input: suggestion }); composerRef.current?.focus(); }} />
                  ))}
                </Stack>}
                <Tooltip title="添加引用（@）">
                  <span><IconButton size="small" aria-label="添加引用" disabled={busy} onClick={() => setReferencePicker({ kind: "canvas", query: "" })}>
                    <AttachFileRoundedIcon fontSize="small" />
                  </IconButton></span>
                </Tooltip>
                <Tooltip title={currentCourseLabel ? `已绑定：${currentCourseLabel}` : "绑定课程"} describeChild><span>
                  <Button type="button" size="small" aria-label={currentCourseId ? "修改或取消绑定课程" : "绑定课程"}
                    aria-description={currentCourseLabel || undefined} aria-haspopup="dialog"
                    onClick={openCoursePicker} disabled={navigationDisabled || state.managingData}
                    sx={{ ...(embedded ? iconButtonSx : { ...labelButtonSx, maxWidth: { xs: 140, sm: 200 } }),
                      color: currentCourseId ? "primary.main" : "text.secondary" }}>
                    <SchoolOutlinedIcon sx={controlIconSx} />
                    {!embedded && <Box component="span" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {currentCourseOption?.name || currentCourseLabel || "绑定课程"}
                    </Box>}
                  </Button>
                </span></Tooltip>
                {provider === "canvas" && (canChangeModel || !!state.canvasModelProfile) && <Tooltip
                  title={canvasModelLabel ? `模型：${canvasModelLabel}` : "模型"} describeChild>
                  <Select input={<InputBase />} inputRef={canvasModelInputRef} inputProps={{ "aria-label": "模型" }}
                    SelectDisplayProps={{ "aria-description": canvasModelLabel }} sx={embedded ? iconSelectSx : selectControlSx}
                    displayEmpty autoWidth MenuProps={{ ...modelMenuProps, disableScrollLock: embedded }}
                    value={state.canvasModelProfile ?? ""} disabled={busy}
                    renderValue={() => <Box component="span" sx={controlContentSx}>
                      <MemoryRoundedIcon sx={controlIconSx} />
                      {!embedded && <Box component="span" sx={modelLabelSx}>{canvasModelLabel}</Box>}
                    </Box>}
                    onChange={(event) => void session.setCanvasModelProfile(event.target.value || null)}>
                    <MenuItem value="" dense><ListItemText primary="设置中的默认模型" secondary={defaultCanvasModel}
                      sx={{ m: 0, overflowWrap: "anywhere" }} slotProps={optionTextSlots} /></MenuItem>
                    {state.canvasModelProfile && !canvasModels.some(({ name }) => name === state.canvasModelProfile) && (
                      <MenuItem value={state.canvasModelProfile} dense disabled>模型配置已不可用</MenuItem>
                    )}
                    {canvasModels.map(({ name, model }) => (
                      <MenuItem key={name} value={name} dense>
                        <ListItemText primary={model} secondary={model === name ? undefined : name}
                          sx={{ m: 0, overflowWrap: "anywhere", whiteSpace: "normal" }} slotProps={optionTextSlots} />
                      </MenuItem>
                    ))}
                  </Select>
                </Tooltip>}
                {provider !== "canvas" && !providerDisabled && canChangeModel && details && <>
                  <Tooltip title={`模型：${modelLabel}`} describeChild><Box component="span" sx={{ minWidth: 0, maxWidth: "100%" }}>
                    <Button type="button" size="small" ref={modelButtonRef} disabled={busy || connecting} aria-label="模型" aria-description={modelLabel}
                      aria-haspopup="dialog" aria-expanded={!!modelAnchor} onClick={(event) => setModelAnchor(event.currentTarget)}
                      sx={embedded ? iconButtonSx : labelButtonSx}>
                      <MemoryRoundedIcon sx={controlIconSx} />
                      {!embedded && <Box component="span" sx={modelLabelSx}>{modelLabel}</Box>}
                    </Button>
                  </Box></Tooltip>
                  {modelAnchor && <AgentModelMenu anchor={modelAnchor} options={modelOptions} selected={details.model} disableScrollLock={embedded}
                    showModelId={provider === "codex"} onClose={() => setModelAnchor(null)}
                    onSelect={(model) => void session.setOption("model", model)} />}
                </>}
                {!providerDisabled && !!effortOptions.length && <Tooltip title={selectedEffort ? `推理档位：${effortLabel}` : effortLabel} describeChild>
                  <Select input={<InputBase />} inputProps={{ "aria-label": "推理档位" }} SelectDisplayProps={{ "aria-description": effortLabel }}
                    sx={embedded ? iconSelectSx : selectControlSx} disabled={busy || connecting}
                    displayEmpty autoWidth MenuProps={{ ...effortMenuProps, disableScrollLock: embedded }}
                    value={selectedEffort?.value ?? ""}
                    renderValue={() => <Box component="span" sx={controlContentSx}>
                      <SpeedRoundedIcon sx={controlIconSx} />{!embedded && effortLabel}
                    </Box>}
                    onChange={(event) => void session.setOption("effort", event.target.value)}>
                    {effortOptions.map(({ value, label }) => <MenuItem key={value} value={value} dense
                      sx={{ minHeight: 28, px: 1.25, py: 0.25 }}>{label}</MenuItem>)}
                  </Select>
                </Tooltip>}
                {provider !== "canvas" && !providerDisabled && !details && !loading && (
                  <Button size="small" disabled={busy || connecting} onClick={() => void session.prepare()}>{connecting ? "正在连接…" : "连接 Agent"}</Button>
                )}
                {configuring && details && <CircularProgress size={15} aria-label="正在更新会话" />}
                <Box sx={{ flex: 1 }} />
                {state.canStop
                  ? <Button size="small" startIcon={<StopRoundedIcon />} onClick={() => void session.stop()}>停止</Button>
                  : <Tooltip title="发送" describeChild><span>
                    <Button type="submit" size="small" variant="contained" disableElevation aria-label="发送"
                      disabled={!canSend || busy || providerDisabled} endIcon={embedded ? undefined : <ArrowUpwardRoundedIcon />}
                      sx={embedded ? { borderRadius: "6px", minWidth: 30, p: 0.5 } : { borderRadius: "6px" }}>
                      {embedded ? <ArrowUpwardRoundedIcon fontSize="small" /> : "发送"}
                    </Button>
                  </span></Tooltip>}
              </Stack>
            </Stack>
          </Box>
          {embedded && referencePanel}
        </Box>
        {!embedded && referencePanel}
      </Box>

      {referencePicker?.kind === "canvas" && <AgentReferencePicker initialQuery={referencePicker.query} courseId={currentCourseId}
        onSelect={attachReference} onClose={() => setReferencePicker(undefined)} disableScrollLock={embedded} />}
      {referencePicker?.kind === "conversation" && <AgentConversationPicker initialQuery={referencePicker.query} conversations={conversations}
        currentId={currentId} courseId={currentCourseId} courses={knownCourses} onSelect={attachReference}
        onClose={() => setReferencePicker(undefined)} disableScrollLock={embedded} />}
      <Dialog open={!!dialog} onClose={() => setDialog(undefined)} disableScrollLock={embedded} fullWidth maxWidth="sm">
        {dialog === "rename" && current && (
          <Box component="form" onSubmit={(event) => { event.preventDefault(); void session.renameConversation(current.id, title); setDialog(undefined); }}>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogContent><TextField value={title} onChange={(event) => setTitle(event.target.value)} label="标题" autoFocus margin="dense" fullWidth inputProps={{ maxLength: 120 }} /></DialogContent>
            <DialogActions><Button onClick={() => setDialog(undefined)}>取消</Button><Button type="submit" disabled={!title.trim()}>保存</Button></DialogActions>
          </Box>
        )}
        {dialog === "course" && (
          <Box component="form" onSubmit={(event) => {
            event.preventDefault();
            const binding = knownCourses.get(courseToBind)?.id
              ?? (courseToBind === courseSelection(currentCourseId) ? currentCourseId : null) ?? null;
            bindCourse(binding);
            setDialog(undefined);
          }}>
            <DialogTitle>设置会话课程</DialogTitle>
            <DialogContent>
              <TextField select value={courseToBind} onChange={(event) => setCourseToBind(event.target.value)} label="课程" margin="dense" fullWidth>
                <MenuItem value={UNBOUND_COURSE}>未绑定课程</MenuItem>
                {courses.map((course) => <MenuItem key={course.id} value={String(course.id)}>{course.label}</MenuItem>)}
                {currentCourseId && !currentCourseOption &&
                  <MenuItem value={String(currentCourseId)}>{missingCourseLabel(currentCourseId)}</MenuItem>}
              </TextField>
            </DialogContent>
            <DialogActions>
              {currentCourseId && <Button type="button" color="inherit" sx={{ mr: "auto" }}
                onClick={() => { bindCourse(null); setDialog(undefined); }}>解除课程绑定</Button>}
              <Button onClick={() => setDialog(undefined)}>取消</Button>
              <Button type="submit">保存</Button>
            </DialogActions>
          </Box>
        )}
        {dialog === "remove" && current && (
          <>
            <DialogTitle>{videoSummary || fileSummary ? "删除总结和追问" : "从列表移除会话"}</DialogTitle>
            <DialogContent>
              <Typography>{current.title}</Typography>
              {current.nativeSessionId && <Typography variant="body2" color="text.secondary">原生 CLI 会话会保留。</Typography>}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDialog(undefined)}>取消</Button>
              <Button color="error" onClick={() => { void session.removeConversation(current.id); setDialog(undefined); }}>{videoSummary || fileSummary ? "删除" : "移除"}</Button>
            </DialogActions>
          </>
        )}
        {dialog === "regenerate" && videoSummary && <>
          <DialogTitle>重新生成课堂总结</DialogTitle>
          <DialogContent><Typography variant="body2">{videoSummary.provider
            ? "使用当前 Agent 重新读取所选小节，生成一条独立的总结会话。"
            : "重新读取原来选择的小节，并使用当前模型和总结设置。新结果会替换这条会话的总结与追问记录。"}</Typography></DialogContent>
          <DialogActions sx={{ flexWrap: "wrap" }}>
            <Button onClick={() => setDialog(undefined)}>取消</Button>
            <Button onClick={() => regenerate(false)}>仅用现有资料</Button>
            <Button variant="contained" onClick={() => regenerate(true)}>缺少字幕时转录后总结</Button>
          </DialogActions>
        </>}
        {dialog === "terminal" && details && (
          <>
            <DialogTitle>在终端继续</DialogTitle>
            <DialogContent>
              <Typography variant="body2" sx={{ mb: 1.5 }}>复制后应用会断开连接。终端沿用 CLI 的工具配置。退出终端后，从列表重开会话即可读回消息并接入 Canvas MCP。</Typography>
              <TextField value={details.terminalCommand} multiline fullWidth slotProps={{ input: { readOnly: true } }}
                inputProps={{ "aria-label": "终端恢复命令" }} sx={{ "& textarea": { fontFamily: "monospace" } }} />
            </DialogContent>
            <DialogActions><Button onClick={() => setDialog(undefined)}>关闭</Button><Button onClick={() => void copyTerminal()}>复制命令</Button></DialogActions>
          </>
        )}
      </Dialog>
    </>
  );
}
