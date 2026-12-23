import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { homedir } from "node:os"
import { dirname, join, relative, sep } from "node:path"
import { hostCommand } from "../base/host-command.js"

/**
 * Mako's computer-use driver on a Mac: each version installed once, never changed, under `root`, and the launcher
 * (`link`) new driver starts resolve. The host finds the driver on PATH or at `~/.local/bin/cua-driver`
 * (`cua-embedded.ts`), and macOS keeps its Accessibility and Screen Recording grants for the signing identity rather
 * than the path, so every version signed by the same certificate keeps them.
 */
export function macDriverPaths(home: string = homedir()) {
  return { root: join(home, "Library/Application Support/mako/control-drivers"), link: join(home, ".local/bin/cua-driver") }
}

export const DRIVER_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+\+mako\.[0-9]+$/
const APP = "CuaDriverLocal.app"
const BINARY = `${APP}/Contents/MacOS/cua-driver`
/** Upstream's own app, which a Mac may have selected before Mako managed the launcher. */
const UPSTREAM_SELECTIONS = new Set([
  "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
  "/Applications/CuaDriverLocal.app/Contents/MacOS/cua-driver",
])

/** What a build stamps about the driver it ships (`makoControlDriver` in its package.json). */
export interface DriverStamp {
  version: string
  binarySha256: string
}

/** A driver package's executable inside its app. */
export function driverBinary(app: string): string {
  return join(app, "Contents/MacOS/cua-driver")
}

/** The designated requirement every Mako driver build is signed to: the local driver's identifier and the signer's certificate. */
export function driverRequirement(identity: string): string {
  return `=identifier "com.trycua.driver.local" and certificate leaf = H"${identity}"`
}

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

/** The executable is the one the build vouched for, and the app is sealed by the expected certificate. */
export async function verifyMacDriver(app: string, { binarySha256, identity }: { binarySha256: string; identity: string }): Promise<void> {
  const actual = await fileSha256(driverBinary(app))
  if (actual !== binarySha256) throw new Error(`The driver at ${app} isn't the build that was vouched for (sha256 ${actual.slice(0, 12)}, expected ${binarySha256.slice(0, 12)}).`)
  await hostCommand("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--test-requirement", driverRequirement(identity), app], { timeout: 60_000, maxBuffer: 1024 * 1024 })
}

async function exists(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
}

/** The version a launcher target names, when it is one of `root`'s installed versions. */
function managedVersion(root: string, target: string): string | null {
  const parts = relative(root, target).split(sep)
  return parts.length === 5 && DRIVER_VERSION.test(parts[0]) && parts.slice(1).join("/") === BINARY ? parts[0] : null
}

/**
 * One installer at a time per `root`. A crashed one leaves its lock for someone to look at: it is never taken over,
 * since the process that held it may still be copying.
 */
async function withInstallLock<T>(root: string, version: string, work: (owner: string) => Promise<T>): Promise<T> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const lock = join(root, ".install-lock")
  const owner = randomUUID()
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new Error(`A driver installation owns ${lock}. An interrupted installation leaves this lock for inspection; it is not removed automatically.`, { cause: error })
    throw error
  }
  const token = join(lock, "owner.json")
  let tokenWritten = false
  try {
    await writeFile(token, JSON.stringify({ owner, pid: process.pid, version }), { flag: "wx", mode: 0o600 })
    tokenWritten = true
    return await work(owner)
  } finally {
    if (tokenWritten && JSON.parse(await readFile(token, "utf8")).owner === owner) await rm(lock, { recursive: true })
  }
}

/** Copy a verified package into its immutable version folder, unless that version is already there and verifies. */
async function place(root: string, version: string, source: string, verify: (app: string) => Promise<void>, owner: string): Promise<string> {
  const versionRoot = join(root, version)
  const app = join(versionRoot, APP)
  const stage = join(root, `.stage-${owner}.app`)
  try {
    if (source !== app) await verify(source)
    if (await exists(app)) await verify(app)
    else {
      await cp(source, stage, { recursive: true, errorOnExist: true, force: false })
      await verify(stage)
      await mkdir(versionRoot, { recursive: true, mode: 0o700 })
      await rename(stage, app)
    }
    return app
  } finally {
    await rm(stage, { force: true, recursive: true })
  }
}

export interface InstallOptions {
  source: string
  root: string
  link: string
  version: string
  binarySha256: string
  verify: (app: string) => Promise<void>
}

/**
 * Put a version in place without selecting it: what an update build does, so the app it makes can select it on its
 * first launch. The running driver and the launcher are untouched.
 */
export async function prepareControlDriver({ source, root, version, verify }: Omit<InstallOptions, "link" | "binarySha256">): Promise<string> {
  assert.match(version, DRIVER_VERSION)
  return withInstallLock(root, version, (owner) => place(root, version, source, verify, owner))
}

/**
 * Install a version and select it for new driver launches: only the launcher changes, atomically, so a running daemon
 * keeps the executable it started with. The receipt (`installation.json`) records what was selected before, for
 * rollback; selecting the same build again keeps the first receipt's rollback target.
 */
export async function installControlDriver({ source, root, link, version, binarySha256, verify }: InstallOptions) {
  assert.match(version, DRIVER_VERSION)
  await mkdir(dirname(link), { recursive: true })
  return withInstallLock(root, version, async (owner) => {
    const pending = `${link}.${owner}.tmp`
    const receipt = join(root, version, "installation.json")
    try {
      const entry = await exists(link)
      assert.ok(!entry || entry.isSymbolicLink(), "Refusing to replace an unmanaged cua-driver executable")
      const previous = entry ? await readlink(link) : null
      assert.ok(!previous || UPSTREAM_SELECTIONS.has(previous) || managedVersion(root, previous), "Refusing to replace an unrecognized driver selection")
      const app = await place(root, version, source, verify, owner)
      const binary = driverBinary(app)
      let rollback = previous
      if (previous === binary) {
        const prior = await readReceipt(receipt)
        if (prior?.binarySha256 === binarySha256) rollback = prior.previous
      }
      const record = { app, link, previous: rollback, version, binarySha256, activatedAt: new Date().toISOString() }
      // Written before the launcher moves and again after, so an interrupted install's receipt says it never selected.
      const save = (state: "prepared" | "selected") => writeFileAtomically(receipt, JSON.stringify({ ...record, state }, null, 2), { mode: 0o600 })
      await save("prepared")
      if (previous !== binary) {
        await symlink(binary, pending)
        await rename(pending, link)
      }
      assert.equal(await readlink(link), binary)
      await save("selected")
      return { ...record, state: "selected", receipt, binary }
    } finally {
      await rm(pending, { force: true })
    }
  })
}

/** What an install's receipt says this module needs: the build it selected and what was selected before it. */
const ReceiptSchema = z.lazy(() => z.object({ previous: z.string().nullable(), binarySha256: z.string() }))

async function readReceipt(path: string): Promise<z.infer<typeof ReceiptSchema> | null> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  return text === null ? null : ReceiptSchema.parse(JSON.parse(text))
}

/** Orders two driver versions (`0.28.2+mako.34`): by the upstream release, then Mako's release on top of it. */
export function compareDriverVersions(left: string, right: string): number {
  const parts = (version: string) => version.split(/[.+]/).filter((part) => /^[0-9]+$/.test(part)).map(Number)
  const a = parts(left)
  const b = parts(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** The driver executables running now, by their real paths (a daemon started through the launcher names the version it runs). */
export async function runningDriverExecutables(): Promise<Set<string>> {
  const listed = await hostCommand("/usr/sbin/lsof", ["-nP", "-a", "-c", "cua-driver", "-d", "txt", "-Fn"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
    .then(({ stdout }) => stdout)
    // lsof exits 1 when nothing matches.
    .catch((error: { stdout?: string }) => error.stdout ?? "")
  return new Set(listed.split("\n").filter((line) => line.startsWith("n/")).map((line) => line.slice(1)))
}

/**
 * Remove installed versions nothing needs: everything but the selected one, the receipt's rollback target, a version
 * newer than the selected one (an update built and waiting to install prepares its driver ahead of selecting it) and
 * any a running process executes. Nothing is removed unless the launcher selects one of `root`'s versions, or while
 * another installer holds the lock. Returns the versions removed.
 */
export async function pruneControlDrivers({ root, link, running }: { root: string; link: string; running: Set<string> }): Promise<string[]> {
  const target = await readlink(link).catch(() => null)
  const selected = target ? managedVersion(root, target) : null
  if (!selected) return []
  return withInstallLock(root, "prune", async () => {
    const keep = new Set([selected])
    const rollback = (await readReceipt(join(root, selected, "installation.json")))?.previous
    const rollbackVersion = rollback ? managedVersion(root, rollback) : null
    if (rollbackVersion) keep.add(rollbackVersion)
    const removed: string[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const version = entry.name
      if (!entry.isDirectory() || !DRIVER_VERSION.test(version) || keep.has(version)) continue
      if (compareDriverVersions(version, selected) > 0) continue
      const binary = driverBinary(join(root, version, APP))
      if (running.has(binary) || running.has(await realpath(binary).catch(() => binary))) continue
      await rm(join(root, version), { recursive: true, force: true })
      removed.push(version)
    }
    return removed
  })
}

export type DriverSelection =
  | { state: "current" | "selected"; version: string; previous?: string | null }
  | { state: "missing" | "refused"; version: string; reason: string }

/**
 * Select the driver this build ships (`stamp`, which its update build prepared under `root`), verified against the
 * stamp's executable hash and the build's own signing identity, as `scripts/install-control-driver.mjs` verifies a
 * package by hand. Already selected, nothing is read or verified again.
 */
export async function selectShippedDriver({ stamp, identity, root, link, verify = verifyMacDriver }: {
  stamp: DriverStamp
  identity: string
  root: string
  link: string
  /** Replaced only by tests, which have no signing certificate. */
  verify?: typeof verifyMacDriver
}): Promise<DriverSelection> {
  const { version, binarySha256 } = stamp
  if (!DRIVER_VERSION.test(version)) return { state: "refused", version, reason: "the stamped version isn't a Mako driver release" }
  const app = join(root, version, APP)
  if ((await readlink(link).catch(() => null)) === driverBinary(app)) return { state: "current", version }
  if (!(await exists(app))) return { state: "missing", version, reason: `${app} isn't there; the build that stamped it didn't prepare it here` }
  try {
    const installed = await installControlDriver({ source: app, root, link, version, binarySha256, verify: (candidate) => verify(candidate, { binarySha256, identity }) })
    return { state: "selected", version, previous: installed.previous }
  } catch (error) {
    return { state: "refused", version, reason: error instanceof Error ? error.message : String(error) }
  }
}
