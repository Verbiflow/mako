// The turns agy starts itself, read from its store (`antigravityOwnTurns`) and in saved history (`agyStepEntries`), on a
// store built the way agy 1.5.22 writes one (`scripts/prove-antigravity-own-turns-live.ts` runs the real agy): each step
// carrying its run's execution id (metadata 12), a run it starts itself opening on its own message (101, field 114), and
// each run's `executor_metadata` row written as it ends.
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { BinaryWriter, WireType } from "@bufbuild/protobuf"
import { agyStepEntries } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { antigravityOwnTurns } from "@mako/host/harnesses/antigravity/own-turns"
import type { AcpStoredTurnEnd } from "@mako/host/harnesses/acp-source"

/** One field of a protobuf message: a varint, words, or a message of its own. */
type Field = { at: number; varint: number } | { at: number; text: string } | { at: number; fields: Field[] }
const int = (at: number, varint: number): Field => ({ at, varint })
const words = (at: number, text: string): Field => ({ at, text })
const nested = (at: number, ...fields: Field[]): Field => ({ at, fields })
/** A protobuf message from its fields. */
function message(fields: Field[]): Uint8Array {
  const writer = new BinaryWriter()
  for (const field of fields) {
    if ("varint" in field) writer.tag(field.at, WireType.Varint).uint64(field.varint)
    else if ("text" in field) writer.tag(field.at, WireType.LengthDelimited).string(field.text)
    else writer.tag(field.at, WireType.LengthDelimited).bytes(message(field.fields))
  }
  return writer.finish()
}

const StepRows = z.array(z.object({ idx: z.number(), step_type: z.number(), step_payload: z.instanceof(Uint8Array) }))
const CONVERSATION = "11111111-2222-4333-8444-555555555555"
const usage = (input: number, output: number, id: string) => nested(9, int(2, input), int(3, output), words(11, id))
interface Step { kind: number; run: string; payload: Field[]; meta?: Field[] }
const said = (text: string) => [nested(19, words(2, text))]
const reply = (text: string) => [nested(20, words(1, text), words(8, text))]
const own = (title: string, sender: string, text: string, kind?: string) => [nested(114, nested(2, words(1, title)), ...kind ? [words(3, kind)] : [], nested(4, words(3, sender), words(4, text)))]
const call = (id: string, name: string, input: Record<string, string | number | boolean>) => nested(4, words(1, id), words(2, name), words(3, JSON.stringify(input)))
const task = (id: string) => [nested(148, words(1, id))]
const errorSaid = (text: string) => [nested(24, nested(3, words(2, text)))]
/** agy 1.5.32's reply a Stop cut short: failed (7) with why on the step (31, 2) and no error step after it. */
const replyStopped = (text: string) => [int(4, 7), nested(31, words(2, "context canceled by user")), nested(20, words(1, text), words(8, text))]

const RESTART = "[Notice] All your background tasks have been stopped due to server restart. Interrupted subagents are being resumed automatically and may report back on their own. Please resume your work and restart tasks as needed."
const TRIGGER = "cron (every minute): Cron trigger #1"

const root = await mkdtemp(join(tmpdir(), "mako-agy-own-turns-"))
try {
  const path = join(root, `${CONVERSATION}.db`)
  const store = new DatabaseSync(path)
  store.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL DEFAULT 3, metadata BLOB, step_payload BLOB); CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
  let next = 0
  const write = (...steps: Step[]) => {
    for (const step of steps) {
      const meta = [words(12, step.run), ...step.meta ?? []]
      store.prepare("INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)").run(next++, step.kind, message(meta), message([int(1, step.kind), int(4, 3), nested(5, ...meta), ...step.payload]))
    }
  }
  const ended = (run: string) => store.prepare("INSERT INTO executor_metadata (data) VALUES (?)").run(message([int(1, 4), words(9, run)]))

  // The person's prompt sets a standing schedule; its run ends.
  write(
    { kind: 14, run: "run-prompt", payload: said("Check the build every minute.") },
    { kind: 132, run: "run-prompt", meta: [call("c1", "schedule", { CronExpression: "* * * * *", IsDaemon: true, Prompt: "Check the build now." })], payload: task(`${CONVERSATION}/task-2`) },
    { kind: 15, run: "run-prompt", meta: [usage(1200, 40, "call-1")], payload: reply("Scheduled.") },
  )
  ended("run-prompt")
  const observer = antigravityOwnTurns({ causeWaitMs: 200 }).stored
  assert.ok(observer)
  observer.opened(() => path)

  // Output with nothing in the store to explain it yet waits, then is nobody's.
  const started = performance.now()
  assert.equal(await observer.unannounced(), undefined, "no run of agy's own is in the store")
  assert.ok(performance.now() - started >= 150, "it waited for agy to write one")
  assert.equal(await observer.unannounced(), undefined, "and, the store unchanged, says so again at once")

  // The schedule fires: agy writes its message, then its model's answer.
  write({ kind: 101, run: "run-cron", payload: own(TRIGGER, `${CONVERSATION}/task-2`, "Check the build now. (iteration 1)", "task_notification") })
  const cron = await observer.unannounced()
  assert.deepEqual(cron, { reason: TRIGGER, cause: { kind: "task", outcome: "progress", name: TRIGGER }, body: "Check the build now. (iteration 1)" }, "a standing cron's firing, worded from its trigger")
  const ends: AcpStoredTurnEnd[] = []
  const stop = observer.watch((end) => ends.push(end))
  write(
    { kind: 15, run: "run-cron", meta: [usage(1200, 40, "call-2")], payload: reply("") },
    { kind: 15, run: "run-cron", meta: [usage(1300, 60, "call-3")], payload: reply("The build is green.") },
  )
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(ends.length, 0, "not ended before agy writes the run's row")
  ended("run-cron")
  await new Promise((resolve) => setTimeout(resolve, 400))
  stop()
  assert.deepEqual(ends, [{ interrupted: false, spent: [{ input: 2500, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 }] }], "ended once its row is written, with what its two calls spent")

  // A run a Stop ended: its model request's attempt failed as cancelled.
  write(
    { kind: 101, run: "run-woken", payload: own("System Message", "system", "Subagent 0a1b has gone idle. This was the subagent's most recent response: marker-7") },
    { kind: 17, run: "run-woken", payload: errorSaid("API error (attempt 1): context canceled by user") },
  )
  ended("run-woken")
  const woken = await observer.unannounced()
  assert.equal(woken?.cause?.kind, "agent", "a subagent's report")
  assert.equal(woken?.body, "marker-7")
  const stopped: AcpStoredTurnEnd[] = []
  observer.watch((end) => stopped.push(end))()
  assert.deepEqual(stopped, [{ interrupted: true, spent: [] }], "Stop's cancel reads as interrupted, not failed")

  // agy 1.5.32's Stop: the reply it cut short is the run's last step, failed as cancelled.
  write(
    { kind: 101, run: "run-cut", payload: own(TRIGGER, `${CONVERSATION}/task-2`, "Check the build now. (iteration 2)", "task_notification") },
    { kind: 15, run: "run-cut", payload: replyStopped("Checking ") },
  )
  ended("run-cut")
  assert.equal((await observer.unannounced())?.reason, TRIGGER)
  const cut: AcpStoredTurnEnd[] = []
  observer.watch((end) => cut.push(end))()
  assert.deepEqual(cut, [{ interrupted: true, spent: [] }], "a reply Stop cut short reads as interrupted, not completed")

  // A run of a prompt's (the person's message after it) is Mako's: no turn of agy's own.
  write({ kind: 14, run: "run-next", payload: said("Thanks.") }, { kind: 15, run: "run-next", meta: [usage(1200, 40, "call-4")], payload: reply("You're welcome.") })
  ended("run-next")
  assert.equal(await observer.unannounced(), undefined, "a prompt's run is the prompt's")

  // A run agy's model failed in.
  write({ kind: 101, run: "run-restart", payload: own("System Message", "system", RESTART) }, { kind: 17, run: "run-restart", payload: errorSaid("agent executor error: generating and executing: Error 500, Message: The model refused., Status: INTERNAL, Details: []") })
  ended("run-restart")
  const restarted = await observer.unannounced()
  assert.deepEqual(restarted, { reason: "All your background tasks have been stopped due to server restart.", cause: { kind: "command", outcome: "stopped" }, body: RESTART }, "agy's own restart")
  const failed: AcpStoredTurnEnd[] = []
  observer.watch((end) => failed.push(end))()
  assert.deepEqual(failed, [{ interrupted: false, failure: "500 INTERNAL: The model refused.", spent: [] }], "its failure in the model's words")

  // A timer the turn waits on wakes the model inside its prompt: saved history keeps it in that turn.
  write(
    { kind: 14, run: "run-timer", payload: said("Wait a second, then answer.") },
    { kind: 132, run: "run-timer", meta: [call("c9", "schedule", { DurationSeconds: 1, Prompt: "Answer now." })], payload: task(`${CONVERSATION}/task-9`) },
    { kind: 15, run: "run-timer", payload: reply("Waiting.") },
    { kind: 101, run: "run-timer-fired", payload: own("1s timer: Timer has expired", `${CONVERSATION}/task-9`, "Timer fired", "task_notification") },
    { kind: 15, run: "run-timer-fired", payload: reply("Answered.") },
  )

  // Saved history draws the runs no prompt held open (the daemon schedule's firing, the restarts) as turns of agy's own.
  const turn = {}
  const entries: Entry[] = StepRows.parse(store.prepare("SELECT idx, step_type, step_payload FROM steps ORDER BY idx").all())
    .flatMap((row) => agyStepEntries(row.idx, row.step_type, row.step_payload, turn))
  const lines = entries.flatMap((entry) => entry.type === "provider-turn" ? [`turn: ${entry.reason}`] : entry.type === "user" ? [`user: ${entry.text}`] : entry.type === "text" ? [`text: ${entry.text}`] : [])
  assert.deepEqual(lines, [
    "user: Check the build every minute.", "text: Scheduled.",
    `turn: ${TRIGGER}`, "text: The build is green.",
    `turn: ${TRIGGER}`, "text: Checking ",
    "user: Thanks.", "text: You're welcome.",
    "turn: All your background tasks have been stopped due to server restart.",
    "user: Wait a second, then answer.", "text: Waiting.", "text: Answered.",
  ], "a subagent's report and a timer agy held its prompt open for stay in that prompt's turn")
  store.close()
  console.log("PASS: agy's own runs open turns of their own from its store, end on its run's row with their spend, and read back the same")
} finally {
  await rm(root, { recursive: true, force: true })
}
