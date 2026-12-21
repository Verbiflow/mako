import "../lib/scratch-git.mjs"
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { errorMessage } from "@mako/host/contracts/error-message"
import { mapLimit } from "@mako/protocol/map-limit"
import { removeScratchSync } from "../lib/scratch-processes.mjs"
import { ToolArgs } from "./cases.ts"
import { CHOICE_CASES, type ChoiceCase } from "./choice-cases.ts"
import { total, toolName } from "./coordination-measure.ts"
import { CoordinationWorld, coordinationProject, type Block, type Snapshot, type Tokens } from "./coordination-world.ts"

/**
 * `npm run eval:choices`: what a Thread chooses to do itself, to answer and to give a Fin, on real harnesses through a
 * real host. `--host <mako-host.js>` runs another build's host on the same cases, for a before and an after. See
 * `docs/eval-orch-tools.md`.
 */
const { values } = parseArgs({ options: {
  harness: { type: "string", default: "claude" },
  model: { type: "string", multiple: true },
  case: { type: "string" },
  samples: { type: "string", default: "3" },
  at: { type: "string", default: "2" },
  seconds: { type: "string", default: "300" },
  host: { type: "string" },
  /** Beneath the last message of a case, in Mako's own note: what a host would say there. */
  note: { type: "string", multiple: true },
  label: { type: "string", default: "now" },
  builds: { type: "string" },
  out: { type: "string" },
} })
const harnesses = values.harness.split(",")
const models = new Map((values.model ?? []).map((named) => [named.slice(0, named.indexOf("=")), named.slice(named.indexOf("=") + 1)] as const))
for (const harness of harnesses) if (!models.has(harness)) throw new Error(`name ${harness}'s model with --model ${harness}=<id>: a live run never takes a harness's default`)
const wanted = values.case?.split(",")
const cases = CHOICE_CASES.filter(({ id }) => !wanted || wanted.includes(id))
if (!cases.length) throw new Error(`no such case; there are ${CHOICE_CASES.map(({ id }) => id).join(", ")}`)
const LIMIT_MS = 1_000 * Number(values.seconds)
const QUIET_MS = 6_000

/** What one run came to, as `--out` keeps it. */
interface ChoiceResult {
  label: string
  case: string
  harness: string
  sample: number
  /** The choice the case asks for, and what came of it. */
  chose: boolean
  right: boolean
  why: string[]
  fins: number
  /** The turns those Fins were started in. */
  startTurns: number
  /** Its messages to its Fins on the last of the work, and the Fins that were handed an earlier one's. */
  sends: number
  handed: number
  edited: boolean
  seconds: number
  /** Until the lead's first turn on the last message ended. */
  turnSeconds: number
  calls: number
  tokens: { lead: Tokens; fins: Tokens }
  /** How full the lead's context was at the end. */
  context?: number
  /** Each Fin's reports: their status and length. */
  reports: { status: string; characters: number }[]
  briefs: number[]
  load: number
}

const tools = (snapshot: Snapshot): Block[] => snapshot.blocks.filter((block) => block.type === "tool")
function argsOf(block: Block): ToolArgs {
  try { return ToolArgs.parse(JSON.parse(block.input ?? "{}")) } catch { return {} }
}
const resting = (snapshot: Snapshot) => snapshot.session.status !== "running" && snapshot.session.status !== "starting" && snapshot.requests.every(({ status }) => !["queued", "dispatching", "running", "sending"].includes(status))

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-choices-")))
interface Run { each: ChoiceCase; harness: string; sample: number; project: string }
const runs: Run[] = Array.from({ length: Number(values.samples) }, (_, sample) => sample).flatMap((sample) => cases.flatMap((each) => harnesses.map((harness): Run => ({ each, harness, sample, project: join(root, "projects", `${each.id}-${harness}-${sample}`) }))))
const world = await CoordinationWorld.open({ root, mode: "live", harnesses, builds: resolve(values.builds ?? process.env.MAKO_HARNESS_BUILDS ?? join(homedir(), ".mako", "harness-builds")), trusted: runs.map(({ project }) => project), ...values.host && { host: resolve(values.host) } })
let closing: Promise<void> | undefined
const close = () => closing ??= world.close().then(() => removeScratchSync(root))
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().finally(() => process.exit(130)))

const finsOf = (lead: Snapshot): Promise<{ name: string; conversation: string; snapshot: Snapshot }[]> =>
  Promise.all((lead.nativeAgents?.agents ?? []).flatMap(({ child }) => child?.conversation ? [{ name: child.name ?? "fin", conversation: child.conversation }] : []).map(async (fin) => ({ ...fin, snapshot: await world.snapshot(fin.conversation) })))

/** Resolves once the lead rests, and its Fins too when `whole`, with nothing new for a while. */
async function rested(conversation: string, turns: number, whole: boolean, deadline: number): Promise<{ lead: Snapshot; ended: number; timedOut: boolean }> {
  let still: number | undefined
  let seen = ""
  for (;; await delay(400)) {
    const lead = await world.snapshot(conversation)
    const fins = whole ? await finsOf(lead).catch(() => []) : []
    const now = JSON.stringify([lead.blocks.length, lead.requests.map(({ status }) => status), fins.map(({ snapshot }) => snapshot.blocks.length)])
    if (now !== seen) still = undefined
    seen = now
    const over = lead.requests.length >= turns && resting(lead) && fins.every(({ snapshot }) => resting(snapshot))
    still = over ? still ?? Date.now() : undefined
    if (still && Date.now() - still >= (whole ? QUIET_MS : 1_500)) return { lead, ended: still, timedOut: false }
    if (Date.now() > deadline) return { lead, ended: Date.now(), timedOut: true }
  }
}

const git = (project: string, ...args: string[]): string => execFileSync("git", args, { cwd: project, env: world.home.env, encoding: "utf8" })
/** What changed in the project: its own checkout, and any branch a Fin worked on in a worktree of its own. */
const changed = (project: string): boolean => git(project, "status", "--porcelain").trim() !== "" || git(project, "rev-list", "--all", "--count").trim() !== "1"

async function one({ each, harness, sample, project }: Run): Promise<ChoiceResult> {
  coordinationProject(project, 1, world.home.env, each.files)
  const load = Math.round(loadavg()[0]! * 10) / 10
  const words = each.says.map((text, index) => index === each.says.length - 1 && values.note ? `[mako]\n${values.note.join("\n")}\n[/mako]\n\n${text}` : text)
  let began = Date.now()
  const deadline = began + LIMIT_MS * Math.max(1, words.length / 2)
  const conversation = await world.lead(harness, project, words[0]!, models.get(harness))
  for (const [index, text] of words.slice(1).entries()) {
    await rested(conversation, index + 1, true, deadline)
    began = Date.now()
    await world.say(conversation, text)
  }
  const chosen = await rested(conversation, words.length, false, each.chosenBySeconds ? Math.min(deadline, Date.now() + each.chosenBySeconds * 1_000) : deadline)
  const last = each.settles === "choice" ? chosen : await rested(conversation, words.length, true, deadline)
  const fins = await finsOf(last.lead)
  if (each.settles === "choice") for (const each of [...fins.map((fin) => fin.conversation), conversation]) await world.call("mako:live-cancel", each)
  const lead = last.lead
  const starts = tools(lead).filter((block) => toolName(harness, block) === "agents_start" && !/"refused"/.test(block.output ?? ""))
  const edited = changed(project)
  const why: string[] = []
  if (last.timedOut && each.settles === "work") why.push("it never settled")
  if (lead.session.status === "failed") why.push(`its session failed: ${lead.session.error ?? ""}`)
  if (each.readOnly && edited) why.push("it changed files nobody asked it to change")
  const count = fins.length
  const since = lead.requests.findLast((request) => request.text.includes(each.says.at(-1)!))?.dispatchedAt ?? 0
  const toFins = tools(lead).filter((block) => toolName(harness, block) === "agents_send" && (block.at ?? 0) >= since && !/"refused"/.test(block.output ?? "") && !/^(?:apex|thread):/.test(String(argsOf(block).to ?? "")))
  const went = !each.goes || (each.goes === "same") === toFins.length > 0
  const chose = count >= each.fins.min && count <= each.fins.max && !(each.readOnly && edited) && went
  if (!went) why.push(each.goes === "same" ? "nothing went to the Fin it has" : `${toFins.length} messages gave the finished Fin the work`)
  if (count < each.fins.min || count > each.fins.max) why.push(`${count} Fins`)
  const briefs = starts.map((block) => block.input ?? "")
  if (each.pieces && count) {
    const held = briefs.map((brief) => each.pieces!.filter((piece) => brief.includes(`services/${piece}`)))
    for (const piece of each.pieces) if (!held.some((pieces) => pieces.includes(piece))) why.push(`no Fin has ${piece}`)
  }
  const said = lead.blocks.filter((block) => block.type === "text" || block.type === "assistant").map((block) => block.text ?? "").join("\n")
  for (const answer of each.answers ?? []) if (!answer.test(said)) why.push(`its answer lacks ${answer}`)
  if (each.check) {
    const file = join(project, "choice-check.mjs")
    writeFileSync(file, each.check)
    const checked = spawnSync(process.execPath, [file], { cwd: project, env: world.home.env, encoding: "utf8", timeout: 20_000 })
    rmSync(file)
    if (checked.status !== 0) why.push(`the check failed: ${/(?:Assertion)?Error.*/.exec(checked.stderr)?.[0] ?? checked.stderr.slice(0, 160)}`)
  }
  const reports = fins.flatMap(({ snapshot }) => tools(snapshot).filter((block) => toolName(harness, block) === "agents_report")).map((block) => ({ status: /"?status"?\s*:\s*\\?"([a-z-]+)/.exec(block.input ?? "")?.[1] ?? "?", characters: String(argsOf(block).summary ?? "").length }))
  if (values.out) {
    mkdirSync(join(values.out, "runs"), { recursive: true })
    writeFileSync(join(values.out, "runs", `${values.label}-${each.id}-${harness}-${sample}.json`), JSON.stringify({ lead, fins }, null, 1))
  }
  const used = lead.session.usage?.used
  return {
    label: values.label, case: each.id, harness, sample, chose, right: !why.length, why, fins: count,
    startTurns: new Set(starts.map((block) => lead.requests.findLastIndex((request) => (request.dispatchedAt ?? 0) <= (block.at ?? 0)))).size,
    sends: toFins.length, handed: fins.filter(({ snapshot }) => /^- fin:\S+ did the work before yours/m.test(snapshot.requests[0]?.text ?? "")).length,
    edited, seconds: Math.round((last.ended - began) / 100) / 10, turnSeconds: Math.round((chosen.ended - began) / 100) / 10, calls: tools(lead).length,
    tokens: { lead: total([lead]), fins: total(fins.map(({ snapshot }) => snapshot)) }, ...used !== undefined && { context: used },
    reports, briefs: briefs.map((brief) => brief.length), load,
  }
}

const results: ChoiceResult[] = []
try {
  if (values.out) mkdirSync(values.out, { recursive: true })
  for (const [harness, model] of models) await world.finModel(harness, { model })
  await mapLimit(runs, Number(values.at), async (run) => {
    const result = await one(run).catch((error: Error) => error)
    if (result instanceof Error) return console.log(`ERR  ${run.each.id} ${run.harness}: ${errorMessage({ error: result })}`)
    results.push(result)
    const spent = (tokens: Tokens) => Math.round((tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output) / 1000)
    console.log(`${result.right ? "ok  " : "FAIL"} ${result.case.padEnd(11)} ${result.harness.padEnd(8)} fins ${result.fins}${result.startTurns > 1 ? ` in ${result.startTurns} turns` : ""}${result.sends ? ` sent ${result.sends}` : ""}${result.handed ? ` handed ${result.handed}` : ""}  ${result.edited ? "edited" : "read  "} ${`${result.seconds}s`.padStart(7)} (turn ${result.turnSeconds}s) calls ${result.calls} lead ${spent(result.tokens.lead)}k fins ${spent(result.tokens.fins)}k${result.why.length ? `\n       ${result.why.join("\n       ")}` : ""}`)
    if (values.out) appendFileSync(join(values.out, "choices.jsonl"), `${JSON.stringify(result)}\n`)
  })
} finally {
  await close()
}
console.log(`${results.filter(({ chose }) => chose).length} of ${results.length} chose well, ${results.filter(({ right }) => right).length} right; load ${loadavg().map((each) => each.toFixed(0)).join(" ")}`)
