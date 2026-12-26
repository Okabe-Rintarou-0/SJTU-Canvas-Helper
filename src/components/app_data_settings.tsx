import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { appDataRequest, currentDataAccount, type DataOverview } from "../lib/app_data";
import { displayLocalPath } from "../lib/downloads";
import { canvasAgentSession, clearFileSummaryHistory } from "../lib/canvas_agent_session";
import { deleteSummaryCache, readSummaryCache, videoSummaryHistory, type VideoSummaryCache } from "../lib/video_summary_cache";
import { useAISession } from "../lib/ai_session_store";
import PageActivity from "./page_activity";
import CanvasAgentDock from "./canvas_agent_dock";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import { useCourses } from "../lib/hooks";
import VideoSummaryScope from "./video_summary_scope";

function dataSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
type Action = { category: "cache" | "history" } | { entry: VideoSummaryCache } | { directory: string };

export default function AppDataSettings({ active }: { active: boolean }) {
  const [account, setAccount] = useState("");
  const [overview, setOverview] = useState<DataOverview>();
  const [directory, setDirectory] = useState<string>();
  const [histories, setHistories] = useState<VideoSummaryCache[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [measuring, setMeasuring] = useState(false);
  const [working, setWorking] = useState(false);
  const [action, setAction] = useState<Action>();
  const dock = useCanvasAgentDock(active);
  const { data: courses } = useCourses(dock.open);
  const { runningIds, configuring } = useAISession(canvasAgentSession);
  const aiBusy = !!runningIds.length || configuring || canvasAgentSession.busy();
  const blocked = working || aiBusy;
  const currentDirectory = overview ? displayLocalPath(overview.directory) : "";
  const targetDirectory = (directory ?? currentDirectory).trim();
  const directoryChanged = targetDirectory !== currentDirectory;

  const refresh = useCallback(async () => {
    const current = await currentDataAccount();
    setAccount(current);
    const [history] = await Promise.allSettled([readSummaryCache(current)]);
    // Measure after migration completes, including when migration reports an error.
    const [usage] = await Promise.allSettled([appDataRequest<DataOverview>(current, { op: "overview" })]);
    setHistories(history.status === "fulfilled" ? history.value : []);
    setOverview(usage.status === "fulfilled" ? usage.value : undefined);
    setError([history, usage].flatMap((result) => result.status === "rejected" ? [String(result.reason)] : []).join("；"));
  }, []);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setMeasuring(true);
    void refresh().catch((e) => { if (!disposed) setError(String(e)); }).finally(() => { if (!disposed) setMeasuring(false); });
    return () => { disposed = true; };
  }, [active, refresh, aiBusy]);

  const run = async (operation: () => Promise<void>) => {
    setWorking(true); setError(""); setNotice("");
    try { await operation(); await refresh(); }
    catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  };
  const confirm = async () => {
    if (!action || blocked || canvasAgentSession.busy()) return;
    const confirmed = action;
    setAction(undefined);
    await run(() => canvasAgentSession.manageData(async () => {
      if ("directory" in confirmed) {
        const result = await appDataRequest<{ previousDirectory: string }>(account, { op: "relocate", directory: confirmed.directory });
        setDirectory(undefined);
        setNotice(`应用数据已迁移并立即生效。原目录保留为副本，可确认后自行删除：${displayLocalPath(result.previousDirectory)}`);
      } else {
        if ("entry" in confirmed) {
          if (!await deleteSummaryCache(confirmed.entry.key, account)) throw new Error("删除总结历史失败");
          canvasAgentSession.discardSummaries(account, "video", confirmed.entry.key);
        } else if (confirmed.category === "history") {
          await readSummaryCache(account);
          const results = await Promise.allSettled([
            videoSummaryHistory.forAccount(account).clear().then(() => canvasAgentSession.discardSummaries(account, "video")),
            clearFileSummaryHistory(account).then(() => canvasAgentSession.discardSummaries(account, "file")),
            ...["video-subtitle-proofreads", "video-transcripts", "video-recording-topics"].map((collection) =>
              appDataRequest(account, { op: "clear", category: "history", collection })),
          ]);
          const errors = results.flatMap((result) => result.status === "rejected" ? [String(result.reason)] : []);
          if (errors.length) throw new Error(errors.join("；"));
        } else {
          await appDataRequest(account, { op: "clear", category: confirmed.category });
        }
        setNotice("操作已完成。");
      }
    }));
  };
  const choose = async (backup: boolean) => {
    try {
      const selected = await open({ directory: true, multiple: false, title: backup ? "选择空文件夹保存备份" : "选择新的空应用数据文件夹", defaultPath: backup ? undefined : currentDirectory });
      if (typeof selected !== "string") return;
      if (backup) await run(async () => {
        await appDataRequest(account, { op: "backup", directory: selected });
        setNotice(`全部账号的应用数据已备份到：${selected}`);
      });
      else setDirectory(displayLocalPath(selected));
    } catch (e) { setError(String(e)); }
  };

  return <CanvasAgentDock {...dock} courses={courses} active={false}><Stack spacing={2}>
      <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
        <Typography variant="h6">应用数据</Typography>
        {overview && <>
          <Typography variant="body2" color="text.secondary">全部账号 · {dataSize(overview.totalBytes)}</Typography>
          <Button sx={{ ml: "auto" }} disabled={working} aria-label="打开应用数据目录"
            onClick={() => void run(async () => { await appDataRequest(account, { op: "open" }); })}>打开目录</Button>
          <Button disabled={blocked} onClick={() => void choose(true)}>导出数据备份</Button>
        </>}
      </Stack>
      {error && <Alert severity="error" action={<Button color="inherit" onClick={() => void run(async () => {})}>重试</Button>}>{error}</Alert>}
      {notice && <Alert severity="success">{notice}</Alert>}
      {active && measuring && <PageActivity label="正在统计应用数据" />}
      {overview && <>
        <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: "minmax(0, 1fr) auto", alignItems: "start",
          "@container (max-width: 420px)": { gridTemplateColumns: "1fr" } }}>
          <TextField size="small" fullWidth label="应用数据保存目录" value={directory ?? currentDirectory}
            onChange={(event) => setDirectory(event.target.value)} disabled={blocked} autoComplete="off"
            helperText={directoryChanged ? "请选择空文件夹。确认迁移后立即生效，原目录保留副本。" : undefined} />
          <Button variant="outlined" disabled={blocked} aria-label="选择应用数据目录" startIcon={<FolderOpenRoundedIcon />} sx={{ minHeight: 40 }} onClick={() => void choose(false)}>选择目录</Button>
        </Box>
        <Stack direction="row" alignItems="center" gap={1}>
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1, overflowWrap: "anywhere" }}>
            {directoryChanged ? `当前使用：${currentDirectory}` : "迁移与备份包含所有账号的应用数据，不含下载文件。"}
          </Typography>
          <Button variant={directoryChanged ? "contained" : "text"} disabled={blocked || !targetDirectory || !directoryChanged} onClick={() => setAction({ directory: targetDirectory })}>应用并迁移</Button>
        </Stack>
        <Stack direction="row" alignItems="center" gap={1} sx={{ borderTop: 1, borderColor: "divider", pt: 2 }}>
          <Box sx={{ flex: 1 }}>
            <Typography variant="subtitle1">缓存 · {dataSize(overview.categories.find((c) => c.category === "cache")?.bytes ?? 0)}</Typography>
            <Typography variant="body2" color="text.secondary">仅清理当前账号，保留 AI 总结、精校字幕和应用记录。</Typography>
          </Box>
          <Button disabled={blocked} onClick={() => setAction({ category: "cache" })}>清理缓存</Button>
        </Stack>
        {aiBusy && <Alert severity="info">AI 正在处理，请等待完成后再迁移、备份或删除数据。</Alert>}
      </>}
      <Accordion disableGutters elevation={0} sx={{ borderTop: 1, borderColor: "divider" }}>
      <AccordionSummary sx={{ px: 0 }} expandIcon={<ExpandMoreRoundedIcon />}><Typography>管理已保存的 AI 内容</Typography></AccordionSummary>
      <AccordionDetails><Stack spacing={2}>
      <Typography variant="subtitle1">视频总结历史</Typography>
      <Typography variant="body2" color="text.secondary">总结包含原始资料和完整追问上下文。精校字幕等成果可在对应视频中查看。</Typography>
      {!histories.length && <Typography color="text.secondary">当前账号暂无已保存的视频总结。</Typography>}
      {histories.map((entry) => <Stack key={entry.key} direction="row" spacing={1} alignItems="center">
        <Box sx={{ flex: 1, minWidth: 0 }}><Typography sx={{ overflowWrap: "anywhere" }}>{entry.title}</Typography>
          <Typography variant="caption" color="text.secondary">{entry.organization === "combined" ? "综合总结" : "逐堂总结"} · 保存于 {new Date(entry.savedAt).toLocaleString("zh-CN")} · {entry.messages.length} 条消息</Typography>
          <VideoSummaryScope scopes={entry.scopes} /></Box>
        <Button onClick={() => dock.restoreVideoSummary(entry, account)}>在 Agents 查看</Button>
        <Button color="error" disabled={blocked} onClick={() => setAction({ entry })}>删除</Button>
      </Stack>)}
      <Box><Button color="error" disabled={blocked || !overview} onClick={() => setAction({ category: "history" })}>删除总结和课堂资料</Button>
        <Typography variant="caption" display="block" color="text.secondary">删除当前账号的文件总结、课堂总结、转录、精校字幕和课堂主题，无法撤销。</Typography></Box>
      </Stack></AccordionDetails></Accordion>
    <Dialog open={!!action} onClose={() => setAction(undefined)} maxWidth="sm" fullWidth>
      <DialogTitle>{action && "directory" in action ? "迁移应用数据" : "确认删除数据"}</DialogTitle>
      <DialogContent><Typography sx={{ overflowWrap: "anywhere" }}>
        {action && ("directory" in action ? `将全部账号的应用数据迁移到 ${action.directory}。完成后立即使用新目录，原目录保留为副本。`
          : "entry" in action ? `删除“${action.entry.title}”的总结和追问上下文？此操作无法撤销。`
            : action.category === "cache" ? "清理当前账号的缓存？所需资料将重新获取，AI 总结、精校字幕和应用记录会保留。" : "删除当前账号的全部 AI 总结、转写、精校字幕等保存内容？此操作无法撤销。")}
      </Typography></DialogContent>
      <DialogActions><Button onClick={() => setAction(undefined)}>取消</Button><Button color={action && "directory" in action ? "primary" : "error"} disabled={blocked} onClick={() => void confirm()}>确认操作</Button></DialogActions>
    </Dialog>
  </Stack></CanvasAgentDock>;
}
