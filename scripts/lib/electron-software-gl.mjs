import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Electron as a Linux runner with no GPU should start it: compositing in software (`--disable-gpu`). Started as it is,
 * Chromium tries its GPU process first, finds no GL under Xvfb (`opengl`, `rasterization` and `webgl` end
 * `unavailable_off`, `gl=none`) and falls back to software compositing; a renderer that set up its raster for the GPU
 * in between has its shared images refused ("Failed to send GpuControl.CreateCommandBuffer", then "Creation of
 * StagingBuffer's SharedImage failed" 55 times in 50 ms), and `capturePage` rejects with UnknownVizError
 * (cloud-app-asleep-ui, gate shard 28, 2026-12-03). With the switch every feature reads `disabled_*` from the start,
 * and nothing tries the GPU.
 *
 * Returns a folder for `ELECTRON_OVERRIDE_DIST_PATH`, through which both ways a test starts Electron go
 * (`node_modules/.bin/electron` and the path `require("electron")` gives): an `electron` there that starts the real
 * one with the switch after the test's own arguments, and with nothing added when it runs as Node
 * (`ELECTRON_RUN_AS_NODE`), where Chromium's switches mean nothing and Node refuses them.
 */
export function softwareGlElectron(folder, repository = new URL("../..", import.meta.url).pathname) {
  const real = join(repository, "node_modules/electron/dist", readFileSync(join(repository, "node_modules/electron/path.txt"), "utf8").trim())
  mkdirSync(folder, { recursive: true })
  const wrapper = join(folder, "electron")
  const quoted = `'${real.replaceAll("'", `'\\''`)}'`
  writeFileSync(wrapper, `#!/bin/sh\nif [ -n "$ELECTRON_RUN_AS_NODE" ]; then exec ${quoted} "$@"; fi\nexec ${quoted} "$@" --disable-gpu\n`)
  chmodSync(wrapper, 0o755)
  return folder
}
