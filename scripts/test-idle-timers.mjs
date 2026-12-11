import assert from "node:assert/strict"
import { afterListenLoaded, jobRuns, watchChecks } from "./bench-host-headless.mjs"
import { idleTimers } from "./lib/idle-timers.mjs"

// The idle windows CI measured on 2026-12-10, as the recorder named their timers (the stacks cut to their first frame).
const begin = "Timeout EventLoopWatch.schedule (event-loop.js:141:22) < EventLoopWatch.watch (event-loop.js:137:14) < EventLoopWatch.begin (event-loop.js:83:14)"
const recheck = "Timeout EventLoopWatch.schedule (event-loop.js:141:22) < EventLoopWatch.check (event-loop.js:152:18) < Timeout._onTimeout (event-loop.js:141:44)"
const every = "Timeout HostJobs.schedule (host-jobs.js:86:21) < HostJobs.resume (host-jobs.js:82:18) < HostJobs.every (host-jobs.js:33:14)"
const again = "Timeout HostJobs.schedule (host-jobs.js:86:21) < Timeout._onTimeout (host-jobs.js:89:18)"
const warm = "Timeout idleLater (watch-backend.js:70:16) < backend.warm (watch-backend.js:283:9) < openCore (core.js:265:20)"
const window = (timers, seconds = 30) => ({ seconds, timers })

// Main at 4b0816f142: 12 timers, 1 of them the watch checking a job that ran past 20 ms.
const main = idleTimers(window({ [begin]: 4, [every]: 3, "Timeout (node)": 2, [recheck]: 1, [warm]: 1, [again]: 1 }, 30.1))
assert.equal(main.sources.length, 5, "the watch's re-arm isn't a source")
assert.equal(Math.round(main.perSecond * 100) / 100, 0.37, "main runs 11 timers by source in 30 s")
assert.equal(main.workingS, 0, "and its jobs were open about 20 ms")

// image-viewer-zoom, run 48678330603: failed at 1.30 a second, 26 of its 39 timers the watch over one job's 0.5 s.
const slow = idleTimers(window({ [recheck]: 26, [begin]: 5, [every]: 4, "Timeout (node)": 2, [warm]: 1, [again]: 1 }))
assert.equal(Math.round(slow.perSecond * 100) / 100, 0.43, "by source it ran 13 timers in 30 s, under 1 a second")
assert.equal(slow.workingS, 0.5, "its jobs were open half a second")

// one-conversation-on, run 48642165331: a core that took 10 s to load left its start's jobs running into the window.
const late = idleTimers(window({ [recheck]: 178, [every]: 6, [begin]: 6, "Timeout (node)": 4 }, 30.7))
assert.equal(late.rechecks, 178)
assert.equal(late.workingS, 3.6, "178 checks at 20 ms are 3.6 s of work")

// A job that never settles keeps the watch checking the whole window: 50 a second, and the time says so.
const stuck = idleTimers(window({ [recheck]: 1500, [begin]: 1, [every]: 1 }))
assert.ok(stuck.perSecond < 1, "it adds no source")
assert.equal(stuck.workingS, 30, "but the host worked the whole window, which WORKING_S fails")

// The host's own count of the watch's checks, when /health gave it, is the one taken.
assert.deepEqual(watchChecks({ resolutionMs: 20, delayMs: { checks: 100 } }, { resolutionMs: 20, delayMs: { checks: 400 } }), { checks: 300, resolutionMs: 20, workingS: 6 })
assert.equal(idleTimers({ ...window({ [recheck]: 3 }), watch: { checks: 300, resolutionMs: 20, workingS: 6 } }).workingS, 6)
assert.equal(watchChecks(undefined, { resolutionMs: 20, delayMs: { checks: 1 } }), undefined, "an older host says nothing of its loop")

// Which jobs ran in the window, from /health's runs either side.
assert.deepEqual(
  jobRuns([{ name: "automations due", runs: 1 }, { name: "tell the account how this device is woken", runs: 0 }], [{ name: "automations due", runs: 2 }, { name: "tell the account how this device is woken", runs: 0 }, { name: "bring the account's other devices along", runs: 1 }]),
  { "automations due": 1, "bring the account's other devices along": 1 },
)

// The settle counts from the domains a start loads, not from /health.
const states = [["loading"], ["loading"], ["ready"]]
let reads = 0
const loadedAfter = await afterListenLoaded(async () => ({ domains: [{ name: "core", load: "after-listen", state: states[Math.min(reads++, 2)][0] }, { name: "usage", load: "on-demand", state: "unloaded" }] }), { everyMs: 1 })
assert.equal(reads, 3, "it reads /health until every after-listen domain loaded, an on-demand one aside")
assert.ok(loadedAfter >= 0)
reads = 0
await afterListenLoaded(async () => ({ domains: [{ name: "core", load: "after-listen", state: "failed" }] }), { everyMs: 1 })
await afterListenLoaded(async () => { reads += 1; return { domains: [{ name: "core", load: "after-listen", state: "loading" }] } }, { everyMs: 1, timeoutMs: 20 })
assert.ok(reads >= 2, "a domain that never loads is waited for until the timeout, then measured as it is")

console.log("PASS: idle timers count by source, the loop's watch as time worked; the settle counts from the domains a start loads")
