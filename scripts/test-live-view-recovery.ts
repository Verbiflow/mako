// A window keeps reading a conversation's history through views the host lets go, while the conversation streams:
// one refused read renews the view and is read again, never a "history view expired" for the person; and a host that
// keeps answering behind the window is asked again less and less often, never in a loop.
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises"
import { toast } from "sonner"
import { finsAsChildren, listedFins, rollup } from "@mako/host/contracts/children"
import { peerPage } from "@mako/host/conversations/peer-reading-page"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { LiveHistoryReadSchema, type LiveHistoryRead } from "@mako/host/contracts/live-history"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"
import { PEER_REFUSALS } from "@mako/host/contracts/host-connection"

Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive: receivingThroughTheDoor, readingLive: readingThroughTheDoor } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingThroughTheDoor, readingThroughTheDoor)
const { applyLiveSnapshot, applyLiveBatch, hydrateLive, loadEarlierLive, listLive, hydrateLiveSummaries, refreshReconnectedOwner, unlistLive, refreshAfterGap, retryLiveRead, liveFailure } = await import("../src/state/live-recovery")
const { loadLiveHistoryDetail } = await import("../src/state/live-history")
const { stagePrompt, removePendingPrompt } = await import("../src/state/acp-pending")
const { queuedPrompts } = await import("../src/state/prompt-delivery")
const { transcriptOwner, resolveBatches } = await import("../src/state/transcript-owner")
installMockBridge()
const errors = mock.method(toast, "error", () => "fixture")
mock.method(console, "warn", () => {})

function conversation(n: number, turns: number): LiveSnapshot {
  const snapshot = auditSnapshot(turns, "claude", 2048, 4096)
  snapshot.session = { ...snapshot.session, id: auditId(9000 + n), status: "ready" }
  snapshot.epoch = "recovery"
  snapshot.requests.forEach((request) => { request.status = "completed" })
  return snapshot
}
const window = (id: string) => {
  const held = acpStore.get().conversations[id]
  assert.ok(held?.kind === "live" && held.history)
  return held
}

{
  // The background reader stops at its own byte limit even when the owner has more parts.
  const reader = new LiveHistoryReader()
  const owner = conversation(99, 1)
  const id = owner.session.id
  const text = "x".repeat(3 * 1024 * 1024)
  let frames = 0
  for (let i = 0; i < 40; i++) {
    const source = conversation(100 + i, 0)
    source.blocks = [{ type: "text", text }]
    const row = { conversation: source.session.id, thread: auditId(i), session: auditId(i + 1), account: "account",
      device: "peer", generation: 1, harness: source.session.harness, activity: Date.now(), revision: "one", online: true }
    assert.equal(await peerPage(row, undefined, input => {
      frames++
      return reader.read(row.conversation, input, async () => source)
    }), undefined)
  }
  mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) =>
    reader.read(asked, input, async () => owner))
  listLive([owner])
  acpStore.set({ activeKey: id })
  assert.equal(frames, 40, "oversized peer pages stop at the owner")
  assert.ok(await hydrateLive(id))
  assert.equal(window(id).revision, owner.revision)
  assert.equal(errors.mock.callCount(), 0)
  console.log("PASS: 40 oversized reading copies leave the selected window available without a refresh error")
  acpStore.set({ activeKey: null })
  unlistLive([id])
}

{
  // The listing and stream can arrive before the owner can return a first page.
  const owner = { ...conversation(42, 1), elsewhere: "Studio", threadId: auditId(543), sessionId: auditId(544) }
  const id = owner.session.id
  const reader = new LiveHistoryReader()
  let reads = 0
  mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) =>
    reader.read(asked, input, async () => ++reads === 1 ? null : owner))
  listLive([owner])
  acpStore.set({ activeKey: id })
  const open = hydrateLive(id)
  applyLiveBatch({ id, revision: owner.revision, epoch: owner.epoch, updates: [] })
  assert.equal(await open, false)
  applyLiveBatch({ id, revision: ++owner.revision, epoch: owner.epoch, updates: [] })
  await tick()
  assert.equal(reads, 1, "a status event must not keep retrying a missing page")
  assert.equal(acpStore.get().conversations[id]?.hydrated, false)
  assert.ok(await hydrateLive(id))
  assert.equal(window(id).revision, owner.revision)
  assert.equal(reads, 2)
  acpStore.set({ activeKey: null })
  unlistLive([id])
  console.log("PASS: an absent first page needs one explicit read and recovers on the original owner")
}

{
  // Another viewer learns of a refusal before the current read comes back. No event can reuse that read.
  const owner = { ...conversation(41, 1), elsewhere: "Studio", threadId: auditId(541), sessionId: auditId(542) }
  const id = owner.session.id
  const reader = new LiveHistoryReader()
  const release = Promise.withResolvers<void>()
  let reads = 0
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    const reply = await reader.read(asked, input, async () => owner)
    if (++reads === 2) await release.promise
    return reply
  })
  listLive([owner])
  acpStore.set({ activeKey: id })
  assert.ok(await hydrateLive(id))
  const old = hydrateLive(id)
  await tick()
  const refused = { ...owner, readRefusal: "sharing" as const }
  listLive([{ ...refused, sessionId: auditId(543) }])
  assert.ok(window(id).hydrated)
  listLive([refused])
  release.resolve()
  assert.equal(await old, false)
  listLive([refused])
  refreshAfterGap(id)
  applyLiveBatch({ id, revision: owner.revision + 1, epoch: owner.epoch, updates: [] })
  await tick()
  const held = acpStore.get().conversations[id]
  assert.ok(held?.kind === "live" && held.readRefusal === "sharing" && !held.history && !held.projection)
  assert.equal(reads, 2)
  listLive([{ ...owner, readRefusal: null }])
  await tick()
  assert.equal(window(id).revision, owner.revision)
  assert.equal(window(id).readRefusal, undefined)
  assert.equal(reads, 3)
  listLive([{ ...owner, readRefusal: null }])
  await tick()
  assert.equal(reads, 3)
  acpStore.set({ activeKey: null })
  console.log("PASS: a host refusal retires outstanding reads, and an approved head recovers the selected viewer once")
}

{
  const owner = { ...conversation(43, 1), elsewhere: "Studio", threadId: auditId(545), sessionId: auditId(546) }
  const id = owner.session.id
  const closed = { ...owner, listedRefusal: "sharing" as const }
  const reader = new LiveHistoryReader()
  const release = Promise.withResolvers<void>()
  let reads = 0
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    reads++
    await release.promise
    return reader.read(asked, input, async () => owner)
  })
  listLive([closed])
  acpStore.set({ activeKey: id })
  const refreshing = hydrateLive(id)
  listLive([{ ...closed, threadTitle: "Renamed while refreshing" }])
  release.resolve()
  assert.ok(await refreshing, "a repeated listing of a known refusal must not retire a fresh read")
  assert.equal(window(id).readRefusal, undefined)
  assert.equal(window(id).threadTitle, "Renamed while refreshing")
  assert.equal(reads, 1)
  acpStore.set({ activeKey: null })
  unlistLive([id])
  console.log("PASS: a repeated listing preserves a fresh owner read while the Session is renamed")
}

{
  // A listed conversation can be ahead of the owner's read even without a waiting batch. Cap this
  // fixture's stale replies so a regression cannot starve the event loop.
  const owner = conversation(7, 1)
  const id = owner.session.id
  listLive([{ ...owner, revision: 5 }])
  acpStore.set({ activeKey: id })
  let reads = 0
  let stale = true
  mock.method(getMako(), "liveRead", async () => {
    if (++reads > 10) throw new Error("The window kept reading stale history")
    const data = JSON.stringify({ ...owner, revision: stale ? 3 : 6 })
    return { record: crypto.randomUUID(), offset: 0, total: data.length, data, next: null }
  })
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    await hydrateLive(id)
    await tick()
    assert.equal(reads, 2, "the same stale answer backs off even without a pending batch")
    acpStore.set({ activeKey: null })
    mock.timers.tick(8_000)
    await tick()
    assert.equal(reads, 2, "leaving cancels the delayed read")
    acpStore.set({ activeKey: id })
    await hydrateLive(id)
    await tick()
    for (let n = 0; n < 8; n++) {
      mock.timers.tick(8_000)
      await tick()
    }
    assert.equal(reads, 8, "a fresh open stops after five retries")
    assert.equal(acpStore.get().conversations[id]?.revision, 5)
    stale = false
    retryLiveRead(id)
    await tick()
    assert.equal(reads, 9)
    assert.equal(acpStore.get().conversations[id]?.revision, 6)
  } finally {
    mock.timers.reset()
    acpStore.set({ activeKey: null })
  }
}

{
  // A conditional reply belongs to the view the host checked before reconnect. It cannot certify the
  // replacement host's summary, even when the old host had nothing new for this window.
  const owner = conversation(6, 2)
  const id = owner.session.id
  const reader = new LiveHistoryReader()
  const calls: LiveHistoryRead[] = []
  const release = Promise.withResolvers<void>()
  const checked = Promise.withResolvers<void>()
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    calls.push(input)
    const reply = await reader.read(asked, input, async () => owner)
    if (calls.length === 2) {
      checked.resolve()
      await release.promise
    }
    return reply
  })
  assert.ok(await hydrateLive(id))
  acpStore.set({ activeKey: id })
  const opening = hydrateLive(id)
  await checked.promise
  owner.revision++
  hydrateLiveSummaries([owner], true)
  release.resolve()
  assert.ok(await opening)
  await tick()
  assert.equal(calls.length, 3, "reconnect gets one read after the obsolete conditional reply")
  assert.ok(calls[2]?.kind === "snapshot" && !calls[2].ifCurrent)
  assert.equal(window(id).hydrated, true)
  assert.equal(window(id).revision, owner.revision)

  for (const removed of [false, true]) {
    const before = Promise.withResolvers<void>()
    let attempts = 0
    mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
      if (++attempts === 1) await before.promise
      return reader.read(asked, input, async () => owner)
    })
    const old = hydrateLive(id)
    const renewed = [refreshReconnectedOwner(id), refreshReconnectedOwner(id)]
    if (removed) unlistLive([id])
    before.reject(new Error("An old connection failed"))
    assert.deepEqual(await Promise.all([old, ...renewed]), Array(3).fill(!removed))
    assert.equal(attempts, removed ? 1 : 2, "one fresh read unless the conversation was removed")
    if (removed) assert.equal(acpStore.get().conversations[id], undefined)
  }
  acpStore.set({ activeKey: null })
}

{
  // The conversation being read streams while the host lets its view go (here, a host that started again and holds
  // none); the reader scrolls up, then opens a full output.
  let reader = new LiveHistoryReader()
  const source = new Map<string, LiveSnapshot>()
  const refused: string[] = []
  mock.method(getMako(), "liveRead", async (id: string, input: LiveHistoryRead) => {
    try {
      const chunk = await reader.read(id, input, async () => source.get(id) ?? null)
      await sleep(5)
      return chunk
    } catch (error) {
      refused.push(input.kind)
      throw error
    }
  })
  const read = conversation(1, 400)
  const id = read.session.id
  source.set(id, read)
  await hydrateLive(id)
  const first = window(id).history!.token
  reader = new LiveHistoryReader()
  let streaming = true
  const stream = (async () => {
    while (streaming) {
      const next = { ...source.get(id)!, revision: source.get(id)!.revision + 1 }
      source.set(id, next)
      applyLiveBatch({ id, revision: next.revision, epoch: "recovery", updates: [] })
      await sleep(2)
    }
  })()
  await loadEarlierLive(id)
  streaming = false
  await stream
  assert.deepEqual(refused, ["earlier"], "one refused read, then the renewed view answers")
  assert.notEqual(window(id).history!.token, first, "the window took a view the host holds")
  assert.ok(window(id).history!.blockStart < source.get(id)!.blocks.length - 80, "the earlier page is on screen")

  const tool = window(id).blocks.find((block) => block.type === "tool" && block.historyRest)
  assert.ok(tool?.type === "tool" && tool.historyRest)
  const shown = window(id).history!.token
  reader = new LiveHistoryReader()
  refused.length = 0
  await loadLiveHistoryDetail(id, shown, { kind: "live", index: tool.historyRest.index })
  assert.deepEqual(refused, ["detail"], "a full output read against a view let go is read again from a renewed one")
  console.log("PASS: a streaming conversation's history reads renew a view the host let go, once, without a refusal reaching the reader")
}

{
  // A host answering behind what the window holds, with a batch past it waiting: asked again less and less often.
  const behind = conversation(2, 20)
  let reads = 0
  mock.method(getMako(), "liveRead", async () => {
    reads++
    await sleep(20)
    const data = JSON.stringify({ ...behind, revision: 3, history: { token: "behind", ranges: true, blockStart: 0, blockEnd: behind.blocks.length, turnStart: 0, earlierRequests: [], before: null } })
    return { record: crypto.randomUUID(), offset: 0, total: data.length, data, next: null }
  })
  applyLiveSnapshot({ ...behind, revision: 5, history: { token: "held", ranges: true, blockStart: 0, blockEnd: behind.blocks.length, turnStart: 0, earlierRequests: [], before: null } })
  applyLiveBatch({ id: behind.session.id, revision: 7, epoch: "recovery", updates: [] })
  await sleep(3000)
  assert.ok(reads <= 5, `a host answering behind is asked again with backoff, not in a loop (${reads} reads in 3 s)`)
  console.log(`PASS: a host answering behind is read ${reads} times in 3 s, backing off`)
}
{
  // A batch the host that quit sent last, buffered as its reread failed, from another epoch than the host that started:
  // dropped once that host's snapshot lands, not replayed against it forever (one reread every 280 ms for hours).
  const quitting = conversation(3, 5)
  const id = quitting.session.id
  // Host starts as a host names them: their generation on one data root (`LiveConversations.epoch`).
  let epoch = "g1.viewhost.a", up = true, reads = 0
  mock.method(getMako(), "liveRead", async (asked: string) => {
    if (asked === id) reads++
    await sleep(50)
    if (!up) throw new Error("The connection to Mako's shared host was interrupted.")
    const data = JSON.stringify({ ...quitting, epoch, history: { token: `t-${epoch}`, ranges: true, blockStart: 0, blockEnd: quitting.blocks.length, turnStart: 0, earlierRequests: [], before: null } })
    return { record: crypto.randomUUID(), offset: 0, total: data.length, data, next: null }
  })
  await hydrateLive(id)
  up = false
  applyLiveBatch({ id, revision: 9, epoch: "g1.viewhost.a", historyChanged: true, updates: [] })
  await sleep(150)
  epoch = "g2.viewhost.b"
  up = true
  reads = 0
  assert.ok(await hydrateLive(id))
  await sleep(2000)
  assert.equal(window(id).epoch, "g2.viewhost.b")
  assert.equal(reads, 1, `the gone host's batch asks nothing more of the new one (${reads} reads)`)
  console.log("PASS: a batch from a host that quit is dropped once the host that started answers")
}

{
  // A stream whose every batch needs a snapshot keeps up: new batches read at once, never behind a backoff.
  const busy = conversation(4, 5)
  const id = busy.session.id
  let revision = busy.revision, reads = 0
  mock.method(getMako(), "liveRead", async (asked: string) => {
    if (asked === id) reads++
    await sleep(20)
    const data = JSON.stringify({ ...busy, revision, epoch: "busy", history: { token: `t-${revision}`, ranges: true, blockStart: 0, blockEnd: busy.blocks.length, turnStart: 0, earlierRequests: [], before: null } })
    return { record: crypto.randomUUID(), offset: 0, total: data.length, data, next: null }
  })
  await hydrateLive(id)
  for (let n = 0; n < 40; n++) {
    revision++
    applyLiveBatch({ id, revision, epoch: "busy", historyChanged: true, updates: [] })
    await sleep(15)
  }
  await sleep(150)
  assert.equal(window(id).revision, revision, `the window caught up with the stream (${window(id).revision} of ${revision}, ${reads} reads)`)
  console.log(`PASS: a stream needing snapshots keeps up (${reads} reads for 40 batches)`)
}
{
  // An account roster can catch up with a followed parent's stream. A device waking or the queue
  // changing can repeat that very summary to make the window refresh its history.
  const reader = new LiveHistoryReader()
  const owner = { ...conversation(12, 1), threadId: auditId(900), sessionId: auditId(901), elsewhere: "Studio" }
  const id = owner.session.id
  const agents = [...finsAsChildren(Array.from({ length: 130 }, (_, index) => ({
    thread: auditId(1000 + index), name: `reader-${index}`, harness: "codex", startedAt: new Date(index).toISOString(), state: { kind: "working" as const },
  })))]
  owner.nativeAgents = { agents, limited: false }
  const summary = { session: owner.session, threadId: owner.threadId, sessionId: owner.sessionId, createdAt: owner.createdAt,
    elsewhere: owner.elsewhere, accountListed: true as const, epoch: owner.epoch, revision: owner.revision,
    rail: { source: { account: auditId(910), device: auditId(911), session: owner.sessionId, thread: owner.threadId, conversation: id, generation: 1 } } }
  const calls: string[] = []
  let selectedOwner: LiveSnapshot = owner
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    calls.push(asked)
    return reader.read(asked, input, async () => selectedOwner)
  })
  listLive([summary])
  acpStore.set({ activeKey: id })
  const firstPage = hydrateLive(id)
  const fins = listedFins(agents.slice(-100))
  for (let i = 1; i <= 20; i++) {
    const roster = fins?.slice(0, i)
    listLive([{ ...summary, fins: roster, children: rollup(finsAsChildren(roster)) }])
    assert.equal(acpStore.get().conversations[id]?.hydrated, false, "a roster does not confirm the first page")
  }
  assert.ok(await firstPage)
  assert.deepEqual(calls, [id], "changes to the same owner's roster do not restart a first read")
  assert.equal(window(id).nativeAgents?.agents.length, 130)
  for (let n = 0; n < 661; n++) applyLiveBatch({ id, epoch: owner.epoch, revision: ++owner.revision, updates: [] })
  const before = window(id)
  assert.equal(before.revision, owner.revision)
  const update = { ...summary, revision: owner.revision, fins, children: rollup(finsAsChildren(fins)) }
  listLive([update])
  await tick()
  assert.deepEqual(calls, [id], "no history or child reads to admit the 100 compact rows")
  assert.equal(window(id).nativeAgents?.agents.length, 130)
  assert.equal(window(id).blocks, before.blocks)
  assert.deepEqual(window(id).fins, fins)
  const delayed = { ...update, fins: fins?.map(fin => ({ ...fin, state: { kind: "ended" as const, outcome: "done" as const } })) }
  listLive([delayed])
  assert.equal(window(id).nativeAgents?.agents.length, 130, "delayed compact statuses cannot replace full live details")
  // A watched host can still have only an unstamped account row when the roster changes.
  const railUpdate = { ...delayed, railOnly: true as const, revision: 0, epoch: undefined,
    session: { ...owner.session, connection: "hibernated" as const, nativeId: undefined } }
  for (let i = 0; i < 20; i++) listLive([{ ...railUpdate, threadTitle: "Update " + i }])
  assert.equal(window(id).threadTitle, "Update 19")
  assert.equal(window(id).hydrated, true, "a sidebar update cannot invalidate a confirmed transcript")
  assert.equal(window(id).session.connection, "connected")
  assert.deepEqual(calls, [id], "a sidebar update does not read the queue or history")
  owner.requests.push({ id: auditId(1500), text: "Next step", status: "queued", attachments: [] })
  owner.revision++
  listLive([structuredClone(delayed)])
  assert.equal(window(id).hydrated, true, "refreshing a repeated listing keeps the open transcript usable")
  assert.equal(window(id).blocks, before.blocks)
  await tick()
  assert.deepEqual(calls, [id, id], "a repeated summary still refreshes the queue")
  assert.equal(window(id).queued[0]?.text, "Next step")
  const latest = { ...delayed, revision: ++owner.revision }
  for (let i = 0; i < 20; i++) {
    listLive([structuredClone(latest)])
    assert.equal(window(id).hydrated, true, "an advancing listing is not a new first open")
  }
  assert.equal(window(id).revision, latest.revision - 1, "only the live answer can advance the transcript")
  await tick()
  assert.equal(window(id).revision, latest.revision)
  assert.equal(calls.length, 4, "a burst needs at most one trailing queue check")
  calls.length = 0
  const changed = { ...summary, revision: owner.revision, fins: fins?.slice(0, 1) }
  hydrateLiveSummaries([changed], true)
  await tick()
  assert.deepEqual(calls, [id], "a reconnect refreshes even with a different roster")
  applyLiveSnapshot({ ...owner, copy: { at: 1 }, nativeAgents: undefined })
  assert.ok(acpStore.get().conversations[id]?.copy)
  listLive([{ ...update, revision: owner.revision }])
  await tick()
  assert.equal(calls.length, 2)
  assert.equal(window(id).copy, undefined, "the device returning replaces its copy")
  assert.equal(window(id).nativeAgents?.agents.length, 130)
  applyLiveSnapshot({ ...owner, historyFailure: "Incomplete" })
  listLive([changed])
  await tick()
  assert.equal(calls.length, 3)
  assert.equal(window(id).historyFailure, undefined, "a partial read still refreshes")
  listLive([{ ...update, revision: owner.revision }], true)
  await tick()
  assert.equal(calls.length, 4, "the owner's return refreshes even if its roster changed at the same revision")
  owner.epoch = "g2.viewhost.b"
  owner.revision = 1
  listLive([{ ...update, epoch: undefined, revision: 0 }])
  assert.equal(acpStore.get().conversations[id]?.nativeAgents, undefined, "an unstamped account replacement retires live access immediately")
  await tick()
  assert.equal(window(id).epoch, owner.epoch)
  assert.equal(window(id).nativeAgents?.agents.length, 130)
  // An unopened parent can return in the same event as a Fin opened from a copy.
  const child = { ...conversation(13, 1), threadId: agents[0]!.child!.thread, sessionId: auditId(902),
    parent: { thread: owner.threadId, session: owner.sessionId }, elsewhere: owner.elsewhere }
  const selected = child.session.id
  const parent = { ...update, epoch: owner.epoch, revision: owner.revision }
  acpStore.set({ activeKey: null })
  unlistLive([id])
  listLive([parent])
  applyLiveSnapshot({ ...child, copy: { at: 1 } })
  acpStore.set({ activeKey: selected })
  const reads = calls.length
  selectedOwner = child
  listLive([parent, child], true)
  await tick()
  assert.deepEqual(calls.slice(reads), [selected])
  assert.equal(window(selected).copy, undefined)
  assert.equal(acpStore.get().conversations[id]?.hydrated, false)
  assert.equal(acpStore.get().conversations[id]?.fins?.length, 100)
  console.log("PASS: 661 batches and a compact roster need no extra read, while waiting messages, reconnects and copies refresh")
  acpStore.set({ activeKey: null })
}
{
  // A message sent to another device's idle Thread: its row says the turn runs before the batch that carries the turn.
  // The row alone put the message in the queue too, behind a turn that was its own, with the last turn's quiet time and
  // the history read from nothing.
  const reader = new LiveHistoryReader()
  const owner = { ...conversation(14, 2), threadId: auditId(920), sessionId: auditId(921), elsewhere: "Studio" }
  const id = owner.session.id
  owner.activityAt = Date.now() - 15 * 60_000
  owner.session = { ...owner.session, connection: "hibernated" }
  const row = (session: LiveSnapshot["session"], revision: number) => ({ session, threadId: owner.threadId, sessionId: owner.sessionId, createdAt: owner.createdAt,
    elsewhere: owner.elsewhere, accountListed: true as const, epoch: owner.epoch, revision,
    rail: { source: { account: auditId(922), device: auditId(923), session: owner.sessionId, thread: owner.threadId, conversation: id, generation: 1 } } })
  let reads = 0
  let hold: Promise<void> | undefined
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    reads++
    await hold
    return reader.read(asked, input, async () => owner)
  })
  listLive([row(owner.session, owner.revision)])
  acpStore.set({ activeKey: id })
  assert.ok(await hydrateLive(id))
  assert.equal(reads, 1)
  const send = (n: number) => {
    const prompt = { id: auditId(n), text: `Message ${n}`, attachments: [] }
    stagePrompt(id, prompt)
    return prompt
  }
  const drawn = (prompt: string) => window(id).projection?.messages.filter((message) => message.requestId === prompt).length
  const first = send(1600)
  assert.equal(drawn(first.id), 1, "a message to an idle Thread is drawn as sent")
  assert.deepEqual(queuedPrompts(window(id)), [])
  const release = Promise.withResolvers<void>()
  hold = release.promise
  const running = { ...owner.session, status: "running" as const, connection: "connected" as const }
  listLive([row(running, owner.revision + 1)])
  assert.equal(window(id).hydrated, true, "a turn starting there leaves the open history on screen")
  assert.equal(window(id).session.status, "ready", "the turn starts here with the batch that carries it")
  assert.equal(drawn(first.id), 1)
  assert.deepEqual(queuedPrompts(window(id)), [], "a message drawn as sent is not in the queue too")
  owner.requests = [...owner.requests, { ...first, status: "dispatching" }]
  owner.blocks = [...owner.blocks, { type: "user", requestId: first.id, text: first.text }]
  owner.session = running
  owner.activityAt = Date.now()
  applyLiveBatch({ id, epoch: owner.epoch, revision: ++owner.revision, session: running, requests: owner.requests, activityAt: owner.activityAt,
    updates: [{ kind: "user", requestId: first.id, text: first.text }] })
  assert.equal(window(id).session.status, "running")
  assert.equal(window(id).pendingPrompts?.length, 0)
  assert.equal(window(id).activityAt, owner.activityAt, "the new turn isn't quiet since the last one")
  assert.equal(drawn(first.id), 1)
  // One sent while it runs does wait, and says so.
  const second = send(1601)
  assert.deepEqual(queuedPrompts(window(id)).map((prompt) => prompt.id), [second.id])
  assert.equal(drawn(second.id), 0)
  release.resolve()
  hold = undefined
  await sleep(50)
  assert.equal(reads, 2, "the row still has the history checked once, behind what's on screen")
  removePendingPrompt(id, second.id)

  // Its end, said by the row first and with the batch lost: the check behind it brings the end.
  owner.requests = owner.requests.map((request) => ({ ...request, status: "completed" as const }))
  owner.session = { ...running, status: "ready" }
  owner.revision++
  listLive([{ ...row(owner.session, owner.revision), attention: { kind: "finished", key: "turn-end" } }])
  assert.equal(window(id).hydrated, true, "a turn ending there leaves the open history on screen")
  await sleep(50)
  assert.equal(window(id).session.status, "ready")
  assert.equal(window(id).revision, owner.revision)

  // The device's link coming back reads everything again. A message drawn as sent meanwhile stays there alone.
  const third = send(1602)
  assert.equal(drawn(third.id), 1)
  const back = Promise.withResolvers<void>()
  hold = back.promise
  listLive([row({ ...owner.session, status: "running" }, owner.revision + 1)], true)
  const relisted = acpStore.get().conversations[id]
  assert.ok(relisted?.kind === "live" && !relisted.hydrated && relisted.session.status === "running")
  assert.deepEqual(queuedPrompts(relisted), [], "a relist doesn't queue a message drawn as sent")
  assert.equal(relisted.activityAt, undefined, "a turn known only by its row has no quiet time yet")
  back.resolve()
  hold = undefined
  await sleep(50)
  removePendingPrompt(id, third.id)
  acpStore.set({ activeKey: null })
  console.log("PASS: a message to another device's idle Thread shows once, as sent, however its row and its turn arrive")
}
{
  // Only the owner knows what a gap covered. A retained view may be current or missing the end of a wait.
  const reader = new LiveHistoryReader()
  const owner = conversation(5, 2)
  const id = owner.session.id
  owner.turnWait = { wait: auditId(500), description: "Waiting for the Shiver", items: [], returnWhen: "any" }
  const children = finsAsChildren([{ thread: auditId(501), name: "reader", harness: "codex", startedAt: new Date(0).toISOString(), state: { kind: "working" } }])
  owner.nativeAgents = { agents: [...children], limited: false }
  const calls: LiveHistoryRead[] = []
  const release = Promise.withResolvers<void>()
  mock.method(getMako(), "liveRead", async (asked: string, input: LiveHistoryRead) => {
    calls.push(input)
    const reply = await reader.read(asked, input, async () => owner)
    if (calls.length === 3) await release.promise
    return reply
  })
  const sends = mock.method(getMako(), "livePrompt", async () => { throw new Error("Unexpected send") })
  listLive([{ session: owner.session, revision: 0, createdAt: 1, elsewhere: "Studio" }])
  refreshAfterGap(id)
  assert.equal(calls.length, 0, "a listing alone never opens a history")
  assert.ok(await hydrateLive(id))
  refreshAfterGap(id)
  await tick()
  assert.ok(calls[1]?.kind === "snapshot" && calls[1].ifCurrent)
  assert.equal(calls.length, 2, "unchanged is a successful answer")
  assert.equal(window(id).turnWait?.wait, owner.turnWait.wait)

  const outstanding = hydrateLive(id)
  await tick()
  owner.revision++
  owner.turnWait = undefined
  owner.nativeAgents = { agents: [], limited: false }
  refreshAfterGap(id)
  refreshAfterGap(id)
  release.resolve()
  await outstanding
  await tick()
  retryLiveRead(id)
  assert.equal(calls.length, 4, "one read after the older one, with no retry left for the person")
  assert.equal(window(id).revision, owner.revision)
  assert.equal(window(id).turnWait, undefined)
  assert.equal(window(id).nativeAgents?.agents.length, 0)
  assert.equal(sends.mock.callCount(), 0)
  console.log("PASS: device stream gaps check only held history and refresh a missed wait and roster once")
}
{
  const snapshot = { ...conversation(8, 2), epoch: "g1.viewhost.a", elsewhere: "Studio", movedAt: 1 }
  const liveId = snapshot.session.id
  listLive([snapshot])
  applyLiveSnapshot(snapshot)
  const owner = transcriptOwner(liveId)
  const release = Promise.withResolvers<void>()
  const started: number[] = []
  for (let page = 0; page < 3; page++) {
    const groups = Array.from({ length: 12 }, (_, index) => ({
      source: { liveId, owner, asOf: page * 12 + index },
      items: ["file.ts", "guide.md"],
    }))
    resolveBatches(groups, 400, async (source, items, current) => {
      if (!current) return
      assert.deepEqual(items, ["file.ts", "guide.md"])
      started.push(source.asOf)
      await release.promise
    })
    await tick()
  }
  const overlap = started.length
  release.resolve()
  await tick()
  assert.deepEqual(started.toSorted((a, b) => a - b), Array.from({ length: 36 }, (_, n) => n))
  let changes = 0
  for (let n = 1; n <= 8; n++) {
    const next = { ...snapshot, movedAt: n + 1, revision: snapshot.revision + n }
    listLive([next])
    applyLiveSnapshot(next)
    if (transcriptOwner(liveId) !== owner) changes++
  }
  assert.deepEqual({ overlap, changes }, { overlap: 4, changes: 0 }, "paging shares one limit and activity does not invalidate a viewer")
  for (let n = 9; n <= 48; n++) {
    applyLiveBatch({ id: liveId, epoch: snapshot.epoch, revision: snapshot.revision + n, updates: [] })
    assert.equal(transcriptOwner(liveId), owner)
  }
  assert.equal(acpStore.get().conversations[liveId]?.revision, snapshot.revision + 48)
  applyLiveSnapshot({ ...snapshot, epoch: "g2.viewhost.b", revision: 1 })
  assert.notEqual(transcriptOwner(liveId), owner)
  console.log("PASS: 36 historical batches across three pages share four calls at a time and changing activity keeps the open file")
}
{
  const old = { ...conversation(9, 1), epoch: "g1.viewhost.a", elsewhere: "Studio" }
  const shown = { ...conversation(10, 1), elsewhere: "Desktop" }
  listLive([old, shown])
  applyLiveSnapshot(old)
  applyLiveSnapshot(shown)
  const previous = { liveId: old.session.id, owner: transcriptOwner(old.session.id), asOf: 12 }
  const active = { liveId: shown.session.id, owner: transcriptOwner(shown.session.id) }
  const slow = Promise.withResolvers<void>()
  const pictures = Promise.withResolvers<void>()
  const started: string[] = []
  const files = (items: string[]) => resolveBatches([{ source: previous, items }], 1, async (source, [file], current) => {
    assert.equal(source.asOf, 12)
    if (!current) {
      started.push("retired " + file)
      return
    }
    started.push(file!)
    if (file === "one") await slow.promise
  })
  const media = (items: string[]) => resolveBatches([{ source: active, items }], 1, async (source, [image], current) => {
    assert.equal(source.liveId, shown.session.id)
    assert.ok(current)
    started.push(image!)
    await pictures.promise
  })
  acpStore.set({ activeKey: old.session.id })
  files(["one", "two", "three", "four"])
  await tick()
  acpStore.set({ activeKey: shown.session.id })
  media(["a", "b", "c"])
  await tick()
  assert.deepEqual(started, ["one", "two", "three", "four", "a", "b", "c"], "three free slots serve the new viewer while the first file is held")
  files(["five", "six", "seven"])
  media(["d", "e"])
  await tick()
  assert.equal(started.length, 7, "a held file and three media checks fill the shared limit")
  slow.resolve()
  await tick()
  assert.equal(started.at(-1), "d", "the active page gets a turn before another viewer's whole backlog")
  applyLiveSnapshot({ ...old, epoch: "g2.viewhost.b", revision: 1 })
  pictures.resolve()
  await tick()
  assert.deepEqual(started.slice(4), ["a", "b", "c", "d", "retired five", "e", "retired six", "retired seven"],
    "the oldest batch gets the next turn and each retired batch finishes bookkeeping exactly once")
  console.log("PASS: each free slot serves the visible viewer while slow file and media checks overlap")
}
{
  const { bindThreadWatched } = await import("../src/state/thread-watched")
  const { THREAD_WATCHED_MS } = await import("@mako/host/contracts/children")
  const owner = { ...conversation(11, 1), elsewhere: "Studio" }
  const id = owner.session.id
  listLive([owner])
  applyLiveSnapshot({ ...owner, copy: { at: 1 } })
  acpStore.set({ activeKey: id })
  let focused = true
  const events = new EventTarget()
  Object.assign(globalThis.window, {
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
  })
  const desk = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => focused })
  Object.defineProperty(globalThis, "document", { value: desk, configurable: true })
  const watches: boolean[] = []
  mock.method(getMako(), "threadWatched", async (_: string, watched: boolean) => { watches.push(watched) })
  const reads: string[] = []
  mock.method(getMako(), "liveRead", async (asked: string) => {
    reads.push(asked)
    const data = JSON.stringify(owner)
    return { record: crypto.randomUUID(), offset: 0, total: data.length, data, next: null }
  })
  mock.timers.enable({ apis: ["setInterval"] })
  const stop = bindThreadWatched()
  try {
    mock.timers.tick(THREAD_WATCHED_MS)
    assert.deepEqual(reads, [], "renewing a lease never reads history")
    focused = false
    events.dispatchEvent(new Event("blur"))
    focused = true
    events.dispatchEvent(new Event("focus"))
    desk.dispatchEvent(new Event("visibilitychange"))
    await tick()
    assert.deepEqual(watches, [true, true, false, true])
    assert.deepEqual(reads, [id], "focus reacquires the released copy once")
    assert.equal(acpStore.get().conversations[id]?.copy, undefined)
  } finally {
    stop()
    mock.timers.reset()
    Reflect.deleteProperty(globalThis, "document")
  }
  console.log("PASS: returning to a copy refreshes it once without polling on focus renewals")
}
{
  // Every read again says why, so the owner's log and this host's name what each one cost.
  const owner = { ...conversation(47, 2), elsewhere: "Studio", threadId: auditId(547), sessionId: auditId(548) }
  const id = owner.session.id
  const reader = new LiveHistoryReader()
  const causes: (string | undefined)[] = []
  mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) => {
    if (input.kind === "snapshot") causes.push(input.why)
    return reader.read(asked, input, async () => owner)
  })
  listLive([owner])
  acpStore.set({ activeKey: id })
  assert.ok(await hydrateLive(id, false, false, false, "open"))
  owner.revision += 2
  applyLiveBatch({ id, revision: owner.revision, epoch: owner.epoch, updates: [] })
  await sleep(20)
  owner.revision += 1
  applyLiveBatch({ id, revision: owner.revision, epoch: owner.epoch, updates: [], historyChanged: true })
  await sleep(20)
  refreshAfterGap(id)
  await sleep(20)
  assert.deepEqual(causes, ["open", "revision-gap", "history-changed", "gap"])
  const said = LiveHistoryReadSchema.parse({ kind: "snapshot", why: "a-cause-newer-than-the-owner" })
  assert.ok(said.kind === "snapshot" && said.why === "a-cause-newer-than-the-owner", "an owner takes a cause newer than itself")
  acpStore.set({ activeKey: null })
  unlistLive([id])
  console.log("PASS: each read again names its cause: an open, a gap in the numbering, changed history, a missed event")
}
{
  // A watcher that misses the batch bringing a turn's record (the merged base its owner drew from then on) catches up
  // to it: the next batch is a gap in the numbering, and a missed event on the link is a gap too. Either way it reads
  // again and draws the record's copy as the owner does, words, names and all (the scorecard's command samples).
  const { mergedBase } = await import("@mako/host/conversations/stream-merging")
  const { projectLive } = await import("../src/state/live-projection")
  const usage = { input: 10, output: 2 }
  const frames = (from: number, to: number): RecordRef => ({ file: "mako-streams:codex/rollout-catch-up.jsonl", ranges: [[from, to]] })
  for (const missed of ["next-batch", "link-gap"] as const) {
    const owner = { ...conversation(missed === "next-batch" ? 61 : 62, 0), elsewhere: "Studio" }
    const id = owner.session.id
    const request = auditId(missed === "next-batch" ? 661 : 662)
    owner.requests = [{ id: request, text: "Run it", attachments: [], status: "completed", createdAt: 1 }]
    owner.blocks = [
      { type: "user", requestId: request, text: "Run it", stream: frames(0, 10) },
      { type: "tool", id: "call_cmd", name: "shell", status: "completed", input: "{\"command\":\"echo 1\"}", output: "1", endedAt: 5, stream: frames(10, 20) },
      { type: "text", id: "msg_done", text: "Done command 1.", stream: frames(20, 30) },
    ]
    const record: Entry[] = [
      { type: "user", id: "@0", text: "Run it", record: { ranges: [[0, 10]] } },
      { type: "tool", id: "call_cmd", name: "shell", status: "completed", input: "{\"command\":\"echo 1\"}", output: "1", model: "gpt-test", usage, at: 4, record: { ranges: [[10, 20]] } },
      { type: "text", id: "@20", text: "Done command 1.", model: "gpt-test", usage, at: 6, record: { ranges: [[20, 30]] } },
    ]
    const reader = new LiveHistoryReader()
    mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) => reader.read(asked, input, async () => owner))
    listLive([owner])
    acpStore.set({ activeKey: id })
    assert.ok(await hydrateLive(id, false, false, false, "open"))
    const drawn = () => projectLive({ ...window(id), base: window(id).base ?? null, session: owner.session }).messages
      .map((message) => [message.id, ...message.blocks.map((block) => block.type === "text" ? block.text : block.type === "toolCall" ? block.id : block.type)])
    const live = drawn()
    // The record lands: the owner takes the merged base, and the batch saying so never reaches this window.
    const merged = mergedBase({ ref: { harness: "codex", nativeId: "native-catch-up", path: "/tmp/rollout-catch-up.jsonl", bytes: 30 }, entries: record, start: 0, total: record.length, hasEarlier: false, checkpoint: 1 },
      owner.blocks, owner.blocks.length, 0)
    owner.base = merged.base
    owner.baseCoveredBlocks = owner.blocks.length
    owner.revision += 1
    const ownerDraws = projectLive({ ...owner, session: owner.session }).messages
      .map((message) => [message.id, ...message.blocks.map((block) => block.type === "text" ? block.text : block.type === "toolCall" ? block.id : block.type)])
    assert.notDeepEqual(ownerDraws, live, "the record's copy draws otherwise than the live blocks: its call's usage ends the reply")
    assert.deepEqual(drawn(), live, "until it hears of it, the watcher draws the live copy")
    if (missed === "next-batch") {
      owner.revision += 1
      applyLiveBatch({ id, revision: owner.revision, epoch: owner.epoch, updates: [] })
    } else refreshAfterGap(id)
    await sleep(30)
    assert.equal(window(id).revision, owner.revision, "the watcher reads again up to the owner's revision")
    assert.deepEqual(drawn(), ownerDraws, `after a missed batch (${missed}), the watcher draws the record's copy as the owner does`)
    acpStore.set({ activeKey: null })
    unlistLive([id])
    mock.restoreAll()
  }
  console.log("PASS: a watcher that missed the record's batch catches up to the owner's copy, by the next batch or a gap on its link")
}
{
  // What the desk says of a read that failed or was refused (`liveFailure`, which the scorecard reads): a failure's
  // words, a refusal's own, and nothing for a read that read.
  const failing = conversation(61, 1)
  const failingId = failing.session.id
  listLive([failing])
  mock.method(getMako(), "liveRead", async () => {
    throw new Error("The owner's disk is full")
  })
  assert.equal(await hydrateLive(failingId), false)
  assert.equal(liveFailure(failingId), "The owner's disk is full")
  const owner = { ...conversation(62, 1), elsewhere: "Studio", threadId: auditId(561), sessionId: auditId(562) }
  const id = owner.session.id
  listLive([owner])
  mock.method(getMako(), "liveRead", async () => {
    throw new Error(PEER_REFUSALS.sharing)
  })
  assert.equal(await hydrateLive(id), false)
  assert.equal(liveFailure(id), PEER_REFUSALS.sharing, "a refusal records no failure of its own, and is said all the same")
  const read = conversation(63, 1)
  const reader = new LiveHistoryReader()
  mock.method(getMako(), "liveRead", (asked: string, input: LiveHistoryRead) => reader.read(asked, input, async () => read))
  listLive([read])
  assert.ok(await hydrateLive(read.session.id))
  assert.equal(liveFailure(read.session.id), undefined)
  unlistLive([failingId, id, read.session.id])
  console.log("PASS: a failed read says its words, a refused one its refusal's, and one that read says nothing")
}
process.exit(0)
