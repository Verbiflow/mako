// A turn whose model stopped answering (`ProviderAcpSource.stallRecovery`): when the watch calls it stalled, how the
// turn is held open across the cancel and the resume, how the turn fails once the retries are spent, and how Mako's
// resume reads back, live, replayed and from agy's own store. The real agent's half is `npm run prove:antigravity-stall`.
import assert from "node:assert/strict"
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk"
import { BinaryWriter } from "@bufbuild/protobuf"
import { AGY_STEP, agyRetrySteps, agyStepEntries, type Entry } from "@mako/sessions"
import { MODEL_REQUEST_FAILED, MODEL_STALL_PROMPT, MODEL_STALLED, retriesEvent, TURN_RESUME_PROMPT } from "@mako/sessions/events"
import { AcpStallWatch } from "@mako/host/harnesses/acp-stall"
import { AcpPromptTurn, type AcpTurnEnding, type AcpTurnResult } from "@mako/host/harnesses/acp-prompt-turn"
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

{
  // The Mac slept: its timer fired long after it was due, and the time asleep isn't the model's silence (t3code
  // 990f31cac2). A check on time counts every minute, the time before the sleep too.
  let clock = 0
  const slept: number[] = []
  const sleeper = new AcpStallWatch(4 * MINUTE, { running: () => true, busy: () => false, stalled: (silent) => slept.push(silent), clock: () => clock })
  sleeper.arm()
  const every = 5_000
  for (clock = every; clock <= 2 * MINUTE; clock += every) sleeper.tick()
  const woke = 42 * MINUTE
  clock = woke
  sleeper.tick()
  assert.deepEqual(slept, [], "forty minutes asleep, two silent minutes before them, is no stall")
  let stalledAt = 0
  for (clock = woke + every; !stalledAt && clock < 50 * MINUTE; clock += every) {
    sleeper.tick()
    if (slept.length) stalledAt = clock
  }
  assert.ok(stalledAt > woke + MINUTE && stalledAt <= woke + 2 * MINUTE, `two silent minutes awake after the two before it are a stall (at ${(stalledAt - woke) / 1000}s after waking)`)
  sleeper.dispose()
  console.log("PASS: time the Mac slept never counts as the model's silence")
}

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
  assert.deepEqual(turnVerdict(settled[0]!), { status: "failed", lastStop: "failed", error, failureEvidence: { kind: "network", source: "host" }, failureLink: undefined })
}
console.log("PASS: a recovery holds the turn open from the cancel to the resume, which ends it; a Stop wins; spent retries fail it as a dropped connection")

{
  // The store said the silent turn's reply finished: it ends completed, whatever the cancel that lets go of the prompt answers.
  const settled: AcpTurnResult[] = []
  const turn = new AcpPromptTurn((result) => settled.push(result))
  const hung = pending()
  void turn.send(() => hung.reply)
  turn.finished()
  hung.answer("cancelled")
  await tick()
  await tick()
  assert.deepEqual(settled, [{ kind: "completed", stopReason: "end_turn" }])
}
{
  // What the store says as a turn ends `end_turn` (`AcpTurnWatch.ended`): its error fails it, a request that failed
  // partway is carried on in the same turn, which ends as that prompt does, and a process that can't go on holds it
  // for its exit. A cancelled turn is never asked.
  const ended = async (endings: (AcpTurnEnding | undefined)[], stopReason: PromptResponse["stopReason"] = "end_turn") => {
    const settled: AcpTurnResult[] = []
    let asked = 0
    const turn = new AcpPromptTurn((result) => settled.push(result), () => endings[asked++])
    await turn.send(async () => ({ stopReason }))
    for (let index = 0; index < 4; index += 1) await tick()
    return { settled, asked, steering: turn.acceptsSteering }
  }
  assert.deepEqual(await ended([undefined]), { settled: [{ kind: "completed", stopReason: "end_turn" }], asked: 1, steering: false }, "a turn that went as it said")
  assert.deepEqual((await ended([{ kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" }])).settled, [{ kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" }], "the store's error fails it")
  let resumes = 0
  const resume: AcpTurnEnding = { kind: "resume", prompt: async () => { resumes += 1; return { stopReason: "end_turn" } } }
  const carried = await ended([resume, undefined])
  assert.deepEqual([carried.settled, carried.asked, resumes], [[{ kind: "completed", stopReason: "end_turn" }], 2, 1], "carried on once, and ends as the resume did")
  const held = await ended([{ kind: "held" }])
  assert.deepEqual([held.settled, held.steering], [[], false], "held for the process's exit: it never settles itself, and takes no steer")
  assert.deepEqual((await ended([{ kind: "failed", error: "x" }], "cancelled")).asked, 0, "a stopped turn is never asked")
}
console.log("PASS: a turn ends as its store says: a kept error fails it, a request that failed partway goes on once in the same turn, a lost process holds it for its exit")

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
decoder.sent(TURN_RESUME_PROMPT, 0)
assert.deepEqual(drawn(TURN_RESUME_PROMPT), [], "the resume of a request that failed partway: its echo draws nothing")
assert.deepEqual(drawn(TURN_RESUME_PROMPT), [{ kind: "event", label: MODEL_REQUEST_FAILED, detail: "retried" }], "replayed, it's its line")
assert.deepEqual(agyStepEntries(7, AGY_STEP.userInput, message(TURN_RESUME_PROMPT)), [{ type: "event", id: "agy-step-7", label: MODEL_REQUEST_FAILED, detail: "retried" }], "and from agy's store")
console.log("PASS: Mako's resume of a request that failed partway reads as its quiet line, live, replayed and from agy's store")
