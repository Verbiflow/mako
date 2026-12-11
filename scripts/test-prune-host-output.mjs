import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { bundledOutputs } from "./build-preload.mjs"
import { pruneCompilerOutput } from "./prune-host-output.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

// Removed when the test ends, however it ends.
const root = testScratch("mako-prune-output-")
const write = (path) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), "x")
}
// A compiled file whose source is gone goes; one whose source stays, stays.
write("electron/kept.ts")
write("dist-electron/kept.js")
write("dist-electron/gone.js")
write("packages/host/src/control/kept.ts")
write("packages/host/dist/control/kept.js")
write("packages/host/dist/control/kept.d.ts")
write("packages/host/dist/control/gone.js")
write("packages/host/dist/control/gone.d.ts.map")
write("packages/host/dist/moved/only.js")
// What the bundling step makes has no source beside it, and a partial build must leave it.
const bundled = bundledOutputs(root).map((path) => relative(root, path))
for (const path of bundled) write(path)
// The packaged main bundle is another step's too.
write("dist-electron/main/index.js")

const removed = await pruneCompilerOutput({ root })

assert.deepEqual(removed.sort(), ["dist-electron/gone.js", "packages/host/dist/control/gone.d.ts.map", "packages/host/dist/control/gone.js", "packages/host/dist/moved/only.js"])
for (const path of ["dist-electron/kept.js", "packages/host/dist/control/kept.js", "packages/host/dist/control/kept.d.ts", "dist-electron/main/index.js", ...bundled])
  assert.ok(existsSync(join(root, path)), `${path} stays`)
assert.ok(!existsSync(join(root, "packages/host/dist/moved")), "a folder whose sources all went goes with them")
// The overlay, live pointer and live video pages are bundled, so a control-runtime build keeps them.
for (const page of ["dist-electron/agent-drive-page.js", "dist-electron/agent-pointer-page.js", "dist-electron/live-video-page.js", "dist-electron/permission-card-page.js"])
  assert.ok(bundled.includes(page), `${page} is listed as bundled`)
console.log("prune host output: removes compiled files whose source is gone, and keeps every file the bundling step makes")
