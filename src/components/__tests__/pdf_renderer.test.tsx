import { StrictMode, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { DocumentProps, PageProps } from "react-pdf";
import { act, cleanup, fireEvent, render, screen, waitFor } from "../../test/test-utils";
import PdfRenderer from "../pdf_renderer";
import { FilePreviewContext } from "../preview_pdf_question";

const pdfMock = vi.hoisted(() => ({
  current: undefined as PDFDocumentProxy | undefined,
  documents: [] as DocumentProps[],
  pages: [] as PageProps[],
}));

vi.mock("react-pdf", () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: (props: DocumentProps) => {
    pdfMock.documents.push(props);
    const pdf = pdfMock.current;
    useEffect(() => {
      if (props.file && pdf) props.onLoadSuccess?.(pdf);
      // Match react-pdf: callbacks are not load dependencies.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.file, pdf]);
    return <div data-testid="pdf-document">{props.children as ReactNode}</div>;
  },
  Page: (props: PageProps) => {
    pdfMock.pages.push(props);
    return <div data-page-number={props.pageNumber}>
      <canvas data-testid="pdf-page" data-page={props.pageNumber} data-width={props.width} />
      <div className="react-pdf__Page__textContent"><span>页面 {props.pageNumber} 的文字</span></div>
    </div>;
  },
}));

function createPdf(count = 200): PDFDocumentProxy {
  return {
    numPages: count,
    getPage: vi.fn(async (number: number) => ({
      getTextContent: async () => ({ items: [{ str: "第" + number + "页的文字" }] }),
      getViewport: () => ({ width: 100, height: 100 }),
    })),
  } as unknown as PDFDocumentProxy;
}
function pdfDocument(uri = "test.pdf") {
  return { uri, fileName: "test.pdf", fileType: "pdf" };
}
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let observers: { callback: ResizeObserverCallback; disconnect: ReturnType<typeof vi.fn> }[];
let width: number;
let height: number;

function flushFrames() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  });
}
function scrollRoot() {
  return screen.getByTestId("pdf-document").parentElement as HTMLDivElement;
}
// Model the browser's automatic clamp against the current committed spacer height.
// A geometry shrink therefore changes the getter even without assigning scrollTop.
function clampScrollToGeometry(root: HTMLDivElement) {
  let top = root.scrollTop;
  const clamp = (value: number) => {
    const geometry = root.querySelector<HTMLElement>("[data-pdf-pages]");
    return Math.max(0, Math.min(value, 56 + Number.parseFloat(geometry?.style.height ?? "0") - height));
  };
  Object.defineProperty(root, "scrollTop", {
    configurable: true,
    get: () => { top = clamp(top); return top; },
    set: (value: number) => { top = clamp(value); },
  });
}
function renderedPages() {
  return screen.queryAllByTestId("pdf-page").map((page) => Number(page.dataset.page));
}

beforeEach(() => {
  pdfMock.current = createPdf();
  pdfMock.documents = [];
  pdfMock.pages = [];
  frames = new Map(); nextFrame = 0; observers = []; width = 800; height = 600;
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback); return nextFrame;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => { frames.delete(id); }));
  vi.stubGlobal("ResizeObserver", class {
    callback: ResizeObserverCallback;
    disconnect = vi.fn();
    observe = vi.fn();
    constructor(callback: ResizeObserverCallback) { this.callback = callback; observers.push(this); }
  });
  let nextUrl = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:pdf-${++nextUrl}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const scroll = this.closest("[data-pdf-scroll]");
    const top = this.hasAttribute("data-pdf-pages") ? 56 - (scroll?.scrollTop ?? 0) : 0;
    return { x: 0, y: top, top, left: 0, bottom: top + height, right: width, width, height, toJSON: () => ({}) };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("PdfRenderer core state transitions", () => {
  it("captures only selections within this PDF's text layer and preserves both page numbers", async () => {
    const ask = vi.fn().mockResolvedValue(true);
    render(<FilePreviewContext.Provider value={{ ask }}>
      <p>预览外的文字</p>
      <PdfRenderer document={pdfDocument()} />
    </FilePreviewContext.Provider>);
    const first = (await screen.findByText("页面 1 的文字")).firstChild!;
    const second = (await screen.findByText("页面 2 的文字")).lastChild!;
    const selection = document.getSelection()!;
    const select = (start: Node, end: Node) => {
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent!.length);
      Object.defineProperty(range, "getClientRects", { value: () => [new DOMRect(90, 120, 100, 16)] });
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent(document, new Event("selectionchange"));
      flushFrames();
    };

    select(screen.getByText("预览外的文字").firstChild!, first);
    expect(screen.queryByRole("button", { name: "问 Agents" })).not.toBeInTheDocument();
    fireEvent.pointerDown(first.parentElement!, { button: 0 });
    select(first, second);
    expect(screen.queryByRole("button", { name: "问 Agents" })).not.toBeInTheDocument();
    fireEvent.pointerUp(document, { button: 0 });
    flushFrames();
    expect(ask).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "问 Agents" })); });
    expect(ask).toHaveBeenCalledWith({ text: "页面 1 的文字页面 2 的文字", startPage: 1, endPage: 2 },
      expect.objectContaining({ fileName: "test.pdf" }));
    expect(selection.isCollapsed).toBe(true);
  });

  it("jumps to the cited page on load and again when a citation is reopened", async () => {
    const state = pdfDocument();
    const viewer = (key: string) => <FilePreviewContext.Provider value={{ pageRequest: { page: 99, key } }}>
      <PdfRenderer document={state} />
    </FilePreviewContext.Provider>;
    const view = render(viewer("first"));
    await waitFor(() => expect(renderedPages()).toContain(99));
    const root = scrollRoot();
    root.scrollTop = 0;
    fireEvent.scroll(root);
    flushFrames();
    expect(renderedPages()).toEqual([1, 2]);
    view.rerender(viewer("again"));
    expect(root.scrollTop).toBe(56 + 98 * 788);
    expect(renderedPages()).toContain(99);
  });

  it("finds text outside the mounted window without rendering all the pages", async () => {
    render(<PdfRenderer document={pdfDocument()} />);
    await screen.findByText("页面 1 的文字");
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("textbox", { name: "在文件中搜索" }), { target: { value: "第175页" } });
    expect(await screen.findByText("页面 175 的文字")).toBeInTheDocument();
    expect(renderedPages().length).toBeLessThan(10);
  });

  it("renders only nearby pages in a long document without reducing page quality", async () => {
    render(<PdfRenderer document={pdfDocument()} />);
    await waitFor(() => expect(renderedPages().length).toBeGreaterThan(0));
    expect(renderedPages()).toEqual([1, 2]);
    expect(pdfMock.pages[pdfMock.pages.length - 1]).toMatchObject({ width: 768, renderTextLayer: true, renderAnnotationLayer: true });
    expect(pdfMock.pages[pdfMock.pages.length - 1]?.devicePixelRatio).toBeUndefined();
    expect(pdfMock.current?.getPage).toHaveBeenCalledTimes(200);
    const geometry = document.querySelector<HTMLElement>("[data-pdf-pages]")!;
    expect(geometry.style.height).toBe(`${200 * 768 + 199 * 20}px`);
  });

  it("replaces distant pages, coalesces scroll work, and supports internal page links", async () => {
    render(<PdfRenderer document={pdfDocument()} />);
    await waitFor(() => expect(renderedPages()).toEqual([1, 2]));
    const root = scrollRoot();
    root.scrollTop = 56 + 100 * 788;
    fireEvent.scroll(root); fireEvent.scroll(root); fireEvent.scroll(root);
    expect(frames.size).toBe(1);
    flushFrames();
    expect(renderedPages()).toEqual([100, 101, 102]);
    // React-PDF 7.5 retains its initial onItemClick callback; exercise that closure.
    act(() => pdfMock.documents[0].onItemClick?.({ pageIndex: 198, pageNumber: 199 }));
    flushFrames();
    expect(root.scrollTop).toBe(56 + 198 * 788);
    expect(renderedPages()).toEqual([198, 199, 200]);
  });

  it("does not accumulate observers/listeners/frames across StrictMode, document switches and unmount", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const view = render(<StrictMode><PdfRenderer document={pdfDocument()} /></StrictMode>);
    await waitFor(() => expect(renderedPages()).toEqual([1, 2]));
    const oldRoot = scrollRoot();
    const pendingObserver = observers[observers.length - 1];
    fireEvent.scroll(oldRoot);
    expect(frames.size).toBe(1);
    view.rerender(<StrictMode><PdfRenderer document={pdfDocument("data:application/pdf;base64,UERG")}/></StrictMode>);
    await waitFor(() => expect(renderedPages()).toEqual([1, 2]));
    view.unmount();
    expect(frames.size).toBe(0);
    expect(observers.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(true);
    expect(remove.mock.calls.filter(([event]) => event === "resize").length)
      .toBe(add.mock.calls.filter(([event]) => event === "resize").length);
    act(() => pendingObserver.callback([], {} as ResizeObserver));
    fireEvent.scroll(oldRoot); fireEvent(window, new Event("resize"));
    expect(frames.size).toBe(0);
    const created = vi.mocked(URL.createObjectURL).mock.results.map((result) => result.value).sort();
    const revoked = vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url).sort();
    expect(revoked).toEqual(created);
  });

  it.each([
    { manualCancel: false, measureFirst: false }, { manualCancel: true, measureFirst: false },
    { manualCancel: false, measureFirst: true }, { manualCancel: true, measureFirst: true },
  ])("preserves pending navigation through height-only clamping, unless manually cancelled (%o)", async ({ manualCancel, measureFirst }) => {
    let resolveMiddle!: (page: PDFPageProxy) => void;
    pdfMock.current = createPdf(100);
    vi.mocked(pdfMock.current.getPage).mockImplementation(async (pageNumber) => {
      if (pageNumber === 17) return new Promise((resolve) => { resolveMiddle = resolve; });
      return { getViewport: () => ({ width: 100, height: 100 }) } as unknown as PDFPageProxy;
    });
    render(<PdfRenderer document={pdfDocument()} />);
    await waitFor(() => expect(pdfMock.current!.getPage).toHaveBeenCalledTimes(17));
    const root = scrollRoot();
    clampScrollToGeometry(root);
    root.scrollTop = Number.MAX_SAFE_INTEGER;
    fireEvent.scroll(root); flushFrames();
    const oldTop = root.scrollTop;
    act(() => pdfMock.documents[0].onItemClick?.({ pageIndex: 99, pageNumber: 100 }));
    // Only height changes: width/page geometry remain identical. Browser scrollTop
    // clamps without a scrollTop assignment by the user. Exercise both observer/scroll orders.
    height = 900;
    expect(width).toBe(800);
    expect(root.scrollTop).toBe(oldTop - 300);
    if (measureFirst) {
      act(() => observers[observers.length - 1].callback([], {} as ResizeObserver));
      flushFrames();
      fireEvent.scroll(root); flushFrames();
    } else {
      fireEvent.scroll(root);
      act(() => observers[observers.length - 1].callback([], {} as ResizeObserver));
      flushFrames();
    }
    if (manualCancel) {
      root.scrollTop -= 100;
      fireEvent.scroll(root); flushFrames();
    }
    const beforeMetadata = root.scrollTop;
    await act(async () => { resolveMiddle({ getViewport: () => ({ width: 100, height: 100 }) } as unknown as PDFPageProxy); });
    const targetTop = 56 + 99 * 788;
    const finalScrollMax = 56 + 100 * 768 + 99 * 20 - height;
    expect(root.scrollTop).toBeCloseTo(manualCancel ? beforeMetadata : Math.min(targetTop, finalScrollMax));
    if (!manualCancel) expect(renderedPages()).toContain(100);
  });

  it("preserves the current logical page and within-page position on zoom and resize", async () => {
    render(<PdfRenderer document={pdfDocument()} />);
    await waitFor(() => expect(pdfMock.current!.getPage).toHaveBeenCalledTimes(200));
    const root = scrollRoot();
    clampScrollToGeometry(root);
    root.scrollTop = 56 + 30 * 788 + 768 / 4;
    fireEvent.scroll(root);
    // Zoom before the coalesced scroll RAF: the newest scroll position still wins.
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(root.scrollTop).toBeCloseTo(56 + 30 * 864 + 844 / 4);
    flushFrames();
    width = 1000;
    act(() => observers[observers.length - 1].callback([], {} as ResizeObserver));
    flushFrames();
    expect(root.scrollTop).toBeCloseTo(56 + 30 * 1084 + 1064 / 4);
    expect(renderedPages()).toContain(31);
    expect(getComputedStyle(root).overflowAnchor).toBe("none");
    expect(screen.getByRole("button", { name: "搜索" })).toBeEnabled();
  });

  it("does not let an old pending link navigate a replacement document", async () => {
    let resolveOld!: (page: PDFPageProxy) => void;
    const oldPdf = createPdf(200);
    vi.mocked(oldPdf.getPage).mockImplementation(async (pageNumber) => {
      if (pageNumber === 2) return new Promise((resolve) => { resolveOld = resolve; });
      return { getViewport: () => ({ width: 100, height: 100 }) } as unknown as PDFPageProxy;
    });
    pdfMock.current = oldPdf;
    const view = render(<PdfRenderer document={pdfDocument()} />);
    await waitFor(() => expect(renderedPages()).toEqual([1]));
    act(() => pdfMock.documents[0].onItemClick?.({ pageIndex: 198, pageNumber: 199 }));
    pdfMock.current = createPdf(200);
    view.rerender(<PdfRenderer document={pdfDocument("data:application/pdf;base64,UERG")} />);
    await waitFor(() => expect(renderedPages()).toEqual([1, 2]));
    await act(async () => { resolveOld({ getViewport: () => ({ width: 100, height: 100 }) } as unknown as PDFPageProxy); });
    expect(oldPdf.getPage).toHaveBeenCalledTimes(2);
    expect(scrollRoot().scrollTop).toBe(0);
    expect(renderedPages()).toEqual([1, 2]);
  });
});
