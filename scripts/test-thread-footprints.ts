import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { link, lstat, mkdir, mkdtemp, realpath, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { footprintNoticeWords, footprintStep, nextFootprintStep } from "@mako/host/contracts/thread-footprint"
import { footprintOwners, ThreadFootprints, type FootprintRoots } from "@mako/host/workspaces/thread-footprints"
import { TreeWalks } from "@mako/host/workspaces/tree-walks"
import { footprintBytes, footprintWalk } from "@mako/host/workspaces/footprint-walk"
import { removeScratch } from "./lib/remove-scratch.mjs"

/**
 * Each Thread's own footprint (`ThreadFootprints`): measured on the walk worker, only while its Thread works (and once
 * after), kept across restarts, and each Thread counting only what is in its own roots.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-thread-footprints-")))
const walks = new TreeWalks()
after(async () => { await walks.close(); await removeScratch(root) })
const MB = 1024 ** 2, GB = 1024 ** 3
const id = () => ThreadIdSchema.parse(randomUUID())

test("the worker counts a folder's files, names its biggest entries and leaves out what it's told to skip", async () => {
  const folder = join(root, "checkout")
  await mkdir(join(folder, "target", "debug"), { recursive: true })
  await mkdir(join(folder, ".git"), { recursive: true })
  await writeFile(join(folder, "target", "debug", "big.bin"), Buffer.alloc(3 * MB, 1))
  await writeFile(join(folder, "model.glb"), Buffer.alloc(2 * MB, 1))
  await writeFile(join(folder, ".git", "pack"), Buffer.alloc(4 * MB, 1))
  const found = await walks.footprint({ worktree: folder })
  assert.ok(found.bytes >= 5 * MB && found.bytes < 6 * MB, `the checkout's own files without Git's metadata: ${found.bytes}`)
  assert.deepEqual(found.largest.map((entry) => entry.path), [join(folder, "target"), join(folder, "model.glb")], "biggest first, each by its absolute path")
  assert.ok(found.largest[0]!.bytes >= 3 * MB)
  assert.equal((await walks.footprint({ scratch: join(root, "missing") })).bytes, 0, "a root that isn't there holds nothing")
})

test("one stat per name counts links across roots once, respects holes and stops at its bounds", async () => {
  const scratch = join(root, "scratch"), worktree = join(root, "linked")
  await mkdir(scratch)
  await mkdir(worktree)
  const file = join(scratch, "file"), sparse = join(worktree, "sparse")
  await writeFile(file, Buffer.alloc(MB, 7))
  await link(file, join(worktree, "alias"))
  await link(file, join(root, "outside"))
  await writeFile(sparse, "")
  await truncate(sparse, 16 * MB)
  await symlink(root, join(worktree, "loop"), "junction")
  const found = await walks.footprint({ scratch, worktree })
  const stats = await Promise.all([scratch, worktree, file, sparse].map((path) => lstat(path)))
  assert.equal(found.logical, 18 * MB)
  assert.equal(found.bytes, found.lengths ? 17 * MB : stats.reduce((n, info) => n + info.blocks * 512, 0))
  assert.equal(found.partial, false)
  assert.equal(footprintBytes(123n, 0n, false), 0)
  assert.equal(footprintBytes(123n, 0n, true), 123)
  const stopped = await footprintWalk({ scratch }, 1)
  assert.equal(stopped.partial, true)
  assert.equal(stopped.logical, 0)
  const capped = await footprintWalk({ scratch, worktree }, 20, 0)
  assert.equal(capped.partial, true)
  assert.equal(capped.bytes, found.bytes - (found.lengths ? MB : stats[2]!.blocks * 512))
})

/** A world of Threads whose roots the test sizes, counting each measurement. */
function world() {
  const sizes = new Map<string, number>()
  const measured: string[] = []
  const roots = new Map<ThreadId, FootprintRoots>()
  let working: ThreadId[] = []
  const file = join(root, `footprints-${randomUUID()}.json`)
  const make = () => new ThreadFootprints({
    file,
    threads: async () => [...roots.keys()],
    roots: (thread) => roots.get(thread) ?? {},
    working: () => working,
    title: (thread) => `Thread ${thread.slice(0, 4)}`,
    measure: async (paths) => {
      measured.push(...Object.values(paths))
      const size = (path?: string) => sizes.get(path ?? "") ?? 0
      const parts = { scratch: size(paths.scratch), data: size(paths.data), worktree: size(paths.worktree) }
      const bytes = parts.scratch + parts.data + parts.worktree
      return { bytes, parts, largest: [], logical: bytes, partial: false, lengths: false }
    },
  })
  return {
    sizes, measured, roots, make,
    work: (...threads: ThreadId[]) => { working = threads },
    add: (thread: ThreadId, parts: FootprintRoots) => roots.set(thread, parts),
  }
}

test("only a Thread at work is measured again, once more after its turn ends, and each counts only its own roots", async () => {
  const w = world()
  const lead = id(), fin = id(), quiet = id()
  w.add(lead, { scratch: "/s/lead", worktree: "/w/lead" })
  w.add(fin, { scratch: "/s/fin", data: "/d/fin" })
  w.add(quiet, { scratch: "/s/quiet" })
  w.sizes.set("/s/lead", 2 * MB).set("/w/lead", 1 * MB).set("/s/fin", 30 * MB).set("/d/fin", 5 * MB).set("/s/quiet", 9 * MB)
  const footprints = w.make()
  await footprints.pass()
  assert.equal(w.measured.length, 5, "a first pass measures every Thread never measured")
  const first = await footprints.list()
  assert.deepEqual(first.map((each) => each.thread), [fin, quiet, lead], "biggest first")
  assert.equal(first[0]!.bytes, 35 * MB, "the Fin's own scratch and data, never its lead's")
  assert.deepEqual(first[0]!.parts, { scratch: 30 * MB, data: 5 * MB, worktree: 0 })
  assert.equal(first[2]!.bytes, 3 * MB, "its lead counts its own scratch and worktree, not its Fin's")

  w.measured.length = 0
  await footprints.pass()
  assert.deepEqual(w.measured, [], "nothing at work: nothing is walked")

  w.work(fin)
  w.sizes.set("/s/fin", 40 * MB)
  await footprints.pass()
  assert.deepEqual(w.measured.sort(), ["/d/fin", "/s/fin"], "only the Thread at work is walked")
  w.work()
  w.measured.length = 0
  await footprints.pass()
  assert.deepEqual(w.measured.sort(), ["/d/fin", "/s/fin"], "once more after its turn ends, for what it wrote until then")
  w.measured.length = 0
  await footprints.pass()
  assert.deepEqual(w.measured, [], "then not again while it stays quiet")

  footprints.changed(quiet)
  await footprints.pass()
  assert.deepEqual(w.measured, ["/s/quiet"], "a Thread whose files were removed is measured again")

  w.measured.length = 0
  const restarted = w.make()
  await restarted.pass()
  assert.deepEqual(w.measured, [], "a restart starts from what was kept and measures nothing again")
  assert.equal((await restarted.list()).find((each) => each.thread === fin)?.bytes, 45 * MB)

  w.roots.delete(quiet)
  await restarted.pass()
  assert.equal((await restarted.list()).some((each) => each.thread === quiet), false, "a Thread with no root left here is forgotten")
})

test("a first start walks a backlog of Threads a few at a time", async () => {
  const w = world()
  for (let index = 0; index < 30; index++) w.add(id(), { scratch: `/s/${index}` })
  const footprints = w.make()
  await footprints.pass()
  const first = w.measured.length
  assert.ok(first > 0 && first < 30, `one pass takes up only some: ${first}`)
  for (let pass = 0; pass < 5; pass++) await footprints.pass()
  assert.equal(new Set(w.measured).size, 30, "and later passes the rest, each once")
  assert.equal(w.measured.length, 30)
})

test("the steps are 20 GB and then each doubling", () => {
  assert.equal(footprintStep(19.9 * GB), 0)
  assert.equal(footprintStep(20 * GB), 20 * GB)
  assert.equal(footprintStep(39 * GB), 20 * GB)
  assert.equal(footprintStep(40 * GB), 40 * GB)
  assert.equal(footprintStep(170 * GB), 160 * GB)
  assert.equal(nextFootprintStep(0), 20 * GB)
  assert.equal(nextFootprintStep(40 * GB), 80 * GB)
})

test("crossing 20 GB is said once, staying above it isn't, 40 GB is, and a restart says nothing again", async () => {
  const w = world()
  const fin = id()
  w.add(fin, { scratch: "/s/fin" })
  w.sizes.set("/s/fin", 5 * GB)
  w.work(fin)
  const footprints = w.make()
  assert.deepEqual(await footprints.pass(), [], "under 20 GB: nothing")
  w.sizes.set("/s/fin", 21 * GB)
  const crossed = await footprints.pass()
  assert.equal(crossed.length, 1, "crossing 20 GB: one crossing")
  assert.equal(crossed[0]!.footprint.thread, fin)
  assert.equal(crossed[0]!.footprint.step, 20 * GB)
  for (const size of [22, 25, 31, 39.9]) {
    w.sizes.set("/s/fin", size * GB)
    assert.deepEqual(await footprints.pass(), [], `${size} GB, still over 20: nothing more, however many writes`)
  }
  const restarted = w.make()
  w.sizes.set("/s/fin", 39.95 * GB)
  assert.deepEqual(await restarted.pass(), [], "a restart doesn't say 20 GB again")
  w.sizes.set("/s/fin", 41 * GB)
  const again = await restarted.pass()
  assert.equal(again.length, 1, "40 GB is the next step")
  assert.equal(again[0]!.footprint.step, 40 * GB)
  w.sizes.set("/s/fin", 79 * GB)
  assert.deepEqual(await restarted.pass(), [], "nothing more until 80 GB")
})

test("a partial pass cannot rearm a warning and the sample never stands for the entire Thread", async () => {
  const thread = id(), file = join(root, randomUUID())
  let partial = false
  const make = () => new ThreadFootprints({
    file,
    threads: async () => [thread],
    working: () => [thread],
    roots: () => ({ worktree: "/checkout" }),
    measure: async () => {
      const bytes = partial ? GB : 22 * GB
      return { bytes, parts: { data: 0, scratch: 0, worktree: bytes }, largest: [], partial, logical: 30 * GB, lengths: false,
        sharing: { covered: GB, privateBytes: 0 } }
    },
  })
  const first = make()
  assert.equal((await first.pass()).length, 1)
  assert.match((await first.notices(thread))[0]!, /Of 1\.0 GB checked for sharing, about 0\.0 GB was private file data/)
  partial = true
  await first.pass()
  const again = make()
  assert.equal((await again.list())[0]?.partial, true)
  partial = false
  assert.deepEqual(await again.pass(), [])
})

test("a Thread that cleans up well under its step hears of it again only when it grows back", async () => {
  const w = world()
  const thread = id()
  w.add(thread, { scratch: "/s/t" })
  w.work(thread)
  w.sizes.set("/s/t", 21 * GB)
  const footprints = w.make()
  assert.equal((await footprints.pass()).length, 1, "first measured while it works, over the step: said")
  w.sizes.set("/s/t", 16 * GB)
  assert.deepEqual(await footprints.pass(), [], "a little under the step: nothing")
  w.sizes.set("/s/t", 21 * GB)
  assert.deepEqual(await footprints.pass(), [], "back over it from a little under: not said again")
  w.sizes.set("/s/t", 8 * GB)
  await footprints.pass()
  w.sizes.set("/s/t", 22 * GB)
  assert.equal((await footprints.pass()).length, 1, "from well under, growing back is news")
})

test("a big quiet Thread first measured is taken as it stands, without a crossing", async () => {
  const w = world()
  const quiet = id()
  w.add(quiet, { scratch: "/s/quiet" })
  w.sizes.set("/s/quiet", 90 * GB)
  const footprints = w.make()
  assert.deepEqual(await footprints.pass(), [], "a first start doesn't announce every big Thread at once")
  assert.equal((await footprints.list())[0]!.step, 80 * GB, "its step is kept, so it isn't said later either")
  footprints.changed(quiet)
  assert.deepEqual(await footprints.pass(), [])
})

test("the person's notice names the Threads that crossed in one sentence, and distinguishes sizes from savings", () => {
  const crossing = (title: string, gb: number, worktree = 0) => ({ footprint: { thread: id(), title, bytes: gb * GB, parts: { scratch: (gb - worktree) * GB, data: 0, worktree: worktree * GB }, largest: [], measuredAt: 0, step: footprintStep(gb * GB) } })
  const partial = crossing("Linked", 22)
  assert.match(footprintNoticeWords([{ footprint: { ...partial.footprint, partial: true } }]), /22.0 GB \(partial\)/)
  assert.equal(footprintNoticeWords([crossing("Render the trailer", 21.4, 3.2)]),
    "Estimated storage on this Mac: Render the trailer 21.4 GB (scratch 18.2 GB, worktree 3.2 GB). Removing shared files may free less.")
  assert.equal(footprintNoticeWords([crossing("Render the trailer", 41), crossing("Rust port", 20.5), crossing("", 22), crossing("Stems", 20.1), crossing("Maps", 20.2)]),
    "Estimated storage on this Mac: Render the trailer 41.0 GB, Rust port 20.5 GB, A Thread 22.0 GB, and 2 more. Removing shared files may free less.",
    "several in one pass: one notice, the first three named")
})

test("quiet estimates notice missing and recreated roots and in-place writes without scanning on reads", async () => {
  const thread = id(), scratch = join(root, "quiet"), file = join(scratch, "output")
  let walksDone = 0, now = Date.now()
  const make = () => new ThreadFootprints({
    file: join(root, "quiet.json"), threads: async () => [thread], roots: () => ({ scratch }),
    working: () => [], now: () => now,
    measure: async (paths) => { walksDone++; return footprintWalk(paths) },
  })
  await mkdir(scratch)
  await writeFile(file, Buffer.alloc(MB, 1))
  await make().pass()
  const cache = make()
  await cache.pass()
  assert.equal(walksDone, 1)
  await writeFile(file, Buffer.alloc(2 * MB, 1))
  await cache.pass()
  assert.equal((await cache.list())[0]?.logical, 2 * MB)
  await removeScratch(scratch)
  await cache.pass()
  assert.equal((await cache.list())[0]?.bytes, 0)
  await mkdir(join(scratch, "nested"), { recursive: true })
  const deep = join(scratch, "nested", "out")
  await writeFile(deep, "a")
  await cache.pass()
  assert.equal((await cache.list())[0]?.logical, 1)
  await writeFile(deep, "changed")
  now += 24 * 60 * 60_000
  assert.deepEqual(await cache.list(), [])
  assert.equal(walksDone, 4)
  await cache.pass()
  assert.equal((await cache.list())[0]?.logical, 7)
  cache.changed(thread)
  assert.deepEqual(await cache.list(), [])
})

test("a partial estimate retries while quiet and a cleanup cancels an unheard warning", async () => {
  const thread = id()
  let now = Date.now(), active = true, partial = true, bytes = 25 * GB
  const cache = new ThreadFootprints({
    file: join(root, "retry.json"), threads: async () => [thread], roots: () => ({}),
    working: () => active ? [thread] : [], now: () => now,
    measure: async () => ({ bytes, parts: { scratch: bytes, data: 0, worktree: 0 }, logical: bytes, lengths: false, largest: [], partial }),
  })
  await cache.pass()
  active = false
  await cache.pass()
  partial = false
  bytes = 0
  now += 60 * 60_000
  await cache.pass()
  assert.equal((await cache.list())[0]?.partial, false)
  assert.deepEqual(await cache.notices(thread), [])
})

test("an in-flight change cannot publish the old size with a fresh timestamp", async () => {
  const thread = id(), scratch = join(root, "racing"), file = join(scratch, "out")
  await mkdir(scratch)
  await writeFile(file, "before")
  let attempt = 0
  const cache = new ThreadFootprints({
    file: join(root, "racing.json"), threads: async () => [thread], roots: () => ({ scratch }),
    working: () => [thread],
    measure: async (paths) => {
      const found = await footprintWalk(paths)
      if (++attempt === 1) await writeFile(file, "after")
      if (attempt === 3) cache.changed(thread)
      return found
    },
  })
  await cache.pass()
  assert.deepEqual(await cache.list(), [])
  await cache.pass()
  assert.equal((await cache.list())[0]?.logical, 5)
  await cache.pass()
  assert.deepEqual(await cache.list(), [])
  await cache.pass()
  assert.equal((await cache.list())[0]?.logical, 5)
  assert.equal((await footprintWalk({ scratch: file })).partial, true)
})

test("bulk invalidation hides every stale row while the walk budget drains", async () => {
  const w = world(), cache = w.make()
  for (let i = 0; i < 30; i++) w.add(id(), { scratch: join(root, String(i)) })
  for (let i = 0; i < 3; i++) await cache.pass()
  for (const thread of w.roots.keys()) cache.changed(thread)
  w.measured.length = 0
  await cache.pass()
  assert.equal(w.measured.length, 12)
  assert.equal((await w.make().list()).length, 12)
  await cache.pass()
  await cache.pass()
  assert.equal(new Set(w.measured).size, 30)
})

test("a turn reading a pending line while a walk runs still hears it only once", async () => {
  const thread = id(), bytes = 25 * GB
  let delivered: string[] = []
  const cache = new ThreadFootprints({
    file: join(root, "concurrent.json"), threads: async () => [thread], roots: () => ({}),
    working: () => [thread],
    measure: async () => {
      delivered = await cache.notices(thread)
      return { bytes, parts: { scratch: bytes, data: 0, worktree: 0 }, logical: bytes, lengths: false, largest: [], partial: false }
    },
  })
  await cache.pass()
  await cache.pass()
  assert.equal(delivered.length, 1)
  assert.deepEqual(await cache.notices(thread), [])
})

test("an unavailable registry cannot forget cached owners or stand in for a missing root", async () => {
  const shared = join(root, "registries"), registry = join(shared, "scratch-owners"), thread = id()
  const scratch = join(shared, "scratch")
  await mkdir(registry, { recursive: true })
  await writeFile(join(registry, thread + ".json"), "{}")
  await mkdir(scratch)
  await writeFile(join(scratch, "output"), "kept")
  const make = () => new ThreadFootprints({
    file: join(shared, "sizes.json"), threads: async () => [...await footprintOwners(shared)],
    roots: () => ({ scratch }), working: () => [], measure: footprintWalk,
  })
  await make().pass()
  await removeScratch(registry)
  await writeFile(registry, "unreadable as a directory")
  await assert.rejects(make().pass(), { code: "ENOTDIR" })
  assert.equal((await make().list())[0]?.logical, 4)
  await removeScratch(registry)
  await mkdir(registry)
  await make().pass()
  assert.deepEqual(await make().list(), [])
})

test("reconcile missing, emptied and shrunk roots after restart and drop an unregistered worktree", async () => {
  const missing = join(root, "gone"), empty = join(root, "empty"), smaller = join(root, "smaller")
  const unregistered = id(), missingId = id(), emptyId = id(), smallerId = id()
  const roots = new Map<ThreadId, FootprintRoots>([
    [missingId, { scratch: missing }], [emptyId, { scratch: empty }],
    [smallerId, { scratch: smaller }], [unregistered, { worktree: smaller }],
  ])
  for (const path of [missing, empty, smaller]) {
    await mkdir(path)
    await writeFile(join(path, "out"), Buffer.alloc(6 * MB, 1))
  }
  const make = () => new ThreadFootprints({
    file: join(root, "reconcile.json"), threads: async () => [...roots.keys()],
    roots: (thread) => roots.get(thread)!, working: () => [], measure: footprintWalk,
  })
  await make().pass()
  assert.equal((await make().list()).filter((row) => row.logical === 6 * MB).length, 4)
  await removeScratch(missing)
  await removeScratch(join(empty, "out"))
  await truncate(join(smaller, "out"), 5704 * 1024)
  for (const thread of [missingId, emptyId, smallerId]) assert.equal(await make().current(thread), false)
  roots.delete(unregistered)
  await make().pass()
  const rows = new Map((await make().list()).map((entry) => [entry.thread, entry]))
  assert.equal(rows.has(unregistered), false)
  assert.equal(rows.get(missingId)?.bytes, 0)
  assert.equal(rows.get(emptyId)?.logical, 0)
  assert.deepEqual(rows.get(emptyId)?.largest, [])
  assert.equal(rows.get(smallerId)?.logical, 5704 * 1024)
  assert.equal(rows.get(smallerId)?.partial, false)
})
