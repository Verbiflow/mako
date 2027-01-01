import "./test-history-sizing.ts"
import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { z } from "zod"
import { setImmediate as tick } from "node:timers/promises"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { ContentWeights } from "@mako/host/contracts/residency"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { arrayBlocks, countedBefore, historyJsonChunks, type HeldCounts } from "@mako/host/contracts/history-pages"
import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"
import { LIVE_HISTORY_CHUNK_CHARS, SNAPSHOT_CHUNK_CHARS, LiveHistoryChunkSchema, LiveHistoryReadSchema, readHistoryParts, type LiveHistoryRead, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { auditSnapshot, auditId } from "./performance-audit-fixtures"

const samples: unknown[] = [null, false, 0, "", [undefined, undefined, null], { no: undefined, yes: ["a\n\"\\\t", "\ud800", "😀東京"] }]
function equalDetail<Actual, Expected>(actual: Actual, expected: Expected): void {
  const { historyVersion, ...content } = z.object({ historyVersion: z.string().uuid() }).passthrough().parse(actual)
  assert.ok(historyVersion)
  assert.deepEqual(content, expected)
}
samples.push(JSON.parse('{"__proto__":{"retained":true},"constructor":"data"}'))
for (const value of samples) {
  const result = [...historyJsonChunks(value, 3)].join("")
  assert.deepEqual(JSON.parse(result), JSON.parse(JSON.stringify(value)))
}

// A value of plain JSON under the room framed whole is JSON.stringify's own text; one past it, the same JSON in pieces;
// one JSON can't carry still refuses, framed whole or not.
for (const value of [{ blocks: [{ type: "text", id: "a", text: "b" }], n: [1, -0, 2.5], ok: true, gone: undefined }, ["x", [null, { y: "z" }]]])
  assert.equal([...historyJsonChunks(value, 7)].join(""), JSON.stringify(value))
const wide = { text: "w".repeat(70 * 1024), list: Array.from({ length: 5000 }, (_, index) => ({ index })) }
assert.deepEqual(JSON.parse([...historyJsonChunks(wide, 1024)].join("")), wide)
// A large request list frames in bounded runs. One oversized item still streams between the runs.
{
  const rows = Array.from({ length: 3000 }, (_, index) => ({ index, text: 'a"😀'.repeat(32) }))
  const large = "z".repeat(512 * 1024)
  const value = [...rows, large, undefined, ...rows]
  const expected = JSON.stringify(value)
  const stringify = mock.method(JSON, "stringify")
  try {
    const chunks = [...historyJsonChunks(value, 1024)]
    assert.equal(chunks.join(""), expected)
    assert.ok(chunks.every(part => part.length <= 1024))
    assert.ok(stringify.mock.calls.every(call => (call.result?.length ?? 0) < large.length))
    assert.ok(stringify.mock.callCount() < 100, "long lists must not encode every row separately")
  } finally {
    stringify.mock.restore()
  }
  assert.throws(() => [...historyJsonChunks([...rows, Number.NaN], 1024)], /JSON can't carry/)
}
// A boxed string frames as its string, as before.
assert.equal([...historyJsonChunks({ s: new String("boxed") }, 64)].join(""), '{"s":"boxed"}')
for (const odd of [{ n: Number.NaN }, [Number.POSITIVE_INFINITY], { at: new Date(0) }])
  assert.throws(() => [...historyJsonChunks(odd, 64)], /JSON can't carry/)

// A page's counts of the blocks before it, carried from an earlier revision's or an earlier page's, are what a walk of
// every block counts: forward as blocks are added, back to an earlier page, and from the start when an early block changed.
{
  const blocks: Entry[] = []
  for (let turn = 0; turn < 400; turn++) {
    const asked: Entry = { type: "user", id: `u${turn}`, text: `ask ${turn}` }
    if (turn % 3) asked.requestId = `r${turn}`
    blocks.push(asked)
    blocks.push({ type: "text", id: `t${turn}`, text: `answer ${turn}` })
  }
  const walked = (list: Entry[], index: number, covered: number) => ({ index, covered, ...arrayBlocks(list).before(index, covered) })
  let earlier = blocks
  let counts: HeldCounts = countedBefore(blocks, 300, 4)
  assert.deepEqual(counts, walked(blocks, 300, 4))
  for (const index of [520, 760, 700, 710, 799, 200]) {
    const next = earlier.slice()
    next.push({ type: "text", id: `more${index}`, text: "more" })
    counts = countedBefore(next, index, 4, earlier, counts)
    assert.deepEqual(counts, walked(next, index, 4), `counted to ${index}`)
    earlier = next
  }
  const changed = earlier.slice()
  changed[10] = { type: "user", id: "u-new", text: "edited", requestId: "r-new" }
  assert.deepEqual(countedBefore(changed, 700, 4, earlier, counts), walked(changed, 700, 4))
  assert.deepEqual(countedBefore(earlier, 700, 0, earlier, counts), walked(earlier, 700, 0), "another covered start counts again")
}

async function read<T>(reader: LiveHistoryReader, source: LiveSnapshot, input: LiveHistoryRead): Promise<T> {
  let part = await reader.read(source.session.id, input, async () => source)
  const record = part.record
  const pieces: string[] = []
  let offset = 0
  for (;;) {
    assert.equal(part.record, record)
    assert.equal(part.offset, offset)
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 2 * 1024 * 1024, "Every frame stays below 2 MiB")
    pieces.push(part.data)
    offset += part.data.length
    if (part.next === null) {
      assert.equal(part.total, offset)
      break
    }
    assert.equal(part.next, offset)
    part = await reader.read(source.session.id, { kind: "part", record, offset }, async () => { throw new Error("A part must not recapture history") })
  }
  // SAFETY: this fixture reads the typed source supplied to this reader above.
  return JSON.parse(pieces.join("")) as T
}

// A rejected cursor must say which retained boundary it crossed, without
// logging the view token, its entries, or the request body.
{
  const source = auditSnapshot(6)
  source.epoch = "cursor-diagnostic"
  source.baseCoveredBlocks = 6
  source.base = { ref: { harness: "fixture", nativeId: "private-native-id", path: "private-path" },
    start: 10, total: 13, hasEarlier: false,
    entries: [0, 1, 2].map(n => ({ type: "user", id: `saved-${n}`, text: "private saved content" })) }
  const reader = new LiveHistoryReader()
  const view = reader.capture(source)
  const token = view.history!.token
  const said: HostLogLine[] = []
  const stop = followHostLog(line => { if (line.scope === "history") said.push(line) })
  try {
    const controls = [
      { before: { blocks: source.blocks.length + 1, base: 13 }, reason: "blocks-after-end" },
      { before: { blocks: 5, base: 13 }, reason: "blocks-before-covered" },
      { before: { blocks: 6, base: 9 }, reason: "base-before-start" },
      { before: { blocks: 6, base: 14 }, reason: "base-after-end" },
    ]
    for (const { before, reason } of controls) {
      said.length = 0
      await assert.rejects(read(reader, source, { kind: "earlier", token, before }), /Invalid retained history cursor/)
      assert.equal(said.length, 1, "one cursor rejection has one diagnostic")
      const fields = said[0]!.fields!
      assert.equal(fields.reason, reason)
      assert.equal(fields.page, "earlier")
      assert.equal(fields.outcome, "failed")
      for (const name of ["conversation", "epoch", "beforeBlocks", "beforeBase", "baseStart", "baseEnd", "token"])
        assert.ok(!(name in fields), "the refusal identifies the failed check without any cursor coordinates")
    }
    said.length = 0
    await assert.rejects(read(reader, source, { kind: "range", token,
      from: { blocks: 6, base: 13 }, to: { blocks: source.blocks.length + 1, base: 13 } }), /Invalid retained history cursor/)
    assert.equal(said[0]!.fields?.page, "range", "a range reports its failing endpoint")
    assert.equal(said[0]!.fields?.reason, "blocks-after-end")
    const serialized = JSON.stringify(said)
    for (const privateValue of [token, source.epoch, source.session.id, "private saved content", "private-path", "private-native-id"])
      assert.ok(!serialized.includes(privateValue), "cursor diagnostics contain no private content or view tokens")
    said.length = 0
    const valid = await read<LiveHistoryPage>(reader, source, { kind: "earlier", token, before: { blocks: 6, base: 13 } })
    assert.deepEqual(valid.base!.entries, source.base.entries, "a valid continuation keeps every saved entry")
    assert.equal(valid.history.before, null)
    assert.equal(said.length, 0, "a valid continuation is quiet")
    assert.throws(() => LiveHistoryReadSchema.parse({ kind: "earlier", token, before: { blocks: -1, base: 13 } }))
    await assert.rejects(reader.read("another-conversation", { kind: "earlier", token, before: { blocks: 6, base: 13 } }, async () => source), /expired/)
    assert.equal(said[0]!.fields?.reason, "wrong-view", "a foreign view retains its own refusal")
    reader.released(source.session.id)
    await assert.rejects(read(reader, source, { kind: "earlier", token, before: { blocks: 6, base: 13 } }), /expired/)
    assert.equal(said.at(-1)!.fields?.reason, "released", "an expired view retains its own refusal")
  } finally { stop() }
  console.log("PASS: rejected history cursors name their boundary and read kind without logging content or tokens")
}

for (const [index, provider] of registeredHarnessIds().entries()) {
  const source = auditSnapshot(300, provider, 256, 120 * 1024)
  source.session.id = auditId(100 + index)
  source.epoch = "source-epoch"
  source.baseCoveredBlocks = 6
  source.base = { ref: { harness: provider, nativeId: "base", path: "fixture" }, start: 0, total: 160, hasEarlier: false,
    entries: Array.from({ length: 160 }, (_, n) => ({ type: "user", id: `base-${n}`, text: `Base ${n}` })) }
  const reader = new LiveHistoryReader()
  const first = await read<LiveSnapshot>(reader, source, { kind: "snapshot" })
  const conditional = { kind: "snapshot" as const, epoch: source.epoch,
    ifCurrent: { token: first.history!.token, revision: source.revision } }
  assert.deepEqual(await read(reader, source, conditional),
    { kind: "unchanged", token: first.history!.token, revision: source.revision, epoch: source.epoch })
  const otherEpoch = await read<LiveSnapshot>(reader, { ...source, epoch: "new-owner" }, conditional)
  assert.equal(otherEpoch.epoch, "new-owner")
  assert.notEqual(otherEpoch.history!.token, first.history!.token, "A new owner cannot acknowledge the old view")
  assert.ok(first.history?.before)
  assert.ok(first.blocks.length < source.blocks.length)
  assert.ok(Buffer.byteLength(JSON.stringify(source)) > 32 * 1024 * 1024)
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 512 * 1024)
  assert.deepEqual(first.requests, source.requests, "Receipts remain complete")
  const held = source.blocks.slice(0, first.history!.blockStart).flatMap(block => block.type === "user" && block.requestId ? [block.requestId] : [])
  assert.ok(source.blocks.slice(0, 6).some(block => block.type === "user" && block.requestId), "The fixture covers a prompt with the native base")
  assert.deepEqual(first.history!.earlierRequests, held, "Covered and unloaded prompts stay on screen by request id")
  const blocks = [...first.blocks]
  const entries = [...first.base!.entries]
  let page: LiveHistoryPage = { ...first, history: first.history! }
  let pages = 1
  while (page.history?.before) {
    const before = page.history.before
    page = await read<LiveHistoryPage>(reader, source, { kind: "earlier", token: first.history!.token, before })
    assert.equal(page.history!.blockEnd, before.blocks)
    assert.equal(page.history!.blockStart + page.blocks.length, page.history!.blockEnd)
    blocks.unshift(...page.blocks)
    entries.unshift(...page.base!.entries)
    pages++
    assert.ok(pages < 30, "Every page makes progress")
  }
  assert.equal(blocks.length, source.blocks.length - 6)
  assert.deepEqual(entries, source.base!.entries, "All earlier native entries survive")
  const prompts = blocks.filter(block => block.type === "user").map(block => block.text)
  assert.deepEqual(prompts, source.blocks.slice(6).filter(block => block.type === "user").map(block => block.text))
  const tool = first.blocks.find(block => block.type === "tool")
  assert.ok(tool?.type === "tool" && tool.historyRest)
  const full = await read(reader, source, { kind: "detail", token: first.history!.token, at: { kind: "live", index: tool.historyRest.index } })
  equalDetail(full, source.blocks[tool.historyRest.index])
  const later = { ...source, revision: 2, blocks: [...source.blocks.slice(0, -1), { type: "text" as const, text: "newer" }] }
  await read(reader, later, { kind: "snapshot" })
  assert.deepEqual(await read(reader, later, { kind: "detail", token: first.history!.token, at: { kind: "live", index: source.blocks.length - 1 } }), source.blocks.at(-1), "Old token remains immutable")
  await assert.rejects(reader.read("wrong-owner", { kind: "earlier", token: first.history!.token, before: { blocks: 6, base: 1 } }, async () => source), /expired/)
  console.log(`${provider}: >32 MiB history -> ${Buffer.byteLength(JSON.stringify(first))} byte initial view, ${pages} pages, full receipts and tool content`)
}

// A single record larger than the old response ceiling, including escaped and
// surrogate content at chunk boundaries, is lossless without giant JSON encoding.
const giant = auditSnapshot(1, "fixture")
giant.blocks[1] = { type: "tool", id: "giant", title: "Read", status: "completed", input: "command", output: '😀\n"\\'.repeat(6_000_000) }
const giantReader = new LiveHistoryReader()
const summary = { session: giant.session, revision: giant.revision, createdAt: giant.createdAt }
assert.equal(giantReader.present(summary), summary, "A lightweight live summary is not a snapshot")
assert.deepEqual(giantReader.present([summary]), [summary])
assert.equal(giantReader.present({ snapshot: null }).snapshot, null)
assert.ok(giantReader.present({ snapshot: giant }).snapshot.history)
const giantView = await read<LiveSnapshot>(giantReader, giant, { kind: "snapshot" })
assert.ok(JSON.stringify(giantView).length < 32_000)
equalDetail(await read(giantReader, giant, { kind: "detail", token: giantView.history!.token, at: { kind: "live", index: 1 } }), giant.blocks[1])
const concurrent = await Promise.all(Array.from({ length: 12 }, () => giantReader.read(giant.session.id,
  { kind: "detail", token: giantView.history!.token, at: { kind: "live", index: 1 } }, async () => giant)))
for (const part of concurrent) {
  assert.notEqual(part.next, null)
  const next = await giantReader.read(giant.session.id, { kind: "part", record: part.record, offset: part.next! }, async () => giant)
  assert.equal(next.offset, part.next, "Concurrent active reads are never evicted by the completed-read cache")
  assert.deepEqual(await giantReader.read(giant.session.id, { kind: "part", record: part.record, offset: 0 }, async () => giant), part)
}

// Production renderer state: prepend an old page while a newer live batch lands.
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive: receivingThroughTheDoor, readingLive: readingThroughTheDoor } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingThroughTheDoor, readingThroughTheDoor)
const { hydrateLive, loadEarlierLive, applyLiveSnapshot, applyLiveBatch } = await import("../src/state/live-recovery")
const { loadLiveHistoryDetail, completeLiveAnswer } = await import("../src/state/live-history")
installMockBridge()
// Host starts as a host names them (`LiveConversations.epoch`): their generation on one data root, in the order they ran.
const startNamed = (generation: number) => `g${generation}.pagingroot.s${generation}`
let steers = 3
const source = { ...auditSnapshot(80, "claude", 256, 4096), epoch: startNamed(1) }
const id = source.session.id
const reader = new LiveHistoryReader()
let gate: Promise<void> | undefined
let arrived = () => {}
let snapshotGate: Promise<void> | undefined
let snapshotArrived = () => {}
const liveRead: MakoBridge["liveRead"] = async (_id, input) => {
  const result = await reader.read(id, input, async () => source)
  if (input.kind === "earlier" && gate) { arrived(); await gate }
  if (input.kind === "snapshot" && snapshotGate) { snapshotArrived(); await snapshotGate }
  return result
}
const bridge = mock.method(getMako(), "liveRead", liveRead)
try {
  assert.equal(await hydrateLive(id), true)
  acpStore.set({ activeKey: id })
  const initial = acpStore.get().conversations[id]!
  assert.ok(initial.history?.before)
  const stableLastMessage = initial.projection!.messages.at(-1)!.id
  const released = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  gate = released.promise
  arrived = waiting.resolve
  const loading = loadEarlierLive(id)
  await waiting.promise
  const newApproval = { id: "new-question", sessionId: id, title: "Allow the newer command?", options: [{ optionId: "allow", name: "Allow" }] }
  applyLiveBatch({ id, revision: 2, epoch: source.epoch, updates: [{ kind: "text", id: "text-79", text: " APPENDED" }],
    permissions: [newApproval],
    requests: [...source.requests, { id: auditId(999), text: "New queued prompt", status: "queued", attachments: [] }],
    changedFrom: source.blocks.length - 1, blockCount: source.blocks.length })
  released.resolve()
  await loading
  gate = undefined
  let current = acpStore.get().conversations[id]!
  assert.equal(current.revision, 2, "Earlier page cannot rewind current control revision")
  assert.equal(current.requests!.at(-1)!.id, auditId(999), "Earlier page cannot erase a newer prompt receipt")
  assert.ok(current.kind === "live")
  assert.deepEqual(current.permission, newApproval, "Earlier page cannot clear a newer approval")
  const appended = current.blocks.at(-1)
  assert.ok(appended?.type === "text" && appended.text.endsWith(" APPENDED"))
  assert.equal(current.projection!.messages.at(-1)!.id, stableLastMessage)
  const preview = current.blocks.find(block => block.type === "tool" && block.historyRest)
  assert.ok(preview?.type === "tool" && preview.historyRest)
  await loadLiveHistoryDetail(id, current.history!.token, { kind: "live", index: preview.historyRest.index })
  current = acpStore.get().conversations[id]!
  const detail = current.blocks.find(block => block.type === "tool" && block.id === preview.id)
  assert.ok(detail?.type === "tool" && !detail.historyRest && detail.output!.length > 2048)
  const oldest = current.history!.blockStart
  source.revision = 3
  source.requests = current.requests!
  source.permissions = [newApproval]
  source.blocks = [...source.blocks.slice(0, -1), { type: "text", id: "text-79", text: "Latest full response APPENDED" }]
  assert.equal(await hydrateLive(id), true)
  assert.equal(acpStore.get().conversations[id]!.history!.blockStart, oldest, "Refresh preserves the range explicitly loaded by the reader")
  const refreshed = acpStore.get().conversations[id]!
  assert.equal(refreshed.blocks.find(block => block.type === "tool" && block.id === preview.id), detail,
    "Unrelated revisions retain the expanded output by immutable content identity")
  await hydrateLive(id)
  assert.equal(acpStore.get().conversations[id], refreshed, "Unchanged refresh preserves the complete projection reference")
  source.revision++
  source.blocks = source.blocks.map(block => block.type === "tool" && block.id === preview.id
    ? { ...block, output: "Changed output ".repeat(500) } : block)
  await hydrateLive(id)
  const updated = acpStore.get().conversations[id]!
  const changedTool = updated.blocks.find(block => block.type === "tool" && block.id === preview.id)
  assert.ok(changedTool?.type === "tool" && changedTool.historyRest)
  assert.notEqual(changedTool.historyVersion, detail.historyVersion, "Changed output invalidates an expanded result even with the same tool ID")
  await loadLiveHistoryDetail(id, updated.history!.token, { kind: "live", index: preview.historyRest.index })
  const reloaded = acpStore.get().conversations[id]!.blocks.find(block => block.type === "tool" && block.id === preview.id)
  assert.ok(reloaded?.type === "tool" && reloaded.output === "Changed output ".repeat(500))
  // A reconnect supersedes an outstanding older page. New approvals/receipts
  // and a new epoch survive its eventual arrival unchanged.
  const late = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  gate = late.promise
  arrived = requested.resolve
  const stale = loadEarlierLive(id)
  await requested.promise
  const reopened = await read<LiveSnapshot>(reader, { ...source, revision: 1, epoch: startNamed(2) }, { kind: "snapshot" })
  applyLiveSnapshot(reopened)
  late.resolve()
  await stale
  assert.equal(acpStore.get().conversations[id]!.history!.token, reopened.history!.token)
  assert.equal(acpStore.get().conversations[id]!.blocks.length, reopened.blocks.length)
  gate = undefined
  // One answer crosses multiple pages, including a steer whose question is
  // outside the first page. Copy resolves the whole answer without UI mutation.
  source.base = null
  source.blocks = [{ type: "user", requestId: "question", text: "Question" },
    ...Array.from({ length: 240 }, (_, n) => n === 220
      ? { type: "user" as const, text: "Steer", steeringFor: "question" }
      : { type: "text" as const, id: `part-${n}`, text: `Part ${n}.` })]
  source.requests = []
  applyLiveSnapshot(await read<LiveSnapshot>(reader, { ...source, revision: 10, epoch: startNamed(3) }, { kind: "snapshot" }))
  const copyView = acpStore.get().conversations[id]!
  const exchange = copyView.projection!.exchanges[0]!
  assert.equal(exchange.prompt, undefined)
  assert.equal(copyView.projection!.exchanges.length, 1, "A partial steer is not a separate question")
  const fullProjection = (await import("../src/state/live-projection")).projectLive(source)
  const expected = (await import("../src/lib/exchanges")).responseText(fullProjection.exchanges[0]!)
  assert.equal(await completeLiveAnswer(id, exchange), expected)
  assert.equal(acpStore.get().conversations[id], copyView, "Copy leaves the reading position and state intact")
  // A running turn longer than one page, then a steer, on every harness and
  // for hosts that do and do not name earlier prompts. The first page starts
  // after the running prompt: that prompt is not redrawn at the end, and once
  // its page loads it appears once, with the steer inside its answer.
  for (const harness of registeredHarnessIds()) {
    for (const namesEarlier of [true, false]) {
      const label = `${harness}${namesEarlier ? "" : " (no earlierRequests)"}`
      const prompt = `${harness}-running`
      const steer = `${harness}-steer`
      const long: LiveSnapshot = { ...source, epoch: startNamed((steers += 1)), revision: 30, base: null, baseCoveredBlocks: 0,
        session: { ...source.session, harness, status: "running" },
        requests: [
          { id: `${harness}-earlier`, text: "Earlier question", attachments: [], status: "completed" },
          { id: prompt, text: "Running prompt", attachments: [], status: "dispatching" },
        ],
        blocks: [
          { type: "user", requestId: `${harness}-earlier`, text: "Earlier question" },
          { type: "text", id: "earlier-answer", text: "Earlier answer." },
          { type: "user", requestId: prompt, text: "Running prompt" },
          ...Array.from({ length: 300 }, (_, n) => n % 3 === 0
            ? { type: "tool" as const, id: `tool-${n}`, title: "Read", toolKind: "read", status: "completed", input: "{}", output: `Output ${n}` }
            : { type: "text" as const, id: `work-${n}`, text: `Work ${n}.` }),
          { type: "user", requestId: steer, steeringFor: prompt, text: "Steer" },
          ...Array.from({ length: 20 }, (_, n) => ({ type: "text" as const, id: `after-${n}`, text: `After ${n}.` })),
        ] }
      const view = await read<LiveSnapshot>(reader, long, { kind: "snapshot" })
      assert.ok(view.history!.blockStart > 2, `${label}: the first page starts after the running prompt`)
      applyLiveSnapshot(namesEarlier ? view : { ...view, history: { ...view.history!, earlierRequests: [] } })
      const tail = acpStore.get().conversations[id]!.projection!
      assert.ok(!tail.messages.some((message) => message.id === `acp-request-${prompt}`),
        `${label}: the unloaded running prompt is not redrawn`)
      assert.equal(tail.exchanges.length, 1, `${label}: the steer stays in the answer, not a new question`)
      assert.equal(tail.exchanges[0]!.prompt, undefined)
      assert.ok(tail.exchanges[0]!.response.some((message) => message.id === `acp-request-${steer}`))
      for (let pages = 0; acpStore.get().conversations[id]!.history!.blockStart > 2; pages++) {
        assert.ok(pages < 20, `${label}: every earlier page makes progress`)
        await loadEarlierLive(id)
      }
      const full = acpStore.get().conversations[id]!.projection!
      assert.equal(full.messages.filter((message) => message.id === `acp-request-${prompt}`).length, 1,
        `${label}: the running prompt appears exactly once`)
      const last = full.exchanges.at(-1)!
      assert.equal(last.id, `acp-request-${prompt}`, `${label}: the running prompt heads the last exchange`)
      assert.ok(last.response.some((message) => message.id === `acp-request-${steer}`), `${label}: the steer is inside its answer`)
      assert.deepEqual(full.exchanges.map((exchange) => exchange.id), [`acp-request-${harness}-earlier`, `acp-request-${prompt}`])
    }
  }
  console.log("PASS: long turn then steer shows the running prompt once on every harness, with or without earlierRequests")
  source.blocks = []
  // A host start after the steers' above: a window never goes back to a start it has heard a newer one of.
  source.epoch = startNamed((steers += 1))
  source.revision = 20
  source.base = { ref: { harness: "claude", nativeId: "cache", path: "fixture" }, start: 0, hasEarlier: false, total: 1,
    entries: [{ type: "tool", id: "native-cache", name: "read", status: "completed", output: "native".repeat(1000) }] }
  await hydrateLive(id)
  const nativeView = acpStore.get().conversations[id]!
  await loadLiveHistoryDetail(id, nativeView.history!.token, { kind: "base", id: "native-cache" })
  const nativeFull = acpStore.get().conversations[id]!.base!.entries[0]!
  assert.ok(nativeFull.type === "tool")
  assert.equal(nativeFull.output, "native".repeat(1000), "The detail replaces the preview with the whole call")
  source.revision++
  await hydrateLive(id)
  const retainedNative = acpStore.get().conversations[id]!.base!.entries[0]!
  assert.equal(retainedNative, nativeFull, "Unchanged native output survives an unrelated revision")
  source.revision++
  source.base = { ...source.base, entries: [{ type: "tool", id: "native-cache", name: "read", status: "completed", output: "new native".repeat(1000) }] }
  await hydrateLive(id)
  const changedNativeTool = acpStore.get().conversations[id]!.base!.entries[0]!
  assert.ok(changedNativeTool.type === "tool")
  assert.notEqual(changedNativeTool.historyVersion, nativeFull.historyVersion, "Changed native output invalidates its expanded cache")
  await tick()
  console.log("PASS: renderer page/stream merge, stable message identity, lazy detail and reconnect fencing")
  // An earlier page asked for while the conversation is read again (an owner back, a repair completed) is put before
  // what that read draws, not drawn and then taken away when the read lands over the window it began with.
  source.epoch = startNamed((steers += 1))
  source.base = null
  source.baseCoveredBlocks = 0
  source.blocks = Array.from({ length: 400 }, (_, n) => ({ type: "text" as const, id: `again-${n}`, text: `Again ${n}.` }))
  await hydrateLive(id)
  const newest = acpStore.get().conversations[id]!.history!.blockStart
  assert.ok(newest > 0 && acpStore.get().conversations[id]!.history!.before, "the newest page has earlier ones")
  source.revision++
  source.blocks = [...source.blocks, { type: "text", id: "again-new", text: "Written while the owner was away." }]
  const landed = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  snapshotGate = landed.promise
  snapshotArrived = reading.resolve
  const again = hydrateLive(id, false, false, false, "listed-again")
  await reading.promise
  snapshotGate = undefined
  const page = loadEarlierLive(id)
  for (let turn = 0; turn < 5; turn++) await tick()
  landed.resolve()
  await Promise.all([again, page])
  const paged = acpStore.get().conversations[id]!
  assert.ok(paged.history!.blockStart < newest, "the earlier page stays before the newest one")
  assert.equal(paged.blocks.at(-1)?.id, "again-new", "and the read's news is drawn")
  console.log("PASS: an earlier page asked for during a reread stays drawn once the reread lands")
} finally { bridge.mock.restore(); Reflect.deleteProperty(globalThis, "window") }

// A legacy retained native base with earlier pages still uses the original
// checkpoint, rather than mixing a fresh source with the saved conversation.
const legacy = auditSnapshot(0)
legacy.base = { ref: { harness: "fixture", nativeId: "legacy", path: "legacy" }, checkpoint: 10,
  start: 2, total: 4, hasEarlier: true, entries: [{ type: "user", id: "u2", text: "two" }, { type: "user", id: "u3", text: "three" }] }
const native = new LiveHistoryReader(async () => ({ ...legacy.base!, start: 0, hasEarlier: false,
  entries: [{ type: "user", id: "u0", text: "zero" }, { type: "user", id: "u1", text: "one" }] }))
const tail = await read<LiveSnapshot>(native, legacy, { kind: "snapshot" })
const earlier = await read<LiveSnapshot>(native, legacy, { kind: "earlier", token: tail.history!.token, before: tail.history!.before! })
assert.deepEqual(earlier.base!.entries.map(entry => entry.type === "user" ? entry.text : ""), ["zero", "one"])
assert.equal(earlier.history!.before, null)
console.log("PASS: legacy native-page continuation without truncation")

const nativeOutput: Entry = { type: "tool", id: "call-1", name: "read", status: "completed", output: "whole native result" }
const partial = { ...legacy, base: { ...legacy.base!, start: 0, hasEarlier: false,
  entries: [{ ...nativeOutput, output: "whole", outputLength: nativeOutput.output!.length }] } }
let changed = false
const asked: string[] = []
const nativeDetail = new LiveHistoryReader(async () => ({ ...partial.base, checkpoint: changed ? 11 : 10 }), async (_path, entryId) => {
  asked.push(entryId)
  return nativeOutput
})
const partialView = await read<LiveSnapshot>(nativeDetail, partial, { kind: "snapshot" })
const address = { kind: "base" as const, id: "call-1" }
equalDetail(await read(nativeDetail, partial, { kind: "detail", token: partialView.history!.token, at: address }), nativeOutput)
assert.deepEqual(asked, ["call-1"], "The whole call is read from the record by its id")
const unknown = { kind: "detail" as const, token: partialView.history!.token, at: { kind: "base" as const, id: "not-in-view" } }
await assert.rejects(read(nativeDetail, partial, unknown), "An id the view does not hold is refused")
changed = true
await assert.rejects(read(nativeDetail, partial, { kind: "detail", token: partialView.history!.token, at: address }), /native history changed/)
console.log("PASS: native preview completion and changed-source refusal")

const evictedReader = new LiveHistoryReader()
const expiring = auditSnapshot(0)
expiring.epoch = "eviction"
const oldView = evictedReader.capture(expiring)
const current = { kind: "snapshot" as const, epoch: expiring.epoch, ifCurrent: { token: oldView.history!.token, revision: expiring.revision } }
// Other conversations streaming never push out the view of the one being read.
for (let n = 0; n < 40; n++) evictedReader.capture({ ...expiring, session: { ...expiring.session, id: auditId(5000 + n) } })
assert.deepEqual(await read(evictedReader, expiring, current), { kind: "unchanged", token: oldView.history!.token, revision: expiring.revision, epoch: expiring.epoch },
  "A conversation's view outlasts other conversations' captures")
// Its own newer views do.
for (let n = 1; n <= 4; n++) evictedReader.capture({ ...expiring, revision: expiring.revision + n })
const recaptured = await read<LiveSnapshot>(evictedReader, expiring, { kind: "snapshot", epoch: expiring.epoch,
  ifCurrent: { token: oldView.history!.token, revision: expiring.revision } })
assert.notEqual(recaptured.history!.token, oldView.history!.token, "Eviction returns a fresh usable view, never an unchanged acknowledgement")
console.log("PASS: conditional refresh owner/epoch and eviction fences")

{
  // Views weigh only what they keep alive beyond memory: a held conversation's newest view stays whatever its size,
  // while views of conversations only on disk yield to the budget, most recently used first.
  const big = (n: number): LiveSnapshot => {
    const snapshot = auditSnapshot(0)
    snapshot.session = { ...snapshot.session, id: auditId(7000 + n) }
    snapshot.epoch = "weights"
    snapshot.blocks = [{ type: "text", text: `${n}`.padEnd(40_000_000, "x") }]
    return snapshot
  }
  const held = big(0), first = big(1), second = big(2), small = auditSnapshot(1)
  small.session = { ...small.session, id: auditId(7003) }
  small.epoch = "weights"
  const reader = new LiveHistoryReader(undefined, undefined, undefined, (id) => id === held.session.id ? held : undefined)
  const views = [held, first, second, small].map((snapshot) => reader.capture(snapshot).history!.token)
  // The views are weighed on a turn of their own once a new one takes them over budget, never by a read.
  await tick()
  const detail = (snapshot: LiveSnapshot, token: string) => reader.read(snapshot.session.id, { kind: "detail", token, at: { kind: "live", index: 0 } }, async () => snapshot)
  await detail(held, views[0]!)
  await assert.rejects(detail(first, views[1]!), /history view expired/, "an unheld view past the budget goes")
  await detail(second, views[2]!)
  console.log("PASS: views weigh what they keep beyond memory; a held conversation's newest view stays")
}

{
  // Reads never weigh every view: each capture weighs only its own view, by what it shares with memory. A held
  // conversation streaming revision after revision stays under budget, so nothing walks every block of every view.
  const live = auditSnapshot(40)
  live.session = { ...live.session, id: auditId(7100) }
  live.epoch = "streaming"
  let current = live
  const reader = new LiveHistoryReader(undefined, undefined, undefined, (id) => id === live.session.id ? current : undefined)
  const share = mock.method(ContentWeights.prototype, "share")
  try {
    for (let revision = 1; revision <= 50; revision++) {
      const blocks = current.blocks.slice()
      blocks[blocks.length - 1] = { type: "text", id: "streamed", text: `streamed ${revision}` }
      current = { ...current, revision: current.revision + 1, blocks }
      const token = reader.capture(current).history!.token
      await reader.read(live.session.id, { kind: "detail", token, at: { kind: "live", index: 0 } }, async () => current)
      await tick()
    }
    assert.equal(share.mock.callCount(), 0, "no capture or read of a conversation under budget weighs every view")
    assert.equal(reader.viewsOf(live.session.id).length, 4, "its views past VIEWS_PER_CONVERSATION still go as each is captured")
  } finally {
    share.mock.restore()
  }
  console.log("PASS: reads and captures under budget never weigh every view")
}

{
  // A background copy reading a streaming conversation at each revision keeps its own newest four views, and never
  // pushes out the one a window reads: that window would otherwise read its whole page again.
  const live = auditSnapshot(20)
  live.session = { ...live.session, id: auditId(7150) }
  live.epoch = "streaming"
  let current = live
  const reader = new LiveHistoryReader(undefined, undefined, undefined, (id) => id === live.session.id ? current : undefined)
  const shown = reader.capture(current).history!.token
  for (let revision = 1; revision <= 12; revision++) {
    const blocks = current.blocks.slice()
    blocks[blocks.length - 1] = { type: "text", id: "streamed", text: `streamed ${revision}` }
    current = { ...current, revision: current.revision + 1, blocks }
    reader.capture(current, undefined, undefined, true)
    await tick()
  }
  const revisions = reader.viewsOf(live.session.id).map((view) => view.revision)
  assert.deepEqual(revisions.toSorted((a, b) => a - b), [live.revision, ...[3, 2, 1, 0].map((back) => current.revision - back)], "the window's view and the copy's newest four")
  const detail = await reader.read(live.session.id, { kind: "detail", token: shown, at: { kind: "live", index: 0 } }, async () => current)
  assert.ok(detail, "the window still reads from the view it holds")
  console.log("PASS: a copy reading each revision keeps four views of its own and leaves the window's alone")
}

{
  // Memory stays bounded: views added past VIEW_BYTES go, least recently used first, once the capture that took the
  // total over has gone out, without waiting for a read or the timer.
  const heavy = (n: number): LiveSnapshot => {
    const snapshot = auditSnapshot(0)
    snapshot.session = { ...snapshot.session, id: auditId(7200 + n) }
    snapshot.epoch = "bounded"
    snapshot.blocks = [{ type: "text", text: `${n}`.padEnd(20_000_000, "x") }]
    return snapshot
  }
  const reader = new LiveHistoryReader()
  const snapshots = Array.from({ length: 8 }, (_, n) => heavy(n))
  const tokens = snapshots.map((snapshot) => reader.capture(snapshot).history!.token)
  await tick()
  // About 40MB each against 128MB: the three read last stay, and the five before them go.
  const kept = await Promise.all(snapshots.map((snapshot, n) => reader.read(snapshot.session.id,
    { kind: "detail", token: tokens[n]!, at: { kind: "live", index: 0 } }, async () => snapshot).then(() => true, () => false)))
  assert.deepEqual(kept, [false, false, false, false, false, true, true, true], "views past the budget go, oldest first")
  console.log("PASS: views added past VIEW_BYTES are let go")
}

{
  // A call too large to send whole keeps what the turn made, live and saved: the shelf under its answer reads the preview.
  const script = "cat > report.html <<'EOF'\n" + "<p>row</p>\n".repeat(400) + "EOF\nchrome --screenshot=\"$PWD/shot.png\" file://$PWD/report.html"
  const call: Entry = { type: "tool", id: "make-page", name: "Bash", status: "completed", input: JSON.stringify({ command: script }), output: "done",
    effects: [{ kind: "command", command: script, cwd: "/repo", named: ["/repo/report.html"] }, { kind: "create", path: "/repo/report.html", content: "<p>row</p>\n".repeat(400) }] }
  const snapshot = auditSnapshot(0)
  snapshot.session = { ...snapshot.session, id: auditId(7100) }
  snapshot.blocks = [{ type: "user", id: "u", text: "Make the page" }, call]
  snapshot.base = { ref: { harness: "claude", nativeId: "media", path: "fixture" }, start: 0, total: 1, hasEarlier: false, entries: [{ ...call, id: "saved-make-page" }] }
  const view = new LiveHistoryReader().capture(snapshot)
  const live = view.blocks.find((block) => block.type === "tool")
  const saved = view.base!.entries.find((entry) => entry.type === "tool")
  for (const preview of [live, saved]) {
    assert.ok(preview?.type === "tool" && (preview.historyRest || preview.contentOmitted), "the call is a preview")
    assert.deepEqual(preview.effects, [{ kind: "command", command: script.slice(0, 2048), cwd: "/repo", named: ["/repo/report.html"] }, { kind: "create", path: "/repo/report.html" }],
      "its effects stay, without the content they wrote")
  }
  console.log("PASS: a large call's preview keeps the media facts of what it made")
}

{
  // An agent started with a long prompt is named on its row while it runs, live and saved: its preview's input still parses.
  const prompt = "Read every route and report which ones are protected. ".repeat(80)
  const call: Entry = { type: "tool", id: "agent-routes", name: "Agent", status: "pending",
    input: JSON.stringify({ description: "Map every protected route", prompt, subagent_type: "Explore" }), output: "" }
  const patch: Entry = { type: "tool", id: "raw-patch", name: "apply_patch", status: "completed", input: "*** Begin Patch\n" + "+line\n".repeat(600), output: "Done" }
  const snapshot = auditSnapshot(0)
  snapshot.session = { ...snapshot.session, id: auditId(7200) }
  snapshot.blocks = [{ type: "user", id: "u", text: "Map the routes" }, call, patch]
  snapshot.base = { ref: { harness: "claude", nativeId: "agents", path: "fixture" }, start: 0, total: 1, hasEarlier: false, entries: [{ ...call, id: "saved-agent-routes" }] }
  const view = new LiveHistoryReader().capture(snapshot)
  const live = view.blocks.find((block) => block.type === "tool" && block.id === "agent-routes")
  const saved = view.base!.entries.find((entry) => entry.type === "tool")
  for (const preview of [live, saved]) {
    assert.ok(preview?.type === "tool" && (preview.historyRest || preview.contentOmitted), "the call is a preview")
    assert.ok(preview.input!.length <= 2048, "within the preview's size")
    const args = z.object({ description: z.string(), prompt: z.string(), subagent_type: z.string() }).parse(JSON.parse(preview.input!))
    assert.equal(args.description, "Map every protected route", "its description whole")
    assert.equal(args.subagent_type, "Explore")
    assert.ok(args.prompt.endsWith("…") && prompt.startsWith(args.prompt.slice(0, -1)), "its prompt's head, marked cut")
  }
  const raw = view.blocks.find((block) => block.type === "tool" && block.id === "raw-patch")
  assert.ok(raw?.type === "tool" && raw.input === patch.input!.slice(0, 2048), "input that isn't JSON keeps its head")
  console.log("PASS: a large call's preview keeps its input's JSON, so an agent with a long prompt is named while it runs")
}

// A window reads no transcript's resource paths: the requests that carried it and the transfers and merges that made it
// name its file and counts, while the view the host pages from keeps them whole.
{
  const source = auditSnapshot(40, registeredHarnessIds()[0]!, 16, 1024)
  source.session.id = auditId(900)
  const resources = Array.from({ length: 2000 }, (_, n) => `/data/context/transcript/payloads/${n}.txt`)
  const manifest = { file: "/data/context/transcript.md", resources, digest: "d", sourceRevision: 1, fromBlock: 0, toBlock: 10, includesBase: true, losses: [], turns: 12, from: ["codex"] }
  const bindingId = "00000000-0000-4000-8000-000000000001"
  source.requests = [
    { id: "00000000-0000-4000-8000-0000000000a1", text: "Go on", attachments: [], status: "completed", createdAt: 1, context: [manifest] },
    { id: "00000000-0000-4000-8000-0000000000a2", text: "Next", attachments: [], status: "completed", createdAt: 2 },
    { id: "00000000-0000-4000-8000-0000000000a3", text: "Look", status: "completed", createdAt: 3,
      attachments: [{ name: "shot.png", mimeType: "image/png", size: 3, data: "AAAA".repeat(20_000), path: "/data/attachments/shot.png" }] },
    { id: "00000000-0000-4000-8000-0000000000a4", text: "Again", status: "failed", createdAt: 4,
      attachments: [{ name: "shot.png", mimeType: "image/png", size: 3, data: "BBBB", path: "/data/attachments/shot.png" }] },
  ]
  source.control = ConversationControlSchema.parse({ merges: [{ id: "00000000-0000-4000-8000-0000000000b1", sourceId: "00000000-0000-4000-8000-0000000000b2", sourceRevision: 1, manifest, status: "consumed" }],
    activeBindingId: bindingId, bindings: [], transfers: [{ input: { id: "00000000-0000-4000-8000-0000000000c1", provider: "codex", text: "Go on", attachments: [] }, createdAt: 1, state: { kind: "accepted", bindingId, manifest } }] })
  const whole = JSON.stringify(source).length
  const shown = await read<LiveSnapshot>(new LiveHistoryReader(), source, { kind: "snapshot" })
  const text = JSON.stringify(shown)
  assert.ok(!text.includes("/payloads/"), "no resource path reaches the window")
  assert.equal(shown.requests[0]!.context![0]!.file, manifest.file)
  assert.equal(shown.requests[0]!.context![0]!.turns, 12, "the manifest's counts stay")
  assert.equal(shown.control!.merges[0]!.manifest.file, manifest.file)
  assert.deepEqual(shown.requests[1], source.requests[1], "a request with no manifest is as it was")
  assert.equal(source.requests[0]!.context![0]!.resources!.length, 2000, "the host's own snapshot keeps them")
  assert.deepEqual(shown.requests[2]!.attachments, [{ name: "shot.png", mimeType: "image/png", size: 3, path: "/data/attachments/shot.png" }], "a completed request's saved bytes stay on the host")
  assert.equal(shown.requests[3]!.attachments[0]!.data, "BBBB", "a failed request keeps its bytes, which Send again sends")
  assert.ok(source.requests[2]!.attachments[0]!.data, "the host's own request keeps them")
  console.log(`PASS: a window reads no transcript's resource paths, nor a completed request's saved attachment bytes (${Math.round(whole / 1024)} KB → ${Math.round(text.length / 1024)} KB)`)
}

// The same snapshot through an older window, an older owner, and a pair that can use wider frames.
// Three-byte characters exercise the frame size bound after JSON encoding.
{
  const source = auditSnapshot(1)
  const id = source.session.id
  const text = "界".repeat(3 * SNAPSHOT_CHUNK_CHARS) + "😀".repeat(100)
  source.requests[0]!.text = text
  const reader = new LiveHistoryReader()
  const legacy = await reader.read(id, { kind: "snapshot" }, async () => source)
  assert.equal(legacy.next, LIVE_HISTORY_CHUNK_CHARS, "an older reader still gets its fixed offsets")
  await assert.rejects(reader.read(id, { kind: "part", record: legacy.record, offset: 1 }, async () => source), /Invalid history read position/)
  for (const wide of [false, true]) {
    const offsets: number[] = []
    const restored = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, async (input) => {
      const request = !wide && input.kind === "snapshot" ? { kind: "snapshot" as const } : input
      const chunk = await reader.read(id, request, async () => source)
      const wire = JSON.stringify(chunk)
      assert.ok(Buffer.byteLength(wire) < 2 * 1024 * 1024)
      if (chunk.data) offsets.push(chunk.offset)
      return LiveHistoryChunkSchema.parse(JSON.parse(wire))
    })
    assert.equal(restored.requests[0]!.text, text)
    const stride = wide ? SNAPSHOT_CHUNK_CHARS : LIVE_HISTORY_CHUNK_CHARS
    assert.deepEqual(offsets.sort((a, b) => a - b), Array.from({ length: wide ? 4 : 7 }, (_, i) => i * stride))
  }
  source.revision++
  source.requests = [{ ...source.requests[0]!, text: text.slice(0, SNAPSHOT_CHUNK_CHARS) }]
  let calls = 0
  await readHistoryParts({ kind: "snapshot" }, (part) => {
    calls++
    return reader.read(id, part, async () => source)
  })
  assert.equal(calls, 2, "when the second part is the last the reader asks for nothing beyond it")
}

// A window asks for an answer's parts ahead: the host makes each once, in order, keeping those it passed, and an ask past
// the end gets an empty last part. A host that doesn't say it serves parts ahead is read a part at a time.
{
  const { HistoryRecords } = await import("@mako/host/contracts/history-pages")
  const { HISTORY_PARTS_IN_FLIGHT, LIVE_HISTORY_CHUNK_CHARS: C } = await import("@mako/host/contracts/live-history")
  const value: Entry = { type: "text", id: "long", text: "word ".repeat(Math.round(C * 9.3 / 5)) }
  const whole = JSON.stringify(value)
  const records = new HistoryRecords()
  const first = records.open("c", value)
  assert.equal(first.ahead, true, "the host says it serves parts ahead")
  const parts = [first]
  for (const at of [3, 1, 2, 5, 4, 6, 8, 7, 9]) parts[at] = records.part("c", first.record, at * C)
  assert.equal(parts.map((part) => part.data).join(""), whole, "parts asked out of order make the whole answer")
  assert.equal(parts[9]!.next, null)
  assert.deepEqual(records.part("c", first.record, 11 * C), { record: first.record, offset: 11 * C, data: "", total: whole.length, next: null }, "an ask past the end gets an empty last part")

  for (const ahead of [true, false]) {
    const reads = new HistoryRecords()
    let inFlight = 0
    let most = 0
    let asked = 0
    const liveRead: MakoBridge["liveRead"] = async (_id, input) => {
      asked++
      inFlight++
      most = Math.max(most, inFlight)
      await tick()
      inFlight--
      const part = input.kind === "part" ? reads.part("c", input.record, input.offset) : reads.open("c", value)
      if (ahead) return part
      const { ahead: _said, ...before } = part
      return before
    }
    const bridge: Pick<MakoBridge, "liveRead"> = { liveRead }
    // The window module reads only `liveRead` of its bridge here.
    Object.assign(globalThis, { window: { mako: bridge } })
    const { readLiveValue } = await import("@/state/live-history")
    assert.deepEqual(await readLiveValue("c", { kind: "snapshot" }), value)
    if (ahead) {
      assert.equal(most, HISTORY_PARTS_IN_FLIGHT, `asked ${HISTORY_PARTS_IN_FLIGHT} parts at once`)
      assert.ok(asked <= 10 + HISTORY_PARTS_IN_FLIGHT, "and not many past the end")
    } else assert.equal(most, 1, "a host from before reads a part at a time")
  }
  console.log(`PASS: a window asks for ${HISTORY_PARTS_IN_FLIGHT} of an answer's parts at once, from a host that serves them ahead`)
}

await import("./test-released-live-turn")
