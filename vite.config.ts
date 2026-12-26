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
    esbuildOptions: {
      plugins: [fixReactVirtualized],
    },
  },
  plugins: [react(), viteStaticCopy({
    targets: [
      { src: 'node_modules/pdfjs-dist/cmaps', dest: 'assets/' },
      { src: 'node_modules/pdfjs-dist/standard_fonts', dest: 'assets/' },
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
