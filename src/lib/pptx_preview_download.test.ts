import { afterEach, expect, it, vi } from "vitest";
import { downloadPresentation } from "./pptx_preview_download";

afterEach(() => vi.unstubAllGlobals());

it("reassembles validated ranges in the correct order", async () => {
  const size = 8 * 1024 * 1024 + 3;
  const expected = Uint8Array.from({ length: size }, (_, index) => index % 251);
  const fetchFile = vi.fn(async (_uri: string, options?: RequestInit) => {
    const [, start, end] = new Headers(options?.headers).get("Range")!.match(/^bytes=(\d+)-(\d+)$/)!;
    return new Response(expected.slice(Number(start), Number(end) + 1), {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${size}`, ETag: '"version"' },
    });
  });
  vi.stubGlobal("fetch", fetchFile);

  const result = await downloadPresentation("https://example.test/slides.pptx", size);
  expect(fetchFile).toHaveBeenCalledTimes(4);
  expect(result.source).toBe("parallel");
  expect(new Uint8Array(result.data).every((byte, index) => byte === expected[index])).toBe(true);
  expect(result.data.byteLength).toBe(size);
});

it("aborts invalid range downloads and falls back to a full file", async () => {
  const size = 8 * 1024 * 1024;
  const fetchFile = vi.fn(async (_uri: string, options?: RequestInit) =>
    new Response(new Uint8Array([1, 2, 3]), {
      status: new Headers(options?.headers).has("Range") ? 206 : 200,
    }));
  vi.stubGlobal("fetch", fetchFile);

  const result = await downloadPresentation("https://example.test/slides.pptx", size);
  expect(fetchFile).toHaveBeenCalledTimes(5);
  expect(fetchFile.mock.calls.slice(0, 4).every(([, options]) => options?.signal?.aborted)).toBe(true);
  expect(result.source).toBe("network");
  expect([...new Uint8Array(result.data)]).toEqual([1, 2, 3]);
});
