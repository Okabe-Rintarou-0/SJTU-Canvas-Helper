import bundleUrl from "mermaid/dist/mermaid.min.js?url&no-inline";
import bridgeUrl from "./mermaid_frame.js?url&no-inline";

const maxSourceLength = 10_000;
const maxSvgLength = 1_000_000;
let renderer: Promise<HTMLIFrameElement> | undefined;

async function createRenderer() {
  const scripts = await Promise.all([bundleUrl, bridgeUrl].map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Unable to load Mermaid");
    const script = await response.text();
    if (/<\/script\b/i.test(script)) throw new Error("Unsupported Mermaid renderer asset");
    return script;
  }));
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  // Tauri adds each packaged JS asset's hash to the inherited CSP. Keep their contents separate and unmodified.
  const scriptElements = scripts.map((script) => `<script nonce="${nonce}">${script}</script>`).join("");
  const frame = document.createElement("iframe");
  frame.title = "Mermaid renderer";
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.tabIndex = -1;
  // Keep the frame outside the viewport while letting Mermaid measure its SVG.
  frame.style.cssText = "position:fixed;left:-2000px;top:0;width:1000px;height:600px;border:0;pointer-events:none";
  frame.srcdoc = `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <body>${scriptElements}`;
  return new Promise<HTMLIFrameElement>((resolve) => {
    frame.addEventListener("load", () => resolve(frame), { once: true });
    document.body.append(frame);
  });
}

export async function renderMermaid(source: string, dark: boolean): Promise<string> {
  if (!source.trim() || source.length > maxSourceLength || /^\s*---(?:\s|$)/.test(source) || /%%\s*\{/.test(source)) {
    throw new Error("Unsupported Mermaid source");
  }
  renderer ??= createRenderer().catch((error: unknown) => {
    renderer = undefined;
    throw error;
  });
  const frame = await renderer;
  const target = frame.contentWindow;
  if (!target) throw new Error("Mermaid renderer unavailable");
  const { port1, port2 } = new MessageChannel();
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      port1.close();
      reject(new Error("Mermaid renderer timed out"));
    }, 15_000);
    port1.onmessage = ({ data }) => {
      window.clearTimeout(timer);
      port1.close();
      if (typeof data !== "string" || data.length > maxSvgLength || !data.startsWith("<svg ")) {
        reject(new Error("Unable to render Mermaid"));
        return;
      }
      // SVG in an image context has no scripting or subresource loads.
      resolve(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}`);
    };
    // The sandbox has an opaque origin. Only its window receives the private reply port.
    target.postMessage({ source, dark }, "*", [port2]);
  });
}
