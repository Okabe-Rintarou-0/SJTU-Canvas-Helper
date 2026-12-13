let queue = Promise.resolve();
let id = 0;

function setIntrinsicSize(svg) {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const [, , width, height] = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return svg;
  const scale = Math.min(1, 1600 / width, 2400 / height);
  root.setAttribute("width", Math.ceil(width * scale));
  root.setAttribute("height", Math.ceil(height * scale));
  return new XMLSerializer().serializeToString(root);
}

window.addEventListener("message", (event) => {
  const [port] = event.ports;
  if (event.source !== window.parent || !port || typeof event.data?.source !== "string") return;
  const { source, dark } = event.data;
  queue = queue.then(async () => {
    try {
      const mermaid = globalThis.mermaid;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        htmlLabels: false,
        suppressErrorRendering: true,
        logLevel: "fatal",
        maxTextSize: 10000,
        maxEdges: 200,
        theme: dark === true ? "dark" : "default",
      });
      const { svg } = await mermaid.render(`diagram-${++id}`, source);
      port.postMessage(setIntrinsicSize(svg));
    } catch {
      port.postMessage(null);
    } finally {
      port.close();
    }
  });
});
