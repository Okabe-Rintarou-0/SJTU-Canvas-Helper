import { Autocomplete, Box, Dialog, DialogContent, DialogTitle, TextField, Typography } from "@mui/material";
import { useState } from "react";
import { canQuoteConversationMessage, conversationReference, type ConversationReference } from "../lib/agent_references";
import { conversationSummaryKind, summaryTitleWithoutCourse } from "../lib/agent_summaries";
import type { AgentConversation } from "../lib/canvas_agent_session";
import type { AgentCourseOption } from "../lib/use_agent_courses";

export default function AgentConversationPicker({ initialQuery, conversations, currentId, courseId, courses, onSelect, onClose, disableScrollLock }: {
  initialQuery: string;
  conversations: AgentConversation[];
  currentId?: string;
  courseId?: number | null;
  courses: ReadonlyMap<string, AgentCourseOption>;
  onSelect: (reference: ConversationReference) => void;
  onClose: () => void;
  disableScrollLock?: boolean;
}) {
  const [query, setQuery] = useState(initialQuery);
  const entries = conversations.flatMap((conversation) => {
    if (conversation.id === currentId) return [];
    const lastMessage = [...conversation.messages].reverse().find(canQuoteConversationMessage);
    if (!lastMessage) return [];
    const courseName = courses.get(String(conversation.courseId))?.name;
    return [{ conversation, throughMessageId: lastMessage.id, courseName, matchesCourse: courseId != null && conversation.courseId === courseId,
      title: summaryTitleWithoutCourse(conversation.title, conversationSummaryKind(conversation) ? courseName : undefined) }];
  });
  return <Dialog open onClose={onClose} disableScrollLock={disableScrollLock} fullWidth maxWidth="xs">
    <DialogTitle>引用其他会话</DialogTitle>
    <DialogContent>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
        Agent 可以按需读取所选会话中已有的消息。
      </Typography>
      <Autocomplete autoHighlight openOnFocus options={entries} inputValue={query} onInputChange={(_, value) => setQuery(value)}
        getOptionLabel={({ title }) => title} getOptionKey={({ conversation }) => conversation.id}
        filterOptions={(options) => {
          const needle = query.trim().toLowerCase();
          return options.filter(({ title, courseName }) => `${title} ${courseName ?? ""}`.toLowerCase().includes(needle))
            .sort((a, b) => Number(b.matchesCourse) - Number(a.matchesCourse))
            .slice(0, 40);
        }}
        noOptionsText="没有匹配的会话"
        onChange={(_, entry) => {
          if (entry) onSelect(conversationReference(entry.conversation.id, entry.title, entry.throughMessageId));
        }}
        renderInput={(params) => <TextField {...params} label="搜索会话" autoFocus size="small" />}
        renderOption={(props, { title, courseName, conversation }) => {
          const { key, ...optionProps } = props;
          return <li key={key} {...optionProps}>
            <Box sx={{ minWidth: 0 }}><Typography variant="body2" noWrap title={title}>{title}</Typography>
              <Typography variant="caption" color="text.secondary" display="block" noWrap>
                {[courseName, conversation.updatedAt.slice(0, 10)].filter(Boolean).join(" · ")}
              </Typography></Box>
          </li>;
        }} />
    </DialogContent>
  </Dialog>;
}
