import assert from "node:assert/strict"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { buildWindowsIcon, bundledOutputs } from "./build-preload.mjs"
import pkg from "../package.json" with { type: "json" }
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
// A development window gives Explorer a real icon file. Rebuilding the host must leave that file usable.
mkdirSync(join(root, "public/icons"), { recursive: true })
copyFileSync("public/icons/app-icon.png", join(root, "public/icons/app-icon.png"))
await buildWindowsIcon(root)

const removed = await pruneCompilerOutput({ root })

const icon = readFileSync(join(root, pkg.build.win.icon))
assert.equal(icon.readUInt16LE(2), 1)
const widths = Array.from({ length: icon.readUInt16LE(4) }, (_, i) => icon[6 + 16 * i] || 256)
assert.deepEqual(widths, [16, 20, 24, 32, 40, 48, 64, 256])
assert.deepEqual(removed.sort(), ["dist-electron/gone.js", "packages/host/dist/control/gone.d.ts.map", "packages/host/dist/control/gone.js", "packages/host/dist/moved/only.js"])
for (const path of ["dist-electron/kept.js", "packages/host/dist/control/kept.js", "packages/host/dist/control/kept.d.ts", "dist-electron/main/index.js", ...bundled])
  assert.ok(existsSync(join(root, path)), `${path} stays`)
assert.ok(!existsSync(join(root, "packages/host/dist/moved")), "a folder whose sources all went goes with them")
// The overlay, live pointer and live video pages are bundled, so a control-runtime build keeps them.
for (const page of ["dist-electron/agent-drive-page.js", "dist-electron/agent-pointer-page.js", "dist-electron/live-video-page.js", "dist-electron/permission-card-page.js"])
  assert.ok(bundled.includes(page), `${page} is listed as bundled`)
console.log("prune host output: removes compiled files whose source is gone, and keeps every file the bundling step makes")
