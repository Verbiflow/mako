import assert from "node:assert/strict"
import { mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { devHostBuild, devHostBuildLater } from "@mako/host/base/dev-host-build"
import { RuntimeInfoSchema } from "@mako/host/contracts/runtime"
import { testScratch } from "./lib/test-scratch.mjs"

const root = testScratch("mako-host-build-")
try {
  mkdirSync(join(root, "dist-electron"))
  mkdirSync(join(root, "packages/sessions/dist"), { recursive: true })
  const host = join(root, "dist-electron/main.js")
  const sessions = join(root, "packages/sessions/dist/index.js")
  writeFileSync(host, "same method names, original behavior")
  writeFileSync(sessions, "original parser")
  const original = devHostBuild(root)
  assert.equal(await devHostBuildLater(root), original, "a host hashing its build after it answers reads the same build")
  utimesSync(host, new Date(), new Date())
  writeFileSync(join(root, "dist-electron/main.js.map"), "new source map")
  assert.equal(devHostBuild(root), original, "no-op compilation does not force a restart")
  writeFileSync(host, "same method names, corrected behavior")
  const changed = devHostBuild(root)
  assert.notEqual(changed, original, "implementation changes require a new host even when its methods match")
  writeFileSync(sessions, "corrected parser")
  assert.notEqual(devHostBuild(root), changed, "compiled runtime package changes also invalidate the host")
  assert.equal(await devHostBuildLater(root), devHostBuild(root), "both hashes follow a changed package")
  rmSync(join(root, "dist-electron"), { recursive: true })
  const packagesOnly = devHostBuild(root)
  writeFileSync(sessions, "parser, again")
  assert.notEqual(devHostBuild(root), packagesOnly, "a host run from the packages alone, with no dist-electron, still has a build")
  assert.equal(await devHostBuildLater(root), devHostBuild(root), "both hashes agree with no dist-electron")
  const info = { protocol: 1, instanceId: "11111111-1111-4111-8111-111111111111", pid: 1, version: "0.0.1", methods: [] }
  assert.equal(RuntimeInfoSchema.parse(info).devBuild, undefined, "legacy hosts remain discoverable for upgrade")
  assert.equal(RuntimeInfoSchema.parse({ ...info, devBuild: original }).devBuild, original, "health parsing retains loaded build identity")
  console.log("PASS: changed executable/package code, unchanged rebuild, a build of the packages alone, and legacy/new health payloads")
} finally { rmSync(root, { recursive: true, force: true }) }
