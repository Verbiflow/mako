import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, truncate } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { versionChunks } from "@mako/protocol/records"
import { copyFile, CopyHeaderSchema, parseCopy, readCopyHeader, ReadingCopies, ReceivedCopies } from "../dist/reading-copies.js"
import { COPIES_KEPT, CopyReader, HeldCopy, MemoryCopyStore } from "../dist/copy-reader.js"
import { ZstdFrames } from "../dist/zstd-frames.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A device's reading copies: each Session in scope written as Mako draws it (a header line, then an entry a line) when
 * it changed and its turn came, the ones at work first and more often, captured and pushed so only what changed goes
 * up; waiting on a low battery but for Sessions at work; and after a restart, nothing copied again that hasn't changed.
 */

/** A Session's view as the catalog serves it: entries by index, the decoder build that drew them. */
function sessionView(nativeId, entries) {
  return {
    view: { total: entries.length, translator: "t-1", json: async (start, end) => entries.slice(start, end).map((entry) => Buffer.from(JSON.stringify(entry))) },
    ref: { harness: "claude", nativeId, path: `/rail/${nativeId}.jsonl`, title: `Session ${nativeId}`, cwd: "/Users/ana/api" },
  }
}
/** An answer of its own, about 4 KB that doesn't compress to nothing, as a real one doesn't. */
const turn = (n) => ({ id: `e-${n}`, type: "text", text: Array.from({ length: 64 }, (_, part) => createHash("sha256").update(`${n}:${part}`).digest("hex")).join(" ") })

test("reading copies go up as Mako draws each Session, the ones at work first and more often, only what changed, and nothing again after a restart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-reading-copies-"))
  try {
    const sessions = { busy: Array.from({ length: 40 }, (_, n) => turn(n)), rest: [turn(100), turn(101)] }
    const stamps = { busy: "n:1", rest: "n:1" }
    const drawn = []
    const views = {
      view: async (path) => {
        const name = path.includes("busy") ? "busy" : "rest"
        drawn.push(name)
        return sessionView(name, sessions[name])
      },
      stamp: (path) => stamps[path.includes("busy") ? "busy" : "rest"],
      translator: () => "t-1",
    }
    let now = 1_000_000
    const remote = new MemoryRemote("gateway/d-1")
    // The first push of the one at work as slow as a loaded runner made it: the one at rest still goes after it.
    const pushWith = remote.pushWith.bind(remote)
    let slowed = false
    remote.pushWith = async (bundle, pack) => {
      if (!slowed && bundle.nativeId === "busy") {
        slowed = true
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return pushWith(bundle, pack)
    }
    const open = () => new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    const scope = (paused = false) => ({
      sessions: [
        { harness: "claude", nativeId: "busy", path: "/rail/busy.jsonl", thread: "t-busy", busy: true, tier: "now" },
        { harness: "claude", nativeId: "rest", path: "/rail/rest.jsonl", thread: "t-rest", busy: false, tier: "week" },
      ],
      paused,
    })
    const link = { id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" }

    const copies = open()
    copies.scope(scope())
    copies.link(link)
    await copies.settled()
    assert.deepEqual(remote.pushed, ["busy", "rest"], "the one at work first")
    assert.deepEqual(scope().sessions.map((session) => copies.readable(session)), [true, true], "both readable in the account")
    const lines = (await readFile(copyFile(folder, "claude", "busy"), "utf8")).trimEnd().split("\n")
    const header = CopyHeaderSchema.parse(JSON.parse(lines[0]))
    assert.deepEqual([header.nativeId, header.total, header.title, header.translator], ["busy", 40, "Session busy", "t-1"])
    assert.deepEqual(lines.slice(1).map((line) => JSON.parse(line).id), sessions.busy.map((entry) => entry.id), "then an entry a line, in order")
    const chunksBefore = remote.chunks.size

    // A turn at work: copied again once a second has gone, and only its new chunks go up.
    sessions.busy.push(turn(40))
    stamps.busy = "n:2"
    now += 999
    copies.scope(scope())
    await copies.settled()
    assert.equal(remote.pushed.length, 2, "not within a second of the last")
    assert.deepEqual([copies.readable(scope().sessions[0]), copies.current(scope().sessions[0])], [false, false], "changed since its copy: not readable as it is, until its turn")
    now += 1
    copies.scope(scope())
    await copies.settled()
    assert.deepEqual(remote.pushed.slice(2), ["busy"])
    assert.ok(remote.chunks.size - chunksBefore <= 3, `a turn sends the chunks that changed (its header's, its end's): ${remote.chunks.size - chunksBefore} of ${chunksBefore}`)

    // At rest it waits a minute; on a low battery it waits until there's more, while a Session at work still goes.
    sessions.rest.push(turn(102))
    stamps.rest = "n:2"
    sessions.busy.push(turn(41))
    stamps.busy = "n:3"
    now += 10_000
    copies.scope(scope(true))
    await copies.settled()
    assert.deepEqual(remote.pushed.slice(3), ["busy"], "waiting: only the one at work")
    now += 60_000
    copies.scope(scope(false))
    await copies.settled()
    assert.deepEqual(remote.pushed.slice(4), ["rest"])
    copies.stop()

    // A restart: what was copied is read from the copies themselves, and nothing unchanged is drawn or sent again.
    const before = drawn.length
    const again = open()
    again.scope(scope())
    again.link(link)
    await again.settled()
    assert.equal(drawn.length, before, "nothing drawn again")
    assert.equal(remote.pushed.length, 5, "nothing sent again")
    again.stop()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a capture is looked at alone and at once; captures while a look is under way are one look after it, never a look over the whole scope; and a copy waits by its size whatever its tier", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-reading-copies-captured-"))
  try {
    const names = ["a", "b", "c"]
    const sessions = Object.fromEntries(names.map((name) => [name, [turn(`${name}-1`)]]))
    const stamps = Object.fromEntries(names.map((name) => [name, "n:1"]))
    const drawn = []
    let drawing = 0
    let mostAtOnce = 0
    let hold
    const views = {
      view: async (path) => {
        const name = path.slice("/rail/".length, -".jsonl".length)
        drawing += 1
        mostAtOnce = Math.max(mostAtOnce, drawing)
        drawn.push(name)
        if (hold) await hold.promise
        drawing -= 1
        return sessionView(name, sessions[name])
      },
      stamp: (path) => stamps[path.slice("/rail/".length, -".jsonl".length)],
      translator: () => "t-1",
    }
    let now = 3_000_000
    const remote = new MemoryRemote("gateway/d-1")
    const copies = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    const scope = { sessions: names.map((name) => ({ harness: "claude", nativeId: name, path: `/rail/${name}.jsonl`, thread: `t-${name}`, busy: true, tier: "now" })), paused: false }
    copies.scope(scope)
    copies.link({ id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" })
    await copies.settled()
    assert.deepEqual(drawn.splice(0), ["a", "b", "c"])

    // Each changed; "a" is captured, and its look is held while "b" is captured three times and a Session out of scope once.
    now += 3_000
    for (const name of names) {
      sessions[name].push(turn(`${name}-2`))
      stamps[name] = "n:2"
    }
    hold = Promise.withResolvers()
    copies.changed("claude", "a")
    for (let waited = 0; drawn.length === 0 && waited < 200; waited++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(drawn, ["a"], "a capture is looked at alone, at once")
    for (let n = 0; n < 3; n++) copies.changed("claude", "b")
    copies.changed("claude", "not-in-scope")
    copies.changed("codex", "a")
    assert.deepEqual(drawn, ["a"], "nothing more while that look runs")
    hold.resolve()
    hold = undefined
    await copies.settled()
    assert.deepEqual(drawn.splice(0), ["a", "b"], "then the captured one, once; the uncaptured \"c\" waits for the look over the scope")
    assert.equal(mostAtOnce, 1, "one look at a time")

    // A large copy waits by its size at rest too: one of 800 MiB waits 80 s since it went, not the minute a small one
    // at rest does. Read after a restart from the copy itself, as its size on disk.
    copies.stop()
    const file = copyFile(folder, "claude", "c")
    const header = CopyHeaderSchema.parse(JSON.parse((await readFile(file, "utf8")).split("\n")[0]))
    await truncate(file, 800 * 1024 * 1024)
    const atRest = { sessions: [{ harness: "claude", nativeId: "c", path: "/rail/c.jsonl", thread: "t-c", busy: false, tier: "week" }], paused: false }
    const later = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    now = header.at + 61_000
    later.scope(atRest)
    later.link({ id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" })
    await later.settled()
    assert.deepEqual(drawn, [], "a minute isn't enough for a copy this size")
    now = header.at + 80_001
    later.scope({ ...atRest })
    await later.settled()
    assert.deepEqual(drawn.splice(0), ["c"], "its size's wait is")
    later.stop()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("busy copies share the first refresh by size and later ones by measured CPU time", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-reading-copies-share-"))
  try {
    const names = ["a", "b", "c", "d"]
    const sessions = Object.fromEntries(names.map((name) => [name, [turn(`${name}-1`)]]))
    const stamps = Object.fromEntries(names.map((name) => [name, "n:1"]))
    const drawn = []
    let now = 7_000_000
    let cpu = 0
    // Opening the first view costs 15 s. Each refresh takes 1 s but uses only 300 ms of CPU.
    const views = {
      view: async (path) => {
        const name = path.slice("/rail/".length, -".jsonl".length)
        drawn.push(name)
        const cold = name === "a" && stamps.a === "n:1"
        now += cold ? 15_000 : 1_000
        cpu += cold ? 15_000 : 300
        return sessionView(name, sessions[name])
      },
      stamp: (path) => stamps[path.slice("/rail/".length, -".jsonl".length)],
      translator: () => "t-1",
    }
    const remote = new MemoryRemote("gateway/d-1")
    const copies = new ReadingCopies(folder, views, () => {}, { now: () => now, cpuMs: () => cpu, remote: () => remote })
    const scope = { sessions: names.map((name) => ({ harness: "claude", nativeId: name, path: `/rail/${name}.jsonl`, thread: `t-${name}`, busy: true, tier: "now" })), paused: false }
    copies.scope(scope)
    copies.link({ id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" })
    await copies.settled()
    assert.deepEqual(drawn.splice(0), names)

    const changeAll = async (version) => {
      for (const name of names) {
        sessions[name].push(turn(`${name}-${version}`))
        stamps[name] = `n:${version}`
      }
      copies.scope({ ...scope })
      await copies.settled()
    }

    // Four busy Sessions share the first refresh. Charging the cold decode again would stall "a" for 20 minutes.
    const opened = now
    now += 500
    await changeAll(2)
    assert.deepEqual(drawn, [], "even the first refresh shares the budget")
    now = opened + 4_000
    copies.scope({ ...scope })
    await copies.settled()
    assert.deepEqual(drawn.splice(0), names, "every Session gets a first refresh")

    // The four refreshes cost 300 ms each. At a twentieth of a core each waits 24 s.
    const wrote = now
    now += 5_000
    await changeAll(3)
    assert.deepEqual(drawn, [], "the measured refresh cost now governs all four")
    now = wrote + 24_500
    copies.scope({ ...scope })
    await copies.settled()
    assert.deepEqual(drawn.splice(0), names, "and go once the share allows")

    // Alone at work, the same copy goes after 6 s: a Session's pace is its own again once the others rest.
    const alone = { sessions: [scope.sessions[3], ...scope.sessions.slice(0, 3).map((session) => ({ ...session, busy: false, tier: "week" }))], paused: false }
    const wroteAlone = now
    sessions.d.push(turn("d-4"))
    stamps.d = "n:4"
    now += 5_000
    copies.scope(alone)
    await copies.settled()
    assert.deepEqual(drawn, [], "300 ms over a twentieth of a core is 6 s")
    now = wroteAlone + 6_500
    copies.scope({ ...alone })
    await copies.settled()
    assert.deepEqual(drawn.splice(0), ["d"])
    copies.stop()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a Session changed before its turn goes when its turn comes, unasked; a large copy is written a slice at a time, and one whose view closed under it waits for the next look", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-reading-copies-turn-"))
  try {
    const entries = Array.from({ length: 600 }, (_, n) => turn(n))
    let stamp = "n:1"
    let closeAfter = Infinity
    let slices = 0
    const views = {
      view: async () => ({
        view: {
          total: entries.length,
          translator: "t-1",
          json: async (start, end) => {
            if (slices++ >= closeAfter) throw new Error("database is not open")
            return entries.slice(start, end).map((entry) => Buffer.from(JSON.stringify(entry)))
          },
        },
        ref: { harness: "claude", nativeId: "big", path: "/rail/big.jsonl", title: "Big" },
      }),
      stamp: () => stamp,
      translator: () => "t-1",
    }
    let now = 5_000_000
    const remote = new MemoryRemote("gateway/d-1")
    const logged = []
    const copies = new ReadingCopies(folder, views, (level, message) => logged.push(message), { now: () => now, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "big", path: "/rail/big.jsonl", thread: "t-big", busy: true, tier: "now" }], paused: false }
    copies.scope(scope)
    copies.link({ id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" })
    await copies.settled()
    assert.deepEqual(remote.pushed, ["big"])
    assert.ok(slices >= 9, `written a slice at a time: ${slices} slices of 600 entries`)

    // A turn lands half a second after the copy: it isn't copied then, and goes once its second has come, with
    // nothing else asking.
    entries.push(turn(600))
    stamp = "n:2"
    now += 500
    copies.changed("claude", "big")
    await copies.settled()
    assert.deepEqual(remote.pushed, ["big"], "not before its turn")
    now += 500
    for (let waited = 0; remote.pushed.length < 2 && waited < 100; waited++) await new Promise((resolve) => setTimeout(resolve, 10))
    await copies.settled()
    assert.deepEqual(remote.pushed, ["big", "big"], "once its turn came, unasked")

    // The view is written again under a copy: that copy is left, its file untouched, and the next look writes it.
    entries.push(turn(601))
    stamp = "n:3"
    now += 2_000
    slices = 0
    closeAfter = 1
    copies.changed("claude", "big")
    await copies.settled()
    assert.deepEqual(remote.pushed, ["big", "big"], "nothing went from a copy cut short")
    assert.ok(logged.includes("a copy was left for the next look"))
    const kept = (await readFile(copyFile(folder, "claude", "big"), "utf8")).trimEnd().split("\n")
    assert.equal(kept.length, 1 + 601, "the last whole copy stands")
    closeAfter = Infinity
    copies.changed("claude", "big")
    await copies.settled()
    assert.deepEqual(remote.pushed, ["big", "big", "big"])
    copies.stop()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("another device reads a copy as it stands: the newest version, a page at a time, read again once it's had a while, and nothing for a Session with none", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-received-copies-"))
  try {
    const entries = Array.from({ length: 250 }, (_, n) => turn(n))
    let stamp = "n:1"
    const views = { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }
    let ownerNow = 2_000_000
    let now = 2_000_000
    const remote = new MemoryRemote("gateway/d-studio")
    const owner = new ReadingCopies(join(folder, "studio"), views, () => {}, { now: () => ownerNow, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    const link = { id: "https://cloud.test/v1/devices/studio/records", base: "https://cloud.test/v1/devices/studio/records", authorization: "Bearer b" }
    const display = { session: crypto.randomUUID(), tag: "b".repeat(64) }
    scope.sessions[0].display = display
    owner.scope(scope)
    owner.link(link)
    await owner.settled()

    let pulls = 0
    const counted = new Proxy(remote, { get: (target, name) => (name === "pull" ? (...args) => (pulls++, target.pull(...args)) : typeof target[name] === "function" ? target[name].bind(target) : target[name]) })
    const reader = new ReceivedCopies(join(folder, "laptop"), { now: () => now, remote: () => counted })
    const newest = await reader.page(link, "claude", "s-1", undefined, 100)
    assert.deepEqual([newest.start, newest.total, newest.entries.length, newest.header.title], [150, 250, 100, "Session s-1"])
    assert.deepEqual(newest.entries.map((entry) => entry.id), entries.slice(150).map((entry) => entry.id), "the newest page, whole entries in order")
    const earlier = await reader.page(link, "claude", "s-1", newest.start, 100)
    assert.deepEqual([earlier.start, earlier.entries[0].id], [50, "e-50"], "then the page before it")
    assert.equal(pulls, 1, "paging back reads it once")

    // The owner's next turn: read once the last read has had 10 s.
    entries.push(turn(250))
    stamp = "n:2"
    ownerNow += 10_000
    owner.scope(scope)
    await owner.settled()
    assert.deepEqual(remote.versions.map((each) => each.version.kind), ["replace", "replace"], "a copy is taken whole each time, never as an append")
    now += 9_000
    assert.equal((await reader.page(link, "claude", "s-1", undefined, 10)).total, 250, "within 10 s of the last read: as it was")
    assert.deepEqual(JSON.parse(remote.versions.at(-1).version.detail).display, display)
    assert.deepEqual(newest.header.display, display)
    const before = pulls
    const both = await Promise.all([1, 2].map(() => reader.page(link, "claude", "s-1", undefined, 10, newest.through + 1)))
    assert.deepEqual(both.map(page => page.total), [251, 251])
    assert.equal(pulls, before + 1)
    assert.ok(both[0].through > newest.through)
    await reader.page(link, "claude", "s-1", undefined, 10, both[0].through)
    assert.equal(pulls, before + 1, "a repeated notice uses the same copy")
    now += 1_000
    assert.equal((await reader.page(link, "claude", "s-1", undefined, 10)).total, 251, "then the newest")
    assert.equal(await reader.page(link, "claude", "nobody", undefined, 10), null)

    // An old demand was already on the wire when a newer version committed.
    remote.answersHead = true
    const arrived = Promise.withResolvers()
    const release = Promise.withResolvers()
    const head = remote.head.bind(remote)
    let heads = 0
    remote.head = async (...args) => {
      heads++
      const held = await head(...args)
      if (heads === 1) {
        arrived.resolve()
        await release.promise
      }
      return held
    }
    now += 10_000
    const inFlight = reader.page(link, "claude", "s-1", undefined, 10)
    await arrived.promise
    entries.push(turn(251))
    stamp = "n:3"
    ownerNow += 10_000
    owner.scope(scope)
    await owner.settled()
    const demand = minimum => reader.page(link, "claude", "s-1", undefined, 10, minimum)
    const waiting = [demand(3), demand(3)]
    release.resolve()
    assert.equal((await inFlight).through, 2)
    assert.deepEqual((await Promise.all(waiting)).map(page => page.through), [3, 3])
    assert.equal(heads, 2, "one shared trailing head")
    remote.head = async () => { heads++; throw new Error("offline") }
    assert.deepEqual((await Promise.all([demand(4), demand(4)])).map(page => page.through), [3, 3])
    assert.equal(heads, 3, "a kept result does not retry")
    owner.stop()
    reader.close()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

/** A remote counting what it's asked, and failing every call once it's `down` (the account out of reach). */
function watched(remote) {
  const asked = { head: 0, pull: 0, readChunks: 0, hashes: 0, down: false, corrupt: false }
  const proxy = new Proxy(remote, {
    get: (target, name) => {
      if (typeof target[name] !== "function") return target[name]
      return async (...args) => {
        if (asked.down) throw new Error("offline")
        if (name in asked) asked[name]++
        if (name === "readChunks") asked.hashes += args[0].length
        const answer = await target[name](...args)
        if (name === "readChunks" && asked.corrupt) return answer.map((chunk) => ({ ...chunk, codec: 0, body: Buffer.from("not this chunk") }))
        return answer
      }
    },
  })
  return { proxy, asked }
}

test("an eviction while a newer page downloads cannot strand the shared prefix offline", async () => {
  const store = new MemoryCopyStore()
  const bodies = new Map()
  const makeHead = (nativeId, through, total) => {
    const chunks = []
    let size = 0
    const add = value => {
      const body = Buffer.from(JSON.stringify(value) + "\n")
      const hash = createHash("sha256").update(body).digest("hex")
      bodies.set(hash, { hash, body, codec: 0, size: body.length })
      chunks.push(hash)
      size += body.length
    }
    add({ copy: 1, harness: "claude", nativeId, translator: "t", total, stamp: String(through), at: through })
    for (let i = 0; i < total; i++) add({ id: String(i), type: "text", text: (i < 9 ? "a" : String(through)).repeat(60_000) })
    return { through, units: [{ key: "session.copy", versions: [{ kind: "replace", size: total ? size : 64 * 1024 * 1024, chunks: chunks.join("") }] }] }
  }
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const large = makeHead("large", 1, 0)
  let head = makeHead("session", 2, 19)
  const remote = {
    head: async (_provider, name) => name === "large" ? large : head,
    readChunks: async hashes => hashes.map(hash => bodies.get(hash)),
  }
  const create = () => new CopyReader({ store, remote: () => remote, decode: frame => frame })
  const reader = create()
  const open = () => reader.open("studio", "claude", "session", { fresh: true })
  await (await open()).fill()
  head = makeHead("session", 3, 19)
  const read = remote.readChunks
  remote.readChunks = async hashes => {
    remote.readChunks = read
    started.resolve()
    await resume.promise
    return read(hashes)
  }
  const pending = open()
  await started.promise
  await reader.open("studio", "claude", "large")
  assert.equal((await store.manifests()).length, 1)
  resume.resolve()
  const next = await pending
  await next.fill()
  assert.ok(next.whole)
  assert.equal((await store.chunks(versionChunks(next.manifest))).size, 20)
  remote.head = remote.readChunks = async () => { throw new Error("offline") }
  const restarted = await create().open("studio", "claude", "session")
  assert.deepEqual(await restarted.read(), await next.read())
})

function restoreFixture(firstSize, now = () => 1) {
  const store = new MemoryCopyStore()
  const bodies = new Map()
  const chunk = value => {
    const body = Buffer.from(JSON.stringify(value) + "\n")
    const hash = createHash("sha256").update(body).digest("hex")
    bodies.set(hash, { hash, body, codec: 0, size: body.length })
    return hash
  }
  const shared = chunk(turn(1))
  const remote = {
    head: async (_provider, nativeId) => {
      const header = chunk({ copy: 1, harness: "claude", nativeId, translator: "t", total: 1, stamp: "one", at: 1 })
      const chunks = header + (nativeId === "other" ? chunk(turn(2)) : shared)
      const size = nativeId === "second" ? 64 * 1024 * 1024 : nativeId === "first" ? firstSize : 5000
      return { through: 1, units: [{ key: "session.copy", versions: [{ kind: "replace", size, chunks }] }] }
    },
    readChunks: async hashes => hashes.map(hash => bodies.get(hash)),
  }
  const create = () => new CopyReader({ store, now, remote: () => remote, decode: frame => frame, digest: async body => createHash("sha256").update(body).digest("hex") })
  return { store, remote, create }
}

test("a queued scan cannot take offline space from a later open", async () => {
  const { store, create } = restoreFixture(64 * 1024 * 1024)
  const reader = create()
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const keep = store.keepManifest.bind(store)
  store.keepManifest = async (...args) => {
    store.keepManifest = keep
    started.resolve()
    await resume.promise
    await keep(...args)
  }
  const first = reader.open("studio", "claude", "first")
  await started.promise
  const scan = reader.scan("studio", "claude", "second")
  const last = reader.open("studio", "claude", "other")
  // Let the in-memory scan and open both queue behind the first save.
  await new Promise(resolve => setImmediate(resolve))
  resume.resolve()
  await Promise.all([first, scan, last])
  assert.deepEqual((await store.manifests()).map(([key]) => key), ["studio\nclaude\nother"])
})

async function interleavedRestore(firstSize, { scanDuringRestore = false } = {}) {
  let clock = 1
  const { store, remote, create } = restoreFixture(firstSize, () => clock)
  const reader = create()
  const open = name => reader.open("studio", "claude", name, { fresh: true })
  await open("first")
  await open("second")
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const keep = store.keepChunks.bind(store)
  store.keepChunks = async chunks => {
    store.keepChunks = keep
    await keep(chunks)
    started.resolve()
    await resume.promise
  }
  const restoring = open("first")
  await started.promise
  const scan = scanDuringRestore ? reader.scan("studio", "claude", "first") : undefined
  // Let the scan read its head and wait on the save of the same Session.
  if (scan) {
    await new Promise(resolve => setImmediate(resolve))
    clock++
  }
  // All other operations, including hashing, complete within this turn.
  const other = await Promise.race([open("other"), new Promise(resolve => setImmediate(resolve))])
  resume.resolve()
  assert.ok(other, "the unrelated open waited behind the restore")
  assert.deepEqual((await other.read()).entries, [turn(2)])
  await Promise.all([restoring, scan])
  remote.head = remote.readChunks = async () => { throw new Error("offline") }
  return { store, restart: name => create().open("studio", "claude", name) }
}

test("a late restoration cannot displace the more recent open offline, even when clocks tie", async () => {
  const { store, restart } = await interleavedRestore(64 * 1024 * 1024)
  assert.deepEqual((await store.manifests()).map(([key]) => key), ["studio\nclaude\nother"])
  assert.deepEqual((await (await restart("other")).read()).entries, [turn(2)])
})

test("a scan waiting for its own restore cannot evict a later open offline", async () => {
  const { restart } = await interleavedRestore(64 * 1024 * 1024, { scanDuringRestore: true })
  assert.deepEqual((await (await restart("other")).read()).entries, [turn(2)])
})

test("a delayed scan keeps the timestamp of its head for offline retention", async () => {
  const { store } = await interleavedRestore(5000, { scanDuringRestore: true })
  assert.equal((await store.manifest("studio\nclaude\nfirst")).readAt, 1)
  assert.equal((await store.manifest("studio\nclaude\nother")).readAt, 2)
})

test("an unrelated open can evict shared chunks during a restore without breaking offline restart", async () => {
  const { restart } = await interleavedRestore(5000)
  assert.deepEqual((await (await restart("first")).read()).entries, [turn(1)])
  assert.deepEqual((await (await restart("other")).read()).entries, [turn(2)])
})

test("a late background check cannot replace a demanded copy, even when the check loses its link", async () => {
  for (const outcome of ["old", "offline", "missing"]) {
    const store = new MemoryCopyStore()
    const bodies = new Map()
    const head = through => {
      const header = { copy: 1, harness: "claude", nativeId: "session", translator: "t", total: 1, stamp: String(through), at: through }
      const body = Buffer.from(JSON.stringify(header) + "\n" + JSON.stringify(turn(through)) + "\n")
      const hash = createHash("sha256").update(body).digest("hex")
      bodies.set(hash, { hash, body, codec: 0, size: body.length })
      return { through, units: [{ key: "session.copy", versions: [{ kind: "replace", size: body.length, chunks: hash }] }] }
    }
    const stale = head(2)
    await store.keepChunks(new Map([...bodies].map(([hash, chunk]) => [hash, chunk.body])))
    const delayed = Promise.withResolvers()
    const remote = { head: async () => head(1), readChunks: async hashes => hashes.map(hash => bodies.get(hash)) }
    const changed = []
    const reader = () => new CopyReader({ store, remote: () => remote, decode: frame => frame, changed: () => changed.push(true) })
    const open = (from, how) => from.open("studio", "claude", "session", how)
    const first = await open(reader())
    remote.head = () => delayed.promise
    const current = reader()
    assert.equal((await open(current)).manifest.through, 1)
    remote.head = async () => head(3)
    assert.equal((await open(current, { minimum: 3 })).manifest.through, 3)
    if (outcome === "offline") delayed.reject(new Error("offline"))
    else delayed.resolve(outcome === "old" ? stale : null)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal((await open(current)).manifest.through, 3)
    assert.equal(current.reads()[0].through, 3)
    assert.equal((await store.manifests())[0][1].through, 3)
    assert.deepEqual(changed, [])
    assert.equal((await store.chunks(versionChunks(first.manifest))).size, 1, "replacement cannot retire bytes shared with other readers")

    const [[key, manifest]] = await store.manifests()
    await store.forget([key], versionChunks(manifest))
    remote.head = remote.readChunks = async () => { throw new Error("offline") }
    await open(current, { fresh: true })
    const reopened = await open(reader(), { fresh: true })
    assert.deepEqual((await reopened.read()).entries, [turn(3)], "same head restores the evicted bytes before publishing its manifest")
  }
})

test("opening Sessions in the same millisecond respects both cache bounds and keeps the newest", async () => {
  const store = new MemoryCopyStore()
  let heads = 0
  const remote = {
    head: async (_harness, nativeId) => {
      heads++
      const body = Buffer.from(JSON.stringify({ copy: 1, harness: "claude", nativeId, translator: "t", stamp: "1", at: 1, total: 0 }) + "\n")
      const hash = createHash("sha256").update(body).digest("hex")
      await store.keepChunks(new Map([[hash, body]]))
      return { through: 1, units: [{ key: "session.copy", versions: [{ kind: "replace", size: body.length, chunks: hash }] }] }
    },
  }
  const reader = new CopyReader({ store, remote: () => remote, decode: frame => frame, now: () => 1 })
  const open = index => reader.open("studio", "claude", String(index))
  for (let index = 0; index <= COPIES_KEPT; index++) await open(index)
  assert.equal((await store.manifests()).length, COPIES_KEPT)
  const before = heads
  for (let index = COPIES_KEPT; index > COPIES_KEPT - 3; index--) await open(index)
  assert.equal(heads, before, "three most recent views held")
  await open(0)
  assert.equal(heads, before + 1, "the oldest view must ask again")
})

test("paging back after a disconnect joins split characters and keeps the newest duplicate ID", async () => {
  const entries = ["old", "🌊", "middle", "new"].map((text, n) => ({ id: n === 3 ? "0" : String(n), type: "text", text: text + "x".repeat(512 * 1024) }))
  const header = { copy: 1, harness: "claude", nativeId: "s-1", translator: "t-1", stamp: "1", at: 1, total: entries.length }
  const line = n => Buffer.from(JSON.stringify(entries[n]))
  const split = line(1).indexOf("🌊") + 1
  for (const ending of ["", "\n"]) {
    const bodies = [
      Buffer.from(JSON.stringify(header) + "\n"), line(0),
      Buffer.concat([Buffer.from("\n"), line(1).subarray(0, split)]),
      line(1).subarray(split, split + 1), line(1).subarray(split + 1),
      Buffer.concat([Buffer.from("\n"), line(2), Buffer.from("\n")]), Buffer.concat([line(3), Buffer.from(ending)]),
    ]
    const chunks = new Map(bodies.map(body => [createHash("sha256").update(body).digest("hex"), body]))
    const manifest = { chunks: [...chunks.keys()].join(""), size: bodies.reduce((sum, body) => sum + body.length, 0) }
    let offline = false
    const copy = new HeldCopy(manifest, async hashes => {
      if (offline) throw new Error("offline")
      return { chunks: new Map(hashes.map(hash => [hash, chunks.get(hash)])), fetched: hashes.length, bytes: 0 }
    }, () => {})
    assert.deepEqual((await copy.page(undefined, 2)).entries, entries.slice(2))
    assert.equal(copy.whole, false)
    offline = true
    await assert.rejects(copy.page(2, 2), /offline/)
    assert.deepEqual(await copy.entry("0"), entries[3])
    offline = false
    const [older] = await Promise.all([copy.page(2, 2), copy.fill()])
    assert.deepEqual(older.entries, entries.slice(0, 2))
    assert.deepEqual((await copy.read()).entries, entries)
    assert.deepEqual(await copy.entry("1"), entries[1])
    assert.deepEqual(await copy.entry("0"), entries[3])
  }
})

test("every device reads a copy the same way: its current versions at once, the newest page from a few chunks at the end, earlier pages and entries by ID as asked, and what it read kept for when the account's out of reach", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-reader-"))
  const frames = new ZstdFrames()
  try {
    // About 4 MB of copy: far more chunks than its newest page needs.
    const entries = Array.from({ length: 1000 }, (_, n) => turn(n))
    let stamp = "n:1"
    let now = 3_000_000
    const remote = new MemoryRemote("gateway/d-studio")
    remote.answersHead = true
    const owner = new ReadingCopies(join(folder, "studio"), { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }, () => {}, { now: () => now, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    owner.scope(scope)
    owner.link({ id: "d-studio", base: "https://cloud.test/v1/devices/d-studio/records", authorization: "Bearer b" })
    await owner.settled()
    const whole = parseCopy(await readFile(copyFile(join(folder, "studio"), "claude", "s-1"), "utf8"))

    const store = new MemoryCopyStore()
    const logged = []
    const { proxy, asked } = watched(remote)
    const reader = () => new CopyReader({ remote: () => proxy, store, decode: (frame) => frames.decompress(frame), now: () => now, log: (level, message, fields) => logged.push({ level, message, ...fields }) })
    const phone = reader()
    const copy = await phone.open("d-studio", "claude", "s-1")
    assert.ok(copy.chunkCount > 4 * copy.tailChunks - 1, `a copy of many chunks (${copy.chunkCount})`)
    const newest = await copy.page(undefined, 80)
    assert.deepEqual([newest.start, newest.total, newest.header.title], [920, 1000, "Session s-1"])
    assert.deepEqual(newest.entries, whole.entries.slice(920), "the newest page, as the whole copy has it")
    assert.deepEqual([asked.head, asked.pull], [1, 0], "its current versions in one answer, no versions pulled")
    assert.ok(asked.hashes <= copy.tailChunks + 1, `the newest page from its last chunks and its header's (${asked.hashes} of ${copy.chunkCount})`)
    assert.equal(copy.whole, false)

    // Once drawn, the rest filled in from the end back: paging back then reads nothing more.
    await copy.fill()
    assert.equal(copy.whole, true)
    const filled = asked.hashes
    let before = newest.start
    const paged = [...newest.entries]
    while (before > 0) {
      const page = await copy.page(before, 80)
      paged.unshift(...page.entries)
      before = page.start
    }
    assert.deepEqual(paged, whole.entries, "paging back reaches the first entry, every entry once and in order")
    assert.ok(filled <= copy.chunkCount, `every chunk asked once (${filled} of ${copy.chunkCount})`)
    assert.equal(asked.hashes, filled)
    assert.deepEqual(await copy.entry("e-3"), whole.entries[3])
    assert.equal(await copy.entry("e-nobody"), null)
    assert.deepEqual(phone.reads().at(-1), { ...phone.reads().at(-1), via: "head", size: copy.manifest.size }, "the read, said")

    // Within 10 s: the same copy, nothing asked; then its current versions again, the same chunks: nothing fetched.
    const hashes = asked.hashes
    assert.equal(await phone.open("d-studio", "claude", "s-1"), copy)
    now += 10_000
    assert.equal(await phone.open("d-studio", "claude", "s-1"), copy, "unchanged, the copy already held")
    assert.deepEqual([asked.head, asked.hashes], [2, hashes])

    // A larger Session evicted this saved copy while the window held it. If the same
    // head reinstates only the manifest, the next refresh can leave all shared bytes missing.
    const [[savedKey]] = await store.manifests()
    await store.forget([savedKey], versionChunks(copy.manifest))
    assert.equal(await phone.open("d-studio", "claude", "s-1", { fresh: true }), copy)
    assert.equal(asked.hashes, hashes)

    // Its next turn: a new version, read from the chunks it doesn't have yet.
    entries.push(turn(1000))
    stamp = "n:2"
    now += 10_000
    owner.scope(scope)
    await owner.settled()
    const load = store.chunks.bind(store)
    const lookedUp = []
    store.chunks = hashes => {
      lookedUp.push(...hashes)
      return load(hashes)
    }
    const next = await phone.open("d-studio", "claude", "s-1")
    assert.notEqual(next, copy)
    assert.equal((await next.page(undefined, 1)).entries[0].id, "e-1000")
    assert.equal(copy.total, 1000, "the version paged through stays as it was")
    assert.equal(next.whole, false, "opening the newest page leaves earlier lines to the fill")
    await next.fill()
    assert.deepEqual((await next.read()).entries, entries)
    assert.deepEqual((await copy.read()).entries, whole.entries)
    const previous = versionChunks(copy.manifest)
    const unchanged = versionChunks(next.manifest).filter((hash, index) => previous[index] === hash)
    assert.ok(unchanged.length > copy.tailChunks)
    assert.equal(lookedUp.filter(hash => unchanged.includes(hash)).length, 0, "unchanged chunks already held never cross storage again")

    // The account out of reach: a reader that's never read it opens what this one kept, as it was last read.
    asked.down = true
    const offline = await reader().open("d-studio", "claude", "s-1")
    assert.equal((await offline.page(undefined, 1)).entries[0].id, "e-1000")
    assert.equal(offline.manifest.through, next.manifest.through)
    assert.deepEqual((await offline.read()).entries, entries, "all shared chunks survived eviction, refresh and offline restart")
    asked.down = false

    // A chunk that isn't what its hash says is refused, never kept or drawn.
    const untouched = new MemoryCopyStore()
    const fresh = new CopyReader({ remote: () => proxy, store: untouched, decode: (frame) => frames.decompress(frame), now: () => now })
    asked.corrupt = true
    await assert.rejects(fresh.open("d-studio", "claude", "s-1"), /isn't the one its hash names/)
    assert.deepEqual([(await untouched.manifests()).length, (await untouched.chunks(versionChunks(next.manifest))).size], [0, 0], "nothing of it kept")
    asked.corrupt = false
    assert.equal((await (await fresh.open("d-studio", "claude", "s-1")).page(undefined, 1)).entries[0].id, "e-1000", "and read again once the account answers right")
    assert.equal(await phone.open("d-studio", "claude", "nobody"), null, "a Session with no copy: none")
    owner.stop()
  } finally {
    frames.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a copy's head is padded so its length holds while its stamp's digits come and go, and reads in every reader as the copies before it did", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-head-"))
  const frames = new ZstdFrames()
  try {
    const entries = Array.from({ length: 300 }, (_, n) => turn(n))
    // A records' stamp as the catalog makes one: its time's digits after the point come and go.
    const stamps = ["n:100:1795867090785.7002:", "n:2100:1795867091785.1:", "n:9100:1795867092785.12345:", "n:10100:1795867093786:", "n:110100:1795867094785.224:"]
    let stamp = stamps[0]
    let now = 5_000_000
    const remote = new MemoryRemote("gateway/d-studio")
    remote.answersHead = true
    const owner = new ReadingCopies(join(folder, "studio"), { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }, () => {}, { now: () => now, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    owner.scope(scope)
    owner.link({ id: "d-studio", base: "https://cloud.test/v1/devices/d-studio/records", authorization: "Bearer b" })
    await owner.settled()
    const file = copyFile(join(folder, "studio"), "claude", "s-1")
    const store = new MemoryCopyStore()
    const reader = new CopyReader({ remote: () => remote, store, decode: (frame) => frames.decompress(frame), now: () => now })
    let width
    for (const [n, each] of stamps.entries()) {
      if (n) {
        stamp = each
        entries.push(turn(300 + n))
        now += 60_000
        owner.scope(scope)
        await owner.settled()
      }
      const bytes = await readFile(file)
      const head = bytes.subarray(0, bytes.indexOf(0x0a) + 1)
      width ??= head.length
      assert.equal(head.length, width, `the head as long as the first, whatever its stamp's length (${each})`)
      const line = head.toString().slice(0, -1)
      assert.match(line, /^\{.*\} +$/, "its JSON, then spaces")
      // Each reader parses a copy's first line as `CopyHeaderSchema.parse(JSON.parse(line))`, as every build before
      // the padding did (`parseCopy`, `readCopyHeader`, `HeldCopy.ready`): JSON's whitespace after the value is skipped.
      const header = CopyHeaderSchema.parse(JSON.parse(line))
      assert.deepEqual([header.copy, header.stamp, header.total, header.title], [1, `${each}\nt-1`, entries.length, "Session s-1"])
      assert.deepEqual(parseCopy(bytes.toString()), { header, entries }, "the whole copy, read")
      assert.deepEqual(await readCopyHeader(file), header, "its header, read alone")
      now += 10_000
      const copy = await reader.open("d-studio", "claude", "s-1", { fresh: true })
      const page = await copy.page(undefined, 5)
      assert.deepEqual([page.header, page.total, page.entries], [header, entries.length, entries.slice(-5)], "the newest page, from the account")
      assert.deepEqual((await copy.read()).entries, entries, "and all of it")
      assert.deepEqual(await copy.entry("e-3"), entries[3])
    }
    owner.stop()
  } finally {
    frames.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("where a reader can say a copy changed, one it kept opens at once from its own storage, nothing asked first, and the account's newer one is said after", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-reader-kept-"))
  const frames = new ZstdFrames()
  try {
    const entries = Array.from({ length: 200 }, (_, n) => turn(n))
    let stamp = "n:1"
    let now = 5_000_000
    const remote = new MemoryRemote("gateway/d-studio")
    remote.answersHead = true
    const owner = new ReadingCopies(join(folder, "studio"), { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }, () => {}, { now: () => now, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    owner.scope(scope)
    owner.link({ id: "d-studio", base: "https://cloud.test/v1/devices/d-studio/records", authorization: "Bearer b" })
    await owner.settled()

    const store = new MemoryCopyStore()
    const { proxy, asked } = watched(remote)
    const changed = []
    const reader = () => new CopyReader({ remote: () => proxy, store, decode: (frame) => frames.decompress(frame), now: () => now, changed: (...named) => changed.push(named) })
    // Read once, and filled: what a page that opened it before keeps.
    await (await reader().open("d-studio", "claude", "s-1")).fill()
    entries.push(turn(200))
    stamp = "n:2"
    now += 10_000
    owner.scope(scope)
    await owner.settled()

    // The page again, the account's copy newer meanwhile: what it kept opens before the account is asked.
    let release
    asked.held = new Promise((resolve) => (release = resolve))
    const heads = asked.head
    const gate = new Proxy(proxy, { get: (target, name) => (name === "head" ? async (...args) => (await asked.held, target.head(...args)) : target[name]) })
    const gated = new CopyReader({ remote: () => gate, store, decode: (frame) => frames.decompress(frame), now: () => now, changed: (...named) => changed.push(named) })
    const opened = await gated.open("d-studio", "claude", "s-1")
    assert.equal((await opened.page(undefined, 1)).entries[0].id, "e-199", "the copy it kept, its newest page from storage")
    assert.equal(asked.head, heads, "nothing asked of the account before it opened")
    assert.equal(gated.reads().at(-1).via, "kept")
    release()
    for (let tries = 0; !changed.length && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(changed, [["d-studio", "claude", "s-1"]], "the account's newer copy is said once it's read")
    assert.equal((await (await gated.open("d-studio", "claude", "s-1")).page(undefined, 1)).entries[0].id, "e-200", "and read again, it's the newer one")
    // Unchanged in the account, nothing is said.
    const quiet = []
    const again = new CopyReader({ remote: () => proxy, store, decode: (frame) => frames.decompress(frame), now: () => now, changed: (...named) => quiet.push(named) })
    assert.equal((await (await again.open("d-studio", "claude", "s-1")).page(undefined, 1)).entries[0].id, "e-200")
    await again.open("d-studio", "claude", "s-1", { fresh: true })
    assert.deepEqual(quiet, [])
    // Without `changed` (a Mac's reader), the account is asked before it opens, as before.
    const before = asked.head
    await new CopyReader({ remote: () => proxy, store, decode: (frame) => frames.decompress(frame), now: () => now }).open("d-studio", "claude", "s-1")
    assert.equal(asked.head, before + 1)
    owner.stop()
  } finally {
    frames.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("from a gateway without the current versions at once, a copy is pulled, and read again from where it was pulled to", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-reader-pull-"))
  const frames = new ZstdFrames()
  try {
    const entries = Array.from({ length: 30 }, (_, n) => turn(n))
    let stamp = "n:1"
    let now = 4_000_000
    const remote = new MemoryRemote("gateway/d-studio")
    const owner = new ReadingCopies(join(folder, "studio"), { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }, () => {}, { now: () => now, remote: () => remote })
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    owner.scope(scope)
    owner.link({ id: "d-studio", base: "https://cloud.test/v1/devices/d-studio/records", authorization: "Bearer b" })
    await owner.settled()
    const pulled = []
    const pulling = new Proxy(remote, { get: (target, name) => (name === "pull" ? (...args) => (pulled.push(args[2]), target.pull(...args)) : typeof target[name] === "function" ? target[name].bind(target) : target[name]) })
    const reader = new CopyReader({ remote: () => pulling, store: new MemoryCopyStore(), decode: (frame) => frames.decompress(frame), now: () => now })
    assert.equal((await (await reader.open("d-studio", "claude", "s-1")).page(undefined, 5)).total, 30)
    entries.push(turn(30))
    stamp = "n:2"
    now += 10_000
    owner.scope(scope)
    await owner.settled()
    assert.equal((await (await reader.open("d-studio", "claude", "s-1")).page(undefined, 5)).total, 31)
    assert.deepEqual(pulled, [0, 1], "the second read pulls only the versions after the first")
    assert.equal(reader.reads().at(-1).via, "pull")
    owner.stop()
  } finally {
    frames.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a copy written whose capture didn't land is captured at the next look, and after a restart: its header's stamp alone doesn't say the store holds it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-reading-copies-uncaptured-"))
  const { RecordStore } = await import("../dist/record-store.js")
  const capture = RecordStore.prototype.capture
  try {
    const entries = [turn(1)]
    let stamp = "n:1"
    const views = { view: async () => sessionView("s-1", entries), stamp: () => stamp, translator: () => "t-1" }
    let now = 5_000_000
    const remote = new MemoryRemote("gateway/d-1")
    const link = { id: "d-1", base: "https://cloud.test/v1/devices/d-1/records", authorization: "Bearer a" }
    const scope = { sessions: [{ harness: "claude", nativeId: "s-1", path: "/rail/s-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    const copies = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    copies.scope(scope)
    copies.link(link)
    await copies.settled()
    assert.equal(remote.pushed.length, 1)

    // The copy is written for its next turn, and its capture fails (a full disk, the store locked, the host stopped).
    entries.push(turn(2))
    stamp = "n:2"
    now += 5_000
    let failing = true
    RecordStore.prototype.capture = function (...args) {
      if (failing) throw new Error("the disk is full")
      return capture.apply(this, args)
    }
    copies.scope({ ...scope })
    await copies.settled()
    assert.equal(remote.pushed.length, 1, "nothing captured, nothing sent")
    failing = false
    now += 5_000
    copies.scope({ ...scope })
    await copies.settled()
    assert.equal(remote.pushed.length, 2, "the next look captures and sends it")
    copies.stop()

    // The same after a restart: a capture cut short by the host stopping.
    entries.push(turn(3))
    stamp = "n:3"
    now += 5_000
    failing = true
    const before = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    before.scope({ ...scope })
    before.link(link)
    await before.settled()
    before.stop()
    failing = false
    const after = new ReadingCopies(folder, views, () => {}, { now: () => now, remote: () => remote })
    after.scope({ ...scope })
    after.link(link)
    await after.settled()
    assert.equal(remote.pushed.length, 3, "captured and sent after the restart")
    after.stop()
  } finally {
    RecordStore.prototype.capture = capture
    await rm(folder, { recursive: true, force: true })
  }
})

test("a new link cannot push a previous account's copy, even before the new scope arrives", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-owner-copies-"))
  const first = new MemoryRemote("first")
  const second = new MemoryRemote("second")
  const views = {
    view: async (path) => sessionView(path, [{ id: "entry", type: "text", text: path }]),
    stamp: () => "n:1",
    translator: () => "t-1",
  }
  const copies = new ReadingCopies(folder, views, () => {}, { remote: holder => holder.current.id === first.id ? first : second })
  const scope = name => ({
    sessions: [{ harness: "claude", nativeId: name, path: name, thread: "t", busy: true, tier: "now" }],
    paused: false,
    inventory: { copies: name, originals: name + "/originals", keys: ["claude\n" + name], history: "on" },
  })
  const link = id => ({ id, base: "https://example.com/" + id, authorization: "fixture" })
  const reader = new ReceivedCopies(join(folder, "reader"), { remote: () => second })
  try {
    copies.scope(scope("first"))
    copies.link(link("first"))
    await copies.settled()
    assert.deepEqual(first.pushed, ["first"])
    copies.link(null)
    copies.link(link("second"))
    await copies.settled()
    assert.deepEqual(second.pushed, [])
    copies.scope(scope("second"))
    await copies.settled()
    assert.deepEqual(second.pushed, ["second"])
    assert.equal(await reader.page(link("second"), "claude", "first", undefined, 100), null)
    assert.equal((await reader.page(link("second"), "claude", "second", undefined, 100)).entries[0].text, "second")
  } finally {
    reader.close()
    copies.stop()
    await rm(folder, { recursive: true, force: true })
  }
})

test("history copies need an explicit path and the right account, share the background budget and resume after restart", async () => {
  const { HistoryLane } = await import("../dist/scoped-uploads.js")
  const { parseDaemonRequest, serializeDaemonFrame } = await import("../dist/daemon-wire.js")
  const folder = await mkdtemp(join(tmpdir(), "mako-history-copies-"))
  const remote = new MemoryRemote("copies")
  const link = { id: remote.id, base: "https://example.com", authorization: "fixture" }
  const reader = new ReceivedCopies(join(folder, "reader"), { remote: () => remote })
  const drawn = []
  let oldStamp = "n:1"
  const views = {
    view: async name => {
      drawn.push(name)
      return sessionView(name, [{ id: name, type: "text", text: name }])
    },
    stamp: name => name === "old" ? oldStamp : "n:1",
    translator: () => "t-1",
  }
  const key = name => "claude\n" + name
  const inventory = { copies: remote.id, originals: "originals", history: "on", keys: ["live", "recent", "fin", "old", "pathless"].map(key) }
  const readings = ["unassigned", "old", "fin", "recent"].map(path => ({ path, key: key(path) }))
  const scope = { paused: false, sessions: ["live", "recent"].map(path => ({
    harness: "claude", nativeId: path, path, thread: path, busy: path === "live", tier: path === "live" ? "now" : "week",
  })), inventory: { ...inventory, readings } }
  for (const wire of [scope, { ...scope, inventory }]) {
    const request = { op: "sync-scope", id: 1, scope: wire }
    assert.deepEqual(parseDaemonRequest(serializeDaemonFrame(request)), request)
  }
  const lane = new HistoryLane({ sessions: 1, intervalMs: 60_000, bytesPerSecond: 1e9 })
  let now = 1_800_000_000_000
  const open = () => new ReadingCopies(folder, views, () => {}, { history: lane, now: () => now, remote: () => remote })
  let copies = open()
  try {
    copies.scope({ ...scope, inventory })
    copies.link(link)
    await copies.settled()
    assert.deepEqual(remote.pushed, ["live", "recent"], "older host requests window copies only")
    copies.scope({ ...scope, inventory: { ...scope.inventory, history: "paused" } })
    await copies.settled()
    assert.deepEqual(drawn, ["live", "recent"])
    copies.scope(scope)
    await copies.settled()
    assert.deepEqual(remote.pushed, ["live", "recent", "fin"])
    copies.stop()
    now += 60_001
    copies = open()
    copies.scope(scope)
    copies.link(link)
    await copies.settled()
    assert.deepEqual(remote.pushed, ["live", "recent", "fin", "old"])
    assert.deepEqual(drawn, remote.pushed)
    assert.equal((await reader.page(link, "claude", "old", undefined, 100)).entries[0].text, "old")
    console.log("reading copies, including restart", remote.pushed)
    oldStamp = "n:2"
    now += 60_001
    copies.scope(scope)
    await copies.settled()
    assert.deepEqual(remote.pushed, ["live", "recent", "fin", "old", "old"], "a changed old transcript is redrawn")
    assert.deepEqual(drawn, remote.pushed)
  } finally {
    reader.close()
    copies.stop()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a sliced reading copy survives SQLite reader eviction and releases the old snapshot", async () => {
  const { ViewCache, hiddenView } = await import("../dist/view-cache.js")
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-snapshot-"))
  const cache = new ViewCache(join(folder, "views"), () => "t-1")
  const { ref } = sessionView("active", [])
  const stamp = { bytes: 10, mtimeMs: 1 }
  const entries = Array.from({ length: 150 }, (_, n) => ({ type: "text", id: String(n), text: String(n) }))
  const remote = new MemoryRemote("copies")
  const failures = []
  const slices = []
  let snapshot
  const copies = new ReadingCopies(folder, {
    stamp: () => "v1", translator: () => "t-1",
    view: async () => {
      snapshot = await cache.view(ref.path, stamp)
      const release = snapshot.retain()
      const view = hiddenView(snapshot, { hideJson: () => undefined })
      const json = view.json
      view.json = async (start, end, frames) => {
        const part = await json(start, end, frames)
        slices.push(start)
        if (start === 0) {
          for (let n = 0; n < 12; n++) {
            const path = join(folder, String(n))
            await cache.write(path, stamp, { ref: { ...ref, path }, entries: entries.slice(0, 1) }, 50)
            await cache.view(path, stamp)
          }
          if (slices.length === 1) for (let n = 0; n < 100; n++) copies.changed(ref.harness, ref.nativeId)
        }
        return part
      }
      return { ref, view, release }
    },
  }, (_level, _message, fields) => { if (fields.error) failures.push(fields.error) }, { remote: () => remote })
  try {
    await cache.write(ref.path, stamp, { ref, entries }, 50)
    copies.scope({ sessions: [{ ...ref, thread: "t", busy: true, tier: "now" }], paused: false })
    copies.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await copies.settled()
    assert.deepEqual(failures, [])
    assert.deepEqual(slices, [0, 64, 128])
    assert.deepEqual(remote.pushed, [ref.nativeId])
    const lines = (await readFile(copyFile(folder, ref.harness, ref.nativeId), "utf8")).trimEnd().split("\n")
    assert.deepEqual(lines.slice(1).map(line => JSON.parse(line)), entries)
    assert.throws(() => snapshot.at(0), /database is not open/)
  } finally {
    copies.stop()
    cache.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a Fin promoted while drawing its history gets one copy under repeated scope changes", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-promoted-copy-"))
  const remote = new MemoryRemote("copies")
  const key = "claude\nfin"
  const inventory = { copies: remote.id, originals: "originals", history: "on", keys: [key], readings: [{ key, path: "fin" }] }
  const live = { harness: "claude", nativeId: "fin", path: "fin", thread: "t", busy: true, tier: "now" }
  const drawing = Promise.withResolvers()
  const release = Promise.withResolvers()
  let draws = 0
  const copies = new ReadingCopies(folder, {
    stamp: () => "v1", translator: () => "t-1",
    view: async name => {
      draws++
      drawing.resolve()
      await release.promise
      return sessionView(name, [{ id: "one", type: "text", text: "one" }])
    },
  }, () => {}, { remote: () => remote })
  try {
    copies.scope({ paused: false, sessions: [], inventory })
    copies.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await drawing.promise
    for (let n = 0; n < 100; n++) {
      copies.scope({ paused: false, sessions: [live], inventory: { ...inventory, readings: [] } })
      copies.changed(live.harness, live.nativeId)
    }
    release.resolve()
    await copies.settled()
    assert.equal(draws, 1)
    assert.deepEqual(remote.pushed, ["fin"])
    assert.equal(copies.readable(live), true)
  } finally {
    release.resolve()
    copies.stop()
    await rm(folder, { recursive: true, force: true })
  }
})

test("revoking the claim during a slice releases the source without publishing or retrying it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-revoked-copy-"))
  const remote = new MemoryRemote("copies")
  const inventory = { copies: remote.id, originals: "originals", history: "on", keys: ["claude\nfin"] }
  const live = { harness: "claude", nativeId: "fin", path: "fin", thread: "t", busy: true, tier: "now" }
  const revoked = { paused: false, sessions: [live], inventory: { ...inventory, keys: [] } }
  let draws = 0
  let releases = 0
  const copies = new ReadingCopies(folder, {
    stamp: () => "v1", translator: () => "t-1",
    view: async name => {
      draws++
      const source = sessionView(name, [{ id: "one", type: "text", text: "one" }])
      const json = source.view.json
      source.view.json = async (...args) => {
        copies.scope(revoked)
        return json(...args)
      }
      return { ...source, release: () => releases++ }
    },
  }, () => {}, { remote: () => remote })
  try {
    copies.scope({ paused: false, sessions: [live], inventory })
    copies.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await copies.settled()
    copies.changed(live.harness, live.nativeId)
    await copies.settled()
    assert.deepEqual([draws, releases], [1, 1])
    assert.deepEqual(remote.pushed, [])
    assert.equal(await readCopyHeader(copyFile(folder, live.harness, live.nativeId)), null)
  } finally {
    copies.stop()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a matching display file without a capture cannot strand a history upload after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "missing-display-"))
  const remote = new MemoryRemote("copies")
  const link = { id: remote.id, base: "https://example.com", authorization: "fixture" }
  const path = "older"
  const key = "claude\n" + path
  const scope = { paused: false, sessions: [],
    inventory: { history: "on", keys: [key], readings: [{ key, path }], copies: remote.id, originals: "originals" } }
  let draws = 0
  const open = () => new ReadingCopies(root, {
    view: async name => {
      draws++
      return sessionView(name, Array.from({ length: 137 }, (_, i) => ({ id: String(i), type: "text", text: "Turn " + i })))
    },
    stamp: () => "n:1", translator: () => "t-1",
  }, () => {}, { remote: () => remote })
  const reader = new ReceivedCopies(join(root, "reader"), { remote: () => remote })
  try {
    for (let pass = 0; pass < 3; pass++) {
      const copies = open()
      try {
        copies.scope(scope)
        copies.link(link)
        await copies.settled()
        assert.equal(copies.status().failures.length, 0)
        assert.equal(draws, pass ? 2 : 1)
      } finally {
        copies.stop()
      }
      if (!pass) await rm(join(root, "store"), { recursive: true })
    }
    const page = await reader.page(link, "claude", path, 65, 2)
    assert.deepEqual(page.entries.map(row => row.id), ["63", "64"])
  } finally {
    reader.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("a large history resumes from per-identity receipts under the normal background limits", async () => {
  const { HistoryLane, HISTORY_PACE } = await import("../dist/scoped-uploads.js")
  const root = await mkdtemp(join(tmpdir(), "history-backlog-"))
  const remote = new MemoryRemote("copies")
  const link = { id: remote.id, base: "https://example.com", authorization: "fixture" }
  const ids = Array.from({ length: 158 }, (_, n) => "older-" + n)
  const key = path => "claude\n" + path
  const scope = (paths, history = "on") => ({ paused: false, sessions: [],
    inventory: { keys: ids.map(key), readings: [...paths].reverse().map(path => ({ key: key(path), path })),
      history, copies: remote.id, originals: "originals" } })
  let busy = false
  const lane = new HistoryLane({ ...HISTORY_PACE, busy: () => busy })
  let now = 1_800_000_000_000
  const draws = []
  let active = 0
  let peak = 0
  const open = () => new ReadingCopies(root, {
    view: async path => {
      peak = Math.max(peak, ++active)
      draws.push(path)
      return { ...sessionView(path, [{ id: path, type: "text", text: path }]), release: () => { active-- } }
    },
    stamp: () => "n:1", translator: () => "t-1",
  }, () => {}, { remote: () => remote, history: lane, now: () => now })
  const held = ids.filter((_, index) => index < 37 || (index >= 75 && index < 110))
  const backlog = ids.filter(path => !held.includes(path))
  let copies = open()
  const run = async paths => {
    const before = draws.length
    copies.scope(scope(paths))
    await copies.settled()
    assert.equal(draws.length - before, Math.min(HISTORY_PACE.sessions, paths.length - before))
    now += HISTORY_PACE.intervalMs + 1
  }
  try {
    copies.scope(scope(held))
    copies.link(link)
    for (let i = 0; i < held.length; i += HISTORY_PACE.sessions) await run(held)
    assert.deepEqual(remote.pushed, held)
    copies.stop()
    copies = open()
    copies.scope(scope(ids, "paused"))
    copies.link(link)
    await copies.settled()
    busy = true
    copies.scope(scope(ids))
    await copies.settled()
    assert.equal(draws.length, held.length)
    busy = false
    const started = performance.now()
    for (let i = 0; i < backlog.length; i += HISTORY_PACE.sessions) await run(ids)
    await run(ids)
    assert.deepEqual(draws, [...held, ...backlog])
    assert.deepEqual(remote.pushed, draws)
    assert.equal(peak, 1)
    assert.equal(active, 0)
    console.log("History backlog with simulated intervals", { held: held.length, added: backlog.length,
      total: remote.pushed.length, peak, ms: Math.round(performance.now() - started) })
  } finally {
    copies.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test("a short page cannot publish a partial display, and a missing source never opens a restore", async () => {
  const root = await mkdtemp(join(tmpdir(), "short-display-"))
  const remote = new MemoryRemote("copies")
  const paths = ["missing", "partial", "ready"]
  const key = path => "claude\n" + path
  const opened = []
  const copies = new ReadingCopies(root, {
    view: async path => {
      opened.push(path)
      const served = sessionView(path, [turn(1)])
      if (path === "partial") served.view.total = 65
      return served
    },
    stamp: path => path === "missing" ? null : "n:1", translator: () => "t-1",
  }, () => {}, { remote: () => remote, now: () => 1_800_000_000_000 })
  try {
    copies.scope({ paused: false, sessions: [], inventory: {
      copies: remote.id, originals: "originals", history: "on", keys: paths.map(key), readings: paths.map(path => ({ key: key(path), path })),
    } })
    copies.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await copies.settled()
    assert.deepEqual(opened, ["partial", "ready"])
    assert.deepEqual(remote.pushed, ["ready"])
    assert.equal(await readCopyHeader(copyFile(root, "claude", "partial")), null)
  } finally {
    copies.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test("an unindexed display store resumes on the current link and pushes a reused capture number", async () => {
  const { DatabaseSync } = await import("node:sqlite")
  const root = await mkdtemp(join(tmpdir(), "mako-copy-restart-"))
  const remote = new MemoryRemote("owner")
  const stale = new MemoryRemote("previous")
  const session = { harness: "claude", nativeId: "s1", path: "s1", thread: "t", busy: true, tier: "now" }
  const scope = { sessions: [session], paused: false }
  const link = id => ({ id, base: "https://example.com/" + id, authorization: "fixture" })
  let text = "first"
  let now = 1_000_000
  let draws = 0
  const open = () => new ReadingCopies(root, {
    view: async path => {
      draws++
      return sessionView(path, [{ id: "1", type: "text", text }])
    },
    stamp: () => text, translator: () => "t-1",
  }, () => {}, { now: () => now, remote: holder => holder.current.id === remote.id ? remote : stale })
  let copies = open()
  const reader = new ReceivedCopies(join(root, "reader"), { remote: () => remote })
  const disk = () => new DatabaseSync(join(root, "store", "records.sqlite"))
  try {
    copies.scope(scope)
    copies.link(link(remote.id))
    await copies.settled()
    copies.stop()
    const db = disk()
    try {
      // A second session has a long timing history. The session in the
      // window is on the earliest page and already has a real receipt.
      db.exec(`INSERT INTO sessions (harness, native_id, layout)
        SELECT harness, 'older', layout FROM sessions WHERE native_id = 's1';
        WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 50000)
        INSERT INTO captures (session, at, versions, new_bytes, stored_bytes, ms, waited_ms, reads, longest_read_ms, rows_read, rows_matched)
        SELECT (SELECT id FROM sessions WHERE native_id = 'older'), n, 0, 0, 0, 100, 0, 0, 0, 0, 0 FROM seq`)
    } finally {
      db.close()
    }
    copies = open()
    copies.scope(scope)
    copies.link(link(stale.id))
    copies.link(link(remote.id))
    copies.link(link(remote.id))
    await copies.settled()
    assert.equal(draws, 1)
    assert.deepEqual(stale.pushed, [])
    assert.deepEqual(remote.pushed, ["s1"])
    assert.ok(copies.readable(session))

    // Draw once to take the newest capture number, then retire that copy.
    now += 2000
    text = "second"
    copies.scope(scope)
    await copies.settled()
    copies.scope({ sessions: [], paused: false })
    await copies.settled()
    await copies.drop(session.harness, session.nativeId)
    assert.equal(copies.readable(session), false)
    const check = disk()
    try {
      assert.equal(check.prepare("SELECT count(*) n FROM captures").get().n, 50000)
      assert.equal(check.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'captures_by_session%'").get().n, 0)
    } finally {
      check.close()
    }
    text = "returned"
    copies.scope(scope)
    await copies.settled()
    assert.ok(copies.readable(session))
    const page = await reader.page(link(remote.id), "claude", "s1", undefined, 10)
    assert.equal(page.entries[0].text, text)
    assert.deepEqual(remote.pushed, ["s1", "s1", "s1"])
  } finally {
    reader.close()
    copies.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test("a continued view skips only the immutable entries still in the same copy", async () => {
  const { ViewCache, hiddenView } = await import("../dist/view-cache.js")
  const folder = await mkdtemp(join(tmpdir(), "mako-copy-prefix-"))
  const cache = new ViewCache(join(folder, "views"), () => "t-1")
  const { ref } = sessionView("active", [])
  const file = copyFile(folder, ref.harness, ref.nativeId)
  const entries = Array.from({ length: 151 }, (_, index) => turn(index))
  const remote = new MemoryRemote("copies")
  const slices = []
  let now = 1_000_000
  let version = 1
  let redaction = null
  const stamp = () => ({ bytes: version, mtimeMs: version })
  const resume = () => ({ byte: 0, entry: entries.length - 1, seal: { identity: "", from: 0, to: 0, sha256: "" } })
  const copies = new ReadingCopies(folder, {
    stamp: () => String(version), translator: () => "t-1",
    view: async () => {
      const snapshot = await cache.view(ref.path, stamp())
      const current = hiddenView(snapshot, redaction)
      return { ref, release: snapshot.retain(), view: {
        total: current.total, translator: current.translator, copyPrefix: current.copyPrefix,
        json: async (start, end, frames) => {
          slices.push(start)
          return current.json(start, end, frames)
        },
      } }
    },
  }, () => {}, { now: () => now, cpuMs: () => 0, remote: () => remote })
  const frames = new ZstdFrames()
  const check = async (start) => {
    await copies.settled()
    assert.equal(slices.splice(0)[0], start)
    const reader = new CopyReader({ remote: () => remote, store: new MemoryCopyStore(), decode: (frame) => frames.decompress(frame) })
    const got = await (await reader.open("device", ref.harness, ref.nativeId)).read()
    assert.deepEqual(got.entries, entries)
  }
  const grow = async (start) => {
    version++
    now += 2000
    entries.push(turn(entries.length))
    assert.ok(await cache.continued(ref.path, stamp(), async (from) => ({ ref, entries: entries.slice(from.entry), resume: resume() })))
    copies.changed(ref.harness, ref.nativeId)
    await check(start)
  }
  try {
    await cache.write(ref.path, stamp(), { ref, entries, resume: resume() }, 50)
    copies.scope({ sessions: [{ ...ref, thread: "t", busy: true, tier: "now" }], paused: false })
    copies.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await check(0)
    await grow(150)
    await grow(151)
    await truncate(file, 100)
    await grow(0)
    redaction = { hideJson: () => undefined }
    await grow(0)
    redaction = null
    await grow(0)
    await grow(151)
    version++
    now += 2000
    entries[0] = turn("replaced")
    await cache.write(ref.path, stamp(), { ref, entries, resume: resume() }, 50)
    copies.changed(ref.harness, ref.nativeId)
    await check(0)
  } finally {
    copies.stop()
    frames.close()
    cache.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test("a new placement redraws unchanged tagged records on the same path even across restart or an outstanding view", async t => {
  const folder = await mkdtemp(join(tmpdir(), "copy-placement-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const remote = new MemoryRemote("gateway/studio")
  const link = { id: "studio", base: "https://cloud.test/v1/devices/studio/records", authorization: "Bearer b" }
  const entered = Promise.withResolvers(), finish = Promise.withResolvers()
  let delay = false
  const views = { stamp: () => "same", translator: () => "t-1", view: async () => {
    if (delay) {
      entered.resolve()
      await finish.promise
    }
    return sessionView("s", [turn(1)])
  } }
  const open = () => new ReadingCopies(folder, views, () => {}, { remote: () => remote })
  const session = crypto.randomUUID()
  const scope = (letter) => ({ paused: false, sessions: [{ harness: "claude", nativeId: "s", path: "/rail/s.jsonl", thread: "t", busy: true, tier: "now",
    display: { session, tag: letter.repeat(64) } }] })
  let copies = open()
  t.after(() => copies.stop())
  copies.scope(scope("a"))
  copies.link(link)
  await copies.settled()
  copies.scope(scope("b"))
  await copies.settled()
  copies.stop()
  copies = open()
  copies.scope(scope("c"))
  copies.link(link)
  await copies.settled()
  delay = true
  copies.scope(scope("d"))
  await entered.promise
  copies.scope(scope("e"))
  finish.resolve()
  await copies.settled()
  assert.deepEqual(remote.versions.map(each => JSON.parse(each.version.detail).display.tag[0]), ["a", "b", "c", "e"])
})
