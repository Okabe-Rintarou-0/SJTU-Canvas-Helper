import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import { Button } from "@mui/material";
import { useCallback, useState, type RefObject } from "react";
import type { PdfExcerpt } from "../lib/agent_references";
import { selectionAnchor, textSelection, useSelectionAction } from "./text_selection_action";

function textPage(node: Node, container: HTMLElement, slides: boolean) {
  const element = node instanceof Element ? node : node.parentElement;
  if (slides) return Number(element?.closest("[data-slide]")?.getAttribute("data-slide"));
  const page = element?.closest(".react-pdf__Page__textContent")?.closest<HTMLElement>("[data-page-number]");
  if (page && container.contains(page)) return Number(page.dataset.pageNumber);
}

type AnchoredExcerpt = { excerpt: PdfExcerpt; left: number; top: number };

function selectedExcerpt(container: HTMLElement, format?: string): AnchoredExcerpt | undefined {
  const selection = textSelection(container);
  if (!selection) return;
  const { range, text } = selection;
  const excerpt: PdfExcerpt = { text };
  if (format) excerpt.format = format;
  if (!format || format === "pptx") {
    const startPage = textPage(range.startContainer, container, !!format);
    const endPage = textPage(range.endContainer, container, !!format);
    if (!startPage || !endPage) return;
    Object.assign(excerpt, { startPage, endPage });
  } else {
    const table = container.querySelector("table[aria-label]");
    if (table?.contains(range.startContainer)) excerpt.sheet = table.getAttribute("aria-label") || undefined;
  }
  const anchor = selectionAnchor(container, range, 56);
  if (anchor) return { excerpt, ...anchor };
}

export default function DocumentSelectionAction({ containerRef, ask, format }: {
  format?: string;
  containerRef: RefObject<HTMLDivElement>;
  ask: (excerpt: PdfExcerpt) => Promise<boolean>;
}) {
  const read = useCallback((node: HTMLElement) => selectedExcerpt(node, format), [format]);
  const [selected, setSelected] = useSelectionAction(containerRef, read, true);
  const [adding, setAdding] = useState(false);

  if (!selected) return null;
  return <Button size="small" variant="contained" startIcon={<ChatBubbleOutlineRoundedIcon />}
    disabled={adding} onPointerDown={(event) => event.preventDefault()}
    onClick={async () => {
      setAdding(true);
      try {
        if (!await ask(selected.excerpt)) return;
        const container = containerRef.current;
        const selection = container?.ownerDocument.getSelection();
        if (selection?.anchorNode && container?.contains(selection.anchorNode)
          && selection.toString().trim() === selected.excerpt.text) selection.removeAllRanges();
        setSelected(undefined);
      } finally {
        setAdding(false);
      }
    }}
    style={{ top: selected.top, left: selected.left }}
    sx={{ position: "absolute", zIndex: 3, transform: "translateX(-50%)", m: "0 !important",
      whiteSpace: "nowrap", userSelect: "none", boxShadow: 2 }}>
    问 Agents
  </Button>;
}
