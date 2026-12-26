import PageHistory from "./page_history";
import { PaneActivity } from "./page_activity";
import { PageMemory } from "../lib/page_memory";
import { Box, Button, IconButton, Menu, MenuItem, Stack, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { ArrowLeftRight, ChevronDown, Columns2, GripVertical, X } from "lucide-react";
import { useCallback, useContext, useLayoutEffect, useRef, useState, type PropsWithChildren } from "react";
import { MemoryRouter, UNSAFE_LocationContext, useLocation, useNavigate } from "react-router-dom";
import { useSelectedCourse } from "../lib/hooks";
import { useWorkspace } from "../lib/workspace_preferences";
import { type OpenRecording, VideoCourseBridge, SplitDock, PaneCourse, PaneSurface, SplitContext } from "../lib/split_context";
import { useVideoWorkspaceRevision } from "../lib/video_workspace";
import { pages } from "../lib/workspace_pages";
import { HeaderActionContext } from "./agent_dock_context";

function PageMenu({ exclude, onPick, current, expanded }: {
  exclude: string; onPick: (key: string) => void; current?: string; expanded?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const page = pages.find(p => p.key === current);
  const Icon = page?.icon ?? Columns2;
  const title = current ? "切换页面" : "打开分屏";
  return <>
    <Tooltip title={title}>
      <Button color="inherit" size="small" aria-label={title} aria-haspopup="menu" aria-expanded={!!anchor}
        variant={expanded ? "outlined" : "text"} onClick={e => setAnchor(e.currentTarget)}
        sx={{ minWidth: 32, gap: 0.75, px: 0.75, whiteSpace: "nowrap" }}>
        <Icon size={17} />
        {current ? <>{page?.label ?? "主页面"}<ChevronDown size={14} /></>
          : <Box component="span" sx={{ display: expanded ? "inline" : { xs: "none", md: "inline" } }}>
            {expanded ? "选择另一个页面分屏" : "分屏"}</Box>}
      </Button>
    </Tooltip>
    <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={0}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}>
      <Typography component="li" variant="caption" color="text.secondary" sx={{ px: 2, py: 1 }}>
        {current ? "在此栏打开" : "在另一栏打开"}
      </Typography>
      {pages.filter(p => p.key !== exclude && p.key !== "settings")
        .map(({ key, label, icon: Symbol }) =>
          <MenuItem key={key} selected={key === current} sx={{ gap: 1.25, minWidth: 180 }}
            onClick={() => { setAnchor(null); onPick(key); }}><Symbol size={16} />{label}</MenuItem>)}
    </Menu>
  </>;
}

export function SplitButton({ expanded, onPick }: { expanded?: boolean; onPick?: () => void }) {
  const { open, setPage } = useContext(SplitContext);
  const { pathname } = useLocation();
  const pick = (key: string) => { setPage(key); onPick?.(); };
  if (!open) return <PageMenu expanded={expanded} exclude={pathname.slice(1)} onPick={pick} />;
  return <Tooltip title="退出分屏，保留主页面">
    <Button size="small" startIcon={<Columns2 size={16} />} aria-label="退出分屏" onClick={() => pick("")}
      sx={{ minWidth: 36, whiteSpace: "nowrap", bgcolor: "action.selected" }}>退出分屏</Button>
  </Tooltip>;
}

function Pane({ children, secondary, other, swap, split, historyHost }: PropsWithChildren<{
  historyHost?: HTMLElement | null;
  secondary?: boolean; other: string; swap?: () => void; split: boolean;
}>) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const key = pathname.slice(1);
  const { setPage } = useContext(SplitContext);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const globalActions = useContext(HeaderActionContext);
  const [memory] = useState(() => new Map<string, unknown>());
  const agent = key === "agent";
  const dock = useContext(SplitDock);
  const activatePane = () => { if (dock) dock.secondaryFocused.current = !!secondary; };
  return <Box onFocusCapture={activatePane} onPointerDownCapture={activatePane} data-page={key} data-pane={secondary ? "secondary" : "primary"} role={split ? "region" : undefined}
    aria-label={split ? secondary ? "副页面" : "主页面" : undefined}
    sx={{ minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
    <Stack direction="row" alignItems="center" gap={0.5} sx={{ display: split ? "flex" : "none", px: 1, height: 40, flexShrink: 0,
      borderBottom: 1, borderColor: "divider", bgcolor: "background.paper" }}>
      <PageHistory host={historyHost} split={split} secondary={secondary} />
      {split && <>
        <PageMenu current={key} exclude={other} onPick={next => navigate("/" + next)} />
        <Box ref={setActions} sx={{ display: "flex", ml: "auto" }} />
        {secondary ? <Tooltip title="关闭副页面"><IconButton size="small" aria-label="关闭副页面" onClick={() => setPage("")}>
          <X size={17} /></IconButton></Tooltip> : <Tooltip title="交换分屏位置">
          <IconButton size="small" aria-label="交换分屏位置" onClick={swap}><ArrowLeftRight size={17} /></IconButton>
        </Tooltip>}
      </>}
    </Stack>
    <Box ref={setSurface} sx={{ flex: 1, position: "relative", overflow: "hidden", minHeight: 0,
      display: "flex", flexDirection: "column", isolation: "isolate" }}>
      <Box data-pane-scroll="" data-focus-region="" tabIndex={-1} sx={{
        overflow: "auto", overscrollBehavior: "contain", flex: 1, minHeight: 0,
        ...(!agent && { scrollbarGutter: "stable" }),
        ...(split && { "--bar-height": "0px",
          "& [data-pane-page]": { "--page-gutter": "16px", "--page-top": "16px" } }),
        ...(agent && { display: dock?.active ? "none" : "flex", flexDirection: "column", overflow: "hidden", flex: 1, minHeight: 0 }),
      }}>
        <PaneSurface.Provider value={split ? surface : null}>
          <HeaderActionContext.Provider value={split ? actions : globalActions}>
            <PageMemory.Provider value={memory}><PaneActivity>{children}</PaneActivity></PageMemory.Provider>
          </HeaderActionContext.Provider>
        </PaneSurface.Provider>
      </Box>
      {split && agent && (!secondary || other !== key) && <Box ref={dock?.registerAgent} sx={{ display: "flex", position: "relative", flex: 1, minHeight: 0, "&:empty": { display: "none" } }} />}
    </Box>
  </Box>;
}

function SidePage({ children, main, reportPath }: PropsWithChildren<{ main: string; reportPath: (key: string) => void }>) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const initial = useSelectedCourse();
  const recording = useContext(VideoCourseBridge);
  const [selectedCourseId, setSelectedCourseId] = useState(() => main === "video" ? recording?.current ?? -1 : initial.selectedCourseId);
  useLayoutEffect(() => { reportPath(pathname.slice(1)); }, [pathname, reportPath]);
  return <Pane secondary split other={main}>
    <PaneCourse.Provider value={{ selectedCourseId, setSelectedCourseId }}>
      {pathname === "/" + main ? <Stack alignItems="center" gap={2} py={6}>
        <Typography color="text.secondary">主页面已打开此页</Typography>
        <PageMenu exclude={main} current={main} onPick={next => navigate("/" + next)} />
      </Stack> : children}
    </PaneCourse.Provider>
  </Pane>;
}

const preference = "canvas-pane-ratio";
function initialRatio() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (value >= 1 && value <= 99) return value;
  } catch { /* Session only. */ }
  return 50;
}

export function SplitView({ children, sidePage, historyHost }: PropsWithChildren<{ sidePage: string; historyHost?: HTMLElement | null }>) {
  const main = useLocation().pathname.slice(1);
  const recording = useRef<number>();
  const revision = useVideoWorkspaceRevision();
  const [other, reportPath] = useState(sidePage);
  const [swapped, swap] = useState(false);
  // A position-only change does not notify the native preview's ResizeObserver.
  useLayoutEffect(() => { window.dispatchEvent(new Event("canvas-pane-swap")); }, [swapped]);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const secondaryFocused = useRef(false);
  useLayoutEffect(() => { if (!sidePage) secondaryFocused.current = false; }, [sidePage]);
  const [revealId, reveal] = useState(0);
  const revealConversation = useCallback(() => reveal(value => value + 1), []);
  const player = useRef<OpenRecording>();
  const registerRecording = useCallback((open: OpenRecording) => {
    player.current = open;
    return () => { if (player.current === open) player.current = undefined; };
  }, []);
  const openRecording = useCallback<OpenRecording>(reference => player.current?.(reference) ?? false, []);
  const [agent, registerAgent] = useState<HTMLDivElement | null>(null);
  const [active, setActive] = useState(false);
  const owner = useRef<() => void>();
  const { layout } = useWorkspace();
  const claim = useCallback((close: () => void) => {
    if (owner.current !== close) owner.current?.();
    owner.current = close;
    setActive(true);
    return () => {
      if (owner.current !== close) return;
      owner.current = undefined;
      setActive(false);
    };
  }, []);
  const narrow = useMediaQuery("(max-width: 759px)");
  const [bounds, setBounds] = useState<{ width: number; height: number }>();
  const vertical = bounds ? bounds.width < 728 : narrow;
  const [ratio, setRatio] = useState(initialRatio);
  const size = (vertical ? bounds?.height : bounds?.width) ?? 0;
  const root = useRef<HTMLDivElement>(null);
  const split = !!sidePage;
  useLayoutEffect(() => {
    if (!split || !root.current) return;
    const observer = new ResizeObserver(([{ contentRect }]) => setBounds(contentRect));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [split]);
  const limit = size > 10 ? Math.min(50, Math.ceil((vertical ? 205 : 355) * 100 / (size - 10))) : 50;
  const clamp = (n: number) => Math.min(100 - limit, Math.max(limit, n));
  const value = clamp(ratio);
  const resize = (n: number, persist = true) => {
    const next = clamp(Math.round(n * 100) / 100);
    setRatio(next);
    if (persist) try { localStorage.setItem(preference, String(next)); } catch { /* Session only. */ }
  };
  const tracks = "minmax(0," + value + "fr) 10px minmax(0," + (100 - value) + "fr)";
  return <SplitDock.Provider value={split ? {
    target: agent ?? target, inAgent: main === "agent" || other === "agent", registerAgent, claim, active,
    secondaryFocused, registerRecording, openRecording, revealId, revealConversation,
  } : null}>
    <Box sx={split ? { display: "flex", flex: 1, minHeight: 0, minWidth: 0,
      flexDirection: narrow ? "column" : layout === "reverse" ? "row-reverse" : "row" } : { display: "contents" }}>
    <Box ref={root} sx={split ? { display: "grid", flex: 1, minHeight: 0, minWidth: 0,
    gridTemplateColumns: vertical ? "minmax(0,1fr)" : tracks, gridTemplateRows: vertical ? tracks : "minmax(0,1fr)",
    "& > [data-pane=primary]": { order: swapped ? 2 : 0 }, "& > [data-pane=secondary]": { order: swapped ? 0 : 2 },
  } : { display: "contents" }}>
    <VideoCourseBridge.Provider value={recording}>
      <Pane key={revision} historyHost={historyHost} split={split} other={other} swap={() => swap(!swapped)}>{children}</Pane>
    </VideoCourseBridge.Provider>
    {split && <>
      <Box role="separator" tabIndex={0} aria-label="调整分屏比例" aria-orientation={vertical ? "horizontal" : "vertical"}
        aria-valuemin={limit} aria-valuemax={100 - limit} aria-valuenow={Math.round(value)}
        title="拖动调整比例 · 双击等分 · 方向键微调"
        onDoubleClick={() => resize(50)}
        onKeyDown={e => {
          if (e.altKey || e.metaKey || e.ctrlKey) return;
          const delta = e.key === (vertical ? "ArrowUp" : "ArrowLeft") ? -2 : e.key === (vertical ? "ArrowDown" : "ArrowRight") ? 2 : 0;
          if (!delta && e.key !== "Enter" && e.key !== "Home" && e.key !== "End") return;
          e.preventDefault();
          resize(delta ? value + delta : e.key === "Home" ? limit : e.key === "End" ? 100 - limit : 50);
        }}
        onPointerDown={e => { if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => {
          if (size <= 10 || !e.currentTarget.hasPointerCapture(e.pointerId) || !root.current) return;
          const rect = root.current.getBoundingClientRect();
          const pos = vertical ? e.clientY - rect.top : e.clientX - rect.left;
          resize(100 * (pos - 5) / (size - 10), false);
        }}
        onLostPointerCapture={() => resize(value)}
        sx={{ order: 1, display: "grid", placeItems: "center", position: "relative", touchAction: "none", userSelect: "none",
          color: "text.secondary", cursor: vertical ? "row-resize" : "col-resize", bgcolor: "action.hover",
          "&:hover, &:focus-visible, &:active": { bgcolor: "action.selected", color: "primary.main" },
          "& svg": { position: "absolute", transform: vertical ? "rotate(90deg)" : "none" } }}>
        <GripVertical size={15} />
      </Box>
      {/* The second history owns its links and search params, while both panes share the signed-in app providers. */}
      <UNSAFE_LocationContext.Provider value={null!}>
        <MemoryRouter key={revision} initialEntries={["/" + sidePage]}>
          <VideoCourseBridge.Provider value={recording}><SidePage main={main} reportPath={reportPath}>{children}</SidePage></VideoCourseBridge.Provider>
        </MemoryRouter>
      </UNSAFE_LocationContext.Provider>
    </>}
    </Box>
    {split && <Box ref={setTarget} data-shared-dock="" sx={{ display: "flex", minWidth: 0, minHeight: 0,
      flexShrink: 0, ...(narrow && { height: "44%", borderTop: 1, borderColor: "divider" }),
      "&:empty": { display: "none" } }} />}
    </Box>
  </SplitDock.Provider>;
}
