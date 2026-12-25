import assert from "node:assert/strict"
import type { ThreadPage } from "@mako/sessions"
import { z } from "zod"
import { EntrySchema, isReplyEntry, type Entry, type EntryOf, type RecordRef } from "@mako/sessions/entries"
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
// The record's place of its `n`th entry, in a record of entries ten bytes apart.
const recordAt = (n: number): RecordRef => ({ ranges: [[n * 10, n * 10 + 10]] })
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
/**
 * The whole record's names from `first` on, as a page beginning there gives them: words it begins at keep their own
 * name, as thinking only the record holds could open their reply before the page, and take it.
 */
const pagedFrom = (whole: readonly Entry[], first: Entry) => blocksFrom(whole, first.id!).map(([id, block], index) => [id, index === 0 && first.type === "text" ? undefined : block])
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
      assert.deepEqual(blocksFrom(later.base.entries, kept[start]!.id!), pagedFrom(whole.base.entries, kept[start]!),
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
    assert.deepEqual(blocksFrom(later.base.entries, kept[start]!.id!), pagedFrom(whole.base.entries, kept[start]!), `a page from ${kept[start]!.id} names the events the whole does`)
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

{
  // A page beginning inside a turn, the end of a turn whose start it doesn't hold.
  const pageOf = (entries: Entry[], start: number, total: number): ThreadPage => ({ ...page, entries, start, total, hasEarlier: start > 0 })
  const named = (entries: readonly Entry[]) => entries.map((entry) => `${entry.id ?? entry.type}=${entry.block ?? "-"}`).join(" ")
  // Its item pairs with nothing across the stream's prompt after it: the turn before kept one of its two warnings, this
  // turn both of its one, and the whole names the second by no block.
  const warned = (n: number): Entry => ({ type: "event", label: "MCP server failed", detail: "same", stream: turnFrames(n) })
  const stream: Entry[] = [{ type: "user", requestId: "q0", text: "Ask 0", stream: turnFrames(0) }, warned(1), warned(2),
    { type: "user", requestId: "q1", text: "Ask 1", stream: turnFrames(3) }, warned(4)]
  const record: Entry[] = [{ type: "user", id: "@u0", text: "Ask 0", record: recordAt(0) }, { type: "event", id: "@e1", label: "MCP server failed", detail: "same", record: recordAt(1) },
    { type: "user", id: "@u1", text: "Ask 1", record: recordAt(2) }, { type: "event", id: "@e3", label: "MCP server failed", detail: "same", record: recordAt(3) },
    { type: "event", id: "@e4", label: "MCP server failed", detail: "same", record: recordAt(4) }]
  const whole = mergedBase(pageOf(record, 0, 5), stream, stream.length, 0).base.entries
  assert.equal(named(whole), "@u0=0 @e1=2 @u1=3 @e3=- @e4=4")
  assert.equal(named(mergedBase(pageOf(record.slice(3), 3, 5), stream, stream.length, 0).base.entries), "@e3=- @e4=4", "a page from the second names no block of the turn before")
}
{
  // Thinking only the record holds begins the page, and a warning only the stream holds follows it: the page holds the
  // warning, after the thinking, as the whole does.
  const stream: Entry[] = [{ type: "user", requestId: "q0", text: "Ask 0", stream: turnFrames(0) }, { type: "text", id: "s1", text: "Done 0.", stream: turnFrames(1) },
    { type: "user", requestId: "q1", text: "Ask 1", stream: turnFrames(2) }, { type: "event", label: "Warning", detail: "server busy", stream: turnFrames(3) },
    { type: "text", id: "s4", text: "Done 1.", stream: turnFrames(4) }]
  const record: Entry[] = [{ type: "user", id: "@u0", text: "Ask 0", record: recordAt(0) }, { type: "text", id: "@t0", text: "Done 0.", record: recordAt(1) },
    { type: "user", id: "@u1", text: "Ask 1", record: recordAt(2) }, { type: "thinking", id: "@k1", text: "Thought", record: recordAt(3) }, { type: "text", id: "@t1", text: "Done 1.", record: recordAt(4) }]
  const shown = (entries: readonly Entry[]) => entries.map((entry) => entry.id ?? `${entry.type}:${entry.type === "event" ? entry.label : ""}`)
  const whole = mergedBase({ ...page, entries: record, total: 5 }, stream, stream.length, 0).base.entries
  const later = mergedBase({ ...page, entries: record.slice(3), start: 3, total: 5, hasEarlier: true }, stream, stream.length, 0).base.entries
  assert.deepEqual(shown(later), shown(whole.slice(3)), "the page holds the warning after its thinking")
}
{
  // A turn cut off under a call that never returned, which Codex's rollout never keeps: a page beginning inside it
  // names the calls before it as the whole does, and holds the cut call where the whole does.
  const call = (id: string, n: number, unfinished?: true): Entry => ({ type: "tool", id, name: "exec_command", status: unfinished ? "in_progress" : "completed", input: "ls", output: "ok", stream: turnFrames(n), ...unfinished && { unfinished } })
  const stream: Entry[] = [{ type: "user", requestId: "k0", text: "Ask 0", stream: turnFrames(0) }, { type: "text", id: "s1", text: "Done 0.", stream: turnFrames(1) },
    { type: "user", requestId: "k1", text: "Ask 1", stream: turnFrames(2) }, call("k1a", 3), call("k1b", 4), call("k1c", 5, true)]
  const kept = (entry: Entry, n: number): Entry => ({ ...entry, stream: undefined, record: recordAt(n) })
  const record: Entry[] = [{ type: "user", id: "@u0", text: "Ask 0", record: recordAt(0) }, { type: "text", id: "@t0", text: "Done 0.", record: recordAt(1) },
    { type: "user", id: "@u1", text: "Ask 1", record: recordAt(2) }, kept(call("k1a", 3), 3), kept(call("k1b", 4), 4)]
  const cutOff = new Set(["k1"])
  const whole = mergedBase({ ...page, entries: record, total: 5 }, stream, stream.length, 0, { cutOff }).base.entries
  const later = mergedBase({ ...page, entries: record.slice(3), start: 3, total: 5, hasEarlier: true }, stream, stream.length, 0, { cutOff }).base.entries
  assert.deepEqual(later.map((entry) => [entry.id, entry.block]), whole.slice(3).map((entry) => [entry.id, entry.block]), "the page names the calls before the cut one, and holds it")
  assert.equal(later.at(-1)?.id, "k1c")
}
{
  // A turn its record splits where its stream doesn't, at a turn the provider began that only the record holds: a page
  // beginning before the split names what came on both sides of it, as the whole does.
  const stream: Entry[] = [{ type: "user", requestId: "p0", text: "Ask 0", stream: turnFrames(0) }, { type: "event", label: "Note", detail: "A", stream: turnFrames(1) },
    { type: "event", label: "Note", detail: "B", stream: turnFrames(2) }, { type: "user", requestId: "p1", text: "Ask 1", stream: turnFrames(3) },
    { type: "text", id: "s1", text: "Done 1.", stream: turnFrames(4) }]
  const record: Entry[] = [{ type: "user", id: "@u0", text: "Ask 0", record: recordAt(0) }, { type: "event", id: "@ta", label: "Note", detail: "A", record: recordAt(1) },
    { type: "provider-turn", id: "@p", reason: "A background command finished", record: recordAt(2) }, { type: "event", id: "@tb", label: "Note", detail: "B", record: recordAt(3) },
    { type: "user", id: "@u1", text: "Ask 1", record: recordAt(4) }, { type: "text", id: "@t1", text: "Done 1.", record: recordAt(5) }]
  const named = (entries: readonly Entry[]) => entries.map((entry) => [entry.id, entry.block])
  const whole = mergedBase({ ...page, entries: record, total: 6 }, stream, stream.length, 0).base.entries
  assert.deepEqual(whole.find((entry) => entry.id === "@ta")?.block, 1, "the whole names what came before the split")
  const later = mergedBase({ ...page, entries: record.slice(1), start: 1, total: 6, hasEarlier: true }, stream, stream.length, 0).base.entries
  assert.deepEqual(named(later), named(whole.slice(1)), "and so does a page beginning with it")
  // The walk pairs the turn's prompt, and ends there: what the page holds before it is another turn's, whose items it
  // can't pair from the turn's end. A note the turn before streamed and the one before that kept pairs with neither.
  const prior: Entry[] = [{ type: "user", requestId: "py", text: "Ask Y" }, { type: "user", requestId: "pz", text: "Ask Z" }, { type: "event", label: "Note", detail: "N" }]
  const before: Entry[] = [{ type: "user", id: "@uy", text: "Ask Y" }, { type: "event", id: "@n", label: "Note", detail: "N" }, { type: "user", id: "@uz", text: "Ask Z" }]
  const longer = [...prior, ...stream].map((entry, index): Entry => ({ ...entry, stream: turnFrames(index) }))
  const kept = [...before, ...record].map((entry, index): Entry => ({ ...entry, record: recordAt(index) }))
  const all = mergedBase({ ...page, entries: kept, total: kept.length }, longer, longer.length, 0).base.entries
  assert.equal(all.find((entry) => entry.id === "@n")?.block, undefined, "the whole names the note by no block")
  const from = mergedBase({ ...page, entries: kept.slice(1), start: 1, total: kept.length, hasEarlier: true }, longer, longer.length, 0).base.entries
  assert.equal(from.find((entry) => entry.id === "@n")?.block, undefined, "nor does a page beginning with it")
}
{
  // What streamed between the page's first item and its turn's end that its record never holds, so the page walks over
  // it to pair what came before: Mako's /review prompt, which Codex never keeps, inside the turn; a turn Devin failed
  // before its model answered, sent again, right after it. The page names what the whole does.
  const note = (detail: string, n: number): Entry => ({ type: "event", label: "Note", detail, stream: turnFrames(n) })
  const kept = (entry: Entry, id: string, n: number): Entry => ({ ...entry, id, stream: undefined, record: recordAt(n) })
  const named = (entries: readonly Entry[]) => entries.map((entry) => [entry.id, entry.block])
  const cases: [string, Entry[], ReadonlySet<string>][] = [
    ["codex", [{ type: "user", requestId: "r0", text: "Ask 0", stream: turnFrames(0) }, note("A", 1),
      { type: "user", requestId: "r1", text: "Review the change", command: "review", stream: turnFrames(2) }, note("B", 3)], new Set()],
    ["devin", [{ type: "user", requestId: "r0", text: "Ask 0", stream: turnFrames(0) }, note("A", 1), note("B", 3),
      { type: "user", requestId: "r1", text: "Ask 1", stream: turnFrames(4) }], new Set(["r1"])],
  ]
  for (const [harness, before, cutOff] of cases) {
    const stream: Entry[] = [...before, { type: "user", requestId: "r2", text: "Ask 1", stream: turnFrames(5) }, note("C", 6)]
    const record: Entry[] = [{ type: "user", id: "@u0", text: "Ask 0", record: recordAt(0) }, kept(note("A", 0), "@a", 1), kept(note("B", 0), "@b", 2),
      { type: "user", id: "@u1", text: "Ask 1", record: recordAt(3) }, kept(note("C", 0), "@c", 4)]
    const pageOf = (start: number): ThreadPage => ({ ...page, ref: { ...page.ref, harness }, entries: record.slice(start), start, total: record.length, hasEarlier: start > 0 })
    const whole = mergedBase(pageOf(0), stream, stream.length, 0, { cutOff }).base.entries
    assert.deepEqual(named(whole.filter((entry) => entry.record)), [["@u0", 0], ["@a", 1], ["@b", stream.findIndex((entry) => entry.type === "event" && entry.detail === "B")], ["@u1", stream.length - 2], ["@c", stream.length - 1]], `${harness}: the whole names each`)
    assert.deepEqual(named(mergedBase(pageOf(1), stream, stream.length, 0, { cutOff }).base.entries), named(whole.slice(whole.findIndex((entry) => entry.id === "@a"))),
      `${harness}: a page from the first note names both, as the whole does`)
  }
}
{
  // A turn Devin failed before its model answered, sent again, whose record words the prompt otherwise: the record's
  // prompt is the retry's, never the failed request's, though both said it alike.
  const stream: Entry[] = [{ type: "user", requestId: "v0", text: "Ask 0", stream: turnFrames(0) }, { type: "event", label: "Note", detail: "A", stream: turnFrames(1) },
    { type: "user", requestId: "v1", text: "Ask 1", stream: turnFrames(2) }, { type: "user", requestId: "v2", text: "Ask 1", stream: turnFrames(3) }]
  const record: Entry[] = [{ type: "user", id: "@vu0", text: "Ask 0", record: recordAt(0) }, { type: "event", id: "@va", label: "Note", detail: "A", record: recordAt(1) },
    { type: "user", id: "@vu1", text: "Ask one", record: recordAt(2) }]
  const whole = mergedBase({ ...page, ref: { ...page.ref, harness: "devin" }, entries: record, total: record.length }, stream, stream.length, 0, { cutOff: new Set(["v1"]) }).base.entries
  assert.equal(whole.find((entry) => entry.id === "@vu1")?.block, 3, "the record's prompt is the retry")
}
{
  // A long turn cut off under a call that never returned, which a later page begins inside, past where its alignment
  // reaches back to: the page names the calls before the cut one as the whole does, and holds it.
  const calls = 2_100
  const call = (n: number, unfinished?: true): Entry => ({ type: "tool", id: `lc${n}`, name: "exec_command", status: unfinished ? "in_progress" : "completed", input: "ls", output: "ok", ...unfinished && { unfinished } })
  const stream: Entry[] = [{ type: "user", requestId: "l0", text: "Ask 0", stream: turnFrames(0) }]
  const record: Entry[] = [{ type: "user", id: "@lu0", text: "Ask 0", record: { ranges: [[0, 10]] } }]
  for (let n = 0; n < calls; n++) {
    stream.push({ ...call(n), stream: turnFrames(n + 1) })
    record.push({ ...call(n), record: recordAt(n + 1) })
  }
  stream.push({ ...call(calls, true), stream: turnFrames(calls + 1) })
  const cutOff = new Set(["l0"])
  const start = calls - 50
  const later = mergedBase({ ...page, entries: record.slice(start), start, total: record.length, hasEarlier: true }, stream, stream.length, 0, { cutOff }).base.entries
  assert.deepEqual(later.map((entry) => entry.block), [...record.slice(start).map((_, index) => start + index), calls + 1], "the page names its calls, and holds the cut one")
}
{
  // A turn cut off under a call, which every page reads as the whole record does, whether its record kept the call (the
  // host lost the call's result, as on a dropped connection, while the harness ran it to its end and recorded it) or
  // never did (the process running it died). The call ran before the turn stopped, so the whole holds it before the
  // record's stop marker either way, after the last record item alike with what streamed before it: a page beginning
  // after that item, which can't tell whether the record kept the call before it, holds none of it, and one beginning
  // at or before it holds it there. A note only the record holds that came before that item stays before the call.
  const cutCall = (status: "failed" | "completed"): EntryOf<"tool"> => ({ type: "tool", id: "x", name: "exec_command", status, input: "ls",
    ...status === "completed" ? { output: "ok" } : { unfinished: true as const } })
  /** A cut-off turn as each side holds it. */
  interface CutTurnSides { name: string; stream: Entry[]; record: Entry[] }
  const cutTurns: CutTurnSides[] = [
    { name: "the record kept the call", stream: [{ type: "user", requestId: "q", text: "Q" }, cutCall("failed")],
      record: [{ type: "user", id: "@q", text: "Q" }, cutCall("completed"), { type: "event", id: "@stop", label: "Interrupted" }] },
    { name: "the record lacks the call", stream: [{ type: "user", requestId: "q", text: "Q" }, cutCall("failed")],
      record: [{ type: "user", id: "@q", text: "Q" }, { type: "event", id: "@stop", label: "Interrupted" }] },
    { name: "the record lacks the words before the call too", stream: [{ type: "user", requestId: "q", text: "Q" }, { type: "text", id: "s1", text: "Looking." }, cutCall("failed")],
      record: [{ type: "user", id: "@q", text: "Q" }, { type: "event", id: "@stop", label: "Interrupted" }] },
    { name: "a note the record alone holds came before the words before the call", stream: [{ type: "user", requestId: "q", text: "Q" }, { type: "text", id: "s1", text: "Looking." }, cutCall("failed")],
      record: [{ type: "user", id: "@q", text: "Q" }, { type: "thinking", id: "@note", text: "Weighing it." }, { type: "text", id: "@t", text: "Looking." }, { type: "event", id: "@stop", label: "Interrupted" }] },
  ]
  const harnesses = ["codex", "claude", "devin", "grok", "opencode", "cursor", "antigravity"]
  const wrong: string[] = []
  for (const harnessName of harnesses) for (const cutTurn of cutTurns) {
    const stream = cutTurn.stream.map((entry, n) => ({ ...entry, stream: turnFrames(n) }))
    const kept = cutTurn.record.map((entry, n) => ({ ...entry, record: recordAt(n) }))
    const at = (start: number) => mergedBase({ ...page, ref: { ...page.ref, harness: harnessName }, entries: kept.slice(start), start, total: kept.length, hasEarlier: start > 0 },
      stream, stream.length, 0).base.entries
    const shown = (entries: readonly Entry[]) => entries.map((entry) => `${entry.id ?? entry.type}=${entry.block ?? "-"}`).join(" ")
    const whole = at(0)
    const what = `${harnessName}, ${cutTurn.name}`
    const call = whole.findIndex((entry) => entry.type === "tool")
    if (whole.filter((entry) => entry.type === "tool").length > 1) wrong.push(`${what}: the whole holds the call twice: ${shown(whole)}`)
    if (call >= 0 && call > whole.findIndex((entry) => entry.id === "@stop")) wrong.push(`${what}: the whole holds the call after the stop: ${shown(whole)}`)
    const note = whole.findIndex((entry) => entry.id === "@note")
    if (note >= 0 && call >= 0 && note > call) wrong.push(`${what}: the whole holds the note after the call: ${shown(whole)}`)
    // A page leaves unnamed what it can't tell the whole names (a run only the record holds that may begin before it).
    const ids = (entries: readonly Entry[]) => entries.map((entry) => entry.id ?? entry.type).join(" ")
    const blocks = new Map(whole.map((entry) => [entry.id ?? entry.type, entry.block]))
    for (let start = 1; start < kept.length; start++) {
      const page = at(start)
      const read = [...whole.slice(0, whole.findIndex((entry) => entry.id === kept[start]!.id)), ...page]
      if (ids(read) !== ids(whole)) wrong.push(`${what}: the page from ${start} after the whole's entries before it reads ${shown(read)}, the whole ${shown(whole)}`)
      for (const entry of page) if (entry.block !== undefined && blocks.get(entry.id ?? entry.type) !== entry.block)
        wrong.push(`${what}: the page from ${start} names ${entry.id ?? entry.type} by block ${entry.block}, the whole by ${blocks.get(entry.id ?? entry.type) ?? "none"}`)
    }
  }
  assert.deepEqual(wrong, [], "every page of a turn cut off under a call reads as the whole")
}
{
  // Thinking a model streamed empty twice, each block by its own id, before its words; the record keeps one. The first
  // opened the reply live, and the record's keeps that name.
  const stream: Entry[] = [{ type: "user", requestId: "q", text: "Q", stream: turnFrames(0) }, { type: "thinking", id: "a", text: "", stream: turnFrames(1) },
    { type: "thinking", id: "b", text: "", stream: turnFrames(2) }, { type: "text", id: "c", text: "ok", stream: turnFrames(3) }]
  const kept: Entry[] = [{ type: "user", id: "@q", text: "Q", record: recordAt(0) }, { type: "thinking", id: "@e", text: "", record: recordAt(1) }, { type: "text", id: "@w", text: "ok", record: recordAt(2) }]
  const claude = { status: "ready" as const, harness: "claude" }
  const merged = mergedBase({ ...page, ref: { ...page.ref, harness: "claude" }, entries: kept, total: kept.length }, stream, stream.length, 0)
  assert.deepEqual(projectLive({ blocks: stream, base: merged.base, baseCoveredBlocks: stream.length, session: claude }).messages.map((message) => message.id),
    projectLive({ blocks: stream, base: null, session: claude }).messages.map((message) => message.id), "the record's empty thinking opens the reply under the first one's live name")
}
{
  // The record's own marker worded as a setup notice, and its own retry notice worded as Mako's retry marker: neither is
  // the other side of what only the stream ever says, so a page beginning after them names what it holds as the whole.
  const said: Entry[] = [{ type: "user", requestId: "q", text: "Q" }, { type: "event", label: "MCP server failed", detail: "docs", setup: true },
    { type: "tool", id: "x", name: "shell", status: "completed", input: "ls", output: "ok" }, { type: "event", label: "Retrying", retries: { count: 1, outcome: "recovered" } },
    { type: "event", label: "MCP server failed", detail: "docs", setup: true }, { type: "event", label: "Warning" }]
  const stream = said.map((entry, n): Entry => ({ ...entry, stream: turnFrames(n) }))
  const own: Entry[] = [{ type: "user", id: "@0", text: "Q" }, { type: "event", id: "@1", label: "MCP server failed", detail: "docs" },
    { type: "tool", id: "x", name: "shell", status: "completed", input: "ls", output: "ok" }, { type: "event", id: "@3", label: "Retrying" },
    { type: "thinking", id: "@4", text: "thought" }]
  const kept = own.map((entry, n): Entry => ({ ...entry, record: recordAt(n) }))
  const at = (start: number) => mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: start > 0 }, stream, stream.length, 0).base.entries
  const whole = at(0)
  const blocks = new Map(whole.flatMap((entry) => entry.id === undefined ? [] : [[entry.id, entry.block] as const]))
  assert.equal(whole.find((entry) => entry.id === "@1")?.block, undefined, "the record's marker stands for no setup notice")
  assert.equal(whole.filter((entry) => entry.type === "event" && entry.setup).length, 2, "and both notices are the stream's")
  for (let start = 1; start < kept.length; start++)
    for (const entry of at(start)) if (entry.id !== undefined && entry.block !== undefined) assert.equal(entry.block, blocks.get(entry.id), `a page from ${start} names ${entry.id} as the whole`)
}
{
  // A long turn cut off under a call, which a later page begins inside, past where its alignment reaches back to: read
  // from the turn's prompt (`reachedFrom`), the page knows the turn it ends, and holds the call where the whole does,
  // before the record's stop marker.
  const calls = 2_100
  const call = (n: number): Entry => ({ type: "tool", id: `sc${n}`, name: "exec_command", status: "completed", input: "ls", output: "ok" })
  const stream: Entry[] = [{ type: "user", requestId: "s0", text: "Ask", stream: turnFrames(0) }]
  const kept: Entry[] = [{ type: "user", id: "@su0", text: "Ask", record: recordAt(0) }]
  for (let n = 0; n < calls; n++) {
    stream.push({ ...call(n), stream: turnFrames(n + 1) })
    kept.push({ ...call(n), record: recordAt(n + 1) })
  }
  stream.push({ type: "tool", id: "cut", name: "exec_command", status: "failed", input: "sleep", unfinished: true, stream: turnFrames(calls + 1) })
  kept.push({ type: "event", id: "@stop", label: "Interrupted", record: recordAt(calls + 1) })
  const merged = (start: number) => mergedBase({ ...page, entries: kept.slice(start), start, total: kept.length, hasEarlier: start > 0 }, stream, stream.length, 0).base.entries
  const tail = (entries: readonly Entry[]) => entries.slice(-3).map((entry) => `${entry.id}=${entry.block ?? "-"}`)
  assert.deepEqual(tail(merged(0)), [`sc${calls - 1}=${calls}`, `cut=${calls + 1}`, "@stop=-"], "the whole holds the call before the stop")
  assert.deepEqual(tail(merged(calls - 50)), tail(merged(0)), "and so does a page beginning inside the turn")
}
{
  // Pages read in every order, under each harness's declared differences, against the whole record: random turns whose
  // record keeps fewer copies of what streamed, changes its words, adds thinking and markers, and lacks what the
  // harness declares only its stream holds or a turn cut off under it, prompts saying the same again; turns a provider
  // began, steers, empty thinking streamed more than once, a record's own marker worded as a setup notice, and a call
  // cut off whose result the host lost while its harness ran it to its end and recorded it. However a page begins, and
  // whichever pages a desk read before it, the desk holds no name twice, and every name a page gives is the whole's or
  // the page's own (`native-…`): no item of a page stands for a block the whole record names otherwise. And a desk that
  // read a page and the pages before it holds every call the whole does, once each, in its order.
  // What each harness declares its record never keeps: the labels of events only its stream holds, whether retries are
  // among them, whether its record marks a stop, and what of a turn cut off its record lacks.
  interface Declared { only: string[]; retries: boolean; stop: boolean; cut: Entry["type"][]; failed: boolean }
  const declares = {
    codex: { only: ["Warning"], retries: true, stop: true, cut: ["tool"], failed: false },
    claude: { only: ["Warning", "Notice", "Rate limited"], retries: true, stop: true, cut: ["tool", "text", "thinking"], failed: false },
    devin: { only: [], retries: true, stop: false, cut: ["tool", "text", "thinking", "user"], failed: true },
    grok: { only: [], retries: true, stop: true, cut: ["tool", "text", "thinking"], failed: false },
    opencode: { only: [], retries: true, stop: true, cut: [], failed: false },
    cursor: { only: [], retries: false, stop: true, cut: [], failed: false },
    antigravity: { only: [], retries: false, stop: false, cut: [], failed: false },
  } satisfies Record<string, Declared>
  const TRIALS = 24
  let seed = 3
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const below = (n: number) => Math.floor(random() * n)
  const desk = (name: string, entries: readonly Entry[], stream: readonly Entry[]) => projectLive({ blocks: [...stream], baseCoveredBlocks: stream.length,
    base: { ...page, ref: { ...page.ref, harness: name }, entries: [...entries], start: 0, total: entries.length }, session: { status: "ready", harness: name } }).messages
  const identity = (entry: Entry) => `${entry.type}:${entry.id ?? ""}`
  // A desk holds no message or call named twice; each item it was given a block for is the item the whole names by it.
  const checked = (what: string, entries: readonly Entry[], stream: readonly Entry[], name: string, whole: ReadonlyMap<number, string>) => {
    for (const entry of entries) if (entry.block !== undefined)
      assert.equal(whole.get(entry.block), identity(entry), `${what}: ${identity(entry)} stands for block ${entry.block} as on the whole record`)
    const messages = desk(name, entries, stream)
    const ids = messages.map((message) => message.id)
    const calls = messages.flatMap((message) => message.blocks.flatMap((block) => block.type === "toolCall" ? [block.id] : []))
    assert.equal(new Set(ids).size, ids.length, `${what}: no message named twice (${ids.join(" ")})`)
    assert.equal(new Set(calls).size, calls.length, `${what}: no call named twice`)
  }
  const callsOf = (entries: readonly Entry[]) => entries.flatMap((entry) => entry.type === "tool" ? [entry.id] : []).join(" ")
  let pages = 0
  for (const [name, declared] of Object.entries<Declared>(declares)) for (let trial = 0; trial < TRIALS; trial++) {
    const stream: Entry[] = [], kept: Entry[] = []
    const cutOff = new Set<string>()
    let block = 0
    const streamed = (entry: Entry) => stream.push({ ...entry, stream: turnFrames(block++) })
    const recorded = (entry: Entry) => kept.push({ ...entry, record: recordAt(kept.length) })
    for (let turn = 0, turns = 2 + below(6); turn < turns; turn++) {
      const ask = `Ask ${below(3)}`
      // A turn that failed before its model answered, sent again: the record keeps nothing of it.
      if (declared.failed && random() < 0.15) {
        cutOff.add(`f${turn}`)
        streamed({ type: "user", requestId: `f${turn}`, text: ask })
      }
      const cut = declared.cut.length > 0 && random() < 0.12
      if (cut) cutOff.add(`q${turn}`)
      // A turn the provider began, which both sides hold, or one the person asked for.
      if (turn > 0 && random() < 0.08) {
        const reason = `Continuing ${below(2)}`
        streamed({ type: "provider-turn", reason })
        recorded({ type: "provider-turn", id: `@p${turn}`, reason })
      } else {
        streamed({ type: "user", requestId: `q${turn}`, text: ask })
        recorded({ type: "user", id: `@u${turn}`, text: ask })
      }
      for (let item = 0, items = 1 + below(6); item < items; item++) {
        const kind = random()
        if (kind < 0.25) {
          const words = `Done ${below(3)}.`
          // Thinking that streamed empty, once or more (each its own block, by its own id), which the record keeps or not.
          if (random() < 0.1) {
            for (let copy = 0, copies = 1 + below(3); copy < copies; copy++) streamed({ type: "thinking", id: `z${block}`, text: "" })
            if (random() < 0.5) recorded({ type: "thinking", id: `@z${kept.length}`, text: "" })
          }
          streamed({ type: "text", id: `s${block}`, text: words })
          if (random() < 0.92) recorded({ type: "text", id: `@t${kept.length}`, text: random() < 0.06 ? `${words} more` : words })
        } else if (kind < 0.45) {
          const id = `c${turn}.${item}`
          streamed({ type: "tool", id, name: "exec_command", status: "completed", input: "ls", output: "ok" })
          recorded({ type: "tool", id, name: "exec_command", status: "completed", input: "ls", output: "ok" })
        } else if (kind < 0.55) {
          // What the harness declares only its stream holds.
          const only = [...declared.only.map((label) => ({ label })), { label: "MCP server failed", detail: "docs", setup: true as const },
            ...declared.retries ? [{ label: "Retrying", retries: { count: 1, outcome: "recovered" as const } }] : []]
          const said = only[below(only.length)]!
          streamed({ type: "event", ...said })
          // The record's own marker, worded as the setup notice only the stream ever says.
          if ("setup" in said && random() < 0.4) recorded({ type: "event", id: `@n${kept.length}`, label: said.label, detail: said.detail })
        } else if (kind < 0.62) {
          // A steer, which both sides hold where it was sent.
          streamed({ type: "user", requestId: `v${turn}.${item}`, text: `Also ${below(2)}`, steeringFor: `q${turn}` })
          recorded({ type: "user", id: `@v${kept.length}`, text: `Also ${below(2)}`, steeringFor: `@u${turn}` })
        } else if (kind < 0.78) {
          const label = random() < 0.5 ? "Note" : "MCP server failed"
          for (let copy = 0, copies = 1 + below(3); copy < copies; copy++) streamed({ type: "event", label, detail: "same" })
          for (let copy = 0, copies = below(3); copy < copies; copy++) recorded({ type: "event", id: `@e${kept.length}`, label, detail: "same" })
        } else if (kind < 0.92) recorded({ type: "thinking", id: `@k${kept.length}`, text: `Thought ${below(2)}` })
        else if (declared.stop) recorded({ type: "event", id: `@s${kept.length}`, label: "Interrupted" })
      }
      // Cut off under a call that never returned: the record keeps neither it nor, where declared, the words and thinking
      // before it. Or the host lost the call's result while the harness ran it to its end: the record keeps the call,
      // and what the harness went on to say, which the stream never heard.
      if (cut) {
        if (declared.cut.includes("thinking")) streamed({ type: "thinking", text: "Weighing" })
        if (declared.cut.includes("text")) streamed({ type: "text", id: `s${block}`, text: "Looking" })
        streamed({ type: "tool", id: `cut${turn}`, name: "exec_command", status: "failed", input: "sleep", unfinished: true })
        if (random() < 0.4) {
          recorded({ type: "tool", id: `cut${turn}`, name: "exec_command", status: "completed", input: "sleep", output: "ok" })
          if (random() < 0.5) recorded({ type: "text", id: `@t${kept.length}`, text: "It finished." })
        }
        if (declared.stop && random() < 0.5) recorded({ type: "event", id: `@s${kept.length}`, label: "Interrupted" })
      }
    }
    const merged = (start: number) => mergedBase({ ...page, ref: { ...page.ref, harness: name }, entries: kept.slice(start), start, total: kept.length, hasEarlier: start > 0 },
      stream, stream.length, 0, { cutOff })
    const whole = merged(0)
    assert.ok(whole.merge && !whole.merge.unaligned, `${name} trial ${trial}: the whole record aligns`)
    const stamps = new Map(whole.base.entries.flatMap((entry) => entry.block === undefined ? [] : [[entry.block, identity(entry)] as const]))
    assert.equal(stamps.size, whole.base.entries.filter((entry) => entry.block !== undefined).length, `${name} trial ${trial}: the whole names no block twice`)
    checked(`${name} trial ${trial}, the whole`, whole.base.entries, stream, name, stamps)
    const read = [whole.base.entries]
    for (let start = 1; start < kept.length; start++) {
      read.push(merged(start).base.entries)
      pages++
    }
    // Each page alone, and each read after the ones it began after: a later page, then one before it, then another. A
    // page read in adds its entries before the first of the page after it, which keeps its own.
    const upTo = (entries: readonly Entry[], start: number) => entries.slice(0, entries.findIndex((entry) => entry.id === kept[start]!.id))
    const from = (entries: readonly Entry[], start: number) => entries.slice(entries.findIndex((entry) => entry.id === kept[start]!.id))
    for (let start = 1; start < kept.length; start++) {
      const what = `${name} trial ${trial}, the page from ${start}`
      assert.deepEqual(read[start]!.filter((entry) => entry.record).map((entry) => entry.id), kept.slice(start).map((entry) => entry.id), `${what}: every entry of the page, in order`)
      checked(what, read[start]!, stream, name, stamps)
      // Each prompt here is said alike on both sides, so a page's prompts pair back to one its stream's never does (a
      // turn cut off under Devin), and from the first after it the page reads as the whole does.
      const prompts = kept.flatMap((entry, index) => index >= start && ((entry.type === "user" && !entry.steeringFor) || entry.type === "provider-turn") ? [index] : [])
      const unpaired = prompts.findLastIndex((index) => declared.cut.includes("user") && cutOff.has(`q${kept[index]!.id!.slice(2)}`))
      const prompt = prompts[unpaired + 1] ?? -1
      if (prompt >= 0) assert.deepEqual(from(read[start]!, prompt).map((entry) => [entry.id, entry.block]), from(whole.base.entries, prompt).map((entry) => [entry.id, entry.block]),
        `${what}: from its first prompt on, named as the whole is`)
      const earlier = below(start)
      const then = [...upTo(read[earlier]!, start), ...read[start]!]
      checked(`${what} then from ${earlier}`, then, stream, name, stamps)
      if (!earlier) assert.equal(callsOf(then), callsOf(whole.base.entries), `${what} then from 0: every call the whole holds, once, in its order`)
      if (!earlier) continue
      const earliest = below(earlier)
      const all = [...upTo(read[earliest]!, earlier), ...from(then, earlier)]
      checked(`${what}, ${earlier} and ${earliest}`, all, stream, name, stamps)
      if (!earliest) assert.equal(callsOf(all), callsOf(whole.base.entries), `${what}, ${earlier} and 0: every call the whole holds, once, in its order`)
    }
  }
  assert.ok(pages > 2000, "the pages read")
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
