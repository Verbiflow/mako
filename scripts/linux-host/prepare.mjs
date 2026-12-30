import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"

/**
 * The build context of runtime/host/Dockerfile, from a built checkout:
 *
 *   app/    the root manifest and lockfile, the postinstall it runs, what prunes the install, and each
 *           workspace package as npm would publish it (its `files`), so the
 *           image installs the host from the same lockfile the Mac app ships
 *   proof/  the kit in scripts/linux-host that installs the harnesses and proves the host,
 *           and in proof/measure, scripts/measure-host.mjs with the fixtures it runs
 *   video/  the video helper's source (native/video-linux), which the image compiles against Debian's libraries
 *   driver/ the computer-use driver's pin and patch (vendor/cua-driver), which the image builds from Cua's source,
 *           and the script that writes its crates' notices
 *   device/ the device container's seccomp and AppArmor profiles (runtime/host), which its image carries
 *
 * The harnesses aren't in it: the image's host downloads the release's pinned builds (packages/host/harness-builds.json)
 * as Settings installs them (proof/install-harnesses.mjs).
 *
 * No source, test, environment file or .git enters it. `manifest.json`
 * records every file with its hash and the commit it was built from, and
 * app/package.json carries the build's stamp (`makoBuild`).
 *
 *   node scripts/linux-host/prepare.mjs --output <new directory>
 */
const { values } = parseArgs({ options: { output: { type: "string" } } })
assert.ok(values.output, "Use --output=<new directory>")
const output = resolve(values.output)
await mkdir(output)
const run = promisify(execFile)
const files = []

async function copy(source, destination) {
  const info = await lstat(source)
  assert.ok(info.isFile(), `Only files enter the image's context: ${source}`)
  const data = await readFile(source)
  await mkdir(dirname(join(output, destination)), { recursive: true })
  await writeFile(join(output, destination), data, { mode: info.mode & 0o777 })
  files.push({ path: destination, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") })
}

for (const file of ["package.json", "package-lock.json", "LICENSE", "scripts/patch-cursor-sdk.mjs", "scripts/lib/anchored-patch.mjs", "scripts/patch-sdk-schemas.mjs", "scripts/linux-host/prune-install.mjs", "scripts/linux-host/keep-harnesses.mjs"]) await copy(file, join("app", file))
const folders = new Map()
for (const entry of await readdir("packages", { withFileTypes: true }))
  if (entry.isDirectory()) folders.set(JSON.parse(await readFile(join("packages", entry.name, "package.json"), "utf8")).name, join("packages", entry.name))
const packed = JSON.parse((await run("npm", ["pack", "--dry-run", "--json", "--workspaces", "--ignore-scripts"], { maxBuffer: 64 * 1024 * 1024 })).stdout)
assert.deepEqual(packed.map(({ name }) => name).sort(), [...folders.keys()].sort(), "every workspace is packed")
/** Workspaces the host never runs: the web client is a browser's, carried as its package files alone so the workspace resolves. */
const browserOnly = new Set(["@mako/web-client"])
/** A workspace whose manifest names nothing in dist/ (the launch guard, @mako/seal) is its source as it is: nothing to build. */
async function sourceOnly(name) {
  const manifest = JSON.parse(await readFile(join(folders.get(name), "package.json"), "utf8"))
  return !JSON.stringify([manifest.exports, manifest.main, manifest.bin]).includes("dist/")
}
for (const { name, files: published } of packed) {
  if (!browserOnly.has(name) && !(await sourceOnly(name))) assert.ok(published.some((file) => file.path.startsWith("dist/")), `${name} isn't built: run npm run build:control-runtime first`)
  for (const file of published) await copy(join(folders.get(name), file.path), join("app", folders.get(name), file.path))
}
for (const file of ["host-process.mjs", "install-harnesses.mjs", "prove.mjs"]) await copy(join("scripts/linux-host", file), join("proof", file))
for (const file of ["measure-host.mjs", "lib/scratch-git.mjs", "fixtures/acp-stream-agent.mjs", "fixtures/host-measure-preload.cjs"])
  await copy(join("scripts", file), join("proof/measure/scripts", file))
await copy("native/video-linux/mako-video.c", "video/mako-video.c")
// The recording compositor and resize both video helpers build in (native/video-composite).
for (const name of ["composite.c", "composite.h", "scale.c", "scale.h"]) await copy(join("native/video-composite", name), join("video", name))
// The computer-use driver's pinned source and Mako's reviewed patch, which the image builds, and what writes its
// crates' notices, laid out as in the checkout so the script finds the licence texts beside it.
for (const file of ["vendor/cua-driver/release.json", "vendor/cua-driver/release.patch", "scripts/driver-third-party-notices.mjs"]) await copy(file, join("driver", file))
for (const name of (await readdir("vendor/spdx-licenses")).sort()) await copy(join("vendor/spdx-licenses", name), join("driver/vendor/spdx-licenses", name))
for (const file of ["device-seccomp.json", "device.apparmor"]) await copy(join("runtime/host", file), join("device", file))

const commit = (await run("git", ["rev-parse", "HEAD"])).stdout.trim()
const dirty = (await run("git", ["status", "--porcelain", "--untracked-files=no"])).stdout.trim() !== ""
// The build's stamp, as a packaged Mac app's (`makoBuild`): what a Linux machine's updater compares, and the version
// it reads (packages/host/src/base/linux-host-layout.ts). Its id is every other file's hash; builtAt is now, or
// MAKO_BUILT_AT's (a release that names its own).
const stamped = join("app", "package.json")
const id = createHash("sha256").update(JSON.stringify(files.filter((file) => file.path !== stamped).sort((a, b) => a.path.localeCompare(b.path)))).digest("hex").slice(0, 16)
const manifestOfApp = JSON.parse(await readFile(join(output, stamped), "utf8"))
manifestOfApp.makoBuild = { id, builtAt: process.env.MAKO_BUILT_AT ?? new Date().toISOString(), revision: commit, dirty }
const stampedText = `${JSON.stringify(manifestOfApp, null, 2)}\n`
await writeFile(join(output, stamped), stampedText)
Object.assign(files.find((file) => file.path === stamped), { bytes: Buffer.byteLength(stampedText), sha256: createHash("sha256").update(stampedText).digest("hex") })
await writeFile(join(output, "manifest.json"), `${JSON.stringify({ commit, dirty, files }, null, 2)}\n`)
console.log(JSON.stringify({ output, commit, dirty, build: manifestOfApp.makoBuild, files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) }))
