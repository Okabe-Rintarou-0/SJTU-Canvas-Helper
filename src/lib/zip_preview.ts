import { inflateSync } from "fflate";

export const ARCHIVE_ENTRY_LIMIT = 64 * 1024 * 1024;

export interface ZipEntry {
  path: string;
  size: number;
  directory: boolean;
  extract: () => Promise<File>;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const legacy = new TextDecoder("gb18030");

function entryName(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes);
  } catch {
    return legacy.decode(bytes);
  }
}

async function inflate(compressed: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  let decompressor: DecompressionStream | undefined;
  if (typeof DecompressionStream !== "undefined" && typeof Blob.prototype.stream === "function") {
    try {
      decompressor = new DecompressionStream("deflate-raw");
    } catch {
      // Earlier WebViews only recognize wrapped deflate streams.
    }
  }
  if (!decompressor) {
    return new Uint8Array(inflateSync(compressed, { out: new Uint8Array(size) }));
  }
  const stream = new Blob([compressed]).stream().pipeThrough(decompressor);
  const reader = stream.getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.length > size - offset) throw new Error("ZIP 文件大小与目录记录不符");
      output.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (offset !== size) throw new Error("ZIP 文件大小与目录记录不符");
  return output;
}

export function readZipDirectory(buffer: ArrayBuffer): ZipEntry[] {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 0xffff);
  while (end >= earliest && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < earliest) throw new Error("找不到 ZIP 中央目录");

  const count = u16(end + 10);
  const centralSize = u32(end + 12);
  const centralStart = u32(end + 16);
  const centralEnd = centralStart + centralSize;
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count ||
      count === 0xffff || centralEnd > end) {
    throw new Error("ZIP 需要兼容模式");
  }

  const entries: ZipEntry[] = [];
  let cursor = centralStart;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > centralEnd || u32(cursor) !== 0x02014b50) throw new Error("无效的 ZIP 中央目录");
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const compressedSize = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameEnd = cursor + 46 + u16(cursor + 28);
    const next = nameEnd + u16(cursor + 30) + u16(cursor + 32);
    const local = u32(cursor + 42);
    if (compressedSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff ||
        u16(cursor + 34) !== 0 || method !== 0 && method !== 8) {
      throw new Error("ZIP 需要兼容模式");
    }
    if (next > centralEnd) throw new Error("无效的 ZIP 中央目录");
    const path = entryName(bytes.subarray(cursor + 46, nameEnd)).replace(/\\/g, "/");
    cursor = next;
    const directory = path.endsWith("/");
    const name = path.slice(path.lastIndexOf("/") + 1);
    entries.push({
      path, size, directory,
      extract: async () => {
        if (flags & 1) throw new Error("文件已加密");
        if (size > ARCHIVE_ENTRY_LIMIT) throw new Error("文件过大（超过 64 MB）");
        if (local + 30 > centralStart || u32(local) !== 0x04034b50) throw new Error("无效的 ZIP 文件头");
        const start = local + 30 + u16(local + 26) + u16(local + 28);
        const stop = start + compressedSize;
        if (stop > centralStart) throw new Error("ZIP 文件不完整");
        const compressed = bytes.subarray(start, stop);
        const data = method === 0 ? compressed : await inflate(compressed, size);
        if (data.length !== size) throw new Error("ZIP 文件大小与目录记录不符");
        return new File([data], name);
      },
    });
  }
  return entries;
}
