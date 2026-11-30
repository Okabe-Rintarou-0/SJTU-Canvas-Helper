import AddRoundedIcon from "@mui/icons-material/AddRounded";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import NorthWestRoundedIcon from "@mui/icons-material/NorthWestRounded";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import HistoryRoundedIcon from "@mui/icons-material/HistoryRounded";
import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import AttachFileRoundedIcon from "@mui/icons-material/AttachFileRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SchoolOutlinedIcon from "@mui/icons-material/SchoolOutlined";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import {
  Alert, Autocomplete, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, IconButton, InputBase, List, ListItemButton, ListItemIcon, ListItemText, ListSubheader,
  Menu, MenuItem, Select, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Components } from "react-markdown";

import BasicLayout from "../components/layout";
import AgentTurnActivity from "../components/agent_turn_activity";
import AgentReferencePanel, { type ReferenceWindow } from "../components/agent_reference_panel";
import AgentReferencePicker from "../components/agent_reference_picker";
import MarkdownContent from "../components/markdown_content";
import InlineCitation from "../components/inline_citation";
import VideoSummaryScope from "../components/video_summary_scope";
import VideoSummarySources from "../components/video_summary_sources";
import { videoSummaryMarkdownComponents } from "../components/video_summary_citations";
import AgentProviderIcon, { AgentConversationIcons } from "../components/agent_provider_icon";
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
import { referenceWindowKey, resolveReferenceLink, type AgentReference } from "../lib/agent_references";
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
const pickerSx = {
  typography: "body2", width: "fit-content", minWidth: 0, maxWidth: "100%",
  "& .MuiSelect-select": { pl: 0.75, pr: 3, py: 0.5, "&:focus": { bgcolor: "action.hover" } },
  "& .MuiSelect-icon": { fontSize: 18, right: 2 },
} as const;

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

const Message = memo(function Message({ message, progress, canStop, onOpenReference, markdown, fileSummary,
  proposedCourseName, changesDisabled, onResolveUpdate }: {
  message: CanvasAgentChatMessage; progress?: ReplyProgress; canStop: boolean;
  onOpenReference: (reference: AgentReference) => void;
  markdown?: Components; fileSummary?: boolean;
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
        {!!message.references?.length && <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: message.content ? 0.75 : 0 }}>
          {message.references.map((reference) => <InlineCitation key={reference.id} title={reference.label}
            onClick={() => onOpenReference(reference)}>{reference.label}</InlineCitation>)}
        </Stack>}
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

export function CanvasAgentWorkspace({ embedded = false, onVideoCitation }: { embedded?: boolean;
  onVideoCitation?: (reference: Extract<AgentReference, { kind: "video" }>) => boolean;
}) {
  const state = useAISession(session);
  const { messages, input, provider, currentId, conversations, details, connecting, configuring, loading, progress, draftReferences, videoSummary } = state;
  const changingAccount = useAccountTransitioning();
  const [message] = useAppMessage();
  const [available, setAvailable] = useState<ExternalAgentProvider[] | null>(null);
  const config = useConfigSelector((state) => state.config.data);
  const [showHistory, setShowHistory] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<"rename" | "remove" | "terminal" | "regenerate" | "course">();
  const [title, setTitle] = useState("");
  const [collapsedCourses, setCollapsedCourses] = useState(() => new Set<string>());
  const [courseToBind, setCourseToBind] = useState(UNBOUND_COURSE);
  const [referencePicker, setReferencePicker] = useState<{ query: string; range?: [number, number] }>();
  const [workspace, setWorkspace] = useState(emptyWorkspace);
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);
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
  const canChangeModel = provider === "canvas" ? canvasModels.length > 0 : !!details?.models.length;
  const { modelOptions, modelGroupLabels } = useMemo(() => {
    const options = details?.models ?? [];
    const groups = new Map<string, typeof options>();
    const labels = new Map<string, string>();
    for (const option of options) {
      const id = option.group?.id ?? "";
      const group = groups.get(id);
      if (group) group.push(option);
      else groups.set(id, [option]);
      if (option.group) labels.set(id, option.group.label);
    }
    return { modelOptions: Array.from(groups.values()).flat(), modelGroupLabels: labels };
  }, [details?.models]);
  const selectedModel = modelOptions.find(({ value }) => value === details?.model) ?? null;
  const effortOptions = details?.efforts.map((option) =>
    option.value === "default" ? { ...option, label: "默认档位" } : option) ?? [];
  const selectedEffort = effortOptions.find(({ value }) => value === details?.effort);
  const canSend = (!videoSummary || !!videoSummary.text) && (!!input.trim() || draftReferences.length > 0);
  const knownReferences = useMemo(() => {
    const references = new Map<string, AgentReference>();
    for (const item of messages) {
      for (const reference of item.references ?? []) {
        if (!references.has(reference.id)) references.set(reference.id, reference);
      }
    }
    return references;
  }, [messages]);
  const openReference = useCallback((reference: AgentReference) => {
    const key = referenceWindowKey(reference);
    const timed = reference.kind === "video" && reference.timeMs != null;
    const seekRequest = timed ? crypto.randomUUID() : undefined;
    setWorkspace((previous) => {
      const index = previous.windows.findIndex((window) => window.key === key);
      const nextWindow = { key, reference, seekRequest };
      const windows = index === -1 ? [...previous.windows, nextWindow] : timed
        ? previous.windows.map((item, position) => position === index ? nextWindow : item)
        : previous.windows;
      return { windows, activeKey: key, visible: true };
    });
  }, []);
  const summaryMarkdown = useMemo(() => {
    if (!videoSummary?.scopes.length) return undefined;
    const references = videoSummaryReferences(videoSummary.namespace, videoSummary.scopes);
    const markdown = videoSummaryMarkdownComponents(videoSummary.scopes, references.size ? (_scope, key, seconds) => {
      const recording = references.get(key);
      if (!recording) return;
      const timed = { ...recording, timeMs: seconds * 1000 };
      if (!onVideoCitation?.(timed)) openReference(timed);
    } : undefined);
    const VideoCitation = markdown.a;
    return {
      ...replyMarkdown,
      a: (props) => props.href?.startsWith("#ref=") && props.href
        ? <ReferenceLink href={props.href}>{props.children}</ReferenceLink> : <VideoCitation {...props} />,
    } satisfies Components;
  }, [onVideoCitation, openReference, videoSummary?.namespace, videoSummary?.scopes]);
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
  }, [available, currentId, navigationDisabled, provider, providerDisabled, state.connectionError]);
  useLayoutEffect(() => {
    stickToBottom.current = true;
    setMenuAnchor(null);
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
    if (body && stickToBottom.current) body.scrollTo?.({ top: body.scrollHeight, behavior: "instant" });
  }, [messages, progress?.steps, workspace.visible]);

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
    void session.send(input);
  };
  const regenerate = (transcribeMissing: boolean) => {
    if (!videoSummary || !summaryOwner || busy) return;
    setDialog(undefined);
    void session.startVideoSummary({ scopes: videoSummary.scopes, title: current?.title ?? videoSummary.title,
      namespace: withSummaryModelIdentity(videoSummary.namespace, videoSummaryModelIdentity(config, state.canvasModelProfile)),
      canvasModelProfile: state.canvasModelProfile,
      organization: videoSummary.organization, cleanUpPpt: config?.experimental_ppt_cleanup === true,
      summaryOptions: videoSummaryOptions(config ?? undefined), generateTopics: config?.experimental_video_topics === true,
      force: true, transcribeMissing }, summaryOwner, { sidebar: embedded });
  };
  const changeInput = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const { value, selectionStart } = event.target;
    session.update({ input: value });
    if (busy || selectionStart == null) return;
    const mention = /(?:^|[^a-z0-9_@])@([^\s@]*)$/i.exec(value.slice(0, selectionStart));
    if (!mention) return;
    const start = selectionStart - mention[1].length - 1;
    if (input[start] !== "@") setReferencePicker({ query: mention[1], range: [start, selectionStart] });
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
    else modelInputRef.current?.focus();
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

  return (
    <>
      <Box sx={{
        display: "grid", position: "relative",
        flex: 1, minHeight: 0, minWidth: 0,
        gridTemplateColumns: embedded ? "minmax(0, 1fr)" : { xs: "minmax(0, 1fr)", md: "204px minmax(0, 1fr)",
          lg: workspace.visible ? "204px minmax(0, 1fr) minmax(320px, 34%)" : "228px minmax(0, 1fr)" },
        gridTemplateRows: embedded ? (showHistory ? "minmax(0, 35%) minmax(0, 1fr)" : "minmax(0, 1fr)")
          : { xs: showHistory ? "minmax(0, 35%) minmax(0, 1fr)" : "minmax(0, 1fr)", md: "minmax(0, 1fr)" },
      }}>
        <Stack component="aside" aria-label="会话历史" sx={{
          display: embedded ? (showHistory ? "flex" : "none") : { xs: showHistory ? "flex" : "none", md: "flex" }, minHeight: 0,
          borderStyle: "solid", borderWidth: embedded ? "0 0 1px" : { xs: "0 0 1px", md: "0 1px 0 0" },
          borderColor: "divider", pr: { md: 1.5 },
        }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ pl: 1, pb: 1 }}>
            <Typography variant="subtitle2" color="text.secondary">会话</Typography>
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
                      onClick={() => { setShowHistory(false); void session.selectConversation(item.id, { sidebar: embedded }); }}
                      aria-label={`${title} · ${summaryKind ? SUMMARY_KIND_LABELS[summaryKind] : AGENT_NAMES[item.provider]}`}
                      aria-current={currentId === item.id ? "true" : undefined}
                      sx={{ gap: 0.75, mb: 0.25, px: 0.75, py: 0.5, minHeight: 30, borderRadius: "6px" }}
                    >
                      <AgentConversationIcons provider={item.provider} agentLabel={AGENT_NAMES[item.provider]} summaryKind={summaryKind} />
                      <ListItemText primary={title} sx={{ m: 0 }} slotProps={{
                        primary: { noWrap: true, title, fontWeight: currentId === item.id ? 600 : 400 },
                      }} />
                      {state.runningIds.includes(item.id) && <CircularProgress size={13} aria-label="会话进行中" sx={{ flexShrink: 0 }} />}
                    </ListItemButton>;
                  })}
                </List>
              </Box>;
            })}
          </List>
        </Stack>

        <Box sx={{ display: "grid", gridTemplateRows: "auto auto minmax(0, 1fr) auto", minWidth: 0, minHeight: 0 }}>
          <Stack direction="row" alignItems="center" spacing={0.75} sx={{ pl: { xs: 0, md: 2.5 }, pr: 0.5, pb: 1, minHeight: 40, minWidth: 0 }}>
            <Tooltip title="会话历史">
              <IconButton aria-label="会话历史" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)} sx={{ display: embedded ? "inline-flex" : { md: "none" } }}>
                <HistoryRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="subtitle1" component="h1" fontWeight={650} noWrap>{currentTitle ?? "新会话"}</Typography>
              {currentCourseLabel && <Typography variant="caption" color="text.secondary" display="block" title={currentCourseLabel} noWrap>
                {currentCourseLabel}
              </Typography>}
            </Box>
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
                <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
                  {current.nativeSessionId && details?.terminalCommand && (
                    <MenuItem onClick={() => { setMenuAnchor(null); setDialog("terminal"); }}>
                      <ListItemIcon><TerminalRoundedIcon fontSize="small" /></ListItemIcon>在终端继续
                    </MenuItem>
                  )}
                  {videoSummary && summaryOwner && <MenuItem onClick={() => { setMenuAnchor(null); setDialog("regenerate"); }}>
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
                    <Typography variant="caption" color="text.secondary">课堂总结 · 使用设置中的模型</Typography>
                    <Box component="details" sx={{ fontSize: 13, "& summary": { cursor: "pointer" } }}>
                      <summary>所选 {videoSummary.scopes.reduce((count, scope) => count + scope.videos.length, 0)} 小节</summary>
                      <VideoSummaryScope scopes={videoSummary.scopes} />
                    </Box>
                    <VideoSummarySources sources={videoSummary.sources} legacyCoverage={videoSummary.coverage} />
                    {videoSummary.cacheNotice && <Typography variant="caption" color="text.secondary">{videoSummary.cacheNotice}</Typography>}
                  </Stack>}
                  {messages.map((item) => <Message key={item.id} message={item} progress={item.pending ? progress : undefined}
                    canStop={!!item.pending && state.canStop} onOpenReference={openReference} markdown={summaryMarkdown} fileSummary={!!fileSummary}
                    proposedCourseName={knownCourses.get(String(item.conversationUpdate?.courseId))?.name}
                    changesDisabled={busy || connecting} onResolveUpdate={session.resolveConversationUpdate} />)}
                  {videoSummary && lastReply?.error && !videoSummary.saved && summaryOwner && <Button size="small" disabled={busy}
                    onClick={() => setDialog("regenerate")} sx={{ alignSelf: "flex-start" }}>重试总结</Button>}
                  {fileSummary && failedPrompt?.content === fileSummaryOpening && <Button size="small" disabled={busy}
                    onClick={() => void session.send(fileSummaryOpening)} sx={{ alignSelf: "flex-start" }}>重试总结</Button>}
                  {failedPrompt && canChangeModel && !providerDisabled && (
                    <Button size="small" disabled={busy} onClick={changeModelAndRetry} sx={{ alignSelf: "flex-start" }}>
                      换模型重试
                    </Button>
                  )}
                </Stack>
              </ReferenceContext.Provider>
            ) : (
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
            <Stack spacing={0.75} sx={{
              maxWidth: chatWidth, mx: "auto", p: { xs: 0.75, sm: 1 }, border: 1, borderColor: "divider", borderRadius: "8px",
              "&:focus-within": { borderColor: "text.secondary" },
            }}>
              {!!draftReferences.length && <Stack direction="row" flexWrap="wrap" gap={0.5}>
                {draftReferences.map((reference) => <Chip key={reference.id} size="small" variant="outlined"
                  label={reference.label} title={reference.label} sx={{ maxWidth: "100%", borderRadius: "4px", height: 22 }} onClick={() => openReference(reference)}
                  onDelete={() => session.removeDraftReference(reference.id)} />)}
              </Stack>}
              <InputBase
                inputRef={composerRef}
                value={input} onChange={changeInput}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  send();
                }}
                multiline minRows={2} maxRows={6} fullWidth disabled={changingAccount} sx={{ p: 0.5, typography: "body2" }}
                placeholder="描述你的需求，输入 @ 添加引用"
                inputProps={{ "aria-label": "消息" }}
              />
              <Stack direction="row" flexWrap="wrap" alignItems="center" gap={0.5}>
                {fileSummary && !busy && <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ width: "100%" }}>
                  {fileSummarySuggestions.map((suggestion) => (
                    <Chip key={suggestion} size="small" variant="outlined" label={suggestion}
                      onClick={() => { session.update({ input: suggestion }); composerRef.current?.focus(); }} />
                  ))}
                </Stack>}
                <Tooltip title="添加引用（@）">
                  <span><IconButton size="small" aria-label="添加引用" disabled={busy} onClick={() => setReferencePicker({ query: "" })}>
                    <AttachFileRoundedIcon fontSize="small" />
                  </IconButton></span>
                </Tooltip>
                <Button size="small" startIcon={<SchoolOutlinedIcon fontSize="small" />}
                  aria-label={currentCourseId ? "修改或取消绑定课程" : "绑定课程"}
                  title={currentCourseLabel || undefined} onClick={openCoursePicker}
                  disabled={navigationDisabled || state.managingData}
                  sx={{ minWidth: 0, maxWidth: { xs: 140, sm: 200 }, color: "text.secondary" }}>
                  <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {currentCourseOption?.name || currentCourseLabel || "绑定课程"}
                  </Box>
                </Button>
                {!videoSummary && <Select input={<InputBase />} inputProps={{ "aria-label": "Agent" }}
                  value={provider} renderValue={(value) => <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                    <AgentProviderIcon provider={value} size={15} />{AGENT_NAMES[value]}
                  </Box>} disabled={busy || connecting} sx={pickerSx}
                  onChange={(event) => {
                    void session.changeProvider(event.target.value as AgentProvider, embedded);
                    void session.prepare();
                    setShowHistory(false);
                  }}>
                  {(Object.keys(AGENT_NAMES) as AgentProvider[]).filter((value) => value === "canvas" || value === provider
                    || externalAgentEnabled(value, config)).map((value) => (
                    <MenuItem key={value} value={value} sx={{ gap: 1 }}
                      disabled={value !== "canvas" && value !== provider && !available?.includes(value)}>
                      <AgentProviderIcon provider={value} size={16} />
                      {AGENT_NAMES[value]}{value === provider && providerDisabled ? "（已停用）"
                        : value !== "canvas" && available && !available.includes(value as ExternalAgentProvider) ? "（未安装）" : ""}
                    </MenuItem>
                  ))}
                </Select>}
                {provider === "canvas" && (canChangeModel || !!state.canvasModelProfile) && (
                  <Select input={<InputBase />} inputRef={canvasModelInputRef} inputProps={{ "aria-label": "模型" }}
                    sx={{ ...pickerSx, maxWidth: "min(100%, 16rem)", "& .MuiSelect-select": {
                      ...pickerSx["& .MuiSelect-select"], overflow: "hidden", textOverflow: "ellipsis",
                    } }} displayEmpty value={state.canvasModelProfile ?? ""} disabled={busy}
                    renderValue={(name) => name ? canvasModels.find((entry) => entry.name === name)?.model
                      || "模型配置已不可用" : defaultCanvasModel}
                    onChange={(event) => void session.setCanvasModelProfile(event.target.value || null)}>
                    <MenuItem value=""><ListItemText primary="设置中的默认模型" secondary={defaultCanvasModel} /></MenuItem>
                    {state.canvasModelProfile && !canvasModels.some(({ name }) => name === state.canvasModelProfile) && (
                      <MenuItem value={state.canvasModelProfile} disabled>模型配置已不可用</MenuItem>
                    )}
                    {canvasModels.map(({ name, model }) => (
                      <MenuItem key={name} value={name}><ListItemText primary={model} secondary={name} /></MenuItem>
                    ))}
                  </Select>
                )}
                {provider !== "canvas" && !providerDisabled && canChangeModel && details && (
                  <Autocomplete
                    size="small" openOnFocus disableClearable={!!details.model} disabled={busy || connecting}
                    data-model-label={selectedModel?.label ?? defaultModelLabel}
                    options={modelOptions} getOptionLabel={({ label }) => label}
                    getOptionKey={({ value }) => value}
                    isOptionEqualToValue={(a, b) => a.value === b.value}
                    value={selectedModel}
                    onChange={(_, option) => { if (option) void session.setOption("model", option.value); }}
                    groupBy={modelGroupLabels.size ? (option) => option.group?.id ?? "" : undefined}
                    filterOptions={(options, { inputValue }) => {
                      const query = inputValue.trim().toLowerCase();
                      return options.filter(({ value, label, group }) =>
                        `${label} ${value} ${group?.label ?? ""}`.toLowerCase().includes(query));
                    }}
                    renderGroup={({ key, group, children }) => {
                      const label = modelGroupLabels.get(group);
                      return (
                        <li key={key}>
                          {label && <ListSubheader component="div" sx={{ lineHeight: "32px", bgcolor: "background.paper" }}>{label}</ListSubheader>}
                          <Box component="ul" sx={{ p: 0 }}>{children}</Box>
                        </li>
                      );
                    }}
                    renderOption={(props, option) => {
                      const { key, ...other } = props;
                      return (
                        <Box component="li" {...other} key={key} title={option.value}>
                          <ListItemText primary={option.label}
                            secondary={provider === "codex" && option.value !== option.label ? option.value : undefined} />
                        </Box>
                      );
                    }}
                    slotProps={{ popper: { sx: { minWidth: "min(320px, calc(100vw - 24px))" } } }}
                    renderInput={(params) => <TextField {...params} variant="standard" inputRef={modelInputRef}
                      InputProps={{ ...params.InputProps, disableUnderline: true }}
                      inputProps={{ ...params.inputProps, "aria-label": "模型", title: selectedModel?.label }}
                      placeholder={defaultModelLabel} />}
                    sx={{
                      display: "inline-grid", width: "fit-content", minWidth: 0, maxWidth: "min(100%, 16rem)",
                      gridTemplateColumns: "minmax(0, 1fr)",
                      // The selected label supplies the intrinsic width without resizing as search text changes.
                      "&::before": {
                        content: "attr(data-model-label)", gridArea: "1 / 1", visibility: "hidden",
                        typography: "body2", whiteSpace: "nowrap", overflow: "hidden", pl: 0.75, pr: 4.25,
                      },
                      "& > .MuiFormControl-root": { gridArea: "1 / 1", minWidth: 0 },
                      "& .MuiInput-root": { typography: "body2", pl: 0.75 },
                    }}
                  />
                )}
                {!providerDisabled && !!effortOptions.length && (
                  <Select input={<InputBase />} inputProps={{ "aria-label": "推理档位" }} sx={pickerSx} disabled={busy || connecting}
                    displayEmpty
                    value={selectedEffort?.value ?? ""}
                    renderValue={() => selectedEffort?.label ?? "推理档位"}
                    onChange={(event) => void session.setOption("effort", event.target.value)}>
                    {effortOptions.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
                  </Select>
                )}
                {provider !== "canvas" && !providerDisabled && !details && !loading && (
                  <Button size="small" disabled={busy || connecting} onClick={() => void session.prepare()}>{connecting ? "正在连接…" : "连接 Agent"}</Button>
                )}
                {configuring && details && <CircularProgress size={15} aria-label="正在更新会话" />}
                <Box sx={{ flex: 1 }} />
                {state.canStop
                  ? <Button size="small" startIcon={<StopRoundedIcon />} onClick={() => void session.stop()}>停止</Button>
                  : <Button type="submit" size="small" variant="contained" disableElevation endIcon={<ArrowUpwardRoundedIcon />}
                    disabled={!canSend || busy || providerDisabled} sx={{ borderRadius: "6px" }}>发送</Button>}
              </Stack>
            </Stack>
          </Box>
        </Box>
        {!!workspace.windows.length && <AgentReferencePanel {...workspace} overlay={embedded} onClose={closeReference}
          onHide={() => setWorkspace((previous) => ({ ...previous, visible: false }))}
          onSelect={(activeKey) => setWorkspace((previous) => ({ ...previous, activeKey }))} />}
      </Box>

      {referencePicker && <AgentReferencePicker initialQuery={referencePicker.query} courseId={currentCourseId} onSelect={attachReference}
        onClose={() => setReferencePicker(undefined)} />}
      <Dialog open={!!dialog} onClose={() => setDialog(undefined)} fullWidth maxWidth="sm">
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
            if (current) void session.setConversationCourse(current.id, binding);
            else session.setDraftCourse(binding);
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
            <DialogActions><Button onClick={() => setDialog(undefined)}>取消</Button><Button type="submit">保存</Button></DialogActions>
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
          <DialogContent><Typography variant="body2">重新读取原来选择的小节，并使用当前模型和总结设置。相同设置下的总结与追问记录会被新结果替换。</Typography></DialogContent>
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
