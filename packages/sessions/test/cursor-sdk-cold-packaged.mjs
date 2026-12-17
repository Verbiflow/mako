// Run after building @mako/sessions, optionally with --large. The desktop
// launches syncd from app.asar with Electron's Node runtime. Exercise the
// compiled worker beside the provider at that exact depth in the archive.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createReadStream, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { createPackageFromStreams } from "@electron/asar"
import electron from "electron"

const root = resolve(import.meta.dirname, "../../..")
const home = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "cursor-packaged-"))
const archive = join(home, "app.asar")
const streams = []
const directories = new Set()
function include(path, source) {
  const parts = path.split("/")
  for (let i = 1; i < parts.length; i++) {
    const directory = parts.slice(0, i).join("/")
    if (directories.has(directory)) continue
    directories.add(directory)
    streams.push({ type: "directory", path: directory, unpacked: false })
  }
  streams.push({ type: "file", path, stat: statSync(source), streamGenerator: () => createReadStream(source), unpacked: false })
}

try {
  // Other dependencies come from the existing workspace install.
  symlinkSync(join(root, "node_modules"), join(home, "node_modules"), "junction")
  for (const name of ["sessions", "protocol", "lazy"]) {
    const folder = join(root, "packages", name)
    const destination = "node_modules/@mako/" + name
    include(destination + "/package.json", join(folder, "package.json"))
    for (const entry of readdirSync(join(folder, "dist"), { recursive: true })) {
      if (entry.endsWith(".js")) include(destination + "/dist/" + entry.split(sep).join("/"), join(folder, "dist", entry))
    }
  }
  const fixture = "node_modules/@mako/sessions/test/cursor-sdk-cold.mjs"
  include(fixture, join(import.meta.dirname, "cursor-sdk-cold.mjs"))
  await createPackageFromStreams(archive, streams)
  const child = spawnSync(electron, ["--max-old-space-size=128", join(archive, fixture), ...process.argv.slice(2)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", HOME: home, USERPROFILE: home, MAKO_THREAD_SCRATCH_DIR: home },
    stdio: "inherit",
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0)
} finally {
  rmSync(home, { recursive: true, force: true })
}
