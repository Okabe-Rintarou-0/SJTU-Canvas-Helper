import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { invoke } from "@tauri-apps/api/core";
import ArchiveRenderer from "../archive_renderer";
import { save } from "@tauri-apps/plugin-dialog";

const utf8 = (text: string) => Uint8Array.from(strToU8(text));

const mocks = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), icon: vi.fn(), message: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.message, null] }));
vi.mock("../../lib/utils", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/utils")>(),
  consoleLog: vi.fn(),
  renderFileNameIcon: mocks.icon,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("../code_renderer", async () => {
  const { decodePreviewText } = await import("../../lib/preview_bytes");
  return { default: ({ document }: { document: { fileData: ArrayBuffer } }) =>
    <div data-testid="archive-document">{decodePreviewText(document.fileData)}</div> };
});
vi.mock("libarchive.js", () => ({ Archive: { init: vi.fn(), open: mocks.open } }));

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
beforeEach(() => {
  vi.mocked(save).mockResolvedValue("D:/example");
  vi.mocked(invoke).mockResolvedValue("D:/");
  let next = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL.mockImplementation(() => "blob:archive-child-" + ++next);
    static revokeObjectURL = revokeObjectURL;
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

function state(fileName: string, fileData?: ArrayBuffer) {
  return { uri: "https://example.test/files/1/download", fileName, fileType: fileName.split(".").pop()!, fileData };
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
  const view = render(<ArchiveRenderer document={state("materials.zip", bytes.buffer)} />);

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
  expect(await screen.findByTestId("archive-document")).toHaveTextContent("第二份讲义");
  fireEvent.click(row(/第10份.txt/));
  await waitFor(() => expect(screen.getByTestId("archive-document")).toHaveTextContent("第十份讲义"));
  fireEvent.click(row(/第2份.txt/));
  await waitFor(() => expect(screen.getByTestId("archive-document")).toHaveTextContent("第二份讲义"));
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  view.rerender(<ArchiveRenderer document={state("different.zip", new Uint8Array(zipSync({ "新.txt": utf8("ok") })).buffer)} />);
  expect(await screen.findByRole("treeitem", { name: /新.txt/ })).toBeVisible();
  expect(revokeObjectURL).not.toHaveBeenCalled();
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
  const view = render(<ArchiveRenderer document={state("material.7z", new ArrayBuffer(3))} />);

  fireEvent.click(await screen.findByRole("treeitem", { name: /先.txt/ }));
  const viewer = await screen.findByTestId("archive-document");
  fireEvent.click(row(/慢.txt/));
  expect(viewer).toHaveTextContent("先");
  expect(screen.queryByText("正在解压文件…")).not.toBeInTheDocument();
  expect(await screen.findByText("正在解压文件…")).toBeVisible();
  fireEvent.click(row(/快.txt/));
  await waitFor(() => expect(screen.getByTestId("archive-document")).toHaveTextContent("快"));
  await act(async () => finishSlow(file("慢")));
  expect(screen.getByTestId("archive-document")).toHaveTextContent("快");
  fireEvent.click(row(/慢.txt/));
  await waitFor(() => expect(screen.getByTestId("archive-document")).toHaveTextContent("慢"));
  expect(slow).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "保存原文件" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_preview_bytes", utf8("慢").buffer, expect.anything()));

  view.unmount();
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(revokeObjectURL).not.toHaveBeenCalled();
});

it("navigates visible tree rows and their parents with arrow keys", async () => {
  const bytes = new Uint8Array(zipSync({ "资料/讲义.txt": utf8("notes"), "说明.txt": utf8("readme") })).buffer;
  render(<ArchiveRenderer document={state("materials.zip", bytes)} />);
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
  render(<ArchiveRenderer document={mainState} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("无法读取压缩包，请下载到本地查看。");
  expect(screen.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", mainState.uri);
});

it("uses native save action for unsupported entries inside a ZIP", async () => {
  vi.stubGlobal("DecompressionStream", undefined);
  const payload = Uint8Array.from([0x00, 0x01, 0x02, 0x03]);
  const bytes = new Uint8Array(zipSync({ "assets/model.bin": payload })).buffer;
  render(<ArchiveRenderer document={state("bundle.zip", bytes)} />);

  fireEvent.click(await screen.findByRole("treeitem", { name: /model\.bin/ }));
  expect(await screen.findByText("此格式暂不支持预览")).toBeVisible();
  expect(screen.queryByRole("link", { name: "下载原文件" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载原文件" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_preview_bytes", payload.buffer, expect.anything()));
  await waitFor(() => expect(screen.getByRole("button", { name: "下载原文件" })).toBeEnabled());
});
