import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A device's reading copies, kept newest only (`RecordStoreOptions.newestOnly`): each copy is rewritten whole every
 * few seconds while its Session works, and every write superseded the one before, yet each was kept, and pushed, for
 * ever: 207,016 versions in 5.7 GB on one Mac for 1.5 GB of copies, and a reconnect sent every version written while
 * offline. Now a write drops the one before it but where the account holds it, a push sends a copy's newest version
 * alone as the account's next, and `supersede` drops what an older build kept.
 */

const HARNESS = "claude"
const NATIVE = "s-1"

/** A copy as `ReadingCopies` writes and captures one: a header line that changes every write, then the entries. */
class Copy {
  constructor(folder, entries) {
    this.root = join(folder, "files")
    this.file = join(this.root, HARNESS, "a.copy")
    this.entries = entries
    this.writes = 0
  }
  async write(store) {
    this.writes += 1
    // The entries grow by about a turn's worth; the header (its `at`) changes every write.
    this.entries.push(randomBytes(1024).toString("hex"))
    await mkdir(join(this.root, HARNESS), { recursive: true })
    this.bytes = Buffer.from(`${JSON.stringify({ copy: 1, at: this.writes })}\n${this.entries.join("\n")}\n`)
    await writeFile(this.file, this.bytes)
    await store.capture({ harness: HARNESS, nativeId: NATIVE, home: this.root, records: { roots: [{ name: "copy", path: this.root }], files: [this.file], databases: [] } })
  }
}

const open = (folder, newestOnly) => new RecordStore(join(folder, "store"), new NativeStores(true, join(folder, "restored")), newestOnly ? { newestOnly: true } : {})
const versionsHeld = (store) => store.units(HARNESS, NATIVE).reduce((total, unit) => total + store.versions(HARNESS, unit.key).length, 0)
const copyKey = (store) => store.units(HARNESS, NATIVE)[0].key
/** What the remote holds of the copy, newest last. */
const remoteVersions = (remote) => remote.versions.filter((entry) => entry.nativeId === NATIVE).map((entry) => entry.version)
/** A few hundred KB of entries to start with, so a copy is many chunks and a write changes a few. */
const startingEntries = () => Array.from({ length: 300 }, () => randomBytes(1024).toString("hex"))

/** The copy's newest version as the store holds it, written into a home of its own and read back. */
async function restored(store, folder) {
  const home = join(folder, `home-${Date.now()}-${Math.random()}`)
  const root = join(home, "files")
  const report = await store.restore({ harness: HARNESS, nativeId: NATIVE, home, roots: [{ name: "copy", path: root }] })
  assert.deepEqual(report.diverged, [], "nothing in the way of the restore")
  return readFile(join(root, HARNESS, "a.copy"))
}

test("a copy written over and over while offline goes up as its newest version alone, the account's next", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copies-newest-"))
  const store = open(folder, true)
  try {
    const remote = new MemoryRemote("gateway/d-1")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder, startingEntries())
    await copy.write(store)
    await sync.push(HARNESS, NATIVE)
    assert.deepEqual(remoteVersions(remote).map((version) => version.seq), [0])

    // Offline: thirty writes, none pushed. The store keeps the one the account holds and the newest.
    for (let write = 0; write < 30; write++) await copy.write(store)
    assert.equal(versionsHeld(store), 2, "the version the account holds, and the newest")
    const bytesBefore = remote.bytes
    const report = await sync.push(HARNESS, NATIVE)
    assert.equal(report.versions, 1, "one version went up for thirty writes")
    const held = remoteVersions(remote)
    assert.deepEqual(held.map((version) => version.seq), [0, 1], "numbered as the account's next: no gap")
    assert.equal(held.at(-1).size, copy.bytes.length, "and it is the newest write")
    assert.ok(remote.bytes - bytesBefore < copy.bytes.length / 2, `only the chunks the newest changed went up (${remote.bytes - bytesBefore} bytes for a ${copy.bytes.length}-byte copy)`)
    assert.equal(versionsHeld(store), 1, "once the account holds the newest, the one before it goes")
    assert.deepEqual(await restored(store, folder), copy.bytes, "the newest reads back whole")

    // Online again: each write goes up as the next version, and the store keeps one.
    for (let write = 0; write < 3; write++) {
      await copy.write(store)
      await sync.push(HARNESS, NATIVE)
      assert.equal(versionsHeld(store), 1)
    }
    assert.deepEqual(remoteVersions(remote).map((version) => version.seq), [0, 1, 2, 3, 4])
    assert.equal(remoteVersions(remote).at(-1).size, copy.bytes.length)
    // Nothing left to send.
    assert.equal((await sync.push(HARNESS, NATIVE)).versions, 0)

    // A push the account took but this store never heard of (a crash before `remoteHolds`): sent again, held.
    await copy.write(store)
    const page = store.exportFor(remote.id, HARNESS, NATIVE)
    await remote.push(page.bundle)
    const again = await sync.push(HARNESS, NATIVE)
    assert.deepEqual([again.versions, again.held], [0, 1], "the account already held it")
    assert.equal(versionsHeld(store), 1)
  } finally {
    await store.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a newest-only store doesn't grow with each write: its versions stay at one or two a copy, and a repack drops what they no longer name", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copies-bounded-"))
  const store = open(folder, true)
  try {
    const remote = new MemoryRemote("gateway/d-1")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder, startingEntries())
    await copy.write(store)
    await sync.push(HARNESS, NATIVE)
    const chunksOfOne = store.stats().chunks
    for (let write = 0; write < 60; write++) {
      await copy.write(store)
      assert.ok(versionsHeld(store) <= 2, `at most two versions after write ${write}`)
      if (write % 3 === 0) await sync.push(HARNESS, NATIVE)
    }
    await sync.push(HARNESS, NATIVE)
    assert.equal(versionsHeld(store), 1)
    const repack = await store.repack({ group: false })
    assert.ok(repack.dropped > 0, "the chunks only superseded versions named are dropped")
    const chunks = store.stats().chunks
    assert.ok(chunks <= chunksOfOne + 61, `the index holds the newest copy's chunks, not every write's (${chunks} chunks; ${chunksOfOne} for one copy)`)
    assert.deepEqual(await restored(store, folder), copy.bytes)
  } finally {
    await store.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("supersede drops what an older build kept: a dry run says what, and the run drops that and keeps the newest readable", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copies-supersede-"))
  const remote = new MemoryRemote("gateway/d-1")
  const copy = new Copy(folder, startingEntries())
  // As a build that kept every version left it: twenty writes, each pushed.
  const older = open(folder, false)
  const olderSync = new RecordSync(older, remote, { soleWriter: true })
  for (let write = 0; write < 20; write++) {
    await copy.write(older)
    await olderSync.push(HARNESS, NATIVE)
  }
  assert.equal(versionsHeld(older), 20)
  // Two more written offline: the account holds the twentieth.
  await copy.write(older)
  await copy.write(older)
  await older.close()

  const store = open(folder, true)
  try {
    const plan = store.supersedePlan()
    assert.equal(plan.versions.held, 22)
    assert.equal(plan.versions.dropped, 20, "all but the newest and the one the account holds")
    assert.equal(plan.versions.kept, 2)
    assert.equal(plan.units, 1)
    assert.ok(plan.chunks.dropped > 0 && plan.chunks.droppedBytes > 0, "chunks only the dropped versions named")
    assert.ok(plan.rowBytes > plan.chunkListBytes && plan.chunkListBytes > 0)
    assert.equal(versionsHeld(store), 22, "a dry run drops nothing")

    const dropped = await store.supersede()
    assert.deepEqual([dropped.versions, dropped.units], [20, 1])
    assert.equal(versionsHeld(store), 2)
    const repack = await store.repack({ group: false })
    assert.equal(repack.dropped, plan.chunks.dropped, "the repack drops what the dry run said")
    assert.equal(repack.droppedBytes + repack.dropped * 45, plan.chunks.droppedBytes, "and the bytes it said")
    assert.deepEqual(await restored(store, folder), copy.bytes, "the newest reads back whole")

    // Run again: nothing left to drop.
    assert.equal((await store.supersede()).versions, 0)
    assert.equal(store.supersedePlan().versions.dropped, 0)

    // And the push after goes on from what the account holds, as its next.
    const report = await new RecordSync(store, remote, { soleWriter: true }).push(HARNESS, NATIVE)
    assert.equal(report.versions, 1, "the newest only, not the two written offline")
    assert.deepEqual(remoteVersions(remote).map((version) => version.seq), Array.from({ length: 21 }, (_, seq) => seq))
    assert.equal(versionsHeld(store), 1)
  } finally {
    await store.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("copy startup takes one committed snapshot and cleanup leaves changed stores alone", async () => {
  const { DatabaseSync } = await import("node:sqlite")
  const { setImmediate: nextTurn } = await import("node:timers/promises")
  const { atOnce } = await import("../dist/slices.js")
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-heads-"))
  const store = open(folder, true)
  const db = new DatabaseSync(join(folder, "store", "records.sqlite"))
  try {
    const copy = new Copy(folder, [])
    await copy.write(store)
    db.exec(`INSERT INTO sessions (harness, native_id, layout)
        SELECT harness, 'pulled', layout FROM sessions WHERE native_id = 's-1';
      INSERT INTO sessions (harness, native_id) VALUES ('claude', 'unfinished');
      INSERT INTO captures SELECT 1000000, session, at, versions, new_bytes, stored_bytes, ms,
        waited_ms, reads, longest_read_ms, rows_read, rows_matched FROM captures WHERE id = 1`)
    assert.equal(store.capturesFound(), false)
    const first = store.captureHeads()
    const scan = store.initialCopyHeads()
    assert.equal(scan.next().done, false, "the sparse capture pages are read separately")
    await copy.write(store)
    assert.deepEqual(atOnce(scan), first, "a writer between pages goes into the next look")
    assert.deepEqual([...first.heads], [["claude\ns-1", 1000000], ["claude\npulled", 0]])
    assert.deepEqual([...store.captureHeads(first.through).heads], [["claude\ns-1", 1000001]])
    assert.deepEqual(atOnce(store.initialCopyHeads()), store.captureHeads())

    const interrupted = store.initialCopyHeads()
    interrupted.next()
    interrupted.return()
    assert.equal(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy, 0, "a cancelled read released the WAL")
    db.exec("BEGIN IMMEDIATE")
    const cleanup = store.forget(HARNESS, NATIVE)
    await nextTurn()
    db.exec(`INSERT INTO captures SELECT 1000002, session, at, versions, new_bytes, stored_bytes, ms,
      waited_ms, reads, longest_read_ms, rows_read, rows_matched FROM captures WHERE id = 1;
      COMMIT`)
    await assert.rejects(cleanup, /changed during cleanup/)
    assert.equal(store.captureHeads().heads.get("claude\ns-1"), 1000002)
    assert.deepEqual(await restored(store, folder), copy.bytes)
    assert.deepEqual(await store.verify(), [])

    db.exec("BEGIN")
    assert.equal(db.prepare("SELECT count(*) n FROM captures").get().n, 4)
    await store.forget(HARNESS, NATIVE)
    assert.equal(db.prepare("SELECT count(*) n FROM captures").get().n, 4, "an existing reader still sees the old snapshot")
    db.exec("COMMIT")
    assert.equal(db.prepare("SELECT count(*) n FROM captures").get().n, 0)
    assert.deepEqual([...store.captureHeads().heads], [["claude\npulled", 0]])
  } finally {
    db.close()
    await store.close()
    await rm(folder, { recursive: true, force: true })
  }
})
