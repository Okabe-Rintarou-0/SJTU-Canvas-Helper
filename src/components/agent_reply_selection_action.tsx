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
  const anchor = selectionAnchor(container, range, 42);
  if (!anchor) return;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(reply);
  prefix.setEnd(range.startContainer, range.startOffset);
  const before = prefix.toString();
  const messageId = reply.getAttribute("data-agent-reply");
  if (!messageId) return;
  const section = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)
    ?.closest("p,li,pre,td,h1,h2,h3,h4,blockquote");
  const blocks = reply.querySelectorAll("p,li,pre,td,h1,h2,h3,h4,blockquote");
  const index = section ? Array.from(blocks).indexOf(section) + 1 : 0;
  const context = before.trim().replace(/\s+/g, " ").slice(-28);
  const position = { messageId, paragraph: index, preceding: context, offset: before.length, quoteStart: text.slice(0, 48) };
  return { text, position, ...anchor };
}

export default function AgentReplySelectionAction({ containerRef, onQuote }: {
  containerRef: RefObject<HTMLDivElement>;
  onQuote: (text: string, source: NonNullable<ReturnType<typeof selectedReply>>["position"]) => void;
}) {
  const [selection, setSelection] = useSelectionAction(containerRef, selectedReply, true);

  if (!selection) return null;
  return <Button size="small" variant="contained" startIcon={<ChatBubbleOutlineRoundedIcon />}
    onPointerDown={(event) => event.preventDefault()}
    onClick={() => {
      const container = containerRef.current;
      if (!container || selectedReply(container)?.text !== selection.text) return;
      container.ownerDocument.getSelection()?.removeAllRanges();
      setSelection(undefined);
      onQuote(selection.text, selection.position);
    }}
    style={{ top: selection.top, left: selection.left }}
    sx={{ position: "absolute", zIndex: 3, transform: "translateX(-50%)", whiteSpace: "nowrap", userSelect: "none", boxShadow: 2 }}>
    引用
  </Button>;
}
