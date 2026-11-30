import { invoke } from "@tauri-apps/api/core";
import { Alert, Autocomplete, Button, CircularProgress, Dialog, DialogContent, DialogTitle,
  List, ListItem, ListItemButton, ListItemText, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { courseScopeKey, REFERENCE_KINDS, type AgentReference, type AgentReferenceKind } from "../lib/agent_references";
import { useAgentCourses, type AgentCourseOption } from "../lib/use_agent_courses";

export default function AgentReferencePicker({ initialQuery, courseId, onSelect, onClose }: {
  initialQuery: string; courseId?: number | null; onSelect: (reference: AgentReference) => void; onClose: () => void;
}) {
  const { options, loadingCanvas } = useAgentCourses(true);
  const [course, setCourse] = useState<AgentCourseOption | null>(null);
  const [kind, setKind] = useState<AgentReferenceKind>("file");
  const [query, setQuery] = useState(initialQuery);
  const [references, setReferences] = useState<AgentReference[]>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const boundCourse = options.find(({ source, id }) => source === "canvas" && id === courseId);
  const waitingForCourse = courseId != null && loadingCanvas;
  const selected = course ?? boundCourse ?? (waitingForCourse ? undefined : options[0]);
  const source = selected?.source;
  const scopeId = selected?.id;
  const resourceKind = source === "videoSpace" ? "video" : kind;

  useEffect(() => {
    setReferences(undefined);
    setError(undefined);
    if (!source || !scopeId) return;
    let active = true;
    void invoke<AgentReference[]>("list_agent_references", { scope: { source, id: scopeId }, kind: resourceKind }).then(
      (items) => { if (active) setReferences(items); },
      (error) => { if (active) setError(String(error)); },
    );
    return () => { active = false; };
  }, [source, scopeId, resourceKind, retry]);

  const ready = !!selected && !!references;
  const needle = query.trim().toLowerCase();
  const matches = references?.filter(({ label }) => label.toLowerCase().includes(needle)) ?? [];

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>添加 Canvas 引用</DialogTitle>
      <DialogContent>
        <Stack gap={1} sx={{ pt: 0.75 }}>
          <Stack direction={{ xs: "column", sm: "row" }} gap={1}>
            <Autocomplete size="small" options={options} value={selected ?? null} disableClearable={!!selected}
              getOptionKey={courseScopeKey}
              isOptionEqualToValue={(a, b) => a.id === b.id && a.source === b.source}
              onChange={(_, value) => setCourse(value)}
              renderInput={(params) => <TextField {...params} label="课程" />} sx={{ flex: 1 }} />
            <TextField select size="small" label="类型" value={resourceKind} disabled={source === "videoSpace"}
              onChange={(event) => setKind(event.target.value as AgentReferenceKind)} sx={{ minWidth: 118 }}>
              {Object.entries(REFERENCE_KINDS).filter(([key]) => key !== "videoLesson")
                .map(([key, title]) => <MenuItem key={key} value={key}>{title}</MenuItem>)}
            </TextField>
          </Stack>
          <TextField autoFocus size="small" label="搜索名称"
            value={query} onChange={(event) => setQuery(event.target.value)} />
          {!selected && <Typography color="text.secondary">请选择可访问的课程。</Typography>}
          {selected && !ready && !error && <CircularProgress size={20} aria-label="正在查询引用" />}
          {error && <Alert severity="error" action={<Button onClick={() => setRetry((value) => value + 1)}>重试</Button>}>{error}</Alert>}
          {ready && !matches.length && <Typography color="text.secondary">没有匹配的资料。</Typography>}
          <List dense disablePadding sx={{ maxHeight: 360, overflow: "auto" }}>
            {matches.slice(0, 100).map((item) => (
              <ListItem key={item.id} disablePadding>
                <ListItemButton onClick={() => onSelect(item)} sx={{ minWidth: 0 }}>
                  <ListItemText primary={item.label} />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
          {matches.length > 100 && <Typography variant="caption" color="text.secondary">显示前 100 项，可继续搜索缩小范围。</Typography>}
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
