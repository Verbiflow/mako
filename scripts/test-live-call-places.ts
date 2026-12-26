/**
 * A live call is named by its block's place among the conversation's blocks, so one call keeps one id whatever window
 * draws it, wherever the saved history's cover ends and however many turns the host counted before it.
 */
import assert from "node:assert/strict"
import { projectLive } from "../src/state/live-projection"
import { callEntryId, entriesToMessages } from "../src/lib/entry-messages"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot, ChatMessage } from "../src/lib/types"

const CALL = "ses_A:x"
const call: LiveUpdate[] = [
  { kind: "tool", id: CALL, title: "Read", toolKind: "read", status: "running", input: '{"path":"src/a.ts"}' },
  { kind: "tool-update", id: CALL, output: "export const a = 1", status: "completed" },
]

interface Window {
  blocks: Entry[]
  blockStart: number
  covered?: number
  turnStart: number
}

function project(window: Window): ChatMessage[] {
  const history: NonNullable<LiveSnapshot["history"]> = {
    token: "view",
    blockStart: window.blockStart,
    blockEnd: window.blockStart + window.blocks.length,
    turnStart: window.turnStart,
    earlierRequests: [],
    before: null,
  }
  return projectLive({
    blocks: window.blocks,
    base: null,
    baseCoveredBlocks: window.covered,
    history,
    session: { status: "ready", harness: "codex" },
  }).messages
}

/** The ids of the call's blocks in a projection: its call's and its result's. */
function callIds(messages: ChatMessage[]): string[] {
  return messages.flatMap((message) =>
    message.blocks.flatMap((block) => ((block.type === "toolCall" || block.type === "toolResult") && block.id !== undefined && callEntryId(block.id) === CALL ? [block.id] : []))
  )
}

// turn-start: the host's count of turns before a window doesn't name the call.
{
  const blocks = reduceLiveUpdates([], [{ kind: "user", requestId: "r1", text: "Read a" }, { kind: "text", id: "t1", text: "Reading." }, ...call])
  const ids = [0, 1].map((turnStart) => callIds(project({ blocks, blockStart: 0, turnStart })))
  assert.deepEqual(ids, [[`2:${CALL}`, `2:${CALL}`], [`2:${CALL}`, `2:${CALL}`]], "turn-start: one call, one id, whatever turns were counted before it")
}

// absolute-place: the call at block 49, drawn from windows and covers that start its drawing at different places.
{
  const before: LiveUpdate[] = []
  for (let turn = 0; turn < 12; turn++)
    before.push(
      { kind: "user", requestId: `r${turn}`, text: `Prompt ${turn}` },
      { kind: "text", id: `a${turn}`, text: "One" },
      { kind: "thinking", id: `k${turn}`, text: "Two" },
      { kind: "text", id: `b${turn}`, text: "Three" }
    )
  before.push({ kind: "user", requestId: "r12", text: "Read a" })
  const whole = reduceLiveUpdates([], [...before, ...call])
  assert.equal(whole.length, 50)
  assert.equal(whole[49]?.type, "tool")
  // The host counts turns from the covered block on (history-pages.ts), so a cover at or after the window's start counts none.
  const windows: Window[] = [
    { blockStart: 37, covered: 37, turnStart: 0, blocks: whole.slice(37) },
    { blockStart: 37, covered: 42, turnStart: 0, blocks: whole.slice(37) },
    { blockStart: 37, covered: 49, turnStart: 0, blocks: whole.slice(37) },
    { blockStart: 0, covered: 49, turnStart: 0, blocks: whole },
    { blockStart: 49, covered: 49, turnStart: 0, blocks: whole.slice(49) },
    { blockStart: 0, turnStart: 0, blocks: whole },
  ]
  for (const window of windows)
    assert.deepEqual(
      callIds(project(window)),
      [`49:${CALL}`, `49:${CALL}`],
      `absolute-place: the call at block 49 is 49:${CALL} from block ${window.blockStart}, covered to ${window.covered ?? "nothing"}`
    )
}

// Controls, which held before as well.
{
  const blocks = reduceLiveUpdates([], [{ kind: "user", requestId: "r1", text: "Read a" }, ...call])
  const [callId, resultId] = callIds(project({ blocks, blockStart: 0, turnStart: 0 }))
  assert.ok(callId, "the call is drawn")
  assert.equal(resultId, callId, "the call and its result share an id")
  assert.equal(callEntryId(callId), CALL, "the harness's id is read back from a live call's")
  const saved = entriesToMessages(
    [
      { type: "user", id: "u", text: "Read b" },
      { type: "tool", id: "y", title: "Read", status: "completed", output: "export const b = 2" },
    ],
    { kind: "saved" }
  ).messages
  const savedIds = saved.flatMap((message) => message.blocks.flatMap((block) => ((block.type === "toolCall" || block.type === "toolResult") && block.id !== undefined ? [block.id] : [])))
  assert.deepEqual(savedIds, ["native-assistant-y-tool-y", "native-assistant-y-tool-y"], "a saved call keeps its message's id")
  assert.equal(callEntryId(savedIds[0]!), "y")
}

console.log("live call places: ok")
