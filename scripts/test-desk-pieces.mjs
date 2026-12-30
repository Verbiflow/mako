import assert from "node:assert/strict"
import { build } from "esbuild"
import { chainTo, staticallyLoaded } from "./lib/host-graph.mjs"

// Follow the desk's own imports, including those behind its visible triggers. A second
// static path defeats a dynamic import even if that component is never mounted.
const entryPoints = ["src/main.tsx", "src/App.tsx", "src/state/thread-app-host.ts", "src/components/shell/error-boundary.tsx"]
const { metafile } = await build({
  entryPoints,
  tsconfig: "tsconfig.app.json",
  bundle: true,
  define: { "import.meta.env.DEV": "false" },
  packages: "external",
  external: ["/artwork/*", "*.css", "*?url", "*?worker"],
  format: "esm",
  outdir: "out",
  write: false,
  metafile: true,
})
const pieces = [
  "src/components/composer/agent-model-picker.tsx",
  "src/components/files/files-browser.tsx",
  "src/components/inspector/control-preview-card.tsx",
  "src/components/inspector/control-preview-panel.tsx",
  "src/components/inspector/simulator-panel.tsx",
  "src/components/search/cloud-history.tsx",
  "src/components/shell/screen-view.tsx",
  "src/components/stage/app-probe.tsx",
  "src/lib/zoom-pan.ts",
]
for (const entry of entryPoints) {
  const imports = staticallyLoaded(metafile.inputs, entry)
  for (const piece of pieces) {
    assert.ok(metafile.inputs[piece], `Missing desk piece: ${piece}`)
    assert.ok(!imports.has(piece), chainTo(imports, piece))
  }
  for (const file of imports.keys()) {
    for (const dependency of metafile.inputs[file].imports) {
      if (dependency.path === "thinking-orbs") assert.equal(dependency.kind, "dynamic-import", chainTo(imports, file))
    }
  }
}
