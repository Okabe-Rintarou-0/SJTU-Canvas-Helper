import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EventCallback } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocRenderer, DocRendererProps, IDocument } from "@cyntler/react-doc-viewer";
import PreviewModal, { FilePreviewContent } from "../preview_modal";
import type { AppConfig, File } from "../../lib/model";
import { configSlice, configStore } from "../../lib/store";

const setPreviewMode = (mode?: AppConfig["file_preview_mode"]) => {
  configStore.dispatch(configSlice.actions.updateConfig({ file_preview_mode: mode } as AppConfig));
};

const mocks = vi.hoisted(() => ({
  loads: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn<(event: string, callback: EventCallback<string>) => Promise<() => void>>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ listen: mocks.listen }) }));
vi.mock("../../lib/utils", () => ({
  getFileType: async (name: string) => name.toLowerCase().split(".").pop(),
  renderFileNameIcon: () => null,
}));
vi.mock("../archive_renderer", () => ({
  default: ({ mainState }: DocRendererProps) => (
    <div data-testid="archive-renderer" data-has-buffer={String(mainState.currentDocument?.fileData instanceof ArrayBuffer)}>
      {mainState.currentDocument?.uri}
    </div>
  ),
}));
vi.mock("@cyntler/react-doc-viewer", async () => {
  const { useContext, useEffect } = await import("react");
  const { PreviewErrorContext } = await import("../preview_error");
  const { archivePreviewType } = await import("../preview_file_loader");
  const { FilePreviewContext } = await import("../preview_pdf_question");
  return { VideoRenderer: { fileTypes: ["video/mp4"] }, default: function DocumentViewer({
    documents, config, pluginRenderers,
  }: {
    documents: IDocument[];
    config: { header: { disableHeader: boolean } };
    pluginRenderers: DocRenderer[];
  }) {
    const onFailure = useContext(PreviewErrorContext);
    const ask = useContext(FilePreviewContext)?.ask;
    useEffect(() => { mocks.loads(documents); }, [documents]);
    const document = documents[0];
    const fileType = document?.fileType;
    const Archive = fileType && archivePreviewType(fileType)
      ? pluginRenderers.find((renderer) => renderer.fileTypes.includes(fileType))
      : undefined;
    if (Archive) return <Archive mainState={{ currentDocument: document, documents, currentFileNo: 0, language: "en" }} />;
    return <div data-testid="document-viewer" data-header-hidden={config.header.disableHeader}>
      {documents.map((doc) => doc.uri).join(",")}
      <button onClick={onFailure}>模拟渲染失败</button>
      {ask && <button onClick={() => void ask({ text: "选中的段落", startPage: 3, endPage: 4 }, documents[0])}>模拟选中提问</button>}
    </div>;
  } };
});
beforeEach(() => {
  mocks.invoke.mockResolvedValue(undefined);
  mocks.listen.mockResolvedValue(vi.fn());
});
afterEach(() => { cleanup(); setPreviewMode(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("passes the PDF excerpt and its source to Agents before closing a modal", async () => {
  const files = [{ id: 12, url: "blob:one", display_name: "课程.pdf" } as File];
  const ask = vi.fn().mockResolvedValue(true);
  const close = vi.fn();
  render(<PreviewModal open files={files} pdfSource={{ fileId: 12, courseId: 7 }} onAskAboutPdf={ask} handleCancelPreview={close} />);
  const button = await screen.findByRole("button", { name: "模拟选中提问" });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(ask).toHaveBeenCalledWith({
    id: expect.any(String), kind: "pdfExcerpt", label: "课程.pdf · 第 3–4 页", text: "选中的段落", startPage: 3, endPage: 4,
    file: { fileId: 12, courseId: 7 },
  });
});

it("removes the empty document header for a single inline PDF and keeps navigation for multiple PDFs", async () => {
  const files = [
    { url: "blob:one", display_name: "第一份.pdf" } as File,
    { url: "blob:two", display_name: "第二份.pdf" } as File,
  ];
  const view = render(<PreviewModal open files={files.slice(0, 1)} />);
  expect(await screen.findByTestId("document-viewer")).toHaveAttribute("data-header-hidden", "true");
  view.rerender(<PreviewModal open files={files} />);
  expect(await screen.findByText("blob:one,blob:two")).toHaveAttribute("data-header-hidden", "false");
});

it("opens a separate window only when requested from the embedded preview", async () => {
  setPreviewMode("canvas");
  mocks.invoke.mockResolvedValue(undefined);
  const file = { id: 71, url: "https://example.test/window.pdf", display_name: "课程.pdf" } as File;
  render(<PreviewModal open files={[file]} />);
  fireEvent.click(await screen.findByRole("button", { name: "在独立窗口打开" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenLastCalledWith("open_file_preview_window", { fileId: 71, title: file.display_name }));
});

it("keeps a document loaded when a parent supplies a fresh close callback", async () => {
  const files = [{ url: "blob:stable-preview", display_name: "合并结果.pdf" } as File];
  const view = render(<PreviewModal open files={files} handleCancelPreview={() => {}} />);
  await screen.findByText("blob:stable-preview");
  const viewer = screen.getByTestId("document-viewer");
  mocks.loads.mockClear();
  for (let update = 0; update < 3; update++) {
    await act(async () => view.rerender(<PreviewModal open files={files} handleCancelPreview={() => {}} />));
    expect(screen.getByTestId("document-viewer")).toBe(viewer);
    expect(mocks.loads).not.toHaveBeenCalled();
  }
});

it("keeps a Canvas preview in the dialog and closes its child webview on unmount", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  mocks.invoke.mockImplementation((command) => command === "open_embedded_file_preview" ? pending : Promise.resolve());
  const files = [{ id: 50, url: "https://example.test/file.doc", display_name: "课程.doc" } as File];
  const close = vi.fn();
  const view = render(<PreviewModal open files={files} handleCancelPreview={close} />);
  await act(async () => { finish(); await pending; });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  expect(mocks.invoke).toHaveBeenCalledWith("open_embedded_file_preview", expect.objectContaining({ fileId: 50 }));
  const previewId = mocks.invoke.mock.calls[0][1].previewId;
  view.unmount();
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("close_embedded_file_preview", { previewId }));
});

it("expands and restores the same Canvas preview within the app window", async () => {
  setPreviewMode("canvas");
  const files = [{ id: 54, url: "https://example.test/slides.pptx", display_name: "课程.pptx" } as File];
  render(<PreviewModal open files={files} />);
  expect(await screen.findByText("已连接 Canvas")).toBeVisible();

  const dialog = screen.getByRole("dialog");
  const [, { previewId }] = mocks.invoke.mock.calls.find(([command]) => command === "open_embedded_file_preview")!;
  const [event, requestExpansion] = mocks.listen.mock.calls.find(([name]) => name === "canvas-preview-expand")!;
  act(() => requestExpansion({ event, id: 1, payload: "another-preview" }));
  expect(dialog).not.toHaveClass("MuiDialog-paperFullScreen");

  act(() => requestExpansion({ event, id: 1, payload: previewId }));
  expect(dialog).toHaveClass("MuiDialog-paperFullScreen");
  fireEvent.click(screen.getByRole("button", { name: "还原预览大小" }));
  expect(dialog).not.toHaveClass("MuiDialog-paperFullScreen");
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "open_embedded_file_preview")).toHaveLength(1);
});

it("cleans up a Canvas preview when its webview opens after the dialog unmounts", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  mocks.invoke.mockImplementation((command) => command === "open_embedded_file_preview" ? pending : Promise.resolve());
  const files = [{ id: 51, url: "https://example.test/late.doc", display_name: "课程.doc" } as File];
  const view = render(<PreviewModal open files={files} />);
  const previewId = mocks.invoke.mock.calls[0][1].previewId;
  view.unmount();
  await act(async () => { finish(); await pending; });
  expect(mocks.invoke).toHaveBeenLastCalledWith("close_embedded_file_preview", { previewId });
});

it("keeps sidebar file previews local even when Canvas is preferred or rendering fails", async () => {
  setPreviewMode("canvas");
  const file = { id: 57, url: "https://example.test/course.pdf", display_name: "课程.pdf" } as File;
  const files = [file];
  render(<FilePreviewContent files={files} />);
  expect(await screen.findByText(file.url)).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "预览方式" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Canvas 预览" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "模拟渲染失败" }));
  expect(await screen.findByText("文件预览失败")).toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it("opens a cited file in the ordinary modal with its preview mode controls", async () => {
  setPreviewMode("canvas");
  const file = { id: 57, url: "https://example.test/course.pdf", display_name: "课程.pdf" } as File;
  const files = [file];
  const pdfSource = { fileId: 57, courseId: 7 };
  const view = render(<PreviewModal open files={files} pdfSource={pdfSource} />);
  expect(await screen.findByText(file.url)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "内置预览" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Canvas 预览" }));
  expect(await screen.findByText("已连接 Canvas")).toBeInTheDocument();
  expect(mocks.invoke).toHaveBeenCalledWith("open_embedded_file_preview", expect.objectContaining({ fileId: 57 }));
  expect(mocks.invoke).not.toHaveBeenCalledWith("open_file_preview_window", expect.anything());
  view.rerender(<PreviewModal open files={files} pdfSource={pdfSource} pageRequest={{ page: 4, key: "citation" }} />);
  expect(await screen.findByText(file.url)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "内置预览" })).toHaveAttribute("aria-pressed", "true");
});

it("opens PDFs directly and offers the original file if both preview modes fail", async () => {
  mocks.invoke.mockRejectedValueOnce(new Error("Canvas unavailable"));
  const files = [{ id: 52, url: "https://example.test/fallback.pdf", display_name: "课程.pdf" } as File];
  render(<PreviewModal open files={files} />);
  expect(await screen.findByText(files[0].url)).toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "模拟渲染失败" }));
  expect(await screen.findByText("文件预览失败")).toBeInTheDocument();
  expect(mocks.invoke).toHaveBeenCalledWith("open_embedded_file_preview", expect.objectContaining({ fileId: 52 }));
  expect(screen.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", files[0].url);
});

it("tries local Office conversion when Canvas reports a failure", async () => {
  mocks.invoke.mockRejectedValueOnce(new Error("Canvas unavailable")).mockRejectedValueOnce(new Error("Converter unavailable"));
  const file = { id: 53, url: "https://example.test/fallback.doc", display_name: "课程.doc" } as File;
  render(<PreviewModal open files={[file]} />);
  expect(await screen.findByText("文件预览失败")).toBeInTheDocument();
  expect(mocks.invoke).toHaveBeenCalledWith("convert_pptx_to_pdf", { file });
  expect(screen.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", file.url);
});

it("starts PPTX in the local viewer without invoking Office conversion or Canvas", async () => {
  const file = { id: 54, url: "https://example.test/slides.pptx", display_name: "课件.pptx" } as File;
  render(<PreviewModal open files={[file]} />);
  expect(await screen.findByText(file.url)).toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Canvas 预览" })).toBeEnabled();
});

it("starts converting legacy PPT locally before trying Canvas", async () => {
  const file = { id: 55, url: "https://example.test/slides.ppt", display_name: "课件.ppt" } as File;
  mocks.invoke.mockRejectedValueOnce(new Error("Converter unavailable")).mockRejectedValueOnce(new Error("Canvas unavailable"));
  render(<PreviewModal open files={[file]} />);
  expect(mocks.invoke).toHaveBeenNthCalledWith(1, "convert_pptx_to_pdf", { file });
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, "open_embedded_file_preview", expect.objectContaining({ fileId: 55 })),
  );
});

it.each([["README.md", "md"], ["Dockerfile", "dockerfile"]])(
  "uses the Canvas download client for text previews of %s", async (name, fileType) => {
    const file = { id: 56, url: "https://example.test/files/56/download", display_name: name } as File;
    const content = new Uint8Array([97, 98, 99]).buffer;
    const createObjectURL = vi.fn(() => "blob:canvas-text");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    mocks.invoke.mockResolvedValueOnce(content);
    const view = render(<PreviewModal open files={[file]} />);
    expect(await screen.findByText("blob:canvas-text")).toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledWith("read_canvas_preview_file", { fileId: 56 });
    expect(mocks.loads).toHaveBeenCalledWith([{ uri: "blob:canvas-text", fileName: name, fileType }]);
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:canvas-text");
  },
);

it.each([
  { name: "资料.zip", type: "application/octet-stream", fileType: "zip" },
  { name: "Archive", type: "application/zip", fileType: "application/zip" },
])("passes raw archive bytes directly to ArchiveRenderer for Canvas $name", async ({ name, type, fileType }) => {
  const file = { id: 58, url: "https://example.test/files/58/download", display_name: name, "content-type": type } as File;
  const createObjectURL = vi.fn(() => "blob:canvas-archive");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  const content = new Uint8Array([0x50, 0x4b, 0x05, 0x06]).buffer;
  mocks.invoke.mockResolvedValueOnce(content);
  const view = render(<PreviewModal open files={[file]} />);

  const renderer = await screen.findByTestId("archive-renderer");
  expect(renderer).toHaveTextContent(file.url);
  expect(renderer).toHaveAttribute("data-has-buffer", "true");
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("read_canvas_preview_file", { fileId: 58 });
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(mocks.loads).toHaveBeenCalledWith([{ uri: file.url, fileName: name, fileType, fileData: content }]);
  view.unmount();
  expect(revokeObjectURL).not.toHaveBeenCalled();
});

it.each([
  ["文件过大（超过 64 MB），请下载到本地查看", "文件过大（超过 64 MB），请下载到本地查看"],
  ["Network error", "无法从 Canvas 读取压缩包，请检查网络或重新登录后重试。"],
])("shows an archive download error when Canvas rejects the request (%s)", async (error, expected) => {
  const file = { id: 59, url: "https://example.test/files/59/download", display_name: "资料.zip" } as File;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  mocks.invoke.mockRejectedValueOnce(error);
  render(<PreviewModal open files={[file]} />);

  expect(await screen.findByRole("alert")).toHaveTextContent(expected);
  expect(screen.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", file.url);
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("read_canvas_preview_file", { fileId: 59 });
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByTestId("archive-renderer")).not.toBeInTheDocument();
});

it.each([
  { name: ".env", type: "application/octet-stream", prefix: [78, 65, 77, 69, 61, 65], expected: "txt", sample: true },
  { name: "NOTICE", type: "application/octet-stream", prefix: [0xff, 0xfe, 65, 0], expected: "txt", sample: true },
  { name: "settings.custom", type: "text/plain; charset=utf-8", prefix: [65], expected: "txt", sample: false },
  { name: "assets.bin", type: "application/octet-stream", prefix: [65, 0, 5, 6], expected: "bin", sample: true },
])("uses MIME or the file prefix to determine whether to render $name", async ({ name, type, prefix, expected, sample }) => {
  const file = { id: 57, url: "https://example.test/files/57/download", display_name: name, "content-type": type } as File;
  const content = new Uint8Array(prefix).buffer;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:canvas-text"; }
    static revokeObjectURL() {}
  });
  mocks.invoke.mockResolvedValue(content);
  render(<PreviewModal open files={[file]} />);

  const uri = expected === "txt" ? "blob:canvas-text" : file.url;
  expect(await screen.findByText(uri)).toBeInTheDocument();
  expect(mocks.loads).toHaveBeenCalledWith([{ uri, fileName: name, fileType: expected }]);
  if (sample) {
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, "read_canvas_preview_file", { fileId: 57, sampleOnly: true });
  }
  expect(mocks.invoke).toHaveBeenCalledTimes(Number(sample) + Number(expected === "txt"));
});

it("uses a synchronized disk copy for built-in preview and releases its URL", async () => {
  setPreviewMode("inline");
  const file = { id: 61, url: "https://example.test/file.pdf", display_name: "课程讲义.pdf" } as File;
  const bytes = Uint8Array.from(new TextEncoder().encode("%PDF-1.7")).buffer;
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:local-copy"; }
    static revokeObjectURL = revokeObjectURL;
  });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  mocks.invoke.mockResolvedValueOnce(bytes);
  const view = render(<PreviewModal open files={[file]} syncedSource={{ format: "original" }} />);

  expect(await screen.findByText("本地缓存")).toBeVisible();
  expect(screen.getByRole("button", { name: "内置预览" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Canvas 预览" })).toBeEnabled();
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("read_synced_file_preview",
    { file, course: undefined, format: "original", convert: false });
  expect(mocks.loads).toHaveBeenCalledWith([
    { uri: "blob:local-copy", fileName: file.display_name, fileType: "pdf", fileData: bytes },
  ]);
  expect(fetch).not.toHaveBeenCalled();
  view.unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-copy");
});

it.each(["文件已修改", "文件过大"])("falls back to the original preview when the synchronized copy is unavailable (%s)", async (reason) => {
  setPreviewMode("inline");
  const file = { id: 62, url: "https://example.test/fallback-copy.pdf", display_name: "课件.pdf" } as File;
  mocks.invoke.mockRejectedValueOnce(reason);

  render(<PreviewModal open files={[file]} syncedSource={{ format: "original" }} />);
  expect(await screen.findByText(file.url)).toBeVisible();
  expect(screen.queryByText("本地缓存")).not.toBeInTheDocument();
});

it("keeps the native preview inside its inset and resizes on idle and online recovery before reconnecting", async () => {
  setPreviewMode("canvas");
  const calls = (name: string) => mocks.invoke.mock.calls.filter(([command]) => command === name);
  let top = 101.3;
  vi.stubGlobal("devicePixelRatio", 1.25);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("aria-label") === "Canvas 在线预览"
      ? new DOMRect(30.4, top, 600.2, 400.16 - top)
      : new DOMRect(18, 24, 625, 389);
  });
  mocks.invoke.mockResolvedValue(undefined);
  const time = vi.spyOn(Date, "now").mockReturnValue(100);
  const file = { id: 63, url: "https://example.test/reconnect.pdf", display_name: "重连.pdf" } as File;
  render(<PreviewModal open files={[file]} />);
  expect(await screen.findByText("已连接 Canvas")).toBeVisible();
  const opened = calls("open_embedded_file_preview")[0][1];
  expect(opened.bounds).toEqual({ x: 38, y: 127, width: 750, height: 373 });
  const slot = screen.getByLabelText("Canvas 在线预览");
  expect(getComputedStyle(slot).inset).toBe("12px");
  expect(getComputedStyle(screen.getByRole("dialog")).borderRadius).toBe("12px");

  fireEvent(window, new Event("blur"));
  time.mockReturnValue(300_101);
  top = 121.3;
  fireEvent(window, new Event("focus"));
  expect(await screen.findByText(/长时间未操作/)).toBeVisible();
  await waitFor(() => expect(mocks.invoke).toHaveBeenLastCalledWith("resize_embedded_file_preview", {
    previewId: opened.previewId, bounds: { x: 38, y: 152, width: 750, height: 348 },
  }));
  expect(screen.getByRole("button", { name: "切换到内置预览" })).toBeEnabled();

  fireEvent(window, new Event("online"));
  expect(await screen.findByText(/网络已恢复/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  await waitFor(() => expect(calls("open_embedded_file_preview")).toHaveLength(2));
  const replacement = calls("open_embedded_file_preview")[1][1];
  expect(replacement.previewId).not.toBe(opened.previewId);
  expect(replacement.fileId).toBe(file.id);
  const closeIndex = mocks.invoke.mock.calls.findIndex(([command]) => command === "close_embedded_file_preview");
  expect(closeIndex).toBeLessThan(mocks.invoke.mock.calls.findIndex(([, params]) => params?.previewId === replacement.previewId));
  expect(mocks.invoke.mock.calls[closeIndex][1]).toEqual({ previewId: opened.previewId });
  expect(await screen.findByText("已连接 Canvas")).toBeVisible();
});
