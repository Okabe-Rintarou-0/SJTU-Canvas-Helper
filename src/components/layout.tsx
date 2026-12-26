import { usePageScroll } from "../lib/page_memory";
import WindowControls from "./window_controls";
import { getVersion } from "@tauri-apps/api/app";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { PanelLeftOpen, UsersRound, CircleHelp, Download, History, MessagesSquare, Settings, SquareTerminal, RefreshCw } from "lucide-react";
import { Box, Badge, Button, CircularProgress, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Tooltip } from "@mui/material";
import { SplitContext } from "../lib/split_context";
import { SplitButton, SplitView } from "./split_view";
import { usePreference } from "../lib/workspace_preferences";
import WorkspaceNavigation from "./workspace_navigation";
import { useAppMessage } from "../lib/message";
import { lazy, Suspense, useEffect, useId, useState, type PropsWithChildren } from "react";
import { HeaderActionContext } from "./agent_dock_context";
import { Link, useLocation } from "react-router-dom";

import { useConfigSelector } from "../lib/hooks";
import { communityThreadUrl, copyFeedbackQQGroup, feedbackQQGroup } from "../lib/community";
import { checkForUpdates } from "../lib/utils";
import { useUpdateNotice } from "../lib/update_notice";
import { ChangeLogModal } from "./change_log_modal";
import { useTasks } from "../lib/task_hooks";
import { isTaskActive, taskManager } from "../lib/task_manager";
import LogModal from "./log_modal";

const TaskPopover = lazy(() => import("./task_popover"));

function TaskCenterButton() {
  const tasks = useTasks();
  const activeTasks = tasks.filter(isTaskActive);
  const activeTaskCount = activeTasks.length;
  const currentBatch = activeTasks[0]?.batch;
  const batchTasks = currentBatch === undefined ? activeTasks : tasks.filter((task) => task.batch === currentBatch);
  const batchProgress = batchTasks.length && !activeTasks.some((task) => task.status === "running" && task.progress === undefined)
    ? Math.round(batchTasks.reduce((sum, task) => sum + (isTaskActive(task) ? task.progress ?? 0 : 100), 0) / batchTasks.length)
    : undefined;
  const progressText = activeTaskCount ? (batchProgress === undefined ? " · 总进度待定" : " · 总进度 " + batchProgress + "%") : "";
  const failedTaskCount = tasks.filter((task) => task.status === "failed").length;
  const unreadTaskCount = tasks.filter((task) => task.unreadCompletion).length;
  const [taskAnchor, setTaskAnchor] = useState<HTMLElement | null>(null);
  const taskSummary = `任务中心 · 进行中 ${activeTaskCount} · 需处理 ${failedTaskCount}${progressText}`;
  return <>
    <Tooltip title={taskSummary}>
      <Button color="inherit" sx={{ minWidth: 34, px: 0.5 }} onClick={(event) => {
        taskManager.markCompletionsRead();
        setTaskAnchor(event.currentTarget);
      }} aria-haspopup="dialog" aria-expanded={!!taskAnchor}
        aria-label={`${taskSummary} · 新完成 ${unreadTaskCount}`}>
        <Badge badgeContent={!taskAnchor ? unreadTaskCount : 0} color="error" max={99}
          sx={{ "& .MuiBadge-badge": { top: 3, right: 3, minWidth: 14, height: 14, px: 0.375, fontSize: 9 } }}>
          <Box sx={{ position: "relative", display: "grid", placeItems: "center", width: 22, height: 22 }}>
            {activeTaskCount > 0 && <>
              <CircularProgress variant="determinate" value={100} size={22} thickness={3} aria-hidden
                sx={{ position: "absolute", inset: 0, color: "action.disabledBackground" }} />
              <CircularProgress variant={batchProgress === undefined ? "indeterminate" : "determinate"}
                value={batchProgress} size={22} thickness={3} aria-label="任务总进度"
                sx={{ position: "absolute", inset: 0 }} />
            </>}
            <Box color={failedTaskCount ? "error.main" : undefined} display="flex"><Download size={16} /></Box>
          </Box>
        </Badge>
      </Button>
    </Tooltip>
    {taskAnchor && <Suspense fallback={null}>
      <TaskPopover anchorEl={taskAnchor} onClose={() => setTaskAnchor(null)} />
    </Suspense>}
  </>;
}

// Keep F6 inside the visible workspace. A dock can be nested in the page
// or portalled next to both panes, depending on the current window layout.
function focusRegion(region?: HTMLElement | null) {
  if (!region) return;
  region.dataset.keyboardRegion = "";
  region.addEventListener("blur", () => delete region.dataset.keyboardRegion, { once: true });
  region.focus({ preventScroll: true });
}

function cycleWorkspace(event: KeyboardEvent) {
  if (event.key !== "F6" || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
      || document.fullscreenElement || document.querySelector(".MuiModal-root:not([aria-hidden=true]),dialog[open]")) return;
  const selector = "[data-focus-region]";
  const regions = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(region =>
    !region.closest('[inert],[aria-hidden="true"]') && region.getClientRects().length && getComputedStyle(region).visibility === "visible");
  if (regions.length < 2) return;
  const current = document.activeElement?.closest<HTMLElement>(selector);
  const index = current ? regions.indexOf(current) : -1;
  const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + regions.length) % regions.length;
  event.preventDefault();
  focusRegion(regions[next]);
}

export function AppShell({ children }: PropsWithChildren) {
  const config = useConfigSelector((state) => state.config.data);
  const taskCenterEnabled = config?.experimental_task_center_only === true;
  const location = useLocation();
  const currentKey = location.pathname.split("/").filter(Boolean).pop() || "files";
  const [navigation, setNavigation] = usePreference("canvas-navigation-placement", ["top", "side"] as const);
  const [navState, setNavState] = usePreference("canvas-navigation-state", ["shown", "hidden"] as const);
  const side = navigation === "side";
  const [sidePage, setPage] = useState("");
  const [supportAnchor, setSupportAnchor] = useState<HTMLElement | null>(null);
  const supportMenuId = useId();
  const [version, setVersion] = useState("");
  const [showChangeLog, setShowChangeLog] = useState(false);
  const [showLogModal, setShowLogModal] = useState(false);
  const [historyHost, setHistoryHost] = useState<HTMLDivElement | null>(null);
  const [headerAction, setHeaderAction] = useState<HTMLDivElement | null>(null);
  const [messageApi, contextHolder] = useAppMessage();
  const { availableVersion, setAvailableVersion, previewOnly } = useUpdateNotice();

  useEffect(() => {
    void getVersion().then(setVersion, () => undefined);
    window.addEventListener("keydown", cycleWorkspace);
    const clearRing = () => document.querySelector("[data-keyboard-region]")?.removeAttribute("data-keyboard-region");
    window.addEventListener("pointerdown", clearRing, true);
    return () => {
      window.removeEventListener("keydown", cycleWorkspace);
      window.removeEventListener("pointerdown", clearRing, true);
    };
  }, []);

  useEffect(() => {
    setSupportAnchor(null);
    setShowLogModal(false);
  }, [location.pathname]);

  const handleCheckForUpdates = () => {
    if (previewOnly) {
      messageApi.info(availableVersion
        ? "开发预览：模拟发现 v" + availableVersion + "，不会下载安装。"
        : "开发预览模式不会下载安装更新。");
      return;
    }
    void checkForUpdates(messageApi, setAvailableVersion);
  };

  const versionLabel = "SJTU Canvas Helper" + (version ? " v" + version : "");
  const updateLabel = availableVersion ? "检查更新，有新版本 v" + availableVersion : "检查更新";
  return (
    <Box data-app-shell="" sx={{
      "--navigation-width": side && navState === "shown" ? { xs: "52px", sm: "clamp(60px, var(--canvas-nav-width, 68px), 204px)" } : "0px",
      display: "flex", flexDirection: "column", minWidth: 0,
      position: "fixed", inset: 0, overflow: "hidden",
    }}>
      <Button variant="contained" onClick={() => focusRegion(document.querySelector<HTMLElement>("[data-pane=primary] [data-pane-scroll]"))}
        sx={{ position: "absolute", zIndex: "tooltip", top: 4, left: 8, "&:not(:focus-visible)": { transform: "translateY(-160%)" } }}>
        跳到主要内容
      </Button>
      {contextHolder}
      <SplitContext.Provider value={{ open: !!sidePage, setPage }}>
      <Stack data-tauri-drag-region="" component="header" data-focus-region="" tabIndex={-1} aria-label="功能栏" aria-keyshortcuts="F6 Shift+F6" direction="row" alignItems="center" gap={{ xs: 0.5, md: 1 }}
        sx={{ position: "relative", zIndex: "appBar", height: "var(--bar-height)", flexShrink: 0,
          "--caption-width": { xs: "34px", md: "44px" },
          "&:has(> [data-window-controls])": { pr: "calc(3 * var(--caption-width) + 12px)" },
          bgcolor: "background.paper", borderBottom: 1, borderColor: "divider", px: { xs: 1, sm: 2, lg: 3 } }}>
        <Box ref={setHistoryHost} sx={{ display: "contents" }} />
        {side && navState === "hidden" && <Tooltip title="展开功能栏">
          <IconButton size="small" aria-label="展开功能栏" onClick={() => setNavState("shown")}><PanelLeftOpen size={17} /></IconButton>
        </Tooltip>}
        <WorkspaceNavigation side={side} collapsed={navState === "hidden"} collapse={() => setNavState("hidden")}
          onSide={next => { setNavState("shown"); setNavigation(next ? "side" : "top"); }} />
        <Box data-tauri-drag-region="" sx={{ flex: "1 0 42px", alignSelf: "stretch" }} />
        <Stack direction="row" alignItems="center" sx={{ ml: "auto", flexShrink: 0, color: "text.secondary",
          "& .MuiIconButton-root": { borderRadius: 1, color: "inherit" } }}>
          <SplitButton />
          {taskCenterEnabled && <TaskCenterButton key={location.pathname} />}
          <Tooltip title={updateLabel}>
            <IconButton onClick={handleCheckForUpdates} aria-label={updateLabel}>
              <Badge color="error" variant="dot" invisible={!availableVersion}><RefreshCw size={17} /></Badge>
            </IconButton>
          </Tooltip>
          <Tooltip title="帮助">
            <IconButton aria-label="帮助" aria-haspopup="menu" aria-expanded={!!supportAnchor}
              aria-controls={supportAnchor ? supportMenuId : undefined} onClick={event => setSupportAnchor(event.currentTarget)}>
              <CircleHelp size={17} />
            </IconButton>
          </Tooltip>
          <Tooltip title="系统设置">
            <IconButton component={Link} to="/settings" aria-label="系统设置" aria-current={currentKey === "settings" ? "page" : undefined}
              sx={{ "&[aria-current]": { color: "primary.main", bgcolor: "action.selected" } }}>
              <Settings size={18} />
            </IconButton>
          </Tooltip>
          <Box ref={setHeaderAction} sx={{ display: "flex", "&:not(:empty)": { ml: 1, pl: 1, borderLeft: 1, borderColor: "divider" } }} />
        </Stack>
        <WindowControls />
        <Menu id={supportMenuId} anchorEl={supportAnchor} open={!!supportAnchor} onClose={() => setSupportAnchor(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
        >
          <Box component="li" sx={{ px: 2, py: 1, fontSize: 12, color: "text.secondary" }}>{versionLabel}</Box>
          <MenuItem onClick={() => { setSupportAnchor(null); setShowChangeLog(true); }}>
            <ListItemIcon><History size={17} /></ListItemIcon>
            <ListItemText>更新日志</ListItemText>
          </MenuItem>
          <MenuItem onClick={() => { setSupportAnchor(null); setShowLogModal(true); }}>
            <ListItemIcon><MessagesSquare size={17} /></ListItemIcon>
            <ListItemText>反馈</ListItemText>
          </MenuItem>
          <MenuItem title="点击复制群号" onClick={() => void copyFeedbackQQGroup(messageApi)}>
            <ListItemIcon><UsersRound size={17} /></ListItemIcon>
            <ListItemText primary="反馈 QQ 群" secondary={feedbackQQGroup} />
          </MenuItem>
          <MenuItem component="a" href={communityThreadUrl} onClick={(event) => {
            event.preventDefault();
            setSupportAnchor(null);
            void openExternal(communityThreadUrl).catch(() => messageApi.error("无法打开水源社区链接。"));
          }}>
            <ListItemIcon><MessagesSquare size={17} /></ListItemIcon>
            <ListItemText>水源社区讨论帖</ListItemText>
          </MenuItem>
          {config?.debug_mode && (
            <MenuItem component={Link} to="/debug" aria-current={currentKey === "debug" ? "page" : undefined}
              onClick={() => setSupportAnchor(null)}>
              <ListItemIcon><SquareTerminal size={17} /></ListItemIcon>
              <ListItemText>Debug 控制台</ListItemText>
            </MenuItem>
          )}
        </Menu>
      </Stack>
      <Box component="main" sx={{ ml: "var(--navigation-width)", minWidth: 0, flex: 1,
        display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
        <HeaderActionContext.Provider value={headerAction}>
          <SplitView sidePage={sidePage} historyHost={historyHost}>{children}</SplitView>
        </HeaderActionContext.Provider>
      </Box>

      </SplitContext.Provider>
      <ChangeLogModal
        open={showChangeLog}
        onCancel={() => setShowChangeLog(false)}
        onOk={() => setShowChangeLog(false)}
      />
      {showLogModal && <LogModal onClose={() => setShowLogModal(false)} />}
    </Box>
  );
}

export default function BasicLayout({ children, contentKey, fillHeight, scrollKey }: PropsWithChildren<{ contentKey?: string; fillHeight?: boolean; scrollKey?: string }>) {
  const { pathname, search } = useLocation();
  // A link to a specific item takes precedence over the saved reading position.
  const params = new URLSearchParams(search);
  const targeted = ["fileId", "assignmentId", "topicId", "recording", "lesson", "section"].some(key => params.has(key));
  const pageRef = usePageScroll(pathname, scrollKey, targeted);
  return (
    <Box
      ref={pageRef} data-pane-page=""
      key={contentKey ?? pathname}
      sx={{
        "--page-gutter": { xs: "16px", md: "clamp(24px, 3vw, 60px)" },
        "--page-top": { xs: "18px", md: "26px" },
        ...(fillHeight
          ? { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }
          : { px: "var(--page-gutter)", pt: "var(--page-top)", pb: 4,
            // Keep the full-height sticky dock inside its grid even at the end of the page.
            "&:has(> [data-agent-docked])": { pb: { lg: 0 } },
            "& > [data-agent-docked] > :first-child": { pb: { lg: 4 } },
          }),
      }}
    >
      {children}
    </Box>
  );
}
