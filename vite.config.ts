import path from "node:path"
import { createRequire } from "node:module"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { fileViewerRenderers } from "@file-viewer/vite-plugin"
import { defineConfig, type Plugin } from "vite"

const root = import.meta.dirname

/**
 * A desk served from a checkout wears the ember fin; the installed app keeps
 * the silver one. `npm run web` and the installed app are routinely open in
 * the same window, and in a tab strip they are the same six pixels otherwise.
 */
function developmentMark(): Plugin {
  return {
    name: "mako-development-mark",
    apply: "serve",
    transformIndexHtml: (html) =>
      html.replaceAll("/icons/favicon.", "/icons/favicon-dev."),
  }
}

export default defineConfig({
  plugins: [
    {
      name: "mako-spreadsheet-palette",
      enforce: "pre",
      transform(code, id) {
        if (id.split("?")[0]?.replaceAll("\\", "/").endsWith("/@file-viewer/renderer-spreadsheet/dist/spreadsheet.js"))
          return code.replaceAll("'./spreadsheet/view.js'", JSON.stringify(path.resolve(root, "src/lib/spreadsheet-view.ts")))
      },
    },
    react(),
    tailwindcss(),
    developmentMark(),
    {
      name: "mako-desk-scripts",
      apply: "build",
      generateBundle(_, bundle) {
        // Only Vite's chunks qualify for direct reads. Copied assets keep Electron's file loader.
        const scripts = Object.values(bundle)
          .filter((entry) => entry.type === "chunk" && entry.fileName.endsWith(".js"))
          .map((entry) => entry.fileName)
        this.emitFile({ type: "asset", fileName: "desk-scripts.json", source: JSON.stringify(scripts) })
      },
    },
    fileViewerRenderers({
      formats: ["docx", "xlsx", "pptx"],
      inject: false,
      autoPresets: false,
      copyAssets: { baseDir: "file-viewer" },
      // Each viewer stays in its own lazy chunks. "renderer" groups pulled Vite's preload helper into the PowerPoint
      // viewer's chunk, and the desk's startup imported it from there.
      chunkStrategy: "none",
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(root, "./src"),
      "@mako/host/contracts": path.resolve(root, "./packages/host/src/contracts"),
      "decode-named-character-reference": createRequire(
        import.meta.url
      ).resolve("decode-named-character-reference"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/ignore/**", "**/node_modules/**"],
    },
    fs: {
      deny: ["ignore"],
    },
  },
  optimizeDeps: {
    exclude: ["@file-viewer/renderer-spreadsheet"],
    entries: ["index.html", "src/**/*.{ts,tsx}"],
  },
  // Workers are built as modules, so a worker's dynamic imports stay chunks of their own. As classic scripts (Vite's
  // default) each worker was one file with every dynamic import inlined: the code highlighter's held all of Shiki's
  // grammars and themes, 10 MB that the window's first code block loaded, parsed and kept, to colour one language.
  worker: { format: "es" },
  // Desktop assets are read locally; gzip size reporting compresses every chunk
  // only to print a number and does not change the shipped files.
  build: { reportCompressedSize: false },
  base: "./",
})
