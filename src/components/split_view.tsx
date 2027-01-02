import { shortcuts } from "../lib/shortcuts";
import { createPageSource, PageSources } from "../lib/page_agent_context";
import PageHistory from "./page_history";
import { PaneActivity } from "./page_activity";
import { PageMemory } from "../lib/page_memory";
import { Box, Button, IconButton, Menu, MenuItem, Stack, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { ArrowLeftRight, ChevronDown, Columns2, GripVertical, Minimize2, X } from "lucide-react";
import { useCallback, useContext, useLayoutEffect, useRef, useState, type PropsWithChildren } from "react";
import { useLocation } from "react-router-dom";
import { PaneRouter } from "./pane_router";
import { canOpenTwice, current, type PaneState } from "../lib/pane_navigation";
import { ContextLayers, type ContextLayer, usePanes, type OpenResource, SplitDock, PaneCourse, PaneSurface, SplitContext } from "../lib/split_context";
import { useVideoWorkspaceRevision } from "../lib/video_workspace";
import { pages } from "../lib/workspace_pages";
import { HeaderActionContext } from "./agent_dock_context";

export function SplitButton({ expanded, onPick }: { expanded?: boolean; onPick?: () => void }) {
  const { setPage } = useContext(SplitContext);
  const { panes, dispatch, positions } = usePanes();
  const split = panes.length > 1;
  const { pathname } = useLocation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const title = split ? "退出分屏" : "打开分屏";
  const SplitIcon = split ? Minimize2 : Columns2;
  const close = () => { setAnchor(null); onPick?.(); };
  const keep = (id: PaneState["id"]) => {
    close();
    dispatch({ type: "close", id: panes.find(pane => pane.id !== id)!.id });
  };
  const choose = "选择要保留的分栏";
  return <>
    <Stack direction="row" alignItems="center" sx={{ flexShrink: 0 }}>
      <Button color="inherit" size="small" aria-label={title} aria-haspopup={split ? undefined : "menu"} aria-expanded={split ? undefined : !!anchor}
        title={split ? "退出分屏，保留" + positions[positions.first] : title}
        variant={expanded ? "outlined" : "text"} onClick={e => split ? keep(positions.first) : setAnchor(e.currentTarget)}
        sx={{ minWidth: 32, gap: .75, px: .75, whiteSpace: "nowrap" }}>
        <SplitIcon size={17} />
        <Box component="span" sx={{ display: expanded ? "inline" : { xs: "none", [split ? "sm" : "md"]: "inline" } }}>
          {split ? title : expanded ? "选择另一个页面分屏" : "分屏"}
        </Box>
      </Button>
      {split && <IconButton color="inherit" size="small" aria-label={choose} title={choose} aria-haspopup="menu"
        aria-expanded={!!anchor} onClick={e => setAnchor(e.currentTarget)} sx={{ borderRadius: 1, width: 26, height: 30 }}>
        <ChevronDown size={15} />
      </IconButton>}
    </Stack>
    {anchor && <Menu open anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={0}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}>
      {split ? (panes[0].id === positions.first ? panes : [...panes].reverse()).map(pane => {
        const page = pages.find(p => "/" + p.key === current(pane).pathname);
        const Icon = page?.icon ?? Columns2;
        return <MenuItem key={pane.id} sx={{ gap: 1.25 }} onClick={() => keep(pane.id)}><Icon size={16} />保留{positions[pane.id]}<Typography variant="body2" color="text.secondary">{page?.label}</Typography></MenuItem>;
      }) : pages.filter(p => ("/" + p.key !== pathname || canOpenTwice(pathname)) && p.key !== "settings")
        .map(({ key, label, icon: Symbol }) =>
          <MenuItem key={key} sx={{ gap: 1.25, minWidth: 180 }}
            onClick={() => { close(); setPage(key); }}><Symbol size={16} />{label}</MenuItem>)}
    </Menu>}
  </>;
}

function Pane({ children, pane, swap, historyHost, position }: PropsWithChildren<{
  historyHost?: HTMLElement | null;
  pane: PaneState; swap?: () => void; position: string;
}>) {
  const { panes, active, dispatch, courses, setPicker } = usePanes();
  const other = panes.find(p => p !== pane);
  const split = !!other;
  const focused = pane.id === active;
  const [selectedCourseId, setSelectedCourseId] = useState(pane.course ?? -1);
  useLayoutEffect(() => {
    courses[pane.id] = selectedCourseId;
    return () => { delete courses[pane.id]; };
  }, [courses, pane.id, selectedCourseId]);
  const { pathname } = useLocation();
  const key = pathname.slice(1);
  const page = pages.find(item => item.key === key);
  const Icon = page?.icon ?? Columns2;

  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const globalActions = useContext(HeaderActionContext);
  const [memory] = useState(() => new Map<string, unknown>());
  const [layers, setLayers] = useState<ContextLayer[]>([]);
  const register = useCallback((layer: ContextLayer) => {
    setLayers(stack => [...stack, layer].sort((a, b) => b.priority - a.priority));
    return () => setLayers(stack => stack.filter(item => item !== layer));
  }, []);
  const agent = key === "agent";
  const activatePane = () => { if (!focused) dispatch({ type: "focus", id: pane.id }); };
  const closeLabel = "关闭" + position;
  return <Box onFocusCapture={activatePane} onPointerDownCapture={activatePane}
    data-page={key} data-pane={pane.id} data-active-pane={focused || undefined} role={split ? "region" : undefined}
    aria-label={split ? position : undefined}
    sx={{ minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
    <Stack direction="row" alignItems="center" gap={0.5} sx={{ display: split ? "flex" : "none", px: 1, height: 40, flexShrink: 0,
      borderBottom: 1, borderColor: "divider", bgcolor: "background.paper",
      position: "relative", minWidth: 0,
      "&::after": focused ? { content: '""', position: "absolute", bottom: -1, left: 0, right: 0,
        height: 2, backgroundColor: "primary.main", pointerEvents: "none" } : undefined }}>
      <PageHistory layer={layers[0]} host={historyHost} pane={pane} />
      {split && <>
        <Button color={focused ? "primary" : "inherit"} size="small" aria-haspopup="dialog"
          title={"切换页面  " + shortcuts.pages.label} aria-label={position + "切换页面，当前" + page?.label} aria-keyshortcuts={shortcuts.pages.aria}
          onClick={() => setPicker(pane.id)} sx={{ gap: .75, minWidth: 58, px: .75, "& svg": { flexShrink: 0 } }}>
          <Icon size={16} /><Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {page?.label ?? "页面"}</Box><ChevronDown size={14} />
        </Button>
        <Box ref={setActions} sx={{ display: "flex", ml: "auto" }} />
        {swap && <Tooltip title="交换分屏位置">
          <IconButton size="small" aria-label="交换分屏位置" onClick={swap}><ArrowLeftRight size={17} /></IconButton>
        </Tooltip>}
        <Tooltip title={closeLabel}><IconButton size="small" aria-label={closeLabel}
          onClick={() => dispatch({ type: "close", id: pane.id })}><X size={17} /></IconButton></Tooltip>
      </>}
    </Stack>
    <Box ref={setSurface} sx={{ flex: 1, position: "relative", overflow: "hidden", minHeight: 0,
      display: "flex", flexDirection: "column", isolation: "isolate" }}>
      <Box data-pane-scroll="" data-focus-region="" tabIndex={-1} sx={{
        overflow: "auto", overscrollBehavior: "contain", flex: 1, minHeight: 0,
        ...(!agent && { scrollbarGutter: "stable" }),
        "&:has([data-reader-host]:not(:empty))": { containerType: "size", scrollbarGutter: "auto" },
        ...(split && { "--bar-height": "0px",
          "& [data-pane-page]": { "--page-gutter": "16px", "--page-top": "16px" } }),
        ...(agent && { display: "flex", flexDirection: "column", overflow: "hidden", flex: 1, minHeight: 0 }),
      }}>
        <PaneSurface.Provider value={split ? surface : null}>
          <HeaderActionContext.Provider value={split ? actions : globalActions}>
            <ContextLayers.Provider value={register}>
              <PaneCourse.Provider value={{ selectedCourseId, setSelectedCourseId }}>
                <PageMemory.Provider value={memory}><PaneActivity>{children}</PaneActivity></PageMemory.Provider>
              </PaneCourse.Provider>
            </ContextLayers.Provider>
          </HeaderActionContext.Provider>
        </PaneSurface.Provider>
      </Box>

    </Box>
  </Box>;
}


const preference = "canvas-pane-ratio";
function initialRatio() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (value >= 1 && value <= 99) return value;
  } catch { /* Session only. */ }
  return 50;
}

export function SplitView({ children, historyHost }: PropsWithChildren<{ historyHost?: HTMLElement | null }>) {
  const { panes, positions, setPositions } = usePanes();
  const revision = useVideoWorkspaceRevision();
  const [swapped, swap] = useState(false);
  const [sources] = useState(() => ({ primary: createPageSource(), secondary: createPageSource() }));
  // A position-only change does not notify the native preview's ResizeObserver.
  useLayoutEffect(() => { window.dispatchEvent(new Event("canvas-pane-swap")); }, [swapped]);

  const resources = useRef(new Set<OpenResource>());
  const register = useCallback((open: OpenResource) => {
    resources.current.add(open);
    return () => { resources.current.delete(open); };
  }, []);
  const openResource = useCallback<OpenResource>(reference =>
    [...resources.current].some(open => open(reference)), []);

  const narrow = useMediaQuery("(max-width: 759px)");
  const [bounds, setBounds] = useState<{ width: number; height: number }>();
  const vertical = bounds ? bounds.width < 728 : narrow;
  const split = panes.length > 1;
  const firstId = panes[swapped ? 1 : 0]?.id;
  useLayoutEffect(() => {
    if (!firstId || !split) return;
    const first = vertical ? "上栏" : "左栏";
    const second = vertical ? "下栏" : "右栏";
    setPositions({ first: firstId, primary: firstId === "primary" ? first : second, secondary: firstId === "primary" ? second : first });
  }, [firstId, vertical, split, setPositions]);
  const [ratio, setRatio] = useState(initialRatio);
  const size = (vertical ? bounds?.height : bounds?.width) ?? 0;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (!split) swap(false); }, [split]);
  useLayoutEffect(() => {
    if (!split || !root.current) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      setBounds(old => old?.width === width && old.height === height ? old : { width, height });
    });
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
    inAgent: panes.some(p => current(p).pathname === "/agent"),
    register, openResource,
  } : null}>
    <Box ref={root} sx={split ? { display: "grid", flex: 1, minHeight: 0, minWidth: 0,
    "& > [data-pane]:first-child": { order: swapped ? 2 : 0 },
    "& > [data-pane]:nth-child(2)": { order: swapped ? 0 : 2 },
    gridTemplateColumns: vertical ? "minmax(0,1fr)" : tracks, gridTemplateRows: vertical ? tracks : "minmax(0,1fr)",
  } : { display: "contents" }}>
    {panes.map((pane, index) => {
      const first = index === (swapped ? 1 : 0);
      return <PaneRouter key={pane.id + revision} pane={pane}
        peerLabel={split ? positions[pane.id === "primary" ? "secondary" : "primary"] : undefined}>
        <PageSources.Provider value={{ self: sources[pane.id], peer: split ? sources[pane.id === "primary" ? "secondary" : "primary"] : undefined }}>
          <Pane pane={pane} historyHost={historyHost} swap={split && first ? () => swap(!swapped) : undefined}
            position={positions[pane.id]}>{children}</Pane>
        </PageSources.Provider>
      </PaneRouter>;
    })}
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

    </>}
    </Box>

  </SplitDock.Provider>;
}
