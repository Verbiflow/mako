import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test, type TestContext } from "node:test"
import { withHostClient } from "@mako/host/base/host-client"
import { followHostLog, type HostLogFields } from "@mako/host/base/host-log"
import { HostStopping } from "@mako/host/base/host-stopping"
import { hostCallInput, toHostOperation } from "@mako/host/contracts/host-operations"
import { AdmissionRefusedError, PEER_REFUSALS } from "@mako/host/contracts/host-connection"
import { HISTORY_READ_EXPIRED } from "@mako/host/contracts/history-pages"
import { HISTORY_VIEW_EXPIRED, LiveHistoryReadSchema, type LiveHistoryRead } from "@mako/host/contracts/live-history"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { advancePrefix } from "@mako/host/conversations/peer-history-prefix"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { readPeerChunk, type PeerHistoryAccess } from "@mako/host/conversations/peer-history-access"
import { hostOperationHandler } from "@mako/host/transport/gateway"
import { auditSnapshot } from "./performance-audit-fixtures.ts"

const head = { kind: "snapshot", passive: "peer" } as const
const privateText = "fixture-never-log"
function fixture(t: TestContext) {
  const lines: HostLogFields[] = []
  const unlisten = followHostLog(line => {
    if (line.scope === "history") lines.push({ message: line.message, ...line.fields })
  })
  t.after(unlisten)
  const thread = ThreadIdSchema.parse(randomUUID())
  const session = SessionIdSchema.parse(randomUUID())
  const id = randomUUID()
  const view = auditSnapshot(0)
  view.session.id = id
  view.session.title = privateText
  view.session.nativeId = privateText
  view.threadId = thread
  view.sessionId = session
  view.epoch = privateText
  view.blocks = Array.from({ length: 165 }, () => ({ type: "text", text: privateText }))
  const key = view.session.harness + "\n" + privateText
  const natives = new Map([[key, session]])
  const threads = new Set([thread])
  const owner: PeerHistoryAccess = {
    enrollment: privateText, hidden: new Set(), summary: () => view,
    published: { threads, sessions: new Set([session]), natives, conversations: new Set([id]), review: false },
    store: { journalPlacement: () => ({ thread, session }), execution: () => undefined },
  }
  const access = () => owner
  const reader = new LiveHistoryReader()
  const invoke = (input: LiveHistoryRead) => readPeerChunk(access, id, input, (published, grant, scope) =>
    reader.read(id, input, async () => ({ ...view }), undefined, undefined, published, grant, scope))
  const read = (input: LiveHistoryRead, correlation: string = randomUUID()) =>
    withHostClient("gateway:desktop:" + privateText, () => invoke(input), true, correlation)
  const earlier = () => {
    const history = reader.capture({ ...view }).history!
    return { kind: "earlier", passive: "peer", token: history.token, before: history.before! } as const
  }
  t.after(() => {
    for (const value of [privateText, thread, session, id]) assert.ok(!JSON.stringify(lines).includes(value))
    for (const line of lines) {
      assert.equal(line.op, "host.live-read")
      assert.equal(line.route, "desktop")
      assert.ok(Number.isFinite(line.elapsedMs) && Number(line.elapsedMs) >= 0)
    }
  })
  return { lines, thread, session, id, view, threads, owner, access, reader, invoke, read, earlier, natives }
}

test("a forwarded head and earlier read join at the owner without logging their arguments", async t => {
  const f = fixture(t)
  const handle = hostOperationHandler({ invoke: async (channel, args, client, history, correlation) => {
    assert.equal(channel, "mako:live-read")
    assert.equal(args[0], f.id)
    const input = LiveHistoryReadSchema.parse(args[1])
    return withHostClient(client!, async () => JSON.stringify(await f.invoke(input)), history, correlation)
  } })
  for (const input of [head, f.earlier()]) {
    const correlationId = randomUUID()
    const operation = toHostOperation("mako:live-read", hostCallInput([f.id, input], true), {
      id: randomUUID(), target: { kind: "runtime", runtimeId: privateText },
      actor: { kind: "client", client: "desktop", deviceId: privateText }, correlationId, attempt: 1,
    })
    assert.ok((await handle(operation)).ok)
    const lines = f.lines.filter(line => line.correlationId === correlationId)
    assert.deepEqual(lines.map(line => line.stage), ["owner.read", "owner.delivery"])
    assert.equal(lines[0]?.source, input.kind === "snapshot" ? "resident" : "retained")
    assert.equal(lines[0]?.items, 80)
    assert.equal(lines[1]?.page, input.kind === "snapshot" ? "head" : "earlier")
    assert.equal(lines[1]?.outcome, "returned")
    if ("token" in input) assert.ok(!JSON.stringify(lines).includes(input.token))
  }
})

test("a withheld fork, withdrawn native grant and invalid path keep the same external refusal", async t => {
  const f = fixture(t)
  f.view.control = { ancestry: { kind: "fork", parentId: randomUUID(), point: privateText, sourceRevision: 1 },
    activeBindingId: f.id, bindings: [], transfers: [], merges: [] }
  f.threads.clear()
  for (let i = 0; i < 300; i++) await assert.rejects(f.read(head, privateText), { message: PEER_REFUSALS.sharing })
  assert.equal(f.lines.length, 1)
  assert.equal(f.lines[0]?.reason, "thread-unpublished")
  assert.equal(f.lines[0]?.correlationId, undefined)
  f.threads.add(f.thread)
  await f.read(head)
  assert.equal(f.lines.at(-1)?.afterFailure, true)
  assert.equal(f.lines.at(-1)?.suppressed, 299)
  const hop = { thread: f.thread, session: f.session, conversation: f.id, harness: f.view.session.harness, nativeId: privateText, generation: 2 }
  await assert.rejects(f.read({ ...head, via: [hop, hop] }), { message: PEER_REFUSALS.placement })
  assert.equal(f.lines.at(-1)?.reason, "path-generation")
  await withHostClient("gateway:desktop:fixture", async () => {
    await assert.rejects(readPeerChunk(f.access, f.id, head, async () => {
      f.natives.clear()
      return { record: privateText, offset: 0, data: privateText, next: null }
    }), AdmissionRefusedError)
  }, true, randomUUID() + "\n")
  assert.equal(f.lines.at(-1)?.stage, "owner.recheck")
  assert.equal(f.lines.at(-1)?.reason, "native-owner")
  assert.equal(f.lines.at(-1)?.correlationId, undefined)
})

test("replaced views, invalid cursors and expired parts stay distinguishable and bounded", async t => {
  const f = fixture(t)
  const first = f.earlier()
  for (let i = 0; i < 4; i++) {
    f.view.revision++
    f.reader.capture({ ...f.view })
  }
  for (let i = 0; i < 250; i++) await assert.rejects(f.read(first), { message: HISTORY_VIEW_EXPIRED })
  assert.equal(f.lines.length, 1)
  assert.equal(f.lines[0]?.reason, "replaced")
  assert.ok(Number.isFinite(f.lines[0]?.goneMs))
  const latest = f.earlier()
  await assert.rejects(f.read({ ...latest, before: { base: 0, blocks: 9999999 } }))
  assert.equal(f.lines.at(-1)?.reason, "blocks-after-end")
  assert.equal(f.lines.at(-1)?.suppressed, 249)
  f.reader.released(f.id)
  await assert.rejects(f.read(latest), { message: HISTORY_VIEW_EXPIRED })
  assert.equal(f.lines.at(-1)?.reason, "released")
  const record = randomUUID()
  await assert.rejects(f.read({ kind: "part", offset: 0, record }), { message: HISTORY_READ_EXPIRED })
  assert.equal(f.lines.at(-1)?.reason, "record")
  for (const value of [first.token, latest.token, record, "9999999"]) assert.ok(!JSON.stringify(f.lines).includes(value))
})

test("coalesce foreground and passive successes and never echo a read exception", async t => {
  const f = fixture(t)
  for (let i = 0; i < 100; i++) {
    await f.read(head)
    await f.read({ kind: "snapshot" })
  }
  assert.equal(f.lines.length, 4)
  const error = new Error(privateText)
  await withHostClient("gateway:desktop:fixture", async () => {
    await assert.rejects(f.reader.read(f.id, head, async () => { throw error }), e => e === error)
  })
  assert.equal(f.lines.at(-1)?.reason, "read")
  assert.equal(f.lines.at(-1)?.suppressed, 198)
})

test("the three prior roster aliases still read and the fourth replacement explains expiration", async t => {
  const f = fixture(t)
  const first = f.earlier()
  const rotate = (limited: boolean) => f.reader.capture({ ...f.view, nativeAgents: { agents: [], limited } })
  rotate(true)
  rotate(false)
  rotate(true)
  assert.ok((await f.read(first)).data)
  assert.equal(f.lines[0]?.source, "prior-roster")
  rotate(false)
  await assert.rejects(f.read(first), { message: HISTORY_VIEW_EXPIRED })
  assert.equal(f.lines.at(-1)?.reason, "roster-replaced")
  for (let i = 0; i < 260; i++) f.reader.capture({ ...f.view, revision: i + 2 })
  await assert.rejects(f.read(first), { message: HISTORY_VIEW_EXPIRED })
  assert.equal(f.lines.at(-1)?.reason, "unknown-view", "the expiry cache is bounded")
})

test("a multipart answer logs its handoff once, a page above the limit never logs delivery", async t => {
  const f = fixture(t)
  f.view.blocks = [{ type: "text", text: "x".repeat(600_000) }]
  let frame = await f.read(head)
  assert.notEqual(frame.next, null)
  while (frame.next !== null) frame = await f.read({ kind: "part", record: frame.record, offset: frame.next })
  assert.deepEqual(f.lines.map(line => line.reason), ["multipart", "multipart"])
  f.view.revision++
  f.view.blocks = [{ type: "text", text: "界".repeat(710_000) }]
  const oversized = await f.read(head)
  assert.equal(oversized.data, "")
  assert.equal(f.lines.length, 3)
  assert.equal(f.lines.at(-1)?.reason, "page-limit")
})

test("a missing listing, missing placement and changed enrollment refuse at distinct gates", async t => {
  const f = fixture(t)
  f.owner.summary = () => undefined
  await assert.rejects(f.read(head), { message: PEER_REFUSALS.sharing })
  f.owner.summary = () => f.view
  const placement = f.owner.store.journalPlacement
  f.owner.store.journalPlacement = () => undefined
  await assert.rejects(f.read(head), { message: PEER_REFUSALS.sharing })
  f.owner.store.journalPlacement = placement
  await withHostClient("gateway:desktop:fixture", async () => {
    await assert.rejects(readPeerChunk(f.access, f.id, head, async () => {
      f.owner.enrollment = privateText + "-changed"
      return { record: privateText, offset: 0, data: privateText, next: null }
    }), AdmissionRefusedError)
  })
  assert.deepEqual(f.lines.map(line => [line.stage, line.reason]), [
    ["owner.access", "unlisted"], ["owner.access", "unplaced"], ["owner.recheck", "grant-changed"],
  ])
})

test("the views' timed weighing lets an idle view go without replacing the selected revision", async t => {
  // Reads never weigh the views; a timer does, every 30 s after a capture (LiveHistoryReader.pruneLater).
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = fixture(t)
  const first = f.earlier()
  const later = Date.now() + 11 * 60_000
  t.mock.method(Date, "now", () => later)
  f.reader.capture({ ...f.view, session: { ...f.view.session, id: randomUUID() } })
  t.mock.timers.tick(30_000)
  await assert.rejects(f.read(first), { message: HISTORY_VIEW_EXPIRED })
  assert.equal(f.lines[0]?.reason, "idle")
  assert.equal(f.lines[0]?.goneMs, 0)
})

test("a direct prefix needs the original device, enrollment and an unexpired owner view", async t => {
  const f = fixture(t)
  const first = await f.read({ ...head, prefix: true })
  assert.ok(first.prefix)
  const input = { ...head, prefix: first.prefix.token }
  f.view.revision++
  advancePrefix({ blocks: f.view.blocks, revision: f.view.revision - 1 }, f.view, f.view.blocks.length)
  const second = await f.read(input)
  assert.equal(second.prefix?.prior, first.prefix.token)
  assert.equal((await f.read(head)).prefix, undefined)
  assert.equal((await withHostClient("gateway:desktop:other", () => f.invoke(input))).prefix?.prior, undefined)
  f.owner.enrollment = "other"
  f.view.revision++
  advancePrefix({ blocks: f.view.blocks, revision: f.view.revision - 1 }, f.view, f.view.blocks.length)
  const changed = await f.read(input)
  assert.ok(changed.prefix)
  assert.equal(changed.prefix.prior, undefined)
  f.owner.enrollment = privateText
  f.threads.clear()
  await assert.rejects(f.read(input), AdmissionRefusedError)
  f.threads.add(f.thread)
  f.reader.released(f.id)
  f.view.revision++
  assert.equal((await f.read(input)).prefix?.prior, undefined)
  assert.ok(!JSON.stringify(f.lines).includes(first.prefix.token))
})

test("an owner proof miss keeps its own correlation after routine head suppression", async t => {
  const f = fixture(t)
  const first = await f.read({ ...head, prefix: true })
  assert.ok(first.prefix)
  for (let i = 0; i < 60; i++) await f.read(head)
  const before = { ...f.view }
  f.view.blocks = before.blocks.with(-81, { type: "text", text: "edited" })
  f.view.revision++
  advancePrefix(before, f.view, f.view.blocks.length - 81)
  const input = { ...head, prefix: first.prefix.token }
  const correlation = randomUUID()
  assert.equal((await f.read(input, correlation)).prefix?.prior, undefined)
  const line = f.lines.find(item => item.correlationId === correlation)
  assert.equal(line?.proofMiss, "changed")
  assert.ok(Number(line.suppressed) >= 60)
  f.reader.paged(f.id)
  for (let i = 0; i < 60; i++) await f.read(input)
  assert.equal(f.lines.filter(item => item.proofMiss === "paged").length, 3)
  assert.ok(!JSON.stringify(f.lines).includes(first.prefix.token))
})

// Another copy's captures push out a copy's views; a window's leave them (`COPY_VIEWS`).
for (const pressure of ["copy", "memory"] as const)
  test(`a fresh owner can certify an unchanged span after ${pressure} pressure without reopening an expired cursor`, async t => {
    const f = fixture(t)
    const first = await f.read({ ...head, prefix: true })
    assert.ok(first.prefix)
    const token = first.prefix.token
    if (pressure === "memory") {
      // Count a heavy snapshot using one shared allocation, outside its returned head.
      const entry = { type: "text" as const, text: "x".repeat(1024 * 1024) }
      f.reader.capture({ ...f.view, session: { ...f.view.session, id: randomUUID() },
        blocks: [...Array.from({ length: 65 }, () => entry), ...f.view.blocks] })
      // A capture over budget weighs the views on a turn of its own, after what it serves has gone out.
      await new Promise(resolve => setImmediate(resolve))
    }
    for (let i = 0; i < 12; i++) {
      const before = { ...f.view }
      f.view.revision++
      f.view.blocks = before.blocks.with(-1, { type: "text", text: String(i) })
      advancePrefix(before, f.view, before.blocks.length - 1)
      if (pressure === "copy" && i < 4) f.reader.capture({ ...f.view }, undefined, undefined, true)
    }
    const expired = { kind: "earlier", passive: "peer", token, before: { blocks: 85, base: 0 } } as const
    await assert.rejects(f.read(expired), { message: HISTORY_VIEW_EXPIRED })
    assert.equal(f.lines.at(-1)?.reason, pressure === "memory" ? "memory" : "replaced")
    const reply = await f.read({ ...head, prefix: token })
    assert.equal(reply.prefix?.prior, token)
    assert.equal(f.lines.find(line => line.proofFrom)?.proofFrom, pressure === "memory" ? "memory" : "replaced")
    await assert.rejects(f.read(expired), { message: HISTORY_VIEW_EXPIRED })
  })

for (const [event, why] of [
  ["page", "paged"], ["release", "released"], ["reload", "loaded"], ["hidden", "changed"],
  ["gap", "untracked"], ["epoch", "identity"], ["grant", "scope"], ["device", "scope"],
  ["base", "base"], ["replaced base", "base"], ["mask", "mask"],
  ["idle", "idle"], ["other reader", "missing"], ["mark limit", "mark-lost"],
] as const) test(`eviction leaves no usable proof across ${event}`, async t => {
  const f = fixture(t)
  const host = new HostStopping()
  let mask = {}
  host.masked = text => text
  host.maskVersion = () => mask
  if (event === "replaced base") f.view.base = {
    ref: { harness: f.view.session.harness, path: "base", nativeId: privateText },
    entries: [], start: 0, total: 0, hasEarlier: false,
  }
  const first = await host.run(() => f.read({ ...head, prefix: true }))
  assert.ok(first.prefix)
  const input = { ...head, prefix: first.prefix.token }
  const start = Date.now()
  let now = start + 540_000
  if (event === "idle") t.mock.method(Date, "now", () => now)
  const revise = () => {
    const before = { ...f.view }
    const at = event === "hidden" ? 45 : before.blocks.length - 1
    f.view.revision++
    f.view.blocks = before.blocks.with(at, { type: "text", text: "revision" })
    if (event !== "gap") advancePrefix(before, f.view, at)
  }
  for (let i = 0; i < 4; i++) {
    revise()
    if (event === "mark limit") await host.run(() => f.read({ ...head, prefix: true }))
    else f.reader.capture({ ...f.view }, undefined, undefined, true)
  }
  await assert.rejects(f.read({ kind: "earlier", token: first.prefix.token, before: { blocks: 85, base: 0 } }),
    { message: HISTORY_VIEW_EXPIRED })
  if (event === "page") f.reader.paged(f.id)
  if (event === "release") f.reader.released(f.id)
  if (event === "reload") f.reader.loaded(f.id)
  if (event === "epoch") f.view.epoch = randomUUID()
  if (event === "grant") f.owner.enrollment = "changed"
  if (event === "base") f.view.baseCoveredBlocks = 1
  if (event === "replaced base") f.view.base = { ...f.view.base! }
  if (event === "mask") mask = {}
  // Eviction nine minutes into the lease must leave only the last minute.
  now = start + 610_000
  revise()
  const correlation = randomUUID()
  const reader = event === "other reader" ? new LiveHistoryReader() : f.reader
  const result = await host.run(() => withHostClient("gateway:desktop:" + (event === "device" ? "other" : privateText),
    () => readPeerChunk(f.access, f.id, input, (published, grant, scope) =>
      reader.read(f.id, input, async () => ({ ...f.view }), undefined, undefined, published, grant, scope)), true, correlation))
  assert.ok(result.prefix)
  assert.equal(result.prefix.prior, undefined)
  assert.equal(f.lines.find(line => line.correlationId === correlation)?.proofMiss, why)
})

test("a roster alias proves the history it named, never the roster that replaced it", async t => {
  const f = fixture(t)
  const first = await f.read({ ...head, prefix: true })
  assert.ok(first.prefix)
  const token = first.prefix.token
  f.view.nativeAgents = { agents: [], limited: true }
  const correlation = randomUUID()
  const renamed = await f.read({ ...head, prefix: token }, correlation)
  assert.equal(renamed.prefix?.prior, token)
  assert.notEqual(renamed.prefix?.token, token)
  assert.equal(JSON.parse(renamed.data).nativeAgents.limited, true, "the page itself brings the new roster")
  assert.equal(f.lines.find(line => line.correlationId === correlation)?.proofMiss, undefined)
  // Naming the old view cannot pass for the roster it no longer has.
  const { epoch, revision } = f.view
  assert.notEqual(JSON.parse((await f.read({ ...head, epoch, ifCurrent: { token, revision } })).data).kind, "unchanged")
  assert.ok((await f.read({ kind: "earlier", token, before: { blocks: 85, base: 0 } })).data)
})
