import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import { Button } from "@mui/material";
import type { RefObject } from "react";
import { selectionAnchor, textSelection, useSelectionAction } from "./text_selection_action";

function replyElement(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest("[data-agent-reply]");
}

function selectedReply(container: HTMLElement) {
  const selection = textSelection(container);
  if (!selection) return;
  const { range, text } = selection;
  const reply = replyElement(range.startContainer);
  if (!reply || !container.contains(reply) || reply !== replyElement(range.endContainer)) return;
  const anchor = selectionAnchor(container, range, 64);
  if (anchor) return { text, ...anchor };
}

export default function AgentReplySelectionAction({ containerRef, onQuote }: {
  containerRef: RefObject<HTMLDivElement>;
  onQuote: (text: string) => void;
}) {
  const [selection, setSelection] = useSelectionAction(containerRef, selectedReply);

  if (!selection) return null;
  return <Button size="small" variant="contained" startIcon={<ChatBubbleOutlineRoundedIcon />}
    onPointerDown={(event) => event.preventDefault()}
    onClick={() => {
      const container = containerRef.current;
      if (!container || selectedReply(container)?.text !== selection.text) return;
      container.ownerDocument.getSelection()?.removeAllRanges();
      setSelection(undefined);
      onQuote(selection.text);
    }}
    style={{ top: selection.top, left: selection.left }}
    sx={{ position: "absolute", zIndex: 3, transform: "translateX(-50%)", whiteSpace: "nowrap", userSelect: "none", boxShadow: 2 }}>
    引用并评注
  </Button>;
}
