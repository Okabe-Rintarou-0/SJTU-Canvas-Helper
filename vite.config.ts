import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from 'vite-plugin-static-copy';
// See https://github.com/bvaughn/react-virtualized/issues/1722
import fixReactVirtualized from 'esbuild-plugin-react-virtualized'

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  build: {
    target: ["chrome105", "safari15"],
  },
  optimizeDeps: {
    exclude: ["@cyntler/react-doc-viewer"],
    esbuildOptions: {
      plugins: [fixReactVirtualized],
    },
  },
  plugins: [react(), {
    name: "doc-viewer-custom-renderers",
    enforce: "pre" as const,
    // Every viewer in the app supplies its own renderers. The default registry
    // otherwise loads PDF.js and configures an external worker for every preview.
    resolveId(source, importer) {
      if (source !== "./renderers" || !importer?.includes("/@cyntler/react-doc-viewer/dist/esm/")) return;
      return "\0doc-viewer-custom-renderers";
    },
    load(id) {
      if (id !== "\0doc-viewer-custom-renderers") return;
      return 'export const DocViewerRenderers = []; export { default as VideoRenderer } from "@cyntler/react-doc-viewer/dist/esm/renderers/video/index.js";';
    },
  }, viteStaticCopy({
    targets: [
      {
        src: 'node_modules/libarchive.js/src/webworker/wasm-gen/*.wasm',
        dest: 'assets/',
      },
    ],
  })],
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
