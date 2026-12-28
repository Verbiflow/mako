import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { fstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { lstat } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import { after, test } from "node:test"
import { z } from "zod"

/*
 * Under Electron's Node (the host's runtime), `node:fs` opens an `.asar` archive that any read meets, and keeps that
 * handle for the life of the process, workers included. Every checkout's `node_modules/electron` holds one, so the
 * host's own measuring of a Done Thread's installs held that checkout "in use" by its own open-file check, for good
 * (71 GB on one Mac, 2026-12-26). The walks read the disk as it is (`base/physical-files.ts`); this holds them to it.
 *
 * Plain Node has no archive reading, so this file runs itself again under Electron's binary in Node mode.
 */
if (!process.versions.electron) {
  // The `electron` package's main is the path to its binary.
  const electron = z.string().parse(createRequire(import.meta.url)("electron"))
  const run = spawnSync(electron, ["--import", "tsx", fileURLToPath(import.meta.url)], { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
  if (run.error) throw run.error
  process.exit(run.status ?? 1)
}

const { disk } = await import("@mako/host/base/physical-files")
const { TreeWalks } = await import("@mako/host/workspaces/tree-walks")
const { openFilePaths } = await import("@mako/host/workspaces/open-files")
const { turnChanges } = await import("@mako/host/media/artifact-files")
const { Git } = await import("@mako/git")

/** An Electron archive with one file, as `node_modules/electron` and every packaged app hold. */
function archive(): Buffer {
  const json = Buffer.from(JSON.stringify({ files: { "index.js": { size: 1, offset: "0" } } }))
  const header = Buffer.alloc(8 + Math.ceil(json.length / 4) * 4)
  header.writeUInt32LE(header.length - 4, 0)
  header.writeUInt32LE(json.length, 4)
  json.copy(header, 8)
  const size = Buffer.alloc(8)
  size.writeUInt32LE(4, 0)
  size.writeUInt32LE(header.length, 4)
  return Buffer.concat([size, header, Buffer.from("x")])
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-asar-walks-")))
after(() => rmSync(root, { recursive: true, force: true }))

/** Writes an archive at `path` without opening it as one, and gives its inode. */
function writeArchive(path: string): number {
  disk.mkdirSync(join(path, ".."), { recursive: true })
  disk.writeFileSync(path, archive())
  return disk.lstatSync(path).ino
}

/** Where this process's open files can be listed (macOS, Linux); Windows has no `/dev/fd`. */
const countable = (() => { try { readdirSync("/dev/fd"); return true } catch { return false } })()

/** How many of this process's handles are open on the file with inode `ino`. */
function held(ino: number): number {
  let count = 0
  for (const fd of readdirSync("/dev/fd")) {
    try {
      if (fstatSync(Number(fd)).ino === ino) count++
    } catch {
      // The listing's own handle, closed by now.
    }
  }
  return count
}

// A checkout with Electron installed, and scratch holding an app bundle an agent packaged.
const checkout = join(root, "checkout")
const modules = join(checkout, "node_modules")
mkdirSync(join(checkout, "repo", "src"), { recursive: true })
writeFileSync(join(checkout, "repo", "src", "main.ts"), "export {}\n")
const installed = writeArchive(join(modules, "electron", "dist", "Electron.app", "Contents", "Resources", "default_app.asar"))
const packaged = writeArchive(join(root, "scratch", "Example.app", "Contents", "Resources", "app.asar"))
const archives = [installed, packaged]

test("node:fs here keeps an archive open once a read meets it, so this test can see one held", { skip: !countable && "no /dev/fd" }, async () => {
  const probe = writeArchive(join(root, "probe", "default_app.asar"))
  assert.equal(held(probe), 0)
  await lstat(join(root, "probe", "default_app.asar"))
  assert.equal(held(probe), 1, "Electron's node:fs opened the archive and kept it")
})

test("the retention passes' walks over a checkout and scratch holding archives leave none open", { skip: !countable && "no /dev/fd" }, async () => {
  const walks = new TreeWalks()
  try {
    const footprint = await walks.footprint({ scratch: root })
    assert.ok(footprint.bytes > 0)
    assert.ok(await walks.allocatedBytes([root]) > 0)
    const [facts] = await walks.folders([{ path: checkout, parts: [{ path: modules }] }], 20_000)
    assert.ok(facts && "newest" in facts.parts[0]!, "the installs' newest write was read")
    const walked = await walks.checkout({ path: checkout, members: [join(checkout, "repo")], marker: join(checkout, ".mako-project"), markerMaxBytes: 16 * 1024, cutoff: 0, limit: 50_000 })
    assert.equal(walked.stopped, undefined)
    const size = await walks.cacheSize(modules, 50_000, { tagged: false })
    assert.equal(size.stopped, undefined)
    assert.ok(size.bytes > 0, "the archive counts as the file it is")
    await walks.taggedFolders(join(root, "scratch"), 4, 1_000)
    for (const ino of archives) assert.equal(held(ino), 0, "no walk opened an archive")
  } finally {
    await walks.close()
  }
})

test("Maintenance's walk where there's no du (Windows) leaves no archive open", async () => {
  const worker = new Worker(new URL("../packages/host/src/usage/storage-measure-worker.ts", import.meta.url), { workerData: { root, deadline: Date.now() + 30_000 } })
  const measured = await new Promise<{ total: number }>((resolve, reject) => {
    worker.once("message", resolve)
    worker.once("error", reject)
  })
  await worker.terminate()
  assert.ok(measured.total > 0)
  if (countable) for (const ino of archives) assert.equal(held(ino), 0)
})

test("a turn's new files, read for its artifacts, are read without opening an archive among them", { skip: !countable && "no /dev/fd" }, async () => {
  // An agent packaged an app in its checkout, and in scratch: the archive is a file it made, never a folder.
  const repo = join(root, "artifacts")
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q"], { cwd: repo })
  const built = writeArchive(join(repo, "release", "app.asar"))
  const scratch = join(root, "artifact-scratch")
  const made = writeArchive(join(scratch, "build", "app.asar"))
  const changed = await turnChanges(new Git(), repo, Date.now() - 60_000, [scratch])
  assert.ok(changed.includes(join(repo, "release", "app.asar")), "the archive in the checkout is one of the turn's files")
  assert.ok(changed.includes(join(scratch, "build", "app.asar")), "and the one in scratch")
  for (const ino of [built, made]) assert.equal(held(ino), 0)
})

test("the open-file check counts the host's own handles like any other's", () => {
  const field = (...parts: string[]) => parts.map((part) => `${part}\0`).join("\n")
  const output = [
    field("p100", "fcwd", `n${checkout}`),
    field("p200", "f12", `n${join(modules, "electron", "dist", "Electron.app", "Contents", "Resources", "default_app.asar")}`, "f13", `n${join(root, "data", "journal.sqlite")}`),
    field("p300", "f9", `n${join(root, "scratch", "Example.app", "Contents", "Resources", "app.asar")}`),
  ].join("")
  // lsof can't tell an archive Electron's node:fs keeps open from one the host reads that moment (a transfer of
  // scratch, an artifact it uploads): leaving either out would let a pass remove a folder in use.
  assert.deepEqual(openFilePaths(output), [
    checkout,
    join(modules, "electron", "dist", "Electron.app", "Contents", "Resources", "default_app.asar"),
    join(root, "data", "journal.sqlite"),
    join(root, "scratch", "Example.app", "Contents", "Resources", "app.asar"),
  ])
  assert.throws(() => openFilePaths("garbage\0"), /incomplete/)
})
