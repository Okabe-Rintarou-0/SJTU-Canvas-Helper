import { describe, expect, it } from "vitest";
import indexHtml from "../../index.html?raw";

describe("index.html Tauri CSP compatibility", () => {
  it("does not include inline <style> tags that cause Tauri to synthesize a restrictive style-src nonce", () => {
    expect(indexHtml).not.toMatch(/<style\b/i);
  });

  it("does not include inline <script> tags without a src attribute", () => {
    const scripts = [...indexHtml.matchAll(/<script\b([^>]*)>/gi)].map((match) => match[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const attrs of scripts) {
      expect(attrs).toMatch(/\bsrc=/i);
    }
  });
});
