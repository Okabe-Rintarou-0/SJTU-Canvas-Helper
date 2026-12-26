import { Box } from "@mui/material";
import { useLayoutEffect, useRef } from "react";

type Props = {
  label: string;
  preference: string;
  left: boolean;
  min: number;
  max: number;
  close: () => void;
  from?: "sm" | "md" | "lg";
};

// The track and its handle share a CSS variable. During a drag only the browser
// lays out the columns, without rendering the player or the conversation again.
export default function SidebarGrip({ label, preference, left, min, max, close, from }: Props) {
  const grip = useRef<HTMLDivElement>(null);
  const variable = "--" + preference;
  const sign = left ? 1 : -1;
  const drag = useRef<{ id: number; x: number; width: number; original: string }>();
  const reset = () => {
    document.documentElement.style.removeProperty(variable);
    try { localStorage.removeItem(preference); } catch { /* Session only. */ }
  };
  const commit = (width: number) => {
    document.documentElement.style.setProperty(variable, width + "px");
    try { localStorage.setItem(preference, String(width)); } catch { /* Session only. */ }
  };
  useLayoutEffect(() => {
    const handle = grip.current!;
    const panel = handle.parentElement!;
    const style = document.documentElement.style;
    if (!style.getPropertyValue(variable)) {
      try {
        const saved = Number(localStorage.getItem(preference));
        if (Number.isFinite(saved) && saved >= min) style.setProperty(variable, saved + "px");
      } catch { /* Session only. */ }
    }
    const measure = () => {
      if (panel.offsetWidth) handle.setAttribute("aria-valuenow", String(panel.offsetWidth));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(panel);
    const cancel = () => {
      const start = drag.current;
      if (!start) return;
      drag.current = undefined;
      style.setProperty(variable, start.original);
      delete handle.dataset.drag;
      if (handle.hasPointerCapture(start.id)) handle.releasePointerCapture(start.id);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    handle.addEventListener("lostpointercapture", cancel);
    handle.addEventListener("pointercancel", cancel);
    return () => {
      cancel();
      observer?.disconnect();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      handle.removeEventListener("lostpointercapture", cancel);
      handle.removeEventListener("pointercancel", cancel);
    };
  }, [variable, preference, min, left]);
  const clamp = (n: number) => Math.round(Math.max(min, Math.min(n, max, window.innerWidth - 36)));
  return <Box ref={grip} role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={"调整" + label + "宽度"} aria-valuemin={min} aria-valuemax={max}
    title="拖动调整宽度，拖向外侧收起，双击还原"
    onDoubleClick={reset}
    onKeyDown={event => {
      const delta = event.key === "ArrowRight" ? sign : event.key === "ArrowLeft" ? -sign : 0;
      if (!delta && event.key !== "Enter" && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      if (event.key === "Enter") close();
      else commit(clamp(delta ? event.currentTarget.parentElement!.offsetWidth + delta * 16 : event.key === "Home" ? min : max));
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, width: handle.parentElement!.offsetWidth,
        original: document.documentElement.style.getPropertyValue(variable) };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      const delta = sign * (event.clientX - start.x);
      const handle = event.currentTarget;
      if (!handle.dataset.drag && Math.abs(delta) < 3) return;
      const desired = start.width + delta;
      handle.dataset.drag = desired < min / 2 ? "close" : "resize";
      document.documentElement.style.setProperty(variable, clamp(desired) + "px");
    }}
    onPointerUp={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      drag.current = undefined;
      const handle = event.currentTarget;
      const mode = handle.dataset.drag;
      delete handle.dataset.drag;
      if (!mode) return;
      if (mode === "close") {
        document.documentElement.style.setProperty(variable, start.original);
        close();
      } else commit(handle.parentElement!.offsetWidth);
    }}
    sx={{ position: "absolute", display: from ? { xs: "none", [from]: "block" } : "block",
      top: 0, bottom: 0, [left ? "right" : "left"]: 0, width: 8, cursor: "col-resize",
      userSelect: "none", touchAction: "none", zIndex: 5, outlineOffset: -2,
      "&::before": { content: '""', position: "absolute", insetBlock: 0, [left ? "right" : "left"]: 0, width: 2 },
      "&:hover::before, &:focus-visible::before, &[data-drag]::before": { bgcolor: "primary.main" },
      '&[data-drag="close"]::after': { content: '"松开收起"', position: "absolute", top: "50%", [left ? "right" : "left"]: 5,
        transform: "translateY(-50%)", writingMode: "vertical-rl", whiteSpace: "nowrap", borderRadius: 2,
        py: 1.25, px: 0.5, fontSize: 12, letterSpacing: 2, color: "primary.contrastText", bgcolor: "primary.main" },
    }} />;
}
