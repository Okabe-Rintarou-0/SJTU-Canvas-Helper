import { invoke } from "@tauri-apps/api/core";
import DocViewer, { type IDocument } from "@cyntler/react-doc-viewer";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import FullscreenExitRoundedIcon from "@mui/icons-material/FullscreenExitRounded";
import FullscreenRoundedIcon from "@mui/icons-material/FullscreenRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { CSSProperties, ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";

import { File } from "../lib/model";
import { useWebviewEvent } from "../lib/events";
import { pdfExcerptPageLabel, type PdfExcerpt, type PdfExcerptReference } from "../lib/agent_references";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { configStore } from "../lib/store";
import {
  canConvertFileToPdf,
  getPdfFileName,
  isPdfFile,
} from "../lib/file_conversion";
import type { FileOutputFormat } from "../lib/file_conversion";
import type { Course } from "../lib/model";
import { getFileType, renderFileNameIcon } from "../lib/utils";
import { PreviewErrorContext } from "./preview_error";
import { FilePreviewContext, PdfQuestionContext, type AskAboutPdf, type FilePageRequest, type FilePreviewPreparation } from "./preview_pdf_question";
import {
  archivePreviewType,
  createPreviewBlobUrl,
  createPreviewRenderers,
  fetchPreviewSample,
  isPreviewText,
  knownPreviewType,
  PREVIEW_SAMPLE_BYTES,
  revokePreviewBlobUrl,
  textPreviewType,
} from "./preview_file_loader";
import PreviewUnavailable from "./preview_unavailable";
import { BasicRenderers } from "./renderers";

type PreviewMode = "canvas" | "local";
type PreviewAttempt = {
  mode: PreviewMode;
  failed: PreviewMode[];
  exhausted?: boolean;
  reconnecting?: boolean;
  error?: string;
};

export interface SyncedPreviewSource {
  course?: Course;
  format: FileOutputFormat;
}

const CANVAS_IDLE_MS = 5 * 60_000;

class PreviewDownloadError extends Error {}

function needsOfficeConversion(file: File) {
  return /\.(?:doc|ppt)$/i.test(file.display_name);
}

async function readSyncedDocument(file: File, source: SyncedPreviewSource, signal: AbortSignal, objectUrls: string[]) {
  const convert = source.format === "original" && needsOfficeConversion(file);
  const bytes = await invoke<ArrayBuffer>("read_synced_file_preview", {
    file, course: source.course, format: source.format, convert,
  }).catch(() => undefined);
  signal.throwIfAborted();
  if (!(bytes instanceof ArrayBuffer)) return undefined;

  const pdf = convert || source.format === "pdf" || isPdfFile(file);
  const fileName = pdf && !isPdfFile(file) ? getPdfFileName(file.display_name) : file.display_name;
  const extension = pdf ? "pdf" : await getFileType(fileName);
  signal.throwIfAborted();
  const mime = pdf ? "application/pdf" : file["content-type"];
  const type = knownPreviewType(extension, mime ?? "", BasicRenderers);
  const fileType = type ?? (isPreviewText(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, PREVIEW_SAMPLE_BYTES))) ? "txt" : extension);
  const archive = archivePreviewType(fileType);
  const uri = archive && file.url ? file.url : createPreviewBlobUrl(new Blob([bytes], { type: mime }));
  if (uri !== file.url) objectUrls.push(uri);
  return { uri, fileName, fileType, ...(archive || pdf ? { fileData: bytes } : {}) };
}

async function resolveLocalDocument(file: File, signal: AbortSignal, objectUrls: string[]): Promise<IDocument> {
  if (!file.url) throw new Error("File URL unavailable");
  if (needsOfficeConversion(file)) {
    const content = await invoke<number[]>("convert_pptx_to_pdf", { file });
    signal.throwIfAborted();
    const bytes = Uint8Array.from(content);
    const uri = createPreviewBlobUrl(new Blob([bytes], { type: "application/pdf" }));
    objectUrls.push(uri);
    return { uri, fileName: getPdfFileName(file.display_name), fileType: "pdf", fileData: bytes.buffer };
  }

  const extension = isPdfFile(file) ? "pdf" : await getFileType(file.display_name);
  let fileType = knownPreviewType(extension, file["content-type"] ?? "", BasicRenderers);
  let uri = file.url;
  let fileData: ArrayBuffer | undefined;
  const canReadThroughCanvas = file.id > 0 && !file.external_type && /^https?:\/\//i.test(uri);

  if (!fileType && file.external_type !== "Link") {
    const canvasSample = canReadThroughCanvas
      ? await invoke<ArrayBuffer>("read_canvas_preview_file", { fileId: file.id, sampleOnly: true }).catch(() => undefined)
      : undefined;
    signal.throwIfAborted();
    const sample = canvasSample === undefined
      ? await fetchPreviewSample(uri, signal).catch(() => undefined)
      : new Uint8Array(canvasSample);
    signal.throwIfAborted();
    if (sample && isPreviewText(sample)) fileType = "txt";
  }

  if (fileType && (textPreviewType(fileType) || archivePreviewType(fileType)) && canReadThroughCanvas) {
    // Canvas download redirects can be blocked by the WebView's cross-origin policy.
    const content = await invoke<ArrayBuffer>("read_canvas_preview_file", { fileId: file.id })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message.startsWith("文件过大（超过 ")) throw new PreviewDownloadError(message);
        if (archivePreviewType(fileType)) {
          throw new PreviewDownloadError("无法从 Canvas 读取压缩包，请检查网络或重新登录后重试。");
        }
        return undefined;
      });
    signal.throwIfAborted();
    if (content !== undefined) {
      if (archivePreviewType(fileType)) {
        // Pass archive bytes directly so ArchiveRenderer does not need to fetch a blob URL.
        fileData = content;
      } else {
        uri = createPreviewBlobUrl(new Blob([content]));
        objectUrls.push(uri);
      }
    }
  }
  return { uri, fileName: file.display_name, fileType: fileType ?? extension, ...(fileData !== undefined ? { fileData } : {}) };
}

function isCanvasPreview(file: File) {
  return file.id > 0 && !file.external_type && !file.url?.startsWith("blob:") &&
    (canConvertFileToPdf(file) || isPdfFile(file));
}

function previewBounds(element: HTMLElement) {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const x = Math.ceil(left * scale);
  const y = Math.ceil(top * scale);
  return {
    x, y,
    width: Math.max(1, Math.floor(right * scale) - x),
    height: Math.max(1, Math.floor(bottom * scale) - y),
  };
}

function mountCanvasPreview(file: File, slot: HTMLElement, previousClose?: Promise<void>) {
  const previewId = crypto.randomUUID();
  let closed = false;
  let opened = false;
  let requested = false;
  let bounds: ReturnType<typeof previewBounds> | undefined;
  const open = async () => {
    if (closed) return;
    requested = true;
    await invoke<void>("open_embedded_file_preview", { fileId: file.id, previewId, bounds: previewBounds(slot) });
    opened = true;
  };
  const opening = previousClose ? previousClose.then(open) : open();
  const syncBounds = async () => {
    if (!opened || closed) return;
    const next = previewBounds(slot);
    if (bounds && next.x === bounds.x && next.y === bounds.y && next.width === bounds.width && next.height === bounds.height) return;
    bounds = next;
    await invoke("resize_embedded_file_preview", { previewId, bounds });
  };
  const resize = () => void syncBounds().catch(() => undefined);
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
  const ready = opening.then(async () => {
    await syncBounds();
    if (closed) return;
    observer?.observe(slot);
    window.addEventListener("resize", resize);
  });
  return {
    previewId,
    ready,
    resize,
    close: async () => {
      closed = true;
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      if (!requested) return previousClose;
      const readyToClose = opened;
      const dismiss = () => invoke<void>("close_embedded_file_preview", { previewId }).catch(() => undefined);
      await dismiss();
      // The backend can finish mounting a child after an earlier close found no window.
      if (!readyToClose) await opening.then(dismiss, () => undefined);
    },
  };
}

interface PreviewModalProps {
  open: boolean;
  files: File[];
  handleCancelPreview?: () => void;
  title?: string;
  footer?: ReactNode;
  bodyStyle?: CSSProperties;
  syncedSource?: SyncedPreviewSource;
  referenceLoadMs?: number;
  pageRequest?: FilePageRequest;
  pdfSource?: PdfExcerptReference["file"];
  onAskAboutPdf?: AskAboutPdf;
}

export default function PreviewModal(props: PreviewModalProps) {
  const key = JSON.stringify(props.files.map(({ id, display_name, url }) => [id, display_name, url]));
  return <PreviewEntryPoint key={key} {...props} />;
}

export function FilePreviewContent({ active = true, ...props }: Omit<PreviewModalProps, "open"> & { active?: boolean }) {
  const { files } = props;
  const key = JSON.stringify(files.map(({ id, display_name, url }) => [id, display_name, url]));
  return <PreviewEntryPoint key={key} {...props} compact open={active} />;
}

type PreviewDialogProps = PreviewModalProps & { compact?: boolean };

function PreviewEntryPoint(props: PreviewDialogProps) {
  const pdfQuestion = useContext(PdfQuestionContext);
  const inRouter = useInRouterContext();
  if (inRouter && !props.onAskAboutPdf && !pdfQuestion) return <RoutedPreview {...props} />;
  return <PreviewDialog {...props} />;
}

function RoutedPreview(props: PreviewDialogProps) {
  const navigate = useNavigate();
  return <PreviewDialog {...props} onAskAboutPdf={async (reference) => {
    if (!await canvasAgentSession.openReferenceDraft(reference)) return false;
    navigate("/agent", { state: { focusAgentComposer: true } });
    return true;
  }} />;
}

function PreviewDialog({ open, files, handleCancelPreview, title, footer, bodyStyle, syncedSource, pageRequest, referenceLoadMs,
  pdfSource, onAskAboutPdf, compact = false }: PreviewDialogProps) {
  const theme = useTheme();
  const pdfQuestion = useContext(PdfQuestionContext);
  const ask = onAskAboutPdf ?? pdfQuestion?.ask;
  const primaryFile = files[0];
  const preferredMode = useSyncExternalStore(configStore.subscribe, () => configStore.getState().config.data?.file_preview_mode);
  const onlineFile = !compact && files.length === 1 && isCanvasPreview(primaryFile) ? primaryFile : undefined;
  const [windowError, setWindowError] = useState("");
  const [canvasSlot, setCanvasSlot] = useState<HTMLDivElement | null>(null);
  const [recovery, setRecovery] = useState<{ attempt: PreviewAttempt; message: string }>();
  const canvasMount = useRef<ReturnType<typeof mountCanvasPreview>>();
  const closing = useRef<Promise<void>>();
  const [attempt, setAttempt] = useState<PreviewAttempt>(() => ({
    mode: !pdfSource && !pageRequest && onlineFile && (preferredMode === "canvas" || preferredMode === undefined && /\.doc$/i.test(onlineFile.display_name)) ? "canvas" : "local",
    failed: [],
  }));
  const [loaded, setLoaded] = useState<{ attempt: PreviewAttempt; docs: IDocument[]; preparation?: FilePreviewPreparation }>();
  const [expandedAttempt, setExpandedAttempt] = useState<PreviewAttempt>();
  const ready = loaded?.attempt === attempt;
  const showCanvas = attempt.mode === "canvas" && !attempt.exhausted;
  const expanded = open && showCanvas && expandedAttempt === attempt;
  const docs = ready ? loaded.docs : undefined;
  const recoveryMessage = recovery?.attempt === attempt ? recovery.message : undefined;

  const fail = useCallback((mode: PreviewMode, error?: string) => {
    setAttempt((current) => {
      if (current.mode !== mode || current.exhausted) return current;
      const failed = [...current.failed, mode];
      const alternative = mode === "canvas" ? "local" : "canvas";
      if (mode === "canvas" && current.reconnecting) {
        return { ...current, failed, exhausted: true, error: "Canvas 预览连接失败，请重新连接或切换到内置预览。" };
      }
      if (!error && !failed.includes(alternative) && (alternative === "local" || onlineFile && preferredMode !== "inline")) {
        return { mode: alternative, failed };
      }
      return { ...current, failed, exhausted: true, error };
    });
  }, [onlineFile, preferredMode]);
  const failLocal = useCallback(() => fail("local"), [fail]);
  const renderers = useMemo(() => createPreviewRenderers(BasicRenderers, failLocal), [failLocal]);
  const pageRequestKey = pageRequest?.key;
  useEffect(() => {
    if (pageRequestKey === undefined) return;
    setAttempt((current) => current.mode === "local" ? current
      : { mode: "local", failed: current.failed.filter((mode) => mode !== "local") });
  }, [pageRequestKey]);

  const askAboutSelection = ask && (async (excerpt: PdfExcerpt, document: Pick<IDocument, "uri" | "fileName">) => {
    const source = files[docs?.findIndex(({ uri, fileName }) => uri === document.uri && fileName === document.fileName) ?? -1];
    const name = source?.display_name ?? document.fileName ?? "PDF";
    const courseId = pdfQuestion?.courseId ?? null;
    const file = source && (pdfSource ?? (source.id > 0 && !source.external_type ? { courseId, fileId: source.id }
      : source.id > 0 && source.external_type === "File" && courseId !== null
        ? { courseId, fileId: source.id, moduleItem: true } : undefined));
    if (!await ask({ id: `pdf:${crypto.randomUUID()}`, label: `${name} · ${pdfExcerptPageLabel(excerpt)}`,
      kind: "pdfExcerpt", ...excerpt, file })) return false;
    handleCancelPreview?.();
    return true;
  });

  useWebviewEvent("canvas-preview-expand", (previewId) => {
    if (canvasMount.current?.previewId === previewId) setExpandedAttempt(attempt);
  }, open && showCanvas);

  useEffect(() => {
    if (!open || !showCanvas || !onlineFile || !canvasSlot) return;
    let active = true;
    const canvas = mountCanvasPreview(onlineFile, canvasSlot, closing.current);
    canvasMount.current = canvas;
    void canvas.ready.then(() => {
      if (active) setLoaded({ attempt, docs: [] });
    }).catch(() => { if (active) fail("canvas"); });
    return () => {
      active = false;
      canvasMount.current = undefined;
      closing.current = canvas.close();
    };
  }, [open, showCanvas, onlineFile, canvasSlot, attempt, fail]);

  useLayoutEffect(() => {
    canvasMount.current?.resize();
  }, [expanded, recoveryMessage, windowError]);

  useEffect(() => {
    if (!open || !showCanvas || !ready) return;
    let inactiveAt: number | undefined;
    const inactive = () => { inactiveAt ??= Date.now(); };
    const resume = () => {
      if (document.hidden) return;
      if (inactiveAt !== undefined && Date.now() - inactiveAt >= CANVAS_IDLE_MS) {
        setRecovery({ attempt, message: "长时间未操作，Canvas 预览会话可能已断开。" });
      }
      inactiveAt = undefined;
    };
    const visibility = () => { if (document.hidden) inactive(); else resume(); };
    const online = () => setRecovery({ attempt, message: "网络已恢复，可以重新连接 Canvas 预览。" });
    if (document.hidden) inactive();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", inactive);
    window.addEventListener("focus", resume);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", inactive);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", online);
    };
  }, [open, showCanvas, ready, attempt]);

  useEffect(() => {
    if (!open || !files.length || attempt.mode !== "local" || attempt.exhausted) return;
    const controller = new AbortController();
    const objectUrls: string[] = [];
    void (async () => {
      const started = performance.now();
      const lookup = files.length === 1 && syncedSource;
      const cached = lookup
        ? await readSyncedDocument(files[0], lookup, controller.signal, objectUrls)
        : undefined;
      const cacheLookupMs = lookup ? performance.now() - started : undefined;
      const docs = cached ? [cached] : await Promise.all(files.map((file) => resolveLocalDocument(file, controller.signal, objectUrls)));
      if (!controller.signal.aborted) setLoaded({ attempt, docs, preparation: {
        prepareMs: performance.now() - started, cacheLookupMs, fromDisk: Boolean(cached), referenceMs: referenceLoadMs,
        remoteSize: !cached && files.length === 1 && primaryFile.id > 0 && !primaryFile.external_type &&
          /^https?:\/\//i.test(primaryFile.url) ? primaryFile.size : undefined,
      } });
    })()
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          fail("local", error instanceof PreviewDownloadError ? error.message : undefined);
        }
      });
    return () => {
      controller.abort();
      objectUrls.forEach((url) => revokePreviewBlobUrl(url));
    };
  }, [open, files, attempt, fail, syncedSource, primaryFile, referenceLoadMs]);

  const switchMode = (mode: PreviewMode) => {
    setWindowError("");
    setAttempt((current) => current.mode === mode ? current : { mode, failed: [] });
  };
  const reconnect = () => {
    setWindowError("");
    setAttempt({ mode: "canvas", failed: [], reconnecting: true });
  };
  const closePreview = () => {
    setExpandedAttempt(undefined);
    handleCancelPreview?.();
  };
  const expandLabel = expanded ? "还原预览大小" : "在窗口内展开预览";

  const modePicker = onlineFile && (
    <ToggleButtonGroup exclusive size="small" value={attempt.mode} aria-label="预览方式"
      onChange={(_, mode: PreviewMode | null) => { if (mode) switchMode(mode); }}
      sx={{ flexShrink: 0, "& .MuiToggleButton-root": { px: 1, py: 0.35, whiteSpace: "nowrap" } }}>
      <ToggleButton value="local">内置预览</ToggleButton>
      <ToggleButton value="canvas">Canvas 预览</ToggleButton>
    </ToggleButtonGroup>
  );

  const viewerConfig = useMemo(() => ({
    header: { disableHeader: files.length === 1, disableFileName: true, retainURLParams: true },
    noRenderer: { overrideComponent: PreviewUnavailable },
  }), [files.length]);
  const viewerBodyStyle = compact ? undefined : bodyStyle;
  // DocViewer remounts its internal renderer on prop changes. Keep the document
  // and its worker alive when only the cited page or PDF selection context changes.
  const viewerStyle = useMemo(() => ({ flex: 1, minHeight: 0, backgroundColor: "transparent", ...viewerBodyStyle }), [viewerBodyStyle]);

  const content = <>
    {showCanvas && <Box ref={setCanvasSlot} aria-label="Canvas 在线预览" sx={{ position: "absolute", inset: "12px", pointerEvents: "none" }} />}
    {attempt.exhausted ? (
      <PreviewUnavailable
        fileName={primaryFile?.display_name ?? ""}
        document={primaryFile?.url ? { uri: primaryFile.url } : undefined}
        error={attempt.error}
        failed
      />
    ) : !ready ? (
      <Stack spacing={2} alignItems="center" justifyContent="center" sx={{ flex: 1 }}>
        <CircularProgress />
        <Typography color="text.secondary">
          {showCanvas
            ? "正在连接 Canvas 在线预览…"
            : primaryFile && /\.ppt$/i.test(primaryFile.display_name)
              ? "正在将旧版 PowerPoint 转换为 PDF…"
              : files.length === 1 && syncedSource
                ? "正在查找本地缓存…"
                : "正在准备预览…"}
        </Typography>
      </Stack>
    ) : docs?.length ? (
      <PreviewErrorContext.Provider value={failLocal}>
        <FilePreviewContext.Provider value={{ pageRequest, ask: askAboutSelection, preparation: loaded?.preparation }}>
          <DocViewer
            style={viewerStyle}
            config={viewerConfig}
            pluginRenderers={renderers}
            documents={docs}
          />
        </FilePreviewContext.Provider>
      </PreviewErrorContext.Provider>
    ) : null}
  </>;

  if (compact) return <Box style={bodyStyle} sx={{ display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
    {content}
  </Box>;

  return (
    <Dialog
      open={open}
      onClose={(_, reason) => {
        if (expanded && reason === "escapeKeyDown") setExpandedAttempt(undefined);
        else closePreview();
      }}
      fullScreen={expanded}
      fullWidth
      maxWidth={false}
      PaperProps={{
        sx: {
          ...(!expanded && {
            width: "92vw",
            maxWidth: "1400px",
            height: "88vh",
            maxHeight: "88vh",
            borderRadius: "12px",
            border: "1px solid",
            borderColor: "divider",
          }),
          overflow: "hidden",
          bgcolor: "background.paper",
          backgroundImage: "none",
          "& [data-preview-surface]": { border: 0, borderRadius: 0 },
        },
      }}
    >
      <DialogTitle sx={{ px: 1.75, py: 0.75, borderBottom: 1, borderColor: "divider" }}>
        <Stack direction="row" alignItems="center" spacing={1} sx={{ minHeight: 34 }}>
          {primaryFile && renderFileNameIcon(primaryFile.display_name, 18, primaryFile.mime_class)}
          <Typography variant="subtitle2" component="span" noWrap
            title={title || primaryFile?.display_name} sx={{ flex: 1, minWidth: 0, fontWeight: 650 }}>
            {title || (files.length === 1 ? primaryFile.display_name : "文件预览")}
          </Typography>
          {files.length > 1 && <Chip size="small" variant="outlined" label={`${files.length} 个文件`} />}
          {ready && loaded.preparation?.fromDisk && <Chip size="small" variant="outlined" label="本地缓存" />}
          {modePicker}
          {onlineFile && attempt.mode === "canvas" && (
            <>
              {ready && showCanvas && (
                <Tooltip title={expandLabel}>
                  <IconButton size="small" aria-label={expandLabel} onClick={() => setExpandedAttempt(expanded ? undefined : attempt)}>
                    {expanded ? <FullscreenExitRoundedIcon fontSize="small" /> : <FullscreenRoundedIcon fontSize="small" />}
                  </IconButton>
                </Tooltip>
              )}
              <Button size="small" startIcon={<RefreshRoundedIcon />} disabled={!ready && !attempt.exhausted}
                onClick={reconnect} sx={{ flexShrink: 0 }}>重新连接</Button>
              <Tooltip title="在独立窗口打开">
                <IconButton size="small" aria-label="在独立窗口打开" onClick={() => {
                  setWindowError("");
                  void invoke("open_file_preview_window", { fileId: onlineFile.id, title: onlineFile.display_name })
                    .catch((error) => setWindowError(String(error)));
                }}><OpenInNewRoundedIcon fontSize="small" /></IconButton>
              </Tooltip>
            </>
          )}
          <IconButton size="small" aria-label="关闭文件预览" onClick={closePreview}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Stack>
      </DialogTitle>
      {showCanvas && (
        <Stack direction="row" alignItems="center" spacing={1} role={windowError ? "alert" : "status"}
          sx={{ px: 1.75, height: 34, flexShrink: 0, borderBottom: 1, borderColor: "divider" }}>
          <Typography variant="caption" color={windowError ? "error" : "text.secondary"} noWrap
            title={windowError || recoveryMessage} sx={{ flex: 1 }}>
            {windowError ? "无法打开独立窗口。" + windowError : recoveryMessage ?? (ready ? "已连接 Canvas" : "正在连接 Canvas…")}
          </Typography>
          {recoveryMessage && <Button size="small" onClick={() => switchMode("local")}>切换到内置预览</Button>}
          {windowError && <IconButton size="small" aria-label="关闭提示" onClick={() => setWindowError("")}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>}
        </Stack>
      )}

      <DialogContent
        dividers={false}
        sx={{
          px: 0,
          py: 0,
          position: "relative",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
          bgcolor: "background.default",
        }}
      >
        {content}
      </DialogContent>
      {footer ? (
        <Box
          sx={{
            px: 3,
            py: 2,
            borderTop: "1px solid",
            borderColor: "divider",
            bgcolor: alpha(theme.palette.background.paper, 0.72),
          }}
        >
          {footer}
        </Box>
      ) : null}
    </Dialog>
  );
}
