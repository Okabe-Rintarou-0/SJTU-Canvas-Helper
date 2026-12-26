import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { appMessage } from "./message";
import { BASE_URL } from "./constants";
import { SplitDock } from "./split_context";
import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useAccountTransitioning } from "./account_transition";
import { useReferenceLocation } from "./agent_reference_location";
import type { AgentReference, PdfExcerptReference } from "./agent_references";
import { canvasAgentSession, type VideoSummaryChoices, type VideoSummaryDraftOptions } from "./canvas_agent_session";
import type { VideoSummaryCache } from "./video_summary_cache";

function exportPayload(reference: AgentReference, canvas = BASE_URL) {
  if (reference.kind === "file") return { kind: "file", id: reference.fileId, name: reference.label,
    course: reference.courseId, module: !!reference.moduleItem };
  if (reference.kind === "assignment") return { kind: "text",
    text: canvas + "/courses/" + reference.courseId + "/assignments/" + reference.assignmentId };
  if (reference.kind === "video" || reference.kind === "videoLesson") {
    // Media URLs contain short-lived playback credentials. Share the authenticated course entry.
    const id = reference.scope.source === "canvas" ? reference.scope.id :
      reference.kind === "video" ? reference.canvasCourseId : undefined;
    const url = id ? BASE_URL + "/courses/" + id + "/external_tools/8329" :
      "https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/";
    return { kind: "text", text: reference.label + " " + url };
  }
}

function positionReferenceDragPreview(element: HTMLDivElement, { x, y }: { x: number; y: number }) {
  const horizontal = x + element.offsetWidth + 12 > window.innerWidth && x > window.innerWidth / 2
    ? "calc(-100% - 12px)" : "12px";
  const vertical = y + element.offsetHeight + 12 > window.innerHeight ? "calc(-100% - 12px)" : "12px";
  element.style.transform = `translate3d(${x}px, ${y}px, 0) translate(${horizontal}, ${vertical})`;
}

export function useCanvasAgentDock(active = true) {
  const inAgent = !!useContext(SplitDock)?.inAgent;
  const [open, setOpen] = useState(false);
  const [showList, setShowList] = useState(false);
  const [summaryChoices, setSummaryChoices] = useState<VideoSummaryChoices>();
  const [composerFocus, setComposerFocus] = useState(0);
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
  const { agentConversationId, locationKey } = useReferenceLocation();
  useEffect(() => {
    if (!available || !agentConversationId) return;
    let cancelled = false;
    void (async () => {
      await canvasAgentSession.loadHistory();
      if (cancelled || !canvasAgentSession.getSnapshot().conversations.some(({ id }) => id === agentConversationId)) return;
      setSummaryChoices(undefined);
      setShowList(false);
      setOpen(true);
      await canvasAgentSession.selectConversation(agentConversationId, { sidebar: true, preservePending: true });
    })();
    return () => { cancelled = true; };
  }, [available, locationKey, agentConversationId]);
  useEffect(() => {
    if (!changingAccount) return;
    setOpen(false);
    setShowList(false);
    setSummaryChoices(undefined);
    setComposerFocus(0);
  }, [changingAccount]);
  useEffect(() => {
    if (!available) cancelDrag.current?.();
    return () => cancelDrag.current?.();
  }, [available]);
  const hide = useCallback(() => {
    setOpen(false);
    setSummaryChoices(undefined);
    setComposerFocus(0);
  }, []);

  function beginReferenceDrag(event: ReactPointerEvent<HTMLElement>, reference: AgentReference, canvas?: string) {
    if (!available || !event.isPrimary || event.button !== 0 || event.pointerType === "touch" || event.pointerType === "pen") return;
    cancelDrag.current?.();
    dragOrigin.current = undefined;
    const { pointerId, clientX: x, clientY: y, currentTarget: origin } = event;
    const windows = navigator.userAgent.includes("Windows") && isTauri();
    const payload = windows ? exportPayload(reference, canvas) : undefined;
    if (windows) origin.setPointerCapture?.(pointerId);
    let dragging = false;
    const targetAt = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-agent-drop-target]")?.dataset.agentDropTarget;
    const detach = () => {
      origin.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", close);
      if (origin.hasPointerCapture?.(pointerId)) origin.releasePointerCapture(pointerId);
    };
    const close = () => {
      detach();
      cancelDrag.current = undefined;
      dragPosition.current = undefined;
      if (dragging) setDrag(undefined);
    };
    const position = (x: number, y: number) => {
      dragPosition.current = { x, y };
      if (dragPreview.current) positionReferenceDragPreview(dragPreview.current, { x, y });
      const target = targetAt(x, y);
      setDrag((previous) => previous?.target === target && previous?.reference === reference ? previous : { reference, target });
    };
    const finish = (target?: string) => {
      if (cancelDrag.current !== close) return;
      close();
      if (!target) return;
      const { historyLoading, managingData } = canvasAgentSession.getSnapshot();
      if (historyLoading || managingData) return;
      const selection = { sidebar: true, reference, preservePending: true };
      if (target === "visible" && inAgent) canvasAgentSession.addDraftReference(reference);
      else if (target === "draft") canvasAgentSession.newConversation(undefined, selection);
      else void canvasAgentSession.selectConversation(target, selection);
      setSummaryChoices(undefined);
      setShowList(false);
      setOpen(true);
    };
    type Point = [number, number] | null;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(next.clientX - x, next.clientY - y) < 6) return;
        dragging = true;
        dragOrigin.current = origin;
        if (!windows) origin.setPointerCapture?.(pointerId);
        void canvasAgentSession.loadHistory();
      }
      next.preventDefault();
      position(next.clientX, next.clientY);
      if (!payload) return;

      // One OLE session now owns capture until release or Esc, including trips
      // outside the webview. Only the originating page can resolve its reference.
      detach();
      const moves = new Channel<Point>();
      moves.onmessage = point => {
        if (cancelDrag.current !== close) return;
        if (point) position(point[0] * innerWidth, point[1] * innerHeight);
        else position(-1000, -1000);
      };
      void invoke<Point>("start_canvas_drag", { payload, moves }).then(point => {
        if (cancelDrag.current !== close) return;
        finish(point ? targetAt(point[0] * innerWidth, point[1] * innerHeight) : undefined);
      }).catch(error => {
        if (cancelDrag.current !== close) return;
        close();
        appMessage().error("拖出失败 · " + String(error));
      });
    };
    const drop = (next: PointerEvent) => {
      if (next.pointerId === pointerId) finish(dragging ? targetAt(next.clientX, next.clientY) : undefined);
    };
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) close(); };
    const handleKey = (next: KeyboardEvent) => {
      if (next.key !== "Escape" || !dragging) return;
      next.preventDefault();
      close();
    };
    origin.addEventListener("lostpointercapture", cancel);
    cancelDrag.current = close;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", close);
  }

  return {
    active: available,
    open: available && open,
    showList,
    summaryChoices,
    composerFocus,
    showConversationList: () => setShowList(true),
    referenceDrag: available ? drag : undefined,
    setReferenceDragPreview,
    beginReferenceDrag,
    referenceDragProps(reference?: AgentReference, canvas?: string) {
      if (!available || !reference) return {};
      const dragging = drag?.reference.id === reference.id;
      const style: CSSProperties = { cursor: dragging ? "grabbing" : "grab", userSelect: "none", opacity: dragging ? 0.55 : undefined };
      return { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => beginReferenceDrag(event, reference, canvas),
        style, title: navigator.userAgent.includes("Windows") ? (reference.kind === "file" ? "拖到 Agents 引用，或拖到文件夹保存" : "拖到 Agents 引用，或拖出窗口分享链接") : "拖动到 Agents 以添加引用" };
    },
    // Pointer capture can dispatch a click to the source even after a drop.
    isReferenceDragClick: (element: HTMLElement) => dragOrigin.current === element,
    show(reference?: AgentReference) {
      if (!available) return;
      if (reference) setSummaryChoices(undefined);
      if (reference && inAgent) {
        canvasAgentSession.addDraftReference(reference);
        setShowList(false);
        setOpen(true);
        return;
      }
      if (reference && !open) {
        void canvasAgentSession.openReferenceDraft(reference, true).then((opened) => {
          if (!opened) return;
          setShowList(false);
          setOpen(true);
          setComposerFocus((value) => value + 1);
        });
        return;
      }
      canvasAgentSession.openSidebar(reference);
      if (reference) setShowList(false);
      setOpen(true);
    },
    askAboutVideo(reference: Extract<AgentReference, { kind: "video" }>) {
      if (!available || canvasAgentSession.getSnapshot().managingData) return false;
      setSummaryChoices(undefined);
      void canvasAgentSession.openSidebarQuestion(reference, inAgent ? "visible" : "matchingCourse").then((destination) => {
        if (destination === "unavailable") return;
        setOpen(true);
        setShowList(destination === "list");
        if (destination === "composer") setComposerFocus((value) => value + 1);
      });
      return true;
    },
    async askAboutPdf(reference: PdfExcerptReference) {
      if (!available) return false;
      const destination = await canvasAgentSession.openSidebarQuestion(reference, inAgent ? "visible" : open && !showList ? "active" : "draft");
      if (destination === "unavailable") return false;
      setSummaryChoices(undefined);
      setShowList(destination === "list");
      setOpen(true);
      if (destination === "composer") setComposerFocus((value) => value + 1);
      return true;
    },
    showVideoSummaryForRecordings(references: AgentReference[], courseId: number | undefined, options: VideoSummaryDraftOptions) {
      if (!available || canvasAgentSession.getSnapshot().managingData) return;
      void canvasAgentSession.openVideoSummaryForRecordings(references, courseId, options).then((destination) => {
        if (!destination) return;
        const choices = typeof destination === "object" ? destination : undefined;
        setSummaryChoices(choices);
        setShowList(!!choices);
        setOpen(true);
        if (destination === "draft") setComposerFocus((value) => value + 1);
      });
    },
    restoreVideoSummary(entry: VideoSummaryCache, account: string) {
      if (!available) return;
      setSummaryChoices(undefined);
      setShowList(false);
      setOpen(true);
      void canvasAgentSession.openVideoSummary(entry, account, { sidebar: true });
    },
    selectConversation(id: string) {
      if (!available) return;
      setShowList(false);
      setOpen(true);
      void canvasAgentSession.selectConversation(id, { sidebar: true, preservePending: !!summaryChoices });
    },
    startConversation() {
      if (!available) return;
      if (summaryChoices) {
        if (!summaryChoices.openDraft()) return;
        setSummaryChoices(undefined);
        setComposerFocus((value) => value + 1);
      } else {
        canvasAgentSession.newConversation(undefined, { sidebar: true });
      }
      setShowList(false);
      setOpen(true);
    },
    hide,
  };
}
