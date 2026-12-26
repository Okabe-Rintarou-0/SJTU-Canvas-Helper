import { Box, Typography } from "@mui/material";
import { open } from "@tauri-apps/plugin-shell";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CopyButton, FindControls, PreviewToolbar, WrapButton, ZoomControls } from "./preview_controls";
import { FilePreviewContext } from "./preview_pdf_question";
import RendererShell from "./renderer_shell";
import { usePreviewWrap } from "./use_preview_wrap";
import { usePreviewZoom } from "./use_preview_zoom";
import { useTextHighlights } from "./use_text_highlights";

export default function TextDocument({ children, text, pageWidth, tools }: {
  children: ReactNode; text?: string; pageWidth?: number; tools?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [fit, setFit] = useState(1);
  const [linkError, setLinkError] = useState(false);
  const wrapping = usePreviewWrap();
  const zoom = usePreviewZoom(0.6, 2.5);
  const position = useContext(FilePreviewContext)?.position;
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { ranges, style } = useTextHighlights(content, query);
  const selected = ranges[index];

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || pageWidth === 0) return;
    element.scrollTop = position?.current.scrollTop ?? 0;
    if (!pageWidth) return;
    const resize = () => setFit(Math.min(1, Math.max(0.1, (element.clientWidth - 24) / pageWidth)));
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, [position, pageWidth]);

  useEffect(() => {
    const element = root.current;
    if (!selected || !element || !selected.getBoundingClientRect) return;
    const rect = selected.getBoundingClientRect();
    const view = element.getBoundingClientRect();
    element.scrollTop += rect.top - view.top - (view.height - rect.height) / 2;
    if (rect.left < view.left || rect.right > view.right) element.scrollLeft += rect.left - view.left - 24;
    if (typeof Highlight === "undefined") {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(selected);
    } else {
      const active = new Highlight(selected);
      active.priority = 1;
      CSS.highlights.set("previewActiveMatch", active);
      return () => { if (CSS.highlights.get("previewActiveMatch") === active) CSS.highlights.delete("previewActiveMatch"); };
    }
  }, [selected]);

  return <RendererShell toolbar={<PreviewToolbar>
    {tools}
    {pageWidth === undefined && <WrapButton {...wrapping} />}
    <ZoomControls zoom={zoom} resetLabel={pageWidth !== undefined ? "适应宽度" : "重置字号"} />
    <CopyButton read={() => text ?? content.current?.innerText ?? ""} />
    <FindControls query={query} onChange={value => { setQuery(value); setIndex(0); }}
      count={ranges.length} index={index} unit={ranges.length === 5000 ? "+" : ""}
      onMove={step => { if (ranges.length) setIndex((index + step + ranges.length) % ranges.length); }} />
    {linkError && <Typography variant="caption" role="alert" color="error">无法打开此链接。</Typography>}
  </PreviewToolbar>} contentSx={{ overflow: "hidden" }}>
    <Box ref={root} onScroll={event => {
      if (position) position.current.scrollTop = event.currentTarget.scrollTop;
    }} onClick={event => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest("a");
      if (!link || !event.currentTarget.contains(link)) return;
      event.preventDefault();
      const href = link.getAttribute("href") ?? "";
      setLinkError(false);
      if (href.startsWith("#") && href.length > 1) {
        content.current?.querySelector("#" + CSS.escape(href.slice(1)))?.scrollIntoView();
      } else if (/^https?:\/\//i.test(href)) {
        void open(href).catch(() => setLinkError(true));
      } else setLinkError(true);
    }} sx={{
      height: "100%", overflow: "auto", overscrollBehavior: "contain", p: 1.5, userSelect: "text",
      ...style, "& ::highlight(previewActiveMatch)": { backgroundColor: "#f69634", color: "#211600" },
    }}>
      <Box ref={content} style={{ zoom: fit * zoom.scale }}
        sx={pageWidth !== undefined ? { minWidth: "max-content", color: "#171717" } : {
          maxWidth: "64em", mx: "auto", py: { xs: 1.5, sm: 3 }, px: { xs: 2, sm: 4 },
          bgcolor: "background.paper", borderRadius: 1, boxShadow: 1,
          overflowWrap: "anywhere",
          "& pre": { overflowX: "auto", whiteSpace: wrapping.wrap ? "pre-wrap" : "pre", bgcolor: "action.hover", p: 1.5, borderRadius: "6px" },
          "& table": { display: "block", overflowX: "auto", borderCollapse: "collapse" },
          "& th, & td": { border: 1, borderColor: "divider", py: 0.5, px: 1 },
          "& a": { color: "primary.main" },
        }}>{children}</Box>
    </Box>
  </RendererShell>;
}
