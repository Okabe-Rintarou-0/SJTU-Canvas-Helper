import { findCells, readSheetPage, readWorkbook, sheetsOf, type SheetInfo, type SheetMatch, type SheetPage } from "./spreadsheet_reader";

export type TableRequest = { type: "open"; data: ArrayBuffer; fileType: string }
  | { type: "page"; sheet: number; row: number; column: number; rowCount: number; columnCount: number }
  | { type: "find"; sheet: number; query: string; limit: number };
export type TableResponse = { type: "ready"; sheets: SheetInfo[] }
  | { type: "page"; sheet: number; row: number; column: number; page: SheetPage }
  | { type: "matches"; sheet: number; query: string; matches: SheetMatch[] }
  | { type: "error" };

let book: ReturnType<typeof readWorkbook>;
let sheets: SheetInfo[];
function respond(request: TableRequest): TableResponse {
  if (request.type === "open") {
    book = readWorkbook(request.data, request.fileType);
    sheets = sheetsOf(book);
    return { type: "ready", sheets };
  }
  const info = sheets[request.sheet];
  const sheet = book.Sheets[info.name];
  if (request.type === "find") {
    const { query, limit } = request;
    return { type: "matches", sheet: request.sheet, query, matches: findCells(sheet, info, query, limit) };
  }
  const { row, column, rowCount, columnCount } = request;
  return { type: "page", row, column, sheet: request.sheet, page: readSheetPage(sheet, info, row, column, rowCount, columnCount) };
}

self.addEventListener("message", ({ data }: MessageEvent<TableRequest>) => {
  try { self.postMessage(respond(data)); }
  catch { self.postMessage({ type: "error" } satisfies TableResponse); }
});
