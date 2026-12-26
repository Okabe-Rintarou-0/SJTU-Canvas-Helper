import { Box, Stack, Typography } from "@mui/material";
import { lazy, memo, Suspense, useContext, useEffect, useMemo } from "react";
import styles from "../css/markdown.module.css";
import { decodePreviewText } from "../lib/preview_bytes";
import type { PreviewRendererProps } from "../lib/preview_format";
import MarkdownContent from "./markdown_content";
import { PreviewErrorContext } from "./preview_error";
import TextDocument from "./text_document";

type JsonObject = Record<string, unknown>;
type Cell = { type: string; source: string; count: string; outputs: JsonObject[] };
const HighlightedCode = lazy(() => import("./highlighted_agent_code"));

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, separator = "") {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every(part => typeof part === "string")) return value.join(separator);
}

function parseNotebook(buffer?: ArrayBuffer) {
  if (!buffer) return;
  try {
    const value: unknown = JSON.parse(decodePreviewText(buffer));
    if (!isObject(value) || !Array.isArray(value.cells)) return;
    const cells: Cell[] = [];
    for (const item of value.cells) {
      if (!isObject(item) || typeof item.cell_type !== "string") return;
      const source = text(item.source);
      if (source === undefined) return;
      cells.push({
        type: item.cell_type, source,
        count: typeof item.execution_count === "number" ? String(item.execution_count) : " ",
        outputs: Array.isArray(item.outputs) ? item.outputs.filter(isObject) : [],
      });
    }
    const metadata = isObject(value.metadata) ? value.metadata : {};
    const language = isObject(metadata.language_info) ? metadata.language_info.name : undefined;
    return { cells, language: typeof language === "string" ? language : "python" };
  } catch { return; }
}

// Never execute embedded JS, scripts or HTML from a submitted notebook. Prefer
// static figures and the plain-text representation in each MIME bundle.
const ansiStyle = new RegExp(String.fromCharCode(27) + "\\[[\\d;]*m", "g");
function Output({ output }: { output: JsonObject }) {
  const data = isObject(output.data) ? output.data : {};
  for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
    const encoded = text(data[mime]);
    if (encoded) return <img loading="lazy" alt="单元格输出" src={"data:" + mime + ";base64," + encoded} />;
  }
  const message = text(output.traceback, "\n") ?? text(output.text) ?? text(data["text/plain"]) ?? text(output.evalue);
  if (message !== undefined) return <Box component="pre"
    sx={{ color: output.output_type === "error" || output.name === "stderr" ? "error.main" : "text.primary", m: 0 }}>
    {message.replace(ansiStyle, "")}
  </Box>;
  const markdown = text(data["text/markdown"]);
  if (markdown) return <MarkdownContent recoverCjkStrong>{markdown}</MarkdownContent>;
  return <Typography variant="caption" color="text.secondary">此输出需要在 Jupyter 中查看。</Typography>;
}

const NotebookCell = memo(function NotebookCell({ cell, language }: { cell: Cell; language: string }) {
  if (cell.type === "markdown") return <MarkdownContent recoverCjkStrong renderMermaid highlightCode>{cell.source}</MarkdownContent>;
  if (cell.type !== "code") return <pre>{cell.source}</pre>;
  return <Box>
    <Typography component="div" variant="caption" color="text.secondary" sx={{ fontFamily: "monospace" }}>
      In [{cell.count}]
    </Typography>
    <pre>{cell.source.length > 20_000 ? cell.source : <Suspense fallback={cell.source}>
      <HighlightedCode source={cell.source} language={language} />
    </Suspense>}</pre>
    {cell.outputs.length > 0 && <Box sx={{ borderLeft: 2, borderColor: "divider", pl: 1.5, "& pre": { bgcolor: "transparent", py: 0.5 } }}>
      {cell.outputs.map((output, i) => <Output key={i} output={output} />)}
    </Box>}
  </Box>;
});

export default function NotebookRenderer({ document: { fileData } }: PreviewRendererProps) {
  const reportFailure = useContext(PreviewErrorContext);
  const notebook = useMemo(() => parseNotebook(fileData), [fileData]);
  useEffect(() => {
    if (!notebook) reportFailure?.("Notebook 文件格式无效，请确认文件完整且包含有效的单元格。");
  }, [notebook, reportFailure]);
  if (!notebook) return null;
  return <TextDocument>
    <Stack spacing={2} className={styles.markdown}>
      {!notebook.cells.length && <Typography color="text.secondary">这个 Notebook 没有单元格。</Typography>}
      {notebook.cells.map((cell, i) => <NotebookCell key={i} cell={cell} language={notebook.language} />)}
    </Stack>
  </TextDocument>;
}
