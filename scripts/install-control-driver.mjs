// Install the pinned driver package from this checkout by hand and select it for new driver launches:
//
//   npm run control:driver:install
//
// A locally signed Mac's own updates do this by themselves (`scripts/lib/mac-control-driver.mjs` prepares the
// version, the updated app selects it on first launch). Existing daemons keep their running executable; no active
// task is killed.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { installControlDriver, macDriverPaths, pruneControlDrivers, runningDriverExecutables, verifyMacDriver } from "@mako/host/control/mac-driver-install"
import { pinnedDriver } from "./lib/mac-control-driver.mjs"

assert.equal(process.platform, "darwin")
const pinned = await pinnedDriver(process.cwd())
const { manifest } = pinned
const source = resolve("release/control-driver", manifest.version)
const provenance = JSON.parse(await readFile(join(source, "provenance.json"), "utf8"))
assert.equal(provenance.version, manifest.version)
assert.equal(provenance.base, manifest.base)
assert.match(provenance.identity, /^[A-F0-9]{40}$/)
assert.equal(pinned.patchSha256, provenance.patchSha256)
const verify = (app) => verifyMacDriver(app, { binarySha256: provenance.binarySha256, identity: provenance.identity })
const { root, link } = macDriverPaths()
const installed = await installControlDriver({
  source: join(source, "CuaDriverLocal.app"),
  root,
  link,
  version: manifest.version,
  binarySha256: provenance.binarySha256,
  verify,
})
const removed = await pruneControlDrivers({ root, link, running: await runningDriverExecutables() })
console.log(
  `Installed ${manifest.version}; new driver launches select ${installed.binary}. Existing daemons were not restarted. Rollback selection is recorded in ${installed.receipt}.${removed.length ? ` Removed ${removed.join(", ")}.` : ""}`
)
