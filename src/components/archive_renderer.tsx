import { generatedPreviewFile, type PreviewRendererProps } from "../lib/preview_format";
import { blobBytes, fetchPreviewBytes } from "../lib/preview_bytes";
import ArticleRoundedIcon from "@mui/icons-material/ArticleRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import FolderRoundedIcon from "@mui/icons-material/FolderRounded";
import { Box, CircularProgress, Divider, InputBase, List, ListItemButton, Stack, Typography } from "@mui/material";
import { Archive } from "libarchive.js";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useAppMessage } from "../lib/message";
import { LOG_LEVEL_ERROR } from "../lib/model";
import { consoleLog, formatSize, renderFileNameIcon } from "../lib/utils";
import { ARCHIVE_ENTRY_LIMIT, readZipDirectory } from "../lib/zip_preview";
import { PreviewErrorContext } from "./preview_error";
import { FilePreviewContext } from "./preview_pdf_question";
import { FilePreviewContent } from "./preview_modal";
import PreviewUnavailable from "./preview_unavailable";

type EntryReader = { size: number; extract: () => Promise<File> };
type ArchiveNode = { name: string; path: string; children?: ArchiveNode[]; size?: number };
type Selection = { path: string; file: ReturnType<typeof generatedPreviewFile>; bytes: ArrayBuffer };
type ArchiveInstance = {
  readers: Map<string, EntryReader>;
  cache: Map<string, Selection>;
  extracting: Map<string, Promise<Selection>>;
  retained: number;
  signal: AbortSignal;
};

async function readEntry(opened: ArchiveInstance, path: string, reader: EntryReader) {
  const cached = opened.cache.get(path);
  if (cached) {
    opened.cache.delete(path);
    opened.cache.set(path, cached);
    return cached;
  }
  const pending = opened.extracting.get(path);
  if (pending) return pending;
  const tooLarge = "文件过大（超过 64 MB）";
  if (reader.size > ARCHIVE_ENTRY_LIMIT) throw new Error(tooLarge);
  const load = (async () => {
    const entry = await reader.extract();
    opened.signal.throwIfAborted();
    if (entry.size > ARCHIVE_ENTRY_LIMIT) throw new Error(tooLarge);
    const bytes = await blobBytes(entry);
    opened.signal.throwIfAborted();
    const name = path.split("/").pop() || entry.name;
    const file = generatedPreviewFile(name, "", bytes.byteLength);
    file.uuid = path;
    file["content-type"] ||= entry.type;
    const selected = { path, file, bytes };
    // Keep recently viewed entries, never every decompressed file in the archive.
    for (const [key, previous] of opened.cache) {
      if (opened.retained + bytes.byteLength <= ARCHIVE_ENTRY_LIMIT && opened.cache.size < 32) break;
      opened.retained -= previous.bytes.byteLength;
      opened.cache.delete(key);
    }
    opened.cache.set(path, selected);
    opened.retained += bytes.byteLength;
    return selected;
  })();
  opened.extracting.set(path, load);
  try { return await load; }
  finally { opened.extracting.delete(path); }
}

const archiveWorkerUrl = new URL("libarchive.js/dist/worker-bundle.js", import.meta.url).toString();

function* archiveEntries(root: object, parent = ""): Generator<{ path: string; reader?: EntryReader }> {
  for (const [name, entry] of Object.entries(root)) {
    const path = parent + "/" + name;
    if (typeof entry.extract === "function") yield { path, reader: entry };
    else {
      yield { path };
      yield* archiveEntries(entry, path);
    }
  }
}

function buildTree(entries: Iterable<{ path: string; reader?: EntryReader }>) {
  const tree: ArchiveNode[] = [];
  const directories = new Map<string, ArchiveNode[]>([["", tree]]);
  const readers = new Map<string, EntryReader>();
  for (const { path, reader } of entries) {
    const parts = path.split("/").filter(Boolean);
    if (!parts.length || parts.some((part) => part === "node_modules" || part === "." || part === "..")) continue;
    const name = reader ? parts.pop()! : undefined;
    let parent = "";
    let siblings = tree;
    for (const part of parts) {
      parent += "/" + part;
      let children = directories.get(parent);
      if (!children) {
        children = [];
        directories.set(parent, children);
        siblings.push({ name: part, path: parent, children });
      }
      siblings = children;
    }
    if (reader && name !== undefined) {
      const filePath = parent + "/" + name;
      if (readers.has(filePath)) continue;
      readers.set(filePath, reader);
      siblings.push({ name, path: filePath, size: reader.size });
    }
  }
  for (const nodes of directories.values()) {
    nodes.sort((a, b) => Number(!a.children) - Number(!b.children) ||
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }
  return { tree, readers };
}

const ArchiveRow = memo(function ArchiveRow({ node, depth, expanded, selected, focused, onFocus, onSelect, onToggle }: {
  node: ArchiveNode;
  depth: number;
  expanded: boolean;
  selected: boolean;
  focused: boolean;
  onFocus: (path: string) => void;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}) {
  const directory = Boolean(node.children);
  const size = node.size == null ? null : formatSize(node.size);
  const FolderIcon = expanded ? FolderOpenRoundedIcon : FolderRoundedIcon;
  const Disclosure = expanded ? ExpandMoreRoundedIcon : ChevronRightRoundedIcon;
  return (
    <ListItemButton dense selected={selected}
      role="treeitem" aria-level={depth + 1} aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      aria-expanded={directory ? expanded : undefined}
      onFocus={() => onFocus(node.path)}
      onClick={() => directory ? onToggle(node.path) : onSelect(node.path)}
      sx={(theme) => ({
        height: 30, minHeight: 30, py: 0, pr: 1, pl: 0.5 + Math.min(depth, 8) * 1.35,
        gap: 0.5, borderRadius: "8px", contentVisibility: "auto", containIntrinsicSize: "auto 30px",
        transition: theme.transitions.create(["background-color", "color"], { duration: theme.transitions.duration.shortest }),
        "&.Mui-selected": {
          bgcolor: "action.selected",
          color: "primary.main",
          "&:hover": { bgcolor: "action.selected" },
        },
        "& svg": { flexShrink: 0 },
      })}>
      {directory ? <Disclosure color="action" sx={{ fontSize: 16 }} /> : <Box sx={{ width: 16, flexShrink: 0 }} />}
      {directory ? <FolderIcon color="primary" sx={{ fontSize: 16 }} /> : renderFileNameIcon(node.name, 16)}
      <Typography variant="caption" noWrap title={node.name} sx={{ flex: 1, minWidth: 0 }}
        fontWeight={directory || selected ? 650 : 400}>
        {node.name}
      </Typography>
      {size && <Typography variant="caption" color="text.secondary" sx={{ fontSize: 10, flexShrink: 0 }}>{size}</Typography>}
    </ListItemButton>
  );
});

export default function ArchiveRenderer({ document: currentDocument }: PreviewRendererProps) {
  const { uri, fileData, fileName: archiveName, fileType } = currentDocument;
  const { askNested } = useContext(FilePreviewContext) ?? {};
  const reportFailure = useContext(PreviewErrorContext);
  const [messageApi, contextHolder] = useAppMessage();
  const [tree, setTree] = useState<ArchiveNode[]>([]);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [focusedPath, setFocusedPath] = useState<string>();
  const [paneWidth, setPaneWidth] = useState<number>();
  const [selection, setSelection] = useState<Selection>();
  const [pendingPath, setPendingPath] = useState<string>();
  const [showSpinner, setShowSpinner] = useState(false);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const instance = useRef<ArchiveInstance>();
  const activePath = useRef<string>();
  const requestId = useRef(0);

  useEffect(() => {
    if (!uri && !(fileData instanceof ArrayBuffer)) return;
    const controller = new AbortController();
    const opened: ArchiveInstance = {
      readers: new Map(), cache: new Map(), extracting: new Map(), retained: 0, signal: controller.signal,
    };
    instance.current = opened;
    let archive: Awaited<ReturnType<typeof Archive.open>> | undefined;
    setLoading(true);
    setError(undefined);
    setTree([]);
    setExpanded(new Set());
    setFocusedPath(undefined);
    setSelection(undefined);
    setFilter("");
    setPendingPath(undefined);
    activePath.current = undefined;
    void (async () => {
      let reading = true;
      try {
        const bytes = fileData ?? await fetchPreviewBytes(uri, controller.signal);
        controller.signal.throwIfAborted();
        reading = false;
        let result: ReturnType<typeof buildTree> | undefined;
        if (fileType === "zip") {
          try {
            const entries = readZipDirectory(bytes);
            result = buildTree(entries.map((entry) => ({ path: entry.path, reader: entry.directory ? undefined : entry })));
          } catch {
            // Use libarchive for ZIP variants the direct index cannot read.
          }
        }
        if (!result) {
          controller.signal.throwIfAborted();
          Archive.init({ workerUrl: archiveWorkerUrl });
          const workerArchive = await Archive.open(new File([bytes], archiveName));
          if (controller.signal.aborted) {
            await workerArchive.close();
            return;
          }
          archive = workerArchive;
          result = buildTree(archiveEntries(await archive.getFilesObject()));
        }
        controller.signal.throwIfAborted();
        opened.readers = result.readers;
        const initial = new Set<string>();
        let nodes = result.tree;
        while (nodes.length === 1 && nodes[0].children) {
          initial.add(nodes[0].path);
          nodes = nodes[0].children;
        }
        setExpanded(initial);
        setTree(result.tree);
      } catch (failure) {
        if (!controller.signal.aborted) {
          consoleLog(LOG_LEVEL_ERROR, failure);
          const reason = reading
            ? "无法读取压缩包，请下载到本地查看。"
            : "无法解析压缩包，请确认文件可正常解压。";
          if (reportFailure) reportFailure(reason);
          else setError(reason);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
      instance.current = undefined;
      opened.cache.clear();
      opened.readers.clear();
      if (archive) void archive.close().catch(() => undefined);
    };
  }, [uri, fileData, archiveName, fileType, reportFailure]);

  const select = useCallback(async (path: string) => {
    const opened = instance.current;
    const reader = opened?.readers.get(path);
    if (!opened || !reader || activePath.current === path) return;
    activePath.current = path;
    const id = ++requestId.current;
    const currentRequest = () => instance.current === opened && id === requestId.current;
    setShowSpinner(false);
    setPendingPath(path);
    try {
      const result = await readEntry(opened, path, reader);
      if (currentRequest()) setSelection(result);
    } catch (failure) {
      if (!currentRequest()) return;
      activePath.current = undefined;
      consoleLog(LOG_LEVEL_ERROR, failure);
      messageApi.error("文件解压失败：" + (failure instanceof Error ? failure.message : String(failure)));
    } finally {
      if (currentRequest()) setPendingPath(undefined);
    }
  }, [messageApi]);

  useEffect(() => {
    if (!pendingPath) return;
    const timer = window.setTimeout(() => setShowSpinner(true), 120);
    return () => window.clearTimeout(timer);
  }, [pendingPath]);

  const toggleExpanded = useCallback((path: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const visibleRows = useMemo(() => {
    const rows: { node: ArchiveNode; depth: number }[] = [];
    const term = filter.trim().toLowerCase();
    const append = (nodes: ArchiveNode[], depth: number) => {
      for (const node of nodes) {
        if (!term || (!node.children && node.path.toLowerCase().includes(term))) rows.push({ node, depth: term ? 0 : depth });
        if (node.children && (term || expanded.has(node.path))) append(node.children, depth + 1);
      }
    };
    append(tree, 0);
    return rows;
  }, [tree, expanded, filter]);
  const handleTreeKeys = (event: KeyboardEvent) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=treeitem]")];
    const index = items.indexOf(event.target as HTMLElement);
    const row = visibleRows[index];
    if (!row) return;
    let next = index;
    switch (event.key) {
      case "ArrowDown": next++; break;
      case "ArrowUp": next--; break;
      case "ArrowRight":
        if (row.node.children && !expanded.has(row.node.path)) toggleExpanded(row.node.path);
        else if (visibleRows[index + 1]?.depth === row.depth + 1) next++;
        break;
      case "ArrowLeft":
        if (row.node.children && expanded.has(row.node.path)) toggleExpanded(row.node.path);
        else if (row.depth > 0) {
          next = index - 1;
          while (visibleRows[next]?.depth >= row.depth) next--;
        }
        break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  };

  const tabPath = visibleRows.some(({ node }) => node.path === focusedPath) ? focusedPath : visibleRows[0]?.node.path;

  if (loading) return <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}><CircularProgress aria-label="正在解析压缩包" /></Box>;
  if (error) return <PreviewUnavailable document={currentDocument} fileName={archiveName ?? ""} error={error} failed />;

  return (
    <Box sx={{ containerType: "inline-size", height: "100%", minHeight: 0, width: "100%" }}>
    <Box sx={{
      display: "grid", width: "100%", height: "100%", minHeight: 0,
      gridTemplateColumns: "min(" + (paneWidth === undefined ? "clamp(166px, 23%, 260px)" : paneWidth + "px") + ", 65%) 6px minmax(0, 1fr)",
      gridTemplateRows: "minmax(0, 1fr)",
      "@container (max-width: 580px)": {
        gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(104px, 34%) minmax(0, 1fr)",
        "& > [role=separator]": { display: "none" },
      },
    }}>
      {contextHolder}
      <Stack sx={{ minHeight: 0, minWidth: 0, bgcolor: "background.default" }}>
        <Stack direction="row" alignItems="center" sx={{ px: 1.5, py: 0.5, minHeight: 40, flexShrink: 0 }}>
          <InputBase placeholder="搜索压缩包目录" inputProps={{ "aria-label": "搜索压缩包目录" }}
            value={filter} onChange={event => setFilter(event.target.value)}
            onKeyDown={event => { if (event.key === "Escape" && filter) { event.stopPropagation(); setFilter(""); } }}
            sx={{ fontSize: 13, width: "100%" }} />
        </Stack>
        <Divider />
        {tree.length ? (
          <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", p: 0.75 }}>
            <List disablePadding role="tree" aria-label="压缩包目录" onKeyDown={handleTreeKeys}>
              {!visibleRows.length && <Typography variant="caption" sx={{ px: 1 }}>未找到文件</Typography>}
              {visibleRows.map(({ node, depth }) => (
                <ArchiveRow key={node.path + (node.children ? "/" : "")} node={node} depth={depth}
                  expanded={expanded.has(node.path)} selected={(pendingPath ?? selection?.path) === node.path}
                  focused={tabPath === node.path} onFocus={setFocusedPath} onSelect={select} onToggle={toggleExpanded} />
              ))}
            </List>
          </Box>
        ) : <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>压缩包为空</Typography>}
      </Stack>
      <Box role="separator" aria-label="调整目录宽度" aria-orientation="vertical" tabIndex={0}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const left = event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
          setPaneWidth(Math.max(144, Math.round(event.clientX - left)));
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const width = event.currentTarget.previousElementSibling?.getBoundingClientRect().width ?? 166;
          setPaneWidth(Math.max(144, width + (event.key === "ArrowLeft" ? -16 : 16)));
        }}
        sx={{
          cursor: "col-resize", touchAction: "none",
          bgcolor: "background.paper", borderLeft: 1, borderColor: "divider",
          transition: "background-color 120ms ease",
          "&:hover": { bgcolor: "action.hover" },
          "&:focus-visible": { bgcolor: "action.selected", outline: "none" },
        }} />
      <Stack sx={{ minHeight: 0, minWidth: 0, bgcolor: "background.paper" }}>
        <Box sx={{ flex: 1, minHeight: 0, position: "relative", display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <Box sx={{
            flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "auto",
            opacity: pendingPath && showSpinner ? 0.55 : 1,
            transition: "opacity 150ms ease",
          }}>
            {selection ? <FilePreviewContent key={selection.path} files={[selection.file]} sourceBytes={selection.bytes}
              onAskAboutPdf={askNested} /> : (
              <Stack spacing={1.25} sx={{ flex: 1, alignItems: "center", justifyContent: "center", p: 2 }}>
                <ArticleRoundedIcon sx={{ fontSize: 36, color: "text.secondary" }} />
                <Typography variant="body2" color="text.secondary">选择文件以预览</Typography>
              </Stack>
            )}
          </Box>
          {pendingPath && showSpinner && <Stack direction="row" spacing={0.75} alignItems="center" role="status"
            sx={{
              position: "absolute", top: 10, right: 12, px: 1.25, py: 0.5,
              bgcolor: "background.paper", border: 1, borderColor: "divider", borderRadius: "8px",
            }}>
            <CircularProgress size={14} /><Typography variant="caption" color="text.secondary">正在解压文件…</Typography>
          </Stack>}
        </Box>
      </Stack>
    </Box>
    </Box>
  );
}
