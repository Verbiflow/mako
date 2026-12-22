import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { Foreground } from "@mako/host/base/foreground"
import { HostJobs } from "@mako/host/base/host-jobs"
import { parseMachineSleep, sleptSince, type MachineSleep } from "@mako/host/base/machine-sleep"
import { watchWake, type WakeSource } from "@mako/host/base/wake"

/** The host notices it was away from its own clock, and folds the desktop's notices into the same wake. */
let clock = 1_000_000
const wakes: WakeSource[] = []
const watch = watchWake(new HostJobs(), (source) => wakes.push(source), { tickMs: 20, gapMs: 200, quietMs: 1_000, now: () => clock })
const tick = async (advance: number) => {
  clock += advance
  await delay(35)
}
try {
  for (let i = 0; i < 5; i++) await tick(20)
  assert.deepEqual(wakes, [], "Ordinary ticks are no wake")
  await tick(5_000)
  assert.deepEqual(wakes, ["clock"], "A jump in the clock between ticks is a wake: the machine slept or the process was paused")
  watch.notify("resume")
  watch.notify("unlock-screen")
  assert.deepEqual(wakes, ["clock"], "The desktop's resume and unlock right after are the same wake")
  clock += 2_000
  watch.notify("unlock-screen")
  assert.deepEqual(wakes, ["clock", "unlock-screen"], "An unlock later on is a wake of its own, with no gap in the clock")
  clock += 60_000
  watch.notify("resume")
  await tick(20)
  assert.deepEqual(wakes, ["clock", "unlock-screen", "resume"], "After a sleep the desktop's resume makes the wake immediate; the clock's notice at its next tick joins it")
  watch.stop()
  await tick(60_000)
  assert.equal(wakes.length, 3, "A stopped watch hears nothing")
} finally {
  watch.stop()
}

// A start that holds the foreground longer than the gap is no wake: the watch ticks through it, as the clock does.
// Held back with the host's routine work, a start's 60 s read as a sleep, and the wake dropped every pooled connection.
const foreground = new Foreground()
const startWakes: WakeSource[] = []
let startClock = 1_000_000
const during = watchWake(new HostJobs(undefined, foreground), (source) => startWakes.push(source), { tickMs: 20, gapMs: 200, quietMs: 1_000, now: () => startClock })
try {
  const release = foreground.hold("start opencode", 60_000)
  for (let i = 0; i < 20; i++) {
    startClock += 20
    await delay(35)
  }
  release()
  await delay(35)
  assert.deepEqual(startWakes, [], "Ticks go on while a start holds the foreground, so its length is never a gap")
  startClock += 5_000
  await delay(35)
  assert.deepEqual(startWakes, ["clock"], "A real gap is still a wake")
} finally {
  during.stop()
}
// With nothing that needs it, the watch holds no timer; a sleep in that stretch is found when a need turns on, or at a
// launch's own look. Both kinds of machine: one whose monotonic clock stops in a sleep (Linux), where the wall clock
// ran on past it, and one whose monotonic clock runs on (a Mac), where only the system's record of the sleep says it.
for (const machine of ["monotonic stops in a sleep", "monotonic runs on through a sleep"] as const) {
  const runsOn = machine === "monotonic runs on through a sleep"
  const jobs = new HostJobs()
  const watching = jobs.demand("a client is subscribed")
  let wall = 1_000_000
  let mono = 0
  let lastSleep: MachineSleep | undefined
  let reads = 0
  const sleep = (ms: number) => {
    lastSleep = { sleptAt: wall, wokeAt: wall + ms }
    wall += ms
    if (runsOn) mono += ms
  }
  const awake = (ms: number) => {
    wall += ms
    mono += ms
  }
  const idleWakes: WakeSource[] = []
  const idle = watchWake(jobs, (source) => idleWakes.push(source), {
    tickMs: 20, gapMs: 200, quietMs: 1_000, now: () => wall, monotonic: () => mono, needs: [watching],
    // Only a Mac keeps the record; Linux has none to read.
    lastSleep: async () => {
      reads += 1
      return runsOn ? lastSleep : undefined
    },
  })
  const settled = () => delay(5)
  try {
    assert.equal(jobs.list().find((job) => job.name === "watch for the machine waking")?.paused, true, `${machine}: nothing needs it: no timer`)
    awake(10_000)
    watching.set(true)
    await settled()
    assert.deepEqual(idleWakes, [], `${machine}: time awake with nothing watching is no wake`)
    watching.set(false)
    awake(1_000)
    sleep(3_600_000)
    watching.set(true)
    await settled()
    assert.deepEqual(idleWakes, ["clock"], `${machine}: an hour asleep while nothing watched is a wake once something does`)
    assert.equal(jobs.list().find((job) => job.name === "watch for the machine waking")?.paused, false, `${machine}: and the watch ticks while it does`)
    // A launch looks first, whether or not anything ticks: a sleep with nothing watching is a wake before it starts.
    watching.set(false)
    const before = reads
    await idle.check()
    assert.equal(idleWakes.length, 1, `${machine}: a look with no time away is no wake`)
    assert.equal(reads, before, `${machine}: and a look straight after another reads nothing`)
    awake(500)
    sleep(7_200_000)
    // Past the last wake's quiet window, so this one counts as its own.
    await idle.check()
    assert.deepEqual(idleWakes, ["clock", "clock"], `${machine}: two hours asleep with nothing watching is a wake at the launch's look`)
    // Its last sleep, already seen, is no wake again however long since.
    awake(60_000)
    await idle.check()
    assert.equal(idleWakes.length, 2, `${machine}: a minute awake since the last sleep is no wake`)
  } finally {
    idle.stop()
    jobs.stop()
  }
}
// What `sysctl -n kern.sleeptime kern.waketime` says on a Mac, and what part of a stretch its last sleep took.
{
  const record = parseMachineSleep("{ sec = 1700000000, usec = 250000 } Tue Nov 14 22:13:20 2023\n{ sec = 1700003600, usec = 900 } Tue Nov 14 23:13:20 2023\n")
  assert.deepEqual(record, { sleptAt: 1_700_000_000_250, wokeAt: 1_700_003_600_000 }, "both times, to the millisecond")
  assert.equal(parseMachineSleep("{ sec = 0, usec = 0 }\n{ sec = 0, usec = 0 }\n"), undefined, "a Mac that never slept has no record")
  assert.equal(parseMachineSleep(""), undefined, "nor does a read that failed")
  assert.equal(sleptSince(record, 1_699_000_000_000), 3_599_750, "a stretch that began before the sleep holds all of it")
  assert.equal(sleptSince(record, 1_700_001_000_000), 2_600_000, "one that began inside it, from where it began")
  assert.equal(sleptSince(record, 1_700_004_000_000), 0, "one that began after the wake holds none")
}
console.log("Wake: clock gaps, the desktop's resume and unlock, one wake for several notices, stopping, a long start being no wake, and a sleep while nothing needed the watch, and a launch's own look, on machines whose monotonic clock stops in a sleep and runs on through one, passed")
