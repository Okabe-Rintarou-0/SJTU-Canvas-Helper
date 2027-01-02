import { Box, Popper } from "@mui/material";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { CanvasAgentChatMessage } from "../lib/model";
import { hasModifier, shortcuts } from "../lib/shortcuts";
import { hintStyle } from "./workspace_hints";

type Props = {
  prompts: CanvasAgentChatMessage[];
  body: RefObject<HTMLDivElement>;
  follow: { current: boolean };
};

function promptLabel(message: CanvasAgentChatMessage) {
  return message.content.replace(/(@@?)「([^」]+)」/g, "$1$2").replace(/\s+/g, " ").trim()
    || message.references?.[0]?.label || message.linkedFileNames?.[0] || (message.imageCount ? "图片" : "提问");
}

// Measure the visible round against the actual transcript, including images
// and diagrams whose height can change after the response has finished.
function locate(log: HTMLElement) {
  const turns = log.getElementsByClassName("agent-turn");
  const top = log.getBoundingClientRect().top;
  let index = 0, end = turns.length;
  while (index + 1 < end) {
    const mid = Math.floor((index + end) / 2);
    if (turns[mid].getBoundingClientRect().top <= top + 32) index = mid;
    else end = mid;
  }
  if (turns.length && log.scrollTop > 0 && log.scrollHeight - log.clientHeight - log.scrollTop < 1) index = turns.length - 1;
  return { turns, index, top };
}

export function AgentTurns({ prompts, body, follow }: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [preview, setPreview] = useState<{ index: number; anchor: HTMLElement }>();
  const lastJump = useRef<{ index: number; top: number }>();

  const jump = useCallback((target: number, step = false) => {
    const log = body.current;
    if (!log) return;
    const { turns, top, index } = locate(log);
    const from = lastJump.current?.top === log.scrollTop ? lastJump.current.index : index;
    const next = step ? from + target : target;
    const element = turns[next];
    if (!element) return;
    follow.current = false;
    log.scrollTop += element.getBoundingClientRect().top - top - 16;
    lastJump.current = { index: next, top: log.scrollTop };
    setCurrent(next);
    setPreview(undefined);
  }, [body, follow]);

  useLayoutEffect(() => {
    const log = body.current;
    if (!log) return;
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!log.clientHeight || (lastJump.current?.top === log.scrollTop && lastJump.current.index < prompts.length)) return;
        lastJump.current = undefined;
        setCurrent(locate(log).index);
      });
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refresh);
    observer?.observe(log);
    if (log.firstElementChild) observer?.observe(log.firstElementChild);
    log.addEventListener("scroll", refresh);
    refresh();
    return () => {
      log.removeEventListener("scroll", refresh);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [body, prompts.length]);

  // Never move the targets out from under the pointer while browsing a long thread.
  useLayoutEffect(() => {
    const list = rail.current;
    if (!list) return;
    const reveal = () => {
      if (list.matches(":hover")) return;
      const mark = list.children[current] as HTMLElement | undefined;
      if (!mark) return;
      if (mark.offsetTop < list.scrollTop) list.scrollTop = mark.offsetTop;
      else if (mark.offsetTop + mark.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = mark.offsetTop + mark.offsetHeight - list.clientHeight;
    };
    reveal();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reveal);
    observer?.observe(list);
    list.addEventListener("mouseleave", reveal);
    return () => {
      list.removeEventListener("mouseleave", reveal);
      observer?.disconnect();
    };
  }, [current, prompts.length]);

  useEffect(() => {
    const panel = body.current?.parentElement;
    if (!panel) return;
    function keys(event: KeyboardEvent) {
      if (!event.altKey || !hasModifier(event) || event.shiftKey || event.defaultPrevented || event.isComposing ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      event.stopPropagation();
      jump(event.key === "ArrowUp" ? -1 : 1, true);
    }
    panel.addEventListener("keydown", keys, true);
    return () => panel.removeEventListener("keydown", keys, true);
  }, [body, jump]);

  const hovered = preview && prompts[preview.index];
  return <Box component="nav" aria-label="会话时间轴" aria-description={shortcuts.turns} aria-keyshortcuts={shortcuts.turnAria}
    sx={{ position: "absolute", gridRow: "3 / 4", left: 0,
      top: 8, bottom: 8, minHeight: 0, overflow: "hidden", width: 28, display: "flex", flexDirection: "column", justifyContent: "center",
      pointerEvents: "none" }}>
    <Box ref={rail} onMouseLeave={() => setPreview(undefined)} onScroll={event => {
      // The wheel can move a new mark under a stationary pointer.
      const anchor = event.currentTarget.querySelector<HTMLButtonElement>("button:hover");
      if (anchor) setPreview({ index: Number(anchor.value), anchor });
    }}
      sx={{ position: "relative", display: "flex", flexDirection: "column", minHeight: 0, overflowY: "auto", scrollbarWidth: "none",
        pointerEvents: "auto", overscrollBehavior: "contain", "&::-webkit-scrollbar": { display: "none" },
        "& button": { flex: "0 1 22px", minHeight: 14, display: "grid", placeItems: "center", cursor: "pointer",
          background: "none", p: 0, border: 0, borderRadius: 1, color: "text.disabled" },
        "& button::before": { content: '""', width: 9, height: 2, borderRadius: 1, bgcolor: "currentColor" },
        "& button:hover, & button:focus-visible": { color: "text.primary" },
        "& button[aria-current]": { color: "primary.main" },
        "& button:is(:hover, :focus-visible, [aria-current])::before": { width: 17 } }}>
      {prompts.map((prompt, index) => <button key={prompt.id} type="button" value={index} title=""
        aria-label={"第 " + (index + 1) + " 轮提问"} aria-description={prompt.content.slice(0, 250) || promptLabel(prompt)} aria-current={index === current ? "step" : undefined}
        tabIndex={index === current ? 0 : -1}
        onMouseEnter={event => setPreview({ index, anchor: event.currentTarget })}
        onFocus={event => setPreview({ index, anchor: event.currentTarget })}
        onBlur={() => setPreview(undefined)}
        onKeyDown={event => {
          if (event.key === "Escape") setPreview(undefined);
          const next = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          (rail.current?.children[next] as HTMLElement | undefined)?.focus();
        }}
        onClick={() => jump(index)} />)}
    </Box>
    {preview && hovered && <Popper open role="tooltip" anchorEl={preview.anchor} placement="right"
      sx={{ zIndex: theme => theme.zIndex.tooltip, pointerEvents: "none" }}>
      <Box sx={theme => ({ ...hintStyle(theme.palette.mode === "dark"), maxWidth: "min(320px, 65vw)",
        display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 5, overflow: "hidden" })}>
        <Box component="span" sx={{ opacity: 0.7, mr: 1 }}>{preview.index + 1}</Box>{promptLabel(hovered)}
      </Box>
    </Popper>}
  </Box>;
}
