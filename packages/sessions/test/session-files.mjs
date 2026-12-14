import assert from "node:assert/strict"
import { mkdir, mkdtemp, open, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { mock } from "node:test"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { ReadingCopies } from "../dist/reading-copies.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { ViewCache } from "../dist/view-cache.js"
import { MemoryRemote } from "./memory-remote.mjs"

const root = await mkdtemp(join(tmpdir(), "mako-session-files-"))
const home = join(root, "home")
const path = join(home, "session.jsonl")
const ref = { harness: "claude", nativeId: "s1", path, title: "Synthetic" }
const first = { type: "user", id: "one", text: "First" }
const second = { type: "text", id: "two", text: "Second" }
const stamp = (n) => ({ bytes: n, mtimeMs: n })
const build = () => "translator"
const folder = join(root, "views")
const writer = new ViewCache(folder, build)
const reader = new ViewCache(folder, build)
try {
  await mkdir(home)
  await writeFile(path, JSON.stringify(first) + "\n")
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  try {
    const records = { roots: [{ name: "synthetic", path: home }], files: [path], databases: [] }
    await store.capture({ ...ref, home, records })
    const remote = new MemoryRemote("originals")
    const sync = new RecordSync(store, remote)
    const log = await open(join(root, "store", "records.sqlite-wal"), "r")
    await log.close()
    const denied = Object.assign(new Error("flush denied"), { code: "EPERM", syscall: "fsync" })
    const flush = mock.method(Object.getPrototypeOf(log), "sync", async () => { throw denied })
    try {
      await assert.rejects(sync.push(ref.harness, ref.nativeId), (error) => error === denied)
      assert.equal(flush.mock.callCount(), 1)
      assert.equal(remote.chunks.size, 0)
      assert.deepEqual(remote.pushed, [])
    } finally {
      flush.mock.restore()
    }
    assert.equal((await sync.push(ref.harness, ref.nativeId)).versions, 1)
    assert.deepEqual(remote.pushed, [ref.nativeId])
  } finally {
    await store.close()
  }

  const resume = { byte: 1, entry: 1, seal: { identity: "file", from: 0, to: 1, sha256: "hash" } }
  await writer.write(path, stamp(1), { ref, entries: [first], resume }, 50)
  const local = await writer.view(path, stamp(1))
  const elsewhere = await reader.view(path, stamp(1))
  const [initial] = await writer.list()
  // An old view can still be open when the cache sweeps temporary files.
  await utimes(initial.file, 1, 1)
  const grown = await writer.continued(path, stamp(2), async (from, after) => {
    assert.deepEqual(from, resume)
    assert.equal(after, first.id)
    return { ref, entries: [second] }
  })
  assert.deepEqual(grown.entries(), [first, second])
  assert.deepEqual((await reader.view(path, stamp(2))).entries(), [first, second])
  await writer.write(path, stamp(3), { ref, entries: [second] }, 50)
  assert.deepEqual((await reader.view(path, stamp(3))).entries(), [second])
  assert.equal(await writer.view(path, stamp(2)), null)
  assert.deepEqual(local.entries(), [first])
  assert.deepEqual(elsewhere.entries(), [first])
  assert.deepEqual(grown.entries(), [first, second])

  const remote = new MemoryRemote("copies")
  const copies = new ReadingCopies(join(root, "copies"), {
    view: async () => ({ ref, view: await reader.view(path, stamp(3)) }),
    stamp: () => "3",
    translator: build,
  }, () => {}, { remote: () => remote, now: () => 1_000_000 })
  try {
    copies.scope({ sessions: [{ ...ref, thread: "t", busy: true, tier: "now" }], paused: false })
    copies.link({ id: "device", base: "https://example.com", authorization: "" })
    await copies.settled()
    assert.deepEqual(remote.pushed, [ref.nativeId])
    assert.equal(copies.readable(ref), true)
  } finally {
    copies.stop()
  }
  writer.close()
  reader.close()
  assert.deepEqual(await readdir(folder), [basename(initial.file)])
  console.log("PASS: originals and reading copies push after a real flush, failed flushes block sends, and open views survive continuation and replacement")
} finally {
  writer.close()
  reader.close()
  await rm(root, { recursive: true, force: true })
}
