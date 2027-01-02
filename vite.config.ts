import { readdirSync } from "node:fs";
import { posix } from "node:path";
import { version } from "./package.json";
import logs from "./src/lib/change_logs.json";
import tourRecordings from "./src/assets/tours/recordings.json";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from 'vite-plugin-static-copy';
// See https://github.com/bvaughn/react-virtualized/issues/1722
import fixReactVirtualized from 'esbuild-plugin-react-virtualized'

// https://vitejs.dev/config/
export default defineConfig(({ command }) => {
  // Only the target version displays highlights. Older releases retain their text.
  const highlights = logs.find(entry => entry.version.replace(/^v/, "") === version)?.highlights ?? [];
  const media = new Map<string, string>();
  const recordings: Record<string, string> = {};
  const scenes = new Set(highlights.map(item => item.animation));
  for (const { animation, image } of highlights) {
    if (animation && Object.prototype.hasOwnProperty.call(tourRecordings, animation)) {
      const file = tourRecordings[animation as keyof typeof tourRecordings];
      media.set("src/assets/tours/" + file, "updates/tours");
      recordings[animation] = file;
    } else if (image) {
      if (!/^\/updates\/[\w./-]+$/.test(image) || image.includes("..")) throw new Error("Invalid update image: " + image);
      media.set("public" + image, posix.dirname(image.slice(1)));
    }
  }
  return {
    // Fold unused inline SVG demos out of the bundle, just like the recordings.
    define: {
      "import.meta.env.TOUR_RECORDINGS": JSON.stringify(recordings),
      "import.meta.env.TOUR_SPLIT": scenes.has("split"),
      "import.meta.env.TOUR_YEAR": scenes.has("year"),
      "import.meta.env.TOUR_TERM": scenes.has("term"),
      "import.meta.env.TOUR_AGENT": scenes.has("agent"),
    },
    build: {
      target: ["chrome105", "safari15"],
      copyPublicDir: false,
    },
    optimizeDeps: {
      // The spreadsheet worker is lazy. Discover it before opening a preview can reload an unsent draft.
      include: ["xlsx"],
      esbuildOptions: {
        plugins: [fixReactVirtualized],
      },
    },
    plugins: [react(), viteStaticCopy({
      targets: [
        ...(command === "build" ? readdirSync("public").filter(name => name !== "updates")
          .map(name => ({ src: "public/" + name, dest: "." })) : []),
        ...Array.from(media, ([src, dest]) => ({ src, dest })),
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
  };
});
