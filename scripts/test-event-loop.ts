import assert from "node:assert/strict"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { EventLoopWatch, namedWork, type HostWork } from "@mako/host/base/event-loop"
import type { MachineSleep } from "@mako/host/base/machine-sleep"
import { HostJobs } from "@mako/host/base/host-jobs"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"

const hold = (ms: number) => {
  const until = performance.now() + ms
  while (performance.now() < until) { /* holds the loop */ }
}

/** Counts the timers `run` schedules, unreferenced ones included. */
async function timersScheduledBy(run: () => Promise<void>): Promise<number> {
  const original = globalThis.setTimeout
  let scheduled = 0
  // SAFETY: the spy forwards every argument to the real setTimeout and returns its handle unchanged.
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    scheduled += 1
    return original(...args)
  }) as typeof setTimeout
  try {
    await run()
  } finally {
    globalThis.setTimeout = original
  }
  return scheduled
}

{
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 50 })
  const idle = await timersScheduledBy(() => sleep(60).then(() => {}))
  assert.equal(idle, 0, "A host doing nothing schedules no watch timer")
  assert.equal(loop.snapshot().watching, false)
  assert.equal(loop.snapshot().delayMs.checks, 0)

  const done = loop.begin("mako:threads")
  assert.equal(loop.snapshot().watching, true, "Work begun is watched")
  hold(120)
  // The watch checks again 10 ms after its late check, while the work is open. Waiting for that check, not a fixed 30
  // ms: a runner that ran this process 30 ms after the hold fired the late check and the sleep in one pass of the
  // timers, and the work ended before the watch could check again (gate on Linux, 2026-12-05 to 12-08: four main runs).
  const again = performance.now() + 5_000
  while (loop.snapshot().delayMs.checks < 2) {
    assert.ok(performance.now() < again, `The watch checks again after a hold while work is open (${loop.snapshot().delayMs.checks} checks)`)
    await sleep(5)
  }
  done()
  const held = loop.snapshot()
  assert.equal(held.holds.count, 1, "A check that ran 100 ms late is one hold")
  assert.ok(held.holds.longest && held.holds.longest.ms >= 100, `The hold measures how long the loop was held (${held.holds.longest?.ms} ms)`)
  assert.match(held.holds.longest?.during[0] ?? "", /^mako:threads \(\d+ ms\)$/, "It names the work that was running")
  assert.ok(held.delayMs.max >= 100, `How late each check ran keeps the hold (${held.delayMs.max} ms)`)

  await sleep(40)
  assert.equal(loop.snapshot().watching, false, "With no work open the watch stops at its next check")
  const after = await timersScheduledBy(() => sleep(60).then(() => {}))
  assert.equal(after, 0, "A watch that stopped schedules nothing more")
  loop.stop()
}

{
  // A linger no stalled runner outlasts, for what it keeps watched.
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 60_000 })
  loop.touch()
  await sleep(40)
  assert.equal(loop.snapshot().watching, true, "An event sent keeps the loop watched for the linger")
  hold(90)
  await sleep(20)
  assert.deepEqual(loop.snapshot().holds.longest?.during, [], "A hold with no named work running names none")
  loop.stop()
}

{
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 80 })
  loop.touch()
  assert.equal(loop.snapshot().watching, true)
  const hung = performance.now() + 10_000
  while (loop.snapshot().watching) {
    assert.ok(performance.now() < hung, "The linger ends")
    await sleep(10)
  }
  loop.stop()
}

{
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 0 })
  const first = loop.begin("short")
  first()
  const long = loop.begin("long")
  await sleep(30)
  const short = loop.begin("short")
  hold(80)
  short()
  await sleep(20)
  long()
  const during = loop.snapshot().holds.longest?.during ?? []
  assert.match(during[0] ?? "", /^long /, "The longest-running work is named first")
  assert.equal(during.filter((label) => label.startsWith("short ")).length, 1, "Work named twice in a hold is listed once, by its longest run")
  loop.stop()
}

{
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 0 })
  const jobs = new HostJobs(loop)
  jobs.every("read harness runtime versions", 5, () => hold(80), { firstAfterMs: 0 })
  await sleep(60)
  jobs.stop()
  assert.match(loop.snapshot().holds.longest?.during[0] ?? "", /^read harness runtime versions \(\d+ ms\)$/, "A job's run is named by the job")
  loop.stop()
  const stopped = await timersScheduledBy(async () => {
    loop.begin("after stop")()
    loop.touch()
  })
  assert.equal(stopped, 0, "A stopped watch watches nothing")
}

// A hold's line says how busy the loop was lately, which short tasks fill without a hold, and the holds the line's
// throttle kept out of the lines before it: how many and how long, in the next line, or once the watch stops.
{
  const heard: HostLogLine[] = []
  const unfollow = followHostLog((line) => { if (line.scope === "loop") heard.push(line) })
  const loop = new EventLoopWatch({ resolutionMs: 10, heldMs: 60, lingerMs: 0 })
  const done = loop.begin("a busy sweep")
  for (let index = 0; index < 3; index += 1) {
    hold(80)
    await sleep(15)
  }
  done()
  const quiet = performance.now() + 5_000
  while (loop.snapshot().watching) {
    assert.ok(performance.now() < quiet, "the watch stops once the work has ended")
    await sleep(10)
  }
  unfollow()
  loop.stop()
  const [first, ...rest] = heard
  assert.equal(first?.message, "event loop held")
  const busy = z.number().parse(first?.fields?.utilization)
  assert.ok(busy > 0.5 && busy <= 1, `the line says how busy the loop was (${busy})`)
  assert.ok(z.number().parse(first?.fields?.utilizationOverMs) > 0, "and over how long")
  const said = rest.find((line) => line.message === "more holds since the last line")
  assert.equal(said?.fields?.holds, 2, "the two holds the throttle kept out are said once the watch stops")
  const heldMs = z.number().parse(said?.fields?.heldMs)
  assert.ok(heldMs >= 120, `with how long they held it (${heldMs} ms)`)
}

// Named work names what runs for it only while it runs. `AsyncLocalStorage` hands the name to every timer, socket and
// child listener the work sets up, so a domain load's timers, or a process a call spawned, would otherwise go on naming
// it for good, and a journal they read in later would be counted to work long done.
const works: [string, HostWork][] = [["the host's watch", new EventLoopWatch({ resolutionMs: 10, heldMs: 1_000, lingerMs: 0 })], ["a test's", namedWork()]]
for (const [kind, work] of works) {
  const named: Record<string, string | undefined> = {}
  const fires = (name: string, ms: number) => new Promise<void>((resolve) => setTimeout(() => { named[name] = work.current(); resolve() }, ms))
  let late: Promise<void> | undefined
  await work.run("load the core domain", async () => {
    named.inside = work.current()
    await sleep(1)
    named.afterAwait = work.current()
    late = fires("timer after the load", 20)
  })
  assert.equal(named.inside, "load the core domain", `${kind}: work is named inside`)
  assert.equal(named.afterAwait, "load the core domain", `${kind}: and through its awaits`)
  await late
  assert.equal(named["timer after the load"], undefined, `${kind}: a timer the work set that fires after it ended isn't its`)

  let inner: Promise<void> | undefined
  await work.run("mako:threads", async () => {
    await work.run("load the core domain", async () => {
      inner = fires("timer after the inner run", 5)
    })
    await sleep(30)
    named.outerAfterInner = work.current()
  })
  await inner
  assert.equal(named["timer after the inner run"], "mako:threads", `${kind}: one that outlives a nested run is the open run's around it`)
  assert.equal(named.outerAfterInner, "mako:threads")

  let thrown: Promise<void> | undefined
  assert.throws(() => work.run("a call that throws", () => {
    thrown = fires("timer after a throw", 5)
    throw new Error("refused")
  }), /refused/)
  await thrown
  assert.equal(named["timer after a throw"], undefined, `${kind}: work that threw has ended too`)
  assert.equal(work.current(), undefined, `${kind}: outside any run, nothing is named`)
  if (work instanceof EventLoopWatch) work.stop()
}

// A check that came late because the machine slept is no hold, on clocks that stop in a sleep (the check comes on
// time by them) and on a Mac's, which run on and fire the check as it wakes, where the system's record of the sleep says
// it. A hold with no sleep in it is still one on both.
for (const clocks of ["stops", "runs-on"] as const) {
  let asleep = 0
  let record: MachineSleep | undefined
  const loop = new EventLoopWatch({
    resolutionMs: 10, heldMs: 30, lingerMs: 50, sleepCheckMs: 60,
    now: () => performance.now() - asleep,
    lastSleep: async () => (clocks === "runs-on" ? record : undefined),
  })
  const checked = async (count: number) => {
    const until = performance.now() + 5_000
    while (loop.snapshot().delayMs.checks < count) {
      assert.ok(performance.now() < until, `${clocks}: the watch checks again`)
      await sleep(5)
    }
  }
  const done = loop.begin("mako:threads")
  // A sleep, as the host sees it: nothing runs for a while.
  const sleptAt = Date.now()
  const before = performance.now()
  hold(150)
  if (clocks === "stops") asleep += performance.now() - before
  else record = { sleptAt, wokeAt: Date.now() }
  await checked(2)
  await sleep(20)
  assert.equal(loop.snapshot().holds.count, 0, `${clocks}: a check late for a sleep is no hold`)
  hold(150)
  await checked(4)
  await sleep(20)
  assert.equal(loop.snapshot().holds.count, 1, `${clocks}: one late with no sleep is still a hold`)
  done()
  loop.stop()
}

console.log("Event loop: unwatched and timerless while idle; work and sent events are watched; a hold names the work running, longest first, a sleep is none on either kind of clock, and its line says how busy the loop was and the holds the throttle kept out; jobs are named; work is named only while it runs")
