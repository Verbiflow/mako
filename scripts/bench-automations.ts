import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { performance } from "node:perf_hooks"
import { Session } from "node:inspector/promises"
import { scheduleOccurrence, automationClientKey, type AutomationDefinitionInput, type AutomationRun } from "@mako/host/contracts/automations"
import { AutomationStore } from "@mako/host/workspaces/automation-store"
import { Automations, automationUuid, type AutomationThreadReading } from "@mako/host/workspaces/automations"
import { UserAutomations } from "@mako/host/workspaces/user-automations"

/**
 * What automations cost a host on a store the size of a heavy user's (`npm run bench:automations`): `--projects`
 * projects with `--per` automations each, all on, plus the person's own shipped defaults, each with `--runs` past runs
 * kept (the store's cap is 100). Every outside thing is faked (the Thread a run starts, HEAD, the gate), so this times
 * only the host's own work:
 *
 * - idle: one scheduler tick with nothing due (milliseconds, store writes, HEAD reads), as the host runs it every 30 s;
 * - a run: from its slot coming due in a tick to its Thread starting, the store writes it costs through to settling;
 * - history: an automation's runs, a project's reading and the whole list, in milliseconds and bytes over the wire;
 * - storage: the state file's bytes, and per run kept.
 *
 * `--cpu-prof <file>` keeps a profile of the idle ticks alone.
 *
 * `--gated <share>` is the share of each project's automations with a gate (one in ten by default): its runs each have a
 * key of their own, as a gate's dedupe makes them, and `state.json` keeps inline for an older build the newest run of
 * each of its newest keys (`GATE_KEYS_INLINE`).
 *
 *   npm run bench:automations [-- --projects 5] [--per 10] [--runs 100] [--ticks 40] [--gated 0.1] [--budget-tick-ms 0] [--budget-read-ms 0] [--budget-run-writes 0] [--json <file>] [--cpu-prof <file>]
 */
const { values } = parseArgs({
  options: {
    projects: { type: "string", default: "5" },
    per: { type: "string", default: "10" },
    runs: { type: "string", default: "100" },
    ticks: { type: "string", default: "40" },
    gated: { type: "string", default: "0.1" },
    "budget-tick-ms": { type: "string", default: "0" },
    "budget-read-ms": { type: "string", default: "0" },
    "budget-run-writes": { type: "string", default: "0" },
    json: { type: "string" },
    "cpu-prof": { type: "string" },
  },
})
const projectCount = Number(values.projects)
const per = Number(values.per)
const runsEach = Number(values.runs)
const tickCount = Number(values.ticks)
const gatedShare = Number(values.gated)
/** Whether a project's automation has a gate: the first `--gated` share of each project's. */
const gatedAt = (index: number) => index < Math.round(gatedShare * per)

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const root = await mkdtemp(join(tmpdir(), "mako-bench-automations-"))
const clock = { now: Date.parse("2026-12-01T10:00:20Z") }

/** A brief the size of a real one: an objective, a few lines of each list. */
const brief = {
  objective: "Read what changed in the repository since the last run, check the release notes of every harness Mako pins, and say which ones moved and what each change means for Mako's adapters. ".repeat(3),
  doneWhen: ["Every pinned harness was checked", "Each change has a line on what it means", "Nothing was edited"],
  boundaries: ["Read only", "No pull requests", "No messages to anyone"],
  output: "A short list: harness, from, to, what it means.",
}
const CRONS = ["7 3 * * *", "0 9 * * 1-5", "30 * * * *", "15 */2 * * *", "0 8 * * 1", "45 6 * * *", "0 12 * * *", "20 22 * * 0", "10 7 * * *", "0 */6 * * *"]

function definitionsFor(project: number): AutomationDefinitionInput[] {
  return Array.from({ length: per }, (_, index) => ({
    id: `auto-${project}-${index}`,
    name: `Automation ${project}.${index}`,
    prompt: brief,
    start: { access: "chat", place: "here", whenAway: ["devices", "cloud", "wait"] },
    thread: index % 3 === 0 ? "standing" : "new",
    // One in ten also runs on each commit: the trigger whose tick reads HEAD.
    triggers: [{ kind: "schedule", cron: CRONS[index % CRONS.length]!, timezone: "America/New_York" }, ...(index === 9 ? [{ kind: "commit" as const }] : [])],
    limits: { overlap: "skip", timeoutMin: 30, tokenBudget: 200_000 },
    ...(gatedAt(index) && { gate: { command: "check", timeoutS: 30 } }),
  }))
}

/** A past run as a real one keeps it: started, ended, its Thread, its report and usage, its gate's key. */
function pastRun(project: string, id: string, index: number, at: number, gated: boolean): AutomationRun {
  const occurrence = scheduleOccurrence(at)
  return {
    occurrence, automation: id, project, clientKey: automationClientKey(id, occurrence),
    cause: { kind: "schedule", at }, status: index % 7 === 0 ? "gate-skipped" : "completed", at, startedAt: at + 1_000, endedAt: at + 4 * MINUTE,
    approved: "a".repeat(64),
    ...(index % 7 === 0 ? { why: "Its gate found nothing to do (exit 1)." } : {
      thread: { conversation: automationUuid(`${project}\0${id}\0${occurrence}`), request: automationUuid(`${project}\0${id}\0${occurrence}\0prompt`) },
      result: { status: "done" as const, summary: "Checked the pinned harnesses: two moved. Claude Code 2.1.4 → 2.1.6 changes the permission prompt's wire; Codex 0.92 → 0.93 adds a model. Nothing for the adapters yet. ".repeat(2) },
      report: { decision: index % 2 ? "silent" as const : "notify" as const, outcome: "findings" as const, title: "Two harnesses moved", summary: "Claude Code and Codex moved; no adapter change needed yet, read the notes", at: at + 4 * MINUTE },
      usage: { tokens: 48_000 + index * 10, usd: 0.21 },
      ...(gated && { gate: { key: `key-${index}`, context: { key: `key-${index}`, items: [{ title: "something", ref: "thread:claude:abc" }] } } }),
    }),
  }
}

interface Counts {
  saves: number
  heads: number
  starts: number
}
const counts: Counts = { saves: 0, heads: 0, starts: 0 }
const threads = new Map<string, AutomationThreadReading>()
/** What ticks asked the scheduler for besides the half minute (`soon`). */
const soons: number[] = []
let startedAt: number | undefined
let gateKeys = 0

const stateFolder = join(root, "state")
const store = new AutomationStore(stateFolder)
const save = store.save.bind(store)
store.save = async (required?: boolean) => {
  counts.saves += 1
  await save(required)
}
/** `state.json` as far as the runs it keeps inline. */
const InlineStateSchema = z.object({ projects: z.record(z.string(), z.object({ automations: z.record(z.string(), z.object({ runs: z.array(z.json()).optional() })) })) })

/** The bytes of the runs `state.json` keeps inline, as last written. */
async function inlineBytesWritten(): Promise<number> {
  const kept = InlineStateSchema.parse(JSON.parse(await readFile(store.path, "utf8")))
  return Object.values(kept.projects).flatMap((entry) => Object.values(entry.automations)).reduce((sum, held) => sum + (held.runs?.length ? JSON.stringify(held.runs).length : 0), 0)
}

/** The store's bytes on disk: `state.json`, and each automation's runs file where the store keeps them apart. */
async function storeBytes(): Promise<{ state: number; runs: number; files: number }> {
  const state = (await stat(store.path).catch(() => ({ size: 0 }))).size
  const folder = join(stateFolder, "runs")
  const names = (await readdir(folder).catch((): string[] => [])).filter((name) => name.endsWith(".json"))
  const sizes = await Promise.all(names.map((name) => stat(join(folder, name)).then((info) => info.size)))
  return { state, runs: sizes.reduce((sum, size) => sum + size, 0), files: names.length }
}
const user = new UserAutomations(join(root, "user"), { timezone: () => "America/New_York" })
const projects: string[] = []
for (let index = 0; index < projectCount; index += 1) {
  const folder = join(root, `project-${index}`)
  await mkdir(join(folder, ".mako"), { recursive: true })
  await writeFile(join(folder, ".mako", "automations.json"), JSON.stringify({ version: 2, automations: definitionsFor(index) }, null, 2))
  // A repository with a commit, as a project is: what a commit trigger's tick looks at.
  execFileSync("git", ["-c", "user.name=Someone", "-c", "user.email=someone@example.com", "-c", "commit.gpgsign=false", "init", "-q", "-b", "main"], { cwd: folder })
  execFileSync("git", ["-c", "user.name=Someone", "-c", "user.email=someone@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: folder })
  projects.push(folder)
}
const automations = new Automations({
  store,
  user,
  scheduler: { start: () => () => {}, soon: (afterMs) => void soons.push(afterMs) },
  emit: () => {},
  openProjects: () => projects,
  startThread: async (launch) => {
    counts.starts += 1
    startedAt ??= performance.now()
    threads.set(launch.conversationId, { state: "working" })
    return {}
  },
  threadOf: (conversation) => threads.get(conversation) ?? { state: "unknown" },
  stopThread: async () => {},
  // A project's gate finds something new each time; the person's own skip, so a due default costs no Thread.
  runGate: async (project) => (projects.includes(project) ? { exit: 0, stdout: JSON.stringify({ key: `new-${(gateKeys += 1)}` }), stderr: "" } : { exit: 1, stdout: "", stderr: "" }),
  head: async () => {
    counts.heads += 1
    return { head: "0".repeat(40), branch: "main", subject: "A commit" }
  },
  tell: async () => {},
  asks: { raise: () => "ask", settle: () => {} },
  now: () => clock.now,
})

const say = (line: string) => console.log(line)
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
const p95 = (list: number[]) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * 0.95))] ?? 0
const ms = (value: number) => `${value.toFixed(2)} ms`
const kb = (value: number) => `${(value / 1024).toFixed(1)} KB`
const results: Record<string, number> = {}

try {
  // Turned on as the person would: each reviewed and approved as its file reads.
  for (const project of [...projects, "user:"]) {
    for (const view of (await automations.reading(project)).automations) {
      if (!view.local.enabled) await automations.setEnabled(project, view.definition.id, true, view.fingerprint)
    }
  }
  // Each automation's history: `--runs` past runs, an hour apart, newest first.
  const all = (await automations.read()).projects.flatMap((reading) => reading.automations.map((view) => ({ project: reading.project, id: view.definition.id })))
  for (const { project, id } of all) {
    const gated = projects.includes(project) && gatedAt(Number(id.split("-").at(-1)))
    for (let index = runsEach - 1; index >= 0; index -= 1) store.putRun(pastRun(project, id, index, clock.now - (index + 1) * HOUR, gated))
  }
  await store.save()
  const bytes = await storeBytes()
  const fileBytes = bytes.state + bytes.runs
  // What one save writes: `state.json`, and one automation's runs file when a run changed (all of it, kept whole).
  let saveBytes = bytes.state + (bytes.files ? bytes.runs / bytes.files : 0)
  const totalRuns = all.length * runsEach
  say(`world: ${projects.length} projects × ${per} + ${all.length - projects.length * per} of the person's own = ${all.length} automations on, ${totalRuns.toLocaleString()} runs kept`)
  say(`storage: ${kb(fileBytes)} (state.json ${kb(bytes.state)}${bytes.files ? `, ${bytes.files} runs files ${kb(bytes.runs)}` : ""}), ${(fileBytes / Math.max(1, totalRuns)).toFixed(0)} bytes a run; a save writes ${kb(saveBytes)}`)
  results.inlineBeforeReadBytes = await inlineBytesWritten()
  say(`  before a tick reads the definitions, inline for an older build: ${kb(results.inlineBeforeReadBytes)} (all it might need)`)
  // What one whole-file write costs, and reading the file back as a host starts.
  const saveTimes: number[] = []
  for (let round = 0; round < 5; round += 1) {
    const started = performance.now()
    await save()
    saveTimes.push(performance.now() - started)
  }
  const loadTimes: number[] = []
  for (let round = 0; round < 3; round += 1) {
    const fresh = new AutomationStore(stateFolder)
    const started = performance.now()
    await fresh.load()
    loadTimes.push(performance.now() - started)
  }
  say(`  one save ${ms(median(saveTimes))}; reading it all as a host starts ${ms(median(loadTimes))}`)
  results.saveMs = median(saveTimes)
  results.loadMs = median(loadTimes)
  results.automations = all.length
  results.runsKept = totalRuns
  results.stateBytes = fileBytes
  results.bytesPerRun = Math.round(fileBytes / Math.max(1, totalRuns))

  // Idle: ticks 30 s apart over a stretch with no slot due (10:00:20 to 10:20:20 holds none of the crons above).
  await automations.tick(clock.now)
  const idle: number[] = []
  const before = { ...counts }
  const profiler = values["cpu-prof"] ? new Session() : undefined
  if (profiler) {
    profiler.connect()
    await profiler.post("Profiler.enable")
    await profiler.post("Profiler.start")
  }
  const idleCpu: number[] = []
  for (let tick = 0; tick < tickCount; tick += 1) {
    clock.now += 30_000
    const started = performance.now()
    const cpu = process.cpuUsage()
    await automations.tick(clock.now)
    idle.push(performance.now() - started)
    const used = process.cpuUsage(cpu)
    idleCpu.push((used.user + used.system) / 1000)
    if (clock.now > Date.parse("2026-12-01T10:29:00Z")) clock.now = Date.parse("2026-12-01T10:00:20Z")
  }
  if (profiler && values["cpu-prof"]) {
    const { profile } = await profiler.post("Profiler.stop")
    await writeFile(values["cpu-prof"], JSON.stringify(profile))
    profiler.disconnect()
  }
  const idleSaves = (counts.saves - before.saves) / tickCount
  const idleHeads = (counts.heads - before.heads) / tickCount
  say(`idle tick: median ${ms(median(idle))} (CPU ${ms(median(idleCpu))}), p95 ${ms(p95(idle))}; ${idleSaves.toFixed(2)} store writes and ${idleHeads.toFixed(2)} HEAD reads a tick`)
  say(`  an hour idle at one tick every 30 s: ${ms(median(idle) * 120)} of the loop, ${(idleSaves * 120).toFixed(0)} saves, ${(idleHeads * 120).toFixed(0)} HEAD reads with git (2 processes each)`)
  // What `state.json` keeps inline for a build from before the run files (`inlineRuns`), once a tick read what each
  // definition makes that build decide by (its daily limit, its gate), and what a save writes then.
  await store.save()
  const read = await storeBytes()
  saveBytes = read.state + (read.files ? read.runs / read.files : 0)
  results.inlineBytes = await inlineBytesWritten()
  say(`  after it, inline for an older build: ${kb(results.inlineBytes)}; state.json ${kb(read.state)}, a save writes ${kb(saveBytes)}`)
  results.stateJsonBytes = read.state
  results.saveBytes = Math.round(saveBytes)
  results.idleTickMs = median(idle)
  results.idleTickCpuMs = median(idleCpu)
  results.idleTickP95Ms = p95(idle)
  results.idleWritesPerHour = idleSaves * 120
  results.idleHeadReadsPerHour = idleHeads * 120

  // A run: the tick before 10:30 (a slot of `30 * * * *`), then the tick it asks for at the slot, or the next half
  // minute's when it asks for none, to its Thread starting.
  const slot = Date.parse("2026-12-01T10:30:00Z")
  clock.now = slot - 20_000
  soons.length = 0
  await automations.tick(clock.now)
  const aimed = soons.at(-1)
  clock.now += aimed ?? 30_000
  const runBefore = { ...counts }
  startedAt = undefined
  const tickStarted = performance.now()
  await automations.tick(clock.now)
  const dueTick = performance.now() - tickStarted
  const fired = counts.starts - runBefore.starts
  assert.ok(fired > 0, "a slot came due")
  const toStart = (startedAt ?? performance.now()) - tickStarted
  const lateMs = clock.now - slot + toStart
  const startWrites = counts.saves - runBefore.saves
  // Each fired run's Thread ends; the next tick settles them.
  for (const [conversation] of threads) threads.set(conversation, { state: "ended", status: "done", summary: "Nothing moved." })
  const settleBefore = { ...counts }
  clock.now += 30_000
  const settleStarted = performance.now()
  await automations.tick(clock.now)
  const settleMs = performance.now() - settleStarted
  const settleWrites = counts.saves - settleBefore.saves
  const writesPerRun = (startWrites + settleWrites) / fired
  say(`a run: ${fired} slots due in one tick; ${ms(toStart)} from the tick to the first Thread's start, the tick ${ms(dueTick)}; ${startWrites} writes to start them, ${settleWrites} to settle (${ms(settleMs)}): ${writesPerRun.toFixed(1)} saves a run, ${kb(writesPerRun * saveBytes)} written a run`)
  say(aimed === undefined
    ? `  due to start: no tick is aimed at the slot, so it waits for the half-minute tick: 0–33 s (16.5 s on average), here ${ms(lateMs)}`
    : `  due to start: the tick before it aimed one at the slot, ${aimed} ms on: its first Thread started ${ms(lateMs)} after its minute`)
  results.slotToStartMs = lateMs
  results.dueTickMs = dueTick
  results.tickToStartMs = toStart
  results.writesPerRun = writesPerRun
  results.bytesWrittenPerRun = writesPerRun * saveBytes

  // History: an automation's runs, a project's reading, the whole list, as the desk asks for them.
  const target = all[0]!
  const runsTimes: number[] = []
  const readingTimes: number[] = []
  const readTimes: number[] = []
  const reads = { runs: runsTimes, reading: readingTimes, read: readTimes }
  let runsBytes = 0
  let readingBytes = 0
  let readBytes = 0
  for (let round = 0; round < 20; round += 1) {
    let started = performance.now()
    runsBytes = JSON.stringify(automations.runs(target.project, target.id, 50)).length
    reads.runs.push(performance.now() - started)
    started = performance.now()
    readingBytes = JSON.stringify(await automations.reading(projects[0]!)).length
    reads.reading.push(performance.now() - started)
    started = performance.now()
    readBytes = JSON.stringify(await automations.read()).length
    reads.read.push(performance.now() - started)
  }
  say(`history: one automation's 50 runs ${ms(median(reads.runs))} (${kb(runsBytes)}); a project's reading ${ms(median(reads.reading))} (${kb(readingBytes)}); the whole list ${ms(median(reads.read))} (${kb(readBytes)})`)
  results.runsReadMs = median(reads.runs)
  results.runsReadBytes = runsBytes
  results.projectReadingMs = median(reads.reading)
  results.projectReadingBytes = readingBytes
  results.listReadMs = median(reads.read)
  results.listReadBytes = readBytes

  if (values.json) await writeFile(values.json, `${JSON.stringify(results, null, 2)}\n`)
  const budgetTick = Number(values["budget-tick-ms"])
  if (budgetTick > 0) assert.ok(median(idle) <= budgetTick, `an idle tick took ${ms(median(idle))}, over its budget of ${ms(budgetTick)}`)
  const budgetRead = Number(values["budget-read-ms"])
  if (budgetRead > 0) assert.ok(median(reads.read) <= budgetRead, `the whole list took ${ms(median(reads.read))}, over its budget of ${ms(budgetRead)}`)
  const budgetWrites = Number(values["budget-run-writes"])
  if (budgetWrites > 0) assert.ok(writesPerRun <= budgetWrites, `a run wrote the store ${writesPerRun.toFixed(1)} times, over its budget of ${budgetWrites}`)
} finally {
  await rm(root, { recursive: true, force: true })
}
