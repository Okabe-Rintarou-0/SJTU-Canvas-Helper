import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import { Button } from "@mui/material";
import { useState, type RefObject } from "react";
import type { PdfExcerpt } from "../lib/agent_references";
import { selectionAnchor, textSelection, useSelectionAction } from "./text_selection_action";

function textPage(node: Node, container: HTMLElement) {
  const element = node instanceof Element ? node : node.parentElement;
  const page = element?.closest(".react-pdf__Page__textContent")?.closest<HTMLElement>("[data-page-number]");
  if (page && container.contains(page)) return Number(page.dataset.pageNumber);
}

type AnchoredExcerpt = { excerpt: PdfExcerpt; left: number; top: number };

function selectedExcerpt(container: HTMLElement): AnchoredExcerpt | undefined {
  const selection = textSelection(container);
  if (!selection) return;
  const { range, text } = selection;
  const startPage = textPage(range.startContainer, container);
  const endPage = textPage(range.endContainer, container);
  if (!startPage || !endPage) return;
  const anchor = selectionAnchor(container, range, 56);
  if (anchor) return { excerpt: { text, startPage, endPage }, ...anchor };
}

export default function PdfSelectionAction({ containerRef, ask }: {
  containerRef: RefObject<HTMLDivElement>;
  ask: (excerpt: PdfExcerpt) => Promise<boolean>;
}) {
  const [selected, setSelected] = useSelectionAction(containerRef, selectedExcerpt);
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
