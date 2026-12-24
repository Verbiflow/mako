// A busy Session whose records change in bursts, every write captured and looked at at once, as a catalog that hears
// each write does (a Windows owner's catalog heard about 7 times as many as a Mac's), costs no more posts or bytes than
// it did before pushes remembered what the account holds. A Session's pushes are single-flight: while one waits on the
// account, the writes after it wait for the next, which carries them all. The bounds are main's (01f23de51c) on the
// same writes: run this file against a build of main's record-sync.ts and scoped-uploads.ts with BURST_COST_PRINT=1.
import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { encodeRecordPush } from "@mako/protocol/records"
import { placeCopy, writeCopy } from "../dist/copy-writes.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { statRecord } from "../dist/record-files.js"
import { RecordStore } from "../dist/record-store.js"
import { ScopedUploads } from "../dist/scoped-uploads.js"
import { MemoryRemote } from "./memory-remote.mjs"

/** Main's posts and bytes for these writes, each answered after `WRITES_PER_ANSWER` more. */
const MAIN = { originals: { posts: 90, bytes: 169_342 }, copies: { posts: 90, bytes: 2_186_967 } }
const TURNS = 30
const WRITES = 6
/** The account answers a push once this many more writes have landed: a round trip as long as a few writes. */
const WRITES_PER_ANSWER = 3
const print = process.env.BURST_COST_PRINT === "1"

/** The account's records routes, each with-chunks post held until the test answers it, counting posts and their bytes. */
class HeldRemote extends MemoryRemote {
  posts = 0
  bytes = 0
  #held = []
  #called = []
  /** Whether a post waits on its answer: a Session's next push can't start until it lands. */
  get waiting() {
    return this.#held.length > 0
  }
  async pushWith(bundle, pack) {
    this.posts += 1
    this.bytes += encodeRecordPush(bundle, pack).length
    for (const resolve of this.#called.splice(0)) resolve()
    await new Promise((resolve) => this.#held.push(resolve))
    return super.pushWith(bundle, pack)
  }
  /** Resolves once a post arrives. */
  called() {
    return new Promise((resolve) => this.#called.push(resolve))
  }
  answer() {
    for (const resolve of this.#held.splice(0)) resolve()
  }
}

/** Words from a fixed sequence, so every run writes the same bytes: about as compressible as a transcript's text. */
function words(seed) {
  let state = seed
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0)
  return (count) => Array.from({ length: count }, () => `w${(next() % 4096).toString(36)}`).join(" ")
}

async function burst(kind) {
  const root = await mkdtemp(join(tmpdir(), `mako-burst-${kind}-`))
  const home = join(root, "files")
  await mkdir(join(home, "s"), { recursive: true })
  const file = join(home, "s", "s1.jsonl")
  const copies = kind === "copies"
  const store = new RecordStore(join(root, "store"), new NativeStores(false), copies ? { newestOnly: true, fileDigests: false } : {})
  const text = words(7)
  const lines = []
  let written = 0
  // An original grows by appends; a reading copy is written again with a new header each time, as `ReadingCopies` does.
  const write = async () => {
    const line = `${JSON.stringify({ n: written, text: text(60) })}\n`
    written += 1
    if (!copies) {
      await appendFile(file, line)
      return store.capture({ harness: "codex", nativeId: "s1", home, records: { roots: [{ name: "s", path: home }], files: [file], databases: [] } })
    }
    lines.push(Buffer.from(line))
    const temporary = `${file}.${written}.tmp`
    const header = JSON.stringify({ copy: 1, harness: "codex", nativeId: "s1", total: lines.length, stamp: `s${written}`, at: 1_800_000_000_000 + written })
    const body = (async function* () { yield lines })()
    const copy = await writeCopy(file, temporary, header, body)
    await placeCopy(file, temporary, copy)
    const is = copy.kept ? await statRecord(file) : null
    const rewritten = copy.kept && is ? { path: file, ...copy.kept, is } : undefined
    return store.capture({ harness: "codex", nativeId: "s1", home, records: { roots: [{ name: "s", path: home }], files: [file], databases: [] }, ...rewritten && { rewritten } })
  }
  for (let start = 0; start < 40; start++) await write()
  const remote = new HeldRemote(`account/devices/d1/${kind}`)
  const uploads = new ScopedUploads(store, remote, () => {}, {})
  // A look starts a push, which goes as far as its post, unless one already waits on the account.
  const look = async () => {
    if (remote.waiting) {
      uploads.look()
      return new Promise((resolve) => setImmediate(resolve))
    }
    const called = remote.called()
    uploads.look()
    await Promise.race([called, uploads.settled()])
  }
  uploads.scope({ sessions: [{ harness: "codex", nativeId: "s1", path: file, thread: "t-1", busy: true, tier: "now" }], paused: false })
  await Promise.race([remote.called(), uploads.settled()])
  remote.answer()
  await uploads.settled()
  const before = { posts: remote.posts, bytes: remote.bytes }
  for (let turn = 0; turn < TURNS; turn++) {
    for (let each = 1; each <= WRITES; each++) {
      await write()
      await look()
      if (each % WRITES_PER_ANSWER === 0) remote.answer()
    }
    // The turn ends: what's in flight is answered, and the push after it carries the rest.
    while (true) {
      remote.answer()
      const settled = uploads.settled().then(() => true)
      if (await Promise.race([settled, remote.called().then(() => false)])) break
    }
  }
  uploads.stop()
  await store.close()
  await rm(root, { recursive: true, force: true })
  return { posts: remote.posts - before.posts, bytes: remote.bytes - before.bytes, captures: TURNS * WRITES }
}

for (const kind of ["originals", "copies"]) {
  test(`${kind}: a burst of captures costs no more posts or bytes than main's`, async () => {
    const cost = await burst(kind)
    if (print) process.stdout.write(`${kind} ${JSON.stringify(cost)}\n`)
    assert.ok(cost.posts < cost.captures, `single-flight: ${cost.posts} posts for ${cost.captures} captures`)
    if (print) return
    assert.ok(cost.posts <= MAIN[kind].posts, `${cost.posts} posts, main made ${MAIN[kind].posts}`)
    assert.ok(cost.bytes <= MAIN[kind].bytes, `${cost.bytes} bytes, main posted ${MAIN[kind].bytes}`)
  })
}
