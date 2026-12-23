import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * npm run bench:desk-start -- <Mako.app | Mako.exe | mako> [--runs 4] [--json <file>] [--check]
 *
 * How long a packaged Mako takes from its launch to a desk the person can see and use, on a profile of its own
 * (`lib/packaged-app.mjs`: its own data root, home and mock keychain; the person's Mako is never reached). The first
 * run is a first launch: no copy of the last desk, no compiled code cached. Each run after is a relaunch of the same
 * profile after a full quit, host included, as the person reopens Mako.
 *
 * Every time is from the launch, read back from the window once it's up (`performance.timeOrigin` and the marks
 * `src/main.tsx`, `src/desk-snapshot-entry.ts` and `desk-snapshot-release.ts` make) and from the host's log:
 *   page         the window's document began loading
 *   painted      its first contentful paint: the last desk's copy on a relaunch
 *   copy         the last desk's copy was put up (relaunch only)
 *   script       the desk's own code began to run
 *   loaded       the desk's code had loaded, before its first render
 *   boot         the window had the host's answer to its boot (main had it at "main booted")
 *   drawn        the live desk drew what the copy showed: usable
 *   host         the host's process logged its start
 *   core         the host's core domain had loaded
 *   process, main …  the desktop's process began, and its own steps (`electron/launch-steps.ts`)
 *
 * `--check` fails when a relaunch's median paint or drawn time is over its budget for this OS (`BUDGETS`). A hidden
 * window on Windows reports no first contentful paint, and there the copy's time stands for it.
 */
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "4" },
    json: { type: "string" },
    check: { type: "boolean", default: false },
  },
})

/**
 * What a relaunch may take, per OS, in ms from the launch. Measured on loaded machines (see
 * docs/renderer-loading.md, "How fast a desk starts"); raise one only with the measured reason here.
 */
const BUDGETS = {
  darwin: { painted: 1_000, drawn: 3_000 },
  win32: { painted: 1_500, drawn: 4_000 },
  linux: { painted: 1_000, drawn: 3_000 },
}

const target = positionals[0]
if (!target) throw new Error("Pass the packaged app: Mako.app on macOS, Mako.exe on Windows, the mako binary on Linux")
const app = resolve(target)
const executable = process.platform === "darwin" && app.endsWith(".app") ? join(app, "Contents", "MacOS", "Mako") : app
if (!existsSync(executable)) throw new Error(`No packaged Mako at ${executable}`)

const root = testScratch("mako-desk-start-")
const workspace = join(root, "workspace")
mkdirSync(workspace, { recursive: true })
// A home of its own with nothing in it: a launch is timed as a first install's, signed in nowhere, and nothing of the
// person's (their sign-ins, harness sessions or keychain) is copied or read.
const home = join(root, "home")
for (const folder of [["AppData", "Roaming"], ["AppData", "Local"], [".config"], [".local", "share"], [".local", "state"], [".cache"]]) mkdirSync(join(home, ...folder), { recursive: true })
const env = {
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "AppData", "Roaming"),
  LOCALAPPDATA: join(home, "AppData", "Local"),
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_STATE_HOME: join(home, ".local", "state"),
  XDG_CACHE_HOME: join(home, ".cache"),
  MAKO_TELEMETRY: "off",
}
// On Windows a host publishes its pipe and the pipe's secret under LOCALAPPDATA (`transport/pipe.ts`): this process
// reads them from the same scratch folder the package was given, or it never finds the profile's host.
if (process.platform === "win32") process.env.LOCALAPPDATA = env.LOCALAPPDATA
// Hidden: the window draws and is timed as a shown one, without coming up over the person's own.
const packaged = new PackagedApp({ executable, root, workspace, env, args: ["--background"] })

const MARKS = { "mako:snapshot": "copy", "mako:desk-script": "script", "mako:desk-loaded": "loaded", "mako:boot": "boot", "mako:desk-drawn": "drawn" }

/** The window's own timeline, as ms after `launchedAt`. */
async function windowTimeline(launchedAt) {
  const read = () => packaged.evaluate(`JSON.stringify({
    origin: performance.timeOrigin,
    paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    marks: performance.getEntriesByType("mark").filter((mark) => mark.name.startsWith("mako:")).map((mark) => ({ name: mark.name, at: mark.startTime, detail: mark.detail })),
  })`).then(JSON.parse)
  let page = await read()
  for (const deadline = Date.now() + 60_000; !page.marks.some((mark) => mark.name === "mako:desk-drawn") && Date.now() < deadline; await delay(50)) page = await read()
  const after = (at) => (at === undefined ? undefined : Math.round(page.origin + at - launchedAt))
  const timeline = { page: after(0), painted: after(page.paint) }
  for (const mark of page.marks) {
    const name = MARKS[mark.name]
    if (!name || (name === "copy" && !mark.detail?.shown)) continue
    timeline[name] ??= after(mark.at)
  }
  return timeline
}

/** A log's lines written since `launchedAt`. */
function logSince(path, launchedAt) {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8").split("\n").filter((line) => Date.parse(line.slice(0, 24)) >= launchedAt - 1_000)
}

/** When this launch's host logged its start and its core loaded, from its log. */
function hostTimeline(launchedAt) {
  const lines = logSince(join(packaged.profile, "logs", "host.log"), launchedAt)
  const at = (pattern) => {
    const line = lines.find((each) => pattern.test(each))
    return line ? Date.parse(line.slice(0, 24)) - launchedAt : undefined
  }
  return { host: at(/ host starting /), core: at(/ domains core loaded /) }
}

/**
 * The desktop's own steps (`electron/launch-steps.ts`), from its log, as ms after `launchedAt`. It logs them once the
 * window is shown and has its boot, so they're read after the window's, given a moment to reach the file.
 */
async function desktopTimeline(launchedAt) {
  const read = () => logSince(join(packaged.clientFolder, "logs", "desktop.log"), launchedAt).find((each) => / desktop launch steps /.test(each))
  let line = read()
  for (let tries = 0; !line && tries < 20; tries += 1) {
    await delay(100)
    line = read()
  }
  if (!line) return {}
  const fields = Object.fromEntries([...line.slice(line.indexOf(" launch steps ")).matchAll(/(\w+)=(\d+)/g)].map(([, key, value]) => [key, Number(value)]))
  const { origin, ...steps } = fields
  return { process: origin - launchedAt, ...Object.fromEntries(Object.entries(steps).map(([key, ms]) => [`main ${key}`, origin + ms - launchedAt])) }
}

/** The end of each log of this profile, for a launch that failed: the profile goes with the bench. */
function logTails() {
  for (const path of [join(packaged.clientFolder, "logs", "desktop.log"), join(packaged.profile, "logs", "host.log"), join(packaged.profile, "logs", "host-output.log")]) {
    if (!existsSync(path)) continue
    console.error(`--- ${path}\n${readFileSync(path, "utf8").split("\n").slice(-40).join("\n")}`)
  }
}

const results = []
try {
  for (let run = 0; run < Number(values.runs); run += 1) {
    const launchedAt = Date.now()
    await packaged.start()
    // The window's first: the desktop logs its steps once the window has its boot, which the window waits for.
    const desk = await windowTimeline(launchedAt)
    const timeline = { run: run === 0 ? "first launch" : "relaunch", ...(await desktopTimeline(launchedAt)), ...desk, ...hostTimeline(launchedAt) }
    // The window keeps its copy as it goes away (`keepDeskSnapshot`); a quit by signal may not reach `pagehide`.
    await packaged.evaluate(`window.dispatchEvent(new PageTransitionEvent("pagehide")), true`)
    await delay(500)
    await packaged.stop({ graceful: true })
    results.push(timeline)
    console.log(JSON.stringify(timeline))
  }
} catch (error) {
  logTails()
  throw error
} finally {
  await packaged.stop().catch(() => undefined)
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

const median = (list) => {
  const sorted = list.filter((value) => value !== undefined).sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined
}
const relaunches = results.filter((result) => result.run === "relaunch")
const summary = {
  platform: process.platform,
  first: results[0],
  relaunch: Object.fromEntries([...new Set(relaunches.flatMap((result) => Object.keys(result)))].filter((key) => key !== "run").map((key) => [key, median(relaunches.map((result) => result[key]))])),
}
console.log(JSON.stringify(summary))
if (values.json) await import("node:fs/promises").then(({ writeFile }) => writeFile(values.json, `${JSON.stringify({ ...summary, runs: results }, null, 2)}\n`))
if (values.check) {
  const budget = BUDGETS[process.platform]
  // A hidden window on Windows reports no first contentful paint: there the copy's put up is its first paint.
  const at = (key) => summary.relaunch[key] ?? (key === "painted" ? summary.relaunch.copy : undefined)
  const over = Object.entries(budget).filter(([key, ms]) => !(at(key) <= ms))
  for (const [key, ms] of over) console.error(`A relaunch's median ${key} took ${at(key)} ms, over its ${ms} ms budget on ${process.platform}`)
  if (over.length) process.exit(1)
}
