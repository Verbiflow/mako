// A busy Session whose records change in bursts, every write captured and looked at at once, as a catalog that hears
// each write does (a Windows owner's catalog heard about 7 times as many as a Mac's), costs no more posts or bytes than
// it did before pushes remembered what the account holds. A Session's pushes are single-flight: while one waits on the
// account, the writes after it wait for the next, which carries them all. The bounds are main's (01f23de51c) on the
// same writes: run this file against a build of main's record-sync.ts and scoped-uploads.ts with BURST_COST_PRINT=1.
//
// No post carries a chunk the account holds already, and a reading copy's posts cost at most twice an original's for
// the same writes, though the copy is written again whole with a new head at each: its head is a chunk of its own, its
// growing end is cut finely, and the version a push carries is kept until the account takes it (`copyLayout`,
// `pushing`). On main the copy's posts cost 11 times the original's, and nearly half their bytes the account held.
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
const MAIN = { originals: { posts: 90, bytes: 130_856 }, copies: { posts: 90, bytes: 1_483_302 } }
const TURNS = 30
const WRITES = 6
/** The account answers a push once this many more writes have landed: a round trip as long as a few writes. */
const WRITES_PER_ANSWER = 3
const print = process.env.BURST_COST_PRINT === "1"

/** The account's records routes, each with-chunks post held until the test answers it, counting posts and their bytes. */
class HeldRemote extends MemoryRemote {
  posts = 0
  /** Bytes posted: `MemoryRemote`'s own `bytes` counts each chunk it keeps, which a post already counted. */
  posted = 0
  /** Bytes of chunks posted that the account held already. */
  resent = 0
  #held = []
  #called = []
  /** Whether a post waits on its answer: a Session's next push can't start until it lands. */
  get waiting() {
    return this.#held.length > 0
  }
  async pushWith(bundle, pack) {
    this.posts += 1
    this.posted += encodeRecordPush(bundle, pack).length
    for (const chunk of pack) if (this.chunks.has(chunk.hash)) this.resent += chunk.body.length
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
  const copies = kind === "copies"
  // Named as `ReadingCopies` names a copy: a copy isn't a transcript that only grows.
  const file = join(home, "s", copies ? "s1.copy" : "s1.jsonl")
  const store = new RecordStore(join(root, "store"), new NativeStores(false), copies ? { newestOnly: true, fileDigests: false, copyLayout: true } : {})
  const text = words(7)
  const lines = []
  let written = 0
  // The bytes of the lines written since the burst began: what changed in the Session's records.
  let grew = 0
  // An original grows by appends; a reading copy is written again with a new header each time, as `ReadingCopies` does.
  const write = async () => {
    const line = `${JSON.stringify({ n: written, text: text(60) })}\n`
    written += 1
    grew += Buffer.byteLength(line)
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
  const before = { posts: remote.posts, bytes: remote.posted, resent: remote.resent }
  grew = 0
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
  return { posts: remote.posts - before.posts, bytes: remote.posted - before.bytes, resent: remote.resent - before.resent, captures: TURNS * WRITES, grew }
}

/** Each kind's burst, run once whichever test asks first. */
const costs = new Map()
const costOf = (kind) => {
  if (!costs.has(kind)) costs.set(kind, burst(kind))
  return costs.get(kind)
}

for (const kind of ["originals", "copies"]) {
  test(`${kind}: a burst of captures costs no more posts or bytes than main's, and no chunk goes up twice`, async () => {
    const cost = await costOf(kind)
    if (print) process.stdout.write(`${kind} ${JSON.stringify(cost)}\n`)
    assert.ok(cost.posts < cost.captures, `single-flight: ${cost.posts} posts for ${cost.captures} captures`)
    if (print) return
    assert.ok(cost.posts <= MAIN[kind].posts, `${cost.posts} posts, main made ${MAIN[kind].posts}`)
    assert.ok(cost.bytes <= MAIN[kind].bytes, `${cost.bytes} bytes, main posted ${MAIN[kind].bytes}`)
    assert.equal(cost.resent, 0, `${cost.resent} bytes of chunks posted that the account held already`)
  })
}

test("copies: a burst's copy posts cost at most twice its original's, for the same writes", async () => {
  const copies = await costOf("copies")
  const originals = await costOf("originals")
  if (print) return
  // Per post: about 600 bytes of new lines, which an original carries with its bundle in about 1.4 KB.
  assert.ok(copies.bytes <= 2 * originals.bytes, `copies posted ${copies.bytes} bytes, originals ${originals.bytes}, for ${copies.grew} bytes of new lines`)
})
