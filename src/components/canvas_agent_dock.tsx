import SidebarGrip from "./sidebar_grip";
import { courseTitle } from "../lib/course_terms";
import { PaneSurface, SplitDock, type OpenRecording } from "../lib/split_context";
import { useWorkspace } from "../lib/workspace_preferences";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import AssignmentOutlinedIcon from "@mui/icons-material/AssignmentOutlined";
import KeyboardDoubleArrowRightRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowRightRounded";
import LinkRoundedIcon from "@mui/icons-material/LinkRounded";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import SmartDisplayOutlinedIcon from "@mui/icons-material/SmartDisplayOutlined";
import { Alert, Box, Button, Chip, CircularProgress, IconButton, List, ListItemButton, ListItemText, Portal, Stack, Tooltip, Typography } from "@mui/material";
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { canvasReferenceCourseId } from "../lib/agent_references";
import { conversationSummaryKind, SUMMARY_KIND_LABELS, summaryTitleWithoutCourse } from "../lib/agent_summaries";
import { useAISession } from "../lib/ai_session_store";
import { canvasAgentSession as session, type AgentConversation, type VideoSummaryChoices } from "../lib/canvas_agent_session";
import { EXTERNAL_AGENT_NAMES } from "../lib/external_agents";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import type { Course } from "../lib/model";
import { AgentConversationProvider, AgentConversationTitle, UnreadDot } from "./agent_provider_icon";
import { PdfQuestionContext } from "./preview_pdf_question";
import { AgentDockAction } from "./agent_dock_action";

const CanvasAgentWorkspace = lazy(() => import("../page/agent").then(({ CanvasAgentWorkspace }) => ({ default: CanvasAgentWorkspace })));

export function CanvasAgentReferenceButton({ onClick, label = "引用到 Agents" }: { onClick: () => void; label?: string }) {
  return <Tooltip title={label}>
    <IconButton size="small" aria-label={label} onClick={onClick}><LinkRoundedIcon fontSize="small" /></IconButton>
  </Tooltip>;
}

const dockScrollBoundary = { overflow: "hidden", overscrollBehaviorY: "contain", overflowAnchor: "none" } as const;

function SidebarConversationList({ courseNames, referenceDrag, priorityCourseId, summaryChoices, focusHeading, onNew, onSelect, headerAction }: {
  courseNames: ReadonlyMap<number, string>;
  priorityCourseId?: number;
  summaryChoices?: VideoSummaryChoices;
  referenceDrag?: ReturnType<typeof useCanvasAgentDock>["referenceDrag"];
  focusHeading?: boolean;
  onNew?: () => void;
  onSelect?: (id: string) => void;
  headerAction?: ReactNode;
}) {
  const { conversations, historyLoading, historyError, managingData, runningIds, sidebarPending } = useAISession(session);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) heading.current?.focus({ preventScroll: true });
  }, [focusHeading]);
  const references = referenceDrag ? [referenceDrag.reference] : sidebarPending;
  const reference = references[0];
  const courseId = priorityCourseId ?? (reference && canvasReferenceCourseId(reference));
  const priority = (chat: AgentConversation) => {
    const match = summaryChoices?.matches.get(chat.id);
    if (match === "exact") return 0;
    if (match === "overlap") return 1;
    return courseId && chat.courseId === courseId ? 2 : 3;
  };
  const ordered = courseId || summaryChoices ? [...conversations].sort((a, b) => priority(a) - priority(b)) : conversations;
  return <Stack gap={0.75} sx={{ flex: 1, minHeight: 0, minWidth: 0, py: 1 }}>
    <Stack component="header" direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={0.5} sx={{ px: 1.5 }}>
      <Typography ref={heading} variant="subtitle2" component="h2" tabIndex={focusHeading ? -1 : undefined} sx={{ flex: 1 }}>
        {referenceDrag ? "拖到会话以添加引用" : "选择会话"}
      </Typography>
      <Button size="small" startIcon={<AddRoundedIcon />} fullWidth={!!referenceDrag}
        variant={referenceDrag?.target === "draft" ? "contained" : referenceDrag ? "outlined" : "text"}
        data-agent-drop-target={referenceDrag && !managingData && !historyLoading ? "draft" : undefined}
        onClick={onNew} disabled={historyLoading || managingData} sx={{ flexShrink: 0, px: 0.75, borderRadius: "6px" }}>
        {summaryChoices ? "新建总结" : session.hasUnsentDraft() ? "继续草稿" : "新会话"}
      </Button>
      {headerAction}
    </Stack>
    {!referenceDrag && !summaryChoices && !!sidebarPending.length && <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ px: 1.5 }}>
      {sidebarPending.map((item) => <Chip key={item.id} size="small" label={item.label}
        title={item.label} onDelete={() => session.removeSidebarReference(item.id)} sx={{ maxWidth: "100%" }} />)}
    </Stack>}
    {historyError && <Alert severity="error" sx={{ mx: 1 }}>{historyError}</Alert>}
    {historyLoading ? <CircularProgress size={18} aria-label="正在读取会话" sx={{ my: 0.75, mx: 1.75 }} /> : (
      ordered.length ? <List dense disablePadding sx={{ minHeight: 0, pl: 1, pr: 0.5, overflowY: "auto", overflowX: "hidden",
        overscrollBehavior: "contain", scrollbarGutter: "stable" }}>
        {ordered.map((chat) => {
          const summaryKind = conversationSummaryKind(chat);
          const knownCourseName = chat.courseId != null ? courseNames.get(chat.courseId) : undefined;
          const courseName = knownCourseName ?? (chat.courseId != null ? `Canvas 课程 ${chat.courseId}` : undefined);
          const title = summaryTitleWithoutCourse(chat.title, summaryKind ? knownCourseName : undefined);
          const agentLabel = chat.provider === "canvas" ? "Canvas Agent" : EXTERNAL_AGENT_NAMES[chat.provider];
          const match = summaryChoices?.matches.get(chat.id);
          const matchLabel = match === "exact" ? "范围相同" : match === "overlap" ? "小节重合" : undefined;
          const description = [matchLabel, courseName].filter(Boolean).join(" · ") || undefined;
          const current = !referenceDrag && session.sidebarConversationId() === chat.id;
          return <ListItemButton component="li" key={chat.id} selected={summaryChoices ? !!match : current || referenceDrag?.target === chat.id}
            aria-current={current ? "true" : undefined} aria-description={chat.unread ? ["未读", description].filter(Boolean).join(" · ") : description}
            aria-label={`${title} · ${summaryKind ? SUMMARY_KIND_LABELS[summaryKind] : agentLabel}`}
            data-agent-drop-target={referenceDrag && !managingData ? chat.id : undefined} disabled={managingData}
            onClick={onSelect ? () => onSelect(chat.id) : undefined}
            sx={{ gap: 0.75, px: 0.75, py: 0.75, mb: 0.25, minHeight: 34, borderRadius: "6px", minWidth: 0 }}>
            <AgentConversationProvider provider={chat.provider} agentLabel={agentLabel} />
            <ListItemText primary={<AgentConversationTitle title={title} summaryKind={summaryKind} />} secondary={description} sx={{ m: 0, minWidth: 0 }}
              slotProps={{ primary: { title, noWrap: true, fontWeight: chat.unread ? 600 : undefined, sx: { lineHeight: 1.35 } },
              secondary: { title: description, noWrap: true, variant: "caption", sx: { display: "block", mt: 0.25 } } }} />
            {chat.unread && !runningIds.includes(chat.id) && <UnreadDot />}
            {runningIds.includes(chat.id) && <CircularProgress size={12} aria-label="正在回复" sx={{ flexShrink: 0 }} />}
          </ListItemButton>;
        })}
      </List> : <Typography variant="body2" color="text.secondary" sx={{ px: 1.75 }}>还没有可选的会话</Typography>
    )}
  </Stack>;
}

function SidebarContent({ showList, composerFocus, showConversationList, startConversation, selectConversation, summaryChoices, courseNames, priorityCourseId, onVideoCitation, headerAction }: Pick<
  ReturnType<typeof useCanvasAgentDock>, "showList" | "composerFocus" | "showConversationList" | "startConversation" | "selectConversation" | "summaryChoices"
> & { courseNames: ReadonlyMap<number, string>; priorityCourseId?: number; onVideoCitation?: OpenRecording; headerAction: ReactNode }) {
  useAISession(session);
  const hasConversation = session.sidebarIsActive();
  return <>
    {hasConversation && <Box sx={{ display: showList ? "none" : "flex", flexDirection: "column", flex: 1, minHeight: 0, minWidth: 0 }}>
      <Suspense fallback={<Box role="status" aria-label="正在加载 Agents" sx={{ flex: 1, display: "grid", placeItems: "center" }}>
        <CircularProgress size={24} />
      </Box>}>
        <CanvasAgentWorkspace embedded visible={!showList} composerFocus={composerFocus} onVideoCitation={onVideoCitation}
          onBackToConversations={showConversationList} headerAction={!showList && headerAction} />
      </Suspense>
    </Box>}
    {(showList || !hasConversation) && <SidebarConversationList courseNames={courseNames} priorityCourseId={priorityCourseId} focusHeading={showList}
      onNew={startConversation} onSelect={selectConversation} summaryChoices={summaryChoices} headerAction={headerAction} />}
  </>;
}

export default function CanvasAgentDock({ active, open, show, hide, showList, composerFocus, showConversationList, startConversation, selectConversation, summaryChoices, askAboutPdf,
  referenceDrag, setReferenceDragPreview, children, courses, onVideoCitation, priorityCourseId }: ReturnType<typeof useCanvasAgentDock> & {
  children: ReactNode;
  courses: readonly Course[];
  onVideoCitation?: OpenRecording;
  priorityCourseId?: number;
}) {
  const surface = useContext(PaneSurface);
  const shared = useContext(SplitDock);
  const inAgent = !!shared?.inAgent;
  const register = shared?.registerRecording;
  const reveal = shared?.revealConversation;
  const claim = shared?.claim;
  // A dedicated Agents pane already owns the session and its editor. Route
  // actions there. Only the explicit destination picker needs a temporary panel.
  useLayoutEffect(() => {
    if (active && register && onVideoCitation) return register(onVideoCitation);
  }, [active, register, onVideoCitation]);
  useLayoutEffect(() => {
    if (!inAgent || !open || showList) return;
    reveal?.();
    hide();
  }, [inAgent, open, showList, reveal, hide]);
  const renderDock = open && (!inAgent || showList);
  useLayoutEffect(() => {
    if (renderDock && claim) return claim(hide);
  }, [renderDock, claim, hide]);
  const docked = open && !shared;
  const { layout } = useWorkspace();
  const reversed = layout === "reverse";
  const equal = !shared && layout === "equal";
  const widthKey = equal ? "canvas-agent-equal-width" : "canvas-agent-panel-width";
  const preferred = equal ? "var(--canvas-agent-equal-width, calc(50% - 12px))" : "var(--canvas-agent-panel-width, 404px)";
  const dockWidth = "clamp(344px, " + preferred + ", 100% - 400px)";
  const courseNames = useMemo(() => new Map(courses.map(({ id, name }) => [id, courseTitle(name)])), [courses]);
  const DragIcon = referenceDrag?.reference.kind === "file" ? InsertDriveFileOutlinedIcon
    : referenceDrag?.reference.kind === "assignment" ? AssignmentOutlinedIcon : SmartDisplayOutlinedIcon;
  return <Box data-agent-docked={docked || undefined} sx={{ display: "grid", "--canvas-agent-dock-width": { xs: "0px", lg: docked ? dockWidth : "0px" },
    gridTemplateColumns: docked ? { xs: "minmax(0, 1fr)", lg: reversed ? "var(--canvas-agent-dock-width) minmax(0, 1fr)" : "minmax(0, 1fr) var(--canvas-agent-dock-width)" }
      : "minmax(0, 1fr)", gap: docked ? { xs: 0, lg: 3 } : 0, alignItems: "start",
    ...(docked && { [reversed ? "ml" : "mr"]: { lg: "calc(-1 * var(--page-gutter))" }, mt: { lg: "calc(-1 * var(--page-top))" } }) }}>
    <Box sx={{ minWidth: 0, order: { lg: docked && reversed ? 1 : 0 }, pt: docked ? { lg: "var(--page-top)" } : 0 }}>
      <PdfQuestionContext.Provider value={{ ask: askAboutPdf, courseId: priorityCourseId }}>
        {children}
      </PdfQuestionContext.Provider>
    </Box>
    {active && !inAgent && <AgentDockAction open={open} onToggle={open ? hide : () => show()} />}
    {renderDock && (!shared || shared.target) && <Portal disablePortal={!shared} container={shared?.target}><Box component="aside" data-focus-region="" tabIndex={-1} aria-label="Agents 侧栏"
      sx={{ display: "flex", flexDirection: "column", minWidth: 0, position: { xs: "fixed", lg: "sticky" },
        top: { xs: "var(--bar-height)", lg: 0 }, bottom: { xs: 0, lg: "auto" }, [reversed ? "left" : "right"]: reversed ? { xs: "var(--navigation-width, 0px)", lg: 0 } : 0, zIndex: "drawer",
        visibility: referenceDrag ? "hidden" : "visible",
        width: { xs: "min(calc(100% - var(--navigation-width, 0px)), clamp(344px, " + preferred + ", 90vw))", lg: "auto" }, height: { lg: "calc(100dvh - var(--bar-height))" },
        ...(shared && { position: "relative", top: 0, height: "100%", flexShrink: 0,
          width: shared.inAgent ? "100%" : "clamp(344px, " + preferred + ", 100vw - var(--navigation-width, 0px) - 420px)",
          "@media (max-width: 759px)": { width: "100%", "& > [role=separator]": { display: "none" } } }),
        ...dockScrollBoundary,
        bgcolor: "background.paper", [reversed ? "borderRight" : "borderLeft"]: 1, borderColor: "divider", boxShadow: { xs: 4, lg: 0 } }}>
      {!shared?.inAgent && <SidebarGrip label=" Agents 侧栏" preference={widthKey} left={reversed} min={344} max={Math.max(780, window.innerWidth - 400)}
        from={shared ? undefined : "sm"} close={hide} />}
      {inAgent ? <SidebarConversationList courseNames={courseNames} priorityCourseId={priorityCourseId} focusHeading
        onNew={startConversation} onSelect={selectConversation} summaryChoices={summaryChoices}
        headerAction={<Button size="small" onClick={hide}>返回会话</Button>} /> :
      <SidebarContent showList={showList} composerFocus={composerFocus} showConversationList={showConversationList} startConversation={startConversation}
        selectConversation={selectConversation} summaryChoices={summaryChoices} courseNames={courseNames} priorityCourseId={priorityCourseId} onVideoCitation={onVideoCitation}
        headerAction={<Tooltip title="收起侧栏">
          <IconButton size="small" aria-label="收起 Agents 侧栏" onClick={hide}><KeyboardDoubleArrowRightRoundedIcon fontSize="small" sx={{ transform: reversed ? "scaleX(-1)" : "none" }} /></IconButton>
        </Tooltip>} />}
    </Box></Portal>}
    {referenceDrag && (!inAgent || renderDock) && <Portal disablePortal={!surface} container={surface}><Box component="aside" aria-label="Agents 拖放侧栏"
      sx={{ display: "flex", flexDirection: "column", position: surface ? "absolute" : "fixed", top: 0, bottom: 0, [reversed ? "left" : "right"]: 0,
        ...dockScrollBoundary,
        zIndex: "modal", width: "min(400px, 100%)", bgcolor: "background.paper", [reversed ? "borderRight" : "borderLeft"]: 1,
        borderColor: "divider", boxShadow: 4 }}>
      <SidebarConversationList courseNames={courseNames} referenceDrag={referenceDrag} priorityCourseId={priorityCourseId} />
    </Box></Portal>}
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

export function ReferencedConversationDock({ children, courses, priorityCourseId }: {
  children: ReactNode; courses: readonly Course[]; priorityCourseId?: number;
}) {
  const { agentConversationId } = useReferenceLocation();
  const dock = useCanvasAgentDock(!!agentConversationId);
  return <CanvasAgentDock {...dock} courses={courses} priorityCourseId={priorityCourseId}>{children}</CanvasAgentDock>;
}
