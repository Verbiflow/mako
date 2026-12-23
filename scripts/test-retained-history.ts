import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import type { CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { retainedTarget, type RetainedAnswer, type RetainedRequest } from "@mako/protocol/retained-history"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ReadingPublisher } from "@mako/host/conversations/retained-history"
import { retainedBody, retainedCapture, retainedDigest } from "@mako/host/conversations/retained-pages"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { PeerReadingStore, readingId } from "@mako/host/conversations/peer-reading-store"
import { peerSnapshot, type PeerReadingRow } from "@mako/host/conversations/peer-reading-page"
import { PeerReadingWindow } from "@mako/host/conversations/peer-reading-window"

function fixture(t: TestContext) {
  // Node runs after hooks in registration order. Windows needs the readers
  // closed before we remove the databases, even when an assertion fails.
  const cleanup = new DisposableStack()
  t.after(() => cleanup.dispose())
  const folder = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "disjoint-"))
  cleanup.defer(() => rmSync(folder, { recursive: true, force: true }))
  const row: PeerReadingRow = {
    account: "account", device: randomUUID(), generation: 1, thread: randomUUID(), session: randomUUID(),
    conversation: randomUUID(), harness: "fixture", activity: Date.now(), revision: "one", online: false,
  }
  const source: LiveSnapshot = {
    session: { id: row.conversation, harness: row.harness, cwd: "", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "first", threadId: row.thread, sessionId: row.session, createdAt: row.activity,
    blocks: Array.from({ length: 161 }, (_, index) => ({ type: "text", id: String(index), text: "line " + index })),
    requests: [], permissions: [], base: null,
  }
  function seed() {
    const store = new PeerReadingStore(folder)
    try {
      store.save(readingId(row), row, peerSnapshot(row, new LiveHistoryReader().capture(source))!, row.activity)
    } finally {
      store.close()
    }
  }
  function viewer() {
    const cache = new PeerReadingWindow({ busyRefreshMs: 10_000, folder, authorized: () => true, read: async () => assert.fail("the owner is asleep") })
    cleanup.defer(() => cache.close())
    cache.account(row.account)
    cache.update(row)
    return cache
  }
  function capture(cache: PeerReadingWindow) {
    return cache.capture(row, { conversationId: row.conversation, harness: row.harness, createdAt: row.activity, waiting: [], waitingChanges: 0 })
  }
  return { row, source, viewer, capture, folder, cleanup, seed }
}

test("without a prior upload a sleeping owner cannot supply missing pages or an unseen edit", async t => {
  const { row, source, viewer, capture, seed } = fixture(t)
  const first = viewer()
  assert.equal(await capture(first), null)
  seed()
  const before = await capture(first)
  assert.equal(before?.snapshot.copy?.partial, true)
  first.close()
  source.blocks.push({ type: "text", id: "edit", text: "unseen edit" })
  row.revision = "two"
  const later = await capture(viewer())
  assert.deepEqual(later?.snapshot.copy, before?.snapshot.copy)
  assert.equal(later?.snapshot.base?.total, 80)
  assert.ok(!JSON.stringify(later?.snapshot).includes("unseen edit"))
})

function pair(t: TestContext) {
  const setup = fixture(t)
  const { row, source } = setup
  const { account, device, conversation, harness } = row
  const thread = ThreadIdSchema.parse(row.thread)
  const session = SessionIdSchema.parse(row.session)
  const time = new Date(row.activity).toISOString()
  const listed: ListedSession = { thread, session, harness, conversation, state: "idle", generation: 1, activityAt: time, createdAt: time, listedAt: time,
    runsOn: { kind: "device", deviceId: device } }
  const target = retainedTarget(listed)!
  row.retained = target
  const reader = randomUUID()
  const owner = new LiveHistoryReader()
  const state = { awake: true, reads: 0, gets: 0, writes: 0, allowed: true, lose: false, full: false, bytes: 0 }
  const status: Extract<RetainedAnswer, { kind: "status" }> = { kind: "status", on: false, held: [], version: null }
  let saved: Extract<RetainedAnswer, { kind: "copy" }> | undefined
  const send = async (request: RetainedRequest): Promise<RetainedAnswer> => {
    assert.equal(request.account, account)
    if (request.kind === "get") {
      state.gets++
      assert.equal(request.device, reader)
      assert.ok(!state.awake)
      return saved ? structuredClone(saved) : { kind: "unavailable" }
    }
    assert.ok(state.awake)
    assert.equal(request.device, device)
    if (request.kind === "put") {
      assert.ok(status.on && status.version === request.consent)
      state.writes++
      if (state.full) return { kind: "full" }
      state.bytes += Buffer.byteLength(JSON.stringify(request))
      const { body } = request
      const digest = retainedDigest(body)
      const at = Date.now()
      const receipt = { session, listedAt: time, at, digest }
      saved = { kind: "copy", body, digest, at }
      status.held = [receipt]
      if (state.lose) throw new Error("lost acknowledgement")
      return { kind: "saved", ...receipt }
    }
    if (request.kind === "choose") {
      status.on = request.on
      status.version = randomUUID()
    }
    return structuredClone(status)
  }
  const read = (input: Parameters<typeof owner.read>[1]) => {
    assert.ok(state.awake)
    state.reads++
    return owner.read(conversation, input, async () => source)
  }
  function publisher() {
    return new ReadingPublisher({
      stopping: new AbortController().signal, listed: () => [listed], reported: () => [listed],
      cloud: {
        sessionEnrollment: () => device, retainedHistory: send,
        sessionAccount: () => ({ cloud: "example.com", state: {
          status: "signed-in", connection: "connected", kept: "memory",
          account: { id: account, name: "Test", email: "test@example.com", image: null, entitlements: [] },
          device: { id: device, name: "Owner", kind: "desktop", platform: "desktop", appVersion: null, enrolledBy: "browser", createdAt: time, lastSeenAt: time },
        } }),
      },
      access: () => ({
        enrollment: device, published: { threads: new Set([thread]), sessions: new Set([session]), conversations: new Set([conversation]), natives: new Map(), review: false },
        hidden: new Set(), store: { journalPlacement: () => ({ thread, session }), execution: () => undefined },
        summary: () => source,
      }),
      read: (_, input) => read(input),
    })
  }
  const view = { conversationId: conversation, harness, createdAt: row.activity, waiting: [], waitingChanges: 0 }
  const viewerCloud = { retainedHistory: send, sessionEnrollment: () => reader, currentDevice: () => ({ account, device: reader, origin: "https://example.com", revision: 1 }) }
  const open = (local: Awaited<ReturnType<typeof setup.capture>> = null) => retainedCapture(viewerCloud, row, view, local, () => state.allowed)
  return { ...setup, listed, reader, publisher, state, open, target, view, viewerCloud, read, saved: () => saved }
}

test("two Free desktops take turns. Reconcile a lost receipt after restart, then read an entire tail without the owner", async t => {
  const f = pair(t)
  const { row, source, state } = f
  source.blocks.push({ type: "tool", id: "tool", input: "exclude-input", output: "exclude-result" })
  source.requests.push({ id: "waiting", text: "exclude-queue", attachments: [], status: "queued" })
  const owner = f.publisher()
  await owner.look()
  assert.equal(state.reads, 0)
  await owner.settings(row.account, row.device, { on: true, previous: null })
  state.lose = true
  await owner.look()
  assert.equal(state.writes, 1)
  assert.ok(owner.pending())
  const restarted = f.publisher()
  await restarted.look()
  assert.equal(state.writes, 1)
  assert.ok(!JSON.stringify(f.saved()).includes("exclude-"))
  state.awake = false
  const empty = await f.capture(f.viewer())
  assert.equal(empty, null)
  const result = await f.open(empty)
  assert.equal(result?.snapshot.base?.total, 162)
  assert.ok(!result?.snapshot.copy?.partial)
  assert.equal((await result?.source.page(62, 100))?.start, 0)
  t.diagnostic(JSON.stringify({ uploadBytes: state.bytes, responseBytes: Buffer.byteLength(JSON.stringify(f.saved())), ownerPageReads: state.reads, writes: state.writes }))
  state.allowed = false
  assert.equal(await result?.source.page(62, 100), null)
  assert.equal(await f.open(), null)
})

test("a full account suppresses repeat uploads until the owner checks again or a copy ages out", async t => {
  const { state, publisher, row } = pair(t)
  const owner = publisher()
  const choice = owner.settings(row.account, row.device, { on: true, previous: null })
  const status = owner.settings(row.account, row.device)
  assert.deepEqual(await choice, await status)
  state.full = true
  await owner.look()
  await owner.look()
  assert.equal(state.writes, 1)
  assert.equal((await owner.settings(row.account, row.device))?.full, true)
  state.full = false
  await owner.look()
  assert.equal(state.writes, 2)
  assert.equal((await owner.settings(row.account, row.device))?.count, 1)
})

test("an unseen edit replaces a partial prior copy, without concatenating different revisions", async t => {
  const f = pair(t)
  const { row, source } = f
  f.seed()
  source.blocks.push({ type: "text", id: "last", text: "unseen edit" })
  source.revision++
  const owner = f.publisher()
  await owner.settings(row.account, row.device, { on: true, previous: null })
  await owner.look()
  f.state.awake = false
  const prior = await f.capture(f.viewer())
  assert.equal(prior?.snapshot.copy?.partial, true)
  const result = await f.open(prior)
  assert.equal(result?.snapshot.base?.total, 162)
  assert.ok(JSON.stringify(result?.snapshot).includes("unseen edit"))
  row.generation++
  assert.equal(await f.open(), null)
  row.generation--
  f.saved()!.body.revision++
  assert.equal(await f.open(), null)
  assert.equal(await retainedCapture({ ...f.viewerCloud, retainedHistory: undefined }, row, f.view, prior, () => true), prior)
})

test("a same-time edit supersedes a complete local page only after its own listing arrives", async t => {
  const f = pair(t)
  const { row, source, listed } = f
  source.blocks = [{ type: "text", id: "only", text: "old text" }]
  listed.displayRevision = source.revision
  row.retained = retainedTarget(listed)
  f.seed()
  const local = await f.capture(f.viewer())
  assert.ok(local?.snapshot.copy && !local.snapshot.copy.partial)
  source.blocks = [{ type: "text", id: "only", text: "new text" }]
  source.revision++
  const owner = f.publisher()
  await owner.settings(row.account, row.device, { on: true, previous: null })
  await owner.look()
  assert.equal(f.state.writes, 0, "the old listing cannot publish the new body")
  listed.displayRevision = source.revision
  await owner.look()
  assert.equal(f.state.writes, 1)
  f.state.awake = false
  assert.equal(await f.open(local), local)
  assert.equal(f.state.gets, 0, "the complete local page still matches the old listing")
  row.retained = retainedTarget(listed)
  const updated = await f.open(local)
  assert.ok(JSON.stringify(updated?.snapshot).includes("new text"))
  assert.equal(f.state.gets, 1)
})

test("a capped tail stays partial and an oversized newest page sends nothing", async t => {
  const f = pair(t)
  f.source.blocks.push(...Array.from({ length: 400 }, (_, i) => ({ type: "text" as const, id: String(i + 200), text: "more" })))
  const owner = f.publisher()
  await owner.settings(f.row.account, f.row.device, { on: true, previous: null })
  await owner.look()
  f.state.awake = false
  assert.equal((await f.open())?.snapshot.copy?.partial, true)
  f.state.awake = true
  f.source.revision++
  f.source.blocks = [{ type: "text", id: "oversized", text: "a".repeat(100_000) }]
  assert.equal(await retainedBody(f.row.account, f.target, f.read), undefined)
})

for (const reason of ["sharing", "placement", "removal"] as const) test(`a saved page closes on ${reason} and cannot reopen through a stale listing`, async t => {
  const f = pair(t)
  const { account, device, conversation } = f.row
  const publisher = f.publisher()
  await publisher.settings(account, device, { on: true, previous: null })
  await publisher.look()
  f.state.awake = false
  const forbidden = async () => assert.fail("no runtime, execution, archive or checkpoint calls")
  const cloud: CloudAccount = {
    ...f.viewerCloud, session: () => assert.fail("no peer connection"), token: forbidden, id: async () => account, deviceId: async () => f.reader,
    gateway: () => new URL("https://example.com"), createThread: forbidden, askBases: forbidden,
    sendCheckpoint: forbidden, handOverMove: forbidden, refuseMove: forbidden, moveAnswer: forbidden,
    threadRecords: forbidden, deviceRecords: forbidden, deviceOriginals: forbidden, readCheckpoint: forbidden,
    beginReturn: forbidden, releaseReturn: forbidden, cancelReturn: forbidden, giveBackReturn: forbidden,
    finishReturn: forbidden, archiveReturn: forbidden, returnState: forbidden, wake() { assert.fail() }, stop() {},
  }
  const viewer = new DesktopPeerReading({
    folder: f.folder, account: () => cloud, connected: forbidden, authorized: () => true, roster() { assert.fail() }, released() {}, accessChanged() {},
  })
  f.cleanup.defer(() => viewer.close())
  viewer.account(account, f.reader)
  viewer.devices({ current: f.reader, devices: [{ id: device, kind: "desktop" }] })
  viewer.listed([f.listed], undefined, () => true)
  viewer.restored([f.listed], true, [])
  const row = viewer.current(conversation)!
  const result = await viewer.capture(row, f.view, "window")
  assert.equal(result?.snapshot.base?.total, 161)
  if (reason === "removal") viewer.revoke(device)
  else {
    viewer.refused(row, "other window", reason)
    const listed = viewer.current(conversation)!
    assert.ok(listed, "the device can still be listed after the owner refused this Session")
    assert.equal(await viewer.capture(listed, f.view, "fresh window"), null, "a retained answer cannot override an owner refusal")
  }
  assert.equal(await result?.source.page(61, 100), null)
  assert.equal(await viewer.capture(row, f.view, "window"), null)
  assert.equal(f.state.gets, 1, "a refusal closes access before contacting the service again")
})
