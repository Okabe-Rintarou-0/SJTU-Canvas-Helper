import { Box, IconButton, Tooltip } from "@mui/material";
import { Archive, ArchiveRestore, Pin, PinOff } from "lucide-react";
import type { ReactNode } from "react";
import { canvasAgentSession, type AgentConversation } from "../lib/canvas_agent_session";
import { useArchiveAction } from "../lib/use_agent_archive";

// Use sibling buttons so Enter on the archive action never selects the conversation.
export function ConversationRow({ chat, title, disabled, children }: {
  chat: AgentConversation; title: string; disabled: boolean; children: ReactNode;
}) {
  const pin = chat.pinned ? "取消置顶" : "置顶会话";
  const toggle = useArchiveAction();
  const label = chat.archived ? "恢复会话" : "归档会话";
  return <Box component="li" sx={{
    position: "relative", display: "flex", alignItems: "center", mb: 0.25,
    "& > .MuiListItemButton-root": { minWidth: 0 },
    ...(!disabled && {
      "&:hover > .MuiListItemButton-root, &:focus-within > .MuiListItemButton-root": { pr: chat.archived ? 4 : 8 },
      "&:hover .archive-action, &:focus-within .archive-action": { opacity: 1, pointerEvents: "auto" },
      "@media (hover: none)": {
        "& > .MuiListItemButton-root": { pr: chat.archived ? 4 : 8 },
        "& .archive-action": { opacity: 1, pointerEvents: "auto" },
      },
    }),
  }}>
    {children}
    {!disabled && !chat.archived && <Tooltip title={pin}>
      <IconButton size="small" className="archive-action" aria-label={pin + " · " + title}
        onClick={() => void canvasAgentSession.setPinned(chat.id, !chat.pinned)}
        sx={{ position: "absolute", right: 33, opacity: 0, pointerEvents: "none", p: .75 }}>
        {chat.pinned ? <PinOff size={15} /> : <Pin size={15} />}
      </IconButton>
    </Tooltip>}
    {!disabled && <Tooltip title={label}>
      <IconButton size="small" className="archive-action" aria-label={label + " · " + title}
        onClick={() => void toggle(chat)}
        sx={{ position: "absolute", right: 3, opacity: 0, pointerEvents: "none", p: 0.75 }}>
        {chat.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
      </IconButton>
    </Tooltip>}
  </Box>;
}
