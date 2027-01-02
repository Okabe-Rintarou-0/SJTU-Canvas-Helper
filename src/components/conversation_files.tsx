import { useContextBack } from "../lib/split_context";
import { UploadIcon } from "../lib/action_icons";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Badge, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  ListItemButton, Menu, MenuItem, Portal, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import { ArrowUp, CheckCheck, ChevronRight, Folder, FolderOpen, FolderPlus, FolderUp, GraduationCap, GitCompare, MoreHorizontal, RotateCcw, Trash2, X } from "lucide-react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { renderFileNameIcon } from "../lib/utils";
import { fileSize } from "../lib/downloads";
import { useAppMessage } from "../lib/message";
import { child, leaf, parent, useWorkspaceFiles, type Change, type Entry, type Scope } from "../lib/workspace_files";
import type { FileLinks } from "./agent_citations";
import type { WorkspaceFile } from "./workspace_reader";

type CourseMaterial = { id: number; display_name: string; size: number };
type FileChoice = { file: Entry; open: () => void };
type Edit = { file?: Entry; name: string; folder: string };
type View = "files" | "changes" | "trash";
type Mutation = { destination?: string; expected?: string; path?: string };

export default function ConversationFiles({ onBrowse, workspace: scope, courseName, target, loading, onFiles, onLinks, onOpenFile, onMention }: {
  onBrowse?: () => void;
  onOpenFile: (file: WorkspaceFile) => void;
  onMention?: (name: string) => void;
  onFiles: (id: string, present: boolean) => void;
  onLinks: (links: FileLinks | undefined) => void;
  courseName?: string; workspace: Scope; target: RefObject<HTMLElement | null>; loading: boolean;
}) {
  const [notify] = useAppMessage();
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [choices, setChoices] = useState<FileChoice[]>();
  const [over, setOver] = useState(false);
  const [view, setView] = useState<View>("files");
  const [path, setPath] = useState("");
  const [materials, setMaterials] = useState<CourseMaterial[]>();
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Edit>();
  const [menu, setMenu] = useState<{ element: HTMLElement; file: Entry }>();
  const [recycled, setRecycled] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const { account, conversationId, workspaceCourseId } = scope;
  const workspace = useMemo(() => ({ account, conversationId, workspaceCourseId }), [account, conversationId, workspaceCourseId]);
  const { files, changes, error, acknowledge, refresh } = useWorkspaceFiles(workspace, !!anchor, loading, onFiles);
  const desktop = "__TAURI_INTERNALS__" in window;
  const windows = /Windows/i.test(navigator.userAgent);
  const drag = useRef<{ x: number; y: number; started?: boolean } | null>(null);
  const folder = path && files?.some(f => f.directory && f.name === path) ? path : "";
  const directories = useMemo(() => files?.filter(f => f.directory) ?? [], [files]);
  const visible = useMemo(() => files?.filter(f => parent(f.name) === folder) ?? [], [files, folder]);
  const count = files ? files.length - directories.length : 0;
  const root = courseName || "工作区";
  const close = () => {
    setAnchor(undefined);
    setMenu(undefined);
    setView("files");
    anchor?.focus({ preventScroll: true });
  };

  const modify = useCallback(async (action: string, name = "", params: Mutation = {}) => {
    await invoke("conversation_files", { workspace, action, name, ...params });
  }, [workspace]);

  const perform = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); }
    catch (e) { notify.error(String(e)); }
    finally { setBusy(false); void refresh(); }
  }, [notify, refresh]);

  const importFiles = useCallback((paths?: string[], directory = false) => perform(async () => {
    const selection = paths ?? await open({ multiple: true, directory, recursive: directory });
    if (!selection?.length) return;
    let imported = 0;
    const errors: string[] = [];
    for (const source of selection) {
      try { await modify("import", folder, { path: source }); imported++; }
      catch (e) { errors.push(String(e)); }
    }
    if (errors.length) notify.error(`已导入 ${imported} 项，${errors.length} 项失败 · ${errors[0]}`);
    else notify.success(`已导入 ${imported} 项到${folder || root}`);
  }), [perform, modify, folder, root, notify]);

  useEffect(() => {
    if (!desktop || loading || busy || view !== "files" || edit || menu || choices || materials) return;
    let alive = true;
    const unsubscribe = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!alive) return;
      if (payload.type === "leave") return setOver(false);
      const element = document.elementFromPoint(payload.position.x / devicePixelRatio, payload.position.y / devicePixelRatio);
      const hit = !!element && (anchor ? !!panel.current?.contains(element) : !!target.current?.contains(element));
      setOver(hit && payload.type !== "drop");
      if (hit && payload.type === "drop") void importFiles(payload.paths);
    }).catch(() => undefined);
    return () => { alive = false; setOver(false); void unsubscribe.then(remove => remove?.()); };
  }, [desktop, target, loading, busy, view, edit, menu, choices, materials, importFiles, anchor]);

  const trashOpen = view === "trash";
  useEffect(() => {
    if (!trashOpen) return;
    let active = true;
    setRecycled([]);
    void invoke<Entry[]>("conversation_files", { workspace, action: "recycled" }).then(entries => {
      if (active) setRecycled(entries);
    }).catch(e => { if (active) notify.error(String(e)); });
    return () => { active = false; };
  }, [workspace, trashOpen, notify]);

  useContextBack(!!anchor, "会话", 40, close);
  const openFile = useCallback((file: Entry, entries: Entry[], change?: Change) => {
    if (file.directory) { setPath(file.name); return; }
    const siblings = change ? [file] : entries.filter(item => !item.directory && parent(item.name) === parent(file.name));
    setAnchor(undefined);
    setMenu(undefined);
    onOpenFile({ kind: "workspace", workspace, file, siblings, change, label: change ? change.kind + " · " + leaf(file.name) : leaf(file.name) });
  }, [workspace, onOpenFile]);

  // Resolve only known workspace files. A basename may occur in several folders.
  useEffect(() => {
    const names = new Map<string, FileChoice[]>();
    for (const file of files ?? []) {
      if (file.directory) continue;
      const item = { file, open: () => void openFile(file, files ?? []) };
      for (const name of new Set([file.name, leaf(file.name)])) {
        const group = names.get(name);
        if (group) group.push(item);
        else names.set(name, [item]);
      }
    }
    const links = new Map<string, () => void>();
    for (const [name, items] of names) {
      links.set(name, items.length === 1 ? items[0].open : () => setChoices(items));
    }
    // Exact relative paths from the filesystem must not fall back to a matching basename.
    for (const file of files ?? []) {
      if (!file.directory) links.set("./" + file.name, () => openFile(file, files ?? []));
    }
    onLinks(links);
    return () => onLinks(undefined);
  }, [files, onLinks, openFile]);

  useEffect(() => {
    if (anchor) panel.current?.focus({ preventScroll: true });
  }, [anchor]);

  function restore(file: Entry, token = file.revision) {
    void perform(async () => {
      await modify("restore", file.name, { destination: token });
      setRecycled(previous => previous.filter(f => f.revision !== token));
      notify.success("已还原 " + leaf(file.name));
    });
  }

  function trash(file: Entry) {
    setMenu(undefined);
    void perform(async () => {
      const token = crypto.randomUUID();
      await modify("trash", file.name, { destination: token, expected: file.revision });
      notify.open({ content: "已移到工作区回收区", duration: 6, action: { label: "撤销", onClick: () => restore(file, token) } });
    });
  }

  const disabled = loading || busy;
  const editPath = edit ? child(edit.folder, edit.name.trim()) : "";
  const buttons = [
    ...(workspaceCourseId ? [{ label: "从本课 Canvas 文件导入", icon: GraduationCap, click: () => void perform(async () => {
      setSearch("");
      setMaterials(await invoke<CourseMaterial[]>("list_course_files", { courseId: workspaceCourseId }));
    }) }] : []),
    { label: "导入文件", icon: UploadIcon, click: () => void importFiles() },
    { label: "导入文件夹（跳过隐藏文件、链接、敏感配置及依赖目录）", icon: FolderUp, click: () => void importFiles(undefined, true) },
    { label: "新建文件夹", icon: FolderPlus, click: () => setEdit({ folder, name: "" }) },
    { label: "打开文件夹", icon: FolderOpen, click: () => void perform(() => modify("open", folder)), always: true },
  ];
  return <>
    <Tooltip title={"工作区文件" + (changes.length ? " · " + changes.length + " 项变更" : "")}>
      <IconButton size="small" aria-label="工作区文件" aria-expanded={!!anchor} color={anchor ? "primary" : "default"}
        onClick={e => { if (anchor) close(); else { onBrowse?.(); setAnchor(e.currentTarget); } }}>
        <Badge color={changes.length ? "warning" : "primary"} badgeContent={changes.length || count} max={99} sx={{ "& .MuiBadge-badge": { fontSize: 10, minWidth: 15, height: 15, p: .25 } }}>
          <Folder size={18} />
        </Badge>
      </IconButton>
    </Tooltip>
    {over && !anchor && <Box sx={{ position: "absolute", inset: 8, zIndex: 10, border: "2px dashed", borderColor: "primary.main",
      borderRadius: 2, bgcolor: "background.paper", opacity: .94, display: "grid", placeItems: "center", pointerEvents: "none" }}>
      松开以复制到{folder || root}
    </Box>}
    {anchor && <Portal container={() => target.current!}>
      <Stack component="aside" ref={panel} aria-label="工作区文件" tabIndex={-1}
        sx={{ width: "clamp(318px, 32%, 420px)", flexShrink: 0, minHeight: 0, overflowY: "auto", bgcolor: "background.paper",
          borderLeft: 1, borderColor: "divider", outline: over ? "2px dashed" : "none", outlineOffset: -3, outlineColor: "primary.main", p: 1,
          "@container (max-width: 820px)": {
            position: "absolute", inset: 0, width: "100%", zIndex: 3, borderLeft: 0, display: "flex",
          } }} spacing={.75}
        onKeyDown={e => {
          if (edit || menu || materials || e.defaultPrevented) return;
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
          if (e.key === "Backspace") {
            e.preventDefault(); e.stopPropagation();
            if (view !== "files") setView("files"); else setPath(parent(folder));
          }
        }}>
        <Stack direction="row" alignItems="center" gap={.5} sx={{ flexWrap: "wrap" }}>
          <Typography variant="subtitle2" fontWeight={650} flex={1} pl={1} noWrap>
            {trashOpen ? "回收区" : view === "changes" ? "工作区变更" : "工作区文件"}
          </Typography>
          <Tooltip title="自上次标为已读以来的工作区变化">
            <Button size="small" startIcon={<GitCompare size={16} />} aria-pressed={view === "changes"}
              color={view === "changes" || changes.length ? "primary" : "inherit"}
              sx={{ bgcolor: view === "changes" ? "action.selected" : undefined }}
              onClick={() => setView(view === "changes" ? "files" : "changes")}>变更{changes.length ? " · " + changes.length : ""}</Button>
          </Tooltip>
          <Tooltip title="工作区回收区">
            <IconButton aria-label="工作区回收区" size="small" color={trashOpen ? "primary" : "default"}
              onClick={() => setView(trashOpen ? "files" : "trash")}><Trash2 size={16} /></IconButton>
          </Tooltip>
          <IconButton size="small" aria-label="收起文件侧栏" onClick={close}><X size={17} /></IconButton>
        </Stack>
        {error && <Typography variant="caption" color="error" sx={{ px: 1 }}>{error}</Typography>}
        {view === "files" && <>
          <Stack direction="row" alignItems="center" gap={.25} sx={{ minWidth: 0, pl: .5 }}>
            {folder && <IconButton size="small" aria-label="上一级文件夹" onClick={() => setPath(parent(folder))}><ArrowUp size={16} /></IconButton>}
            <Tooltip title={folder ? root + " / " + folder : root}>
              <Button size="small" color="inherit" onClick={() => setPath("")} sx={{ flex: 1, minWidth: 0, justifyContent: "flex-start", textTransform: "none" }}>
                <Typography variant="body2" fontWeight={600} noWrap>{leaf(folder) || root}</Typography>
              </Button>
            </Tooltip>
            {buttons.map(({ label, icon: Icon, click, always }) => <Tooltip key={label} title={label}>
              <span><IconButton aria-label={label} size="small" disabled={disabled && !always} onClick={click}><Icon size={16} /></IconButton></span>
            </Tooltip>)}
          </Stack>
          <Box sx={{ flex: 1, minHeight: 100, overflowY: "auto" }}>
            {visible.map(file => <Stack key={file.name} direction="row" alignItems="center"
              sx={{ borderRadius: 1, "&:hover, &:focus-within": { bgcolor: "action.hover" } }}>
              <ListItemButton title={file.name} sx={{ borderRadius: 1, gap: 1, px: 1, minWidth: 0, "&:hover": { bgcolor: "transparent" } }}
                onPointerDown={e => {
                  drag.current = null;
                  if (file.directory || !windows || e.button !== 0 || e.pointerType !== "mouse") return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { x: e.clientX, y: e.clientY };
                }}
                onPointerMove={e => {
                  const start = drag.current;
                  if (!start || start.started || !(e.buttons & 1) || Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
                  start.started = true;
                  e.currentTarget.releasePointerCapture(e.pointerId);
                  void invoke("start_canvas_drag", { payload: { kind: "workspace", workspace, name: file.name }, moves: new Channel() })
                    .catch(e => notify.error(String(e)));
                }}
                onClick={e => { if (!e.detail || !drag.current?.started) void openFile(file, visible); }}>
                {file.directory ? <Folder size={17} /> : renderFileNameIcon(file.name, 17)}
                <Typography variant="body2" noWrap sx={{ flex: 1 }}>{leaf(file.name)}</Typography>
                {file.directory ? <ChevronRight size={15} /> : <Typography variant="caption" color="text.secondary">{fileSize(file.size)}</Typography>}
              </ListItemButton>
              <IconButton size="small" aria-label={leaf(file.name) + " 的操作"} onClick={e => setMenu({ element: e.currentTarget, file })}>
                <MoreHorizontal size={17} />
              </IconButton>
            </Stack>)}
            {!visible.length && <Typography variant="body2" color="text.secondary" align="center" py={2}>
              {!files ? (error ? null : "正在读取文件…") : "拖入文件或文件夹，或从上方导入"}
            </Typography>}
          </Box>
        </>}
        {trashOpen && <Box sx={{ flex: 1, minHeight: 100, overflowY: "auto" }}>
          {recycled.length ? recycled.map(file => <Stack direction="row" key={file.revision} alignItems="center" sx={{ pl: 1 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography title={file.name} variant="body2" noWrap>{file.name}</Typography>
              <Typography variant="caption" color="text.secondary">{new Date(file.modified).toLocaleString()}</Typography>
            </Box>
            <Button size="small" startIcon={<RotateCcw size={15} />} disabled={disabled} onClick={() => restore(file)}>还原</Button>
          </Stack>) : <Typography variant="body2" color="text.secondary" align="center" py={2}>回收区为空</Typography>}
        </Box>}
        {view === "changes" && <>
          <Stack direction="row" alignItems="center" px={1}>
            <Typography variant="caption" color="text.secondary" flex={1}>未读文件变更</Typography>
            {!!changes.length && <Button size="small" startIcon={<CheckCheck size={15} />} onClick={acknowledge}>标为已读</Button>}
          </Stack>
          <Box sx={{ flex: 1, minHeight: 100, overflowY: "auto" }}>
            {changes.length ? changes.map(item => <ListItemButton key={item.entry.name} title={item.entry.name} onClick={() => void openFile(item.entry, [], item)}
              sx={{ gap: 1, px: 1, borderRadius: 1 }}>
              <Typography variant="caption" color={item.kind === "新增" ? "success.main" : item.kind === "修改" ? "info.main" : "error.main"}>{item.kind}</Typography>
              <Typography variant="body2" noWrap flex={1}>{item.entry.name}</Typography>
              <ChevronRight size={15} />
            </ListItemButton>) : <Typography variant="body2" color="text.secondary" align="center" py={2}>暂无文件变更</Typography>}
          </Box>
        </>}
      </Stack>
    </Portal>}
    {menu && <Menu open disableScrollLock anchorEl={menu.element} onClose={() => setMenu(undefined)}>
      {onMention && !menu.file.directory && <MenuItem disabled={loading} onClick={() => {
        onMention(menu.file.name);
        close();
      }}>在会话中引用</MenuItem>}
      {!menu.file.directory && <MenuItem onClick={() => {
        setMenu(undefined);
        void perform(() => modify("export", menu.file.name, { expected: menu.file.revision }));
      }}>另存为…</MenuItem>}
      <MenuItem disabled={disabled} onClick={() => {
        setMenu(undefined);
        setEdit({ file: menu.file, folder: parent(menu.file.name), name: leaf(menu.file.name) });
      }}>重命名或移动…</MenuItem>
      <MenuItem disabled={disabled} onClick={() => trash(menu.file)} sx={{ color: "error.main" }}>移到回收区</MenuItem>
    </Menu>}
    {choices && <Dialog open disableScrollLock onClose={() => setChoices(undefined)} fullWidth maxWidth="xs">
      <DialogTitle>选择要打开的文件</DialogTitle>
      <DialogContent>
        {choices.map(item => <ListItemButton key={item.file.name} sx={{ gap: 1.25, borderRadius: 1 }}
          onClick={() => { setChoices(undefined); item.open(); }}>
          {renderFileNameIcon(item.file.name, 18)}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{item.file.name}</Typography>
            <Typography variant="caption" color="text.secondary">
              {fileSize(item.file.size)} · {new Date(item.file.modified).toLocaleString()}
            </Typography>
          </Box>
        </ListItemButton>)}
      </DialogContent>
      <DialogActions><Button onClick={() => setChoices(undefined)}>取消</Button></DialogActions>
    </Dialog>}
    {materials && <Dialog open disableScrollLock onClose={() => setMaterials(undefined)} fullWidth maxWidth="sm">
      <DialogTitle>从「{root}」导入</DialogTitle>
      <DialogContent>
        <TextField size="small" fullWidth placeholder="搜索课程文件" value={search} autoFocus
          inputProps={{ "aria-label": "搜索课程文件" }} onChange={e => setSearch(e.target.value)} />
        <Typography variant="caption" color="text.secondary" display="block" my={1}>
          保存到 {root}{folder && " / " + folder} · 上限 32 MB · 保留已有同名文件
        </Typography>
        <Box sx={{ height: "min(45vh, 360px)", overflowY: "auto" }}>
          {materials.filter(file => file.display_name.toLowerCase().includes(search.trim().toLowerCase())).map(file =>
            <ListItemButton key={file.id} disabled={busy || file.size > 32 * 1024 * 1024}
              sx={{ gap: 1, px: 1, borderRadius: 1 }} onClick={() => void perform(async () => {
                await invoke("conversation_files", { workspace, action: "import_course", fileId: file.id, name: folder });
                setMaterials(undefined);
                notify.success("已导入 " + file.display_name);
              })}>
              {renderFileNameIcon(file.display_name, 17)}
              <Typography variant="body2" sx={{ flex: 1, overflowWrap: "anywhere" }}>{file.display_name}</Typography>
              <Typography variant="caption" color="text.secondary">{fileSize(file.size)}</Typography>
            </ListItemButton>)}
          <Typography variant="body2" color="text.secondary" align="center" sx={{ display: "none", "&:first-child": { display: "block" }, py: 3 }}>
            未找到课程文件
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions><Button onClick={() => setMaterials(undefined)}>关闭</Button></DialogActions>
    </Dialog>}
    {edit && <Dialog open disableScrollLock onClose={() => setEdit(undefined)} fullWidth maxWidth="xs">
      <Box component="form" onSubmit={e => {
        e.preventDefault();
        if (!edit.name.trim() || /[\\/]/.test(edit.name) || disabled) return;
        void perform(async () => {
          if (edit.file) await modify("move", edit.file.name, { destination: editPath, expected: edit.file.revision });
          else await modify("mkdir", editPath);
          setEdit(undefined);
          setPath(edit.folder);
        });
      }}>
        <DialogTitle>{edit.file ? "重命名或移动" : "新建文件夹"}</DialogTitle>
        <DialogContent>
          <TextField label="名称" fullWidth autoFocus size="small" margin="normal" value={edit.name}
            onChange={e => setEdit({ ...edit, name: e.target.value })} onFocus={e => e.target.select()} />
          <TextField select label="位置" fullWidth size="small" margin="normal" value={edit.folder}
            onChange={e => setEdit({ ...edit, folder: e.target.value })} SelectProps={{ native: true }} InputLabelProps={{ shrink: true }}>
            <option value="">{root} /</option>
            {directories.filter(d => !edit.file || (d.name !== edit.file.name && !d.name.startsWith(edit.file.name + "/")))
              .map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setEdit(undefined)}>取消</Button>
          <Button type="submit" disabled={disabled || !edit.name.trim() || /[\\/]/.test(edit.name) || edit.file?.name === editPath}>
            {edit.file ? "保存" : "创建"}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>}
  </>;
}
