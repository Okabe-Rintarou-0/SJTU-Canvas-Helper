import { invoke } from "@tauri-apps/api/core";
import type { FileOutputFormat } from "./file_conversion";
import { getPdfFileName } from "./file_conversion";
import type { Course, File } from "./model";
import { BUFFER_LIMIT, fetchPreviewBytes, previewTypeFromBytes, TOO_LARGE } from "./preview_bytes";
import { knownPreviewType, previewExtension, previewKind, type PreviewDocument } from "./preview_format";

export interface SyncedPreviewSource {
  course?: Course;
  format?: FileOutputFormat;
}

export type PreviewPhase = "cache" | "identify" | "download" | "convert";
export const previewLabels: Record<PreviewPhase, string> = {
  cache: "正在查找本地缓存…",
  identify: "正在识别文件格式…",
  download: "正在读取文件…",
  convert: "正在将旧版 Office 文档转换为 PDF…",
};

export type PreparedFile = {
  document: PreviewDocument;
  originalBytes?: ArrayBuffer;
  fromDisk?: boolean;
  cacheLookupMs?: number;
};

type LoadOptions = {
  signal: AbortSignal;
  syncedSource?: SyncedPreviewSource;
  plaintext?: string;
  forceBytes?: boolean;
  sourceBytes?: ArrayBuffer;
  onPhase: (phase: PreviewPhase) => void;
};

function asPdf(name: string, uri: string, fileData: ArrayBuffer): PreviewDocument {
  return { fileType: "pdf", fileName: getPdfFileName(name), uri, fileData };
}

export async function prepareBufferedFile(
  fileName: string, uri: string, bytes: ArrayBuffer, mime: string, plaintext: string, signal: AbortSignal,
  onPhase?: (phase: PreviewPhase) => void,
): Promise<PreviewDocument> {
  const fileType = previewTypeFromBytes(fileName, mime, bytes, plaintext);
  if (fileType === "tiff" || fileType === "tif") {
    const fileData = await invoke<ArrayBuffer>("convert_preview_tiff", bytes).catch(() => {
      throw new Error("无法显示 TIFF 图像，请检查图片尺寸或下载后查看。");
    });
    signal.throwIfAborted();
    return { fileName, uri, fileType: "png", fileData };
  }
  if (previewKind(fileType) !== "legacyOffice") return { fileName, uri, fileType, fileData: bytes };
  onPhase?.("convert");
  const converted = await invoke<ArrayBuffer>("convert_preview_office", bytes, {
    headers: { "x-preview-name": encodeURIComponent("source." + fileType) },
  }).catch(() => { throw new Error("无法转换旧版 Office 文档，请检查是否已安装 Office 或 LibreOffice。"); });
  signal.throwIfAborted();
  return asPdf(fileName, uri, converted);
}

function cacheFormats(type: string, preferred?: FileOutputFormat): FileOutputFormat[] {
  const legacy = previewKind(type) === "legacyOffice";
  if (!legacy && type !== "docx" && type !== "pptx") return ["original"];
  return (preferred ?? (legacy ? "pdf" : "original")) === "pdf" ? ["pdf", "original"] : ["original", "pdf"];
}

async function readCache(file: File, type: string, source: SyncedPreviewSource, options: LoadOptions) {
  const { signal, plaintext = "", onPhase } = options;
  for (const format of cacheFormats(type, source.format)) {
    signal.throwIfAborted();
    const convert = format === "original" && previewKind(type) === "legacyOffice";
    const bytes = await invoke<ArrayBuffer>("read_synced_file_preview", {
      file, course: source.course, format, convert,
    }).catch(() => undefined);
    signal.throwIfAborted();
    if (!(bytes instanceof ArrayBuffer)) continue;
    if (format === "pdf" || convert) return { document: asPdf(file.display_name, file.url, bytes) };
    const document = await prepareBufferedFile(file.display_name, file.url, bytes, file["content-type"], plaintext, signal, onPhase);
    return { document, originalBytes: bytes };
  }
}

function canReadThroughCanvas(file: File) {
  return file.id > 0 && !file.external_type && (!file.url || /^https?:\/\//i.test(file.url));
}

export function canRetryWithBytes(file: File, document: PreviewDocument) {
  const kind = previewKind(document.fileType);
  return !document.fileData && canReadThroughCanvas(file) && (kind === "pdf" || kind === "pptx" || kind === "image" || kind === "media")
    && !(file.size > BUFFER_LIMIT);
}

async function readBytes(file: File, signal: AbortSignal, type?: string, sample = false) {
  const archive = type && previewKind(type) === "archive";
  if (canReadThroughCanvas(file)) {
    try {
      const data = await invoke<ArrayBuffer>("read_canvas_preview_file", { fileId: file.id, ...(sample && { sampleOnly: true }) });
      if (data instanceof ArrayBuffer) return data;
    } catch (error) {
      signal.throwIfAborted();
      if (String(error).includes("文件过大")) throw Object.assign(new Error(TOO_LARGE), { cause: error });
      if (archive) throw Object.assign(new Error("无法从 Canvas 读取压缩包，请检查网络或重新登录后重试。"), { cause: error });
    }
  }
  signal.throwIfAborted();
  if (!file.url) throw new Error("文件没有可用的下载地址。");
  return fetchPreviewBytes(file.url, signal, sample);
}

export async function preparePreview(file: File, options: LoadOptions): Promise<PreparedFile> {
  const { signal, syncedSource, plaintext = "", onPhase, forceBytes } = options;
  const fileName = file.display_name;
  const mime = file["content-type"] || "";
  if (options.sourceBytes) {
    const originalBytes = options.sourceBytes;
    if (originalBytes.byteLength > BUFFER_LIMIT) throw new Error(TOO_LARGE);
    const document = await prepareBufferedFile(fileName, file.url, originalBytes, mime, plaintext, signal, onPhase);
    return { document, originalBytes };
  }
  let type = knownPreviewType(fileName, mime, plaintext);
  let cacheLookupMs: number | undefined;
  if (syncedSource && file.id > 0 && !forceBytes) {
    onPhase("cache");
    const start = performance.now();
    const cached = await readCache(file, type ?? "", syncedSource, options);
    cacheLookupMs = performance.now() - start;
    if (cached) return { ...cached, fromDisk: true, cacheLookupMs };
  }
  signal.throwIfAborted();
  if (!type && file.external_type !== "Link") {
    onPhase("identify");
    const bytes = await readBytes(file, signal, undefined, true).catch(() => undefined);
    signal.throwIfAborted();
    if (bytes) type = previewTypeFromBytes(fileName, mime, bytes, plaintext);
  }

  const fileType = type ?? previewExtension(fileName);
  const kind = previewKind(fileType);
  const stream = kind === "pdf" || kind === "pptx" || kind === "media" ||
    (kind === "image" && fileType !== "tif" && fileType !== "tiff");
  if (!kind || (stream && !forceBytes && file.url)) {
    return { document: { fileName, uri: file.url, fileType }, cacheLookupMs };
  }
  if (file.size > BUFFER_LIMIT) throw new Error(TOO_LARGE);
  onPhase("download");
  const data = await readBytes(file, signal, fileType);
  signal.throwIfAborted();
  const document = await prepareBufferedFile(fileName, file.url, data, mime, plaintext, signal, onPhase);
  return { document, originalBytes: data, cacheLookupMs };
}
