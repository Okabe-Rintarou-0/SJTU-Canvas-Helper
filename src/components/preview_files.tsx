import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Box, Button, ButtonBase, InputBase, Stack, Typography } from "@mui/material";
import { ArrowUp, ChevronDown, ChevronRight, Folder, PanelLeft, Search } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { File, Folder as Directory } from "../lib/model";
import type { ScopedFile } from "../lib/file_sync";
import { samePreviewFile } from "../lib/preview_format";
import { renderFileNameIcon } from "../lib/utils";
import { PreviewButton } from "./preview_controls";

const byName = new Intl.Collator("zh-CN", { numeric: true });
type Listing = { files: File[]; children: Directory[] };
export type PreviewLibrary = Listing & {
  current: number; folders: Directory[]; select: (file: File, group: File[]) => void;
};
type Navigation = { items: File[]; index: number; step: (step: number) => void };

export default function PreviewFiles({ navigation, library, courseId, close, hidden }: {
  hidden?: boolean;
  navigation: Navigation; library?: PreviewLibrary; courseId?: number; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState(library?.current);
  const [cache, setCache] = useState<Map<number, Listing>>(new Map());
  const [index, setIndex] = useState<ScopedFile[]>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(false);
  const currentLink = useRef<HTMLButtonElement>(null);
  const known = useMemo(() => {
    const byId = new Map(library?.folders.map(f => [f.id, f]));
    for (const entry of cache.values()) for (const child of entry.children) byId.set(child.id, child);
    return byId;
  }, [cache, library?.folders]);
  const here = folder ? known.get(folder) : undefined;
  const listing = folder === library?.current ? library : folder ? cache.get(folder) : undefined;
  const selected = navigation.items[navigation.index];
  const keyword = query.trim().toLocaleLowerCase();
  const paths = useMemo(() => new Map(index?.map(entry => [entry.file, entry.relativeFolder])), [index]);
  const inScope = !!keyword && !!index;
  const [expanded, setExpanded] = useState(new Set<number>());
  const [failed, setFailed] = useState(new Set<number>());
  const pending = useRef(new Set<number>());
  const fetchListing = (folderId: number) => {
    if (pending.current.has(folderId) || folderId === library?.current || cache.has(folderId)) return;
    pending.current.add(folderId);
    setFailed(old => { const next = new Set(old); next.delete(folderId); return next; });
    void Promise.all([invoke<File[]>("list_folder_files", { folderId }), invoke<Directory[]>("list_folder_folders", { folderId })])
      .then(([files, children]) => setCache(old => new Map(old).set(folderId, {
        files: files.sort((a,b) => byName.compare(a.display_name, b.display_name)),
        children: children.sort((a,b) => byName.compare(a.name, b.name)),
      })))
      .catch(() => setFailed(old => new Set(old).add(folderId)))
      .finally(() => pending.current.delete(folderId));
  };
  const toggle = (id: number) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else { next.add(id); fetchListing(id); }
    setExpanded(next);
  };
  useEffect(() => {
    const button = currentLink.current;
    const parent = button?.parentElement;
    if (button && parent && (button.offsetTop < parent.scrollTop || button.offsetTop + button.offsetHeight > parent.scrollTop + parent.clientHeight))
      parent.scrollTop = button.offsetTop - parent.clientHeight / 2;
  }, [selected, folder, keyword, hidden]);
  const enter = (id: number) => { setQuery(""); setError(false); if (folder) setExpanded(old => new Set(old).add(folder)); setFolder(id); fetchListing(id); };
  const searchAll = async () => {
    setSearching(true);
    try { setIndex(await invoke<ScopedFile[]>("list_scope_files", { courseId })); }
    catch { setError(true); }
    finally { setSearching(false); }
  };
  const row = { textAlign: "left", width: "100%", justifyContent: "flex-start", gap: 1, p: 1, borderRadius: 1.5,
    "&:hover, &:focus-visible": { bgcolor: "action.hover" }, "&[aria-current]": { color: "primary.main", bgcolor: "action.selected" } };
  if (hidden) return null;
  const entries: ReactNode[] = [];
  const visit = (id: number | undefined, group: Listing | undefined, depth: number) => {
    const pl = 1 + Math.min(depth, 6) * 1.75;
    if (!group) {
      entries.push(id && failed.has(id)
        ? <Button key={id} size="small" onClick={() => fetchListing(id)}>读取失败，重试</Button>
        : <Typography key={id} pl={pl} variant="caption" color="text.secondary">正在读取目录…</Typography>);
      return;
    }
    if (depth && !keyword && !group.children.length && !group.files.length)
      entries.push(<Typography key={"empty-" + id} pl={pl} variant="caption" color="text.secondary">空文件夹</Typography>);
    for (const child of group.children) {
      const open = expanded.has(child.id);
      if (keyword && !open && !child.name.toLocaleLowerCase().includes(keyword)) continue;
      const Chevron = open ? ChevronDown : ChevronRight;
      entries.push(<ButtonBase key={"folder-" + child.id} sx={{ ...row, pl, gap: .5, "& svg": { flexShrink: 0 } }}
        aria-expanded={open} onClick={() => toggle(child.id)}>
        <Chevron size={13}/><Folder size={16}/><Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{child.name}</Typography>
      </ButtonBase>);
      if (open && depth < 64) visit(child.id, child.id === library?.current ? library : cache.get(child.id), depth + 1);
    }
    const files = keyword ? group.files.filter(item => item.display_name.toLocaleLowerCase().includes(keyword)) : group.files;
    files.forEach((item, i) => {
      const active = samePreviewFile(item, selected);
      const path = inScope ? paths.get(item) : undefined;
      entries.push(<ButtonBase key={"file-" + id + "-" + (item.uuid || item.url || i)} title={item.display_name}
        ref={active ? currentLink : undefined} aria-current={active ? "true" : undefined} sx={{ ...row, pl }} onClick={event => {
          if (event.currentTarget.closest("nav")!.parentElement!.clientWidth <= 760) close();
          if (active) return;
          if (library) library.select(item, files);
          else navigation.step(navigation.items.indexOf(item) - navigation.index);
        }}>
        {renderFileNameIcon(item.display_name, 16, item.mime_class)}
        <Typography component="span" variant="body2" sx={{ overflowWrap: "anywhere" }}>{item.display_name}
          {path && <Typography component="span" display="block" variant="caption" color="text.secondary">{path}</Typography>}
        </Typography>
      </ButtonBase>);
    });
  };
  visit(folder, inScope ? { files: index!.map(i => i.file), children: [] }
    : library ? listing : { files: navigation.items, children: [] }, 0);
  return <Stack component="nav" aria-label="文件列表" sx={{
    width: "clamp(210px, 22%, 296px)", flexShrink: 0, bgcolor: "background.paper", borderRight: 1,
    borderColor: "divider", "@container (max-width: 760px)": { position: "absolute", inset: "0 auto 0 0", zIndex: 5, boxShadow: 4 },
  }}>
    <Stack direction="row" alignItems="center" sx={{ pl: 1.25, pr: 1, py: 1 }}>
      {here?.parent_folder_id && <PreviewButton label="上一级文件夹" onClick={() => enter(here.parent_folder_id!)}><ArrowUp /></PreviewButton>}
      <Typography noWrap flex={1} variant="subtitle2" title={here?.full_name}>{inScope ? "全部文件夹" : here?.name === "course files" ? "课程文件" : here?.name || "文件列表"}</Typography>
      <PreviewButton label="收起文件列表" onClick={close}><PanelLeft /></PreviewButton>
    </Stack>
    <InputBase type="search" placeholder="搜索文件名" value={query} inputProps={{ "aria-label": "搜索文件名" }}
      onChange={event => { setQuery(event.target.value); setError(false); }}
      startAdornment={<Search size={15}/>} sx={{ mx: 1, mb: 1, px: 1, gap: 1, fontSize: 13, bgcolor: "action.hover", borderRadius: 1.5 }} />
    {library && keyword && !index && <Button disabled={searching} size="small" onClick={searchAll}>{searching ? "正在搜索…" : "搜索全部文件夹"}</Button>}
    <Box sx={{ position: "relative", overflowY: "auto", px: .75, pb: 1 }}>
      {error && <Typography p={1} variant="body2" color="error">无法读取文件列表</Typography>}
      {entries}
      {!entries.length && !error && <Typography p={1} variant="body2" color="text.secondary">{keyword ? "未找到匹配文件" : "空文件夹"}</Typography>}
    </Box>
  </Stack>;
}
