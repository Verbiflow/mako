import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { placeCopy, writeCopy } from "../dist/copy-writes.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { statRecord } from "../dist/record-files.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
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
  }
  async write(store, lines = 1) {
    await mkdir(join(this.root, HARNESS), { recursive: true })
    for (let each = 0; each < lines; each++) this.lines.push(Buffer.from(`${JSON.stringify({ n: this.lines.length, text: this.text(60) })}\n`))
    this.writes += 1
    const header = JSON.stringify({ copy: 1, harness: HARNESS, nativeId: NATIVE, total: this.lines.length, stamp: `s${this.writes}` })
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
