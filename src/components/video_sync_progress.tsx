import { useEffect, useState } from "react";
import { Alert, Box, Button, CircularProgress, LinearProgress, Stack, Tooltip, Typography } from "@mui/material";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ErrorRoundedIcon from "@mui/icons-material/ErrorRounded";
import RemoveCircleOutlineRoundedIcon from "@mui/icons-material/RemoveCircleOutlineRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import { taskManager, type Task } from "../lib/task_manager";
import type { useVideoSyncBatch } from "../lib/video_sync_tasks";
import { assetLabel } from "../lib/video_sync";
import {
  estimateVideoSyncTransfer, formatVideoSyncEta, sampleVideoSyncTransfer, type VideoSyncEstimate, type VideoSyncTaskEntry,
} from "../lib/video_sync_tasks";
import { formatSize } from "../lib/utils";

function TaskRow({ title, asset, task }: { title: string; asset: string; task?: Task }) {
  const running = task?.status === "running";
  const failed = task?.status === "failed";
  const icon = running ? <CircularProgress size={17} aria-label="运行中" />
    : failed ? <ErrorRoundedIcon color="error" fontSize="small" />
    : task?.status === "queued" ? <ScheduleRoundedIcon color="action" fontSize="small" />
    : task?.status === "succeeded" && !task.outcome ? <CheckCircleRoundedIcon color="success" fontSize="small" />
    : <RemoveCircleOutlineRoundedIcon color="action" fontSize="small" />;
  return <Stack component="li" direction="row" alignItems="center" spacing={1}
    sx={{ px: 1.25, py: 0.75, border: 1, borderColor: "divider", borderRadius: "8px" }}>
    <Box sx={{ width: 20, display: "grid", placeItems: "center", flexShrink: 0 }}>{icon}</Box>
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{title}</Typography>
      <Typography variant="caption" color="text.secondary">{asset}</Typography>
      {task?.log && <Typography variant="caption" color="text.secondary" display="block" sx={{ overflowWrap: "anywhere" }}>{task.log}</Typography>}
    </Box>
    {failed ? <Stack direction="row" spacing={0.5} alignItems="center">
      <Tooltip title={task.error ?? "同步失败"}><Typography tabIndex={0} variant="caption" color="error">失败</Typography></Tooltip>
      <Button size="small" onClick={() => taskManager.retry(task.id)}>重试</Button>
    </Stack> : <Box sx={{ textAlign: "right", maxWidth: "48%", fontVariantNumeric: "tabular-nums" }}>
      <Typography variant="caption" color="text.secondary">
        {task?.stage ?? "已取消"}{running && task.progress !== undefined ? ` · ${task.progress}%` : ""}
      </Typography>
    </Box>}
  </Stack>;
}

export default function VideoSyncProgressPanel({ entries, batch }: {
  entries: VideoSyncTaskEntry[];
  batch: ReturnType<typeof useVideoSyncBatch>;
}) {
  const { rows, completed, queued, running, failed, skipped, cancelled, active } = batch;
  const [estimate, setEstimate] = useState<VideoSyncEstimate>();
  useEffect(() => {
    if (!active) return;
    let previous: VideoSyncEstimate | undefined;
    const sample = () => {
      previous = estimateVideoSyncTransfer(sampleVideoSyncTransfer(taskManager.getSnapshot(), entries, performance.now()), previous);
      setEstimate(previous);
    };
    const initial = window.setTimeout(sample, 0);
    const timer = window.setInterval(sample, 750);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [active, entries]);

  const units = rows.reduce((sum, { task }) => {
    if (task?.status !== "running" && task?.status !== "queued") return sum + 1;
    if (task.status === "queued") return sum;
    return sum + (task.totalBytes && task.processedBytes !== undefined
      ? Math.min(0.99, task.processedBytes / task.totalBytes) : Math.min(0.99, (task.progress ?? 0) / 100));
  }, 0);
  const percent = rows.length ? Math.floor(100 * units / rows.length) : 100;
  return <Stack spacing={1.25}>
    {active ? <Alert severity="info">同步正在后台执行，可随时安全关闭此窗口或切换页面，后续可在任务中心/下载任务中查看进度。</Alert>
      : <Alert severity={failed.length || skipped || cancelled ? "warning" : "success"}>
        已完成 {completed} 项 · 失败 {failed.length} 项 · 跳过 {skipped} 项{cancelled > 0 && ` · 已取消 ${cancelled} 项`}
      </Alert>}
    <Stack spacing={0.75}>
      <Stack direction="row" justifyContent="space-between" gap={1} alignItems="baseline" sx={{ fontVariantNumeric: "tabular-nums" }}>
        <Stack direction="row" gap={1} flexWrap="wrap" alignItems="baseline">
          <Typography variant="body2" fontWeight={700}>已完成 {completed} / {rows.length}</Typography>
          <Typography variant="caption" color="text.secondary">运行中 {running} · 排队 {queued} · 失败 {failed.length}</Typography>
          {active && estimate?.seconds !== undefined && <Typography variant="caption" color="text.secondary">
            预计剩余 {formatVideoSyncEta(estimate.seconds)} · {formatSize(estimate.speed)}/秒
          </Typography>}
        </Stack>
        <Typography variant="body2" fontWeight={700}>{percent}%</Typography>
      </Stack>
      <LinearProgress aria-label="同步进度" variant="determinate" value={percent} sx={{ height: 4, borderRadius: "2px" }} />
    </Stack>
    {rows.length > 0 && <Stack component="ul" spacing={0.75} sx={{ m: 0, p: 0, maxHeight: { xs: 260, md: 360 }, overflowY: "auto", listStyle: "none" }}>
      {rows.map(({ item, task }, index) => <TaskRow key={entries[index].id} title={item.title} asset={assetLabel(item.asset)} task={task} />)}
    </Stack>}
  </Stack>;
}
