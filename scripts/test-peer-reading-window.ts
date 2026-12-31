import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import fs, { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { CHILDREN_BINDING } from "@mako/host/contracts/native-agents"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { followHostLog, type HostLogFields } from "@mako/host/base/host-log"
import { foregroundRead } from "@mako/host/conversations/peer-reading-diagnostics"
import { HostStopping } from "@mako/host/base/host-stopping"
import { advancePrefix } from "@mako/host/conversations/peer-history-prefix"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { changedEntryStart } from "@mako/sessions/live-content"
import { withHostClient } from "@mako/host/base/host-client"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { PeerFinIndex, SavedFinRoutes } from "@mako/host/conversations/peer-fin-index"
import { LiveRecords, WARM_CHARS } from "@mako/host/conversations/live-records"
import { residentOf } from "@mako/host/conversations/live-runtime"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { peerPage, peerSnapshot, type Earlier, type PeerReadingRow } from "@mako/host/conversations/peer-reading-page"
import { PeerReadingStore, ReadingBusy, StoreRefusal, holdRefusal, readingId } from "@mako/host/conversations/peer-reading-store"
import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import type { PeerRefusal } from "@mako/host/contracts/host-connection"
import { setImmediate as turn } from "node:timers/promises"
import { PeerReadingWindow, type PeerReadingOptions } from "@mako/host/conversations/peer-reading-window"
import { CopyHistory } from "@mako/host/contracts/copy-history"
import { OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { HistoryRecords, PAGE_ITEMS } from "@mako/host/contracts/history-pages"
import { HISTORY_VIEW_EXPIRED, LIVE_HISTORY_CHUNK_CHARS, LiveHistoryReadSchema, readHistoryParts, type LiveHistoryRead, type LiveHistoryPage } from "@mako/host/contracts/live-history"

// Node runs after hooks in registration order. Close each reader and store before
// removing the folder it opened, including when a test reopens the same database.
const cleanups = new WeakMap<TestContext, DisposableStack>()
function cleanup(t: TestContext) {
  const existing = cleanups.get(t)
  if (existing) return existing
  const stack = new DisposableStack()
  cleanups.set(t, stack)
  t.after(() => stack.dispose())
  return stack
}

function folder(t: TestContext) {
  const path = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-reading-"))
  cleanup(t).defer(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function listed(): PeerReadingRow {
  return {
    account: "account", device: "other", generation: 1, thread: randomUUID(), session: randomUUID(),
    conversation: randomUUID(), harness: "fixture", activity: Date.now(), revision: "one", online: true,
  }
}

function snapshot(row: PeerReadingRow, length = 1): LiveSnapshot {
  return {
    session: { id: row.conversation, harness: row.harness, cwd: "", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "first", threadId: row.thread, sessionId: row.session, createdAt: row.activity,
    blocks: Array.from({ length }, (_, index) => ({ type: "text", id: String(index), text: "line " + index })),
    requests: [], permissions: [], base: null,
  }
}

test("a refusal follows the exact placement through scope changes until a fresh owner head", async t => {
  const row = listed()
  const cache = new PeerReadingWindow({ folder: folder(t), authorized: () => true, read: async () => undefined })
  cleanup(t).defer(() => cache.close())
  cache.account(row.account)
  cache.update(row)
  const stale = cache.beginRead()
  cache.refused(row, "sharing")
  const view = new LiveHistoryReader().capture(snapshot(row))
  cache.observe(row, view, stale)
  await turn()
  assert.equal(cache.refusal(row), "sharing")
  assert.equal(cache.refusal({ ...row, generation: 2 }), undefined)
  cache.update({ ...row, rosterOnly: true })
  cache.update(row)
  assert.equal(cache.refusal(row), "sharing")
  cache.observe(row, view, cache.beginRead())
  await t.waitFor(() => assert.equal(cache.refusal(row), undefined))
  cache.refused(row, "placement")
  cache.retain([])
  assert.equal(cache.refusal(row), undefined)
})

test("a late passive refusal cannot retire a newer foreground head awaiting validation", async t => {
  const advance = clock(t)
  const row = listed()
  const blocked = Promise.withResolvers<void>()
  const changes: unknown[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    accessChanged: (_, reason) => changes.push(reason),
    read: async () => {
      await blocked.promise
      throw new Error("This conversation is no longer shared by this device.")
    },
  })
  cache.update(row)
  await advance()
  cache.observe(row, new LiveHistoryReader().capture(snapshot(row)), cache.beginRead())
  blocked.resolve()
  await turn()
  await advance()
  assert.ok(await capture(cache, row))
  assert.equal(cache.refusal(row), undefined)
  assert.deepEqual(changes, [])
})

test("refusals deduplicate across restart and leave with the exact placement or authority", t => {
  const path = folder(t)
  const rows = Array.from({ length: 16 }, listed)
  const first = new PeerReadingStore(path)
  for (const row of rows) {
    assert.equal(first.refuse(row, "sharing"), true)
    assert.equal(first.refuse(row, "sharing"), false)
  }
  first.close()
  const again = new PeerReadingStore(path)
  cleanup(t).defer(() => again.close())
  const disk = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => disk.close())
  const count = () => disk.prepare("SELECT count(*) AS n FROM refusals").get()?.n
  assert.equal(count(), rows.length)
  const [one, two] = rows
  assert.equal(again.refuse(one!, "placement"), true)
  assert.equal(count(), rows.length)
  again.retain([readingId(one!), readingId(two!)])
  assert.equal(count(), 2)
  again.remove(readingId(one!))
  assert.equal(count(), 1)
  again.revoke(two!.device)
  assert.equal(count(), 0)
  again.refuse(one!, "sharing")
  again.account(undefined)
  assert.equal(count(), 0)
})

test("bulk listing refusals match exact reads across restart, pending withdrawals and restoration", t => {
  const path = folder(t)
  const one = listed()
  const two = listed()
  const other = { ...one, device: "different" }
  const ids = [one, ...Array.from({ length: 1024 }, listed), other, { ...one, generation: 2 }, { ...one, account: "other" }, two].map(readingId)
  const first = new PeerReadingStore(path)
  first.refuse(one, "sharing")
  first.refuse(two, "placement")
  first.close()
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  const check = () => {
    const expected = new Map()
    for (const row of [one, two]) {
      const reason = store.refusal(row)
      if (reason) expected.set(readingId(row), reason)
    }
    assert.deepEqual(store.refusals(ids), expected)
  }
  check()
  using lock = new DatabaseSync(join(path, "peer-reading.db"))
  lock.exec("BEGIN IMMEDIATE")
  store.refuse(one, "placement")
  store.confirmed(readingId(two))
  assert.equal(store.refusal(two), undefined, "a pending NULL supersedes the stored refusal")
  check()
  lock.exec("COMMIT")
  store.recover()
  check()
  store.remove(readingId(one))
  assert.equal(store.refusals(ids).size, 0)
})

test("a passive reader keeps only the display page, and the disk cursor survives backfill and restart", async (t) => {
  const row = listed()
  const source = snapshot(row, 81)
  source.base = { ref: { harness: row.harness, path: "private-file", nativeId: "original" }, entries: [
    { type: "user", text: "Hello", record: { file: "raw-path" }, contextFiles: ["local-file"] },
  ], start: 0, total: 1, hasEarlier: false }
  source.blocks.push({ type: "tool", id: "tool", input: "private-input", output: "private-output" })
  source.requests.push({ id: "queued", text: "private-queue", attachments: [], status: "queued" })
  const owner = new LiveHistoryReader()
  const read = (input: Parameters<typeof owner.read>[1]) => owner.read(row.conversation, input, async () => source)
  const first = await peerPage(row, undefined, read)
  assert.ok(first?.next)
  const path = folder(t)
  const id = readingId(row)
  const store = new PeerReadingStore(path)
  const stamp = store.save(id, row, first, Date.now())?.stamp
  assert.ok(stamp)
  const pinned = store.head(id)!
  const older = await peerPage(row, first.next, read)
  assert.ok(older)
  assert.equal(store.save(id, row, older, Date.now(), { stamp, input: first.next })?.stamp, stamp)
  assert.equal(store.page(id, row, pinned, pinned.total, 1)?.entries[0]?.id, "tool")
  assert.equal(store.page(id, row, pinned, 1, 1)?.entries[0]?.id, "2")
  store.close()
  const bytes = readFileSync(join(path, "peer-reading.db"))
  for (const omitted of ["private-", "local-file", "raw-path", row.conversation, first.next.token]) assert.ok(!bytes.includes(omitted))
  const again = new PeerReadingStore(path)
  const head = again.head(id)!
  assert.equal(head.total, 83)
  assert.equal(again.page(id, row, head, 3, 100)?.entries[0]?.type, "user")
  assert.equal(again.head(readingId({ ...row, generation: 2 })), undefined)
  again.remove(id)
  assert.equal(again.page(id, row, head, 3, 100), null)
  again.close()
})

test("a copy's page comes with its calls as the copy keeps them, and reads as a whole page does", async () => {
  const row = listed()
  const source = snapshot(row, 3)
  const image = `/Users/someone/Library/Mako/conversations/assets/${"a".repeat(64)}-shot.png`
  source.blocks.push(
    { type: "tool", id: "edit", name: "Edit", title: "Edit a file", status: "completed", input: "private-input ".repeat(200), output: "private-output ".repeat(400),
      effects: [{ kind: "write", path: "/Users/someone/project/file.ts", content: "private-content" }] },
    { type: "tool", id: "shot", name: "Screenshot", status: "completed", output: "private-output",
      attachments: [{ type: "attachment", name: "shot.png", mimeType: "image/png", source: { kind: "file", path: image } }] },
    { type: "tool", id: "running", name: "Bash", status: "in_progress", input: "private-input", unfinished: true },
    { type: "thinking", id: "think", text: "Thinking it over" },
  )
  const owner = new LiveHistoryReader()
  const sent = { lean: 0, whole: 0 }
  const answered = (how: "lean" | "whole") => async (input: LiveHistoryRead) => {
    // An owner from before reads the request without the field, and sends the calls whole.
    const asked = how === "whole" ? LiveHistoryReadSchema.parse(JSON.parse(JSON.stringify(input, (key, value) => key === "lean" ? undefined : value))) : input
    const frame = await owner.read(row.conversation, asked, async () => source)
    sent[how] += frame.data.length
    if (how === "lean") assert.ok(!frame.data.includes("private-"), "no call's input, output or effects cross")
    return frame
  }
  const lean = await peerPage(row, undefined, answered("lean"))
  const whole = await peerPage(row, undefined, answered("whole"))
  assert.ok(lean && whole)
  assert.deepEqual(lean.entries, whole.entries, "the copy keeps the same entries either way")
  assert.ok(lean.entries.some((entry) => entry.type === "tool" && entry.attachments?.length), "an image a call made keeps its place")
  assert.ok(sent.lean * 4 < sent.whole, `a lean page is a fraction of a whole one (${sent.lean} of ${sent.whole} characters)`)
})

function finAgents(children: PeerReadingRow[]) {
  return children.map(child => ({
    bindingId: CHILDREN_BINDING, title: "Fin", provider: child.harness, observedAt: 1, nativeId: randomUUID(),
    state: { kind: "working" as const }, child: { origin: "started" as const, thread: child.thread, session: child.session, conversation: child.conversation },
  }))
}

test("only the matching complete parent proves a roster, including an explicit empty roster", () => {
  const row = listed()
  const view = new LiveHistoryReader().capture(snapshot(row))
  const agents = finAgents(Array.from({ length: 137 }, listed))
  const full = { ...view, nativeAgents: { limited: false, agents } }
  assert.equal(peerSnapshot(row, full)?.roster?.length, 137)
  assert.equal(peerSnapshot(row, view)?.roster, undefined)
  assert.equal(peerSnapshot(row, { ...view, nativeAgents: { limited: true, agents } })?.roster, undefined)
  assert.equal(peerSnapshot(row, { ...view, nativeAgents: { limited: false, agents: [...agents, agents[0]] } })?.roster, undefined)
  assert.deepEqual(peerSnapshot(row, { ...view, nativeAgents: { limited: false, agents: [] } })?.roster, [])
  assert.equal(peerSnapshot({ ...row, session: randomUUID() }, full), undefined)
  assert.equal(peerSnapshot({ ...row, live: { epoch: "first", revision: 2 } }, full), undefined)
  assert.equal(peerSnapshot({ ...row, live: { epoch: "other", revision: 1 } }, full), undefined)
})

test("a malformed cursor or a never-ending multipart answer cannot advance the copy", async () => {
  const row = listed()
  const view = new LiveHistoryReader().capture(snapshot(row, 100))
  assert.equal(peerSnapshot(row, view, { kind: "earlier", before: { blocks: 101, base: 0 }, token: view.history!.token }), undefined)
  let calls = 0
  const record = randomUUID()
  assert.equal(await peerPage(row, undefined, async () => ({ record, offset: calls, data: " ", next: ++calls })), undefined)
  assert.equal(calls, 8)
})

test("foreground parts arriving after the last part outrank completed replays", async t => {
  const owner = new LiveHistoryReader()
  const row = listed()
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(1_200_000) }]
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  const resume = Promise.withResolvers<void>()
  const ahead = Promise.withResolvers<void>()
  const bytes: number[] = []
  const started = performance.now()
  const opening = readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, async input => {
    if (input.kind === "part" && input.offset === bytes[0]) await resume.promise
    const frame = await read(input)
    bytes.push(Buffer.byteLength(frame.data))
    if (frame.next === null && frame.data) ahead.resolve()
    return frame
  })
  await ahead.promise
  const other = listed()
  for (let n = 0; n < 12; n++) {
    await owner.read(other.conversation, { kind: "snapshot" }, async () => snapshot(other))
    await read({ kind: "snapshot", passive: "peer", wide: true })
  }
  resume.resolve()
  const result = await opening
  t.diagnostic(JSON.stringify({ frames: bytes.length, bytes: bytes.reduce((sum, n) => sum + n, 0), ms: performance.now() - started }))
  assert.deepEqual(result.blocks, source.blocks)
})

test("abandoned speculative reads share the existing replay budget and yield to the newest answer", () => {
  const records = new HistoryRecords()
  const source = { type: "text" as const, text: "x".repeat(2 * LIVE_HISTORY_CHUNK_CHARS) }
  const keys = Array.from({ length: 12 }, () => {
    const { record } = records.open("one", source)
    records.part("one", record, 2 * LIVE_HISTORY_CHUNK_CHARS)
    return record
  })
  const latest = records.open("one", null)
  assert.deepEqual(records.part("one", latest.record, 0), latest)
  assert.equal(keys.filter(key => records.holds("one", key)).length, 7)
  records.released("one")
  assert.throws(() => records.part("one", keys.at(-1)!, LIVE_HISTORY_CHUNK_CHARS), /expired/)
})

test("passive pages do not count as windows or displace their resident conversations", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const row = listed()
  const source = snapshot(row, 81)
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, read)
  const { token, before } = first.history!
  assert.ok(before)
  const others = Array.from({ length: 6 }, listed)
  for (const other of others) {
    await advance()
    const get = (input: LiveHistoryRead) => owner.read(other.conversation, input, async () => snapshot(other, 81))
    const page = await peerPage(other, undefined, get)
    assert.ok(page?.next)
    await peerPage(other, page.next, get)
    await get({ kind: "snapshot", passive: "project" })
  }
  // LiveRecords can release an otherwise idle resident if its window is no longer shown.
  if (!owner.shown(row.conversation)) owner.released(row.conversation)
  t.diagnostic(JSON.stringify({ foreground: owner.shown(row.conversation), passive: others.filter(other => owner.shown(other.conversation)).length }))
  const older = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", token, before }, read)
  assert.equal(older.blocks.length, 1)
  assert.ok(others.every(other => !owner.shown(other.conversation)))
  await advance(600_001)
  await peerPage(row, undefined, read)
  assert.equal(owner.shown(row.conversation), false)
  await read({ kind: "snapshot" })
  assert.equal(owner.shown(row.conversation), true)
})

test("interrupted peer pages cannot exhaust the owner or replace a window's pinned answer", async () => {
  const row = listed()
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(600_000) }]
  source.nativeAgents = { limited: false, agents: finAgents([listed()]) }
  const owner = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, LiveHistoryReadSchema.parse(input), async () => source)
  const active = await read({ kind: "snapshot", wide: true })
  assert.ok(active.next)
  const interrupted = new Error("peer disconnected")
  let abandoned = ""
  for (let attempt = 0; attempt < 40; attempt++) {
    await assert.rejects(peerPage(row, undefined, async input => {
      if (input.kind === "part") throw interrupted
      const first = await read(input)
      abandoned ||= first.record
      return first
    }), interrupted)
  }
  await assert.rejects(read({ kind: "part", record: abandoned, offset: active.next }), /expired/)
  const part = { kind: "part" as const, record: active.record, offset: active.next }
  await assert.rejects(owner.read("other", part, async () => source), /expired/)
  const last = await read(part)
  assert.equal(last.next, null)
  assert.deepEqual(await read(part), last)
  const complete = await peerPage(row, undefined, read)
  assert.equal(complete?.roster?.length, 1)
  const entry = complete?.entries[0]
  assert.ok(entry?.type === "text" && entry.text === "x".repeat(600_000))
})

test("passive heads keep published routes and standing without the owner's requests, reports or questions", async () => {
  const row = listed()
  const [visible, hidden] = finAgents([listed(), listed()])
  const source = snapshot(row, 5)
  source.requests = [{ id: randomUUID(), status: "completed", text: "private prompt", attachments: [] }]
  source.nativeAgents = { limited: false, agents: [hidden, { ...visible, detail: "private report",
    child: { ...visible.child, name: "Reviewer", path: "private path", state: { kind: "blocked", on: "person", question: "private question" } } }] }
  const owner = new LiveHistoryReader()
  const publication = { threads: new Set([row.thread, visible.child.thread]), conversations: new Set([row.conversation]),
    sessions: new Set([row.session]), natives: new Map<string, string>(), review: false }
  const head = await peerPage(row, undefined, async input => {
    const frame = await owner.read(row.conversation, input, async () => source, undefined, undefined, publication)
    assert.doesNotMatch(frame.data, /private/)
    assert.ok(!frame.data.includes(hidden.child.thread))
    return frame
  })
  assert.equal(head?.entries.length, 5)
  assert.equal(head?.roster?.length, 1)
  assert.equal(head?.roster?.[0].agent.busy, true)
  assert.deepEqual(head?.roster?.[0].display, { name: "Reviewer", state: { kind: "blocked", on: "person" } })
  const local = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, input => owner.read(row.conversation, input, async () => source))
  assert.deepEqual(local.nativeAgents, source.nativeAgents)
  assert.deepEqual(local.requests, source.requests)
})

test("a giant entry can prove a complete roster but cannot replace a readable page or offer files", async t => {
  const row = listed()
  const agents = finAgents([listed()])
  let source: LiveSnapshot = { ...snapshot(row), revision: 2, blocks: [{ type: "text", text: "界".repeat(710_000) }],
    nativeAgents: { limited: false, agents } }
  let offers = 0
  const owner = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source, undefined,
    async () => { offers++; return [] })
  const proof = await peerPage(row, undefined, read, true)
  assert.ok(proof?.rosterOnly)
  assert.equal(offers, 0)
  assert.equal(proof.roster?.length, 1)
  assert.equal(proof.next, undefined)
  const store = new PeerReadingStore(folder(t))
  cleanup(t).defer(() => store.close())
  const id = readingId(row)
  const prior = peerSnapshot(row, owner.capture(snapshot(row)))!
  assert.ok(store.save(id, row, prior, Date.now()))
  const held = store.head(id)
  assert.equal(store.save(id, row, proof, Date.now()), undefined)
  assert.deepEqual(store.head(id), held)
  assert.equal(await peerPage({ ...row, session: randomUUID() }, undefined, read), undefined)
  assert.equal(await peerPage({ ...row, live: { epoch: "first", revision: 3 } }, undefined, read), undefined)
  source = { ...source, revision: 3, nativeAgents: { limited: true, agents } }
  assert.equal(await peerPage(row, undefined, read), undefined)
  source = { ...source, revision: 4, nativeAgents: { limited: false, agents: [...agents, ...agents] } }
  assert.equal(await peerPage(row, undefined, read), undefined)
})

test("a nested page requires owner proof on each part and a cursor cannot shed its ancestors", async () => {
  const row = listed()
  const path = [listed(), listed(), row].map(({ conversation, session, thread, generation, harness }) =>
    ({ conversation, session, thread, generation, harness }))
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(600_000) }]
  const owner = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  const first = await read({ kind: "snapshot", wide: true, passive: "peer", via: path })
  assert.ok(first.next)
  const part = { kind: "part" as const, offset: first.next, record: first.record }
  await assert.rejects(read(part), /expired/)
  await assert.rejects(read({ ...part, via: path.slice(1) }), /expired/)
  assert.equal((await read({ ...part, via: path })).next, null)
  const nested = { ...row, finPath: path }
  await assert.rejects(peerPage(nested, undefined, read), /disagree/)
  await assert.rejects(peerPage(nested, undefined, async input => {
    const frame = await read(input)
    return input.kind === "part" ? frame : { ...frame, verifiedPath: true }
  }), /disagree/)
})

test("a passive earlier page obeys both limits, releases its last part and cannot cross conversations", async () => {
  const row = listed()
  const source = snapshot(row)
  source.blocks.unshift({ type: "text", text: "界".repeat(710_000) })
  const owner = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  const first = await peerPage(row, undefined, read)
  assert.ok(first?.next)
  assert.equal(await peerPage(row, first.next, read), undefined)
  const earlier = { ...first.next, passive: "peer" as const }
  assert.equal((await read(earlier)).next, null)
  const current = { ...source, revision: 2, blocks: [{ type: "text" as const, text: "x".repeat(600_000) }] }
  const page = await owner.read(row.conversation, { kind: "snapshot", wide: true, passive: "peer" }, async () => current)
  assert.ok(page.next)
  const part = { kind: "part" as const, record: page.record, offset: page.next }
  await assert.rejects(owner.read("other", part, async () => current), /expired/)
  assert.equal((await read(part)).next, null)
  await assert.rejects(read(part), /expired/)
})

test("a replay behind the part cache cannot reopen a finished read and a serialization failure frees its slot", async () => {
  const records = new HistoryRecords()
  const input = { kind: "snapshot" as const }
  const value = { type: "text" as const, text: "x".repeat(8 * LIVE_HISTORY_CHUNK_CHARS) }
  const first = records.open("one", value)
  records.part("one", first.record, 8 * LIVE_HISTORY_CHUNK_CHARS)
  assert.deepEqual(records.part("one", first.record, 0), first)
  const invalid = { ...value, at: Number.NaN }
  const failed = records.open("one", invalid)
  assert.throws(() => records.part("one", failed.record, 8 * LIVE_HISTORY_CHUNK_CHARS), /JSON/)
  assert.equal(records.holds("one", failed.record), false)
  const wait = Promise.withResolvers<null>()
  const pending = Array.from({ length: 32 }, () => records.read("one", input, false, () => wait.promise))
  wait.resolve(null)
  await Promise.all(pending)
})

test("simultaneous gateway reads reserve capacity before capture and leave room for local windows", async () => {
  const row = listed()
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(300_000) }]
  const owner = new LiveHistoryReader()
  const wait = Promise.withResolvers<void>()
  let opened = 0
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => {
    opened++
    await wait.promise
    return source
  })
  const gateway = (input: LiveHistoryRead) => withHostClient("gateway:desktop:peer", () => read(input))
  const old = Promise.allSettled(Array.from({ length: 40 }, () => gateway({ kind: "snapshot" })))
  const local = Promise.all(Array.from({ length: 4 }, () => read({ kind: "snapshot" })))
  await assert.rejects(read({ kind: "snapshot" }), /still finishing/)
  assert.equal(opened, 32)
  wait.resolve()
  const remote = await old
  const windows = await local
  assert.equal(remote.filter(reply => reply.status === "fulfilled").length, 28)
  for (const reply of remote) {
    if (reply.status === "rejected") assert.match(String(reply.reason), /still finishing/)
    else {
      assert.ok(reply.value.next)
      assert.equal((await gateway({ kind: "part", record: reply.value.record, offset: reply.value.next })).next, null)
    }
  }
  for (const frame of windows) {
    assert.ok(frame.next)
    assert.equal((await read({ kind: "part", record: frame.record, offset: frame.next })).next, null)
  }
  const failed = new Error("capture failed")
  for (let i = 0; i < 40; i++)
    await assert.rejects(owner.read(row.conversation, { kind: "snapshot" }, async () => { throw failed }), failed)
  assert.ok(await peerPage(row, undefined, gateway))
})

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 })
  return async (ms = 1) => {
    t.mock.timers.tick(ms)
    await turn()
  }
}

/** A window whose busy heads go every ten seconds, as these cases were written for, unless a case says otherwise. */
function open(t: TestContext, folder: string, options: Omit<PeerReadingOptions, "folder">) {
  const cache = new PeerReadingWindow({ folder, busyRefreshMs: 10_000, ...options })
  cache.account("account")
  cleanup(t).defer(() => cache.close())
  return cache
}

function capture(cache: PeerReadingWindow, row: PeerReadingRow) {
  return cache.capture(row, { conversationId: row.conversation, harness: row.harness, createdAt: row.activity, waiting: [], waitingChanges: 0 })
}

test("reading an evicted parent doesn't publish another revision for the same Fins", async t => {
  const root = folder(t)
  const row = listed()
  const id = row.conversation
  const journal = new LiveJournal(root, id)
  const source = snapshot(row)
  journal.commit({ ...source, session: { ...source.session, connection: "disconnected" } })
  await journal.close()
  const child = { ...finAgents([listed()])[0]!, title: "one", state: { kind: "completed" as const } }
  let roster = [child]
  const owner = new LiveHistoryReader()
  const batches: string[][] = []
  const live = new LiveConversations({
    root, appPath: root, driver: () => undefined, history: async () => null,
    emit(event) {
      if (event.type === "live-batch" && event.batch.nativeAgents)
        batches.push(event.batch.nativeAgents.agents.map(agent => agent.title))
    },
    historyReleased: key => owner.released(key),
    agents: () => ({
      roster: () => roster, stopChild: async () => false, settled() {}, leadsFins: () => true,
      frontDoor: () => [], ruleLines: () => ({}),
    }),
  })
  const advance = clock(t)
  row.activity = Date.now()
  try {
    const parent = () => live.snapshot(id)!
    const first = parent().revision
    assert.ok(live.letGo(id))
    batches.length = 0
    let reads = 0
    const rosters: number[] = []
    const window = open(t, folder(t), {
      authorized: () => true,
      roster: (_, locations) => rosters.push(locations.length),
      read: async (_, input) => {
        reads++
        return owner.read(id, input, async () => ({ ...parent(), threadId: row.thread, sessionId: row.session }))
      },
    })
    const relist = async () => {
      const revision = live.summaries().find(summary => summary.session.id === id)!.revision
      const listing = { ...row, revision: String(revision), displayRevision: revision }
      window.update(listing)
      await advance(15_000)
      return listing
    }
    await relist()
    assert.ok(live.letGo(id))
    await relist()
    assert.equal(reads, 1, "a passive read must not itself queue another head")
    assert.deepEqual(rosters, [1])
    assert.deepEqual(batches, [])
    assert.equal(parent().revision, first)
    assert.ok(live.letGo(id))
    roster = [{ ...child, title: "two" }]
    assert.equal(parent().revision, first + 1)
    assert.ok(live.letGo(id))
    await relist()
    assert.equal(reads, 2)
    assert.ok(live.letGo(id))
    roster = []
    assert.equal(parent().revision, first + 2)
    assert.deepEqual(batches, [["two"], []], "the last removal reaches readers even though the journal already omits Fins")
    assert.ok(live.letGo(id))
    assert.equal(parent().revision, first + 2)
    for (const title of ["aaa", "bbb", "ccc"]) {
      roster = [{ ...child, title }]
      live.childrenChanged(id)
      const changed = parent()
      assert.equal(changed.nativeAgents?.agents[0]?.title, title)
      assert.ok(live.letGo(id))
      assert.equal(parent().revision, changed.revision, "only the change advances the revision")
    }
    assert.ok(live.letGo(id))
    // Simulate a collected entry deterministically. The owner must not trust an absent witness.
    const proof = live["records"]["unloaded"].get(id)!.children!
    proof.entries[0]!.deref = () => undefined
    assert.equal(parent().revision, proof.revision + 1)
    const before = await relist()
    assert.equal(rosters.at(-1), 1)
    const original = (await capture(window, before))?.snapshot.base?.entries[0]
    assert.ok(original?.type === "text" && original.text === "line 0")
    assert.ok(live.letGo(id))
    roster = []
    const edited = new LiveJournal(root, id)
    const saved = edited.read()!
    edited.commit({ ...saved, revision: saved.revision + 1, blocks: [{ type: "text", id: "0", text: "line 1" }] }, saved)
    await edited.close()
    assert.equal(parent().revision, saved.revision + 2, "the journal edit and the last Fin removal both advance the revision")
    assert.deepEqual(batches.at(-1), [])
    const after = await relist()
    assert.equal(rosters.at(-1), 0, "the subscriber drops the old Fin")
    const updated = (await capture(window, after))?.snapshot.base?.entries[0]
    assert.ok(updated?.type === "text" && updated.text === "line 1", "the subscriber sees the same-size edit")
  } finally {
    t.mock.timers.reset()
    await live.stop()
  }
})

test("a saved copy applies the current viewer mask after restart and between reads", async t => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const source = snapshot(row, 160)
  const owner = new LiveHistoryReader()
  const cache = open(t, path, {
    authorized: () => true,
    read: async (key, input) => owner.read(key.conversation, input, async () => source),
  })
  cache.update(row)
  await advance()
  await advance(500)
  assert.equal((await capture(cache, row))?.snapshot.base?.total, 160)
  cache.close()

  const host = new HostStopping()
  let mask = {}
  host.masked = text => text.replace("line 0", "hidden")
  host.maskVersion = () => mask
  await host.run(async () => {
    const offline = open(t, path, { authorized: () => true, read: async () => assert.fail("unexpected network read") })
    offline.update({ ...row, online: false })
    const history = new CopyHistory()
    const id = row.conversation
    const call = { conversationId: id, where: "Computer", capture: () => capture(offline, row), retold() {} }
    const read = (input: LiveHistoryRead) => history.read(id, input, call)
    const head = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, read)
    const page = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", before: head.history!.before!, token: head.history!.token }, read)
    assert.equal(page.base?.entries[0]?.type === "text" && page.base.entries[0].text, "hidden")
    mask = {}
    host.masked = text => text.replace("line 159", "redacted")
    const next = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, read)
    const last = next.base?.entries.at(-1)
    assert.equal(last?.type === "text" && last.text, "redacted")
    assert.notEqual(head.epoch, next.epoch)
    assert.equal(next.epoch, (await capture(offline, row))?.snapshot.epoch)
  })
})

function viewerLog(t: TestContext) {
  const lines: HostLogFields[] = []
  cleanup(t).defer(followHostLog(line => {
    if (line.scope === "peer-reading" && line.fields) lines.push(line.fields)
  }))
  return lines
}

test("viewer diagnostics distinguish a missed turn, an aborted reply and a saved page replaced by a newer head", async t => {
  const advance = clock(t)
  const lines = viewerLog(t)
  const row = { ...listed(), busy: true as const }
  const owner = new LiveHistoryReader()
  const source = snapshot(row, 241)
  const pending = Promise.withResolvers<void>()
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      const result = await owner.read(key.conversation, input, async () => source)
      if (input.kind === "earlier") await pending.promise
      return result
    },
  })
  cache.update(row)
  await advance()
  cache.update({ ...row, revision: "two" })
  await advance(10_000)
  await advance(500)
  cache.update({ ...row, revision: "three" })
  pending.resolve()
  await turn()
  await advance(10_000)
  await advance(500)
  source.revision++
  cache.update({ ...row, revision: "four" })
  await advance(10_000)
  cache.close()
  const page = lines.find(line => line.outcome === "saved" && line.page === "earlier")
  assert.equal(page?.entries, 160)
  assert.equal(page.pages, 2)
  assert.equal(page.frames, 1)
  assert.ok(Number(page.bytes) > 0)
  const same = lines.filter(line => line.trace === page.trace)
  assert.ok(same.some(line => line.outcome === "missed" && line.reason === "refresh"))
  assert.ok(same.some(line => line.turn === "missed" && line.queueMs === 500))
  assert.ok(same.some(line => line.stage === "received" && line.outcome === "superseded" && line.reason === "refresh"))
  assert.ok(same.some(line => line.previousPages === 2 && line.pages === 1 && line.entries === 80))
  const totals = lines.at(-1)!
  assert.equal(totals.savedEarlier, 1)
  assert.equal(totals.cancelled, 1)
  assert.equal(totals.reset, 1)
  assert.equal(totals.revisionOnly, 1)
  assert.ok(same.some(line => line.resetCause === "resetUnrequested"))
  assert.equal(totals.missed, 2)
  const progress = same.find(line => line.stage === "progress")
  assert.ok(progress)
  assert.deepEqual([progress.streamSeen, progress.dispatchedHead, progress.dispatchedEarlier, progress.missed],
    [false, 4, 2, 2])
  assert.deepEqual([progress.supersededEarlier, progress.savedEarlier, progress.reset, progress.peakPages, progress.entries],
    [1, 1, 1, 2, 80])
  assert.deepEqual([progress.decisions, progress.liveDecisions, progress.lostListing, progress.beforeBudget],
    [4, 0, 2, 2])
})

test("copy progress survives detail suppression within the active log budget", async t => {
  const advance = clock(t)
  const lines = viewerLog(t)
  const owner = new LiveHistoryReader()
  const rows = Array.from({ length: 40 }, () => ({ ...listed(), busy: true as const, live: { epoch: "first", revision: 1 } }))
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => owner.read(key.conversation, input, async () => snapshot(rows.find(r => r.thread === key.thread)!, 81)),
  })
  for (const row of rows) cache.update(row)
  for (const _ of rows) await advance(500)
  await advance(500) // The first copy gets its regular earlier turn after 32 heads.
  cache.close()
  const progress = lines.filter(line => line.stage === "progress")
  assert.equal(new Set(progress.map(line => line.trace)).size, 6)
  assert.equal(progress.length, 6)
  assert.ok(lines.length <= 25)
  const totals = lines.at(-1)!
  assert.equal(totals.dispatchedHead, rows.length)
  assert.equal(totals.arrivalHeads, 1)
  assert.equal(totals.frames, rows.length + 1)
  assert.ok(Number(totals.bytes) > 0 && Number(totals.byteMs) > 0)
  assert.ok(Number(totals.maxEarlierWaitMs) >= 15_000 && Number(totals.overdueHeads) > 0)
  for (const line of progress) {
    assert.match(String(line.trace), /^[a-f0-9]{12}$/)
    assert.deepEqual([line.streamSeen, line.dispatchedHead, line.entries, line.queuedEarlier, line.reset], [true, 1, line.savedEarlier ? 81 : 80, 1, 0])
    assert.deepEqual([line.decisions, line.liveDecisions, line.ordinaryTurn], [1, 1, 1])
    assert.equal(line.complete, !!line.savedEarlier)
    assert.equal(line.bounded, false)
  }
  const text = JSON.stringify(lines)
  for (const row of rows) {
    for (const value of [row.thread, row.conversation, row.session, readingId(row), "line 0"]) assert.ok(!text.includes(value))
  }
})

test("viewer logs count expiry and refusal without exposing inbound identifiers, values or errors", async t => {
  const advance = clock(t)
  const lines = viewerLog(t)
  const marker = "hidden-value"
  const valid = randomUUID()
  const row = { ...listed(), nativeId: marker, device: marker }
  const source = snapshot(row, 200)
  source.session.nativeId = marker
  const owner = new LiveHistoryReader()
  let failures = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      if (input.kind === "earlier") {
        if (!failures++) throw new Error(HISTORY_VIEW_EXPIRED)
        throw new Error(marker)
      }
      return owner.read(key.conversation, input, async () => source)
    },
  })
  await withHostClient(marker, async () => {
    cache.update(row)
    await advance()
    await advance(500)
    await advance(10_000)
    await advance(500)
    cache.observe(row, owner.capture(source), cache.beginRead(), foregroundRead(marker, false))
    await advance()
    cache.observe(row, owner.capture(source), cache.beginRead(), foregroundRead(valid, false))
    await advance()
    cache.refused(row, "sharing")
    cache.close()
  }, false, marker)
  assert.ok(lines.some(line => line.outcome === "expired" && line.reason === "recheck"))
  assert.ok(lines.some(line => line.turn === "renewed"))
  assert.ok(lines.some(line => line.outcome === "failed" && line.reason === "read"))
  assert.ok(lines.some(line => line.page === "foreground" && !Object.hasOwn(line, "correlationId")))
  assert.ok(lines.some(line => line.page === "foreground" && line.correlationId === valid))
  assert.ok(lines.some(line => line.outcome === "refusal"))
  for (const word of [marker, row.thread, row.session, row.conversation, "line 1", "sharing", HISTORY_VIEW_EXPIRED])
    assert.equal(JSON.stringify(lines).includes(word), false)
})

test("a busy restore cannot consume the failure budget or emit one line per row", async t => {
  const advance = clock(t)
  const lines = viewerLog(t)
  const cache = open(t, folder(t), { authorized: () => true, read: async () => { throw new Error("private") } })
  for (let index = 0; index < 1_000; index++) {
    const row = listed()
    cache.update(row)
    cache.remove(row)
  }
  cache.update(listed())
  await advance()
  cache.close()
  const totals = lines.at(-1)!
  assert.equal(totals.stage, "window")
  assert.equal(totals.queuedHead, 1_001)
  assert.equal(totals.retired, 1_001)
  assert.equal(totals.failed, 1)
  assert.ok(Number(totals.suppressed) > 900)
  assert.ok(lines.some(line => line.outcome === "failed"))
  assert.ok(lines.length <= 26)
})

for (const start of ["before removal", "between statements"]) test(`a query-only reader ${start} cannot hold a withdrawn copy open`, async t => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const other = listed()
  const owner = new LiveHistoryReader()
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, options)
  cache.update(row)
  cache.observe(row, owner.capture(snapshot(row)), cache.beginRead())
  await advance()
  const held = await capture(cache, row)
  assert.ok(held)
  const reader = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => reader.close())
  const pin = () => reader.exec("PRAGMA query_only=ON; BEGIN; SELECT * FROM copies LIMIT 1")
  if (start === "before removal") pin()
  else {
    const confirmed = PeerReadingStore.prototype.confirmed
    t.mock.method(PeerReadingStore.prototype, "confirmed", function(this: PeerReadingStore, id: string) {
      const changed = confirmed.call(this, id)
      if (!reader.isTransaction) pin()
      return changed
    })
  }
  cache.remove(row)
  assert.ok(reader.isTransaction)
  assert.equal(await held.source.page(undefined, 1), null)
  cache.update({ ...row, online: false })
  assert.equal(await capture(cache, row), null)
  cache.update(other)
  cache.observe(other, owner.capture(snapshot(other)), cache.beginRead())
  await advance()
  assert.ok(await capture(cache, other))
  cache.close()
  const again = open(t, path, options)
  for (const key of [row, other]) again.update({ ...key, online: false })
  assert.equal(await capture(again, row), null)
  assert.ok(await capture(again, other))
  reader.exec("COMMIT")
  assert.equal(reader.prepare("SELECT count(*) AS n FROM copies WHERE retired=0").get()?.n, 1)
})

test("a copy an older build saved with no listed revision is given its own when the file is next free", t => {
  const path = folder(t)
  const row = { ...listed(), online: false }
  const store = new PeerReadingStore(path)
  store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now())
  store.close()
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => db.close())
  const listedOf = () => db.prepare("SELECT listed, revision FROM copies").get()
  db.exec("UPDATE copies SET listed=NULL")
  // Another connection holds the file: the store opens anyway and leaves the copy as it was.
  db.exec("BEGIN IMMEDIATE")
  new PeerReadingStore(path).close()
  db.exec("COMMIT")
  assert.equal(listedOf()?.listed, null)
  new PeerReadingStore(path).close()
  assert.equal(listedOf()?.listed, listedOf()?.revision)
})

test("a copy whose listed revision isn't its own keeps it when the store opens again", t => {
  const path = folder(t)
  const older = { ...listed(), online: false }
  const updated = { ...listed(), online: false }
  const store = new PeerReadingStore(path)
  for (const row of [older, updated])
    store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now())
  store.close()
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => db.close())
  // One an older build saved with none, and one saved while a repair kept the owner's revision apart from its own.
  db.prepare("UPDATE copies SET listed=NULL WHERE id=?").run(readingId(older))
  db.prepare("UPDATE copies SET listed='what the owner said before' WHERE id=?").run(readingId(updated))
  new PeerReadingStore(path).close()
  const listedOf = (row: PeerReadingRow) => db.prepare("SELECT listed, revision FROM copies WHERE id=?").get(readingId(row))
  assert.equal(listedOf(older)?.listed, listedOf(older)?.revision)
  assert.equal(listedOf(updated)?.listed, "what the owner said before")
})

/**
 * A store holding `row`'s copy and, if `unlisted`, one an older build saved with no listed revision, then `others`
 * copies' rows on pages of their own after them, as `file`.
 */
function olderCopies(t: TestContext, { unlisted = true, others = 0 } = {}) {
  const path = folder(t)
  const row = { ...listed(), online: false }
  const older = { ...listed(), online: false }
  const store = new PeerReadingStore(path)
  for (const each of [row, older])
    store.save(readingId(each), each, peerSnapshot(each, new LiveHistoryReader().capture(snapshot(each)))!, Date.now())
  store.close()
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  if (unlisted) db.prepare("UPDATE copies SET listed=NULL WHERE id=?").run(readingId(older))
  const other = db.prepare(`INSERT INTO copies (id,account,device,activity,stamp,at,total,bytes,pages,first,blocks,base,revision,epoch,version,complete,listed)
    VALUES (?,'account','other',1,'stamp',1,1,1,1,'first',0,0,?,NULL,1,1,?)`)
  for (let index = 0; index < others; index++) other.run(`other ${index}`, `revision ${index}`, `revision ${index}`)
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  return { path, file: join(path, "peer-reading.db"), row }
}

/** Opens the store in `path`, saying what it logged of the copies an older build saved. */
function openLogged(t: TestContext, path: string) {
  const logged: HostLogFields[] = []
  const stop = followHostLog(line => {
    if (line.message.includes("older build")) logged.push(line.fields ?? {})
  })
  try {
    const store = new PeerReadingStore(path)
    cleanup(t).defer(() => store.close())
    return { store, logged }
  } finally { stop() }
}

test("a store this desktop can't write to still opens its copies, and lists an older build's once it can", t => {
  const { path, file, row } = olderCopies(t)
  chmodSync(file, 0o444)
  const { store, logged } = openLogged(t, path)
  assert.equal(store.head(readingId(row))?.listed, store.head(readingId(row))?.revision, "a copy with its own revision opens")
  assert.deepEqual(logged.map(({ outcome, why, code }) => ({ outcome, why, code })), [{ outcome: "held", why: "read-only", code: 8 }])
  // SQLite made its journal files as the store's own: writable again, all three are.
  for (const each of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(each)) chmodSync(each, 0o644)
  new PeerReadingStore(path).close()
  const db = new DatabaseSync(file, { readOnly: true })
  cleanup(t).defer(() => db.close())
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies WHERE listed IS NULL").get()?.n, 0)
})

test("a store with a damaged page still opens, and reads the copies it can", t => {
  // The last page holds only other copies' rows. None is unlisted, so finding that reads no copy.
  const { path, file, row } = olderCopies(t, { unlisted: false, others: 300 })
  const size = statSync(file).size
  const fd = openSync(file, "r+")
  try { writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, size - 4096) }
  finally { closeSync(fd) }
  const { store, logged } = openLogged(t, path)
  assert.deepEqual(logged, [])
  assert.equal(store.head(readingId(row))?.listed, store.head(readingId(row))?.revision, "a copy with its own revision opens")
})

test("a store whose log another connection pins still opens, and lists an older build's copy once it can", t => {
  const { path, file, row } = olderCopies(t)
  const writer = new DatabaseSync(file)
  const reader = new DatabaseSync(file)
  cleanup(t).defer(() => { writer.close(); reader.close() })
  // A snapshot held open keeps every frame written after it in the log, past what the store lets its log grow to.
  reader.exec("BEGIN")
  reader.prepare("SELECT count(*) FROM copies").get()
  writer.exec("CREATE TABLE filler (body BLOB)")
  const fill = writer.prepare("INSERT INTO filler VALUES (?)")
  for (let index = 0; index < 40; index++) fill.run(Buffer.alloc(512 * 1024, index))
  assert.ok(statSync(`${file}-wal`).size > 16 * 1024 * 1024)
  const unlisted = () => writer.prepare("SELECT count(*) AS n FROM copies WHERE listed IS NULL").get()?.n
  const { store, logged } = openLogged(t, path)
  assert.equal(store.head(readingId(row))?.listed, store.head(readingId(row))?.revision, "a copy with its own revision opens")
  assert.deepEqual(logged.map(({ outcome, why, code }) => ({ outcome, why, code })), [{ outcome: "held", why: "busy", code: "pinned-log" }])
  assert.equal(unlisted(), 1)
  reader.exec("ROLLBACK")
  new PeerReadingStore(path).close()
  assert.equal(unlisted(), 0)
})

test("a fault that isn't the store's own refusal still fails the open", t => {
  const { path } = olderCopies(t)
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes("INDEXED BY unlisted")) throw new TypeError("a fault in this code")
    return prepare.call(this, sql)
  })
  assert.throws(() => new PeerReadingStore(path), TypeError)
})

test("a store this desktop can't write to still withdraws another account's copies, beside it", async t => {
  const path = folder(t)
  const row = { ...listed(), online: false }
  const owner = new LiveHistoryReader()
  const store = new PeerReadingStore(path)
  store.save(readingId(row), row, peerSnapshot(row, owner.capture(snapshot(row)))!, Date.now())
  store.close()
  const file = join(path, "peer-reading.db")
  for (const each of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(each)) chmodSync(each, 0o444)
  cleanup(t).defer(() => { for (const each of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(each)) chmodSync(each, 0o644) })
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  assert.ok(await capture(cache, row), "its copy opens")
  // Another account signs in: the body file can't take the withdrawal, so the withdrawals file does.
  cache.account("another")
  cache.account("account")
  cache.update(row)
  assert.equal(await capture(cache, row), null)
  const withdrawals = new DatabaseSync(join(path, "peer-withdrawals.db"), { readOnly: true })
  cleanup(t).defer(() => withdrawals.close())
  assert.equal(withdrawals.prepare("SELECT count(*) AS n FROM pending").get()?.n, 1)
})

test("a store whose withdrawals can't be made either closes the cache instead of failing the account's listing", async t => {
  // Every copy but one is another account's, its rows filling the last page: withdrawing them reads that page.
  const { path, file, row } = olderCopies(t, { unlisted: false, others: 300 })
  const size = statSync(file).size
  const fd = openSync(file, "r+")
  try { writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, size - 4096) }
  finally { closeSync(fd) }
  const logged: HostLogFields[] = []
  const stop = followHostLog(line => { if (line.message.startsWith("Disabled the local reading cache")) logged.push(line.fields ?? {}) })
  let cache: PeerReadingWindow
  try { cache = open(t, path, { authorized: () => true, read: async () => undefined }) }
  finally { stop() }
  assert.deepEqual(logged.map(({ stage, outcome, why, code }) => ({ stage, outcome, why, code })),
    [{ stage: "account", outcome: "failed", why: "damaged", code: 11 }])
  // Closed, it answers as a cache with nothing in it, never with its store's error.
  cache.update(row)
  assert.equal(await capture(cache, row), null)
  assert.deepEqual(cache.refusals([readingId(row)]), new Map())
  assert.equal(cache.refusal(row), undefined)
  cache.refused(row, "placement")
  cache.retain([row])
  cache.revoke(row.device)
  cache.remove(row)
})

/** A store holding one offline copy of `row`'s, in a folder of its own, and one of `other`'s. */
function oneCopy(t: TestContext) {
  const path = folder(t)
  const row = { ...listed(), online: false }
  const other = { ...listed(), online: false }
  const store = new PeerReadingStore(path)
  for (const each of [row, other])
    store.save(readingId(each), each, peerSnapshot(each, new LiveHistoryReader().capture(snapshot(each)))!, Date.now())
  store.close()
  return { path, row, other }
}

/** The refusals held beside the store in `path` (`holdRefusal`), by id. */
function heldBeside(t: TestContext, path: string) {
  const file = join(path, "peer-refusals-held.db")
  if (!existsSync(file)) return new Map<string, string>()
  const db = new DatabaseSync(file, { readOnly: true })
  cleanup(t).defer(() => db.close())
  return new Map(db.prepare("SELECT id, reason FROM held").all().map(({ id, reason }) => [String(id), String(reason)]))
}

/** Makes the store's two files (and their logs) read-only, as a sudo run or a restore can leave them, until the test ends. */
function readOnlyStore(t: TestContext, path: string) {
  const files = ["peer-reading.db", "peer-withdrawals.db"].flatMap(name => [name, `${name}-wal`, `${name}-shm`]).map(name => join(path, name))
  const writable = () => { for (const each of files) if (existsSync(each)) chmodSync(each, 0o644) }
  for (const each of files) if (existsSync(each)) chmodSync(each, 0o444)
  cleanup(t).defer(writable)
  return writable
}

/** Holds both of the store's files from other connections, as another host writing them would, until the result's `release`. */
function holdBoth(t: TestContext, path: string) {
  const held = ["peer-reading.db", "peer-withdrawals.db"].map(name => new DatabaseSync(join(path, name)))
  for (const db of held) db.exec("BEGIN IMMEDIATE")
  const release = () => { for (const db of held.splice(0)) { db.exec("ROLLBACK"); db.close() } }
  cleanup(t).defer(release)
  return release
}

/** The lines `follow` logs whose message starts with `start`, with each one's level and fields. */
function linesFrom(t: TestContext, start: string) {
  const lines: Array<HostLogFields & { level: string }> = []
  t.after(followHostLog(line => { if (line.message.startsWith(start)) lines.push({ ...line.fields, level: line.level }) }))
  return lines
}

test("an owner's refusal neither file can take is told at once, and withdraws its copy before the next launch reads it", async t => {
  const { path, row } = oneCopy(t)
  const changed: Array<PeerRefusal | null> = []
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, { ...options, accessChanged: (_key, refusal) => changed.push(refusal) })
  cache.update(row)
  assert.ok(await capture(cache, row), "its copy opens")
  const release = holdBoth(t, path)
  cache.refused(row, "sharing")
  release()
  assert.deepEqual(changed, ["sharing"], "the views are told")
  assert.equal(await capture(cache, row), null)
  const again = open(t, path, options)
  again.update(row)
  assert.equal(again.refusal(row), "sharing")
  assert.equal(await capture(again, row), null, "the refused copy isn't read again")
  assert.deepEqual(heldBeside(t, path), new Map(), "once recorded, it's kept as any other")
})

test("a refusal kept beside the store hides its copy alone while the store can't record it, then is recorded", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, options)
  cache.update(row)
  const release = holdBoth(t, path)
  cache.refused(row, "placement")
  cache.close()
  const opens = linesFrom(t, "Could not open the local reading cache")
  const kept = linesFrom(t, "Kept owners' refusals beside the local reading cache")
  const held = open(t, path, options)
  held.update(row)
  held.update(other)
  assert.equal(await capture(held, row), null, "the refused copy isn't read")
  assert.ok(await capture(held, other), "every other copy is")
  assert.equal(held.refusal(row), "placement", "and it's refused")
  assert.deepEqual(held.refusals([readingId(row), readingId(other)]), new Map([[readingId(row), "placement"]]), "the listing marks it")
  assert.deepEqual(opens, [], "the cache opens")
  assert.deepEqual(kept.map(({ level, outcome, why }) => ({ level, outcome, why })), [{ level: "info", outcome: "held", why: "busy" }])
  held.close()
  release()
  const free = open(t, path, options)
  free.update(row)
  assert.equal(free.refusal(row), "placement")
  assert.equal(await capture(free, row), null)
  assert.deepEqual(heldBeside(t, path), new Map(), "recorded, it's taken from beside the store")
})

test("two refusals kept beside the store are both kept, and both recorded", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, options)
  cache.update(row)
  cache.update(other)
  const release = holdBoth(t, path)
  cache.refused(row, "placement")
  cache.refused(other, "sharing")
  release()
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "placement"], [readingId(other), "sharing"]]))
  const again = open(t, path, options)
  again.update(row)
  again.update(other)
  assert.equal(await capture(again, row), null)
  assert.equal(await capture(again, other), null)
  assert.deepEqual([again.refusal(row), again.refusal(other)], ["placement", "sharing"])
})

test("a refusal that comes once the cache has closed is kept beside it and told", async t => {
  const { path, row, other } = oneCopy(t)
  const changed: Array<PeerRefusal | null> = []
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, { ...options, accessChanged: (_key, refusal) => changed.push(refusal) })
  cache.update(row)
  cache.update(other)
  const release = holdBoth(t, path)
  // A withdrawal neither file takes closes the cache first.
  cache.remove(other)
  release()
  assert.ok(!(await capture(cache, row)), "closed")
  cache.refused(row, "sharing")
  assert.deepEqual(changed, ["sharing"])
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]))
  const again = open(t, path, options)
  again.update(row)
  assert.equal(await capture(again, row), null)
})

test("a store whose files are read-only serves every copy but the ones refused beside it, and records those once it can", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  assert.ok(holdRefusal(path, row, "sharing"))
  const writable = readOnlyStore(t, path)
  const opens = linesFrom(t, "Could not open the local reading cache")
  for (let launch = 0; launch < 2; launch++) {
    const cache = open(t, path, options)
    cache.update(row)
    cache.update(other)
    assert.equal(await capture(cache, row), null, "the refused copy isn't read")
    assert.ok(await capture(cache, other), "every other copy is")
    cache.close()
  }
  assert.deepEqual(opens, [])
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]), "kept while the store can't take it")
  writable()
  const free = open(t, path, options)
  free.update(row)
  assert.equal(free.refusal(row), "sharing")
  assert.deepEqual(heldBeside(t, path), new Map())
})

for (const [name, body] of [["empty", ""], ["not a database", "[{\"id\":"], ["cut short", undefined]] as const)
  test(`refusals kept beside the store in a file it can't read (${name}) never close the cache or drop membership`, async t => {
    const { path, row, other } = oneCopy(t)
    const file = join(path, "peer-refusals-held.db")
    holdRefusal(path, row, "sharing")
    if (body === undefined) truncateSync(file, Math.floor(statSync(file).size / 2))
    else writeFileSync(file, body)
    const unread = linesFrom(t, "Could not read the owners' refusals")
    const opens = linesFrom(t, "Could not open the local reading cache")
    const options = { authorized: () => true, read: async () => undefined }
    for (let launch = 0; launch < 2; launch++) {
      const desktop = DesktopPeerReading.open({
        folder: path, account: () => undefined, connected: async () => assert.fail("no read"), authorized: () => true,
        roster() {}, released() {}, accessChanged() {},
      })
      assert.ok(desktop, "the desktop keeps its reading, so membership still gates what it reads")
      desktop.close()
    }
    assert.deepEqual(opens, [])
    const cache = open(t, path, options)
    cache.update(row)
    cache.update(other)
    if (name === "empty") {
      // An empty file is an empty store of holds: it named nothing.
      assert.deepEqual(unread, [])
      assert.ok(await capture(cache, row))
      assert.ok(await capture(cache, other))
      return
    }
    // It may have named any copy, so every copy is let go of, once, and the file with them.
    assert.deepEqual(unread.map(({ level }) => level), ["warn"])
    assert.equal(await capture(cache, row), null)
    assert.equal(await capture(cache, other), null)
    assert.ok(!existsSync(file))
  })

test("a held file with a row this build can't read is damaged: every copy is let go of, and the file", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  const db = new DatabaseSync(file)
  // A blob that isn't JSONB, which SQLite's JSON functions refuse.
  db.prepare("INSERT INTO held VALUES (?, x'ff', 'device', 'sharing')").run(readingId(listed()))
  db.close()
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null)
  assert.deepEqual(unread.map(({ level, why, count }) => ({ level, why, count })), [{ level: "warn", why: "damaged", count: 1 }])
  assert.ok(!existsSync(file))
})

test("a held file with nothing this build records is only read, never written", async t => {
  const { path, row } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  const db = new DatabaseSync(file)
  db.prepare("UPDATE held SET reason='later'").run()
  db.close()
  const opened: string[] = []
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.startsWith("DELETE FROM held")) opened.push(sql)
    return prepare.call(this, sql)
  })
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  cache.update(row)
  assert.equal(await capture(cache, row), null, "its copy is let go of")
  assert.deepEqual(opened, [], "and the hold stays for the build that knows it, untouched")
  cache.close()
  // Its copy let go of already, the next open has nothing to record, so it writes nothing to the store either.
  const wrote: string[] = []
  const exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql.includes("INTO refusals")) wrote.push(sql)
    return exec.call(this, sql)
  })
  open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  assert.deepEqual(wrote, [])
})

test("a refusal held beside the store under a reason a later build added hides its copy, and stays for that build", async t => {
  const { path, row, other } = oneCopy(t)
  holdRefusal(path, other, "sharing")
  const db = new DatabaseSync(join(path, "peer-refusals-held.db"))
  db.prepare("INSERT INTO held VALUES (?, 'account', 'device', 'later')").run(readingId(row))
  db.close()
  // Holding another refusal keeps both.
  holdRefusal(path, listed(), "placement")
  assert.equal(heldBeside(t, path).get(readingId(row)), "later")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  assert.equal(await capture(cache, row), null, "its copy isn't read")
  assert.equal(cache.refusal(row), undefined, "a reason this build doesn't know marks nothing")
  assert.deepEqual([...heldBeside(t, path).values()], ["later"], "it stays; the ones this build knows are recorded")
  const disk = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => disk.close())
  assert.equal(disk.prepare("SELECT retired FROM copies WHERE id=?").get(readingId(row))?.retired, 1, "its copy is let go of, as any refused one")
  // The owner grants it again: its head lifts the hold, as the build that knows the reason would.
  cache.confirmAccess(row)
  assert.deepEqual(heldBeside(t, path), new Map())
  cache.close()
  const store = new PeerReadingStore(path)
  store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now())
  store.close()
  const again = open(t, path, { authorized: () => true, read: async () => undefined })
  again.update(row)
  assert.ok(await capture(again, row), "a copy saved since is read")
})

test("an owner's head on a store neither of whose files can be written lifts nothing it needn't, and keeps it serving", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  assert.ok(holdRefusal(path, row, "sharing"))
  readOnlyStore(t, path)
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const changed: Array<PeerRefusal | null> = []
  const cache = open(t, path, { ...options, accessChanged: (_key, refusal) => changed.push(refusal) })
  cache.update(row)
  cache.update(other)
  // Every head an online owner sends confirms its access.
  cache.confirmAccess(other)
  assert.ok(await capture(cache, other), "the other copy is still served")
  assert.equal(cache.refusal(row), "sharing", "and the held one still refused")
  // The owner grants the held one again: its head lifts the hold, and beside the store too.
  cache.confirmAccess(row)
  assert.deepEqual(changed, [null])
  assert.equal(cache.refusal(row), undefined)
  assert.deepEqual(heldBeside(t, path), new Map())
  assert.deepEqual(disabled, [])
})

for (const errcode of [5, 10, 7]) test(`a held file SQLite can't read for now (${errcode}) is kept, and no copy is read until it can be`, async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  holdRefusal(path, row, "sharing")
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const held = new DatabaseSync(join(path, "peer-refusals-held.db"))
  cleanup(t).defer(() => held.close())
  if (errcode === 5) held.exec("BEGIN EXCLUSIVE")
  else {
    const prepare = DatabaseSync.prototype.prepare
    t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
      if (sql.includes("AS bad FROM rows"))
        throw Object.assign(new Error("refused"), { code: "ERR_SQLITE_ERROR", errcode })
      return prepare.call(this, sql)
    })
  }
  const started = performance.now()
  const cache = open(t, path, options)
  assert.ok(performance.now() - started < 1_000, "another host's lock holds the open back a moment at most")
  if (errcode === 5) held.exec("ROLLBACK")
  else t.mock.restoreAll()
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null, "it may have named any copy")
  assert.deepEqual(unread.map(({ level, why, code }) => ({ level, why, code })),
    [{ level: errcode === 5 ? "info" : "warn", why: errcode === 5 ? "busy" : "unusable", code: errcode }])
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]), "the file is kept")
  cache.close()
  const again = open(t, path, options)
  again.update(row)
  again.update(other)
  assert.equal(await capture(again, row), null, "the refused copy still isn't read")
  assert.ok(await capture(again, other), "the next launch that reads it serves the rest")
})

/** Saves `row`'s copy in the store in `path` again, as a launch that read it would. */
function saveAgain(path: string, row: PeerReadingRow) {
  const store = new PeerReadingStore(path)
  store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now())
  store.close()
}

/**
 * A held file no launch will read: it lets every copy go and goes, so the launch after reads what was saved since,
 * rather than every launch reading no copy.
 */
async function lettingGoOf(t: TestContext, path: string, row: PeerReadingRow, other: PeerReadingRow, why: string, code: number | null) {
  const options = { authorized: () => true, read: async () => undefined }
  const file = join(path, "peer-refusals-held.db")
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, options)
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null, "it may have named any copy")
  assert.deepEqual(unread.map(({ level, why, code }) => ({ level, why, code })), [{ level: "warn", why, code }])
  assert.ok(!existsSync(file), "and it goes")
  cache.close()
  saveAgain(path, other)
  const again = open(t, path, options)
  again.update(other)
  assert.ok(await capture(again, other), "the next launch reads what was saved since")
  assert.equal(unread.length, 1)
}

test("a held file this user's mode keeps it from reading is made readable, and read", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o000)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(cache.refusal(row), "sharing", "its refusal is recorded")
  assert.ok(await capture(cache, other), "and the other copy served")
  assert.deepEqual(heldBeside(t, path), new Map())
  assert.deepEqual(unread, [])
})

test("a held file another user's mode keeps this one from reading lets every copy go, and goes", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o000)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  try {
    readFileSync(file)
    t.skip("this user reads a file whatever its mode (root, or Windows)")
    return
  } catch {}
  // This user may not change another user's mode.
  const chmod = fs.chmodSync
  t.mock.method(fs, "chmodSync", (target: fs.PathLike, mode: fs.Mode) => {
    if (target === file) throw Object.assign(new Error("not the owner"), { code: "EPERM" })
    chmod(target, mode)
  })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  await lettingGoOf(t, path, row, other, "denied", 14)
})

test("a held file still refused once its mode was changed (an ACL, a Windows DACL) lets every copy go, and goes", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o000)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  try {
    readFileSync(file)
    t.skip("this user reads a file whatever its mode (root, or Windows)")
    return
  } catch {}
  // The change is allowed, and something its mode doesn't show still refuses the file: here, it doesn't take.
  const chmod = fs.chmodSync
  t.mock.method(fs, "chmodSync", (target: fs.PathLike, mode: fs.Mode) => { if (target !== file) chmod(target, mode) })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  await lettingGoOf(t, path, row, other, "denied", 14)
})

test("a held file of this user's whose mode kept SQLite from rolling back its journal (776) is made writable, and read", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o444)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  // A read-only file with a hot journal: SQLite can read it only once it can write it.
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes("AS bad FROM rows") && !(statSync(file).mode & 0o200))
      throw Object.assign(new Error("readonly rollback"), { code: "ERR_SQLITE_ERROR", errcode: 776 })
    return prepare.call(this, sql)
  })
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  cache.update(other)
  assert.equal(cache.refusal(row), "sharing", "its refusal is recorded")
  assert.ok(await capture(cache, other), "and the other copy served")
  assert.deepEqual(unread, [])
})

test("a held file that can't be opened for a reason that passes (too many open files) is kept, not taken as damage", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  const openFile = fs.openSync
  t.mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
    if (args[0] === file) throw Object.assign(new Error("too many open files"), { code: "EMFILE" })
    return openFile(...args)
  })
  syncBuiltinESMExports()
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes("AS bad FROM rows")) throw Object.assign(new Error("unable to open"), { code: "ERR_SQLITE_ERROR", errcode: 14 })
    return prepare.call(this, sql)
  })
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  syncBuiltinESMExports()
  cache.update(other)
  assert.equal(await capture(cache, other), null, "it may have named any copy")
  assert.deepEqual(unread.map(({ why, code }) => ({ why, code })), [{ why: "unusable", code: 14 }])
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]), "the file is kept")
})

for (const errcode of [5, 6, 15, 10]) test(`a held file of another user's, read-only to this one, that SQLite can't read for now (${errcode}) is kept, not taken as damage`, async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o444)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  // This user may not change another user's mode.
  const chmod = fs.chmodSync
  t.mock.method(fs, "chmodSync", (target: fs.PathLike, mode: fs.Mode) => {
    if (target === file) throw Object.assign(new Error("not the owner"), { code: "EPERM" })
    chmod(target, mode)
  })
  syncBuiltinESMExports()
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes("AS bad FROM rows")) throw Object.assign(new Error("refused"), { code: "ERR_SQLITE_ERROR", errcode })
    return prepare.call(this, sql)
  })
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, options)
  t.mock.restoreAll()
  syncBuiltinESMExports()
  cache.update(other)
  assert.equal(await capture(cache, other), null, "it may have named any copy")
  const busy = errcode !== 10
  assert.deepEqual(unread.map(({ level, why, code }) => ({ level, why, code })),
    [{ level: busy ? "info" : "warn", why: busy ? "busy" : "unusable", code: errcode }])
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]), "the file is kept")
  cache.close()
  const again = open(t, path, options)
  again.update(other)
  assert.equal(again.refusal(row), "sharing", "the next launch that reads it records its refusal")
  assert.ok(await capture(again, other), "and serves the rest")
})

test("a held file another host holds, whose mode this user can't change, is kept for a later launch, journal and all", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  // Another host (a sudo run's) is writing a hold to it, read-only to this user, which may not change its mode.
  const host = new DatabaseSync(file)
  cleanup(t).defer(() => { if (host.isOpen) host.close() })
  host.exec("BEGIN EXCLUSIVE")
  host.prepare("INSERT INTO held SELECT ?, account, device, 'placement' FROM held WHERE id = ?").run(readingId(other), readingId(row))
  chmodSync(file, 0o444)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  const chmod = fs.chmodSync
  t.mock.method(fs, "chmodSync", (target: fs.PathLike, mode: fs.Mode) => {
    if (target === file) throw Object.assign(new Error("not the owner"), { code: "EPERM" })
    chmod(target, mode)
  })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const unread = linesFrom(t, "Could not read the owners' refusals")
  const cache = open(t, path, options)
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, other), null, "it may have named any copy")
  assert.deepEqual(unread.map(({ level, why, code }) => ({ level, why, code })), [{ level: "info", why: "busy", code: 5 }])
  assert.ok(existsSync(file), "the file is kept")
  host.exec("COMMIT")
  host.close()
  cache.close()
  const again = open(t, path, options)
  assert.deepEqual([again.refusal(row), again.refusal(other)], ["sharing", "placement"], "the next launch records both")
})

test("a directory where the held file goes lets every copy go, and goes", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  mkdirSync(file)
  writeFileSync(join(file, "inside"), "")
  await lettingGoOf(t, path, row, other, "directory", 14)
})

test("a held table with none of this build's columns is never read as empty: every copy goes, and so does the file", async t => {
  const { path, row, other } = oneCopy(t)
  const held = new DatabaseSync(join(path, "peer-refusals-held.db"))
  held.exec("CREATE TABLE held (refusal TEXT)")
  held.prepare("INSERT INTO held VALUES (?)").run(readingId(row))
  held.close()
  await lettingGoOf(t, path, row, other, "schema", null)
})

test("a held file without this build's columns (a later build's) lets every copy go, and goes", async t => {
  const { path, row, other } = oneCopy(t)
  const held = new DatabaseSync(join(path, "peer-refusals-held.db"))
  held.exec("CREATE TABLE held (id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, refusal TEXT NOT NULL) WITHOUT ROWID")
  held.prepare("INSERT INTO held VALUES (?, 'a', 'd', 'sharing')").run(readingId(row))
  held.close()
  await lettingGoOf(t, path, row, other, "schema", null)
})

test("a damaged held file that can't be removed yet still lets every copy go, and keeps the desktop's reading", async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  writeFileSync(file, "[{\"id\":")
  const removing = linesFrom(t, "Could not remove the damaged refusals")
  // Windows refuses to remove a file another program has open.
  const rm = fs.rmSync
  t.mock.method(fs, "rmSync", (target: string, options?: fs.RmOptions) => {
    if (target === file) throw Object.assign(new Error("busy"), { code: "EBUSY" })
    rm(target, options)
  })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const desktop = DesktopPeerReading.open({
    folder: path, account: () => undefined, connected: async () => assert.fail("no read"), authorized: () => true,
    roster() {}, released() {}, accessChanged() {},
  })
  assert.ok(desktop, "the desktop keeps its reading, so membership still gates what it reads")
  desktop.close()
  t.mock.restoreAll()
  syncBuiltinESMExports()
  assert.deepEqual(removing.map(({ level, code }) => ({ level, code })), [{ level: "warn", code: "EBUSY" }])
  assert.ok(existsSync(file))
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null)
  assert.ok(!existsSync(file), "the next open removes it")
})

test("a fault letting go of every copy reads none this launch and keeps the desktop's reading", async t => {
  const { path, row } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  writeFileSync(file, "[{\"id\":")
  const exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql === "UPDATE copies SET retired=1 WHERE retired=0") throw new TypeError("a fault in this code")
    return exec.call(this, sql)
  })
  const letGo = linesFrom(t, "The local reading cache reads no saved copy")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  cache.update(row)
  assert.equal(await capture(cache, row), null)
  assert.deepEqual(letGo.map(({ level, why }) => ({ level, why })), [{ level: "warn", why: "fault" }])
  assert.ok(existsSync(file), "kept for the next open")
})

test("a held file this desktop can't write, in a folder it can, still keeps new refusals and lets go of recorded ones", async t => {
  const { path, row, other } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o444)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  assert.ok(holdRefusal(path, other, "placement"), "a new refusal is kept")
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"], [readingId(other), "placement"]]))
  chmodSync(file, 0o444)
  const left = linesFrom(t, "Left recorded refusals")
  const cache = open(t, path, options)
  cache.update(row)
  cache.update(other)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null)
  assert.deepEqual([cache.refusal(row), cache.refusal(other)], ["sharing", "placement"])
  assert.deepEqual(heldBeside(t, path), new Map(), "recorded, they're taken from it, so no later open applies them again")
  assert.deepEqual(left, [])
})

/**
 * Holds `row` beside the store in `path`, makes the held file read-only, holds `other` too, and opens the store: both
 * are kept, recorded and taken from the file, with nothing left for the next open.
 */
async function readOnlyHeld(t: TestContext, path: string, row: PeerReadingRow, other: PeerReadingRow) {
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, row, "sharing")
  chmodSync(file, 0o444)
  cleanup(t).defer(() => { if (existsSync(file)) chmodSync(file, 0o644) })
  assert.ok(holdRefusal(path, other, "placement"), "a new refusal is kept")
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"], [readingId(other), "placement"]]))
  chmodSync(file, 0o444)
  const left = linesFrom(t, "Left recorded refusals")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  assert.deepEqual([cache.refusal(row), cache.refusal(other)], ["sharing", "placement"])
  assert.deepEqual(heldBeside(t, path), new Map(), "recorded, they're taken from it")
  assert.deepEqual(left, [])
}

test("a read-only held file over which a rename is refused (as Windows refuses one) still keeps and lets go of refusals", async t => {
  const { path, row, other } = oneCopy(t)
  // Windows refuses to replace a file whose read-only attribute is set.
  const rename = fs.renameSync
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    try { if (existsSync(to)) fs.accessSync(to, fs.constants.W_OK) }
    catch { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }) }
    rename(from, to)
  })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  await readOnlyHeld(t, path, row, other)
})

test("a read-only held file whose mode this user can't change (another user's) is written again beside itself", { skip: process.platform === "win32" && "Windows refuses a rename over a read-only file" }, async t => {
  const { path, row, other } = oneCopy(t)
  const file = join(path, "peer-refusals-held.db")
  const chmod = fs.chmodSync
  t.mock.method(fs, "chmodSync", (target: fs.PathLike, mode: fs.Mode) => {
    if (target === file && mode === 0o600) throw Object.assign(new Error("not the owner"), { code: "EPERM" })
    chmod(target, mode)
  })
  syncBuiltinESMExports()
  cleanup(t).defer(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  await readOnlyHeld(t, path, row, other)
})

test("a hold another host makes again while this open records the first stays for the next", async t => {
  const { path, row } = oneCopy(t)
  holdRefusal(path, row, "sharing")
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.startsWith("DELETE FROM held WHERE")) holdRefusal(path, row, "placement")
    return prepare.call(this, sql)
  })
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  t.mock.restoreAll()
  assert.equal(cache.refusal(row), "sharing")
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "placement"]]))
  cache.close()
  const again = open(t, path, { authorized: () => true, read: async () => undefined })
  assert.equal(again.refusal(row), "placement")
})

test("a refusal recorded over one held beside the store takes the older from it", async t => {
  const { path, row } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  holdRefusal(path, row, "sharing")
  // The store can't record it at this open, so it's still held when the owner refuses the copy again.
  const release = holdBoth(t, path)
  const cache = open(t, path, options)
  release()
  cache.update(row)
  cache.refused(row, "placement")
  assert.equal(cache.refusal(row), "placement")
  assert.deepEqual(heldBeside(t, path), new Map())
  cache.close()
  const again = open(t, path, options)
  assert.equal(again.refusal(row), "placement", "the next open doesn't record the older one over it")
})

test("a refusal recorded from beside the store is forgotten with its copy, as any other", t => {
  const { path, row } = oneCopy(t)
  holdRefusal(path, row, "sharing")
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  assert.equal(store.refusal(row), "sharing")
  // The owner's listing no longer has it.
  store.retain([])
  assert.equal(store.refusal(row), undefined)
})

test("refusals beside the store stop at 1 MiB, and one past it is refused, never kept unbounded", t => {
  const path = folder(t)
  const file = join(path, "peer-refusals-held.db")
  holdRefusal(path, listed(), "sharing")
  const db = new DatabaseSync(file)
  // Fill it, in order so each page is full, to a page or two short of its bound.
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3900)
    INSERT INTO held SELECT printf('%064d', i), hex(zeroblob(32)), hex(zeroblob(32)), 'sharing' FROM n`)
  db.close()
  let kept = 0
  assert.throws(() => { for (; kept < 2_000; kept++) holdRefusal(path, listed(), "placement") }, { errcode: 13 })
  assert.ok(statSync(file).size <= 1024 * 1024, `${statSync(file).size} bytes`)
  assert.ok(kept < 2_000)
})

test("an output opened while another connection holds the store is still served", async t => {
  const advance = clock(t)
  const reader = new LiveHistoryReader()
  const row = listed()
  const path = "/tmp/report.md"
  const content = "# Report"
  const sha256 = createHash("sha256").update(content).digest("hex")
  const root = folder(t)
  const cache = open(t, root, {
    authorized: () => true, enrollment: () => "reader",
    read: async (_row, input) => {
      const view = snapshot(row)
      view.blocks.push({ type: "tool", status: "completed", id: "write", at: Date.now(), effects: [{ kind: "write", path, content }] })
      return reader.read(row.conversation, input, async () => view, undefined, async () => [{ kind: "write", path, size: content.length, sha256 }])
    },
  })
  cache.update(row)
  await advance(500)
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const release = holdBoth(t, root)
  // Opening it keeps it past the passive ones' turnover, which waits for the file.
  assert.equal(cache.output(row, "reader", path, () => undefined)?.contents, content)
  release()
  assert.deepEqual(disabled, [])
})

test("refusal marks the store can't read for its own state close the cache rather than leave them off", t => {
  const { path, row } = oneCopy(t)
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes("FROM json_each(?) AS keys")) throw Object.assign(new Error("malformed"), { code: "ERR_SQLITE_ERROR", errcode: 11 })
    return prepare.call(this, sql)
  })
  assert.deepEqual(cache.refusals([readingId(row)]), new Map())
  t.mock.restoreAll()
  assert.deepEqual(disabled.map(({ stage, why }) => ({ stage, why })), [{ stage: "refusals", why: "damaged" }])
})

test("holding a refusal already held tells nothing new", t => {
  const path = folder(t)
  const row = listed()
  assert.equal(holdRefusal(path, row, "sharing"), true)
  assert.equal(holdRefusal(path, row, "sharing"), false)
  assert.equal(holdRefusal(path, row, "placement"), true)
})

test("a closed cache holds no refusal of a conversation this desktop may not read", t => {
  const { path, row } = oneCopy(t)
  const cache = open(t, path, { authorized: () => false, read: async () => undefined })
  cache.close()
  cache.refused(row, "sharing")
  assert.deepEqual(heldBeside(t, path), new Map())
})

for (const stage of ["revoke", "remove", "confirm", "retire"] as const) test(`a store that refuses even the withdrawals file as it's asked to ${stage} closes the cache, never throwing`, async t => {
  const { path, row } = oneCopy(t)
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  // A confirmation with no refusal to lift writes nothing.
  if (stage === "confirm") cache.refused(row, "sharing")
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const release = holdBoth(t, path)
  if (stage === "revoke") cache.revoke(row.device)
  else if (stage === "remove") cache.remove(row)
  else if (stage === "confirm") cache.confirmAccess(row)
  // A change of scope retires what the copy held.
  else cache.update({ ...row, rosterOnly: true })
  release()
  assert.deepEqual(disabled.map(({ stage, why }) => ({ stage, why })), [{ stage, why: "busy" }])
  assert.equal(await capture(cache, row), null)
})

test("a store this desktop can't write to keeps serving its copies while its maintenance waits for the file", async t => {
  const advance = clock(t)
  const { path, row } = oneCopy(t)
  const file = join(path, "peer-reading.db")
  for (const each of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(each)) chmodSync(each, 0o444)
  cleanup(t).defer(() => { for (const each of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(each)) chmodSync(each, 0o644) })
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  // Its first maintenance, due at once, can't write; nor can confirming an owner's head, which goes beside it instead.
  await advance()
  cache.confirmAccess(row)
  await advance(60_000)
  assert.ok(await capture(cache, row), "its copy still opens")
  assert.deepEqual(disabled, [])
})

test("a busy withdrawals file leaves the listing's refusal marks off for a moment, not the cache closed", async t => {
  const { path, row } = oneCopy(t)
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  const disabled = linesFrom(t, "Disabled the local reading cache")
  const holder = new DatabaseSync(join(path, "peer-withdrawals.db"))
  cleanup(t).defer(() => holder.close())
  holder.exec("BEGIN EXCLUSIVE")
  assert.deepEqual(cache.refusals([readingId(row)]), new Map())
  holder.exec("ROLLBACK")
  assert.deepEqual(disabled, [])
  assert.ok(await capture(cache, row), "its copy still opens")
})

test("a statement's own error in a withdrawal is thrown, never deferred as the store's refusal", t => {
  const { path, row } = oneCopy(t)
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  const faulty = new DatabaseSync(":memory:")
  cleanup(t).defer(() => faulty.close())
  faulty.exec("CREATE TABLE fault (value NOT NULL)")
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    return sql === "UPDATE copies SET retired=1 WHERE id=?" ? faulty.prepare("INSERT INTO fault VALUES (NULLIF(?1, ?1))") : prepare.call(this, sql)
  })
  assert.throws(() => store.retire(readingId(row)), { code: "ERR_SQLITE_ERROR", errcode: 1299 })
  t.mock.restoreAll()
  const withdrawals = new DatabaseSync(join(path, "peer-withdrawals.db"), { readOnly: true })
  cleanup(t).defer(() => withdrawals.close())
  assert.equal(withdrawals.prepare("SELECT count(*) AS n FROM pending").get()?.n, 0)
})

test("only the file's own state is the store's refusal, each with what it waits for", () => {
  const refusal = (errcode: number) => StoreRefusal.safeParse({ code: "ERR_SQLITE_ERROR", errcode }).data
  // A statement's error, a constraint, a mismatch: faults in this code.
  for (const errcode of [1, 19, 1299, 20]) assert.equal(refusal(errcode), undefined, `code ${errcode}`)
  assert.deepEqual(refusal(517), { why: "busy", outcome: "held", code: 517 })
  assert.deepEqual(refusal(1032), { why: "read-only", outcome: "held", code: 1032 })
  assert.deepEqual(refusal(13), { why: "full", outcome: "failed", code: 13 })
  assert.deepEqual(refusal(11), { why: "damaged", outcome: "failed", code: 11 })
  assert.deepEqual(refusal(26), { why: "damaged", outcome: "failed", code: 26 })
  assert.deepEqual(refusal(266), { why: "unusable", outcome: "failed", code: 266 })
  assert.deepEqual(refusal(15), { why: "busy", outcome: "held", code: 15 })
  assert.deepEqual(refusal(3), { why: "read-only", outcome: "held", code: 3 })
  assert.deepEqual(refusal(7), { why: "unusable", outcome: "failed", code: 7 })
})

for (const errcode of [15, 7]) test(`a refusal the store's file refuses with SQLite ${errcode} still hides its copy`, async t => {
  const { path, row } = oneCopy(t)
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.update(row)
  assert.ok(await capture(cache, row))
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql === "UPDATE copies SET retired=1 WHERE id=?") throw Object.assign(new Error("refused"), { code: "ERR_SQLITE_ERROR", errcode })
    return prepare.call(this, sql)
  })
  cache.refused(row, "sharing")
  t.mock.restoreAll()
  assert.equal(await capture(cache, row), null)
  assert.equal(cache.refusal(row), "sharing")
})

test("a fault in a refusal's withdrawal keeps the refusal, closes the cache and is logged where it happens", async t => {
  const { path, row } = oneCopy(t)
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, options)
  cache.update(row)
  assert.ok(await capture(cache, row))
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql === "UPDATE copies SET retired=1 WHERE id=?") throw Object.assign(new Error("aborted"), { code: "ERR_SQLITE_ERROR", errcode: 4 })
    return prepare.call(this, sql)
  })
  const disabled = linesFrom(t, "Disabled the local reading cache")
  // The owner's refusal comes as a read's answer: what went wrong in the store is never that read's to throw.
  cache.refused(row, "sharing")
  t.mock.restoreAll()
  assert.deepEqual(disabled.map(({ level, stage, why, code }) => ({ level, stage, why, code })), [{ level: "warn", stage: "refuse", why: "fault", code: 4 }])
  assert.equal(await capture(cache, row), null, "the copy isn't read")
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]))
  const again = open(t, path, options)
  again.update(row)
  assert.equal(await capture(again, row), null)
  assert.equal(again.refusal(row), "sharing")
})

test("a desktop whose reading store can't open keeps its own membership, with the cache closed", t => {
  const { path } = olderCopies(t)
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  db.exec("DROP INDEX unlisted; ALTER TABLE copies DROP COLUMN listed; PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  const holder = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => holder.close())
  holder.exec("BEGIN IMMEDIATE")
  const opens = linesFrom(t, "Could not open the local reading cache")
  const desktop = DesktopPeerReading.open({
    folder: path, account: () => undefined, connected: async () => assert.fail("no read"), authorized: () => true,
    roster() {}, released() {}, accessChanged() {},
  })
  cleanup(t).defer(() => desktop?.close())
  holder.exec("ROLLBACK")
  assert.ok(desktop, "the desktop keeps its reading, so membership still gates what it reads")
  assert.equal(desktop.known, false)
  assert.deepEqual(opens.map(({ stage, outcome, why }) => ({ stage, outcome, why })), [{ stage: "open", outcome: "held", why: "busy" }])
})

test("a window whose store couldn't open keeps a refusal beside it, never in memory", t => {
  const { path, row } = olderCopies(t)
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  db.exec("DROP INDEX unlisted; ALTER TABLE copies DROP COLUMN listed; PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  const holder = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => holder.close())
  holder.exec("BEGIN IMMEDIATE")
  const cache = open(t, path, { authorized: () => true, read: async () => undefined })
  cache.refused(row, "sharing")
  holder.exec("ROLLBACK")
  assert.deepEqual(heldBeside(t, path), new Map([[readingId(row), "sharing"]]))
})

for (const lock of ["old reader", "writer"]) test(`a blocked retirement survives a restart with a pinned ${lock}`, async t => {
  const advance = clock(t)
  const path = folder(t)
  const row = { ...listed(), online: false }
  const other = { ...listed(), online: false }
  const owner = new LiveHistoryReader()
  const store = new PeerReadingStore(path)
  for (const key of [row, other]) store.save(readingId(key), key, peerSnapshot(key, owner.capture(snapshot(key)))!, Date.now())
  store.close()
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => db.close())
  if (lock === "old reader") db.exec("PRAGMA journal_mode=DELETE; PRAGMA query_only=ON; BEGIN; SELECT * FROM copies")
  const options = { authorized: () => true, read: async () => undefined }
  const cache = open(t, path, options)
  cache.update(row)
  cache.update(other)
  const held = await capture(cache, row)
  assert.ok(held)
  if (lock === "writer") db.exec("BEGIN IMMEDIATE")
  cache.remove(row)
  cache.update(row)
  assert.equal(await held.source.page(undefined, 1), null)
  assert.equal(await capture(cache, row), null)
  assert.ok(await capture(cache, other))
  cache.close()
  const attempts = t.mock.method(PeerReadingStore.prototype, "recover")
  const restarted = open(t, path, options)
  restarted.update(row)
  restarted.update(other)
  await advance()
  if (lock === "writer") {
    for (let i = 0; i < 8; i++) await advance(10_000)
    assert.equal(attempts.mock.callCount(), 6)
  }
  assert.equal(await capture(restarted, row), null)
  assert.ok(await capture(restarted, other))
  assert.equal(db.prepare("SELECT retired FROM copies WHERE id=?").get(readingId(row))?.retired, 0)
  db.exec("COMMIT")
  if (lock === "writer") restarted.reconnect()
  await advance(1000)
  assert.equal(await capture(restarted, row), null)
  assert.ok(await capture(restarted, other))
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies WHERE retired=0").get()?.n, 1)
  restarted.update({ ...row, online: true })
  restarted.observe(row, owner.capture({ ...snapshot(row, 2), revision: 2 }), restarted.beginRead())
  await advance()
  assert.equal((await capture(restarted, row))?.snapshot.base?.entries.length, 2)
})

test("a competing writer cannot lose a scope withdrawal, denial or reconciliation batch", t => {
  const path = folder(t)
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  const owner = new LiveHistoryReader()
  const kept = listed()
  const denied = listed()
  const narrowed = listed()
  const gone = { ...listed(), device: "gone" }
  const account = { ...listed(), account: "previous" }
  const missing = Array.from({ length: 70 }, listed)
  for (const key of [kept, denied, narrowed, gone, account, ...missing])
    store.save(readingId(key), key, peerSnapshot(key, owner.capture(snapshot(key)))!, Date.now())
  const disk = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => disk.close())
  disk.exec("BEGIN IMMEDIATE")
  store.retire(readingId(narrowed))
  store.refuse(denied, "sharing")
  store.retire(readingId(denied))
  store.revoke(gone.device)
  store.account(kept.account)
  store.retain([kept, denied, narrowed, gone, account].map(readingId))
  for (const key of [denied, narrowed, gone, account, ...missing]) assert.equal(store.head(readingId(key)), undefined)
  assert.equal(store.refusal(denied), "sharing")
  assert.ok(store.head(readingId(kept)))
  disk.exec("COMMIT")
  assert.equal(store.recover(), true)
  assert.equal(disk.prepare("SELECT count(*) AS n FROM copies WHERE retired=1").get()?.n, 64)
  assert.equal(store.recover(), false)
  assert.equal(store.refusal(denied), "sharing")
  assert.equal(disk.prepare("SELECT count(*) AS n FROM copies WHERE retired=0").get()?.n, 1)
  assert.ok(store.head(readingId(kept)))
})

test("a pinned log stops cache writes at the high water mark and still fences withdrawals", t => {
  const path = folder(t)
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  const db = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => db.close())
  const row = listed()
  const owner = new LiveHistoryReader()
  const page = peerSnapshot(row, owner.capture(snapshot(row)))!
  page.entries = [{ type: "text", text: "x".repeat(400_000) }]
  const id = readingId(row)
  store.save(id, row, page, Date.now())
  db.exec("BEGIN; SELECT * FROM copies")
  const bytes = () => statSync(join(path, "peer-reading.db-wal")).size
  let writes = 0
  while (bytes() < 16 * 1024 * 1024 && writes < 60) {
    const key = listed()
    store.save(readingId(key), key, page, Date.now())
    writes++
  }
  const pinned = bytes()
  assert.ok(pinned >= 16 * 1024 * 1024 && pinned < 17 * 1024 * 1024)
  store.remove(id)
  assert.equal(store.head(id), undefined)
  assert.throws(() => store.recover(), error => ReadingBusy.safeParse(error).success)
  assert.equal(bytes(), pinned)
  db.exec("COMMIT")
  assert.equal(store.recover(), false)
  assert.ok(bytes() < pinned)
  assert.equal(store.head(id), undefined)
  t.diagnostic(JSON.stringify({ writes, pinned, recovered: bytes() }))
})

test("an expired multipart head reopens once through the normal scheduler", async t => {
  const advance = clock(t)
  const row = listed()
  const owner = new LiveHistoryReader()
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(600_000) }]
  const records = new HistoryRecords()
  let heads = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (_, input) => {
      if (input.kind === "snapshot") heads++
      if (input.kind === "part") records.released(row.conversation)
      return (await records.read(row.conversation, input, true, async () => owner.capture(source))).frame
    },
  })
  cache.update(row)
  await advance()
  assert.equal(heads, 1)
  await advance(10_000)
  assert.equal(heads, 2)
  await advance(60_000)
  assert.equal(heads, 2)
  assert.equal(await capture(cache, row), null)
})

test("passive heads follow current activity across unordered listings and late updates", async t => {
  const advance = clock(t)
  const hour = 3600_000
  const ago = (hours: number) => ({ ...listed(), activity: Date.now() - hours * hour })
  const oldest = ago(144)
  const recent = ago(1)
  const working: PeerReadingRow = { ...ago(3), busy: true }
  const middle = ago(48)
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async key => {
      calls.push(key.conversation)
      return undefined
    },
  })
  for (const row of [oldest, ago(180), middle, recent, working]) cache.update(row)
  await advance()
  assert.deepEqual(calls, [working.conversation])
  await advance(250)
  assert.equal(calls[1], recent.conversation)
  cache.update({ ...oldest, activity: Date.now(), revision: "two" })
  await advance(250)
  await advance(250)
  await advance(250)
  assert.deepEqual(calls, [working, recent, oldest, middle].map(row => row.conversation))
})

test("12 unopened device conversations including a Fin page back through CopyHistory after offline restart", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const rows = Array.from({ length: 12 }, listed)
  const parent = rows[0]!
  const child = rows[11]!
  child.parent = { thread: parent.thread, conversation: parent.conversation, session: parent.session }
  const reader = new LiveHistoryReader()
  const calls: string[] = []
  const cache = open(t, path, {
    authorized: () => true,
    read: async (key, input) => {
      calls.push(input.kind)
      return reader.read(key.conversation, input, async () => snapshot(rows.find(row => row.conversation === key.conversation)!, 161))
    },
  })
  for (const row of rows) cache.update(row)
  for (let i = 0; i < 40; i++) await advance(500)
  assert.deepEqual(calls, [...Array(12).fill("snapshot"), ...Array(24).fill("earlier")])
  cache.close()
  const offline = open(t, path, { authorized: () => true, read: async () => {
    calls.push("unexpected")
    return undefined
  } })
  for (const row of rows) {
    offline.update({ ...row, online: false })
    const history = new CopyHistory()
    const id = row.conversation
    const call = { conversationId: id, where: "Computer", capture: () => capture(offline, row), retold() {} }
    const newest = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, input => history.read(id, input, call))
    assert.equal(newest.base?.entries.at(-1)?.id, "160")
    assert.ok(newest.copy)
    let cursor = newest.history!.before
    const entries = newest.base!.entries
    while (cursor) {
      const page = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", before: cursor, token: newest.history!.token }, input => history.read(id, input, call))
      entries.unshift(...page.base!.entries)
      cursor = page.history.before
    }
    assert.deepEqual(entries.map(entry => entry.id), Array.from({ length: 161 }, (_, i) => String(i)))
    offline.release(row)
    offline.update(row)
  }
  await advance()
  offline.reconnect()
  offline.reconnect(parent.device)
  await advance(30_000)
  assert.equal(calls.length, 36, "no unchanged copies requested again after restart or reconnect")
})

test("a burst coalesces, a slow owner cannot stall another, and disconnect waits for a new link", async (t) => {
  const advance = clock(t)
  const first = listed()
  const second = { ...listed(), device: "second" }
  const third = { ...listed(), device: "second" }
  const slow = Promise.withResolvers<void>()
  const reader = new LiveHistoryReader()
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      calls.push(key.conversation)
      if (key.device === first.device) await slow.promise
      if (calls.length === 2) throw new OwnerUnavailableError(false)
      return reader.read(key.conversation, input, async () => snapshot({ ...second, ...key }))
    },
  })
  for (const row of [first, second, third]) cache.update(row)
  for (let revision = 0; revision < 1000; revision++) cache.update({ ...first, revision: String(revision) })
  await advance()
  await advance(500)
  await advance(60_000)
  assert.deepEqual(calls, [first.conversation, second.conversation])
  cache.reconnect(second.device)
  await advance()
  await advance(500)
  assert.ok(await capture(cache, second))
  assert.ok(await capture(cache, third))
  slow.resolve()
  await advance()
  assert.ok(await capture(cache, first))
  assert.equal(calls.length, 4)
})

test("the rolling cutoff ignores reads, protects the active view, then prunes only the derived body", async (t) => {
  const advance = clock(t)
  const week = 7 * 24 * 60 * 60 * 1000
  const row = { ...listed(), activity: Date.now() - week + 2000 }
  const path = folder(t)
  const cache = open(t, path, { authorized: () => true, read: async () => assert.fail("foreground page already supplied") })
  cache.update(row)
  cache.observe(row, new LiveHistoryReader().capture(snapshot(row)))
  await advance()
  await advance(1998)
  const held = await capture(cache, row)
  assert.ok(held)
  await advance(1)
  assert.ok(await held.source.page(undefined, 80))
  await advance(1)
  assert.ok(await held.source.page(undefined, 80))
  cache.release(row)
  assert.equal(await capture(cache, row), null)
  await advance()
  cache.close()
  const disk = new PeerReadingStore(path)
  assert.equal(disk.head(readingId(row)), undefined)
  disk.close()
})

test("owner proof is fenced across observe, removal, device revocation, sign-out and an in-flight read", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const slow = Promise.withResolvers<void>()
  const reader = new LiveHistoryReader()
  let allowed = true
  let rosters = 0
  const source = { ...snapshot(row), nativeAgents: { limited: false, agents: [] } }
  const cache = open(t, path, {
    authorized: () => allowed,
    roster: () => { rosters++ },
    read: async (_, input) => {
      await slow.promise
      return reader.read(row.conversation, input, async () => source)
    },
  })
  cache.update(row)
  await advance()
  const latest = { ...row, revision: "later" }
  cache.update(latest)
  cache.observe(row, reader.capture(source))
  slow.resolve()
  await advance()
  assert.equal(rosters, 0)
  assert.equal(await capture(cache, latest), null)
  for (const withdraw of [() => cache.remove(latest), () => cache.revoke(row.device), () => cache.account("another"), () => cache.account(undefined)]) {
    cache.update(latest)
    cache.observe(latest, reader.capture(source))
    await advance()
    const held = await capture(cache, latest)
    assert.ok(held)
    allowed = false
    assert.equal(await held.source.page(undefined, 1), null)
    allowed = true
    withdraw()
    assert.equal(await held.source.page(undefined, 1), null)
    cache.account(row.account)
    cache.update(latest)
    assert.equal(await capture(cache, latest), null)
  }
  assert.equal(rosters, 4)
})

test("a restart resumes older pages at the last contiguous boundary with a fresh owner token", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const calls: number[] = []
  const tokens = new Set<string>()
  const start = () => {
    const owner = new LiveHistoryReader()
    return open(t, path, {
      authorized: () => true,
      read: async (_, input) => {
        if (input.kind === "earlier") {
          tokens.add(input.token)
          calls.push(input.before.blocks)
        }
        return owner.read(row.conversation, input, async () => snapshot(row, 250))
      },
    })
  }
  const first = start()
  first.update(row)
  await advance()
  await advance(500)
  const saved = await capture(first, row)
  assert.equal(saved?.snapshot.base?.total, 160)
  const at = row.activity + 1
  assert.deepEqual(saved?.snapshot.copy, { at, partial: true })
  first.close()
  const second = start()
  second.update(row)
  assert.deepEqual((await capture(second, row))?.snapshot.copy, { at, partial: true })
  await advance()
  await advance(500)
  await advance(500)
  assert.deepEqual(calls, [170, 90, 10])
  assert.equal(tokens.size, 2)
  const complete = await capture(second, row)
  assert.equal(complete?.snapshot.base?.total, 250)
  assert.deepEqual(complete?.snapshot.copy, { at }, "earlier pages never make the newest page look fresher")
})

test("a full owner roster schedules over a hundred unopened Fins in bounded turns without individual lookups", async (t) => {
  const advance = clock(t)
  const parent = listed()
  const source = snapshot(parent)
  const children = Array.from({ length: 137 }, listed)
  const agents = finAgents(children)
  source.nativeAgents = { limited: false, agents }
  const reader = new LiveHistoryReader()
  const rows = new Map<string, PeerReadingRow>([[parent.conversation, parent]])
  const requests: string[] = []
  const cache = open(t, folder(t), {
    authorized: key => rows.has(key.conversation),
    roster: (key, locations) => {
      for (const { agent } of locations) {
        const { thread, session, conversation } = agent.child!
        const child = { ...parent, thread, session: session!, conversation: conversation!, parent: key }
        rows.set(child.conversation, child)
        cache.update(child)
      }
    },
    read: async (key, input) => {
      requests.push(input.kind)
      return reader.read(key.conversation, input, async () => key.conversation === parent.conversation ? source : snapshot(rows.get(key.conversation)!))
    },
  })
  cache.update(parent)
  await advance()
  assert.equal(rows.size, 138)
  assert.equal(requests.length, 1)
  for (let i = 0; i < 140; i++) await advance(300)
  assert.deepEqual(requests, Array(138).fill("snapshot"))
  for (const row of rows.values()) {
    assert.ok(await capture(cache, row))
    cache.release(row)
  }
})

for (const pages of [1, 2, 4]) test(`all 58 overflow Fins finish during parent revisions with ${pages} ${pages === 1 ? "page" : "pages"} each`, async t => {
  const advance = clock(t)
  const path = folder(t)
  const owner = new LiveHistoryReader()
  const root = listed()
  const at = new Date().toISOString()
  const children = Array.from({ length: 158 }, listed)
  const agents = finAgents(children).map(agent => ({ ...agent, startedAt: Date.now(), observedAt: Date.now() }))
  const roster = peerSnapshot(root, owner.capture({ ...snapshot(root), nativeAgents: { limited: false, agents } }))!.roster!
  const compact = children.slice(0, 100).map(child => ({
    thread: child.thread, name: "Fin", startedAt: at, harness: child.harness, state: { kind: "idle" as const },
  }))
  let row: ListedSession = {
    thread: root.thread, session: root.session, conversation: root.conversation, harness: root.harness,
    createdAt: at, activityAt: at, listedAt: at, generation: 1, displayRevision: 1, state: "idle",
    runsOn: { kind: "device", deviceId: root.device }, fins: compact,
  }
  const overflow = new Set(children.slice(100).map(child => child.thread))
  const calls = { heads: 0, earlier: 0, bytes: 0 }
  const distinct = new Set<string>()
  const cache = open(t, path, {
    authorized: () => true,
    read: async (key, input) => {
      assert.ok(index.get(root.account, row, key.thread))
      if (input.kind === "snapshot") calls.heads++
      if (input.kind === "earlier") calls.earlier++
      const frame = await owner.read(key.conversation, input, async () =>
        snapshot({ ...root, ...key }, overflow.has(key.thread) ? PAGE_ITEMS * (pages - 1) + 1 : 1))
      calls.bytes += Buffer.byteLength(frame.data)
      distinct.add(key.thread)
      return frame
    },
  })
  const make = () => new PeerFinIndex(() => {}, () => {}, cache)
  let index = make()
  index.record(root.account, row, roster, true)
  for (let i = 0; i < 170 && calls.heads < 158; i++) await advance(500)
  assert.equal(calls.heads, 158)
  const first = children[100]!
  const key = index.get(root.account, row, first.thread)!
  const store = new PeerReadingStore(path)
  cleanup(t).defer(() => store.close())
  const original = store.head(readingId(key))!
  const start = { ...calls }
  distinct.clear()
  for (let revision = 2; revision <= 6; revision++) {
    row = { ...row, listedAt: new Date().toISOString(), displayRevision: revision }
    index.reconcile(root.account, () => row, () => true)
    assert.equal(index.get(root.account, row, first.thread), undefined)
    assert.equal(await capture(cache, { ...first, ...key }), null)
    index.record(root.account, row, roster, true)
    for (let i = 0; i < 20; i++) await advance(500)
  }
  if (pages > 2) {
    // Ten seconds between relists allows only twenty reads. Long copies must rotate
    // even when the owner always returns exactly the same order.
    assert.equal(distinct.size, 58)
    for (let i = 0; i < 80; i++) await advance(500)
  }
  const complete = children.filter(child => {
    const current = index.get(root.account, row, child.thread)
    return current && store.head(readingId(current))?.complete
  }).length
  t.diagnostic(JSON.stringify({ complete, extraHeads: calls.heads - start.heads, extraOlder: calls.earlier - start.earlier,
    extraBytes: calls.bytes - start.bytes, distinct: distinct.size }))
  assert.equal(complete, 158)
  assert.equal(calls.heads, start.heads)
  assert.equal(calls.earlier, (pages - 1) * 58)
  assert.equal(store.head(readingId(key))?.stamp, original.stamp)
  // A revision can change without a change to the listing clock. Neither restart nor
  // rolling back to the old listing can make the previous proof current again.
  const old = row
  row = { ...row, displayRevision: 7 }
  index.reconcile(root.account, () => row, () => false)
  const kept = SavedFinRoutes.parse(index.stored())
  index = make()
  index.restore(kept)
  assert.equal(index.get(root.account, old, first.thread), undefined)
  assert.equal(index.get(root.account, row, first.thread), undefined)
  index.record(root.account, row, roster, true)
  assert.equal(store.head(readingId(key))?.stamp, original.stamp)
  assert.ok(index.get(root.account, row, first.thread))
})

// One Thread listed a hundred Fins and had 86 more. Each minute it worked, its listing
// carried a new activity time, and every one of the 86 finished copies was read again.
test("a working parent's listings never send its finished overflow Fins again", async t => {
  const advance = clock(t)
  const path = folder(t)
  const owner = new LiveHistoryReader()
  const root = listed()
  const at = new Date().toISOString()
  const children = Array.from({ length: 186 }, listed)
  const agents = finAgents(children).map(agent => ({ ...agent, startedAt: Date.now(), observedAt: Date.now() }))
  const roster = peerSnapshot(root, owner.capture({ ...snapshot(root), nativeAgents: { limited: false, agents } }))!.roster!
  const fins = children.slice(0, 100).map(child => ({
    thread: child.thread, name: "Fin", startedAt: at, harness: child.harness, state: { kind: "idle" as const },
  }))
  let row: ListedSession = {
    thread: root.thread, session: root.session, conversation: root.conversation, harness: root.harness,
    createdAt: at, activityAt: at, listedAt: at, generation: 1, displayRevision: 1, state: "working",
    runsOn: { kind: "device", deviceId: root.device }, fins,
  }
  const calls = { heads: 0, earlier: 0, bytes: 0 }
  const cache = open(t, path, {
    authorized: () => true,
    read: async (key, input) => {
      calls[input.kind === "snapshot" ? "heads" : "earlier"]++
      const frame = await owner.read(key.conversation, input, async () => snapshot({ ...root, ...key }, PAGE_ITEMS + 1))
      calls.bytes += Buffer.byteLength(frame.data)
      return frame
    },
  })
  const removed: string[] = []
  const index = new PeerFinIndex(() => {}, () => {}, {
    update: key => cache.update(key), suspend: key => cache.suspend(key),
    remove: key => { removed.push(key.thread); cache.remove(key) },
  })
  index.record(root.account, row, roster, true)
  for (let i = 0; i < 400; i++) await advance(500)
  const first = { ...calls }
  assert.deepEqual([first.heads, first.earlier], [186, 186])
  for (let minute = 1; minute <= 10; minute++) {
    const now = new Date().toISOString()
    row = { ...row, listedAt: now, activityAt: now, changedAt: now, displayRevision: minute + 1,
      state: minute % 3 ? "working" : "idle", title: "Step " + minute,
      // A listed Fin takes up work or settles, which also moves it within the list.
      fins: minute % 4 ? fins : [{ ...fins[1]!, state: { kind: "working" } }, fins[0]!, ...fins.slice(2)] }
    index.reconcile(root.account, () => row, () => true)
    assert.equal(index.get(root.account, row, children[100]!.thread), undefined)
    index.record(root.account, row, roster, true)
    for (let i = 0; i < 120; i++) await advance(500)
  }
  t.diagnostic(JSON.stringify({ first, again: { heads: calls.heads - first.heads, earlier: calls.earlier - first.earlier, bytes: calls.bytes - first.bytes } }))
  const overflow = new Set(children.slice(100).map(child => child.thread))
  assert.deepEqual(removed.filter(thread => overflow.has(thread)), [])
  // Only the listed Fin whose own state moved is checked again.
  assert.ok(calls.heads - first.heads <= 4, `${calls.heads - first.heads} heads`)
  assert.equal(calls.earlier, first.earlier)
  assert.ok(index.get(root.account, row, children.at(-1)!.thread))
})

test("large pages stay paced and pass the old byte ceiling", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const source = snapshot(row, 30)
  const text = "x".repeat(200_000)
  source.blocks = source.blocks.map(({ id }) => ({ type: "text", id, text }))
  const reader = new LiveHistoryReader()
  const at: number[] = []
  const cache = open(t, path, {
    authorized: () => true,
    read: async (_, input) => {
      at.push(Date.now())
      return reader.read(row.conversation, input, async () => source)
    },
  })
  cache.update(row)
  await advance()
  await advance(300)
  assert.equal(at.length, 1)
  for (let i = 0; i < 35; i++) await advance(650)
  assert.equal(at.length, 30)
  const copied = await capture(cache, row)
  assert.equal(copied?.snapshot.base?.total, 30)
  assert.deepEqual(copied?.snapshot.copy, { at: at[0] })
  cache.close()
  const store = new PeerReadingStore(path)
  const head = store.head(readingId(row))!
  assert.ok(head.bytes > 4 * 1024 * 1024)
  assert.deepEqual([head.complete, head.bounded], [1, 0])
  store.close()
})

async function checkBoundedRestart(t: TestContext, path: string, row: PeerReadingRow, advance: ReturnType<typeof clock>) {
  const owner = new LiveHistoryReader()
  const calls: string[] = []
  const cache = open(t, path, {
    authorized: () => true,
    read: async (_, input) => {
      calls.push(input.kind)
      return owner.read(row.conversation, input, async () => ({ ...snapshot(row), revision: 2 }))
    },
  })
  const online = { ...row, online: true }
  cache.update(online)
  await advance()
  cache.reconnect()
  cache.update({ ...online, activity: Date.now() })
  await advance(15_000)
  assert.deepEqual(calls, [])
  assert.equal((await capture(cache, row))?.snapshot.copy?.partial, true)
  cache.update({ ...online, revision: "changed" })
  await advance(15_000)
  assert.deepEqual(calls, ["snapshot"])
  assert.equal((await capture(cache, row))?.snapshot.copy?.partial, undefined)
}

test("an oversized older display page stops at the previous cursor across restarts", async t => {
  const advance = clock(t)
  const row = listed()
  const path = folder(t)
  const source = snapshot(row)
  source.blocks.unshift({ type: "text", text: "x".repeat(550_000) })
  const owner = new LiveHistoryReader()
  const cache = open(t, path, {
    authorized: () => true,
    read: async (_, input) => owner.read(row.conversation, input, async () => source),
  })
  cache.update(row)
  await advance()
  await advance(1000)
  cache.close()
  const store = new PeerReadingStore(path)
  const head = store.head(readingId(row))!
  assert.deepEqual([head.complete, head.bounded, head.pages, head.blocks], [0, 1, 1, 1])
  store.close()
  await checkBoundedRestart(t, path, row, advance)
})

test("an expired cursor can advance after one reopen even when the older queue outlasts a view", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const rows = Array.from({ length: 187 }, listed)
  const calls = { heads: 0, older: 0, expired: 0, bytes: 0 }
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      if (input.kind === "snapshot") calls.heads++
      if (input.kind === "earlier") calls.older++
      try {
        const frame = await owner.read(key.conversation, input, async () => snapshot({ ...rows[0]!, ...key }, 161))
        calls.bytes += Buffer.byteLength(frame.data)
        return frame
      } catch (error) {
        if (error instanceof Error && error.message.includes("history view expired")) calls.expired++
        throw error
      }
    },
  })
  for (const row of rows) cache.update(row)
  // One simulated device. Even small pages can wait over ten minutes behind slow round trips.
  for (let n = 0; n < rows.length * 5; n++) await advance(3500)
  let complete = 0
  for (const row of rows) if ((await capture(cache, row))?.snapshot.base?.total === 161) complete++
  t.diagnostic(JSON.stringify({ ...calls, complete }))
  assert.ok(calls.expired > 0)
  assert.ok(calls.heads <= rows.length * 2)
  assert.equal(complete, rows.length)
})

test("a renewed older cursor still yields to a working head and stops on withdrawal", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const row = listed()
  const active: PeerReadingRow = { ...listed(), busy: true }
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      const working = key.conversation === active.conversation
      calls.push(working ? "active" : input.kind)
      return owner.read(key.conversation, input, async () => working ? snapshot(active) : snapshot(row, 161))
    },
  })
  cache.update(row)
  await advance()
  owner.released(row.conversation)
  await advance(1000)
  await advance(10_000)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot"])
  cache.update(active)
  await advance(1000)
  assert.equal(calls.at(-1), "active")
  await advance(1000)
  assert.equal((await capture(cache, row))?.snapshot.base?.total, 160)
  cache.remove(row)
  await advance(10_000)
  assert.equal(await capture(cache, row), null)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot", "active", "earlier"])
})

test("when an owner's cursor expires the next snapshot resumes once without mixing history", async (t) => {
  const advance = clock(t)
  const row = listed()
  const owner = new LiveHistoryReader()
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (_, input) => {
      calls.push(input.kind)
      if (input.kind === "earlier") owner.released(row.conversation)
      return owner.read(row.conversation, input, async () => snapshot(row, 81))
    },
  })
  cache.update(row)
  for (let turn = 0; turn < 6; turn++) await advance(11_000)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot", "earlier"])
  assert.equal((await capture(cache, row))?.snapshot.base?.total, 80)
})

test("a fresh listing extends the same copy, but revocation wins against a late first answer", async (t) => {
  const advance = clock(t)
  const row = { ...listed(), activity: Date.now() - 7 * 86_400_000 + 50 }
  const second = listed()
  const deferred = Promise.withResolvers<void>()
  const owner = new LiveHistoryReader()
  let reads = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input, signal) => {
      reads++
      if (key.conversation === second.conversation) {
        await deferred.promise
        assert.ok(signal.aborted)
      }
      return owner.read(key.conversation, input, async () => snapshot({ ...row, ...key }))
    },
  })
  cache.update(row)
  await advance()
  cache.update({ ...row, activity: Date.now() })
  cache.update(second)
  await advance(500)
  assert.ok(await capture(cache, row))
  cache.revoke(row.device)
  deferred.resolve()
  await advance()
  cache.update({ ...second, online: false })
  assert.equal(await capture(cache, second), null)
  assert.equal(reads, 2)
})

test("activity remains eligible at 168 hours across restart and expires on disk one millisecond later", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = { ...listed(), activity: Date.now() - 7 * 86_400_000 + 2 }
  const options = { authorized: () => true, read: async () => assert.fail("no network needed") }
  const cache = open(t, path, options)
  cache.update(row)
  cache.observe(row, new LiveHistoryReader().capture(snapshot(row)))
  await advance()
  assert.ok(await capture(cache, row), "168 h minus 1 ms")
  cache.release(row)
  await advance()
  cache.close()
  const restart = open(t, path, options)
  restart.update({ ...row, online: false })
  assert.ok(await capture(restart, row), "exactly 168 h")
  restart.release(row)
  await advance(0)
  const disk = new PeerReadingStore(path)
  assert.ok(disk.head(readingId(row)), "disk remains readable at exactly 168 h")
  await advance()
  assert.equal(await capture(restart, row), null, "168 h plus 1 ms")
  assert.equal(disk.head(readingId(row)), undefined)
  disk.close()
})

test("a verified Fin roster survives oversized bodies and failed disk writes without authorizing stale answers", async (t) => {
  const advance = clock(t)
  const row = listed()
  const path = folder(t)
  const agents = finAgents(Array.from({ length: 140 }, listed))
  const owner = new LiveHistoryReader()
  const source = snapshot(row)
  source.blocks = [{ type: "text", text: "x".repeat(530_000) }]
  source.nativeAgents = { limited: false, agents }
  source.revision = 2
  const counts: [number, string | undefined, number][] = []
  let authorized = true
  const cache = open(t, path, {
    authorized: () => authorized,
    read: async (_, input) => owner.read(row.conversation, input, async () => source),
    roster: (_, locations, stamp) => counts.push([locations.length, stamp.epoch, stamp.revision]),
  })
  cache.update(row)
  await advance()
  assert.deepEqual(counts, [[140, "first", 2]])
  assert.equal(await capture(cache, row), null)
  const disk = new DatabaseSync(join(path, "peer-reading.db"))
  disk.exec("CREATE TRIGGER refuse BEFORE INSERT ON copies BEGIN SELECT RAISE(ABORT, 'no space'); END")
  disk.close()
  const newest = { ...source, revision: 3, blocks: snapshot(row).blocks }
  cache.observe(row, owner.capture(newest))
  await advance()
  assert.deepEqual(counts, [[140, "first", 2], [140, "first", 3]])
  assert.equal(await capture(cache, row), null)
  cache.observe(row, owner.capture({ ...newest, revision: 1, nativeAgents: { limited: false, agents: [] } }))
  await advance()
  cache.observe(row, owner.capture({ ...newest, revision: 4, nativeAgents: { limited: true, agents: [] } }))
  await advance()
  cache.observe(row, owner.capture({ ...newest, revision: 5, nativeAgents: { limited: false, agents: [] } }))
  authorized = false
  await advance()
  assert.deepEqual(counts, [[140, "first", 2], [140, "first", 3]])
})

test("equal parent revisions respect request order before and after the pending observations drain", async (t) => {
  const advance = clock(t)
  const row = listed()
  const member = new LiveHistoryReader().capture({
    ...snapshot(row), nativeAgents: { limited: false, agents: finAgents([listed()]) },
  })
  const withdrawn = { ...member, nativeAgents: { limited: false, agents: [] } }
  const changes: [number | undefined, number][] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: (_, locations, stamp) => changes.push([stamp.read, locations.length]),
    read: async () => assert.fail("a foreground snapshot already answered"),
  })
  cache.update(row)
  const first = cache.beginRead()
  cache.observe(row, member, first)
  await advance()
  const late = cache.beginRead()
  const removal = cache.beginRead()
  cache.observe(row, withdrawn, removal)
  cache.observe(row, member, late)
  cache.observe(row, member)
  await advance()
  assert.deepEqual(changes, [[first, 1], [removal, 0]])
  cache.observe(row, member, late)
  await advance()
  cache.observe(row, member, removal)
  await advance()
  cache.observe(row, member)
  await advance()
  assert.deepEqual(changes, [[first, 1], [removal, 0]], "no replay or unordered reinstatement")
  const fresh = cache.beginRead()
  cache.observe(row, member, fresh)
  await advance()
  assert.deepEqual(changes, [[first, 1], [removal, 0], [fresh, 1]])
})

test("an older foreground observation cannot cancel a newer background head or undo its withdrawal", async (t) => {
  const advance = clock(t)
  const row = listed()
  const early = new LiveHistoryReader().capture({
    ...snapshot(row), nativeAgents: { limited: false, agents: finAgents([listed()]) },
  })
  const newest = { ...snapshot(row), nativeAgents: { limited: false, agents: [] } }
  const pending = Promise.withResolvers<void>()
  const changes: [number | undefined, number][] = []
  let request: AbortSignal | undefined
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: (_, locations, stamp) => changes.push([stamp.read, locations.length]),
    read: async (_, input, signal) => {
      request = signal
      await pending.promise
      return new LiveHistoryReader().read(row.conversation, input, async () => newest)
    },
  })
  cache.update(row)
  const earlier = cache.beginRead()
  await advance()
  cache.observe(row, early, earlier)
  await advance()
  assert.equal(request?.aborted, false)
  assert.deepEqual(changes, [])
  pending.resolve()
  await advance()
  assert.deepEqual(changes, [[earlier + 1, 0]])
  cache.observe(row, early, earlier)
  await advance()
  assert.deepEqual(changes, [[earlier + 1, 0]])
  const fresh = cache.beginRead()
  cache.observe(row, early, fresh)
  await advance()
  assert.deepEqual(changes, [[earlier + 1, 0], [fresh, 1]])
})

test("an invalid foreground observation cannot strand a validated head or earlier page in the same turn", async (t) => {
  const advance = clock(t)
  const row = listed()
  const owner = new LiveHistoryReader()
  const head = Promise.withResolvers<void>()
  const back = Promise.withResolvers<void>()
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (_, input) => {
      calls.push(input.kind)
      await (input.kind === "snapshot" ? head : back).promise
      return owner.read(row.conversation, input, async () => snapshot(row, 81))
    },
  })
  cache.update(row)
  await advance()
  cache.observe(row, { session: null }, cache.beginRead())
  head.resolve()
  await turn()
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "earlier"])
  const stale = new LiveHistoryReader().capture({ ...snapshot(row), revision: 0 })
  cache.observe(row, stale, cache.beginRead())
  back.resolve()
  await turn()
  await advance(500)
  assert.equal((await capture(cache, row))?.snapshot.base?.total, 81)
  cache.reconnect()
  await advance(30_000)
  assert.deepEqual(calls, ["snapshot", "earlier"])
})

test("evicting a pending observation leaves the background head available without another request", async (t) => {
  const advance = clock(t)
  const row = listed()
  const deferred = Promise.withResolvers<void>()
  let reads = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (_, input) => {
      reads++
      await deferred.promise
      return new LiveHistoryReader().read(row.conversation, input, async () => snapshot(row))
    },
  })
  cache.update(row)
  await advance()
  cache.observe(row, { incomplete: true }, cache.beginRead())
  for (const other of [listed(), listed()]) {
    cache.update(other)
    cache.observe(other, new LiveHistoryReader().capture(snapshot(other)), cache.beginRead())
  }
  deferred.resolve()
  await turn()
  await advance(500)
  await advance(500)
  await advance(500)
  assert.ok(await capture(cache, row))
  assert.equal(reads, 1)
})

test("a queued equal-revision withdrawal wins a simultaneous older background response", async (t) => {
  const advance = clock(t)
  const row = listed()
  const member = { ...snapshot(row), nativeAgents: { limited: false, agents: finAgents([listed()]) } }
  const withdrawn = { ...member, nativeAgents: { limited: false, agents: [] } }
  const pending = Promise.withResolvers<void>()
  const changes: number[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: (_, agents) => changes.push(agents.length),
    read: async (_, input) => {
      await pending.promise
      return new LiveHistoryReader().read(row.conversation, input, async () => member)
    },
  })
  cache.update(row)
  await advance()
  cache.observe(row, new LiveHistoryReader().capture(withdrawn), cache.beginRead())
  pending.resolve()
  await turn()
  await advance()
  assert.deepEqual(changes, [0])
})

test("evicting an idle observation queues one paced check even when the old body was complete", async (t) => {
  const advance = clock(t)
  const row = listed()
  let calls = 0
  const source = { ...snapshot(row), nativeAgents: { limited: false, agents: finAgents([listed()]) } }
  const changes: number[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: (_, locations) => changes.push(locations.length),
    read: async (_, input) => {
      calls++
      return new LiveHistoryReader().read(row.conversation, input, async () => ({ ...source, nativeAgents: { limited: false, agents: [] } }))
    },
  })
  cache.update(row)
  cache.observe(row, new LiveHistoryReader().capture(source), cache.beginRead())
  await advance()
  cache.observe(row, new LiveHistoryReader().capture(source), cache.beginRead())
  for (const other of [listed(), listed()]) {
    cache.update(other)
    cache.observe(other, new LiveHistoryReader().capture(snapshot(other)), cache.beginRead())
  }
  for (let i = 0; i < 5; i++) await advance(10_000)
  assert.equal(calls, 1)
  assert.deepEqual(changes, [1, 0])
})

test("a copy once marked complete at 64 pages needs a fresh head before its missing base can resume", async (t) => {
  const advance = clock(t)
  const row = { ...listed(), online: false }
  const path = folder(t)
  const id = readingId(row)
  const at = Date.now() - 1000
  const owner = new LiveHistoryReader()
  // Exactly one saved entry remains before 64 full pages of live blocks.
  const source = snapshot(row, 64 * 80)
  source.base = { ref: { harness: row.harness, path: "base", nativeId: "base" }, entries: [
    { type: "user", text: "First message" },
  ], start: 0, total: 1, hasEarlier: false }
  const store = new PeerReadingStore(path)
  const read = (input: Parameters<typeof owner.read>[1]) => owner.read(row.conversation, input, async () => source)
  let page = await peerPage(row, undefined, read)
  let earlier: { stamp: string; input: Earlier } | undefined
  for (let i = 0; i < 64; i++) {
    assert.ok(page?.next)
    const saved = store.save(id, row, page, at + i, earlier)
    assert.ok(saved)
    if (saved.next) {
      earlier = { stamp: saved.stamp, input: saved.next }
      page = await peerPage(row, saved.next, read)
    }
  }
  const head = store.head(id)!
  assert.deepEqual([head.complete, head.bounded, head.pages, head.blocks, head.base], [0, 0, 64, 0, 1])
  store.close()
  // Recreate a prior build's incorrect completion without changing the stored suffix.
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  db.exec("ALTER TABLE copies DROP COLUMN bounded; UPDATE copies SET complete=1")
  db.close()
  const migrated = new PeerReadingStore(path)
  assert.deepEqual(migrated.head(id), head)
  migrated.close()
  const cache = open(t, path, { authorized: () => true, read: async () => assert.fail("offline") })
  cache.update(row)
  const copy = await capture(cache, row)
  assert.deepEqual(copy?.snapshot.copy, { at, partial: true })
  cache.close()
  const fresh = new LiveHistoryReader()
  const requests: LiveHistoryRead[] = []
  const resumed = open(t, path, {
    authorized: () => true,
    read: async (_, input) => {
      requests.push(input)
      return fresh.read(row.conversation, input, async () => source)
    },
  })
  resumed.update({ ...row, online: true })
  await advance()
  await advance(1000)
  assert.deepEqual(requests.map(request => request.kind), ["snapshot", "earlier"])
  assert.ok(requests[1]?.kind === "earlier")
  assert.deepEqual(requests[1].before, { blocks: 0, base: 1 })
  const full = await capture(resumed, row)
  assert.deepEqual(full?.snapshot.copy, { at })
  assert.equal(full?.snapshot.base?.total, 5121)
  assert.deepEqual((await full?.source.page(1, 1))?.entries, source.base.entries)
})

test("busy Fins keep their real activity through restart and lose the exception when they settle", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const parent = listed()
  const row: PeerReadingRow = { ...listed(), parent, activity: Date.now() - 8 * 86_400_000 }
  const reader = new LiveHistoryReader()
  const options: Omit<PeerReadingOptions, "folder"> = {
    authorized: () => true,
    read: async (_, input) => reader.read(row.conversation, input, async () => snapshot(row, 81)),
  }
  const first = open(t, path, options)
  first.update({ ...row, busy: true })
  await advance()
  await advance(500)
  assert.equal((await capture(first, row))?.snapshot.base?.total, 81)
  first.close()
  const again = open(t, path, options)
  const offline = { ...row, online: false }
  again.update({ ...offline, busy: true })
  await advance()
  const held = await capture(again, row)
  assert.ok(held)
  again.release(row)
  await advance()
  const disk = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => disk.close())
  assert.equal(disk.prepare("SELECT activity FROM copies").get()?.activity, row.activity)
  again.update(offline)
  assert.equal(await held.source.page(undefined, 1), null)
  assert.equal(await capture(again, row), null)
  await advance()
  assert.equal(disk.prepare("SELECT activity FROM copies").get(), undefined)
})

test("an expired parent validates its roster once per revision without persisting or backfilling a body", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row: PeerReadingRow = { ...listed(), activity: Date.now() - 8 * 86_400_000, rosterOnly: true }
  const child = listed()
  const owner = new LiveHistoryReader()
  const calls: string[] = []
  const rosters: number[] = []
  const cache = open(t, path, {
    authorized: () => true,
    roster: (_, locations) => rosters.push(locations.length),
    read: async (_, input) => {
      calls.push(input.kind)
      return owner.read(row.conversation, input, async () => ({
        ...snapshot(row, 161), nativeAgents: { limited: false, agents: finAgents([child]) },
      }))
    },
  })
  cache.update(row)
  await advance()
  for (let i = 0; i < 4; i++) {
    cache.update({ ...row, online: false })
    cache.update({ ...row })
    cache.reconnect(row.device)
    await advance(11_000)
  }
  assert.deepEqual(rosters, [1])
  cache.update({ ...row, revision: "two" })
  await advance()
  await advance(11_000)
  assert.deepEqual(calls, ["snapshot", "snapshot"])
  assert.deepEqual(rosters, [1, 1])
  assert.equal(await capture(cache, row), null)
  cache.close()
  const store = new PeerReadingStore(path)
  assert.equal(store.head(readingId(row)), undefined)
  store.close()
})

test("switching to roster only discards the old body and fences outstanding pages and proof", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const parent: PeerReadingRow = { ...row, activity: Date.now() - 8 * 86_400_000, rosterOnly: true }
  const owner = new LiveHistoryReader()
  const snapshotWithFins = { ...snapshot(row, 161), nativeAgents: { limited: false, agents: finAgents([listed()]) } }
  const older = Promise.withResolvers<void>()
  const proof = Promise.withResolvers<void>()
  let allowed = true
  const calls: string[] = []
  let rosters = 0
  const cache = open(t, path, {
    authorized: () => allowed,
    roster: () => { rosters++ },
    read: async (_, input) => {
      calls.push(input.kind)
      await (input.kind === "earlier" ? older : proof).promise
      return owner.read(row.conversation, input, async () => snapshotWithFins)
    },
  })
  cache.update(row)
  cache.observe(row, owner.capture(snapshotWithFins), cache.beginRead())
  await advance()
  await advance()
  const held = await capture(cache, row)
  assert.ok(held)
  assert.deepEqual(calls, ["earlier"])
  cache.update(parent)
  assert.equal(await capture(cache, row), null)
  assert.equal(await held.source.page(undefined, 1), null)
  older.resolve()
  await turn()
  await advance(11_000)
  assert.deepEqual(calls, ["earlier", "snapshot"])
  allowed = false
  proof.resolve()
  await turn()
  await advance(11_000)
  assert.equal(rosters, 1)
  const store = new PeerReadingStore(path)
  assert.equal(store.head(readingId(row)), undefined)
  store.close()
})

test("only explicit authoritative restore retires missing identities across offline restarts", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const parent = listed()
  const keep = { ...listed(), parent, nativeId: "kept" }
  const moved = { ...listed(), parent, nativeId: "moved" }
  const optedOut = { ...listed(), device: "opted-out" }
  const owner = new LiveHistoryReader()
  const options: Omit<PeerReadingOptions, "folder"> = { authorized: () => true, read: async () => undefined }
  const first = open(t, path, options)
  for (const row of [keep, moved, optedOut]) {
    first.update(row)
    first.observe(row, owner.capture(snapshot(row)), first.beginRead())
    await advance()
    assert.ok(await capture(first, row))
  }
  first.close()

  const partial = open(t, path, options)
  partial.update({ ...keep, online: false })
  await advance()
  partial.close()
  const disk = new PeerReadingStore(path)
  cleanup(t).defer(() => disk.close())
  assert.ok(disk.head(readingId(moved)))
  assert.ok(disk.head(readingId(optedOut)))

  const restored = open(t, path, options)
  function* authorized() {
    yield { ...moved, parent: { ...parent, session: randomUUID() } }
    yield { ...moved, nativeId: "other" }
    yield { ...moved, generation: 2 }
    yield { ...optedOut, account: "other" }
    for (let generation = 2; generation < 8300; generation++) yield { ...keep, generation }
    yield keep
  }
  function* interrupted() {
    yield keep
    throw new Error("incomplete")
  }
  assert.throws(() => restored.retain(interrupted()), /incomplete/)
  assert.ok(disk.head(readingId(moved)))
  restored.retain(authorized())
  restored.close() // No maintenance turn before shutdown.
  assert.ok(disk.head(readingId(keep)))
  assert.equal(disk.head(readingId(moved)), undefined)
  assert.equal(disk.head(readingId(optedOut)), undefined)
  const offline = open(t, path, options)
  offline.update({ ...keep, online: false })
  const held = await capture(offline, keep)
  assert.ok(held)
  offline.retain([])
  assert.equal(await held.source.page(undefined, 1), null)
  assert.equal(await capture(offline, keep), null)
  assert.equal(disk.head(readingId(keep)), undefined)
})

test("restore fences pending observations and a delayed owner answer even after readmission", async (t) => {
  const advance = clock(t)
  const path = folder(t)
  const row = listed()
  const other = listed()
  const owner = new LiveHistoryReader()
  const pending = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  let rosters = 0
  const cache = open(t, path, {
    authorized: () => true,
    roster: () => { rosters++ },
    read: async (_, input, abort) => {
      signal = abort
      await pending.promise
      return owner.read(row.conversation, input, async () => ({
        ...snapshot(row), nativeAgents: { limited: false, agents: [] },
      }))
    },
  })
  cache.update(row)
  await advance()
  assert.ok(signal)
  cache.update(other)
  cache.observe(other, owner.capture(snapshot(other)), cache.beginRead())
  cache.retain([])
  assert.ok(signal.aborted)
  for (const key of [row, other]) cache.update({ ...key, online: false })
  pending.resolve()
  await advance(1000)
  assert.equal(rosters, 0)
  assert.equal(await capture(cache, row), null)
  assert.equal(await capture(cache, other), null)
})

test("a page needs current matching show evidence and verified bytes even on a deduplicated hit", t => {
  const owner = new LiveHistoryReader()
  const store = new PeerReadingStore(folder(t))
  cleanup(t).defer(() => store.close())
  const path = "/tmp/chart.html"
  const html = "<h1>chart</h1>"
  const sha256 = createHash("sha256").update(html).digest("hex")
  const data = Buffer.from(html).toString("base64")
  const proof = { kind: "show" as const, path, size: html.length, sha256 }
  const routes = { current: () => undefined, producer: () => undefined }
  const read = (row: PeerReadingRow, enrollment = "reader") => store.output(row, enrollment, path, routes)?.contents
  function save(row: PeerReadingRow, file: typeof proof & { data?: string }, evidence = true) {
    const source = snapshot(row)
    source.blocks.push(evidence
      ? { type: "tool", status: "completed", id: "show", at: Date.now(), details: [{ type: "media", via: "show", files: [{ path, digest: sha256 }] }] }
      : { type: "text", text: path + sha256 })
    const page = peerSnapshot(row, owner.capture(source), undefined, [file])!
    assert.ok(store.save(readingId(row), row, page, Date.now(), undefined, "reader"))
    return read(row)
  }
  assert.equal(save(listed(), proof), undefined)
  const first = listed()
  assert.equal(save(first, { ...proof, data }), html)
  assert.equal(read(first, "other"), undefined)
  assert.equal(save(listed(), proof), html)
  assert.equal(save(listed(), { ...proof, data }, false), undefined)
  assert.equal(save(listed(), { ...proof, data: Buffer.alloc(html.length).toString("base64") }), undefined)
  assert.equal(save(listed(), { ...proof, size: html.length - 1 }), undefined)
  assert.equal(save(listed(), { ...proof, sha256: "0".repeat(64), data }), undefined)
  assert.equal(save({ ...listed(), account: "other" }, proof), undefined)
  assert.equal(save({ ...listed(), device: "elsewhere" }, proof), undefined)
  store.revoke(first.device)
  assert.equal(read(first), undefined)
  assert.equal(save(listed(), proof), undefined)
})

test("a settled recheck adds missing proofs without replacing the page or renewing an explicit open", async t => {
  const advance = clock(t)
  const root = folder(t)
  const row = listed()
  const owner = new LiveHistoryReader()
  const source = snapshot(row)
  const write = (name: string) => ({ kind: "write" as const, path: "/tmp/" + name + ".md", content: name })
  const first = write("first"), last = write("last")
  source.blocks.push({ type: "tool", id: "write", status: "completed", at: Date.now(), effects: [first, last] })
  const hash = (content: string) => createHash("sha256").update(content).digest("hex")
  const calls: boolean[] = []
  const cache = open(t, root, {
    authorized: () => true, enrollment: () => "reader",
    read: async (_, input) => {
      calls.push(input.kind === "snapshot" && !!input.outputs)
      return owner.read(row.conversation, input, async () => source, undefined, async () => [first, last].map(file =>
        ({ kind: "write", path: file.path, size: file.content.length, sha256: hash(file.content) })))
    },
  })
  cache.update({ ...row, busy: true })
  await advance()
  const disk = new DatabaseSync(join(root, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => disk.close())
  const head = () => disk.prepare("SELECT stamp,at,total FROM copies").get()
  const original = head()
  assert.ok(original)
  cache.output(row, "reader", first.path, () => undefined, JSON.stringify({ path: first.path, contents: "opened",
    size: 6, generatedSha256: hash("opened"), binary: false, truncated: false }))
  const grants = () => disk.prepare("SELECT at FROM outputs ORDER BY at").all().map(file => file.at)
  const before = grants()
  assert.equal(before.length, 1)
  const settled = { ...row, revision: "settled" }
  cache.update(settled)
  await advance(11_000)
  assert.deepEqual(calls, [false, true])
  assert.deepEqual(head(), original)
  const read = (path: string) => cache.output(settled, "reader", path, () => undefined, undefined, true)?.contents
  assert.equal(read(first.path), "opened")
  assert.equal(read(last.path), last.content)
  const times = grants()
  assert.equal(times.length, 2)
  assert.equal(times[0], before[0])
  cache.update({ ...settled, revision: "rechecked" })
  await advance(11_000)
  assert.deepEqual(calls, [false, true, true])
  assert.deepEqual(grants(), times)
  assert.deepEqual(head(), original)
})

test("expiry, replacement or passive eviction stops acknowledging the old body", t => {
  const store = new PeerReadingStore(folder(t))
  cleanup(t).defer(() => store.close())
  const owner = new LiveHistoryReader()
  const now = Date.now()
  const source = { ...listed(), activity: now - 1 }
  const data = Buffer.from("<h1>shown</h1>")
  const sha256 = createHash("sha256").update(data).digest("hex")
  const write = (row: PeerReadingRow, revision: number, show = false) => {
    const view = snapshot(row)
    view.revision = revision
    const path = show ? "/tmp/file.html" : "/tmp/file.md"
    const content = "body"
    const digest = show ? sha256 : createHash("sha256").update(content).digest("hex")
    view.blocks.push({ type: "tool", id: "tool", at: now, status: "completed", ...show
      ? { details: [{ type: "media", via: "show", files: [{ path, digest }] }] }
      : { effects: [{ kind: "write", path, content }] } })
    const offer = show ? { kind: "show" as const, data: data.toString("base64"), size: data.length }
      : { kind: "write" as const, size: content.length }
    const page = peerSnapshot(row, owner.capture(view), undefined, [{ path, sha256: digest, ...offer }])!
    assert.ok(store.save(readingId(row), row, page, now, undefined, "reader"))
  }
  const hint = () => store.requestOutputs({ ...source, activity: Date.now() + 1 }, "reader")
  write(source, 1, true)
  assert.deepEqual(hint(), [sha256])
  // The page can expire before a recently added body.
  assert.equal(store.prune(now, new Set(), new Set()), 0)
  assert.equal(hint(), true)
  write(source, 1, true)
  assert.deepEqual(hint(), [sha256])
  write(source, 2)
  assert.equal(hint(), true)
  write(source, 3, true)
  for (let i = 0; i < 511; i++) write(listed(), 1)
  assert.deepEqual(hint(), [sha256])
  write(listed(), 1)
  assert.equal(hint(), true)
})

test("a backlog stops requesting files at the passive limit and unchanged listings stay local", async t => {
  const advance = clock(t)
  const reader = new LiveHistoryReader()
  const rows = Array.from({ length: 520 }, listed)
  const path = "/tmp/report.md"
  const content = "# Report"
  const sha256 = createHash("sha256").update(content).digest("hex")
  let requests = 0, offers = 0
  const root = folder(t)
  const cache = open(t, root, {
    authorized: () => true, enrollment: () => "reader",
    read: async (row, input) => {
      requests++
      const view = snapshot(rows.find(r => r.thread === row.thread)!)
      view.blocks.push({ type: "tool", status: "completed", id: "write", at: Date.now(),
        effects: [{ kind: "write", path, content }] })
      return reader.read(row.conversation, input, async () => view, undefined, async () => {
        offers++
        return [{ kind: "write", path, size: content.length, sha256 }]
      })
    },
  })
  for (const row of rows) cache.update(row)
  for (const _ of rows) await advance(500)
  assert.equal(requests, rows.length)
  assert.equal(offers, 512)
  assert.equal(cache.output(rows[0]!, "reader", path, () => undefined)?.contents, content)
  assert.equal(cache.output(rows[519]!, "reader", path, () => undefined), undefined)
  for (const row of rows) cache.update(row)
  await advance(10_000)
  assert.equal(requests, rows.length)
  const newer = listed()
  rows.push(newer)
  cache.update(newer)
  await advance(500)
  assert.equal(offers, 513)
  assert.equal(cache.output(newer, "reader", path, () => undefined, undefined, true)?.contents, content)
  assert.equal(cache.output(rows[0]!, "reader", path, () => undefined)?.contents, content)
  const last = listed()
  rows.push(last)
  cache.update(last)
  await advance(500)
  assert.equal(offers, 514)
  assert.equal(cache.output(rows[1]!, "reader", path, () => undefined), undefined)
  assert.equal(cache.output(last, "reader", path, () => undefined)?.contents, content)
  cache.close()
  const store = new PeerReadingStore(root)
  const db = new DatabaseSync(join(root, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => { db.close(); store.close() })
  const counts = () => ({ ...db.prepare(`SELECT count(*) AS refs, (SELECT count(*) FROM passive) AS unpinned,
    (SELECT count(*) FROM output_bytes) AS bodies FROM outputs`).get() })
  assert.deepEqual(counts(), { refs: 513, unpinned: 511, bodies: 1 })
  const cutoff = Date.now() + 1
  const held = new Set<string>()
  for (let i = 0; i < 1100; i++) {
    if (store.prune(cutoff, held, held) !== 0) break
  }
  assert.deepEqual(counts(), { refs: 0, unpinned: 0, bodies: 0 })
})

test("a single overflow lookup cannot request files without the complete parent proof", async t => {
  const advance = clock(t)
  const parent = listed()
  const route = { parent: { conversation: parent.conversation, session: parent.session, thread: parent.thread },
    overflowAt: new Date().toISOString() }
  const unproven = { ...listed(), ...route }
  const proven = { ...listed(), ...route, proof: { compact: "a".repeat(64), total: 102 } }
  const requested: string[] = []
  const owner = new LiveHistoryReader()
  const cache = open(t, folder(t), {
    authorized: () => true, enrollment: () => "reader",
    read: async (row, input) => {
      if (input.kind === "snapshot" && input.outputs) requested.push(row.thread)
      const current = row.thread === proven.thread ? proven : unproven
      return owner.read(row.conversation, input, async () => snapshot(current))
    },
  })
  cache.update(unproven)
  cache.update(proven)
  await advance(500)
  await advance(500)
  assert.deepEqual(requested, [proven.thread])
  assert.ok(await capture(cache, unproven))
  cache.reconnect(parent.device)
  await advance(10_000)
  assert.deepEqual(requested, [proven.thread])
})

test("a repair of the listing interrupts a streamed head read and asks it again", async t => {
  const advance = clock(t)
  const row = { ...listed(), live: { epoch: "first", revision: 1 } }
  const owner = new LiveHistoryReader()
  const pending = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input, abort) => {
      signals.push(abort)
      await pending.promise
      return owner.read(key.conversation, input, async () => snapshot(row))
    },
  })
  cache.update(row)
  await advance()
  assert.equal(signals.length, 1)
  // Nothing the owner said changed, and the stream is the same: only this desktop missed something since.
  cache.update({ ...row, repair: "missed" })
  assert.ok(signals[0]!.aborted, "the read begun before the repair is stopped")
  pending.resolve()
  for (let step = 0; step < 30 && signals.length < 2; step++) await advance(1_000)
  assert.ok(signals.length >= 2, "and the head is read again")
})

test("an aborted passive reply cannot give files to a reinstated row with identical IDs", async t => {
  const advance = clock(t)
  const row = listed()
  const path = "/tmp/first.md"
  const content = "first"
  const sha256 = createHash("sha256").update(content).digest("hex")
  const hold = Promise.withResolvers<void>()
  const owner = new LiveHistoryReader()
  let calls = 0
  let pending: AbortSignal | undefined
  const cache = open(t, folder(t), {
    enrollment: () => "reader", authorized: () => true,
    read: async (_, input, signal) => {
      const view = snapshot(row)
      view.blocks.push({ type: "tool", id: "write", status: "completed", at: Date.now(),
        effects: [{ kind: "write", path, content }] })
      if (++calls > 1) return owner.read(row.conversation, input, async () => view)
      pending = signal
      const reply = await owner.read(row.conversation, input, async () => view, undefined, async () =>
        [{ kind: "write", path, size: content.length, sha256 }])
      await hold.promise
      return reply
    },
  })
  cache.update(row)
  await advance()
  assert.equal(calls, 1)
  cache.remove(row)
  assert.ok(pending?.aborted)
  cache.update({ ...row })
  hold.resolve()
  await advance()
  await advance(500)
  assert.equal(calls, 2)
  assert.ok(await capture(cache, row))
  assert.equal(cache.output(row, "reader", path, () => undefined), undefined)
})

test("the byte ceiling counts distinct bodies once and preserves all 64 explicit grants under churn", t => {
  const root = folder(t)
  const store = new PeerReadingStore(root)
  const db = new DatabaseSync(join(root, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => { db.close(); store.close() })
  const routes = { current: () => undefined, producer: () => undefined }
  const owner = new LiveHistoryReader()
  const row = listed()
  store.save(readingId(row), row, peerSnapshot(row, owner.capture(snapshot(row)))!, Date.now())
  function open(i: number) {
    const path = "/tmp/read-" + i + ".md"
    const contents = String(i).padEnd(256 * 1024)
    store.output(row, "reader", path, routes, JSON.stringify({ path, contents, size: contents.length,
      generatedSha256: createHash("sha256").update(contents).digest("hex"), truncated: false, binary: false }))
  }
  for (let i = 0; i < 63; i++) open(i)
  const tally = () => ({ ...db.prepare(`SELECT sum(length(content)) AS bytes, count(*) AS bodies,
    (SELECT count(*) FROM passive) AS queued FROM output_bytes`).get() })
  const path = "/tmp/page.html"
  const content = "<h1>Offered</h1>".padEnd(16 * 1024)
  const sha256 = createHash("sha256").update(content).digest("hex")
  const offer = { kind: "show" as const, path, sha256, size: content.length, data: Buffer.from(content).toString("base64") }
  const accept = (item: typeof offer) => {
    const target = listed()
    const view = snapshot(target)
    view.blocks.push({ type: "tool", id: "show", status: "completed", at: Date.now(),
      details: [{ type: "media", via: "show", files: [{ path, digest: sha256 }] }] })
    store.save(readingId(target), target, peerSnapshot(target, owner.capture(view), undefined, [item])!, Date.now(), undefined, "reader")
    return target
  }
  assert.equal(store.requestOutputs(row, "reader"), true)
  accept({ ...offer, data: "bad" })
  assert.equal(store.requestOutputs(row, "reader"), true)
  const first = accept(offer)
  for (let i = 0; i < 30; i++) accept(offer)
  assert.deepEqual(store.requestOutputs(row, "reader"), [sha256])
  assert.equal(store.requestOutputs(row, "other"), true)
  assert.equal(store.requestOutputs({ ...row, device: "elsewhere" }, "reader"), true)
  assert.deepEqual(tally(), { bytes: 63 * 256 * 1024 + content.length, bodies: 64, queued: 31 })
  open(63)
  assert.deepEqual(tally(), { bytes: 16 * 1024 * 1024, bodies: 64, queued: 0 })
  assert.equal(store.requestOutputs(row, "reader"), true)
  assert.equal(store.output(first, "reader", path, routes), undefined)
  accept(offer)
  assert.equal(store.requestOutputs(row, "reader"), true)
  assert.deepEqual(tally(), { bytes: 16 * 1024 * 1024, bodies: 64, queued: 0 })
  for (let i = 0; i < 64; i++) assert.equal(store.output(row, "reader", "/tmp/read-" + i + ".md", routes)?.contents.trim(), String(i))
  const restart = new PeerReadingStore(root)
  try { assert.equal(restart.requestOutputs(row, "reader"), true) } finally { restart.close() }
})

test("output bytes deduplicate within an account while names, placement and expiry authorize each reference", t => {
  const home = folder(t)
  const store = new PeerReadingStore(home)
  const db = new DatabaseSync(join(home, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => { db.close(); store.close() })
  const first = listed(), second = listed(), other = { ...listed(), account: "other" }
  const routes = { current: () => undefined, producer: () => undefined }
  for (const row of [first, second, other]) {
    const page = peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!
    assert.ok(store.save(readingId(row), row, page, Date.now()))
  }
  const count = () => ({ ...db.prepare(`SELECT COUNT(*) AS copies, IFNULL(SUM(length(content)),0) AS bytes,
    (SELECT COUNT(*) FROM outputs) AS refs FROM output_bytes`).get() })
  const text = "a".repeat(64 * 1024)
  const path = "/tmp/output.md"
  const alias = "/tmp/alias.txt"
  const save = (row: PeerReadingRow, name: string, contents: string, sha?: string) => {
    const generatedSha256 = sha ?? createHash("sha256").update(contents).digest("hex")
    store.output(row, "desktop", name, routes, JSON.stringify({ path: name, contents, generatedSha256,
      size: Buffer.byteLength(contents), binary: false, truncated: false }))
  }
  const read = (row: PeerReadingRow, name = path) => store.output(row, "desktop", name, routes)?.contents
  save(first, path, text)
  save(first, path, text)
  save(first, alias, text)
  assert.equal(read(second), undefined)
  save(second, path, text)
  assert.deepEqual(count(), { copies: 1, bytes: text.length, refs: 3 })
  const samples = []
  for (let i = 0; i < 100; i++) {
    const start = performance.now()
    assert.equal(read(i % 2 ? second : first), text)
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  t.diagnostic(JSON.stringify({ ...count(), lookupP50: samples[49], lookupP95: samples[94] }))
  assert.equal(store.output(first, "other desktop", path, routes), undefined)
  assert.equal(read({ ...first, generation: 2 }), undefined)
  assert.equal(read({ ...first, revision: "changed" }), undefined)
  // A repair is this desktop's own bookkeeping: the owner said nothing changed, so what it answered holds.
  assert.equal(read({ ...first, repair: "listing read again" }), text)
  assert.equal(read({ ...first, activity: 0 }), undefined)
  assert.equal(read(other), undefined)
  save(other, path, text)
  assert.deepEqual(count(), { copies: 2, bytes: text.length * 2, refs: 4 })
  save(first, path, "updated")
  assert.equal(read(first), "updated")
  assert.equal(read(first, alias), text)
  assert.equal(read(second), text)
  save(first, path, "wrong", "0".repeat(64))
  assert.equal(read(first), undefined)
  store.remove(readingId(first))
  assert.equal(read(first, alias), undefined)
  store.prune(0, new Set(), new Set())
  assert.equal(read(second), text)
  assert.deepEqual(count(), { copies: 2, bytes: text.length * 2, refs: 2 })
  store.revoke(second.device)
  assert.equal(read(second), undefined)
  assert.equal(read(other), undefined)
  store.prune(0, new Set(), new Set())
  store.prune(0, new Set(), new Set())
  assert.deepEqual(count(), { copies: 0, bytes: 0, refs: 0 })
  const row = listed()
  assert.ok(store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now()))
  save(row, path, "x".repeat(256 * 1024 + 1))
  assert.equal(read(row), undefined)
  for (let i = 0; i < 65; i++) save(row, path + i, String(i))
  assert.equal(count().refs, 64)
  assert.equal(read(row, path + 0), undefined)
  assert.equal(read(row, path + 64), "64")
  store.account(undefined)
  assert.equal(read(row, path + 64), undefined)
  store.prune(0, new Set(), new Set())
  assert.equal(count().bytes, 0)
})

test("a copy saved before the owner's revision was kept apart from repairs keeps its outputs", t => {
  const home = folder(t)
  const row = listed()
  const routes = { current: () => undefined, producer: () => undefined }
  const contents = "saved before the upgrade"
  let store = new PeerReadingStore(home)
  assert.ok(store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(snapshot(row)))!, Date.now()))
  store.output(row, "desktop", "/tmp/output.md", routes, JSON.stringify({ path: "/tmp/output.md", contents,
    generatedSha256: createHash("sha256").update(contents).digest("hex"), size: contents.length, binary: false, truncated: false }))
  store.close()
  const db = new DatabaseSync(join(home, "peer-reading.db"))
  // A store from before the owner's revision had neither it nor the index of copies without it.
  db.exec("DROP INDEX unlisted; ALTER TABLE copies DROP COLUMN listed")
  db.close()
  store = new PeerReadingStore(home)
  cleanup(t).defer(() => store.close())
  assert.equal(store.output(row, "desktop", "/tmp/output.md", routes)?.contents, contents)
  assert.equal(store.output({ ...row, repair: "listing read again" }, "desktop", "/tmp/output.md", routes)?.contents, contents)
})

test("a suspended Fin loses its readers, pending reads and outputs without extending expiry", async t => {
  const advance = clock(t)
  const root = folder(t)
  const parent = listed()
  const row = { ...listed(), parent }
  const owner = new LiveHistoryReader()
  const pending = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const cache = open(t, root, {
    authorized: () => true,
    read: async (_, input, abort) => {
      signal = abort
      await pending.promise
      return owner.read(row.conversation, input, async () => snapshot(row, 81))
    },
  })
  cache.update(row)
  cache.observe(row, owner.capture(snapshot(row, 81)), cache.beginRead())
  await advance()
  await advance()
  assert.ok(signal)
  const held = await capture(cache, row)
  assert.ok(held)
  const path = "/example/result.md"
  const output = (value?: string) => cache.output(row, "desktop", path, () => row, value)
  output(JSON.stringify({ path, contents: "ok", generatedSha256: createHash("sha256").update("ok").digest("hex"),
    size: 2, binary: false, truncated: false }))
  assert.equal(output()?.contents, "ok")
  const stale = cache.beginRead()
  cache.suspend(row)
  assert.ok(signal.aborted)
  assert.equal(output(), undefined)
  assert.equal(await capture(cache, row), null)
  assert.equal(await held.source.page(undefined, 1), null)
  cache.update(row)
  cache.observe(row, owner.capture(snapshot(row, 1)), stale)
  cache.update({ ...row, online: false })
  pending.resolve()
  await advance()
  assert.equal(await held.source.page(undefined, 1), null)
  assert.equal(output()?.contents, "ok")
  assert.deepEqual((await capture(cache, row))?.snapshot.copy, held.snapshot.copy)
  cache.suspend(row)
  await advance(row.activity + 7 * 86_400_000 - Date.now())
  const disk = new PeerReadingStore(root)
  cleanup(t).defer(() => disk.close())
  assert.ok(disk.head(readingId(row)))
  await advance()
  assert.equal(disk.head(readingId(row)), undefined)
})

test("an older owner roster cannot confirm or satisfy a newer display revision", async t => {
  const advance = clock(t)
  const parent = { ...listed(), displayRevision: 2 }
  const path = folder(t)
  const owner = new LiveHistoryReader()
  const answer = { ...snapshot(parent), nativeAgents: { agents: finAgents([listed()]), limited: false } }
  const proofs: number[] = []
  let calls = 0
  const options: Omit<PeerReadingOptions, "folder"> = {
    authorized: () => true,
    roster: (_, __, stamp) => { proofs.push(stamp.revision) },
    read: async (_, input) => owner.read(parent.conversation, input, async () => ({ ...answer, revision: ++calls })),
  }
  const cache = open(t, path, options)
  cache.update(parent)
  await advance()
  await advance(15_000)
  assert.equal(calls, 1)
  assert.deepEqual(proofs, [])
  assert.equal(await capture(cache, parent), null)
  cache.close()
  const restarted = open(t, path, options)
  restarted.update(parent)
  await advance()
  assert.deepEqual(proofs, [2])
})

test("neither a prior listing's delayed roster nor a partial reply can confirm suspended Fins", async t => {
  const advance = clock(t)
  const parent = listed()
  const owner = new LiveHistoryReader()
  const answer = { ...snapshot(parent), nativeAgents: { agents: finAgents([listed()]), limited: false } }
  const blocked = Promise.withResolvers<void>()
  let calls = 0
  let proofs = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: () => { proofs++ },
    read: async (_, input) => {
      calls++
      const first = calls === 1
      if (first) await blocked.promise
      return owner.read(parent.conversation, input, async () => ({
        ...answer, nativeAgents: { ...answer.nativeAgents, limited: !first },
      }))
    },
  })
  cache.update(parent)
  const read = cache.beginRead()
  await advance()
  assert.equal(calls, 1)
  const next = { ...parent, revision: "relisted" }
  cache.update(next)
  cache.observe(parent, owner.capture(answer), read)
  blocked.resolve()
  await turn()
  await advance(11_000)
  await advance(11_000)
  assert.equal(calls, 2)
  assert.equal(proofs, 0)
  cache.observe(next, owner.capture(answer), cache.beginRead())
  await advance()
  assert.equal(proofs, 1)
})

test("a streamed owner restart outranks its previous revision, including a delayed reply after viewer restart", async t => {
  const advance = clock(t)
  const path = folder(t)
  const reader = new LiveHistoryReader()
  const row = { ...listed(), live: { epoch: "g7.samehost.one", revision: 45 } }
  const previous = reader.capture({ ...snapshot(row), ...row.live })
  const newer = reader.capture({ ...snapshot(row, 2), epoch: "g8.samehost.two" })
  assert.ok(peerSnapshot(row, newer))
  assert.equal(peerSnapshot(row, { ...newer, epoch: "g9.unrelated.two" }), undefined)
  assert.equal(peerSnapshot(row, { ...newer, epoch: undefined, revision: 99 }), undefined)
  const options = { authorized: () => true, read: async () => undefined }
  const first = open(t, path, options)
  first.update(row)
  first.observe(row, newer, first.beginRead())
  await advance()
  first.close()
  const cache = open(t, path, options)
  const restored = { ...row, live: undefined }
  cache.update(restored)
  cache.observe(restored, previous, cache.beginRead())
  await advance()
  assert.equal((await capture(cache, restored))?.snapshot.base?.entries.length, 2)
})

test("text streaming faster than a passive round trip still advances the saved page without publishing an old roster", async t => {
  const advance = clock(t)
  const row = { ...listed(), live: { epoch: "first", revision: 1 } }
  const reader = new LiveHistoryReader()
  let calls = 0
  let rosters = 0
  let pending = Promise.withResolvers<void>()
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: () => { rosters++ },
    read: async (key, input) => {
      const revision = ++calls
      const answer = await reader.read(key.conversation, input, async () => ({
        ...snapshot(row, revision), revision, nativeAgents: { limited: false, agents: [] },
      }))
      await pending.promise
      return answer
    },
  })
  cache.update(row)
  await advance()
  for (const revision of [2, 3]) {
    cache.update({ ...row, live: { epoch: "first", revision } })
    pending.resolve()
    await turn()
    assert.equal((await capture(cache, row))?.snapshot.base?.entries.length, revision - 1)
    assert.equal(rosters, 0)
    pending = Promise.withResolvers<void>()
    await advance(9999)
    assert.equal(calls, revision - 1)
    await advance()
  }
  pending.resolve()
  await turn()
  assert.equal((await capture(cache, row))?.snapshot.base?.entries.length, 3)
  assert.equal(rosters, 1)
  await advance(30_000)
  assert.equal(calls, 3)
})

test("an opening window defers only its own queued head and a failed foreground read releases it", async t => {
  const advance = clock(t)
  const selected = listed()
  const sibling = listed()
  const owner = new LiveHistoryReader()
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      calls.push(key.conversation)
      return owner.read(key.conversation, input, async () => snapshot({ ...selected, ...key }))
    },
  })
  cache.update(selected)
  cache.update(sibling)
  const read = cache.beginRead()
  const release = cache.deferHead(selected)!
  await advance()
  assert.deepEqual(calls, [sibling.conversation])
  release()
  cache.observe(selected, owner.capture(snapshot(selected)), read)
  await advance(1000)
  assert.ok(await capture(cache, selected))
  assert.deepEqual(calls, [sibling.conversation])

  cache.update({ ...selected, revision: "two" })
  const first = cache.deferHead(selected)!
  const second = cache.deferHead(selected)!
  first()
  await advance(1000)
  assert.deepEqual(calls, [sibling.conversation])
  second()
  await advance()
  assert.deepEqual(calls, [sibling.conversation, selected.conversation])
})

test("pinned backfill makes progress during live appends, then resumes an idle relist across restart", async t => {
  const advance = clock(t)
  const path = folder(t)
  const row = { ...listed(), busy: true as const, displayRevision: 1, live: { epoch: "first", revision: 1 } }
  let source = snapshot(row, 21_122)
  source.base = { ref: { harness: row.harness, path: "base", nativeId: "base" },
    entries: snapshot(row, 1076).blocks, start: 0, total: 1076, hasEarlier: false }
  let owner = new LiveHistoryReader()
  let calls = 0
  let heads = 0
  const start = () => open(t, path, {
    authorized: () => true,
    read: async (key, input) => {
      calls++
      if (input.kind === "snapshot") heads++
      return owner.read(key.conversation, input, async () => source)
    },
  })
  const first = start()
  first.update(row)
  await advance()
  const db = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => db.close())
  const inspect = () => ({ ...db.prepare("SELECT pages,total,complete,bounded,blocks,base,version FROM copies").get() })
  assert.deepEqual(inspect(), { pages: 1, total: 80, complete: 0, bounded: 0, blocks: 21042, base: 1076, version: 1 })
  const active = []
  for (let i = 1; i <= 120; i++) {
    source = { ...source, revision: i + 1, blocks: [...source.blocks, { type: "text", text: String(i) }] }
    const current = { ...row, live: { epoch: "first", revision: source.revision } }
    first.update(current)
    first.update({ ...current })
    await advance(250)
    if (i % 40 === 39) active.push(inspect())
  }
  t.diagnostic(JSON.stringify({ active, heads, calls }))
  assert.equal(heads, 4)
  assert.deepEqual(active.map(item => item.total), [160, 160, 160])
  assert.equal(calls, 7, "one pending older turn per overtaken view, no scan of a moving tail")
  // An edit outside an identical newest page invalidates every previously saved position.
  await advance(500)
  const previous = await capture(first, row)
  assert.ok(previous)
  source = { ...source, revision: 122, blocks: source.blocks.with(-81, { type: "text", text: "changed" }) }
  const idle = { ...row, live: { epoch: "first", revision: 122 }, revision: "settled", displayRevision: 122, busy: undefined }
  first.update(idle)
  await advance(9500)
  assert.equal(await previous.source.page(undefined, 1), null)
  assert.equal(inspect().total, 80)
  for (let i = 0; i < 6; i++) {
    first.update({ ...idle })
    await advance(500)
  }
  assert.equal(inspect().pages, 7)
  const earlier = await (await capture(first, idle))?.source.page(6 * PAGE_ITEMS, 1)
  assert.deepEqual(earlier?.entries, [{ type: "text", text: "changed" }])
  // A new listing can report the very same immutable view.
  const relisted = { ...idle, revision: "relisted", activity: Date.now() }
  first.update(relisted)
  await advance(7000)
  assert.equal(inspect().pages, 7)
  await advance(500)
  assert.equal(inspect().pages, 8)
  first.close()
  owner = new LiveHistoryReader()
  const restarted = start()
  restarted.update({ ...relisted, online: false })
  await advance(30_000)
  assert.equal((await capture(restarted, relisted))?.snapshot.base?.total, 8 * PAGE_ITEMS)
  const before = calls
  restarted.update(relisted)
  const total = source.blocks.length + source.base!.total
  const pages = Math.ceil(total / PAGE_ITEMS)
  for (let i = 0; i < pages; i++) await advance(500)
  t.diagnostic(JSON.stringify({ settled: inspect(), afterRestart: calls - before }))
  assert.equal(calls - before, 1 + pages - 8)
  assert.deepEqual(inspect(), { pages, total, complete: 1, bounded: 0, blocks: 0, base: 0, version: 122 })
})

// A long Thread led Fins and took one turn after another. Its copy of 145 pages went back to one each time.
for (const change of ["is listed again without new text", "has only its Fins change", "settles and works again"] as const)
for (const kind of ["Thread", "Fin"] as const) test(`a ${kind} keeps its earlier pages when it ${change}`, async t => {
  const advance = clock(t)
  const thread = { ...listed(), busy: true as const, revision: "1" }
  let row: PeerReadingRow = kind === "Fin" ? { ...thread, parent: listed() } : { ...thread, displayRevision: 1 }
  let source = snapshot(row, 12 * PAGE_ITEMS)
  const owner = new LiveHistoryReader()
  const calls = { heads: 0, earlier: 0, bytes: 0, unchanged: 0 }
  const shown = (n: number) => {
    const content = "file " + n
    return { path: `/tmp/${n}.md`, content, size: content.length, sha256: createHash("sha256").update(content).digest("hex") }
  }
  const cache = open(t, folder(t), {
    authorized: () => true,
    enrollment: () => "desktop",
    read: async (key, input) => {
      calls[input.kind === "snapshot" ? "heads" : "earlier"]++
      const { path, content, size, sha256 } = shown(source.revision)
      const frame = await owner.read(key.conversation, input, async () => source, undefined, async () =>
        [{ kind: "show", path, size, sha256, data: Buffer.from(content).toString("base64") }], undefined, undefined, "desktop")
      if (frame.data.includes('"unchanged"')) calls.unchanged++
      calls.bytes += Buffer.byteLength(frame.data)
      return frame
    },
  })
  const append = () => {
    const revision = source.revision + 1
    const { path, sha256 } = shown(revision)
    const next: LiveSnapshot = { ...source, revision, blocks: [...source.blocks, { type: "tool", id: "show" + revision, status: "completed",
      at: Date.now(), details: [{ type: "media", via: "show", files: [{ path, digest: sha256 }] }] }] }
    advancePrefix(source, next, source.blocks.length)
    source = next
  }
  const list = async (busy: boolean) => {
    row = { ...row, busy: busy || undefined, ...kind === "Thread" && { displayRevision: source.revision }, activity: Date.now(),
      revision: `${source.revision} ${busy} ${Date.now()}` }
    cache.update(row)
    for (let i = 0; i < 30; i++) await advance(500)
    const { base } = (await capture(cache, row))!.snapshot
    assert.equal(base?.total, source.blocks.length)
    assert.equal(base?.entries.at(-1)?.id, source.blocks.at(-1)?.id)
  }
  await list(true)
  const first = { ...calls }
  for (let turn = 0; turn < 5; turn++) {
    if (change === "settles and works again") {
      append()
      await list(false)
      const { path, content } = shown(source.revision)
      assert.equal(cache.output(row, "desktop", path, () => undefined, undefined, true)?.contents, content, "a settled page still brings its files")
      const before = calls.unchanged
      await list(false)
      assert.equal(calls.unchanged - before, kind === "Fin" ? 1 : 0)
    } else {
      if (change === "has only its Fins change") source = { ...source, nativeAgents: { limited: false, agents: finAgents([listed()]) } }
      await list(true)
    }
    append()
    await list(true)
  }
  t.diagnostic(JSON.stringify({ first, again: { heads: calls.heads - first.heads, earlier: calls.earlier - first.earlier, bytes: calls.bytes - first.bytes } }))
  assert.equal(calls.earlier, first.earlier)
})

test("streaming backfill uses the overtaken head's token without confirming access or publishing a roster", async t => {
  const advance = clock(t)
  const row = { ...listed(), live: { epoch: "first", revision: 1 } }
  const source = { ...snapshot(row, 240), nativeAgents: { limited: false, agents: [] } }
  const owner = new LiveHistoryReader()
  const head = Promise.withResolvers<void>()
  const older = Promise.withResolvers<void>()
  const calls: string[] = []
  let rosters = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    roster: () => rosters++,
    read: async (key, input) => {
      calls.push(input.kind)
      const frame = await owner.read(key.conversation, input, async () => source)
      await (input.kind === "snapshot" ? head : older).promise
      return frame
    },
  })
  cache.update(row)
  await advance()
  cache.update({ ...row, live: { epoch: "first", revision: 2 } })
  head.resolve()
  await turn()
  await advance(500)
  const newer = { ...row, live: { epoch: "first", revision: 3 } }
  cache.update(newer)
  older.resolve()
  await turn()
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "earlier"])
  const saved = await capture(cache, row)
  assert.equal(saved?.snapshot.base?.total, 160)
  assert.equal(rosters, 0)
  assert.equal(await cache.capture(newer, { conversationId: row.conversation, harness: row.harness,
    createdAt: row.activity, waiting: [], waitingChanges: 0 }, true), null)
  cache.update({ ...newer, online: false })
  await advance(30_000)
  assert.equal(calls.length, 2)
})

for (const relisted of [false, true]) for (const fence of ["account", "remove", "revoke", "relist", "quiet", "foreground", "refusal", "expired"] as const)
  test(`streaming backfill respects ${fence} during an older read${relisted ? " after relisted live progress" : ""}`, async t => {
    const advance = clock(t)
    const row = { ...listed(), busy: true as const, displayRevision: 1, live: { epoch: "first", revision: 1 } }
    const source = snapshot(row, 241)
    const owner = new LiveHistoryReader()
    const pending = Promise.withResolvers<void>()
    let older: AbortSignal | undefined
    let calls = 0
    const cache = open(t, folder(t), {
      authorized: () => true,
      read: async (key, input, signal) => {
        calls++
        if (input.kind === "earlier") {
          older = signal
          await pending.promise
          if (fence === "refusal") throw new Error("This conversation is no longer shared by this device.")
          if (fence === "expired") owner.released(key.conversation)
        }
        return owner.read(key.conversation, input, async () => source)
      },
    })
    cache.update(row)
    await advance()
    await advance(500)
    assert.ok(older)
    const live = { ...row, live: { epoch: "first", revision: 2 } }
    cache.update(live)
    const next = relisted ? { ...live, displayRevision: 2, revision: "progress" } : live
    if (relisted) cache.update(next)
    assert.equal(older.aborted, false)
    if (fence === "account") cache.account("other")
    if (fence === "remove") cache.remove(row)
    if (fence === "revoke") cache.revoke(row.device)
    if (fence === "relist") cache.update({ ...next, revision: "changed" })
    if (fence === "quiet") cache.update({ ...next, online: false })
    if (fence === "foreground") cache.observe(next, owner.capture({ ...snapshot(row), revision: 2 }), cache.beginRead())
    pending.resolve()
    await turn()
    await advance(500)
    assert.equal(older.aborted, fence !== "expired")
    assert.equal(calls, 2)
    assert.equal((await capture(cache, row))?.snapshot.base?.total,
      fence === "relist" || fence === "quiet" || fence === "expired" ? PAGE_ITEMS : fence === "foreground" ? 1 : undefined)
    if (fence === "refusal") assert.equal(cache.refusal(row), "sharing")
  })

test("streaming backfill cannot resume an overtaken Fin cursor after suspension", async t => {
  const advance = clock(t)
  const row = { ...listed(), parent: listed(), proof: { compact: "a".repeat(64), total: 102 },
    live: { epoch: "first", revision: 1 } }
  const owner = new LiveHistoryReader()
  let source = snapshot(row, 160)
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      calls.push(input.kind)
      return owner.read(key.conversation, input, async () => source)
    },
  })
  cache.update(row)
  await advance()
  source = { ...snapshot(row), revision: 2 }
  const next = { ...row, live: { epoch: "first", revision: 2 } }
  cache.update(next)
  cache.suspend(next)
  assert.equal(await capture(cache, next), null)
  cache.update(next)
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "snapshot"])
  assert.equal((await capture(cache, next))?.snapshot.base?.total, 1)
})

test("a withdrawal on a streaming backfill head beats an intervening live update", async t => {
  const advance = clock(t)
  const row = { ...listed(), live: { epoch: "first", revision: 1 } }
  const owner = new LiveHistoryReader()
  const pending = Promise.withResolvers<void>()
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async () => {
      await pending.promise
      throw new Error("This conversation is no longer shared by this device.")
    },
  })
  cache.update(row)
  cache.observe(row, owner.capture(snapshot(row)), cache.beginRead())
  await advance()
  assert.ok(await capture(cache, row))
  cache.update({ ...row, live: { epoch: "first", revision: 2 } })
  await advance(500)
  cache.update({ ...row, live: { epoch: "first", revision: 3 } })
  pending.resolve()
  await turn()
  assert.equal(cache.refusal(row), "sharing")
  assert.equal(await capture(cache, row), null)
})

test("an active Thread gets an older turn during a large Shiver restore", async t => {
  const advance = clock(t)
  const path = folder(t)
  const root = listed()
  const children = Array.from({ length: 186 }, listed)
  const agents = finAgents(children).map(agent => ({ ...agent, startedAt: Date.now(), observedAt: Date.now() }))
  const at = new Date().toISOString()
  let listing: ListedSession = {
    thread: root.thread, session: root.session, conversation: root.conversation, harness: root.harness,
    createdAt: at, activityAt: at, listedAt: at, generation: 1, displayRevision: 258732, state: "working",
    runsOn: { kind: "device", deviceId: root.device }, fins: children.slice(0, 100).map(child => ({
      thread: child.thread, name: "Fin", startedAt: at, harness: child.harness, state: { kind: "idle" as const },
    })),
  }
  let source: LiveSnapshot = { ...snapshot(root, 21482), revision: 258732, nativeAgents: { limited: false, agents },
    base: { ref: { harness: root.harness, path: "base", nativeId: "base" },
      entries: snapshot(root, 1076).blocks, start: 0, total: 1076, hasEarlier: false } }
  const owner = new LiveHistoryReader()
  const childSources = new Map(children.map((row, i) => [row.conversation, snapshot(row, i < 49 ? 1 : i < 79 ? 81 : 481)]))
  const current = (): PeerReadingRow => ({ ...root, activity: Date.parse(listing.activityAt), revision: listing.listedAt,
    displayRevision: listing.displayRevision, busy: listing.state === "working" || undefined,
    live: { epoch: "first", revision: source.revision } })
  // Restore the first page of 150 Fins, including 49 complete copies.
  const seed = new PeerReadingStore(path)
  let seeded = 0
  const prior = new PeerFinIndex(() => {}, () => {}, {
    remove: () => assert.fail("unexpected removal"),
    update: row => {
      if (++seeded <= 150) seed.save(readingId(row), row, peerSnapshot(row, owner.capture(childSources.get(row.conversation)!))!, Date.now())
    },
  })
  prior.record(root.account, listing, peerSnapshot(current(), owner.capture(source))!.roster!, true)
  seed.close()
  assert.equal(seeded, 186)
  const counts = { heads: 0, older: 0, fins: 0, expired: 0, aborted: 0 }
  const turns: number[] = []
  const start = Date.now()
  const cache = open(t, path, {
    authorized: key => key.thread === root.thread || !!index.get(root.account, listing, key.thread),
    roster: (_, locations) => index.record(root.account, listing, locations, true),
    read: async (key, input, signal) => {
      const parent = key.thread === root.thread
      if (!parent) counts.fins++
      else if (input.kind === "snapshot") counts.heads++
      else {
        counts.older++
        turns.push(Date.now() - start)
      }
      try {
        const frame = await owner.read(key.conversation, input, async () => parent ? source : childSources.get(key.conversation)!)
        await new Promise(resolve => setTimeout(resolve, 600))
        if (signal.aborted) counts.aborted++
        return frame
      } catch (error) {
        counts.expired++
        throw error
      }
    },
  })
  const index = new PeerFinIndex(() => {}, () => {}, cache)
  const saved = SavedFinRoutes.parse(prior.stored())
  index.restore(saved)
  cache.retain([root, ...saved.routes])
  index.reconcile(root.account, () => listing, () => true)
  cache.update(current())
  const foreground = () => {
    const resume = cache.deferHead(root)
    cache.observe(current(), owner.capture(source), cache.beginRead())
    resume?.()
  }
  foreground()
  await advance()
  const db = new DatabaseSync(join(path, "peer-reading.db"), { readOnly: true })
  cleanup(t).defer(() => db.close())
  const id = readingId(root)
  const head = db.prepare("SELECT pages,total,version,blocks,base,bounded FROM copies WHERE id=?")
  const status = () => ({ ...head.get(id), ...db.prepare("SELECT count(*) AS copies,sum(complete) AS complete FROM copies").get() })
  const initial = status()
  assert.deepEqual(initial, { pages: 1, total: 80, version: 258732, blocks: 21402, base: 1076, bounded: 0, copies: 151, complete: 49 })
  const relist = (state: ListedSession["state"], activityAt = listing.activityAt) => {
    listing = { ...listing, listedAt: new Date().toISOString(), activityAt, displayRevision: source.revision, state }
    index.reconcile(root.account, () => listing, () => true)
    cache.update(current())
  }
  let deeper = 0
  for (let tick = 1; tick <= 2450; tick++) {
    if (tick % 45 === 0) {
      source = { ...source, revision: source.revision + 1, blocks: source.blocks.with(-1, { type: "text", text: String(tick) }) }
      cache.update(current())
    }
    // First recheck unchanged overflow Fins. A later activity change needs new owner proof.
    if (tick % 600 === 0) relist("working")
    if (tick === 2100) relist("working", new Date().toISOString())
    if (tick === 1230) foreground()
    await advance(100)
    if (tick % 10 === 0 && Number(head.get(id)?.pages) > 1) deeper++
  }
  t.diagnostic(JSON.stringify({ initial, active: status(), deeper, counts, turns }))
  assert.ok(deeper > 0 && turns.length >= 2)
  assert.ok(counts.heads <= 25)
  assert.ok(counts.fins > 300)
  assert.equal(counts.expired, 0)
  relist("idle")
  const idle = Date.now()
  let finishedMs: number | undefined
  for (let n = 0; n < 1800; n++) {
    await advance(650)
    if (!finishedMs && head.get(id)?.base === 0) finishedMs = Date.now() - idle
  }
  assert.ok(Number(head.get(id)?.pages) > 64)
  for (let n = 0; n < 500 && !finishedMs; n++) {
    await advance(650)
    if (head.get(id)?.base === 0) finishedMs = Date.now() - idle
  }
  const settled = status()
  t.diagnostic(JSON.stringify({ settled, counts, finishedMs }))
  assert.equal(settled.version, source.revision)
  assert.equal(settled.complete, 187)
  assert.equal(settled.pages, Math.ceil((source.blocks.length + source.base!.total) / PAGE_ITEMS))
  assert.deepEqual([settled.blocks, settled.base, settled.bounded], [0, 0, 0])
})

test("missed turns keep their order across fresh heads and alternate with ordinary backfill", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const rows = [listed(), listed(), listed()]
  const older: number[][] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      const i = rows.findIndex(row => row.conversation === key.conversation)
      if (input.kind === "earlier") older.push([i, input.before.blocks])
      return owner.read(key.conversation, input, async () => snapshot(rows[i]!, 161))
    },
  })
  for (const row of rows) cache.update(row)
  for (let i = 0; i < rows.length; i++) await advance(500)
  // The last row keeps its old cursor. The others receive new heads in reverse order.
  for (const i of [1, 0]) {
    const row = rows[i]!
    owner.released(row.conversation)
    const next = { ...row, revision: "new" }
    cache.update(next)
    cache.observe(next, owner.capture({ ...snapshot(row, 81), revision: 2 }), cache.beginRead())
    await advance()
  }
  for (let i = 0; i < rows.length; i++) await advance(500)
  assert.deepEqual(older, [[0, 1], [2, 81], [1, 1]])
  assert.equal((await capture(cache, rows[0]!))?.snapshot.base?.total, 81)
  assert.equal((await capture(cache, rows[1]!))?.snapshot.base?.total, 81)
})

test("relisted live progress can finish a dispatched older page only on its original snapshot", async t => {
  const advance = clock(t)
  const row = { ...listed(), busy: true as const, displayRevision: 1, live: { epoch: "first", revision: 1 } }
  const owner = new LiveHistoryReader()
  const pending = Promise.withResolvers<void>()
  const calls: string[] = []
  let source = snapshot(row, 241)
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      calls.push(input.kind)
      const frame = await owner.read(key.conversation, input, async () => source)
      if (input.kind === "earlier") await pending.promise
      return frame
    },
  })
  cache.update(row)
  await advance()
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "earlier"])
  // The edit is invisible on the newest page. It must never inherit the older answer.
  source = { ...source, revision: 2, blocks: source.blocks.with(-81, { type: "text", text: "edited" }) }
  const live = { ...row, live: { epoch: "first", revision: 2 } }
  cache.update(live)
  const relisted = { ...live, revision: "new listing", displayRevision: 2 }
  cache.update(relisted)
  pending.resolve()
  await advance(1000)
  const view = { conversationId: row.conversation, harness: row.harness, createdAt: row.activity, waiting: [], waitingChanges: 0 }
  assert.equal(await cache.capture(relisted, view, true), null)
  const prior = await cache.capture(relisted, view)
  assert.equal(prior?.journal.revision, 1)
  assert.equal(prior.snapshot.base?.total, 160)
  assert.deepEqual((await prior.source.page(80, 1))?.entries, [{ type: "text", id: "160", text: "line 160" }])
  await advance(8000)
  assert.deepEqual(calls, ["snapshot", "earlier"])
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot"])
  assert.equal(await prior.source.page(80, 1), null)
  assert.equal((await capture(cache, relisted))?.snapshot.base?.total, 80)
  await advance(500)
  const current = await cache.capture(relisted, view)
  assert.equal(current?.journal.revision, 2)
  assert.deepEqual((await current.source.page(80, 1))?.entries, [{ type: "text", text: "edited" }])
})

test("a second viewer cannot append an older answer after the same saved view advanced", async t => {
  const path = folder(t)
  const row = listed()
  const source = snapshot(row, 241)
  const owner = new LiveHistoryReader()
  const read = (input: LiveHistoryRead) => owner.read(row.conversation, input, async () => source)
  const first = await peerPage(row, undefined, read)
  assert.ok(first?.next)
  const a = new PeerReadingStore(path)
  const b = new PeerReadingStore(path)
  cleanup(t).defer(() => { b.close(); a.close() })
  const id = readingId(row)
  const saved = a.save(id, row, first, Date.now())!
  const older = await peerPage(row, first.next, read)
  assert.ok(older?.next)
  const earlier = { stamp: saved.stamp, input: first.next }
  assert.ok(b.save(id, row, older, Date.now(), earlier))
  assert.equal(a.save(id, row, older, Date.now(), earlier), undefined)
  assert.equal(a.head(id)?.total, 160)
})

for (const change of ["withdrawal", "shorter replacement"])
  test(`a growing head respects a concurrent ${change} during the disk check`, async t => {
    const path = folder(t)
    const row = listed()
    const id = readingId(row)
    const a = new PeerReadingStore(path)
    const b = new PeerReadingStore(path)
    cleanup(t).defer(() => { b.close(); a.close() })
    const owner = new LiveHistoryReader()
    const page = async (length: number, revision: number) => {
      const source = { ...snapshot(row, length), revision }
      const value = await peerPage(row, undefined, input => owner.read(row.conversation, input, async () => source))
      assert.ok(value)
      return value
    }
    const saved = a.save(id, row, await page(241, 1), Date.now())
    assert.ok(saved?.headBytes)
    const growing = await page(242, 2)
    const latest = await page(12, 3)
    t.mock.method(a, "room", () => {
      if (change === "withdrawal") b.retire(id)
      else assert.ok(b.save(id, row, latest, Date.now()))
      return true
    }, { times: 1 })
    const prefix = { stamp: saved.stamp, pages: saved.pages, headBytes: saved.headBytes, displaced: 1 }
    assert.equal(a.save(id, row, growing, Date.now(), undefined, undefined, undefined, prefix), undefined)
    if (change === "withdrawal") assert.equal(a.head(id), undefined)
    else {
      assert.equal(a.head(id)?.version, 3)
      assert.equal(a.head(id)?.total, 12)
    }
  })

for (const fence of ["Fin", "epoch", "unwatched", "part", "grant", "second report"] as const)
  test(`relisted live progress discards an uncertain page on ${fence}`, async t => {
    const advance = clock(t)
    const row: PeerReadingRow = { ...listed(), busy: true, displayRevision: 1, live: { epoch: "first", revision: 1 },
      ...fence === "Fin" && { parent: listed() } }
    const owner = new LiveHistoryReader()
    const source = snapshot(row, 241)
    const pending = Promise.withResolvers<void>()
    let allowed = true
    let signal: AbortSignal | undefined
    const calls: string[] = []
    const cache = open(t, folder(t), {
      authorized: () => allowed,
      read: async (key, input, abort) => {
        calls.push(input.kind)
        const frame = await owner.read(key.conversation, input, async () => source)
        if (input.kind === "earlier") {
          signal = abort
          await pending.promise
          if (fence === "part") return { ...frame, data: frame.data.slice(0, 20), next: 20 }
        }
        return frame
      },
    })
    cache.update(row)
    await advance()
    await advance(500)
    assert.ok(signal)
    const live = { ...row, live: { epoch: "first", revision: 2 } }
    cache.update(live)
    const report = { ...live, revision: "progress", displayRevision: fence === "unwatched" ? 3 : 2 }
    cache.update(report)
    if (fence === "grant") allowed = false
    if (fence === "epoch") cache.update({ ...report, live: { epoch: "new", revision: 1 } })
    if (fence === "second report") {
      const next = { ...report, live: { epoch: "first", revision: 3 } }
      cache.update(next)
      cache.update({ ...next, revision: "more progress", displayRevision: 3 })
    }
    pending.resolve()
    await advance(500)
    assert.deepEqual(calls, ["snapshot", "earlier"])
    if (fence === "grant") assert.equal(await capture(cache, row), null)
    else assert.equal(signal.aborted, true)
    allowed = true
    assert.equal((await capture(cache, row))?.snapshot.base?.total, 80)
  })

for (const added of [0, 1]) for (const change of ["head", "revision", "first stream", "first stream after restart",
  "hidden", "untracked", "base", "epoch", "unknown", "old owner",
  "wrong token", "restart", "refused", "grant", "mask", "skipped commit", "paged", "concurrent", "gap", "expired"] as const)
  test(`owner-certified prefix with ${change}${added ? " and an append" : ""}`, async t => {
    const advance = clock(t)
    const path = folder(t)
    const host = new HostStopping()
    let mask = {}
    host.masked = text => text
    host.maskVersion = () => mask
    const lines = viewerLog(t)
    const firstStream = change === "first stream" || change === "first stream after restart"
    const row = { ...listed(), busy: true as const, displayRevision: 1, live: firstStream ? undefined : { epoch: "first", revision: 1 } }
    let source = snapshot(row, 521)
    const owner = new LiveHistoryReader()
    const calls: LiveHistoryRead[] = []
    let grant = "one"
    const options: PeerReadingOptions = {
      folder: path, authorized: () => true, enrollment: () => grant,
      read: async (key, input) => {
        calls.push(input)
        const request = change === "old owner" && input.kind === "snapshot" ? { ...input, prefix: undefined } : input
        const reply = await owner.read(key.conversation, request, async () => source, undefined, undefined, undefined, undefined, "scope")
        if (change === "wrong token" && reply.prefix?.prior) reply.prefix.token = randomUUID()
        if (change === "wrong token" && reply.shift) reply.shift[0] = randomUUID()
        return reply
      },
    }
    await host.run(async () => {
      let cache = open(t, path, options)
      cache.update(row)
      await advance()
      await advance(500)
      const old = await capture(cache, row)
      assert.equal(old?.snapshot.base?.total, 160)
      assert.equal(calls.length, 2)
      const file = "/tmp/example.md"
      if (change === "head") {
        cache.output(row, grant, file, () => row, JSON.stringify({ path: file, contents: "example", size: 7, binary: false, truncated: false,
          generatedSha256: createHash("sha256").update("example").digest("hex") }))
        assert.equal(cache.output(row, grant, file, () => row)?.contents, "example")
      }
      if (change === "restart") {
        cache.close()
        cache = open(t, path, options)
      }
      if (change === "concurrent") {
        const store = new PeerReadingStore(path)
        cleanup(t).defer(() => store.close())
        const id = readingId(row)
        const held = store.head(id)!
        const earlier = calls[1]
        assert.ok(earlier?.kind === "earlier")
        const input = { ...earlier, before: { blocks: held.blocks, base: held.base } }
        const page = await peerPage(row, input, part => owner.read(row.conversation, part, async () => source))
        assert.ok(page && store.save(id, row, page, Date.now(), { stamp: held.stamp, input }))
      }
      if (change === "grant") grant = "two"
      if (change === "mask") mask = {}
      if (change === "gap") cache.reconnect(row.device)
      if (change === "refused") cache.refused(row, "sharing")
      if (change === "paged") owner.paged(row.conversation)
      const blocks = source.blocks
      source = { ...source, revision: 2 }
      if (change === "base") source.baseCoveredBlocks = 1
      if (change === "epoch" || change === "first stream after restart") source.epoch = "second"
      if (change === "head" || change === "untracked" || change === "hidden")
        source.blocks = blocks.with(change === "hidden" ? -81 : -1, { type: "text", text: "edited" })
      if (added) source.blocks = [...source.blocks, { type: "text", text: "append" }]
      if (change !== "untracked" && change !== "skipped commit") advancePrefix({ blocks, revision: 1 }, source, changedEntryStart(blocks, source.blocks))
      const next = { ...row, revision: "two", displayRevision: change === "unknown" ? undefined : 2,
        live: { epoch: source.epoch!, revision: 2 } }
      cache.update(next)
      await advance(change === "expired" ? 610_000 : 9500)
      const view = await capture(cache, next)
      if (change === "concurrent" || change === "hidden" || change === "wrong token")
        assert.equal(lines.find(line => line.previousPages === (change === "concurrent" ? 3 : 2) && line.pages === 1)?.resetCause,
          change === "concurrent" ? "resetStore" : change === "hidden" ? "resetUnconfirmed" : "resetViewer")
      const verified = change === "head" || change === "revision" || change === "first stream"
      if (firstStream) {
        const earlier = calls[1], request = calls.at(-1)
        assert.ok(earlier?.kind === "earlier" && request?.kind === "snapshot")
        assert.equal(request.prefix, verified ? earlier.token : true)
      }
      assert.equal(view?.snapshot.base?.total, verified ? 160 + added : 80)
      assert.equal(await old.source.page(80, 1), null)
      assert.deepEqual(calls.map(call => call.kind), ["snapshot", "earlier", "snapshot"])
      if (verified) {
        assert.ok(view)
        assert.equal(cache.output(next, grant, file, () => next), undefined)
        assert.deepEqual((await view.source.page(80, 1))?.entries, [{ type: "text", id: "440", text: "line 440" }])
        if (change === "head") assert.deepEqual((await view.source.page(160, 1))?.entries, [{ type: "text", text: "edited" }])
        await advance(500)
        assert.equal((await capture(cache, next))?.snapshot.base?.total, 240 + added)
        const prior = calls[1], current = calls.at(-1)
        assert.ok(prior?.kind === "earlier" && current?.kind === "earlier")
        assert.notEqual(prior.token, current.token)
        assert.equal(current.before.blocks, 361)
      }
    })
  })

// A busy Fin's listing carries no display revision and its row names a parent.
// Both used to keep it from asking for the owner's proof, so every new head
// started a fresh copy and read every earlier page again.
for (const kind of ["Thread", "Fin"] as const)
  test(`a busy ${kind} keeps its earlier pages across appends without reading them again`, async t => {
    const advance = clock(t)
    const lines = viewerLog(t)
    const root = listed()
    const parent = { thread: randomUUID(), session: randomUUID(), conversation: randomUUID() }
    let source = snapshot(root, 521)
    const current = (): PeerReadingRow => ({ ...root, busy: true, revision: String(source.revision),
      ...kind === "Fin" ? { parent } : { displayRevision: source.revision } })
    const calls: LiveHistoryRead[] = []
    let bytes = 0
    const cache = open(t, folder(t), {
      enrollment: () => "viewer", authorized: () => true,
      read: async (key, input) => {
        calls.push(input)
        const frame = await owner.read(key.conversation, input, async () => source, undefined, undefined, undefined, undefined, "grant")
        bytes += Buffer.byteLength(frame.data)
        return frame
      },
    })
    const owner = new LiveHistoryReader()
    cache.update(current())
    for (let i = 0; i < 20; i++) await advance(500)
    assert.equal((await capture(cache, current()))?.snapshot.base?.total, 521)
    const backfill = { calls: calls.length, bytes }
    for (let i = 0; i < 5; i++) {
      const previous = source
      source = { ...previous, revision: previous.revision + 1,
        blocks: [...previous.blocks, { type: "text", id: String(previous.blocks.length), text: "append " + i }] }
      advancePrefix(previous, source, changedEntryStart(previous.blocks, source.blocks))
      cache.update(current())
      for (let step = 0; step < 20; step++) await advance(500)
    }
    const heads = calls.slice(backfill.calls)
    assert.deepEqual(heads.map(call => call.kind), Array(5).fill("snapshot"))
    assert.ok(heads.every(call => call.kind === "snapshot" && call.prefix !== undefined && call.prefix !== true))
    assert.equal((await capture(cache, current()))?.snapshot.base?.total, 526)
    assert.equal(lines.filter(line => line.resetCause).length, 0)
    // One head page per revision instead of the whole copy again.
    assert.ok(bytes - backfill.bytes < backfill.bytes)
  })

// A Fin's listing changes whenever its parent's roster is seen again, mostly with
// the same transcript. Its head used to come back in full only to be reused.
for (const older of [false, true])
  test(`a relisted Fin with an unchanged head ${older ? "reads it in full from an owner that ignores the view" : "gets only \"unchanged\""}`, async t => {
    const advance = clock(t)
    const root = listed()
    const parent = { thread: randomUUID(), session: randomUUID(), conversation: randomUUID() }
    let source = snapshot(root, 241)
    let listing = 0
    const current = (): PeerReadingRow => ({ ...root, parent, revision: String(++listing) })
    const calls: LiveHistoryRead[] = []
    const replies: number[] = []
    const owner = new LiveHistoryReader()
    const cache = open(t, folder(t), {
      enrollment: () => "viewer", authorized: () => true,
      read: async (key, input) => {
        calls.push(input)
        const request = older && input.kind === "snapshot" ? LiveHistoryReadSchema.parse({ ...input, ifCurrent: undefined, epoch: undefined }) : input
        const frame = await owner.read(key.conversation, request, async () => source, undefined, undefined, undefined, undefined, "grant")
        replies.push(Buffer.byteLength(frame.data))
        return frame
      },
    })
    const settle = async () => { for (let i = 0; i < 30; i++) await advance(500) }
    const heads = () => calls.flatMap((call, i) => call.kind === "snapshot" ? [{ call, bytes: replies[i]! }] : [])
    // The listing changes before backfill finishes: the copy has one page.
    cache.update(current())
    await advance()
    cache.update(current())
    await settle()
    const [first, second] = heads()
    assert.ok(first && second)
    assert.equal(first.call.kind === "snapshot" && first.call.ifCurrent, undefined)
    if (older) assert.ok(second.bytes > 1_000)
    else {
      assert.ok(second.call.kind === "snapshot" && second.call.ifCurrent?.revision === 1)
      assert.ok(second.bytes < 200, `an unchanged head took ${second.bytes} bytes`)
    }
    // Backfill resumed at the saved cursor rather than starting again.
    assert.equal(calls.filter(call => call.kind === "earlier").length, 3)
    assert.equal((await capture(cache, current()))?.snapshot.base?.total, 241)
    // A complete copy stays complete, and a real change still comes in full.
    cache.update(current())
    await settle()
    assert.equal(heads().length, 3)
    assert.equal(older ? heads()[2]!.bytes > 1_000 : heads()[2]!.bytes < 200, true)
    source = { ...source, revision: 2, blocks: [...source.blocks, { type: "text", id: "241", text: "line 241" }] }
    cache.update(current())
    await settle()
    assert.ok(heads()[3]!.bytes > 1_000)
    assert.equal((await capture(cache, current()))?.snapshot.base?.total, 242)
  })

// Long agent answers fill the owner's character budget before a page reaches its
// entry limit. A certified head used to keep the earlier pages only when both the
// old and the new head held PAGE_ITEMS entries.
for (const scenario of ["short old head", "short new head", "both heads short", "short head growing in place"] as const)
  test(`a certified ${scenario} keeps the earlier pages and their exact text`, async t => {
    const advance = clock(t)
    const lines = viewerLog(t)
    const root = listed()
    const text = (id: number, size: number) => ({ type: "text" as const, id: String(id), text: String(id).padEnd(size, ".") })
    const sized = (from: number, count: number, size: number) => Array.from({ length: count }, (_, i) => text(from + i, size))
    // Old head: 80 entries of 2,000 characters fit; 3,000 each don't.
    const history = scenario === "short new head" ? sized(0, 300, 2000) : sized(0, 300, 3000)
    if (scenario === "short head growing in place") history.splice(240, 1, text(240, 150_000))
    let source = { ...snapshot(root, 0), blocks: history }
    const current = (): PeerReadingRow => ({ ...root, busy: true, displayRevision: source.revision, revision: String(source.revision) })
    const calls: LiveHistoryRead[] = []
    const heads: number[] = []
    const owner = new LiveHistoryReader()
    const cache = open(t, folder(t), {
      enrollment: () => "viewer", authorized: () => true,
      read: async (key, input) => {
        calls.push(input)
        const frame = await owner.read(key.conversation, input, async () => source, undefined, undefined, undefined, undefined, "grant")
        if (input.kind === "snapshot") heads.push(peerSnapshot(current(), JSON.parse(frame.data))?.entries.length ?? 0)
        return frame
      },
    })
    const verify = async () => {
      const view = await capture(cache, current())
      const total = view?.snapshot.base?.total
      assert.ok(view && total)
      const actual: string[] = []
      for (let end = total; end > 0;) {
        const part = await view.source.page(end, 57)
        assert.ok(part?.entries.length)
        actual.unshift(...part.entries.map(entry => entry.type === "text" ? entry.text : ""))
        end = part.start
      }
      assert.deepEqual(actual, source.blocks.map(block => block.type === "text" ? block.text : ""))
    }
    cache.update(current())
    for (let i = 0; i < 40; i++) await advance(500)
    await verify()
    const added = scenario === "short old head" ? sized(300, 30, 100) : scenario === "short new head" ? sized(300, 20, 4000)
      : scenario === "both heads short" ? sized(300, 5, 3000) : sized(300, 3, 100)
    const previous = source
    source = { ...previous, revision: 2, blocks: [...previous.blocks, ...added] }
    advancePrefix(previous, source, changedEntryStart(previous.blocks, source.blocks))
    const reads = calls.length
    cache.update(current())
    for (let i = 0; i < 20; i++) await advance(500)
    const [before, after] = [heads[0]!, heads.at(-1)!]
    assert.ok(scenario === "short new head" ? before === PAGE_ITEMS : before < PAGE_ITEMS, `old head ${before}`)
    assert.ok(scenario === "short old head" ? after === PAGE_ITEMS : after < PAGE_ITEMS, `new head ${after}`)
    if (scenario === "short head growing in place") assert.equal(after, before + added.length)
    assert.deepEqual(calls.slice(reads).map(call => call.kind), ["snapshot"])
    assert.equal(lines.filter(line => line.resetCause).length, 0)
    await verify()
  })

test("a growing owner saves displaced messages past 64 pages and continues at the exact cursor", async t => {
  const advance = clock(t)
  const path = folder(t)
  const root = listed()
  const owner = new LiveHistoryReader()
  const journal = new LiveJournal(path, root.conversation)
  cleanup(t).defer(() => journal.close())
  let source = snapshot(root, 6500)
  journal.commit(source)
  const current = (): PeerReadingRow => ({ ...root, busy: true, displayRevision: source.revision,
    revision: String(source.revision), live: { epoch: "first", revision: source.revision } })
  const calls: LiveHistoryRead[] = []
  let corrupt = false
  const cache = open(t, path, {
    enrollment: () => "viewer", authorized: () => true,
    read: async (key, input) => {
      calls.push(input)
      const frame = await owner.read(key.conversation, input, async () => source, undefined, undefined, undefined, undefined, "grant")
      if (corrupt && frame.shift) frame.shift[1]++
      return frame
    },
  })
  const db = new DatabaseSync(join(path, "peer-reading.db"))
  cleanup(t).defer(() => db.close())
  db.exec(`CREATE TABLE writes(n INTEGER); INSERT INTO writes VALUES(0);
    CREATE TRIGGER counted AFTER INSERT ON page_bodies BEGIN UPDATE writes SET n=n+1; END`)
  const count = () => Number(db.prepare("SELECT n FROM writes").get()?.n)
  const verify = async () => {
    const view = await capture(cache, current())
    const total = view?.snapshot.base?.total
    assert.ok(view && total)
    const held = db.prepare("SELECT pages,bytes,blocks,version FROM copies").get()!
    assert.equal(held.version, source.revision)
    assert.equal(held.blocks, source.blocks.length - total)
    assert.ok(Number(held.pages) >= Math.ceil(total / PAGE_ITEMS))
    assert.deepEqual({ ...db.prepare("SELECT count(*) AS pages,sum(length(cast(body AS blob))) AS bytes FROM pages").get() },
      { pages: held.pages, bytes: held.bytes })
    const actual: LiveSnapshot["blocks"] = []
    for (let end = total; end > 0;) {
      const part: CopyPage | null = await view.source.page(end, 57)
      assert.ok(part?.entries.length)
      assert.equal(part.start, end - part.entries.length)
      actual.unshift(...part.entries)
      end = part.start
    }
    // Independently project the current journal. A matching count cannot detect
    // a duplicate boundary block or a stale tool status.
    const fresh = new LiveHistoryReader()
    const expected: LiveSnapshot["blocks"] = []
    let earlier: Earlier | undefined
    while (expected.length < total) {
      const page = await peerPage(current(), earlier, input => fresh.read(root.conversation, input, async () => source))
      assert.ok(page?.entries.length)
      expected.unshift(...page.entries)
      earlier = page.next
      if (expected.length < total) assert.ok(earlier)
    }
    assert.deepEqual(actual, JSON.parse(JSON.stringify(expected.slice(-total))))
    return total
  }
  const commit = (blocks: LiveSnapshot["blocks"]) => {
    const previous = source
    source = { ...previous, blocks, revision: previous.revision + 1 }
    journal.commit(source, previous)
    advancePrefix(previous, source, changedEntryStart(previous.blocks, blocks))
    cache.update(current())
  }
  const append = async (n: number) => {
    const previous = await capture(cache, current())
    const writes = count()
    const from = source.blocks.length
    const more = Array.from({ length: n }, (_, i): LiveSnapshot["blocks"][number] => {
      const id = String(from + i)
      if (i % 3 === 0) return { type: "user", id, text: "request " + id }
      if (i % 3 === 1) return { type: "tool", id, name: "example", status: "completed", output: "data" }
      return { type: "text", id, text: "reply " + id }
    })
    const reads = calls.length
    commit([...source.blocks, ...more])
    await advance(10_000)
    assert.equal(calls.length, reads + 1)
    assert.equal(calls.at(-1)?.kind, "snapshot")
    assert.equal(await previous!.source.page(1, 1), null)
    assert.ok(count() - writes <= 2)
    return verify()
  }
  cache.update(current())
  await advance()
  assert.equal(await append(1), 81)
  assert.equal(await append(58), 139)
  await advance(500)
  const before = calls.at(-1)
  assert.ok(before?.kind === "earlier")
  assert.equal(before.before.blocks, 6420)
  assert.equal(await verify(), 219)
  assert.equal(await append(21), 240)
  for (let i = 0; i < 61; i++) await advance(500)
  assert.equal(await verify(), 5120)
  assert.equal(await append(6), 5126)
  assert.equal(await append(74), 5200)
  assert.equal(await append(80), 5280)
  for (let i = 0; i < 19; i++) await advance(500)
  assert.equal(await verify(), source.blocks.length)
  const full = source.blocks.length
  const reads = calls.length
  const inserts = count()
  for (let i = 0; i < 3; i++) {
    commit(source.blocks.with(-1, { type: "text", text: "streaming " + i }))
    await advance(10_000)
    assert.equal(await verify(), full)
    assert.equal(calls.length, reads + i + 1)
    assert.equal(count(), inserts)
  }
  assert.equal(await append(1), full + 1)
  assert.equal((await capture(cache, current()))?.snapshot.copy?.partial, undefined)
  assert.equal(await append(81), 80)
  for (let i = 0; i < 12; i++) await advance(1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM discarded").get()?.n, 0)
  await advance(500)
  // An edit at the first displaced position, even if undone before the next head,
  // invalidates the owner's proof for the whole intervening run.
  const old = source.blocks
  commit(old.with(-80, { type: "text", text: "changed" }))
  commit(old.slice())
  assert.equal(await append(2), 80)
  await advance(500)
  corrupt = true
  assert.equal(await append(2), 80)
})

for (const table of ["blocks", "base"] as const) for (const pressure of [
  "none", "captures", "paging", "captures and paging", "captures at paging", "edit before paging", "commit during paging", "untracked paging",
])
  test(`a repeat sweep of ${table} checks the journal proof under pressure from ${pressure}`, async t => {
    const advance = clock(t)
    const paging = pressure.includes("paging")
    const unsafe = pressure === "commit during paging" || pressure === "untracked paging" || pressure === "edit before paging"
    const lines = viewerLog(t)
    const reads: HostLogFields[] = []
    cleanup(t).defer(followHostLog(line => {
      if (line.scope === "history" && line.fields?.stage === "owner.read") reads.push(line.fields)
    }))
    const path = folder(t)
    const row = { ...listed(), busy: true as const, displayRevision: 1, live: { epoch: "first", revision: 1 } }
    const source = snapshot(row, 521)
    if (table === "base") source.base = { entries: snapshot(row, 100).blocks, start: 0, total: 100, hasEarlier: false,
      ref: { harness: row.harness, path: "base", nativeId: "base" } }
    // A large call in the saved span pushes a second long field outside
    // the warm tail. Paged tools may get new detail versions, which never
    // belong to a passive reading copy.
    const entries = source.base?.entries ?? source.blocks
    const index = table === "base" ? 1 : entries.length - 145
    entries[index] = { type: "text", text: "message ".repeat(96) }
    entries[index + 1] = { type: "tool", id: "large", name: "fixture", status: "completed", output: "x".repeat(WARM_CHARS + 1) }
    const journal = new LiveJournal(path, row.conversation)
    journal.commit(source)
    const resident = residentOf(source, journal)
    const owner = new LiveHistoryReader(undefined, undefined, undefined, () => resident.snapshot)
    const records = new LiveRecords({ root: path, appPath: path, driver: () => undefined, history: async () => null, emit() {} }, {
      busy: () => true, flush() {}, storageFailed() { assert.fail("fixture storage failed") }, loaded() {}, compact() {},
      paged: (id, evidence) => { notifications++; owner.paged(id, evidence) },
    })
    let notifications = 0
    records.add(resident)
    try {
      if (!paging) await records["pageOut"](resident)
      assert.equal(notifications, paging ? 0 : 1)
      const first = entries.slice()
      const calls: string[] = []
      const cache = open(t, path, { authorized: () => true, enrollment: () => "viewer", read: async (key, input, _, correlation) => {
        calls.push(input.kind)
        return withHostClient("gateway:desktop:viewer", () =>
          owner.read(key.conversation, input, async () => resident.snapshot, undefined, undefined, undefined, undefined, "scope"), true, correlation)
      } })
      cache.update(row)
      await advance()
      await advance(500)
      assert.equal((await capture(cache, row))?.snapshot.base?.total, 160)
      const commit = (blocks: LiveSnapshot["blocks"]) => {
        const previous = resident.snapshot
        const next = { ...previous, revision: previous.revision + 1, blocks }
        journal.commit(next, previous)
        resident.snapshot = resident.journalSnapshot = next
        advancePrefix(previous, next, changedEntryStart(previous.blocks, blocks))
        return next
      }
      if (pressure.includes("captures")) {
        // A window's captures leave a copy's view alone (`COPY_VIEWS`): another copy's push it out.
        for (let i = 0; i < 4; i++)
          owner.capture(commit(resident.snapshot.blocks.with(-1, { type: "text", text: "change " + i })), undefined, undefined, true)
        await turn()
        assert.deepEqual(owner.viewsOf(row.conversation).map(view => view.revision), [2, 3, 4, 5])
      }
      if (pressure === "edit before paging") commit(resident.snapshot.blocks.with(-120, { type: "text", text: "edited" }))
      if (pressure === "untracked paging") resident.snapshot = resident.journalSnapshot = { ...resident.snapshot }
      // Force the first yield between replacements, independent of CPU speed.
      const method = table === "base" ? "pageBase" : "pageBlocks"
      const page = journal[method].bind(journal)
      t.mock.method(journal, method, (rows: LiveSnapshot["blocks"], from: number, to: number) =>
        page(rows, from, from === 0 ? Math.min(index + 1, to) : to, Infinity))
      const sweeping = records["pageOut"](resident)
      if (pressure === "commit during paging") {
        assert.notEqual(entries[index], first[index])
        assert.equal(entries[index + 1], first[index + 1])
        commit(resident.snapshot.blocks.with(-1, { type: "text", text: "updated" }))
      }
      if (pressure === "untracked paging") {
        const head = await owner.read(row.conversation, { kind: "snapshot", passive: "peer", prefix: true },
          async () => resident.snapshot, undefined, undefined, undefined, undefined, "scope")
        assert.equal(head.prefix, undefined, "no proof while a partially unverified sweep is yielding")
      }
      await sweeping
      const after = resident.snapshot.base?.entries ?? resident.snapshot.blocks
      assert.equal(after[index] !== first[index], paging)
      assert.equal(after[index + 1] !== first[index + 1], paging)
      assert.deepEqual(after[index], first[index])
      assert.deepEqual(after[index + 1], first[index + 1])
      const next = pressure === "captures at paging" ? resident.snapshot :
        commit([...resident.snapshot.blocks, { type: "text", text: "appended" }])
      const updated = { ...row, displayRevision: next.revision, revision: "next", live: { epoch: "first", revision: next.revision } }
      cache.update(updated)
      await advance(9500)
      assert.deepEqual(calls, ["snapshot", "earlier", "snapshot"])
      const expected = unsafe ? 80 : pressure === "captures at paging" ? 160 : 161
      assert.equal((await capture(cache, updated))?.snapshot.base?.total, expected)
      assert.equal(notifications, 1)
      const head = lines.find(line => line.previousPages === 2 && line.page === "head")
      assert.ok(head?.correlationId)
      const proof = reads.find(read => read.correlationId === head.correlationId)
      if (pressure.includes("captures")) assert.equal(proof?.proofFrom, "replaced")
      if (unsafe) {
        assert.equal(head.resetCause, "resetUnconfirmed")
        assert.equal(proof?.proofMiss, pressure === "edit before paging" ? "changed" : "paged")
      } else if (paging) assert.equal(proof?.storageOnly, true)
      await advance(500)
      const saved = await capture(cache, updated)
      const count = expected + 80
      assert.equal(saved?.snapshot.base?.total, count)
      const fresh = new LiveHistoryReader()
      let earlier: Earlier | undefined
      const projected: LiveSnapshot["blocks"] = []
      while (projected.length < count) {
        const part = await peerPage(updated, earlier, input => fresh.read(row.conversation, input, async () => next))
        assert.ok(part?.next && part.entries.length)
        projected.unshift(...part.entries)
        earlier = part.next
      }
      const actual: LiveSnapshot["blocks"] = []
      for (let end = count; end > 0;) {
        const part: CopyPage | null = await saved!.source.page(end, 57)
        assert.ok(part?.entries.length)
        assert.equal(part.start + part.entries.length, end)
        actual.unshift(...part.entries)
        end = part.start
      }
      assert.deepEqual(actual, JSON.parse(JSON.stringify(projected.slice(-count))))
    } finally {
      await records.stop()
      await records.closeWrites()
      journal.close()
      await records.stopCheckpoints()
    }
  })

for (const same of [true, false])
  test(`a listing catching up to a ${same ? "matching" : "new"} owner token checks its own earlier pages`, async t => {
    const advance = clock(t)
    const path = folder(t)
    const row = { ...listed(), busy: true as const, displayRevision: 1, live: { epoch: "first", revision: 1 } }
    let owner = new LiveHistoryReader()
    let source = { ...snapshot(row, 521), revision: 2 }
    const calls: string[] = []
    const cache = open(t, path, { authorized: () => true, enrollment: () => "viewer", read: async (key, input) => {
      calls.push(input.kind)
      return owner.read(key.conversation, input, async () => source, undefined, undefined, undefined, undefined, "scope")
    } })
    cache.update(row)
    await advance()
    await advance(500)
    assert.equal((await capture(cache, row))?.snapshot.base?.total, 160)
    if (!same) owner = new LiveHistoryReader()
    const caught = { ...row, revision: "two", displayRevision: 2, live: { epoch: "first", revision: 2 } }
    cache.update(caught)
    await advance(9500)
    assert.equal((await capture(cache, caught))?.snapshot.base?.total, 160)
    const old = source
    source = { ...old, revision: 3, blocks: [...old.blocks, { type: "text", text: "appended" }] }
    advancePrefix(old, source, changedEntryStart(old.blocks, source.blocks))
    const next = { ...row, revision: "three", displayRevision: 3, live: { epoch: "first", revision: 3 } }
    cache.update(next)
    await advance(10_000)
    assert.deepEqual(calls, ["snapshot", "earlier", "snapshot", "snapshot"])
    assert.equal((await capture(cache, next))?.snapshot.base?.total, same ? 161 : 80)
  })

for (const change of ["exact", "ahead", "unconfirmed", "enrollment", "mask", "second report", "multipart", "withdrawn", "idle", "gap", "queued"] as const)
  test(`an unopened busy Thread handles a delayed listing with ${change} evidence`, async t => {
    const advance = clock(t)
    const lines = viewerLog(t)
    const path = folder(t)
    const owner = new LiveHistoryReader()
    const row = { ...listed(), busy: true as const, displayRevision: 1 }
    let source = { ...snapshot(row, 401), revision: 2 }
    const pending = Promise.withResolvers<void>()
    const calls: string[] = []
    let enrollment = "viewer"
    let mask = {}
    let authorized = true
    const host = new HostStopping()
    host.masked = text => text
    host.maskVersion = () => mask
    await host.run(async () => {
      const cache = open(t, path, {
        authorized: () => authorized, enrollment: () => enrollment,
        read: async (key, input) => {
          calls.push(input.kind)
          const frame = await owner.read(key.conversation, input, async () => source, undefined, undefined, undefined,
            undefined, change === "unconfirmed" ? undefined : "scope")
          if (input.kind === "earlier") {
            await pending.promise
            if (change === "multipart") return { ...frame, data: frame.data.slice(0, 20), next: 20 }
          }
          return frame
        },
      })
      cache.update(row)
      await advance()
      if (change !== "queued") await advance(500)
      const next = { ...row, revision: "two", displayRevision: change === "ahead" ? 3 : 2,
        busy: change === "idle" ? undefined : row.busy }
      cache.update(next)
      if (change === "second report") cache.update({ ...next, revision: "three", displayRevision: 3 })
      if (change === "enrollment") enrollment = "other"
      if (change === "mask") mask = {}
      if (change === "withdrawn") authorized = false
      if (change === "gap") cache.reconnect()
      pending.resolve()
      await advance(500)
      assert.deepEqual(calls, change === "queued" ? ["snapshot"] : ["snapshot", "earlier"])
      if (change === "withdrawn") assert.equal(await capture(cache, next), null)
      authorized = true
      const saved = await capture(cache, next)
      assert.equal(saved?.journal.revision, 2)
      assert.equal(saved.snapshot.base?.total, change === "exact" ? 160 : 80)
      if (change === "queued" || change === "ahead") {
        cache.close()
        const progress = lines.find(line => line.stage === "progress")
        assert.ok(progress)
        assert.deepEqual([progress.missed, progress.dispatchedEarlier, progress.supersededEarlier, progress.reset],
          change === "queued" ? [1, 0, 0, 0] : [0, 1, 1, 0])
      }
      if (change !== "exact") return
      const old = source
      source = { ...old, revision: 3, blocks: old.blocks.with(-1, { type: "text", text: "changed" }) }
      advancePrefix(old, source, changedEntryStart(old.blocks, source.blocks))
      const later = { ...next, revision: "three", displayRevision: 3 }
      cache.update(later)
      await advance(9000)
      assert.deepEqual(calls, ["snapshot", "earlier", "snapshot"])
      assert.equal((await capture(cache, later))?.snapshot.base?.total, 160)
      await advance(500)
      assert.equal((await capture(cache, later))?.snapshot.base?.total, 240)
      cache.close()
      const progress = lines.find(line => line.stage === "progress")
      assert.ok(progress)
      assert.deepEqual([progress.finishedEarlier, progress.savedEarlier, progress.priorAsked, progress.priorCovered],
        [1, 2, 1, 1])
    })
  })

for (const change of ["fixed", "append", "earlier edit", "writer", "refresh", "offline", "gap", "withdrawn", "refusal", "grant", "mask"] as const)
  test(`an unopened Thread missing two earlier turns competes with new Fins after ${change}`, async t => {
    const advance = clock(t)
    const lines = viewerLog(t)
    const path = folder(t)
    const owner = new LiveHistoryReader()
    const row = { ...listed(), busy: true as const }
    const fin = { ...listed(), parent: row }
    let source = snapshot(row, 521)
    const current = () => ({ ...row, revision: String(source.revision), displayRevision: source.revision })
    let authorized = true
    let enrollment = "viewer"
    let mask = {}
    const calls: string[] = []
    let token = ""
    const host = new HostStopping()
    host.masked = text => text
    host.maskVersion = () => mask
    await host.run(async () => {
      const cache = open(t, path, {
        authorized: key => key.thread === fin.thread || authorized, enrollment: () => enrollment,
        read: async (key, input) => {
          const child = key.thread === fin.thread
          calls.push(child ? "fin" : input.kind)
          if (input.kind === "earlier") assert.equal(input.token, token)
          const frame = await owner.read(key.conversation, input, async () => child ? snapshot(fin) : source,
            undefined, undefined, undefined, undefined, "scope")
          if (!child && input.kind === "snapshot") token = peerSnapshot(row, JSON.parse(frame.data))?.next?.token ?? ""
          return frame
        },
      })
      cache.update(current())
      await advance()
      const refresh = () => {
        const prior = source
        const block = { type: "text" as const, text: String(prior.revision) }
        const blocks = change === "append" ? [...prior.blocks, block]
          : prior.blocks.with(change === "earlier edit" ? -81 : -1, block)
        source = { ...prior, blocks, revision: prior.revision + 1 }
        advancePrefix(prior, source, changedEntryStart(prior.blocks, blocks))
        cache.update(current())
      }
      refresh()
      await advance(10_000)
      refresh()
      cache.update(fin)
      await advance(10_000)
      assert.deepEqual(calls, ["snapshot", "snapshot", "snapshot"])
      if (change === "writer") {
        const store = new PeerReadingStore(path)
        cleanup(t).defer(() => store.close())
        const id = readingId(row)
        const held = store.head(id)!
        const input: Earlier = { kind: "earlier", token, before: { blocks: held.blocks, base: held.base } }
        const page = await peerPage(row, input, part => owner.read(row.conversation, part, async () => source))
        assert.ok(page && store.save(id, current(), page, Date.now(), { stamp: held.stamp, input }))
      }
      if (change === "refresh") refresh()
      if (change === "offline") cache.update({ ...current(), online: false })
      if (change === "gap") cache.reconnect()
      if (change === "withdrawn") authorized = false
      if (change === "refusal") cache.refused(row, "sharing")
      if (change === "grant") enrollment = "other"
      if (change === "mask") mask = {}
      await advance(500)
      if (change !== "fixed" && change !== "append") {
        assert.deepEqual(calls.slice(3), ["fin"])
        cache.close()
        const progress = lines.find(line => line.stage === "progress")
        assert.ok(progress)
        if (change === "earlier edit") assert.equal(progress.noProof, 2)
        else {
          assert.equal(progress.selected, 3)
          assert.equal(progress.priorityDispatch, undefined)
          assert.equal(Number(progress.selectionLost) + Number(progress.selectionBlocked ?? 0), 3)
        }
        return
      }
      assert.deepEqual(calls.slice(3), ["earlier"])
      const total = (await capture(cache, current()))?.snapshot.base?.total
      assert.equal(total, change === "append" ? 162 : 160)
      refresh()
      await advance(500)
      assert.deepEqual(calls.slice(3), ["earlier", "fin"])
      cache.diagnostics.flush()
      const progress = lines.find(line => line.stage === "progress")
      assert.ok(progress)
      assert.deepEqual([progress.decisions, progress.selected, progress.continued, progress.priorityDispatch],
        [3, 3, 1, 1])
      await advance(9000)
      assert.equal((await capture(cache, current()))?.snapshot.base?.total, total + (change === "append" ? 1 : 0))
    })
  })

test("two busy Threads share expedited service and still yield to a Fin", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const parents = [listed(), listed()]
  const fin = { ...listed(), parent: parents[0] }
  const sources = parents.map(row => snapshot(row, 401))
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true, enrollment: () => "viewer",
    read: async (key, input) => {
      const index = parents.findIndex(row => row.thread === key.thread)
      calls.push(index < 0 ? "fin" : input.kind + index)
      return owner.read(key.conversation, input, async () => sources[index] ?? snapshot(fin), undefined, undefined,
        undefined, undefined, "scope")
    },
  })
  for (let revision = 1; revision <= 3; revision++) {
    parents.forEach((row, index) => {
      const old = sources[index]!
      if (revision > 1) {
        const source = { ...old, revision, blocks: old.blocks.with(-1, { type: "text" as const, text: String(revision) }) }
        advancePrefix(old, source, old.blocks.length - 1)
        sources[index] = source
      }
      cache.update({ ...row, busy: true, displayRevision: revision, revision: String(revision) })
    })
    if (revision === 3) cache.update(fin)
    await advance(10_000)
    await advance(500)
  }
  await advance(500)
  await advance(500)
  await advance(500)
  assert.deepEqual(calls, [
    "snapshot0", "earlier0", "snapshot1", "snapshot0", "snapshot0",
    "snapshot1", "fin", "earlier0", "earlier1",
  ])
})

for (const competition of ["ready", "live", "none", "withdrawn"] as const)
  test(`two interrupted passive heads yield once to eligible work with competition ${competition}`, async t => {
    const advance = clock(t)
    const row = { ...listed(), busy: true as const }
    const owner = new LiveHistoryReader()
    const child = { ...listed(), parent: row }
    let source = snapshot(row, 1201)
    const current = () => ({ ...row, revision: String(source.revision), displayRevision: source.revision,
      live: competition === "live" ? { epoch: "first", revision: source.revision } : undefined })
    const heads: number[] = []
    const fins: number[] = []
    let cancelled = 0
    const cache = open(t, folder(t), {
      authorized: key => key.thread === row.thread || competition !== "withdrawn",
      enrollment: () => "viewer",
      read: async (key, input, signal) => {
        const fin = key.thread === child.thread
        if (input.kind === "snapshot") (fin ? fins : heads).push(source.revision)
        const reply = await owner.read(key.conversation, input, async () => fin ? snapshot(child) : source,
          undefined, undefined, undefined, undefined, "scope")
        await new Promise<void>(resolve => setTimeout(resolve, 1000))
        if (signal.aborted && input.kind === "snapshot") cancelled++
        return reply
      },
    })
    cache.update(current())
    const refresh = () => {
      const prior = source
      const blocks = prior.blocks.with(-1, { type: "text" as const, text: "message " + prior.revision })
      source = { ...prior, revision: prior.revision + 1, blocks }
      advancePrefix(prior, source, blocks.length - 1)
      cache.update(current())
    }
    // The listing arrives just before each reply at the end of the
    // ten-second cooldown. Only the third read has a competitor.
    for (let round = 0; round < 6; round++) {
      if (round === 2 && competition !== "none") cache.update(child)
      for (let step = 0; step < 100; step++) {
        if (step === 9) refresh()
        await advance(100)
        await advance(0)
      }
      if (round === 1) assert.equal(await capture(cache, current()), null)
      if ((competition === "withdrawn" || competition === "none") && round === 2) {
        assert.deepEqual(heads, [1, 2, 3])
        assert.deepEqual(fins, [])
        return
      }
    }
    assert.deepEqual(fins, [3])
    assert.deepEqual(heads, [1, 2, 4, 5, 6, 7])
    assert.equal(cancelled, 2)
    const saved = await capture(cache, current())
    assert.equal(saved?.journal.revision, source.revision)
    assert.ok((saved?.snapshot.base?.total ?? 0) >= 320)
  })

test("an ordinary backfill turn lets the next fresh head recover one miss without monopolizing new Fin reads", async t => {
  const advance = clock(t)
  const owner = new LiveHistoryReader()
  const row = { ...listed(), busy: true as const }
  const other = listed()
  const fin = { ...listed(), parent: row }
  let source = snapshot(row, 401)
  const calls: string[] = []
  const cache = open(t, folder(t), {
    authorized: () => true, enrollment: () => "viewer",
    read: async (key, input) => {
      const parent = key.thread === row.thread
      const child = key.thread === fin.thread
      calls.push(parent ? input.kind : child ? "fin" : "other-" + input.kind)
      return owner.read(key.conversation, input, async () => parent ? source : snapshot(child ? fin : other, child ? 1 : 81),
        undefined, undefined, undefined, undefined, "scope")
    },
  })
  cache.update({ ...row, displayRevision: 1 })
  await advance()
  const blocks = source.blocks.with(-1, { type: "text", text: "updated" })
  const next = { ...source, revision: 2, blocks }
  advancePrefix(source, next, blocks.length - 1)
  source = next
  cache.update({ ...row, revision: "two", displayRevision: 2 })
  cache.update(other)
  await advance(500)
  await advance(500)
  cache.update(fin)
  await advance(9000)
  await advance(500)
  await advance(500)
  assert.deepEqual(calls, ["snapshot", "other-snapshot", "other-earlier", "snapshot", "earlier", "fin"])
})

for (const timing of ["carried", "advanced", "during head", "before slot", "foreground", "relisted", "due head", "mask", "revoke"] as const)
  test(`a live stamp does not spend or grant the earlier turn: ${timing}`, async t => {
    const advance = clock(t)
    const lines = viewerLog(t)
    const owner = new LiveHistoryReader()
    const row = { ...listed(), busy: true as const }
    const child = { ...listed(), parent: row }
    let source = snapshot(row, 721)
    let listing = 1
    let live = 1
    let authorized = true
    let mask = {}
    const current = () => ({ ...row, displayRevision: listing, revision: String(listing), live: { epoch: "first", revision: live } })
    const calls: string[] = []
    const reply = Promise.withResolvers<void>()
    const host = new HostStopping()
    host.masked = text => text
    host.maskVersion = () => mask
    await host.run(async () => {
      const cache = open(t, folder(t), {
        authorized: key => key.thread === child.thread || authorized, enrollment: () => "viewer",
        read: async (key, input) => {
          const fin = key.thread === child.thread
          calls.push(fin ? "fin" : input.kind)
          const frame = await owner.read(key.conversation, input, async () => fin ? snapshot(child) : source,
            undefined, undefined, undefined, undefined, "scope")
          if (!fin && timing === "during head" && calls.length === 3) await reply.promise
          return frame
        },
      })
      const change = (relist: boolean) => {
        const prior = source
        const blocks = prior.blocks.with(-1, { type: "text" as const, text: String(prior.revision) })
        source = { ...prior, blocks, revision: prior.revision + 1 }
        advancePrefix(prior, source, blocks.length - 1)
        if (timing !== "carried") live = source.revision
        if (relist) listing = source.revision
        cache.update(current())
      }
      cache.update(current())
      await advance()
      change(true)
      await advance(10_000)
      change(true)
      cache.update(child)
      await advance(10_000)
      if (timing === "during head" || timing === "before slot" || timing === "due head") change(false)
      reply.resolve()
      await advance()
      if (timing === "foreground") {
        const release = cache.deferHead(row)
        assert.ok(release)
        await advance(500)
        assert.deepEqual(calls.slice(3), ["fin"])
        cache.observe(current(), owner.capture(source), cache.beginRead())
        release()
        await advance()
        cache.diagnostics.flush()
        assert.equal(lines.find(line => line.stage === "progress")?.lostForeground, 1)
        return
      }
      if (timing === "relisted") change(true)
      if (timing === "mask") mask = {}
      if (timing === "revoke") authorized = false
      await advance(timing === "due head" ? 10_000 : 500)
      if (timing === "due head") {
        assert.deepEqual(calls.slice(3), ["snapshot"])
        cache.diagnostics.flush()
        const progress = lines.find(line => line.stage === "progress")
        assert.deepEqual([progress?.headBehindSelection, progress?.selectionLost, progress?.lostHead], [1, 3, 1])
        return
      }
      if (timing === "relisted" || timing === "mask" || timing === "revoke") {
        assert.deepEqual(calls.slice(3), ["fin"])
        return
      }
      assert.deepEqual(calls.slice(3), ["earlier"])
      const pinned = await capture(cache, current())
      assert.equal(pinned?.journal.revision, 3)
      assert.equal(pinned.snapshot.base?.total, 160)
      change(true)
      await advance(500)
      assert.deepEqual(calls.slice(3), ["earlier", "fin"])
      await advance(9000)
      const fresh = await capture(cache, current())
      assert.equal(fresh?.journal.revision, source.revision)
      assert.equal(fresh.snapshot.base?.total, 160)
      assert.equal(await pinned.source.page(160, 1), null)
      cache.diagnostics.flush()
      const progress = lines.find(line => line.stage === "progress")
      assert.ok(progress)
      assert.deepEqual([progress.selectedLive, progress.priorityDispatch, progress.savedEarlier, progress.reset], [4, 1, 1, 0])
      if (timing === "during head") assert.equal(progress.overtakenHead, 1)
      if (timing === "before slot") assert.equal(progress.headBehindSelection, 1)
    })
  })

test("active history earns repeated turns while new heads and a quiet Fin make progress", async t => {
  const advance = clock(t)
  const lines = viewerLog(t)
  const row = { ...listed(), busy: true as const, displayRevision: 1 }
  const quiet = { ...listed(), parent: row }
  const owner = new LiveHistoryReader()
  const source = snapshot(row, 6400)
  const calls: string[] = []
  const cache = open(t, folder(t), {
    enrollment: () => "viewer", authorized: () => true,
    read: async (key, input) => {
      const active = key.thread === row.thread
      calls.push(active ? input.kind : key.thread === quiet.thread ? "quiet" : "busy")
      return owner.read(key.conversation, input, async () => active ? source : snapshot({ ...row, ...key }),
        undefined, undefined, undefined, undefined, "scope")
    },
  })
  cache.update(row)
  cache.update(quiet)
  for (let i = 0; i < 80; i++) cache.update({ ...listed(), parent: row, busy: true })
  for (let i = 0; i < 60; i++) await advance(250)
  cache.diagnostics.flush()
  const totals = lines.at(-1)!
  const progress = lines.find(line => line.stage === "progress")!
  assert.equal(calls.length, 60)
  assert.equal(calls.filter(call => call === "busy").length, Number(totals.finHeads) - 1)
  assert.equal(calls.filter(call => call !== "earlier").indexOf("quiet"), 31)
  assert.ok(Number(totals.finHeads) >= 42)
  assert.ok(Number(totals.priorityDispatch) >= 10)
  assert.ok(Number(progress.shareWait) > 0)
  assert.equal(progress.entries, 80 * (Number(totals.savedEarlier) + 1))
  assert.equal(progress.reset, 0)
  assert.equal(progress.bounded, false)
  assert.equal(progress.complete, false)
})

test("the page clock overlaps transfers without borrowing a second device's byte allowance", async t => {
  const advance = clock(t)
  const rows = Array.from({ length: 6 }, (_, i) => ({ ...listed(), device: "device-" + i % 2 }))
  const owner = new LiveHistoryReader()
  const starts: number[] = []
  let paid = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      starts.push(Date.now())
      const source = snapshot(rows.find(row => row.thread === key.thread)!)
      source.blocks = [{ type: "text", text: "z".repeat(190_000) }]
      const frame = await owner.read(key.conversation, input, async () => source)
      paid += Math.ceil(Buffer.byteLength(frame.data) * 1000 / (512 * 1024))
      return frame
    },
  })
  for (const row of rows) cache.update(row)
  await advance()
  for (let i = 0; i < 5; i++) {
    const elapsed = Date.now() - starts[0]!
    await advance(paid - elapsed - 1)
    assert.equal(starts.length, i + 1)
    await advance(1)
    assert.equal(starts.length, i + 2)
    assert.ok(starts.at(-1)! - starts.at(-2)! >= 250)
  }
})

test("a reader holding an offline copy goes first on return until release", async t => {
  const advance = clock(t)
  const row = listed()
  const cacheRows: PeerReadingRow[] = [row, { ...listed(), busy: true }, { ...listed(), busy: true }]
  const owner = new LiveHistoryReader()
  const calls: number[] = []
  const cache = open(t, folder(t), {
    authorized: () => true,
    read: async (key, input) => {
      const index = cacheRows.findIndex(item => item.thread === key.thread)
      calls.push(index)
      return owner.read(key.conversation, input, async () => snapshot(cacheRows[index]!))
    },
  })
  cache.update(row)
  await advance()
  cache.update({ ...row, online: false })
  assert.ok(await capture(cache, row))
  cache.update(cacheRows[1]!)
  cache.update({ ...row, revision: "back" })
  await advance(10_000)
  await advance(500)
  cache.release(row)
  cache.update(cacheRows[2]!)
  cache.update({ ...row, revision: "again" })
  await advance(10_000)
  await advance(500)
  assert.deepEqual(calls, [0, 0, 1, 2, 0])
})

test("a Session at work has its head read again at most once a minute, and soon after its turn ends", async t => {
  const advance = clock(t)
  const row = { ...listed(), busy: true as const }
  const owner = new LiveHistoryReader()
  const source = snapshot(row, 40)
  let heads = 0
  const cache = open(t, folder(t), {
    authorized: () => true,
    busyRefreshMs: undefined,
    read: async (key, input) => {
      if (input.kind === "snapshot") heads++
      return owner.read(key.conversation, input, async () => source)
    },
  })
  cache.update(row)
  await advance()
  await advance(500)
  assert.equal(heads, 1, "its first head goes at once")
  // An update every two seconds for a minute and a half: each moves its head.
  for (let second = 2; second <= 90; second += 2) {
    source.revision++
    source.blocks = source.blocks.with(-1, { type: "text", id: "39", text: `streamed ${second}` })
    cache.update({ ...row, revision: `r${second}` })
    await advance(2_000)
  }
  assert.equal(heads, 2, "a busy head waits a minute after the last")
  source.revision++
  cache.update({ ...row, busy: undefined, revision: "ended" })
  await advance(10_000)
  await advance(500)
  assert.equal(heads, 3, "the head after its turn ends goes within the ordinary refresh")
})

// The account says a device linked again after each call refused as off, so a read out to a device that's up is left
// to finish; one that then fails as the link before dropped would wait for a word that came already
// (review-f5-delta2's F7: nothing then cleared the pause until this Mac relinked).
for (const linked of [true, false])
  test(`a read that fails as its link dropped ${linked ? "after the account said its device linked again is read again" : "with no word since waits for one"}`, async (t) => {
    const advance = clock(t)
    const row = listed()
    const reader = new LiveHistoryReader()
    const calls: string[] = []
    const out = Promise.withResolvers<void>()
    const cache = open(t, folder(t), {
      authorized: () => true,
      read: async (key, input) => {
        calls.push(key.conversation)
        if (calls.length === 1) {
          await out.promise
          throw new OwnerUnavailableError(false)
        }
        return reader.read(key.conversation, input, async () => snapshot({ ...row, ...key }))
      },
    })
    cache.update(row)
    await advance()
    await advance(500)
    assert.equal(calls.length, 1, "a read is out")
    if (linked) cache.linked(row.device)
    out.resolve()
    await advance()
    await advance(500)
    await advance(60_000)
    assert.equal(cache.paused(row.device), !linked)
    assert.equal(calls.length, linked ? 2 : 1, linked ? "read again" : "until a word says the device is back")
    if (linked) assert.ok(await capture(cache, row))
  })
