import { canvasAgentSession } from "../lib/canvas_agent_session";
import { useAgentJobs } from "../lib/agent_jobs";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Link, useInRouterContext } from "react-router-dom";
import { FolderOpen } from "lucide-react";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import { Box, Button, Checkbox, Divider, IconButton, Popover, Stack, Tooltip, Typography } from "@mui/material";
import { useTasks } from "../lib/task_hooks";
import { isTaskActive, taskManager, type Task } from "../lib/task_manager";
import { generatedPreviewFile } from "../lib/preview_format";
import TaskItem from "./task_item";

const PreviewModal = lazy(() => import("./preview_modal"));

export default function TaskPopover({ anchorEl, onClose }: { anchorEl: HTMLElement | null; onClose: () => void }) {
  const inRouter = useInRouterContext();
  const tasks = useTasks();
  useEffect(() => {
    if (anchorEl) taskManager.markCompletionsRead();
  }, [anchorEl, tasks]);
  const [selected, setSelected] = useState<Set<string>>();
  const [directoryError, setDirectoryError] = useState("");
  const openDownloads = async () => {
    setDirectoryError("");
    try { await invoke("open_save_dir"); } catch (error) { setDirectoryError(String(error)); }
  };
  const [previewId, setPreviewId] = useState<string>();
  const preview = tasks.find((task) => task.id === previewId)?.result;
  const previewFiles = useMemo(() => preview ? [generatedPreviewFile(preview.name, preview.url)] : [], [preview]);
  const { running: jobs, completed } = useAgentJobs();
  const needsAction = (task: Task) => task.status === "failed" || !!task.result;
  const removableTasks = tasks.filter((task) => task.status === "succeeded" && !task.result);
  // Batch cleanup must never discard unsaved previews or interrupt running jobs.
  const eligible = tasks.filter(task => task.status !== "running" && !task.result);
  const chosen = eligible.filter(task => selected?.has(task.id));
  const queued = chosen.filter(task => task.status === "queued");
  const retryable = chosen.filter(task => task.status === "failed");
  const finished = chosen.filter(task => !isTaskActive(task));
  const sorted = [...tasks].sort((a, b) => b.createdAt - a.createdAt);
  const groups = [
    { label: "需要处理", jobs: jobs.filter(job => job.waiting), tasks: sorted.filter(needsAction), replies: [] },
    { label: "进行中", jobs: jobs.filter(job => !job.waiting), tasks: sorted.filter(task => !needsAction(task) && isTaskActive(task)), replies: [] },
    { label: "最近完成", jobs: [], tasks: sorted.filter(task => !needsAction(task) && !isTaskActive(task)), replies: completed },
  ].filter(group => group.jobs.length || group.tasks.length || group.replies.length);
  return <>
    <Popover open={!!anchorEl} anchorEl={anchorEl} onClose={onClose}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      marginThreshold={12}
      slotProps={{ paper: { role: "dialog", "aria-label": "任务中心", elevation: 0, sx: {
        width: 380, maxWidth: "calc(100vw - 24px)", mt: 0.75, display: "flex", flexDirection: "column",
        borderRadius: "10px", overflow: "hidden", border: "1px solid", borderColor: "divider",
        boxShadow: (theme) => theme.palette.mode === "dark"
          ? "0 6px 24px rgba(0, 0, 0, 0.32)"
          : "0 4px 20px rgba(31, 42, 36, 0.12), 0 1px 4px rgba(31, 42, 36, 0.06)",
      } } }}>
      <Stack direction="row" alignItems="center" sx={{ pl: 1.75, pr: 1, py: 0.5, minHeight: 40, flexShrink: 0, whiteSpace: "nowrap" }}>
        <Typography variant="subtitle2" sx={{ fontSize: 14, fontWeight: 600 }}>任务中心</Typography>
        <Box flex={1} />
        {(selected || eligible.length > 1) && <Button size="small" color="inherit" sx={{ minWidth: 0, px: 1 }}
          onClick={() => setSelected(selected ? undefined : new Set())}>{selected ? "完成" : "多选"}</Button>}
        <Tooltip title="打开下载目录"><IconButton size="small" aria-label="打开下载目录" onClick={openDownloads}>
          <FolderOpen size={16} />
        </IconButton></Tooltip>
        <IconButton size="small" aria-label="关闭任务中心" onClick={onClose} sx={{ width: 24, height: 24, borderRadius: "5px" }}><CloseRoundedIcon sx={{ fontSize: 16 }} /></IconButton>
      </Stack>
      {directoryError && <Typography role="alert" variant="caption" color="error" sx={{ px: 1.75, pb: 1, overflowWrap: "anywhere" }}>{directoryError}
        {inRouter && <Button size="small" component={Link} onClick={onClose} to="/settings?focus=downloads">检查下载目录</Button>}
      </Typography>}
      <Divider />
      <Stack divider={<Divider sx={{ mx: 1.75 }} />} sx={{ maxHeight: "min(360px, 55vh)", overflowY: "auto", overscrollBehavior: "contain" }}>
        {groups.map(group => <Stack key={group.label} component="section" aria-label={group.label}>
          <Typography component="h3" variant="caption" color="text.secondary" fontWeight={650}
            sx={{ px: 1.75, py: .625, bgcolor: "action.hover" }}>
            {group.label} {group.jobs.length + group.tasks.length + group.replies.length}
          </Typography>
          {group.jobs.map(job => <Stack key={job.id} direction="row" alignItems="center" sx={{ px: 1, py: 0.5 }}>
            <Button component={Link} to="/agent" state={{ focusAgentComposer: true }} color="inherit"
              onClick={() => { void canvasAgentSession.selectConversation(job.id); onClose(); }}
              sx={{ minWidth: 0, flex: 1, display: "block", textAlign: "left" }}>
              <Typography display="block" variant="body2" noWrap>{job.title}</Typography>
              <Typography display="block" variant="caption" color={job.waiting ? "warning.main" : "text.secondary"}>
                {job.waiting ?? "正在回答"}{job.queued > 0 && <Box component="span" ml={1.5}>{job.queued} 条排队中</Box>}
              </Typography>
            </Button>
            {job.canStop && <Button color="inherit" size="small" onClick={() => canvasAgentSession.stopJob(job.id)}>停止</Button>}
          </Stack>)}
          {group.replies.slice(0, 5).map(chat => <Button key={chat.id} component={Link} to="/agent" state={{ focusAgentComposer: true }}
            onClick={() => { void canvasAgentSession.selectConversation(chat.id); onClose(); }}
            size="small" sx={{ justifyContent: "flex-start", px: 2, py: 1, gap: 1 }}>
            <Typography color="primary" variant="caption" noWrap sx={{ flexShrink: 0 }}>新回复</Typography>
            <Typography variant="body2" color="text.primary" noWrap>{chat.title}</Typography>
          </Button>)}
          {group.replies.length > 5 && <Button size="small" component={Link} to="/agent" onClick={onClose}>查看全部未读会话（{completed.length}）</Button>}
          {group.tasks.map(task => <Stack direction="row" alignItems="center" key={task.id}>
            {selected && <Checkbox size="small" sx={{ ml: 0.5, mr: -1.5 }} inputProps={{ "aria-label": "选择任务 " + task.name }}
              disabled={task.status === "running" || !!task.result}
              checked={task.status !== "running" && !task.result && selected.has(task.id)} onChange={(_, checked) => {
                const next = new Set(selected);
                if (checked) next.add(task.id);
                else next.delete(task.id);
                setSelected(next);
              }} />}
            <TaskItem task={task} selecting={!!selected} onPreview={setPreviewId} />
          </Stack>)}
        </Stack>)}
        {!jobs.length && !completed.length && !sorted.length && <Typography variant="body2" color="text.secondary" sx={{ px: 3, py: 4, textAlign: "center" }}>暂无任务</Typography>}
      </Stack>
      {selected ? <><Divider /><Stack direction="row" alignItems="center" flexWrap="wrap" sx={{ px: 1.25, py: 0.75, "& .MuiButton-root": { minWidth: 0, fontSize: 12 } }}>
        <Button size="small" disabled={!eligible.length} onClick={() => setSelected(new Set(chosen.length === eligible.length ? [] : eligible.map(task => task.id)))}>
          {chosen.length && chosen.length === eligible.length ? "取消全选" : "全选"}
        </Button>
        <Box sx={{ flex: 1 }} />
        {!!queued.length && <Button size="small" onClick={() => {
          void taskManager.cancelTasks(queued.map(task => task.id));
          setSelected(undefined);
        }}>取消排队 ({queued.length})</Button>}
        {!!retryable.length && <Button size="small" onClick={() => {
          retryable.forEach(task => taskManager.retry(task.id));
          setSelected(undefined);
        }}>重试 ({retryable.length})</Button>}
        {!!finished.length && <Button size="small" color="inherit" onClick={() => {
          finished.forEach(task => taskManager.remove(task.id));
          setSelected(undefined);
        }}>清除记录 ({finished.length})</Button>}
      </Stack></> : !!tasks.length && <><Divider /><Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.75, py: 0.75 }}>
        <Typography variant="caption" color="text.secondary">共 {tasks.length} 项任务</Typography>
        <Tooltip title="保留已保存的文件和未保存的合并预览"><span><Button size="small" color="inherit" sx={{ px: 0.75, py: 0.25, minHeight: 26, fontSize: 12, fontWeight: 400, borderRadius: "5px" }} disabled={!removableTasks.length} onClick={() => removableTasks.forEach((task) => taskManager.remove(task.id))}>清除已完成记录</Button></span></Tooltip>
      </Stack></>}
    </Popover>
    {preview && <Suspense fallback={null}>
      <PreviewModal open files={previewFiles} title={preview.name} handleCancelPreview={() => setPreviewId(undefined)} />
    </Suspense>}
  </>;
}
