import { invoke } from "@tauri-apps/api/core";
import { Box, Button, CircularProgress, Stack, Typography } from "@mui/material";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWebviewEvent } from "../lib/events";
import type { File } from "../lib/model";

const CANVAS_IDLE_MS = 5 * 60_000;

function previewBounds(element: HTMLElement) {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const x = Math.ceil(left * scale);
  const y = Math.ceil(top * scale);
  return {
    x, y,
    width: Math.max(1, Math.floor(right * scale) - x),
    height: Math.max(1, Math.floor(bottom * scale) - y),
  };
}

function mountCanvasPreview(fileId: number, slot: HTMLElement, previousClose?: Promise<void>) {
  const previewId = crypto.randomUUID();
  let closed = false;
  let opened = false;
  let requested = false;
  let bounds: ReturnType<typeof previewBounds> | undefined;
  const open = async () => {
    if (closed) return;
    requested = true;
    await invoke<void>("open_embedded_file_preview", { fileId, previewId, bounds: previewBounds(slot) });
    opened = true;
  };
  const opening = previousClose ? previousClose.then(open) : open();
  // A native WebView move is asynchronous. Serialize updates while dragging
  // a divider and remeasure after completion instead of queuing stale positions.
  let resizing = false;
  let dirty = false;
  const syncBounds = async () => {
    if (!opened || closed) return;
    if (resizing) { dirty = true; return; }
    resizing = true;
    try {
      do {
        dirty = false;
        const next = previewBounds(slot);
        if (bounds && next.x === bounds.x && next.y === bounds.y && next.width === bounds.width && next.height === bounds.height) break;
        await invoke("resize_embedded_file_preview", { previewId, bounds: next });
        bounds = next;
      } while (dirty && !closed);
    } finally {
      resizing = false;
    }
  };
  const resize = () => void syncBounds().catch(() => undefined);
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
  const ready = opening.then(async () => {
    await syncBounds();
    if (closed) return;
    observer?.observe(slot);
    window.addEventListener("resize", resize);
    window.addEventListener("canvas-pane-swap", resize);
  });
  return {
    previewId,
    ready,
    resize,
    close: async () => {
      closed = true;
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("canvas-pane-swap", resize);
      if (!requested) return previousClose;
      const readyToClose = opened;
      const dismiss = () => invoke<void>("close_embedded_file_preview", { previewId }).catch(() => undefined);
      await dismiss();
      // The backend can finish mounting a child after an earlier close found no window.
      if (!readyToClose) await opening.then(dismiss, () => undefined);
    },
  };
}

export default function CanvasPreview({ inset, file, attempt, expanded, onExpand, onFallback, onFailed, onReady, ready, notice }: {
  inset?: boolean; file: File; attempt: number; expanded: boolean; onExpand: () => void; onFallback: () => void;
  onFailed: () => void; onReady: () => void; ready: boolean; notice?: string;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const current = useRef<ReturnType<typeof mountCanvasPreview>>();
  const closing = useRef<Promise<void>>();
  const [recovery, setRecovery] = useState<string>();
  const callbacks = useRef({ onFailed, onReady });
  useLayoutEffect(() => { callbacks.current = { onFailed, onReady }; });
  useWebviewEvent("canvas-preview-expand", id => {
    if (current.current?.previewId === id) onExpand();
  });

  useEffect(() => {
    if (!slot.current) return;
    setRecovery(undefined);
    const canvas = mountCanvasPreview(file.id, slot.current, closing.current);
    current.current = canvas;
    void canvas.ready.then(() => {
      if (current.current === canvas) callbacks.current.onReady();
    }).catch(() => { if (current.current === canvas) callbacks.current.onFailed(); });
    return () => {
      current.current = undefined;
      closing.current = canvas.close();
    };
  }, [file.id, attempt]);

  useLayoutEffect(() => { current.current?.resize(); }, [expanded, recovery, notice]);

  useEffect(() => {
    if (!ready) return;
    let inactiveAt: number | undefined;
    const inactive = () => { inactiveAt ??= Date.now(); };
    const resume = () => {
      if (document.hidden) return;
      if (inactiveAt !== undefined && Date.now() - inactiveAt >= CANVAS_IDLE_MS) {
        setRecovery("长时间未操作，Canvas 预览会话可能已断开。");
      }
      inactiveAt = undefined;
    };
    const visibility = () => { if (document.hidden) inactive(); else resume(); };
    const online = () => setRecovery("网络已恢复，可以重新连接 Canvas 预览。");
    if (document.hidden) inactive();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", inactive);
    window.addEventListener("focus", resume);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", inactive);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", online);
    };
  }, [ready, attempt]);

  return <>
    <Stack direction="row" alignItems="center" gap={1} role="status"
      sx={ready && !recovery ? { position: "absolute", width: 1, height: "1px", clipPath: "inset(50%)", pointerEvents: "none" } : { px: 1.75, minHeight: 30, flexShrink: 0, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper" }}>
      <Typography variant="caption" noWrap color="text.secondary" sx={{ flex: 1 }}>
        {recovery ?? (ready ? "已连接 Canvas" : "正在连接 Canvas…")}
      </Typography>
      {recovery && <Button size="small" onClick={onFallback}>切换到内置预览</Button>}
    </Stack>
    <Box sx={{ position: "relative", flex: 1, minHeight: 0, display: "grid", placeItems: "center" }}>
      <Box ref={slot} aria-label="Canvas 在线预览" sx={{ position: "absolute", inset: inset ? "0 0 12px" : 0, pointerEvents: "none" }} />
      {!ready && <CircularProgress size={28} aria-label="正在连接 Canvas 在线预览" />}
    </Box>
  </>;
}
