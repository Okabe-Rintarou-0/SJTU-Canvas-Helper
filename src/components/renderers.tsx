import { lazy, Suspense, type ComponentType } from "react";
import { Box, CircularProgress } from "@mui/material";
import { CODE_LIKE_EXTENSIONS } from "../lib/constants";
import { VideoRenderer, type DocRenderer, type DocRendererProps } from "@cyntler/react-doc-viewer";
import AudioRenderer from "./audio_renderer";
import ImageRenderer from "./img_renderer";
import MovRenderer from "./mov_renderer";
import { ARCHIVE_PREVIEW_TYPES } from "./preview_file_loader";

function lazyRenderer(
    load: () => Promise<{ default: ComponentType<DocRendererProps> }>,
    fileTypes: string[],
    weight = 1,
    fileLoader?: DocRenderer["fileLoader"],
): DocRenderer {
    const Renderer = lazy(load);
    const DeferredRenderer: DocRenderer = (props) => (
        <Suspense fallback={<Box role="status" aria-label="正在加载预览" sx={{ flex: 1, display: "grid", placeItems: "center" }}>
            <CircularProgress size={28} />
        </Box>}>
            <Renderer {...props} />
        </Suspense>
    );
    DeferredRenderer.fileTypes = fileTypes;
    DeferredRenderer.weight = weight;
    DeferredRenderer.fileLoader = fileLoader;
    return DeferredRenderer;
}

const completeFileLoad: NonNullable<DocRenderer["fileLoader"]> = ({ fileLoaderComplete }) => fileLoaderComplete();

const PdfRenderer = lazyRenderer(() => import("./pdf_renderer"), ['pdf'], 1, completeFileLoad);
const PptxRenderer = lazyRenderer(() => import("./pptx_renderer"), ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"], 1, completeFileLoad);
const CodeRenderer = lazyRenderer(() => import("./code_renderer"), CODE_LIKE_EXTENSIONS);
const DocxRenderer = lazyRenderer(() => import("./docx_renderer"), ["docx"]);
const ArchiveRenderer = lazyRenderer(() => import("./archive_renderer"), ARCHIVE_PREVIEW_TYPES, 1, completeFileLoad);
const XlsxRenderer = lazyRenderer(() => import("./xlsx_renderer"), ["xlsx", "xls"]);
const CsvRenderer = lazyRenderer(() => import("./csv_renderer"), ["csv"]);
const JupiterNotebookRenderer = lazyRenderer(() => import("./ipynb_renderer"), ['ipynb']);
const MarkdownRenderer = lazyRenderer(() => import("./markdown_renderer"), ["md", "markdown", "text/markdown"], 2);

export const BasicRenderers = [PdfRenderer, PptxRenderer, CsvRenderer, MovRenderer, VideoRenderer,
    CodeRenderer, DocxRenderer, ImageRenderer, MarkdownRenderer, ArchiveRenderer, JupiterNotebookRenderer, XlsxRenderer,
    AudioRenderer,
]

export const ArchiveSupportedRenderers = [PdfRenderer, PptxRenderer, CsvRenderer, MovRenderer, VideoRenderer,
    XlsxRenderer, CodeRenderer, DocxRenderer, ImageRenderer, MarkdownRenderer, ArchiveRenderer, JupiterNotebookRenderer,
    AudioRenderer,
]
