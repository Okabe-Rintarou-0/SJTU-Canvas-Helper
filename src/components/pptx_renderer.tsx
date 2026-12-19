import type { DocRendererProps } from "@cyntler/react-doc-viewer";
import { Box, CircularProgress, Stack, Typography } from "@mui/material";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { getPdfAnchoredTop, getPdfPageLayout, getPdfPageWindow, PDF_PAGE_GAP } from "../lib/pdf_page_window";
import { logDiagnostic } from "../lib/diagnostics";
import { LOG_LEVEL_INFO, LOG_LEVEL_WARN } from "../lib/model";
import type { PresentationTiming, SlidePhase, SlideRequest, SlideResponse, SlideTiming } from "../lib/pptx_preview_worker";
import { FilePreviewContext } from "./preview_pdf_question";
import { PreviewErrorContext } from "./preview_error";
import { getPreviewBlob } from "./preview_file_loader";

const padding = 12;
const retainedSlideCount = 16;
const phaseLabels: Record<SlidePhase | "initializing", string> = {
  initializing: "正在准备幻灯片预览…",
  download: "正在下载 PowerPoint 文件…",
  unpack: "正在解包 PowerPoint 文件…",
  parse: "正在解析幻灯片…",
  render: "正在渲染幻灯片…",
};

export default function PptxRenderer({ mainState: { currentDocument } }: DocRendererProps) {
  return currentDocument && <SlidePreview key={currentDocument.uri} uri={currentDocument.uri} />;
}

function SlidePreview({ uri }: { uri: string }) {
  const reportFailure = useContext(PreviewErrorContext);
  const { pageRequest, preparation } = useContext(FilePreviewContext) ?? {};
  const remoteSize = preparation?.remoteSize;
  const worker = useRef<Worker>();
  const pending = useRef<number>();
  const scrollRef = useRef<HTMLDivElement>(null);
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
  const [slides, setSlides] = useState(new Map<number, string | null>());
  const [viewport, setViewport] = useState({ top: 0, height: 0, width: 0 });

  const ratios = useMemo(() => Array<number>(metadata?.total ?? 0).fill(metadata?.ratio ?? 9 / 16), [metadata]);
  const layout = useMemo(() => getPdfPageLayout(ratios, viewport.width), [ratios, viewport.width]);
  const previousLayout = useRef(layout);
  const requestedIndex = pageRequest && pageRequest.key !== appliedRequest.current ? pageRequest.page - 1 : undefined;
  const requestedTop = requestedIndex === undefined ? undefined : layout.offsets[requestedIndex];
  const top = requestedTop ?? viewport.top;
  const range = getPdfPageWindow(layout.offsets, top, viewport.height);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const slideHeight = Math.max(1, Math.floor(viewport.width * (metadata?.ratio ?? 9 / 16)));
  const currentIndex = Math.min(Math.max(0, ratios.length - 1), Math.floor(Math.max(0, top) / (slideHeight + PDF_PAGE_GAP)));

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
    element.addEventListener("scroll", schedule, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [measure]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element?.clientHeight || !viewport.width || !metadata) return;
    if (pageRequest && requestedIndex !== undefined) {
      if (requestedTop !== undefined) element.scrollTop = padding + requestedTop;
      appliedRequest.current = pageRequest.key;
    } else if (previousLayout.current !== layout && previousLayout.current.offsets.length) {
      element.scrollTop = padding + getPdfAnchoredTop(previousLayout.current, layout, element.scrollTop - padding);
    }
    previousLayout.current = layout;
    measure();
  }, [metadata, layout, pageRequest, requestedIndex, requestedTop, viewport.width, measure]);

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
    const cache = new Map<number, string | null>();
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
      const index = data.index;
      if (index === undefined) {
        failPreview();
        return;
      }
      if (pending.current === index) pending.current = undefined;
      if (data.type === "slide" && firstPreview.current) firstPreview.current.slide ??= data.timing;
      const url = data.type === "slide" ? URL.createObjectURL(new Blob([data.svg], { type: "image/svg+xml" })) : null;
      const old = cache.get(index);
      if (old) URL.revokeObjectURL(old);
      cache.set(index, url);
      const { start, end } = rangeRef.current;
      for (const [cachedIndex, cachedUrl] of cache) {
        if (cache.size <= retainedSlideCount) break;
        if (cachedIndex >= start && cachedIndex < end) continue;
        if (cachedUrl) URL.revokeObjectURL(cachedUrl);
        cache.delete(cachedIndex);
      }
      setSlides(new Map(cache));
    };
    preview.onerror = () => { if (!cancelled) failPreview(); };
    const localBlob = getPreviewBlob(uri);
    if (localBlob) {
      void localBlob.arrayBuffer().then((data) => {
        if (!cancelled) preview.postMessage({ data } satisfies SlideRequest, [data]);
      }).catch(() => { if (!cancelled) failPreview(); });
    } else {
      preview.postMessage({ uri, ...(remoteSize !== undefined && { size: remoteSize }) } satisfies SlideRequest);
    }
    return () => {
      cancelled = true;
      preview.terminate();
      worker.current = undefined;
      pending.current = undefined;
      for (const url of cache.values()) if (url) URL.revokeObjectURL(url);
      if (firstPreview.current === timing && !firstPreview.current.reported && timing.phase !== "initializing") {
        logDiagnostic(LOG_LEVEL_INFO, "preview.pptx", {
          outcome: "closed", phase: timing.phase, elapsedMs: Math.round(performance.now() - timing.started),
        });
      }
    };
  }, [uri, reportFailure, remoteSize]);

  useEffect(() => {
    if (!metadata || !worker.current || pending.current !== undefined || !viewport.width) return;
    const neighbours = Array.from({ length: range.end - range.start }, (_, offset) => range.start + offset)
      .sort((a, b) => Math.abs(a - currentIndex) - Math.abs(b - currentIndex));
    const index = neighbours.find((item) => !slides.has(item));
    if (index === undefined) return;
    pending.current = index;
    worker.current.postMessage({ index } satisfies SlideRequest);
  }, [metadata, slides, range.start, range.end, currentIndex, viewport.width]);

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

  return <Stack sx={{ width: "100%", height: "100%", minHeight: 0, overflow: "hidden" }}>
    {metadata && <Typography variant="caption" color="text.secondary" textAlign="center"
      sx={{ flexShrink: 0, py: 0.5, borderBottom: 1, borderColor: "divider" }}>
      {currentIndex + 1} / {metadata.total}
    </Typography>}
    <Box ref={scrollRef} data-pptx-scroll sx={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", overflowAnchor: "none", p: `${padding}px`, bgcolor: "background.default" }}>
      {!metadata ? <Box sx={{ height: "100%", display: "grid", placeItems: "center" }}>
        <Stack spacing={1} alignItems="center" role="status">
          <CircularProgress size={28} aria-label="正在读取幻灯片" />
          <Typography variant="body2" color="text.secondary">
            {phase === "initializing" && preparation?.fromDisk ? "正在读取本地课件…" : phaseLabels[phase]}
          </Typography>
        </Stack>
      </Box> : <Box data-pptx-pages style={{ height: layout.height }} sx={{ position: "relative" }}>
        {layout.offsets.slice(range.start, range.end).map((offset, position) => {
          const index = range.start + position;
          const url = slides.get(index);
          return <Box key={index} data-slide={index + 1} style={{ top: offset, height: slideHeight }}
            sx={{ position: "absolute", width: "100%", display: "grid", placeItems: "center", bgcolor: "background.paper", overflow: "hidden" }}>
            {url ? <Box component="img" src={url} alt={`第 ${index + 1} 页幻灯片`} onError={reportFailure} onLoad={reportFirstPreview}
              sx={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
              : url === null ? <Typography variant="body2" color="text.secondary">第 {index + 1} 页无法预览</Typography>
                : <Stack spacing={1} alignItems="center">
                  <CircularProgress size={24} aria-label={`正在读取第 ${index + 1} 页`} />
                  {!slides.size && index === currentIndex && <Typography variant="body2" color="text.secondary" role="status">
                    {phaseLabels[phase]}
                  </Typography>}
                </Stack>}
          </Box>;
        })}
      </Box>}
    </Box>
  </Stack>;
}
