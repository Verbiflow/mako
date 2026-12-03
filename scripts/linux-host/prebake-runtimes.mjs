import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * The builds a cloud machine's image keeps beside each harness's tested one (`vendor/harness-builds/prebaked.json`),
 * installed by the host's own kits (`runtime-kit.ts` in each harness's folder) into the folder a machine's
 * `RuntimePins` reads first (`prebakedRuntimes`), so a Thread from a device on one of them moves without an install.
 *
 *   node prebake-runtimes.mjs <prebaked.json> [<host's dist folder>]
 */
const [list, dist = "/opt/mako/packages/host/dist"] = process.argv.slice(2)
assert.ok(list, "Pass the list of builds to prebake")
const { builds } = JSON.parse(await readFile(list, "utf8"))
const { RuntimePins, prebakedRuntimes } = await import(pathToFileURL(join(dist, "harnesses", "runtime-pins.js")).href)
const [folder] = prebakedRuntimes()
const kits = new Map()
for (const { harness } of builds) {
  if (kits.has(harness)) continue
  const module = await import(pathToFileURL(join(dist, "harnesses", harness, "runtime-kit.js")).href)
  // The one thing the module exports that installs and applies a build: its kit.
  const kit = Object.values(module).find((value) => value?.install instanceof Function && value?.apply instanceof Function)
  assert.ok(kit, `${harness} has no runtime kit`)
  kits.set(harness, kit)
}
const pins = new RuntimePins({ folder, versions: () => undefined, kit: (harness) => kits.get(harness) })
for (const { harness, version } of builds) {
  const began = performance.now()
  const installed = await pins.install(harness, version)
  console.log(`${harness} ${version} at ${installed.executable}, in ${Math.round(performance.now() - began)} ms`)
}
