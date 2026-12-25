import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { placeCopy, writeCopy } from "../dist/copy-writes.js"
import { ReadingCopies } from "../dist/reading-copies.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { statRecord } from "../dist/record-files.js"
import { Chunker } from "../dist/record-chunks.js"
import { takingPath } from "../dist/record-intents.js"
import { probeLock } from "../dist/record-locks.js"
import { SCHEMA_VERSION } from "../dist/record-format.js"
import { RecordStore } from "../dist/record-store.js"
import { ChunkListIndex } from "../dist/record-store-core.js"
import { RecordSync } from "../dist/record-sync.js"
import { stoppedText, supersedeOutside } from "../dist/supersede-outside.js"
import { writeStoreFormat } from "../dist/store-format.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A reading copy cut as a copy (`RecordStoreOptions.copyLayout`): its head a chunk of its own, its body's bytes past the
 * last coarse cut cut finely. A version is its chunks laid end to end whatever cut them, so a store that doesn't cut
 * copies this way (a build before) reads, restores and takes up one that does, and one that does takes up a copy a
 * build before cut, reading it whole once.
 */

const HARNESS = "claude"
const NATIVE = "s-1"
const COPY = "copy"
const FINE_MOST = 4 * 1024

/** Seeded words, about as compressible as a transcript's text. */
function words(seed) {
  let state = seed
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0)
  return (count) => Array.from({ length: count }, () => `w${(next() % 4096).toString(36)}`).join(" ")
}

// Each capture that took a writer's word on what it kept, and each that couldn't and read the copy whole.
const rewrites = { taken: 0, whole: 0 }
const storeRewritten = RecordStore.prototype.storeRewritten
RecordStore.prototype.storeRewritten = async function (...args) {
  const done = await storeRewritten.apply(this, args)
  rewrites[done ? "taken" : "whole"] += 1
  return done
}

const openStore = (folder, name, options) => new RecordStore(join(folder, name), new NativeStores(true, join(folder, `${name}-restored`)), options)
const COPIES = { newestOnly: true, fileDigests: false, copyLayout: true }

/** A copy as `ReadingCopies` writes it, a line at a time, and the capture it's given. */
class Copy {
  constructor(folder) {
    this.root = join(folder, "files")
    this.file = join(this.root, HARNESS, "a.copy")
    this.lines = []
    this.text = words(11)
    this.writes = 0
    this.title = ""
  }
  async write(store, lines = 1) {
    await mkdir(join(this.root, HARNESS), { recursive: true })
    for (let each = 0; each < lines; each++) this.lines.push(Buffer.from(`${JSON.stringify({ n: this.lines.length, text: this.text(60) })}\n`))
    this.writes += 1
    const header = JSON.stringify({ copy: 1, harness: HARNESS, nativeId: NATIVE, total: this.lines.length, stamp: `s${this.writes}`, title: this.title })
    const written = await writeCopy(this.file, `${this.file}.tmp`, header, (async function* (lines) { yield lines })(this.lines))
    await placeCopy(this.file, `${this.file}.tmp`, written)
    const is = written.kept ? await statRecord(this.file) : null
    const rewritten = written.kept && is ? { path: this.file, ...written.kept, is } : undefined
    return store.capture({ harness: HARNESS, nativeId: NATIVE, home: this.root, records: { roots: [{ name: COPY, path: this.root }], files: [this.file], databases: [] }, ...rewritten && { rewritten } })
  }
}

/** The copy's newest version: its chunks' sizes, and its bytes read back. */
async function newest(store) {
  const [unit] = store.units(HARNESS, NATIVE)
  const version = store.exportSession(HARNESS, NATIVE).units[0].versions.at(-1)
  const parts = []
  for await (const part of store.content(HARNESS, unit.key)) parts.push(part)
  return { chunks: version.chunks, bytes: Buffer.concat(parts) }
}

/** Captures the copy as it stands into `store`, read whole: what a capture that can't take the writer's word takes. */
const captureWhole = (store, copy) => store.capture({ harness: HARNESS, nativeId: NATIVE, home: copy.root, records: { roots: [{ name: COPY, path: copy.root }], files: [copy.file], databases: [] } })

/** The versions the store holds of the copy. */
const versionsHeld = (store) => store.versions(HARNESS, store.units(HARNESS, NATIVE)[0].key).map((version) => version.seq)

/** Seeded letters: a title whose bytes the coarse cut may fall inside, as a real one's may. */
function letters(seed) {
  let state = seed
  return (count) => {
    let out = ""
    for (let at = 0; at < count; at++) out += String.fromCharCode(97 + ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 16) % 26)
    return out
  }
}

/** The sizes of a version's chunks, as the store holds them. */
async function sizes(store, chunks) {
  const out = []
  for (let at = 0; at < chunks.length; at += 64) out.push((await store.readChunk(chunks.slice(at, at + 64))).size)
  return out
}

test("a copy's head is a chunk of its own, its coarse chunks come first, and its bytes past them are cut finely", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const whole = openStore(folder, "whole", COPIES)
    const copy = new Copy(folder)
    for (let write = 0; write < 120; write++) {
      await copy.write(store, 1 + (write % 3))
      // The same file read whole, as a store that can't take the writer's word reads it.
      await whole.capture({ harness: HARNESS, nativeId: NATIVE, home: copy.root, records: { roots: [{ name: COPY, path: copy.root }], files: [copy.file], databases: [] } })
      const taken = await newest(store)
      assert.ok(taken.bytes.equals(await readFile(copy.file)), `write ${write}: the version is the copy`)
      assert.equal(taken.chunks, (await newest(whole)).chunks, `write ${write}: cut as the copy read whole is`)
      const cut = await sizes(store, taken.chunks)
      assert.equal(cut[0], (await readFile(copy.file)).indexOf(0x0a) + 1, `write ${write}: the head alone first`)
      const firstFine = cut.findIndex((size, index) => index > 0 && size <= FINE_MOST)
      if (firstFine !== -1) assert.ok(cut.slice(firstFine).every((size) => size <= FINE_MOST), `write ${write}: no coarse chunk after a fine one (${cut})`)
      assert.ok(cut.slice(firstFine === -1 ? cut.length : firstFine).reduce((sum, size) => sum + size, 0) < 64 * 1024, `write ${write}: less than a coarse chunk's most is cut finely`)
    }
    const cut = await sizes(store, (await newest(store)).chunks)
    assert.ok(cut.filter((size) => size > FINE_MOST).length >= 2, `a copy of ${copy.lines.length} lines has coarse chunks (${cut})`)
    await store.close()
    await whole.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a copy a build before cut with its head is read whole once, then taken by what changed", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-before-"))
  try {
    const copy = new Copy(folder)
    // A build before: the same store, cutting a copy as any file.
    const before = openStore(folder, "store", { newestOnly: true, fileDigests: false })
    for (let write = 0; write < 30; write++) await copy.write(before, 3)
    const cutBefore = await sizes(before, (await newest(before)).chunks)
    assert.ok(cutBefore[0] > (await readFile(copy.file)).indexOf(0x0a) + 1, "the build before cut the head with the body")
    await before.close()

    const store = openStore(folder, "store", COPIES)
    const whole = openStore(folder, "whole", COPIES)
    for (let write = 0; write < 10; write++) {
      const was = { ...rewrites }
      await copy.write(store, 2)
      await whole.capture({ harness: HARNESS, nativeId: NATIVE, home: copy.root, records: { roots: [{ name: COPY, path: copy.root }], files: [copy.file], databases: [] } })
      const taken = await newest(store)
      assert.ok(taken.bytes.equals(await readFile(copy.file)), `write ${write}: the version is the copy`)
      assert.equal(taken.chunks, (await newest(whole)).chunks, `write ${write}: cut as a copy`)
      // The first write after finds the head cut with the body and reads the copy whole; each after it, what changed.
      assert.deepEqual([rewrites.taken - was.taken, rewrites.whole - was.whole], write === 0 ? [0, 1] : [1, 0], `write ${write}`)
    }
    assert.deepEqual(await store.verify(), [])
    await store.close()
    await whole.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a copy cut as a copy goes up, and a store that does or doesn't cut copies so pulls, reads and restores it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-crossing-"))
  try {
    const remote = new MemoryRemote("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    const up = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    for (let write = 0; write < 60; write++) {
      await copy.write(store, 2)
      if (write % 7 === 6) await up.push(HARNESS, NATIVE)
    }
    await up.push(HARNESS, NATIVE)
    const written = await readFile(copy.file)

    // A build before, and a new one: each pulls the copy, reads it back and restores it as it was written.
    for (const [name, options] of [["before", { newestOnly: true }], ["after", { newestOnly: true, copyLayout: true }]]) {
      const other = openStore(folder, name, options)
      const down = new RecordSync(other, remote, { soleWriter: true })
      assert.ok((await down.pull(HARNESS, NATIVE, { remoteOwns: true })).versions >= 1, `${name}: pulled`)
      assert.ok((await newest(other)).bytes.equals(written), `${name}: reads the copy as written`)
      const home = join(folder, `home-${name}`)
      const report = await other.restore({ harness: HARNESS, nativeId: NATIVE, home, roots: [{ name: COPY, path: join(home, "files") }] })
      assert.deepEqual(report.diverged, [], name)
      assert.ok((await readFile(join(home, "files", HARNESS, "a.copy"))).equals(written), `${name}: restores the copy as written`)
      assert.deepEqual(await other.verify(), [], name)
      await other.close()
    }
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

/**
 * An account whose next `holding` pushes wait at the door until each is let in (`go`) or turned away (`fail`), so a
 * capture or another push can run while one waits.
 */
class Gated extends MemoryRemote {
  holding = 0
  /** The pushes waiting, oldest first; one let in or turned away leaves it. */
  waiting = []
  #arriving = []
  async #door() {
    this.holding -= 1
    const decided = new Promise((go, fail) => {
      const door = {
        go: () => this.waiting.splice(this.waiting.indexOf(door), 1) && go(),
        fail: () => this.waiting.splice(this.waiting.indexOf(door), 1) && fail(new Error("offline")),
      }
      this.waiting.push(door)
    })
    for (const resolve of this.#arriving.splice(0)) resolve()
    return decided
  }
  async pushWith(bundle, pack) {
    if (this.holding > 0) await this.#door()
    return super.pushWith(bundle, pack)
  }
  async push(bundle) {
    if (this.holding > 0) await this.#door()
    return super.push(bundle)
  }
  /** Resolves once `count` pushes wait. */
  async arrived(count = 1) {
    while (this.waiting.length < count) await new Promise((resolve) => this.#arriving.push(resolve))
  }
}

/** A push of the copy that waits at the account's door, and is through it once let in or turned away. */
async function heldPush(sync, remote) {
  remote.holding += 1
  const waited = remote.waiting.length
  const push = sync.push(HARNESS, NATIVE).then((report) => ({ report }), (error) => ({ error }))
  await remote.arrived(waited + 1)
  return { push, door: remote.waiting[waited] }
}

test("a push that fails keeps no version the account didn't take, once a capture supersedes it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-failed-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 3)
    await sync.push(HARNESS, NATIVE)
    /** A push that fails, with a capture while it waits and another after it. */
    const failedPush = async (where) => {
      await copy.write(store, 3)
      const { push, door } = await heldPush(sync, remote)
      await copy.write(store, 3)
      door.fail()
      assert.equal((await push).error?.message, "offline", `${where}: the push's own error`)
      await copy.write(store, 3)
      assert.ok(versionsHeld(store).length <= 2, `${where}: the account's version and the newest, not the one the push carried (${versionsHeld(store)})`)
    }
    for (let round = 0; round < 5; round++) {
      await failedPush(`round ${round}`)
      await sync.push(HARNESS, NATIVE)
      assert.equal(versionsHeld(store).length, 1, `round ${round}: once the account holds the newest, only it (${versionsHeld(store)})`)
    }
    // Every push failing for twenty writes: still the account's version and the newest.
    for (let write = 0; write < 20; write++) await failedPush(`failure ${write}`)
    await sync.push(HARNESS, NATIVE)
    assert.equal(versionsHeld(store).length, 1, `${versionsHeld(store)}`)
    assert.ok((await newest(store)).bytes.equals(await readFile(copy.file)))
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a push that fails with no capture meanwhile keeps the copy's newest version, which it carried", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-head-kept-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await sync.push(HARNESS, NATIVE)
    await copy.write(store, 3)
    const { push, door } = await heldPush(sync, remote)
    door.fail()
    assert.equal((await push).error?.message, "offline")
    assert.deepEqual(versionsHeld(store), [0, 1], "the account's version and the newest")
    assert.ok((await newest(store)).bytes.equals(await readFile(copy.file)))
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("two pushes of a copy to one account at once: the one that fails first keeps what the other carries", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-overlap-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    // Two syncs of one store to one account, as the copies' uploads are when a link is renewed under a push.
    const first = new RecordSync(store, remote, { soleWriter: true })
    const second = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await first.push(HARNESS, NATIVE)
    await copy.write(store, 3)
    const carried = versionsHeld(store).at(-1)
    const failing = await heldPush(first, remote)
    const taken = await heldPush(second, remote)
    await copy.write(store, 3)
    failing.door.fail()
    assert.equal((await failing.push).error?.message, "offline")
    assert.ok(versionsHeld(store).includes(carried), `the version the other push carries stays (${versionsHeld(store)})`)
    taken.door.go()
    assert.ok((await taken.push).report, "the other push went through")
    await copy.write(store, 3)
    await first.push(HARNESS, NATIVE)
    assert.equal(versionsHeld(store).length, 1, `${versionsHeld(store)}`)
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a version a push carried when the store closed goes at the copy's next capture, and the account's stays", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-closed-"))
  try {
    let store = openStore(folder, "store", COPIES)
    const remote = new Gated("account/devices/d1/copies")
    const warned = []
    const sync = new RecordSync(store, remote, { soleWriter: true, log: (level, message) => level === "warn" && warned.push(message) })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await sync.push(HARNESS, NATIVE)
    await copy.write(store, 3)
    // Quitting as `ReadingCopies.stop` does: the store closes while a push waits, after a capture superseded what it carried.
    const { push, door } = await heldPush(sync, remote)
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "the account's version, the one the push carries, and the newest")
    const closing = store.close()
    door.fail()
    assert.equal((await push).error?.message, "offline", "the push's own error, not the closed store's")
    assert.deepEqual(warned, [], "a closed store has nothing to let go of")
    await closing
    store = openStore(folder, "store", COPIES)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "nothing let go of the version the push carried")
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 3], "the account's version, whose chunks a push leaves out, and the newest")
    assert.ok((await newest(store)).bytes.equals(await readFile(copy.file)))
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a push whose store can't let go of what it carried keeps its own outcome", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-let-go-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const remote = new MemoryRemote("account/devices/d1/copies")
    const warned = []
    const sync = new RecordSync(store, remote, { soleWriter: true, log: (level, message) => level === "warn" && warned.push(message) })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    store.pushEnded = () => Promise.reject(new Error("disk full"))
    const report = await sync.push(HARNESS, NATIVE)
    assert.ok(report.versions >= 1, "the push the account took is reported taken")
    assert.equal(warned.length, 1, "and the failure to let go is logged")
    delete store.pushEnded
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a push a gap sends again under its own pin lets go of it once", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-gap-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const remote = new MemoryRemote("account/devices/d1/copies")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await sync.push(HARNESS, NATIVE)
    // The account lost the copy: the next push is refused for a gap and goes again whole, a second export.
    Object.assign(remote, { units: new Map(), versions: [] })
    await copy.write(store, 3)
    await sync.push(HARNESS, NATIVE)
    assert.equal(remote.versions.length, 1, "the account holds the copy again")
    assert.equal(store.pushing.size, 0, "no pin outlives the push")
    await copy.write(store, 3)
    await sync.push(HARNESS, NATIVE)
    assert.equal(versionsHeld(store).length, 1, `${versionsHeld(store)}`)
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a push's end judges what it carried in the store's turn, as the store stands then", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-judged-"))
  try {
    // A capture that waits in its turn, after its commit, while `paused` is set.
    let paused = null
    let reached = () => {}
    const store = openStore(folder, "store", { ...COPIES, step: async (step) => {
      if (step !== "committed" || !paused) return
      reached()
      await paused
    } })
    const remote = new Gated("account/devices/d1/copies")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    const { push, door } = await heldPush(sync, remote)
    await copy.write(store, 3)
    // The store's turn taken by a capture; the push ends meanwhile, and its end waits for the turn.
    let resume
    paused = new Promise((resolve) => (resume = resolve))
    const inTurn = new Promise((resolve) => (reached = resolve))
    const capturing = copy.write(store, 3)
    await inTurn
    const ending = new Promise((resolve) => {
      const pushEnded = store.pushEnded.bind(store)
      store.pushEnded = (pin) => {
        const ended = pushEnded(pin)
        resolve()
        return ended
      }
    })
    door.fail()
    await ending
    // Before its turn comes, another push carries the version: judged in the turn, it stays.
    const db = new DatabaseSync(join(folder, "store", "records.sqlite"), { readOnly: true })
    const unit = db.prepare("SELECT id FROM units").get().id
    db.close()
    const other = await store.pushPin()
    other.carried.set(unit, 0)
    store.pushing.add(other)
    paused = null
    resume()
    await capturing
    assert.equal((await push).error?.message, "offline")
    assert.deepEqual(versionsHeld(store), [0, 2], "the version the other push carries, and the newest")
    await store.pushEnded(other)
    delete store.pushEnded
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a chunk list's index finds exactly the hashes it names, however alike their first bytes", () => {
  const hash = (name) => createHash("sha256").update(name).digest()
  // Hashes that share their first six bytes with another and differ after: the index's first look matches them.
  const alike = (base, last) => Buffer.concat([base.subarray(0, 31), Buffer.from([last])])
  const named = Array.from({ length: 300 }, (_, each) => hash(`named ${each}`))
  const twin = hash("twin")
  named.push(twin, alike(twin, twin[31] ^ 1), named[7])
  const index = new ChunkListIndex(Buffer.concat(named))
  const others = [...Array.from({ length: 300 }, (_, each) => hash(`other ${each}`)), alike(twin, twin[31] ^ 2), alike(named[3], named[3][31] ^ 1)]
  const list = Buffer.concat([...others, ...named])
  const expected = new Set(named.map((each) => each.toString("hex")))
  for (let at = 0; at < list.length; at += 32) assert.equal(index.has(list, at), expected.has(list.subarray(at, at + 32).toString("hex")), `the hash at ${at}`)
})

test("a chunk list that names one hash many times is indexed as quickly as any, and as exactly", () => {
  const hash = (name) => createHash("sha256").update(name).digest()
  const once = hash("once")
  const repeated = hash("repeated")
  const twin = Buffer.concat([repeated.subarray(0, 31), Buffer.from([repeated[31] ^ 1])])
  const list = Buffer.concat([once, ...Array.from({ length: 20_000 }, () => repeated), twin, ...Array.from({ length: 20_000 }, () => twin)])
  const started = performance.now()
  const index = new ChunkListIndex(list)
  const ms = performance.now() - started
  assert.ok(ms < 250, `20,000 repeats of a hash and of its twin indexed in ${ms.toFixed(0)} ms`)
  const asked = Buffer.concat([once, repeated, twin, hash("other"), Buffer.concat([repeated.subarray(0, 31), Buffer.from([repeated[31] ^ 2])])])
  assert.deepEqual([0, 32, 64, 96, 128].map((at) => index.has(asked, at)), [true, true, true, false, false])
})

/** A copy's store as a build that kept every version left it: `count` versions, the account holding the `held`th. */
async function keptEvery(folder, copy, remote, count, held) {
  const store = openStore(folder, "store", { fileDigests: false, copyLayout: true })
  const sync = new RecordSync(store, remote, { soleWriter: true })
  for (let each = 0; each < count; each++) {
    await copy.write(store, 1)
    if (each === held) await sync.push(HARNESS, NATIVE)
  }
  await store.close()
  const db = new DatabaseSync(join(folder, "store", "records.sqlite"))
  db.prepare("DELETE FROM meta WHERE key = 'superseded'").run()
  db.close()
}

test("the versions a build before kept go once, a turn at a time, and not what a push carries or the account holds", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-backlog-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const copy = new Copy(folder)
    await keptEvery(folder, copy, remote, 140, 20)
    let store = openStore(folder, "store", COPIES)
    assert.equal(versionsHeld(store).length, 140, "every version a build before kept")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    // A push carrying the newest while the sweep runs, and a capture that supersedes it.
    const { push, door } = await heldPush(sync, remote)
    await copy.write(store, 1)
    let turned = 0
    let ticking = true
    const tick = () => ticking && (turned += 1, setImmediate(tick))
    setImmediate(tick)
    const backlog = await store.supersedeBacklog()
    ticking = false
    assert.deepEqual(versionsHeld(store), [20, 139, 140], "the account's, the one the push carries, and the newest")
    assert.ok(backlog.versions >= 130, `${backlog.versions} dropped`)
    assert.ok(turned >= 2, `the loop turned between the sweep's turns (${turned})`)
    door.go()
    assert.ok((await push).report, "the push went through")
    assert.deepEqual(await store.supersedeBacklog(), { versions: 0, units: 0, ms: 0 }, "once in a store")
    await store.close()
    const swept = new DatabaseSync(join(folder, "store", "records.sqlite"), { readOnly: true })
    assert.equal(swept.prepare("SELECT value FROM meta WHERE key = 'superseded'").get()?.value, "all", "swept to its end, never walked again")
    swept.close()
    store = openStore(folder, "store", COPIES)
    store.supersede = () => assert.fail("a store swept to its end is walked again")
    assert.deepEqual(await store.supersedeBacklog(), { versions: 0, units: 0, ms: 0 }, "and once for good")
    delete store.supersede
    assert.ok((await newest(store)).bytes.equals(await readFile(copy.file)))
    assert.deepEqual(await store.verify(), [])
    await store.close()

    // A store this build makes has nothing to catch up on.
    const fresh = openStore(folder, "fresh", COPIES)
    const marked = new DatabaseSync(join(folder, "fresh", "records.sqlite"), { readOnly: true })
    assert.equal(marked.prepare("SELECT value FROM meta WHERE key = 'superseded'").get()?.value, "all")
    marked.close()
    await fresh.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a sweep cut short isn't noted swept, and the next goes on to the end", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-cut-short-"))
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 60, 5)
    const store = openStore(folder, "store", COPIES)
    // The second of the sweep's turns fails, after the first committed what it dropped.
    let drops = 0
    store.dropVersion = function (...args) {
      if ((drops += 1) > 16) throw new Error("disk full")
      return Object.getPrototypeOf(this).dropVersion.apply(this, args)
    }
    await assert.rejects(store.supersedeBacklog(), /disk full/)
    const mark = () => {
      const db = new DatabaseSync(join(folder, "store", "records.sqlite"), { readOnly: true })
      try {
        return db.prepare("SELECT value FROM meta WHERE key = 'superseded'").get()?.value
      } finally {
        db.close()
      }
    }
    assert.equal(mark(), undefined, "not noted swept")
    assert.equal(versionsHeld(store).length, 60 - 16, "what the first turn dropped is gone")
    delete store.dropVersion
    const rest = await store.supersedeBacklog()
    assert.equal(rest.versions, 60 - 16 - 2, `the rest dropped (${rest.versions})`)
    assert.deepEqual(versionsHeld(store), [5, 59], "the account's and the newest")
    assert.equal(mark(), "all", "noted swept once at its end")
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a capture judges the four versions before it, the newest first, however many below it are kept", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-judged-four-"))
  try {
    let store = openStore(folder, "store", COPIES)
    const copy = new Copy(folder)
    const pushTo = (name) => new RecordSync(store, new MemoryRemote(`account/devices/${name}/copies`), { soleWriter: true }).push(HARNESS, NATIVE)
    await copy.write(store, 40)
    await pushTo("a")
    await copy.write(store, 3)
    await pushTo("b")
    // The third version carried by a push still waiting when the store closes: a version kept that nothing holds after.
    const gated = new Gated("account/devices/c/copies")
    await copy.write(store, 3)
    const { push, door } = await heldPush(new RecordSync(store, gated, { soleWriter: true }), gated)
    await copy.write(store, 3)
    await pushTo("d")
    await copy.write(store, 3)
    await pushTo("e")
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 1, 2, 3, 4, 5], "each held by an account but the one a push carries and the newest")
    const closing = store.close()
    door.fail()
    await push
    await closing
    store = openStore(folder, "store", COPIES)
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 1, 3, 4, 6], "the one before and the one four below dropped; the accounts' kept, and those past four not judged")
    assert.ok((await newest(store)).bytes.equals(await readFile(copy.file)))
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

/** `records supersede` from a terminal, as `tsx` runs it, against the store in `store`. */
const recordsSupersede = (store) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url))
  return new Promise((done) => execFile(join(root, "node_modules", ".bin", "tsx"), ["scripts/records.ts", "--store", store, "supersede"], { cwd: root }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr })))
}

test("a host whose captures stored no chunk holds its lock while its push carries a version, and records supersede refuses", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-unlocked-"))
  try {
    const root = join(folder, "files")
    const file = join(root, HARNESS, "a.copy")
    const line = (n) => `${JSON.stringify({ n, text: words(n + 1)(40) })}\n`
    const content = (lines, stamp) => `${JSON.stringify({ copy: 1, harness: HARNESS, nativeId: NATIVE, total: lines, stamp })}\n${Array.from({ length: lines }, (_, n) => line(n)).join("")}`
    const capture = async (store, text) => {
      await mkdir(join(root, HARNESS), { recursive: true })
      await writeFile(file, text)
      return store.capture({ harness: HARNESS, nativeId: NATIVE, home: root, records: { roots: [{ name: COPY, path: root }], files: [file], databases: [] } })
    }
    const before = content(40, "a")
    const remote = new Gated("account/devices/d1/copies")
    // The host's last run: the first version pushed, the second captured and not pushed yet.
    let store = openStore(folder, "store", COPIES)
    await capture(store, before)
    await new RecordSync(store, remote, { soleWriter: true }).push(HARNESS, NATIVE)
    await capture(store, content(43, "b"))
    await store.close()
    // This run: its push carries the second and waits; the copy goes back to bytes the store holds every chunk of.
    store = openStore(folder, "store", COPIES)
    const { push, door } = await heldPush(new RecordSync(store, remote, { soleWriter: true }), remote)
    assert.equal((await capture(store, before)).newChunks, 0, "a capture that stores no chunk")
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "the account's version, the one the push carries, and the newest")
    const refused = await recordsSupersede(join(folder, "store"))
    assert.equal(refused.code, 1, `refused: ${refused.stdout}${refused.stderr}`)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "nothing dropped")
    door.go()
    assert.ok((await push).report)
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a sweep from outside a host stops at its next turn once the host opens the store", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-mid-sweep-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const copy = new Copy(folder)
    await keptEvery(folder, copy, remote, 40, 0)
    // The terminal's sweep, asking before each turn whether a host holds the store, as `records supersede` does.
    const terminal = openStore(folder, "store", COPIES)
    let host
    let pushing
    let asked = 0
    const watch = terminal.ownersWatch()
    const held = watch.held.bind(watch)
    watch.held = async () => {
      // After the sweep's first turn, a host opens: its push carries the newest version, and a capture supersedes it.
      if ((asked += 1) === 2) {
        host = openStore(folder, "store", COPIES)
        pushing = await heldPush(new RecordSync(host, remote, { soleWriter: true }), remote)
        await copy.write(host, 1)
      }
      return held()
    }
    const swept = await terminal.supersede({ watch })
    assert.equal(swept.stopped?.standing, "held", "stopped at the turn after the host opened")
    assert.equal(swept.versions, 16, "one turn's drops")
    const kept = versionsHeld(host)
    assert.ok(kept.includes(39) && kept.includes(40), `the version the push carries and the newest stay (${kept})`)
    await terminal.close()
    pushing.door.go()
    assert.ok((await pushing.push).report)
    assert.deepEqual(await host.verify(), [])
    await host.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a sweep from outside a host stops in its turn when the host pins after the turn's check, its capture holding the store", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-in-turn-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const copy = new Copy(folder)
    await keptEvery(folder, copy, remote, 5, 0)
    const terminal = openStore(folder, "store", COPIES)
    // A host whose capture waits in its write transaction, once `gated`, until let go.
    let gated = false
    let reached
    let release
    const reaching = new Promise((resolve) => (reached = resolve))
    const gate = new Promise((resolve) => (release = resolve))
    const host = openStore(folder, "store", { ...COPIES, step: async (step) => {
      if (!gated || step !== "versioned") return
      reached()
      await gate
    } })
    let pushing
    let capturing
    let asked = 0
    const watch = terminal.ownersWatch()
    const held = watch.held.bind(watch)
    watch.held = async () => {
      const answer = await held()
      // Just after the turn's check answered: the host's push takes its lock and pins the newest version, and its
      // capture superseding it holds the store's write lock, so the turn waits for it to commit.
      if ((asked += 1) === 1) {
        pushing = await heldPush(new RecordSync(host, remote, { soleWriter: true }), remote)
        gated = true
        capturing = copy.write(host, 1)
        await reaching
        setTimeout(release, 300)
      }
      return answer
    }
    const swept = await terminal.supersede({ watch })
    await capturing
    assert.equal(swept.stopped?.standing, "held", "stopped in the turn, before dropping anything")
    assert.equal(swept.versions, 0)
    assert.deepEqual(versionsHeld(host), [0, 4, 5], "the account's version, the one the push carries, and the newest")
    await terminal.close()
    pushing.door.go()
    assert.ok((await pushing.push).report)
    assert.deepEqual(await host.verify(), [])
    await host.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("supersedeOutside stops at whichever step a host opens the store before: a turn, the repack or the vacuum", async () => {
  const { supersede, repack, serially } = RecordStore.prototype
  for (const at of ["turn", "repack", "vacuum"]) {
    const folder = await mkdtemp(join(tmpdir(), `mako-copy-chunks-outside-${at}-`))
    let host
    let pushing
    try {
      const remote = new Gated("account/devices/d1/copies")
      const copy = new Copy(folder)
      await keptEvery(folder, copy, remote, 40, 0)
      // A host opens: its push carries the newest version, and a capture supersedes it.
      const opens = async () => {
        host = openStore(folder, "store", COPIES)
        pushing = await heldPush(new RecordSync(host, remote, { soleWriter: true }), remote)
        await copy.write(host, 1)
      }
      let sweeping = null
      let turns = 0
      RecordStore.prototype.supersede = async function (...args) {
        sweeping = this
        const swept = await supersede.apply(this, args)
        sweeping = null
        if (at === "repack") await opens()
        return swept
      }
      RecordStore.prototype.serially = async function (...args) {
        if (at === "turn" && this === sweeping && (turns += 1) === 2) await opens()
        return serially.apply(this, args)
      }
      RecordStore.prototype.repack = async function (...args) {
        const report = await repack.apply(this, args)
        if (at === "vacuum") await opens()
        return report
      }
      const done = await supersedeOutside(join(folder, "store"), { vacuum: true })
      Object.assign(RecordStore.prototype, { supersede, repack, serially })
      assert.equal(done.stopped?.standing, "held", `${at}: stopped`)
      assert.equal(done.swept?.stopped?.standing, at === "turn" ? "held" : undefined, `${at}: the sweep stopped only at a turn`)
      assert.equal(done.repack !== null, at === "vacuum", `${at}: repacked only before the host opened`)
      assert.equal(done.vacuum, null, `${at}: no vacuum while the host holds the store`)
      const kept = versionsHeld(host)
      assert.ok(kept.includes(39) && kept.includes(40), `${at}: the version the push carries and the newest stay (${kept})`)
      pushing.door.go()
      assert.ok((await pushing.push).report)
      assert.deepEqual(await host.verify(), [])
    } finally {
      Object.assign(RecordStore.prototype, { supersede, repack, serially })
      await host?.close()
      await rm(folder, { recursive: true, force: true })
    }
  }
})

test("a push whose store can't hold its owner's lock still keeps what it carries from the store's own captures", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-no-lock-"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await sync.push(HARNESS, NATIVE)
    // As where no local socket can be made, or a Linux lock's name file can't be: the lock is never held.
    store.owner.locked = async () => false
    await copy.write(store, 3)
    const { push, door } = await heldPush(sync, remote)
    assert.equal(store.pushing.size, 1, "a pin all the same")
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "a capture meanwhile keeps what the push carries")
    door.go()
    assert.ok((await push).report, "the push goes through")
    // The next push subtracts what the account took: it sends the new lines, not the copy again.
    await copy.write(store, 3)
    const before = remote.bytes
    await sync.push(HARNESS, NATIVE)
    const sent = remote.bytes - before
    const whole = (await readFile(copy.file)).length
    assert.ok(sent * 4 < whole, `the next push sent ${sent} bytes of a ${whole}-byte copy`)
    assert.deepEqual(await store.verify(), [])
    delete store.owner.locked
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a store whose close fails still lets go of its owner's lock", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-close-fails-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const other = openStore(folder, "store", COPIES)
    assert.ok(await store.pushPin(), "a pin, with its owner's lock")
    assert.equal((await other.heldElsewhere())?.standing, "held")
    const close = store.packs.close.bind(store.packs)
    store.packs.close = async () => {
      await close()
      throw new Error("disk gone")
    }
    await assert.rejects(store.close(), /disk gone/)
    assert.equal(await other.heldElsewhere(), null, "the lock is let go of all the same")
    await other.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a lock file a crashed host left neither stops supersedeOutside before its sweep nor in a turn", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-stale-"))
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 40, 0)
    // The lock file of an owner whose process ended without letting go: nothing holds it.
    await mkdir(join(folder, "store", "owners"), { recursive: true })
    await writeFile(join(folder, "store", "owners", `${createHash("sha256").update("crashed").digest("hex").slice(0, 36)}.lock`), "")
    const done = await supersedeOutside(join(folder, "store"))
    assert.equal(done.stopped, null, "not stopped by a lock its owner left")
    assert.equal(done.swept?.versions, 38, "every superseded version dropped")
    assert.ok(done.repack?.ran, "and the store repacked")
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a lock a crash left half taken on macOS is cleared once its process is gone, and one still being taken is left", { skip: process.platform !== "darwin" && "only macOS takes a lock under a taking name" }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-taking-"))
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 40, 0)
    const owners = join(folder, "store", "owners")
    await mkdir(owners, { recursive: true })
    const exited = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" })
      child.once("error", reject)
      child.once("exit", () => resolve(child.pid))
    })
    const crashed = `${createHash("sha256").update("crashed").digest("hex").slice(0, 36)}`
    const taking = `${createHash("sha256").update("taking").digest("hex").slice(0, 36)}`
    await writeFile(join(owners, `${crashed}.lock`), "")
    await writeFile(takingPath(join(folder, "store"), crashed, exited), "")
    await writeFile(takingPath(join(folder, "store"), taking), "")
    const done = await supersedeOutside(join(folder, "store"))
    assert.equal(done.stopped, null, "a taking file stops nothing")
    assert.deepEqual((await readdir(owners)).sort(), [basename(takingPath(join(folder, "store"), taking))], "the crashed owner's lock and taking file cleared; a running process's taking file kept")
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("what stopped records supersede is said with the one thing that lets it run", () => {
  const path = "/Users/someone/.mako/records/copies/store/owners/a.lock"
  assert.match(stoppedText({ path, standing: "held" }, "darwin"), /^A running Mako has this store open .*Quit Mako and run this again$/)
  assert.match(stoppedText({ path, standing: "unknown" }, "darwin"), /^Nothing dropped: this account can't open .*Run this as the account that runs Mako$/)
  assert.match(stoppedText({ path, standing: "unknown" }, "linux"), /^Nothing dropped: this process can't make a local socket .*Run this outside it$/)
})

test("records supersede refuses a store a running host holds, and drops nothing a push of its carries", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-refused-"))
  const supersede = () => recordsSupersede(join(folder, "store"))
  try {
    const remote = new Gated("account/devices/d1/copies")
    const store = openStore(folder, "store", COPIES)
    const sync = new RecordSync(store, remote, { soleWriter: true })
    const copy = new Copy(folder)
    await copy.write(store, 40)
    await sync.push(HARNESS, NATIVE)
    await copy.write(store, 3)
    const { push, door } = await heldPush(sync, remote)
    await copy.write(store, 3)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "the account's version, the one the push carries, and the newest")
    const owners = join(folder, "store", "owners")
    const locks = (await readdir(owners)).filter((name) => name.endsWith(".lock"))
    assert.deepEqual(await Promise.all(locks.map((name) => probeLock(join(owners, name)))), ["held"], "the host's captures hold its owner's lock")
    const refused = await supersede()
    assert.equal(refused.code, 1, `refused: ${refused.stdout}${refused.stderr}`)
    assert.match(refused.stderr, /running Mako/)
    assert.deepEqual(versionsHeld(store), [0, 1, 2], "nothing dropped")
    door.go()
    assert.ok((await push).report)
    await store.close()
    const swept = await supersede()
    assert.equal(swept.code, 0, `once the host closed: ${swept.stdout}${swept.stderr}`)
    const after = openStore(folder, "store", COPIES)
    assert.deepEqual(versionsHeld(after), [1, 2], "the one the push took, which the account holds now, and the newest")
    assert.deepEqual(await after.verify(), [])
    await after.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("the copies' store drops what a build before kept after its first look", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-first-look-"))
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 12, 4)
    const views = { view: async () => null, stamp: () => null, translator: () => "t-1" }
    const copies = new ReadingCopies(folder, views, () => {}, { remote: () => new MemoryRemote("account/devices/d1/copies") })
    copies.scope({ sessions: [], paused: false })
    copies.link({ id: "d1", base: "https://cloud.test/v1/devices/d1/records", authorization: "Bearer a" })
    await copies.settled()
    copies.stop()
    const store = openStore(folder, "store", COPIES)
    assert.deepEqual(versionsHeld(store), [4, 11], "the account's version, whose chunks a push leaves out, and the newest")
    assert.deepEqual(await store.verify(), [])
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("the copies' store tries its backlog once an open, and one that fails keeps no repack from its turn", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-backlog-fails-"))
  const { supersedeBacklog, repack } = RecordStore.prototype
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 4, 1)
    const tried = { backlog: 0, repack: 0 }
    RecordStore.prototype.supersedeBacklog = async function () {
      tried.backlog += 1
      throw new Error("disk full")
    }
    RecordStore.prototype.repack = function (...args) {
      tried.repack += 1
      return repack.apply(this, args)
    }
    const warned = []
    const views = { view: async () => null, stamp: () => null, translator: () => "t-1" }
    const copies = new ReadingCopies(folder, views, (level, message) => level === "warn" && warned.push(message), { remote: () => new MemoryRemote("account/devices/d1/copies") })
    copies.scope({ sessions: [], paused: false })
    copies.link({ id: "d1", base: "https://cloud.test/v1/devices/d1/records", authorization: "Bearer a" })
    await copies.settled()
    for (let look = 0; look < 3; look++) {
      copies.scope({ sessions: [], paused: false })
      await copies.settled()
    }
    copies.stop()
    assert.equal(tried.backlog, 1, "tried once while the store stayed open")
    assert.deepEqual(warned, ["copies' superseded versions couldn't be dropped"], "and said once")
    assert.equal(tried.repack, 1, "the day's repack ran all the same")
  } finally {
    Object.assign(RecordStore.prototype, { supersedeBacklog, repack })
    await rm(folder, { recursive: true, force: true })
  }
})

test("the copies' store a newer build raised is neither swept nor repacked", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-raised-"))
  const { supersedeBacklog, repack } = RecordStore.prototype
  try {
    const copy = new Copy(folder)
    await keptEvery(folder, copy, new MemoryRemote("account/devices/d1/copies"), 4, 1)
    const db = new DatabaseSync(join(folder, "store", "records.sqlite"))
    writeStoreFormat(db, "meta", { writableBy: 99, readableBy: SCHEMA_VERSION }, "99.0.0")
    db.close()
    const tried = { backlog: 0, repack: 0 }
    RecordStore.prototype.supersedeBacklog = function (...args) {
      tried.backlog += 1
      return supersedeBacklog.apply(this, args)
    }
    RecordStore.prototype.repack = function (...args) {
      tried.repack += 1
      return repack.apply(this, args)
    }
    const warned = []
    const views = { view: async () => null, stamp: () => null, translator: () => "t-1" }
    const copies = new ReadingCopies(folder, views, (level, message) => level === "warn" && warned.push(message), { remote: () => new MemoryRemote("account/devices/d1/copies") })
    copies.scope({ sessions: [], paused: false })
    copies.link({ id: "d1", base: "https://cloud.test/v1/devices/d1/records", authorization: "Bearer a" })
    await copies.settled()
    copies.stop()
    assert.deepEqual(tried, { backlog: 0, repack: 0 }, "a store this build only reads is left as it is")
    assert.deepEqual(warned, [], "with nothing to say about it")
    const raised = openStore(folder, "store", COPIES)
    assert.equal(raised.access, "read")
    assert.equal(await raised.pushPin(), undefined, "and a push of it pins nothing, with no lock to be seen by")
    await raised.close()
  } finally {
    Object.assign(RecordStore.prototype, { supersedeBacklog, repack })
    await rm(folder, { recursive: true, force: true })
  }
})

test("an owner's lock that can't be asked about counts as held, and says so", { skip: process.platform !== "darwin" || process.getuid?.() === 0 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-unprobeable-"))
  try {
    const store = openStore(folder, "store", COPIES)
    assert.equal(await store.heldElsewhere(), null, "no other owner")
    const path = join(folder, "store", "owners", "another.lock")
    await mkdir(join(folder, "store", "owners"), { recursive: true })
    await writeFile(path, "")
    assert.equal(await store.heldElsewhere(), null, "a lock file its owner left is free")
    await chmod(path, 0o000)
    assert.deepEqual(await store.heldElsewhere(), { path, standing: "unknown" }, "one this account can't open may be held")
    await chmod(path, 0o600)
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a head up to a chunk's most is a chunk of its own and taken by what changed; a longer one is cut with the body", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-head-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const whole = openStore(folder, "whole", COPIES)
    const copy = new Copy(folder)
    const title = letters(5)
    // A head of exactly 64 KiB once padded: a header of 65,440 bytes takes 65,536 with its spaces and newline.
    const exact = 65_440 - Buffer.byteLength(JSON.stringify({ copy: 1, harness: HARNESS, nativeId: NATIVE, total: 0, stamp: "s0", title: "" }))
    const lengths = [60_000, exact, exact, 65_600, 66_000, 70_000, exact - 200, 64_000, 100]
    let headBefore = null
    const heads = new Set()
    for (let write = 0; write < lengths.length * 3; write++) {
      copy.title = title(lengths[Math.floor(write / 3)] - (write % 3))
      const was = { ...rewrites }
      await copy.write(store, 4)
      await captureWhole(whole, copy)
      const bytes = await readFile(copy.file)
      const head = bytes.indexOf(0x0a) + 1
      const taken = await newest(store)
      assert.ok(taken.bytes.equals(bytes), `write ${write} (a ${head}-byte head): the version is the copy`)
      assert.equal(taken.chunks, (await newest(whole)).chunks, `write ${write} (a ${head}-byte head): cut as the copy read whole`)
      const cut = await sizes(store, taken.chunks)
      assert.ok(Math.max(...cut) <= 64 * 1024, `write ${write}: no chunk past a chunk's most (${Math.max(...cut)})`)
      if (head <= 64 * 1024) assert.equal(cut[0], head, `write ${write}: a ${head}-byte head alone first`)
      // Taken by what changed only where both heads, the one before and this one, fit a chunk.
      if (write > 0) assert.equal(rewrites.taken - was.taken, headBefore <= 64 * 1024 && head <= 64 * 1024 ? 1 : 0, `write ${write}: a ${headBefore}-byte head, then a ${head}-byte one`)
      headBefore = head
      heads.add(head)
    }
    assert.ok(heads.has(64 * 1024) && [...heads].some((head) => head > 64 * 1024), `heads of exactly 64 KiB and past it (${[...heads]})`)
    await store.close()
    await whole.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a coarse chunk as short as a coarse cut makes is taken as coarse", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-chunks-shortest-"))
  try {
    const store = openStore(folder, "store", COPIES)
    const whole = openStore(folder, "whole", COPIES)
    const copy = new Copy(folder)
    // A first line whose bytes the coarse cut falls after at the first byte it may: 4,097 bytes from the head.
    const pick = letters(3)
    const prefix = '{"pad":"'
    let first
    for (let tries = 0; !first; tries++) {
      assert.ok(tries < 1_000_000, "a line the cut falls after at once")
      const line = Buffer.from(`${prefix}${"p".repeat(4097 - prefix.length - 14)}${pick(14)}${"q".repeat(1000)}"}\n`)
      if (new Chunker().push(line.subarray(0, 4097)).some((chunk) => chunk.length === 4097)) first = line
    }
    copy.lines.push(first)
    await copy.write(store, 200)
    const cut = await sizes(store, (await newest(store)).chunks)
    assert.equal(cut[1], 4097, `the body's first chunk is the shortest a coarse cut makes (${cut.slice(0, 4)})`)
    assert.ok(cut.slice(2).some((size) => size > FINE_MOST), "and coarse chunks come after it")
    for (let write = 0; write < 5; write++) {
      const was = { ...rewrites }
      await copy.write(store, 2)
      await captureWhole(whole, copy)
      assert.equal(rewrites.taken - was.taken, 1, `write ${write}: taken by what changed`)
      assert.equal((await newest(store)).chunks, (await newest(whole)).chunks, `write ${write}: cut as the copy read whole`)
    }
    await store.close()
    await whole.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
