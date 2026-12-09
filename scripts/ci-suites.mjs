import { runSuite } from "./lib/run-suite.mjs"
import { appendFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { softwareGlElectron } from "./lib/electron-software-gl.mjs"

/**
 * The npm test scripts that draw a window: every suite in turn however the last went, so one run shows all that fail,
 * each once, with no second try. The ones that need no window run in the pull request gate on Linux (`ci-gate.mjs`);
 * these run on every push to main and on a pull request that touches what they draw (`ci-changes.mjs`). A script that
 * needs a person's sign-in, a window or a real harness isn't here: `test:shared-runtime` reads the Devin CLI,
 * `test:opencode-native-forms` runs a real OpenCode, and `test:simulators-ui` draws with Chrome, none of which works
 * on this runner.
 *
 * Left out though they pass: `test:acp-registry`, `test:cursor-fork`, `test:model-connections-live`,
 * `test:native-authoring-live` and `test:native-routing-cursor` skip their real part without a sign-in or a local
 * model, so a pass here would prove less than it reads. `test:full-access-never-asks`, `test:full-access-questions`,
 * `test:grok-modes-live` and `test:native-routing-live` skip theirs here, with no harness CLIs on this runner.
 * `test:control-api-e2e` and `test:cloud-archive-ui` each failed one run in four.
 *
 * The Mac runner's screen is 1024×768 and it asks for reduced motion; a UI test sizes its window and turns motion on
 * itself (`lib/test-window.mjs`), or its window is cut to the screen and its marks stand still. Not here yet, each
 * for a reason of its own: `test:live-refresh`'s page fails as Vite bundles its dependencies again
 * while it loads; `test:terminal-live-ui` timed out waiting for both terminals' output in one run of six.
 *
 * Each suite is `[seconds, script, where]`: its time on a macos-15 runner when it was added, and where it runs. The shards
 * are sized, longest first onto the lightest, by each part's median as CI last measured it on the runner it runs on
 * (`scripts/ci-suites-times.json`, `--learn`); the seconds here count only for a part with no measurement yet. Sized
 * by these seconds alone, the estimates had drifted up to three times short (cloud-start-ui 92 s against 42) and the
 * pull request's two slowest Macs ran 300 s of suites where the rest ran 200 (2026-12-08).
 * - `MAC`: on a Mac, for every pull request that reaches the UI and on main.
 * - `LINUX`: on Linux under Xvfb for a pull request, on a Mac on main: it passed both of two runs there (#1787) and
 *   again in #1792, in about the time a Mac takes. The rest fail there on what a Mac does otherwise (⌘ rather than
 *   Ctrl, "this Mac", a frame's timing in software GL, a touch), or pass four to eight times slower (shiver-card-ui
 *   317 s against 70). A Linux runner starts in seconds and there are hundreds; the
 *   org's Macs are 50. On 2026-12-08 every Mac suite ran on Linux twice, on GitHub's ubuntu-24.04 runner and on a
 *   32-core EC2 machine (docs/ci-runners.md): the 38 that passed both, whose every part took 150 s or less there and
 *   whose checks run there rather than skip (window-cover's helper is the Mac's alone), moved here. Their Linux seconds
 *   are that run's. The 46 that failed both, and those that passed slower than that (session-picker-ui,
 *   orch-ui, image-markup-ui), stay on the Mac.
 * - `MAIN`: on main alone, on a Mac. In the four weeks to 2026-12-04 it failed no pull request, or one, while it took
 *   20 s or more; main still runs it after every merge.
 * - `MOVES`: on a Mac for a pull request that moves a Thread or names its place (`ci-changes.mjs`'s `moves`), in a job of
 *   its own (`--moves`), and on main.
 * - `NIGHTLY` (below): once a night on main's newest commit (`nightly-suites.yml`), on a Mac, and on no push.
 * - `SMOKE` (below): eight kept suites' core flows, each with `MAKO_UI_SMOKE=1`, once on a pull request that reaches
 *   the UI, on one Mac with every page's CPU slowed four times (`suites-slow`, `--smoke 1 1`, `MAKO_UI_CPU_THROTTLE=4`).
 * Every suite presses as a person does, through `press` in `lib/test-window.mjs`, which fails a press whose target
 * moved between aim and press, and waits on what it means rather than a fixed time (`check-ui-sleeps.mjs`, in lint):
 * the audit of December 2026 found the suites' real catches were mostly layout shifts under a click and races on a
 * slow runner.
 * Cut on 2026-12-08, with what of each was worth keeping moved to the gate (the pull request says where): twelve
 * suites that failed 83 times in the three weeks before and caught no change that broke anything, transcript-rows-ui,
 * composer-edges-ui, animations-ui, preview-recovery-ui, apex-adopt-ui, background-work-ui, surfaces-ui,
 * diff-comments-ui, prose-settle-ui, quote-reply-ui and apex-route-ui; the desk's performance counts are main's
 * `desk-performance` report, which fails nothing.
 * A suite chained of several scripts (`a && b`) is taken apart, its parts sharing its seconds until measured, so one
 * long chain spreads over shards and fails part by part.
 *
 *   node scripts/ci-suites.mjs [--linux] [--pr [--moves] | --nightly | --smoke] <shard> <shards>    what CI runs, shards counted from 1
 *   node scripts/ci-suites.mjs [--linux] [--pr [--moves] | --nightly | --smoke] --plan <shards> [--commands]   each shard's parts and estimated seconds
 *   node scripts/ci-suites.mjs [--linux] --learn < logs    CI jobs' logs in, the times file out with each part's median
 *       on that runner (Mac's, or Linux's with --linux), from every "passed|FAILED: <part> in <n> s" line read
 */
const MAC = "mac"
const LINUX = "linux"
const MAIN = "main"
const MOVES = "moves"
const SUITES = [
  // Main alone until 2026-12-08, where it caught two changes that broke a move: now on the pull requests that reach one.
  [150, "test:moves-ui", MOVES],
  // Caught a change on two or more pull requests that the gate passed.
  [211, "test:limit-notice-ui", MAC],
  [195, "test:follow-ui", MAC],
  [170, "test:rail-ui", MAC],
  [180, "test:lazy-pieces-ui", LINUX],
  [91, "test:account-devices-ui", MAC],
  [84, "test:agent-ask-ui", MAC],
  [71, "test:cloud-turn-on-ui", MAC],
  [73, "test:phone-scroll-ui", MAC],
  [83, "test:inbox-ui", MAC],
  [64, "test:fin-transitions-ui", LINUX],
  [43, "test:workspace-ui", MAC],
  [49, "test:side-rail-ui", MAC],
  [40, "test:account-threads-ui", LINUX],
  [23, "test:apex-folders-ui", MAC],
  // Its hidden window's capture timed out on every mac-host gate run (GPU or software, hidden or shown), while the
  // hidden windows of the UI suites here capture on the same macos-15 image.
  [20, "test:desk-browser-electron", MAC],
  [93, "test:shiver-card-ui", MAC],
  [16, "test:fin-counts-ui", LINUX],
  // Under 20 s, or too new to have a record, so they stay at review.
  [30, "test:queued-edit-ui", LINUX],
  [25, "test:search-keys-ui", MAC],
  [18, "test:mend-ui", LINUX],
  [22, "test:fin-view-keeps-ui", MAC],
  [20, "test:ask-steps-ui", MAC],
  [10, "test:model-connections-ui", MAC],
  [8, "test:terminal-ui", MAC],
  [15, "test:shell-run-ui", LINUX],
  [8, "test:fins-fresh-on-return-ui", MAC],
  [12, "test:recipe-approval-ui", LINUX],
  // Quarantined on main until 2026-12-09, and each failure there was the product's. page-fit-ui (13 main commits, 6
  // pull requests): a frame that chased its own page (#1465), took a height from a page not laid out yet (#1670), or
  // listened for its page only after paint (#1811). checkpoints-ui (red on main from #1754 to #1802): the composer's
  // late read of the hand-off settings dropped a held Thread's notice and its project's switch. Neither failed on main
  // in the 119 runs since. On Linux page-fit-ui failed one run of three: it judged the frame by its last sampled
  // height, a second old, not the one it held as the watch ended. Read then, it passed ten of ten there, and
  // checkpoints-ui eight of eight.
  [88, "test:page-fit-ui", LINUX],
  [42, "test:checkpoints-ui", LINUX],
  [42, "test:cloud-start-ui", MAC],
  [44, "test:question-card-ui", LINUX],
  [20, "test:fin-pips-ui", LINUX],
  [17, "test:agent-load-ui", LINUX],
  // Drawn with ⌘ chords and a finger's touches, as the desk and a phone take them.
  [25, "test:image-markup-ui", MAC],
  // A desk window under another app's of its own size hears it's covered, through the Mac helper.
  [15, "test:window-cover", MAC],
  [40, "test:fin-decision-ui", LINUX],
  [20, "test:page-assets-ui", MAC],
  [19, "test:browser-settings-ui", LINUX],
  [9, "test:internal-review-ui", LINUX],
  [8, "test:grok-trust-ui", LINUX],
  // What a failed check says in the log: the script that threw, the page's error and stack, its console.
  [4, "test:ui-failure-evidence", LINUX],
  // Run by no CI job until 2026-12-06, and several had rotted unseen (a check's words, a row's size, a selector #337
  // took away): each passed alone on a Mac, its seconds from there.
  [57, "test:phone-open-ui", MAC],
  [22, "test:web-desk-ui", MAC],
  [15, "test:apex-dialog-ui", LINUX],
  [22, "test:apex-proposal-ui", LINUX],
  [6, "test:apex-suggestions-ui", LINUX],
  [14, "test:automation-routing-ui", LINUX],
  [5, "test:led-apex-notes-ui", LINUX],
  [10, "test:rail-health-ui", MAC],
  [25, "test:session-picker-ui", MAC],
  [5, "test:rail-focus-ui", LINUX],
  [5, "test:line-comments-ui", LINUX],
  [17, "test:continue-checkpoint-ui", LINUX],
  [30, "test:account-kinds-ui", LINUX],
  [21, "test:application-ui", MAC],
  [26, "test:folder-hold-ui", LINUX],
  [43, "test:palette-ui", MAC],
  [37, "test:phone-rail-ui", MAC],
  [20, "test:project-settings-ui", LINUX],
  [19, "test:prompt-suggestions-ui", LINUX],
  // Rotted unseen until 2026-12-06: a folded Apex hangs no Fins since #1444, and needs-you never unfolded it; a stopped
  // turn's words fold behind its stopped line since #1024, and its fixture's entries were the shape from before Entry
  // (2b5bdbe4c8); a sent message is held near the top since #1022, a fork's parent's turns above it, out of view.
  [10, "test:needs-you-ui", LINUX],
  // Out of CI until 2026-12-07: it read the rail as #338 drew it, the Fins that need the person alone under their Apex;
  // an opened Apex hangs its open Fins since #1444, and the runner's window was cut before atSize.
  [45, "test:orch-ui", MAC],
  // Passed on this Mac and not on the runner until each was fixed for it: the mock sent the proposing Thread's
  // ask before a slow page had read the boot; the cloud desk and app setup windows were cut to the runner's screen,
  // and pressed what hadn't drawn or held still yet; git-ui pressed a file's More while Review's stream, just
  // scrolled, took no pointer; the web's authorship choice was pressed while it was still read, and the desktop's
  // before Settings had scrolled its group into place. Each loads from the job's dev server. Seconds from eight runner
  // runs each.
  [120, "test:commit-authorship-ui", MAC],
  [40, "test:automations-ui", LINUX],
  [40, "test:cloud-desk-ui", MAC],
  [30, "test:app-setup-ui", MAC],
  [25, "test:git-ui", MAC],
  // Each passed here but not on the runner until it asked for motion, sized its window past the runner's screen and
  // said the step it was on when stopped: the notices waited on animations reduced motion held still, and hung there
  // with no word; the phone's flick read the runner's pauses between its touches as a slow finger.
  [10, "test:recovery-notice-ui", LINUX],
  [41, "test:machine-notice-ui", MAC],
  [36, "test:phone-composer-ui", MAC],
  [32, "test:apex-handoff-ui", LINUX],
  // Left out of the above as over a minute on this Mac (65 to 82 s), which was each compiling its pages cold in a Vite
  // server of its own. On the runner, from the job's shared server (`ui-vite.mjs`, which stage-panes and turn-wait
  // didn't use), they took the seconds here (runs 47685433796 and 47710466322).
  [32, "test:project-variables-ui", LINUX],
  [8, "test:pulls-ui", LINUX],
  // Left out until the composer kept its own undo (2026-12-06): ⌘Z did nothing after a pasted chip.
  [20, "test:clipboard-ui", MAC],
  [20, "test:composer-undo-ui", MAC],
  // Settings › Fins' cloud spend a day (2026-12-07): a short check, by its time on this Mac.
  [15, "test:cloud-spend-ui", LINUX],
  // No failure on a pull request in four weeks, or one, at 20 s or more.
  [41, "test:placed-fin-ui", MAIN],
  [39, "test:settings-rows-ui", MAIN],
  [36, "test:open-project-ui", MAIN],
  [30, "test:approval-answer-ui", MAIN],
  [30, "test:model-picker-ui", MAIN],
  [29, "test:sync-status-ui", MAIN],
  [25, "test:run-out-ui", MAIN],
  [23, "test:appshot-ui", MAIN],
  [23, "test:cloud-machine-ui", MAIN],
  [22, "test:provider-ui", MAIN],
]
/**
 * Moved to the nightly run on 2026-12-08: suites that caught no change that broke anything in the audit's three weeks
 * and aren't worth a Mac on every pull request, or after every merge, but still draw what no other test does. Each runs
 * where `SUITES` says only once a night. Review on 2027-01-05: delete every suite here that has still caught nothing by
 * then (a nightly failure that was a real regression, not the test's own timing), and move back to pull requests one
 * that caught something a pull request should have.
 */
const NIGHTLY = new Set([
  "test:account-threads-ui", "test:agent-load-ui", "test:approval-answer-ui", "test:appshot-ui", "test:automations-ui",
  "test:cloud-desk-ui", "test:cloud-machine-ui", "test:cloud-start-ui", "test:continue-checkpoint-ui",
  "test:desk-browser-electron", "test:folder-hold-ui", "test:git-ui", "test:grok-trust-ui", "test:image-markup-ui",
  "test:internal-review-ui", "test:line-comments-ui", "test:machine-notice-ui", "test:mend-ui", "test:model-picker-ui",
  "test:page-assets-ui", "test:prompt-suggestions-ui", "test:pulls-ui", "test:recipe-approval-ui",
  "test:recovery-notice-ui", "test:shell-run-ui", "test:terminal-ui", "test:ui-failure-evidence", "test:window-cover",
])

/**
 * The smoke set (`--smoke`): one core flow of eight kept suites, each run with `MAKO_UI_SMOKE=1`, which a suite reads to
 * run that flow alone. CI runs it once on a pull request that reaches the UI, on one Mac with every page's CPU slowed
 * four times (`MAKO_UI_CPU_THROTTLE`, `suites-slow`): a check that holds only on a quick page fails there, at review,
 * rather than once a week on main. Each is `[seconds, part]`, the part as `parts` names it, its seconds twice what
 * it took slowed on a developer's Mac (89 s for all eight, 2026-12-08), as a runner is slower.
 */
const SMOKE = [
  // A Thread moved to the cloud and brought back.
  [30, "test:moves-ui"],
  // A Thread opened from the phone's list paints its newest turn with no blank frame.
  [20, "test:phone-open-ui"],
  // The draft set aside for a queued edit comes back exactly.
  [15, "test:queued-edit-ui"],
  // A burst of reports keeps the newest turn in view; a reader who's up stays put.
  [30, "test:follow-ui"],
  // A Thread a limit holds gets one card, and its one click reaches the host.
  [25, "test:limit-notice-ui: scripts/test-limit-notice-ui.mjs"],
  // The Inbox counts what needs the person, and an answer there counts one fewer everywhere.
  [15, "test:inbox-ui"],
  // An inline page settles at one height.
  [15, "test:page-fit-ui"],
  // Nothing is blank while its code loads.
  [20, "test:lazy-pieces-ui"],
]

/** Past this a suite has hung: the slowest here takes about 4 minutes on a Mac at load 15. */
const SUITE_MS = 20 * 60_000
/** So has one that says nothing for this long, which needn't wait out the rest. */
const QUIET_MS = 5 * 60_000

const args = process.argv.slice(2)
const linux = args.includes("--linux")
const pr = args.includes("--pr")
const nightly = args.includes("--nightly")
const moves = args.includes("--moves")
const smoke = args.includes("--smoke")
const [mode] = args.filter((arg) => !arg.startsWith("--") || arg === "--plan" || arg === "--learn")
const numbers = args.filter((arg) => /^\d+$/.test(arg)).map(Number)

/**
 * What this job runs: on a pull request the Mac's or Linux's share, after a merge every suite but the nightly ones on
 * the Mac, and at night those alone.
 */
const where = ([, suite, place]) => {
  if (linux && !pr) return false
  if (nightly) return NIGHTLY.has(suite)
  if (moves) return place === MOVES
  if (NIGHTLY.has(suite)) return false
  return pr ? place === (linux ? LINUX : MAC) : true
}
const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts

/** Each part of a chained suite as a Mac measured it (#1792's run), where it isn't its suite's share. */
const PART_SECONDS = {
  "test:limit-notice-ui: node_modules/.tmp/test-shiver-limit-ui.mjs": 1,
  "test:limit-notice-ui: scripts/test-limit-notice-ui.mjs": 210,
  "test:rail-ui: scripts/test-rail-ui.mjs": 24,
  "test:rail-ui: scripts/test-rail-calm-ui.mjs": 34,
  "test:rail-ui: scripts/test-rail-stable-ui.mjs": 57,
  "test:rail-ui: scripts/test-kept-session-ui.mjs": 17,
  "test:rail-ui: scripts/test-versions-ui.mjs": 44,
  "test:rail-ui: scripts/test-store-formats-ui.mjs": 27,
  "test:account-devices-ui: scripts/test-account-devices-ui.mjs": 63,
  "test:account-devices-ui: scripts/test-web-devices-ui.mjs": 46,
  "test:agent-ask-ui: scripts/test-agent-ask-ui.mjs": 89,
  "test:agent-ask-ui: scripts/test-agent-ask-ui.mjs --warm-server": 68,
  "test:desk-browser-electron: electron scripts/test-desk-browser-electron.mjs": 49,
}

/**
 * Parts run as several, by a suite's name or a chained part's, each with the variable its test reads to run its share,
 * and its seconds on a Mac: follow-ui took 209 s whole, the limit notice 202 and lazy-pieces 180.
 */
const SPLITS = {
  "test:follow-ui": [[85, "MAKO_FOLLOW_PART=desk"], [104, "MAKO_FOLLOW_PART=rest"], [21, "MAKO_FOLLOW_PART=long"]],
  "test:limit-notice-ui: scripts/test-limit-notice-ui.mjs": [[58, "MAKO_LIMIT_NOTICE_PART=first"], [58, "MAKO_LIMIT_NOTICE_PART=middle"], [90, "MAKO_LIMIT_NOTICE_PART=later"]],
  "test:lazy-pieces-ui": [[94, "MAKO_LAZY_PART=1"], [29, "MAKO_LAZY_PART=2"], [58, "MAKO_LAZY_PART=3"]],
}

/** `unit` as the parts `SPLITS` makes of it, each its shell command with its variable exported first. */
function split(unit) {
  const ways = SPLITS[unit.name]
  if (!ways) return [unit]
  const [file, rest] = unit.command
  const shell = file === "npm" ? `npm run -s ${rest.at(-1)}` : rest[1]
  return ways.map(([seconds, env]) => ({ seconds, name: `${unit.name}: ${env}`, command: ["bash", ["-c", `export ${env} && ${shell}`]] }))
}

/** A suite as the parts its npm script chains, each run as npm would; a build or bundle stays with the run after it. */
function parts([seconds, suite]) {
  const body = scripts[suite]
  if (!body?.includes(" && ")) return [{ seconds, name: suite, command: ["npm", ["run", "-s", suite]] }]
  const units = []
  let bundle = ""
  for (const part of body.split(" && ")) {
    // A build or bundle goes with the part after it, which can land in another shard: desk-browser-electron's test ran
    // in one shard and its `build:electron` in another.
    if (/^(esbuild |npm run (-s )?build[\w:-]*$|tsgo )/.test(part)) bundle += `${part} && `
    else {
      units.push({ name: `${suite}: ${part.replace(/^node (?:--\S+ )*/, "")}`, command: ["bash", ["-c", `export PATH="$PWD/node_modules/.bin:$PATH" && ${bundle}${part}`]] })
      bundle = ""
    }
  }
  return units.map((unit) => ({ ...unit, seconds: PART_SECONDS[unit.name] ?? Math.max(1, Math.round(seconds / units.length)) }))
}

/** `units` in `count` shards, longest first onto the lightest, each shard in the units' own order. */
function shards(units, count) {
  const load = Array.from({ length: count }, () => ({ seconds: 0, picked: [] }))
  units.map((unit, index) => ({ unit, index })).sort((a, b) => b.unit.seconds - a.unit.seconds || a.index - b.index).forEach(({ unit, index }) => {
    const lightest = load.reduce((best, each) => (each.seconds < best.seconds ? each : best))
    lightest.seconds += unit.seconds
    lightest.picked.push(index)
  })
  return load.map(({ seconds, picked }) => ({ seconds, units: picked.sort((a, b) => a - b).map((index) => units[index]) }))
}

/** Each part's median seconds on CI's Mac and Linux runners (`--learn`), where it was measured. */
const TIMES_FILE = new URL("./ci-suites-times.json", import.meta.url)
const MEASURED = JSON.parse(readFileSync(TIMES_FILE, "utf8"))
/** The runner this job's parts run on: Linux's for `--linux`, a Mac's otherwise (main runs every suite on a Mac). */
const runner = linux ? "linux" : "mac"

if (mode === "--learn") {
  const seen = {}
  for (const [, name, seconds] of readFileSync(0, "utf8").matchAll(/(?:passed|FAILED): (test:.+) in (\d+) s$/gm)) (seen[name] ??= []).push(Number(seconds))
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const learned = { ...MEASURED[runner], ...Object.fromEntries(Object.entries(seen).map(([name, values]) => [name, median(values)])) }
  const next = { ...MEASURED, [runner]: Object.fromEntries(Object.entries(learned).sort(([a], [b]) => a.localeCompare(b))) }
  console.log(JSON.stringify(next, null, 2))
  process.exit(0)
}

const unknown = [...NIGHTLY].filter((suite) => !SUITES.some(([, name]) => name === suite))
if (unknown.length) throw new Error(`NIGHTLY names suites SUITES doesn't hold: ${unknown.join(", ")}`)
/** The smoke set's parts, each its suite's part as CI runs it with `MAKO_UI_SMOKE=1` exported first. */
function smokeUnits() {
  return SMOKE.map(([seconds, name]) => {
    const suite = name.split(": ")[0]
    const unit = parts([seconds, suite]).find((each) => each.name === name)
    if (!unit) throw new Error(`SMOKE names ${name}, which no suite in package.json runs`)
    const [file, rest] = unit.command
    const shell = file === "npm" ? `npm run -s ${rest.at(-1)}` : rest[1]
    return { seconds, name: `${name} (smoke)`, command: ["bash", ["-c", `export MAKO_UI_SMOKE=1 && ${shell}`]] }
  })
}
const units = smoke ? smokeUnits() : SUITES.filter(where).flatMap(parts).flatMap(split)
  .map((unit) => (MEASURED[runner]?.[unit.name] === undefined ? unit : { ...unit, seconds: MEASURED[runner][unit.name] }))
if (mode === "--plan") {
  shards(units, numbers[0]).forEach(({ seconds, units: picked }, at) => console.log(`shard ${at + 1}: ${seconds} s\n    ${picked.map((unit) => `${unit.seconds} ${unit.name}${args.includes("--commands") ? ` (${unit.command.flat().join(" ")})` : ""}`).join("\n    ")}`))
  process.exit(0)
}
const [shard, count] = numbers
if (!Number.isInteger(shard) || !Number.isInteger(count) || shard < 1 || shard > count) {
  console.error("Use: node scripts/ci-suites.mjs [--linux] [--pr [--moves] | --nightly | --smoke] <shard> <shards>, [--linux] [--pr [--moves] | --nightly | --smoke] --plan <shards>, or [--linux] --learn < logs")
  process.exit(2)
}

// On Linux every Electron a suite starts composites in software from the start, as the gate's do (`electron-software-gl.mjs`).
if (process.platform === "linux") process.env.ELECTRON_OVERRIDE_DIST_PATH = softwareGlElectron(join(process.env.RUNNER_TEMP ?? tmpdir(), "mako-electron-software-gl"))
const run = ({ command: [file, rest] }) => runSuite(file, rest, { limitMs: SUITE_MS, quietMs: QUIET_MS })

const results = []
for (const unit of shards(units, count)[shard - 1].units) {
  const suite = unit.name
  console.log(`::group::${suite}`)
  const began = Date.now()
  const code = await run(unit)
  console.log("::endgroup::")
  const seconds = Math.round((Date.now() - began) / 1000)
  console.log(`${code === 0 ? "passed" : "FAILED"}: ${suite} in ${seconds} s`)
  results.push({ suite, code, seconds })
}

const failed = results.filter(({ code }) => code !== 0)
const lines = [
  `### ${nightly ? "nightly " : smoke ? "smoke " : ""}suites${linux ? " on Linux" : ""}${process.env.MAKO_UI_CPU_THROTTLE ? `, CPU slowed ${process.env.MAKO_UI_CPU_THROTTLE}×` : ""}, shard ${shard} of ${count}: ${failed.length ? `${failed.length} failed` : "passed"}`,
  "",
  "| suite | exit | seconds |",
  "|---|---|---|",
  ...results.map(({ suite, code, seconds }) => `| ${suite} | ${code ?? "none"} | ${seconds} |`),
]
console.log(lines.join("\n"))
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`)
process.exit(failed.length ? 1 : 0)
