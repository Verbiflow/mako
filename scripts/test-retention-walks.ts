import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import * as fs from "node:fs"
import { lstat, mkdir, mkdtemp, readdir, realpath, utimes, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { AppKeySchema, type AppKey } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AppDataRetention } from "@mako/host/workspaces/app-data-retention"
import { OpenFileIndex } from "@mako/host/workspaces/open-file-index"
import { TreeWalks, type FolderAsk, type FolderFacts } from "@mako/host/workspaces/tree-walks"
import { removeScratch } from "./lib/remove-scratch.mjs"

/**
 * The hourly retention passes keep the host's main thread free: whether a folder is open is a lookup in one sorted
 * snapshot, running apps are read once per look, a folder's newest write is read again only when it changed, and every
 * walk of a tree runs on the walk worker.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-retention-walks-")))
after(() => removeScratch(root))
const DAY = 86_400_000
const old = new Date(Date.now() - 10 * DAY)

test("an open-file index answers for a folder and what's beneath it, never a sibling sharing its name's start", () => {
  const index = new OpenFileIndex(["/data/b-c/file", "/data/b.txt", "/data/z", "/data/a/deep/file", "/data/exact"])
  assert.equal(index.holds("/data/a"), true, "something beneath it is open")
  assert.equal(index.holds("/data/a/deep"), true)
  assert.equal(index.holds("/data/exact"), true, "the path itself is open")
  assert.equal(index.holds("/data/b"), false, "b-c and b.txt sort between b and b/, and aren't in it")
  assert.equal(index.holds("/data/y"), false)
  assert.equal(new OpenFileIndex([]).holds("/data"), false)
})

test("tree walks run on the worker: the main thread stats and lists nothing", async () => {
  const tree = join(root, "tree")
  await mkdir(join(tree, "a", "b"), { recursive: true })
  await mkdir(join(tree, "node_modules", "pkg"), { recursive: true })
  await mkdir(join(tree, "repo"), { recursive: true })
  await writeFile(join(tree, "a", "b", "file"), "x".repeat(10_000))
  await writeFile(join(tree, "repo", "tracked"), "x")
  await writeFile(join(tree, "stray"), "x")
  await utimes(join(tree, "a", "b", "file"), old, old)
  const newestHere = Math.max(...await Promise.all([tree, join(tree, "a"), join(tree, "a", "b"), join(tree, "a", "b", "file"), join(tree, "node_modules"), join(tree, "node_modules", "pkg"), join(tree, "repo"), join(tree, "repo", "tracked"), join(tree, "stray")].map(async (path) => (await lstat(path)).mtimeMs)))
  const modules = await lstat(join(tree, "node_modules"))

  const calls = { main: 0 }
  const originals = { lstat: fs.promises.lstat, readdir: fs.promises.readdir, stat: fs.promises.stat, realpath: fs.promises.realpath }
  Reflect.set(fs.promises, "lstat", (...args: Parameters<typeof originals.lstat>) => { calls.main++; return originals.lstat(...args) })
  Reflect.set(fs.promises, "readdir", (...args: Parameters<typeof originals.readdir>) => { calls.main++; return originals.readdir(...args) })
  Reflect.set(fs.promises, "stat", (...args: Parameters<typeof originals.stat>) => { calls.main++; return originals.stat(...args) })
  Reflect.set(fs.promises, "realpath", (...args: Parameters<typeof originals.realpath>) => { calls.main++; return originals.realpath(...args) })
  syncBuiltinESMExports()
  const walks = new TreeWalks()
  try {
    await readdir(tree)
    assert.equal(calls.main, 1, "the main thread's own reads are counted")
    calls.main = 0
    const [facts] = await walks.folders([{ path: tree, parts: [{ path: tree }, { path: join(tree, "missing") }] }], 20_000)
    assert.deepEqual([facts?.real, facts?.keep], [tree, false], "where the folder really is, and no .keep")
    const [part, missing] = facts?.parts ?? []
    assert.deepEqual(part && "newest" in part && [part.newest, part.walked], [newestHere, true], "the newest write in the tree")
    assert.match(missing && "error" in missing ? missing.error : "", /ENOENT/, "an unreadable part says why")
    const entry = part && "entry" in part ? part.entry : ""
    const [again] = await walks.folders([{ path: tree, parts: [{ path: tree, saved: { entry, newest: 1 } }] }], 20_000)
    assert.deepEqual(again?.parts[0], { entry, newest: 1, walked: false }, "an unchanged entry keeps the newest write saved for it")
    assert.ok(await walks.allocatedBytes([tree]) >= 10_000, "its allocated bytes")
    const walked = await walks.checkout({ path: tree, members: [join(tree, "repo")], marker: join(tree, ".mako-project"), markerMaxBytes: 16 * 1024, cutoff: Date.now() - DAY, limit: 50_000 })
    assert.deepEqual(walked.packages, [{ path: join(tree, "node_modules"), device: modules.dev, inode: modules.ino }], "the install it found")
    assert.equal(walked.outside, true, "a stray file lies outside the repositories")
    assert.equal(walked.recent, true, "a file written today")
    assert.equal(walked.stopped, undefined)
    const capped = await walks.checkout({ path: tree, members: [join(tree, "repo")], marker: join(tree, ".mako-project"), markerMaxBytes: 16 * 1024, cutoff: Date.now() - DAY, limit: 2 })
    assert.equal(capped.stopped, "The checkout is too large to inspect in one pass; it was kept.", "a walk past its limit says why it stopped")
    assert.equal(calls.main, 0, "every stat and listing of those walks ran on the worker")
  } finally {
    Object.assign(fs.promises, originals)
    syncBuiltinESMExports()
    await walks.close()
  }
})

class CountedWalks extends TreeWalks {
  asked = 0
  newest = 0
  override async folders(folders: FolderAsk[], limit: number): Promise<FolderFacts[]> {
    this.asked++
    const facts = await super.folders(folders, limit)
    this.newest += facts.flatMap((folder) => folder.parts).filter((part) => "walked" in part && part.walked).length
    return facts
  }
}

test("app data: one look per pass, and a folder's newest write read again only when it changed or is removed", async () => {
  const data = join(root, "thread-data")
  const folder = AppKeySchema.parse("folder-0123456789abcdef")
  const archived = ThreadIdSchema.parse(randomUUID()), running = ThreadIdSchema.parse(randomUUID())
  const parts = ["one", "two", "three"].map((name) => join(data, folder, name))
  for (const path of [...parts, join(data, archived, "bench"), join(data, running, "bench")]) {
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "payload"), "x")
    await utimes(join(path, "payload"), old, old)
    await utimes(path, old, old)
  }
  const looks = { open: 0, running: 0 }
  const walks = new CountedWalks()
  const retention = new AppDataRetention({
    root: data, title: () => undefined, known: () => true, owner: () => ({ quietAt: Date.now() - 10 * DAY, finishedAt: Date.now() - 10 * DAY }),
    archived: (id) => id === archived, fin: () => false, ancestorsClosed: () => true, whose: () => "a project",
    runningApps: async (): Promise<AppKey[]> => { looks.running++; return [AppKeySchema.parse(running)] },
    using: async () => [], openFiles: async () => { looks.open++; return ["/elsewhere/file"] }, idleDays: async () => 3, walks,
  })
  try {
    const first = await retention.items()
    const by = (path: string) => first.find((item) => item.path === path)!
    assert.deepEqual([by(join(data, archived)).class, by(join(data, running)).class, by(parts[0]!).class], ["now", "keep", "approve"])
    assert.equal(by(join(data, running)).reason, "The Thread's app is running.")
    assert.deepEqual(looks, { open: 1, running: 1 }, "open files and running apps were read once for five items")
    assert.equal(walks.newest, 5, "each part's newest write was read")
    assert.equal(walks.asked, 1, "in one answer from the walk worker")

    await writeFile(join(parts[1]!, "new"), "written now")
    const second = await retention.items()
    assert.equal(walks.newest, 6, "only the part whose entry changed was read again")
    assert.equal(second.find((item) => item.path === parts[1])?.class, "keep", "and it's judged by its new write")
    assert.deepEqual(second.filter((item) => item.path !== parts[1]).map((item) => item.class), first.filter((item) => item.path !== parts[1]).map((item) => item.class), "the rest judged as before")

    walks.newest = 0
    walks.asked = 0
    looks.open = 0
    const outcome = await retention.reclaim(second.filter((item) => item.class !== "keep"), "approve")
    assert.equal(walks.newest, 3, "a removal reads each item's newest write again, whatever a pass saved")
    assert.equal(looks.open, 1, "items removed together share one fresh look")
    assert.deepEqual([...outcome.values()], [true, true, true])
  } finally { await walks.close() }
})
