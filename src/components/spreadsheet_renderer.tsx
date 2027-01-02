import { Box, Stack, Tab, Tabs, Typography } from "@mui/material";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PreviewRendererProps } from "../lib/preview_format";
import type { SheetInfo, SheetMatch } from "../lib/spreadsheet_reader";
import type { TableRequest, TableResponse } from "../lib/spreadsheet_worker";
import { CopyButton, FindControls, PageControls, PreviewButton, PreviewToolbar, ZoomControls } from "./preview_controls";
import { PreviewErrorContext } from "./preview_error";
import { FilePreviewContext } from "./preview_pdf_question";
import RendererShell from "./renderer_shell";
import { PreviewLoading } from "./renderers";
import { usePreviewZoom } from "./use_preview_zoom";

const ROWS = 50;
const COLUMNS = 32;
const MATCHES = 10_000;

function tsvCell(value: string) {
  return /[\n\r\t"]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
}

export default function SpreadsheetRenderer({ document: { fileType, fileData } }: PreviewRendererProps) {
  const reportFailure = useContext(PreviewErrorContext);
  const { position, positionChanged, pageRequest } = useContext(FilePreviewContext) ?? {};
  const zoom = usePreviewZoom(0.7, 2);
  const worker = useRef<Worker>();
  const content = useRef<HTMLDivElement>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [sheet, setSheet] = useState(0);
  const [page, setPage] = useState(1);
  const [column, setColumn] = useState(0);
  const [loaded, setLoaded] = useState<Extract<TableResponse, { type: "page" }>>();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Extract<TableResponse, { type: "matches" }>>();
  const [index, setIndex] = useState(0);
  const info = sheets[sheet];
  const count = info ? Math.max(1, Math.ceil((info.rows - 1) / ROWS)) : 1;
  const row = (page - 1) * ROWS + 1;
  const data = loaded?.sheet === sheet && loaded.row === row && loaded.column === column ? loaded.page : undefined;
  const term = query.trim();
  const matches = term && results?.sheet === sheet && results.query === term ? results.matches : undefined;
  const target = matches?.[index];
  useEffect(() => {
    if (!pageRequest?.sheet) return;
    const index = sheets.findIndex(item => item.name === pageRequest.sheet);
    if (index < 0) return;
    setSheet(index);
    setPage(1);
    setColumn(0);
  }, [pageRequest?.key, pageRequest?.sheet, sheets]);

  useEffect(() => {
    const fail = () => reportFailure?.("表格读取失败，请检查文件是否损坏或受密码保护。");
    if (!fileData) { fail(); return; }
    let reader: Worker;
    try {
      reader = new Worker(new URL("../lib/spreadsheet_worker.ts", import.meta.url), { type: "module" });
    } catch { fail(); return; }
    worker.current = reader;
    reader.onerror = fail;
    reader.onmessage = ({ data }: MessageEvent<TableResponse>) => {
      if (data.type === "error") { fail(); return; }
      if (data.type === "ready") {
        const current = Math.max(0, data.sheets.findIndex(item => item.name === position?.current.sheet));
        setSheets(data.sheets);
        setSheet(current);
        setPage(Math.max(1, Math.min(position?.current.page ?? 1, Math.ceil((data.sheets[current].rows - 1) / ROWS))));
      } else if (data.type === "page") setLoaded(data);
      else setResults(data);
    };
    const bytes = fileData.slice(0);
    reader.postMessage({ type: "open", data: bytes, fileType } satisfies TableRequest, [bytes]);
    return () => {
      reader.terminate();
      worker.current = undefined;
    };
  }, [fileType, fileData, reportFailure, position]);

  useEffect(() => {
    if (!info) return;
    if (position) {
      const changed = position.current.sheet !== info.name;
      Object.assign(position.current, { sheet: info.name, page });
      if (changed) positionChanged?.();
    }
    worker.current?.postMessage({ type: "page", sheet, row, column, rowCount: ROWS, columnCount: COLUMNS } satisfies TableRequest);
  }, [column, info, page, position, positionChanged, row, sheet]);

  useEffect(() => {
    if (!term || !info) return;
    const timer = window.setTimeout(() => {
      worker.current?.postMessage({ type: "find", sheet, query: term, limit: MATCHES } satisfies TableRequest);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [info, sheet, term]);

  const jump = (match: SheetMatch) => {
    setPage(Math.floor(Math.max(0, match.row - 1) / ROWS) + 1);
    setColumn(Math.floor(match.column / COLUMNS) * COLUMNS);
  };
  useEffect(() => {
    setIndex(0);
    if (matches?.length) jump(matches[0]);
  }, [matches]);
  useLayoutEffect(() => {
    if (!content.current || !data) return;
    content.current.scrollTop = 0;
    content.current.scrollLeft = 0;
  }, [data]);
  useLayoutEffect(() => {
    if (data && target) content.current?.querySelector("[data-match]")?.scrollIntoView?.({ block: "center", inline: "center" });
  }, [data, target]);

  if (!info) return <PreviewLoading label="正在解析表格…" />;
  const match = (r: number, c: number) => target?.row === r && target.column === column + c || undefined;
  return <RendererShell toolbar={<>
    {sheets.length > 1 && <Tabs aria-label="工作表" value={sheet} variant="scrollable" scrollButtons="auto"
      sx={{ minHeight: 36, flexShrink: 0, bgcolor: "background.paper", "& button": { py: 0.5, minHeight: 36, textTransform: "none" } }}
      onChange={(_, sheet: number) => { setSheet(sheet); setPage(1); setColumn(0); }}>
      {sheets.map(item => <Tab key={item.name} label={item.name} />)}
    </Tabs>}
    <PreviewToolbar>
      <Typography variant="caption" color="text.secondary">{info.rows} 行 × {info.columns} 列</Typography>
      {count > 1 && <PageControls page={page} count={count} onJump={setPage} />}
      {info.columns > COLUMNS && <Stack direction="row" alignItems="center">
        <PreviewButton label="上一组列" disabled={!column} onClick={() => setColumn(column - COLUMNS)}><ChevronsLeft /></PreviewButton>
        <Typography variant="caption">{column + 1}–{Math.min(info.columns, column + COLUMNS)} 列</Typography>
        <PreviewButton label="下一组列" disabled={column + COLUMNS >= info.columns}
          onClick={() => setColumn(column + COLUMNS)}><ChevronsRight /></PreviewButton>
      </Stack>}
      <ZoomControls zoom={zoom} resetLabel="重置字号" />
      {data && <CopyButton label="复制当前页（含表头）" read={() =>
        [data.header, ...data.rows].map(row => row.map(tsvCell).join("\t")).join("\n")} />}
      <FindControls query={query} onChange={setQuery} index={index} count={matches?.length ?? 0}
        searching={!!term && !matches} unit={matches?.length === MATCHES ? "+" : ""} onMove={step => {
          if (!matches?.length) return;
          const next = (index + step + matches.length) % matches.length;
          setIndex(next);
          jump(matches[next]);
        }} />
    </PreviewToolbar>
  </>} contentSx={{ overflow: "hidden", bgcolor: "background.paper" }}>
    {!data ? <PreviewLoading /> : !data.labels.length ? <Typography sx={{ p: 2 }}>工作表为空。</Typography> :
      <Box ref={content} sx={{
        height: "100%", overflow: "auto", overscrollBehavior: "contain", fontSize: 13 * zoom.scale,
        "& table": { borderSpacing: 0, minWidth: "100%", textAlign: "left", fontVariantNumeric: "tabular-nums" },
        "& th, & td": { px: 1.5, py: 0.75, borderBottom: 1, borderRight: 1, borderColor: "divider",
          whiteSpace: "pre-wrap", maxWidth: "42em", minWidth: "9em", overflowWrap: "anywhere", verticalAlign: "top" },
        "& th": { position: "sticky", top: 0, zIndex: 1, bgcolor: "background.default", fontWeight: 600 },
        "& th:first-of-type": { left: 0, minWidth: "3em", textAlign: "center", color: "text.secondary" },
        "& tbody th": { top: "auto", fontWeight: 400 },
        "& thead th:first-of-type": { zIndex: 2 },
        "& th small": { color: "text.secondary", fontWeight: 400, display: "block" },
        "& tbody tr:hover": { bgcolor: "action.hover" },
        "& [data-match]": { boxShadow: "inset 0 0 0 2px #e7a227", bgcolor: "action.selected" },
      }}>
        <table aria-label={info.name}>
          <thead><tr>
            <th><small>行</small>{info.firstRow + 1}</th>
            {data.labels.map((label, i) => <th key={label} scope="col" data-match={match(0, i)}>
              <small>{label}</small>{data.header[i]}
            </th>)}
          </tr></thead>
          <tbody>{data.rows.map((cells, r) => <tr key={data.firstRow + r}>
            <th scope="row">{data.firstRow + r}</th>
            {cells.map((value, c) => <td key={data.labels[c]} data-match={match(row + r, c)}>{value}</td>)}
          </tr>)}</tbody>
        </table>
      </Box>}
  </RendererShell>;
}
