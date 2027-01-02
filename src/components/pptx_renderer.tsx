import type { PreviewRendererProps } from "../lib/preview_format";
import { Box, CircularProgress, Stack, Typography } from "@mui/material";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { getPdfAnchoredTop, getPdfPageLayout, getPdfPageWindow, PDF_PAGE_GAP } from "../lib/pdf_page_window";
import { logDiagnostic } from "../lib/diagnostics";
import { LOG_LEVEL_INFO, LOG_LEVEL_WARN } from "../lib/model";
import type { PresentationTiming, SlidePhase, SlideRequest, SlideResponse, SlideTiming } from "../lib/pptx_preview_worker";
import { FilePreviewContext } from "./preview_pdf_question";
import { PreviewErrorContext } from "./preview_error";
import PagedControls from "./paged_controls";
import { usePageMotion } from "./use_page_motion";
import { usePreviewZoom } from "./use_preview_zoom";
import RendererShell from "./renderer_shell";

// Keep the original presentation inside an isolated image. The selectable
// overlay copies only text geometry, never markup, styles, URLs or handlers.
const geometry = ["x", "y", "dx", "dy", "transform", "text-anchor", "font-family", "font-size",
  "font-weight", "font-style", "letter-spacing", "textLength", "lengthAdjust", "baseline-shift"];
type RenderedSlide = { url: string; layer?: SVGSVGElement };

function textLayer(svg: string) {
  if (!svg.includes("<text")) return;
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  if (root.localName !== "svg") return;
  const ns = "http://www.w3.org/2000/svg";
  const layer = document.createElementNS(ns, "svg");
  layer.setAttribute("viewBox", root.getAttribute("viewBox") || `0 0 ${root.getAttribute("width")} ${root.getAttribute("height")}`);
  layer.setAttribute("fill", "transparent");
  function copy(source: Element, parent: SVGElement) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && ["text", "tspan"].includes(parent.localName)) {
        parent.append(child.textContent ?? "");
        continue;
      }
      if (!(child instanceof Element) || child.getAttribute("aria-hidden") === "true") continue;
      const tag = child.localName;
      if (tag !== "g" && tag !== "a" && tag !== "text" && tag !== "tspan") continue;
      const part = document.createElementNS(ns, tag === "a" ? "g" : tag);
      for (const name of geometry) {
        const value = child.getAttribute(name);
        if (value) part.setAttribute(name, value);
      }
      copy(child, part);
      if (part.hasChildNodes()) parent.append(part);
    }
  }
  copy(root, layer);
  if (layer.hasChildNodes()) return layer;
}

function SlideText({ layer }: { layer: SVGSVGElement }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = host.current!;
    node.replaceChildren(layer);
    return () => node.replaceChildren();
  }, [layer]);
  return <Box ref={host} sx={{ position: "absolute", inset: 0, "& svg": { width: "100%", height: "100%" },
    "& text": { whiteSpace: "pre", cursor: "text", userSelect: "text" },
    "& ::selection": { backgroundColor: "rgba(55, 145, 240, .32)", color: "transparent" } }} />;
}

const padding = 12;
const retainedSlideCount = 16;
const phaseLabels: Record<SlidePhase | "initializing", string> = {
  initializing: "正在准备幻灯片预览…",
  download: "正在下载 PowerPoint 文件…",
  unpack: "正在解包 PowerPoint 文件…",
  parse: "正在解析幻灯片…",
  render: "正在渲染幻灯片…",
};

export default function PptxRenderer({ document }: PreviewRendererProps) {
  return <SlidePreview key={document.uri} document={document} />;
}

function SlidePreview({ document: { uri, fileData } }: PreviewRendererProps) {
  const reportFailure = useContext(PreviewErrorContext);
  const { pageRequest, preparation, position, positionChanged } = useContext(FilePreviewContext) ?? {};
  const remoteSize = preparation?.remoteSize;
  const zoom = usePreviewZoom();
  const textRequests = useRef(new Map<number, ((text?: string) => void)[]>());
  const readPage = useCallback((page: number) => new Promise<string>((resolve, reject) => {
    const index = page - 1;
    if (!worker.current) return reject(new Error("课件已关闭。"));
    const queue = textRequests.current.get(index) ?? [];
    queue.push(text => text === undefined ? reject(new Error("无法读取本页文字。")) : resolve(text));
    textRequests.current.set(index, queue);
    if (queue.length === 1) worker.current.postMessage({ index, text: true } satisfies SlideRequest);
  }), []);
  const worker = useRef<Worker>();
  const pending = useRef<number>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const { motion, track, stop } = usePageMotion();
  const appliedRequest = useRef<string>();
  const firstPreview = useRef<{
    started: number;
    phase: SlidePhase | "initializing";
    presentation?: PresentationTiming;
    slide?: SlideTiming;
    reported?: boolean;
  }>();
  const [phase, setPhase] = useState<SlidePhase | "initializing">("initializing");
  const [metadata, setMetadata] = useState<{ total: number; ratio: number }>();
  const [slides, setSlides] = useState(new Map<number, RenderedSlide | null>());
  const [viewport, setViewport] = useState({ top: 0, height: 0, width: 0 });

  const ratios = useMemo(() => Array<number>(metadata?.total ?? 0).fill(metadata?.ratio ?? 9 / 16), [metadata]);
  const width = Math.max(1, Math.floor(viewport.width * zoom.scale));
  const layout = useMemo(() => getPdfPageLayout(ratios, width), [ratios, width]);
  const previousLayout = useRef(layout);
  const requestedIndex = pageRequest && pageRequest.key !== appliedRequest.current ? pageRequest.page - 1 : undefined;
  const requestedTop = requestedIndex === undefined ? undefined : layout.offsets[requestedIndex];
  const top = requestedTop ?? viewport.top;
  const range = getPdfPageWindow(layout.offsets, top, viewport.height);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const slideHeight = Math.max(1, Math.floor(width * (metadata?.ratio ?? 9 / 16)));
  const currentIndex = Math.min(Math.max(0, ratios.length - 1), Math.floor(Math.max(0, top) / (slideHeight + PDF_PAGE_GAP)));

  useLayoutEffect(() => {
    if (position && metadata && position.current.page !== currentIndex + 1) {
      position.current.page = currentIndex + 1;
      positionChanged?.();
    }
  }, [position, metadata, currentIndex, positionChanged]);

  const measure = useCallback(() => {
    const element = scrollRef.current;
    if (!element?.clientWidth || !element.clientHeight) return;
    const next = { top: element.scrollTop - padding, height: element.clientHeight, width: Math.max(1, element.clientWidth - 2 * padding) };
    setViewport((previous) => previous.top === next.top && previous.width === next.width && previous.height === next.height ? previous : next);
  }, []);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => { frame = undefined; measure(); });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    const onScroll = () => {
      if (track(element.scrollTop, element.clientHeight) === "reading") schedule();
      else measure();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [measure, track]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element?.clientHeight || !viewport.width || !metadata) return;
    if (pageRequest && requestedIndex !== undefined) {
      if (requestedTop !== undefined) element.scrollTop = padding + requestedTop;
      stop();
      appliedRequest.current = pageRequest.key;
    } else if (previousLayout.current !== layout && previousLayout.current.offsets.length) {
      element.scrollTop = padding + getPdfAnchoredTop(previousLayout.current, layout, element.scrollTop - padding);
    }
    previousLayout.current = layout;
    measure();
  }, [metadata, layout, pageRequest, requestedIndex, requestedTop, viewport.width, measure, stop]);

  useEffect(() => {
    const timing = { started: performance.now(), phase: "initializing" as SlidePhase | "initializing" };
    firstPreview.current = timing;
    const failPreview = () => {
      if (!firstPreview.current?.reported) {
        if (firstPreview.current) firstPreview.current.reported = true;
        logDiagnostic(LOG_LEVEL_WARN, "preview.pptx", {
          outcome: "failed", phase: timing.phase, elapsedMs: Math.round(performance.now() - timing.started),
        });
      }
      reportFailure?.();
    };
    let preview: Worker;
    try {
      preview = new Worker(new URL("../lib/pptx_preview_worker.ts", import.meta.url), { type: "module" });
    } catch {
      failPreview();
      return;
    }
    let cancelled = false;
    const cache = new Map<number, RenderedSlide | null>();
    const requests = textRequests.current;
    worker.current = preview;
    pending.current = undefined;
    preview.onmessage = ({ data }: MessageEvent<SlideResponse>) => {
      if (cancelled) return;
      if (data.type === "progress") {
        timing.phase = data.phase;
        if (!firstPreview.current?.reported) setPhase(data.phase);
        return;
      }
      if (data.type === "ready") {
        if (firstPreview.current) firstPreview.current.presentation = data.timing;
        setMetadata(data);
        setPhase("parse");
        return;
      }
      if (data.type === "text") {
        requests.get(data.index)?.forEach(resolve => resolve(data.text));
        requests.delete(data.index);
        return;
      }
      const index = data.index;
      if (index === undefined) {
        failPreview();
        return;
      }
      if (pending.current === index) pending.current = undefined;
      if (data.type === "slide" && firstPreview.current) firstPreview.current.slide ??= data.timing;
      const url = data.type === "slide" ? URL.createObjectURL(new Blob([data.svg], { type: "image/svg+xml" })) : null;
      const old = cache.get(index);
      if (old) URL.revokeObjectURL(old.url);
      cache.set(index, url && data.type === "slide" ? { url, layer: textLayer(data.svg) } : null);
      const { start, end } = rangeRef.current;
      for (const [cachedIndex, cachedUrl] of cache) {
        if (cache.size <= retainedSlideCount) break;
        if (cachedIndex >= start && cachedIndex < end) continue;
        if (cachedUrl) URL.revokeObjectURL(cachedUrl.url);
        cache.delete(cachedIndex);
      }
      setSlides(new Map(cache));
    };
    preview.onerror = () => { if (!cancelled) failPreview(); };
    if (fileData) {
      const data = fileData.slice(0);
      preview.postMessage({ data } satisfies SlideRequest, [data]);
    } else {
      preview.postMessage({ uri, ...(remoteSize !== undefined && { size: remoteSize }) } satisfies SlideRequest);
    }
    return () => {
      cancelled = true;
      preview.terminate();
      requests.forEach(queue => queue.forEach(resolve => resolve()));
      requests.clear();
      worker.current = undefined;
      pending.current = undefined;
      for (const url of cache.values()) if (url) URL.revokeObjectURL(url.url);
      if (firstPreview.current === timing && !firstPreview.current.reported && timing.phase !== "initializing") {
        logDiagnostic(LOG_LEVEL_INFO, "preview.pptx", {
          outcome: "closed", phase: timing.phase, elapsedMs: Math.round(performance.now() - timing.started),
        });
      }
    };
  }, [uri, fileData, reportFailure, remoteSize]);

  useEffect(() => {
    if (!metadata || !worker.current || pending.current !== undefined || !viewport.width || motion === "seeking") return;
    const neighbours = Array.from({ length: range.end - range.start }, (_, offset) => range.start + offset)
      .filter(index => layout.offsets[index] < top + viewport.height && layout.offsets[index] + slideHeight > top
        || motion === "reading")
      .sort((a, b) => Number(a < currentIndex) - Number(b < currentIndex) || a - b);
    const index = neighbours.find((item) => !slides.has(item));
    if (index === undefined) return;
    pending.current = index;
    worker.current.postMessage({ index } satisfies SlideRequest);
  }, [metadata, slides, range.start, range.end, currentIndex, viewport.width, motion, layout, top, viewport.height, slideHeight]);

  const reportFirstPreview = () => {
    const timing = firstPreview.current;
    if (!timing?.presentation || !timing.slide || timing.reported) return;
    timing.reported = true;
    const workerMs = performance.now() - timing.started;
    const { bytes, source, downloadMs, unpackMs, metadataMs } = timing.presentation;
    logDiagnostic(LOG_LEVEL_INFO, "preview.pptx", {
      bytes, source, pages: metadata?.total, fromDisk: preparation?.fromDisk,
      referenceMs: preparation?.referenceMs === undefined ? undefined : Math.round(preparation.referenceMs),
      prepareMs: Math.round(preparation?.prepareMs ?? 0),
      cacheLookupMs: preparation?.cacheLookupMs === undefined ? undefined : Math.round(preparation.cacheLookupMs),
      downloadMs: Math.round(downloadMs), unpackMs: Math.round(unpackMs), metadataMs: Math.round(metadataMs),
      firstSlideParseMs: Math.round(timing.slide.parseMs), firstSlideRenderMs: Math.round(timing.slide.renderMs),
      workerToImageMs: Math.round(workerMs),
      totalMs: Math.round(workerMs + (preparation?.prepareMs ?? 0) + (preparation?.referenceMs ?? 0)),
    });
  };

  const jump = (page: number) => {
    const offset = layout.offsets[page - 1];
    if (scrollRef.current && offset !== undefined) {
      stop();
      scrollRef.current.scrollTop = padding + offset;
      measure();
    }
  };
  return <RendererShell toolbar={metadata && <PagedControls page={currentIndex + 1} count={metadata.total}
    onJump={jump} zoom={zoom} read={readPage} />} contentSx={{ overflow: "hidden" }}>
    <Box ref={scrollRef} data-pptx-scroll sx={{ height: "100%", overflow: "auto", overflowAnchor: "none", p: `${padding}px`, bgcolor: "background.default" }}>
      {!metadata ? <Box sx={{ height: "100%", display: "grid", placeItems: "center" }}>
        <Stack spacing={1} alignItems="center" role="status">
          <CircularProgress size={28} aria-label="正在读取幻灯片" />
          <Typography variant="body2" color="text.secondary">
            {phase === "initializing" && preparation?.fromDisk ? "正在读取本地课件…" : phaseLabels[phase]}
          </Typography>
        </Stack>
      </Box> : <Box data-pptx-pages style={{ height: layout.height, minHeight: layout.height + Math.max(0, viewport.height - slideHeight - padding), width }} sx={{ position: "relative", mx: "auto" }}>
        {layout.offsets.slice(range.start, range.end).map((offset, position) => {
          const index = range.start + position;
          const slide = slides.get(index);
          return <Box key={index} data-slide={index + 1} style={{ top: offset, height: slideHeight }}
            sx={{ position: "absolute", width: "100%", display: "grid", placeItems: "center", bgcolor: "background.paper", overflow: "hidden" }}>
            {slide ? <><Box component="img" draggable={false} src={slide.url} alt={`第 ${index + 1} 页幻灯片`} onError={() => reportFailure?.()} onLoad={reportFirstPreview}
              sx={{ display: "block", width: "100%", height: "100%", objectFit: "contain", userSelect: "none" }} />
              {slide.layer && <SlideText layer={slide.layer} />}</>
              : slide === null ? <Typography variant="body2" color="text.secondary">第 {index + 1} 页无法预览</Typography>
                : !slides.size && index === currentIndex && motion === "reading"
                  ? <Typography variant="body2" color="text.secondary" role="status">{phaseLabels[phase]}</Typography>
                  : <Typography variant="body2" color="text.secondary" aria-hidden>{index + 1}</Typography>}
          </Box>;
        })}
      </Box>}
    </Box>
  </RendererShell>;
}
