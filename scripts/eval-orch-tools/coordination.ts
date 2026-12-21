import "../lib/scratch-git.mjs"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { homedir, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { errorMessage } from "@mako/host/contracts/error-message"
import { mapLimit } from "@mako/protocol/map-limit"
import { removeScratchSync } from "../lib/scratch-processes.mjs"
import { COORDINATION_CASES, startSteps, startsWords, type CoordinationCase, type PlannedCase } from "./coordination-cases.ts"
import { effects, measured, type CoordinationResult, type FinSnapshot } from "./coordination-measure.ts"
import { CoordinationWorld, coordinationProject, LIVE_ONLY, type Snapshot } from "./coordination-world.ts"

/**
 * `npm run eval:coordination`: how a lead and its Fins work together, on each harness and in mixed pairs, through a real
 * host of this checkout's build and the real harness builds Mako pins. See `docs/eval-orch-tools.md`.
 */
const SCRIPTED = ["claude", "codex", "grok", "opencode", "devin", "antigravity"]
const { values } = parseArgs({ options: {
  live: { type: "boolean", default: false },
  pairs: { type: "string" },
  case: { type: "string" },
  samples: { type: "string", default: "1" },
  at: { type: "string", default: "4" },
  model: { type: "string", multiple: true },
  builds: { type: "string" },
  slow: { type: "string", default: "12" },
  seconds: { type: "string" },
  out: { type: "string" },
  keep: { type: "boolean", default: false },
} })
const mode = values.live ? "live" : "scripted"
const pairs = (values.pairs ?? SCRIPTED.map((harness) => `${harness}:${harness}`).join(",")).split(",").map((pair) => {
  const [lead = "", fin = lead] = pair.split(":")
  return { lead, fin }
})
const wanted = values.case?.split(",")
const unknown = wanted?.filter((id) => !COORDINATION_CASES.some((each) => each.id === id))
if (unknown?.length) throw new Error(`no scenario ${unknown.join(", ")}; there are ${COORDINATION_CASES.map(({ id }) => id).join(", ")}`)
const cases = COORDINATION_CASES.filter(({ id }) => !wanted || wanted.includes(id))
const harnesses = [...new Set(pairs.flatMap(({ lead, fin }) => [lead, fin]))]
if (mode === "scripted" && harnesses.some((harness) => LIVE_ONLY.has(harness))) throw new Error(`${harnesses.filter((harness) => LIVE_ONLY.has(harness)).join(", ")} has no stand-in model: run it with --live`)
const models = new Map((values.model ?? []).map((named) => {
  const at = named.indexOf("=")
  return [named.slice(0, at), named.slice(at + 1)] as const
}))
if (mode === "live") for (const harness of harnesses) if (!models.has(harness)) throw new Error(`name ${harness}'s model with --model ${harness}=<id>: a live run never takes a harness's default`)
const slowSeconds = Number(values.slow)
/** How long a run may take before what it still lacks is its failure. */
const LIMIT_MS = 1_000 * Number(values.seconds ?? (mode === "live" ? 240 : 75))
/** Once everything is in place, how long nothing may move before the run is over: past the wakes' own two-second window. */
const QUIET_MS = mode === "live" ? 6_000 : 4_000

const builds = resolve(values.builds ?? process.env.MAKO_HARNESS_BUILDS ?? join(homedir(), ".mako", "harness-builds"))
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-coordination-")))
interface Run { each: CoordinationCase; lead: string; fin: string; sample: number; tag: string; project: string; plan: PlannedCase; began: number; load: number; conversation?: string }
let count = 0
// Every pair takes a scenario before any takes the next, so a busy minute falls on all of them alike.
const runs: Run[] = Array.from({ length: Number(values.samples) }, (_, sample) => sample).flatMap((sample) => cases.flatMap((each) => pairs.map(({ lead, fin }): Run => {
  const tag = `${(++count).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 6)}`
  return { each, lead, fin, sample, tag, project: join(root, "projects", tag), plan: each.plan({ tag, fin, slowSeconds }), began: 0, load: 0 }
})))
const world = await CoordinationWorld.open({ root, mode, harnesses, builds, trusted: runs.map(({ project }) => project) })
let closing: Promise<void> | undefined
async function keepLog(): Promise<void> {
  if (values.out) writeFileSync(join(values.out, "host.log"), world.log().join("\n"))
}
const close = () => closing ??= keepLog().then(() => world.close()).then(() => { if (!values.keep) removeScratchSync(root); else console.log(`kept ${root}`) })
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().finally(() => process.exit(130)))

const finsOf = async (lead: Snapshot): Promise<FinSnapshot[]> => {
  const children = (lead.nativeAgents?.agents ?? []).flatMap(({ child }) => child?.conversation ? [{ name: child.name ?? "fin", conversation: child.conversation }] : [])
  return Promise.all(children.map(async ({ name, conversation }) => ({ name, snapshot: await world.snapshot(conversation) })))
}
const resting = (snapshot: Snapshot) => snapshot.session.status !== "running" && snapshot.session.status !== "starting" && snapshot.requests.every(({ status }) => !["queued", "dispatching", "running", "sending"].includes(status))

async function begin(run: Run): Promise<void> {
  coordinationProject(run.project, slowSeconds, world.home.env, run.plan.files)
  const mark = `[cx:${run.tag}:lead]`
  if (mode === "scripted") {
    world.agents.push({ mark, harness: run.lead, steps: [...startSteps(run.plan, { tag: run.tag, fin: run.fin, slowSeconds }), ...run.plan.script, ...run.plan.later?.script ?? []] })
    run.plan.fins.forEach((fin, index) => world.agents.push({ mark: `[cx:${run.tag}:${index}]`, harness: run.fin, steps: fin.script }))
  }
  run.load = Math.round(loadavg()[0]! * 10) / 10
  run.began = Date.now()
  run.conversation = await world.lead(run.lead, run.project, `${mode === "scripted" ? `${mark} ` : ""}${startsWords(run.plan, run.fin)}`, models.get(run.lead))
}

const working = (run: Run) => existsSync(join(run.project, `slow-f1-${run.tag}.started`))
async function follow(run: Run, from = Date.now()): Promise<CoordinationResult> {
  const deadline = from + LIMIT_MS
  let still: number | undefined
  let seen = ""
  let said = !run.plan.later
  let lead: Snapshot | undefined
  let fins: FinSnapshot[] = []
  let timedOut = false
  for (;; await delay(300)) {
    lead = await world.snapshot(run.conversation!).catch(() => lead)
    if (lead) fins = await finsOf(lead).catch(() => fins)
    if (!said && lead && working(run) && resting(lead)) {
      said = true
      await world.say(run.conversation!, run.plan.later!.says)
      continue
    }
    const now = JSON.stringify([lead?.blocks.length, lead?.requests.map(({ status }) => status), fins.map(({ snapshot }) => [snapshot.blocks.length, snapshot.requests.map(({ status }) => status)])])
    if (now !== seen) still = undefined
    seen = now
    if (said && lead && !effects(run.plan, run.project, false).length && resting(lead) && fins.every(({ snapshot }) => resting(snapshot))) {
      still ??= Date.now()
      if (Date.now() - still >= QUIET_MS) break
    } else still = undefined
    // A turn a harness refused outright won't be made good by waiting; one a restart cut, Mako goes on with.
    if (Date.now() > deadline || !run.plan.restarts && lead?.session.status === "failed" && resting(lead) && fins.every(({ snapshot }) => resting(snapshot))) {
      timedOut = true
      break
    }
  }
  if (!lead) throw new Error(`${run.lead}'s conversation never answered`)
  const requests = mode === "scripted" ? {
    lead: world.modelRequests.filter(({ mark }) => mark === `[cx:${run.tag}:lead]`).map(({ at }) => at),
    fins: world.modelRequests.filter(({ mark }) => mark.startsWith(`[cx:${run.tag}:`) && !mark.endsWith(":lead]")).map(({ at }) => at),
  } : undefined
  if (values.out) {
    mkdirSync(join(values.out, "runs"), { recursive: true })
    writeFileSync(join(values.out, "runs", `${run.each.id}-${run.lead}-${run.fin}-${run.sample}.json`), JSON.stringify({ lead, fins }, null, 1))
    for (const [mark, heard] of world.lastHeard) if (mark.startsWith(`[cx:${run.tag}:`)) writeFileSync(join(values.out, "runs", `${run.each.id}-${run.lead}-${run.fin}-${run.sample}.${mark.slice(1, -1).split(":").at(-1)}.txt`), heard)
  }
  return measured({ id: run.each.id, lead: run.lead, fin: run.fin, mode, sample: run.sample, plan: run.plan, project: run.project, leadSnapshot: lead, fins, began: run.began, ended: still ?? Date.now(), load: run.load, timedOut, ...requests && { requests } })
}

const results: CoordinationResult[] = []
function done(result: CoordinationResult): void {
  results.push(result)
  const ms = (value: number | undefined) => value === undefined ? "-" : `${(value / 1000).toFixed(1)}s`
  console.log(`${result.ok ? "ok  " : "FAIL"} ${result.case.padEnd(9)} ${`${result.lead}>${result.fin}`.padEnd(24)} ${`${result.seconds}s`.padStart(6)}  turn ${ms(result.toTurnMs)} first ${ms(result.toFirstMs)} acted ${ms(result.toActedMs)} send ${ms(result.sendToFinMs)}  wakes ${result.wakes} (${result.newsCharacters} ch) steps ${result.leadSteps}/${result.finSteps}${result.faults.length ? `\n       ${result.faults.join("\n       ")}` : ""}${[...result.refused, ...result.detours].map((each) => `\n     · ${each}`).join("")}`)
  if (values.out) writeFileSync(join(values.out, "coordination.jsonl"), `${results.map((each) => JSON.stringify(each)).join("\n")}\n`)
}
const failed = (run: Run, why: string): CoordinationResult => ({ case: run.each.id, lead: run.lead, fin: run.fin, mode, sample: run.sample, ok: false, faults: [why], seconds: Math.round((Date.now() - run.began) / 100) / 10, wakes: 0, newsCharacters: 0, leadSteps: 0, finSteps: 0, refused: [], detours: [], load: run.load })

try {
  if (values.out) mkdirSync(values.out, { recursive: true })
  for (const [harness, model] of models) await world.finModel(harness, { model })
  const steady = runs.filter(({ plan }) => !plan.restarts)
  await mapLimit(steady, Number(values.at), async (run) => done(await begin(run).then(() => follow(run)).catch((error) => failed(run, errorMessage({ error })))))
  // One crash for all of them: the host dies once each one's Fin is at its command.
  const crashing = runs.filter(({ plan }) => plan.restarts)
  if (crashing.length) {
    await Promise.all(crashing.map(begin))
    for (const deadline = Date.now() + LIMIT_MS; !crashing.every(working) && Date.now() < deadline; await delay(200));
    await delay(1_000)
    await world.crash()
    await world.start()
    const from = Date.now()
    await Promise.all(crashing.map(async (run) => done(await follow(run, from).catch((error) => failed(run, errorMessage({ error }))))))
  }
} finally {
  await close()
}
const passed = results.filter(({ ok }) => ok).length
console.log(`${passed} of ${results.length} passed; load ${loadavg().map((each) => each.toFixed(0)).join(" ")}`)
if (passed < results.length) process.exitCode = 1
