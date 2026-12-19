import type { IMainState } from "@cyntler/react-doc-viewer/dist/cjs/store/mainStateReducer";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "../../test/test-utils";
import type { SlideRequest, SlideResponse } from "../../lib/pptx_preview_worker";
import PptxRenderer from "../pptx_renderer";
import { FilePreviewContext } from "../preview_pdf_question";
import { logDiagnostic } from "../../lib/diagnostics";

vi.mock("../../lib/diagnostics", () => ({ logDiagnostic: vi.fn() }));

const deckTiming = { bytes: 1024, source: "network" as const, downloadMs: 100, unpackMs: 20, metadataMs: 1 };
const slideTiming = { parseMs: 10, renderMs: 10 };

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("prioritizes a cited slide and follows later citations without reloading the deck", () => {
  class MockWorker {
    static instances: MockWorker[] = [];
    onmessage?: (event: MessageEvent<SlideResponse>) => void;
    postMessage = vi.fn<(message: SlideRequest) => void>();
    terminate = vi.fn();
    constructor() { MockWorker.instances.push(this); }
    emit(data: SlideResponse) { act(() => this.onmessage?.({ data } as MessageEvent<SlideResponse>)); }
  }
  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(424);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:slide");
  const state: IMainState = { currentFileNo: 0, documents: [], language: "en",
    currentDocument: { uri: "https://example.test/slides.pptx", fileName: "slides.pptx", fileType: "pptx" } };
  const viewer = (page: number, key: string) => <FilePreviewContext.Provider value={{ pageRequest: { page, key } }}>
    <PptxRenderer mainState={state} />
  </FilePreviewContext.Provider>;
  const view = render(viewer(20, "first"));
  const worker = MockWorker.instances[0];
  worker.emit({ type: "progress", phase: "download" });
  expect(screen.getByText("正在下载 PowerPoint 文件…")).toBeInTheDocument();
  worker.emit({ type: "progress", phase: "unpack" });
  expect(screen.getByText("正在解包 PowerPoint 文件…")).toBeInTheDocument();
  worker.emit({ type: "ready", total: 40, ratio: 0.5, timing: deckTiming });
  const root = view.container.querySelector<HTMLElement>("[data-pptx-scroll]")!;
  expect(root.scrollTop).toBe(12 + 19 * 220);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ index: 19 });
  worker.emit({ type: "slide", index: 19, svg: "<svg/>", timing: slideTiming });
  const firstSlide = screen.getByAltText("第 20 页幻灯片");
  expect(firstSlide).toBeInTheDocument();
  fireEvent.load(firstSlide);
  expect(logDiagnostic).toHaveBeenCalledWith(1, "preview.pptx", expect.objectContaining({
    source: "network", downloadMs: 100, firstSlideParseMs: 10, firstSlideRenderMs: 10,
  }));

  const calls = worker.postMessage.mock.calls;
  const queued = calls[calls.length - 1][0];
  view.rerender(viewer(7, "next"));
  expect(root.scrollTop).toBe(12 + 6 * 220);
  if ("index" in queued) worker.emit({ type: "slide", index: queued.index, svg: "<svg/>", timing: slideTiming });
  expect(worker.postMessage).toHaveBeenLastCalledWith({ index: 6 });
  worker.emit({ type: "slide", index: 6, svg: "<svg/>", timing: slideTiming });
  expect(screen.getByAltText("第 7 页幻灯片")).toBeInTheDocument();

  root.scrollTop = 12 + 8 * 220;
  fireEvent.scroll(root);
  act(() => frame?.(0));
  expect(screen.getByText("9 / 40")).toBeInTheDocument();
  expect(root.querySelector("[data-slide='9']")).toBeInTheDocument();
  expect(worker.postMessage.mock.calls.filter(([request]) => "uri" in request)).toHaveLength(1);
  expect(view.container.querySelector<HTMLElement>("[data-pptx-pages]")?.style.height).toBe(`${40 * 200 + 39 * 20}px`);
});
