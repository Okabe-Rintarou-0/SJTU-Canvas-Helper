import { hasModifier } from "../lib/shortcuts";
import { usePageContext } from "../lib/page_agent_context";
import { DownloadIcon, RefreshIcon } from "../lib/action_icons";
import { createPortal } from "react-dom";

import { PageMemory } from "../lib/page_memory";
import { SplitContext, SplitDock, useContextBack, PaneSurface } from "../lib/split_context";
import { Button, Box, Dialog, Portal, useMediaQuery, Stack, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { MessageSquare, ChevronLeft, ChevronRight, ExternalLink, Ellipsis, Minimize, PanelLeft, BookOpen, ArrowLeft, X } from "lucide-react";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import PreviewFiles, { type PreviewLibrary } from "./preview_files";
import type { File } from "../lib/model";
import { canReferenceFile, pdfExcerptPageLabel, type PdfExcerpt, type PdfExcerptReference } from "../lib/agent_references";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import type { SyncedPreviewSource } from "../lib/preview_loader";
import { previewLabels } from "../lib/preview_loader";
import { renderFileNameIcon } from "../lib/utils";
import { fileSize } from "../lib/downloads";

import { FilePreviewContext, PreviewDockContext, PdfQuestionContext, type AskAboutPdf, type FilePageRequest, type ReadingPosition } from "./preview_pdf_question";
import CanvasPreview from "./canvas_preview";
import { previewShortcut, usePreviewActions } from "./preview_actions";
import { PreviewButton, PreviewToolsHost } from "./preview_controls";
import PreviewUnavailable from "./preview_unavailable";
import DocumentRenderer, { PreviewLoading } from "./renderers";
import { useFilePreview } from "./use_file_preview";

export type { SyncedPreviewSource };
type Navigation = { items: File[]; index: number; count: number; step: (step: number) => void };
interface PreviewProps {
  quick?: boolean;
  onPin?: () => void;
  dockable?: boolean;

  library?: PreviewLibrary;

  askFile?: (file: File, page?: number) => void;
  afterQuestion?: () => void;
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
  comparison?: ReactNode;
}
type Host = "modal" | "compact" | "window";
type SessionProps = PreviewProps & {
  toggleDock?: () => void; docked?: boolean; preserved?: React.MutableRefObject<ReadingPosition>;
  host: Host; file: File; active: boolean; expanded: boolean; setExpanded: (value: boolean) => void };

function previewKey({ id, uuid, display_name, url, external_type }: File) {
  return JSON.stringify([id, uuid, display_name, url, external_type]);
}

// Keep the renderer and its effects alive while switching the surrounding chrome.
function useReaderMount() {
  const [node] = useState(() => {
    const element = document.createElement("div");
    element.style.cssText = "height:100%;min-height:0;min-width:0";
    return element;
  });
  const attach = useCallback((host: HTMLDivElement | null) => {
    if (!host) return;
    host.appendChild(node);
    node.querySelector<HTMLElement>("[data-preview-root]")?.focus({ preventScroll: true });
  }, [node]);
  return { slot: <div ref={attach} style={{ height: "100%", minWidth: 0, flex: 1 }} />, node };
}



export default function PreviewModal({ open, ...props }: PreviewProps & { open: boolean }) {
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const surface = useContext(PaneSurface);
  const wide = useMediaQuery("(min-width: 1080px)");
  const [list, setList] = useState<boolean>();
  const dock = useContext(PreviewDockContext);
  const memory = useContext(PageMemory);
  const pinned = !props.quick;
  const pin = props.onPin;
  const { slot, node } = useReaderMount();
  const reading = props.dockable && pinned && !!dock;
  // Reading replaces the list in this pane. Going back restores the list's
  // position, including when the user has moved to another file in the tree.
  useLayoutEffect(() => {
    if (!reading) return;
    const pane = dock?.closest<HTMLElement>("[data-pane-scroll]");
    if (!pane) return;
    const previous = pane.scrollTop;
    pane.scrollTop = 0;
    return () => {
      requestAnimationFrame(() => {
        if (dock?.isConnected && !dock.childElementCount) pane.scrollTop = previous;
      });
    };
  }, [dock, reading]);
  const showList = list ?? (wide && (!surface || expanded));
  const selected = props.files[Math.min(index, props.files.length - 1)];
  const key = selected && previewKey(selected);
  const register = useContext(SplitDock)?.register;
  const [jump, setJump] = useState<{ file?: string; request: FilePageRequest }>();
  const source = props.pdfSource;
  useLayoutEffect(() => {
    if (!reading || !register || !selected || selected.id <= 0) return;
    const course = source?.courseId ?? props.syncedSource?.course?.id;
    const module = source?.moduleItem ?? selected.external_type === "File";
    return register(reference => {
      const file = reference.kind === "file" ? reference : reference.kind === "pdfExcerpt" ? reference.file : undefined;
      if (!file || file.fileId !== (source?.fileId ?? selected.id) || !!file.moduleItem !== module ||
          (course && file.courseId && file.courseId !== course)) return false;
      const page = reference.kind === "pdfExcerpt" ? reference.startPage : reference.kind === "file" ? reference.page : undefined;
      const sheet = reference.kind === "file" || reference.kind === "pdfExcerpt" ? reference.sheet : undefined;
      if (page || sheet) setJump({ file: key, request: { page: page ?? 1, sheet, key: crypto.randomUUID() } });
      return true;
    });
  }, [register, reading, source, selected, props.syncedSource?.course?.id, key]);
  const { initialPosition } = props;
  const preserved = useMemo(() => {
    const saved = memory?.get("position:" + key);
    return { current: { ...saved as ReadingPosition | undefined, ...initialPosition } };
  }, [memory, key, initialPosition]);
  useLayoutEffect(() => {
    if (reading && memory) return () => { memory.set("position:" + key, preserved.current); };
  }, [reading, memory, key, preserved]);
  const keepReading = () => {
    if (!props.dockable && !surface) { props.handleCancelPreview?.(); return; }
    pin?.();
    setExpanded(false);
  };
  useContextBack(open && props.files.length > 0, expanded ? "阅读器" : "文件所在页面", expanded ? 50 : 10,
    () => expanded ? setExpanded(false) : props.handleCancelPreview?.());
  if (!open || !props.files.length) return null;
  const count = props.files.length;
  const current = Math.min(index, count - 1);
  const navigation = count > 1 ? { items: props.files, index: current, count, step: (step: number) => setIndex((current + step + count) % count) } : props.navigation;
  const file = props.files[current];
  const sidebar = navigation && { open: showList, toggle: () => setList(!showList) };
  const reader = <Stack onKeyDown={event => {
    if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !document.fullscreenElement) {
      event.stopPropagation();
      if (expanded) setExpanded(false);
      else props.handleCancelPreview?.();
    }
  }} direction="row" sx={{ height: "100%", flex: 1, minHeight: 0, containerType: "inline-size", position: "relative" }}>
    {navigation && <PreviewFiles hidden={!showList} navigation={navigation} library={props.library}
      courseId={props.syncedSource?.course?.id} close={() => setList(false)} />}
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <PreviewEntry {...props} pageRequest={jump && jump.file === key ? jump.request : props.pageRequest}
        afterQuestion={keepReading} preserved={preserved} docked={!expanded && !!(reading || surface)}
        toggleDock={props.dockable && dock && !pinned && !expanded ? pin : undefined} sidebar={sidebar || undefined} navigation={navigation} file={file} host="modal" active expanded={expanded} setExpanded={setExpanded} />
    </Box>
  </Stack>;
  const place = (container: ReactNode) => <>{container}{createPortal(reader, node)}</>;
  if (reading && dock && !expanded) return place(<Portal container={dock}>
    <Box role="region" aria-label="文件预览" tabIndex={-1} data-focus-region="" sx={{ height: "100%" }}>{slot}</Box>
  </Portal>);
  if (surface && !props.quick && !expanded) return place(<Portal container={surface}>
    <Box role="region" aria-label={props.title ?? file.display_name}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); props.handleCancelPreview?.(); }
      }}
      sx={{ position: "absolute", inset: 0, display: "flex", bgcolor: "background.paper", zIndex: 2 }}>{slot}</Box>
  </Portal>);
  return place(<Dialog open fullScreen={expanded} fullWidth maxWidth={false} aria-label={props.title ?? file.display_name}
    onClose={(_, reason) => {
      if (expanded && reason === "escapeKeyDown") setExpanded(false);
      else props.handleCancelPreview?.();
    }}
    PaperProps={{ sx: {
      ...(!expanded && { width: "min(94vw, 1500px)", maxWidth: "none", height: "90vh", maxHeight: "90vh",
        m: 0, borderRadius: "12px", border: 1, borderColor: "divider" }),
      overflow: "hidden", bgcolor: "background.paper", backgroundImage: "none",
    } }}>
    {slot}
  </Dialog>);
}

export function FilePreviewContent({ active = true, standalone = false, ...props }: PreviewProps & {
  active?: boolean; standalone?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (!active && !standalone) setExpanded(false);
  }, [active, standalone]);
  const { node, slot } = useReaderMount();
  const file = props.files[0];
  if (!file) return null;
  const changeSize = (next: boolean) => {
    if (standalone) {
      void getCurrentWebviewWindow().setFullscreen(next).then(() => setExpanded(next)).catch(() => undefined);
    } else setExpanded(next);
  };
  const content = <PreviewEntry {...props} file={file} host={standalone ? "window" : "compact"}
    active={active} expanded={expanded} setExpanded={changeSize} />;
  if (standalone) return content;
  return <>
    {expanded ? <Dialog open fullScreen aria-label={file.display_name} onClose={() => setExpanded(false)}>{slot}</Dialog> : slot}
    {createPortal(content, node)}
  </>;
}

function PreviewEntry(props: SessionProps) {
  const pdfQuestion = useContext(PdfQuestionContext);
  const inRouter = useInRouterContext();
  const key = previewKey(props.file);
  if (inRouter && !props.onAskAboutPdf && !pdfQuestion) return <RoutedPreview key={key} {...props} />;
  return <PreviewTab key={key} {...props} />;
}

function RoutedPreview(props: SessionProps) {
  const navigate = useNavigate();
  const { openCompanion } = useContext(SplitContext);
  return <PreviewTab {...props} onAskAboutPdf={async (reference) => {
    if (!await canvasAgentSession.openReferenceDraft(reference)) return false;
    if (openCompanion) openCompanion();
    else navigate("/agent", { state: { focusAgentComposer: true } });
    return true;
  }} />;
}

function PreviewTab(props: SessionProps) {
  const local = useRef<ReadingPosition>({ ...props.initialPosition });
  const position = props.preserved ?? local;
  const previousKey = useRef<string>();
  const lastRequest = useRef<FilePageRequest | undefined>(props.preserved && position.current.page ? { page: position.current.page, key: "resume" } : undefined);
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

function PreviewSession({ file, host, afterQuestion, askFile, docked, toggleDock, expanded, setExpanded, handleCancelPreview, title, footer, bodyStyle, navigation, sidebar,
  syncedSource, pageRequest, referenceLoadMs, pdfSource, onAskAboutPdf, sourceBytes, comparison, position }: SessionProps & {
  position: React.MutableRefObject<ReadingPosition>;
}) {
  const compact = host === "compact" || docked;

  const [showChanges, setShowChanges] = useState(true);
  const comparing = !!comparison && showChanges;
  const pdfQuestion = useContext(PdfQuestionContext);
  const ask = onAskAboutPdf ?? pdfQuestion?.ask;
  const { attempt, phase, prepared, fail, canSwitch, start, connected, onReady } = useFilePreview(file, syncedSource, {
    suspended: comparing, allowCanvas: host === "modal" && !comparison, preferLocal: !!pdfSource || !!pageRequest, requestKey: pageRequest?.key, sourceBytes,
  });
  const canvas = attempt.mode === "canvas";
  const courseId = pdfSource ? pdfSource.courseId ?? undefined : syncedSource?.course?.id ?? pdfQuestion?.courseId;
  const fileContext = askFile && canReferenceFile(file) ? {
    id: "ui-file-" + file.id, kind: "file" as const, label: file.display_name, fileId: file.id,
    courseId: courseId ?? null, moduleItem: pdfSource?.moduleItem ?? file.external_type === "File",
  } : undefined;
  // Publish after scrolling settles, but always sample the latest position
  // synchronously on first input, pin and send.
  const [, notify] = useState(0);
  const timer = useRef<number>();
  const positionChanged = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => notify(value => value + 1), 120);
  }, []);
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  const readLocation = () => canvas || comparing || attempt.error ? {} : position.current.sheet
    ? { sheet: position.current.sheet } : { page: position.current.page };
  const capture = () => ({
    courseId, references: fileContext ? [{ ...fileContext, ...readLocation() }] : [],
  });
  usePageContext(fileContext ? capture() : undefined, capture);
  const actions = usePreviewActions(file, sourceBytes ?? prepared?.originalBytes, position, syncedSource);
  const toggleSize = () => setExpanded(!expanded);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const [options, setOptions] = useState(false);
  const close = host === "compact" ? undefined : handleCancelPreview;
  const canSave = !!file.url || !!sourceBytes || !!prepared?.originalBytes;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    let delta = 0;
    let last = 0;
    const wheel = (event: WheelEvent) => {
      if (!hasModifier(event) || event.altKey || event.defaultPrevented || !event.deltaY) return;
      if (!(event.target instanceof Element) || event.target.closest("[data-preview-root]") !== node) return;
      const action = event.deltaY < 0 ? "zoom-in" : "zoom-out";
      const button = node.querySelector<HTMLButtonElement>('[data-preview-action="' + action + '"]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.timeStamp - last > 160 || delta * event.deltaY < 0) delta = 0;
      last = event.timeStamp;
      // Coalesce fine touchpad deltas, but keep a wheel notch to a single zoom step.
      delta += event.deltaMode === 0 ? event.deltaY : Math.sign(event.deltaY) * 40;
      if (Math.abs(delta) < 40) return;
      delta = 0;
      button.click();
    };
    node.addEventListener("wheel", wheel, { passive: false, capture: true });
    return () => node.removeEventListener("wheel", wheel, true);
  }, []);
  useLayoutEffect(() => {
    if (host !== "compact" || expanded) root.current?.focus({ preventScroll: true });
  }, [host, expanded]);

  const askAboutSelection = useCallback(async (excerpt: PdfExcerpt) => {
    if (!ask) return false;
    const courseId = syncedSource?.course?.id ?? pdfQuestion?.courseId ?? null;
    const origin = pdfSource ?? (file.id > 0 && !file.external_type ? { courseId, fileId: file.id }
      : canReferenceFile(file) && file.external_type === "File" && courseId !== null
        ? { courseId, fileId: file.id, moduleItem: true } : undefined);
    if (!await ask({ id: (excerpt.format ? "excerpt:" : "pdf:") + crypto.randomUUID(), label: file.display_name + " · " + pdfExcerptPageLabel(excerpt),
      kind: "pdfExcerpt", ...excerpt, file: origin })) return false;
    (afterQuestion ?? handleCancelPreview)?.();
    return true;
  }, [ask, pdfQuestion?.courseId, syncedSource?.course?.id, pdfSource, file, handleCancelPreview, afterQuestion]);

  const preparation = useMemo(() => prepared && ({
    referenceMs: referenceLoadMs, fromDisk: !!prepared.fromDisk, cacheLookupMs: prepared.cacheLookupMs, prepareMs: prepared.prepareMs,
    remoteSize: !prepared.document.fileData && file.id > 0 && !file.external_type &&
      /^https?:\/\//i.test(file.url) ? file.size : undefined,
  }), [prepared, referenceLoadMs, file]);
  const download = !comparing && canSave ? actions.download : undefined;
  const filename = title || file.display_name;
  return <Stack ref={root} tabIndex={-1} data-preview-root="" style={bodyStyle}
    onMouseDown={event => {
      if (compact && !(event.target as Element).closest("button,a,input,textarea,[tabindex]:not([data-preview-root]),video,audio")) root.current?.focus({ preventScroll: true });
    }}
    onKeyDown={event => {
      if (options && event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); setOptions(false); return;
      }
      if (event.key === "Escape" && (host !== "modal" || docked) && (expanded || close)) {
        event.preventDefault(); event.stopPropagation();
        if (expanded) setExpanded(false); else close?.();
      } else previewShortcut(event, toggleSize, close, navigation?.step);
    }}
    sx={{ height: "100%", minWidth: 0, minHeight: 0, bgcolor: "background.paper", outline: 0, overflow: "hidden", containerType: "inline-size" }}>
    <Stack direction="row" alignItems="center" sx={{ px: compact ? 0.5 : 1.25, py: compact ? 0.4 : 0.75, gap: 0.5,
      borderBottom: 1, borderColor: "divider", flexShrink: 0,
      "& .preview-secondary": { display: "contents" },
      "@container (width < 820px)": {
        flexWrap: options ? "wrap" : "nowrap",
        "&:has([data-preview-action=find][aria-pressed=true])": { flexWrap: "wrap" },
        "& .preview-secondary": { display: options ? "flex" : "none", order: 4, flexBasis: "100%", alignItems: "center", flexWrap: "wrap", gap: .5 },
      },
      "@container (width < 530px)": {
        "& .preview-tools": { display: options ? "block" : "none", order: 3, flexBasis: "100%" },
        "& .preview-tools:has([data-preview-action=find][aria-pressed=true])": { display: "block" },
        "& .preview-ask": { minWidth: 30, p: .5, "& .MuiButton-startIcon": { m: 0 }, "& .preview-ask-label": { display: "none" } },
      },
    }}>
      {host === "modal" && docked && close && <PreviewButton label="关闭文件预览" hint="返回列表 (Esc)" onClick={close}><ArrowLeft /></PreviewButton>}
      {sidebar && !sidebar.open && <PreviewButton label="文件列表" onClick={sidebar.toggle}><PanelLeft /></PreviewButton>}
      {!compact && !sidebar && renderFileNameIcon(file.display_name, 18, file.mime_class)}
      <Typography variant="subtitle2" noWrap title={filename} sx={{ flex: "1 1 110px", minWidth: "min(88px, 20cqw)", fontWeight: 650, mx: 0.5 }}>
        {filename}
      </Typography>
      <Box ref={setTools} className="preview-tools" sx={{ minWidth: 0, maxWidth: "100%", overflowX: "auto", scrollbarWidth: "thin", "&:empty": { display: "none" } }} />
      <Box className="preview-secondary">
      {navigation && navigation.count > 1 && <Stack direction="row" alignItems="center">
        <PreviewButton label="上一个文件" hint="上一个文件 (←)" onClick={() => navigation.step(-1)}><ChevronLeft /></PreviewButton>
        <Typography variant="caption" color="text.secondary">{navigation.index + 1} / {navigation.count}</Typography>
        <PreviewButton label="下一个文件" hint="下一个文件 (→)" onClick={() => navigation.step(1)}><ChevronRight /></PreviewButton>
      </Stack>}
        {toggleDock && <PreviewButton label="进入阅读器" onClick={toggleDock}><BookOpen /></PreviewButton>}
      </Box>
      <Stack direction="row" alignItems="center" sx={{ ml: "auto", flexShrink: 0, gap: 0.25 }}>
        {comparison && sourceBytes && <ToggleButtonGroup exclusive size="small" value={comparing ? "changes" : "file"} aria-label="查看文件变更"
          onChange={(_, value) => { if (value) setShowChanges(value === "changes"); }}
          sx={{ mr: 0.5, "& .MuiToggleButton-root": { px: 1, py: 0.4, fontSize: 12 } }}>
          <ToggleButton value="changes">变更</ToggleButton>
          <ToggleButton value="file">预览</ToggleButton>
        </ToggleButtonGroup>}
        {!comparing && canvas && <PreviewButton label="重新连接" disabled={!connected && !attempt.error}
          onClick={() => start("canvas", true)}><RefreshIcon /></PreviewButton>}
        {askFile && canReferenceFile(file) &&
          <Button className="preview-ask" aria-label="问 Agents" title="问 Agents" size="small" startIcon={<MessageSquare size={15} />} onClick={() => { askFile(file, readLocation().page); afterQuestion?.(); }}>
            <span className="preview-ask-label">问 Agents</span></Button>}
        {download && <PreviewButton label="保存原文件" hint="下载原文件" action="download"
          disabled={actions.saving} onClick={download}><DownloadIcon /></PreviewButton>}
        <PreviewButton label="预览选项" pressed={options} onClick={() => setOptions(!options)}><Ellipsis /></PreviewButton>
        {expanded && <PreviewButton label="还原预览大小" hint="还原预览大小 (F11)" onClick={toggleSize}><Minimize /></PreviewButton>}
        {close && !docked && <PreviewButton label="关闭文件预览" hint="关闭文件预览 (Esc)" onClick={close}><X /></PreviewButton>}
      </Stack>
    </Stack>
    {options && <Stack direction="row" alignItems="center" gap={1.25} flexWrap="wrap"
      sx={{ flexShrink: 0, px: 1.5, py: .5, borderBottom: 1, borderColor: "divider" }}>
      <Stack direction="row" gap={1} color="text.secondary" mr="auto">
        {file.size > 0 && <Typography variant="caption">{fileSize(file.size)}</Typography>}
        {prepared?.fromDisk && <Typography variant="caption">本地缓存</Typography>}
      </Stack>
      {!comparing && canSwitch && <ToggleButtonGroup exclusive size="small" value={attempt.mode} aria-label="预览方式"
        onChange={(_, mode) => { if (mode) { setOptions(false); start(mode); } }}
        sx={{ alignSelf: "start", "& .MuiToggleButton-root": { px: 1, py: 0.4, whiteSpace: "nowrap", fontSize: 12 } }}>
        <ToggleButton value="local">内置预览</ToggleButton>
        <ToggleButton value="canvas">Canvas 预览</ToggleButton>
      </ToggleButtonGroup>}
      {!comparing && host !== "window" && (canSave || canvas) &&
        <Button size="small" color="inherit" sx={{ alignSelf: "start" }} startIcon={<ExternalLink size={15} />}
          disabled={actions.opening} onClick={() => { setOptions(false); void actions.openWindow(canvas); }}>在独立窗口打开</Button>}
    </Stack>}
    {actions.notice && <Stack direction="row" alignItems="center" role={actions.notice.error ? "alert" : "status"}
      sx={{ px: 1.5, flexShrink: 0, bgcolor: "action.hover" }}>
      <Typography variant="caption" color={actions.notice.error ? "error" : "text.secondary"} sx={{ flex: 1 }}>
        {actions.notice.message}
      </Typography>
      <PreviewButton label="关闭提示" onClick={actions.dismiss}><X /></PreviewButton>
    </Stack>}
    <Stack sx={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden", bgcolor: "background.default" }}>
      {comparing ? <Box sx={{ overflow: "auto", height: "100%", bgcolor: "background.paper" }}>{comparison}</Box>
        : attempt.error ? <PreviewUnavailable document={{ uri: file.url }} fileName={file.display_name}
        failed error={attempt.error} onDownload={download} downloading={actions.saving} onRetry={() => start(attempt.mode)} />
        : canvas ? <CanvasPreview inset={!compact && !expanded && host === "modal"} file={file} attempt={attempt.id} expanded={expanded} onExpand={() => setExpanded(true)}
          onFallback={() => start("local")} ready={connected} onFailed={fail} onReady={onReady} notice={actions.notice?.message} />
        : !prepared ? <PreviewLoading label={previewLabels[phase]} />
        : <FilePreviewContext.Provider value={{ pageRequest, position, document: prepared.document, positionChanged: fileContext ? positionChanged : undefined, ask: ask && askAboutSelection, preparation,
            askNested: ask && (async reference => {
              if (!await ask(reference)) return false;
              (afterQuestion ?? handleCancelPreview)?.();
              return true;
            }) }}>
          <PreviewToolsHost.Provider value={tools}>
            <DocumentRenderer document={prepared.document} onFailure={fail} onDownload={download} downloading={actions.saving} />
          </PreviewToolsHost.Provider>
        </FilePreviewContext.Provider>}
    </Stack>
    {footer && <Box sx={{ px: 2, py: 1.25, maxHeight: "38%", overflowY: "auto", borderTop: 1, borderColor: "divider" }}>{footer}</Box>}
  </Stack>;
}
