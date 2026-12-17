import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { test } from "node:test"
import { DeviceIdSchema } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import { historyAccess } from "@mako/host/conversations/history-access"
import { nativeConversation, ownedSessions, ReportWindow, type ReportSources } from "@mako/host/conversations/session-report"
import { QuietSessions } from "@mako/host/conversations/quiet-sessions"
import { uploadScope } from "@mako/host/conversations/session-uploads"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { readArchive } from "@mako/host/usage/archive-reader"
import { encodeChunkPack } from "@mako/protocol/records"
import { HistoryWriteSchema, type ArchiveItem, type HistoryWrite } from "@mako/protocol/session-history"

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
