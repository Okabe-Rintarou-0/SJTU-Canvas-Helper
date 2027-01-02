import { FolderOpen, Search, Trash2 } from "lucide-react";
import { RefreshIcon } from "../lib/action_icons";
import { Alert, Button, ButtonBase, Checkbox, IconButton, InputAdornment, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currentDataAccount } from "../lib/app_data";
import { downloadType, fileSize, type DownloadedFile, type DownloadOverview, type DownloadType } from "../lib/downloads";
import { isTaskActive } from "../lib/task_manager";
import { useTasks } from "../lib/task_hooks";

export default function DownloadedFilesSettings({ active, refreshKey }: { active: boolean; refreshKey?: string }) {
  const [overview, setOverview] = useState<DownloadOverview>();
  const [account, setAccount] = useState("");
  const [query, setQuery] = useState("");
  const [type, setType] = useState<DownloadType>("all");
  const [sort, setSort] = useState<{ key: "name" | "size" | "modifiedAt"; direction: "asc" | "desc" }>({ key: "size", direction: "desc" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<DownloadedFile[]>();
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(0);
  const generation = useRef(0);
  const tasks = useTasks();
  const taskStatuses = tasks.map((t) => `${t.id}:${t.status}`).join("|");
  const busy = tasks.some(isTaskActive) || overview?.busy === true;
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    try {
      const current = await currentDataAccount();
      const data = await invoke<DownloadOverview>("downloaded_files", { account: current, request: { op: "list" } });
      if (request !== generation.current) return;
      setAccount(current); setOverview(data); setDeleting(undefined); setSelected(new Set()); setPage(0); setError("");
    } catch (e) { if (request === generation.current) setError(String(e)); }
    finally { if (request === generation.current) setLoading(false); }
  }, []);
  useEffect(() => {
    if (!active) { setDeleting(undefined); setSelected(new Set()); return; }
    void refresh();
    return () => { generation.current = generation.current + 1; };
  }, [active, refresh, taskStatuses, refreshKey]);
  useEffect(() => {
    if (!active || !overview?.busy || loading || working) return;
    const timer = window.setTimeout(() => void refresh(), 5000);
    return () => window.clearTimeout(timer);
  }, [active, overview, loading, working, refresh]);

  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return (overview?.files ?? []).filter((f) => (!search || f.relativePath.toLocaleLowerCase().includes(search)) && (type === "all" || downloadType(f.name) === type))
      .sort((a, b) => (sort.direction === "asc" ? 1 : -1) * (sort.key === "name"
        ? a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" })
        : a[sort.key] - b[sort.key]));
  }, [overview, query, type, sort]);
  const visible = filtered.slice(page * 50, (page + 1) * 50);
  const changeSelection = (path: string, checked: boolean) => setSelected((old) => { const next = new Set(old); if (checked) next.add(path); else next.delete(path); return next; });
  const open = async (file: DownloadedFile, folder: boolean) => {
    try { await invoke("downloaded_files", { account, request: { op: "open", path: file.path, folder } }); }
    catch (e) { setError(String(e)); }
  };
  const remove = async () => {
    if (!deleting?.length || busy || working || loading) return;
    const files = deleting; setDeleting(undefined); setWorking(true); setNotice(""); setError("");
    try {
      const result = await invoke<{ deleted: string[]; errors: string[] }>("downloaded_files", { account, request: { op: "delete", files } });
      await refresh();
      setNotice(`已删除 ${result.deleted.length} 个文件。`);
      if (result.errors.length) setError(result.errors.join("；"));
    } catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  };
  const blocked = working || loading || busy;
  if (!active) return null;
  const chosen = selected.size ? filtered.filter(f => selected.has(f.path)) : [];
  const changeFilter = () => { setPage(0); setSelected(new Set()); };
  const sortLabel = (key: typeof sort.key, label: string) => (
    <TableSortLabel active={sort.key === key} direction={sort.key === key ? sort.direction : key === "name" ? "asc" : "desc"}
      onClick={() => {
        setPage(0);
        setSort({ key, direction: sort.key === key ? sort.direction === "asc" ? "desc" : "asc" : key === "name" ? "asc" : "desc" });
      }}>{label}</TableSortLabel>
  );
  const all = visible.length > 0 && visible.every(f => selected.has(f.path));
  return <><Stack gap={1} sx={{ containerType: "inline-size", flex: 1, minHeight: 0 }}>
    <Stack direction="row" gap={1} alignItems="center" sx={{ pt: 1, "@container (max-width: 400px)": { flexWrap: "wrap" } }}>
      <TextField size="small" placeholder="搜索文件名或路径" value={query} onChange={e => { setQuery(e.target.value); changeFilter(); }}
        sx={{ flex: "1 1 140px" }} slotProps={{ htmlInput: { "aria-label": "搜索文件名或路径" },
          input: { startAdornment: <InputAdornment position="start"><Search size={16} /></InputAdornment> } }} />
      <TextField select size="small" value={type} onChange={e => { setType(e.target.value as DownloadType); changeFilter(); }}
        sx={{ minWidth: 110 }} slotProps={{ select: { SelectDisplayProps: { "aria-label": "文件类型" } } }}>
        {Object.entries({ all: "全部类型", document: "文档", video: "视频", subtitle: "字幕", other: "其他" }).map(([value, label]) =>
          <MenuItem key={value} value={value}>{label}</MenuItem>)}
      </TextField>
      <IconButton aria-label="刷新" disabled={loading || working} onClick={() => void refresh()}><RefreshIcon size={17} /></IconButton>
      <IconButton aria-label="打开下载目录" title={overview?.directory}
        onClick={() => void invoke("open_save_dir").catch(e => setError(String(e)))}><FolderOpen size={18} /></IconButton>
    </Stack>
    {error && <Alert severity="error" onClose={() => setError("")} sx={{ overflow: "auto" }}>{error}</Alert>}
    {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
    {!!overview?.warnings.length && <Alert severity="warning" sx={{ overflow: "auto" }}>{overview.warnings.join("；")}</Alert>}
    {busy && <Alert severity="info">下载或导出任务进行中，完成后可删除文件。</Alert>}
    <TableContainer sx={{ flex: "1 1 auto", minHeight: 120, overflow: "auto",
      "& .MuiTableCell-root": { px: .75, py: .75 },
      "& .MuiTableCell-head": { bgcolor: "background.paper", color: "text.secondary", whiteSpace: "nowrap" },
      "& .MuiTableCell-root.check": { width: 42, px: 0 }, "& .size": { width: 96 }, "& .date": { width: 132 },
      "& .actions": { width: 78, whiteSpace: "nowrap" },
      "@container (max-width: 570px)": { "& .date": { display: "none" }, "& .size": { width: 80 } },
      "@container (max-width: 380px)": { "& .actions": { width: 40 }, "& .remove": { display: "none" } },
    }}>
      <Table stickyHeader size="small" aria-label="已下载文件列表" sx={{ tableLayout: "fixed" }}>
        <TableHead><TableRow>
          <TableCell className="check" padding="none" align="center"><Checkbox size="small" sx={{ p: .75 }} inputProps={{ "aria-label": "全选本页" }}
            checked={all} indeterminate={!all && visible.some(f => selected.has(f.path))} disabled={blocked || !visible.length}
            onChange={(_, checked) => setSelected(old => {
              const next = new Set(old);
              visible.forEach(f => checked ? next.add(f.path) : next.delete(f.path));
              return next;
            })} /></TableCell>
          <TableCell>{sortLabel("name", "文件")}</TableCell>
          <TableCell className="size" align="right">{sortLabel("size", "大小")}</TableCell>
          <TableCell className="date" align="right">{sortLabel("modifiedAt", "修改时间")}</TableCell>
          <TableCell className="actions" />
        </TableRow></TableHead>
        <TableBody>
          {visible.map(file => {
            const folder = file.relativePath.slice(0, -file.name.length).replace(/[\\/]+$/, "");
            const time = new Date(file.modifiedAt);
            return <TableRow hover key={file.path} selected={selected.has(file.path)}>
              <TableCell className="check" padding="none" align="center"><Checkbox size="small" sx={{ p: .75 }} inputProps={{ "aria-label": "选择 " + file.name }}
                checked={selected.has(file.path)} disabled={blocked} onChange={(_, checked) => changeSelection(file.path, checked)} /></TableCell>
              <TableCell>
                <ButtonBase onClick={() => void open(file, false)} title={file.path}
                  sx={{ textAlign: "left", display: "block", width: "100%", "&:hover, &:focus-visible": { color: "primary.main" } }}>
                  <Typography noWrap variant="body2" fontWeight={550}>{file.name}</Typography>
                  <Typography noWrap variant="caption" color="text.secondary" display="block">
                    {file.external ? "另存于 " + folder : folder || "下载目录"}
                  </Typography>
                </ButtonBase>
              </TableCell>
              <TableCell align="right" className="size" sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{fileSize(file.size)}</TableCell>
              <TableCell align="right" className="date" sx={{ color: "text.secondary" }} title={time.toLocaleString("zh-CN")}>
                {time.toLocaleDateString("zh-CN")}</TableCell>
              <TableCell align="right" className="actions">
                <IconButton size="small" aria-label="所在目录" onClick={() => void open(file, true)}><FolderOpen size={16}/></IconButton>
                <IconButton size="small" className="remove" aria-label="删除" disabled={blocked} sx={{ "&:hover": { color: "error.main" } }}
                  onClick={() => setDeleting([file])}><Trash2 size={16}/></IconButton>
              </TableCell>
            </TableRow>;
          })}
          {!visible.length && <TableRow><TableCell colSpan={5} align="center">
            {loading ? "正在扫描本地文件…" : error ? "读取失败，请刷新重试" : query || type !== "all" ? "没有匹配的文件" : "暂无已下载文件"}
          </TableCell></TableRow>}
        </TableBody>
      </Table>
    </TableContainer>
    <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" sx={{ minHeight: 44, flexShrink: 0 }}>
      <Typography variant="body2" color="text.secondary" sx={{ mr: "auto" }}>
        {loading ? "正在读取…" : overview && (chosen.length
          ? "已选 " + chosen.length + " 个文件，共 " + fileSize(chosen.reduce((sum, file) => sum + file.size, 0))
          : filtered.length + " 个文件，共 " + fileSize(filtered.reduce((sum, file) => sum + file.size, 0)))}
      </Typography>
      {!!chosen.length && <>
        <Button size="small" onClick={() => setSelected(new Set())}>取消选择</Button>
        <Button size="small" color="error" disabled={blocked} onClick={() => setDeleting(chosen)}>删除所选</Button>
      </>}
      {filtered.length > 50 && <TablePagination component="div" count={filtered.length} page={page} onPageChange={(_, next) => setPage(next)}
        rowsPerPage={50} rowsPerPageOptions={[50]} labelDisplayedRows={({ from, to, count }) => from + "–" + to + " / " + count}
        sx={{ ml: "auto", "& .MuiTablePagination-toolbar": { p: 0, minHeight: 36 }, "& .MuiTablePagination-actions": { ml: .5 } }} />}
    </Stack>
  </Stack>
  <Dialog open={!!deleting} onClose={() => setDeleting(undefined)} fullWidth maxWidth="sm"><DialogTitle>删除本地文件</DialogTitle><DialogContent><Stack spacing={1}>
    <Typography>将永久删除 {deleting?.length ?? 0} 个本地文件，共 {fileSize(deleting?.reduce((sum, f) => sum + f.size, 0) ?? 0)}。此操作无法撤销。</Typography>
    <Stack gap={1} sx={{ overflow: "auto", maxHeight: "42vh" }}>
      {deleting?.map(f => <Typography key={f.path} variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>{f.path}</Typography>)}
    </Stack>
  </Stack></DialogContent><DialogActions><Button onClick={() => setDeleting(undefined)}>取消</Button><Button color="error" disabled={blocked} onClick={() => void remove()}>确认删除</Button></DialogActions></Dialog>
  </>;
}
