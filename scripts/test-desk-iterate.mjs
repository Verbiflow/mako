import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { previewHost } from "../dist-electron/preview-host.js"
import { bundledOutputs } from "./build-preload.mjs"
import { checkPreview, hostInput, inspectBuild, previewEnvironment, verifyPreviewBuild } from "./lib/desk-iteration.mjs"

const root = realpathSync(mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "desk-")))
function write(path, text = "") {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

try {
  const env = previewEnvironment(root, "5173")
  const { MAKO_PROFILE: profile, MAKO_DATA_ROOT: dataRoot } = env
  checkPreview(env, profile, dataRoot)
  assert.equal(env.MAKO_PREVIEW_HOST, undefined)
  assert.equal(env.MAKO_AUTOMATION, undefined)
  assert.equal(env.HOME, join(root, "home"))
  assert.throws(() => checkPreview(env, undefined, dataRoot), /Refusing/)
  assert.throws(() => checkPreview(env, profile, join(root, "mako")), /Refusing/)
  assert.throws(() => checkPreview({ ...env, MAKO_WEB_SOCKET: "inherited" }, profile, dataRoot), /Refusing/)
  await assert.rejects(previewHost(dataRoot), /No host was started/)
  assert.equal(existsSync(dataRoot), false, "a missing shared host never becomes an empty new desk")

  const info = { version: "1", devBuild: "current" }
  verifyPreviewBuild(info, "1", "current", [])
  verifyPreviewBuild({ version: "1" }, "1", undefined, [])
  assert.throws(() => verifyPreviewBuild(info, "1", "previous", []), /does not match/)
  assert.throws(() => verifyPreviewBuild(info, "2", "current", []), /does not match/)
  assert.throws(() => verifyPreviewBuild(info, "1", "current", ["missing"]), /does not match/)
  for (const path of ["electron/client-main.ts", "packages/host/src/core.ts", "src/live-video/page.ts"])
    assert.ok(hostInput(path), path)
  for (const path of ["src/components/rail/rail-top.tsx", "src/index.css", "packages/host/dist/core.js"])
    assert.ok(!hostInput(path), path)

  write("package.json", "{}")
  write("package-lock.json", "{}")
  write("tsconfig.json", JSON.stringify({ references: [{ path: "./packages/example" }] }))
  write("tsconfig.electron.json", JSON.stringify({ compilerOptions: { rootDir: "electron", outDir: "dist-electron" } }))
  write("electron/entry.ts")
  write("dist-electron/entry.js")
  write("tsconfig.electron.tsbuildinfo")
  write("packages/example/package.json", "{}")
  write("packages/example/tsconfig.json", JSON.stringify({ compilerOptions: { rootDir: "src", outDir: "dist" } }))
  write("packages/example/tsconfig.tsbuildinfo")
  write("packages/example/src/a.ts")
  write("packages/example/dist/a.d.ts")
  mkdirSync(join(root, "node_modules/@mako"), { recursive: true })
  const link = join(root, "node_modules/@mako/example")
  symlinkSync(root, link)
  assert.throws(() => inspectBuild(root, true), /outside this checkout/)
  rmSync(link)
  symlinkSync(join(root, "packages/example"), link)
  assert.throws(() => inspectBuild(root), /Missing compiler output/)
  const before = inspectBuild(root, true)
  assert.ok(!existsSync(join(root, "packages/example/tsconfig.tsbuildinfo")))
  assert.ok(existsSync(join(root, "tsconfig.electron.tsbuildinfo")), "unaffected project remains warm")
  write("packages/example/dist/a.js")
  assert.throws(() => inspectBuild(root), /Missing bundle/)
  for (const bundle of bundledOutputs(root)) {
    mkdirSync(dirname(bundle), { recursive: true })
    writeFileSync(bundle, "built")
  }
  write("packages/host/dist/control/machine-capture.page.mjs")
  assert.equal(inspectBuild(root), before)
  write("packages/example/src/a.ts", "export const changed = true")
  assert.notEqual(inspectBuild(root), before, "a save during compilation invalidates that launch")
  console.log("Desktop iteration passed for isolated profiles, missing hosts, build identity, workspace links, missing outputs and saves during compilation")
} finally {
  rmSync(root, { recursive: true, force: true })
}
