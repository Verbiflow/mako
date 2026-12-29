import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { copyHead, placeCopy, writeCopy } from "../dist/copy-writes.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { statRecord } from "../dist/record-files.js"
import { RecordStore } from "../dist/record-store.js"

/**
 * A reading copy written again only from its first changed byte (`writeCopy`), and captured hashing only what changed
 * (`RewrittenFile`): whatever changed, at its head, in its middle or at its end, the file is byte for byte the copy
 * written whole, and the version captured is the one a capture reading the whole file takes: its size, tail and chunk
 * list, and its bytes read back. The copies' store keeps no digest of a whole copy (`fileDigests`); a store that
 * does takes the same chunks, and the digest of the file.
 */

/** Seeded, so a failure can be run again. */
function random(seed) {
  let state = seed >>> 0 || 1
  return (below) => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % below
  }
}

// Each capture that took a writer's word: the chunks it cut, and the ones it took from the version before.
const taken = []
const storeRewritten = RecordStore.prototype.storeRewritten
RecordStore.prototype.storeRewritten = async function (...args) {
  const done = await storeRewritten.apply(this, args)
  if (done) taken.push(done)
  return done
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")

async function stored(store, harness, nativeId) {
  const [unit] = store.units(harness, nativeId)
  const parts = []
  for await (const part of store.content(harness, unit.key)) parts.push(part)
  return Buffer.concat(parts)
}

function head(store, harness, nativeId) {
  const bundle = store.exportSession(harness, nativeId)
  const version = bundle.units[0].versions.at(-1)
  return { kind: version.kind, size: version.size, digest: version.digest, tail: version.tail, chunks: version.chunks }
}

test("a copy written from its first changed byte, and captured hashing only what changed, is the copy written and captured whole", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-writes-"))
  const seed = Number(process.env.SEED ?? Date.now() % 1_000_000)
  const pick = random(seed)
  try {
    const root = join(folder, "files")
    const file = join(root, "claude", "a.copy")
    const temporary = `${file}.tmp`
    await mkdir(join(root, "claude"), { recursive: true })
    const options = { newestOnly: true, fileDigests: false, copyLayout: true }
    const store = new RecordStore(join(folder, "store"), new NativeStores(true, join(folder, "restored")), options)
    // The same file captured whole each time, into a store of its own: a capture that can't take the writer's word.
    const whole = new RecordStore(join(folder, "whole"), new NativeStores(true, join(folder, "restored-whole")), options)
    // And into a store that keeps digests, as every store did before: it reads the file whole, writer's word or not.
    const digested = new RecordStore(join(folder, "digested"), new NativeStores(true, join(folder, "restored-digested")), { newestOnly: true, copyLayout: true })
    const records = { roots: [{ name: "copy", path: root }], files: [file], databases: [] }
    const capture = (target, rewritten) => target.capture({ harness: "claude", nativeId: "a", home: root, records, ...rewritten && { rewritten } })

    // Entries of every size, a few larger than a chunk; text that compresses as a transcript's does.
    const entry = () => {
      const size = [40, 400, 3_000, 12_000, 90_000][pick(5)] + pick(500)
      return Buffer.from(JSON.stringify({ id: randomBytes(4).toString("hex"), text: randomBytes(Math.ceil(size / 2)).toString("hex").slice(0, size) }))
    }
    const entries = Array.from({ length: 400 }, entry)
    let title = "A Session"
    let stamp = 1
    const NEWLINE = Buffer.from("\n")

    const changes = {
      grow: () => entries.push(...Array.from({ length: 1 + pick(3) }, entry)),
      "last again": () => (entries[entries.length - 1] = entry()),
      "one in the middle": () => (entries[pick(entries.length)] = entry()),
      "the first": () => (entries[0] = entry()),
      "a byte in the middle": () => {
        const at = pick(entries.length)
        const bytes = Buffer.from(entries[at])
        bytes[2 + pick(bytes.length - 4)] = 0x61 + pick(26)
        entries[at] = bytes
      },
      shrink: () => entries.splice(entries.length - 1 - pick(3), 1 + pick(2)),
      "one taken out": () => entries.splice(pick(entries.length), 1),
      "one put in at the start": () => entries.unshift(entry()),
      "only the head": () => {},
      "a longer head": () => (title += "!"),
      "a shorter head": () => (title = title.slice(0, Math.max(1, title.length - 1 - pick(2)))),
    }
    const names = Object.keys(changes)
    let rewrittenTaken = 0
    let inPlace = 0
    let wholeBytes = 0
    for (let write = 0; write < 120; write++) {
      const name = write === 0 ? "grow" : names[pick(names.length)]
      changes[name]()
      // A stamp whose length moves now and then, as a file's time's digits do.
      stamp += 1 + pick(3) * 7
      const header = JSON.stringify({ copy: 1, harness: "claude", nativeId: "a", total: entries.length, stamp: `n:${stamp}`, at: 1_764_000_000_000 + write, title })
      const was = write === 0 ? null : (await readFile(file)).indexOf(0x0a) + 1
      const expected = Buffer.concat([copyHead(header, was), ...entries.flatMap((each) => [each, NEWLINE])])
      async function* slices() {
        for (let start = 0; start < entries.length; start += 64) yield entries.slice(start, start + 64).flatMap((each) => [each, NEWLINE])
      }
      const where = `write ${write}, ${name} (SEED=${seed})`
      const written = await writeCopy(file, temporary, header, slices())
      await placeCopy(file, temporary, written)
      const bytes = await readFile(file)
      assert.ok(bytes.equals(expected), `the copy written is the copy written whole: ${where}`)
      assert.equal(written.bytes, expected.length, where)
      if (written.inPlace) inPlace += 1
      // Padded, the head keeps its width while its header fits: a stamp, count or title a few bytes longer or shorter
      // is still written in place.
      assert.equal(written.inPlace, was !== null && Buffer.byteLength(header) < was, `written in place unless the header outgrew its head: ${where}`)
      assert.equal(JSON.parse(bytes.subarray(0, bytes.indexOf(0x0a)).toString()).stamp, `n:${stamp}`, where)
      const is = written.kept ? await statRecord(file) : null
      const rewritten = written.kept && is ? { path: file, ...written.kept, is } : undefined
      if (rewritten) {
        // What it says it kept is what the copy before held.
        assert.ok(rewritten.kept.from <= rewritten.kept.to && rewritten.kept.to <= expected.length, where)
        rewrittenTaken += 1
      }
      const report = await capture(store, rewritten)
      await capture(whole)
      const takenBefore = taken.length
      await capture(digested, rewritten)
      assert.equal(taken.length, takenBefore, `a store that keeps digests reads the file whole: ${where}`)
      wholeBytes += expected.length
      assert.deepEqual(head(store, "claude", "a"), head(whole, "claude", "a"), `the version is the one captured whole: ${where}`)
      assert.equal(head(store, "claude", "a").digest, null, where)
      assert.deepEqual({ ...head(digested, "claude", "a"), digest: null }, head(store, "claude", "a"), `the chunks a store with digests takes: ${where}`)
      assert.equal(head(digested, "claude", "a").digest, sha(expected), where)
      assert.ok((await stored(store, "claude", "a")).equals(expected), `the version reads back as the file: ${where}`)
      assert.ok(report.versions.length <= 1, where)
    }
    // The capture took most of them at their word, and only a few chunks of each were cut.
    assert.ok(taken.length >= 80, `captures took the writer's word (${taken.length})`)
    assert.ok(rewrittenTaken >= 100, `most writes said what they kept (${rewrittenTaken})`)
    assert.ok(inPlace >= 110, `writes after the first were written in place, whatever their header's length (${inPlace})`)
    assert.deepEqual(await store.verify(), [])
    await store.close()
    await whole.close()
    await digested.close()
    assert.ok(wholeBytes > 0)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a capture takes a writer's word on what it kept only for the file it last captured, and only as the writer left it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-writes-word-"))
  try {
    const root = join(folder, "files")
    const file = join(root, "claude", "b.copy")
    const temporary = `${file}.tmp`
    await mkdir(join(root, "claude"), { recursive: true })
    const store = new RecordStore(join(folder, "store"), new NativeStores(true, join(folder, "restored")), { newestOnly: true, fileDigests: false, copyLayout: true })
    const records = { roots: [{ name: "copy", path: root }], files: [file], databases: [] }
    const entries = Array.from({ length: 300 }, (_, n) => Buffer.from(JSON.stringify({ n, text: randomBytes(1500).toString("hex") })))
    const header = (n) => JSON.stringify({ copy: 1, stamp: `n:${n}` })
    const body = async function* () {
      yield entries.flatMap((each) => [each, Buffer.from("\n")])
    }
    const write = async (n) => {
      const written = await writeCopy(file, temporary, header(n), body())
      await placeCopy(file, temporary, written)
      return { path: file, ...written.kept, is: await statRecord(file) }
    }
    const capture = (rewritten) => store.capture({ harness: "claude", nativeId: "b", home: root, records, ...rewritten && { rewritten } })
    const check = async () => {
      const bytes = await readFile(file)
      assert.ok((await stored(store, "claude", "b")).equals(bytes))
      assert.equal(head(store, "claude", "b").digest, null)
    }
    await write(1)
    await capture()
    await check()

    // Written again while its capture never ran: the store's version isn't the file the writer found.
    entries[150] = Buffer.from('{"n":"changed"}')
    await write(2)
    entries.push(Buffer.from('{"n":"new"}'))
    const unseen = await write(3)
    const before = taken.length
    await capture(unseen)
    await check()
    assert.equal(taken.length, before, "read whole")

    // Changed after the writer left it, in place and as long, so its word on what it kept no longer holds.
    entries.push(Buffer.from('{"n":"newer"}'))
    const changed = await write(4)
    const bytes = await readFile(file)
    bytes[bytes.length - 40] ^= 1
    await writeFile(file, bytes)
    assert.equal((await stat(file)).size, changed.is.bytes)
    await capture(changed)
    await check()
    assert.equal(taken.length, before, "read whole")

    // Touched and not changed: read whole, and found unchanged by its chunks, without a digest to say so.
    const versions = store.exportSession("claude", "b").units[0].versions.length
    await utimes(file, new Date(), new Date(Date.now() + 5_000))
    const report = await capture()
    assert.equal(report.versions.length, 0, "no version for the same bytes")
    assert.equal(store.exportSession("claude", "b").units[0].versions.length, versions)
    await check()
    await store.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a copy's head: its header and spaces, as long as the head before while it fits, its own width once it doesn't", () => {
  const header = JSON.stringify({ copy: 1, stamp: "n:1795867090785.7002:" })
  const own = copyHead(header, null)
  assert.equal(own.length % 64, 0, "whole blocks")
  assert.ok(own.length >= header.length + 1 + 64, "with room to spare")
  assert.equal(own.at(-1), 0x0a)
  assert.deepEqual(JSON.parse(own.toString()), JSON.parse(header), "JSON with whitespace after it")
  assert.equal(copyHead(JSON.stringify({ copy: 1, stamp: "n:1795867090786:" }), own.length).length, own.length, "shorter: the width kept")
  assert.equal(copyHead(header.replace("7002", "70021234"), own.length).length, own.length, "longer within the spare: kept")
  // A copy from before the padding: the head it had is the width while it fits, and widened once it's outgrown.
  const legacy = header.length + 1
  assert.equal(copyHead(header.replace("7002", "7003"), legacy).length, legacy, "as long as the legacy head: in place")
  assert.equal(copyHead(header.replace("7002", "70"), legacy).toString(), `${header.replace("7002", "70")}  \n`)
  assert.equal(copyHead(`${header}x`, legacy).length, Math.ceil((legacy + 1 + 64) / 64) * 64, "outgrown: its own width")
  assert.equal(copyHead(header, legacy + 2000).length, own.length, "a head far wider than its header narrows")
  assert.throws(() => copyHead('{"a":"\n"}', null), /one line/)
})

test("a copy's body reaches the disk before the head that says it's current, in place or whole", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-writes-durable-"))
  const { open } = await import("node:fs/promises")
  const probe = await open(join(folder, "probe"), "w")
  const handle = Object.getPrototypeOf(probe)
  await probe.close()
  const { write, writev, datasync, truncate } = handle
  const steps = []
  handle.write = function (buffer, offset, length, position) {
    steps.push(position === 0 ? "head" : "body")
    return write.call(this, buffer, offset, length, position)
  }
  handle.writev = function (...args) {
    steps.push(args[1] === 0 ? "head" : "body")
    return writev.apply(this, args)
  }
  handle.truncate = function (...args) {
    steps.push("truncate")
    return truncate.apply(this, args)
  }
  handle.datasync = function () {
    steps.push("sync")
    return datasync.call(this)
  }
  try {
    const file = join(folder, "a.copy")
    const temporary = `${file}.tmp`
    const body = (lines) => (async function* () { yield lines.map((text) => Buffer.from(`${text}\n`)) })()
    const whole = await writeCopy(file, temporary, JSON.stringify({ stamp: "n:1" }), body(["one", "two"]))
    assert.equal(whole.inPlace, false)
    const beforeMove = steps.splice(0)
    assert.equal(beforeMove.at(-1), "sync", "written whole: on the disk before it's moved over the copy before")
    await placeCopy(file, temporary, whole)
    const inPlace = await writeCopy(file, temporary, JSON.stringify({ stamp: "n:2" }), body(["one", "two", "three"]))
    assert.equal(inPlace.inPlace, true)
    const order = steps.splice(0).filter((step) => step !== "truncate")
    assert.deepEqual(order.slice(-2), ["sync", "head"], "in place: the body synced, then the head")
    assert.ok(!order.slice(0, -2).includes("head"), "no head before the body's sync")
    assert.equal((await readFile(file, "utf8")).split("\n").slice(1).join("\n"), "one\ntwo\nthree\n")
  } finally {
    Object.assign(handle, { write, writev, datasync, truncate })
    await rm(folder, { recursive: true, force: true })
  }
})
