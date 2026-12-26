import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePreview } from "../../lib/hooks";
import { generatedPreviewFile } from "../../lib/preview_format";
import { FilePreviewContent } from "../preview_modal";

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", listen: vi.fn().mockResolvedValue(() => {}) }),
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

it("only handles Space over a file and leaves typing and cursor keys to the editor", async () => {
  const files = [generatedPreviewFile("第一份.txt", "blob:first"), generatedPreviewFile("第二份.txt", "blob:second")];
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes("示例") })));
  function List() {
    const preview = usePreview({ footer: () => <textarea aria-label="评论" /> });
    return <>
      <input aria-label="过滤" />
      <div onMouseEnter={() => preview.onHoverEntry(files[0], files)} onMouseLeave={preview.onLeaveEntry}>文件</div>
      {preview.previewer}
    </>;
  }
  render(<List />);
  const space = { key: " " };
  expect(fireEvent.keyDown(document.body, space)).toBe(true);
  fireEvent.mouseEnter(screen.getByText("文件"));
  expect(fireEvent.keyDown(screen.getByLabelText("过滤"), space)).toBe(true);
  expect(fireEvent.keyDown(document.body, space)).toBe(false);
  const comment = await screen.findByLabelText("评论");
  expect(fireEvent.keyDown(comment, space)).toBe(true);
  expect(fireEvent.keyDown(comment, { key: "ArrowRight" })).toBe(true);
  expect(screen.getByText("第一份.txt")).toBeInTheDocument();
  fireEvent.keyDown(screen.getByText("第一份.txt"), { key: "ArrowRight" });
  fireEvent.keyDown(await screen.findByText("第二份.txt"), space);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps a malformed notebook recoverable and can display another file in the same panel", async () => {
  const panel = (name: string, value: string) => <FilePreviewContent
    files={[generatedPreviewFile(name, "")]} sourceBytes={bytes(value)} />;
  const view = render(panel("损坏.ipynb", '{"cells":['));
  expect(await screen.findByRole("alert", {}, { timeout: 10000 })).toHaveTextContent(/Notebook/);
  expect(screen.getByRole("button", { name: "下载原文件" })).toBeEnabled();
  view.rerender(panel("作业.ipynb", JSON.stringify({ cells: [{ cell_type: "raw", source: ["原始", "文本"] }] })));
  expect(await screen.findByText("原始文本")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
