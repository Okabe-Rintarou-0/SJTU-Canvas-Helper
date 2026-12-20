import { useEffect, useState, type RefObject } from "react";

export function textSelection(container: HTMLElement) {
  const selection = container.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
  const text = selection.toString().trim();
  if (!text) return;
  return { range, text };
}

export function selectionAnchor(container: HTMLElement, range: Range, halfButtonWidth: number) {
  const viewport = container.getBoundingClientRect();
  const rect = Array.from(range.getClientRects()).reverse().find(({ width, height, bottom, top, right, left }) =>
    width > 0 && height > 0 && bottom > viewport.top && top < viewport.bottom && right > viewport.left && left < viewport.right);
  if (!rect || viewport.width < 2 * halfButtonWidth || viewport.height < 40) return;
  const left = Math.min(viewport.width - halfButtonWidth, Math.max(halfButtonWidth, (rect.left + rect.right) / 2 - viewport.left));
  const below = rect.bottom - viewport.top + 6;
  const top = below + 32 <= viewport.height ? below : Math.max(0, rect.top - viewport.top - 38);
  return { left: container.scrollLeft + left, top: container.scrollTop + top };
}

export function useSelectionAction<T>(containerRef: RefObject<HTMLDivElement>, read: (container: HTMLElement) => T | undefined) {
  const [selected, setSelected] = useState<T>();
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const doc = container.ownerDocument;
    let frame: number | undefined;
    const update = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setSelected(read(container));
      });
    };
    update();
    doc.addEventListener("selectionchange", update);
    doc.addEventListener("scroll", update, { passive: true, capture: true });
    window.addEventListener("resize", update);
    return () => {
      doc.removeEventListener("selectionchange", update);
      doc.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [containerRef, read]);
  return [selected, setSelected] as const;
}
