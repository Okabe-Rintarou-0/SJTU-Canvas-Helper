function installCanvasPreviewLinks(nativePreview) {
  if (!/^https?:$/.test(location.protocol)) return;

  function listenForLinks(openLink) {
    const followLink = (event) => {
      if (!event.isTrusted || event.defaultPrevented ||
          event.button !== (event.type === "auxclick" ? 1 : 0)) return;

      const link = event.composedPath().find((node) =>
        node instanceof Element && (node.localName === "a" || node.localName === "area") &&
        (node.hasAttribute("href") || node.hasAttributeNS("http://www.w3.org/1999/xlink", "href")));
      if (!link || link.hasAttribute("download")) return;

      const href = link.getAttribute("href") ?? link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      let url;
      try {
        url = new URL(href, link.baseURI);
      } catch {
        return;
      }
      if (!/^https?:$/.test(url.protocol) ||
          (url.origin === location.origin && url.pathname === location.pathname &&
           url.search === location.search)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      openLink(url.href);
    };
    addEventListener("click", followLink, true);
    addEventListener("auxclick", followLink, true);
  }

  if (nativePreview) {
    // The WebView's new-window handler opens the URL in the system browser.
    listenForLinks((url) => window.open(url, "_blank", "noopener,noreferrer"));
    return;
  }

  if (window === window.top) return;
  // The main page enables this only for frames contained in a mounted Canvas preview.
  const enable = (event) => {
    if (event.source !== window.top || event.data?.type !== "canvas-preview-links:enable") return;
    removeEventListener("message", enable);
    listenForLinks((url) => window.top.postMessage({ type: "canvas-preview-links:open", url }, event.origin));
  };
  addEventListener("message", enable);
  window.top.postMessage({ type: "canvas-preview-links:ready" }, "*");
}
