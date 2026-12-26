import { expect, it } from "vitest";
import { utils, write } from "xlsx";
import { findCells, readSheetPage, readWorkbook, sheetsOf } from "./spreadsheet_reader";

it("keeps repeated and blank CSV headers, quoted fields and leading zeroes in their columns", () => {
  const source = '成绩,成绩,,学号,备注\r\n75,96,通过,00123,"甲,乙"\r\n';
  const book = readWorkbook(new TextEncoder().encode(source).buffer, "csv");
  const [info] = sheetsOf(book);
  const data = readSheetPage(book.Sheets[info.name], info, 1, 0, 20, 10);
  expect(data.header).toEqual(["成绩", "成绩", "", "学号", "备注"]);
  expect(data.rows[0]).toEqual(["75", "96", "通过", "00123", "甲,乙"]);
});

it("uses the real worksheet origin, formatted values and absolute cell positions across page boundaries", () => {
  const book = utils.book_new();
  const grid = utils.aoa_to_sheet([]);
  utils.sheet_add_aoa(grid, [["成绩", "成绩", "", "学号"], [75, 96, "通过", 123]], { origin: "D3" });
  grid.G4.z = "00000";
  utils.sheet_add_aoa(grid, [["下一页", "目标"]], { origin: "E55" });
  grid["!ref"] = "D3:G55";
  utils.book_append_sheet(book, grid, "期中");
  const loaded = readWorkbook(write(book, { type: "array", bookType: "xlsx" }), "xlsx");
  const [info] = sheetsOf(loaded);
  const sheet = loaded.Sheets[info.name];
  const first = readSheetPage(sheet, info, 1, 0, 5, 8);
  expect(first.labels).toEqual(["D", "E", "F", "G"]);
  expect(first.rows[0]).toEqual(["75", "96", "通过", "00123"]);
  expect(findCells(sheet, info, "目标", 10)).toEqual([{ row: 52, column: 2 }]);
  const page = readSheetPage(sheet, info, 51, 1, 10, 2);
  expect(page.firstRow).toBe(54);
  expect(page.rows).toEqual([["", ""], ["下一页", "目标"]]);
});
