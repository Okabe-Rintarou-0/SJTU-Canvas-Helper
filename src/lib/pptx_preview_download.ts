export async function downloadPresentation(uri: string, size?: number): Promise<{ data: ArrayBuffer; source: "network" | "parallel" }> {
  // Small files benefit less from multiple requests. Canvas supports single
  // byte ranges on its download service, but other servers may ignore them.
  if (size && Number.isSafeInteger(size) && size >= 6 * 1024 * 1024 && size <= 128 * 1024 * 1024) {
    const controller = new AbortController();
    try {
      const count = 4;
      const data = new ArrayBuffer(size);
      const versions = await Promise.all(Array.from({ length: count }, async (_, part) => {
        const start = Math.floor(size * part / count);
        const end = Math.floor(size * (part + 1) / count) - 1;
        const response = await fetch(uri, {
          headers: { Range: `bytes=${start}-${end}` },
          signal: controller.signal,
        });
        if (response.status !== 206 || response.headers.get("Content-Range") !== `bytes ${start}-${end}/${size}`) {
          throw new Error("Byte ranges unavailable");
        }
        const chunk = await response.arrayBuffer();
        if (chunk.byteLength !== end - start + 1) throw new Error("Incomplete byte range");
        new Uint8Array(data, start, chunk.byteLength).set(new Uint8Array(chunk));
        return response.headers.get("ETag") ?? response.headers.get("Last-Modified");
      }));
      if (new Set(versions).size !== 1) throw new Error("File changed while downloading");
      return { data, source: "parallel" };
    } catch {
      controller.abort();
    }
  }
  const response = await fetch(uri);
  if (!response.ok) throw new Error("Download unavailable");
  return { data: await response.arrayBuffer(), source: "network" };
}
