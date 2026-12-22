import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { ProviderStartupWatch, exitDescription, stderrDetail, withStartupClock, type StartupClock } from "@mako/host/harnesses/provider-startup"
import { SleepingMachine } from "./lib/sleeping-machine.ts"
import { errorMessage } from "@mako/host/base/error-message"
import { configuredListenPort } from "@mako/host/base/listen-port"

assert.equal(configuredListenPort("MAKO_OPENCODE_API_PORT", {}), 0)
assert.equal(configuredListenPort("MAKO_OPENCODE_API_PORT", { MAKO_OPENCODE_API_PORT: "20025" }), 20025)
for (const value of ["", "0", "-1", "65536", "20025.5", "bad"]) {
  assert.throws(() => configuredListenPort("MAKO_OPENCODE_API_PORT", { MAKO_OPENCODE_API_PORT: value }), /must be a port/)
}

class FakeProcess extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  exit(code: number | null, signal: NodeJS.Signals | null = null) {
    this.exitCode = code
    this.signalCode = signal
    this.emit("exit", code, signal)
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// A step that answers within the silence window finishes and is reported.
{
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness: "grok", silenceMs: 200, totalMs: 2_000 })
  const value = await watch.step("initialize", Promise.resolve("ok"))
  assert.equal(value, "ok")
  assert.equal(watch.steps[0]?.name, "initialize")
  assert.equal(watch.steps[0]?.outcome, "done")
  assert.match(watch.summary(), /^initialize done \d+ms$/)
  watch.dispose()
}

// Silence fails the step and the message says what had already finished and
// that the process is still alive: the reader can tell "retry" from "broken".
{
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness: "grok", silenceMs: 120, totalMs: 5_000 })
  await watch.step("initialize", Promise.resolve(undefined))
  const never = new Promise<never>(() => {})
  await assert.rejects(
    watch.step("session/new", never),
    (error: Error) =>
      /^grok produced no output for 0\.[12] s during session\/new after finishing initialize \(process still running\)$/.test(error.message)
  )
  assert.deepEqual(watch.steps.map((step) => step.outcome), ["done", "silent"])
  watch.dispose()
}

// Output on either pipe pushes the deadline back: a provider that keeps
// connecting MCP servers one notification at a time is not a stalled one.
{
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness: "grok", silenceMs: 150, totalMs: 5_000 })
  const answer = Promise.withResolvers<string>()
  const pending = watch.step("session/new", answer.promise)
  const ticker = setInterval(() => child.stderr.emit("data", Buffer.from("mcp init 1/7\n")), 40)
  await sleep(450)
  clearInterval(ticker)
  answer.resolve("session")
  assert.equal(await pending, "session")
  assert.equal(watch.steps[0]?.outcome, "done")
  assert.ok((watch.steps[0]?.ms ?? 0) >= 400, "the step outlived three silence windows")
  watch.dispose()
}

// The hard cap still bounds a process that never answers but never goes quiet.
{
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness: "cursor", silenceMs: 200, totalMs: 300 })
  const ticker = setInterval(() => child.stdout.emit("data", Buffer.from("{}\n")), 30)
  await assert.rejects(
    watch.step("session/new", new Promise<never>(() => {})),
    /cursor did not finish session\/new within 0\.3 s \(its last stdout output was 0\.\d s ago\)$/
  )
  clearInterval(ticker)
  assert.equal(watch.steps[0]?.outcome, "timed-out")
  watch.dispose()
}

// An exit fails the step immediately, with the last meaningful stderr line.
{
  const child = new FakeProcess()
  let stderr = ""
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString()
  })
  const watch = new ProviderStartupWatch(child, { harness: "devin", silenceMs: 5_000, totalMs: 10_000, stderr: () => stderr })
  const pending = watch.step("initialize", new Promise<never>(() => {}))
  child.stderr.emit("data", Buffer.from("2026-09-11T21:13:42.000Z INFO booting\nError: no credentials found\n"))
  child.exit(1)
  await assert.rejects(pending, /devin exited with code 1 during initialize: Error: no credentials found$/)
  assert.equal(watch.steps[0]?.outcome, "exited")
  // A later step on a dead process fails before it is even sent, and the
  // request a dead client refused is not left unhandled.
  let unhandled = 0
  const onUnhandled = () => { unhandled += 1 }
  process.on("unhandledRejection", onUnhandled)
  await assert.rejects(watch.step("session/new", Promise.reject(new Error("closed before answering"))), /devin exited with code 1 before session\/new: Error: no credentials found$/)
  await new Promise((resolve) => setImmediate(resolve))
  process.off("unhandledRejection", onUnhandled)
  assert.equal(unhandled, 0)
  watch.dispose()
}

// A work rejection is passed through unchanged, and steps do not overlap.
{
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness: "opencode", silenceMs: 500, totalMs: 1_000 })
  const held = watch.step("initialize", new Promise<never>(() => {}))
  await assert.rejects(watch.step("session/new", Promise.resolve(1)), /startup step initialize is still pending/)
  watch.dispose()
  await assert.rejects(held, /opencode startup was abandoned during initialize$/)
  await assert.rejects(watch.step("session/new", Promise.resolve(1)), /disposed before session\/new/)
  const fresh = new ProviderStartupWatch(new FakeProcess(), { harness: "opencode", silenceMs: 500, totalMs: 1_000 })
  await assert.rejects(fresh.step("initialize", Promise.reject(new Error("auth_required"))), /^Error: auth_required$/)
  assert.equal(fresh.steps[0]?.outcome, "failed")
  fresh.dispose()
}

assert.equal(exitDescription(null, "SIGTERM"), "exited on SIGTERM")
assert.equal(exitDescription(2, null), "exited with code 2")
assert.equal(exitDescription(null, null), "exited")
assert.equal(stderrDetail("2026-09-11T21:13:42Z INFO started\n[31mfatal: bad[0m\n"), "fatal: bad")

// JSON-RPC errors keep their reason. "Invalid params" alone once explained
// two failed Cursor threads; the reason sat unread in `data.message`.
{
  const invalid = Object.assign(new Error("Invalid params"), { data: { message: "Unknown model config option: effort" } })
  assert.equal(errorMessage({ error: invalid }), "Invalid params: Unknown model config option: effort")
  const internal = Object.assign(new Error("Internal error"), { data: { details: "Invalid mode ID: access:full" } })
  assert.equal(errorMessage({ error: internal }), "Internal error: Invalid mode ID: access:full")
  const repeated = Object.assign(new Error("Invalid params: already said"), { data: { message: "already said" } })
  assert.equal(errorMessage({ error: repeated }), "Invalid params: already said")
  assert.equal(errorMessage({ error: new Error("plain") }), "plain")
  assert.equal(errorMessage({ error: "text" }), "text")
  assert.equal(errorMessage({ error: Object.assign(new Error(""), { data: { message: "only data" } }) }), "only data")
}

console.log(
  "ACP startup: silence, not a fixed budget, fails a step; output extends it; a hard cap and process exit still end it; JSON-RPC error data reaches the message"
)

// A machine that sleeps inside the silence window gave the process none of that time: its silence counts again from the
// wake, and a process still silent after that fails, its quiet measured from the wake rather than across the sleep.
// Counted across it, two Codex resumes failed as 957 s and 1,053 s silent. Its total counts only time awake too. Both
// kinds of machine: one whose monotonic clock (and every timer) stops in a sleep, and a Mac's, which runs on through it
// and fires a timer that came due as the Mac wakes.
for (const clocks of ["stops", "runs-on"] as const) {
  const machine = new SleepingMachine(clocks)
  const clock: StartupClock = { now: machine.now, schedule: machine.schedule, awake: { now: machine.now, every: machine.every } }
  const child = new FakeProcess()
  const watch = await withStartupClock(clock, async () => new ProviderStartupWatch(child, { harness: "codex", silenceMs: 20_000, totalMs: 120_000 }))
  const settled = async <Value>(work: Promise<Value>) => {
    let outcome: { value: Value } | { error: Error } | undefined
    work.then((value) => { outcome = { value } }, (error: Error) => { outcome = { error } })
    await Promise.resolve()
    await Promise.resolve()
    return outcome
  }

  const answer = Promise.withResolvers<string>()
  const resumed = watch.step("thread/resume", answer.promise)
  machine.awake(10_000)
  machine.sleep(957_000)
  machine.awake(15_000)
  assert.equal(await settled(resumed), undefined, `${clocks}: ten seconds silent, a sleep, then fifteen is no silence of twenty`)
  child.stdout.emit("data", "progress")
  answer.resolve("resumed")
  assert.equal(await resumed, "resumed", `${clocks}: a sleep inside the window isn't silence`)

  const silent = watch.step("thread/start", new Promise<never>(() => {}))
  machine.awake(5_000)
  machine.sleep(600_000)
  machine.awake(19_000)
  assert.equal(await settled(silent), undefined, `${clocks}: nineteen seconds silent since the wake is within the window`)
  machine.awake(12_000)
  const failed = await settled(silent)
  assert.ok(failed && "error" in failed, `${clocks}: silence after the wake still fails`)
  assert.match(failed.error.message, /produced no output for 2\d s during thread\/start/, `${clocks}: measured from the wake, not across the sleep`)

  // A step that keeps talking is bounded by its total, in time awake: a sleep in it isn't time it ran.
  const chatty = watch.step("thread/start", new Promise<never>(() => {}))
  const talking = machine.every(5_000, () => child.stdout.emit("data", "progress"))
  machine.awake(60_000)
  machine.sleep(3_600_000)
  machine.awake(55_000)
  assert.equal(await settled(chatty), undefined, `${clocks}: 115 s awake around an hour's sleep is within 120 s`)
  machine.awake(10_000)
  const capped = await settled(chatty)
  assert.ok(capped && "error" in capped && /did not finish thread\/start within 120 s/.test(capped.error.message), `${clocks}: past 120 s awake it fails`)
  talking()
  watch.dispose()
}
console.log("Provider startup across a sleep: silence and the total count time awake, on clocks that stop in a sleep and on a Mac's, which run on")

// Every process-backed adapter receives the same progress and cleanup behavior.
for (const harness of registeredHarnessIds()) {
  const child = new FakeProcess()
  const watch = new ProviderStartupWatch(child, { harness, silenceMs: 80, totalMs: 1_000 })
  await watch.step("initialize", Promise.resolve(undefined))
  const answer = Promise.withResolvers<string>()
  const ticker = setInterval(() => child.stdout.emit("data", "progress"), 20)
  const work = watch.step("load existing session", answer.promise)
  await sleep(160)
  answer.resolve("same-session")
  assert.equal(await work, "same-session")
  clearInterval(ticker)
  watch.dispose()
  assert.equal(child.stdout.listenerCount("data"), 0)
  assert.equal(child.stderr.listenerCount("data"), 0)
  assert.equal(child.listenerCount("exit"), 0)
}
console.log("Provider startup contract: six profiles, progress beyond the silence window, same-session result and listener cleanup")
