import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useAccountTransitioning } from "./account_transition";
import type { AgentReference } from "./agent_references";
import type { FileSummaryReference } from "./agent_summaries";
import { canvasAgentSession } from "./canvas_agent_session";
import type { VideoSummaryCache } from "./video_summary_cache";
import type { VideoSummaryRequest } from "./video_summary_task";

function positionReferenceDragPreview(element: HTMLDivElement, { x, y }: { x: number; y: number }) {
  const horizontal = x + element.offsetWidth + 12 > window.innerWidth && x > window.innerWidth / 2
    ? "calc(-100% - 12px)" : "12px";
  const vertical = y + element.offsetHeight + 12 > window.innerHeight ? "calc(-100% - 12px)" : "12px";
  element.style.transform = `translate3d(${x}px, ${y}px, 0) translate(${horizontal}, ${vertical})`;
}

export function useCanvasAgentDock(active = true) {
  const [open, setOpen] = useState(false);
  const [drag, setDrag] = useState<{ reference: AgentReference; target?: string }>();
  const cancelDrag = useRef<() => void>();
  const dragOrigin = useRef<HTMLElement>();
  const dragPosition = useRef<{ x: number; y: number }>();
  const dragPreview = useRef<HTMLDivElement | null>(null);
  const setReferenceDragPreview = useCallback((element: HTMLDivElement | null) => {
    dragPreview.current = element;
    if (element && dragPosition.current) positionReferenceDragPreview(element, dragPosition.current);
  }, []);
  const changingAccount = useAccountTransitioning();
  const available = active && !changingAccount;
  useEffect(() => { if (changingAccount) setOpen(false); }, [changingAccount]);
  useEffect(() => {
    if (!available) cancelDrag.current?.();
    return () => cancelDrag.current?.();
  }, [available]);
  const hide = useCallback(() => setOpen(false), []);

  function beginReferenceDrag(event: ReactPointerEvent<HTMLElement>, reference: AgentReference) {
    if (!available || !event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
    cancelDrag.current?.();
    dragOrigin.current = undefined;
    const { pointerId, clientX: x, clientY: y, currentTarget: origin } = event;
    let dragging = false;
    const targetAt = ({ clientX, clientY }: PointerEvent) =>
      document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-agent-drop-target]")?.dataset.agentDropTarget;
    const close = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", close);
      if (origin.hasPointerCapture?.(pointerId)) origin.releasePointerCapture(pointerId);
      cancelDrag.current = undefined;
      dragPosition.current = undefined;
      if (dragging) setDrag(undefined);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(next.clientX - x, next.clientY - y) < 6) return;
        dragging = true;
        dragOrigin.current = origin;
        origin.setPointerCapture?.(pointerId);
        void canvasAgentSession.loadHistory();
      }
      next.preventDefault();
      const position = { x: next.clientX, y: next.clientY };
      dragPosition.current = position;
      if (dragPreview.current) positionReferenceDragPreview(dragPreview.current, position);
      const target = targetAt(next);
      setDrag((previous) => previous?.target === target && previous?.reference === reference ? previous : { reference, target });
    };
    const drop = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const target = dragging ? targetAt(next) : undefined;
      close();
      if (!target) return;
      const { historyLoading, managingData } = canvasAgentSession.getSnapshot();
      if (historyLoading || managingData) return;
      const selection = { sidebar: true, reference, preservePending: true };
      if (target === "draft") canvasAgentSession.newConversation(undefined, selection);
      else void canvasAgentSession.selectConversation(target, selection);
      setOpen(true);
    };
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) close(); };
    const escape = (next: KeyboardEvent) => {
      if (next.key !== "Escape" || !dragging) return;
      next.preventDefault();
      close();
    };
    cancelDrag.current = close;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", close);
  }

  return {
    active: available,
    open: available && open,
    referenceDrag: available ? drag : undefined,
    setReferenceDragPreview,
    beginReferenceDrag,
    referenceDragProps(reference?: AgentReference) {
      if (!available || !reference) return {};
      const dragging = drag?.reference.id === reference.id;
      const style: CSSProperties = { cursor: dragging ? "grabbing" : "grab", userSelect: "none", opacity: dragging ? 0.55 : undefined };
      return { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => beginReferenceDrag(event, reference),
        style, title: "拖动到 Agents 以添加引用" };
    },
    // Pointer capture can dispatch a click to the source even after a drop.
    isReferenceDragClick: (element: HTMLElement) => dragOrigin.current === element,
    show(reference?: AgentReference) {
      if (!available) return;
      canvasAgentSession.openSidebar(reference);
      setOpen(true);
    },
    showFileSummary(file: FileSummaryReference) {
      if (!available) return;
      setOpen(true);
      void canvasAgentSession.openFileSummary(file, { sidebar: true });
    },
    showVideoSummary(request: VideoSummaryRequest, account: string) {
      if (!available) return;
      setOpen(true);
      void canvasAgentSession.startVideoSummary(request, account, { sidebar: true });
    },
    restoreVideoSummary(entry: VideoSummaryCache, account: string) {
      if (!available) return;
      setOpen(true);
      void canvasAgentSession.openVideoSummary(entry, account, { sidebar: true });
    },
    selectConversation(id: string) {
      if (!available) return;
      setOpen(true);
      void canvasAgentSession.selectConversation(id, { sidebar: true });
    },
    hide,
  };
}
