import { Box, Typography } from "@mui/material";
import { RotateCcw, RotateCw, Scan } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { PreviewRendererProps } from "../lib/preview_format";
import { PreviewButton, PreviewToolbar, ZoomControls } from "./preview_controls";
import { PreviewErrorContext } from "./preview_error";
import { FilePreviewContext } from "./preview_pdf_question";
import RendererShell from "./renderer_shell";
import { usePreviewUrl } from "./use_preview_url";
import { usePreviewZoom } from "./use_preview_zoom";

export default function ImageRenderer({ document }: PreviewRendererProps) {
  const src = usePreviewUrl(document);
  const onError = useContext(PreviewErrorContext);
  const position = useContext(FilePreviewContext)?.position;
  const [rotation, setRotation] = useState(position?.current.rotation ?? 0);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number }>();
  const swapped = rotation % 180 !== 0;
  const width = swapped ? natural.height : natural.width;
  const height = swapped ? natural.width : natural.height;
  const fit = width && height && viewport.width && viewport.height ?
    Math.min(1, Math.max(1, viewport.width - 24) / width, Math.max(1, viewport.height - 24) / height) : 1;
  const zoom = usePreviewZoom(0.2, Math.max(5, Math.ceil(1 / fit)));
  const ratio = fit * zoom.scale;
  const fullSize = Math.abs(ratio - 1) < 0.01;
  const pan = width * ratio > viewport.width || height * ratio > viewport.height;

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (position) position.current.rotation = rotation;
    const element = container.current;
    if (!element || !width) return;
    element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
    element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
  }, [rotation, width, position, ratio]);

  const toggleSize = () => zoom.change(fullSize ? 1 : 1 / fit);
  return <RendererShell toolbar={<PreviewToolbar>
    {natural.width > 0 && <Typography variant="caption" color="text.secondary">
      {natural.width} × {natural.height}
    </Typography>}
    <ZoomControls zoom={zoom} resetLabel="适应窗口" />
    <PreviewButton label="原始尺寸" pressed={fullSize} disabled={!width} onClick={toggleSize}><Scan /></PreviewButton>
    <PreviewButton label="向左旋转" onClick={() => setRotation((rotation + 270) % 360)}><RotateCcw /></PreviewButton>
    <PreviewButton label="向右旋转" onClick={() => setRotation((rotation + 90) % 360)}><RotateCw /></PreviewButton>
  </PreviewToolbar>} contentSx={{ overflow: "hidden" }}>
    <Box ref={container} onDoubleClick={toggleSize}
      onPointerDown={event => {
        if (!pan || event.button !== 0) return;
        const node = event.currentTarget;
        node.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
      }}
      onPointerMove={event => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const { x, y, left, top } = drag.current;
        event.currentTarget.scrollLeft = left + x - event.clientX;
        event.currentTarget.scrollTop = top + y - event.clientY;
      }}
      onLostPointerCapture={() => { drag.current = undefined; }}
      sx={{ height: "100%", overflow: "auto", overscrollBehavior: "contain", cursor: pan ? "grab" : "default",
        "&:active": { cursor: pan ? "grabbing" : "default" }, touchAction: pan ? "none" : "auto", userSelect: "none" }}>
      <Box sx={{ minHeight: "100%", minWidth: "100%", width: "max-content", display: "grid", placeItems: "center" }}>
        <Box sx={{ position: "relative", overflow: "hidden",
          backgroundImage: "repeating-conic-gradient(#80808021 0 25%,transparent 0 50%)", backgroundSize: "20px 20px" }}
          style={{ width: width * ratio, height: height * ratio }}>
          {src && <img src={src} alt={document.fileName} draggable={false}
            onLoad={({ currentTarget }) => setNatural({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
            onError={() => onError?.("图片无法显示，请检查文件是否完整。")}
            style={{ position: "absolute", left: "50%", top: "50%", maxWidth: "none", maxHeight: "none",
              width: natural.width * ratio, height: natural.height * ratio,
              transform: "translate(-50%, -50%) rotate(" + rotation + "deg)" }} />}
        </Box>
      </Box>
    </Box>
  </RendererShell>;
}
