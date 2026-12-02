// A turn whose model stopped answering (`ProviderAcpSource.stallRecovery`): when the watch calls it stalled, how the
// turn is held open across the cancel and the resume, how the turn fails once the retries are spent, and how Mako's
// resume reads back, live, replayed and from agy's own store. The real agent's half is `npm run prove:antigravity-stall`.
import assert from "node:assert/strict"
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk"
import { BinaryWriter } from "@bufbuild/protobuf"
import { AGY_STEP, agyRetrySteps, agyStepEntries, type Entry } from "@mako/sessions"
import { MODEL_STALL_PROMPT, MODEL_STALLED, retriesEvent } from "@mako/sessions/events"
import { AcpStallWatch } from "@mako/host/harnesses/acp-stall"
import { AcpPromptTurn, type AcpTurnResult } from "@mako/host/harnesses/acp-prompt-turn"
import { turnVerdict } from "@mako/host/harnesses/acp-turn-verdict"
import { AcpDecoder } from "@mako/host/harnesses/acp-decoder"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { failureEvidenceOf, HostFailureError } from "@mako/host/contracts/provider-failure"

const MINUTE = 60_000
let now = 0
let running = true
let busy = false
const stalls: number[] = []
const watch = new AcpStallWatch(4 * MINUTE, { running: () => running, busy: () => busy, stalled: (silent) => stalls.push(silent), clock: () => now })
const at = (ms: number) => { now = ms; watch.check() }
at(3 * MINUTE)
assert.deepEqual(stalls, [], "three silent minutes are a model still writing")
at(4 * MINUTE)
assert.deepEqual(stalls, [4 * MINUTE], "four are a stall")
at(6 * MINUTE)
watch.progress()
at(9 * MINUTE)
assert.equal(stalls.length, 1, "silence counts again from the last thing that happened")
// A command, a subagent or a question for the person holds the turn: no stall however long it runs, and the silence
// after it counts from when it ended.
busy = true
at(30 * MINUTE)
busy = false
at(33 * MINUTE)
assert.equal(stalls.length, 1, "a 21-minute command is never a stall")
at(34 * MINUTE)
assert.deepEqual(stalls.slice(1), [4 * MINUTE], "the silence after the command is")
// A retry the agent waits out holds it until it's due.
watch.waitUntil(45 * MINUTE)
at(44 * MINUTE)
assert.equal(stalls.length, 2, "a retry the agent waits out isn't silence")
at(49 * MINUTE)
assert.equal(stalls.length, 3)
running = false
at(80 * MINUTE)
assert.equal(stalls.length, 3, "an idle session never stalls")
watch.dispose()
console.log("PASS: a turn is stalled after four silent minutes with nothing under way, never while a command, a subagent, a question or a retry holds it")

/** A prompt the agent answers when `answer` is called. */
interface Pending {
  reply: Promise<PromptResponse>
  answer(stopReason: PromptResponse["stopReason"]): void
}
function pending(): Pending {
  let answer: (stopReason: PromptResponse["stopReason"]) => void = () => undefined
  const reply = new Promise<PromptResponse>((resolve) => { answer = (stopReason) => resolve({ stopReason }) })
  return { reply, answer }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

{
  const settled: AcpTurnResult[] = []
  const turn = new AcpPromptTurn((result) => settled.push(result))
  const hung = pending()
  void turn.send(() => hung.reply)
  const resumed = pending()
  let resumedAt = -1
  const order: string[] = []
  const recovering = turn.recover(async () => {
    order.push("cancel")
    // The agent answers the hung prompt cancelled, as agy 1.5.22 did 22 ms after `session/cancel`.
    setTimeout(() => hung.answer("cancelled"), 5)
  }, () => {
    order.push("resume")
    resumedAt = settled.length
    return resumed.reply
  }, 30_000)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(order, ["cancel", "resume"], "the resume goes once the hung prompt was answered")
  assert.equal(resumedAt, 0)
  assert.deepEqual(settled, [], "the cancelled prompt doesn't end the turn")
  assert.ok(turn.acceptsSteering, "the person can still write into it")
  resumed.answer("end_turn")
  await recovering
  await tick()
  assert.deepEqual(settled, [{ kind: "completed", stopReason: "end_turn" }], "the turn ends as its resume did")
}
{
  // A hung prompt the agent never answers: the turn goes on after the wait.
  const settled: AcpTurnResult[] = []
  const turn = new AcpPromptTurn((result) => settled.push(result))
  void turn.send(() => new Promise<PromptResponse>(() => undefined))
  let resumed = false
  const recovering = turn.recover(async () => undefined, async () => { resumed = true; return { stopReason: "end_turn" } }, 30)
  await recovering
  assert.ok(resumed, "the resume went after the wait")
}
{
  // A Stop during the recovery ends the turn stopped, and nothing is resumed.
  const settled: AcpTurnResult[] = []
  const turn = new AcpPromptTurn((result) => settled.push(result))
  const hung = pending()
  void turn.send(() => hung.reply)
  let resumed = false
  const recovering = turn.recover(async () => { turn.cancel(); setTimeout(() => hung.answer("cancelled"), 5) }, async () => { resumed = true; return { stopReason: "end_turn" } }, 30_000)
  await assert.rejects(recovering, /stopping/)
  await tick()
  assert.equal(resumed, false)
  assert.deepEqual(settled, [{ kind: "completed", stopReason: "cancelled" }])
}
{
  // Out of retries: the turn fails as a connection that dropped, which offers to continue it.
  const settled: AcpTurnResult[] = []
  const turn = new AcpPromptTurn((result) => settled.push(result))
  const hung = pending()
  void turn.send(() => hung.reply)
  const error = `${MODEL_STALLED}: nothing for 4m 00s, after Mako asked again 2 times. What the turn did so far stands.`
  turn.failed(error, failureEvidenceOf({ error: new HostFailureError("network", error) }))
  hung.answer("cancelled")
  await tick()
  await tick()
  assert.deepEqual(turnVerdict(settled[0]!), { status: "failed", lastStop: "failed", error, failureEvidence: { kind: "network", source: "host" } })
}
console.log("PASS: a recovery holds the turn open from the cancel to the resume, which ends it; a Stop wins; spent retries fail it as a dropped connection")

// Mako's resume is never the person's words: echoed live it draws nothing, replayed or read back it is the quiet line.
const decoder = new AcpDecoder(antigravityAcp, () => undefined)
const said = (text: string): SessionNotification => ({ sessionId: "s", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } } })
const drawn = (text: string) => decoder.update(said(text)).flatMap((item) => item.kind === "update" ? [item.update] : [])
decoder.sent(MODEL_STALL_PROMPT, 0)
assert.deepEqual(drawn(MODEL_STALL_PROMPT), [], "its echo draws nothing")
assert.deepEqual(drawn(MODEL_STALL_PROMPT), [{ kind: "event", label: MODEL_STALLED, detail: "retried" }], "replayed, it's the line")
const canceled: Entry = { type: "event", id: "agy-step-4", ...retriesEvent({ count: 1, outcome: "recovered" }, "context canceled by user") }
const resume: Entry = { type: "event", id: "agy-step-6", label: MODEL_STALLED, detail: "retried" }
assert.deepEqual(agyRetrySteps([{ type: "user", id: "agy-step-0", text: "Go" }, canceled, { type: "user", id: "agy-step-5", text: "STEER use blue" }, resume]).map((entry) => entry.type === "event" ? entry.label : entry.type),
  ["user", "user", MODEL_STALLED], "agy's step for the cancelled request is no retry, with a steer between it and the resume too")
assert.deepEqual(agyRetrySteps([canceled, resume]), [resume], "the stall's line says it")
assert.deepEqual(agyRetrySteps([resume, canceled]), [resume], "and the cancel that ended a turn out of retries says nothing")
// A person's message step: its text (2) under field 19, as agy 1.5.22 keeps the resume.
const message = (text: string) => new BinaryWriter().tag(19, 2).bytes(new BinaryWriter().tag(2, 2).string(text).finish()).finish()
assert.deepEqual(agyStepEntries(6, AGY_STEP.userInput, message(MODEL_STALL_PROMPT)), [resume], "agy keeps the resume as a message, and it reads as the line")
assert.deepEqual(agyStepEntries(5, AGY_STEP.userInput, message("STEER use blue")), [{ type: "user", id: "agy-step-5", text: "STEER use blue" }])
console.log("PASS: Mako's resume reads as the stall's quiet line, live, replayed and from agy's store")
