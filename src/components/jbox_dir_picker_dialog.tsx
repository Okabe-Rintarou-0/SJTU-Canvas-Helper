
import { invoke } from "@tauri-apps/api/core";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import {
  Alert, Box, Breadcrumbs, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  List, ListItemButton, ListItemIcon, ListItemText, Stack, TextField, Typography,
} from "@mui/material";
import { useEffect, useId, useState } from "react";
import { joinCloudPath } from "../lib/file_sync";

interface Entry {
  name: string;
  type: string;
  path: string;
}

interface DirectoryBrowse {
  path: string;
  requestedPath: string;
  fellBack: boolean;
  entries: Entry[];
}

export default function JBoxDirPickerDialog({ initialPath = "", close, select }: {
  initialPath?: string;
  close: () => void;
  select: (path: string) => void | Promise<unknown>;
}) {
  const titleId = useId();
  const [path, setPath] = useState(initialPath);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState<string>();
  const [request, setRequest] = useState(() => ({ path: initialPath, fallbackToAncestor: !!initialPath }));
  const [missingPath, setMissingPath] = useState<string>();
  const parts = path.split("/").filter(Boolean);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    async function load() {
      const response = request.fallbackToAncestor
        ? await invoke<DirectoryBrowse>("browse_jbox_directory", request)
        : { path: request.path, entries: await invoke<Entry[]>("list_jbox_directory", { path: request.path }) };
      if (current) {
        setPath(response.path);
        setEntries(response.entries.filter(({ type }) => type === "dir" || type === "directory"));
        if ("fellBack" in response && response.fellBack) setMissingPath(response.requestedPath);
      }
    }
    void load().catch((reason) => {
      if (current) { setEntries([]); setError(String(reason)); }
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [request]);

  function loadDirectory(path: string) {
    setPath(path);
    setMissingPath(undefined);
    setLoading(true);
    setRequest({ path, fallbackToAncestor: false });
  }

  async function createDirectory() {
    const name = newName?.trim();
    if (!name) return;
    if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
      setError("文件夹名称不能包含路径分隔符");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const nextPath = joinCloudPath(path, name);
      await invoke("create_jbox_directory", { path: nextPath });
      setNewName(undefined);
      loadDirectory(nextPath);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function selectDirectory() {
    setBusy(true);
    try { await select(path); close(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open onClose={busy ? undefined : close} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <DialogTitle id={titleId}>选择交大云盘目录</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Breadcrumbs aria-label="云盘目录路径">
            <Button disabled={busy || loading} size="small" onClick={() => loadDirectory("")}>云盘根目录</Button>
            {parts.map((part, index) => (
              <Button disabled={busy || loading} size="small" key={index} onClick={() => loadDirectory(parts.slice(0, index + 1).join("/"))}>{part}</Button>
            ))}
          </Breadcrumbs>
          {missingPath && <Alert severity="info">目录「{missingPath}」尚未在云盘创建，已定位到最近的已有目录</Alert>}
          {error && <Alert severity="error" action={<Button size="small" onClick={() => loadDirectory(path)}>重试</Button>}>{error}</Alert>}
          {loading ? <Box sx={{ py: 2, px: 1 }}><CircularProgress size={22} aria-label="正在加载云盘目录" /></Box> :
            entries.length ? <List dense sx={{ maxHeight: 280, overflow: "auto" }}>
              {entries.map((entry) => (
                <ListItemButton key={entry.path} disabled={busy} onClick={() => loadDirectory(entry.path)}>
                  <ListItemIcon><FolderOpenRoundedIcon fontSize="small" /></ListItemIcon>
                  <ListItemText primary={entry.name} />
                </ListItemButton>
              ))}
            </List> : !error && <Typography color="text.secondary" variant="body2">此目录没有子目录</Typography>}
          {newName !== undefined && (
            <Stack component="form" direction="row" spacing={1} onSubmit={(event) => { event.preventDefault(); void createDirectory(); }}>
              <TextField autoFocus fullWidth size="small" label="新文件夹名称" value={newName} onChange={(event) => setNewName(event.target.value)} />
              <Button type="submit" disabled={busy || !newName.trim()}>创建</Button>
              <Button onClick={() => setNewName(undefined)}>取消新建</Button>
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button sx={{ mr: "auto" }} disabled={busy || loading || newName !== undefined} onClick={() => setNewName("")}>新建文件夹</Button>
        <Button disabled={busy} onClick={close}>取消</Button>
        <Button variant="contained" disabled={busy || loading || !!error} onClick={() => void selectDirectory()}>选择此目录</Button>
      </DialogActions>
    </Dialog>
  );
}
