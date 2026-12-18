import type { DocRendererProps, IDocument } from "@cyntler/react-doc-viewer";
import { invoke } from "@tauri-apps/api/core";
import ArticleRoundedIcon from "@mui/icons-material/ArticleRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import FolderRoundedIcon from "@mui/icons-material/FolderRounded";
import { Box, Button, CircularProgress, Divider, List, ListItemButton, Stack, Typography } from "@mui/material";
import { Archive } from "libarchive.js";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { DownloadCourseContext } from "../lib/download_context";
import { useAppMessage } from "../lib/message";
import { LOG_LEVEL_ERROR } from "../lib/model";
import { configStore } from "../lib/store";
import { consoleLog, formatSize, renderFileNameIcon, resolveFileType } from "../lib/utils";
import { ARCHIVE_ENTRY_LIMIT, readZipDirectory } from "../lib/zip_preview";
import { PreviewErrorContext } from "./preview_error";
import {
  blobBytes,
  createPreviewBlobUrl,
  getPreviewBlob,
  isPreviewText,
  knownPreviewType,
  PREVIEW_SAMPLE_BYTES,
  revokePreviewBlobUrl,
} from "./preview_file_loader";
import PreviewUnavailable from "./preview_unavailable";
import { ArchiveSupportedRenderers } from "./renderers";

type EntryReader = { size: number; extract: () => Promise<File> };
type ArchiveNode = { name: string; path: string; children?: ArchiveNode[]; size?: number };
type Selection = { path: string; doc: IDocument; bytes: ArrayBuffer };
type ArchiveInstance = { readers: Map<string, EntryReader>; cache: Map<string, Promise<Selection>>; urls: Set<string> };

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

export default function ArchiveRenderer({ mainState }: DocRendererProps) {
  const { currentDocument, requestHeaders } = mainState;
  const uri = currentDocument?.uri;
  const fileData = currentDocument?.fileData;
  const archiveName = currentDocument?.fileName;
  const course = useContext(DownloadCourseContext);
  const [messageApi, contextHolder] = useAppMessage();
  const [tree, setTree] = useState<ArchiveNode[]>([]);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [focusedPath, setFocusedPath] = useState<string>();
  const [paneWidth, setPaneWidth] = useState<number>();
  const [selection, setSelection] = useState<Selection>();
  const [pendingPath, setPendingPath] = useState<string>();
  const [showSpinner, setShowSpinner] = useState(false);
  const [failedUri, setFailedUri] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string>();
  const instance = useRef<ArchiveInstance>();
  const activePath = useRef<string>();
  const requestId = useRef(0);

  useEffect(() => {
    if (!uri && !(fileData instanceof ArrayBuffer)) return;
    const controller = new AbortController();
    const opened: ArchiveInstance = { readers: new Map(), cache: new Map(), urls: new Set() };
    instance.current = opened;
    let archive: Awaited<ReturnType<typeof Archive.open>> | undefined;
    setLoading(true);
    setError(undefined);
    setTree([]);
    setExpanded(new Set());
    setFocusedPath(undefined);
    setSelection(undefined);
    setFailedUri(undefined);
    setPendingPath(undefined);
    activePath.current = undefined;
    void (async () => {
      let reading = true;
      try {
        let blob = fileData instanceof ArrayBuffer ? new Blob([fileData]) : getPreviewBlob(uri);
        if (!blob) {
          if (!uri) throw new Error("无法载入压缩包");
          const response = await fetch(uri, { signal: controller.signal, headers: requestHeaders });
          if (!response.ok) throw new Error("无法载入压缩包");
          blob = await response.blob();
        }
        controller.signal.throwIfAborted();
        reading = false;
        let result: ReturnType<typeof buildTree> | undefined;
        if (/\.zip$/i.test(archiveName ?? "") || currentDocument?.fileType === "zip" ||
            currentDocument?.fileType === "application/zip" || currentDocument?.fileType === "application/x-zip-compressed") {
          try {
            const entries = readZipDirectory(fileData instanceof ArrayBuffer ? fileData : await blobBytes(blob));
            result = buildTree(entries.map((entry) => ({ path: entry.path, reader: entry.directory ? undefined : entry })));
          } catch {
            // Use libarchive for ZIP variants the direct index cannot read.
          }
        }
        if (!result) {
          controller.signal.throwIfAborted();
          Archive.init({ workerUrl: archiveWorkerUrl });
          const workerArchive = await Archive.open(new File([blob], archiveName ?? "archive"));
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
          setError(reading
            ? "无法读取压缩包，请下载到本地查看。"
            : "无法解析压缩包，请确认文件可正常解压。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
      instance.current = undefined;
      opened.urls.forEach(revokePreviewBlobUrl);
      if (archive) void archive.close().catch(() => undefined);
    };
  }, [uri, fileData, archiveName, currentDocument?.fileType, requestHeaders]);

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
      let entry = opened.cache.get(path);
      if (!entry) {
        entry = (async () => {
          if (reader.size > ARCHIVE_ENTRY_LIMIT) throw new Error("文件过大（超过 64 MB）");
          const file = await reader.extract();
          const bytes = await blobBytes(file);
          const extension = resolveFileType(file.name, configStore.getState().config.data?.serve_as_plaintext);
          const type = knownPreviewType(extension, file.type, ArchiveSupportedRenderers);
          const fileType = type ?? (isPreviewText(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, PREVIEW_SAMPLE_BYTES))) ? "txt" : extension);
          const mime = file.type || (fileType === "svg" ? "image/svg+xml" : "");
          if (instance.current !== opened) throw new DOMException("Archive closed", "AbortError");
          const uri = createPreviewBlobUrl(new Blob([bytes], { type: mime }));
          opened.urls.add(uri);
          return { path, bytes, doc: { uri, fileName: file.name, fileType, fileData: bytes } };
        })();
        opened.cache.set(path, entry);
      }
      const result = await entry;
      if (currentRequest()) {
        setFailedUri(undefined);
        setSelection(result);
      }
    } catch (failure) {
      opened.cache.delete(path);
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

  const download = useCallback(async () => {
    if (!selection || downloading) return;
    setDownloading(true);
    try {
      await invoke("save_file_content", {
        content: Array.from(new Uint8Array(selection.bytes)),
        fileName: selection.doc.fileName, ...(course ? { course } : {}),
      });
      messageApi.success("下载成功", 0.5);
    } catch (failure) {
      messageApi.error("下载失败：" + String(failure));
    } finally {
      setDownloading(false);
    }
  }, [course, downloading, messageApi, selection]);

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
    const append = (nodes: ArchiveNode[], depth: number) => {
      for (const node of nodes) {
        rows.push({ node, depth });
        if (node.children && expanded.has(node.path)) append(node.children, depth + 1);
      }
    };
    append(tree, 0);
    return rows;
  }, [tree, expanded]);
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

  const selectedDoc = selection?.doc;
  const fileType = selectedDoc?.fileType;
  const Renderer = useMemo(() => {
    if (!fileType) return undefined;
    return ArchiveSupportedRenderers
      .filter((renderer) => renderer.fileTypes.includes(fileType))
      .reduce<typeof ArchiveSupportedRenderers[number] | undefined>(
        (best, renderer) => !best || renderer.weight > best.weight ? renderer : best, undefined);
  }, [fileType]);
  const previewFailed = useCallback(() => setFailedUri(selectedDoc?.uri), [selectedDoc?.uri]);
  const viewer = useMemo(() => {
    if (!selectedDoc) return undefined;
    if (!Renderer || failedUri === selectedDoc.uri) {
      return (
        <PreviewUnavailable
          document={selectedDoc}
          fileName={selectedDoc.fileName ?? ""}
          failed={failedUri === selectedDoc.uri}
          onDownload={() => void download()}
          downloading={downloading}
        />
      );
    }
    return (
      <PreviewErrorContext.Provider value={previewFailed}>
        <Renderer mainState={{ ...mainState, documents: [selectedDoc], currentFileNo: 0, currentDocument: selectedDoc }} />
      </PreviewErrorContext.Provider>
    );
  }, [Renderer, download, downloading, failedUri, mainState, previewFailed, selectedDoc]);
  const tabPath = visibleRows.some(({ node }) => node.path === focusedPath) ? focusedPath : visibleRows[0]?.node.path;

  if (!currentDocument) return null;
  if (loading) return <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}><CircularProgress aria-label="正在解析压缩包" /></Box>;
  if (error) return <PreviewUnavailable document={currentDocument} fileName={archiveName ?? ""} error={error} failed />;

  return (
    <Box sx={{
      display: "grid", width: "100%", height: "100%", minHeight: 0,
      gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: `min(${paneWidth === undefined ? "clamp(166px, 23%, 260px)" : paneWidth + "px"}, 65%) 6px minmax(0, 1fr)` },
      gridTemplateRows: { xs: "minmax(104px, 34%) minmax(0, 1fr)", sm: "minmax(0, 1fr)" },
      "& [data-preview-surface]": { border: 0, borderRadius: 0 },
    }}>
      {contextHolder}
      <Stack sx={{ minHeight: 0, minWidth: 0, bgcolor: "background.default" }}>
        <Stack direction="row" alignItems="center" sx={{ px: 1.5, py: 0.5, minHeight: 40, flexShrink: 0 }}>
          <Typography variant="caption" color="text.secondary" fontWeight={700}>压缩包目录</Typography>
        </Stack>
        <Divider />
        {tree.length ? (
          <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", p: 0.75 }}>
            <List disablePadding role="tree" aria-label="压缩包目录" onKeyDown={handleTreeKeys}>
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
          display: { xs: "none", sm: "block" }, cursor: "col-resize", touchAction: "none",
          bgcolor: "background.paper", borderLeft: 1, borderColor: "divider",
          transition: "background-color 120ms ease",
          "&:hover": { bgcolor: "action.hover" },
          "&:focus-visible": { bgcolor: "action.selected", outline: "none" },
        }} />
      <Stack sx={{ minHeight: 0, minWidth: 0, bgcolor: "background.paper" }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.5, py: 0.5, gap: 1, minHeight: 40, flexShrink: 0 }}>
          <Stack direction="row" alignItems="center" spacing={0.75} sx={{ minWidth: 0, flex: 1 }}>
            {selectedDoc?.fileName && renderFileNameIcon(selectedDoc.fileName, 16)}
            <Typography variant="subtitle2" noWrap title={selectedDoc?.fileName} sx={{ minWidth: 0 }}>
              {selectedDoc?.fileName ?? "文件预览"}
            </Typography>
            {selection && (
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                {formatSize(selection.bytes.byteLength)}
              </Typography>
            )}
          </Stack>
          {selection && <Button size="small" startIcon={<DownloadRoundedIcon />} disabled={downloading || Boolean(pendingPath)} onClick={() => void download()}>下载文件</Button>}
        </Stack>
        <Divider />
        <Box sx={{ flex: 1, minHeight: 0, position: "relative", display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <Box sx={{
            flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "auto",
            opacity: pendingPath && showSpinner ? 0.55 : 1,
            transition: "opacity 150ms ease",
          }}>
            {viewer ?? (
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
  );
}
