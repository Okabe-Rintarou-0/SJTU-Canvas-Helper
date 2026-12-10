import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocRendererProps } from "@cyntler/react-doc-viewer";
import type { IMainState } from "@cyntler/react-doc-viewer/dist/cjs/store/mainStateReducer";
import { strToU8, zipSync } from "fflate";
import { invoke } from "@tauri-apps/api/core";
import ArchiveRenderer from "../archive_renderer";
import { decodePreviewText } from "../preview_file_loader";

const utf8 = (text: string) => Uint8Array.from(strToU8(text));

const mocks = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), icon: vi.fn(), message: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.message, null] }));
vi.mock("../../lib/utils", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/utils")>(),
  consoleLog: vi.fn(),
  renderFileNameIcon: mocks.icon,
}));
vi.mock("../renderers", () => {
  const TextRenderer = ({ mainState }: DocRendererProps) => (
    <div data-testid="archive-document">{decodePreviewText(mainState.currentDocument?.fileData as ArrayBuffer)}</div>
  );
  TextRenderer.fileTypes = ["txt"];
  TextRenderer.weight = 1;
  return { ArchiveSupportedRenderers: [TextRenderer] };
});
vi.mock("libarchive.js", () => ({ Archive: { init: vi.fn(), open: mocks.open } }));

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
beforeEach(() => {
  let next = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL.mockImplementation(() => "blob:archive-child-" + ++next);
    static revokeObjectURL = revokeObjectURL;
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

function state(fileName: string, fileData?: ArrayBuffer): IMainState {
  return {
    currentFileNo: 0, documents: [], language: "en",
    currentDocument: { uri: "https://example.test/files/1/download", fileName, fileData },
  };
}

const row = (name: RegExp | string) => screen.getByRole("treeitem", { name });

it("indexes a real ZIP, reads one entry despite an unrelated invalid local header and reuses cached data", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("DecompressionStream", undefined);
  const bytes = new Uint8Array(zipSync({
    "课件/实验/坏文件.txt": utf8("unreadable"),
    "课件/实验/第2份.txt": utf8("第二份讲义"),
    "课件/实验/第10份.txt": utf8("第十份讲义"),
    "课件/实验/附录/深层.txt": utf8("appendix"),
  }));
  bytes[0] = 0;
  const view = render(<ArchiveRenderer mainState={state("materials.zip", bytes.buffer)} />);

  const tree = await screen.findByRole("tree", { name: "压缩包目录" });
  expect(row(/^课件$/)).toHaveAttribute("aria-expanded", "true");
  expect(row(/^实验$/)).toHaveAttribute("aria-expanded", "true");
  const rows = within(tree).getAllByRole("treeitem");
  expect(rows.slice(0, 3).map((item) => item.textContent)).toEqual(["课件", "实验", "附录"]);
  expect(rows.indexOf(row(/第2份.txt/))).toBeLessThan(rows.indexOf(row(/第10份.txt/)));
  expect(mocks.icon).toHaveBeenCalledWith("第2份.txt", 16);
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();

  fireEvent.click(row(/第2份.txt/));
  const viewer = await screen.findByTestId("archive-document");
  expect(viewer).toHaveTextContent("第二份讲义");
  fireEvent.click(row(/第10份.txt/));
  await waitFor(() => expect(viewer).toHaveTextContent("第十份讲义"));
  fireEvent.click(row(/第2份.txt/));
  await waitFor(() => expect(viewer).toHaveTextContent("第二份讲义"));
  expect(screen.getByTestId("archive-document")).toBe(viewer);
  expect(createObjectURL).toHaveBeenCalledTimes(2);
  expect(invoke).not.toHaveBeenCalled();

  view.rerender(<ArchiveRenderer mainState={state("different.zip", new Uint8Array(zipSync({ "新.txt": utf8("ok") })).buffer)} />);
  expect(await screen.findByRole("treeitem", { name: /新.txt/ })).toBeVisible();
  expect(revokeObjectURL.mock.calls).toEqual([["blob:archive-child-1"], ["blob:archive-child-2"]]);
});

it("keeps the previous preview while a worker is slow and ignores out-of-order extraction", async () => {
  const file = (text: string) => new File([text], text + ".txt");
  let finishSlow!: (value: File) => void;
  const slow = vi.fn(() => new Promise<File>((resolve) => { finishSlow = resolve; }));
  const quick = vi.fn(async () => file("快"));
  const first = vi.fn(async () => file("先"));
  mocks.open.mockResolvedValue({ close: mocks.close, getFilesObject: async () => ({
    "先.txt": { size: 3, extract: first }, "慢.txt": { size: 3, extract: slow }, "快.txt": { size: 3, extract: quick },
  }) });
  mocks.close.mockResolvedValue(undefined);
  const view = render(<ArchiveRenderer mainState={state("material.7z", new ArrayBuffer(3))} />);

  fireEvent.click(await screen.findByRole("treeitem", { name: /先.txt/ }));
  const viewer = await screen.findByTestId("archive-document");
  fireEvent.click(row(/慢.txt/));
  expect(viewer).toHaveTextContent("先");
  expect(screen.queryByText("正在解压文件…")).not.toBeInTheDocument();
  expect(await screen.findByText("正在解压文件…")).toBeVisible();
  fireEvent.click(row(/快.txt/));
  await waitFor(() => expect(viewer).toHaveTextContent("快"));
  await act(async () => finishSlow(file("慢")));
  expect(viewer).toHaveTextContent("快");
  fireEvent.click(row(/慢.txt/));
  await waitFor(() => expect(viewer).toHaveTextContent("慢"));
  expect(slow).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "下载文件" }));
  expect(invoke).toHaveBeenCalledWith("save_file_content", { content: [...strToU8("慢")], fileName: "慢.txt" });

  view.unmount();
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledTimes(3);
});

it("navigates visible tree rows and their parents with arrow keys", async () => {
  const bytes = new Uint8Array(zipSync({ "资料/讲义.txt": utf8("notes"), "说明.txt": utf8("readme") })).buffer;
  render(<ArchiveRenderer mainState={state("materials.zip", bytes)} />);
  const folder = await screen.findByRole("treeitem", { name: "资料" });
  act(() => folder.focus());
  fireEvent.keyDown(folder, { key: "ArrowRight" });
  const child = row(/讲义.txt/);
  fireEvent.keyDown(folder, { key: "ArrowRight" });
  expect(child).toHaveFocus();
  fireEvent.keyDown(child, { key: "ArrowDown" });
  const readme = row(/说明.txt/);
  expect(readme).toHaveFocus();
  fireEvent.keyDown(readme, { key: "ArrowUp" });
  fireEvent.keyDown(child, { key: "ArrowLeft" });
  expect(folder).toHaveFocus();
  fireEvent.keyDown(folder, { key: "ArrowLeft" });
  expect(folder).toHaveAttribute("aria-expanded", "false");
});

it("shows a localized download option if an external archive cannot be fetched", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  const mainState = state("materials.zip");
  render(<ArchiveRenderer mainState={mainState} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("无法读取压缩包，请下载到本地查看。");
  expect(screen.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", mainState.currentDocument?.uri);
});

it("uses native save action for unsupported entries inside a ZIP", async () => {
  vi.stubGlobal("DecompressionStream", undefined);
  const payload = Uint8Array.from([0x00, 0x01, 0x02, 0x03]);
  const bytes = new Uint8Array(zipSync({ "assets/model.bin": payload })).buffer;
  render(<ArchiveRenderer mainState={state("bundle.zip", bytes)} />);

  fireEvent.click(await screen.findByRole("treeitem", { name: /model\.bin/ }));
  expect(await screen.findByText("此格式暂不支持预览")).toBeVisible();
  expect(screen.queryByRole("link", { name: "下载原文件" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载原文件" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_file_content", {
    content: [0x00, 0x01, 0x02, 0x03],
    fileName: "model.bin",
  }));
  await waitFor(() => expect(screen.getByRole("button", { name: "下载原文件" })).toBeEnabled());
});
