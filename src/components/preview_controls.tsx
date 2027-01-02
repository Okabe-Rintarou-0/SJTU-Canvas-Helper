import { shortcuts } from "../lib/shortcuts";
import { Box, CircularProgress, IconButton, InputBase, Stack, Tooltip, Typography } from "@mui/material";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Minus, Plus, Search, WrapText, X } from "lucide-react";
import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { PreviewZoom } from "./use_preview_zoom";

export function PreviewButton({ label, children, onClick, disabled, action, pressed, hint }: {
  label: string; children: ReactNode; onClick: () => void; disabled?: boolean; action?: string; pressed?: boolean; hint?: string;
}) {
  const shortcut = action && action in shortcuts ? shortcuts[action as keyof typeof shortcuts] : undefined;
  const key = typeof shortcut === "object" ? shortcut : undefined;
  return <Tooltip title={key ? (hint ?? label) + "  " + key.label : hint ?? label} enterDelay={450}>
    <span style={{ display: "inline-flex", flexShrink: 0 }}>
      <IconButton size="small" aria-label={label} aria-keyshortcuts={key?.aria} aria-pressed={pressed} data-preview-action={action}
        onClick={onClick} disabled={disabled} sx={{
          width: 30, height: 30, borderRadius: "7px", color: pressed ? "primary.main" : "text.secondary",
          bgcolor: pressed ? "action.selected" : undefined, "& svg": { width: 17, height: 17 },
          "&:hover": { color: "text.primary", bgcolor: "action.hover" },
        }}>{children}</IconButton>
    </span>
  </Tooltip>;
}

export function WrapButton({ wrap, onToggle }: { wrap: boolean; onToggle: () => void }) {
  return <PreviewButton label="自动换行" pressed={wrap} onClick={onToggle}
    hint={wrap ? "关闭自动换行" : "开启自动换行"}><WrapText /></PreviewButton>;
}

export const PreviewToolsHost = createContext<HTMLDivElement | null>(null);

export function PreviewToolbar({ children }: { children: ReactNode }) {
  const host = useContext(PreviewToolsHost);
  if (host) return createPortal(
    <Stack role="group" aria-label="阅读工具" direction="row" alignItems="center"
      sx={{ gap: .25, flexWrap: "nowrap", width: "max-content", fontVariantNumeric: "tabular-nums" }}>
      {children}
    </Stack>, host);
  return <Stack role="group" aria-label="阅读工具" direction="row" alignItems="center" justifyContent="center"
    sx={{ minHeight: 38, flexShrink: 0, flexWrap: "wrap", px: 0.75, py: 0.5, gap: 0.75,
      borderBottom: 1, borderColor: "divider", bgcolor: "background.paper", fontVariantNumeric: "tabular-nums" }}>
    {children}
  </Stack>;
}

export function PageControls({ page, count, onJump }: { page: number; count: number; onJump: (page: number) => void }) {
  const [draft, setDraft] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef(false);
  const commit = () => {
    const value = Number(draft);
    if (!cancel.current && draft?.trim() && Number.isInteger(value)) onJump(Math.min(count, Math.max(1, value)));
    cancel.current = false;
    setDraft(undefined);
  };
  return <Stack direction="row" alignItems="center" gap={0.25}>
    <PreviewButton label="上一页" action="previous-page" hint="上一页 (Page Up)" disabled={page <= 1}
      onClick={() => onJump(page - 1)}><ChevronLeft /></PreviewButton>
    <InputBase inputRef={input} value={draft ?? String(page)} disabled={!count}
      inputProps={{ "aria-label": "页码", inputMode: "numeric" }}
      onFocus={event => event.target.select()} onChange={event => setDraft(event.target.value)}
      onBlur={commit} onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.stopPropagation();
        event.preventDefault();
        cancel.current = event.key === "Escape";
        const root = input.current?.closest<HTMLElement>("[data-preview-root]");
        if (root) root.focus({ preventScroll: true });
        else input.current?.blur();
      }}
      sx={{ border: 1, borderColor: "divider", borderRadius: "6px", fontSize: 13, width: Math.max(36, String(count).length * 9 + 16),
        "& input": { p: "2px 4px", textAlign: "center" }, "&:focus-within": { borderColor: "primary.main" } }} />
    <Typography variant="body2" component="span" color="text.secondary" sx={{ ml: 0.5 }}>/ {count}</Typography>
    <PreviewButton label="下一页" action="next-page" hint="下一页 (Page Down)" disabled={page >= count}
      onClick={() => onJump(page + 1)}><ChevronRight /></PreviewButton>
  </Stack>;
}

export function ZoomControls({ zoom, resetLabel = "适应宽度" }: { zoom: PreviewZoom; resetLabel?: string }) {
  const { scale, change, min, max } = zoom;
  return <Stack direction="row" alignItems="center">
    <PreviewButton label="缩小" action="zoom-out" disabled={scale <= min}
      onClick={() => change(scale - 0.1)}><Minus /></PreviewButton>
    <Tooltip title={resetLabel + "  " + shortcuts.reset.label}>
      <Box component="button" type="button" aria-label={resetLabel} aria-keyshortcuts={shortcuts.reset.aria} data-preview-action="reset"
        onClick={() => change(1)}
        sx={{ minWidth: 48, height: 27, border: 0, bgcolor: "transparent", color: "text.primary", borderRadius: "6px",
          font: "inherit", fontSize: 13, cursor: "pointer", "&:hover": { bgcolor: "action.hover" } }}>
        {Math.round(scale * 100)}%
      </Box>
    </Tooltip>
    <PreviewButton label="放大" action="zoom-in" disabled={scale >= max}
      onClick={() => change(scale + 0.1)}><Plus /></PreviewButton>
  </Stack>;
}

export function CopyButton({ read, label = "复制内容" }: { read: () => string | Promise<string>; label?: string }) {
  const [result, setResult] = useState<string>();
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(undefined), 2100);
    return () => window.clearTimeout(timer);
  }, [result]);
  return <>
    <PreviewButton label={label} onClick={async () => {
      try {
        const value = await read();
        if (!value.trim()) { setResult("没有可复制的文字"); return; }
        await navigator.clipboard.writeText(value);
        setResult("已复制");
      } catch { setResult("复制失败"); }
    }}>{result === "已复制" ? <Check /> : <Copy />}</PreviewButton>
    {result && <Typography role="status" variant="caption">{result}</Typography>}
  </>;
}

export function FindControls({ query, onChange, index, count, onMove, searching, unit = "" }: {
  query: string; onChange: (value: string) => void; index: number; count: number; onMove: (step: number) => void;
  searching?: boolean; unit?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    input.current?.closest<HTMLElement>("[data-preview-root]")?.focus({ preventScroll: true });
    setOpen(false);
    onChange("");
  };
  return <>
    <PreviewButton label="搜索" action="find" pressed={open}
      onClick={() => { setOpen(true); input.current?.focus(); input.current?.select(); }}>
      <Search />
    </PreviewButton>
    {open && <Stack direction="row" alignItems="center" sx={{ flex: "1 1 230px", minWidth: 0, maxWidth: 380,
      border: 1, borderColor: "divider", borderRadius: "8px", pl: 1, "&:focus-within": { borderColor: "primary.main" } }}>
      <InputBase autoFocus inputRef={input} placeholder="在文件中搜索" inputProps={{ "aria-label": "在文件中搜索" }}
        value={query} onChange={event => onChange(event.target.value)} sx={{ flex: 1, minWidth: 48, fontSize: 13, "& input": { p: 0 } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") { event.stopPropagation(); close(); }
          if (event.key === "Enter") { event.preventDefault(); onMove(event.shiftKey ? -1 : 1); }
        }} />
      {searching && <CircularProgress aria-label="正在搜索" size={12} sx={{ mr: 0.5 }} />}
      {query.trim() && <Typography role="status" variant="caption" color="text.secondary" noWrap>
        {count ? (index + 1) + "/" + count + unit : !searching && "无结果"}
      </Typography>}
      <PreviewButton label="上一个匹配" disabled={!count} onClick={() => onMove(-1)}><ChevronUp /></PreviewButton>
      <PreviewButton label="下一个匹配" disabled={!count} onClick={() => onMove(1)}><ChevronDown /></PreviewButton>
      <PreviewButton label="关闭搜索" onClick={close}><X /></PreviewButton>
    </Stack>}
  </>;
}
