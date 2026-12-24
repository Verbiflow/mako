import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { GatewayHttpError, gatewayCalls } from "@mako/protocol/gateway-http"
import { CHUNK_HEADER_BYTES, planRecordImport } from "@mako/protocol/records"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { ReadingCopies } from "../dist/reading-copies.js"
import { HistoryLane, ScopedUploads } from "../dist/scoped-uploads.js"

/**
 * With the cloud plan, every Session the record store holds goes to the account's originals, not only the week's: on
 * 2026-12-01 a Mac's account held 448 of its 1,829 Sessions whole. The window and Sessions at
 * work go first, the rest after them at a pace of their own, waiting for power, a quiet Mac and an account that isn't
 * busy, going on after a restart where it stopped. Before cold storage lets a Session's records leave the Mac, it asks
 * whether the account holds it whole, verified by hash: `held` only when it does.
 */

/** The account's originals in memory: chunks by hash, each session's units' versions, and every request in order. */
class Remote {
  constructor(id) {
    Object.assign(this, { id, chunks: new Map(), units: new Map(), requests: [], gates: new Map(), fail: undefined })
  }
  #answer(call, nativeId) {
    const failure = this.fail?.(call, nativeId)
    if (failure) throw failure
  }
  #key(nativeId, unit) {
    return `${nativeId}\n${unit}`
  }
  async missing(hashes) {
    this.#answer("missing")
    return hashes.filter((hash) => !this.chunks.has(hash))
  }
  async putChunks(pack) {
    this.#answer("putChunks")
    this.requests.push({ call: "putChunks", at: performance.now(), bytes: packBytes(pack) })
    for (const chunk of pack) this.chunks.set(chunk.hash, chunk)
    return { taken: pack.length }
  }
  async pushWith(bundle, pack) {
    this.#answer("push", bundle.nativeId)
    this.requests.push({ call: "pushWith", nativeId: bundle.nativeId, at: performance.now(), bytes: packBytes(pack) })
    await this.gates.get(bundle.nativeId)
    for (const chunk of pack) this.chunks.set(chunk.hash, chunk)
    return this.#take(bundle)
  }
  /** A bundle alone, its chunks sent before: as a push goes after one that went unanswered, or too large to carry them. */
  async push(bundle) {
    this.#answer("push", bundle.nativeId)
    this.requests.push({ call: "push", nativeId: bundle.nativeId, at: performance.now(), bytes: 0 })
    return this.#take(bundle)
  }
  #take(bundle) {
    const plan = planRecordImport(bundle, (key) => {
      const held = this.units.get(this.#key(bundle.nativeId, key))
      return held && { head: held.length - 1, version: (seq) => held[seq] }
    })
    for (const { unit, version } of plan.taking) this.units.set(this.#key(bundle.nativeId, unit.key), [...(this.units.get(this.#key(bundle.nativeId, unit.key)) ?? []), version])
    return { ok: true, versions: plan.taking.length, held: plan.held, through: 0 }
  }
  async holdings(harness, nativeId) {
    this.#answer("holdings", nativeId)
    const holdings = {}
    for (const [key, versions] of this.units) if (key.startsWith(`${nativeId}\n`)) holdings[key.slice(nativeId.length + 1)] = versions.length - 1
    return { holdings, next: null }
  }
  async head(harness, nativeId) {
    this.#answer("head", nativeId)
    const units = [...this.units].filter(([key]) => key.startsWith(`${nativeId}\n`))
    if (!units.length) return null
    return { through: 0, units: units.map(([key, versions]) => ({ key: key.slice(nativeId.length + 1), role: "file", path: null, places: null, versions })) }
  }
  async sessions() {
    this.#answer("sessions")
    const sessions = new Map()
    for (const [key, versions] of this.units) {
      const nativeId = key.split("\n")[0]
      const session = sessions.get(nativeId) ?? { harness: "synthetic", nativeId, units: 0, versions: 0, through: 0 }
      session.units += 1
      session.versions += versions.length
      sessions.set(nativeId, session)
    }
    return [...sessions.values()]
  }
  async readChunks() {
    return []
  }
  async pull() {
    return null
  }
  /** The sessions pushed, each once, in the order their first push came. */
  order() {
    return [...new Set(this.requests.flatMap((request) => (request.nativeId ? [request.nativeId] : [])))]
  }
}

const packBytes = (pack) => pack.reduce((total, chunk) => total + CHUNK_HEADER_BYTES + chunk.body.length, 0)
/** A line of `bytes` that doesn't compress: what goes up is about what was written. */
const line = (bytes) => `${JSON.stringify({ text: randomBytes(Math.ceil((bytes * 3) / 4)).toString("base64") })}\n`

async function scratch(names) {
  const root = await mkdtemp(join(tmpdir(), "mako-whole-history-"))
  const home = join(root, "home")
  await mkdir(join(home, "sessions"), { recursive: true })
  const folder = join(root, "store")
  const file = (name) => join(home, "sessions", `${name}.jsonl`)
  const open = () => new RecordStore(folder, new NativeStores(false))
  let store = open()
  const capture = async (name, bytes = 2_000) => {
    await appendFile(file(name), line(bytes))
    await store.capture({ harness: "synthetic", nativeId: name, home, records: { roots: [{ name: "synthetic", path: home }], files: [file(name)], databases: [] } })
  }
  // In order: the last captured is the newest, which the whole history sends first.
  for (const name of names) await capture(name)
  return {
    root, home, capture,
    get store() {
      return store
    },
    async reopen() {
      await store.close()
      store = open()
      return store
    },
    async close() {
      await store.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}

const window = (name, busy = false) => ({ harness: "synthetic", nativeId: name, path: `/sessions/${name}.jsonl`, thread: `t-${name}`, busy, tier: busy ? "now" : "day" })
const FAST = { bytesPerSecond: 1e9, sessions: 100, intervalMs: 60_000 }

test("the whole history goes only when the scope asks for it, after the window, the newest capture first; a window Session goes beside it, never behind", async () => {
  const at = await scratch(["old-1", "old-2", "old-3", "week-1"])
  try {
    const remote = new Remote("account/originals")
    const uploads = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
    // A host from before it, or one without the cloud plan's scope: only the window goes.
    uploads.scope({ sessions: [window("week-1")], paused: false })
    await uploads.settled()
    assert.deepEqual(remote.order(), ["week-1"])
    assert.equal(uploads.status().history, undefined, "no progress said while it doesn't go")

    // The week's Session catching up holds the whole history back until it's gone.
    await at.capture("week-1")
    let open
    remote.gates.set("week-1", new Promise((resolve) => (open = resolve)))
    uploads.scope({ sessions: [window("week-1")], paused: false, history: "on" })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(remote.order(), ["week-1"], "nothing of the history while the window catches up")
    assert.equal(uploads.status().history?.waiting, "window")
    open()
    remote.gates.delete("week-1")
    await uploads.settled()
    assert.deepEqual(remote.order(), ["week-1", "old-3", "old-2", "old-1"], "then every other Session, the newest capture first")
    const progress = uploads.status().history
    assert.equal(progress?.sessions, 4)
    assert.equal(progress?.whole, 4)

    // A history push under way, and the window's Session captures again: it goes at once, beside it.
    const pushesOf = (name) => remote.requests.filter((request) => request.nativeId === name).length
    const until = async (done) => {
      for (let waited = 0; waited < 400 && !done(); waited++) await new Promise((resolve) => setTimeout(resolve, 5))
    }
    await at.capture("old-1")
    remote.gates.set("old-1", new Promise((resolve) => (open = resolve)))
    const oldPushes = pushesOf("old-1")
    uploads.look()
    await until(() => pushesOf("old-1") > oldPushes)
    assert.equal(pushesOf("old-1"), oldPushes + 1, "the history's push is under way")
    const weekPushes = pushesOf("week-1")
    await at.capture("week-1")
    uploads.look()
    await until(() => pushesOf("week-1") > weekPushes)
    assert.equal(pushesOf("week-1"), weekPushes + 1, "the window's push went while the history's waited")
    assert.equal(uploads.inCloud("synthetic", "old-1"), false)
    open()
    await uploads.settled()
    assert.equal(uploads.inCloud("synthetic", "old-1"), true)
    uploads.stop()
  } finally {
    await at.close()
  }
})

test("the whole history keeps its pace: so many Sessions an interval, so many bytes a second, and none while the Mac is busy, on battery, or the account asked to wait", async () => {
  const at = await scratch(["s1", "s2", "s3", "s4", "s5"])
  try {
    let now = 1_800_000_000_000
    let busy = true
    const remote = new Remote("account/originals")
    const uploads = new ScopedUploads(at.store, remote, () => {}, { now: () => now, history: { bytesPerSecond: 1e9, sessions: 2, intervalMs: 60_000, busy: () => busy } })
    uploads.scope({ sessions: [], paused: false, history: "paused" })
    await uploads.settled()
    assert.deepEqual([remote.order(), uploads.status().history?.waiting], [[], "power"], "on battery: nothing")
    uploads.scope({ sessions: [], paused: false, history: "on" })
    await uploads.settled()
    assert.deepEqual([remote.order(), uploads.status().history?.waiting], [[], "load"], "the Mac busy with other work: nothing")
    busy = false
    uploads.look()
    await uploads.settled()
    assert.deepEqual(remote.order(), ["s5", "s4"], "two Sessions in the interval")
    assert.deepEqual(uploads.status().history?.waiting, "budget")
    assert.equal(uploads.status().history?.until, now + 60_000)
    now += 30_000
    uploads.look()
    await uploads.settled()
    assert.equal(remote.order().length, 2, "not before the interval ends")
    now += 30_001
    uploads.look()
    await uploads.settled()
    assert.deepEqual(remote.order(), ["s5", "s4", "s3", "s2"])

    // The account answers busy: the whole history waits as long as it asked, the window's own retry aside.
    const before = remote.requests.length
    remote.fail = (call) => (call === "push" || call === "missing" ? new GatewayHttpError(503, "The gateway is busy", { method: "POST", path: "/sessions/with-chunks", tries: 4 }, undefined, 10 * 60_000) : undefined)
    now += 60_001
    uploads.look()
    await uploads.settled()
    const waiting = uploads.status().history
    assert.equal(waiting?.waiting, "account")
    assert.equal(waiting?.until, now + 10 * 60_000, "as long as its Retry-After")
    remote.fail = undefined
    now += 5 * 60_000
    uploads.look()
    await uploads.settled()
    assert.equal(remote.requests.length, before, "nothing while it waits")
    now += 5 * 60_000
    uploads.look()
    await uploads.settled()
    assert.deepEqual(remote.order(), ["s5", "s4", "s3", "s2", "s1"])
    assert.equal(uploads.status().history?.whole, 5)
    uploads.stop()
  } finally {
    await at.close()
  }

  // Bytes: each request waits until those before it would have gone at the pace.
  const big = await scratch([])
  try {
    for (const name of ["b1", "b2", "b3"]) await big.capture(name, 60_000)
    const remote = new Remote("account/originals")
    const rate = 200_000
    const uploads = new ScopedUploads(big.store, remote, () => {}, { history: { bytesPerSecond: rate, sessions: 100, intervalMs: 60_000 } })
    uploads.scope({ sessions: [], paused: false, history: "on" })
    await uploads.settled()
    const sent = remote.requests.filter((request) => request.bytes > 0)
    assert.equal(sent.length, 3)
    let before = 0
    for (const request of sent) {
      assert.ok(before <= rate * ((request.at - sent[0].at) / 1_000) + 10_000, `${before} bytes had gone ${Math.round(request.at - sent[0].at)} ms in`)
      before += request.bytes
    }
    assert.ok(sent.at(-1).at - sent[0].at >= ((before - sent.at(-1).bytes) / rate) * 1_000 * 0.9, "paced, not all at once")
    uploads.stop()
  } finally {
    await big.close()
  }
})

test("a restart goes on where the whole history stopped: what the account took isn't sent again", async () => {
  const at = await scratch(["s1", "s2", "s3", "s4"])
  try {
    const remote = new Remote("account/originals")
    const first = new ScopedUploads(at.store, remote, () => {}, { history: { ...FAST, sessions: 2 } })
    first.scope({ sessions: [], paused: false, history: "on" })
    await first.settled()
    first.stop()
    assert.deepEqual(remote.order(), ["s4", "s3"])
    const pushed = remote.requests.length

    // The process stops and the store is opened again, as after a restart of the sync daemon.
    const store = await at.reopen()
    const second = new ScopedUploads(store, remote, () => {}, { history: FAST })
    second.scope({ sessions: [], paused: false, history: "on" })
    await second.settled()
    assert.deepEqual(remote.order(), ["s4", "s3", "s2", "s1"])
    assert.deepEqual(remote.requests.slice(pushed).map((request) => request.nativeId), ["s2", "s1"], "only what was left")
    assert.deepEqual(second.status().history && { sessions: second.status().history.sessions, whole: second.status().history.whole }, { sessions: 4, whole: 4 })
    second.stop()
  } finally {
    await at.close()
  }
})

test("the account holds a Session whole only when its units, its chunks and its content match by hash; behind when a capture is newer or it lacks any; unknown when it doesn't answer", async () => {
  const at = await scratch(["s1", "s2"])
  try {
    await at.capture("s1")
    const remote = new Remote("account/originals")
    const uploads = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
    uploads.scope({ sessions: [], paused: false, history: "on" })
    await uploads.settled()
    const ask = [{ harness: "synthetic", nativeId: "s1" }, { harness: "synthetic", nativeId: "s2" }, { harness: "synthetic", nativeId: "never" }]
    const states = async () => (await uploads.verify(ask)).map((verdict) => verdict.state)
    assert.deepEqual(await states(), ["held", "held", "behind"], "both held; one the store never captured isn't")

    // The store captured s1 since its last push: behind until it goes.
    uploads.stop()
    const quiet = new ScopedUploads(at.store, remote, () => {}, {})
    quiet.scope({ sessions: [], paused: false })
    await at.capture("s1")
    const newer = await quiet.verify(ask.slice(0, 1))
    assert.equal(newer[0].state, "behind")
    assert.match(newer[0].why, /captured since/)
    quiet.stop()

    const again = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
    again.scope({ sessions: [], paused: false, history: "on" })
    await again.settled()
    assert.deepEqual((await again.verify(ask.slice(0, 2))).map((verdict) => verdict.state), ["held", "held"])

    // The account's archive lost a chunk of s2: the versions are there, the bytes aren't.
    const [unit] = [...remote.units].find(([key]) => key.startsWith("s2\n"))[1]
    const lost = unit.chunks.slice(0, 64)
    const kept = remote.chunks.get(lost)
    remote.chunks.delete(lost)
    const lacking = await again.verify(ask.slice(1, 2))
    assert.equal(lacking[0].state, "behind")
    assert.match(lacking[0].why, /lacks 1 of its chunks/)
    remote.chunks.set(lost, kept)

    // The account's content names other chunks at the same version: the count of versions agrees, the hashes don't.
    const key = [...remote.units.keys()].find((each) => each.startsWith("s2\n"))
    const versions = remote.units.get(key)
    const original = versions.at(-1)
    versions[versions.length - 1] = { ...original, chunks: lost.replace(/^./, (digit) => (digit === "0" ? "1" : "0")) }
    remote.chunks.set(versions.at(-1).chunks, kept)
    const differs = await again.verify(ask.slice(1, 2))
    assert.equal(differs[0].state, "behind")
    assert.match(differs[0].why, /content differs/)
    versions[versions.length - 1] = original

    // The account lost s1's versions: behind, and what it lacks goes again at once.
    for (const each of [...remote.units.keys()]) if (each.startsWith("s1\n")) remote.units.delete(each)
    const short = await again.verify(ask.slice(0, 1))
    assert.equal(short[0].state, "behind")
    assert.match(short[0].why, /lacks versions/)
    await again.settled()
    assert.deepEqual((await again.verify(ask.slice(0, 1))).map((verdict) => verdict.state), ["held"], "sent again, held again")

    // No answer: unknown, never held nor behind.
    remote.fail = () => new TypeError("fetch failed")
    assert.deepEqual(await (async () => (await again.verify(ask.slice(0, 2))).map((verdict) => verdict.state))(), ["unknown", "unknown"])
    remote.fail = undefined
    again.stop()
  } finally {
    await at.close()
  }
})

test("the check crosses the sync daemon's wire as asked and answered; a request past its bound or misspelled is refused", async () => {
  const { parseDaemonRequest, parseDaemonResponse, parseJsonRecord, serializeDaemonFrame } = await import("../dist/daemon-wire.js")
  const sessions = [{ harness: "claude", nativeId: "s-1" }, { harness: "codex", nativeId: "s-2" }]
  assert.deepEqual(parseDaemonRequest(serializeDaemonFrame({ id: 7, op: "verify-held", sessions })), { id: 7, op: "verify-held", sessions })
  assert.equal(parseDaemonRequest(serializeDaemonFrame({ id: 7, op: "verify-held", sessions: [{ harness: "claude" }] })), null)
  assert.equal(parseDaemonRequest(serializeDaemonFrame({ id: 7, op: "verify-held", sessions: Array.from({ length: 1_001 }, (_, n) => ({ harness: "claude", nativeId: `s-${n}` })) })), null)
  const verdicts = [{ harness: "claude", nativeId: "s-1", state: "held" }, { harness: "codex", nativeId: "s-2", state: "unknown", why: "fetch failed" }]
  const pending = { kind: "verify-held", resolve() {}, reject() {}, timer: undefined }
  assert.deepEqual(parseDaemonResponse(parseJsonRecord(serializeDaemonFrame({ id: 7, ok: true, result: verdicts })), pending)?.result, verdicts)
  assert.equal(parseDaemonResponse(parseJsonRecord(serializeDaemonFrame({ id: 7, ok: true, result: [{ ...verdicts[0], state: "maybe" }] })), pending), null)
})

test("a gateway that answers busy past a call's own retries hands its Retry-After to the caller, an hour at most", async () => {
  const busy = (retryAfter) => gatewayCalls({ id: "g", base: "https://gateway.test", authorization: () => "Bearer t", backoff: [], fetch: async () => new Response(JSON.stringify({ title: "Busy" }), { status: 503, headers: { "retry-after": retryAfter } }) })
  const refusal = async (retryAfter) => (await busy(retryAfter)("/sessions").catch((error) => error))
  assert.equal((await refusal("600")).retryAfterMs, 600_000)
  assert.equal((await refusal("86400")).retryAfterMs, 60 * 60_000)
  assert.equal((await refusal("")).retryAfterMs, undefined)
})

test("a replacement account cannot inherit the old upload scope or backfill unowned captures", async () => {
  const at = await scratch(["first", "offline", "second"])
  try {
    const remote = new Remote("second/originals")
    const uploads = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
    const inventory = name => ({ copies: name + "/copies", originals: name + "/originals", history: "on", keys: ["synthetic\n" + name] })
    uploads.scope({ sessions: [window("first")], paused: false, inventory: inventory("first") })
    await uploads.settled()
    assert.deepEqual(remote.order(), [])
    uploads.scope({ sessions: [], paused: false, inventory: inventory("second") })
    await uploads.settled()
    assert.deepEqual(remote.order(), ["second"])
    assert.equal(uploads.status().history.sessions, 1)
    uploads.stop()
  } finally {
    await at.close()
  }
})

test("a backfill captured in reverse activity order resumes behind live work without repeating a send", async () => {
  const at = await scratch(["live", "fin", "week", "eight-days", "month", "unassigned"])
  const remote = new Remote("originals")
  const inventory = {
    originals: remote.id, copies: "copies", history: "on",
    keys: ["live", "fin", "week", "eight-days", "month"].map(id => "synthetic\n" + id),
  }
  const scope = { sessions: [window("live", true), window("fin"), window("week")], paused: false, inventory }
  let uploads = new ScopedUploads(at.store, remote, () => {}, { history: { ...FAST, sessions: 1 } })
  try {
    uploads.scope(scope)
    await uploads.reconciled()
    const attempts = () => remote.requests.map(request => request.nativeId)
    assert.deepEqual(attempts(), ["live", "fin", "week", "eight-days"])
    uploads.stop()
    uploads = new ScopedUploads(await at.reopen(), remote, () => {}, { history: FAST })
    uploads.scope(scope)
    await uploads.reconciled()
    assert.deepEqual(attempts(), ["live", "fin", "week", "eight-days", "month"])
    assert.equal(uploads.status().history.whole, 5)
    console.log("originals, including restart", attempts())
  } finally {
    uploads.stop()
    await at.close()
  }
})

test("a removed claim cancels the queued send even when the store finishes after revocation", async () => {
  const at = await scratch(["first", "next"])
  const remote = new Remote("originals")
  const uploads = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
  const scope = names => ({
    sessions: [], paused: false, inventory: { originals: remote.id, copies: "copies", history: "on", keys: names.map(id => "synthetic\n" + id) },
  })
  const writing = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const durable = at.store.durable.bind(at.store)
  at.store.durable = async () => {
    writing.resolve()
    await resume.promise
    await durable()
  }
  try {
    uploads.scope(scope(["first", "next"]))
    await writing.promise
    uploads.scope(scope(["next"]))
    resume.resolve()
    await uploads.reconciled()
    assert.deepEqual(remote.requests.map(request => request.nativeId), ["next"])
    assert.equal(uploads.status().failed, 0)
  } finally {
    resume.resolve()
    uploads.stop()
    await at.close()
  }
})

test("a fresh capture in flight cannot starve the other eligible Sessions", async () => {
  for (const recent of [true, false]) {
    const at = await scratch(["first", "next", "old"])
    const remote = new Remote("originals")
    const uploads = new ScopedUploads(at.store, remote, () => {}, { history: FAST })
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    // The first Session's push held at the account, whichever request carries its bundle: with its chunks, or alone
    // after them. Held at one alone, a push that went the other way was never held, and the test waited on it for good.
    for (const route of ["pushWith", "push"]) {
      const send = remote[route].bind(remote)
      remote[route] = async (bundle, ...rest) => {
        if (bundle.nativeId === "first") {
          started.resolve()
          await release.promise
        }
        return send(bundle, ...rest)
      }
    }
    try {
      const names = ["first", "next", "old"]
      uploads.scope({
        sessions: recent ? names.slice(0, 2).map(name => window(name)) : [], paused: false,
        inventory: { originals: remote.id, copies: "copies", history: "on", keys: names.map(name => "synthetic\n" + name) },
      })
      await reaching(started.promise, "the first Session's push never reached the account, so nothing held it in flight")
      await at.capture("first")
      uploads.look()
      release.resolve()
      await uploads.reconciled()
      // The order the Sessions' bundles went in: a pack, sent before a bundle that goes alone, names no Session.
      const requests = remote.requests.filter(request => request.nativeId).map(request => request.nativeId)
      assert.deepEqual(requests.slice(0, 2), ["first", "next"])
      assert.deepEqual(requests.slice(2).sort(), ["first", "old"])
      assert.equal(uploads.status().history.whole, names.length)
    } finally {
      release.resolve()
      uploads.stop()
      await at.close()
    }
  }
})

/**
 * `promise`, or a failure saying `why` if it hasn't settled in a minute: a wait on something the code under test should
 * do, which a change that stops it doing so would leave waiting for good, the uploads' timers keeping the process up.
 */
async function reaching(promise, why) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(why)), 60_000)))])
  } finally {
    clearTimeout(timer)
  }
}

async function pairedUploads(nativeId) {
  const at = await scratch(["old", "live"])
  const originals = new Remote("originals")
  const readings = new Remote("copies")
  const lane = new HistoryLane({ ...FAST, sessions: 2 })
  const uploads = new ScopedUploads(at.store, originals, () => {}, { history: lane })
  const drawing = Promise.withResolvers()
  const release = Promise.withResolvers()
  const copies = new ReadingCopies(join(at.root, "copies"), {
    stamp: () => "stamp",
    translator: () => "translator",
    view: async path => {
      drawing.resolve()
      await release.promise
      return {
        ref: { harness: "synthetic", nativeId, path },
        view: { total: 1, translator: "translator", json: async () => [Buffer.from(JSON.stringify({ type: "text", text: path }))] },
      }
    },
  }, () => {}, { remote: () => readings, history: lane })
  return { at, originals, readings, lane, uploads, drawing, release, copies }
}

test("a revoked copy stops at the view, the original waits for its slot, and live work can still go", async () => {
  const { at, originals, readings, lane, uploads, drawing, release, copies } = await pairedUploads("revoked")
  const scope = names => ({
    paused: false,
    sessions: names.includes("live") ? [window("live", true)] : [],
    inventory: {
      originals: originals.id, copies: readings.id, history: "on",
      keys: names.map(name => "synthetic\n" + name),
      readings: [{ key: "synthetic\nrevoked", path: "revoked" }],
    },
  })
  try {
    copies.scope(scope(["revoked"]))
    copies.link({ id: readings.id, base: "https://example.com", authorization: "fixture" })
    await drawing.promise
    uploads.scope(scope(["live", "old"]))
    await uploads.settled()
    assert.deepEqual(originals.order(), ["live"])
    copies.scope(scope([]))
    release.resolve()
    await copies.settled()
    await uploads.reconciled()
    assert.deepEqual(readings.requests, [])
    assert.deepEqual(originals.order(), ["live", "old"])
    assert.equal(lane.starts.length, 2, "a canceled start still costs one place in the shared interval")
  } finally {
    release.resolve()
    copies.stop()
    uploads.stop()
    await at.close()
  }
})

test("the window's reading copies get their turn before older originals even when the views take longer", async () => {
  const { at, originals, readings, uploads, drawing, release, copies } = await pairedUploads("recent")
  const scope = {
    paused: false, sessions: [window("recent")],
    inventory: { originals: originals.id, copies: readings.id, history: "on", keys: ["synthetic\nrecent", "synthetic\nold"], readings: [] },
  }
  try {
    copies.scope(scope)
    copies.link({ id: readings.id, base: "https://example.com", authorization: "fixture" })
    await drawing.promise
    uploads.scope(scope)
    await uploads.settled()
    assert.deepEqual(originals.requests, [])
    release.resolve()
    await copies.settled()
    await uploads.reconciled()
    assert.deepEqual(readings.order(), ["recent"])
    assert.deepEqual(originals.order(), ["old"])
  } finally {
    release.resolve()
    copies.stop()
    uploads.stop()
    await at.close()
  }
})
