import { withoutAccounts } from "./lib/account-variables.mjs"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { request } from "node:http"
import { createRequire } from "node:module"
import { platform, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs, promisify } from "node:util"
import { Worker } from "node:worker_threads"
import { hostProcesses } from "./lib/host-processes.mjs"

/**
 * What a headless host costs before anyone uses it: the host a Linux machine or a cloud machine runs as `mako-host`,
 * and the one a Mac runs under Electron's Helper. In a throwaway HOME and data root, with no window, no account and
 * no harness:
 *
 * - start: spawn to `/health`, the median of `--runs` starts with nothing attached;
 * - modules: every module the main thread has loaded at `/health` and once the start has settled (`--settle`
 *   seconds), by package, with their source bytes (`scripts/lib/host-start-recorder.mjs`);
 * - idle: over `--idle` seconds after that, the callbacks the host's loop ran by kind, the timers that woke it by
 *   the place that made them, its CPU time, the processes under it, its open files and its memory.
 *
 *   node scripts/bench-host-headless.mjs [--runtime node|helper] [--program mako-host.js] [--runs 5]
 *                                        [--settle 20] [--idle 60] [--cpu-prof <dir>] [--heap-snapshot <dir>]
 *                                        [--fs-sites] [--json <file>]
 *   node scripts/bench-host-headless.mjs --workers     every worker entry's modules and their bytes (`workerGraphs`)
 *
 * `--runtime helper` runs the checkout's dist-electron entry under Electron's Helper in Node mode, as a Mac does;
 * the default is this Node running packages/host/dist/mako-host.js, as Linux and cloud machines do. `--fs-sites`
 * names where each file system request the idle host made was asked (a stack each, so it slows a busy host); `--program`
 * measures an installed `mako-host.js` under this Node (in a container). It needs a built checkout
 * (`npm run build:electron`) and asserts nothing: scripts/check-host-headless.mjs holds the numbers to budgets.
 */
const run = promisify(execFile)
const repo = resolve(fileURLToPath(new URL("..", import.meta.url)))
const recorder = join(repo, "scripts/lib/host-start-recorder.mjs")
let quiet = false
const say = (line) => quiet || process.stderr.write(`${line}\n`)

export async function benchHeadlessHost({ runtime = "node", program, runs = 5, settleS = 20, idleS = 60, cpuProf, heapSnapshot, fsSites = false } = {}) {
  if (!["node", "helper"].includes(runtime)) throw new Error(`--runtime is node or helper, not ${runtime}`)
  const electron = runtime === "helper" ? helperOf(createRequire(import.meta.url)("electron")) : undefined
  const executable = electron ?? process.execPath
  const entry = program ? await realpath(resolve(program))
    : runtime === "helper" ? join(repo, "dist-electron/entry.js") : join(repo, "packages/host/dist/mako-host.js")
  if (!existsSync(entry)) throw new Error(`${entry} isn't built: npm run build:electron`)
  // Under macOS's long temp folder the catalog reader's socket passes the 104-byte limit.
  const scratch = await realpath(await mkdtemp(join(platform() === "darwin" ? "/tmp" : tmpdir(), "mako-headless-")))
  const home = join(scratch, "home")
  const dataRoot = join(scratch, "data")
  const socket = join(scratch, "host.sock")
  await mkdir(home, { recursive: true })
  const env = Object.fromEntries(Object.entries(withoutAccounts(process.env)).filter(([name]) =>
    !/^(MAKO_|npm_|ELECTRON_|NODE_OPTIONS$|VITE_)/.test(name)))
  Object.assign(env, {
    HOME: home,
    TMPDIR: join(scratch, "tmp"),
    MAKO_DATA_ROOT: dataRoot,
    MAKO_WEB_SOCKET: socket,
    MAKO_PROD: "1",
    MAKO_TELEMETRY: "off",
    MAKO_HARNESS_BUILDS: "none",
    ...electron && { ELECTRON_RUN_AS_NODE: "1", MAKO_HOST_EXECUTABLE: electron },
  })
  await mkdir(env.TMPDIR, { recursive: true })
  // No harness of this machine's: a PATH of the system's tools and this Node alone, so the host finds none to look at.
  const bin = join(scratch, "bin")
  await mkdir(bin)
  await symlink(process.execPath, join(bin, "node"))
  env.PATH = [bin, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":")
  for (const key of ["NVM_BIN", "NVM_DIR", "NVM_INC"]) delete env[key]
  /** The host running now: ended with this process however it ends, since one left behind holds the data root. */
  let running
  const end = () => running?.kill("SIGKILL")
  process.on("exit", end)

  const call = (path) => new Promise((done, fail) => {
    // No keep-alive: a socket left open would time out on the host's side inside the idle window, a timer of the bench's.
    const req = request({ socketPath: socket, path, agent: false }, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => done({ status: response.statusCode, body: Buffer.concat(chunks).toString() }))
      response.on("error", fail)
    })
    req.on("error", fail)
    req.setTimeout(5_000, () => req.destroy(new Error(`${path} took 5 s`)))
    req.end()
  })

  async function start(extra = {}) {
    const nodeArgs = ["--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED", "--heap-growing-percent=30",
      ...extra.record ? ["--import", recorder] : [],
      ...extra.cpuProf ? ["--cpu-prof", "--cpu-prof-dir", extra.cpuProf, "--cpu-prof-interval", "500"] : []]
    const began = performance.now()
    const host = spawn(executable, [...nodeArgs, entry], {
      env: { ...env, ...extra.record && { MAKO_START_RECORD: extra.record, ...fsSites && { MAKO_START_RECORD_FS: "1" } }, ...extra.heapSnapshot && { MAKO_START_HEAP_SNAPSHOT: extra.heapSnapshot } },
      stdio: ["ignore", "ignore", "pipe"],
    })
    running = host
    let output = ""
    host.stderr.on("data", (data) => { output = (output + data).slice(-4000) })
    const deadline = Date.now() + 60_000
    for (;;) {
      if (host.exitCode !== null) throw new Error(`The host exited while starting: ${output}`)
      if (Date.now() > deadline) throw new Error(`The host didn't answer /health within 60 s: ${output}`)
      const health = await call("/health").catch(() => undefined)
      if (health?.status === 200) return { host, healthMs: Math.round(performance.now() - began), info: JSON.parse(health.body) }
      await delay(5)
    }
  }
  async function stop(host) {
    const exited = once(host, "exit")
    host.kill("SIGTERM")
    if (!await Promise.race([exited.then(() => true), delay(20_000).then(() => false)])) {
      host.kill("SIGKILL")
      await exited
    }
    running = undefined
  }

  try {
    // The first start writes the compile cache and the data root's first files; the runs after it are a machine's
    // every later start.
    say(`headless host: ${runtime}, ${entry.replace(repo + "/", "")}`)
    const starts = []
    for (let index = 0; index <= runs; index += 1) {
      const { host, healthMs } = await start()
      starts.push(healthMs)
      await stop(host)
    }
    const warm = starts.slice(1).sort((a, b) => a - b)
    say(`start: cold ${starts[0]} ms, warm ${warm.join(", ")} ms`)

    const record = join(scratch, "record")
    const { host, healthMs, info } = await start({ record, cpuProf, heapSnapshot })
    const pid = host.pid
    const snapshot = async (name) => {
      host.kill("SIGUSR2")
      const path = `${record}.0.json`
      for (let tries = 0; tries < 200; tries += 1) {
        await delay(25)
        const read = await readFile(path, "utf8").then(JSON.parse, () => undefined)
        if (read && read.now >= (snapshot.last ?? 0)) {
          await rm(path, { force: true })
          snapshot.last = read.now
          return { name, ...read }
        }
      }
      throw new Error(`The recorder didn't write ${name}`)
    }
    const atHealth = await snapshot("health")
    // The settle counts from when the domains a start loads are loaded, not from /health: on a slow runner the core's
    // Thread store once took 9 s to open, the jobs it schedules as it loads ran inside the idle window, and the loop's
    // watch, checking every 20 ms while they ran, read as 178 idle timers (run 48642165331).
    const coreReadyMs = await afterListenLoaded(() => call("/health").then(({ body }) => JSON.parse(body)))
    await delay(settleS * 1000)
    // The host's own count of each job's runs and of the watch's checks, either side of the window: which job ran in it,
    // and how long the host worked.
    const jobsBefore = await call("/health").then(({ body }) => JSON.parse(body))
    const settled = await snapshot("settled")
    const before = { cpu: await cpuSeconds(pid), switches: await contextSwitches(pid), threads: await threadTimes(pid) }
    const wakeups = platform() === "darwin" ? idleWakeups(pid, idleS) : undefined
    await delay(idleS * 1000)
    const idle = await snapshot("idle")
    const after = { cpu: await cpuSeconds(pid), switches: await contextSwitches(pid), threads: await threadTimes(pid) }
    const jobsAfter = await call("/health").then(({ body }) => JSON.parse(body))
    const pathOf = (url) => url.replace(/^file:\/\//, "").replace(repo + "/", "")
    const result = {
      runtime,
      entry: entry.replace(repo + "/", ""),
      node: process.version,
      platform: `${platform()}-${process.arch}`,
      start: { coldMs: starts[0], warmMs: warm, warmMedianMs: warm[Math.floor(warm.length / 2)], recordedMs: healthMs, coreReadyMs },
      modules: { health: moduleSummary(atHealth.modules, repo), settled: moduleSummary(settled.modules, repo) },
      loaded: settled.modules.filter((module) => !module.url.startsWith("node:")).map(({ url, bytes, at }) => ({ path: pathOf(url), bytes, at })),
      // The imports the start followed, `[parent, specifier, module]` by the same paths (`start-growth.mjs` reads them).
      imports: (settled.imports ?? []).map(([parent, specifier, url]) => [pathOf(parent), specifier, pathOf(url)]),
      domains: (info.domains ?? []).map(({ name, load, state }) => ({ name, load, state })),
      idle: {
        seconds: Math.round(idle.windowMs / 100) / 10,
        cpuPercent: Math.round(((after.cpu - before.cpu) / (idle.windowMs / 1000)) * 1000) / 10,
        callbacksPerSecond: Math.round((Object.values(idle.callbacks).reduce((a, b) => a + b, 0) / (idle.windowMs / 1000)) * 100) / 100,
        callbacks: idle.callbacks,
        threads: busyThreads(before.threads, after.threads, idle.windowMs),
        timers: idle.sites,
        watchEvents: idle.watchEvents ?? {},
        work: idle.work,
        jobs: jobRuns(jobsBefore.jobs, jobsAfter.jobs),
        watch: watchChecks(jobsBefore.eventLoop, jobsAfter.eventLoop),
        osWakeupsPerSecond: wakeups ? await wakeups : undefined,
        contextSwitchesPerSecond: before.switches === undefined ? undefined : Math.round(((after.switches - before.switches) / (idle.windowMs / 1000)) * 10) / 10,
      },
      memory: { settled: megabytes(settled.memory), idle: megabytes(idle.memory) },
      handles: await handlesOf(pid),
      // What the system counts the host's memory as, by region (a Mac's `vmmap`): the heap is a part of it.
      ...platform() === "darwin" && { regions: await run("vmmap", ["--summary", String(pid)], { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }).then(({ stdout }) => stdout, () => undefined) },
      children: await childrenOf(pid),
    }
    await stop(host)
    // What the host said of its domains and its held loop, from its log: why a domain loaded is said there alone.
    result.log = (await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")).split("\n")
      .filter((line) => /domains |event loop held|held loop/.test(line)).map((line) => line.slice(24, 400))
    const threads = await readdir(scratch).then((names) => names.filter((name) => /^record\.\d+\.json$/.test(name) && name !== "record.0.json" || name === "record.0.json"))
    result.threads = await Promise.all(threads.map(async (name) => {
      const thread = JSON.parse(await readFile(join(scratch, name), "utf8"))
      // A worker writes once, as the host stops: its callbacks and timers are its whole life's, start included.
      const timers = Object.entries(thread.sites).slice(0, 4).map(([site, count]) => `${count}× ${site.replace(/\s*<.*$/, "")}`)
      // What it counted between the settled and idle signals (the second and third): its idle window.
      const settledMark = thread.marks?.find((mark) => mark.signal === 2)
      const idleMark = thread.marks?.find((mark) => mark.signal === 3)
      const idleEvents = idleMark ? since(idleMark.watchEvents, settledMark?.watchEvents) : undefined
      return { thread: thread.thread, main: thread.main, modules: thread.modules.length, bytes: thread.modules.reduce((a, b) => a + b.bytes, 0), first: thread.modules.find((item) => !item.url.startsWith("node:"))?.url.replace(/^.*\/(packages|node_modules)\//, "$1/"), ...!thread.main && { lifeMs: thread.windowMs, callbacks: thread.callbacks, timers, watchEvents: thread.watchEvents ?? {}, ...idleEvents && { idleWatchEvents: idleEvents, idleCallbacks: since(idleMark.callbacks, settledMark?.callbacks) } } }
    }))
    // Every file event a thread heard while the host idled, the main thread's and each worker's: a watch that hears
    // the host's own writes wakes its thread for nothing.
    const heard = [["main", result.idle.watchEvents], ...result.threads.filter((thread) => thread.idleWatchEvents).map((thread) => [`thread ${thread.thread} (${thread.first})`, thread.idleWatchEvents])]
    result.idle.fileEvents = Object.fromEntries(heard.flatMap(([thread, events]) => Object.entries(events).map(([path, count]) => [`${thread}: ${path.replaceAll(scratch, "<scratch>")}`, count])).sort((a, b) => b[1] - a[1]))
    result.idle.fileEventsPerMinute = Math.round((Object.values(result.idle.fileEvents).reduce((a, b) => a + b, 0) / (idle.windowMs / 60_000)) * 10) / 10
    return result
  } finally {
    end()
    process.off("exit", end)
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * The host's worker threads, by entry (in packages/host/dist): each loads its own modules, and a worker that loads the
 * host's whole graph to read a journal costs that much again each time one starts.
 */
export const WORKER_ENTRIES = [
  "conversations/journal-list-worker.js",
  "conversations/journal-retirement-worker.js",
  "conversations/journal-reader-worker.js",
  "conversations/journal-writer-worker.js",
  "conversations/journal-reclaim-worker.js",
  "conversations/journal-backup-worker.js",
  "conversations/journal-words-worker.js",
  "threads/catalog-worker.js",
  "threads/thread-index-worker.js",
  "threads/thread-index-reader-worker.js",
  "attribution/writer-main.js",
  "attribution/journal-reader-worker.js",
  "attribution/journal-collect-worker.js",
  "attribution/journal-vacuum-worker.js",
  "workspaces/snapshot-catalog-worker.js",
  "workspaces/tree-walk-worker.js",
  "usage/storage-measure-worker.js",
  "base/file-lock-worker.js",
  "control/preview-frames-worker.js",
  "harnesses/codex/question-worker.js",
  "harnesses/claude/approval-settings-worker.js",
  "harnesses/cursor/sdk/checkpoint-collector-worker.js",
  "harnesses/opencode/agent-worker.js",
  "harnesses/opencode/resume-worker.js",
  "usage-worker.js",
]

/**
 * Every module each worker entry loads (`WORKER_ENTRIES`), and their bytes: the entry started on a worker with nothing
 * to do (empty worker data), its modules written as they load (`worker-graph-preload.mjs`), and ended once its loading
 * stops, or when it ends itself. A module's static imports all load before any of it runs, so what a worker that
 * fails on its data loaded is still its whole graph.
 */
export async function workerGraphs(entries = WORKER_ENTRIES, { program = join(repo, "packages/host/dist") } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "mako-worker-graph-"))
  const preload = join(repo, "scripts/lib/worker-graph-preload.mjs")
  const graphs = {}
  try {
    for (const entry of entries) {
      const file = join(program, entry)
      if (!existsSync(file)) throw new Error(`${file} isn't built: npm run build:electron`)
      const worker = new Worker(pathToFileURL(file), { workerData: {}, execArgv: ["--import", preload], env: { ...process.env, MAKO_WORKER_GRAPH: folder }, stdout: true, stderr: true })
      // A worker that fails on its empty data has loaded its graph by then; `once` would reject on its error.
      worker.on("error", () => undefined)
      const exited = new Promise((resolve) => worker.once("exit", resolve))
      const record = join(folder, `${worker.threadId}.jsonl`)
      let size = -1
      for (let quiet = 0; quiet < 4;) {
        if (await Promise.race([exited.then(() => true), delay(150).then(() => false)])) break
        const now = await readFile(record, "utf8").then((text) => text.length, () => 0)
        quiet = now === size && now > 0 ? quiet + 1 : 0
        size = now
      }
      await worker.terminate()
      const modules = (await readFile(record, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((module) => !module.url.startsWith("node:"))
      graphs[entry] = { modules: modules.length, bytes: modules.reduce((total, module) => total + module.bytes, 0), owners: moduleSummary(modules, repo).owners }
    }
    return graphs
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** Electron's Helper beside `electron` (a Mac's), which runs the app's host in Node mode; elsewhere Electron itself. */
export function helperOf(electron) {
  if (platform() !== "darwin") return electron
  const macos = resolve(electron, "..")
  const name = electron.split("/").pop()
  const helper = join(macos, "..", "Frameworks", `${name} Helper.app`, "Contents", "MacOS", `${name} Helper`)
  return existsSync(helper) ? helper : electron
}

/** A module's owner: `@mako/<package>` for Mako's own (checkout or installed), the package for node_modules, else `node:`. */
export function ownerOf(url) {
  if (url.startsWith("node:")) return "node:"
  const path = url.replace(/^file:\/\//, "")
  const dependency = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)
  if (dependency) return dependency[1]
  const own = /\/packages\/([^/]+)\//.exec(path)
  if (own) return `@mako/${own[1]}`
  if (/\/dist-electron\//.test(path)) return "dist-electron"
  return path
}

/** Modules by owner, with the host package's own split by domain folder. */
export function moduleSummary(modules, repo) {
  const owners = new Map()
  const domains = new Map()
  for (const module of modules) {
    const owner = ownerOf(module.url)
    const entry = owners.get(owner) ?? { modules: 0, bytes: 0, readMs: 0 }
    entry.modules += 1
    entry.bytes += module.bytes
    entry.readMs += module.ms
    owners.set(owner, entry)
    const domain = /\/packages\/host\/dist\/([^/]+)\//.exec(module.url)?.[1]
    if (owner === "@mako/host" && domain) {
      const each = domains.get(domain) ?? { modules: 0, bytes: 0 }
      each.modules += 1
      each.bytes += module.bytes
      domains.set(domain, each)
    }
  }
  const sorted = (map) => Object.fromEntries([...map].sort((a, b) => b[1].bytes - a[1].bytes).map(([name, value]) => [name, { ...value, ...value.readMs !== undefined && { readMs: Math.round(value.readMs) } }]))
  const code = modules.filter((module) => !module.url.startsWith("node:"))
  return {
    modules: code.length,
    bytes: code.reduce((total, module) => total + module.bytes, 0),
    builtins: modules.length - code.length,
    lastAtMs: Math.max(0, ...code.map((module) => module.at)),
    owners: sorted(owners),
    hostDomains: sorted(domains),
    repo: repo.length,
  }
}

/** Each count in `now` less what `then` had of it, keeping only what grew. */
const since = (now, then = {}) => Object.fromEntries(Object.entries(now).map(([key, count]) => [key, count - (then[key] ?? 0)]).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]))

const megabytes = (memory) => Object.fromEntries(Object.entries(memory).map(([key, value]) => [key, Math.round(value / 104857.6) / 10]))

async function cpuSeconds(pid) {
  const { stdout } = await run("ps", ["-o", "time=", "-p", String(pid)])
  // [[dd-]hh:]mm:ss[.cc]
  const [days, rest] = stdout.trim().includes("-") ? stdout.trim().split("-") : ["0", stdout.trim()]
  return rest.split(":").map(Number).reduce((total, part) => total * 60 + part, 0) + Number(days) * 86_400
}

/**
 * Each thread's CPU seconds by an id that lasts the process: on Linux its tid with its name, on a Mac its place in
 * `ps -M`'s list (the main thread first), which names none.
 */
async function threadTimes(pid) {
  const times = new Map()
  if (platform() === "linux") {
    for (const task of await readdir(`/proc/${pid}/task`).catch(() => [])) {
      const stat = await readFile(`/proc/${pid}/task/${task}/stat`, "utf8").catch(() => "")
      const close = stat.lastIndexOf(")")
      if (close < 0) continue
      const name = stat.slice(stat.indexOf("(") + 1, close)
      const fields = stat.slice(close + 2).split(" ")
      times.set(`${task} ${name}`, (Number(fields[11]) + Number(fields[12])) / 100)
    }
    return times
  }
  const { stdout } = await run("ps", ["-M", "-p", String(pid)]).catch(() => ({ stdout: "" }))
  const seconds = (text) => text.split(":").map(Number).reduce((total, part) => total * 60 + part, 0)
  stdout.split("\n").slice(1).filter(Boolean).forEach((line, index) => {
    const parts = line.trim().split(/\s+/)
    // USER PID TT %CPU STAT PRI STIME UTIME [COMMAND]: the first row has a TT and a command, the rest neither.
    const [system, user] = index === 0 ? [parts[6], parts[7]] : [parts[5], parts[6]]
    if (system && user) times.set(index === 0 ? "main" : `thread ${index}`, seconds(system) + seconds(user))
  })
  return times
}

/**
 * Waits until every domain the host loads after it listens has loaded (or failed), reading `/health` with `health`;
 * answers how long that took. A host that never says is measured as it is after `timeoutMs`.
 */
export async function afterListenLoaded(health, { timeoutMs = 120_000, everyMs = 100 } = {}) {
  const began = performance.now()
  for (;;) {
    const info = await health().catch(() => undefined)
    const pending = (info?.domains ?? []).filter((domain) => domain.load === "after-listen" && (domain.state === "unloaded" || domain.state === "loading"))
    if ((info && !pending.length) || performance.now() - began >= timeoutMs) return Math.round(performance.now() - began)
    await delay(everyMs)
  }
}

/** Each job that ran between two of `/health`'s `jobs`, by name, with how many times. */
export function jobRuns(before = [], after = []) {
  const earlier = new Map(before.map((job) => [job.name, job.runs]))
  return Object.fromEntries(after.map((job) => [job.name, job.runs - (earlier.get(job.name) ?? 0)]).filter(([, runs]) => runs > 0).sort((a, b) => b[1] - a[1]))
}

/**
 * The loop's watch between two of `/health`'s `eventLoop`: how many times it checked the loop, and so how long named
 * work was open, at a check every `resolutionMs`.
 */
export function watchChecks(before, after) {
  if (!before || !after) return undefined
  const checks = after.delayMs.checks - before.delayMs.checks
  return { checks, resolutionMs: after.resolutionMs, workingS: Math.round((checks * after.resolutionMs) / 100) / 10 }
}

/** The threads that ran while idle, busiest first, with the share of a core each took. */
function busyThreads(before, after, windowMs) {
  return [...after].map(([thread, seconds]) => [thread, Math.round(((seconds - (before.get(thread) ?? 0)) / (windowMs / 1000)) * 1000) / 10])
    .filter(([, percent]) => percent > 0).sort((a, b) => b[1] - a[1]).map(([thread, percent]) => `${thread} ${percent}%`)
}

/** Every thread's voluntary and involuntary context switches, on Linux: how often the process was woken. */
async function contextSwitches(pid) {
  if (platform() !== "linux") return undefined
  const tasks = await readdir(`/proc/${pid}/task`).catch(() => [])
  let total = 0
  for (const task of tasks) {
    const status = await readFile(`/proc/${pid}/task/${task}/status`, "utf8").catch(() => "")
    for (const match of status.matchAll(/^(?:non)?voluntary_ctxt_switches:\s+(\d+)$/gm)) total += Number(match[1])
  }
  return total
}

/** macOS's count of the process's wakeups from idle per second, over `seconds`: `top`'s IDLEW, a count since it started. */
async function idleWakeups(pid, seconds) {
  const interval = Math.max(1, seconds - 2)
  const { stdout } = await run("top", ["-l", "2", "-s", String(interval), "-pid", String(pid), "-stats", "pid,idlew"], { maxBuffer: 16 * 1024 * 1024 })
  const counts = stdout.split("\n").filter((line) => new RegExp(`^${pid}\\s`).test(line.trim())).map((line) => Number(line.trim().split(/\s+/)[1].replace(/\D/g, "")))
  return counts.length < 2 ? undefined : Math.round(((counts[1] - counts[0]) / interval) * 10) / 10
}

/** Open descriptors by kind. */
async function handlesOf(pid) {
  if (platform() === "linux") {
    const names = await readdir(`/proc/${pid}/fd`).catch(() => [])
    const kinds = {}
    const { readlink } = await import("node:fs/promises")
    for (const name of names) {
      const target = await readlink(`/proc/${pid}/fd/${name}`).catch(() => "gone")
      const kind = /^(socket|pipe|anon_inode:\[?[\w-]+)/.exec(target)?.[1] ?? (target.startsWith("/") ? "file" : target)
      kinds[kind] = (kinds[kind] ?? 0) + 1
    }
    return { total: names.length, kinds }
  }
  const { stdout } = await run("lsof", ["-n", "-P", "-p", String(pid), "-F", "ft"], { maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: "" }))
  const kinds = {}
  let total = 0
  let fd
  for (const line of stdout.split("\n")) {
    if (line.startsWith("f")) fd = line.slice(1)
    else if (line.startsWith("t") && /^\d+$/.test(fd ?? "")) {
      total += 1
      kinds[line.slice(1)] = (kinds[line.slice(1)] ?? 0) + 1
    }
  }
  return { total, kinds }
}

/** The host's own memory (`footprint` on a Mac, PSS on Linux) and every process under it with its own. */
async function childrenOf(pid) {
  const [host, ...under] = await hostProcesses(pid, { measured: true })
  const own = (mb) => mb === undefined ? undefined : Math.round(mb * 10) / 10
  return { ownMb: own(host?.mb), processes: under.map((row) => ({ pid: row.pid, ownMb: own(row.mb), command: row.command.slice(0, 160) })) }
}

/** The result as a few lines a person reads. */
export function describe(result) {
  const kb = (bytes) => `${Math.round(bytes / 1024).toLocaleString("en-US")} KB`
  const lines = [
    `${result.runtime} ${result.platform}, Node ${result.node}: ${result.entry}`,
    `start to /health: warm median ${result.start.warmMedianMs} ms (cold ${result.start.coldMs}, warm ${result.start.warmMs.join("/")}); its domains loaded ${result.start.coreReadyMs} ms after /health, and the settle counted from then`,
    `modules at /health: ${result.modules.health.modules} (${kb(result.modules.health.bytes)}); settled: ${result.modules.settled.modules} (${kb(result.modules.settled.bytes)}), last at ${result.modules.settled.lastAtMs} ms`,
    ...Object.entries(result.modules.settled.owners).slice(0, 25).map(([owner, each]) => `  ${owner}: ${each.modules} modules, ${kb(each.bytes)}`),
    "host domains, settled:",
    ...Object.entries(result.modules.settled.hostDomains).map(([domain, each]) => `  ${domain}: ${each.modules} modules, ${kb(each.bytes)}`),
    `idle ${result.idle.seconds} s: CPU ${result.idle.cpuPercent}%, ${result.idle.callbacksPerSecond} callbacks/s` +
      (result.idle.osWakeupsPerSecond === undefined ? "" : `, ${result.idle.osWakeupsPerSecond} OS wakeups/s`) +
      (result.idle.contextSwitchesPerSecond === undefined ? "" : `, ${result.idle.contextSwitchesPerSecond} context switches/s`),
    `  threads: ${result.idle.threads.join(", ") || "none ran"}`,
    `  by kind: ${Object.entries(result.idle.callbacks).map(([kind, count]) => `${kind} ${count}`).join(", ")}`,
    `  jobs run: ${Object.entries(result.idle.jobs).map(([name, runs]) => `${runs}× ${name}`).join(", ") || "none"}` +
      (result.idle.watch ? `; the loop's watch checked ${result.idle.watch.checks} times, every ${result.idle.watch.resolutionMs} ms while named work was open: ${result.idle.watch.workingS} s working` : ""),
    `  named work begun: ${Object.entries(result.idle.work.opened).map(([label, count]) => `${count}× ${label}`).join(", ") || "none"}; open at its end: ${result.idle.work.open.join(", ") || "none"}`,
    `  file events heard, every thread: ${result.idle.fileEventsPerMinute} a minute${Object.entries(result.idle.fileEvents).slice(0, 6).map(([heard, count]) => `; ${count}× ${heard}`).join("")}`,
    "  timers that fired:",
    ...Object.entries(result.idle.timers).slice(0, 30).map(([site, count]) => `    ${count}× ${site}`),
    `memory settled: rss ${result.memory.settled.rss} MB, heap ${result.memory.settled.heapUsed} MB; idle: rss ${result.memory.idle.rss} MB, heap ${result.memory.idle.heapUsed} MB, its own ${result.children.ownMb} MB (footprint or PSS)`,
    `handles: ${result.handles.total} (${Object.entries(result.handles.kinds).map(([kind, count]) => `${kind} ${count}`).join(", ")})`,
    `processes under the host: ${result.children.processes.length}`,
    ...result.children.processes.map((child) => `  ${child.ownMb} MB ${child.command}`),
    ...result.log.map((line) => `log: ${line}`),
    `threads: ${result.threads.map((thread) => `${thread.thread}${thread.main ? " (main)" : ""} ${thread.modules} modules ${kb(thread.bytes)}`).join("; ")}`,
    ...result.threads.filter((thread) => !thread.main).map((thread) => `  thread ${thread.thread} (${thread.first}) over its ${Math.round(thread.lifeMs / 1000)} s: ${Object.entries(thread.callbacks).slice(0, 6).map(([kind, count]) => `${kind} ${count}`).join(", ")}; timers ${thread.timers.join("; ") || "none"}`),
  ]
  return lines.join("\n")
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values: options } = parseArgs({
    options: {
      runtime: { type: "string", default: "node" },
      program: { type: "string" },
      runs: { type: "string", default: "5" },
      settle: { type: "string", default: "20" },
      idle: { type: "string", default: "60" },
      "cpu-prof": { type: "string" },
      "heap-snapshot": { type: "string" },
      json: { type: "string" },
      quiet: { type: "boolean", default: false },
      "fs-sites": { type: "boolean", default: false },
      workers: { type: "boolean", default: false },
    },
    strict: true,
  })
  quiet = options.quiet
  if (options.workers) {
    for (const [entry, graph] of Object.entries(await workerGraphs()))
      console.log(`${entry}: ${graph.modules} modules, ${Math.round(graph.bytes / 1024).toLocaleString("en-US")} KB (${Object.entries(graph.owners).slice(0, 4).map(([owner, each]) => `${owner} ${Math.round(each.bytes / 1024)} KB`).join(", ")})`)
    process.exit(0)
  }
  const result = await benchHeadlessHost({
    runtime: options.runtime,
    program: options.program,
    runs: Number(options.runs),
    settleS: Number(options.settle),
    idleS: Number(options.idle),
    cpuProf: options["cpu-prof"] && resolve(options["cpu-prof"]),
    heapSnapshot: options["heap-snapshot"] && resolve(options["heap-snapshot"]),
    fsSites: options["fs-sites"],
  })
  console.log(describe(result))
  if (options.json) await writeFile(options.json, JSON.stringify(result, null, 2))
}

