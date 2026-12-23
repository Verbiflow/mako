import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { CopyHistory } from "@mako/host/contracts/copy-history"
import { HostStopping } from "@mako/host/base/host-stopping"
import { PAGE_CHARS } from "@mako/host/contracts/history-pages"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { readHistoryParts, type LiveHistoryRead, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { advancePrefix } from "@mako/host/conversations/peer-history-prefix"
import { peerPage, type Earlier, type PeerReadingRow } from "@mako/host/conversations/peer-reading-page"
import { PeerReadingStore, readingId, type SaveStats } from "@mako/host/conversations/peer-reading-store"
import { PeerReadingWindow } from "@mako/host/conversations/peer-reading-window"

function folder(t: TestContext, cleanup = new DisposableStack()) {
  const path = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-depth-"))
  cleanup.defer(() => rmSync(path, { recursive: true, force: true }))
  t.after(() => cleanup.dispose())
  return path
}

function fixture(length: number, text: string) {
  const row: PeerReadingRow = {
    account: "account", device: "other", generation: 1, thread: randomUUID(), session: randomUUID(),
    conversation: randomUUID(), harness: "fixture", activity: Date.now(), revision: "one", online: true,
  }
  const source: LiveSnapshot = {
    session: { id: row.conversation, harness: row.harness, cwd: "", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "first", threadId: row.thread, sessionId: row.session, createdAt: row.activity,
    blocks: Array.from({ length }, (_, index) => ({ type: "text", id: String(index), text })),
    requests: [], permissions: [], base: null,
  }
  const owner = new LiveHistoryReader()
  const id = readingId(row)
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  let earlier: { stamp: string; input: Earlier } | undefined
  async function next(store: PeerReadingStore, stats?: SaveStats) {
    const page = await peerPage(row, earlier?.input, read)
    assert.ok(page)
    const saved = store.save(id, row, page, Date.now(), earlier, undefined, stats)
    if (saved) earlier = saved.next && { stamp: saved.stamp, input: saved.next }
    return saved
  }
  return { id, row, source, next }
}

test("a 4,914-entry legacy suffix reopens offline, resumes after validation and seeks to the beginning", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 })
  const path = folder(t)
  const { id, row, source, next } = fixture(25_545, "x".repeat(200))
  // Two large entries and a short page, then 61 ordinary pages of 80.
  const blocks = source.blocks
  for (const entry of blocks.slice(-2)) if (entry.type === "text") entry.text = "x".repeat(PAGE_CHARS)
  const short = blocks.at(-3)!
  assert.ok(short.type === "text")
  short.text = ""
  short.text = "x".repeat(PAGE_CHARS - 31 * JSON.stringify(blocks.at(-4)).length - JSON.stringify(short).length)
  const prior = new PeerReadingStore(path)
  for (let i = 0; i < 64; i++) assert.ok(await next(prior))
  const old = prior.head(id)!
  assert.deepEqual([old.total, old.blocks], [4914, 20_631])
  prior.close()
  const file = join(path, "peer-reading.db")
  const legacy = new DatabaseSync(file)
  legacy.exec("PRAGMA user_version=0; UPDATE copies SET bounded=1")
  legacy.close()
  const requests: LiveHistoryRead[] = []
  const owner = new LiveHistoryReader()
// Every window here reads busy heads every ten seconds, as these cases were written for (`BUSY_REFRESH_MS` is a minute).
  const cache = new PeerReadingWindow({ busyRefreshMs: 10_000, folder: path, authorized: () => true, read: async (_, input) => {
    requests.push(input)
    return owner.read(row.conversation, input, async () => source)
  } })
  const conversation = { conversationId: row.conversation, harness: row.harness, createdAt: row.activity, waiting: [], waitingChanges: 0 }
  cache.account(row.account)
  cache.update({ ...row, online: false })
  const partial = await cache.capture(row, conversation)
  assert.equal(partial?.snapshot.base?.total, old.total)
  assert.equal(partial.snapshot.copy?.partial, true)
  assert.equal(requests.length, 0)
  cache.release(row)
  cache.update(row)
  for (let i = 0; i < 275; i++) {
    t.mock.timers.tick(1000)
    await turn()
  }
  assert.equal(requests.filter(input => input.kind === "snapshot").length, 1)
  const earlier = requests.filter(input => input.kind === "earlier")
  assert.equal(earlier[0]?.before.blocks, old.blocks)
  assert.equal(earlier.length, Math.ceil(old.blocks / 80))
  cache.close()
  t.mock.timers.reset()

  const offline = new PeerReadingWindow({ busyRefreshMs: 10_000, folder: path, authorized: () => true, read: async () => assert.fail("offline") })
  offline.account(row.account)
  offline.update({ ...row, online: false })
  const copy = await offline.capture(row, conversation)
  assert.ok(copy && !copy.snapshot.copy?.partial)
  assert.equal(copy.snapshot.base?.total, blocks.length)
  const history = new CopyHistory()
  let seeks = 0
  const call = { conversationId: row.conversation, where: "Computer", retold() {}, capture: async () => ({
    snapshot: copy.snapshot, source: { page: async (before: number | undefined, limit: number) => {
      seeks++
      return copy.source.page(before, limit)
    } },
  }) }
  const read = (input: LiveHistoryRead) => history.read(row.conversation, input, call)
  const newest = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, read)
  const token = newest.history!.token
  const cursor = (base: number) => ({ blocks: 0, base })
  const first = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", token, before: cursor(5) }, read)
  assert.equal(seeks, 1)
  assert.deepEqual(first.base?.entries, blocks.slice(0, 5))
  assert.equal(first.history.before, null)
  const range = await readHistoryParts<LiveHistoryPage>({ kind: "range", token, from: cursor(10), to: cursor(171) }, read)
  assert.deepEqual(range.base?.entries, blocks.slice(10, 171))
  assert.equal(seeks, 4)
  const detail = await readHistoryParts({ kind: "detail", token, at: { kind: "base", id: "13" } }, read)
  assert.deepEqual(detail, blocks[13])
  const refresh = await readHistoryParts<LiveSnapshot>({ kind: "snapshot", epoch: newest.epoch, from: cursor(25_000) }, read)
  assert.deepEqual(refresh.base?.entries, blocks.slice(25_000))
  assert.deepEqual(refresh.history?.before, cursor(25_000))
  let before = newest.history!.before
  let seen = newest.base!.entries.length
  while (before) {
    const page = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", before, token }, read)
    const entries = page.base!.entries
    assert.ok(entries.length)
    assert.deepEqual(entries, blocks.slice(before.base - entries.length, before.base))
    seen += entries.length
    before = page.history.before
  }
  assert.equal(seen, blocks.length)
  offline.remove(row)
  await assert.rejects(read({ kind: "earlier", token, before: cursor(5) }))
  offline.close()
  const db = new DatabaseSync(file)
  const saved = db.prepare("SELECT total,bytes,pages,complete,retired FROM copies").get()!
  assert.ok(Number(saved.bytes) > 4 * 1024 * 1024)
  assert.equal(saved.complete, 1)
  assert.equal(saved.retired, 1)
  t.diagnostic(JSON.stringify({ ...saved, resumed: earlier.length, seeks }))
  db.close()
})

test("changed history isolates an old generation immediately and reclaims it in bounded batches across restart", async t => {
  const path = folder(t)
  const { id, row, source, next } = fixture(30, "x".repeat(200_000))
  const store = new PeerReadingStore(path)
  for (let i = 0; i < 20; i++) assert.ok(await next(store))
  store.close()
  const file = join(path, "peer-reading.db")
  const db = new DatabaseSync(file)
  db.exec("UPDATE copies SET bounded=1; PRAGMA user_version=0")
  const writer = new PeerReadingStore(path)
  const partial = writer.head(id)!
  assert.equal(partial.bounded, 0)
  const fresh = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => fresh.read(row.conversation, input, async () => source)
  const matched = await peerPage(row, undefined, read)
  assert.ok(matched)
  const continuation = writer.save(id, row, matched, Date.now())
  assert.equal(continuation?.stamp, partial.stamp)
  assert.equal(continuation?.next?.before.blocks, 10)
  assert.ok(continuation?.next)
  const earlier = { stamp: partial.stamp, input: continuation.next }
  const older = await peerPage(row, earlier.input, read)
  assert.ok(older && writer.save(id, row, older, Date.now(), earlier))
  const previous = writer.head(id)!
  assert.equal(previous.total, 21)
  assert.ok(previous.bytes > 4 * 1024 * 1024)
  source.blocks[0] = { type: "text", id: "0", text: "edited" }
  source.revision++
  const owner = new LiveHistoryReader()
  const page = await peerPage(row, undefined, input => owner.read(row.conversation, input, async () => source))
  assert.ok(page)
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA query_only=ON; BEGIN; SELECT * FROM copies")
  const saved = writer.save(id, row, page, Date.now())
  assert.ok(saved?.reclaim)
  const wal = statSync(file + "-wal").size
  assert.ok(wal < 512 * 1024)
  assert.equal(writer.page(id, row, previous, 1, 1), null)
  assert.equal(writer.head(id)?.total, 1)
  assert.equal(writer.save(id, row, older, Date.now(), earlier), undefined)
  db.exec("COMMIT")
  assert.equal(db.prepare("SELECT count(*) AS n FROM pages").get()?.n, 1)
  writer.close()
  const resumed = new PeerReadingStore(path)
  const counts = []
  for (let i = 0; i < 5; i++) {
    counts.push(db.prepare("SELECT count(*) AS n FROM page_bodies").get()?.n)
    if (resumed.prune(0, new Set(), new Set()) !== 0) break
  }
  assert.deepEqual(counts, [22, 14, 6, 1])
  assert.deepEqual(resumed.page(id, row, resumed.head(id)!, 1, 1)?.entries, source.blocks.slice(-1))
  t.diagnostic(JSON.stringify({ wal, counts }))
  resumed.close()
  db.close()
})

test("one long history leaves shared capacity for other copies and continues when space returns", async t => {
  const path = folder(t)
  const store = new PeerReadingStore(path)
  const other = fixture(12, "x".repeat(400_000))
  for (let i = 0; i < 10; i++) assert.ok(await other.next(store))
  const long = fixture(350, "x".repeat(400_000))
  const stats: SaveStats = {}
  for (let i = 0; i < 350 && !stats.skipped; i++) await long.next(store, stats)
  assert.equal(stats.skipped, "disk")
  const held = store.head(long.id)!
  assert.deepEqual([held.bounded, held.complete], [0, 0])
  assert.ok(held.blocks && !store.room(true, held))
  // The global test alone would dispatch another page for this copy.
  assert.ok(store.room(true))
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  const fresh = new LiveHistoryReader()
  const calls: string[] = []
  const cache = new PeerReadingWindow({ busyRefreshMs: 10_000, folder: path, authorized: () => true, read: async (_, input) => {
    calls.push(input.kind)
    return fresh.read(long.row.conversation, input, async () => long.source)
  } })
  cache.account(long.row.account)
  cache.update(long.row)
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(2000)
    await turn()
  }
  assert.deepEqual(calls.filter(kind => kind !== "part"), ["snapshot"])
  cache.close()
  t.mock.timers.reset()
  assert.ok(store.room(true, store.head(other.id)))
  assert.ok(await other.next(store))
  assert.ok(await fixture(1, "new").next(store))
  store.retire(other.id)
  assert.equal(store.prune(0, new Set(), new Set()), 0)
  assert.ok(store.room(true, held))
  assert.ok(await long.next(store))
  assert.equal(store.head(long.id)?.total, held.total + 1)
  t.diagnostic(JSON.stringify({ bytes: held.bytes, pages: held.pages, remaining: held.blocks }))
  store.close()
})

test("a certified live span at zero keeps every page until a native base appears", async t => {
  const store = new PeerReadingStore(folder(t))
  const { id, row, source, next } = fixture(4800, "line")
  const first = await next(store)
  assert.ok(first?.headBytes)
  for (let i = 1; i < 60; i++) assert.ok(await next(store))
  const full = store.head(id)!
  assert.deepEqual([full.blocks, full.base, full.complete, full.total], [0, 0, 1, 4800])
  const reader = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => reader.read(row.conversation, input, async () => source)
  source.revision++
  source.blocks = source.blocks.with(-1, { type: "text", id: "4799", text: "edited" })
  const latest = await peerPage(row, undefined, read)
  assert.ok(latest)
  const refreshed = store.save(id, row, latest, Date.now(), undefined, undefined, undefined,
    { stamp: full.stamp, pages: full.pages, headBytes: first.headBytes })
  assert.ok(refreshed?.headBytes && !refreshed.next)
  const kept = store.head(id)!
  assert.deepEqual([kept.blocks, kept.base, kept.complete, kept.total], [0, 0, 1, 4800])
  assert.deepEqual(store.page(id, row, kept, 4800, 1)?.entries, source.blocks.slice(-1))
  assert.equal(store.page(id, row, full, 1, 1), null)

  // Even a matching live prefix cannot certify a newly visible native message.
  source.revision++
  source.base = { ref: { harness: row.harness, path: "base", nativeId: "base" }, entries: [
    { type: "user", text: "Earlier" },
  ], start: 0, total: 1, hasEarlier: false }
  const changed = await peerPage(row, undefined, read)
  assert.ok(changed)
  const reset = store.save(id, row, changed, Date.now(), undefined, undefined, undefined,
    { stamp: kept.stamp, pages: kept.pages, headBytes: refreshed.headBytes })
  assert.deepEqual(reset?.next?.before, { blocks: 4720, base: 1 })
  assert.equal(store.head(id)?.complete, 0)
  assert.equal(store.head(id)?.total, 80)
  store.close()
})

function nativeFixture(t: TestContext, visible: number, saved: number, external = 0) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 })
  const cleanup = new DisposableStack()
  const path = folder(t, cleanup)
  const floor = 347
  const { id, row, source } = fixture(floor + visible, "line")
  const base = Array.from({ length: saved }, (_, i) => ({ type: "text" as const, id: "native-" + i, text: "saved " + i }))
  const ref = { harness: row.harness, path: "base", nativeId: "base", revision: "stable" }
  let current: LiveSnapshot = { ...source, baseCoveredBlocks: floor, base: {
    ref, entries: base.slice(external), start: external, total: saved, hasEarlier: !!external,
  } }
  const owner = new LiveHistoryReader(async () => ({
    ref, entries: base.slice(0, external), start: 0, total: saved, hasEarlier: false,
  }))
  const calls: LiveHistoryRead[] = []
  let legacy = false
  const cache = new PeerReadingWindow({ busyRefreshMs: 10_000,
    folder: path, authorized: () => true, enrollment: () => "viewer",
    read: async (_, input) => {
      calls.push(input)
      const reply = await owner.read(row.conversation, input, async () => current, undefined, undefined, undefined, undefined, "fixture")
      if (legacy) delete reply.resident
      return reply
    },
  })
  cleanup.defer(() => cache.close())
  cache.account(row.account)
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup.defer(() => db.close())
  const listing = (): PeerReadingRow => ({ ...row, busy: true, revision: String(current.revision), displayRevision: current.revision,
    live: { epoch: current.epoch!, revision: current.revision } })
  cache.update(listing())
  const advance = async (steps = 1) => {
    for (let i = 0; i < steps; i++) {
      t.mock.timers.tick(1000)
      await turn()
    }
  }
  const head = () => {
    const held = db.prepare("SELECT total,blocks,base,complete FROM copies WHERE id=?").get(id)
    return [held?.total, held?.blocks, held?.base, held?.complete]
  }
  function revise(add = 0, next = current.base) {
    const previous = current
    const from = previous.blocks.length
    const blocks = add ? previous.blocks.concat(Array.from({ length: add }, (_, i) =>
      ({ type: "text" as const, id: String(from + i), text: "append" }))) :
      previous.blocks.with(-1, { type: "text", id: String(from - 1), text: "changed " + previous.revision })
    current = { ...previous, base: next, blocks, revision: previous.revision + 1 }
    advancePrefix(previous, current, add ? from : from - 1)
  }
  async function refresh() {
    const before = calls.length
    cache.update(listing())
    t.mock.timers.tick(10_000)
    await turn()
    assert.deepEqual(calls.slice(before).map(call => call.kind), ["snapshot"])
  }
  const verify = (expectedBase = base) => {
    const expected = [...expectedBase, ...current.blocks.slice(floor)]
    const actual = db.prepare("SELECT body FROM pages WHERE id=? ORDER BY tail DESC").all(id)
    const entries = actual.flatMap(row => JSON.parse(String(row.body)))
    assert.equal(entries.length, head()[0])
    assert.deepEqual(entries, expected.slice(-entries.length))
    assert.deepEqual({ ...db.prepare("SELECT bytes,pages FROM copies WHERE id=?").get(id) },
      { bytes: actual.reduce((sum, item) => sum + Buffer.byteLength(String(item.body)), 0), pages: actual.length })
  }
  return { floor, base, calls, head, advance, revise, refresh, verify, legacy: () => { legacy = true },
    current: () => current, evict: () => owner.capture(current) }
}

test("a mixed native boundary survives streamed edits, appends, view loss and completion at a nonzero floor", async t => {
  const live = 25_109, saved = 741
  const f = nativeFixture(t, live, saved)
  await f.advance(314)
  assert.deepEqual(f.head(), [25_120, f.floor, 730, 0])
  f.revise()
  await f.refresh()
  assert.deepEqual(f.head(), [25_120, f.floor, 730, 0])
  f.revise(7)
  await f.refresh()
  assert.deepEqual(f.head(), [25_127, f.floor, 730, 0])
  f.verify()
  await f.advance(10)
  assert.deepEqual(f.head(), [live + saved + 7, 0, 0, 1])
  for (let i = 0; i < 4; i++) {
    f.revise()
    f.evict()
  }
  f.revise(2)
  await f.refresh()
  f.revise()
  await f.refresh()
  await f.advance(2)
  assert.deepEqual(f.head(), [live + saved + 9, 0, 0, 1])
  assert.equal(f.calls.filter(input => input.kind === "earlier").length, 323)
  f.verify()
  t.diagnostic(JSON.stringify({ completed: f.head(), reads: f.calls.length }))
})

for (const change of ["legacy", "prepend", "hidden"] as const)
  test(`a ${change} native span needs revalidation without discarding the proven live suffix`, async t => {
    const f = nativeFixture(t, 205, 853, change === "prepend" ? 80 : 0)
    await f.advance(17)
    assert.deepEqual(f.head(), [1058, 0, 0, 1])
    if (change === "legacy") f.legacy()
    if (change === "prepend") f.base[0] = { ...f.base[0]!, text: "new from disk" }
    if (change === "hidden") {
      const original = f.current().base!
      f.revise(0, { ...original, entries: original.entries.with(0, { type: "text", text: "hidden" }) })
      f.revise(0, original)
    }
    f.revise(4)
    await f.refresh()
    assert.deepEqual(f.head(), [209, f.floor, 853, 0])
    f.verify()
    await f.advance(21)
    assert.deepEqual(f.head(), [1062, 0, 0, 1])
    f.verify()
  })

test("pressure restores both owner coordinates when evicting a native row and then a mixed row", async t => {
  const f = nativeFixture(t, 205, 73)
  await f.advance(4)
  assert.deepEqual(f.head(), [278, 0, 0, 1])
  const available = PeerReadingStore.prototype.room
  // The real budget is covered above. Reach it deterministically between
  // two successive appends without growing a second large database.
  const pressure = t.mock.method(PeerReadingStore.prototype, "room",
    function (this: PeerReadingStore, ...args: Parameters<typeof available>) {
      return !args[0] && available.call(this, ...args)
    })
  f.revise(3)
  await f.refresh()
  assert.deepEqual(f.head(), [243, f.floor, 38, 0])
  f.verify()
  f.revise(2)
  await f.refresh()
  assert.deepEqual(f.head(), [165, f.floor + 45, 73, 0])
  f.verify()
  pressure.mock.restore()
  await f.advance(2)
  assert.deepEqual(f.calls.slice(-2).map(call => call.kind === "earlier" && call.before), [
    { blocks: f.floor + 45, base: 73 }, { blocks: f.floor, base: 38 },
  ])
  assert.deepEqual(f.head(), [283, 0, 0, 1])
  f.verify()
})

test("an edited base at the same path, revision and size invalidates the old display", async t => {
  const f = nativeFixture(t, 205, 73)
  await f.advance(4)
  const old = f.current().base!
  f.base[0] = { ...f.base[0]!, text: "replacement" }
  f.revise(0, { ...old, entries: f.base.slice() })
  await f.refresh()
  assert.deepEqual(f.head(), [80, f.floor + 125, 73, 0])
  await f.advance(3)
  assert.deepEqual(f.head(), [278, 0, 0, 1])
  f.verify()
})

test("changing the display mask invalidates both halves of a completed mixed copy", async t => {
  const host = new HostStopping()
  let mask = {}
  host.masked = text => text
  host.maskVersion = () => mask
  await host.run(async () => {
    const f = nativeFixture(t, 205, 73)
    await f.advance(4)
    assert.deepEqual(f.head(), [278, 0, 0, 1])
    mask = {}
    host.masked = text => text.replace("saved", "*****")
    f.revise()
    await f.refresh()
    assert.deepEqual(f.head(), [80, f.floor + 125, 73, 0])
    await f.advance(3)
    f.verify(f.base.map(entry => ({ ...entry, text: entry.text.replace("saved", "*****") })))
  })
})
