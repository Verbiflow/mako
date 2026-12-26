import { benchHeadlessHost, describe, WORKER_ENTRIES, workerGraphs } from "./bench-host-headless.mjs"
import { idleTimers } from "./lib/idle-timers.mjs"
import { changeGraphs, describeGrowth, GROWTH_LIMIT, growthBase, startGrowth } from "./lib/start-growth.mjs"

/**
 * What a headless host costs before anyone uses it, held to budgets: the twin of check-desk-start-set.mjs for the
 * host a Linux machine or a cloud machine runs as `mako-host`, with no window, no account and no harness
 * (`bench-host-headless.mjs` measures it). It fails when
 *
 * - one change adds `GROWTH_LIMIT` (150 KB) or more to the JavaScript the host's main thread has loaded once its start
 *   settles: a module the host needs only for some use (a desktop's, a harness's, a window's) joined what every start
 *   loads. The change is judged against the commit it started from, without building that commit
 *   (`lib/start-growth.mjs`): many small changes never fail, however much they add up to, where an absolute budget
 *   failed whichever ordinary change crossed it (16.022 MB in December 2026);
 * - its spawn to `/health`, the median of warm starts, passes `START_MS`;
 * - its loop, idle, runs more than `IDLE_TIMERS_PER_S` timers a second, or a timer outside its recurring jobs
 *   (`IDLE_TIMERS`: `HostJobs` and the watch on its loop while one runs) fires more than `STRAY_FIRES` times: a
 *   polling loop of its own. A one-off a start leaves (a helper's idle wait) fires once. The watch's checks while a
 *   job runs (`WATCH_RECHECK` in lib/idle-timers.mjs) are counted apart: they follow how long the job takes, and a slow runner made one
 *   job's 0.5 s read as 26 timers (run 48678330603); what they cost is held to `WORKING_S` instead;
 * - its named work, idle, stays open more than `WORKING_S` seconds of the window: a job that never settles, or one
 *   that waits on something slow, keeps the watch checking its loop 50 times a second;
 * - any of its threads, idle, hears more than `FILE_EVENTS_PER_MINUTE` file events: in an empty home nothing but the
 *   host writes, so a watch that hears something hears the host's own writes (the catalog's worker waited for a missing
 *   store by watching the user root, and heard every write to the files there);
 * - it holds more than `OPEN_FILES` descriptors, or its own memory (a Mac's physical footprint, Linux's PSS) passes
 *   `FOOTPRINT_MB`, once idle;
 * - a worker entry loads more JavaScript than its budget (`WORKER_BYTES`): each worker loads its own modules, and one
 *   that reached the host's whole graph to read a journal loaded it again each time one started.
 *
 * A runner's speed varies by several times between runs, so the start's budget is several times what CI measures and
 * fails only on a clear regression; the bytes and the timers are counts, the same on any machine.
 *
 *   node scripts/check-host-headless.mjs     needs a built checkout (`npm run build:electron`); the change is from
 *                                            where the branch left main, main's previous commit in CI, or
 *                                            MAKO_START_BASE=<commit>
 */
const START_MS = 1_500
/**
 * 9 to 11 timers in 30 s on main on 2026-12-10, by source: 0.30 to 0.37 a second. The failures that day were the watch's
 * checks (26 and 178 of them), not sources.
 */
const IDLE_TIMERS_PER_S = 1
/**
 * Seconds of the idle window named work may be open. 0.06 on main on 2026-12-10, 0.5 on a slow runner; a job that
 * stayed open the whole window would be 30.
 */
const WORKING_S = 5
const STRAY_FIRES = 3
/** 0 on 2026-12-06, on a Mac. Before the catalog stopped waiting for its own folders in the user root, its worker heard every write there: 37 events in its first 75 s, 42 to 87 in 90 s in the audit's runs. */
const FILE_EVENTS_PER_MINUTE = 6
/**
 * 58 and 59 on 2026-12-06, on a Mac: files, the socket, pipes, kqueues. A count, the same on a slow runner; twice it
 * fails on what holds a descriptor per thing it keeps (a journal's connection once held six: LiveJournal.sleep).
 */
const OPEN_FILES = 120
/**
 * 324 and 351 MB on 2026-12-06, on a Mac (its physical footprint; PSS on Linux). Memory doesn't follow a runner's speed;
 * half again over it fails on something the idle host started holding, not on the machine.
 */
const FOOTPRINT_MB = 520
/**
 * Each worker entry's JavaScript, about a tenth over what it loaded on 2026-12-06 (`workerGraphs`). The journal's three
 * (the listers a start runs, the retirement reader, the cold reader) loaded 3.9 MB each, 412 modules, while
 * `live-journal.ts` took three names from `@mako/sessions`' index: 1.67 MB once it took them from their own modules.
 */
const WORKER_BYTES = {
  "conversations/journal-list-worker.js": 1_850_000,
  "conversations/journal-retirement-worker.js": 1_850_000,
  "conversations/journal-reader-worker.js": 1_850_000,
  "conversations/journal-writer-worker.js": 950_000,
  "conversations/journal-reclaim-worker.js": 950_000,
  // A closed journal's backup or restore: the journal's reader with the records' HTTP client, 1.79 MB on 2026-12-18.
  "conversations/journal-backup-worker.js": 1_970_000,
  "conversations/journal-words-worker.js": 950_000,
  "threads/catalog-worker.js": 3_750_000,
  // The Thread index's file and its reader of the Thread store and journals: node:sqlite and zod, nothing of a package index.
  "threads/thread-index-worker.js": 950_000,
  "threads/thread-index-reader-worker.js": 950_000,
  "attribution/writer-main.js": 2_350_000,
  "attribution/journal-reader-worker.js": 1_380_000,
  "attribution/journal-collect-worker.js": 1_250_000,
  "attribution/journal-vacuum-worker.js": 950_000,
  "workspaces/snapshot-catalog-worker.js": 1_360_000,
  // The retention passes' tree walks: node:fs, zod and two of the host's base modules.
  "workspaces/tree-walk-worker.js": 950_000,
  // Settings › Maintenance's walk where there is no `du` (Windows): node:fs and zod.
  "usage/storage-measure-worker.js": 950_000,
  "base/file-lock-worker.js": 950_000,
  "control/preview-frames-worker.js": 990_000,
  "harnesses/codex/question-worker.js": 990_000,
  "harnesses/claude/approval-settings-worker.js": 2_750_000,
  "harnesses/cursor/sdk/checkpoint-collector-worker.js": 1_420_000,
  "harnesses/opencode/agent-worker.js": 960_000,
  "harnesses/opencode/resume-worker.js": 960_000,
  // Every harness's usage reader (`usageHarnesses`), so the harnesses' whole registry: it runs while Settings › Usage
  // reads and ends 30 s after.
  "usage-worker.js": 13_100_000,
}
/** Where an idle host's timers may be made: its jobs' own (`HostJobs`), and the watch of its loop while one runs. */
const IDLE_TIMERS = [/HostJobs\.(schedule|resume|every)/, /EventLoopWatch\.(schedule|watch|begin|check)/, /\(node\)/]

const result = await benchHeadlessHost({ runs: 5, settleS: 15, idleS: 30 })
console.log(describe(result))
const failures = []
const bytes = result.modules.settled.bytes
const repo = new URL("..", import.meta.url).pathname.replace(/\/$/, "")
const base = growthBase(repo)
let growthLine
if (!base) {
  // CI checks out main's previous commit beside this one (`fetch-depth: 2`); a check there without it judges nothing.
  if (process.env.GITHUB_ACTIONS) failures.push("The change's starting commit isn't in this checkout, so what it added to the start can't be told: check out main's previous commit too (fetch-depth: 2), or name it in MAKO_START_BASE.")
  else growthLine = "no starting commit to judge the change against"
} else {
  const graphs = changeGraphs(repo, result, base)
  const growth = startGrowth(graphs)
  growthLine = `${growth.added >= 0 ? "+" : ""}${Math.round(growth.added / 1024)} KB since ${base.slice(0, 10)} of ${Math.round(GROWTH_LIMIT / 1024)} KB`
  if (growth.fails) failures.push(describeGrowth(growth, base))
}
if (result.start.warmMedianMs > START_MS)
  failures.push(`The headless host answered /health ${result.start.warmMedianMs} ms after its spawn (warm median), past its ${START_MS}. What it reads before it listens is packages/host/src/host-main.ts's static imports (check-host-start-set.mjs lists them).`)
const timers = Object.entries(result.idle.timers)
const { sources, perSecond: fired, workingS: working, resolutionMs } = idleTimers(result.idle)
const jobs = Object.entries(result.idle.jobs).map(([name, runs]) => `${runs}× ${name}`).join(", ") || "none"
if (fired > IDLE_TIMERS_PER_S)
  failures.push(`The idle host ran ${fired.toFixed(2)} timers a second, past its ${IDLE_TIMERS_PER_S}: ${sources.slice(0, 5).map(([site, count]) => `${count}× ${site}`).join("; ")}. Jobs that ran: ${jobs}. Recurring work goes through HostJobs.every with a demand it needs, so it runs only while someone is there for it.`)
if (working > WORKING_S)
  failures.push(`The idle host's named work was open ${working} s of its ${result.idle.seconds} s idle window, past its ${WORKING_S} (the loop's watch checks every ${resolutionMs} ms while it is). Jobs that ran: ${jobs}; named work begun: ${Object.entries(result.idle.work.opened).map(([label, count]) => `${count}× ${label}`).join(", ") || "none"}, open at its end: ${result.idle.work.open.join(", ") || "none"}. A job's run ends when its work does: one that waits on something slow says so with a timeout, and one with nothing to do returns.`)
const stray = timers.filter(([site, count]) => count > STRAY_FIRES && !IDLE_TIMERS.some((pattern) => pattern.test(site)))
if (stray.length)
  failures.push(`A timer outside the host's jobs fired again and again while it idled: ${stray.map(([site, count]) => `${count}× ${site}`).join("; ")}. Recurring work goes through HostJobs.every, named and paused while nothing it needs is on.`)
if (result.idle.fileEventsPerMinute > FILE_EVENTS_PER_MINUTE)
  failures.push(`The idle host's threads heard ${result.idle.fileEventsPerMinute} file events a minute, past its ${FILE_EVENTS_PER_MINUTE}: ${Object.entries(result.idle.fileEvents).slice(0, 5).map(([heard, count]) => `${count}× ${heard}`).join("; ")}. In an empty home only the host writes, so a watch is hearing the host's own files: watch only what can hold what it waits for (a folder Mako owns is made, not waited for in the folder above it).`)
if (result.handles.total > OPEN_FILES)
  failures.push(`The idle host held ${result.handles.total} descriptors, past its ${OPEN_FILES}: ${Object.entries(result.handles.kinds).map(([kind, count]) => `${kind} ${count}`).join(", ")}. Something keeps a file, socket or pipe open that nothing at rest uses (a journal's connection closes at rest: LiveJournal.sleep).`)
if (result.children.ownMb !== undefined && result.children.ownMb > FOOTPRINT_MB)
  failures.push(`The idle host's own memory was ${result.children.ownMb} MB, past its ${FOOTPRINT_MB} MB (heap ${result.memory.idle.heapUsed} MB of rss ${result.memory.idle.rss} MB). bench:host-headless --json writes its regions (a Mac's vmmap) to tell the heap from malloc and code.`)
const unbudgeted = WORKER_ENTRIES.filter((entry) => !(entry in WORKER_BYTES))
if (unbudgeted.length || Object.keys(WORKER_BYTES).length !== WORKER_ENTRIES.length)
  failures.push(`Every worker entry the bench measures (WORKER_ENTRIES) has a budget in WORKER_BYTES, and only those: ${unbudgeted.join(", ") || "a budget names an entry the bench doesn't list"}.`)
const workers = await workerGraphs(Object.keys(WORKER_BYTES))
for (const [entry, graph] of Object.entries(workers)) {
  console.log(`worker ${entry}: ${graph.modules} modules, ${graph.bytes.toLocaleString("en-US")} bytes of ${WORKER_BYTES[entry].toLocaleString("en-US")}`)
  if (graph.bytes > WORKER_BYTES[entry])
    failures.push(`The worker ${entry} loads ${graph.bytes.toLocaleString("en-US")} bytes of JavaScript (${graph.modules} modules), past its ${WORKER_BYTES[entry].toLocaleString("en-US")}: ${Object.entries(graph.owners).slice(0, 5).map(([owner, each]) => `${owner} ${Math.round(each.bytes / 1024)} KB`).join(", ")}. Import what the worker uses from its own module, not a package's index (\`@mako/sessions\` loads the whole package), or raise its budget in scripts/check-host-headless.mjs if it needs it.`)
}
for (const failure of failures) console.error(failure)
if (failures.length) process.exit(1)
console.log(`headless host: ${bytes.toLocaleString("en-US")} bytes loaded (${growthLine}), /health in ${result.start.warmMedianMs} ms of ${START_MS}, ${fired.toFixed(2)} idle timers a second of ${IDLE_TIMERS_PER_S}, ${working} s working of ${WORKING_S}, ${result.idle.fileEventsPerMinute} file events a minute of ${FILE_EVENTS_PER_MINUTE}, ${result.handles.total} descriptors of ${OPEN_FILES}, ${result.children.ownMb} MB of ${FOOTPRINT_MB}`)
