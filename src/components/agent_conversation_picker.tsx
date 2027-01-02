import { useEffect, useId, useRef, useState } from "react";
import { Box, Button, CircularProgress, IconButton, List, ListItemButton, Popover, Stack, TextField, Typography } from "@mui/material";
import { ArrowLeft, ChevronRight, Search } from "lucide-react";
import { canQuoteConversationMessage, conversationReference, type ConversationReference } from "../lib/agent_references";
import { conversationSummaryKind, summaryTitleWithoutCourse } from "../lib/agent_summaries";
import type { AgentConversation } from "../lib/canvas_agent_session";
import type { AgentCourseOption } from "../lib/use_agent_courses";

export type Choice = { key: string; label: string; hint?: string; choose: () => void; next?: boolean };
export type PickerProps = { anchor: HTMLElement | null; initialQuery: string; courseId?: number | null; onClose: () => void; onBack: () => void };

export function ReferenceChoices({ anchor, title, breadcrumb, label, rows, query, change, back, close, loading, error, retry, footer, initialKey, selectRange }: {
  selectRange?: (from: number, to: number) => void;
  anchor: HTMLElement | null; title: string; breadcrumb?: string; label: string; rows: Choice[]; query: string;
  change: (query: string) => void; back: () => void; close: () => void; loading?: boolean;
  error?: string; retry?: () => void; footer?: string; initialKey?: string;
}) {
  const search = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState(initialKey);
  const index = Math.max(0, rows.findIndex(row => row.key === cursor));
  const [origin, setOrigin] = useState<number>();
  const start = Math.min(origin ?? index, index);
  const end = Math.max(origin ?? index, index);
  const confirm = () => {
    if (selectRange && start < end) selectRange(start, end);
    else rows[index]?.choose();
  };
  const listId = useId();
  const active = rows[index] ? listId + "-" + index : undefined;
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView?.({ block: "nearest" });
  }, [active, query]);
  return <Popover open anchorEl={anchor} onClose={close} disableRestoreFocus disableScrollLock transitionDuration={0}
    anchorOrigin={{ vertical: "top", horizontal: "left" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}
    slotProps={{ paper: { role: "dialog", "aria-label": title, sx: { width: Math.min(510, anchor?.clientWidth || 510),
      maxWidth: "calc(100vw - 32px)", p: 1, border: 1, borderColor: "divider", borderRadius: "12px", boxShadow: 5 } } }}>
    {breadcrumb && <Stack direction="row" alignItems="center" gap={0.75} sx={{ pb: .5 }}>
      <IconButton size="small" onClick={back} aria-label="返回上一级"><ArrowLeft size={16} /></IconButton>
      <Typography noWrap variant="body2" fontWeight={600}>{breadcrumb}</Typography>
    </Stack>}
    <TextField autoFocus fullWidth size="small" inputRef={search} placeholder={label} value={query}
      slotProps={{ input: { startAdornment: <Search size={16} style={{ marginRight: 8 }} />,
        endAdornment: loading ? <CircularProgress size={16} aria-label="正在查询引用" /> : undefined },
        htmlInput: { role: "combobox", "aria-label": label, "aria-expanded": true, "aria-controls": listId,
          "aria-activedescendant": active, "aria-autocomplete": "list" } }}
      onChange={event => { setOrigin(undefined); setCursor(undefined); change(event.target.value); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") { event.preventDefault(); confirm(); }
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!rows.length) return;
          const extend = event.shiftKey && !!selectRange;
          setOrigin(extend ? origin ?? index : undefined);
          const target = index + (event.key === "ArrowDown" ? 1 : -1);
          setCursor(rows[extend ? Math.min(rows.length - 1, Math.max(0, target)) : (target + rows.length) % rows.length].key);
        } else if (!query && event.key === "Backspace") { event.preventDefault(); if (!event.repeat) back(); }
      }} />
    {error && <Stack direction="row" alignItems="center" sx={{ pl: 1 }}>
      <Typography color="warning.main" variant="body2" flex={1}>{error}</Typography><Button size="small" onClick={retry}>重试</Button>
    </Stack>}
    <List role="listbox" aria-multiselectable={!!selectRange} id={listId} dense disablePadding sx={{ mt: .5, maxHeight: "min(300px, 34vh)", overflow: "auto" }}>
      {rows.map(({ key, label, hint, choose, next }, i) => (
        <ListItemButton component="li" key={key} id={listId + "-" + i} role="option" aria-label={label} aria-selected={i >= start && i <= end}
          tabIndex={-1} selected={i >= start && i <= end} onMouseDown={e => e.preventDefault()} onClick={e => {
            if (!e.shiftKey || !selectRange) return choose();
            setOrigin(origin ?? index); setCursor(key);
          }}
          sx={{ px: 1, py: .75, minWidth: 0, gap: 1, borderRadius: 1 }}>
          <Typography variant="body2" sx={{ flex: 1, overflowWrap: "anywhere" }}>{label}</Typography>
          {hint && <Typography variant="caption" color="text.secondary" sx={{ maxWidth: "45%" }}>{hint}</Typography>}
          {next && <ChevronRight size={15} />}
        </ListItemButton>
      ))}
      {!rows.length && !loading && !error && <Box sx={{ p: 1, typography: "body2", color: "text.secondary" }}>没有匹配的结果</Box>}
    </List>
    <Typography display="block" variant="caption" color="text.secondary" sx={{ px: 1, pt: .75 }}>
      {start < end ? <Button size="small" onClick={confirm}>引用选中的 {end - start + 1} 项 · Enter</Button>
        : selectRange && rows.length > 1 ? "Shift + ↑ ↓ 连选　Enter 引用　退格返回" : footer ?? "↑ ↓ 选择　Enter 确认　退格返回　Esc 退出"}
    </Typography>
  </Popover>;
}

export default function AgentConversationPicker({ initialQuery, conversations, currentId, courseId, courses, onSelect, onClose, onBack, anchor }: PickerProps & {
  conversations: AgentConversation[]; currentId?: string; courses: ReadonlyMap<string, AgentCourseOption>;
  onSelect: (reference: ConversationReference) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const needle = query.trim().toLowerCase();
  const rows = conversations.flatMap(conversation => {
    if (conversation.id === currentId || (!needle && conversation.archived)) return [];
    const last = [...conversation.messages].reverse().find(canQuoteConversationMessage);
    if (!last) return [];
    const course = courses.get(String(conversation.courseId))?.name;
    const label = summaryTitleWithoutCourse(conversation.title, conversationSummaryKind(conversation) ? course : undefined);
    if (!`${label} ${course ?? ""}`.toLowerCase().includes(needle)) return [];
    return [{ key: conversation.id, label, hint: [conversation.archived && "已归档", course, conversation.updatedAt.slice(0, 10)].filter(Boolean).join(" · "),
      priority: Number(courseId != null && conversation.courseId === courseId),
      choose: () => onSelect(conversationReference(conversation.id, label, last.id)) }];
  }).sort((a,b) => b.priority - a.priority);
  return <ReferenceChoices anchor={anchor} title="引用其他会话" label="搜索会话" rows={rows.slice(0, 100)}
    query={query} change={setQuery} back={onBack} close={onClose} footer="引用仅包含消息，文件按工作区共享　·　退格返回" />;
}
