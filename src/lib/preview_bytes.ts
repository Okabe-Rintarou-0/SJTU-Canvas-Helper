import { knownPreviewType, previewExtension } from "./preview_format";

export const PREVIEW_SAMPLE_BYTES = 8192;
export const BUFFER_LIMIT = 64 * 1024 * 1024;
export const TOO_LARGE = "文件过大（超过 64 MB），请下载到本地查看。";

export function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function encoding(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return "utf-8";
}

export function decodePreviewText(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const format = encoding(bytes);
  try {
    return new TextDecoder(format, { fatal: true }).decode(bytes);
  } catch {
    // Excel on Windows can export plain CSV in the current Chinese code page.
    if (format === "utf-8") {
      try { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); } catch { /* use replacement characters */ }
    }
    return new TextDecoder(format).decode(bytes);
  }
}

function isText(bytes: Uint8Array) {
  try {
    const text = new TextDecoder(encoding(bytes), { fatal: true }).decode(bytes, { stream: bytes.length === PREVIEW_SAMPLE_BYTES });
    for (const character of text) {
      const code = character.charCodeAt(0);
      if (code < 32 && !"\t\n\f\r".includes(character)) return false;
      if (code >= 127 && code <= 159) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function previewTypeFromBytes(name: string, mime: string, buffer: ArrayBuffer, plaintext = "") {
  const known = knownPreviewType(name, mime, plaintext);
  if (known) return known;
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, PREVIEW_SAMPLE_BYTES));
  const signature = String.fromCharCode(...bytes.subarray(0, 12));
  if (signature.startsWith("%PDF-")) return "pdf";
  if (signature.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (signature.startsWith("\xff\xd8\xff")) return "jpg";
  if (/^GIF8[79]a/.test(signature)) return "gif";
  if (signature.startsWith("RIFF") && signature.slice(8) === "WEBP") return "webp";
  if (signature.startsWith("PK\x03\x04") || signature.startsWith("PK\x05\x06")) return "zip";
  if (signature.startsWith("Rar!\x1a\x07")) return "rar";
  if (signature.startsWith("7z\xbc\xaf\x27\x1c")) return "7z";
  return isText(bytes) ? "txt" : previewExtension(name);
}

// Only buffered renderers use this path. Media, PDF and PPTX can use the
// original URL directly, preserving byte-range and worker-based downloads.
export async function fetchPreviewBytes(url: string, signal: AbortSignal, sample = false) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("无法读取文件，请检查网络或重新登录。");
  const limit = sample ? PREVIEW_SAMPLE_BYTES : BUFFER_LIMIT;
  if (!sample && Number(response.headers?.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(TOO_LARGE);
  }
  if (!response.body) {
    const data = await response.arrayBuffer();
    if (!sample && data.byteLength > limit) throw new Error(TOO_LARGE);
    return sample ? data.slice(0, limit) : data;
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > limit - length && !sample) throw new Error(TOO_LARGE);
      const part = value.subarray(0, limit - length);
      parts.push(part);
      length += part.byteLength;
      if (sample && length === limit) break;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes.buffer;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
