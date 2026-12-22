import assert from "node:assert/strict"
import { join } from "node:path"
import { GitError } from "@mako/git"
import { testScratch } from "./lib/test-scratch.mjs"
import { AwakeClock } from "@mako/host/base/awake-clock"
import { parseDarkWake } from "@mako/host/base/dark-wake"
import { runProcessGroup } from "@mako/host/application/process-group"
import { stepTimeout } from "@mako/host/application/local-updates"
import { describeFailure, failedInSleep, StepError, type FailureContext } from "@mako/host/application/local-update-failures"
import { AUTO_UPDATE_TIMING, LocalAutoUpdates, type AutoUpdateBuilder, type AutoUpdateLifecycle } from "@mako/host/application/local-auto-updates"
import type { LocalBuildState, UpdateSource } from "@mako/host/contracts/app-lifecycle"

/**
 * An update build on a Mac asleep on battery. macOS wakes it for a few seconds every quarter hour (DarkWake), and the
 * host's clock, every `setTimeout` with it, counts the sleep: four automatic builds in a row failed as "Compiling failed:
 * a step took longer than its limit. The Mac may be very busy", each after under a minute of real work, and backed off
 * to eight hours. Here:
 *
 *   - `AwakeClock` counts a gap between ticks as sleep, and fires a limit on time awake only;
 *   - a build step's limit (`runProcessGroup`) outlasts an hour's sleep and still stops a step stuck while awake, and its
 *     message names the step, the limit and what it printed last;
 *   - a failure the sleep explains says so, a git timeout is the Mac's and never the code's, and a script that failed by
 *     itself is still the code's;
 *   - DarkWake is read from `pmset -g systemstate`;
 *   - the automatic update starts no build in DarkWake, and a build the Mac slept through is tried again once it's awake,
 *     its backoff not doubled.
 *
 * `npx tsx scripts/test-update-build-sleep.ts`.
 */

// A clock the test moves, ticked by hand.
{
  let wall = 0
  let tick = () => {}
  const clock = new AwakeClock({ tickMs: 1_000, gapMs: 30_000, now: () => wall, every: (_ms, fn) => { tick = fn; return () => { tick = () => {} } } })
  let fired = 0
  clock.after(20 * 60_000, () => { fired += 1 })
  const step = (ms: number) => { wall += ms; tick() }
  for (let i = 0; i < 30; i += 1) step(1_000)
  // Asleep for 16 minutes, then awake for two seconds, as a DarkWake: four times over, about an hour.
  for (let i = 0; i < 4; i += 1) {
    step(16 * 60_000)
    step(1_000)
    step(1_000)
  }
  assert.equal(fired, 0, "an hour asleep with seconds awake doesn't reach a 20-minute limit")
  assert.ok(clock.awakeMs < 60_000, `under a minute awake (${clock.awakeMs} ms)`)
  assert.ok(clock.sleptMs > 60 * 60_000, `over an hour asleep (${clock.sleptMs} ms)`)
  // Awake, the limit comes due on time.
  while (clock.awakeMs < 20 * 60_000) step(1_000)
  step(1_000)
  assert.equal(fired, 1, "the limit fires once the Mac has been awake 20 minutes")
  clock.stop()
}

// A real step whose limit is counted on a clock that jumps an hour ahead just after it starts.
{
  let offset = 0
  const now = () => Date.now() + offset
  setTimeout(() => { offset += 60 * 60_000 }, 200)
  const started = Date.now()
  let printed = ""
  const result = await runProcessGroup(process.execPath, ["-e", "console.log('compiling packages'); setInterval(() => {}, 1000)"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "pipe",
    timeoutMs: 1_500,
    graceMs: 200,
    clock: { tickMs: 50, gapMs: 1_000, now },
    output: (_stream, text) => { printed += text },
  })
  const took = Date.now() - started
  assert.equal(result.stopped, "timeout", "a step still running at its limit is stopped")
  assert.ok(took >= 1_400, `the hour asleep didn't count toward its limit: stopped after ${took} ms`)
  assert.ok(result.sleptMs >= 59 * 60_000, `the sleep is reported (${result.sleptMs} ms)`)
  assert.ok(result.quietMs >= 1_000, `it had printed nothing since its start (${result.quietMs} ms)`)
  const message = stepTimeout("npm run build", 20 * 60_000, 6 * 60_000, printed, "")
  assert.match(message, /^npm run build exceeded its time limit: it didn't finish in 20 minutes of the Mac being awake/)
  assert.match(message, /printed nothing for 6 minutes; the last it printed was "compiling packages"/)
  assert.match(stepTimeout("npm run build", 20 * 60_000, 2_000, "", "[vite] building"), /still printing; the last it printed was "\[vite\] building"/)
}

// What a failed build says, with and without a sleep during it.
{
  const context: FailureContext = { from: "upstream", revision: "d".repeat(40), upstream: "origin/main", uncommitted: 0, otherSource: null }
  const slept = { ...context, sleptMs: 40 * 60_000 }
  const gitTimeout = new GitError({ kind: "timeout", message: "git status took too long and was stopped.", command: "status" })
  // The first of the four: a git read before the build started, out of time across a sleep, read as the commit's fault.
  const awake = describeFailure(gitTimeout, context, "copying")
  assert.equal(awake.blame, "machine", "a git command out of time is the Mac's, never the code's")
  assert.doesNotMatch(awake.next, /anyone on this commit/)
  const asleep = describeFailure(gitTimeout, slept, "copying")
  assert.equal(asleep.blame, "machine")
  assert.equal(asleep.what, "Preparing the build stopped: the Mac went to sleep during the build.")
  assert.match(asleep.next, /not the code/)
  const compile = new StepError("compiling", stepTimeout("npm run build", 20 * 60_000, 0, "", ""), { script: "build", details: "npm run build exceeded its time limit" })
  assert.equal(failedInSleep(compile, slept), true, "a step stopped at its limit across a sleep is the sleep's")
  assert.match(describeFailure(compile, slept, "compiling").what, /the Mac went to sleep/)
  const stuck = describeFailure(compile, context, "compiling")
  assert.equal(stuck.what, "Compiling failed: a step took longer than its limit.")
  assert.doesNotMatch(stuck.next, /quieter/, "a limit on time awake doesn't send the person to wait for a quieter Mac")
  const typeError = new StepError("compiling", "npm run build exited with 2. src/app.ts(1,1): error TS2304", { script: "build" })
  assert.equal(failedInSleep(typeError, slept), false, "a script that failed by itself is the code's, sleep or not")
  assert.equal(describeFailure(typeError, slept, "compiling").blame, "code")
  const disk = new StepError("copying", "Not enough free disk space.", { blame: "machine", next: "Free some disk space, then build again." })
  assert.equal(describeFailure(disk, slept, "copying").what, "Not enough free disk space.", "a failure that names its cause keeps it")
}

// DarkWake, as `pmset -g systemstate` says it.
assert.equal(parseDarkWake("Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4\n"), false)
assert.equal(parseDarkWake("Current System Capabilities are: CPU Network Disk \nCurrent Power State: 4\n"), true)
assert.equal(parseDarkWake(""), false, "output it can't read says awake")

// The automatic update in DarkWake, and after a build the Mac slept through.
const root = testScratch("mako-update-sleep-")
{
  const revision = "e".repeat(40)
  let local: LocalBuildState = { kind: "idle" }
  const started: string[] = []
  const builder: AutoUpdateBuilder & { failedAsleep: boolean } = {
    failedAsleep: false,
    // SAFETY: the scheduler reads only a reading's kind, upstream and fetch.
    check: async () => ({ kind: "checkout", upstream: { name: "origin/main", commit: revision, branch: "main" }, fetch: { kind: "fetched" } }) as UpdateSource,
    start: (from) => {
      started.push(from)
      local = { kind: "building", phase: "copying", from, revision, automatic: true }
    },
    snapshot: () => ({ source: "/Users/someone/mako", local }),
    get building() {
      return local.kind === "building"
    },
    runningHas: async () => false,
    readyHas: async () => false,
  }
  const lifecycle: AutoUpdateLifecycle = { working: () => false, pending: () => false, install: async () => ({}), handsOff: () => 0, installHandingOff: async () => ({}) }
  let asleep = true
  let wall = Date.parse("2026-12-22T13:31:00Z")
  const timing = { ...AUTO_UPDATE_TIMING, firstAfterMs: 3_600_000, spreadMs: 0 }
  const auto = new LocalAutoUpdates({
    builder,
    lifecycle,
    file: join(root, "auto.json"),
    idleSeconds: async () => 600,
    machine: async () => ({ memory: "normal" }),
    asleep: async () => asleep,
    harnessBuildsReady: () => true,
    unavailable: null,
    changed: () => {},
    timing,
    now: () => wall,
    random: () => 0,
  })
  await auto.start()
  await auto.look()
  assert.deepEqual(started, [], "no build starts while the Mac is in DarkWake")
  assert.equal(auto.state().nextAt, new Date(wall + timing.busyRetryMs).toISOString(), "it looks again soon")
  asleep = false
  await auto.look()
  assert.deepEqual(started, ["upstream"], "awake, it builds")
  builder.failedAsleep = true
  local = { kind: "error", message: "Compiling stopped: the Mac went to sleep during the build." }
  auto.builderChanged()
  await new Promise((resolve) => setImmediate(resolve))
  const failed = auto.state().failed
  assert.equal(failed?.count, 1, "a build the Mac slept through isn't counted against the commit")
  assert.equal(auto.state().nextAt, new Date(wall + timing.busyRetryMs).toISOString(), "it builds again once the Mac is awake, not hours later")
  // A real failure after it still backs off as before.
  wall += timing.busyRetryMs
  builder.failedAsleep = false
  local = { kind: "idle" }
  await auto.look()
  assert.deepEqual(started, ["upstream", "upstream"])
  local = { kind: "error", message: "Compiling failed on origin/main." }
  auto.builderChanged()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(auto.state().failed?.count, 2)
  assert.equal(auto.state().nextAt, new Date(wall + timing.retryMs * 2).toISOString(), "a failure of the commit doubles its backoff")
  await auto.stop()
}

console.log("Update builds and sleep: step limits count time awake, a build the Mac slept through says so and is tried again once it wakes, no automatic build starts in DarkWake, and a git timeout is never the code's")
