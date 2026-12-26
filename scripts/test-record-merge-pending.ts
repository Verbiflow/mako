/**
 * A turn's record merge never keeps a base over a live block still waiting for its batch. An update the harness sends
 * while the record is read waits in the conversation's queue for its frame, not in its blocks, so a merge that checks
 * only the snapshot can't see it. Past what the record covers, a block from a turn means the record may already hold
 * it: the merge would keep a base with it, and the queued block would then land after that base, twice in the
 * conversation. Sent before the read, the same update makes the merge wait, and the conversation holds it once. An
 * update to a block the merge covers changes nothing it keeps, so that merge lands, as it does when the update is sent
 * before the read: a call streaming its output while a window reads doesn't hold the history where it was.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { capturedThread } from "@mako/host/conversations/live-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 400 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}

/** What the harness sends after the turn, as its record gains it, and the entries of it a reader looks for. */
interface Late {
  updates: LiveUpdate[]
  recorded(entries: Entry[]): Entry[]
  is(entry: Entry): boolean
  /** A notice the session gave as it opened stands past what the merge covers, as a merge allows. */
  opening?: true
  /** A batch the harness sent, and its record gained, before `updates`: flushed before the read. */
  first?: Pick<Late, "updates" | "recorded">
  /** What the record holds of the turn's answer, when it words it otherwise than the stream did. */
  answer?: string
  /** The stream says the turn's answer in two pieces, which the record holds as one. */
  split?: true
  /** Said by Mako during the read after `updates` (a note no record holds), and flushed before that read ends. */
  next?: LiveUpdate[]
  /** What the record becomes as `next` is said, so the read it's said during finds the record changed. */
  nextRecorded?(entries: Entry[]): Entry[]
  /** Said once a window has read again, with the session quiet: a block past the count no record holds. */
  afterwards?: LiveUpdate[]
  /** The harness the conversation runs, whose declared stream differences the merge applies: a fixture one by default. */
  harness?: string
  /** The turn's call never returned its result, as in a turn that was stopped: the merge reads the turn as cut off. */
  unfinished?: true
  /** The session runs again after `updates`, before the window's read. */
  running?: true
}

/** A call the turn didn't make: a block past what the merge covers. */
const lateCall: Late = {
  updates: [{ kind: "tool", id: "call-late", title: "Note", name: "Note", status: "completed", output: "noted" }],
  recorded: (entries) => [...entries, { type: "tool", id: "call-late", name: "Note", status: "completed", input: "" }],
  is: (entry) => entry.type === "tool" && entry.id === "call-late",
}
/** A message the turn didn't say: a block past what the merge covers. */
const lateWords: Late = {
  updates: [{ kind: "text", id: "late", text: "One more thing." }],
  recorded: (entries) => [...entries, { type: "text", id: "late", text: "One more thing." }],
  is: (entry) => entry.type === "text" && entry.text === "One more thing.",
}
/** More output of the turn's call, still running: a block the merge covers. */
const moreOutput: Late = {
  updates: [{ kind: "tool-update", id: "watch", output: "first line\nsecond line" }],
  recorded: (entries) => entries.map((entry) => entry.type === "tool" && entry.id === "watch" ? { ...entry, output: "first line\nsecond line" } : entry),
  is: (entry) => entry.type === "tool" && entry.id === "watch",
}
/** More output of the turn's call and a message it didn't say, in one batch: the message is past what the merge covers. */
const outputAndWords: Late = {
  updates: [{ kind: "tool-update", id: "watch", output: "first line\nsecond line" }, ...lateWords.updates],
  recorded: (entries) => lateWords.recorded(moreOutput.recorded(entries)),
  is: lateWords.is,
}
/** The turn's answer said again in other words: a block the merge covers, replaced in place. */
const answerAgain: Late = {
  updates: [{ kind: "text", id: "a0", text: "Answer 0, put better", replace: true }],
  recorded: (entries) => entries.map((entry) => entry.type === "text" && entry.id === "a0" ? { ...entry, text: "Answer 0, put better" } : entry),
  is: (entry) => entry.type === "text" && entry.text === "Answer 0, put better",
}

/**
 * The turn's answer withdrawn and another said in one batch, past an opening notice: the count of blocks stays, and
 * the new one lands past what the merge covers.
 */
const saidInstead: Late = {
  updates: [{ kind: "retract", ids: ["a0"] }, { kind: "text", id: "late", text: "One more thing." }],
  recorded: (entries) => [...entries, { type: "text", id: "late", text: "One more thing." }],
  is: (entry) => entry.type === "text" && entry.text === "One more thing.",
  opening: true,
}

/** The turn's answer withdrawn, as its record drops it: blocks only go, so nothing can land after the base twice. */
const withdrawn: Late = {
  updates: [{ kind: "retract", ids: ["a0"] }],
  recorded: (entries) => entries.filter((entry) => !(entry.type === "text" && entry.id === "a0")),
  is: (entry) => entry.type === "text" && entry.text === "Answer 0",
}

type Moment = "before" | "during" | "after"

/**
 * A message past what the merge covers, then withdrawn in a later batch as its record drops it: nothing the merge covers
 * went, so what it covers stays, and the turn's answer stays under it.
 */
const saidThenWithdrawn: Late = {
  first: lateWords,
  updates: [{ kind: "retract", ids: ["late"] }],
  recorded: (entries) => entries.filter((entry) => !(entry.type === "text" && entry.id === "late")),
  is: (entry) => entry.type === "text" && entry.text === "Answer 0",
}

/**
 * The turn's answer withdrawn and another said in its place in one batch, as its record already holds the new one: the
 * batch takes what the merge covers down with the answer, under a base that still holds it.
 */
const answerReplaced: Late = {
  updates: [{ kind: "retract", ids: ["a0"] }, { kind: "text", id: "a1", text: "Answer 1 instead" }],
  recorded: (entries) => entries.map((entry) => entry.type === "text" && entry.id === "a0" ? { type: "text", id: "a1", text: "Answer 1 instead" } : entry),
  is: (entry) => entry.type === "text" && entry.text === "Answer 0",
}
const isReplacement = (entry: Entry) => entry.type === "text" && entry.text === "Answer 1 instead"
/** Said once the stale base is merged, to count the reads of the refresh after it. */
const laterNote: LiveUpdate = { kind: "event", label: "Usage resets at 6 pm" }
const isLaterNote = (entry: Entry) => entry.type === "event" && entry.label === "Usage resets at 6 pm"
/** The person's message to a Fin, which Mako writes into its Apex's conversation and no record holds. */
const direct: LiveUpdate = {
  kind: "event", label: "To a Fin", body: "Go on", direct: { to: "fin:worker", fin: "00000000-0000-4000-8000-0000000000f1", request: "request-1", received: "message-1", delivery: "turn", at: 0 },
}
const isDirect = (entry: Entry) => entry.type === "event" && entry.label === "To a Fin"

/** A note Mako gives in a quiet session, which no record holds, such as when a limit resets. */
const resetNote: LiveUpdate = { kind: "event", label: "Usage resets at 5 pm" }
const isResetNote = (entry: Entry) => entry.type === "event" && entry.label === "Usage resets at 5 pm"
/** A late call the record holds, then a note it never will, in one batch. */
const callThenNote: Late = { ...lateCall, updates: [...lateCall.updates, resetNote] }
/** A late call the record holds, then a note said while a window reads the record afterwards. */
const callThenNoteDuringRead: Late = { ...lateCall, next: [resetNote] }
/** A late message the record holds, after an answer the stream said in two pieces, which the record holds as one. */
const wordsAfterPieces: Late = { ...lateWords, split: true }
/** A late call the record holds, after a turn whose answer the record words otherwise. */
const callAfterReworded: Late = { ...lateCall, answer: "Answer 0, as recorded" }
/** Only a notice the session gave as it opened, past what the merge covers: no block a record could hold. */
const openingOnly: Late = { updates: [], recorded: (entries) => entries, is: (entry) => notice(entry), opening: true }

const notice = (entry: Entry) => entry.type === "event" && entry.label === "A server failed to start"
/**
 * The turn's answer withdrawn past an opening notice, as its record drops it: the notice moves into the answer's place,
 * and what the merge covers goes down with the answer, so the notice stays past it.
 */
const withdrawnPastNotice: Late = { ...withdrawn, is: notice, opening: true }

/** How many times the conversation and its base hold a late update, whether the merge landed, and what it covers. */
interface Held { shown: number; base: number; landed: boolean; covered: number; blocks: number; told: number }

/**
 * One turn, merged; then the harness sends `late` and its record gains it: `before` a window's read of the record,
 * `during` it, or `after` it, its record gaining it before a read and the harness saying it once that read is done, as
 * a harness that writes a block before it says it does. Says, once every batch has gone out, how many times the
 * conversation and its base hold it, and whether the merge landed: the base is the record as it read it; and the same
 * once a window has read again (`settled`).
 */
async function sent(late: Late, when: Moment, then?: "next turn"):
  Promise<Held & { settled: Held & { reads: number }; next?: number; afterwards?: Held & { reads: number }; atRead?: { covered: number; blocks: number } }> {
  const root = mkdtempSync(join(tmpdir(), "mako-record-merge-pending-"))
  try {
    const id = randomUUID()
    const nativePath = join(root, "native-session")
    const harness = late.harness ?? "test-provider"
    let entries: Entry[] = []
    let version = 0
    let reads = 0
    let told = 0
    // A record left as it was keeps its revision, so a refresh finds nothing new to merge.
    const record = (next: Entry[]) => {
      if (next === entries) return
      entries = next
      version++
    }
    let emit: ((event: LiveDriverEvent) => void) | undefined
    const session = (bindingId: string, status: LiveSessionState["status"] = "ready", nativeRunId?: string): LiveSessionState => ({
      id: bindingId, nativeId: "native-session", nativePath, harness, cwd: root,
      status, connection: "connected", modes: [], currentMode: null, configOptions: [], nativeRunId,
    })
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      resume: fixtureResume(),
      approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
      launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
      turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
      provider: harness, available: () => true,
      start: async (_cwd, options) => {
        emit = options.emit
        return session(options.conversationId)
      },
      prompt: async (bindingId, text, _attachments, _settings, dispatch) => {
        dispatch.report({ kind: "submitted", source: "transport-call" })
        binding = bindingId
        if (text === "Question 1") {
          // The next turn runs on: what it says stands past the base until its end merges it.
          emit?.({ type: "live-session", session: session(bindingId, "running", "run-1") })
          emit?.({ type: "live-update", id: bindingId, update: { kind: "text", id: "a1", text: "Answer 1" } })
          return
        }
        emit?.({ type: "live-session", session: session(bindingId, "running", "run-0") })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "tool", id: "watch", title: "Watch", name: "Watch", status: "in_progress", output: "first line", ...late.unfinished && { unfinished: true } } })
        if (late.split) {
          emit?.({ type: "live-update", id: bindingId, update: { kind: "text", id: "a0", text: "Answer" } })
          emit?.({ type: "live-update", id: bindingId, update: { kind: "text", id: "a0b", text: " 0" } })
        } else emit?.({ type: "live-update", id: bindingId, update: { kind: "text", id: "a0", text: "Answer 0" } })
        record([...entries, { type: "user", id: "u0", text }, { type: "tool", id: "watch", name: "Watch", status: "in_progress", input: "", output: "first line" },
          { type: "text", id: "a0", text: late.answer ?? "Answer 0" }])
        emit?.({ type: "live-session", session: session(bindingId) })
      },
      permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
    }
    let binding: string | undefined
    let underRead: (() => void | Promise<void>) | undefined
    const host = new LiveConversations({
      appPath: root, root: join(root, "journals"), driver: () => driver,
      // What the windows were told the base covers.
      emit: (event) => { if (event.type === "live-batch" && event.batch.baseCoveredBlocks !== undefined) told = event.batch.baseCoveredBlocks },
      checkpoint: async () => "checkpoint-0",
      history: async (path, before): Promise<ThreadPage> => {
        // The late update comes as the merge reads the record: the harness wrote it, then said it.
        reads++
        const sending = underRead
        underRead = undefined
        await sending?.()
        const end = before ?? entries.length
        return {
          ref: { harness, nativeId: "native-session", path, bytes: version },
          entries: entries.slice(0, end), start: 0, total: entries.length, hasEarlier: false, checkpoint: version, translator: "t-1",
        }
      },
    })
    try {
      await host.start(harness, root, { conversationId: id })
      host.submit(id, "00000000-0000-4000-8000-000000000000", "Question 0")
      await waitFor(() => host.snapshot(id)?.requests[0]?.status === "completed", "the turn did not complete")
      await host.windowSnapshot(id)
      assert.equal(host.snapshot(id)!.baseCoveredBlocks, host.snapshot(id)!.blocks.length, "the turn's merge covers its blocks")
      if (late.opening) {
        const covered = host.snapshot(id)!.blocks.length
        emit?.({ type: "live-update", id: binding!, update: { kind: "event", label: "A server failed to start", setup: true } })
        await waitFor(() => host.snapshot(id)!.blocks.length === covered + 1, "the opening notice was not flushed")
      }
      if (late.first) {
        const said = host.snapshot(id)!
        record(late.first.recorded(entries))
        emit?.({ type: "live-updates", id: binding!, updates: late.first.updates })
        await waitFor(() => host.snapshot(id)!.revision > said.revision, "the first batch was not flushed")
      }
      const flushed = host.snapshot(id)!
      const send = () => {
        record(late.recorded(entries))
        emit?.({ type: "live-updates", id: binding!, updates: late.updates })
      }
      if (when === "during") underRead = send
      else if (when === "before") {
        send()
        if (late.updates.length) await waitFor(() => host.snapshot(id)!.revision > flushed.revision, "the late update was not flushed")
      } else {
        underRead = () => record(late.recorded(entries))
        await host.windowSnapshot(id)
        const read = host.snapshot(id)!
        emit?.({ type: "live-updates", id: binding!, updates: late.updates })
        await waitFor(() => host.snapshot(id)!.revision > read.revision, "the late update was not flushed")
      }
      if (late.running) {
        const quiet = host.snapshot(id)!
        emit?.({ type: "live-session", session: session(binding!, "running", "run-late") })
        await waitFor(() => host.snapshot(id)!.revision > quiet.revision, "the session did not run again")
      }
      const said = late.next
      // What the base covered, and how many blocks stood, as the read `next` is said during began.
      let atRead: { covered: number; blocks: number } | undefined
      if (said) underRead = async () => {
        const reading = host.snapshot(id)!
        atRead = { covered: reading.baseCoveredBlocks ?? 0, blocks: reading.blocks.length }
        if (late.nextRecorded) record(late.nextRecorded(entries))
        emit?.({ type: "live-updates", id: binding!, updates: said })
        await waitFor(() => host.snapshot(id)!.revision > reading.revision, "the note was not flushed during the read")
      }
      await host.windowSnapshot(id)
      // Every batch out: the frame, and the long answer's pace, are well past.
      await delay(300)
      const held = (): Held => {
        // Read before the snapshot, which flushes what waits.
        const known = told
        const snapshot = host.snapshot(id)!
        return {
          shown: capturedThread(snapshot, 0, true).entries.filter(late.is).length,
          base: snapshot.base?.entries.filter(late.is).length ?? 0,
          landed: snapshot.base?.ref.bytes === version,
          covered: snapshot.baseCoveredBlocks ?? 0, blocks: snapshot.blocks.length, told: known,
        }
      }
      const read = held()
      const readBefore = reads
      await host.windowSnapshot(id)
      await delay(300)
      const measured = { ...read, settled: { ...held(), reads: reads - readBefore }, ...atRead && { atRead } }
      if (late.afterwards) {
        const settled = host.snapshot(id)!
        emit?.({ type: "live-updates", id: binding!, updates: late.afterwards })
        await waitFor(() => host.snapshot(id)!.revision > settled.revision, "the block said afterwards was not flushed")
        const readThen = reads
        await host.windowSnapshot(id)
        await delay(300)
        return { ...measured, afterwards: { ...held(), reads: reads - readThen } }
      }
      if (!then) return measured
      host.submit(id, "00000000-0000-4000-8000-000000000001", "Question 1")
      await waitFor(() => host.snapshot(id)!.blocks.some((block) => block.type === "text" && block.text === "Answer 1"), "the next turn's answer was not flushed")
      const next = capturedThread(host.snapshot(id)!, 0, true).entries
        .filter((entry) => (entry.type === "user" && entry.text === "Question 1") || (entry.type === "text" && entry.text === "Answer 1")).length
      return { ...measured, next }
    } finally {
      await host.close(id)
      await host.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const [label, late] of [["call", lateCall], ["message", lateWords], ["message said in place of the answer", saidInstead],
  ["message sent with more output of a covered call", outputAndWords]] as const) {
  const before = await sent(late, "before")
  assert.equal(before.shown, 1, `a late ${label} sent before the read is in the conversation once (${JSON.stringify(before)})`)
  const during = await sent(late, "during")
  assert.equal(during.shown, 1, `a late ${label} sent while the record is read is in the conversation once, as one sent before it (${JSON.stringify(during)})`)
  assert.deepEqual(during, before, `a late ${label} sent while the record is read leaves the conversation as one sent before it`)
}
// Said after a read its record already held it for: a window's next read leaves it once, as one said before the read.
for (const [label, late] of [["call", lateCall], ["message", lateWords]] as const) {
  const after = await sent(late, "after")
  assert.equal(after.shown, 1, `a late ${label} said after a read that its record held it for is in the conversation once (${JSON.stringify(after)})`)
  assert.equal(after.settled.shown, (await sent(late, "before")).settled.shown, `a late ${label} said after a read that its record held it for is shown as one said before it`)
  // Said before its record holds it, it stands after the base until the record does: the record covers it only then.
  const unrecorded = await sent({ ...late, recorded: (entries) => entries }, "before")
  assert.ok(unrecorded.settled.shown === 1 && unrecorded.settled.covered === 3 && unrecorded.settled.reads === 0,
    `a late ${label} its record doesn't hold yet stays in the conversation, past what the record covers, and no refresh reads the record for it (${JSON.stringify(unrecorded)})`)
}
// An answer withdrawn under what the merge covers leaves a base that holds it: the next read merges the record again.
for (const when of ["before", "during"] as const) {
  const withdrawnAnswer = await sent(answerReplaced, when)
  assert.equal(withdrawnAnswer.settled.shown, 0,
    `an answer withdrawn ${when === "during" ? "while" : "before"} the record is read, with another said in its place that the record holds, is gone from the conversation (${JSON.stringify(withdrawnAnswer)})`)
  const replacement = await sent({ ...answerReplaced, is: isReplacement }, when)
  assert.ok(replacement.settled.shown === 1 && replacement.settled.covered === replacement.settled.blocks,
    `and the answer said in its place is in the conversation once, covered (${JSON.stringify(replacement)})`)
  // Until the record holds the answer said in its place, nothing merges, and each refresh reads the record again: here
  // it was written again, still with the answer withdrawn.
  const lagging = await sent({ ...answerReplaced, recorded: (entries) => [...entries], is: isReplacement }, when)
  assert.ok(!lagging.settled.landed && lagging.settled.shown === 1 && lagging.settled.covered === lagging.settled.blocks - 1 && lagging.settled.reads === 1,
    `an answer said in place of one withdrawn, before its record holds it, stays past the count, and a refresh reads the record for it (${JSON.stringify(lagging)})`)
  // The merge that covers it ends the reading: a block said past the count afterwards is read for no more.
  const merged = await sent({ ...answerReplaced, is: isReplacement, afterwards: lateWords.updates }, when)
  assert.ok(merged.afterwards?.shown === 1 && merged.afterwards.reads === 0,
    `once the merge covers the answer said in place of one withdrawn, a block said after it reads no record (${JSON.stringify(merged)})`)
  // It covers the answer by the binding too, so a block the record held, said after it, is covered as any is.
  const heldAfter = await sent({ ...answerReplaced, recorded: (entries) => lateCall.recorded(answerReplaced.recorded(entries)),
    is: lateCall.is, afterwards: lateCall.updates }, when)
  assert.ok(heldAfter.settled.landed && heldAfter.afterwards?.shown === 1 && heldAfter.afterwards.covered === heldAfter.afterwards.blocks,
    `and a block its record held, said after the answer said in place of one withdrawn, is in the conversation once, covered (${JSON.stringify(heldAfter)})`)
  // An opening notice said after the answer stays past the count, which covers the answer up to it.
  const noticeAfter = await sent({ ...answerReplaced, updates: [...answerReplaced.updates, { kind: "event", label: "A server failed to start", setup: true }], is: notice }, when)
  assert.ok(noticeAfter.settled.landed && noticeAfter.settled.shown === 1 && noticeAfter.settled.covered === noticeAfter.settled.blocks - 1,
    `an opening notice said after the answer in place of one withdrawn stays in the conversation, past the count (${JSON.stringify(noticeAfter)})`)
  // One before it keeps the count short of the answer for good, so no refresh reads the record for it.
  const noticeBefore = await sent({ ...answerReplaced, opening: true, is: isReplacement }, when)
  assert.ok(noticeBefore.settled.shown === 1 && noticeBefore.settled.reads === 0,
    `an answer said in place of one withdrawn, past an opening notice, stays in the conversation, and no refresh reads the record for it (${JSON.stringify(noticeBefore)})`)
  // A block no record holds, after the answer, stays past the count, which covers the answer up to it: the answer
  // withdrawn goes, and once the merge lands no refresh reads the record for it.
  const unheld: [label: string, after: LiveUpdate, harness?: string][] = [["a note Mako gave", resetNote], ["a person's message to a Fin", direct],
    ["a late call after a stopped turn, under claude", lateCall.updates[0]!, "claude"], ["a late call after a stopped turn, under codex", lateCall.updates[0]!, "codex"]]
  for (const [label, after, harness] of unheld) {
    const late: Late = { ...answerReplaced, updates: [...answerReplaced.updates, after], afterwards: [laterNote], ...harness && { harness, unfinished: true } }
    const withdrawnAnswer = await sent(late, when)
    assert.ok(withdrawnAnswer.afterwards?.shown === 0 && withdrawnAnswer.afterwards.reads === 0,
      `an answer withdrawn ${when === "during" ? "while" : "before"} the record is read, with another said in its place and ${label} after it, is gone, and then no refresh reads the record (${JSON.stringify(withdrawnAnswer)})`)
    const replacement = await sent({ ...late, is: isReplacement }, when)
    assert.ok(replacement.afterwards?.shown === 1 && replacement.afterwards.covered === replacement.afterwards.blocks - 2,
      `and the answer said in its place is in the conversation once, covered up to ${label} (${JSON.stringify(replacement)})`)
    const kept = await sent({ ...late, is: after === direct ? isDirect : after === resetNote ? isResetNote : lateCall.is }, when)
    assert.equal(kept.afterwards?.shown, 1, `and ${label} stays in the conversation, once (${JSON.stringify(kept)})`)
  }
  // A call the record holds, after a block no record holds: a merge of the whole record would hold the call while it
  // stands past the count too, after that block, so it would show twice. Said in the same batch (P1c), or once the
  // record held it (P6c), it is shown once.
  const unheldBefore: [label: string, after: LiveUpdate][] = [["a note Mako gave", resetNote], ["a person's message to a Fin", direct]]
  for (const [label, after] of unheldBefore) {
    const recorded = (entries: Entry[]) => lateCall.recorded(answerReplaced.recorded(entries))
    const batch = await sent({ ...answerReplaced, updates: [...answerReplaced.updates, after, ...lateCall.updates], recorded, is: lateCall.is, afterwards: [laterNote] }, when)
    assert.ok(batch.settled.shown === 1 && batch.afterwards?.shown === 1,
      `a call its record holds, said after ${label} past the answer said in place of one withdrawn, is in the conversation once (${JSON.stringify(batch)})`)
    const later = await sent({ ...answerReplaced, updates: [...answerReplaced.updates, after], recorded, is: lateCall.is, afterwards: lateCall.updates }, when)
    assert.equal(later.afterwards?.shown, 1,
      `a call its record held before it was said, said after ${label} past the answer said in place of one withdrawn, is in the conversation once (${JSON.stringify(later)})`)
  }
  // A block no record holds, before the answer, keeps the count short of it for good: no refresh reads the record.
  const directBefore = await sent({ ...answerReplaced, updates: [answerReplaced.updates[0]!, direct, answerReplaced.updates[1]!], is: isReplacement }, when)
  assert.ok(directBefore.settled.shown === 1 && directBefore.settled.reads === 0,
    `an answer said in place of one withdrawn, past a person's message to a Fin, stays, and no refresh reads the record for it (${JSON.stringify(directBefore)})`)
}
// A note said while the stale base's record is read: the merge is fenced off, and the next refresh covers the answer.
{
  const noteDuring = await sent({ ...answerReplaced, next: [resetNote], afterwards: [laterNote] }, "before")
  assert.ok(noteDuring.afterwards?.shown === 0 && noteDuring.afterwards.reads === 0,
    `an answer withdrawn, with another said in its place and a note said during the next read, is gone, and then no refresh reads the record (${JSON.stringify(noteDuring)})`)
  const note = await sent({ ...answerReplaced, next: [resetNote], is: isResetNote }, "before")
  assert.equal(note.settled.shown, 1, `and the note said during the read stays in the conversation, once (${JSON.stringify(note)})`)
  // The answer said in place of that one withdrawn, and again during the read: the record holds the first, so the
  // second stands past the count, shown.
  const again = await sent({ ...answerReplaced, next: [{ kind: "retract", ids: ["a1"] }, { kind: "text", id: "a2", text: "Answer 2" }],
    is: (entry) => entry.type === "text" && entry.text === "Answer 2" }, "before")
  assert.ok(again.settled.shown === 1 && again.settled.covered < again.settled.blocks,
    `an answer said again during the read of the stale base's record, which holds the one before, stays past the count, shown once (${JSON.stringify(again)})`)
}
// A withdrawal past the count leaves the base as it was: a block said later past the count reads no record. The
// record stays as it was throughout, so no merge lands meanwhile.
{
  const past = await sent({ first: { updates: lateWords.updates, recorded: (entries) => entries }, updates: saidThenWithdrawn.updates,
    recorded: (entries) => entries, is: isLaterNote, afterwards: [laterNote] }, "before")
  assert.ok(past.afterwards?.shown === 1 && past.afterwards.reads === 0,
    `a block said after a withdrawal past the count reads no record (${JSON.stringify(past)})`)
}
// A harness that declares what its record lacks of a stopped turn: the merge takes such a call from the stream with no
// mismatch, but the base doesn't hold it, so it isn't covered.
for (const harness of ["claude", "codex", "grok", "devin"]) {
  const stopped = await sent({ ...lateCall, recorded: (entries) => entries, harness, unfinished: true }, "before")
  assert.ok(stopped.settled.shown === 1 && stopped.settled.covered === 3,
    `a late call no record holds, after a stopped turn under ${harness}, stays in the conversation, past what the record covers (${JSON.stringify(stopped)})`)
}
// Covered past an entry only the record holds, as the record holds both; and the windows are told.
{
  const past = await sent({
    updates: [...lateCall.updates, { kind: "tool", id: "call-later", title: "Note", name: "Note", status: "completed", output: "noted again" }],
    recorded: (entries) => [...lateCall.recorded(entries), { type: "tool", id: "hidden", name: "Hidden", status: "completed", input: "" },
      { type: "tool", id: "call-later", name: "Note", status: "completed", input: "" }],
    is: (entry) => entry.type === "tool" && entry.id === "call-later",
  }, "after")
  assert.ok(past.settled.shown === 1 && past.settled.covered === 5 && past.told === 5,
    `a late call the record held after an entry only it holds is in the conversation once, covered, and the windows are told (${JSON.stringify(past)})`)
  // A session that runs again is left to its turn's end, which merges what it said.
  const running = await sent({ ...lateCall, running: true }, "after")
  assert.equal(running.settled.covered, 3, `a late call said before the session runs again isn't covered until the turn ends (${JSON.stringify(running)})`)
}
// What the record holds is covered up to the first block it doesn't: a note no record holds stays past the count.
for (const [label, late] of [["in the same batch", callThenNote], ["while a window reads the record", callThenNoteDuringRead]] as const) {
  const call = await sent(late, "after")
  assert.ok(call.settled.shown === 1, `a late call the record held, with a note ${label} after it, is in the conversation once (${JSON.stringify(call)})`)
  const note = await sent({ ...late, is: isResetNote }, "after")
  assert.ok(note.shown === 1 && note.settled.shown === 1, `and the note ${label} stays in the conversation, once (${JSON.stringify(note)})`)
}
{
  const pieces = await sent(wordsAfterPieces, "after")
  assert.equal(pieces.settled.shown, 1, `a late message the record held, after an answer said in pieces it holds as one, is in the conversation once (${JSON.stringify(pieces)})`)
  const reworded = await sent(callAfterReworded, "after")
  assert.equal(reworded.settled.shown, 1, `a late call the record held, after an answer it words otherwise, is in the conversation once (${JSON.stringify(reworded)})`)
  const opening = await sent(openingOnly, "before")
  assert.ok(opening.settled.shown === 1 && opening.settled.covered === 3,
    `an opening notice alone stays past what the merge covers, once (${JSON.stringify(opening)})`)
}
{
  const before = await sent(withdrawn, "before")
  const during = await sent(withdrawn, "during")
  assert.ok(during.landed && during.shown === 0, `an answer withdrawn while the record is read doesn't hold the merge back (${JSON.stringify(during)})`)
  assert.deepEqual(during, before, "and leaves the conversation as one withdrawn before the read")
  assert.ok(during.covered <= during.blocks, `what the merge covers goes down with the answer (${JSON.stringify(during)})`)
}
for (const [label, late] of [["withdrawn", withdrawnPastNotice], ["withdrawn as another is said", { ...saidInstead, is: notice }]] as const) {
  const before = await sent(late, "before")
  assert.equal(before.shown, 1, `an opening notice past an answer ${label} before the read stays in the conversation (${JSON.stringify(before)})`)
  const during = await sent(late, "during")
  assert.equal(during.shown, 1, `an opening notice past an answer ${label} while the record is read stays in the conversation (${JSON.stringify(during)})`)
  assert.deepEqual(during, before, `an opening notice past an answer ${label} while the record is read stays as one before it`)
}
for (const when of ["before", "during"] as const) {
  const past = await sent(saidThenWithdrawn, when)
  assert.ok(past.shown === 1 && past.covered === 3,
    `a message past what the merge covers, withdrawn in a later batch ${when === "during" ? "while" : "before"} the record is read, leaves the answer under it once (${JSON.stringify(past)})`)
}
for (const when of ["before", "during"] as const) {
  const next = await sent(withdrawn, when, "next turn")
  assert.equal(next.next, 2, `after an answer withdrawn ${when === "during" ? "while" : "before"} the record is read, the next turn's prompt and answer are in the conversation as it runs (${JSON.stringify(next)})`)
}
{
  const during = await sent(answerAgain, "during")
  assert.ok(during.landed && during.base === 1 && during.shown === 1,
    `the answer said again while the record is read, in place, doesn't hold the merge back (${JSON.stringify(during)})`)
}
// A late call the base already holds is covered as a window reads (3 to 4), and that read finds the record changed;
// during it a batch withdraws a block under the count and says a new one, so as many blocks stand. The withdrawal takes
// the counts down, which the fence holds, so the merge is thrown away and the new block stays in the conversation once.
{
  const said = (entry: Entry) => entry.type === "text" && entry.text === "One more thing."
  const without = (id: string) => (entries: Entry[]) => entries.filter((entry) => !("id" in entry && entry.id === id))
  const swaps: [string, Late][] = [
    ["the answer withdrawn, and a message the record lacks", { ...lateCall, is: said,
      next: [{ kind: "retract", ids: ["a0"] }, ...lateWords.updates], nextRecorded: without("a0") }],
    ["the answer withdrawn, and a message the record holds", { ...lateCall, is: said,
      next: [{ kind: "retract", ids: ["a0"] }, ...lateWords.updates], nextRecorded: (entries) => lateWords.recorded(without("a0")(entries)) }],
    ["the late call just covered withdrawn, and a message the record lacks", { ...lateCall, is: said,
      next: [{ kind: "retract", ids: ["call-late"] }, ...lateWords.updates], nextRecorded: without("call-late") }],
    ["nothing withdrawn, and a message the record lacks", { ...lateCall, is: said,
      next: [...lateWords.updates], nextRecorded: (entries) => [...entries, { type: "tool", id: "hidden", name: "Hidden", status: "completed", input: "" }] }],
  ]
  for (const [label, late] of swaps) {
    const swapped = await sent(late, "after")
    assert.equal(swapped.atRead?.covered, 4, `the late call is covered before the read: ${label} (${JSON.stringify(swapped)})`)
    assert.ok(swapped.shown === 1 && swapped.settled.shown === 1, `${label} during that read: the message is in the conversation once (${JSON.stringify(swapped)})`)
  }
}
const before = await sent(moreOutput, "before")
assert.ok(before.landed && before.base === 1, `more output of a covered call, sent before the read, is merged (${JSON.stringify(before)})`)
const during = await sent(moreOutput, "during")
assert.ok(during.landed && during.base === 1 && during.shown === 1,
  `more output of a covered call, sent while the record is read, doesn't hold the merge back (${JSON.stringify(during)})`)
console.log(`Record merge pending: a block waiting for its batch as the record is read is in the conversation once, and an update to a block the merge covers doesn't hold it back (during ${JSON.stringify(during)})`)
