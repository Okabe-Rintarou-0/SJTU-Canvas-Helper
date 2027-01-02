import { useMemo, useState } from "react";
import { Box, MenuItem, Typography } from "@mui/material";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import { canvasAgentSession as session, type AgentConversation } from "./canvas_agent_session";
import { useAppMessage } from "./message";

const noticeKey = "agent-archive";

export function useArchiveAction() {
  const [message] = useAppMessage();
  return async ({ id, archived }: AgentConversation) => {
    const epoch = session.historyEpoch;
    if (!await session.setArchived(id, !archived)) return;
    if (archived) {
      message.destroy(noticeKey);
      return;
    }
    message.open({
      key: noticeKey, type: "success", duration: 6, content: "会话已归档",
      action: { label: "撤销", onClick: () => {
        if (epoch === session.historyEpoch) void session.setArchived(id, false);
      } },
    });
  };
}

type Scope = "active" | "archived" | "both";

export function useConversationScope(conversations: AgentConversation[], searching = false) {
  const [selection, setScope] = useState<Scope>();
  // The default search includes archived results. An explicit filter takes precedence.
  const scope = selection ?? (searching ? "both" : "active");
  const archivedCount = conversations.filter(chat => chat.archived).length;
  const scopedHistory = useMemo(() => scope === "both" ? conversations
    : conversations.filter(chat => !!chat.archived === (scope === "archived")), [conversations, scope]);
  const scopeItems = (["active", "archived"] as const).map(kind => {
    const archived = kind === "archived";
    const checked = scope === "both" || scope === kind;
    return <MenuItem key={kind} role="menuitemcheckbox" aria-checked={checked} disabled={scope === kind}
      sx={{ "&.Mui-disabled": { opacity: 1 } }}
      onClick={() => setScope(checked ? (archived ? "active" : "archived") : "both")}>
      <Box sx={{ width: 15, display: "flex" }}>{checked && <CheckRoundedIcon color="primary" sx={{ fontSize: 15 }} />}</Box>
      <Box component="span" sx={{ flex: 1 }}>{archived ? "已归档" : "活跃会话"}</Box>
      <Typography variant="caption" color="text.secondary">{archived ? archivedCount : conversations.length - archivedCount}</Typography>
    </MenuItem>;
  });
  return { scope, setScope, scopeItems, scopedHistory, archivedCount };
}

export const conversationFilterSlots = {
  paper: { sx: { width: 158, borderRadius: "10px", border: 1, borderColor: "divider", boxShadow: 3 } },
  list: { dense: true, "aria-label": "会话筛选", sx: { p: 0.5, "& .MuiMenuItem-root": {
    minHeight: 29, px: 1, py: 0.25, borderRadius: "6px", gap: 0.75, fontSize: 13,
  } } },
};
