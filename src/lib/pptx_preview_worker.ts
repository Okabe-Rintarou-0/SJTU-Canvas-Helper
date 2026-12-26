import { getSlideAt, getSlideCount, getSlideSize, getSlideText, loadPresentation } from "@office-kit/pptx";
import { renderSlideToSvg } from "@office-kit/pptx-preview";
import { downloadPresentation } from "./pptx_preview_download";

export type SlideRequest = { uri: string; size?: number } | { data: ArrayBuffer } | { index: number; text?: boolean };
export type SlidePhase = "download" | "unpack" | "parse" | "render";
export type PresentationTiming = {
  bytes: number;
  source: "local" | "network" | "parallel";
  downloadMs: number;
  unpackMs: number;
  metadataMs: number;
};
export type SlideTiming = { parseMs: number; renderMs: number };
export type SlideResponse = { type: "progress"; phase: SlidePhase }
  | { type: "ready"; total: number; ratio: number; timing: PresentationTiming }
  | { type: "slide"; index: number; svg: string; timing: SlideTiming }
  | { type: "text"; index: number; text?: string }
  | { type: "error"; index?: number };

let presentation: Awaited<ReturnType<typeof loadPresentation>> | undefined;
const context = typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");

function progress(phase: SlidePhase) {
  self.postMessage({ type: "progress", phase } satisfies SlideResponse);
}

async function render(request: SlideRequest): Promise<SlideResponse> {
  if (!("index" in request)) {
    const start = performance.now();
    if ("uri" in request) progress("download");
    const { data, source } = "data" in request
      ? { data: request.data, source: "local" as const }
      : await downloadPresentation(request.uri, request.size);
    const downloaded = performance.now();
    progress("unpack");
    presentation = await loadPresentation(data);
    const unpacked = performance.now();
    const size = getSlideSize(presentation);
    const ratio = size && size.width > 0 && size.height > 0 ? size.height / size.width : 9 / 16;
    const total = getSlideCount(presentation);
    const timing: PresentationTiming = {
      bytes: data.byteLength, source, downloadMs: downloaded - start,
      unpackMs: unpacked - downloaded, metadataMs: performance.now() - unpacked,
    };
    return total > 0 ? { type: "ready", total, ratio, timing } : { type: "error" };
  }
  if (!presentation) return { type: "error" };
  const { index } = request;
  if (request.text) {
    try {
      const slide = getSlideAt(presentation, index);
      return { type: "text", index, text: slide ? getSlideText(slide) : undefined };
    } catch { return { type: "text", index }; }
  }
  progress("parse");
  const started = performance.now();
  const slide = getSlideAt(presentation, index);
  if (!slide) return { type: "error", index };

  const parsed = performance.now();
  progress("render");
  const svg = renderSlideToSvg(presentation, slide, {
    textLayout: "svg",
    resolveFamily: (family) => family || "Arial",
    measureText: context ? (text, font) => {
      context.font = `${font.italic ? "italic " : ""}${font.bold ? "bold " : ""}${font.sizePx}px ${JSON.stringify(font.family)}`;
      return { widthPx: context.measureText(text).width, approximate: false };
    } : undefined,
  });
  return { type: "slide", index, svg, timing: { parseMs: parsed - started, renderMs: performance.now() - parsed } };
}

self.addEventListener("message", (event: MessageEvent<SlideRequest>) => {
  void render(event.data)
    .then((response) => self.postMessage(response))
    .catch(() => self.postMessage({ type: "error", index: "index" in event.data ? event.data.index : undefined } satisfies SlideResponse));
});
