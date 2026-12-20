import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Entry } from "@mako/sessions/entries"
import type { ThreadPage } from "@mako/sessions"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { PromptIndexes } from "@mako/host/conversations/prompt-index"
import type { LiveHistoryChunk, LiveHistoryRead } from "@mako/host/contracts/live-history"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { PROMPT_HEAD, snapshotPromptIndex, type PromptIndex, type PromptWords } from "@mako/host/contracts/prompt-index"
import { arrayBlocks } from "@mako/host/contracts/history-pages"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * The prompt index (`contracts/prompt-index.ts`, `conversations/prompt-index.ts`): every prompt of a conversation's
 * history before the window a reader holds, sent, steered, continued, queued, forked from a native history, and read
 * where the journal lies; kept between reads and extended by what was written since; fast enough for a Thread of
 * thousands of prompts that it doesn't hold the host's loop.
 */
const harness = "test-provider"
const root = mkdtempSync(join(tmpdir(), "mako-prompt-index-"))
const host = join(root, "host")
const requestId = (turn: number) => `00000000-0000-4000-8000-${turn.toString(16).padStart(12, "0")}`
const LONG = `${"A long pasted question. ".repeat(40)}The end.`

/** `turns` turns: a prompt each, every fifth with a file, one in seven steered, one in eleven continued by Mako, a provider's own turn now and then. */
function blocksOf(turns: number, from = 0): Entry[] {
  const blocks: Entry[] = []
  for (let turn = from; turn < from + turns; turn++) {
    if (turn % 13 === 6) blocks.push({ type: "provider-turn", id: `pt-${turn}`, reason: "Its agent finished" })
    else blocks.push({ type: "user", id: `u-${turn}`, at: 1_700_000_000_000 + turn * 60_000, text: turn === 3 ? LONG : `Question ${turn}`, requestId: requestId(turn),
      ...turn % 5 === 0 && { attachments: [{ type: "attachment" as const, name: `notes-${turn}.md`, mimeType: "text/markdown", source: { kind: "unavailable" as const, reason: "fixture" } }] } })
    blocks.push({ type: "tool", id: `call-${turn}`, name: "Bash", status: "completed", input: JSON.stringify({ command: `ls ${turn}` }), output: "x".repeat(600) })
    if (turn % 7 === 3) blocks.push({ type: "user", id: `s-${turn}`, text: `Also ${turn}`, requestId: requestId(1_000_000 + turn), steeringFor: requestId(turn) })
    if (turn % 11 === 5) blocks.push({ type: "user", id: `c-${turn}`, text: continueTurnPrompt("host-quit", "mako"), requestId: requestId(2_000_000 + turn) })
    blocks.push({ type: "text", id: `t-${turn}`, text: `Answer ${turn}` })
  }
  return blocks
}

/** The turns `blocksOf` writes a question for. */
const questions = (turns: number, from = 0) => Array.from({ length: turns }, (_, n) => n + from).filter((turn) => turn % 13 !== 6)

function snapshotOf(id: string, blocks: Entry[], revision = 1): LiveSnapshot {
  const requests = blocks.flatMap((block) => block.type === "user" && block.requestId ? [{ id: block.requestId, text: block.text, attachments: [], status: "completed" as const, createdAt: 1 }] : [])
  return {
    session: { id, harness, nativeId: `native-${id}`, cwd: root, title: "A long Thread", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    // A message waiting behind the turn is no block of the history: the window's newest page draws it, never the index.
    revision, createdAt: 1, base: null, blocks, permissions: [],
    requests: [...requests, { id: requestId(9_999_999), text: "Queued", attachments: [], status: "queued" }],
  }
}

async function read<T>(reader: LiveHistoryReader, id: string, input: LiveHistoryRead, snapshot: () => Promise<LiveSnapshot | null>, cold?: LiveConversations): Promise<T> {
  let part: LiveHistoryChunk = await reader.read(id, input, snapshot, cold && (passive => cold.coldView(id, { passive })))
  const pieces = [part.data]
  while (part.next !== null) {
    part = await reader.read(id, { kind: "part", record: part.record, offset: part.next }, snapshot)
    pieces.push(part.data)
  }
  // SAFETY: a history read's parts are the JSON of the typed value the reader answered.
  return JSON.parse(pieces.join("")) as T
}

/** How long `work` took, and the longest the loop went without a turn meanwhile, as a 1 ms timer sees it. */
async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number; held: number }> {
  let last = performance.now()
  let held = 0
  const ticker = setInterval(() => {
    const now = performance.now()
    held = Math.max(held, now - last)
    last = now
  }, 1)
  const started = performance.now()
  last = started
  const value = await work()
  const ms = performance.now() - started
  held = Math.max(held, performance.now() - last)
  clearInterval(ticker)
  return { value, ms, held }
}

const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  approvalEvidence: { kind: "submission-only", reason: "fixture" },
  launchEnvironment: { kind: "unavailable", reason: "fixture" },
  nativeIdentity: { kind: "unavailable", reason: "fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "fixture", feedback: { kind: "next-message", reason: "fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "fixture" },
  turnRecovery: { kind: "manual", reason: "fixture" },
  provider: harness,
  available: () => true,
  start: async () => { throw new Error("no session starts here") },
  prompt: async () => {}, permission: async () => {}, cancel: async () => {}, close: () => {}, setMode: async () => {},
}

const timings: string[] = []
try {
  // A Thread of 2,600 turns held in memory: the window opens at its newest page and asks for the prompts before it.
  const id = "00000000-0000-4000-9000-000000000001"
  const TURNS = 2600
  let current = snapshotOf(id, blocksOf(TURNS))
  const reader = new LiveHistoryReader()
  const opened = await read<LiveSnapshot>(reader, id, { kind: "snapshot" }, async () => current)
  const window = opened.history!
  assert.ok(window.before, "a long Thread opens at its newest page")
  const first = await timed(() => read<PromptIndex>(reader, id, { kind: "prompts", token: window.token, before: window.before! }, async () => current))
  const index = first.value
  const expected = questions(TURNS).filter((turn) => current.blocks.findIndex((block) => block.id === `u-${turn}`) < window.blockStart)
  assert.ok(expected.length > 2000, "over 2,000 prompts lie before the newest page")
  assert.deepEqual(index.prompts.map((prompt) => prompt.key), expected.map((turn) => `acp-request-${requestId(turn)}`),
    "every question before the window, in order: no steer, no continuation, no provider's own turn, nothing queued")
  assert.equal(index.complete, true)
  const long = index.prompts.find((prompt) => prompt.requestId === requestId(3))!
  assert.equal(long.text.length, PROMPT_HEAD, "a long prompt carries its head")
  assert.equal(long.length, LONG.length, "and how long it is whole")
  assert.deepEqual(index.prompts.find((prompt) => prompt.requestId === requestId(10))?.attachments, ["notes-10.md"])
  assert.equal(index.prompts[1]?.at, 1_700_000_000_000 + 60_000)
  const at = current.blocks.findIndex((block) => block.id === "u-3")
  assert.deepEqual(long.place, { side: "live", index: at })
  assert.deepEqual(long.from, { blocks: at, base: 0 }, "read back to its own block, a window holds it")
  const whole = await read<PromptWords>(reader, id, { kind: "prompt", token: window.token, at: long.place }, async () => current)
  assert.equal(whole.text, LONG, "Copy reads the whole prompt")
  timings.push(`2,600-turn Thread in memory: first index read ${first.ms.toFixed(1)} ms, loop held at most ${first.held.toFixed(1)} ms`)
  // Measured 7 ms on an M-series Mac; the bounds leave room for a loaded CI runner.
  assert.ok(first.ms < 150, `building the index of ${expected.length} prompts took ${first.ms.toFixed(1)} ms`)
  assert.ok(first.held < 60, `the loop was held ${first.held.toFixed(1)} ms`)

  // The same view asked again, then the Thread grows: the index reads only what was written since.
  const again = await timed(() => read<PromptIndex>(reader, id, { kind: "prompts", token: window.token }, async () => current))
  assert.equal(again.value.prompts.length, questions(TURNS).length, "without `before`, every prompt")
  current = snapshotOf(id, [...current.blocks, ...blocksOf(40, TURNS)], 2)
  const grown = await read<LiveSnapshot>(reader, id, { kind: "snapshot" }, async () => current)
  const extended = await timed(() => read<PromptIndex>(reader, id, { kind: "prompts", token: grown.history!.token }, async () => current))
  assert.deepEqual(extended.value.prompts.map((prompt) => prompt.key), questions(TURNS + 40).map((turn) => `acp-request-${requestId(turn)}`),
    "a prompt sent since joins the index")
  timings.push(`same view again ${again.ms.toFixed(1)} ms; after 40 more turns ${extended.ms.toFixed(1)} ms`)

  // The index alone, without framing it for the wire: built once, then extended by the turns written since.
  const indexes = new PromptIndexes()
  const big = snapshotOf("00000000-0000-4000-9000-000000000009", blocksOf(TURNS))
  const built = await timed(() => indexes.index(big.session.id, "t", big, arrayBlocks(big.blocks)))
  const more = { ...big, blocks: [...big.blocks, ...blocksOf(40, TURNS)] }
  const added = await timed(() => indexes.index(big.session.id, "t", more, arrayBlocks(more.blocks)))
  assert.equal(added.value.prompts.length, questions(TURNS + 40).length)
  timings.push(`index alone: built ${built.ms.toFixed(1)} ms for ${built.value.prompts.length} prompts, extended by 40 turns in ${added.ms.toFixed(1)} ms`)
  assert.ok(added.ms < built.ms, "extending the index costs less than building it")

  // Rewound: a prompt past the journal's new end leaves the index, and one written over its place is read anew.
  const rewound = current.blocks.slice(0, current.blocks.findIndex((block) => block.id === "u-1200"))
  current = snapshotOf(id, [...rewound, { type: "user", id: "edited", text: "Asked again, edited", requestId: requestId(5_000_000) }], 3)
  const after = await read<LiveSnapshot>(reader, id, { kind: "snapshot" }, async () => current)
  const cut = await read<PromptIndex>(reader, id, { kind: "prompts", token: after.history!.token }, async () => current)
  assert.deepEqual(cut.prompts.map((prompt) => prompt.key), [...questions(1200).map((turn) => `acp-request-${requestId(turn)}`), `acp-request-${requestId(5_000_000)}`])

  // A fork, as an edit makes one: the parent's history is its native record, read a page at a time, then its own prompt.
  const fork = "00000000-0000-4000-9000-000000000002"
  const recordPath = join(root, "parent.jsonl")
  const record = blocksOf(300).flatMap((block): Entry[] => block.type === "user" ? [{ ...block, requestId: undefined, id: `rec-${block.id}` }] : [block])
  const page = async (path: string, before?: number, limit = 100): Promise<ThreadPage | null> => {
    if (path !== recordPath) return null
    const end = before ?? record.length
    const start = Math.max(0, end - limit)
    return { ref: { harness, nativeId: "parent", path: recordPath, title: "Parent" }, entries: record.slice(start, end), start, total: record.length, hasEarlier: start > 0 }
  }
  const entry = async (path: string, entryId: string) => path === recordPath ? record.find((each) => each.id === entryId) ?? null : null
  const head = (await page(recordPath))!
  const forked: LiveSnapshot = { ...snapshotOf(fork, [{ type: "user", text: "The edited question", requestId: requestId(7_000_000) }, { type: "text", text: "Its answer" }]), base: head, baseCoveredBlocks: 0 }
  const forkReader = new LiveHistoryReader(page, entry)
  const forkView = await read<LiveSnapshot>(forkReader, fork, { kind: "snapshot" }, async () => forked)
  const forkIndex = await read<PromptIndex>(forkReader, fork, { kind: "prompts", token: forkView.history!.token }, async () => forked)
  assert.equal(forkIndex.complete, true, "the record's earlier pages are read for it")
  assert.deepEqual(forkIndex.prompts.map((prompt) => prompt.key), [...questions(300).map((turn) => `native-user-rec-u-${turn}`), `acp-request-${requestId(7_000_000)}`],
    "the parent's prompts by their record's ids, then the fork's own")
  const earliest = forkIndex.prompts[0]!
  assert.deepEqual(earliest.from, { blocks: 0, base: 0 })
  assert.equal((await read<PromptWords>(forkReader, fork, { kind: "prompt", token: forkView.history!.token, at: earliest.place }, async () => forked)).text, "Question 0",
    "a prompt on a record page the view doesn't hold is read from the record")
  const recordLong = forkIndex.prompts.find((prompt) => prompt.key === "native-user-rec-u-3")!
  assert.equal(recordLong.length, LONG.length)

  // The same index from the snapshot whole, as a copy or the mock desk builds it.
  assert.deepEqual(snapshotPromptIndex("t", { ...forked, base: { ...head, entries: record, start: 0, hasEarlier: false } }, arrayBlocks(forked.blocks)).prompts.map((prompt) => prompt.key),
    forkIndex.prompts.map((prompt) => prompt.key))

  // A Thread no host holds in memory is read where its journal lies, through the journal's turn index.
  const cold = "00000000-0000-4000-9000-000000000003"
  const journal = new LiveJournal(host, cold)
  const written = snapshotOf(cold, blocksOf(TURNS))
  journal.commit(written)
  journal.close()
  let coldReader!: LiveHistoryReader
  const live = new LiveConversations({
    appPath: root, root: host, driver: () => driver, emit: () => {}, history: async () => null,
    historyPaged: (each) => coldReader.paged(each),
    historyReleased: (each) => coldReader.released(each),
    historyLoaded: (each) => coldReader.loaded(each),
    historyHeld: () => coldReader.coldBytes(),
    historyHolds: (key) => coldReader.holds(key),
    agents: () => ({ roster: () => [], stopChild: async () => false, settled: () => {}, leadsFins: () => true, frontDoor: () => [], ruleLines: () => ({}) }),
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  coldReader = new LiveHistoryReader(undefined, undefined, undefined, (each) => live.held(each))
  const snapshot = () => live.refreshedSnapshot(cold)
  const coldView = await read<LiveSnapshot>(coldReader, cold, { kind: "snapshot", passive: "project" }, snapshot, live)
  assert.equal(live.held(cold), undefined, "the window's read leaves the conversation on disk")
  const coldIndex = await timed(() => read<PromptIndex>(coldReader, cold, { kind: "prompts", token: coldView.history!.token, before: coldView.history!.before! }, snapshot, live))
  assert.deepEqual(coldIndex.value.prompts, snapshotPromptIndex(coldView.history!.token, written, arrayBlocks(written.blocks), coldView.history!.before!).prompts,
    "read cold, the index is the one memory gives")
  assert.equal(live.held(cold), undefined, "and still leaves it on disk")
  const coldWhole = await read<PromptWords>(coldReader, cold, { kind: "prompt", token: coldView.history!.token, at: coldIndex.value.prompts.find((prompt) => prompt.requestId === requestId(3))!.place }, snapshot, live)
  assert.equal(coldWhole.text, LONG)
  timings.push(`2,600-turn Thread read cold: index ${coldIndex.ms.toFixed(1)} ms, loop held at most ${coldIndex.held.toFixed(1)} ms`)
  assert.ok(coldIndex.ms < 300 && coldIndex.held < 60, `read cold in ${coldIndex.ms.toFixed(1)} ms, holding the loop ${coldIndex.held.toFixed(1)} ms`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
for (const line of timings) console.log(line)
console.log("Prompt index: sent, steered, continued, queued, rewound, forked, cold and long Threads hold")
