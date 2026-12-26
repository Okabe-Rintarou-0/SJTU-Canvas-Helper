import { Box, Stack, Typography } from "@mui/material";
import { Music2 } from "lucide-react";
import { useContext, useEffect, useRef } from "react";
import { previewMime, type PreviewRendererProps } from "../lib/preview_format";
import { PreviewErrorContext } from "./preview_error";
import { usePreviewUrl } from "./use_preview_url";
import { FilePreviewContext } from "./preview_pdf_question";

export default function MediaRenderer({ document }: PreviewRendererProps) {
  const src = usePreviewUrl(document);
  const reportFailure = useContext(PreviewErrorContext);
  const position = useContext(FilePreviewContext)?.position;
  const media = useRef<HTMLMediaElement | null>(null);
  const audio = previewMime(document.fileType)?.startsWith("audio/");
  useEffect(() => {
    const element = media.current;
    const saved = position?.current;
    return () => {
      if (!element) return;
      if (saved && Number.isFinite(element.currentTime)) saved.time = element.currentTime;
      // Release native decoder and network resources when the file is hidden.
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [position, src]);
  if (!src) return null;
  const attrs = {
    src, controls: true, preload: "metadata",
    "aria-label": document.fileName,
    ref: (element: HTMLMediaElement | null) => { media.current = element; },
    onLoadedMetadata: () => {
      const time = position?.current.time;
      if (time && media.current && time < media.current.duration) media.current.currentTime = time;
    },
    onTimeUpdate: () => {
      if (position && media.current) position.current.time = media.current.currentTime;
    },
    onError: () => reportFailure?.("媒体无法播放，可能是网络问题或当前系统不支持该编码。"),
  } as const;
  if (audio) return <Stack alignItems="center" justifyContent="center" gap={2} sx={{ height: "100%", p: 2 }}>
    <Music2 size={42} strokeWidth={1.4} />
    <Typography variant="subtitle2" noWrap sx={{ maxWidth: "100%" }}>{document.fileName}</Typography>
    <audio {...attrs} style={{ width: "min(100%, 540px)" }} />
  </Stack>;
  return <Box sx={{ height: "100%", bgcolor: "#101216" }}>
    <video {...attrs} playsInline style={{ width: "100%", height: "100%", display: "block", objectFit: "contain" }} />
  </Box>;
}
