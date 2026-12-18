function redirectCanvasPreviewFullscreen(expandUrl) {
  function expandPreview() {
    if (navigator.userActivation?.isActive === false) return false;
    // Use the preview's window handler so nested frames can request expansion.
    window.open(expandUrl, "_blank", "noopener,noreferrer");
    return true;
  }

  // Native document fullscreen also makes the containing Tauri window fullscreen.
  if (Element.prototype.requestFullscreen) {
    Element.prototype.requestFullscreen = () => expandPreview()
      ? Promise.resolve()
      : Promise.reject(new TypeError("Fullscreen requires user activation."));
  }

  for (const method of ["webkitRequestFullscreen", "webkitRequestFullScreen"]) {
    if (Element.prototype[method]) {
      Element.prototype[method] = () => { expandPreview(); };
    }
  }
}
