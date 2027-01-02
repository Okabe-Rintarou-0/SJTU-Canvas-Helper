import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, Typography } from "@mui/material";
import { CalendarDays, ChevronDown, ChevronRight, Cloud, FolderOpen } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { useExportScope } from "../lib/use_export_scope";
import { recordingKey, type VideoSession } from "../lib/video_library";
import { PathSegments } from "./video_sync_fields";

type Range = Pick<ReturnType<typeof useExportScope>, "excluded" | "setExcluded"> & {
  source: VideoSession[];
  labels?: Map<string, { day: string; section: number }>;
  disabled: boolean;
};

function RecordingRange({ source, labels, excluded, setExcluded, disabled }: Range) {
  const [expanded, setExpanded] = useState(() => new Set(source.length <= 3 ? source.map(item => item.id) : []));
  const id = useId();
  const keys = source.flatMap(item => item.videos.map(recordingKey));
  const toggle = (items: string[], checked: boolean) => setExcluded(previous => {
    const next = new Set(previous);
    items.forEach(key => { if (checked) next.delete(key); else next.add(key); });
    return next;
  });
  return <Stack gap={1} sx={{ minWidth: 0 }}>
    <Stack direction="row" alignItems="center" gap={1}>
      <Typography variant="subtitle2">所选课堂</Typography>
      <Typography variant="caption" color="text.secondary" flex={1} aria-live="polite">
        {keys.length - excluded.size} / {keys.length} 小节
      </Typography>
      <Button size="small" sx={{ minWidth: 0 }} disabled={disabled}
        onClick={() => toggle(keys, !!excluded.size)}>{excluded.size ? "全选" : "清空"}</Button>
    </Stack>
    <Box role="group" aria-label="课堂与小节" sx={{ maxHeight: { xs: "min(28vh, 200px)", md: "min(52vh, 414px)" },
      overflowY: "auto", overscrollBehavior: "contain", borderRadius: 1 }}>
      {source.map((scope, index) => {
        const items = scope.videos.map(recordingKey);
        const label = labels?.get(items[0])?.day ?? scope.title;
        const count = items.filter(key => !excluded.has(key)).length;
        const partial = count > 0 && count < items.length;
        const open = expanded.has(scope.id);
        const listId = id + "-" + index;
        return <Box key={scope.id} sx={{ borderBottom: 1, borderColor: "divider", "&:last-child": { borderBottom: 0 } }}>
          <Stack direction="row" alignItems="center" gap={0.25} sx={{ minHeight: 40, px: 0.75, bgcolor: "action.hover" }}>
            {items.length > 1 ? <IconButton size="small" aria-expanded={open} aria-controls={listId}
              aria-label={(open ? "收起 " : "展开 ") + label} onClick={() => setExpanded(previous => {
                const next = new Set(previous);
                if (open) next.delete(scope.id); else next.add(scope.id);
                return next;
              })}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</IconButton> : <Box width={26} />}
            <Box component="label" sx={{ display: "flex", alignItems: "center", flex: 1, minWidth: 0, cursor: "pointer" }}>
              <Checkbox size="small" sx={{ p: .5 }} disabled={disabled} checked={count === items.length} indeterminate={partial}
                slotProps={{ input: { "aria-checked": partial ? "mixed" : undefined } }}
                onChange={(_, checked) => toggle(items, checked)} />
              <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{label}</Typography>
            </Box>
            <Typography variant="caption" color="text.secondary" whiteSpace="nowrap">{count} / {items.length} 节</Typography>
          </Stack>
          {items.length > 1 && <Box id={listId} hidden={!open} sx={{ pl: 4, py: .5 }}>
            {scope.videos.map((video, i) => {
              const time = [video.courseBeginTime, video.courseEndTime].map(s => s?.match(/\d+:\d\d/)?.[0]).filter(Boolean).join("–");
              return <Stack component="label" key={items[i]} direction="row" alignItems="center" sx={{ cursor: "pointer", "&:hover": { bgcolor: "action.hover" } }}>
                <Checkbox size="small" sx={{ p: .5 }} disabled={disabled} checked={!excluded.has(items[i])}
                  onChange={(_, checked) => toggle([items[i]], checked)} />
                <Typography variant="body2" noWrap title={video.videoName}>第 {labels?.get(items[i])?.section ?? i + 1} 节 · {time || video.videoName}</Typography>
              </Stack>;
            })}
          </Box>}
        </Box>;
      })}
    </Box>
  </Stack>;
}

export default function VideoTransferDialog({ target, title, directory, changeDirectory, conflict, close, actions, children, ...range }: Range & {
  target: "local" | "cloud"; title: string; directory?: string;
  changeDirectory: () => void; close: () => void; conflict?: ReactNode; actions: ReactNode; children: ReactNode;
}) {
  const batch = range.source.length > 1 || range.source[0]?.videos.length > 1;
  const first = range.source[0]?.videos[0];
  const single = first && range.labels?.get(recordingKey(first));
  const cloud = target === "cloud";
  return <Dialog open fullWidth maxWidth={batch ? "md" : "sm"} onClose={() => { if (!range.disabled) close(); }}
    slotProps={{ paper: { sx: { m: { xs: 2, sm: 3 }, width: "calc(100% - 32px)", maxHeight: "calc(100dvh - 32px)" } } }}>
    <DialogTitle sx={{ py: 1.5 }}>{title}</DialogTitle>
    <DialogContent dividers sx={{ px: { xs: 2, sm: 2.5 }, py: 2 }}>
      <Stack gap={2}>
        <Box sx={{ display: "grid", alignItems: "center", gap: 1.5, gridTemplateColumns: {
          xs: "minmax(0, 1fr)", sm: conflict ? "minmax(0, 1fr) minmax(172px, 28%)" : "minmax(0, 1fr)",
        } }}>
          <Stack direction="row" alignItems="center" gap={1.25} sx={{ bgcolor: "action.hover", borderRadius: 1.5, pl: 1.5, pr: 1, py: .75 }}>
            <Box sx={{ display: "flex", color: "text.secondary" }}>{cloud ? <Cloud size={19} /> : <FolderOpen size={19} />}</Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography display="block" color="text.secondary" variant="caption">
                {cloud ? "交大云盘 · 仅本次" : "本次保存位置"}
              </Typography>
              {directory === undefined ? <Typography variant="body2">正在读取目录…</Typography> : <PathSegments target={target} path={directory} />}
            </Box>
            <Button size="small" disabled={range.disabled || (cloud && directory === undefined)} onClick={changeDirectory}>{cloud ? "更改目录" : "更改根目录"}</Button>
          </Stack>
          {conflict}
        </Box>
        <Box sx={{ display: "grid", gap: { xs: 1.5, md: 2.5 }, alignItems: "start",
          gridTemplateColumns: batch ? { xs: "minmax(0, 1fr)", md: "minmax(0, 1.05fr) minmax(0, 1fr)" } : "minmax(0, 1fr)" }}>
          {batch ? <RecordingRange {...range} /> :
            <Stack direction="row" gap={1} alignItems="center" color="text.secondary">
              <CalendarDays size={16} /><Typography variant="body2">{single ? single.day + " · 第 " + single.section + " 节 · " + (first?.courseBeginTime?.match(/\d+:\d\d/)?.[0] ?? "") : range.source[0]?.title}</Typography>
            </Stack>}
          <Stack sx={{ minWidth: 0, "& > [role=group]:last-child": { borderBottom: 0 } }}>
            {batch && <Typography variant="subtitle2" sx={{ lineHeight: "30px", mb: 1 }}>保存内容</Typography>}
            {children}
          </Stack>
        </Box>
      </Stack>
    </DialogContent>
    <DialogActions sx={{ gap: .5, px: 2.5, py: 1.5 }}>
      <Button disabled={range.disabled} onClick={close}>取消</Button>
      {actions}
    </DialogActions>
  </Dialog>;
}
