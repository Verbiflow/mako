import assert from "node:assert/strict"
import type { ThreadPage } from "@mako/sessions"
import { z } from "zod"
import { EntrySchema, type Entry, type RecordRef } from "@mako/sessions/entries"
import { mergedBase } from "@mako/host/conversations/stream-merging"
import { HistoryVersions, historyCapture } from "@mako/host/contracts/history-pages"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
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
// A desk that took the new base in place, holding every block.
const covered = { blocks, base: merged.base, baseCoveredBlocks: 4, session }
const after = projectLive(covered, live)

assert.ok(after.messages.some((message) => message.anchor), "the first turn is drawn from the record's copy, which a fork can name")
assert.deepEqual(names(after.messages), names(live.messages), "every message and call keeps the name it had live once the record covers it")
assert.deepEqual(after.exchanges.map((exchange) => exchange.id), live.exchanges.map((exchange) => exchange.id), "each turn keeps its exchange")

// A desk that read the conversation again (a reread, a stall's catch-up, a reload, another device opening it) holds
// what the host's read gives it: the newest page, from the first block the record doesn't cover. It names the turn
// as the desk that took the base in place does.
const snapshot: LiveSnapshot = {
  session: { id: "conversation", harness, nativeId: "native-1", cwd: "/tmp", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
  revision: 2, createdAt: 1, base: merged.base, baseCoveredBlocks: 4, blocks, requests: [], permissions: [],
}
const reread = historyCapture("view", snapshot, new HistoryVersions())
assert.equal(reread.history?.blockStart, 4, "the read holds none of the covered blocks")
assert.deepEqual(names(projectLive({ ...reread, session }).messages), names(after.messages), "a desk that read the conversation again names its items alike")

// The turn after what the record covers keeps its call's name too: a call isn't named by the turns counted since it.
const edit = (projection: typeof live) => projection.messages.flatMap((message) => message.blocks).flatMap((block) => block.type === "toolCall" && block.name === "apply_patch" ? [block.id] : [])[0]
assert.equal(edit(after), edit(live), "a call past what the record covers keeps its name")

// What the record holds that no live block streamed carries no stamp, and keeps the record's own name.
const extra: Entry = { type: "thinking", id: "@350", text: "Thought only in the record.", record: { ranges: [[350, 380]] } }
const recordOnly = mergedBase({ ...page, entries: [...record, extra], total: record.length + 1 }, blocks, 4, 0)
assert.deepEqual(recordOnly.base.entries.map((entry) => entry.block), [0, 1, 2, 3, undefined], "each merged entry is stamped with its block's place")
assert.equal(new Set(after.messages.map((message) => message.id)).size, after.messages.length, "no two messages share a name")

// A merge stamps anew: a base kept from an earlier merge, merged over other blocks, keeps no stamp of the first.
const again = mergedBase(merged.base, blocks.slice(0, 1), 0, 0)
assert.ok(again.base.entries.every((entry) => entry.block === undefined), "a base no block covers carries no stamp")

// The stamp crosses builds either way, as the journal, the daemon's copies and the wire carry entries: a build from
// before reads a stamped entry and drops the field it doesn't know, and this one reads an entry with none.
const stamped = merged.base.entries.find((entry) => entry.type === "text")!
assert.equal(EntrySchema.parse(stamped).block, stamped.block, "a stamped entry reads back with its stamp")
assert.equal(EntrySchema.parse({ type: "text", id: "@90", text: "On it." }).block, undefined, "an entry from before reads with none")
const before = z.object({ type: z.literal("text"), text: z.string(), id: z.string().optional(), record: z.unknown().optional(), stream: z.unknown().optional() })
assert.ok(!("block" in before.parse(stamped)), "a reader from before drops it")

console.log("merged identity: the record's copy of a turn keeps each live item's name, on every desk, whatever it holds of the blocks")
