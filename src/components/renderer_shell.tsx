import { Box, Stack, type SxProps, type Theme } from "@mui/material";
import { useContext, useRef, type ReactNode } from "react";
import { FilePreviewContext } from "./preview_pdf_question";
import DocumentSelectionAction from "./pdf_selection_action";
import { previewKind } from "../lib/preview_format";

export default function RendererShell({ toolbar, children, contentSx }: {
  toolbar?: ReactNode;
  children: ReactNode;
  contentSx?: SxProps<Theme>;
}) {
  const { document, ask } = useContext(FilePreviewContext) ?? {};
  const body = useRef<HTMLDivElement>(null);
  const kind = document && previewKind(document.fileType);
  // PDF uses its own text layer. An archive's nested reader owns its selection.
  const selectable = kind && ["pptx", "docx", "code", "markdown", "notebook", "spreadsheet"].includes(kind);
  return <Stack data-preview-surface sx={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, overflow: "hidden" }}>
    {toolbar}
    <Box ref={body} sx={[
      { position: "relative", flex: 1, minHeight: 0, minWidth: 0, overflow: "auto", overscrollBehavior: "contain", bgcolor: "background.default" },
      ...(Array.isArray(contentSx) ? contentSx : [contentSx]),
    ]}>
      {children}
      {selectable && document && ask && <DocumentSelectionAction containerRef={body} format={document.fileType.toLowerCase()}
        ask={excerpt => ask(excerpt, document)} />}
    </Box>
  </Stack>;
}
