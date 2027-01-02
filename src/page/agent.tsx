import { AgentTurns } from "../components/agent_turns";
import { historyDirection } from "../lib/shortcuts";
import { formatVideoTimestamp } from "../lib/video_library";
import { WorkspaceActivity } from "../lib/workspace_activity";
import { useCompanionContext } from "../lib/page_agent_context";
import ClassAudioPicker from "../components/class_audio_picker";
import { SyncIcon } from "../lib/action_icons";
import { attachImages } from "../lib/agent_images";
import AgentLearningViews from "../components/agent_learning_views";
import AgentLinkedFiles from "../components/agent_linked_files";
import CourseInstructions from "../components/agent_course_instructions";
import { ConversationRow } from "../components/agent_archive";
import { useArchiveAction, useConversationScope, conversationFilterSlots } from "../lib/use_agent_archive";
import SidebarGrip from "../components/sidebar_grip";
import { usePageState } from "../lib/page_memory";
import { useContextBack, PaneSurface, SplitDock, type OpenRecording } from "../lib/split_context";
import { Archive, ArchiveRestore, Link2, PanelLeftClose, PanelLeftOpen, Video, SlidersHorizontal } from "lucide-react";
import { useWorkspace, usePreference } from "../lib/workspace_preferences";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import NorthWestRoundedIcon from "@mui/icons-material/NorthWestRounded";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import AttachFileRoundedIcon from "@mui/icons-material/AttachFileRounded";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SchoolOutlinedIcon from "@mui/icons-material/SchoolOutlined";
import { ModelIcon } from "../components/llm_brand_icon";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import FilterListRoundedIcon from "@mui/icons-material/FilterListRounded";
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, IconButton, InputBase, List, ListItemButton, ListItemIcon, ListItemText,
  Menu, MenuItem, Popover, Select, Stack, Switch, TextField, Tooltip, Typography,
} from "@mui/material";
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Components } from "react-markdown";
import { Link as RouterLink, useInRouterContext } from "react-router-dom";

import BasicLayout from "../components/layout";
import AgentTurnActivity from "../components/agent_turn_activity";

import AgentReferencePanel, { type ReferenceWindow } from "../components/agent_reference_panel";
import AgentReferencePicker from "../components/agent_reference_picker";
import AgentConversationPicker from "../components/agent_conversation_picker";
import AgentMessageInput, { type AgentMessageInputHandle } from "../components/agent_message_input";
import AgentReplySelectionAction from "../components/agent_reply_selection_action";
import AgentModelMenu from "../components/agent_model_menu";
import MarkdownContent from "../components/markdown_content";
import InlineCitation from "../components/inline_citation";
import AgentProviderIcon, { AgentConversationProvider, AgentConversationTitle, UnreadDot } from "../components/agent_provider_icon";
import { useAccountTransitioning } from "../lib/account_transition";
import { Plus, FilePlus2, FilePenLine, FileMinus2, GitBranchPlus, ListPlus } from "lucide-react";
import { NativeControls, NativeCommands, ImageList } from "../components/agent_native_controls";
import type { WorkspaceFile } from "../components/workspace_reader";
import ConversationFiles from "../components/conversation_files";
import { shallowEqual } from "react-redux";
import { useSyncExternalStore } from "react";
import { conversationSummaryKind, SUMMARY_KIND_LABELS, summaryTitleWithoutCourse } from "../lib/agent_summaries";
import {
  canvasAgentSession as session, recordingTopicKeys, fileCourseId,
  type AgentConversation, type AgentProvider, type ReplyProgress,
} from "../lib/canvas_agent_session";
import { externalAgentEnabled, EXTERNAL_AGENT_NAMES, modelDisplayName, type ExternalAgentProvider } from "../lib/external_agents";
import { useConfigSelector } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import { DEFAULT_LLM_BASE_URL, normalizeLlmModel } from "../lib/llm_config";
import type { AgentInteraction, CanvasAgentChatMessage } from "../lib/model";
import { referenceMentions, referenceWindowKey, type AgentReference } from "../lib/agent_references";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { ReferenceContext, citationLinks, workspaceLinks, type FileLinks } from "../components/agent_citations";
import { useAgentCourses } from "../lib/use_agent_courses";
import { validConversationUpdate } from "../lib/agent_presentation";

const AGENT_NAMES: Record<AgentProvider, string> = { canvas: "Canvas Agent", ...EXTERNAL_AGENT_NAMES };
const PICKER_NAMES = { ...AGENT_NAMES, dsh: "DSH", codex: "Codex", "claude-code": "Claude Code" };
const historyLabels = { chat: "普通对话", ...SUMMARY_KIND_LABELS };
type HistoryKind = keyof typeof historyLabels;
const historyKinds = Object.keys(historyLabels) as HistoryKind[];
const defaultHistoryKinds = historyKinds.filter(kind => kind !== "subtitleProofread");
const historyKindsKey = "canvas-agent-history-kinds";

function readHistoryKinds() {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(historyKindsKey) ?? "null");
    const selected = historyKinds.filter(kind => Array.isArray(stored) && stored.includes(kind));
    if (selected.length) return selected;
  } catch { /* Use defaults. */ }
  return defaultHistoryKinds;
}

const UNBOUND_COURSE = "unbound";

function courseSelection(courseId?: number | null) {
  return courseId?.toString() ?? UNBOUND_COURSE;
}

// Keep position available to screen readers and on hover, without widening
// the chip or losing the distinction between two points in one recording.
function referenceLocationLabel(reference: AgentReference) {
  if (reference.kind === "file" && reference.sheet) return reference.label + " / " + reference.sheet;
  if (reference.kind === "file" && reference.page) return reference.label + " 第 " + reference.page + " 页";
  if (reference.kind !== "video" || reference.timeMs == null) return reference.label;
  const time = formatVideoTimestamp(Math.floor(reference.timeMs / 1000));
  return reference.label.endsWith(time) ? reference.label : reference.label + " · " + time;
}

function missingCourseLabel(courseId: number) {
  return `Canvas 课程 ${courseId}`;
}
const SUGGESTIONS = [
  "结合各门课的教学大纲和作业截止时间，安排本周学习计划。",
  "梳理最近的课堂录像和相关课件，帮我整理复习重点并附上引用。",
  "看看我有哪些未提交的作业，结合课程资料给出完成建议。",
];

const MORE_STUDENT = [
  "找出这周新增的课件，按课程列出值得先读的部分。",
  "根据最近的课堂内容出三道自测题，等我回答后再讲解。",
  "检查未来两周的截止时间，找出任务最集中的几天。",
];
const TEACHING_SUGGESTIONS = [
  "汇总本周即将截止的任务，列出需要提醒学生的事项。",
  "对照讲义检查作业题目，找出可能引起歧义的表述。",
  "根据本周课件整理一份助教答疑提纲，标注知识点对应的页码。",
  "根据作业要求拟一份评分细则，列出得分点和常见失分原因。",
  "结合教学大纲和课堂录像，设计五道能检查理解程度的课后练习。",
];

const chatWidth = 760;
const defaultModelLabel = "CLI 默认";
const controlSx = {
  minWidth: 0, minHeight: 28, borderRadius: "999px", color: "text.secondary",
  fontSize: "0.8125rem", fontWeight: 600, lineHeight: "20px", height: 28,
  "&:not(.Mui-disabled):hover, &.Mui-focused, &.Mui-focusVisible": { bgcolor: "action.hover" },
} as const;
const controlIconSx = { fontSize: 16, flexShrink: 0 } as const;
const controlContentSx = { display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 } as const;
const labelButtonSx = { ...controlSx, gap: 0.75, px: 0.75, py: 0.25, maxWidth: "100%" } as const;
const controlLabelSx = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", userSelect: "none" } as const;
const selectControlSx = {
  ...controlSx, minWidth: 28, maxWidth: "100%",
  // Override MUI’s reserved arrow padding even when its styles load last.
  "&& .MuiSelect-select.MuiSelect-select": { px: 0.75, py: 0, height: 28, display: "flex", alignItems: "center", borderRadius: "inherit" },
  "& .MuiSelect-icon": { display: "none" },
} as const;
// A split pane or dock can have just as much room as the main chat.
const iconOnlySx = {
  width: 28, height: 28, flexShrink: 0, p: 0,
  "&& .MuiSelect-select.MuiSelect-select": { p: 0, display: "grid", placeItems: "center" },
  "& .picker-label": { display: "none" },
} as const;
const optionTextSlots = { primary: { variant: "body2" }, secondary: { variant: "caption", component: "div" } } as const;
const modelMenuProps = { slotProps: { paper: { sx: { maxWidth: "calc(100vw - 32px)", userSelect: "none" } } } };
const effortMenuProps = { slotProps: { list: { sx: { py: 0.5 } } } };
function VideoSummaryOptions({ instruction, topics, disabled }: {
  instruction?: string; topics?: boolean; disabled: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const titleId = useId();
  return <>
    <Button size="small" type="button" aria-haspopup="dialog" aria-expanded={!!anchor}
      sx={{ ...labelButtonSx, flexShrink: 0 }} onClick={event => setAnchor(event.currentTarget)}>
      <SlidersHorizontal size={15} />总结选项
    </Button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} disableScrollLock
      anchorOrigin={{ vertical: "top", horizontal: "right" }} transformOrigin={{ vertical: "bottom", horizontal: "right" }}
      slotProps={{ paper: { role: "dialog", "aria-labelledby": titleId, sx: { width: 352, p: 2, borderRadius: 2, mt: -1.5 } } }}>
      <Stack spacing={1.5}>
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Typography variant="subtitle2" id={titleId}>本次总结</Typography>
          <Button size="small" sx={{ minWidth: 0 }} onClick={() => setAnchor(null)}>完成</Button>
        </Stack>
        <TextField size="small" multiline minRows={3} maxRows={7} fullWidth disabled={disabled}
          label="补充提示词" placeholder="例如，按课堂例题组织笔记" value={instruction ?? ""}
          slotProps={{ htmlInput: { "aria-label": "本次课堂总结提示词" },
            input: { endAdornment: instruction && <IconButton size="small" aria-label="移除课堂总结提示词"
              sx={{ alignSelf: "flex-start" }} disabled={disabled} onClick={() => session.update({ draftInstruction: undefined })}>
              <CloseRoundedIcon sx={{ fontSize: 16 }} />
            </IconButton> } }}
          onChange={event => session.update({ draftInstruction: event.target.value })} />
        {topics !== undefined && <Stack component="label" direction="row" alignItems="center" justifyContent="space-between">
          <Typography variant="body2">生成课堂主题</Typography>
          <Switch size="small" checked={topics} disabled={disabled}
            onChange={event => session.update({ draftGenerateVideoTopics: event.target.checked })} />
        </Stack>}
      </Stack>
    </Popover>
  </>;
}

const replyMarkdown: Components = {
  ...citationLinks,
  ...workspaceLinks,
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
  const current = progress.steps[progress.steps.length - 1]?.replace(/ · 已用 \d+ 秒$/, "");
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

const AssistantText = memo(function AssistantText({ content, pending }: {
  content: string; pending?: boolean;
}) {
  return <MarkdownContent components={replyMarkdown} recoverWrappedMath recoverCjkStrong renderMermaid streaming={pending} highlightCode={!pending}>
    {content}
  </MarkdownContent>;
});

function MessageReferences({ references, onOpenReference, afterText = false }: {
  references?: readonly AgentReference[]; onOpenReference: (reference: AgentReference) => void; afterText?: boolean;
}) {
  if (!references?.length) return null;
  return <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ mt: afterText ? 0.75 : 0 }}>
    {references.map((reference) => <InlineCitation key={reference.id} title={referenceLocationLabel(reference)} ariaLabel={referenceLocationLabel(reference)}
      onClick={() => onOpenReference(reference)}>{reference.label}</InlineCitation>)}
  </Stack>;
}

function CopyReplyButton({ content }: { content: string }) {
  const [notify] = useAppMessage();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      notify.success("回复已复制");
    } catch {
      notify.error("无法复制回复");
    }
  };
  return <Tooltip title="复制回复">
    <IconButton size="small" aria-label="复制回复" onClick={() => void copy()} sx={{ mt: 0.5, color: "text.secondary" }}>
      <ContentCopyOutlinedIcon sx={{ fontSize: 16 }} />
    </IconButton>
  </Tooltip>;
}

function ReplyFiles({ changes }: { changes: NonNullable<CanvasAgentChatMessage["workspaceChanges"]> }) {
  const links = useContext(ReferenceContext)?.files;
  const [expanded, setExpanded] = useState(false);
  return <Stack sx={{ mt: 1, maxWidth: 520, gap: 0.25 }} aria-label="本轮工作区变更">
    <Typography variant="caption" color="text.secondary">本轮工作区变更 · {changes.length}</Typography>
    {(expanded ? changes : changes.slice(0, 4)).map(({ kind, name }) => {
      const Icon = kind === "新增" ? FilePlus2 : kind === "修改" ? FilePenLine : FileMinus2;
      const open = kind !== "移除" ? links?.get("./" + name) : undefined;
      return <Button key={name} size="small" color="inherit" disabled={!open} onClick={open}
        title={open ? "打开当前文件 · " + name : name} startIcon={<Icon size={16} />}
        sx={{ justifyContent: "flex-start", textTransform: "none", fontWeight: 500, gap: .5, px: 1, minWidth: 0 }}>
        <Typography variant="inherit" noWrap>{name}</Typography>
        <Typography variant="caption" sx={{ ml: "auto", flexShrink: 0, color: "text.secondary" }}>
          {kind !== "移除" && links && !open ? "已移走" : kind}
        </Typography>
      </Button>;
    })}
    {changes.length > 4 && <Button size="small" sx={{ alignSelf: "flex-start" }} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : `另有 ${changes.length - 4} 个文件`}
    </Button>}
  </Stack>;
}

const Message = memo(function Message({ message, progress, canStop, onOpenReference,
  proposedCourseName, changesDisabled, onResolveUpdate, onEdit, onBranch, pendingInteractions, agent }: {
  message: CanvasAgentChatMessage; progress?: ReplyProgress; canStop: boolean;
  onOpenReference: (reference: AgentReference) => void;
  proposedCourseName?: string; changesDisabled: boolean;
  onResolveUpdate: (messageId: string, accept: boolean) => void;
  onBranch?: (id: string) => void;
  onEdit?: (message: CanvasAgentChatMessage) => void;
  pendingInteractions?: AgentInteraction[];
  agent: string;
}) {
  if (message.role === "user") {
    const mentions = referenceMentions(message.content, message.references ?? []);
    const attachments = message.references?.filter(ref => !mentions.some(m => m.reference === ref));
    return (
      <Stack className="agent-turn" sx={{ alignSelf: "flex-end", maxWidth: { xs: "94%", sm: "82%" }, minWidth: 0, alignItems: "flex-end" }}>
        <Box sx={{ px: 1.75, py: 1, borderRadius: "6px", bgcolor: "action.hover", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%" }}>
          {message.linkedFileNames?.map((name, i) => <Typography key={i} variant="caption" display="block" color="text.secondary">只读附件 {name}</Typography>)}
          {!!message.imageCount && <Typography display="block" variant="caption" color="text.secondary">已发送 {message.imageCount} 张图片</Typography>}
          {mentions.map(({ from, to, reference }, index) => <span key={from}>
            {message.content.slice(mentions[index - 1]?.to ?? 0, from)}
            <InlineCitation title={referenceLocationLabel(reference)} onClick={() => onOpenReference(reference)}>{message.content.slice(from, to).replace(/^(@@?)「(.*)」$/, "$1$2")}</InlineCitation>
          </span>)}
          {message.content.slice(mentions[mentions.length - 1]?.to ?? 0)}
          <MessageReferences references={attachments} onOpenReference={onOpenReference} afterText={!!message.content} />
        </Box>
        {onEdit && <Tooltip title="编辑并重发">
          <IconButton size="small" aria-label="编辑并重发" onClick={() => onEdit(message)} sx={{ mt: 0.25, color: "text.secondary" }}>
            <EditOutlinedIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Tooltip>}
      </Stack>
    );
  }
  const update = validConversationUpdate(message.conversationUpdate) ? message.conversationUpdate : undefined;

  return (
    <Box sx={{ minWidth: 0, overflowWrap: "anywhere", "& p:first-of-type": { mt: 0 },
      "& pre": { overflow: "auto", bgcolor: "action.hover", borderRadius: "6px", p: 1.25, fontSize: "0.875em" },
    }}>
      <AgentTurnActivity message={message} agent={agent} pending={pendingInteractions} />
      {!!message.proofreadSteps?.length && <Box component="details" sx={{ color: "text.secondary", typography: "body2", mb: 1,
        "& summary": { cursor: "pointer", lineHeight: "28px" }, "& ol": { my: 0.5, pl: 3 } }}>
        <summary>精校过程 · {message.proofreadSteps.length} 步</summary>
        <ol>{message.proofreadSteps.map((step, index) => <li key={index}>{step}</li>)}</ol>
      </Box>}
      {message.content && (
        <Box data-agent-reply={message.pending || message.error ? undefined : message.id} sx={{ color: message.error ? "error.main" : "text.primary" }}>
          <AssistantText content={message.content} pending={message.pending} />
        </Box>
      )}

      {!!message.workspaceChanges?.length && <ReplyFiles changes={message.workspaceChanges} />}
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
      {message.learningViews && <AgentLearningViews views={message.learningViews} />}
      {message.stopped && message.content !== "已停止回答。" && (
        <Typography variant="body2" color="text.secondary">
          {message.stopSource === "app" ? "已通过应用的停止按钮结束。"
            : message.stopSource === "agent" ? "Agent 中断了本次回复。" : "已停止回答。"}
        </Typography>
      )}
      {!message.pending && message.content.trim() && <Stack direction="row" alignItems="center" spacing={.25}>
        <CopyReplyButton content={message.content} />
        {onBranch && !message.error && !message.stopped && <Tooltip title="从这里开新会话，可更换 Agent">
          <IconButton size="small" aria-label="从这里开新会话" onClick={() => onBranch(message.id)}><GitBranchPlus size={15} /></IconButton>
        </Tooltip>}
      </Stack>}
      {message.pending && progress && <ReplyActivity progress={progress} canStop={canStop} />}
    </Box>
  );
});

type ReferenceWorkspace = { trail?: string[]; pipKey?: string; windows: ReferenceWindow[]; activeKey: string; visible: boolean };
function visitReference(previous: ReferenceWorkspace, key: string, windows = previous.windows): ReferenceWorkspace {
  const trail = previous.visible && previous.activeKey !== key
    ? [...(previous.trail ?? []).filter(item => item !== key), previous.activeKey]
    : previous.visible ? previous.trail : [];
  return { ...previous, windows, activeKey: key, visible: true, trail };
}

const emptyWorkspace: ReferenceWorkspace = { windows: [], activeKey: "", visible: false };

export default function CanvasAgentPage() {
  const { focusAgentComposer, showAgentHistory, locationKey } = useReferenceLocation();
  return <BasicLayout fillHeight><CanvasAgentWorkspace historyFocus={showAgentHistory ? locationKey : undefined} composerFocus={focusAgentComposer ? locationKey : undefined} /></BasicLayout>;
}

// Keep the draft synchronous for send, undo, references and pane switches. Only
// the editor needs every keystroke. The workspace reacts to action availability.
const readInput = () => session.getSnapshot().input;
function DraftEditor(props: Omit<React.ComponentProps<typeof AgentMessageInput>, "value">) {
  const input = useSyncExternalStore(session.subscribe, readInput);
  return <AgentMessageInput {...props} value={input} />;
}

function readWorkspace() {
  const { input, ...rest } = session.getSnapshot();
  return { ...rest, hasText: !!input.trim(), command: /^[/$]\S*$/.test(input) ? input : "" };
}

function useAgentWorkspace() {
  const snapshot = useMemo(() => {
    let previous = readWorkspace();
    return () => {
      const next = readWorkspace();
      if (!shallowEqual(previous, next)) previous = next;
      return previous;
    };
  }, []);
  return useSyncExternalStore(session.subscribe, snapshot);
}

export function CanvasAgentWorkspace({ embedded = false, visible = true, historyFocus, composerFocus = 0, onVideoCitation, onBackToConversations, headerAction }: { embedded?: boolean;
  visible?: boolean;
  historyFocus?: string;
  composerFocus?: number | string;
  onVideoCitation?: OpenRecording;
  onBackToConversations?: () => void;
  headerAction?: React.ReactNode;
}) {
  const state = useAgentWorkspace();
  const filesTarget = useRef<HTMLDivElement>(null);
  const [fileLinks, setFileLinks] = useState<FileLinks>();
  const { messages, hasText, provider, currentId, conversations, details, connecting, configuring, loading, progress,
    draftReferences, draftInstruction, draftGenerateVideoTopics } = state;
  const changingAccount = useAccountTransitioning();
  const [message] = useAppMessage();
  const [available, setAvailable] = useState<ExternalAgentProvider[] | null>(null);
  const config = useConfigSelector((state) => state.config.data);
  const inRouter = useInRouterContext();
  const { role, layout } = useWorkspace();
  const [historyMode, setHistoryMode] = usePreference("canvas-agent-history", ["open", "closed"] as const);
  const [historyQuery, setHistoryQuery] = useState("");
  const archive = useArchiveAction();
  const searching = !!historyQuery.trim();
  const { scope, setScope, scopeItems, scopedHistory, archivedCount } = useConversationScope(conversations, searching);
  const archiveOnly = scope === "archived";
  const [kinds, setKinds] = useState(readHistoryKinds);
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const filterCounts = useMemo(() => {
    const counts = { chat: 0, fileSummary: 0, videoSummary: 0, subtitleProofread: 0 };
    for (const chat of scopedHistory) counts[conversationSummaryKind(chat) ?? "chat"]++;
    return counts;
  }, [scopedHistory]);
  function filterHistory(next: HistoryKind[]) {
    setKinds(next);
    try { localStorage.setItem(historyKindsKey, JSON.stringify(next)); } catch { /* Session only. */ }
  }
  const split = !!useContext(PaneSurface);
  const compact = split || embedded;
  const [showHistory, setShowHistory] = useState(false);
  const collapsedHistory = historyMode === "closed" && !showHistory;
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [modelAnchor, setModelAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<"rename" | "remove" | "terminal">();
  const [editingPrompt, setEditingPrompt] = useState<{ id: string; content: string }>();
  const [title, setTitle] = useState("");
  const [collapsedCourses, setCollapsedCourses] = useState(() => new Set<string>());
  const [bindingQuery, setBindingQuery] = useState("");
  const [referencePicker, setReferencePicker] = useState<{ kind: "canvas" | "conversation"; query: string; range?: [number, number] }>();

  const bodyRef = useRef<HTMLDivElement>(null);
  const commandKeys = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  const composerBox = useRef<HTMLDivElement>(null);
  const composerRef = useRef<AgentMessageInputHandle>(null);
  const handledHistoryFocus = useRef<string>();
  const handledComposerFocus = useRef<string | number>(0);
  const openResource = useContext(SplitDock)?.openResource;
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const canvasModelInputRef = useRef<{ focus(): void }>(null);
  const stickToBottom = useRef(true);
  const historyId = useId();
  const current = conversations.find(({ id }) => id === currentId);
  const currentCourseId = current ? current.courseId : state.draftCourseId;
  const conversationsByCourse = useMemo(() => {
    const result = new Map<string, AgentConversation[]>();
    for (const chat of scopedHistory) {
      if (!kinds.includes(conversationSummaryKind(chat) ?? "chat")) continue;
      const key = chat.pinned && !chat.archived ? "pinned" : courseSelection(chat.courseId);
      const group = result.get(key);
      if (group) group.push(chat);
      else result.set(key, [chat]);
    }
    return result;
  }, [scopedHistory, kinds]);
  const { options: courses } = useAgentCourses();
  const knownCourses = useMemo(() => new Map(courses.map((course) => [String(course.id), course])), [courses]);
  const courseGroups = useMemo(() => [
    "pinned", ...knownCourses.keys(),
    ...[...conversationsByCourse.keys()].filter((key) => key !== "pinned" && key !== UNBOUND_COURSE && !knownCourses.has(key)),
    UNBOUND_COURSE,
  ].flatMap((key) => {
    const chats = conversationsByCourse.get(key);
    if (!chats) return [];
    const course = knownCourses.get(key);
    const name = key === "pinned" ? "置顶" : course?.name ?? (key === UNBOUND_COURSE ? "未绑定课程" : missingCourseLabel(Number(key)));
    const query = historyQuery.trim().toLowerCase();
    const label = course?.label ?? name;
    const matches = label.toLowerCase().includes(query) ? chats : chats.filter(chat => chat.title?.toLowerCase().includes(query)
      || knownCourses.get(courseSelection(chat.courseId))?.label.toLowerCase().includes(query));
    return matches.length ? [{ key, name, courseName: course?.name, subtitle: course?.term, label, chats: matches }] : [];
  }), [knownCourses, conversationsByCourse, historyQuery]);
  const workspaceCourseId = current ? fileCourseId(current) : state.draftCourseId ?? undefined;
  const [workspace, setWorkspace] = usePageState("references:" + state.workspaceId + ":" + workspaceCourseId, emptyWorkspace);
  const workspaceCourse = workspaceCourseId && (knownCourses.get(String(workspaceCourseId))?.name ?? missingCourseLabel(workspaceCourseId));
  const currentCourseOption = knownCourses.get(courseSelection(currentCourseId));
  const currentCourseLabel = currentCourseId && (currentCourseOption?.label ?? missingCourseLabel(currentCourseId));
  const currentTitle = current && summaryTitleWithoutCourse(current.title, conversationSummaryKind(current) ? currentCourseOption?.name : undefined);
  const [courseAnchor, setCourseAnchor] = useState<HTMLElement | null>(null);
  const openCoursePicker = (event: React.MouseEvent<HTMLButtonElement>) => {
    setBindingQuery("");
    setCourseAnchor(event.currentTarget);
  };
  const courseOptions = courses.filter(course => course.searchText.includes(bindingQuery.trim().toLowerCase()));
  const bindCourse = (courseId: number | null) => {
    if (currentId) void session.setConversationCourse(currentId, courseId);
    else session.setDraftCourse(courseId);
  };
  const returningToDraft = !!currentId && session.hasUnsentDraft();
  const navigationDisabled = state.historyLoading || changingAccount;
  const busy = loading || configuring || navigationDisabled || state.managingData;
  const providerDisabled = provider !== "canvas" && !externalAgentEnabled(provider, config);
  const lastReply = messages[messages.length - 1];
  const lastPrompt = messages[messages.length - 2];
  const initialProofread = lastReply?.proofread || !!lastReply?.proofreadSteps;
  const failedPrompt = !initialProofread && lastReply?.error && lastPrompt?.role === "user" ? lastPrompt : undefined;
  const editablePrompt = !initialProofread && currentId && !busy && provider === "canvas" && lastReply?.role === "assistant" && !lastReply.pending
    && lastPrompt?.role === "user" ? lastPrompt : undefined;
  const editOpen = !!editingPrompt && editablePrompt?.id === editingPrompt.id && visible;
  const openEditPrompt = useCallback((item: CanvasAgentChatMessage) => setEditingPrompt({ id: item.id, content: item.content }), []);
  useEffect(() => { if (editingPrompt && !editOpen) setEditingPrompt(undefined); }, [editingPrompt, editOpen]);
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
  const modelLabel = modelDisplayName(selectedModel?.label ?? details?.model ?? defaultModelLabel);
  const effortOptions = details?.efforts.map((option) =>
    option.value === "default" ? { ...option, label: "默认档位" } : option) ?? [];
  const selectedEffort = effortOptions.find(({ value }) => value === details?.effort);
  const effortLabel = selectedEffort?.label ?? "推理档位";
  const { context: page, read: capturePage, available: companion } = useCompanionContext(embedded);
  const activePane = useContext(WorkspaceActivity) && visible && !changingAccount;
  useLayoutEffect(() => {
    if (!activePane) return;
    if (!companion || (!embedded && !composerFocus)) session.leaveCompanion();
    if (companion) return session.connectPage(capturePage);
  }, [activePane, companion, embedded, composerFocus, capturePage]);
  useLayoutEffect(() => {
    if (activePane && companion) session.refreshPage();
  }, [activePane, companion, page, state.pageFollow, state.workspaceId, currentCourseId]);
  const following = state.pageFollow === "live";
  const canFollow = !state.pageFollow && page && session.canFollowPage(page);
  const followControl = following && <Tooltip title="固定此引用，切换资料或翻页时保持不变">
    <IconButton size="small" aria-label="固定当前引用" onClick={session.pinPage}
      sx={{ color: "primary.main", p: .5, flexShrink: 0 }}><Link2 size={16} /></IconButton>
  </Tooltip>;
  const suggested = page?.references?.filter(ref => !draftReferences.some(existing =>
    referenceWindowKey(existing) === referenceWindowKey(ref)));
  const suggestedNote = page?.note && !state.pageNote ? page.note : undefined;
  const suggestion = suggested?.length ? (suggested.length > 1 ? "引用当前 " + suggested.length + " 项" : "引用 " + suggested[0].label)
    : suggestedNote && "引用 " + suggestedNote;
  const attachments = draftReferences.filter(ref => !ref.mention);
  const timedVideoDraft = draftReferences.some((reference) => reference.kind === "video" && reference.timeMs != null);
  const summaryWithVideo = !currentId && (draftGenerateVideoTopics !== undefined || draftInstruction !== undefined)
    && recordingTopicKeys(draftReferences).length > 0;
  const suggestionKind = draftReferences[0]?.kind;
  const suggestions = useMemo(() => {
    if (summaryWithVideo) return [
      "按知识点整理笔记，标注对应的录像时间。",
      "逐题讲解课堂例题，指出容易出错的步骤。",
      "提炼复习重点，附三道自测题和参考答案。",
    ];
    const pool = role === "teaching" ? [...TEACHING_SUGGESTIONS] : [...SUGGESTIONS, ...MORE_STUDENT];
    const first = suggestionKind;
    const contextual = first === "video" ? "结合这段录像和本课讲义，列出容易听错的术语和时间点。" :
      first === "assignment" ? "把这份作业的要求拆成检查清单，标明提交格式和截止时间。" :
      first === "pdfExcerpt" || first === "file" ? "解释引用资料中的关键概念，并注明原文位置。" :
      currentCourseId ? "列出这门课最近的资料和还没完成的作业，按时间排序。" : undefined;
    const picks = contextual ? [contextual] : [];
    while (picks.length < 3) picks.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
    return picks;
  }, [summaryWithVideo, currentCourseId, role, suggestionKind]);
  const pdfQuestionDraft = draftReferences.some((reference) => reference.kind === "pdfExcerpt");
  useLayoutEffect(() => {
    if (split && !embedded) session.rememberCompanion();
  }, [split, embedded, currentId, provider, state.historyLoading, state.managingData, changingAccount]);

  const reading = compact && workspace.visible;
  const dismissPreview = () => {
    setWorkspace(previous => ({ ...previous, visible: false }));
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const trail = workspace.trail?.filter(key => workspace.windows.some(tab => tab.key === key && tab.key !== workspace.activeKey));
  const lastReference = trail?.[trail.length - 1];
  const backFromReference = () => {
    if (!lastReference) dismissPreview();
    else setWorkspace(previous => ({ ...previous, activeKey: lastReference, trail: trail?.slice(0, -1) }));
  };
  useContextBack(visible && workspace.visible && !showHistory, lastReference ? "上个引用" : "会话", 30, backFromReference);
  useContextBack(visible && showHistory && compact, "会话", 35, () => setShowHistory(false));
  const topicOption = summaryWithVideo && ((config?.experimental_video_topics ?? true) || draftGenerateVideoTopics)
    ? !!draftGenerateVideoTopics : undefined;
  const branchHere = useCallback((id: string) => {
    session.branch(id, embedded);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [embedded]);
  const canQueue = loading && !state.pageNote && hasText && !state.images.length && !draftReferences.length && !draftInstruction
    && state.queue.length < 10 && !(current?.proofreadKey && messages.length === 2) && !!currentId;
  const canSend = !!state.images.length || hasText || !!draftInstruction?.trim() || (!timedVideoDraft && !pdfQuestionDraft && draftReferences.length > 0);
  const prompts = useMemo(() => messages.filter(item => item.role === "user"), [messages]);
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
    if (reference.kind === "conversation") {
      if (session.getSnapshot().conversations.some(({ id }) => id === reference.conversationId)) {
        setShowHistory(false);
        void session.selectConversation(reference.conversationId, { sidebar: embedded, preservePending: true });
      } else message.info("该会话已从历史中移除。");
      return;
    }
    const timed = reference.kind === "video" && reference.timeMs != null;
    if (openResource?.(reference) ||
      ((reference.kind === "video" || reference.kind === "videoLesson") && onVideoCitation?.(reference))) {
      setWorkspace(previous => previous.visible ? { ...previous, visible: false } : previous);
      return;
    }
    const key = referenceWindowKey(reference);
    const pageSpecific = reference.kind === "pdfExcerpt" || reference.kind === "file" && (reference.page !== undefined || !!reference.sheet);
    const seekRequest = timed || pageSpecific ? crypto.randomUUID() : undefined;
    setWorkspace((previous) => {
      const index = previous.windows.findIndex((window) => window.key === key);
      const nextWindow = { key, reference, seekRequest };
      const windows = index === -1 ? [...previous.windows, nextWindow] : seekRequest || previous.windows[index].reference.kind === "pdfExcerpt"
        ? previous.windows.map((item, position) => position === index ? nextWindow : item)
        : previous.windows;
      return visitReference(previous, key, windows);
    });
  }, [embedded, message, onVideoCitation, openResource, setWorkspace]);
  const referenceContext = useMemo(() => ({ references: knownReferences, open: openReference, files: fileLinks }),
    [knownReferences, openReference, fileLinks]);
  const openWorkspaceFile = useCallback((reference: WorkspaceFile) => {
    const key = (reference.change ? "change:" : "workspace:") + reference.file.name;
    setWorkspace(previous => {
      const tab = { key, reference };
      const windows = previous.windows.some(item => item.key === key)
        ? previous.windows.map(item => item.key === key ? tab : item) : [...previous.windows, tab];
      return visitReference(previous, key, windows);
    });
  }, [setWorkspace]);
  const handlePip = (key: string, floating: boolean) => setWorkspace(previous => {
    if (floating) return previous.visible && previous.activeKey === key ? { ...previous, pipKey: key, visible: false } : previous;
    if (previous.pipKey !== key) return previous;
    return { ...previous, pipKey: undefined, visible: true, activeKey: key };
  });
  const closeReference = (key: string) => setWorkspace((previous) => {
    const index = previous.windows.findIndex((window) => window.key === key);
    if (index === -1) return previous;
    const windows = previous.windows.filter((window) => window.key !== key);
    if (!windows.length) return emptyWorkspace;
    const activeKey = key === previous.activeKey ? windows[Math.min(index, windows.length - 1)].key : previous.activeKey;
    return { ...previous, windows, activeKey, pipKey: previous.pipKey === key ? undefined : previous.pipKey };
  });

  useEffect(() => {
    if (!changingAccount) void session.loadHistory();
  }, [changingAccount]);
  // Open the complete inventory from storage without overwriting the saved filters.
  useLayoutEffect(() => {
    if (!visible || !historyFocus || handledHistoryFocus.current === historyFocus) return;
    handledHistoryFocus.current = historyFocus;
    setScope("both");
    setKinds(historyKinds);
    setHistoryQuery("");
    setCollapsedCourses(new Set());
    setShowHistory(true);
  }, [historyFocus, visible, setScope]);
  useEffect(() => {
    if (!visible || !composerFocus || composerFocus === handledComposerFocus.current) return;
    handledComposerFocus.current = composerFocus;
    setShowHistory(false);
    setWorkspace(previous => previous.visible ? { ...previous, visible: false } : previous);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [composerFocus, visible, setWorkspace]);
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
    setModelAnchor(null);
    setCourseAnchor(null);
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
  }, [changingAccount, setWorkspace]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && visible && stickToBottom.current) body.scrollTo?.({ top: body.scrollHeight, behavior: "instant" });
  }, [messages, progress?.steps, state.interactions, workspace.visible, showHistory, visible]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || reading || !visible || !currentId) return;
    // Scrolling up to follow a long answer is still reading the conversation.
    const viewing = (id: string) => id === currentId && document.visibilityState === "visible"
      && document.hasFocus() && body.isConnected && body.clientHeight > 0
      && !body.closest('[inert], [aria-hidden="true"]');
    const unregister = session.observeReader(viewing);
    const read = () => { if (viewing(currentId)) void session.markRead(currentId); };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    observer?.observe(body);
    return () => {
      unregister();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
      observer?.disconnect();
    };
  }, [currentId, current?.unread, visible, reading, showHistory, filterAnchor]);

  const start = () => {
    if (archiveOnly) setScope(undefined);
    const preferred = session.preferredProvider();
    session.newConversation(preferred !== "canvas" && !externalAgentEnabled(preferred, config) ? "canvas" : preferred,
      { sidebar: embedded }, companion && (embedded || composerFocus) ? capturePage() ?? {} : undefined);
    void session.prepare();
    setShowHistory(false);
  };
  const send = () => {
    if (canQueue) return session.enqueue();
    if (busy || providerDisabled || !canSend) return;
    stickToBottom.current = true;
    void session.send(readInput(), config?.agent_auto_title ?? true);
  };
  const changeInput = (value: string, selectionStart?: number) => {
    const input = readInput();
    session.update({ input: value });
    if (changingAccount || selectionStart === undefined) return;
    const mention = /(?:^|[^a-z0-9_@\\])(@@?)([^\s@]*)$/i.exec(value.slice(0, selectionStart));
    if (!mention) return;
    const [, trigger, query] = mention;
    const start = selectionStart - query.length - trigger.length;
    if (value.startsWith("/") && !/\s/.test(value.slice(0, start))) return;
    if (!input.startsWith(trigger, start)) setReferencePicker({ kind: trigger === "@@" ? "conversation" : "canvas", query, range: [start, selectionStart] });
  };
  const dismissPicker = (erase = false) => {
    if (erase && referencePicker?.range) {
      const input = readInput();
      const [start, end] = referencePicker.range;
      session.update({ input: input.slice(0, start) + input.slice(end) });
    }
    setReferencePicker(undefined);
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const attachReference = (reference: AgentReference | AgentReference[]) => {
    session.addDraftReference(reference, referencePicker?.range ?? composerRef.current?.selection());
    requestAnimationFrame(() => composerRef.current?.focus());
    setReferencePicker(undefined);
  };
  const changeModelAndRetry = () => {
    if (failedPrompt && !hasText && !draftReferences.length) {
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
  const chat = "minmax(0, 1fr)";
  const history = "clamp(204px, var(--canvas-history-width, " + (workspace.visible ? "204px" : "228px") + "), 380px) ";
  const preview = layout === "equal"
    ? "clamp(320px, var(--canvas-reference-equal-width, calc((100% - " + (collapsedHistory ? "0px" : history) + ") / 2)), 100% - 740px)"
    : "clamp(320px, var(--canvas-reference-width, 34%), min(800px, 100% - 740px))";
  const columns = workspace.visible ? (layout === "reverse" ? preview + " " + chat : chat + " " + preview) : chat;
  const referencePanel = !!workspace.windows.length && <ReferenceContext.Provider value={referenceContext}>
    <AgentReferencePanel {...workspace} overlay={compact} onOpenFile={openWorkspaceFile} onPip={handlePip}
    account={session.dataAccount ?? undefined} conversationId={currentId} onClose={closeReference} onHide={dismissPreview}
    onAskAboutPdf={(reference) => {
      if (navigationDisabled || state.managingData) return false;
      session.addDraftReference(reference);
      dismissPreview();
      return true;
    }}
    onSelect={(activeKey) => setWorkspace(previous => visitReference(previous, activeKey))} />
  </ReferenceContext.Provider>;

  const narrowEffort = currentId ? "@container (max-width: 320px)" : "@container (max-width: 430px)";
  const narrowAgent = "@container (max-width: 350px)";
  const narrowModel = currentId ? "@container (max-width: 260px)" : "@container (max-width: 280px)";
  const agentSelect = !currentId && (
    <Tooltip title={agentMenuOpen ? "" : AGENT_NAMES[provider]} describeChild disableInteractive>
    <Select input={<InputBase />} inputProps={{ "aria-label": "Agent" }} MenuProps={{ ...effortMenuProps, disableScrollLock: embedded }}
      onOpen={() => setAgentMenuOpen(true)} onClose={() => setAgentMenuOpen(false)}
      SelectDisplayProps={{ "aria-description": AGENT_NAMES[provider] }}
      value={provider} disabled={busy || connecting} sx={{ ...selectControlSx, flexShrink: 0, [narrowAgent]: iconOnlySx }}
      renderValue={value => <Box component="span" sx={controlContentSx}>
        <AgentProviderIcon provider={value} size={15} />
        <Box component="span" className="picker-label">{PICKER_NAMES[value]}</Box>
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
          {PICKER_NAMES[value]}{value === provider && providerDisabled ? "（已停用）"
            : value !== "canvas" && available && !available.includes(value) ? "（未安装）" : ""}
        </MenuItem>
      ))}
      {inRouter && <MenuItem component={RouterLink} to="/settings?section=ai" dense
        sx={{ gap: 1, mt: 0.5, pt: 0.75, borderTop: 1, borderColor: "divider" }}>
        <SettingsOutlinedIcon sx={{ fontSize: 16 }} />配置更多 Agent
      </MenuItem>}
    </Select>
    </Tooltip>
  );

  return (
    <>
      <Box sx={{
        display: "grid", position: "relative",
        flex: 1, minHeight: 0, minWidth: 0,
        gridTemplateColumns: compact ? chat : { xs: chat, md: (collapsedHistory ? "" : history) + chat,
          lg: (collapsedHistory ? "" : history) + columns },
        gridTemplateRows: "minmax(0, 1fr)",
      }}>
        {!embedded && <Stack component="aside" aria-label="会话历史" sx={{ position: "relative", minWidth: 0,
          display: split ? showHistory ? "flex" : "none" : { xs: showHistory ? "flex" : "none", md: collapsedHistory ? "none" : "flex" }, minHeight: 0,
          p: 1.5, bgcolor: "action.hover",
          borderColor: "divider",
        }}>
          {!compact && <SidebarGrip label="会话历史" preference="canvas-history-width" left min={204} max={380}
            from="md" close={() => { setShowHistory(false); setHistoryMode("closed"); }} />}
          <Stack direction="row" alignItems="center" gap={0.5} sx={{ pl: 1, pb: 1, pr: { md: 1.5 } }}>
            <Typography variant="subtitle2" color="text.secondary" sx={{ flex: 1, whiteSpace: "nowrap" }}>{archiveOnly ? "已归档" : "会话"}</Typography>
            <Tooltip title={`会话筛选 · ${kinds.map(kind => historyLabels[kind]).join("、")}`}>
              <IconButton size="small" aria-label="筛选会话类型" aria-haspopup="menu" aria-expanded={!!filterAnchor}
                color={scope === "active" && kinds.length === historyKinds.length ? "default" : "primary"} onClick={event => setFilterAnchor(event.currentTarget)}>
                <FilterListRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Menu anchorEl={filterAnchor} open={!!filterAnchor} onClose={() => setFilterAnchor(null)}
              transitionDuration={0} slotProps={conversationFilterSlots}>
              {scopeItems}
              <Box component="li" role="separator" sx={{ my: 0.5, borderTop: 1, borderColor: "divider" }} />
              {historyKinds.map(kind => {
                const checked = kinds.includes(kind);
                return <MenuItem key={kind} role="menuitemcheckbox" aria-checked={checked}
                  disabled={checked && kinds.length === 1}
                  onClick={() => filterHistory(checked ? kinds.filter(item => item !== kind) : [...kinds, kind])}>
                  <Box sx={{ width: 15, display: "flex" }}>{checked && <CheckRoundedIcon color="primary" sx={{ fontSize: 15 }} />}</Box>
                  <Box component="span" sx={{ flex: 1 }}>{historyLabels[kind]}</Box>
                  {scopedHistory.some(chat => chat.unread && (conversationSummaryKind(chat) ?? "chat") === kind) && <UnreadDot />}
                  <Typography variant="caption" color="text.secondary">{filterCounts[kind]}</Typography>
                </MenuItem>;
              })}
              <Box component="li" role="separator" sx={{ my: 0.5, borderTop: 1, borderColor: "divider" }} />
              <MenuItem onClick={() => { setScope("both"); filterHistory(historyKinds); }}>显示全部</MenuItem>
              <MenuItem onClick={() => { setScope(undefined); filterHistory(defaultHistoryKinds); }}>恢复默认</MenuItem>
            </Menu>
            <Button size="small" color="inherit" onClick={() => setShowHistory(false)} sx={{ display: split ? "flex" : { md: "none" } }}>返回会话</Button>
            <Button size="small" startIcon={<AddRoundedIcon />} onClick={() => start()} disabled={navigationDisabled}
              data-agent-drop-target={split && !navigationDisabled ? "draft" : undefined}
              sx={{ borderRadius: "6px" }}>{returningToDraft ? "继续草稿" : "新会话"}</Button>
          </Stack>
          {conversations.length > 0 && <TextField type="search" placeholder={archiveOnly ? "搜索已归档会话" : "搜索会话或课程"} size="small"
            inputProps={{ "aria-label": "搜索会话或课程" }} sx={{ mb: 1, "& input": { fontSize: 13 } }}
            value={historyQuery} onChange={event => setHistoryQuery(event.target.value)} />}
          {state.historyLoading && <CircularProgress size={18} sx={{ mx: 2, my: 1 }} aria-label="正在读取会话" />}
          {!state.historyLoading && !courseGroups.length && (
            <Box sx={{ px: 2, pt: 1 }}>
              <Typography variant="body2" color="text.secondary">{searching ? "没有匹配的会话"
                : scopedHistory.length ? "所选类型暂无会话" : archiveOnly ? "暂无已归档会话" : archivedCount ? "暂无活跃会话" : "还没有历史会话"}</Typography>
              {!searching && !scopedHistory.length && (archiveOnly || archivedCount > 0) &&
                <Button size="small" onClick={() => setScope(archiveOnly ? undefined : "archived")}>{archiveOnly ? "返回活跃会话" : "查看已归档"}</Button>}
              {!!scopedHistory.length && kinds.length !== historyKinds.length &&
                <Button size="small" onClick={() => filterHistory(historyKinds)}>显示全部类型</Button>}
            </Box>
          )}
          <List dense disablePadding sx={{ minHeight: 0, overflowY: "auto", overflowX: "hidden", overscrollBehaviorY: "none",
            pb: 1, pr: { md: 0.5 }, scrollbarGutter: "stable" }}>
            {courseGroups.map(({ key, name, courseName, subtitle, label, chats }) => {
              const collapsed = !historyQuery.trim() && collapsedCourses.has(key);
              const listId = `${historyId}-${key}`;
              return <Box component="li" key={key} sx={{ mb: 0.5 }}>
                <ListItemButton component="button" type="button" title={label} aria-label={label}
                  disabled={!!historyQuery.trim()} aria-expanded={!collapsed} aria-controls={listId}
                  onClick={() => setCollapsedCourses((previous) => {
                    const next = new Set(previous);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })}
                  sx={{ width: "100%", gap: 0.5, px: 0.5, py: 0.5, minHeight: 32, borderRadius: "6px",
                    "&.Mui-disabled": { opacity: 1, color: "text.secondary" } }}>
                  <ChevronRightRoundedIcon aria-hidden="true" sx={{ flexShrink: 0, fontSize: 17, color: "text.secondary",
                    transform: collapsed ? undefined : "rotate(90deg)" }} />
                  <ListItemText primary={name} secondary={subtitle || undefined} sx={{ m: 0 }}
                    slotProps={{ primary: { noWrap: true, fontWeight: 600 }, secondary: { noWrap: true, variant: "caption" } }} />
                  {collapsed && chats.some(chat => chat.unread) && <UnreadDot />}
                </ListItemButton>
                <List id={listId} hidden={collapsed} dense disablePadding sx={{ pl: 2 }}>
                  {chats.map((item) => {
                    const summaryKind = conversationSummaryKind(item);
                    const origin = knownCourses.get(courseSelection(item.courseId));
                    const title = summaryTitleWithoutCourse(item.title, summaryKind ? origin?.name ?? courseName : undefined);
                    const hint = key === "pinned" ? title + " · " + (origin?.label ?? (item.courseId ? missingCourseLabel(item.courseId) : "未绑定课程")) : title;
                    return <ConversationRow key={item.id} chat={item} title={title}
                      disabled={navigationDisabled || state.managingData || state.runningIds.includes(item.id)}>
                      <ListItemButton component="div"
                        selected={currentId === item.id} disabled={navigationDisabled}
                        data-agent-drop-target={split && !navigationDisabled ? item.id : undefined}
                        onClick={() => { setShowHistory(false); void session.selectConversation(item.id); }}
                        aria-label={`${title} · ${summaryKind ? SUMMARY_KIND_LABELS[summaryKind] : AGENT_NAMES[item.provider]}`}
                        aria-description={[item.archived && "已归档", item.unread && "未读"].filter(Boolean).join(" · ") || undefined}
                        aria-current={currentId === item.id ? "true" : undefined}
                        sx={{ gap: 0.75, px: 0.75, py: 0.5, minHeight: 30, borderRadius: "6px" }}
                      >
                        <AgentConversationProvider provider={item.provider} agentLabel={AGENT_NAMES[item.provider]} />
                        <ListItemText primary={<AgentConversationTitle title={title} summaryKind={summaryKind} />} sx={{ m: 0, minWidth: 0 }} slotProps={{
                          primary: { title: hint, noWrap: true, fontWeight: item.unread || currentId === item.id ? 600 : 400, sx: { lineHeight: 1.35 } },
                        }} />
                        {item.archived && !archiveOnly && <Tooltip title="已归档"><Archive size={14} style={{ flexShrink: 0 }} /></Tooltip>}
                        {item.unread && !state.runningIds.includes(item.id) && <UnreadDot />}
                        {state.jobs.find(job => job.id === item.id)?.waiting ?? (state.runningIds.includes(item.id) && <CircularProgress size={13} aria-label="会话进行中" sx={{ flexShrink: 0 }} />)}
                      </ListItemButton>
                    </ConversationRow>;
                  })}
                </List>
              </Box>;
            })}
          </List>
        </Stack>}

        <Box ref={filesTarget} data-agent-drop-target={split && !embedded && !state.managingData ? "visible" : undefined}
          onKeyDown={event => {
            const back = historyDirection(event) === -1
              && !(event.target as Element).closest('input, textarea, [contenteditable="true"], [role="textbox"]');
            if (workspace.visible && (event.key === "Escape" || back) && !event.defaultPrevented && !event.nativeEvent.isComposing && !document.fullscreenElement
              && !document.querySelector('.MuiModal-root:not([aria-hidden="true"]),dialog[open]')) {
              event.preventDefault();
              event.stopPropagation();
              if (back) backFromReference(); else dismissPreview();
            }
          }}
          sx={{ display: split && !embedded ? showHistory ? "none" : "flex" : { xs: showHistory ? "none" : "flex", md: "flex" }, position: "relative",
          order: { lg: !embedded && workspace.visible && layout === "reverse" ? 1 : 0 },
          minWidth: 0, minHeight: 0, containerType: "inline-size" }}>
          <Box sx={{ flex: 1, display: "grid", position: "relative", minWidth: 0, minHeight: 0,
            gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "auto auto minmax(0, 1fr) auto" }}>
          <Stack component="header" direction="row" alignItems="center" spacing={0.75} sx={{ pl: compact ? 0.5 : { xs: 1, md: 2.5 }, pr: compact ? 0.5 : 2,
            pt: compact ? 0.5 : 1.5, pb: compact ? 0.25 : 1, minHeight: 40, minWidth: 0 }}>
            {reading ? <>
              <Button autoFocus size="small" startIcon={<ArrowBackRoundedIcon />} onClick={dismissPreview}>
                {summaryWithVideo || (current && conversationSummaryKind(current) === "videoSummary") ? "返回课堂总结" : "返回会话"}
              </Button>
              <Box sx={{ flex: 1 }} />
            </> : <>
            {!compact && <>
              <Tooltip title={collapsedHistory ? "显示会话历史" : "收起会话历史"}>
                <IconButton size="small" sx={{ display: { xs: "none", md: "inline-flex" } }}
                  aria-label={collapsedHistory ? "显示会话历史" : "收起会话历史"} aria-expanded={!collapsedHistory}
                  onClick={() => { setShowHistory(false); setHistoryMode(collapsedHistory ? "open" : "closed"); }}>
                  {collapsedHistory ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
                </IconButton>
              </Tooltip>
              {collapsedHistory && <Tooltip title={returningToDraft ? "继续草稿" : "新会话"}>
                <IconButton size="small" sx={{ display: { xs: "none", md: "inline-flex" } }}
                  disabled={navigationDisabled} onClick={() => start()}><AddRoundedIcon fontSize="small" /></IconButton>
              </Tooltip>}
            </>}
            {visible && !showHistory && <Tooltip title="返回会话列表">
              <IconButton size="small" aria-label="返回会话列表"
                onClick={onBackToConversations ?? (() => {
                  setShowHistory(true);
                  setWorkspace((previous) => ({ ...previous, visible: false }));
                })} sx={{ display: compact ? "inline-flex" : { md: "none" } }}>
                <ArrowBackRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="subtitle1" component="h1" fontWeight={650} noWrap>
                {current ? <Button color="inherit" size="small" aria-label="会话操作" aria-haspopup="menu"
                  aria-expanded={!!menuAnchor} disabled={busy || connecting} onClick={event => setMenuAnchor(event.currentTarget)}
                  sx={{ px: 0, py: 0, maxWidth: "100%", font: "inherit", minWidth: 0, gap: .5, textTransform: "none" }}>
                  {current.archived && <Tooltip title="已归档 · 发送消息后自动恢复"><Archive size={16} aria-label="已归档" style={{ flexShrink: 0 }} /></Tooltip>}
                  <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>{currentTitle}</Box>
                  <ExpandMoreRoundedIcon sx={{ fontSize: 17 }} />
                </Button> : summaryWithVideo ? "课堂总结" : "新会话"}
              </Typography>
              {currentCourseLabel && <Typography variant="caption" color="text.secondary" display="block" title={currentCourseLabel} noWrap>
                {currentCourseLabel}
              </Typography>}
            </Box>
            {currentId && (
              <Box sx={{ ...controlContentSx, color: "text.secondary", flexShrink: 0, px: 0.75 }}>
                <AgentProviderIcon provider={provider} size={16} />
                <Typography variant="caption" noWrap>{AGENT_NAMES[provider]}</Typography>
              </Box>
            )}
            {visible && session.dataAccount && !state.managingData && <ConversationFiles
              key={JSON.stringify([session.dataAccount, state.workspaceId, workspaceCourseId])}
              workspace={{ account: session.dataAccount, conversationId: state.workspaceId, workspaceCourseId }}
              courseName={workspaceCourse || undefined}
              onOpenFile={openWorkspaceFile}
              onBrowse={() => setWorkspace(previous => ({ ...previous, visible: false }))}
              onMention={name => {
                session.update({ input: [readInput(), `请参考工作区文件 ${JSON.stringify(name)}`].filter(Boolean).join("\n") + " " });
                requestAnimationFrame(() => composerRef.current?.focus());
              }}
              onLinks={setFileLinks} target={filesTarget} loading={loading} onFiles={session.noteWorkspaceFiles} />}
            {!!workspace.windows.length && <Tooltip title="引用窗口">
              <IconButton size="small" aria-label="引用窗口" aria-expanded={workspace.visible}
                onClick={() => setWorkspace(previous => ({ ...previous, visible: !previous.visible, trail: [] }))}>
                <ViewSidebarOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>}
            {current && (
              <>
                <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)} disableScrollLock={embedded}
                  anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}>
                  {current.nativeSessionId && details?.terminalCommand && (
                    <MenuItem onClick={() => { setMenuAnchor(null); setDialog("terminal"); }}>
                      <ListItemIcon><TerminalRoundedIcon fontSize="small" /></ListItemIcon>在终端继续
                    </MenuItem>
                  )}
                  {current.nativeSessionId && <MenuItem onClick={() => { setMenuAnchor(null); void session.refreshNativeHistory(); }}>
                    <ListItemIcon><SyncIcon size={16} /></ListItemIcon>同步原生会话
                  </MenuItem>}
                  <MenuItem onClick={() => { setMenuAnchor(null); setTitle(current.title); setDialog("rename"); }}>
                    <ListItemIcon><EditOutlinedIcon fontSize="small" /></ListItemIcon>重命名会话
                  </MenuItem>
                  <MenuItem disabled={busy} onClick={() => { setMenuAnchor(null); void archive(current); }}>
                    <ListItemIcon>{current.archived ? <ArchiveRestore size={18} /> : <Archive size={18} />}</ListItemIcon>
                    {current.archived ? "恢复会话" : "归档会话"}
                  </MenuItem>
                  <MenuItem onClick={() => { setMenuAnchor(null); setDialog("remove"); }}>
                    <ListItemIcon><DeleteOutlineRoundedIcon fontSize="small" /></ListItemIcon>从列表移除
                  </MenuItem>
                </Menu>
              </>
            )}
            </>}
            {headerAction}
          </Stack>
          <Box>
            {state.historyError && <Alert severity="warning">{state.historyError}</Alert>}
            {state.nativeHistoryNotice && <Alert severity="warning">{state.nativeHistoryNotice}</Alert>}
            {state.preferencesError && <Alert severity="warning">{state.preferencesError}</Alert>}
            {providerDisabled || state.connectionError ? (
              <Alert severity={providerDisabled ? "info" : "error"} action={inRouter &&
                <Button size="small" color="inherit" component={RouterLink} sx={{ whiteSpace: "nowrap" }}
                  to={provider === "canvas" ? "/settings?focus=keys" : "/settings?focus=external"}>
                  {provider === "canvas" ? "模型设置" : "外部 Agent 设置"}
                </Button>}>
                {providerDisabled ? "此 Agent 已停用。" : state.connectionError}
              </Alert>
            ) : inRouter && provider === "canvas" && config && !config.llm_api_key?.trim() && !defaultProfile?.key.trim()
              && !state.canvasModelProfile && <Alert severity="info" action={
                <Button size="small" color="inherit" component={RouterLink} to="/settings?focus=keys">配置 API Key</Button>
              }>Canvas Agent 尚未配置默认模型。</Alert>}
          </Box>
          <Box
            ref={bodyRef} aria-hidden={reading || undefined} role="log" aria-label="Agent 对话"
            onScroll={({ currentTarget }) => {
              stickToBottom.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 80;
            }}
            onLoadCapture={({ currentTarget, target }) => {
              if (stickToBottom.current && target instanceof HTMLImageElement) {
                currentTarget.scrollTo?.({ top: currentTarget.scrollHeight, behavior: "instant" });
              }
            }}
            sx={{ visibility: reading ? "hidden" : undefined, position: "relative", overflowY: "auto", overscrollBehaviorY: "none",
              pl: prompts.length > 1 ? 4 : compact ? 1.5 : { xs: 1.5, md: 3 }, pr: compact ? 1.5 : { xs: 1.5, md: 3 },
              py: { xs: 1.5, md: 3 }, scrollbarGutter: "stable" }}
          >
            {messages.length ? (
              <ReferenceContext.Provider value={referenceContext}>
                <Stack spacing={3} sx={{ maxWidth: chatWidth, mx: "auto" }}>
                  {messages.map((item) => <Message key={item.id} message={item} progress={item.pending ? progress : undefined}
                    canStop={!!item.pending && state.canStop} onOpenReference={openReference}
                    agent={AGENT_NAMES[provider]} pendingInteractions={item.pending ? state.interactions : undefined}
                    proposedCourseName={knownCourses.get(String(item.conversationUpdate?.courseId))?.name}
                    changesDisabled={busy || connecting} onResolveUpdate={session.resolveConversationUpdate}
                    onBranch={navigationDisabled ? undefined : branchHere} onEdit={item.id === editablePrompt?.id ? openEditPrompt : undefined} />)}
                  {inRouter && failedPrompt && provider === "canvas" && (
                    <Button size="small" component={RouterLink} to="/settings?focus=keys" sx={{ alignSelf: "flex-start" }}>检查模型设置</Button>
                  )}
                  {failedPrompt && canChangeModel && !providerDisabled && (
                    <Button size="small" disabled={busy} onClick={changeModelAndRetry} sx={{ alignSelf: "flex-start" }}>
                      换模型重试
                    </Button>
                  )}
                </Stack>
              </ReferenceContext.Provider>
            ) : (
              <Stack justifyContent="center" sx={{ minHeight: "100%", mx: "auto", maxWidth: 460, px: { xs: 1, sm: 2 } }}>
                <Typography component="h2" variant="h5" fontWeight={650} sx={{ mb: 2 }}>{summaryWithVideo ? "想重点整理什么？" : role === "teaching" ? "今天准备哪门课？" : "今天想学习些什么？"}</Typography>
                <Stack sx={{ "& > :first-of-type": { borderTop: 1, borderColor: "divider" } }}>
                  {suggestions.map((text) => (
                    <Button key={text} size="small" color="inherit" disabled={busy} endIcon={<NorthWestRoundedIcon />}
                      sx={{ justifyContent: "space-between", textAlign: "left", py: 1, px: 0.75, borderRadius: 0,
                        borderBottom: 1, borderColor: "divider", color: "text.secondary" }}
                      onClick={() => { session.update({ input: text }); composerRef.current?.focus(); }}>{text}</Button>
                  ))}
                </Stack>
              </Stack>
            )}
            {visible && messages.length > 0 && <AgentReplySelectionAction key={currentId} containerRef={bodyRef}
              onQuote={(text, source) => {
                composerRef.current?.appendQuote(text);
                session.rememberQuote(text, source);
              }} />}
          </Box>

          {visible && !reading && prompts.length > 1 && <AgentTurns key={currentId} prompts={prompts}
            body={bodyRef} follow={stickToBottom} />}
          <Box component="form" onSubmit={(event) => { event.preventDefault(); send(); }}
            onPasteCapture={event => {
              if (!details?.supportsImages || busy) return;
              const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
              if (files.length) {
                event.preventDefault();
                event.stopPropagation();
                void attachImages(files, reason => message.error(reason));
              }
            }} sx={{
            visibility: reading ? "hidden" : undefined, minWidth: 0, px: compact ? 1.25 : { xs: 1.5, md: 3 }, pt: 1, pb: compact ? 1.25 : 2.5,
          }}>
            <Stack ref={composerBox} spacing={0.75} sx={{
              containerType: "inline-size", maxWidth: chatWidth, mx: "auto", p: { xs: 0.75, sm: 1 }, border: 1, borderColor: "divider", borderRadius: "14px", boxShadow: "0 3px 14px rgba(20,30,40,.06)",
              "&:focus-within": { borderColor: "primary.main" },
            }}>
              {state.queue.map((queued, index) => <Button key={index} size="small" color="inherit"
                title="点击取回到输入框" sx={{ justifyContent: "flex-start", maxWidth: "100%" }}
                onClick={() => session.takeQueued(index)}><Typography variant="caption" noWrap>排队 {index+1} · {queued}</Typography></Button>)}
              {state.clip && !busy && <ClassAudioPicker clip={state.clip} remove={() => session.update({ clip: undefined })}
                visual={provider === "canvas" || details?.supportsImages} native={details?.supportsAudio}
                models={modelProfiles.filter(item => item.key.trim() && (item.model.trim() || config?.llm_model) === "gpt-6.3-astra")
                  .map(item => ({ name: item.name, endpoint: item.base_url.trim() || config?.llm_base_url || DEFAULT_LLM_BASE_URL }))}
                change={clip => session.update({ clip })} />}
              {!!state.images.length && <ImageList images={state.images} />}
              {!busy && <NativeCommands keys={commandKeys} details={details} input={state.command} focus={() => composerRef.current?.focus()} />}
              {!busy && !summaryWithVideo && !state.clip && suggestion && <Stack direction="row" alignItems="center" sx={{ maxWidth: "100%" }}>
                <Button size="small" color="inherit"
                startIcon={<Plus size={14} />} sx={{ alignSelf: "flex-start", maxWidth: "100%", color: "text.secondary", py: 0.25 }}
                onClick={() => {
                  const snapshot = capturePage();
                  if (!snapshot) return;
                  session.addPageContext({ ...snapshot, references: snapshot.references?.filter(ref =>
                    suggested?.some(item => referenceWindowKey(item) === referenceWindowKey(ref))) });
                  composerRef.current?.focus();
                }}>
                <Typography variant="caption" noWrap>{suggestion}</Typography>
              </Button>
                {canFollow && <Tooltip title="自动引用另一栏正在查看的内容">
                  <IconButton size="small" aria-label="自动引用另一栏正在查看的内容" onClick={() => {
                    const snapshot = capturePage();
                    if (snapshot) session.followPage(snapshot);
                    composerRef.current?.focus();
                  }} sx={{ p: .5, flexShrink: 0 }}><Link2 size={16} /></IconButton>
                </Tooltip>}
              </Stack>}
              {state.pageNote && <Stack direction="row" alignItems="center" gap={.5}>
                {followControl}
                <Chip size="small" variant="outlined" label={state.pageNote}
                sx={{ alignSelf: "flex-start", maxWidth: "100%", borderRadius: "6px" }}
                onDelete={() => session.update({ pageNote: undefined })} />
              </Stack>}
              {!!attachments.length && <Stack direction="row" alignItems="flex-start" gap={0.5}>
                {!state.pageNote && followControl}
                <Stack direction="row" flexWrap="wrap" gap={0.5} aria-label="已添加的引用"
                  sx={{ flex: 1, minWidth: 0, maxHeight: 96, overflowY: "auto", alignContent: "flex-start", scrollbarWidth: "thin" }}>
                  {attachments.map(reference => {
                    const recording = summaryWithVideo && (reference.kind === "video" || reference.kind === "videoLesson");
                    const key = following && reference.kind === "video" ? referenceWindowKey(reference) : reference.id;
                    return <Chip key={key} size="small" variant={recording ? "filled" : "outlined"}
                      icon={recording ? <Video size={15} /> : reference.kind === "conversation" ? <ChatBubbleOutlineRoundedIcon sx={{ fontSize: 14 }} /> : undefined}
                      label={reference.kind === "file" ? referenceLocationLabel(reference) : reference.label} title={referenceLocationLabel(reference)}
                      onPointerOver={following ? session.refreshPage : undefined} onFocus={following ? session.refreshPage : undefined}
                      aria-label={referenceLocationLabel(reference)} sx={{
                        minWidth: 0, maxWidth: "100%", borderRadius: "6px", height: recording ? 28 : 24,
                        ...(recording && { bgcolor: "action.hover", "& .MuiChip-icon": { color: "primary.main", ml: 1 } }),
                        "& .MuiChip-label": { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
                        "& .MuiChip-icon, & .MuiChip-deleteIcon": { flexShrink: 0 },
                      }} onClick={() => openReference(reference)}
                      onDelete={() => session.removeDraftReference(reference.id)} />;
                  })}
                </Stack>
                {summaryWithVideo && visible && <VideoSummaryOptions instruction={draftInstruction} disabled={busy} topics={topicOption} />}
              </Stack>}
              {!busy && session.dataAccount && !!draftReferences.length && <AgentLinkedFiles
                key={state.workspaceId} account={session.dataAccount} references={draftReferences}
                conversations={conversations} courseId={workspaceCourseId} courses={knownCourses}
                selected={state.linkedFiles ?? []} change={linkedFiles => session.update({ linkedFiles })} />}
              <DraftEditor
                inputRef={composerRef} onCommandKey={event => commandKeys.current?.(event) ?? false}
                onChange={changeInput} references={draftReferences}
                historyKey={currentId ?? `draft:${provider}`}
                onSend={send} sendWithModifier={!!config?.agent_send_with_modifier}
                disabled={changingAccount}
                placeholder={current?.proofreadKey ? "询问校订依据，或直接描述需要修改的字幕" : pdfQuestionDraft ? "想问这段摘录的什么？" : timedVideoDraft
                  ? "想问这个时间点附近的什么？" : "描述你的需求，@ 引用资料，@@ 引用会话"}
              />
              <Stack direction="row" alignItems="center" gap={0.5}
                sx={{ flexWrap: "wrap", "& > span:has(.picker-label)": { display: "inline-flex", alignItems: "center" } }}>
                <Tooltip title="添加引用（@）">
                  <span><IconButton size="small" aria-label="添加引用" disabled={changingAccount} onClick={() => setReferencePicker({ kind: "canvas", query: "" })}>
                    <AttachFileRoundedIcon fontSize="small" />
                  </IconButton></span>
                </Tooltip>
                <Tooltip title={currentCourseLabel ? `已绑定：${currentCourseLabel}` : "绑定课程"} describeChild><Box component="span" sx={{ minWidth: 28 }}>
                  <Button type="button" size="small" aria-label={currentCourseId ? "修改或取消绑定课程" : "绑定课程"}
                    aria-description={currentCourseLabel || undefined} aria-haspopup="dialog"
                    onClick={openCoursePicker} disabled={navigationDisabled || state.managingData} aria-expanded={!!courseAnchor}
                    sx={{ ...labelButtonSx, maxWidth: "min(100%, 180px)", "@container (max-width: 600px)": iconOnlySx,
                      color: currentCourseId ? "primary.main" : "text.secondary" }}>
                    <SchoolOutlinedIcon sx={controlIconSx} />
                    <Box component="span" className="picker-label" sx={controlLabelSx}>
                      {currentCourseOption?.name || currentCourseLabel || "绑定课程"}
                    </Box>
                  </Button>
                </Box></Tooltip>
                {agentSelect}
                {provider === "canvas" && (canChangeModel || !!state.canvasModelProfile) && <Tooltip
                  title={canvasModelLabel ? `模型：${canvasModelLabel}` : "模型"} describeChild disableInteractive>
                  <Select input={<InputBase />} inputRef={canvasModelInputRef} inputProps={{ "aria-label": "模型" }}
                    SelectDisplayProps={{ "aria-description": canvasModelLabel }} sx={{ ...selectControlSx, [narrowModel]: iconOnlySx }}
                    displayEmpty autoWidth MenuProps={{ ...modelMenuProps, disableScrollLock: embedded }}
                    value={state.canvasModelProfile ?? ""} disabled={busy}
                    renderValue={() => <Box component="span" sx={controlContentSx}>
                      <ModelIcon name={canvasModelLabel} size={15} />
                      <Box component="span" className="picker-label" sx={controlLabelSx}>{canvasModelLabel}</Box>
                    </Box>}
                    onChange={(event) => void session.setCanvasModelProfile(event.target.value || null)}>
                    <MenuItem value="" dense sx={{ gap: 1 }}><ModelIcon name={defaultCanvasModel} /><ListItemText primary="设置中的默认模型" secondary={defaultCanvasModel}
                      sx={{ m: 0, overflowWrap: "anywhere" }} slotProps={optionTextSlots} /></MenuItem>
                    {state.canvasModelProfile && !canvasModels.some(({ name }) => name === state.canvasModelProfile) && (
                      <MenuItem value={state.canvasModelProfile} dense disabled>模型配置已不可用</MenuItem>
                    )}
                    {canvasModels.map(({ name, model }) => (
                      <MenuItem key={name} value={name} dense sx={{ gap: 1 }}>
                        <ModelIcon name={model}/>
                        <ListItemText primary={model} secondary={model === name ? undefined : name}
                          sx={{ m: 0, overflowWrap: "anywhere", whiteSpace: "normal" }} slotProps={optionTextSlots} />
                      </MenuItem>
                    ))}
                  </Select>
                </Tooltip>}
                {provider !== "canvas" && !providerDisabled && canChangeModel && details && <>
                  <Tooltip title={modelAnchor ? "" : `模型：${modelLabel}`} describeChild disableInteractive><Box component="span" sx={{ minWidth: 28, maxWidth: "100%" }}>
                    <Button type="button" size="small" ref={modelButtonRef} disabled={busy || connecting} aria-label="模型" aria-description={modelLabel}
                      aria-haspopup="dialog" aria-expanded={!!modelAnchor} onClick={(event) => setModelAnchor(event.currentTarget)}
                      sx={{ ...labelButtonSx, [narrowModel]: iconOnlySx }}>
                      <ModelIcon size={15} name={modelLabel} id={details.model ?? undefined} />
                      <Box component="span" className="picker-label" sx={controlLabelSx}>{modelLabel}</Box>
                    </Button>
                  </Box></Tooltip>
                  {modelAnchor && <AgentModelMenu anchor={modelAnchor} options={modelOptions} selected={details.model} disableScrollLock={embedded}
                    showModelId={provider === "codex"} onClose={() => setModelAnchor(null)}
                    onSelect={(model) => void session.setOption("model", model)} />}
                </>}
                {!providerDisabled && !!effortOptions.length && <Tooltip title={selectedEffort ? `推理档位：${effortLabel}` : effortLabel} describeChild disableInteractive>
                  <Select input={<InputBase />} inputProps={{ "aria-label": "推理档位" }} SelectDisplayProps={{ "aria-description": effortLabel }}
                    sx={{ ...selectControlSx, [narrowEffort]: iconOnlySx }} disabled={busy || connecting}
                    displayEmpty autoWidth MenuProps={{ ...effortMenuProps, disableScrollLock: embedded }}
                    value={selectedEffort?.value ?? ""}
                    renderValue={() => <Box component="span" sx={controlContentSx}>
                      <SpeedRoundedIcon sx={{ ...controlIconSx, transform: "translateY(0.5px)" }} />
                      <Box component="span" className="picker-label" sx={controlLabelSx}>{effortLabel}</Box>
                    </Box>}
                    onChange={(event) => void session.setOption("effort", event.target.value)}>
                    {effortOptions.map(({ value, label }) => <MenuItem key={value} value={value} dense
                      sx={{ minHeight: 28, px: 1.25, py: 0.25 }}>{label}</MenuItem>)}
                  </Select>
                </Tooltip>}
                {provider !== "canvas" && !providerDisabled && !details && !loading && (
                  compact && connecting ? <CircularProgress size={14} aria-label="正在连接 Agent" /> :
                    <Button size="small" disabled={busy || connecting} onClick={() => void session.prepare()}>{connecting ? "正在连接…" : "连接 Agent"}</Button>
                )}
                {details && <NativeControls details={details} disabled={busy || connecting} />}
                {configuring && details && <CircularProgress size={15} aria-label="正在更新会话" />}
                <Box sx={{ flex: 1 }} />
                {canQueue && <Tooltip title="排队发送"><IconButton size="small" aria-label="排队发送" onClick={session.enqueue}><ListPlus size={17} /></IconButton></Tooltip>}
                {state.canStop
                  ? <Button size="small" startIcon={<StopRoundedIcon />} onClick={() => void session.stop()}>停止</Button>
                  : <Tooltip title="发送" describeChild><span>
                    <Button type="submit" size="small" variant="contained" disableElevation aria-label="发送"
                      disabled={!canSend || busy || providerDisabled}
                      sx={{ borderRadius: "6px", minWidth: 30, whiteSpace: "nowrap", gap: 0.5, p: compact ? 0.5 : undefined, "@container (max-width: 450px)": { p: 0.5 } }}>
                      {!compact && <Box component="span" sx={{ "@container (max-width: 450px)": { display: "none" } }}>发送</Box>}
                      <ArrowUpwardRoundedIcon fontSize="small" />
                    </Button>
                  </span></Tooltip>}
              </Stack>
            </Stack>
          </Box>
          {compact && referencePanel}
          </Box>
        </Box>
        {!compact && referencePanel}
      </Box>

      {referencePicker?.kind === "canvas" && <AgentReferencePicker anchor={composerBox.current} account={session.dataAccount}
        initialQuery={referencePicker.query} courseId={currentCourseId} onSelect={attachReference}
        conversations={query => setReferencePicker({ ...referencePicker, kind: "conversation", query })}
        onClose={() => dismissPicker()} onBack={() => dismissPicker(true)} />}
      {referencePicker?.kind === "conversation" && <AgentConversationPicker anchor={composerBox.current}
        initialQuery={referencePicker.query} conversations={conversations}
        currentId={currentId} courseId={currentCourseId} courses={knownCourses} onSelect={attachReference}
        onBack={() => setReferencePicker({ ...referencePicker, kind: "canvas", query: "" })} onClose={() => dismissPicker()} />}
      <Dialog open={editOpen} onClose={() => setEditingPrompt(undefined)} disableScrollLock={embedded} fullWidth maxWidth="sm">
        {editingPrompt && <Box component="form" onSubmit={(event) => {
          event.preventDefault();
          if (!editOpen) return;
          stickToBottom.current = true;
          void session.send(editingPrompt.content, false, editingPrompt.id);
          setEditingPrompt(undefined);
        }}>
          <DialogTitle>编辑最后一次提问</DialogTitle>
          <DialogContent>
            <TextField value={editingPrompt.content} onChange={(event) => setEditingPrompt({ ...editingPrompt, content: event.target.value })}
              label="提问" autoFocus margin="dense" multiline minRows={3} maxRows={12} fullWidth />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>重发后将替换原有提问及回复，保留原提问中的资料引用。</Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setEditingPrompt(undefined)}>取消</Button>
            <Button type="submit" disabled={!editingPrompt.content.trim() && !editablePrompt?.references?.length}>重发</Button>
          </DialogActions>
        </Box>}
      </Dialog>
      <Popover open={!!courseAnchor} anchorEl={courseAnchor} onClose={() => setCourseAnchor(null)}
        disableScrollLock anchorOrigin={{ horizontal: "left", vertical: "top" }} transformOrigin={{ horizontal: "left", vertical: "bottom" }}
        slotProps={{ paper: { role: "dialog", "aria-label": "设置会话课程", sx: { width: 310, maxHeight: "min(440px,75vh)", display: "flex", flexDirection: "column", mb: 1 } } }}>
        <InputBase autoFocus placeholder="搜索课程名、课程号或学期" inputProps={{ "aria-label": "搜索课程或学期" }}
          value={bindingQuery} onChange={event => setBindingQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && courseOptions.length) { bindCourse(courseOptions[0].id); setCourseAnchor(null); }
            if (event.key === "ArrowDown") { event.preventDefault(); event.currentTarget.nextElementSibling?.querySelector<HTMLElement>('[role=button]')?.focus(); }
          }} sx={{ px: 1.5, py: .75, fontSize: 14, borderBottom: 1, borderColor: "divider" }} />
        <List dense aria-label="选择会话课程" sx={{ overflow: "auto", p: .5 }}
          onKeyDown={e => {
            if (!["ArrowUp","ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            const row = (e.target as HTMLElement).closest('[role=button]');
            const next = e.key === "ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
            if (next instanceof HTMLElement) next.focus();
            else if (e.key === "ArrowUp") e.currentTarget.previousElementSibling?.querySelector("input")?.focus();
          }}>
          {courseOptions.map(course => <ListItemButton key={course.id} selected={course.id === currentCourseId}
            onClick={() => { bindCourse(course.id); setCourseAnchor(null); }} sx={{ borderRadius: 1, py: .5, px: 1, gap: 1 }}>
            <Typography variant="body2" flex={1} noWrap title={course.name}>{course.name}</Typography>
            <Typography variant="caption" color="text.secondary" noWrap>{course.term}</Typography>
          </ListItemButton>)}
          {!courseOptions.length && <Typography p={1} variant="body2" color="text.secondary">没有匹配的课程</Typography>}
        </List>
        <Box sx={{ borderTop: 1, borderColor: "divider", p: 1.25 }}>
          <Typography variant="caption" color="text.secondary" display="block">
            {current?.nativeWorkspace && current.nativeWorkspace !== "project" ? "更改绑定后原文件不会移动。"
              : current ? workspaceCourse ? "工作区固定在 " + workspaceCourse + "，此处仅修改分组。" : "当前使用独立工作区，此处仅修改分组。"
              : "首次发送时确定工作区。同一门课的会话共享文件。"}
          </Typography>
          {!!workspaceCourseId && workspaceCourse && session.dataAccount &&
            <CourseInstructions key={JSON.stringify([session.dataAccount, workspaceCourseId])} account={session.dataAccount}
              courseId={workspaceCourseId} name={workspaceCourse} />}
          {currentCourseId && <Button size="small" color="inherit" onClick={() => { bindCourse(null); setCourseAnchor(null); }}>解除课程绑定</Button>}
        </Box>
      </Popover>
      <Dialog open={!!dialog} onClose={() => setDialog(undefined)} disableScrollLock={embedded} fullWidth maxWidth="sm">
        {dialog === "rename" && current && (
          <Box component="form" onSubmit={(event) => { event.preventDefault(); void session.renameConversation(current.id, title); setDialog(undefined); }}>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogContent><TextField value={title} onChange={(event) => setTitle(event.target.value)} label="标题" autoFocus margin="dense" fullWidth inputProps={{ maxLength: 120 }} /></DialogContent>
            <DialogActions><Button onClick={() => setDialog(undefined)}>取消</Button><Button type="submit" disabled={!title.trim()}>保存</Button></DialogActions>
          </Box>
        )}

        {dialog === "remove" && current && (
          <>
            <DialogTitle>从列表移除会话</DialogTitle>
            <DialogContent>
              <Typography>{current.title}</Typography>
              {current.nativeSessionId && <Typography variant="body2" color="text.secondary">原生 CLI 会话会保留。</Typography>}
              {state.hasWorkspaceFiles && <Typography variant="body2" color="text.secondary">本地文件会保留。如需整理，请先打开工作区文件夹。</Typography>}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDialog(undefined)}>取消</Button>
              <Button color="error" onClick={() => { void session.removeConversation(current.id); setDialog(undefined); }}>移除</Button>
            </DialogActions>
          </>
        )}
        {dialog === "terminal" && details && (
          <>
            <DialogTitle>在终端继续</DialogTitle>
            <DialogContent>
              <Typography variant="body2" sx={{ mb: 1.5 }}>复制命令后，应用会断开连接。终端使用 CLI 的工具配置。退出终端后，可从列表重开同一会话。终端中发送的轮次可在 CLI 中查看。</Typography>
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
