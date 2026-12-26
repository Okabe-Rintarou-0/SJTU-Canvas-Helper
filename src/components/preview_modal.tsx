import { PaneSurface } from "../lib/split_context";
import { Box, ButtonBase, Chip, Dialog, Portal, useMediaQuery, Stack, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { ChevronLeft, ChevronRight, Download, ExternalLink, Maximize, Minimize, PanelLeft, RefreshCw, X } from "lucide-react";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { File } from "../lib/model";
import { pdfExcerptPageLabel, type PdfExcerpt, type PdfExcerptReference } from "../lib/agent_references";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import type { SyncedPreviewSource } from "../lib/preview_loader";
import { previewLabels } from "../lib/preview_loader";
import { renderFileNameIcon } from "../lib/utils";
import { fileSize } from "../lib/downloads";
import { FilePreviewContext, PdfQuestionContext, type AskAboutPdf, type FilePageRequest, type ReadingPosition } from "./preview_pdf_question";
import CanvasPreview from "./canvas_preview";
import { previewShortcut, usePreviewActions } from "./preview_actions";
import { PreviewButton } from "./preview_controls";
import PreviewUnavailable from "./preview_unavailable";
import DocumentRenderer, { PreviewLoading } from "./renderers";
import { useFilePreview } from "./use_file_preview";

export type { SyncedPreviewSource };
type Navigation = { items: File[]; index: number; count: number; step: (step: number) => void };
interface PreviewProps {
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
  navigation?: Navigation;
  sidebar?: { open: boolean; toggle: () => void };
  initialPosition?: ReadingPosition;
  sourceBytes?: ArrayBuffer;
}
type Host = "modal" | "compact" | "window";
type SessionProps = PreviewProps & { host: Host; file: File; active: boolean; expanded: boolean; setExpanded: (value: boolean) => void };

export default function PreviewModal({ open, ...props }: PreviewProps & { open: boolean }) {
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const surface = useContext(PaneSurface);
  const wide = useMediaQuery("(min-width: 1080px)");
  const [list, setList] = useState<boolean>();
  const showList = list ?? (wide && (!surface || expanded));
  if (!open || !props.files.length) return null;
  const count = props.files.length;
  const current = Math.min(index, count - 1);
  const navigation = count > 1 ? { items: props.files, index: current, count, step: (step: number) => setIndex((current + step + count) % count) } : props.navigation;
  const file = props.files[current];
  const sidebar = navigation && { open: showList, toggle: () => setList(!showList) };
  const reader = <Stack direction="row" sx={{ flex: 1, minHeight: 0, containerType: "inline-size", position: "relative" }}>
    {navigation && showList && <Stack component="nav" aria-label="文件列表" sx={{
      width: "clamp(196px, 21%, 290px)", flexShrink: 0, bgcolor: "background.paper", borderRight: 1,
      borderColor: "divider", "@container (max-width: 760px)": { position: "absolute", inset: "0 auto 0 0", zIndex: 5, boxShadow: 4 },
    }}>
      <Stack direction="row" alignItems="center" sx={{ pl: 2, pr: 1, py: 1 }}>
        <Typography flex={1} variant="subtitle2">文件 · {navigation.count}</Typography>
        <PreviewButton label="收起文件列表" onClick={() => setList(false)}><PanelLeft /></PreviewButton>
      </Stack>
      <Box sx={{ position: "relative", overflowY: "auto", px: .75, pb: 1 }}>
        {navigation.items.map((item, i) => <ButtonBase key={i} title={item.display_name}
          aria-current={i === navigation.index ? "true" : undefined}
          ref={node => {
            if (!node || i !== navigation.index || !node.parentElement) return;
            const list = node.parentElement;
            if (node.offsetTop < list.scrollTop || node.offsetTop + node.offsetHeight > list.scrollTop + list.clientHeight)
              list.scrollTop = node.offsetTop - (list.clientHeight - node.offsetHeight) / 2;
          }}
          onClick={event => {
            if (event.currentTarget.closest("nav")!.parentElement!.clientWidth <= 760) setList(false);
            if (i !== navigation.index) navigation.step(i - navigation.index);
          }}
          sx={{ textAlign: "left", width: "100%", justifyContent: "flex-start", gap: 1, p: 1, borderRadius: 1.5,
            "&:hover, &:focus-visible": { bgcolor: "action.hover" },
            "&[aria-current]": { color: "primary.main", bgcolor: "action.selected" } }}>
          {renderFileNameIcon(item.display_name, 16, item.mime_class)}
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{item.display_name}</Typography>
        </ButtonBase>)}
      </Box>
    </Stack>}
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <PreviewEntry {...props} sidebar={sidebar} navigation={navigation} file={file} host="modal" active expanded={expanded} setExpanded={setExpanded} />
    </Box>
  </Stack>;
  if (surface && !expanded) return <Portal container={surface}>
    <Box role="region" aria-label={props.title ?? file.display_name}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); props.handleCancelPreview?.(); }
      }}
      sx={{ position: "absolute", inset: 0, display: "flex", bgcolor: "background.paper", zIndex: 2 }}>{reader}</Box>
  </Portal>;
  return <Dialog open fullScreen={expanded} fullWidth maxWidth={false} aria-label={props.title ?? file.display_name}
    onClose={(_, reason) => {
      if (expanded && reason === "escapeKeyDown") setExpanded(false);
      else props.handleCancelPreview?.();
    }}
    PaperProps={{ sx: {
      ...(!expanded && { width: "min(94vw, 1500px)", maxWidth: "none", height: "90vh", maxHeight: "90vh",
        m: 0, borderRadius: "12px", border: 1, borderColor: "divider" }),
      overflow: "hidden", bgcolor: "background.paper", backgroundImage: "none",
    } }}>
    {reader}
  </Dialog>;
}

export function FilePreviewContent({ active = true, standalone = false, ...props }: PreviewProps & {
  active?: boolean; standalone?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const file = props.files[0];
  if (!file) return null;
  const changeSize = (next: boolean) => {
    if (standalone) {
      void getCurrentWebviewWindow().setFullscreen(next).then(() => setExpanded(next)).catch(() => undefined);
    } else setExpanded(next);
  };
  return <PreviewEntry {...props} file={file} host={standalone ? "window" : "compact"}
    active={active} expanded={expanded} setExpanded={changeSize} />;
}

function PreviewEntry(props: SessionProps) {
  const pdfQuestion = useContext(PdfQuestionContext);
  const inRouter = useInRouterContext();
  const { id, uuid, display_name, url, external_type } = props.file;
  const key = JSON.stringify([id, uuid, display_name, url, external_type]);
  if (inRouter && !props.onAskAboutPdf && !pdfQuestion) return <RoutedPreview key={key} {...props} />;
  return <PreviewTab key={key} {...props} />;
}

function RoutedPreview(props: SessionProps) {
  const navigate = useNavigate();
  return <PreviewTab {...props} onAskAboutPdf={async (reference) => {
    if (!await canvasAgentSession.openReferenceDraft(reference)) return false;
    navigate("/agent", { state: { focusAgentComposer: true } });
    return true;
  }} />;
}

function PreviewTab(props: SessionProps) {
  const position = useRef<ReadingPosition>({ ...props.initialPosition });
  const previousKey = useRef<string>();
  const lastRequest = useRef<FilePageRequest>();
  const request = props.pageRequest;
  // Reopen at the current page unless a newer citation explicitly asks to jump.
  if (request?.key !== previousKey.current) lastRequest.current = request;
  if (!props.active && position.current.page) {
    lastRequest.current = { page: position.current.page, key: "resume" };
  }
  if (!props.active) return null;
  previousKey.current = request?.key;
  return <PreviewSession {...props} pageRequest={lastRequest.current} position={position} />;
}

function PreviewSession({ file, host, expanded, setExpanded, handleCancelPreview, title, footer, bodyStyle, navigation, sidebar,
  syncedSource, pageRequest, referenceLoadMs, pdfSource, onAskAboutPdf, sourceBytes, position }: SessionProps & {
  position: React.MutableRefObject<ReadingPosition>;
}) {
  const compact = host === "compact";
  const pdfQuestion = useContext(PdfQuestionContext);
  const ask = onAskAboutPdf ?? pdfQuestion?.ask;
  const { attempt, phase, prepared, fail, canSwitch, start, connected, onReady } = useFilePreview(file, syncedSource, {
    allowCanvas: host === "modal", preferLocal: !!pdfSource || !!pageRequest, requestKey: pageRequest?.key, sourceBytes,
  });
  const canvas = attempt.mode === "canvas";
  const actions = usePreviewActions(file, sourceBytes ?? prepared?.originalBytes, position, syncedSource);
  const toggleSize = () => setExpanded(!expanded);
  const expandLabel = expanded ? "还原预览大小" : "在窗口内展开预览";
  const close = compact ? undefined : handleCancelPreview;
  const canSave = !!file.url || !!sourceBytes || !!prepared?.originalBytes;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (host !== "compact" || expanded) root.current?.focus({ preventScroll: true });
  }, [host, expanded]);

  const askAboutSelection = useCallback(async (excerpt: PdfExcerpt) => {
    if (!ask) return false;
    const courseId = pdfQuestion?.courseId ?? syncedSource?.course?.id ?? null;
    const origin = pdfSource ?? (file.id > 0 && !file.external_type ? { courseId, fileId: file.id }
      : file.id > 0 && file.external_type === "File" && courseId !== null
        ? { courseId, fileId: file.id, moduleItem: true } : undefined);
    if (!await ask({ id: "pdf:" + crypto.randomUUID(), label: file.display_name + " · " + pdfExcerptPageLabel(excerpt),
      kind: "pdfExcerpt", ...excerpt, file: origin })) return false;
    handleCancelPreview?.();
    return true;
  }, [ask, pdfQuestion?.courseId, syncedSource?.course?.id, pdfSource, file, handleCancelPreview]);

  const preparation = useMemo(() => prepared && ({
    referenceMs: referenceLoadMs, fromDisk: !!prepared.fromDisk, cacheLookupMs: prepared.cacheLookupMs, prepareMs: prepared.prepareMs,
    remoteSize: !prepared.document.fileData && file.id > 0 && !file.external_type &&
      /^https?:\/\//i.test(file.url) ? file.size : undefined,
  }), [prepared, referenceLoadMs, file]);
  const download = canSave ? actions.download : undefined;
  const filename = title || file.display_name;
  return <Stack ref={root} tabIndex={-1} data-preview-root="" style={bodyStyle}
    onMouseDown={event => {
      if (compact && !(event.target as Element).closest("button,a,input,textarea,[tabindex]:not([data-preview-root]),video,audio")) root.current?.focus({ preventScroll: true });
    }}
    onKeyDown={event => {
      if (event.key === "Escape" && host !== "modal" && (expanded || close)) {
        event.preventDefault(); event.stopPropagation();
        if (expanded) setExpanded(false); else close?.();
      } else previewShortcut(event, toggleSize, close, navigation?.step);
    }}
    sx={{ height: "100%", minWidth: 0, minHeight: 0, bgcolor: "background.paper", outline: 0, overflow: "hidden",
      ...(compact && expanded && { position: "fixed", inset: 0, zIndex: "modal", width: "100vw", height: "100dvh" }) }}>
    <Stack direction="row" alignItems="center" sx={{ px: compact ? 0.5 : 1.25, py: compact ? 0.4 : 0.75, gap: 0.5,
      borderBottom: 1, borderColor: "divider", flexShrink: 0, flexWrap: "wrap" }}>
      {sidebar && !sidebar.open && <PreviewButton label="文件列表" onClick={sidebar.toggle}><PanelLeft /></PreviewButton>}
      {!compact && !sidebar && renderFileNameIcon(file.display_name, 18, file.mime_class)}
      <Typography variant="subtitle2" noWrap title={filename} sx={{ flex: "1 1 64px", minWidth: 0, fontWeight: 650, mx: 0.5 }}>
        {filename}
      </Typography>
      {file.size > 0 && !compact && <Typography variant="caption" color="text.secondary" sx={{ mr: 1 }}>{fileSize(file.size)}</Typography>}
      {prepared?.fromDisk && <Chip size="small" label="本地缓存" variant="outlined" sx={{ height: 22 }} />}
      {navigation && navigation.count > 1 && <Stack direction="row" alignItems="center">
        <PreviewButton label="上一个文件" hint="上一个文件 (←)" onClick={() => navigation.step(-1)}><ChevronLeft /></PreviewButton>
        <Typography variant="caption" color="text.secondary">{navigation.index + 1} / {navigation.count}</Typography>
        <PreviewButton label="下一个文件" hint="下一个文件 (→)" onClick={() => navigation.step(1)}><ChevronRight /></PreviewButton>
      </Stack>}
      <Stack direction="row" alignItems="center" sx={{ ml: "auto", flexWrap: "wrap", gap: 0.25 }}>
        {canSwitch && <ToggleButtonGroup exclusive size="small" value={attempt.mode} aria-label="预览方式"
          onChange={(_, mode) => { if (mode) start(mode); }}
          sx={{ mr: 0.5, "& .MuiToggleButton-root": { px: 1, py: 0.4, whiteSpace: "nowrap", fontSize: 12 } }}>
          <ToggleButton value="local">内置预览</ToggleButton>
          <ToggleButton value="canvas">Canvas 预览</ToggleButton>
        </ToggleButtonGroup>}
        {canvas && <PreviewButton label="重新连接" disabled={!connected && !attempt.error}
          onClick={() => start("canvas", true)}><RefreshCw /></PreviewButton>}
        {download && <PreviewButton label="保存原文件" hint="下载原文件 (Ctrl/⌘ S)" action="download"
          disabled={actions.saving} onClick={download}><Download /></PreviewButton>}
        {host !== "window" && (canSave || canvas) && <PreviewButton label="在独立窗口打开"
          disabled={actions.opening} onClick={() => void actions.openWindow(canvas)}><ExternalLink /></PreviewButton>}
        <PreviewButton label={expandLabel} hint={expandLabel + " (F11)"} onClick={toggleSize}>
          {expanded ? <Minimize /> : <Maximize />}
        </PreviewButton>
        {close && <PreviewButton label="关闭文件预览" hint="关闭文件预览 (Esc)" onClick={close}><X /></PreviewButton>}
      </Stack>
    </Stack>
    {actions.notice && <Stack direction="row" alignItems="center" role={actions.notice.error ? "alert" : "status"}
      sx={{ px: 1.5, flexShrink: 0, bgcolor: "action.hover" }}>
      <Typography variant="caption" color={actions.notice.error ? "error" : "text.secondary"} sx={{ flex: 1 }}>
        {actions.notice.message}
      </Typography>
      <PreviewButton label="关闭提示" onClick={actions.dismiss}><X /></PreviewButton>
    </Stack>}
    <Stack sx={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden", bgcolor: "background.default" }}>
      {attempt.error ? <PreviewUnavailable document={{ uri: file.url }} fileName={file.display_name}
        failed error={attempt.error} onDownload={download} downloading={actions.saving} onRetry={() => start(attempt.mode)} />
        : canvas ? <CanvasPreview file={file} attempt={attempt.id} expanded={expanded} onExpand={() => setExpanded(true)}
          onFallback={() => start("local")} ready={connected} onFailed={fail} onReady={onReady} notice={actions.notice?.message} />
        : !prepared ? <PreviewLoading label={previewLabels[phase]} />
        : <FilePreviewContext.Provider value={{ pageRequest, position, ask: ask && askAboutSelection, preparation,
            askNested: ask && (async reference => {
              if (!await ask(reference)) return false;
              handleCancelPreview?.();
              return true;
            }) }}>
          <DocumentRenderer document={prepared.document} onFailure={fail} onDownload={download} downloading={actions.saving} />
        </FilePreviewContext.Provider>}
    </Stack>
    {footer && <Box sx={{ px: 2, py: 1.25, maxHeight: "38%", overflowY: "auto", borderTop: 1, borderColor: "divider" }}>{footer}</Box>}
  </Stack>;
}
