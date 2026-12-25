import assert from "node:assert/strict"
import type { ThreadPage } from "@mako/sessions"
import { z } from "zod"
import { EntrySchema, isReplyEntry, type Entry, type RecordRef } from "@mako/sessions/entries"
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

// Re-merging a base over the same blocks (each read, refresh and settling merges again) keeps what it merged before as
// it is: every entry already stamped so is the same object, and only what Mako's words change on a prompt is new.
const remerged = mergedBase(merged.base, blocks, 4, 0)
merged.base.entries.forEach((entry, index) => {
  if (entry.type !== "user") assert.equal(remerged.base.entries[index], entry, `entry ${index} is kept as it is when merged again`)
})
// What a base holds before its live part names no block: a stamp left there by an earlier reading goes.
const stale: Entry = { type: "text", id: "@-1", text: "Before the live part.", block: 9, reply: 7, record: { ranges: [[0, 1]] } }
// A fork's inherited turns are its parent's merged history, stamped with the parent's places: none of them stays.
// Codex keeps no warning in its record, so the parent's stream supplies the one it showed.
const parent: Entry[] = [{ type: "user", requestId: "p1", text: "Start", block: 0 }, { type: "event", label: "Warning", detail: "Slow network", block: 1 }, { type: "text", id: "m_p", text: "Started.", block: 2 }]
const fork = mergedBase({ ...page, entries: [{ type: "user", id: "@p0", text: "Start" }, { type: "text", id: "@p1", text: "Started." }, ...record], total: record.length + 2 },
  blocks, 4, 2, { inherited: parent })
assert.equal(fork.supplied, 1, "the fork's history keeps what its parent's stream supplied")
assert.ok(fork.base.entries.slice(0, fork.liveStart).every((entry) => entry.block === undefined), "a fork keeps none of its parent's places")
assert.deepEqual(fork.base.entries.slice(fork.liveStart).map((entry) => entry.block), [0, 1, 2, 3], "and stamps its own")
const behind = mergedBase({ ...page, entries: [stale, ...record], total: record.length + 1 }, blocks, 4, 1)
assert.equal(behind.base.entries[0]!.block, undefined, "a stamp before the live part goes")
assert.ok(!isReplyEntry(behind.base.entries[0]!) || behind.base.entries[0]!.reply === undefined, "and the live reply it was named by")
assert.deepEqual(behind.base.entries.slice(1).map((entry) => entry.block), [0, 1, 2, 3], "and the live part is stamped as before")
// A stamp past the blocks the base covers names nothing: those blocks are drawn live, by those places. (The record's
// reply stamped with the place of the next turn's live reply would be named as that reply is.)
const messageIds = (projection: typeof live) => projection.messages.map((message) => message.id)
const ahead = projectLive({ blocks, base: { ...merged.base, entries: merged.base.entries.map((entry, index) => index === 1 ? { ...entry, block: 5 } : entry) }, baseCoveredBlocks: 4, session })
assert.equal(new Set(messageIds(ahead)).size, ahead.messages.length, "a stamp past what is covered names no live block's message")

// A turn whose record says it otherwise. Live, an empty thinking block opens the reply, one text block says it all,
// and a steer goes to the turn's prompt. The record splits that reply in two, keeps the steer by the prompt's record
// id, and opens the reply after it with reasoning the stream never showed.
const steered: Entry[] = [
  { type: "user", requestId: "s1", text: "Plan it", stream: frames(0, 10) },
  { type: "thinking", id: "th_0", text: "", stream: frames(10, 20) },
  { type: "text", id: "msg_a", text: "First part. Second part.", stream: frames(20, 30) },
  { type: "user", requestId: "s2", text: "Also the tests", steeringFor: "s1", stream: frames(30, 40) },
  { type: "text", id: "msg_b", text: "Doing the tests.", stream: frames(40, 50) },
  { type: "tool", id: "call_t", name: "exec_command", status: "completed", input: "npm test", output: "ok", stream: frames(50, 60) },
  { type: "text", id: "msg_c", text: "Done.", stream: frames(60, 70) },
]
const usage = { input: 10, output: 2 }
const steeredRecord: Entry[] = [
  { type: "user", id: "@s0", text: "Plan it", record: { ranges: [[0, 10]] } },
  { type: "text", id: "@s1", text: "First part.", usage, record: { ranges: [[10, 20]] } },
  { type: "text", id: "@s2", text: "Second part.", model: "gpt-test", record: { ranges: [[20, 30]] } },
  { type: "user", id: "@s3", text: "Also the tests", steeringFor: "@s0", record: { ranges: [[30, 40]] } },
  { type: "thinking", id: "@s4", text: "Tests first.", record: { ranges: [[40, 45]] } },
  { type: "text", id: "@s5", text: "Doing the tests.", record: { ranges: [[45, 50]] } },
  { type: "tool", id: "call_t", name: "exec_command", status: "completed", input: "npm test", output: "ok", record: { ranges: [[50, 60]] } },
  { type: "text", id: "@s6", text: "Done.", record: { ranges: [[60, 70]] } },
]
const steeredPage: ThreadPage = { ...page, entries: steeredRecord, total: steeredRecord.length }
const steeredMerge = mergedBase(steeredPage, steered, steered.length, 0)
assert.ok(steeredMerge.merge && !steeredMerge.merge.unaligned, "the record aligns with the steered turn")
// Each place goes to one entry: the reply the empty thinking opened live is the record's first reply, the record's
// second reply streamed as no reply of its own, and the reasoning only the record holds opens the reply after the steer.
assert.deepEqual(steeredMerge.base.entries.map((entry) => entry.block), [0, 1, undefined, 3, 4, undefined, 5, 6], "each place stamps one entry")
const steeredLive = projectLive({ blocks: steered, base: null, session })
const whole = projectLive({ blocks: steered, base: steeredMerge.base, baseCoveredBlocks: steered.length, session })
const wholeNames = names(whole.messages).flat()
const wholeIds = messageIds(whole)
assert.deepEqual(names(steeredLive.messages).flat().filter((name) => !wholeNames.includes(name)), [], "every live name is kept once the record covers the turn")
assert.equal(new Set(wholeIds).size, wholeIds.length, "no two messages share a name")
// A desk holding only the record's page from its second reply on (a page boundary, another device's window) names
// each item it holds as the desk holding all of it, the steer's prompt included.
const later = projectLive({ blocks: steered, base: { ...steeredMerge.base, entries: steeredMerge.base.entries.slice(2), start: 2 }, baseCoveredBlocks: steered.length, session })
const drawnFrom = (projection: typeof live, id: string) => projection.messages.slice(projection.messages.findIndex((message) => message.id === id))
  .map((message) => [message.id, message.steeringFor, ...message.blocks.flatMap((block) => block.type === "toolCall" ? [block.id] : [])])
assert.deepEqual(drawnFrom(later, "native-assistant-@s2"), drawnFrom(whole, "native-assistant-@s2"), "a desk holding a later page names what it holds alike")
const steer = whole.messages.find((message) => message.requestId === "s2")
assert.equal(steer?.steeringFor, steeredLive.messages.find((message) => message.requestId === "s2")?.steeringFor, "the steer names its prompt as live")

// A reply opened live by empty thinking the record keeps none of: the record's call opens its reply, which is named by
// the live reply the call stood in (`Entry.reply`), while the call keeps its own place.
const silent: Entry[] = [
  { type: "user", requestId: "e1", text: "Go", stream: frames(0, 10) },
  { type: "thinking", id: "th_e", text: "", stream: frames(10, 20) },
  { type: "tool", id: "call_e", name: "exec_command", status: "completed", input: "ls", output: "ok", stream: frames(20, 30) },
  { type: "text", id: "msg_e", text: "Listed.", stream: frames(30, 40) },
]
const silentRecord: Entry[] = [
  { type: "user", id: "@e0", text: "Go", record: { ranges: [[0, 10]] } },
  { type: "tool", id: "call_e", name: "exec_command", status: "completed", input: "ls", output: "ok", model: "gpt-test", record: { ranges: [[10, 30]] } },
  { type: "text", id: "@e1", text: "Listed.", usage, record: { ranges: [[30, 40]] } },
]
const silentMerge = mergedBase({ ...page, entries: silentRecord, total: silentRecord.length }, silent, silent.length, 0)
assert.deepEqual(silentMerge.base.entries.map((entry) => [entry.block, isReplyEntry(entry) ? entry.reply : undefined]), [[0, undefined], [2, 1], [3, undefined]])
assert.deepEqual(names(projectLive({ blocks: silent, base: silentMerge.base, baseCoveredBlocks: silent.length, session }).messages),
  [["acp-request-e1"], ["acp-assistant-1", "2:call_e", "2:call_e"]], "the reply and its call keep their live names")

// A steer the record holds before a call the stream showed ahead of it: the call goes into the reply after the steer,
// as the record says, and each reply keeps its live name. What moved is what the record says otherwise, which no
// name can undo: the call is drawn in the later reply on every desk once the record covers the turn.
const moved: Entry[] = [
  { type: "user", requestId: "m1", text: "Plan it", stream: frames(0, 10) },
  { type: "text", id: "msg_m1", text: "Looking.", stream: frames(10, 20) },
  { type: "tool", id: "call_m", name: "exec_command", status: "completed", input: "ls", output: "ok", stream: frames(20, 30) },
  { type: "user", requestId: "m2", text: "Also the tests", steeringFor: "m1", stream: frames(30, 40) },
  { type: "text", id: "msg_m2", text: "Doing the tests.", stream: frames(40, 50) },
]
const movedRecord: Entry[] = [
  { type: "user", id: "@m0", text: "Plan it", record: { ranges: [[0, 10]] } },
  { type: "text", id: "@m1", text: "Looking.", model: "gpt-test", record: { ranges: [[10, 20]] } },
  { type: "user", id: "@m2", text: "Also the tests", steeringFor: "@m0", record: { ranges: [[30, 40]] } },
  { type: "tool", id: "call_m", name: "exec_command", status: "completed", input: "ls", output: "ok", record: { ranges: [[20, 30]] } },
  { type: "text", id: "@m3", text: "Doing the tests.", record: { ranges: [[40, 50]] } },
]
const movedMerge = mergedBase({ ...page, entries: movedRecord, total: movedRecord.length }, moved, moved.length, 0)
const movedLive = projectLive({ blocks: moved, base: null, session })
const movedWhole = projectLive({ blocks: moved, base: movedMerge.base, baseCoveredBlocks: moved.length, session })
assert.deepEqual(messageIds(movedWhole), messageIds(movedLive), "each reply keeps its live name")
assert.deepEqual(names(movedWhole.messages).at(-1), ["acp-assistant-4", "2:call_m", "2:call_m"], "the call keeps its own, in the reply the record puts it in")

// Turns whose record says them otherwise than the stream: each live name is kept once the record covers the turn.
const turnFrames = (n: number) => frames(n * 10, n * 10 + 10)
const coveredNames = (live: Entry[], kept: Entry[]) => {
  const merge = mergedBase({ ...page, entries: kept, total: kept.length }, live, live.length, 0)
  assert.ok(merge.merge && !merge.merge.unaligned)
  return {
    live: projectLive({ blocks: live, base: null, session }).messages,
    covered: projectLive({ blocks: live, base: merge.base, baseCoveredBlocks: live.length, session }).messages,
  }
}
const holding = (messages: ChatMessage[], text: string) => messages.find((message) => message.blocks.some((block) =>
  (block.type === "text" && block.text === text) || (block.type === "thinking" && block.thinking === text)))?.id
{
  // Live, empty thinking opens a reply, words say it and a call follows; the record names a model on the call and again
  // on the words after it, two replies. Each takes a live name no other of the record's replies has: the call's reply
  // the live reply it stood in, whose opener is the words' own place, which the words keep.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "o1", text: "Go", stream: turnFrames(0) }, { type: "thinking", id: "th_o", text: "", stream: turnFrames(1) },
      { type: "text", id: "m_o", text: "Looking.", stream: turnFrames(2) },
      { type: "tool", id: "call_o", name: "exec_command", status: "completed", input: "ls", output: "ok", stream: turnFrames(3) }],
    [{ type: "user", id: "@o0", text: "Go", record: { ranges: [[0, 10]] } },
      { type: "tool", id: "call_o", name: "exec_command", status: "completed", input: "ls", output: "ok", model: "gpt-test", record: { ranges: [[30, 40]] } },
      { type: "text", id: "@o2", text: "Looking.", model: "gpt-test", record: { ranges: [[20, 30]] } }])
  const replies = covered.filter((message) => message.role === "assistant").map((message) => message.id)
  assert.equal(new Set(replies).size, replies.length, `no two replies share a name: ${replies}`)
  assert.equal(holding(covered, "Looking."), holding(live, "Looking."), "the words keep their reply's live name")
}
{
  // A marker only the record holds before a reply's words is no reply: the words keep the reply's place.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "n1", text: "Go", stream: turnFrames(0) }, { type: "text", id: "m_n1", text: "Answer.", stream: turnFrames(1) }],
    [{ type: "user", id: "@n0", text: "Go", record: { ranges: [[0, 10]] } }, { type: "event", id: "@n1", label: "Context compacted", record: { ranges: [[10, 12]] } },
      { type: "text", id: "@n2", text: "Answer.", record: { ranges: [[12, 20]] } }])
  assert.equal(holding(covered, "Answer."), holding(live, "Answer."), "a record-only marker leaves the reply its name")
  assert.ok(!covered.some((message) => message.id === "acp-event-1"), "and takes no live place")
}
{
  // The record keeps the empty thinking that opened the reply live: it opens it under that place.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "n2", text: "Go", stream: turnFrames(0) }, { type: "thinking", id: "th_n2", text: "", stream: turnFrames(1) },
      { type: "text", id: "m_n2", text: "Answer.", stream: turnFrames(2) }],
    [{ type: "user", id: "@k0", text: "Go", record: { ranges: [[0, 10]] } }, { type: "thinking", id: "@k1", text: "", record: { ranges: [[10, 20]] } },
      { type: "text", id: "@k2", text: "Answer.", record: { ranges: [[20, 30]] } }])
  assert.deepEqual(covered.map((message) => message.id), live.map((message) => message.id), "the kept empty thinking opens the reply under its live name")
}
{
  // Empty thinking at the very first block opened the reply live.
  const { live, covered } = coveredNames(
    [{ type: "thinking", id: "th_n4", text: "", stream: turnFrames(0) }, { type: "text", id: "m_n4", text: "Answer.", stream: turnFrames(1) }],
    [{ type: "text", id: "@q0", text: "Answer.", record: { ranges: [[0, 20]] } }])
  assert.equal(holding(covered, "Answer."), "acp-assistant-0")
  assert.equal(holding(covered, "Answer."), holding(live, "Answer."), "words walk back to the first block")
}
{
  // An empty block that ended a reply with its usage: the thinking after it opened the next reply live, at its own place.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "n5", text: "Go", stream: turnFrames(0) }, { type: "text", id: "m_a", text: "First.", stream: turnFrames(1) },
      { type: "text", id: "m_end", text: "", usage, stream: turnFrames(2) }, { type: "thinking", id: "th_next", text: "Next.", stream: turnFrames(3) }],
    [{ type: "user", id: "@e0", text: "Go", record: { ranges: [[0, 10]] } }, { type: "text", id: "@e1", text: "First.", usage, record: { ranges: [[10, 30]] } },
      { type: "thinking", id: "@e2", text: "Next.", record: { ranges: [[30, 40]] } }])
  assert.equal(holding(covered, "Next."), "acp-assistant-3")
  assert.equal(holding(covered, "Next."), holding(live, "Next."), "words don't walk back past a block that ended its reply")
}
{
  // Words that name their model opened a reply of their own live, after empty thinking that opened another.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "n6", text: "Go", stream: turnFrames(0) }, { type: "thinking", id: "th_n6", text: "", stream: turnFrames(1) },
      { type: "text", id: "m_n6", text: "Answer.", model: "gpt-test", stream: turnFrames(2) }],
    [{ type: "user", id: "@m0", text: "Go", record: { ranges: [[0, 10]] } }, { type: "text", id: "@m1", text: "Answer.", model: "gpt-test", record: { ranges: [[10, 30]] } }])
  assert.equal(holding(covered, "Answer."), "acp-assistant-2")
  assert.equal(holding(covered, "Answer."), holding(live, "Answer."), "words that open their own reply keep their own place")
}
{
  // Reasoning only the record holds, then a warning only the stream shows (Codex keeps none), then the reply's words:
  // the warning ends the run before it, so the run opens no reply under the words' place and the warning keeps its own.
  const { live, covered } = coveredNames(
    [{ type: "user", requestId: "n7", text: "Go", stream: turnFrames(0) }, { type: "event", label: "Warning", detail: "Slow network", stream: turnFrames(1) },
      { type: "text", id: "m_n7", text: "Answer.", stream: turnFrames(2) }],
    [{ type: "user", id: "@w0", text: "Go", record: { ranges: [[0, 10]] } }, { type: "thinking", id: "@w1", text: "Thinking it over.", record: { ranges: [[10, 15]] } },
      { type: "text", id: "@w2", text: "Answer.", record: { ranges: [[20, 30]] } }])
  assert.ok(covered.some((message) => message.id === "acp-event-1"), "the warning keeps its live name")
  assert.equal(holding(covered, "Answer."), holding(live, "Answer."), "and the words theirs")
}
{
  // A base an earlier merge stamped, which no longer aligns with the blocks (they differ past what is compared): no
  // stamp stays, since none of its places names what it did.
  const many = 1100
  const stamped: Entry[] = Array.from({ length: many }, (_, n) => ({ type: n % 2 ? "text" : "thinking", id: `@u${n}`, text: `Recorded ${n}.`, block: n }))
  const other: Entry[] = Array.from({ length: many }, (_, n) => ({ type: "user", requestId: `x${n}`, text: `Streamed ${n}` }))
  const unaligned = mergedBase({ ...page, entries: stamped, total: stamped.length }, other, other.length, 0)
  assert.ok(unaligned.merge?.unaligned, "the two don't align")
  assert.ok(unaligned.base.entries.every((entry) => entry.block === undefined), "and no stamp stays")
}
{
  // A base page that begins after the live part does (its earlier pages unread): stamped as the whole is, so a reader
  // holding it names each item as one holding the whole base does, and reading the pages before it renames nothing.
  const turns: Entry[] = [], kept: Entry[] = []
  for (let n = 0; n < 6; n++) {
    turns.push({ type: "user", requestId: `t${n}`, text: `Ask ${n}`, stream: turnFrames(3 * n) },
      { type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", stream: turnFrames(3 * n + 1) },
      { type: "text", id: `m${n}`, text: `Done ${n}.`, stream: turnFrames(3 * n + 2) })
    kept.push({ type: "user", id: `@u${n}`, text: `Ask ${n}`, record: { ranges: [[30 * n, 30 * n + 10]] } },
      { type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", record: { ranges: [[30 * n + 10, 30 * n + 20]] } },
      { type: "text", id: `@t${n}`, text: `Done ${n}.`, record: { ranges: [[30 * n + 20, 30 * n + 30]] } })
  }
  const whole = mergedBase({ ...page, entries: kept, total: kept.length }, turns, turns.length, 0)
  const later = mergedBase({ ...page, entries: kept.slice(10), start: 10, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
  assert.deepEqual(later.base.entries.map((entry) => entry.block), whole.base.entries.slice(10).map((entry) => entry.block), "the page is stamped as the whole is")
  const drawn = (base: ThreadPage) => names(projectLive({ blocks: turns, base, baseCoveredBlocks: turns.length, session }).messages)
  assert.deepEqual(drawn(later.base), drawn({ ...whole.base, entries: whole.base.entries.slice(10), start: 10, hasEarlier: true }), "a reader of the page names its items as a reader of the whole")
}
{
  // The same, with a setup warning in the first turn that only the stream shows (Codex's record keeps none): a page
  // beginning after it holds none of it, and reading the pages before it in draws it once, where the whole draws it.
  // The record says the same words again in the page's first turn, which the page begins inside of: that is no copy
  // of the first turn's warning, though an alignment of the page from its start finds as many items alike either way.
  const turns: Entry[] = [], kept: Entry[] = []
  let frame = 0
  for (let n = 0; n < 6; n++) {
    turns.push({ type: "user", requestId: `w${n}`, text: `Ask ${n}`, stream: turnFrames(frame++) })
    if (n === 0) turns.push({ type: "event", label: "MCP server failed", detail: "docs: exited 1", setup: true, stream: turnFrames(frame++) })
    turns.push({ type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", stream: turnFrames(frame++) },
      { type: "text", id: `m${n}`, text: `Done ${n}.`, stream: turnFrames(frame++) })
    kept.push({ type: "user", id: `@u${n}`, text: `Ask ${n}`, record: { ranges: [[30 * n, 30 * n + 10]] } },
      { type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", record: { ranges: [[30 * n + 10, 30 * n + 20]] } })
    if (n === 3) kept.push({ type: "event", id: "@again", label: "MCP server failed", detail: "docs: exited 1", record: { ranges: [[30 * n + 20, 30 * n + 22]] } })
    kept.push({ type: "text", id: `@t${n}`, text: `Done ${n}.`, record: { ranges: [[30 * n + 22, 30 * n + 30]] } })
  }
  const whole = mergedBase({ ...page, entries: kept, total: kept.length }, turns, turns.length, 0)
  const later = mergedBase({ ...page, entries: kept.slice(10), start: 10, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
  assert.equal(later.base.entries.find((entry) => entry.id === "@again")?.block, undefined, "the later turn's warning stands for no live block")
  const warnings = (entries: readonly Entry[]) => entries.filter((entry) => entry.type === "event" && entry.setup).length
  assert.equal(warnings(whole.base.entries), 1, "the whole holds the stream's warning")
  assert.equal(warnings(later.base.entries), 0, "a later page holds none of the turn before it")
  const wholeTail = whole.base.entries.filter((entry) => !(entry.type === "event" && entry.setup)).slice(10)
  assert.deepEqual(later.base.entries.map((entry) => entry.block), wholeTail.map((entry) => entry.block), "and is stamped as the whole is")
  const drawn = (base: ThreadPage) => names(projectLive({ blocks: turns, base, baseCoveredBlocks: turns.length, session }).messages)
  const firstPage = whole.base.entries.slice(0, whole.base.entries.length - later.base.entries.length)
  const readIn = { ...whole.base, entries: [...firstPage, ...later.base.entries] }
  assert.deepEqual(drawn(readIn), drawn(whole.base), "with the pages before it read in, it draws as the whole: the warning once")
}
{
  // A later page of a long conversation: the stream's thousands of items before what it holds don't keep it from
  // aligning, and it is stamped as the whole is. Every prompt says the same, as the first block does: the page's first
  // prompt is the page's turn's, not the first turn's, though the page's first item and the stream's are alike.
  const turns: Entry[] = [], kept: Entry[] = []
  let frame = 0
  for (let n = 0; n < 900; n++) {
    turns.push({ type: "user", requestId: `l${n}`, text: "Go on", stream: turnFrames(frame++) },
      { type: "tool", id: `lc${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", stream: turnFrames(frame++) },
      { type: "text", id: `lm${n}`, text: `Done ${n}.`, stream: turnFrames(frame++) })
    kept.push({ type: "user", id: `@lu${n}`, text: "Go on", record: { ranges: [[30 * n, 30 * n + 10]] } },
      { type: "tool", id: `lc${n}`, name: "exec_command", status: "completed", input: `ls ${n}`, output: "ok", record: { ranges: [[30 * n + 10, 30 * n + 20]] } },
      { type: "text", id: `@lt${n}`, text: `Done ${n}.`, record: { ranges: [[30 * n + 20, 30 * n + 30]] } })
  }
  // The record ends with what only it holds, so the page and the stream end otherwise.
  kept.push({ type: "event", id: "@lend", label: "Context compacted", record: { ranges: [[27_000, 27_010]] } })
  const start = kept.length - 13
  const whole = mergedBase({ ...page, entries: kept, total: kept.length }, turns, turns.length, 0)
  const later = mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
  assert.ok(later.merge && !later.merge.unaligned, "a later page of a long conversation aligns")
  assert.deepEqual(later.base.entries.map((entry) => entry.block), whole.base.entries.slice(start).map((entry) => entry.block), "and is stamped as the whole is")
  assert.ok(later.base.entries.slice(0, -1).every((entry) => entry.block !== undefined), "each item the stream said names its block")
}

/** Each entry's block, from where the record's entry `id` is in `entries`: what a reader of them names it by. */
const blocksFrom = (entries: readonly Entry[], id: string) => entries.slice(entries.findIndex((entry) => entry.id === id)).map((entry) => [entry.id, entry.block])
{
  // Codex streams warnings and retry markers its rollout never keeps, two or three in each turn after its first
  // reply. A later page beginning at a turn's prompt, or inside its reply, names each item as the whole does, and holds
  // what only the stream holds of its turn: aligned from its end, leaving the page's first items unpaired was as short
  // a script as pairing them across those, and the page named its prompt by no block.
  for (const warnings of [2, 3]) {
    const turns: Entry[] = [], kept: Entry[] = []
    let frame = 0
    for (let n = 0; n < 8; n++) {
      turns.push({ type: "user", requestId: `q${n}`, text: `Ask ${n}`, stream: turnFrames(frame) })
      kept.push({ type: "user", id: `@u${n}`, text: `Ask ${n}`, record: { ranges: [[frame * 10, frame * 10 + 10]] } })
      frame++
      turns.push({ type: "text", id: `s${n}`, text: `Looking ${n}.`, stream: turnFrames(frame) })
      kept.push({ type: "text", id: `@a${n}`, text: `Looking ${n}.`, record: { ranges: [[frame * 10, frame * 10 + 10]] } })
      frame++
      for (let w = 0; w < warnings; w++) {
        if (w % 2) turns.push({ type: "event", label: "Retrying", retries: { count: 1, outcome: "recovered" }, stream: turnFrames(frame++) })
        else turns.push({ type: "event", label: "Warning", detail: "server busy", stream: turnFrames(frame++) })
      }
      turns.push({ type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: "ls", output: "ok", stream: turnFrames(frame) })
      kept.push({ type: "tool", id: `c${n}`, name: "exec_command", status: "completed", input: "ls", output: "ok", record: { ranges: [[frame * 10, frame * 10 + 10]] } })
      frame++
      turns.push({ type: "text", id: `m${n}`, text: `Done ${n}.`, stream: turnFrames(frame) })
      kept.push({ type: "text", id: `@t${n}`, text: `Done ${n}.`, record: { ranges: [[frame * 10, frame * 10 + 10]] } })
      frame++
    }
    const whole = mergedBase({ ...page, entries: kept, total: kept.length }, turns, turns.length, 0)
    for (const start of [4, 5, 6, 8, 16]) {
      const later = mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
      assert.deepEqual(blocksFrom(later.base.entries, kept[start]!.id!), blocksFrom(whole.base.entries, kept[start]!.id!),
        `${warnings} warnings a turn, a page from ${kept[start]!.id}: named as the whole is, with what only the stream holds of its turn`)
    }
  }
}
{
  // A turn that streamed the same event three times, which its record keeps twice: the page and the whole name the
  // same two, the latest.
  const turns: Entry[] = [], kept: Entry[] = []
  let frame = 0
  for (let n = 0; n < 4; n++) {
    turns.push({ type: "user", requestId: `e${n}`, text: `Ask ${n}`, stream: turnFrames(frame++) })
    kept.push({ type: "user", id: `@eu${n}`, text: `Ask ${n}`, record: { ranges: [[frame * 10, frame * 10 + 10]] } })
    for (let k = 0; k < 3; k++) turns.push({ type: "event", label: "Note", detail: "same", stream: turnFrames(frame++) })
    for (let k = 0; k < 2; k++) kept.push({ type: "event", id: `@e${n}.${k}`, label: "Note", detail: "same", record: { ranges: [[frame * 10 + k, frame * 10 + k + 1]] } })
    turns.push({ type: "text", id: `em${n}`, text: `Done ${n}.`, stream: turnFrames(frame) })
    kept.push({ type: "text", id: `@et${n}`, text: `Done ${n}.`, record: { ranges: [[frame * 10, frame * 10 + 10]] } })
    frame++
  }
  const whole = mergedBase({ ...page, entries: kept, total: kept.length }, turns, turns.length, 0)
  for (let start = 1; start < kept.length; start++) {
    const later = mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
    assert.deepEqual(blocksFrom(later.base.entries, kept[start]!.id!), blocksFrom(whole.base.entries, kept[start]!.id!), `a page from ${kept[start]!.id} names the events the whole does`)
  }
}
{
  // A later page of a conversation of 180,000 blocks aligns, and at the cost of the page: before, its alignment made a
  // step for each of the stream's items before it, and spread them into another list past what a call takes.
  const turns: Entry[] = [], kept: Entry[] = []
  for (let n = 0; n < 60_000; n++) {
    turns.push({ type: "user", requestId: `h${n}`, text: `Ask ${n}`, stream: turnFrames(3 * n) },
      { type: "tool", id: `hc${n}`, name: "exec_command", status: "completed", input: "ls", output: "ok", stream: turnFrames(3 * n + 1) },
      { type: "text", id: `hm${n}`, text: `Done ${n}.`, stream: turnFrames(3 * n + 2) })
    kept.push({ type: "user", id: `@hu${n}`, text: `Ask ${n}`, record: { ranges: [[30 * n, 30 * n + 10]] } },
      { type: "tool", id: `hc${n}`, name: "exec_command", status: "completed", input: "ls", output: "ok", record: { ranges: [[30 * n + 10, 30 * n + 20]] } },
      { type: "text", id: `@ht${n}`, text: `Done ${n}.`, record: { ranges: [[30 * n + 20, 30 * n + 30]] } })
  }
  const start = kept.length - 200
  const later = mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: true }, turns, turns.length, 0)
  assert.ok(later.merge && !later.merge.unaligned, "a later page of 180,000 blocks aligns")
  assert.deepEqual(later.base.entries.map((entry) => entry.block), kept.slice(start).map((_, index) => start + index), "each item named by its block")
}

// The stamp crosses builds either way, as the journal, the daemon's copies and the wire carry entries: a build from
// before reads a stamped entry and drops the field it doesn't know, and this one reads an entry with none.
const stamped = merged.base.entries.find((entry) => entry.type === "text")!
assert.equal(EntrySchema.parse(stamped).block, stamped.block, "a stamped entry reads back with its stamp")
assert.equal(EntrySchema.parse({ type: "text", id: "@90", text: "On it." }).block, undefined, "an entry from before reads with none")
const before = z.object({ type: z.literal("text"), text: z.string(), id: z.string().optional(), record: z.unknown().optional(), stream: z.unknown().optional() })
assert.ok(!("block" in before.parse(stamped)), "a reader from before drops it")
const named: Entry = { type: "tool", id: "call_1", liveId: "ses_1:call_1", name: "bash", block: 2 }
const read = EntrySchema.parse(named)
assert.equal(read.type === "tool" ? read.liveId : undefined, "ses_1:call_1", "a call's live id reads back")
const callBefore = z.object({ type: z.literal("tool"), id: z.string(), name: z.string().optional() })
assert.ok(!("liveId" in callBefore.parse(named)), "and a reader from before drops it")
const opening: Entry = { type: "tool", id: "call_e", name: "exec_command", block: 2, reply: 1 }
const opened = EntrySchema.parse(opening)
assert.equal(isReplyEntry(opened) ? opened.reply : undefined, 1, "a reply's live name reads back")
assert.ok(!("reply" in callBefore.parse(opening)), "and a reader from before drops it, naming the reply by its own place as before")

console.log("merged identity: the record's copy of a turn keeps each live item's name, on every desk, whatever it holds of the blocks")
