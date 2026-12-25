import assert from "node:assert/strict"
import { mock } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { Foreground } from "@mako/host/base/foreground"
import { takeUpLeft } from "@mako/host/conversations/left-work"
import { HostJobs } from "@mako/host/base/host-jobs"
import { HostStopping, hostStopping } from "@mako/host/base/host-stopping"
import { InteractiveGate, asBackground } from "@mako/host/base/interactive-gate"
import { inSlices, type Steps } from "@mako/sessions/slices"

const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length

{
  const jobs = new HostJobs()
  const before = timers()
  let runs = 0
  jobs.every("count", 10, () => { runs += 1 })
  assert.equal(timers(), before, "A job's timer keeps nothing alive")
  const hung = performance.now() + 10_000
  while (runs < 3) {
    assert.ok(performance.now() < hung, `A job runs again and again (${runs} runs)`)
    await sleep(5)
  }
  const [state] = jobs.list()
  assert.equal(state?.name, "count")
  assert.equal(state?.runs, runs)
  assert.equal(state?.failures, 0)
  jobs.stop()
  const stopped = runs
  await sleep(40)
  assert.equal(runs, stopped, "Nothing runs after stop")
  assert.throws(() => jobs.every("late", 10, () => {}), /stopping/, "A stopped host schedules nothing")
}

{
  // A job that knows when its work is next due asks for a run then, besides its interval.
  const jobs = new HostJobs()
  let runs = 0
  jobs.every("due", 60_000, () => { runs += 1 })
  jobs.soon("due", 10)
  jobs.soon("due", 20)
  await sleep(60)
  assert.equal(runs, 1, "soon runs it once, its last call's wait replacing the first's")
  // Asked while it runs: once more after that run, never two at once.
  let running = 0
  let most = 0
  jobs.every("long", 60_000, async () => {
    running += 1
    most = Math.max(most, running)
    runs += 1
    await sleep(30)
    running -= 1
  })
  const before = runs
  jobs.soon("long", 0)
  await sleep(10)
  jobs.soon("long", 0)
  await sleep(90)
  assert.equal(most, 1, "a soon during a run doesn't overlap it")
  assert.equal(runs - before, 2, "and runs it again once it ends")
  // Paused or gone: nothing.
  const demand = jobs.demand("open")
  let paused = 0
  jobs.every("needs", 60_000, () => { paused += 1 }, { needs: [demand] })
  jobs.soon("needs", 0)
  jobs.soon("missing", 0)
  await sleep(20)
  assert.equal(paused, 0, "a paused job's soon does nothing")
  jobs.stop()
}

{
  const jobs = new HostJobs()
  let running = 0
  let most = 0
  let started = 0
  jobs.every("slow", 5, async () => {
    started += 1
    running += 1
    most = Math.max(most, running)
    await sleep(30)
    running -= 1
  })
  await sleep(100)
  jobs.stop()
  assert.equal(most, 1, "A run still going when the next is due is skipped")
  assert.ok(started >= 2 && started <= 4, `Skipped runs aren't queued (${started} started)`)
}

{
  const jobs = new HostJobs()
  let calls = 0
  jobs.every("flaky", 10, () => {
    calls += 1
    if (calls === 1) throw new Error("disk full")
  })
  await sleep(60)
  jobs.stop()
  const [state] = jobs.list()
  assert.equal(state?.failures, 1)
  assert.equal(state?.lastError, "disk full")
  assert.ok(calls >= 2, "A job that failed runs again")
}

{
  const jobs = new HostJobs()
  jobs.every("once", 1_000, () => {})
  assert.throws(() => jobs.every("once", 1_000, () => {}), /scheduled twice/, "Two jobs never share a name")
  jobs.stop()
}

{
  const jobs = new HostJobs()
  let runs = 0
  const cancel = jobs.every("cancelled", 10, () => { runs += 1 })
  await sleep(35)
  cancel()
  const cancelled = runs
  assert.ok(cancelled >= 1)
  await sleep(40)
  assert.equal(runs, cancelled, "A cancelled job runs no more")
  assert.deepEqual(jobs.list(), [], "and leaves the list")
  jobs.every("cancelled", 10, () => {})
  jobs.stop()
}

{
  const jobs = new HostJobs()
  let runs = 0
  jobs.every("hourly, first soon", 60_000, () => { runs += 1 }, { firstAfterMs: 10 })
  await sleep(40)
  jobs.stop()
  assert.equal(runs, 1, "The first run comes after firstAfterMs, the next after everyMs")
}

{
  // Each scheduled run is one setTimeout; unreferenced timers don't show in getActiveResourcesInfo.
  // Advance each timer turn explicitly: a delayed real event loop may run the
  // 40 ms observer after only one job tick, before the newly armed tick is due.
  mock.timers.enable({ apis: ["setTimeout"] })
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 1) {
      mock.timers.tick(1)
      await Promise.resolve()
    }
  }
  const realSetTimeout = globalThis.setTimeout
  let scheduled = 0
  globalThis.setTimeout = Object.assign((...args: Parameters<typeof realSetTimeout>) => {
    scheduled += 1
    return realSetTimeout(...args)
  }, realSetTimeout)
  try {
    const jobs = new HostJobs()
    const windows = jobs.demand("a window is open")
    const waiting = jobs.demand("an operation waits")
    let runs = 0
    jobs.every("for windows", 10, () => { runs += 1 }, { needs: [windows, waiting] })
    assert.equal(scheduled, 0, "A job none of whose demands is on schedules no timer")
    assert.deepEqual(jobs.list()[0]?.needs, ["a window is open", "an operation waits"])
    assert.equal(jobs.list()[0]?.paused, true)
    await advance(40)
    assert.equal(runs, 0, "and never runs")
    windows.set(true)
    assert.equal(jobs.list()[0]?.paused, false)
    await advance(40)
    assert.ok(runs >= 2, `It runs once a demand is on (${runs} runs)`)
    waiting.set(true)
    windows.set(false)
    await advance(30)
    assert.equal(jobs.list()[0]?.paused, false, "Any one demand keeps it going")
    waiting.set(false)
    const paused = runs
    const timers = scheduled
    assert.equal(jobs.list()[0]?.paused, true)
    await advance(40)
    assert.equal(runs, paused, "Paused again, it runs no more")
    assert.equal(scheduled, timers, "and schedules no timer")
    windows.set(true)
    jobs.stop()
    const stopped = scheduled
    windows.set(false)
    windows.set(true)
    await advance(30)
    assert.equal(scheduled, stopped, "A demand changing after stop schedules nothing")
  } finally {
    globalThis.setTimeout = realSetTimeout
    mock.timers.reset()
  }
}

{
  // A start holds the foreground: a job that comes due waits for it, then runs once; a hold ends by itself at its cap.
  const foreground = new Foreground()
  const jobs = new HostJobs(undefined, foreground)
  let runs = 0
  const release = foreground.hold("start claude")
  jobs.every("routine", 40, () => { runs += 1 })
  await sleep(150)
  assert.equal(runs, 0, "Nothing routine runs while a start holds the foreground, however often it comes due")
  release()
  // Promises only, so the job's next tick, which can fall any moment now, can't run in between.
  for (let turn = 0; turn < 10; turn++) await Promise.resolve()
  assert.equal(runs, 1, "It runs once the start is over, once")
  await sleep(60)
  assert.ok(runs >= 2, "and on its schedule after")
  jobs.stop()

  const capped = new Foreground()
  capped.hold("a start that never says it ended", 20)
  assert.equal(capped.busy, true)
  await sleep(40)
  assert.equal(capped.busy, false, "A hold ends by itself at its cap")

  const machine = new Foreground()
  machine.awaitFirstStart(1_000)
  assert.deepEqual(machine.holding(), ["the machine's first start"])
  let idle = false
  void machine.idle().then(() => (idle = true))
  machine.started()
  await sleep(1)
  assert.equal(idle, true, "A machine's routine work goes on once its first harness has started")

  // A desktop's host holds what its start takes up besides until the first window's desk is answered, once.
  const desktop = new Foreground()
  desktop.awaitFirstDesk(1_000)
  assert.deepEqual(desktop.holding(), ["the first window's desk"])
  let resumed = false
  void desktop.idle().then(() => (resumed = true))
  desktop.deskBooted()
  await sleep(1)
  assert.equal(resumed, true, "What the start held back goes on once the first desk is answered")
  desktop.awaitFirstDesk(1_000)
  assert.equal(desktop.busy, false, "and is never held for a desk again")
  const windowless = new Foreground()
  windowless.awaitFirstDesk(20)
  await sleep(40)
  assert.equal(windowless.busy, false, "A desktop that opens no window holds it back only to the cap")
}

// What the last host left is taken up behind the first desk alone, never behind a start: each launch waits for it
// (`HarnessAccounts.gateLaunches`) while holding the foreground, and a cloud machine holds it until its first harness
// has started. Waiting for the foreground to be free there, a fresh machine's first harness started at the 120 s cap.
{
  // A launch as `LiveLaunches` makes one: it holds the foreground, waits at the gate for what was left to be taken up,
  // and says the start is over (`Foreground.started`) when it's done.
  const launch = async (foreground: Foreground, left: Promise<void>) => {
    const release = foreground.hold("start a harness")
    try {
      await left
    } finally {
      release()
      foreground.started()
    }
  }
  const within = (work: Promise<void>, ms: number) => Promise.race([work.then(() => "started"), sleep(ms).then(() => "still waiting")])
  const steps = { continueRestarted: async () => {}, resumeFins: async () => {} }

  const machine = new Foreground()
  machine.awaitFirstStart(5_000)
  assert.equal(await within(launch(machine, takeUpLeft(machine, steps)), 1_000), "started", "A cloud machine's first harness starts without waiting for its first start's cap")
  assert.equal(machine.busy, false)

  const desktop = new Foreground()
  desktop.awaitFirstDesk(5_000)
  const left = takeUpLeft(desktop, steps)
  const early = launch(desktop, left)
  assert.equal(await within(early, 50), "still waiting", "A desktop's launch before the first desk waits for it")
  desktop.deskBooted()
  assert.equal(await within(early, 1_000), "started", "and starts once it's answered, not at its own hold's cap")
}

// A demand set from a turn of the loop that is no host's (a window's connection) still starts the host's work: the job
// it resumes and the demand's listeners run as the host (`within`), so what they read of the machine goes through the
// host's probes and not a process spawned from its thread.
{
  const stopping = new HostStopping()
  const jobs = new HostJobs()
  jobs.within((work) => stopping.run(work))
  const wanted = jobs.demand("a window is open")
  const ran: (HostStopping | undefined)[] = []
  jobs.every("read the machine", 10, () => { ran.push(hostStopping()) }, { needs: [wanted], firstAfterMs: 0 })
  const heard: (HostStopping | undefined)[] = []
  wanted.onChange(() => heard.push(hostStopping()))
  assert.equal(hostStopping(), undefined, "this turn of the loop is no host's")
  wanted.set(true)
  const hung = performance.now() + 10_000
  while (ran.length < 2) {
    assert.ok(performance.now() < hung, "the job the demand resumed runs")
    await sleep(5)
  }
  jobs.stop()
  assert.deepEqual(heard, [stopping], "the demand's listener hears it as the host")
  assert.ok(ran.every((host) => host === stopping), "and every run of the job it resumed is the host's")
}

// A running job's slices let a person's call go first: while a call is open the job takes no more slices, and once it's
// answered the job goes on. The call's own slices (a live read) never wait; neither does a call the job makes itself.
{
  const gate = new InteractiveGate()
  const host = new HostStopping()
  host.interactive = gate
  {
    const jobs = new HostJobs()
    jobs.within((work) => host.run(work))
    let steps = 0
    let finished = false
    // A job of 3,000 slices of 2 ms each: about six seconds when nothing yields to it.
    function* work(): Steps<void> {
      for (let index = 0; index < 3_000; index += 1) {
        const until = performance.now() + 2
        while (performance.now() < until) { /* a slice's work */ }
        steps += 1
        yield
      }
      finished = true
    }
    let callsByJob = 0
    let stopped = false
    jobs.every("a long sweep", 60_000, async () => {
      // A call the job makes for itself is background work too, and holds nothing back.
      const leave = gate.enter()
      callsByJob += gate.busy ? 1 : 0
      leave()
      await inSlices(work(), 2, () => stopped).catch(() => {})
    }, { firstAfterMs: 0 })
    const hung = performance.now() + 10_000
    while (steps < 5) {
      assert.ok(performance.now() < hung, "the job starts")
      await sleep(5)
    }
    assert.equal(callsByJob, 0, "a call the job makes holds back nothing")

    const leave = gate.enter()
    assert.equal(gate.busy, true)
    // The slice under way when the call came ends; then the job waits.
    await sleep(20)
    const atCall = steps
    // A live read: its slices run while the job waits.
    let read = 0
    function* liveRead(): Steps<number> {
      for (let index = 0; index < 20; index += 1) {
        read += 1
        yield
      }
      return read
    }
    assert.equal(await host.run(() => inSlices(liveRead(), 0)), 20, "the call's own slices never wait")
    await sleep(200)
    assert.equal(steps, atCall, `the job takes no slice while the call is open (${steps - atCall} taken)`)
    leave()
    assert.equal(gate.busy, false)
    const resumed = performance.now() + 5_000
    while (steps === atCall) {
      assert.ok(performance.now() < resumed, "the job goes on once the call is answered")
      await sleep(5)
    }
    assert.equal(finished, false)
    stopped = true
    jobs.stop()
  }
}

// A call open past its first second no longer holds background work back, and one wait is capped: a stream of calls
// slows background work but never stops it.
{
  const gate = new InteractiveGate()
  // The gate's timers keep nothing alive, as a host's own server does.
  const alive = setInterval(() => {}, 100)
  const opened = performance.now()
  const leave = gate.enter()
  // The wait begins after the call opened, so its own cap ends later than the call's first second and only the call
  // growing old can end it. Begun together, the two timers came due in the same millisecond, and the cap, which may end
  // a wait while a call is young, ended it first in about one run of six.
  await sleep(50)
  const waited = asBackground(() => gate.turn())
  assert.ok(waited, "background work waits while a call is young")
  assert.equal(gate.turn(), undefined, "work that isn't background never waits")
  await waited
  clearInterval(alive)
  const ms = performance.now() - opened
  assert.ok(ms >= 1_000 && ms < 3_000, `the wait ends as the call grows old (${Math.round(ms)} ms)`)
  assert.equal(gate.busy, false, "an old call holds nothing back")
  assert.equal(asBackground(() => gate.turn()), undefined)
  leave()
}

console.log("Host jobs: named, unreferenced, repeating; an overlapping run is skipped, a failure is counted and the job goes on, a name is used once, nothing runs after stop or cancel, the first run can come sooner, a job paused for want of a demand holds no timer until one is on, a job due while a start holds the foreground waits for it, and a running job's slices wait while a person's call is open")
