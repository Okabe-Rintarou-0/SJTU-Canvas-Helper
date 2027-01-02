import { Alert, Box, Button, Divider, IconButton, InputBase, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";
import { FolderOpen } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { appDataRequest, currentDataAccount, type DataOverview } from "../lib/app_data";
import { fileSize, displayLocalPath } from "../lib/downloads";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { migrateSummaryHistory } from "../lib/video_summary_cache";
import { useAISession } from "../lib/ai_session_store";
import PageActivity from "./page_activity";

const learningData = {
  "video-transcripts": "课堂转录",
  "video-subtitle-proofreads": "精校字幕",
  "video-recording-topics": "课堂主题",
} as const;
type Collection = keyof typeof learningData;
type Action = { category: "cache" } | { category: "history"; collection: Collection } | { directory: string };

export function StorageLocation({ title, description, directory, openLabel, openTitle, onOpen, editLabel, onEdit, onInput, action, disabled, busy, usage }: {
  title: string; description: string; directory: string; openLabel: string; openTitle?: string; onOpen: () => void;
  editLabel: string; onEdit: () => void; onInput?: (path: string) => void; action: ReactNode;
  disabled?: boolean; busy?: boolean; usage?: string;
}) {
  return <Stack gap={1.5}>
    <Box>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between" flexWrap="wrap" gap={1}>
        <Typography variant="h6">{title}</Typography>
        {usage && <Typography variant="body2" color="text.secondary">{usage}</Typography>}
      </Stack>
      <Typography variant="body2" color="text.secondary" mt={0.5}>{description}</Typography>
    </Box>
    <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto auto", alignItems: "center", gap: 1,
      "@container (max-width: 480px)": { gridTemplateColumns: "1fr auto", "& > :first-child": { gridColumn: "1 / -1" },
        "& > :nth-child(2)": { justifySelf: "end" } } }}>
      <Stack direction="row" alignItems="center" gap={0.5} sx={{ minWidth: 0, bgcolor: "action.hover", borderRadius: 1.5,
        minHeight: 38, px: 0.75, "&:focus-within": { outline: "2px solid", outlineColor: "primary.main" } }}>
        <IconButton size="small" aria-label={openLabel} title={openTitle ?? directory} disabled={busy} onClick={onOpen}>
          <FolderOpen size={18} />
        </IconButton>
        {onInput ? <InputBase fullWidth name="save_path" value={directory} onChange={event => onInput(event.target.value)}
          inputProps={{ "aria-label": "下载保存目录" }} sx={{ fontSize: "inherit", minWidth: 0 }} /> :
          <Typography noWrap title={directory} variant="body2">{directory}</Typography>}
      </Stack>
      <Button onClick={onEdit} disabled={disabled}>{editLabel}</Button>
      {action}
    </Box>
  </Stack>;
}

function UsageRow({ label, bytes, children }: { label: string; bytes?: number; children?: ReactNode }) {
  return <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto 86px", alignItems: "center", gap: 1, minHeight: 44,
    borderBottom: 1, borderColor: "divider", "&:last-child": { borderBottom: 0 } }}>
    <Typography variant="body2">{label}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>{bytes === undefined ? null : fileSize(bytes)}</Typography>
    <Box sx={{ textAlign: "right" }}>{children}</Box>
  </Box>;
}

export default function AppDataSettings({ active, conversations }: { active: boolean; conversations?: ReactNode }) {
  const [account, setAccount] = useState("");
  const [overview, setOverview] = useState<DataOverview>();
  const [directory, setDirectory] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [measuring, setMeasuring] = useState(false);
  const [working, setWorking] = useState(false);
  const [action, setAction] = useState<Action>();
  const { runningIds, configuring, loading } = useAISession(canvasAgentSession);
  const generating = !!runningIds.length || configuring || loading;
  const aiBusy = generating || canvasAgentSession.busy();
  const blocked = working || aiBusy || measuring || !overview;
  const currentDirectory = overview ? displayLocalPath(overview.directory) : "";
  const targetDirectory = (directory ?? currentDirectory).trim();
  const directoryChanged = targetDirectory !== currentDirectory;
  const size = (name: string) => overview?.categories.find(c => c.category === name)?.bytes ?? 0;
  const history = overview?.historyBytes;
  const conversationSize = history && ["canvas-agent", "file-summaries", "video-summaries"]
    .reduce((bytes, key) => bytes + (history[key] ?? 0), 0);
  const collections = (Object.keys(learningData) as Collection[]).filter(key => !history || history[key] > 0);
  const deleting = action && "category" in action && action.category === "history" ? action.collection : undefined;

  const refresh = useCallback(async () => {
    const current = await currentDataAccount();
    setAccount(current);
    const [history] = await Promise.allSettled([migrateSummaryHistory(current)]);
    // Measure after migration completes, including when migration reports an error.
    const [usage] = await Promise.allSettled([appDataRequest<DataOverview>(current, { op: "overview" })]);
    setOverview(usage.status === "fulfilled" ? usage.value : undefined);
    setError([history, usage].flatMap((result) => result.status === "rejected" ? [String(result.reason)] : []).join("；"));
  }, []);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setMeasuring(true);
    void refresh().catch((e) => { if (!disposed) setError(String(e)); }).finally(() => { if (!disposed) setMeasuring(false); });
    return () => { disposed = true; };
  }, [active, refresh, generating]);

  const run = async (operation: () => Promise<void>) => {
    setWorking(true); setError(""); setNotice("");
    try { await operation(); await refresh(); }
    catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  };
  const confirm = async (confirmed: Action) => {
    if (blocked || canvasAgentSession.busy()) return;
    setDirectory(undefined);
    setAction(undefined);
    await run(() => canvasAgentSession.manageData(async () => {
      if ("directory" in confirmed) {
        const result = await appDataRequest<{ previousDirectory: string }>(account, { op: "relocate", directory: confirmed.directory });
        setNotice(`应用数据已迁移并立即生效。原目录保留为副本，可确认后自行删除：${displayLocalPath(result.previousDirectory)}`);
      } else {
        await appDataRequest(account, { op: "clear", ...confirmed });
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

  return <Stack gap={2}>
    {error && <Alert severity="error" action={<Button color="inherit" onClick={() => void run(async () => {})}>重试</Button>}>{error}</Alert>}
    {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
    {active && measuring && <PageActivity label="正在统计应用数据" />}
    {overview && <>
      <StorageLocation title="应用数据" directory={currentDirectory} usage={"所有账号共 " + fileSize(overview.totalBytes)}
        description="迁移和备份包含所有账号的会话、课堂资料、同步记录与缓存，不含下载文件。"
        openLabel="打开应用数据目录" onOpen={() => void appDataRequest(account, { op: "open" }).catch(e => setError(String(e)))}
        editLabel="迁移目录" onEdit={() => setDirectory(currentDirectory)} busy={working} disabled={blocked}
        action={<Button variant="outlined" disabled={blocked} onClick={() => void choose(true)}>导出备份</Button>} />
      {aiBusy && <Alert severity="info">AI 正在处理，完成后可迁移、备份或清理数据。</Alert>}
      <Divider sx={{ my: 1 }} />
      <Box id="setting-storage-usage">
        <Typography variant="h6" mb={1}>当前账号的空间占用</Typography>
        <UsageRow label="Agent 会话" bytes={conversationSize}>{conversations}</UsageRow>
        {collections.map(key =>
          <UsageRow key={key} label={learningData[key]} bytes={history?.[key]}>
            <Button size="small" color="inherit" disabled={blocked} aria-label={"删除" + learningData[key]}
              onClick={() => setAction({ category: "history", collection: key })}>删除</Button>
          </UsageRow>)}
        <UsageRow label="同步记录与课程设置" bytes={size("state")} />
        {size("cache") > 0 && <UsageRow label="缓存" bytes={size("cache")}>
          <Button size="small" disabled={blocked} aria-label="清理缓存" onClick={() => setAction({ category: "cache" })}>清理</Button>
        </UsageRow>}
      </Box>
    </>}
    <Dialog open={directory !== undefined} onClose={() => setDirectory(undefined)} maxWidth="sm" fullWidth>
      <DialogTitle>迁移应用数据</DialogTitle>
      <DialogContent>
        <Stack gap={2} pt={1}>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>当前目录为 {currentDirectory}</Typography>
          <Stack direction="row" alignItems="center" gap={1}>
            <TextField size="small" fullWidth label="应用数据保存目录" value={directory ?? ""}
              onChange={event => setDirectory(event.target.value)} disabled={blocked} autoComplete="off" />
            <Button variant="outlined" sx={{ flexShrink: 0 }} disabled={blocked} aria-label="选择应用数据目录" onClick={() => void choose(false)}>选择目录</Button>
          </Stack>
          <Typography variant="body2">请指定一个空文件夹。迁移所有账号的数据后立即使用新目录，原目录保留为副本。</Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setDirectory(undefined)}>取消</Button>
        <Button variant="contained" disabled={blocked || !targetDirectory || !directoryChanged}
          onClick={() => void confirm({ directory: targetDirectory })}>确认迁移</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={!!action} onClose={() => setAction(undefined)} maxWidth="xs" fullWidth>
      <DialogTitle>{deleting ? "删除" + learningData[deleting] : "清理缓存"}</DialogTitle>
      <DialogContent><Typography sx={{ overflowWrap: "anywhere" }}>
        {action && (deleting ? "将永久删除当前账号的全部" + learningData[deleting] + "。此操作无法撤销。"
          : "清理当前账号的缓存？保留已下载文件、会话、总结和课堂资料。")}
      </Typography></DialogContent>
      <DialogActions><Button onClick={() => setAction(undefined)}>取消</Button>
        <Button variant="contained" color="error" disabled={blocked}
          onClick={() => action && void confirm(action)}>{deleting ? "确认删除" : "确认清理"}</Button></DialogActions>
    </Dialog>
  </Stack>;
}
