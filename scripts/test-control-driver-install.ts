// The Mac driver's install, the update build's prepare, the updated app's first-launch selection and pruning, in a
// temporary folder with stand-in packages: no signing certificate, no daemon, nothing of the person's touched.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  compareDriverVersions,
  driverBinary,
  installControlDriver,
  prepareControlDriver,
  pruneControlDrivers,
  selectShippedDriver,
} from "@mako/host/control/mac-driver-install"
import { pinnedDriver, prepareShippedDriver } from "./lib/mac-control-driver.mjs"

const directory = await mkdtemp(join(tmpdir(), "mako-driver-install-"))
const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const identity = "A".repeat(40)

async function makePackage(name: string, contents: string): Promise<string> {
  const app = join(directory, name, "CuaDriverLocal.app")
  await mkdir(join(app, "Contents/MacOS"), { recursive: true })
  await writeFile(driverBinary(app), contents)
  return app
}
/** Stands in for the hash and signature check: the executable's contents must hash to what was vouched for. */
const verifyStandIn = async (app: string, { binarySha256 }: { binarySha256: string }) =>
  assert.equal(sha(await readFile(driverBinary(app), "utf8")), binarySha256, "stand-in verification")

try {
  // --- Installing by hand: versioned upgrades, repeat receipts, a bad candidate, one installer at a time.
  {
    const source = await makePackage("candidate", "candidate")
    const options = {
      source,
      root: join(directory, "versions"),
      link: join(directory, "bin/cua-driver"),
      version: "0.28.2+mako.7",
      binarySha256: sha("candidate"),
      verify: (app: string) => verifyStandIn(app, { binarySha256: sha("candidate") }),
    }
    await mkdir(join(directory, "bin"))
    await symlink("/Applications/CuaDriverLocal.app/Contents/MacOS/cua-driver", options.link)
    const first = await installControlDriver(options)
    assert.equal(await readlink(options.link), first.binary)
    assert.equal(first.previous, "/Applications/CuaDriverLocal.app/Contents/MacOS/cua-driver")
    const second = await installControlDriver(options)
    assert.equal(second.previous, first.previous, "repeat retains original rollback selection")
    assert.equal(second.state, "selected")
    assert.equal(JSON.parse(await readFile(first.receipt, "utf8")).previous, first.previous)
    await writeFile(driverBinary(source), "corrupted")
    await assert.rejects(installControlDriver({ ...options, version: "0.28.2+mako.8" }))
    assert.equal(await readlink(options.link), first.binary, "invalid candidate never changes selection")
    await writeFile(driverBinary(source), "candidate")
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const held = new Promise<void>((resolve) => (entered = resolve))
    const pending = installControlDriver({
      ...options,
      version: "0.28.2+mako.8",
      verify: async (app) => {
        entered()
        await gate
        await options.verify(app)
      },
    })
    await held
    await assert.rejects(installControlDriver(options), /installation owns/)
    release()
    const third = await pending
    assert.equal(third.previous, first.binary)
    assert.equal(await readFile(first.binary, "utf8"), "candidate", "older executable remains available to active tasks")
    const unmanaged = join(directory, "unmanaged")
    await writeFile(unmanaged, "unmanaged executable")
    await assert.rejects(installControlDriver({ ...options, link: unmanaged }), /unmanaged/)
    assert.equal(await readFile(unmanaged, "utf8"), "unmanaged executable")
  }

  // --- An update build prepares the pinned version without selecting it; the updated app selects it on first launch.
  {
    const root = join(directory, "mac/control-drivers")
    const link = join(directory, "mac/bin/cua-driver")
    // Selected before the update: a version older than any pin.
    const running = await makePackage("running", "driver before")
    await installControlDriver({ source: running, root, link, version: "0.0.1+mako.1", binarySha256: sha("driver before"), verify: (app) => verifyStandIn(app, { binarySha256: sha("driver before") }) })
    const before = await readlink(link)

    // The repository's own pin: what the build stamps and the app selects.
    const project = process.cwd()
    const { manifest, patchSha256 } = await pinnedDriver(project)
    const version = manifest.version
    let builds = 0
    const build = async () => {
      builds += 1
      const app = await makePackage(`built-${builds}`, `driver ${version}`)
      return {
        root: join(app, ".."),
        provenance: { ...manifest, identity, patchSha256, binarySha256: sha(`driver ${version}`) },
        dispose: async () => undefined,
      }
    }
    const log = () => undefined
    await assert.rejects(
      prepareShippedDriver({ project, identity, root, log, allowBuild: false, verify: verifyStandIn, build }),
      /isn't in place and this build doesn't build it/,
      "packaging after the updater's own driver step never builds under packaging's limit"
    )
    assert.equal(builds, 0)
    const stamp = await prepareShippedDriver({ project, identity, root, log, verify: verifyStandIn, build })
    assert.deepEqual(stamp, { version, binarySha256: sha(`driver ${version}`) })
    assert.equal(builds, 1, "a version not yet in place is built once")
    assert.equal(await readlink(link), before, "preparing never changes the selected driver")

    const again = await prepareShippedDriver({ project, identity, root, log, verify: verifyStandIn, build })
    assert.deepEqual(again, stamp)
    assert.equal(builds, 1, "the pinned version unchanged, nothing is rebuilt or signed again")

    // A different signer's version isn't taken as this Mac's: it is built again for this identity.
    await assert.rejects(
      prepareShippedDriver({ project, identity: "B".repeat(40), root, log, verify: verifyStandIn, build }),
      /isn't the pinned release signed by this Mac's identity/
    )

    const tampered = await selectShippedDriver({ stamp: { version, binarySha256: sha("tampered") }, identity, root, link, verify: verifyStandIn })
    assert.equal(tampered.state, "refused")
    assert.match("reason" in tampered ? tampered.reason : "", /stand-in verification/)
    assert.equal(await readlink(link), before, "a build that doesn't verify is never selected")
    const first = await selectShippedDriver({ stamp, identity, root, link, verify: verifyStandIn })
    assert.deepEqual(first, { state: "selected", version, previous: before })
    assert.equal(await readlink(link), driverBinary(join(root, version, "CuaDriverLocal.app")))
    assert.equal(JSON.parse(await readFile(join(root, version, "installation.json"), "utf8")).previous, before, "rollback recorded")
    assert.equal(await readFile(before, "utf8"), "driver before", "a daemon started from the old version keeps its executable")
    assert.deepEqual(await selectShippedDriver({ stamp, identity, root, link, verify: verifyStandIn }), { state: "current", version })
    assert.equal((await selectShippedDriver({ stamp: { version: "../../elsewhere", binarySha256: sha("x") }, identity, root, link, verify: verifyStandIn })).state, "refused")
    const missing = await selectShippedDriver({ stamp: { version: "0.28.2+mako.99", binarySha256: sha("x") }, identity, root, link, verify: verifyStandIn })
    assert.equal(missing.state, "missing")
    await rm(join(root, version), { recursive: true })
  }

  // --- Pruning keeps the selected version, its rollback target, a newer prepared one and any that runs.
  {
    const root = join(directory, "prune/control-drivers")
    const link = join(directory, "prune/bin/cua-driver")
    const install = async (number: number, select: boolean) => {
      const version = `0.28.2+mako.${number}`
      const source = await makePackage(`prune-${number}`, version)
      const options = { source, root, version, verify: (app: string) => verifyStandIn(app, { binarySha256: sha(version) }) }
      if (select) await installControlDriver({ ...options, link, binarySha256: sha(version) })
      else await prepareControlDriver(options)
    }
    assert.deepEqual(await pruneControlDrivers({ root, link, running: new Set() }), [], "no selection: nothing to prune")
    for (const number of [7, 11, 12]) await install(number, false)
    for (const number of [24, 34]) await install(number, true)
    await install(35, false)
    const runningBinary = driverBinary(join(root, "0.28.2+mako.11", "CuaDriverLocal.app"))
    const removed = await pruneControlDrivers({ root, link, running: new Set([runningBinary]) })
    assert.deepEqual(removed.sort(compareDriverVersions), ["0.28.2+mako.7", "0.28.2+mako.12"])
    assert.deepEqual(
      (await readdir(root)).filter((name) => !name.startsWith(".")).sort(compareDriverVersions),
      ["0.28.2+mako.11", "0.28.2+mako.24", "0.28.2+mako.34", "0.28.2+mako.35"],
      "kept: the running one, the rollback target, the selected one and the newer prepared one"
    )
    assert.equal(await readlink(link), driverBinary(join(root, "0.28.2+mako.34", "CuaDriverLocal.app")), "pruning never changes the selection")
    await mkdir(join(root, ".install-lock"))
    await assert.rejects(pruneControlDrivers({ root, link, running: new Set() }), /installation owns/, "never prunes while another installer works")
    await rm(join(root, ".install-lock"), { recursive: true })
    const unmanagedLink = join(directory, "prune/bin/other")
    await symlink("/usr/local/bin/someone-elses-driver", unmanagedLink)
    assert.deepEqual(await pruneControlDrivers({ root, link: unmanagedLink, running: new Set() }), [], "a selection Mako didn't make prunes nothing")
  }
  assert.ok(compareDriverVersions("0.28.2+mako.9", "0.28.2+mako.10") < 0)
  assert.ok(compareDriverVersions("0.29.0+mako.1", "0.28.2+mako.40") > 0)
  console.log("Driver install: upgrades, receipts, refusals, one installer at a time, prepare without selecting, first-launch selection with rollback, no rebuild of an unchanged pin, and pruning passed")
} finally {
  await rm(directory, { recursive: true, force: true })
}
