import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { seedDependencies } from "@mako/host/application/upstream-copy"
import { uninstalledPackages } from "@mako/host/application/local-update-dependencies"

// LocalUpdates can run directly without the packaged Mac updater's guard.
const root = await mkdtemp(join(tmpdir(), "mako-seed-"))
const platform = Object.getOwnPropertyDescriptor(process, "platform")
try {
  const source = join(root, "source")
  const copy = join(root, "upstream.noindex")
  const lock = JSON.stringify({ packages: { "node_modules/dep": { version: "1.0.0" } } })
  await mkdir(join(source, "node_modules"), { recursive: true })
  await writeFile(join(source, "node_modules", ".package-lock.json"), lock)
  await mkdir(copy)
  await writeFile(join(copy, "package-lock.json"), lock)
  for (const value of new Set([process.platform, "linux", "win32"])) {
    if (value === "darwin") continue
    Object.defineProperty(process, "platform", { ...platform, value })
    assert.equal(await seedDependencies(source, copy), false)
    assert.deepEqual(await readdir(copy), ["package-lock.json"])
    assert.deepEqual(await uninstalledPackages(copy), ["dep"])
  }
  Object.defineProperty(process, "platform", platform)
  if (process.platform === "darwin") {
    assert.equal(await seedDependencies(source, copy), true)
    assert.deepEqual(await uninstalledPackages(copy), [])
    assert.equal(await seedDependencies(source, copy), false)
  }
} finally {
  Object.defineProperty(process, "platform", platform)
  await rm(root, { recursive: true, force: true })
}
