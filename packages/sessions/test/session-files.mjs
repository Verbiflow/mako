import assert from "node:assert/strict"
import fs from "node:fs"
import files, { mkdir, mkdtemp, open, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { DatabaseSync } from "node:sqlite"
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

  // Simulate a Windows volume without hard links on every runner. The decoder and the catalog can be separate
  // processes, so an in-memory view in the writer alone would leave the reader with nothing.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { value: "win32" })
  const unsupported = mock.method(files, "link", async () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }) })
  syncBuiltinESMExports()
  try {
    const [before, same] = await Promise.all([reader.view(path, stamp(3)), reader.view(path, stamp(3))])
    assert.equal(before, same)
    await writer.write(path, stamp(4), { ref, entries: [first], resume }, 50)
    assert.deepEqual((await reader.view(path, stamp(4))).entries(), [first])
    await writer.continued(path, stamp(5), async () => ({ ref, entries: [second] }))
    assert.deepEqual((await reader.view(path, stamp(5))).entries(), [first, second])
    assert.deepEqual(before.entries(), [second])
    assert.ok(unsupported.mock.callCount() > 0)

    const busy = Object.assign(new Error("still in use"), { code: "EBUSY" })
    const failed = new Error("publication failed")
    const remove = mock.method(fs, "rmSync", () => { throw busy })
    const sweep = mock.method(files, "rm", async () => { throw busy })
    const publish = mock.method(files, "rename", async () => { throw failed })
    syncBuiltinESMExports()
    await assert.rejects(writer.write(path, stamp(6), { ref, entries: [] }, 50), (error) => error === failed)
    assert.ok(publish.mock.callCount() > 0)
    assert.ok(sweep.mock.callCount() > 0)
    assert.deepEqual((await reader.view(path, stamp(5))).entries(), [first, second])
    const close = DatabaseSync.prototype.close
    const refused = mock.method(DatabaseSync.prototype, "close", function () {
      close.call(this)
      throw busy
    })
    reader.close()
    writer.close()
    assert.ok(refused.mock.callCount() >= 3, "one close error does not interrupt the rest")
    assert.ok(remove.mock.callCount() >= 3, "cleanup still runs after a close failure")
    for (const name of await readdir(folder)) {
      if (name.endsWith(".tmp")) await utimes(join(folder, name), 1, 1)
    }
    assert.equal((await reader.stats()).views, 1, "locked leftovers do not break the sweep")
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    Object.defineProperty(process, "platform", platform)
  }
  assert.equal((await reader.stats()).views, 1)
  assert.deepEqual(await readdir(folder), [basename(initial.file)], "a later sweep removes the leftovers")
  console.log("PASS: copies stand in for unavailable hard links and cleanup failures preserve the published view and original error")
  console.log("PASS: originals and reading copies push after a real flush, failed flushes block sends, and open views survive continuation and replacement")
} finally {
  writer.close()
  reader.close()
  await rm(root, { recursive: true, force: true })
}
