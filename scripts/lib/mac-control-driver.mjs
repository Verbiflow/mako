import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { availableParallelism } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileSha256, macDriverPaths, prepareControlDriver, verifyMacDriver } from "@mako/host/control/mac-driver-install"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { ownedScratch } from "./owned-scratch.mjs"

const run = promisify(execFile)
const UPSTREAM = "https://github.com/trycua/cua.git"
/**
 * Compiling the driver from a clean target took 13.5 minutes at two jobs here and passed 30 at two jobs on a busier
 * Mac (25 at six); past this it is stuck.
 */
const BUILD_MS = 60 * 60_000
/** Half the cores: the build runs at the update's niceness, so the person's own work still comes first. */
const BUILD_JOBS = String(Math.max(2, Math.floor(availableParallelism() / 2)))

const readJson = (path) =>
  readFile(path, "utf8").then(JSON.parse, (error) => {
    if (error.code === "ENOENT") return null
    throw error
  })

/** What `vendor/cua-driver` pins: the version, the upstream commit, and the reviewed patch's hash. */
export async function pinnedDriver(project) {
  const manifest = JSON.parse(await readFile(join(project, "vendor/cua-driver/release.json"), "utf8"))
  const patch = await readFile(join(project, "vendor/cua-driver", manifest.patch))
  return { manifest, patchSha256: createHash("sha256").update(patch).digest("hex") }
}

/** A package's provenance is the pinned release, built from its reviewed patch and signed by `identity`. */
function matches(provenance, { manifest, patchSha256 }, identity) {
  return (
    provenance?.version === manifest.version &&
    provenance.base === manifest.base &&
    provenance.patchSha256 === patchSha256 &&
    provenance.identity?.toUpperCase() === identity.toUpperCase() &&
    /^[a-f0-9]{64}$/.test(provenance.binarySha256 ?? "")
  )
}

/**
 * The installed version's vouched-for hash: its provenance from an update build, else the receipt of an install by
 * hand (`install-control-driver.mjs` checked the package's provenance before writing it).
 */
async function installedHash(versionRoot, pinned, identity) {
  const provenance = await readJson(join(versionRoot, "provenance.json"))
  if (provenance) return matches(provenance, pinned, identity) ? provenance.binarySha256 : null
  const receipt = await readJson(join(versionRoot, "installation.json"))
  return receipt?.version === pinned.manifest.version ? receipt.binarySha256 ?? null : null
}

/** Upstream's source at the pinned commit with Mako's reviewed patch, as CI reconstructs it for Windows and Linux. */
async function reconstructSource(directory, project, { manifest }) {
  const git = (...args) => run("git", ["-C", directory, ...args], { timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 })
  await run("git", ["init", "-q", directory])
  await git("fetch", "-q", "--depth=1", UPSTREAM, manifest.base)
  await git("checkout", "-q", "--detach", "FETCH_HEAD")
  await git("apply", join(project, "vendor/cua-driver", manifest.patch))
  // package-control-driver.mjs compares the tree with the patch, new files included.
  await git("add", "-N", "libs/cua-driver/rust", "libs/cua-driver/wayland-helper")
}

/**
 * Build and sign the pinned driver from source in a scratch folder: upstream at the pinned commit with the reviewed
 * patch, through `package-control-driver.mjs`. The caller disposes of the folder once it has taken the package.
 */
async function buildFromSource({ project, pinned, identity, log }) {
  await run("cargo", ["--version"], { timeout: 30_000 }).catch(() => {
    throw new Error("Rust's cargo isn't available to build the computer-use driver (https://rustup.rs)")
  })
  const scratch = ownedScratch("mako-control-driver-")
  try {
    const started = Date.now()
    const source = join(scratch.path, "cua")
    const output = join(scratch.path, "package")
    log(`[control-driver] building ${pinned.manifest.version} from ${UPSTREAM} at ${pinned.manifest.base.slice(0, 12)}`)
    await reconstructSource(source, project, pinned)
    await run(process.execPath, [join(project, "scripts/package-control-driver.mjs"), source, `--output=${output}`], {
      cwd: project,
      timeout: BUILD_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, MAKO_LOCAL_SIGNING_IDENTITY: identity, CARGO_TARGET_DIR: join(scratch.path, "target"), CARGO_BUILD_JOBS: BUILD_JOBS },
    })
    const provenance = await readJson(join(output, "provenance.json"))
    if ((await fileSha256(join(output, "CuaDriverLocal.app/Contents/MacOS/cua-driver"))) !== provenance?.binarySha256)
      throw new Error("The driver build's executable doesn't match its provenance")
    log(`[control-driver] built and signed ${pinned.manifest.version} in ${Math.round((Date.now() - started) / 1000)} s`)
    return { root: output, provenance, dispose: () => scratch.dispose() }
  } catch (error) {
    await scratch.dispose()
    throw error
  }
}

/**
 * Make sure the driver `vendor/cua-driver/release.json` pins is in place on this Mac for the app being packaged to
 * select on its first launch, and return what to stamp into it. In order:
 *
 * 1. Already installed under the drivers folder and verified (hash and signer): nothing is built or signed.
 * 2. The checkout's own signed package (`release/control-driver/<version>/`, from `package-control-driver.mjs`).
 * 3. Built from source and signed with `identity` (`buildFromSource`), in a scratch folder removed afterwards.
 *
 * The version goes in place without being selected (`prepareControlDriver`): the running app's driver doesn't change.
 * With `allowBuild` false only the first two are tried. `verify` and `build` are replaced only by tests.
 */
export async function prepareShippedDriver({ project, identity, root = macDriverPaths().root, log = console.log, allowBuild = true, verify = verifyMacDriver, build = buildFromSource }) {
  const pinned = await pinnedDriver(project)
  const { version } = pinned.manifest
  const versionRoot = join(root, version)
  const installed = await installedHash(versionRoot, pinned, identity)
  if (installed) {
    try {
      await verify(join(versionRoot, "CuaDriverLocal.app"), { binarySha256: installed, identity })
      log(`[control-driver] ${version} is already in place; nothing to build`)
      return { version, binarySha256: installed }
    } catch (error) {
      log(`[control-driver] the installed ${version} didn't verify (${error.message}); preparing it again`)
    }
  }
  const prepare = async (packageRoot, provenance) => {
    if (!matches(provenance, pinned, identity)) throw new Error(`The driver package at ${packageRoot} isn't the pinned release signed by this Mac's identity`)
    const { binarySha256 } = provenance
    await prepareControlDriver({ source: join(packageRoot, "CuaDriverLocal.app"), root, version, verify: (candidate) => verify(candidate, { binarySha256, identity }) })
    // Written beside the immutable version, so the next build finds what vouches for it.
    await writeFileAtomically(join(versionRoot, "provenance.json"), JSON.stringify(provenance, null, 2), { mode: 0o600 })
    return { version, binarySha256 }
  }
  const checkoutPackage = join(project, "release/control-driver", version)
  const provenance = await readJson(join(checkoutPackage, "provenance.json"))
  if (matches(provenance, pinned, identity)) {
    log(`[control-driver] ${version} from the checkout's signed package`)
    return prepare(checkoutPackage, provenance)
  }
  if (!allowBuild) throw new Error(`${version} isn't in place and this build doesn't build it`)
  const built = await build({ project, pinned, identity, log })
  try {
    return await prepare(built.root, built.provenance)
  } finally {
    await built.dispose()
  }
}
