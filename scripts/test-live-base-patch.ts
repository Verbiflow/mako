/**
 * A conversation's history page as what changed (`BasePatch`, `BASE_PATCH_LIVE_FORM`): a turn's end that adds to the
 * page sends the entries it added, far fewer characters than the page, which a reader that holds the page before reads
 * back to exactly the page after; a held page that isn't the one it was written against is refused, never misread; a
 * reader of an older form still hears the page whole. A paged window takes a page change into what it holds without
 * reading the conversation again, and shows what that read would have shown.
 */
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, ROSTER_LIVE_FORM, type WindowLiveForm } from "@mako/protocol/live-form"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { applyBasePatch, basePatchedLiveBatch, compactLiveBatch, expandLiveBatch, heardForm, rosteredLiveBatch, type CompactLiveBatch, type LiveBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { NativeAgentSchema, type NativeAgent, type NativeAgentRoster } from "@mako/host/contracts/native-agents"
import { encodeRuntimeEvent, payloadFor } from "@mako/host/contracts/runtime-value"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { auditId } from "./performance-audit-fixtures"

/** A turn as a harness's record reads back: the person's words, then a few steps of the answer. */
function turn(at: number): Entry[] {
  return [
    { type: "user", id: `user-${at}`, text: `Look at part ${at} of the plan and say what's left.` },
    { type: "thinking", id: `think-${at}`, text: `Part ${at}: ${"weighing what changed since the last turn. ".repeat(3)}` },
    { type: "text", id: `answer-${at}`, text: `Part ${at} is done but for its tests. ${"Each step is written out here. ".repeat(4)}` },
  ]
}

const ref = (bytes: number): ThreadPage["ref"] => ({ harness: "codex", nativeId: "native-1", path: "/records/rollout.jsonl", bytes, updatedAt: `2026-12-23T00:00:${String(bytes % 60).padStart(2, "0")}Z` })
/** The page a turn's end reads back: every entry a new object, as a read of the record makes them. */
const page = (turns: number, bytes: number): ThreadPage => {
  const entries = Array.from({ length: turns }, (_, at) => turn(at)).flat().map((entry) => structuredClone(entry))
  return { ref: ref(bytes), entries: entries.slice(-510), start: Math.max(0, entries.length - 510), total: entries.length, hasEarlier: entries.length > 510 }
}

// (a) The patch a turn's end writes, read back against the page held.
{
  const before = page(170, 1_000)
  const after = page(171, 1_200)
  const batch: LiveBatch = { id: "c", revision: 9, updates: [], base: after, baseCoveredBlocks: 4 }
  const compact = compactLiveBatch(batch, { blocks: [], requests: [] })
  const patched = basePatchedLiveBatch(compact, before)
  assert.ok(patched?.basePatch && !("base" in patched), "the page goes as what changed")
  assert.equal(heardForm(patched), BASE_PATCH_LIVE_FORM)
  const pageChars = JSON.stringify(after).length
  const patchChars = JSON.stringify(patched.basePatch).length
  assert.ok(patchChars * 20 < pageChars, `a turn's patch (${patchChars} characters) is far smaller than its page (${pageChars})`)
  assert.equal(patched.basePatch.entries.length, 3, "only the turn's entries go")
  assert.deepEqual(applyBasePatch(before, patched.basePatch), after, "read against the page held, it is the page after exactly")
  const expanded = expandLiveBatch(patched, { blocks: [], base: before })
  assert.equal(expanded.unread, false)
  assert.deepEqual(expanded.batch.base, after)

  // An entry rewritten at the end of the page (a call's result read back) goes from there on, and no further back.
  const rewritten = page(171, 1_300)
  rewritten.entries[rewritten.entries.length - 4] = { type: "text", id: "answer-169", text: "Rewritten when the record was read back." }
  const fromRewrite = basePatchedLiveBatch(compact, before) && basePatchedLiveBatch({ ...compact, base: rewritten }, before)
  assert.equal(fromRewrite?.basePatch?.entries.length, 4)
  assert.deepEqual(applyBasePatch(before, fromRewrite!.basePatch!), rewritten)

  // A held page that isn't the one it was written against is refused: an entry before `from` named otherwise, the page
  // at other places, another session's record. The reader then reads the conversation again.
  const otherEntry = { ...before, entries: before.entries.map((entry, at) => at === before.entries.length - 2 ? { ...entry, id: "someone-else" } : entry) }
  assert.equal(applyBasePatch(otherEntry, patched.basePatch), undefined, "an entry it keeps that isn't the one written against")
  const shifted = { ...before, start: before.start + 1 }
  assert.equal(applyBasePatch(shifted, patched.basePatch), undefined, "the same entries at other places")
  assert.equal(applyBasePatch({ ...before, ref: { ...before.ref, path: "/records/other.jsonl" } }, patched.basePatch), undefined, "another record")
  assert.equal(applyBasePatch(null, patched.basePatch), undefined, "no page held")
  const refused = expandLiveBatch(patched, { blocks: [], base: otherEntry })
  assert.equal(refused.unread, true, "a reader that can't read it reads the conversation again")
  assert.equal(refused.batch.base, undefined, "and takes no page from it")

  // A reader that holds only the page's newest entries (a window's page) reads it from where it holds them.
  const suffix = { ...before, entries: before.entries.slice(-60), start: before.start + before.entries.length - 60, hasEarlier: true }
  const fromSuffix = applyBasePatch(suffix, patched.basePatch)
  assert.deepEqual(fromSuffix, { ...after, entries: after.entries.slice(-63), start: suffix.start, hasEarlier: true })

  // A page that says less as what changed than whole (another history) goes whole.
  assert.equal(basePatchedLiveBatch(compact, { ...before, ref: { ...before.ref, nativeId: "native-2" } }), undefined)
  assert.equal(basePatchedLiveBatch(compactLiveBatch({ id: "c", revision: 9, updates: [] }, { blocks: [], requests: [] }), before), undefined, "a batch with no page has no patch")

  // Each reader hears the newest form it reads: a reader of rosters, from before page patches, the page whole.
  const agent = (nativeId: string, observedAt: number): NativeAgent => NativeAgentSchema.parse({ bindingId: "b", provider: "codex", nativeId, work: "agent",
    title: `the ${nativeId} agent, with a title long enough to be worth leaving out`, observedAt, state: { kind: "working" } })
  const roster = (observedAt: number): NativeAgentRoster => ({ agents: [agent("a", 1), agent("b", observedAt), agent("c", 1)], limited: false })
  const withRoster: LiveBatch = { ...batch, nativeAgents: roster(2) }
  const rostered = rosteredLiveBatch(compactLiveBatch(withRoster, { blocks: [], requests: [] }), roster(1))
  assert.ok(rostered?.rosterPatch)
  const patchedRostered = basePatchedLiveBatch(rostered, before)
  const event = encodeRuntimeEvent({ type: "live-batch", batch: withRoster, compact: compactLiveBatch(withRoster, { blocks: [], requests: [] }), rostered, ...(patchedRostered && { patched: patchedRostered }) })
  const heard = (reads: WindowLiveForm): CompactLiveBatch => {
    const line: { batch: CompactLiveBatch } = JSON.parse(payloadFor(event, reads) ?? "null")
    return line.batch
  }
  assert.deepEqual(heard(BASE_PATCH_LIVE_FORM).basePatch, patched.basePatch, "a reader of page patches hears what changed")
  assert.ok(heard(BASE_PATCH_LIVE_FORM).rosterPatch, "with its roster as what changed too")
  assert.deepEqual(heard(ROSTER_LIVE_FORM).base, after, "a reader of rosters hears the page whole")
  assert.equal(heard(ROSTER_LIVE_FORM).basePatch, undefined)
  assert.deepEqual(heard(COMPACT_LIVE_FORM).base, after)

}

// (b) A paged window takes a turn's end into what it holds, as the read it made before would show it, with no read.
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive, readingLive } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingLive, readingLive)
const { applyLiveBatch, hydrateLive } = await import("../src/state/live-recovery")
const { projectLive } = await import("../src/state/live-projection")
installMockBridge()

/** Two windows on one conversation, as one host holds it: one keeps up by its batches, the other by reading it again. */
async function windows(form: "whole" | "patched") {
  const id = auditId(form === "whole" ? 700 : 701)
  const session = { id, harness: "codex", nativeId: "native-1", cwd: "/fixture", title: "Fixture", status: "ready" as const, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] }
  const covered: Entry[] = turn(169).map((entry) => ({ ...entry, id: `live-${entry.id}` }))
  covered[0] = { type: "user", text: "Look at part 169 of the plan and say what's left.", requestId: auditId(169) }
  let source: LiveSnapshot = { session, revision: 1, epoch: "e1", createdAt: 1, base: page(170, 1_000), baseCoveredBlocks: covered.length, blocks: covered, requests: [], permissions: [] }
  const reader = new LiveHistoryReader()
  const reads: string[] = []
  const liveRead: MakoBridge["liveRead"] = async (_id, input) => {
    reads.push(input.kind === "snapshot" ? `snapshot:${input.why ?? ""}` : input.kind)
    return reader.read(id, input, async () => source)
  }
  mock.method(getMako(), "liveRead", liveRead)
  assert.equal(await hydrateLive(id), true)
  acpStore.set({ activeKey: id })
  const opened = acpStore.get().conversations[id]
  assert.ok(opened?.kind === "live" && opened.history && opened.base, "the window holds a page of the conversation")
  assert.ok(opened.base.start > source.base!.start, "a window's page is the newest of the host's")
  reads.length = 0

  /** The next batch, as the host's flush writes it, heard as `form` says. */
  const send = (next: LiveSnapshot, fields: Omit<LiveBatch, "id" | "revision" | "epoch">, patches = true) => {
    const previous = source
    source = next
    const batch: LiveBatch = { id, revision: next.revision, epoch: "e1", ...fields }
    const compact = compactLiveBatch(batch, { blocks: previous.blocks, requests: previous.requests })
    const patched = basePatchedLiveBatch(compact, previous.base)
    if (fields.base) assert.equal(Boolean(patched), patches, "a page change goes as what changed where it can")
    applyLiveBatch(JSON.parse(JSON.stringify(form === "patched" && patched ? patched : batch)))
  }
  // A turn: the person's words, an answer streamed, then its end, when the record's read back covers it.
  const request = auditId(170)
  const asked: Entry = { type: "user", text: "Look at part 170 of the plan and say what's left.", requestId: request }
  const answer: Entry = { type: "text", id: "live-answer-170", text: "Part 170 is done but for its tests." }
  const blocks = [...source.blocks, asked]
  send({ ...source, revision: 2, blocks, session: { ...session, status: "running" } }, { updates: [{ kind: "user", text: asked.text, requestId: request }], changedFrom: covered.length, blockCount: blocks.length, sessionChanges: { status: "running" } })
  const answered = [...blocks, answer]
  send({ ...source, revision: 3, blocks: answered }, { updates: [{ kind: "text", id: answer.id, text: answer.text }], changedFrom: blocks.length, blockCount: answered.length })
  const ended: LiveSnapshot = { ...source, revision: 4, base: page(171, 1_200), baseCoveredBlocks: answered.length, session: { ...session, status: "ready" } }
  send(ended, { updates: [], base: ended.base, baseCoveredBlocks: answered.length, sessionChanges: { status: "ready" } })
  await tick()
  assert.deepEqual(reads, [], `the ${form} page change is taken in without a read`)

  // What the read it used to make shows: the conversation's newest page, back to where the window held it. A read goes
  // back in whole pages, so it reaches a little further than the window held; of what the window holds, it's the same.
  const held = acpStore.get().conversations[id]
  assert.ok(held?.kind === "live" && held.history && held.base && held.revision === 4)
  assert.equal(held.history.token, opened.history.token, "the window keeps the view it held, for its earlier pages")
  assert.equal(held.base.start, opened.base.start, "and its page's start, where those are read back from")
  const read = await reader.read(id, { kind: "snapshot", epoch: "e1", from: { blocks: opened.history.blockStart, base: opened.base.start } }, async () => source)
  assert.equal(read.next, null)
  const whole: LiveSnapshot = JSON.parse(read.data)
  assert.ok(whole.base && whole.history && whole.base.start <= held.base.start)
  // Cut to where the window's page begins, the read begins inside the reply the window's first read said it does.
  assert.deepEqual(held.history.baseReplyOpened, opened.history.baseReplyOpened, "the window keeps where its page's first reply opened")
  const { baseReplyOpened: _wider, ...cut } = whole.history
  const reread = { ...whole, base: { ...whole.base, entries: whole.base.entries.slice(held.base.start - whole.base.start), start: held.base.start, hasEarlier: true },
    history: { ...cut, ...held.history.baseReplyOpened && { baseReplyOpened: held.history.baseReplyOpened } } }
  assert.deepEqual(held.base.entries, reread.base.entries, "the window's page is the read's")
  assert.equal(held.base.entries.length, opened.base.entries.length + 3, "with the turn's entries added")
  assert.equal(held.baseCoveredBlocks, reread.baseCoveredBlocks)
  const shown = (snapshot: Pick<LiveSnapshot, "blocks" | "base" | "baseCoveredBlocks" | "history" | "session" | "requests">) =>
    JSON.parse(JSON.stringify(projectLive(snapshot)).replaceAll(snapshot.history!.token, "token"))
  const expected = shown(reread)
  assert.ok(expected.exchanges.length > 20)
  assert.deepEqual(JSON.parse(JSON.stringify(held.projection).replaceAll(held.history.token, "token")), expected, "and it shows what the read shows")

  // A page of another history (a fork's, a session started again) isn't taken in: the window reads it again, as before.
  const other = { ...page(3, 50), ref: { ...ref(50), nativeId: "native-2" } }
  send({ ...source, revision: 5, base: other }, { updates: [], base: other }, false)
  await tick()
  assert.deepEqual(reads, ["snapshot:base-changed"], "another history's page is read again")
  mock.restoreAll()
  installMockBridge()
}
await windows("patched")
await windows("whole")

// (c) A window whose page begins inside a reply longer than a page names that reply by where it opened, on an earlier
// page (`baseReplyOpened`). A merge can name that reply otherwise later (a record entry that came after restamps its
// opener, `Entry.reply`): the window names it as the page the batch carries does, as a read of it would.
/**
 * A watcher whose page begins inside a long reply, as a later merge changes what opens it: `whole` and `patched` name it
 * by its opener's own place now; `unopened` puts a marker just before the window, so no reply opens before it any more.
 */
async function restamped(form: "whole" | "patched" | "unopened") {
  const id = auditId(form === "whole" ? 702 : form === "patched" ? 703 : 704)
  const session = { id, harness: "codex", nativeId: "native-1", cwd: "/fixture", title: "Fixture", status: "ready" as const, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] }
  const blocks: Entry[] = Array.from({ length: 10 }, (_, at): Entry => ({ type: "text", id: `live-${at}`, text: `Live ${at}.` }))
  blocks[0] = { type: "user", text: "Go through every file.", requestId: auditId(1) }
  /** The record of one long reply: its opener, named by live reply `reply` where the merge said one, then its calls. */
  const longReply = (bytes: number, reply?: number): ThreadPage => {
    const entries: Entry[] = [
      { type: "user", id: "user-0", text: "Go through every file.", block: 0 },
      { type: "text", id: "opener", text: "Starting.", model: "gpt-test", block: 3, ...reply !== undefined && { reply } },
      ...Array.from({ length: 1_200 }, (_, at): Entry => ({ type: "tool", id: `call-${at}`, name: "exec", status: "completed", input: `file ${at}`, output: "ok" })),
    ]
    return { ref: ref(bytes), entries, start: 0, total: entries.length, hasEarlier: false }
  }
  let source: LiveSnapshot = { session, revision: 1, epoch: "e1", createdAt: 1, base: longReply(2_000, 1), baseCoveredBlocks: blocks.length, blocks, requests: [], permissions: [] }
  const reader = new LiveHistoryReader()
  const reads: string[] = []
  mock.method(getMako(), "liveRead", (async (_id, input) => {
    reads.push(input.kind === "snapshot" ? `snapshot:${input.why ?? ""}` : input.kind)
    return reader.read(id, input, async () => source)
  }) satisfies MakoBridge["liveRead"])
  assert.equal(await hydrateLive(id), true)
  acpStore.set({ activeKey: id })
  const replies = () => {
    const held = acpStore.get().conversations[id]
    assert.ok(held?.kind === "live" && held.projection)
    return held.projection.messages.filter((message) => message.role === "assistant").map((message) => message.id)
  }
  const opened = acpStore.get().conversations[id]
  assert.ok(opened?.kind === "live" && opened.base && opened.base.start > 1, "the window's page begins inside the reply")
  assert.equal(opened.history?.baseReplyOpened?.reply, 1)
  assert.ok(replies().includes("acp-assistant-1"), "named by the live reply the merge said")
  reads.length = 0

  // The merge names the reply by its opener's own place now, or ends it just before the window.
  const previous = source
  const next = longReply(2_100)
  if (form === "unopened") next.entries[opened.base.start - 1] = { type: "event", id: "marker", label: "Context compacted" }
  source = { ...source, revision: 2, base: next }
  const batch: LiveBatch = { id, revision: 2, epoch: "e1", updates: [], base: source.base }
  const patched = basePatchedLiveBatch(compactLiveBatch(batch, { blocks: previous.blocks, requests: previous.requests }), previous.base)
  if (form !== "unopened") assert.ok(patched?.basePatch && patched.basePatch.from <= 1, "what changed begins at the opener")
  applyLiveBatch(JSON.parse(JSON.stringify(form === "patched" ? patched : batch)))
  await tick()
  await tick()
  // A patch from before the window's page can't be read against it: the window reads again. The page whole is taken in.
  assert.deepEqual(reads, form === "patched" ? ["snapshot:unread-form"] : [], `the ${form} page`)
  const shown = replies()
  assert.ok(!shown.includes("acp-assistant-1"), `the ${form} page names the reply as its merge does now: ${shown.slice(0, 3)}`)
  if (form !== "unopened") assert.ok(shown.includes("acp-assistant-3"), `the ${form} page names it by its opener: ${shown.slice(0, 3)}`)
  const read: LiveSnapshot = JSON.parse((await reader.read(id, { kind: "snapshot" }, async () => source)).data)
  const after = acpStore.get().conversations[id]
  assert.ok(after?.kind === "live")
  assert.deepEqual(after.history?.baseReplyOpened, read.history?.baseReplyOpened, "and holds the opener a read gives")
  if (form === "unopened") assert.equal(after.history?.baseReplyOpened, undefined, "none, once no reply opens before the window")
  mock.restoreAll()
  installMockBridge()
}
await restamped("whole")
await restamped("patched")
await restamped("unopened")

console.log("live base patch: a turn's end sends what it added to the page, read back exactly or refused; a paged window takes it in without a read")
