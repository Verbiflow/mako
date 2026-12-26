import "./lib/harness-launch-guard.mjs"
import { withoutAccounts } from "./lib/account-variables.mjs"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { invokeRuntime, probeRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { HOST_NODE_OPTIONS } from "@mako/host/base/process-warnings"
import { makeWorld, type WorldScale } from "./lib/host-load-world.ts"
import { recordedRun } from "./lib/host-load-holds.ts"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { DatabaseSync } from "node:sqlite"

/**
 * How long a host takes to start on a person's data, and what it holds its loop for meanwhile:
 * `npm run bench:host-start -- --world <dir> [--runs 3] [--scale person|tiny] [--cpu-prof]`.
 *
 * The world (`makeWorld`) is the person's shape at start: a catalog of 5,336 sessions, two Apexes whose 50 Fins are
 * still open (their conversations read in to resume), Threads with worktrees. It is made once into `<dir>/world`,
 * started and stopped once so the host's caches (the catalog's last list, its Threads placed, the compile cache) are
 * there as on a Mac that ran Mako before, then kept as `<dir>/snapshot` (an APFS clone) and put back before each run,
 * so every run starts from the same state at the same paths.
 *
 * Each run spawns the host (this checkout's build, or `--host <mako-host.js>`) and, as soon as `/health` answers, asks
 * what a window asks first (`mako:boot`, then the rail, `mako:threads`) and times each answer from the spawn. A
 * recorder inside the host (`host-load-recorder.mjs`) keeps every gap of 20 ms or more on its loop with the work open
 * in it; with `--cpu-prof` the host's CPU profile names the function in each. The run ends `--settle` seconds after the
 * core domain loaded, which takes in what a start leaves to run after it. It prints one JSON line a run.
 */
const { values } = parseArgs({
  options: {
    world: { type: "string" },
    scale: { type: "string", default: "person" },
    runs: { type: "string", default: "1" },
    host: { type: "string" },
    settle: { type: "string", default: "15" },
    "cpu-prof": { type: "boolean", default: false },
    out: { type: "string" },
    rebuild: { type: "boolean", default: false },
  },
})
if (!values.world) throw new Error("--world <dir> is required")
const dir = resolve(values.world)
const worldDir = join(dir, "world")
const snapshot = join(dir, "snapshot")
const say = (line: string) => process.stderr.write(`${line}\n`)
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** The person's start: the catalog of `PERSON`, small repositories (a start reads none of their files), 50 open Fins. */
const SCALES = {
  person: { threads: 29, fins: [7, 6, 5, 4, 3], files: [400, 400], apps: 20, running: 0, processes: 0, sessions: 600, olderSessions: 4736, trees: [30, 20] },
  /** `person` with the 356 Fins of the person's two largest Apexes, and so as many journals as their 369. */
  "person-journals": { threads: 29, fins: [7, 6, 5, 4, 3], files: [400, 400], apps: 20, running: 0, processes: 0, sessions: 600, olderSessions: 4736, trees: [226, 130] },
  tiny: { threads: 4, fins: [2, 1], files: [40, 40], apps: 3, running: 0, processes: 0, sessions: 20, olderSessions: 40, trees: [4, 2] },
} satisfies Record<string, WorldScale>
/** Threads given a Session of their own the catalog lists no row of: a person's Threads hold several tabs. */
const GROUPED = 400
const scale: WorldScale = z.enum(["person", "person-journals", "tiny"]).transform((name) => SCALES[name]).parse(values.scale)
const hostScript = resolve(values.host ?? join(import.meta.dirname, "../packages/host/dist/mako-host.js"))
if (!existsSync(hostScript)) throw new Error(`${hostScript} isn't built: npx tsgo -b packages/host`)
const recorder = join(import.meta.dirname, "lib/host-load-recorder.mjs")

const paths = { home: join(worldDir, "home"), dataRoot: join(worldDir, "data"), temporary: join(worldDir, "tmp") }
const env = Object.fromEntries(Object.entries(withoutAccounts(process.env)).filter(([name]) => !/^(MAKO_|npm_)/.test(name)))
const { directory, socket } = runtimeLocation(paths.dataRoot)

/** The host running now, ended with this process however it ends: one left behind holds the world's data root. */
let running: ReturnType<typeof spawn> | undefined
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit(1))

function startHost(extra: { record?: string; profileDir?: string } = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const args = [...HOST_NODE_OPTIONS, ...(extra.record ? ["--import", recorder] : []),
    ...(extra.profileDir ? ["--cpu-prof", "--cpu-prof-dir", extra.profileDir, "--cpu-prof-interval", "1000"] : []), hostScript]
  return running = spawn(process.execPath, args, {
    env: { ...env, HOME: paths.home, TMPDIR: paths.temporary, MAKO_DATA_ROOT: paths.dataRoot, MAKO_WEB_SOCKET: socket, MAKO_PROD: "1", MAKO_TELEMETRY: "off",
      ...extra.record && { MAKO_HOST_LOAD_RECORD: extra.record } },
    stdio: ["ignore", "ignore", "inherit"],
  })
}

async function health(deadlineMs: number): Promise<void> {
  for (const deadline = Date.now() + deadlineMs; ; await delay(20)) {
    const probe = await probeRuntime(socket, { timeoutMs: 2_000 }).catch(() => undefined)
    if (probe?.state === "ready") return
    if (Date.now() > deadline) throw new Error("the host didn't answer /health in time")
  }
}

const logFile = () => join(paths.dataRoot, "logs", "host.log")
const logLines = (from: number) => existsSync(logFile()) ? readFileSync(logFile()).subarray(from).toString("utf8").split("\n") : []
const logSize = () => existsSync(logFile()) ? readFileSync(logFile()).length : 0

async function coreLoaded(from: number, deadlineMs: number): Promise<number> {
  for (const deadline = Date.now() + deadlineMs; ; await delay(100)) {
    const line = logLines(from).find((each) => each.includes("domains core loaded"))
    if (line) return Number(/ ms=(\d+)/.exec(line)?.[1] ?? NaN)
    if (Date.now() > deadline) throw new Error("the core didn't load in time")
  }
}

async function stop(host: ReturnType<typeof startHost>): Promise<void> {
  if (host.exitCode !== null || host.signalCode !== null) return
  const gone = new Promise<void>((done) => host.once("exit", () => done()))
  host.kill("SIGTERM")
  await Promise.race([gone, delay(60_000)])
  if (host.exitCode === null && host.signalCode === null) {
    // What it was doing, for the run that hung: the log goes with the world at the next run.
    spawnSync("cp", [logFile(), join(dir, `hung-${Date.now()}.log`)])
    host.kill("SIGKILL")
    throw new Error("the host didn't quit within a minute")
  }
}

if (values.rebuild || !existsSync(snapshot)) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const began = Date.now()
  const world = await makeWorld(worldDir, scale)
  await world.release()
  mkdirSync(join(paths.home, ".mako"), { recursive: true })
  writeFileSync(join(paths.home, ".mako", "syncd-login-optout"), "")
  say(`world made in ${Math.round((Date.now() - began) / 1000)} s; starting its host once`)
  // Once, as the person's Mac ran Mako before: its catalog's last list, its Threads placed, its compiled code.
  const from = logSize()
  const host = startHost()
  await health(120_000)
  await coreLoaded(from, 600_000)
  const client = randomUUID()
  for (const deadline = Date.now() + 300_000; ; await delay(500)) {
    const listed = z.object({ ready: z.boolean() }).loose().parse(await invokeRuntime(socket, client, "mako:threads", [], 1, { timeoutMs: 600_000 }))
    if (listed.ready) break
    if (Date.now() > deadline) throw new Error("the catalog wasn't read in five minutes")
  }
  await delay(20_000)
  await stop(host)
  // Threads of several Sessions, as a person's are from their tabs: a Session the rail lists none of (an empty tab) is
  // one the rail looks for among the catalog's other rows.
  const db = new DatabaseSync(join(paths.dataRoot, "threads.sqlite"))
  const threads = db.prepare("SELECT thread_id FROM memberships GROUP BY thread_id ORDER BY random() LIMIT ?").all(GROUPED).map((row) => ThreadIdSchema.parse(row.thread_id))
  db.close()
  const store = new ThreadStore(join(paths.dataRoot, "threads.sqlite"))
  for (const thread of threads) store.createSession({ operationId: randomUUID(), thread, actor: store.person() })
  store.close()
  say(`${threads.length} Threads given a second Session`)
  spawnSync("cp", ["-cR", worldDir, snapshot])
  say(`snapshot kept at ${snapshot}`)
}

const results = []
for (let run = 0; run < Number(values.runs); run += 1) {
  rmSync(worldDir, { recursive: true, force: true })
  if (spawnSync("cp", ["-cR", snapshot, worldDir]).status !== 0) throw new Error("the snapshot couldn't be put back")
  const record = join(dir, `run-${run}`)
  rmSync(record, { recursive: true, force: true })
  mkdirSync(record, { recursive: true })
  const profileDir = values["cpu-prof"] ? join(record, "profiles") : undefined
  if (profileDir) mkdirSync(profileDir, { recursive: true })
  const from = logSize()
  const spawnedAt = Date.now()
  const host = startHost({ record, ...profileDir && { profileDir } })
  await health(120_000)
  const healthMs = Date.now() - spawnedAt
  const client = randomUUID()
  const call = (channel: string, ...args: unknown[]) => invokeRuntime(socket, client, channel, args, 1, { timeoutMs: 600_000 })
  const timed = async (channel: string) => {
    await call(channel)
    return Date.now() - spawnedAt
  }
  const [bootMs, threadsMs] = await Promise.all([timed("mako:boot"), timed("mako:threads")])
  let railMs = threadsMs
  for (const deadline = Date.now() + 300_000; ; await delay(100)) {
    if (z.object({ ready: z.boolean() }).loose().parse(await call("mako:threads")).ready) break
    if (Date.now() > deadline) throw new Error("the catalog wasn't read in five minutes")
    railMs = Date.now() - spawnedAt
  }
  const coreMs = await coreLoaded(from, 600_000)
  await delay(Number(values.settle) * 1000)
  const stopAt = Date.now()
  await stop(host)
  const stopMs = Date.now() - stopAt
  const lines = logLines(from)
  const recording = readdirSync(record).find((name) => name.startsWith("main-"))
  const rec = recording ? z.object({ ticks: z.object({ at: z.array(z.number()), late: z.array(z.number()) }), holds: z.array(z.object({ from: z.number(), to: z.number(), during: z.array(z.string()) })) }).loose().parse(JSON.parse(readFileSync(join(record, recording), "utf8"))) : undefined
  const late = rec ? rec.ticks.late.filter((_, index) => rec.ticks.at[index]! >= spawnedAt && rec.ticks.at[index]! <= stopAt).sort((a, b) => a - b) : []
  const holds = rec ? rec.holds.filter((hold) => hold.from >= spawnedAt && hold.to <= stopAt).map((hold) => ({ ms: Math.round(hold.to - hold.from), at: Math.round(hold.from - spawnedAt), during: hold.during.slice(0, 3) })).sort((a, b) => b.ms - a.ms) : []
  const profile = profileDir && readdirSync(profileDir).find((name) => name.endsWith(".cpuprofile"))
  const named = profile && recording ? recordedRun({ recording: join(record, recording), profile: join(profileDir, profile), phases: [{ name: "start", from: spawnedAt, to: stopAt }] }).every.sort((a, b) => b.ms - a.ms).slice(0, 12).map((hold) => ({ ms: hold.ms, at: hold.at - spawnedAt, top: hold.top, frames: hold.frames.slice(0, 4).map((frame) => `${frame.frame} ${frame.ms}`) })) : undefined
  const result = {
    run, healthMs, bootMs, threadsMs, railMs, coreMs, stopMs,
    holds: { count: holds.length, maxMs: holds[0]?.ms ?? 0, over50: holds.filter((hold) => hold.ms > 50).length, lateP95: late[Math.floor(late.length * 0.95)] ?? 0, lateP99: late[Math.floor(late.length * 0.99)] ?? 0 },
    longest: holds.slice(0, 8),
    ...named && { named },
    log: lines.filter((line) => /core step|catalog (placed|drawn|discovery)|read in Fins|domains .* loaded|compacted|event loop held|last host left|stopping/.test(line)).map((line) => line.slice(11, 700)),
  }
  results.push(result)
  if (values.out) writeFileSync(values.out, JSON.stringify(results, null, 2))
  console.log(JSON.stringify(result))
}
