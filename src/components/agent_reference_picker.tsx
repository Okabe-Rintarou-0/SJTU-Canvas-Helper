import { invoke } from "@tauri-apps/api/core";
import { Alert, Autocomplete, Button, CircularProgress, Dialog, DialogContent, DialogTitle,
  List, ListItem, ListItemButton, ListItemText, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { REFERENCE_KINDS, type AgentReference, type AgentReferenceKind, type CanvasResourceReference } from "../lib/agent_references";
import { useAgentCourses } from "../lib/use_agent_courses";

type PickerKind = AgentReferenceKind | "videoSpace";
type ReferenceResult = { key: string } & ({ items: CanvasResourceReference[] } | { error: string });

export default function AgentReferencePicker({ initialQuery, courseId, onSelect, onClose, disableScrollLock }: {
  initialQuery: string; courseId?: number | null; onSelect: (reference: AgentReference) => void; onClose: () => void; disableScrollLock?: boolean;
}) {
  const { options, loadingCanvas, loadingVideo, videoError, reloadVideo } = useAgentCourses(true);
  const [selectedCourseId, setSelectedCourseId] = useState<number>();
  const [kind, setKind] = useState<PickerKind>("file");
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<ReferenceResult>();
  const [retry, setRetry] = useState(0);
  const chosenCourse = options.find(({ id }) => id === (selectedCourseId ?? courseId));
  const waitingForCourse = courseId != null && loadingCanvas;
  const selected = chosenCourse ?? (waitingForCourse ? undefined : options[0]);
  const videoSpace = kind === "videoSpace";
  const source = videoSpace ? "videoSpace" : "canvas";
  const scopeId = videoSpace ? selected?.teachingClassId : selected?.id;
  const resourceKind = videoSpace ? "video" : kind;
  const requestKey = scopeId === undefined ? undefined : `${source}:${scopeId}:${resourceKind}:${retry}`;

  useEffect(() => {
    if (scopeId === undefined || requestKey === undefined) return;
    let active = true;
    void invoke<CanvasResourceReference[]>("list_agent_references", { scope: { source, id: scopeId }, kind: resourceKind }).then(
      (items) => { if (active) setResult({ key: requestKey, items }); },
      (error) => { if (active) setResult({ key: requestKey, error: String(error) }); },
    );
    return () => { active = false; };
  }, [source, scopeId, resourceKind, requestKey]);

  const current = result?.key === requestKey ? result : undefined;
  const references = current && "items" in current ? current.items : undefined;
  const referenceError = current && "error" in current ? current.error : undefined;
  const error = (videoSpace ? videoError : undefined) ?? referenceError;
  const loading = !!selected && !error && ((videoSpace && loadingVideo) || (requestKey !== undefined && !current));
  const missingVideoCourse = videoSpace && !!selected && !loadingVideo && !videoError && scopeId === undefined;
  const needle = query.trim().toLowerCase();
  const matches = references?.filter(({ label }) => label.toLowerCase().includes(needle)) ?? [];

  return (
    <Dialog open onClose={onClose} disableScrollLock={disableScrollLock} fullWidth maxWidth="sm">
      <DialogTitle>添加 Canvas 引用</DialogTitle>
      <DialogContent>
        <Stack gap={1} sx={{ pt: 0.75 }}>
          <Stack direction={{ xs: "column", sm: "row" }} gap={1}>
            <Autocomplete size="small" options={options} value={selected ?? null} disableClearable={!!selected}
              getOptionKey={({ id }) => id}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              onChange={(_, value) => setSelectedCourseId(value?.id)}
              renderInput={(params) => <TextField {...params} label="课程" />} sx={{ flex: 1 }} />
            <TextField select size="small" label="类型" value={kind}
              onChange={(event) => setKind(event.target.value as PickerKind)} sx={{ minWidth: 118 }}>
              {Object.entries(REFERENCE_KINDS).filter(([key]) => key !== "videoLesson")
                .flatMap(([key, title]) => [
                  <MenuItem key={key} value={key}>{title}</MenuItem>,
                  ...(key === "video" ? [<MenuItem key="videoSpace" value="videoSpace">视频空间</MenuItem>] : []),
                ])}
            </TextField>
          </Stack>
          <TextField autoFocus size="small" label="搜索名称"
            value={query} onChange={(event) => setQuery(event.target.value)} />
          {!selected && <Typography color="text.secondary">请选择可访问的课程。</Typography>}
          {loading && <CircularProgress size={20} aria-label="正在查询引用" />}
          {selected && error && <Alert severity="error" action={
            <Button onClick={videoSpace && videoError ? reloadVideo : () => setRetry((value) => value + 1)}>重试</Button>
          }>{error}</Alert>}
          {missingVideoCourse && <Typography color="text.secondary">没有找到与这门课匹配的视频空间教学班。</Typography>}
          {references && !matches.length && <Typography color="text.secondary">没有匹配的资料。</Typography>}
          <List dense disablePadding sx={{ maxHeight: 360, overflow: "auto" }}>
            {matches.slice(0, 100).map((item) => (
              <ListItem key={item.id} disablePadding>
                <ListItemButton onClick={() => onSelect(item.kind === "video" && item.scope.source === "videoSpace"
                  ? { ...item, canvasCourseId: selected?.id } : item)} sx={{ minWidth: 0 }}>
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
