import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Chip, Menu, MenuItem, Stack, Typography } from "@mui/material";
import { FolderInput } from "lucide-react";
import { canvasReferenceCourseId, type AgentReference } from "../lib/agent_references";
import { fileCourseId, type AgentConversation, type LinkedFile } from "../lib/canvas_agent_session";
import type { Entry } from "../lib/workspace_files";

type Source = Pick<LinkedFile, "refId" | "workspaceCourseId" | "conversationId"> & { label: string };

export default function AgentLinkedFiles({ references, conversations, account, courseId, courses, selected, change }: {
  references: AgentReference[]; conversations: AgentConversation[]; account: string; courseId?: number;
  courses: ReadonlyMap<string, { name: string }>; selected: LinkedFile[]; change: (files: LinkedFile[]) => void;
}) {
  const [picker, setPicker] = useState<{ anchor: HTMLElement; source: Source }>();
  const [entries, setEntries] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!picker) return;
    let active = true;
    setEntries(undefined); setFailed(false);
    const { workspaceCourseId, conversationId } = picker.source;
    void invoke<Entry[]>("conversation_files", { action: "list_readable", workspace: { account, workspaceCourseId, conversationId } })
      .then(list => { if (active) setEntries(list); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [picker, account]);

  const sources = new Map<string, Source>();
  for (const ref of references) {
    const chat = ref.kind === "conversation" ? conversations.find(c => c.id === ref.conversationId) : undefined;
    const id = chat ? fileCourseId(chat) : canvasReferenceCourseId(ref);
    if (id ? id === courseId : !chat) continue;
    const key = id ? "course:" + id : chat!.id;
    if (!sources.has(key)) sources.set(key, { refId: ref.id, conversationId: chat?.id ?? key, workspaceCourseId: id,
      label: (id && courses.get(String(id))?.name) || chat?.title || ref.label });
  }
  if (!sources.size && !selected.length) return null;
  return <Stack direction="row" gap={.5} flexWrap="wrap" alignItems="center">
    {[...sources].map(([key, source]) => <Button key={key} color="inherit" size="small" startIcon={<FolderInput size={15}/>}
      title="从其他 Agent 工作目录选择文件，仅本轮可读" onClick={e => setPicker({ anchor: e.currentTarget, source })} sx={{ maxWidth: "100%" }}>
      <Typography variant="caption" noWrap>{source.label} 的工作区文件</Typography>
    </Button>)}
    {selected.map(file => <Chip key={file.refId + file.name} size="small" label={file.name} variant="outlined"
      onDelete={() => change(selected.filter(item => item !== file))} />)}
    <Menu open={!!picker} anchorEl={picker?.anchor} onClose={() => setPicker(undefined)} disableScrollLock
      slotProps={{ paper: { sx: { maxWidth: 380, maxHeight: 360 } } }}>
      <Typography variant="caption" color="text.secondary" component="li" sx={{ px: 2, py: .5 }}>
        仅本轮允许 Agent 读取选中的工作区文件
      </Typography>
      {failed ? <MenuItem onClick={() => picker && setPicker({ ...picker })}>读取失败，重试</MenuItem>
        : !entries?.length ? <MenuItem disabled>{entries ? "没有可引用的文件" : "正在读取文件…"}</MenuItem>
        : entries.map(({ name, revision }) => {
          const existing = selected.find(file => file.refId === picker?.source.refId && file.name === name);
          return <MenuItem key={name} selected={!!existing} disabled={!existing && selected.length >= 8}
            sx={{ whiteSpace: "normal", overflowWrap: "anywhere", fontSize: 13 }} onClick={() => {
              if (!picker) return;
              const { refId, workspaceCourseId, conversationId } = picker.source;
              change(existing ? selected.filter(item => item !== existing)
                : [...selected, { refId, conversationId, workspaceCourseId, name, revision }]);
              setPicker(undefined);
            }}>{name}</MenuItem>;
        })}
    </Menu>
  </Stack>;
}
