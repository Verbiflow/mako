import { benchHeadlessHost, describe } from "./bench-host-headless.mjs"

/**
 * What a headless host costs before anyone uses it, held to budgets: the twin of check-desk-start-set.mjs for the
 * host a Linux machine or a cloud machine runs as `mako-host`, with no window, no account and no harness
 * (`bench-host-headless.mjs` measures it). It fails when
 *
 * - the JavaScript the host's main thread has loaded once its start settles passes `MODULE_BYTES`: a module the host
 *   needs only for some use (a desktop's, a harness's, a window's) joined what every start loads;
 * - its spawn to `/health`, the median of warm starts, passes `START_MS`;
 * - its loop, idle, runs more than `IDLE_TIMERS_PER_S` timers a second, or a timer outside its recurring jobs
 *   (`IDLE_TIMERS`: `HostJobs` and the watch on its loop while one runs) fires more than `STRAY_FIRES` times: a
 *   polling loop of its own. A one-off a start leaves (a helper's idle wait) fires once;
 * - any of its threads, idle, hears more than `FILE_EVENTS_PER_MINUTE` file events: in an empty home nothing but the
 *   host writes, so a watch that hears something hears the host's own writes (the catalog's worker waited for a missing
 *   store by watching the user root, and heard every write to the files there).
 *
 * A runner's speed varies by several times between runs, so the start's budget is several times what CI measures and
 * fails only on a clear regression; the bytes and the timers are counts, the same on any machine.
 *
 *   node scripts/check-host-headless.mjs     needs a built checkout (`npm run build:electron`)
 */
/**
 * 15.3 MB on 2026-12-06, on a Mac and on Linux alike, once harnesses load their session code at its first use (15.7
 * before); a Mac's Helper loads browser and computer use besides, for its window.
 */
const MODULE_BYTES = 16_000_000
const START_MS = 1_500
const IDLE_TIMERS_PER_S = 1
const STRAY_FIRES = 3
/** 0 on 2026-12-06, on a Mac. Before the catalog stopped waiting for its own folders in the user root, its worker heard every write there: 37 events in its first 75 s, 42 to 87 in 90 s in the audit's runs. */
const FILE_EVENTS_PER_MINUTE = 6
/** Where an idle host's timers may be made: its jobs' own (`HostJobs`), and the watch of its loop while one runs. */
const IDLE_TIMERS = [/HostJobs\.(schedule|resume|every)/, /EventLoopWatch\.(schedule|watch|begin|check)/, /\(node\)/]

const result = await benchHeadlessHost({ runs: 5, settleS: 15, idleS: 30 })
console.log(describe(result))
const failures = []
const bytes = result.modules.settled.bytes
if (bytes > MODULE_BYTES) {
  const largest = Object.entries(result.modules.settled.hostDomains).slice(0, 5).map(([domain, each]) => `${domain} ${Math.round(each.bytes / 1024)} KB`)
  failures.push(`The headless host loads ${bytes.toLocaleString("en-US")} bytes of JavaScript by the time its start settles, past its ${MODULE_BYTES.toLocaleString("en-US")}. Find what joined it (a static import of something only some uses need: load it where it's used, as control/load.ts and the heavy packages do), or raise MODULE_BYTES in scripts/check-host-headless.mjs if every start needs it. Its largest domains: ${largest.join(", ")}.`)
}
if (result.start.warmMedianMs > START_MS)
  failures.push(`The headless host answered /health ${result.start.warmMedianMs} ms after its spawn (warm median), past its ${START_MS}. What it reads before it listens is packages/host/src/host-main.ts's static imports (check-host-start-set.mjs lists them).`)
const timers = Object.entries(result.idle.timers)
const fired = timers.reduce((total, [, count]) => total + count, 0) / result.idle.seconds
if (fired > IDLE_TIMERS_PER_S)
  failures.push(`The idle host ran ${fired.toFixed(2)} timers a second, past its ${IDLE_TIMERS_PER_S}: ${timers.slice(0, 5).map(([site, count]) => `${count}× ${site}`).join("; ")}. Recurring work goes through HostJobs.every with a demand it needs, so it runs only while someone is there for it.`)
const stray = timers.filter(([site, count]) => count > STRAY_FIRES && !IDLE_TIMERS.some((pattern) => pattern.test(site)))
if (stray.length)
  failures.push(`A timer outside the host's jobs fired again and again while it idled: ${stray.map(([site, count]) => `${count}× ${site}`).join("; ")}. Recurring work goes through HostJobs.every, named and paused while nothing it needs is on.`)
if (result.idle.fileEventsPerMinute > FILE_EVENTS_PER_MINUTE)
  failures.push(`The idle host's threads heard ${result.idle.fileEventsPerMinute} file events a minute, past its ${FILE_EVENTS_PER_MINUTE}: ${Object.entries(result.idle.fileEvents).slice(0, 5).map(([heard, count]) => `${count}× ${heard}`).join("; ")}. In an empty home only the host writes, so a watch is hearing the host's own files: watch only what can hold what it waits for (a folder Mako owns is made, not waited for in the folder above it).`)
for (const failure of failures) console.error(failure)
if (failures.length) process.exit(1)
console.log(`headless host: ${bytes.toLocaleString("en-US")} bytes of ${MODULE_BYTES.toLocaleString("en-US")} loaded, /health in ${result.start.warmMedianMs} ms of ${START_MS}, ${fired.toFixed(2)} idle timers a second of ${IDLE_TIMERS_PER_S}, ${result.idle.fileEventsPerMinute} file events a minute of ${FILE_EVENTS_PER_MINUTE}`)
