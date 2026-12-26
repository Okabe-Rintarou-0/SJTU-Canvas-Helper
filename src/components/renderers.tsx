import { Box, CircularProgress, Typography } from "@mui/material";
import { Component, lazy, Suspense, useCallback, useLayoutEffect, useRef, type ComponentType, type ReactNode } from "react";
import { previewKind, type PreviewDocument, type PreviewKind, type PreviewRendererProps } from "../lib/preview_format";
import { PreviewErrorContext } from "./preview_error";
import PreviewUnavailable from "./preview_unavailable";

const renderers: Record<Exclude<PreviewKind, "legacyOffice">, ComponentType<PreviewRendererProps>> = {
  pdf: lazy(() => import("./pdf_renderer")),
  pptx: lazy(() => import("./pptx_renderer")),
  docx: lazy(() => import("./docx_renderer")),
  code: lazy(() => import("./code_renderer")),
  markdown: lazy(() => import("./markdown_renderer")),
  spreadsheet: lazy(() => import("./spreadsheet_renderer")),
  notebook: lazy(() => import("./ipynb_renderer")),
  archive: lazy(() => import("./archive_renderer")),
  image: lazy(() => import("./img_renderer")),
  media: lazy(() => import("./media_renderer")),
};

class DocumentBoundary extends Component<{ children: ReactNode; onFailure: (reason: string) => void }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure("文件内容无法解析，请检查文件是否完整。"); }
  render() { return this.state.failed ? null : this.props.children; }
}

export function PreviewLoading({ label = "正在加载预览…" }: { label?: string }) {
  return <Box role="status" sx={{ flex: 1, minHeight: 80, display: "grid", placeContent: "center", justifyItems: "center", gap: 1.5 }}>
    <CircularProgress size={25} />
    <Typography variant="body2" color="text.secondary">{label}</Typography>
  </Box>;
}

export default function DocumentRenderer({ document, onFailure, onDownload, downloading }: {
  document: PreviewDocument; onFailure: (reason?: string) => void; onDownload?: () => void; downloading?: boolean;
}) {
  const failure = useRef(onFailure);
  useLayoutEffect(() => { failure.current = onFailure; }, [onFailure]);
  const reportFailure = useCallback((reason?: string) => failure.current(reason), []);
  const kind = previewKind(document.fileType);
  if (!kind || kind === "legacyOffice") {
    return <PreviewUnavailable document={document} fileName={document.fileName} onDownload={onDownload} downloading={downloading} />;
  }
  const Renderer = renderers[kind];
  return <DocumentBoundary key={document.uri} onFailure={onFailure}>
    <PreviewErrorContext.Provider value={reportFailure}>
      <Suspense fallback={<PreviewLoading />}>
        <Renderer document={document} />
      </Suspense>
    </PreviewErrorContext.Provider>
  </DocumentBoundary>;
}
