// Apply the saved theme before the first paint, while the application bundle loads.
try {
  if (localStorage.getItem("sjtu-canvas-theme") === "dark") document.documentElement.dataset.theme = "dark";
} catch {
  // Storage can be unavailable in a WebView.
}
