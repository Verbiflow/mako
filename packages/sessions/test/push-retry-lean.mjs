// A Session's records go up once: a push the remote didn't answer is never carried whole again at each try, and a push
// leaves out the layout and marks the remote already took. A two-device scorecard against a stand-in account that
// answered the records routes 404 counted 10 uploads of the owner's records in 30 turns, 1.12 MB, each the whole
// record again; against one that takes them, each turn's push spent 1.8 KB of its 10 KB on a head the remote kept.
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { GatewayHttpError } from "@mako/protocol/gateway-http"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { PushMemory, RecordSync } from "../dist/record-sync.js"
import { ScopedUploads } from "../dist/scoped-uploads.js"
import { MemoryRemote } from "./memory-remote.mjs"

/** The account's records routes, counting the chunk bytes each call carried and the bundles pushed. */
class CountingRemote extends MemoryRemote {
  carried = 0
  asked = 0
  /** Every hash the asks named, all told. */
  hashesAsked = 0
  bundles = []
  /** How the next pushes carrying chunks end: `answered`, `lost` (taken, the answer lost), `absent` (a 404, nothing taken). */
  carrying = "answered"
  /** Whether asking what it lacks is answered, or is absent too (a 404). */
  asking = "answered"
  /** How the next packs end: `answered`, or `dropped` (the connection gone before any was taken). */
  putting = "answered"
  async missing(hashes) {
    this.asked += 1
    this.hashesAsked += hashes.length
    if (this.asking === "absent") throw new GatewayHttpError(404, "Not found", { method: "POST", path: "/chunks/missing", tries: 1 })
    return super.missing(hashes)
  }
  async putChunks(pack) {
    this.carried += pack.reduce((total, chunk) => total + chunk.body.length, 0)
    if (this.putting === "dropped") throw new TypeError("fetch failed")
    return super.putChunks(pack)
  }
  async push(bundle) {
    this.bundles.push(bundle)
    return super.push(bundle)
  }
  async pushWith(bundle, pack) {
    this.carried += pack.reduce((total, chunk) => total + chunk.body.length, 0)
    if (this.carrying === "absent") throw new GatewayHttpError(404, "Not found", { method: "POST", path: "/sessions/with-chunks", tries: 1 })
    if (this.carrying === "lost") {
      await super.putChunks(pack)
      await super.push(bundle)
      throw new TypeError("fetch failed")
    }
    this.bundles.push(bundle)
    return super.pushWith(bundle, pack)
  }
}

async function world(name) {
  const root = await mkdtemp(join(tmpdir(), `mako-${name}-`))
  const home = join(root, "files")
  await mkdir(join(home, "codex"), { recursive: true })
  const file = join(home, "codex", "s1.jsonl")
  const store = new RecordStore(join(root, "store"), new NativeStores(false))
  const capture = () => store.capture({ harness: "codex", nativeId: "s1", home, records: { roots: [{ name: "codex", path: home }], files: [file], databases: [] } })
  // A turn: a few kilobytes appended, as a rollout grows.
  const turn = async () => {
    await appendFile(file, `${JSON.stringify({ text: randomBytes(3_000).toString("base64") })}\n`)
    await capture()
  }
  await writeFile(file, `${JSON.stringify({ text: randomBytes(30_000).toString("base64") })}\n`)
  await capture()
  return { root, home, file, store, capture, turn, close: async () => { await store.close(); await rm(root, { recursive: true, force: true }) } }
}

const failing = (promise) => promise.then(() => assert.fail("the push should have failed"), (error) => error)

test("a push the remote didn't answer is never carried whole again: the next asks what it lacks first", async () => {
  const { store, turn, close } = await world("push-retry")
  try {
    const remote = new CountingRemote("account/devices/d1/originals")
    // A device's lanes (a Session at work, one catching up) push to one remote with one memory of its answers.
    const memory = new PushMemory()
    const sync = new RecordSync(store, remote, { soleWriter: true, memory })
    const paced = new RecordSync(store, remote, { soleWriter: true, memory, uploads: 1 })

    // The route answers nothing (a stand-in without it, an older gateway): the record is carried once, then only asked about.
    remote.carrying = "absent"
    remote.asking = "absent"
    await failing(sync.push("codex", "s1"))
    const once = remote.carried
    assert.ok(once > 30_000, `the first push carried the record (${once} bytes)`)
    for (let attempt = 0; attempt < 4; attempt++) {
      await turn()
      await failing((attempt % 2 ? paced : sync).push("codex", "s1"))
    }
    assert.equal(remote.carried, once, "four more tries, in either lane, carried no chunk again")

    // The route back: what it lacks goes, once.
    remote.carrying = "answered"
    remote.asking = "answered"
    await sync.push("codex", "s1")
    const whole = [...remote.chunks.values()].reduce((total, chunk) => total + chunk.body.length, 0)
    assert.equal(remote.carried - once, whole, "then each chunk it lacked, once")

    // A push taken whose answer was lost: the next carries none of it again, and goes on from it.
    await turn()
    remote.carrying = "lost"
    const before = remote.carried
    await failing(sync.push("codex", "s1"))
    const lost = remote.carried - before
    assert.ok(lost > 0)
    remote.carrying = "answered"
    await turn()
    const asked = remote.asked
    await paced.push("codex", "s1")
    assert.ok(remote.asked > asked, "the other lane asked what the remote lacks")
    assert.ok(remote.carried - before - lost < lost * 2, `only the new turn's chunks went (${remote.carried - before - lost} bytes after ${lost})`)
    // And once answered, the next push carries its chunks with it again, asking nothing.
    await turn()
    const settled = remote.asked
    await sync.push("codex", "s1")
    assert.equal(remote.asked, settled, "a push after an answered one asks nothing")
  } finally {
    await close()
  }
})

test("a push leaves out the layout and marks the remote took, and a late reader still gets them whole", async () => {
  const { root, store, turn, close } = await world("push-lean-head")
  try {
    // Marks as a capture writes them: some, as the listing, with a new value at each turn.
    let marks = { listing: "turn 0" }
    const exportSteps = store.exportSteps.bind(store)
    store.exportSteps = function* (...args) {
      const page = yield* exportSteps(...args)
      if (page) page.bundle.marks = { ...page.bundle.marks, ...marks }
      return page
    }
    const remote = new CountingRemote("account/devices/d1/originals")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    await sync.push("codex", "s1")
    const [first] = remote.bundles
    assert.ok(Object.keys(first.layout.roots).length, "the first push carries the layout")
    assert.equal(remote.marks.listing, "turn 0")
    const layout = structuredClone(remote.layout)
    const taken = structuredClone(remote.marks)

    for (let n = 1; n <= 3; n++) {
      marks = { listing: `turn ${n}` }
      await turn()
      await sync.push("codex", "s1")
    }
    const later = remote.bundles.slice(1)
    assert.equal(later.length, 3)
    for (const bundle of later) {
      assert.deepEqual(bundle.layout.roots, {}, "a later push leaves the layout out")
      assert.deepEqual(bundle.layout.paths, {})
      assert.deepEqual(bundle.marks, {}, "and the marks")
      assert.ok(JSON.stringify(bundle).length < JSON.stringify(first).length)
    }
    assert.deepEqual(remote.layout, layout, "the remote keeps the layout it took")
    assert.deepEqual(remote.marks, taken, "and the marks, as it would have with their new values sent")

    // A mark the remote doesn't hold yet: the head goes whole, and the remote takes the new mark.
    marks = { listing: "turn 4", linked: "1" }
    await turn()
    await sync.push("codex", "s1")
    assert.equal(remote.bundles.at(-1).marks.linked, "1", "a new mark goes")
    assert.deepEqual(remote.marks, { ...taken, linked: "1" })

    // A process that starts again knows nothing of what the remote took: its first push carries the head whole.
    const restarted = new RecordSync(store, remote, { soleWriter: true })
    await turn()
    await restarted.push("codex", "s1")
    assert.deepEqual(remote.bundles.at(-1).layout, first.layout, "a restarted process sends the head once")
    await turn()
    await restarted.push("codex", "s1")
    assert.deepEqual(remote.bundles.at(-1).marks, {}, "then leaves it out")

    // A remote that lost the session refuses the next push for a gap: the head goes whole with everything again.
    Object.assign(remote, { units: new Map(), versions: [], layout: undefined, marks: undefined })
    await turn()
    await sync.push("codex", "s1")
    assert.deepEqual(remote.layout, first.layout, "a remote that lost the session gets its layout again")
    assert.deepEqual(Object.keys(remote.marks).sort(), Object.keys({ ...taken, linked: "1" }).sort(), "and its marks")

    // A reader that comes later reads the remote alone and gets every byte, with the session's layout and marks.
    const reader = new RecordStore(join(root, "reader"), new NativeStores(false))
    try {
      const pulled = await new RecordSync(reader, remote).pull("codex", "s1")
      assert.ok(pulled.versions > 0)
      const theirs = reader.exportFor(`${remote.id}/reader`, "codex", "s1")?.bundle
      const ours = store.exportFor(`${remote.id}/reader`, "codex", "s1")?.bundle
      assert.ok(theirs && ours)
      assert.deepEqual(theirs.layout, ours.layout, "the reader has the session's layout")
      assert.deepEqual(theirs.units.map((unit) => unit.versions.map((version) => version.chunks)), ours.units.map((unit) => unit.versions.map((version) => version.chunks)), "and every version of every unit")
    } finally {
      await reader.close()
    }
  } finally {
    await close()
  }
})

test("after a push that went unanswered, a file rewritten whole asks only about its new chunks", async () => {
  const { file, store, capture, close } = await world("push-ask-rewritten")
  try {
    // A file rewritten whole at each write (a reading copy, a record a harness writes anew): each version names every
    // chunk of it, all but its first held from the version before.
    const body = randomBytes(1_500_000).toString("base64")
    const rewrite = async (n) => {
      await writeFile(file, `${JSON.stringify({ at: "write ".repeat(n) })}\n${body}\n`)
      await capture()
    }
    await rewrite(1)
    const remote = new CountingRemote("account/devices/d1/records")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    await sync.push("codex", "s1")
    const named = remote.chunks.size
    assert.ok(named > 20, `the file is ${named} chunks`)
    await rewrite(2)
    remote.carrying = "absent"
    await failing(sync.push("codex", "s1"))
    remote.carrying = "answered"
    await rewrite(3)
    const asked = remote.hashesAsked
    await sync.push("codex", "s1")
    assert.ok(remote.hashesAsked - asked > 0, "it asked")
    assert.ok(remote.hashesAsked - asked <= 4, `it asked about the new chunks alone, not the ${named} the version names: ${remote.hashesAsked - asked}`)
  } finally {
    await close()
  }
})

test("a push in many parts after one that went unanswered asks before its first part alone", async () => {
  const { store, turn, close } = await world("push-ask-parts")
  try {
    // Parts of one version each, as a long session's push goes in parts.
    const exportSteps = store.exportSteps.bind(store)
    store.exportSteps = (remote, harness, nativeId, page) => exportSteps(remote, harness, nativeId, { ...page, limit: 1 })
    const remote = new CountingRemote("account/devices/d1/originals")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    await sync.push("codex", "s1")
    remote.carrying = "absent"
    remote.asking = "absent"
    await turn()
    await failing(sync.push("codex", "s1"))
    for (let n = 0; n < 3; n++) await turn()
    remote.carrying = "answered"
    remote.asking = "answered"
    const asked = remote.asked
    const pushes = remote.bundles.length
    await sync.push("codex", "s1")
    assert.ok(remote.bundles.length - pushes >= 4, `it went in parts: ${remote.bundles.length - pushes}`)
    assert.equal(remote.asked - asked, 1, "once answered, the parts after carry their chunks without asking")
  } finally {
    await close()
  }
})

test("a device's lanes share what they know: a Session whose push went unanswered at work isn't carried whole once it's caught up", async () => {
  const { file, store, turn, close } = await world("push-ask-lanes")
  try {
    const remote = new CountingRemote("account/devices/d1/originals")
    remote.carrying = "absent"
    remote.asking = "absent"
    // A pace for catching up: a Session not at work goes through a lane of its own.
    const uploads = new ScopedUploads(store, remote, () => {}, { bytesPerSecond: 1e9 })
    const session = (busy) => ({ harness: "codex", nativeId: "s1", path: file, thread: "t-1", busy, tier: busy ? "now" : "day" })
    uploads.scope({ sessions: [session(true)], paused: false })
    await uploads.settled()
    const once = remote.carried
    assert.ok(once > 30_000, `at work, the push carried the record (${once} bytes)`)
    uploads.scope({ sessions: [session(false)], paused: false })
    await turn()
    uploads.look()
    await uploads.settled()
    assert.ok(remote.asked > 0, "caught up, it asked what the account lacks")
    assert.equal(remote.carried, once, "and carried nothing again")
    uploads.stop()
  } finally {
    await close()
  }
})

test("a part too big to carry with its bundle asks once at the try after one that went unanswered, about every chunk", async () => {
  const { file, store, capture, close } = await world("push-retry-big")
  try {
    const lines = Array.from({ length: 20 }, () => `${JSON.stringify({ text: randomBytes(20_000).toString("base64") })}\n`)
    await writeFile(file, lines.join(""))
    await capture()
    const remote = new CountingRemote("account/devices/d1/originals")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    await sync.push("codex", "s1")
    // The record written again, past what one push carries with its bundle: the new version names the chunks the one
    // before named, which the remote holds, and new ones, which go in packs after asking which the remote lacks.
    const before = await readFile(file, "utf8")
    await writeFile(file, `${JSON.stringify({ again: true })}\n${before}${JSON.stringify({ text: randomBytes(4_500_000).toString("base64") })}\n`)
    await capture()
    // The connection drops as the packs go: nothing taken, the push unanswered, and still more than one push carries.
    remote.putting = "dropped"
    const asked = { calls: remote.asked, hashes: remote.hashesAsked }
    await failing(sync.push("codex", "s1"))
    assert.equal(remote.asked - asked.calls, 1, "the first try asked once")
    const versions = store.exportFor(`${remote.id}/check`, "codex", "s1").bundle.units[0].versions
    assert.equal(remote.hashesAsked - asked.hashes, new Set(versions.at(-1).chunks.match(/.{64}/g)).size, "about every chunk the version names")
    remote.putting = "answered"
    const retry = { calls: remote.asked, hashes: remote.hashesAsked }
    await sync.push("codex", "s1")
    assert.equal(remote.asked - retry.calls, 1, "the next asked once too: too big to carry, it asks about every chunk, not about some and then all")
    // What a push of its bundle alone can't name missing, the ask covers: the chunks the version before named too.
    const [held] = [...remote.units.values()].filter((versions) => versions.length > 1)
    const names = new Set(held.at(-1).chunks.match(/.{64}/g))
    const named = names.size
    assert.ok(held.at(-2).chunks.match(/.{64}/g).some((hash) => names.has(hash)), "the new version names chunks the one before did")
    assert.equal(remote.hashesAsked - retry.hashes, named, `it asked about all ${named} chunks the version names`)
  } finally {
    await close()
  }
})

test("a push the remote refuses for a gap sends the head whole again", async () => {
  const { store, turn, close } = await world("push-gap-head")
  try {
    // A remote whose holdings say what it holds of each unit, as the account's do.
    class Holding extends CountingRemote {
      async holdings(harness, nativeId) {
        const holdings = {}
        for (const [key, versions] of this.units) {
          const [h, n, unit] = key.split("\n")
          if (h === harness && n === nativeId) holdings[unit] = versions.length - 1
        }
        return { holdings, next: null }
      }
    }
    // Marks as a capture writes them, the same at every turn.
    const marks = { listing: "row", linked: "1" }
    const exportSteps = store.exportSteps.bind(store)
    store.exportSteps = function* (...args) {
      const page = yield* exportSteps(...args)
      if (page) page.bundle.marks = { ...page.bundle.marks, ...marks }
      return page
    }
    const remote = new Holding("account/devices/d1/originals")
    const sync = new RecordSync(store, remote, { soleWriter: true })
    await sync.push("codex", "s1")
    const layout = structuredClone(remote.layout)
    assert.ok(Object.keys(layout.roots).length)
    assert.deepEqual(remote.marks, marks)
    for (let n = 0; n < 3; n++) {
      await turn()
      await sync.push("codex", "s1")
    }
    assert.deepEqual(remote.bundles.at(-1).layout.roots, {}, "a later push left the head out")
    assert.deepEqual(remote.bundles.at(-1).marks, {})
    // The remote holds less than was believed: only each unit's first version, and not the session's layout or marks.
    for (const [key, versions] of remote.units) remote.units.set(key, versions.slice(0, 1))
    Object.assign(remote, { layout: undefined, marks: undefined })
    await turn()
    await sync.push("codex", "s1")
    const again = remote.bundles.at(-1)
    assert.ok(again.units.every((unit) => (unit.versions[0]?.seq ?? 1) > 0), "the retry goes on from what the remote holds")
    assert.deepEqual(again.layout, layout, "and carries the head whole")
    assert.deepEqual(again.marks, marks, "its marks too")
    assert.deepEqual(remote.layout, layout, "so the remote has the session's layout again")
    assert.deepEqual(remote.marks, marks, "and its marks")
  } finally {
    await close()
  }
})
