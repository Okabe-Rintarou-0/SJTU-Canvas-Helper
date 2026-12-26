import { read, utils, type CellObject, type WorkBook, type WorkSheet } from "xlsx";
import { decodePreviewText } from "./preview_bytes";

export type SheetInfo = { name: string; rows: number; columns: number; firstRow: number; firstColumn: number };
export type SheetPage = { labels: string[]; header: string[]; rows: string[][]; firstRow: number };
export type SheetMatch = { row: number; column: number };

export function readWorkbook(data: ArrayBuffer, fileType: string) {
  if (fileType === "csv" || fileType === "tsv") {
    const text = decodePreviewText(data);
    // Keep identifiers, dates and formulas exactly as written in delimited text.
    return read(text, { type: "string", raw: true, cellFormula: false, ...(fileType === "tsv" && { FS: "\t" }) });
  }
  return read(data, { type: "array", cellHTML: false });
}

export function sheetsOf(book: WorkBook): SheetInfo[] {
  if (!book.SheetNames.length) throw new Error("工作簿中没有可读取的工作表。");
  return book.SheetNames.map(name => {
    const sheet = book.Sheets[name];
    const range = sheet?.["!ref"] ? utils.decode_range(sheet["!ref"]) : null;
    if (!range) return { name, rows: 0, columns: 0, firstRow: 0, firstColumn: 0 };
    const { s, e } = range;
    if (s.r < 0 || s.c < 0 || e.r < s.r || e.c < s.c || e.r > 1_048_575 || e.c > 16_383) {
      throw new Error("工作表的范围超出支持的行列数。");
    }
    return { name, rows: e.r - s.r + 1, columns: e.c - s.c + 1, firstRow: s.r, firstColumn: s.c };
  });
}

function display(cell?: CellObject) {
  if (!cell) return "";
  if (cell.f && cell.v == null) return "=" + cell.f;
  return cell.w ?? utils.format_cell(cell);
}

// Coordinates are relative to the sheet's occupied range, including the first
// row. Never turn headings into object keys: headings can be empty or repeated.
export function readSheetPage(sheet: WorkSheet, info: SheetInfo, row: number, column: number,
  rowCount: number, columnCount: number): SheetPage {
  const labels = Array.from({ length: Math.min(columnCount, info.columns - column) },
    (_, i) => utils.encode_col(info.firstColumn + column + i));
  const values = (r: number) => labels.map(label => display(sheet[label + (info.firstRow + r + 1)]));
  const rows = Array.from({ length: Math.min(rowCount, info.rows - row) }, (_, i) => values(row + i));
  return { labels, header: values(0), rows, firstRow: info.firstRow + row + 1 };
}

export function findCells(sheet: WorkSheet, info: SheetInfo, query: string, limit: number): SheetMatch[] {
  const matches: SheetMatch[] = [];
  const term = query.toLowerCase();
  if (!term) return matches;
  // Iterate populated cells, even when a far-away formatted cell makes the
  // declared worksheet range huge.
  for (const address in sheet) {
    if (!Object.prototype.hasOwnProperty.call(sheet, address) || address[0] === "!") continue;
    if (!display(sheet[address]).toLowerCase().includes(term)) continue;
    const { r, c } = utils.decode_cell(address);
    matches.push({ row: r - info.firstRow, column: c - info.firstColumn });
    if (matches.length >= limit) break;
  }
  return matches.sort((a, b) => a.row - b.row || a.column - b.column);
}
