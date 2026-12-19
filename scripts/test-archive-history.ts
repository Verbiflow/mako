import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { test } from "node:test"
import { DeviceIdSchema } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import { historyAccess } from "@mako/host/conversations/history-access"
import { nativeConversation, ownedSessions, ReportWindow, type ReportSources } from "@mako/host/conversations/session-report"
import { QuietSessions } from "@mako/host/conversations/quiet-sessions"
import { SyncAreas, type SyncOutcome } from "@mako/host/base/sync-areas"
import { SessionUploads, uploadScope } from "@mako/host/conversations/session-uploads"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { readArchive } from "@mako/host/usage/archive-reader"
import { encodeChunkPack } from "@mako/protocol/records"
import { JOURNAL_RECORDS } from "@mako/sessions/journal-records"
import { HistoryWriteSchema, type ArchiveItem, type HistoryWrite } from "@mako/protocol/session-history"
import { ReportedSessionSchema, type ReportedSession } from "@mako/protocol/thread-listing"

const account = randomUUID()
const device = randomUUID()
const reader = randomUUID()
const harness = "test-alpha"

test("verified kept rows stay discoverable without entering the uploader or overriding visibility", () => {
  const session = SessionIdSchema.parse(randomUUID())
  const thread = ThreadIdSchema.parse(randomUUID())
  const nativeId = randomUUID()
  const key = harness + "\n" + nativeId
  const ref = { path: "/fixture/old", sessionId: session, threadId: thread, harness, nativeId, cold: true as const, archived: true }
  const item = { thread, session, harness, nativeId, conversation: nativeConversation(session), generation: 1, kind: "native" as const, activity: 1 }
  const window = new ReportWindow([ref])
  assert.equal(window.path(harness, nativeId), undefined)
  assert.equal(window.historyPath(harness, nativeId), ref.path)
  assert.deepEqual(window.olderPaths(new Set([key])), new Set([ref.path]))
  const older = ReportWindow.read({ recent: (_since, _paths, kept) => { kept?.set(key, ref.path); return [] } }, "")
  assert.equal(older.path(harness, nativeId), undefined)
  assert.equal(older.historyPath(harness, nativeId), ref.path)
  assert.deepEqual(older.olderPaths(new Set([key])), new Set([ref.path]))
  const hidden = new Set<string>()
  const natives = new Map([[key, session]])
  let current: Parameters<ReportWindow["update"]>[0] = ref
  let moving = false
  const access = historyAccess({
    store: {
      execution: () => ({ state: "here", owner: { kind: "device", device: DeviceIdSchema.parse(device) }, generation: 1 }),
      sessionPlacement: () => ({ thread, session }), journalPlacement: () => undefined,
      edges: () => ({ all: [], internalRuns: [], of: () => undefined, children: () => [], byOp: () => undefined,
        byRun: () => undefined, childNative: () => false }),
    },
    published: { review: false, threads: new Set([thread]), sessions: new Set([session]), natives, conversations: new Set() },
    hidden, summary: () => undefined, moving: () => moving, native: () => current,
  })
  assert.deepEqual(access(item), { kind: "native", ref })
  for (const change of [{ generation: 2 }, { thread: randomUUID() }, { conversation: randomUUID() }, { nativeId: randomUUID() }])
    assert.equal(access({ ...item, ...change }), undefined)
  for (const change of [{ cold: undefined }, { copyOnly: true }, { nativeArchived: true }, { sessionId: randomUUID() }] as const) {
    current = { ...ref, ...change }
    assert.equal(access(item), undefined)
  }
  current = ref
  moving = true
  assert.equal(access(item), undefined)
  moving = false
  hidden.add(threadArchiveKey({ kind: "file", path: ref.path }))
  assert.equal(access(item), undefined)
  hidden.clear()
  assert.ok(access(item))
  natives.clear()
  assert.equal(access(item), undefined)
})

test("a Cloud inventory precedes feed expiry and includes authorized nested Fins and a cold native Session", async () => {
  const now = Date.now()
  const rows = Array.from({ length: 5 }, () => ({
    session: SessionIdSchema.parse(randomUUID()), thread: ThreadIdSchema.parse(randomUUID()),
    nativeId: randomUUID(), conversation: randomUUID(),
  }))
  const [root, child, grandchild, native, denied] = rows
  const visible = [root, child, grandchild, native]
  const parent = ({ session, thread }: typeof root) => ({ session, thread })
  const parents = new Map([[child.thread, parent(root)], [grandchild.thread, parent(child)], [denied.thread, parent(root)]])
  const sources: ReportSources = {
    publication: {
      review: false, sessions: new Set(visible.map(r => r.session)), conversations: new Set(visible.map(r => r.conversation)),
      threads: new Set(visible.map(r => r.thread)), natives: new Map(visible.map(r => [`${harness}\n${r.nativeId}`, r.session])),
    },
    archive: {
      parent: thread => parents.get(thread),
      native: missing => {
        const key = (r: typeof root) => harness + "\n" + r.nativeId
        const window = new ReportWindow([], new Map([[key(native), "/fixture/old"], [key(root), "/fixture/open"]]))
        assert.deepEqual(window.olderPaths(missing), new Set(["/fixture/old"]))
        return [{ path: "/fixture/old", sessionId: native.session, threadId: native.thread, harness, nativeId: native.nativeId,
          updatedAt: new Date(now - SYNC_WINDOW_MS - 1).toISOString() }]
      },
    },
    summaries: () => [root, child, grandchild, denied].map(r => ({
      session: { id: r.conversation, nativeId: r.nativeId, harness, cwd: "/fixture", status: "ready",
        connection: "connected", modes: [], currentMode: null, configOptions: [] },
      createdAt: now - SYNC_WINDOW_MS, revision: 1,
    })),
    now: () => now, native: () => [], work: () => [], activity: () => undefined, hidden: () => new Set(), lastMoved: () => undefined,
    placement: id => rows.find(r => r.conversation === id), childThread: thread => parents.has(thread),
    executions: ids => new Map(ids.map(id => [id, { state: "here", generation: 1, owner: { kind: "device", device: DeviceIdSchema.parse(device) } }])),
    titles: () => new Map(), waitingOn: () => undefined,
  }
  const writes: HistoryWrite[] = []
  const inventory = new QuietSessions(() => ({
    accountId: () => account, deviceId: async () => device,
    historyHeads: async () => ({ revision: writes.length, held: [], desktop: true }),
    publishHistory: async page => ({ revision: writes.push(HistoryWriteSchema.parse(page)), held: page.rows.map(r => r.session) }),
  }), async () => undefined)
  let sent: Promise<void> | undefined
  let archive: Parameters<QuietSessions["update"]>[2]
  const sweep = () => ownedSessions(sources, (quiet, all) => {
    archive = all
    sent = inventory.update(quiet, false, all)
  })
  const feed = sweep()
  assert.deepEqual(feed.map(r => r.session), [root.session])
  const uploads = (moved = false) => uploadScope(feed, { onBattery: false, lowPower: false, percent: undefined },
    (_, id) => id === native.nativeId ? "/fixture/old" : undefined, now, new Map(), (parent, _, id) => {
      if (id === grandchild.nativeId && parent === child.thread && !moved)
        return { threadId: grandchild.thread, sessionId: grandchild.session, path: "/fixture/leaf" }
    }, { natives: sources.publication!.natives, copies: "copies", originals: "originals", unlisted: [], archive })
  assert.deepEqual(uploads().inventory?.readings?.map(r => r.path), ["/fixture/leaf", "/fixture/old"])
  assert.deepEqual(uploads(true).inventory?.readings?.map(r => r.path), ["/fixture/old"])
  await sent
  const saved = writes[0]!.rows
  assert.deepEqual(saved.map(r => r.session), visible.map(r => r.session))
  assert.deepEqual(saved.map(r => r.parent), [undefined, parent(root), parent(child), undefined])
  assert.deepEqual(saved.map(r => r.kind), ["journal", "journal", "journal", "native"])
  assert.doesNotMatch(JSON.stringify(saved), /fixture|title|path/)
  sources.now = () => now + 1
  assert.deepEqual(sweep(), [])
  await sent
  assert.equal(writes.length, 1, "expiry changes only the feed")
  sources.publication = { ...sources.publication!, natives: new Map() }
  assert.deepEqual(uploads().inventory?.readings, [])
  sweep()
  await sent
  assert.deepEqual(writes[1]?.withdrawn, visible.map(r => r.session))
})

test("a late upload gets a bounded recheck and an older service only receives project rows", async () => {
  const page = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness, nativeId: randomUUID(),
    generation: 1, activityAt: new Date().toISOString(), kind: "journal" as const }
  for (const desktop of [false, true]) {
    const writes: HistoryWrite[] = []
    const probes: number[] = []
    const inventory = new QuietSessions(() => ({
      accountId: () => account, deviceId: async () => device,
      historyHeads: async check => {
        probes.push(check.rows.length)
        return { revision: writes.length, held: probes.length > 2 ? check.rows.map(r => r.session) : [], desktop }
      },
      publishHistory: async body => ({ revision: writes.push(body), held: writes.length === 1 ? [] : [page.session] }),
    }), async () => undefined)
    await inventory.update([], false, [page])
    assert.equal(writes[0]?.rows.length, desktop ? 1 : 0)
    assert.equal(inventory.uploaded(10), desktop)
    assert.equal(inventory.uploaded(10), false)
    await inventory.update([], false, [page])
    assert.equal(inventory.uploaded(10), false, "status changes without a new upload do not request another full report")
    assert.equal(inventory.uploaded(11), desktop)
    await inventory.update([], false, [page])
    assert.deepEqual(probes, desktop ? [0, 1, 1] : [0])
    assert.equal(writes.length, desktop ? 2 : 1)
    assert.equal(inventory.uploaded(12), false)
  }
})

test("a selected display copy reads backwards without pulling originals, and revalidates on every slice", async t => {
  const item: ArchiveItem = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness, device, nativeId: randomUUID(),
    generation: 1, activity: Date.now() - 8 * 86_400_000, revision: 1, through: 7, kind: "journal" }
  const scope = { account, device: reader }
  const entries = Array.from({ length: 8 }, (_, n) => ({ type: "text", text: "message " + n }))
  const header = { copy: 1, harness, nativeId: item.nativeId, translator: "test", total: entries.length, stamp: "1", at: item.activity }
  const chunks = [header, ...entries].map(row => {
    const body = Buffer.from(JSON.stringify(row) + "\n")
    return { body, hash: createHash("sha256").update(body).digest("hex"), size: body.length, codec: 0 as const }
  })
  const hashes = chunks.map(chunk => chunk.hash)
  let selected: ArchiveItem | undefined = item
  let enrollment = "first"
  let afterRead: (() => void) | undefined
  let through = item.through
  let corrupt = false
  let heads = 0
  let fetched = 0
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path === "/records/sessions/head") {
      heads++
      return Response.json({ head: { through, units: [{ role: "file", key: "display.copy", path: null, places: null,
        versions: [{ kind: "replace", at: 1, seq: 0, size: 1, chunks: hashes.join(""), digest: null, tail: null, detail: null, writer: null, writerSource: null }] }] } })
    }
    assert.equal(path, "/records/chunks/read")
    const wanted = JSON.parse(String(init.body)).hashes
    assert.ok(wanted.length <= 2)
    fetched += wanted.length
    afterRead?.()
    const picked = chunks.filter(chunk => wanted.includes(chunk.hash))
    if (corrupt) picked[0] = { ...picked[0]!, body: Buffer.alloc(picked[0]!.size) }
    return new Response(encodeChunkPack(picked))
  })
  let partial = false
  const cloud = {
    deviceId: async () => reader, signInEnrollment: () => enrollment, accountId: () => account,
    archivePage: async () => ({ rows: selected ? [selected] : [], partial, through: 1 }),
    deviceRecords: async (owner: string) => {
      assert.equal(owner, device)
      return { id: "fixture", base: "https://example.com/records", authorization: "fixture" }
    },
  }
  const open = () => readArchive(cloud, scope, item)
  const first = await open()
  assert.ok(first?.earlier)
  assert.equal(heads, 1)
  assert.equal(fetched, 3)
  let page = first
  let all = first.entries
  while (page.earlier) {
    const previous = await page.earlier()
    assert.ok(previous)
    all = [...previous.entries, ...all]
    page = previous
  }
  assert.deepEqual(all, entries)
  assert.equal(fetched, chunks.length)
  partial = true
  assert.equal(await open(), null)
  partial = false
  selected = { ...item, through: 8 }
  assert.equal(await first.earlier(), null)
  selected = { ...item, generation: 2 }
  assert.equal(await open(), null)
  selected = undefined
  assert.equal(await first.earlier(), null)
  assert.equal(fetched, chunks.length)
  selected = item
  through++
  assert.equal(await open(), null)
  assert.equal(fetched, chunks.length)
  through--
  afterRead = () => { selected = undefined }
  assert.equal(await first.earlier(), null)
  afterRead = undefined
  selected = item
  enrollment = "second"
  assert.equal(await first.earlier(), null)
  corrupt = true
  await assert.rejects(open(), /hash names/)
})

test("older bindings of a published journal have one display path each without changing its history row", () => {
  const now = Date.now()
  const session = SessionIdSchema.parse(randomUUID())
  const thread = ThreadIdSchema.parse(randomUUID())
  const conversation = randomUUID()
  const age = (n: number) => new Date(now - SYNC_WINDOW_MS - n * 1000).toISOString()
  const refs = Array.from({ length: 158 }, (_, n) => ({
    sessionId: session, threadId: thread, path: "/fixture/" + n, harness: n < 75 ? harness : "test-beta",
    nativeId: String(n), updatedAt: age(n),
  }))
  const key = (ref: typeof refs[number]) => ref.harness + "\n" + ref.nativeId
  const invalid = [
    { archived: true }, { archived: true, cold: true }, { nativeArchived: true }, { copyOnly: true as const },
    { sessionId: SessionIdSchema.parse(randomUUID()) }, { threadId: ThreadIdSchema.parse(randomUUID()) },
    { parent: { thread: randomUUID(), session: randomUUID() } },
  ]
  const excluded = invalid.map((change, n) => ({ ...refs[0]!, nativeId: "reject-" + n, path: "/fixture/reject-" + n, ...change }))
  const all = [...refs, ...excluded]
  const current = refs.at(-1)!
  const paths = new Map(all.map(ref => [key(ref), ref.path]))
  const natives = new Map(all.map(ref => [key(ref), session]))
  const window = new ReportWindow([refs[4]!], paths)
  const hidden = new Set<string>()
  let elsewhere = false
  let moved = false
  let reads = 0
  const sources: ReportSources = {
    publication: { review: true, sessions: new Set([session]), threads: new Set([thread]), conversations: new Set([conversation]), natives },
    archive: {
      parent: () => undefined,
      native: missing => {
        reads++
        const picked = window.olderPaths(missing)
        return all.filter(ref => picked.has(ref.path))
      },
    },
    summaries: () => [{
      session: { id: conversation, nativeId: current.nativeId, harness: current.harness, cwd: "/fixture", status: "ready",
        connection: "connected", modes: [], currentMode: null, configOptions: [] },
      createdAt: now - 2 * SYNC_WINDOW_MS, revision: 1, nativePaths: all.map(ref => ref.path),
      nativeIds: all.map(ref => ({ provider: ref.harness, nativeId: ref.nativeId })),
    }],
    now: () => now, native: () => window.rows, work: () => [], activity: () => undefined, hidden: () => hidden,
    lastMoved: () => undefined, placement: () => ({ thread, session }),
    executions: ids => new Map(ids.map(id => [id, { state: elsewhere ? "elsewhere" : "here", generation: 1,
      owner: { kind: "device", device: DeviceIdSchema.parse(device) } }])),
    titles: () => new Map(), waitingOn: () => undefined,
  }
  let activity = now - 1000
  const scope = () => {
    let archive: Parameters<QuietSessions["update"]>[2]
    let unlisted: ReturnType<typeof ownedSessions> = []
    const rows = ownedSessions({ ...sources, lastMoved: () => activity, unlisted: rest => { unlisted = rest } }, (_quiet, history, readings) => {
      assert.deepEqual(history?.map(row => row.nativeId), hidden.size || elsewhere ? [] : [current.nativeId])
      archive = readings
    })
    return uploadScope(rows, { onBattery: false, lowPower: false, percent: undefined },
      (name, id) => moved ? "/another" : window.path(name, id), now, new Map(), undefined,
      { natives, copies: "copies", originals: "originals", unlisted, archive })
  }
  const first = scope()
  assert.deepEqual(first.sessions.map(row => row.nativeId), [current.nativeId])
  const expected = refs.slice(0, -1).map(ref => ({ key: key(ref), path: ref.path }))
  assert.equal(first.inventory?.readings?.length, expected.length)
  assert.deepEqual(first.inventory?.readings, expected)
  assert.equal(reads, 1)
  const executions = sources.executions
  sources.executions = () => new Map()
  assert.deepEqual(scope().inventory?.readings, [], "a claimed binding still needs a current local execution")
  sources.executions = executions
  activity = now - 2 * SYNC_WINDOW_MS
  const expired = scope()
  assert.equal(expired.sessions.length, 0)
  assert.deepEqual(expired.inventory?.readings, [...expected, { key: key(current), path: current.path }])
  activity = now - 1000
  natives.delete(key(refs[1]!))
  assert.deepEqual(scope().inventory?.readings, expected.filter(row => row.key !== key(refs[1]!)))
  moved = true
  assert.deepEqual(scope().inventory?.readings, [])
  moved = false
  hidden.add(threadArchiveKey({ kind: "live", id: conversation }))
  assert.deepEqual(scope().inventory?.readings, [])
  hidden.clear()
  elsewhere = true
  assert.deepEqual(scope().inventory?.readings, [])
})

test("a changed history inventory takes effect even with the same live list, destinations and version", async () => {
  const session = randomUUID()
  const nativeId = randomUUID()
  const key = harness + "\n" + nativeId
  const item = { nativeId, session, thread: randomUUID(), harness, generation: 1, conversation: nativeConversation(session),
    kind: "native" as const, activityAt: new Date(Date.now() - SYNC_WINDOW_MS - 1).toISOString() }
  let archive = [item]
  const rows: ReturnType<typeof ownedSessions> = []
  const natives = new Map([[key, session]])
  const paths: string[][] = []
  const copies = { id: "copies", base: "https://example.com", authorization: randomUUID() }
  const uploads = new SessionUploads({
    rows: () => rows, archive: () => archive, natives: () => natives, path: () => "/fixture/older",
    scopeVersion: () => "one", links: async () => ({ state: "on", copies, originals: { ...copies, id: "originals" } }),
    power: async () => ({ onBattery: false, lowPower: false, percent: undefined }),
    scope: async scope => { paths.push(scope.inventory?.readings?.map(row => row.path) ?? []) },
    copies: async () => {}, originals: async () => {}, status: async () => null, now: Date.now, backfill: async () => undefined,
  })
  await uploads.tick()
  archive = []
  await uploads.tick()
  archive = [{ ...item, session: randomUUID() }]
  await uploads.tick()
  archive = [item]
  await uploads.tick()
  assert.deepEqual(paths, [["/fixture/older"], [], ["/fixture/older"]])
})

test("a working Fin never promotes its previous binding or one without a placed Session", () => {
  const now = Date.now()
  const activityAt = new Date(now).toISOString()
  const parent = { thread: randomUUID(), session: randomUUID() }
  const child = { thread: randomUUID(), session: randomUUID() }
  const roster = [{ ...parent, generation: 1, conversation: randomUUID(), harness, createdAt: activityAt,
    activityAt, state: "idle" as const, fins: [{ thread: child.thread, name: "Fin", harness,
      state: { kind: "working" as const }, startedAt: activityAt }] }]
  const refs = ["current", "prior", "missing"].map(nativeId => ({ nativeId, harness }))
  const earlier = { ...child, parent, generation: 1, conversation: randomUUID(), harness, nativeId: "prior",
    activityAt: new Date(now - 2 * SYNC_WINDOW_MS).toISOString(), readingPath: "/fixture/prior" }
  const scope = uploadScope(roster, { onBattery: true, lowPower: false, percent: 90 }, () => undefined, now,
    new Map([[parent.thread, refs]]), (_, _harness, id) => ({
      path: "/fixture/" + id, threadId: child.thread, sessionId: id === "missing" ? undefined : child.session,
    }), { copies: "copies", originals: "originals", unlisted: [], archive: [earlier],
      natives: new Map(refs.map(ref => [harness + "\n" + ref.nativeId, child.session])) })
  assert.deepEqual(scope.sessions.map(row => row.nativeId), ["current"])
  assert.equal(scope.inventory?.history, "paused")
  assert.deepEqual(scope.inventory?.readings?.map(row => row.path), [earlier.readingPath])
})

test("a device under review publishes after a restart, adding to the account's inventory, and logs each publication", async () => {
  // Every real device has native Sessions with no journal owner, so its publication stays under review. Before this
  // was fixed, a restarted device that had published once never published again, and said nothing.
  const row = (n: number) => ({ session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness, nativeId: randomUUID(),
    generation: 1, activityAt: new Date(Date.now() - SYNC_WINDOW_MS - n).toISOString(), kind: "journal" as const })
  const rows = Array.from({ length: 40 }, (_, n) => row(n))
  for (const complete of [true, false, undefined]) {
    const writes: HistoryWrite[] = []
    const lines: SyncOutcome[] = []
    let revision = 7
    const restarted = new QuietSessions(() => ({
      accountId: () => account, deviceId: async () => device,
      historyHeads: async () => ({ revision, held: [], desktop: true, ...complete !== undefined && { complete } }),
      publishHistory: async page => {
        writes.push(HistoryWriteSchema.parse(page))
        return { revision: ++revision, held: page.rows.slice(1).map(r => r.session) }
      },
    }), async () => undefined, Date.now, undefined, { outcome: report => lines.push(report), stands: report => lines.push(report), heard: () => {}, op: () => ({ end: () => {} }) })
    await restarted.update([], true, rows)
    const sent = writes.flatMap(page => page.rows.map(r => r.session))
    assert.deepEqual(new Set(sent), new Set(rows.map(r => r.session)), "every row reaches the account")
    if (complete === false) {
      assert.equal(writes[0]?.withdrawn, undefined, "a partial inventory is replaced whole")
      assert.deepEqual(writes.map(page => [page.first, page.last]), [[true, false], [false, true]])
    } else {
      assert.ok(writes.every(page => page.withdrawn?.length === 0 && page.first && page.last), "nothing is withdrawn under review")
      assert.equal(writes.length, 2)
    }
    const published = lines.find(line => line.op === "publish inventory" && line.outcome === "ok")
    assert.ok(published?.fields, "each publication is a line")
    assert.equal(published.fields.rows, 40)
    assert.equal(published.fields.sent, 40)
    assert.equal(published.fields.missing, 2, "the first row of each page wasn't held")
    assert.equal(published.pending, 2, "and waits for its copy")
    assert.equal(published.fields.held, 38)
    assert.equal(published.fields.review, true)
  }
})

test("a refused publication is a line with its error, and Diagnostics says the inventory fails", async () => {
  const areas = new SyncAreas()
  const stop = areas.follow()
  try {
    const failing = new QuietSessions(() => ({
      accountId: () => account, deviceId: async () => device,
      historyHeads: async () => ({ revision: 0, held: [], desktop: true }),
      publishHistory: async () => { throw new Error("409 The history inventory changed") },
    }), async () => undefined)
    const row = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness, nativeId: randomUUID(),
      generation: 1, activityAt: new Date().toISOString(), kind: "journal" as const }
    await assert.rejects(failing.update([], false, [row]))
    const inventory = areas.readings().areas.find(area => area.area === "history-inventory")
    assert.deepEqual([inventory?.state, inventory?.last?.op, inventory?.failing?.error], ["failing", "publish inventory", "409 The history inventory changed"])
  } finally {
    stop()
  }
})

test("a journal-backed Session whose harness file is gone is read from its journal: a history copy only, never an original", () => {
  const now = Date.now()
  const at = (ago: number) => new Date(now - ago).toISOString()
  const session = () => ({ session: randomUUID(), thread: randomUUID(), nativeId: randomUUID(), conversation: randomUUID() })
  const listed = session()
  const captured = session()
  const kept = session()
  const old = session()
  const native = session()
  const row = (s: ReturnType<typeof session>, extra: Partial<ReportedSession> = {}) => ReportedSessionSchema.parse({ ...s, harness, state: "idle", generation: 1,
    createdAt: at(1000), activityAt: at(1000), ...extra })
  const rows = [row(listed), row(captured, { capture: { path: "/fixture/captured.jsonl" } }), row(kept)]
  const archive = [{ ...old, harness, generation: 1, kind: "journal" as const, activityAt: at(2 * SYNC_WINDOW_MS) },
    { ...native, harness, generation: 1, kind: "native" as const, activityAt: at(2 * SYNC_WINDOW_MS) }]
  const natives = new Map([listed, captured, kept, old, native].map(s => [`${harness}\n${s.nativeId}`, s.session]))
  const journals = new Set<string>([listed, captured, old, native].map(s => s.conversation))
  const scope = uploadScope(rows, { onBattery: false, lowPower: false, percent: undefined },
    (_, id) => id === kept.nativeId ? "/fixture/kept.jsonl" : undefined, now, new Map(), undefined,
    { natives, copies: "copies", originals: "originals", unlisted: [], archive,
      journal: conversation => journals.has(conversation) ? `/fixture/journals/${conversation}.sqlite` : undefined })
  assert.deepEqual(scope.sessions.map(s => s.path), ["/fixture/captured.jsonl", "/fixture/kept.jsonl"],
    "a Session at work in the window sends originals only from a harness file")
  assert.deepEqual(scope.inventory?.readings?.map(r => r.path), [`/fixture/journals/${listed.conversation}.sqlite`, `/fixture/journals/${old.conversation}.sqlite`],
    "one in the window and one older than it are read from their journals; a captured or native-kind one never is")
})

test("a journal's backup in the originals is a record, never a Session: no inventory row, copy or read", async () => {
  // The journal backups keep each closed journal in this device's originals under their own record name, keyed by the
  // conversation. They stay in the originals' scope, but nothing lists, copies or reads them as Sessions.
  const now = Date.now()
  const at = (ago: number) => new Date(now - ago).toISOString()
  const backup = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID() }
  const real = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), nativeId: randomUUID() }
  const backupKey = `${JOURNAL_RECORDS}\n${backup.conversation}`
  const listed = [ReportedSessionSchema.parse({ ...backup, harness: JOURNAL_RECORDS, nativeId: backup.conversation, state: "idle", generation: 1,
    createdAt: at(1000), activityAt: at(1000), capture: { path: "/fixture/backup" } })]
  const archive = [
    { ...backup, harness: JOURNAL_RECORDS, nativeId: backup.conversation, generation: 1, kind: "journal" as const, activityAt: at(2 * SYNC_WINDOW_MS) },
    { ...real, harness, generation: 1, kind: "journal" as const, activityAt: at(2 * SYNC_WINDOW_MS) },
  ]
  const natives = new Map([[backupKey, backup.session], [`${harness}\n${real.nativeId}`, real.session]])
  const scope = uploadScope(listed, { onBattery: false, lowPower: false, percent: undefined }, () => "/fixture/any", now,
    new Map([[real.thread, [{ harness: JOURNAL_RECORDS, nativeId: backup.conversation }]]]), undefined,
    { natives, copies: "copies", originals: "originals", unlisted: [], archive, journal: conversation => `/fixture/journals/${conversation}.sqlite` })
  assert.deepEqual(scope.sessions, [], "no original is sent for it as a Session")
  assert.deepEqual(scope.inventory?.readings?.map(r => r.key), [`${harness}\n${real.nativeId}`], "only the real Session gets a copy")
  assert.ok(scope.inventory?.keys.includes(backupKey), "the backup stays in the originals' scope, so it isn't pruned")

  const writes: HistoryWrite[] = []
  const quiet = new QuietSessions(() => ({
    accountId: () => account, deviceId: async () => device,
    historyHeads: async () => ({ revision: 0, held: [], desktop: true }),
    publishHistory: async page => {
      writes.push(HistoryWriteSchema.parse(page))
      return { revision: 1, held: page.rows.map(r => r.session) }
    },
  }), async () => undefined)
  await quiet.update([], false, archive)
  assert.deepEqual(writes.flatMap(page => page.rows.map(r => r.harness)), [harness], "the account's inventory never lists the backup")

  let asked = 0
  const cloud = {
    deviceId: async () => reader, signInEnrollment: () => "fixture", accountId: () => account,
    archivePage: async () => {
      asked++
      return { rows: [], partial: false, through: 1 }
    },
    deviceRecords: async () => ({ id: "fixture", base: "https://example.com/records", authorization: "fixture" }),
  }
  const listedElsewhere: ArchiveItem = { ...backup, harness: JOURNAL_RECORDS, nativeId: backup.conversation, generation: 1, kind: "journal",
    activity: now - 2 * SYNC_WINDOW_MS, device, revision: 1, through: 1 }
  assert.equal(await readArchive(cloud, { account, device: reader }, listedElsewhere), null, "one another device listed isn't read")
  assert.equal(asked, 0, "and the account isn't asked for it")
})
