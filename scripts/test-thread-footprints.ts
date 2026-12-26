import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadFootprints, type FootprintRoots } from "@mako/host/workspaces/thread-footprints"
import { TreeWalks, type FolderFootprint } from "@mako/host/workspaces/tree-walks"
import { removeScratch } from "./lib/remove-scratch.mjs"

/**
 * Each Thread's own footprint (`ThreadFootprints`): measured on the walk worker, only while its Thread works (and once
 * after), kept across restarts, and each Thread counting only what is in its own roots.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-thread-footprints-")))
const walks = new TreeWalks()
after(async () => { await walks.close(); await removeScratch(root) })
const MB = 1024 ** 2
const id = () => ThreadIdSchema.parse(randomUUID())

test("the worker counts a folder's files, names its biggest entries and leaves out what it's told to skip", async () => {
  const folder = join(root, "checkout")
  await mkdir(join(folder, "target", "debug"), { recursive: true })
  await mkdir(join(folder, ".git"), { recursive: true })
  await writeFile(join(folder, "target", "debug", "big.bin"), Buffer.alloc(3 * MB, 1))
  await writeFile(join(folder, "model.glb"), Buffer.alloc(2 * MB, 1))
  await writeFile(join(folder, ".git", "pack"), Buffer.alloc(4 * MB, 1))
  const found = await walks.footprint(folder, { skip: [".git"] })
  assert.ok(found.bytes >= 5 * MB && found.bytes < 6 * MB, `the checkout's own files without Git's metadata: ${found.bytes}`)
  assert.deepEqual(found.largest.map((entry) => entry.path), [join(folder, "target"), join(folder, "model.glb")], "biggest first, each by its absolute path")
  assert.ok(found.largest[0]!.bytes >= 3 * MB)
  assert.deepEqual(await walks.footprint(join(root, "missing")), { bytes: 0, largest: [] }, "a root that isn't there holds nothing")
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
    measure: async (path): Promise<FolderFootprint> => {
      measured.push(path)
      const bytes = sizes.get(path) ?? 0
      return { bytes, largest: bytes ? [{ path: join(path, "out"), bytes }] : [] }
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
