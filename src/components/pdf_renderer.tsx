import type { PreviewRendererProps, PreviewDocument } from "../lib/preview_format";
import { Box, CircularProgress, Stack, Typography } from "@mui/material";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Document, Page, pdfjs } from "react-pdf";
import pdfWorkerSrc from "pdfjs-dist/build/pdf.worker.min.js?url";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { PreviewErrorContext } from "./preview_error";
import { FilePreviewContext } from "./preview_pdf_question";
import PdfSelectionAction from "./pdf_selection_action";
import RendererShell from "./renderer_shell";
import PagedControls from "./paged_controls";
import { usePreviewZoom } from "./use_preview_zoom";
import { useTextHighlights } from "./use_text_highlights";
import { getPdfAnchoredTop, getPdfPageLayout, getPdfPageWindow, pageAt } from "../lib/pdf_page_window";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;

// Resolve character maps and standard fonts offline, including CJK PDFs
// which reference predefined encodings instead of embedding their own map.
const pdfOptions = {
    isEvalSupported: false,
    cMapUrl: new URL("/assets/cmaps/", window.location.href).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("/assets/standard_fonts/", window.location.href).href,
};

function limitCanvasSize(width: number, ratio: number) {
    const limit = Math.sqrt(12_000_000 / (width * width * ratio));
    return limit < (window.devicePixelRatio || 1) ? limit : undefined;
}

export default function PdfRenderer({ document: currentDocument }: PreviewRendererProps) {
    const { fileData, uri } = currentDocument;
    const [source, setSource] = useState({ fileData, uri, revision: 0 });

    // Scope page geometry, pending links, and observers to one loaded document.
    if (source.fileData !== fileData || source.uri !== uri) {
        setSource({ fileData, uri, revision: source.revision + 1 });
        return null;
    }
    const pdfSource = fileData ?? uri;

    return <PdfViewer key={source.revision} currentDocument={currentDocument} fileData={pdfSource} />;
}

function PdfViewer({ currentDocument, fileData }: {
    currentDocument: PreviewDocument;
    fileData: string | ArrayBuffer;
}) {
    // Pass loaded data directly so PDF.js does not fetch a blob URL through CSP.
    // Keep the caller's buffer intact when PDF.js transfers its copy to a worker.
    const pdfFile = useMemo(
        () => typeof fileData === "string" ? fileData : fileData.slice(0),
        [fileData]
    );
    const onError = useContext(PreviewErrorContext);
    const pdfPreview = useContext(FilePreviewContext);
    const askAboutPdf = pdfPreview?.ask;
    const [loadError, setLoadError] = useState<string | null>(null);
    const handleLoadError = (error: Error) => {
        setLoadError(error.message);
        onError?.();
    };
    const containerRef = useRef<HTMLDivElement>(null);
    const pagesRef = useRef<HTMLDivElement>(null);
    const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
    const [ratios, setRatios] = useState<number[]>([]);
    const zoom = usePreviewZoom(0.5, 2.5);
    const { scale } = zoom;
    const [query, setQuery] = useState("");
    const highlights = useTextHighlights(containerRef, query, ".react-pdf__Page__textContent");
    const [viewport, setViewport] = useState({ top: 0, height: 0, width: 900 });
    const width = Math.max(1, Math.floor(viewport.width * scale));
    const layout = useMemo(() => getPdfPageLayout(ratios, width), [ratios, width]);
    const layoutRef = useRef(layout);
    const viewportRef = useRef(viewport);
    const pagesTopRef = useRef(0);
    const pageCountRef = useRef(0);
    const pendingPageRef = useRef<number | null>(null);
    const programmaticScrollRef = useRef<number | null>(null);
    const range = getPdfPageWindow(layout.offsets, viewport.top, viewport.height);
    const numPages = pdf?.numPages ?? 0;
    const currentPage = pageAt(layout.offsets, viewport.top + 1) + 1;
    const position = pdfPreview?.position;
    const initialPage = useRef(position?.current.page);
    useLayoutEffect(() => {
        if (position && ratios.length) position.current.page = currentPage;
    }, [currentPage, position, ratios.length]);
    const readPage = useCallback(async (number: number) => {
        if (!pdf) return "";
        const page = await pdf.getPage(number);
        const text = await page.getTextContent();
        return text.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
    }, [pdf]);

    useEffect(() => {
        if (!pdf) return;
        let active = true;
        setRatios([]);
        // Read dimensions serially, without rendering pages or fanning out promises.
        // Show the first page immediately, then append exact geometry in small batches.
        async function readDimensions() {
            const nextRatios: number[] = [];
            let fallbackRatio = Math.SQRT2;
            let hasReadablePage = false;
            for (let pageNumber = 1; pageNumber <= pdf!.numPages; pageNumber++) {
                if (!active) return;
                let ratio = fallbackRatio;
                let readable = false;
                try {
                    const page = await pdf!.getPage(pageNumber);
                    if (!active) return;
                    const { width, height } = page.getViewport({ scale: 1 });
                    if (width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height) && Number.isFinite(height / width)) {
                        ratio = height / width;
                        readable = true;
                    }
                } catch {
                    // Keep a bounded placeholder for this page; React-PDF displays
                    // its own page error. A damaged page must not hide healthy ones.
                    if (!active) return;
                }
                const firstReadablePage = readable && !hasReadablePage;
                if (firstReadablePage) fallbackRatio = ratio;
                hasReadablePage ||= readable;
                nextRatios.push(ratio);
                // If page 1 is damaged, expose the first readable successor too,
                // without waiting for the rest of the document's metadata.
                // Exact prefixes only append pages; previously published offsets stay put.
                if (pageNumber === 1 || firstReadablePage || pageNumber % 16 === 0) setRatios([...nextRatios]);
            }
            if (active) setRatios(nextRatios);
        }
        void readDimensions();
        // Document owns the PDF worker/loading task. Its cleanup destroys that task;
        // this guard only stops our metadata loop and ignores any late result.
        return () => { active = false; };
    }, [pdf]);

    const measure = useCallback(() => {
        const container = containerRef.current;
        if (!container?.clientWidth || !container.clientHeight) return;
        const pagesTop = pagesRef.current
            ? pagesRef.current.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
            : 0;
        const next = {
            top: container.scrollTop - pagesTop,
            height: container.clientHeight,
            width: Math.max(1, Math.floor(container.clientWidth - 32)),
        };
        // A taller viewport can clamp scrollTop even without changing page sizes.
        // Record that browser adjustment before its queued scroll event arrives.
        if (next.height !== viewportRef.current.height) {
            programmaticScrollRef.current = container.scrollTop;
        }
        pagesTopRef.current = pagesTop;
        // A width change will replace page geometry on the next commit. Retain the
        // old logical position until that layout effect maps it to the new sizes.
        viewportRef.current = { ...next, top: next.width === viewportRef.current.width ? next.top : viewportRef.current.top };
        setViewport((previous) => previous.top === next.top && previous.height === next.height && previous.width === next.width
            ? previous : next);
    }, []);

    const scrollToPage = useCallback((pageIndex: number) => {
        const container = containerRef.current;
        const pages = pagesRef.current;
        const offset = layoutRef.current.offsets[pageIndex];
        if (!container || !pages || offset === undefined) return false;
        const pagesTop = pages.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
        container.scrollTop = pagesTop + offset;
        programmaticScrollRef.current = container.scrollTop;
        measure();
        return true;
    }, [measure]);

    useLayoutEffect(() => {
        const previous = layoutRef.current;
        const previousTop = viewportRef.current.top;
        layoutRef.current = layout;
        pageCountRef.current = numPages;
        const pending = pendingPageRef.current;
        if (pending !== null && scrollToPage(pending)) {
            pendingPageRef.current = null;
            return;
        }
        const container = containerRef.current;
        const pages = pagesRef.current;
        if (previous !== layout && previous.offsets.length && container?.clientWidth && pages) {
            const pagesTop = pages.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
            container.scrollTop = pagesTop + getPdfAnchoredTop(previous, layout, previousTop);
            // Geometry can clamp this assignment at the prefix boundary. Its actual
            // scroll event is programmatic, not a cancellation of the pending link.
            programmaticScrollRef.current = container.scrollTop;
        }
        measure();
    }, [layout, numPages, measure, scrollToPage]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        let active = true;
        let frame: number | null = null;
        const schedule = () => {
            if (!active || frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                if (active) measure();
            });
        };
        const onScroll = () => {
            // Ignore the queued event from our own jump: a newer link may already
            // be pending. A different scroll position reflects newer scroll intent.
            const resized = container.clientHeight !== viewportRef.current.height;
            if (!resized && programmaticScrollRef.current !== container.scrollTop) pendingPageRef.current = null;
            programmaticScrollRef.current = null;
            // Capture position without a layout read, even if zoom happens before RAF.
            viewportRef.current = { ...viewportRef.current, top: container.scrollTop - pagesTopRef.current };
            schedule();
        };
        const observer = new ResizeObserver(schedule);
        observer.observe(container);
        container.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", schedule);
        return () => {
            active = false;
            observer.disconnect();
            container.removeEventListener("scroll", onScroll);
            window.removeEventListener("resize", schedule);
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [measure]);

    // React-PDF 7.5's link service keeps the initial callback: read current geometry
    // through refs so links to unmounted pages also work after zoom and resize.
    const jumpToPage = useCallback(({ pageIndex }: { pageIndex: number }) => {
        if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCountRef.current) return;
        // First-page links can be clicked before the rest of the geometry exists.
        // Keep only the latest valid target, scoped to this keyed document viewer.
        pendingPageRef.current = scrollToPage(pageIndex) ? null : pageIndex;
    }, [scrollToPage]);
    const requestedPage = pdfPreview?.pageRequest?.page ?? initialPage.current;
    const pageRequestKey = pdfPreview?.pageRequest?.key;
    useLayoutEffect(() => {
        if (requestedPage !== undefined && numPages > 0) jumpToPage({ pageIndex: requestedPage - 1 });
    }, [jumpToPage, numPages, requestedPage, pageRequestKey]);

    return (
        <RendererShell
            toolbar={pdf && <PagedControls page={currentPage} count={numPages} onJump={page => jumpToPage({ pageIndex: page - 1 })}
                read={readPage} zoom={zoom} onSearch={setQuery} />}
            contentSx={{ p: 0, overflow: "hidden" }}
        >
            <Stack
                ref={containerRef}
                data-pdf-scroll
                sx={{
                    width: "100%",
                    height: "100%",
                    position: "relative",
                    overflow: "auto",
                    overflowAnchor: "none",
                    "& > .react-pdf__Document": { flexShrink: 0 },
                    "& .react-pdf__Page": { boxShadow: 1 },
                    ...highlights.style,
                    p: 2,
                    bgcolor: "background.default",
                }}
            >
                <Document
                    externalLinkTarget="_blank"
                    externalLinkRel="noopener noreferrer"
                    file={pdfFile}
                    options={pdfOptions}
                    onItemClick={jumpToPage}
                    loading={
                        <Box sx={{ py: 8, display: "grid", placeItems: "center" }}>
                            <CircularProgress />
                        </Box>
                    }
                    error={
                        <Typography role="alert" color="error" sx={{ py: 4, px: 2 }}>
                            PDF 载入失败{loadError ? `：${loadError}` : "，请关闭预览后重试。"}
                        </Typography>
                    }
                    onLoadError={handleLoadError}
                    onSourceError={handleLoadError}
                    onLoadSuccess={setPdf}
                >
                    {ratios.length === 0 ? (
                        <Box sx={{ py: 8, display: "grid", placeItems: "center" }}>
                            <CircularProgress aria-label="正在读取 PDF 页面尺寸" />
                        </Box>
                    ) : (
                        <Box
                            ref={pagesRef}
                            data-pdf-pages
                            style={{ height: layout.height, minHeight: (layout.offsets[layout.offsets.length - 1] ?? 0) + viewport.height - 16, minWidth: width }}
                            sx={{ position: "relative", width: "100%" }}
                        >
                            {layout.offsets.slice(range.start, range.end).map((top, index) => (
                                <Box
                                    key={range.start + index}
                                    style={{ top }}
                                    sx={{ position: "absolute", width: "100%", display: "grid", placeItems: "center" }}
                                >
                                    <Page
                                        pageNumber={range.start + index + 1}
                                        width={width}
                                        devicePixelRatio={limitCanvasSize(width, ratios[range.start + index])}
                                        renderAnnotationLayer
                                        renderTextLayer
                                    />
                                </Box>
                            ))}
                        </Box>
                    )}
                </Document>
                {ratios.length > 0 && ratios.length < numPages ? (
                    <Typography role="status" variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
                        正在准备其余 PDF 页面…
                    </Typography>
                ) : null}
                {askAboutPdf && <PdfSelectionAction containerRef={containerRef}
                    ask={(excerpt) => askAboutPdf(excerpt, currentDocument)} />}
            </Stack>
        </RendererShell>
    );
}
