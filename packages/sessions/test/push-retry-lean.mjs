// A Session's records go up once: a push the remote didn't answer is never carried whole again at each try, and a push
// leaves out the layout and marks the remote already took. A two-device scorecard against a stand-in account that
// answered the records routes 404 counted 10 uploads of the owner's records in 30 turns, 1.12 MB, each the whole
// record again; against one that takes them, each turn's push spent 1.8 KB of its 10 KB on a head the remote kept.
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { GatewayHttpError } from "@mako/protocol/gateway-http"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { PushMemory, RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

/** The account's records routes, counting the chunk bytes each call carried and the bundles pushed. */
class CountingRemote extends MemoryRemote {
  carried = 0
  asked = 0
  bundles = []
  /** How the next pushes carrying chunks end: `answered`, `lost` (taken, the answer lost), `absent` (a 404, nothing taken). */
  carrying = "answered"
  /** Whether asking what it lacks is answered, or is absent too (a 404). */
  asking = "answered"
  async missing(hashes) {
    this.asked += 1
    if (this.asking === "absent") throw new GatewayHttpError(404, "Not found", { method: "POST", path: "/chunks/missing", tries: 1 })
    return super.missing(hashes)
  }
  async putChunks(pack) {
    this.carried += pack.reduce((total, chunk) => total + chunk.body.length, 0)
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
  return { root, store, turn, close: async () => { await store.close(); await rm(root, { recursive: true, force: true }) } }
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
