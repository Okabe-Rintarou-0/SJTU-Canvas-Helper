import KeyboardDoubleArrowRightRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowRightRounded";
import LinkRoundedIcon from "@mui/icons-material/LinkRounded";
import SmartToyOutlinedIcon from "@mui/icons-material/SmartToyOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import SmartDisplayOutlinedIcon from "@mui/icons-material/SmartDisplayOutlined";
import { Alert, Box, Button, Chip, CircularProgress, IconButton, List, ListItemButton, ListItemText, Portal, Stack, Tooltip, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { CanvasAgentWorkspace } from "../page/agent";
import { canvasReferenceCourseId, type AgentReference } from "../lib/agent_references";
import { conversationSummaryKind, SUMMARY_KIND_LABELS, summaryTitleWithoutCourse } from "../lib/agent_summaries";
import { useCourses } from "../lib/hooks";
import { useAISession } from "../lib/ai_session_store";
import { canvasAgentSession as session } from "../lib/canvas_agent_session";
import { EXTERNAL_AGENT_NAMES } from "../lib/external_agents";
import type { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import { AgentConversationIcons } from "./agent_provider_icon";

export function CanvasAgentReferenceButton({ onClick, label = "引用到 Agents" }: { onClick: () => void; label?: string }) {
  return <Tooltip title={label}>
    <IconButton size="small" aria-label={label} onClick={onClick}><LinkRoundedIcon fontSize="small" /></IconButton>
  </Tooltip>;
}

type OnVideoCitation = (reference: Extract<AgentReference, { kind: "video" }>) => boolean;

function SidebarConversation({ onVideoCitation, referenceDrag }: {
  onVideoCitation?: OnVideoCitation;
  referenceDrag?: ReturnType<typeof useCanvasAgentDock>["referenceDrag"];
}) {
  const { conversations, historyLoading, historyError, managingData, sidebarPending } = useAISession(session);
  const { data: courses } = useCourses();
  if (!referenceDrag && session.sidebarIsActive()) return <CanvasAgentWorkspace embedded onVideoCitation={onVideoCitation} />;
  const references = referenceDrag ? [referenceDrag.reference] : sidebarPending;
  const reference = references[0];
  const courseId = reference && canvasReferenceCourseId(reference);
  const matchesCourse = (chat: (typeof conversations)[number]) => chat.courseId === courseId;
  const available = references.some(({ kind }) => kind !== "file")
    ? conversations.filter((chat) => chat.videoSummaryKey === undefined) : conversations;
  const ordered = !courseId ? available : [
    ...available.filter(matchesCourse),
    ...available.filter((chat) => !matchesCourse(chat)),
  ];
  return <Stack spacing={1.5} sx={{ p: 2, minHeight: 0, overflow: "auto" }}>
    <Typography variant="subtitle1" component="h2">{referenceDrag ? "拖到会话以添加引用" : "选择会话"}</Typography>
    {!referenceDrag && !!sidebarPending.length && <Stack direction="row" flexWrap="wrap" gap={0.75}>
      {sidebarPending.map((item) => <Chip key={item.id} size="small" label={item.label}
        onDelete={() => session.removeSidebarReference(item.id)} />)}
    </Stack>}
    {historyError && <Alert severity="error">{historyError}</Alert>}
    {historyLoading ? <CircularProgress size={20} aria-label="正在读取会话" /> : <>
      <Button variant={referenceDrag?.target === "draft" ? "contained" : "outlined"}
        data-agent-drop-target={referenceDrag && !managingData ? "draft" : undefined}
        onClick={referenceDrag ? undefined : () => session.newConversation(undefined, { sidebar: true })}>
        {session.hasUnsentDraft() ? "继续草稿" : "新会话"}
      </Button>
      {!!ordered.length && <List dense disablePadding>
        {ordered.map((chat) => {
          const summaryKind = conversationSummaryKind(chat);
          const course = summaryKind ? courses.find(({ id }) => id === chat.courseId) : undefined;
          const title = summaryTitleWithoutCourse(chat.title, course?.name);
          const agentLabel = chat.provider === "canvas" ? "Canvas Agent" : EXTERNAL_AGENT_NAMES[chat.provider];
          return <ListItemButton key={chat.id} selected={referenceDrag?.target === chat.id}
            aria-label={`${title} · ${summaryKind ? SUMMARY_KIND_LABELS[summaryKind] : agentLabel}`}
            data-agent-drop-target={referenceDrag && !managingData ? chat.id : undefined}
            onClick={referenceDrag ? undefined : () => void session.selectConversation(chat.id, { sidebar: true })} sx={{ gap: 0.75 }}>
            <AgentConversationIcons provider={chat.provider} agentLabel={agentLabel} summaryKind={summaryKind} />
            <ListItemText primary={title} secondary={course?.name}
              slotProps={{ primary: { noWrap: true, title }, secondary: { noWrap: true, variant: "caption" } }} />
          </ListItemButton>;
        })}
      </List>}
    </>}
  </Stack>;
}

export default function CanvasAgentDock({ active, open, show, hide, referenceDrag, setReferenceDragPreview, children, onVideoCitation }: ReturnType<typeof useCanvasAgentDock> & {
  children: ReactNode;
  onVideoCitation?: OnVideoCitation;
}) {
  const DragIcon = referenceDrag?.reference.kind === "file" ? InsertDriveFileOutlinedIcon : SmartDisplayOutlinedIcon;
  return <Box sx={{ display: "grid", "--canvas-agent-dock-width": { xs: "0px", lg: open ? "400px" : "0px" },
    gridTemplateColumns: open ? { xs: "minmax(0, 1fr)", lg: "minmax(0, 1fr) var(--canvas-agent-dock-width)" }
      : "minmax(0, 1fr)", gap: open ? { xs: 0, lg: 2 } : 0, alignItems: "start" }}>
    <Box sx={{ minWidth: 0 }}>
      {active && !open && <Stack direction="row" justifyContent="flex-end" sx={{ mb: 0.5 }}>
        <Button size="small" color="inherit" startIcon={<SmartToyOutlinedIcon />} onClick={() => show()}
          aria-label="打开 Agents 侧栏" aria-expanded={false}>Agents</Button>
      </Stack>}
      {children}
    </Box>
    {open && <Box component="aside" aria-label="Agents 侧栏"
      sx={{ display: "flex", flexDirection: "column", minWidth: 0, position: { xs: "fixed", lg: "sticky" },
        top: { xs: 0, lg: 12 }, bottom: { xs: 0, lg: "auto" }, right: 0, zIndex: "drawer",
        visibility: referenceDrag ? "hidden" : "visible",
        width: { xs: "min(100%, 420px)", lg: "auto" }, height: { lg: "calc(100dvh - 32px)" },
        bgcolor: "background.paper", borderLeft: 1, borderColor: "divider", boxShadow: { xs: 4, lg: 0 } }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between"
        sx={{ px: 1.5, py: 0.5, borderBottom: 1, borderColor: "divider" }}>
        <Typography variant="subtitle2">Agents</Typography>
        <Tooltip title="收起侧栏">
          <IconButton size="small" aria-label="收起 Agents 侧栏" onClick={hide}><KeyboardDoubleArrowRightRoundedIcon fontSize="small" /></IconButton>
        </Tooltip>
      </Stack>
      <SidebarConversation onVideoCitation={onVideoCitation} />
    </Box>}
    {referenceDrag && <Box component="aside" aria-label="Agents 拖放侧栏"
      sx={{ display: "flex", flexDirection: "column", position: "fixed", top: 0, bottom: 0, right: 0,
        zIndex: "modal", width: "min(400px, 100%)", bgcolor: "background.paper", borderLeft: 1,
        borderColor: "divider", boxShadow: 4 }}>
      <SidebarConversation referenceDrag={referenceDrag} />
    </Box>}
    {referenceDrag && <Portal>
      <Stack ref={setReferenceDragPreview} direction="row" gap={1} alignItems="center" aria-hidden="true"
        sx={{ position: "fixed", top: 0, left: 0, zIndex: (theme) => theme.zIndex.modal + 1,
          pointerEvents: "none", userSelect: "none", maxWidth: "min(280px, calc(100vw - 24px))",
          px: 1.25, py: 0.75, border: 1, borderColor: referenceDrag.target ? "primary.main" : "divider",
          borderRadius: 1, bgcolor: "background.paper", color: "text.primary", boxShadow: 4 }}>
        <DragIcon fontSize="small" color={referenceDrag.target ? "primary" : "action"} />
        <Typography variant="body2" noWrap>{referenceDrag.reference.label}</Typography>
      </Stack>
    </Portal>}
  </Box>;
}
