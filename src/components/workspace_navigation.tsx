import SidebarGrip from "./sidebar_grip";
import { useWorkspace, type WorkspaceRole } from "../lib/workspace_preferences";
import { Box, Button, ButtonBase, Dialog, IconButton, InputBase, Popover, Stack, Tooltip, Typography } from "@mui/material";
import {
  Columns2, PanelTop, PanelLeft, PanelRight, Presentation, ChevronDown, ArrowUpToLine,
  GraduationCap, LayoutGrid, Pin, PinOff,
  Search, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { pages } from "../lib/workspace_pages";
import { SplitButton } from "./split_view";

const defaultPins = {
  student: ["today", "files", "assignments", "calendar", "video", "agent"],
  teaching: ["submissions", "grades", "users", "assignments", "files", "discussions"],
};
const storageKey = (role: WorkspaceRole) => role === "student" ? "canvas-workspace-pins" : "canvas-teaching-pins";
function readPins(role: WorkspaceRole): string[] {
  try {
    const keys = JSON.parse(localStorage.getItem(storageKey(role)) ?? "null");
    if (Array.isArray(keys)) return [...new Set(keys.filter(key => pages.some(page => page.key === key)))];
  } catch { /* Preferences are optional. */ }
  return defaultPins[role];
}

const layoutOptions = [
  { key: "main", label: "主侧", Icon: PanelRight },
  { key: "equal", label: "左右等分", Icon: Columns2 },
  { key: "reverse", label: "左右互换", Icon: PanelLeft },
] as const;

type Placement = { side?: boolean; onSide?: (side: boolean) => void };

function WorkspaceMenu({ side, onSide }: Placement) {
  const { role, setRole, layout, setLayout, hasTeaching } = useWorkspace();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { Icon } = layoutOptions.find(item => item.key === layout)!;
  const roleName = role === "student" ? "学生" : "助教";
  const title = hasTeaching ? roleName + "工作区与布局" : "窗口布局";
  return <>
    <Tooltip title={title}>
      <Button size="small" color="inherit" aria-label={title} aria-expanded={!!anchor} aria-haspopup="dialog"
        onClick={event => setAnchor(event.currentTarget)}
        sx={{ px: 0.75, gap: 0.5, minWidth: 36, whiteSpace: "nowrap", flexShrink: 0, color: "text.secondary" }}>
        {hasTeaching ? roleName : <Icon size={16} />}<ChevronDown size={13} />
      </Button>
    </Tooltip>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={0}
      anchorOrigin={{ horizontal: "left", vertical: "bottom" }} slotProps={{ paper: { role: "dialog", "aria-label": "自定义工作区" } }}>
      <Stack gap={1.25} sx={{ width: 316, maxWidth: "90vw", p: 2.5 }}>
        {hasTeaching && <>
          <Typography variant="subtitle2">常用入口</Typography>
          <Stack direction="row" gap={1}>
            {(["student", "teaching"] as const).map(item => (
              <Button key={item} fullWidth variant={role === item ? "contained" : "text"} aria-pressed={role === item}
                startIcon={item === "student" ? <GraduationCap size={17} /> : <Presentation size={17} />}
                onClick={() => setRole(item)}>{item === "student" ? "学生" : "助教"}</Button>
            ))}
          </Stack>
          <Typography variant="caption" color="text.secondary" mb={1}>学生和助教分别记住固定的入口，课程权限不变。</Typography>
        </>}
        <Typography variant="subtitle2">功能栏位置</Typography>
        <Stack role="group" aria-label="功能栏位置" direction="row" gap={.5} sx={{ p: .5, borderRadius: 2, bgcolor: "action.hover" }}>
          {[{ value: false, label: "顶部", icon: PanelTop }, { value: true, label: "左侧", icon: PanelLeft }].map(({ value, label, icon: Position }) =>
            <Button key={label} fullWidth color={side === value ? "primary" : "inherit"} aria-pressed={side === value}
              sx={{ bgcolor: side === value ? "background.paper" : undefined, borderRadius: 1.5 }}
              onClick={() => onSide?.(value)} startIcon={<Position size={17}/>}>{label}</Button>)}
        </Stack>
        <Typography variant="subtitle2">窗口布局</Typography>
        <SplitButton expanded onPick={() => setAnchor(null)} />
        <Typography variant="caption" color="text.secondary">页面内部布局</Typography>
        <Stack direction="row" gap={1}>
          {layoutOptions.map(({ key, label, Icon: Symbol }) => (
            <ButtonBase key={key} aria-pressed={layout === key} onClick={() => setLayout(key)} sx={{
              flex: 1, py: 1.25, gap: 0.75, flexDirection: "column", fontSize: 13, borderRadius: 1.5,
              "&:hover, &:focus-visible": { bgcolor: "action.hover" },
              '&[aria-pressed="true"]': { color: "primary.main", bgcolor: "action.selected", fontWeight: 600 },
            }}><Symbol size={27} strokeWidth={1.5} />{label}</ButtonBase>
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary">应用于作业、讨论、课堂、日历和 Agents 引用或侧栏。窄窗口自动适配。</Typography>
      </Stack>
    </Popover>
  </>;
}

// A pinned link may already be open in the other pane. Preserve its player, reader and drafts.
function focusSecondary(key: string) {
  const pane = document.querySelector<HTMLElement>('[data-pane="secondary"]');
  if (!pane || pane.dataset.page !== key) return false;
  const target = pane.querySelector<HTMLElement>('[aria-label="文件预览"][role="region"], [data-pane-scroll]:not([inert])');
  requestAnimationFrame(() => target?.focus({ preventScroll: true }));
  return true;
}

export default function WorkspaceNavigation({ side = false, onSide, collapsed, collapse }: Placement & { collapsed?: boolean; collapse?: () => void }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const { role } = useWorkspace();
  const [saved, setPins] = useState(() => ({ student: readPins("student"), teaching: readPins("teaching") }));
  const pins = saved[role];
  const pinned = pins.map(key => pages.find(page => page.key === key)!);
  const current = pages.find(page => pathname === "/" + page.key);
  const activeLink = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  useEffect(() => {
    const link = activeLink.current;
    const nav = link?.parentElement;
    if (!nav || !link) return;
    // Scroll only the navigation strip, preserving the document position.
    const reveal = () => {
      const bounds = nav.getBoundingClientRect();
      const active = link.getBoundingClientRect();
      if (side) nav.scrollTop += Math.min(0, active.top - bounds.top) + Math.max(0, active.bottom - bounds.bottom);
      else nav.scrollLeft += Math.min(0, active.left - bounds.left) + Math.max(0, active.right - bounds.right);
    };
    reveal();
    // History, page actions and the caption buttons can change the available
    // space without a route change. Also observe the icon/label breakpoint.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(link);
    return () => observer.disconnect();
  }, [pathname, pins, side, collapsed]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" ||
        event.altKey || event.shiftKey || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector(".MuiModal-root:not([aria-hidden=true])") ||
        (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function save(next: string[]) {
    setPins(previous => ({ ...previous, [role]: next }));
    try { localStorage.setItem(storageKey(role), JSON.stringify(next)); } catch { /* Session only. */ }
  }
  return <>
    <Tooltip title="全部页面 · Ctrl+K">
      <Button color="inherit" aria-label="全部页面" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k"
        onClick={() => setOpen(true)}
        sx={{ flexShrink: 0, minWidth: 34, p: 0.5, gap: 1, fontSize: 16, letterSpacing: "-.03em" }}>
        <Box sx={{ display: "grid", placeItems: "center", bgcolor: "primary.main", color: "primary.contrastText",
          borderRadius: "8px", width: 29, height: 29 }}><LayoutGrid size={18} /></Box>
        <Box component="span" sx={{ display: "none", "@media (min-width: 1340px)": { display: "inline" } }}>Canvas Helper</Box>
      </Button>
    </Tooltip>
    <WorkspaceMenu side={side} onSide={onSide}/>
    <Box sx={!side ? { display: "contents" } : {
      display: collapsed ? "none" : "block", position: "fixed", top: "var(--bar-height)", bottom: 0, left: 0,
      width: "var(--navigation-width)", containerType: "inline-size", bgcolor: "background.paper",
    }}>
    <Box component="nav" data-placement={side ? "side" : "top"} aria-label="功能导航" sx={{
      display: side ? "flex" : { xs: "none", sm: "flex" }, alignSelf: "stretch", gap: 0.25, alignItems: "center", minWidth: 0, overflowX: "auto",
      ...(side && {
        height: "100%", width: "100%",
        bgcolor: "background.paper", borderRight: 1, borderColor: "divider",
        display: "flex", flexDirection: "column", overflowX: "hidden", overflowY: "auto", py: 1.25, gap: .5,
      }),
      scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" },
      "& a": { textDecoration: "none", display: "flex", alignItems: "center", gap: 0.8,
        position: "relative", color: "text.secondary", fontWeight: 500, whiteSpace: "nowrap",
        px: side ? 0 : { xs: .85, xl: 1.2 }, height: 34, borderRadius: 1.5, fontSize: 14, outlineOffset: -3,
        ...(side && { flexDirection: "column", justifyContent: "center", flexShrink: 0, width: "calc(100% - 10px)",
          gap: .55, height: { xs: 44, sm: 56 }, fontSize: 12,
          "@container (min-width: 108px)": { flexDirection: "row", height: 40, fontSize: 14, gap: 1.25,
            justifyContent: "flex-start", px: 1.25, "& svg": { flexShrink: 0 } },
        }) },
      "& a:hover": { color: "text.primary", bgcolor: "action.hover" },
      "& a[aria-current]": { color: "primary.main", fontWeight: 650, bgcolor: "action.selected" },
    }}>
      {pinned.map(({ key, label, short, icon: Icon }) => <Link key={key} to={"/" + key} aria-label={label} title={label}
        onClick={event => { if (focusSecondary(key)) event.preventDefault(); }}
        ref={current?.key === key ? activeLink : null} aria-current={current?.key === key ? "page" : undefined}>
        <Icon size={side ? 20 : 17} /><Box component="span" sx={side ? { display: { xs: "none", sm: "block" } } : { "@media (max-width: 1079px)": { display: "none" } }}>{short}</Box>
      </Link>)}
    </Box>
    {side && collapse && <SidebarGrip label="功能栏" preference="canvas-nav-width" min={60} max={204} left from="sm" close={collapse} />}
    </Box>
    <Button color="inherit" aria-label="查找页面" onClick={() => setOpen(true)}
      sx={{ flexShrink: 0, gap: 1, minWidth: 32, px: 1, color: "text.secondary", fontSize: 13, whiteSpace: "nowrap" }}>
      <Search size={16} />
      <Box component="span" sx={{ display: { xs: "none", lg: "inline" } }}>全部页面</Box>
      <Box component="kbd" sx={{ display: { xs: "none", xl: "inline" }, font: "inherit", fontSize: 11,
        px: 0.6, border: 1, borderColor: "divider", borderRadius: "4px" }}>Ctrl K</Box>
    </Button>
    {open && <PagePicker side={side} pins={pins} save={save} close={() => setOpen(false)} />}
  </>;
}

function PagePicker({ side, pins, save, close }: { side: boolean; pins: string[]; save: (keys: string[]) => void; close: () => void }) {
  const { role } = useWorkspace();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const results = [...pages].sort((a, b) => {
    const rank = (key: string) => pins.includes(key) ? pins.indexOf(key) : pages.length;
    return rank(a.key) - rank(b.key);
  }).filter(page => [page.label, page.short, page.key, ...page.aliases]
    .some(name => name.toLowerCase().includes(query.trim().toLowerCase())));
  function go(key: string) {
    close();
    if (!focusSecondary(key) && pathname !== "/" + key) navigate("/" + key);
  }
  return <Dialog open onClose={close} aria-label="全部页面" fullWidth maxWidth="xs" transitionDuration={0}>
    <Stack direction="row" alignItems="center" gap={1.5} sx={{ px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
      <Search size={18} />
      <InputBase fullWidth autoFocus placeholder="查找页面…" value={query}
        inputProps={{ "aria-label": "查找页面" }}
        onChange={event => { setQuery(event.target.value); setCursor(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !results.length) return;
          if (event.key === "Enter") {
            // Closing restores focus synchronously. Don't let the same Enter
            // also activate the restored button (possibly in another pane).
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) go(results[cursor].key);
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = (cursor + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
            setCursor(next);
            document.getElementById("jump-" + results[next].key)?.scrollIntoView?.({ block: "nearest" });
          }
        }} />
      <IconButton aria-label="关闭" size="small" onClick={close}><X size={17} /></IconButton>
    </Stack>
    <Box sx={{ p: 1, overflowY: "auto" }}>
      {results.map(({ key, label, icon: Icon }, index) => {
        const pinned = pins.includes(key);
        const remaining = pins.filter(pin => pin !== key);
        const action = pinned ? "取消固定" : side ? "固定到侧栏" : "固定到顶栏";
        return <Stack key={key} direction="row" alignItems="center" id={"jump-" + key}
          sx={{ pr: 1, borderRadius: 1, bgcolor: index === cursor ? "action.hover" : undefined,
            "&:hover, &:focus-within": { bgcolor: "action.hover" } }}>
          <Button color={pathname === "/" + key ? "primary" : "inherit"} onClick={() => go(key)}
            aria-current={pathname === "/" + key ? "page" : undefined}
            sx={{ flex: 1, justifyContent: "start", px: 1.5, py: 1, gap: 1.5, fontWeight: 500 }}>
            <Icon size={17} />{label}
          </Button>
          {pinned && pins[0] !== key && <Tooltip title="移到最前">
            <IconButton size="small" aria-label={"置顶" + label} onClick={() => save([key, ...remaining])}><ArrowUpToLine size={15} /></IconButton>
          </Tooltip>}
          <Tooltip title={action}><IconButton size="small" aria-label={action + label}
            color={pinned ? "primary" : "default"} onClick={() => save(pinned ? remaining : [...pins, key])}>
            {pinned ? <Pin size={16} fill="currentColor" /> : <PinOff size={16} />}
          </IconButton></Tooltip>
        </Stack>;
      })}
      {!results.length && <Typography align="center" color="text.secondary" sx={{ p: 3 }}>没有匹配的页面</Typography>}
    </Box>
    <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 2, py: 1, borderTop: 1, borderColor: "divider" }}>
      <Typography variant="caption" color="text.secondary">用图钉自定义{role === "teaching" ? "助教" : "学生"}{side ? "侧栏" : "顶栏"}</Typography>
      <Button size="small" onClick={() => save(defaultPins[role])}>恢复默认</Button>
    </Stack>
  </Dialog>;
}
