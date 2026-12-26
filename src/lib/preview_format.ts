import { CODE_LIKE_EXTENSIONS } from "./constants";
import type { File } from "./model";

export type PreviewKind = "pdf" | "pptx" | "docx" | "code" | "markdown" | "image" | "media"
  | "archive" | "notebook" | "spreadsheet" | "legacyOffice";

export interface PreviewDocument {
  fileName: string;
  fileType: string;
  uri: string;
  fileData?: ArrayBuffer;
}

export interface PreviewRendererProps {
  document: PreviewDocument;
}

const types = new Map<string, PreviewKind>();
const mimeTypes = new Map<string, string>();
const primaryMime = new Map<string, string>();

function register(kind: PreviewKind, extensions: string, ...aliases: string[]) {
  const names = extensions.split(" ");
  for (const name of names) {
    types.set(name, kind);
    if (aliases.length) primaryMime.set(name, aliases[0]);
  }
  for (const alias of aliases) mimeTypes.set(alias, names[0]);
}

for (const name of CODE_LIKE_EXTENSIONS) types.set(name.toLowerCase(), "code");
register("code", "txt", "text/plain");
register("code", "json", "application/json");
register("code", "xml", "application/xml");
register("code", "js", "application/javascript");
register("pdf", "pdf", "application/pdf");
register("legacyOffice", "doc", "application/msword");
register("legacyOffice", "ppt", "application/vnd.ms-powerpoint");
register("docx", "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
register("pptx", "pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation");
register("spreadsheet", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
register("spreadsheet", "xls", "application/vnd.ms-excel");
register("spreadsheet", "csv", "text/csv", "application/csv");
register("spreadsheet", "tsv", "text/tab-separated-values");
register("spreadsheet", "ods", "application/vnd.oasis.opendocument.spreadsheet");
register("markdown", "md markdown", "text/markdown", "text/x-markdown");
register("notebook", "ipynb", "application/x-ipynb+json");
register("archive", "zip", "application/zip", "application/x-zip-compressed");
register("archive", "rar", "application/vnd.rar", "application/x-rar-compressed");
register("archive", "7z", "application/x-7z-compressed");
register("archive", "tar", "application/x-tar");
register("archive", "gz tgz", "application/gzip", "application/x-gzip");
register("image", "jpg jpeg", "image/jpeg");
register("image", "svg", "image/svg+xml");
register("image", "ico", "image/x-icon", "image/vnd.microsoft.icon");
register("image", "tiff tif", "image/tiff");
for (const ext of ["png", "bmp", "gif", "webp", "avif"]) register("image", ext, "image/" + ext);
register("media", "mp4 m4v", "video/mp4");
register("media", "mov qt", "video/quicktime", "video/mov");
register("media", "webm", "video/webm");
register("media", "avi", "video/x-msvideo");
register("media", "mp3", "audio/mpeg", "audio/mp3");
register("media", "ogg oga", "audio/ogg");
register("media", "wav", "audio/wav", "audio/x-wav");
register("media", "flac", "audio/flac");
register("media", "aac", "audio/aac");
register("media", "m4a", "audio/mp4", "audio/x-m4a");
register("media", "wma", "audio/x-ms-wma");

export function previewKind(type: string) {
  return types.get(type);
}

export function previewMime(type: string) {
  return primaryMime.get(type);
}

export function previewExtension(name: string) {
  if (/^dockerfile(?:\..+)?$/i.test(name)) return "dockerfile";
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (extension === "gitignore") return "txt";
  if (extension === "cjs") return "js";
  return extension;
}

export function knownPreviewType(name: string, contentType = "", plaintext = "") {
  const ext = previewExtension(name);
  if (ext && plaintext.split(",").some(item => item.trim().toLowerCase().replace(/^\./, "") === ext)) return "txt";
  if (types.has(ext)) return ext;
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const type = mimeTypes.get(mime);
  if (type) return type;
  if (mime.endsWith("+json")) return "json";
  if (mime.endsWith("+xml")) return "xml";
  if (mime.startsWith("text/")) {
    const subtype = mime.slice(5).replace(/^x-/, "");
    return types.get(subtype) === "code" ? subtype : "txt";
  }
}

export function canUseCanvas(file: File) {
  return file.id > 0 && !file.external_type && !file.url?.startsWith("blob:") &&
    ["pdf", "doc", "docx", "ppt", "pptx"].includes(knownPreviewType(file.display_name, file["content-type"]) ?? "");
}

export function generatedPreviewFile(name: string, url: string, size = 0): File {
  return { display_name: name, filename: name, url, size, locked: false, key: url, id: 0, uuid: url,
    folder_id: 0, mime_class: "", "content-type": previewMime(previewExtension(name)) ?? "" };
}

export function samePreviewFile(a: File, b: File) {
  return a.id === b.id && a.external_type === b.external_type && (a.uuid || a.url) === (b.uuid || b.url);
}
