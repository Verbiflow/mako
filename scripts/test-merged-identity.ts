import assert from "node:assert/strict"
import type { ThreadPage } from "@mako/sessions"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { mergedBase } from "@mako/host/conversations/stream-merging"
import type { ChatMessage } from "../src/lib/types.ts"
import { projectLive } from "../src/state/live-projection.ts"

// Once a turn's record lands, a read or the session settling merges it over the live blocks it covers, and the desk
// draws the record's copy of each item (`baseCoveredBlocks`). The copy keeps the live item's name: its message, its
// prompt's exchange and its calls are drawn again in place rather than as new rows, and a desk whose base changed
// sooner names each item as one whose base hasn't changed yet (the sync scorecard's owner and watcher, F11).

const harness = "codex"
const frames = (from: number, to: number): RecordRef => ({ file: "mako-streams:codex/rollout-identity.jsonl", ranges: [[from, to]] })
const blocks: Entry[] = [
  { type: "user", requestId: "r1", text: "Look at the image", stream: frames(0, 100) },
  { type: "text", id: "msg_1", text: "On it.", stream: frames(100, 200) },
  { type: "tool", id: "call_img", name: "view_image", status: "completed", input: "{\"path\":\"card/a.png\"}", output: "", stream: frames(200, 300) },
  { type: "text", id: "msg_2", text: "Done image.", stream: frames(300, 400) },
  { type: "user", requestId: "r2", text: "Edit the file", stream: frames(400, 500) },
  { type: "tool", id: "call_edit", name: "apply_patch", status: "completed", input: "*** Begin Patch", output: "Done", stream: frames(500, 600) },
]
// The record of the first turn: its own ids and bytes, its prompt with what Codex adds around it.
const record: Entry[] = [
  { type: "user", id: "@0", text: "<environment_context>…</environment_context>\n\nLook at the image", record: { ranges: [[0, 90]] } },
  { type: "text", id: "@90", text: "On it.", record: { ranges: [[90, 180]] } },
  { type: "tool", id: "call_img", name: "view_image", status: "completed", input: "{\"path\":\"card/a.png\"}", output: "", record: { ranges: [[180, 300]] } },
  { type: "text", id: "@300", text: "Done image.", record: { ranges: [[300, 400]] } },
]
const page: ThreadPage = { ref: { harness, nativeId: "native-1", path: "/tmp/rollout-identity.jsonl", bytes: 400 }, entries: record, start: 0, total: record.length, hasEarlier: false, checkpoint: 1 }
const session = { status: "ready" as const, harness }

const names = (messages: ChatMessage[]) => messages.map((message) => [message.id, ...message.blocks.flatMap((block) => block.type === "toolCall" || block.type === "toolResult" ? [block.id] : [])])

const live = projectLive({ blocks, base: null, session })
// The record covers the first turn's four blocks, as `LiveSources.refreshedSnapshot` merges it.
const merged = mergedBase(page, blocks, 4, 0)
assert.ok(merged.merge && !merged.merge.unaligned, "the record aligns with the blocks it covers")
const covered = { blocks, base: merged.base, baseCoveredBlocks: 4, session }
const after = projectLive(covered, live)

assert.ok(after.messages.some((message) => message.anchor), "the first turn is drawn from the record's copy, which a fork can name")
assert.deepEqual(names(after.messages), names(live.messages), "every message and call keeps the name it had live once the record covers it")
assert.deepEqual(names(projectLive(covered).messages), names(live.messages), "a desk that reads the covered conversation afresh names its items alike")
assert.deepEqual(after.exchanges.map((exchange) => exchange.id), live.exchanges.map((exchange) => exchange.id), "each turn keeps its exchange")

// The turn after what the record covers keeps its call's name too: a call isn't named by the turns counted since it.
const edit = (projection: typeof live) => projection.messages.flatMap((message) => message.blocks).flatMap((block) => block.type === "toolCall" && block.name === "apply_patch" ? [block.id] : [])[0]
assert.equal(edit(after), edit(live), "a call past what the record covers keeps its name")

// What the record never merged with a held block keeps the record's own name, each once.
const unheld = projectLive({ blocks: blocks.slice(4), history: { token: "view", blockStart: 4, blockEnd: blocks.length, turnStart: 0, earlierRequests: [], before: null }, base: merged.base, baseCoveredBlocks: 4, session })
assert.ok(unheld.messages.some((message) => message.id.startsWith("native-assistant-")), "a view holding none of the covered blocks draws the record's names")
assert.equal(new Set(after.messages.map((message) => message.id)).size, after.messages.length, "no two messages share a name")

console.log("merged identity: the record's copy of a turn keeps each live item's name, on every desk that holds the turn")
