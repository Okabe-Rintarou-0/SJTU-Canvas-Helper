function installCanvasPreviewLinks(nativePreview) {
  function externalUrl(href, base = location.href) {
    if (!/^https?:$/.test(location.protocol)) return;

    let url;
    try {
      url = new URL(href, base);
    } catch {
      return;
    }
    if (/^https?:$/.test(url.protocol) &&
        (url.origin !== location.origin || url.pathname !== location.pathname ||
         url.search !== location.search)) return url.href;
  }

  function listenForLinks(openLink) {
    let openedUrl;
    function sendToBrowser(url) {
      openedUrl = url;
      openLink(url);
    }

    if (nativePreview) {
      const open = window.open;
      window.open = function (url, target) {
        if (((typeof url === "string" && url.length > 0) || url instanceof URL) &&
            (!target || /^_blank$/i.test(target)) &&
            navigator.userActivation?.isActive) {
          // This popup also goes to the WebView's external-link handler.
          openedUrl = externalUrl(url, document.baseURI);
        }
        return open.apply(this, arguments);
      };
    }

    const followLink = (event) => {
      if (!event.isTrusted || event.defaultPrevented ||
          event.button !== (event.type === "auxclick" ? 1 : 0)) return;

      openedUrl = undefined;

      const link = event.composedPath().find((node) =>
        node instanceof Element && (node.localName === "a" || node.localName === "area") &&
        (node.hasAttribute("href") || node.hasAttributeNS("http://www.w3.org/1999/xlink", "href")));
      if (!link || link.hasAttribute("download")) return;

      const href = link.getAttribute("href") ?? link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      const url = externalUrl(href, link.baseURI);
      if (!url) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      sendToBrowser(url);
    };
    addEventListener("click", followLink, true);
    addEventListener("auxclick", followLink, true);

    // Viewer controls can navigate with script instead of following an anchor.
    window.navigation?.addEventListener("navigate", (event) => {
      if (!event.isTrusted || !event.cancelable || event.destination.sameDocument ||
          !["push", "replace"].includes(event.navigationType) ||
          event.formData || event.downloadRequest !== null ||
          event.sourceElement?.localName === "form") return;

      const url = externalUrl(event.destination.url);
      if (!url) return;
      // A viewer can request both a popup and a navigation for the same URL.
      // Opening the popup can consume user activation before navigation starts.
      const alreadyOpened = url === openedUrl;
      if (!alreadyOpened && !event.userInitiated && !navigator.userActivation?.isActive) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      if (alreadyOpened) {
        openedUrl = undefined;
      } else {
        sendToBrowser(url);
      }
    });
  }

  if (nativePreview) {
    // The WebView's new-window handler opens the URL in the system browser.
    const open = window.open.bind(window);
    listenForLinks((url) => open(url, "_blank", "noopener,noreferrer"));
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
  const notifyReady = () => {
    if (/^https?:$/.test(location.protocol)) {
      window.top.postMessage({ type: "canvas-preview-links:ready" }, "*");
    }
  };
  // A nested viewer can still report about:blank when its startup script runs.
  if (/^https?:$/.test(location.protocol)) {
    notifyReady();
  } else if (document.readyState === "loading") {
    addEventListener("DOMContentLoaded", notifyReady, { once: true });
  }
}
