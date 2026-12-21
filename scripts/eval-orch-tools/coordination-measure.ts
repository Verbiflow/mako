import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { bareName, isShell, shellCommand } from "./names.ts"
import { ToolArgs } from "./cases.ts"
import type { PlannedCase } from "./coordination-cases.ts"
import type { Block, Request, Snapshot, Tokens } from "./coordination-world.ts"

/** What one run of a scenario came to: the row `coordination.ts` prints, writes and compares. */
export interface CoordinationResult {
  case: string
  lead: string
  fin: string
  mode: "scripted" | "live"
  sample: number
  ok: boolean
  /** Why it isn't ok, or what it took that it shouldn't have; empty for a clean run. */
  faults: string[]
  seconds: number
  /** From the Fin's last report being answered: to its lead's turn on it, to that turn's first word or call, to the action done. */
  toTurnMs?: number
  toFirstMs?: number
  toActedMs?: number
  /** The person's correction, from the lead's `agents_send` answering to the Fin's next call. */
  sendToFinMs?: number
  /** Turns the lead took that the person didn't start. */
  wakes: number
  /** The characters of news those turns began with. */
  newsCharacters: number
  /** The lead's model requests from the last report on (scripted), or its calls and closing answer (live). */
  leadSteps: number
  finSteps: number
  tokens?: { lead: Tokens; fins: Tokens }
  usd?: number
  /** Calls refused or failed, each as its tool and the first words of why. */
  refused: string[]
  /** Its own subagent tool, a poll of its Fins, or a sleep, by either side. */
  detours: string[]
  /** 1-minute load of this computer as the run began. */
  load: number
}

const FAILED = /fail|error|reject|denied|cancel/i
const SLEEPS = /(^|[;&|]\s*)sleep\s+\d/

const lines = (project: string, file: string): string[] | undefined => {
  const path = join(project, file)
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter(Boolean) : undefined
}

/** What the project's files say is still missing or wrong; `final` also counts what only shows once nothing more comes. */
export function effects(plan: PlannedCase, project: string, final: boolean): string[] {
  const faults: string[] = []
  for (const [file, wanted] of Object.entries(plan.expects)) {
    const found = lines(project, file) ?? []
    for (const line of wanted) if (!found.includes(line)) faults.push(`${file} lacks "${line}"`)
    if (final && found.length > wanted.length) faults.push(`${file} holds ${found.length} lines, not ${wanted.length}: ${found.join(" | ").slice(0, 120)}`)
  }
  if (final) for (const file of plan.never ?? []) if (existsSync(join(project, file))) faults.push(`${file} exists: what had to stop finished`)
  return faults
}

const args = (block: Block): ToolArgs => {
  try { return ToolArgs.parse(JSON.parse(block.input ?? "{}")) } catch { return { command: block.input ?? "" } }
}

const tools = (snapshot: Snapshot): Block[] => snapshot.blocks.filter((block) => block.type === "tool")
/** The harness's tool, by the name its own prompt gives it: Codex and OpenCode call Mako's from code, which names them in its input. */
export function toolName(harness: string, block: Block): string {
  const bare = bareName(harness, block.name ?? block.title ?? "tool")
  if (bare.startsWith("agents_") || bare === "wait") return bare
  // Looking a tool up by its name is no call of it.
  if (/^search|_search$|^grep/i.test(bare) || /^search/i.test(block.title ?? "")) return bare
  // Grok names it `mako__agents_report`; in code, a call is what opens its arguments.
  return /(?:\b|__)(agents_[a-z]+)\b/.exec(block.title ?? "")?.[1] ?? (isShell(harness, bare) ? undefined : /(?:\b|__)(agents_[a-z]+)\(/.exec(block.input ?? "")?.[1]) ?? bare
}

function detoursOf(who: string, harness: string, snapshot: Snapshot): string[] {
  return tools(snapshot).flatMap((block) => {
    const name = toolName(harness, block)
    if (name === "native_spawn") return [`${who} called its own ${block.name ?? "subagent tool"}`]
    if (/agents_(list|status|wait|read)$/.test(name)) return [`${who} called ${name}`]
    return isShell(harness, block.name ?? "") && SLEEPS.test(shellCommand(args(block))) ? [`${who} slept`] : []
  })
}

function refusedOf(who: string, harness: string, snapshot: Snapshot): string[] {
  return tools(snapshot).flatMap((block) => {
    const said = block.output ?? ""
    const refusal = /"refused":\s*"?([^"}]{0,140})/.exec(said)?.[1]
    if (!refusal && !FAILED.test(block.status ?? "")) return []
    return [`${who} ${toolName(harness, block)}: ${(refusal ?? said).replace(/\s+/g, " ").slice(0, 140)}`]
  })
}

const startedBy = (request: Request): string => request.actor?.kind ?? "person"
const NONE: Tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
export const total = (snapshots: readonly Snapshot[]): Tokens => snapshots.reduce((sum, { session }) => {
  const spent = session.usage?.tokens ?? NONE
  return { input: sum.input + spent.input, cacheRead: sum.cacheRead + spent.cacheRead, cacheWrite: sum.cacheWrite + spent.cacheWrite, output: sum.output + spent.output }
}, NONE)

export interface FinSnapshot { name: string; snapshot: Snapshot }

export function measured(input: {
  id: string; lead: string; fin: string; mode: "scripted" | "live"; sample: number; plan: PlannedCase; project: string
  leadSnapshot: Snapshot; fins: readonly FinSnapshot[]; began: number; ended: number; load: number; timedOut: boolean
  /** When each of the lead's and Fins' model requests came, where the model is a stand-in. */
  requests?: { lead: readonly number[]; fins: readonly number[] }
}): CoordinationResult {
  const { plan, leadSnapshot, fins, lead, fin } = input
  const leadTurns = leadSnapshot.requests.filter((request) => request.dispatchedAt !== undefined)
  const wakes = leadTurns.filter((request) => startedBy(request) !== "person")
  const reports = fins.flatMap(({ name, snapshot }) => tools(snapshot).filter((block) => toolName(fin, block) === "agents_report").map((block) => ({ name, block })))
  // Two Fins finish in either order: the last report made, not the last Fin's.
  const reported = reports.map(({ block }) => block.endedAt ?? block.at ?? 0).toSorted((a, b) => a - b).at(-1)
  const heard = reported === undefined ? undefined : wakes.filter((request) => request.dispatchedAt! >= reported - 1_500).at(0)
  const after = (block: Block) => heard?.dispatchedAt !== undefined && (block.at ?? 0) >= heard.dispatchedAt && block.type !== "user"
  const first = leadSnapshot.blocks.find(after)
  // The brief the lead sent and the evidence it settles with name the same line: only its own write is the action.
  const acted = plan.acted && reported !== undefined ? tools(leadSnapshot).find((block) => (block.at ?? 0) >= reported - 1_500 && !toolName(lead, block).startsWith("agents_") && (block.input ?? "").includes(plan.acted!) && (block.input ?? "").includes("act-")) : undefined
  const sent = tools(leadSnapshot).findLast((block) => toolName(lead, block) === "agents_send")
  const sentAt = plan.later ? sent?.endedAt ?? sent?.at : undefined
  const turned = sentAt === undefined ? undefined : fins.flatMap(({ snapshot }) => tools(snapshot)).find((block) => (block.at ?? 0) >= sentAt - 250)
  const since = (at: number | undefined, from: number | undefined) => at === undefined || from === undefined ? undefined : Math.round(at - from)

  const faults = effects(plan, input.project, true)
  if (input.timedOut && !faults.length) faults.push("it never settled")
  const news = new Map<string, number>()
  for (const request of wakes) for (const notice of request.digest?.notices ?? []) news.set(notice.report.id, (news.get(notice.report.id) ?? 0) + 1)
  for (const [id, times] of news) if (times > 1) faults.push(`the lead heard report ${id} ${times} times`)
  if (leadSnapshot.session.status === "failed") faults.push(`the lead's session failed: ${leadSnapshot.session.error ?? ""}`)
  for (const request of [...leadSnapshot.requests, ...fins.flatMap(({ snapshot }) => snapshot.requests)]) if (request.status === "failed") faults.push(`a turn failed: ${(request.error ?? "").slice(0, 140)}`)

  const snapshots = fins.map(({ snapshot }) => snapshot)
  const spent = { lead: total([leadSnapshot]), fins: total(snapshots) }
  const cost = [leadSnapshot, ...snapshots].reduce((sum, { session }) => sum + (session.usage?.cost?.amount ?? 0), 0)
  const steps = (snapshot: Snapshot, from = 0) => tools(snapshot).filter((block) => (block.at ?? 0) >= from).length + snapshot.requests.filter((request) => (request.dispatchedAt ?? 0) >= from && request.dispatchedAt !== undefined).length
  return {
    case: input.id, lead, fin, mode: input.mode, sample: input.sample, ok: faults.length === 0, faults,
    seconds: Math.round((input.ended - input.began) / 100) / 10,
    toTurnMs: since(heard?.dispatchedAt, reported), toFirstMs: since(first?.at, reported), toActedMs: since(acted?.endedAt ?? acted?.at, reported), sendToFinMs: since(turned?.at, sentAt),
    wakes: wakes.length, newsCharacters: wakes.reduce((sum, request) => sum + request.text.length, 0),
    leadSteps: input.requests ? input.requests.lead.filter((at) => at >= (heard?.dispatchedAt ?? Infinity)).length : steps(leadSnapshot, heard?.dispatchedAt ?? reported ?? Infinity),
    finSteps: input.requests ? input.requests.fins.length : snapshots.reduce((sum, snapshot) => sum + steps(snapshot), 0),
    ...input.mode === "live" && { tokens: spent, ...cost > 0 && { usd: cost } },
    refused: [...refusedOf("lead", lead, leadSnapshot), ...fins.flatMap(({ name, snapshot }) => refusedOf(name, fin, snapshot))],
    detours: [...detoursOf("lead", lead, leadSnapshot), ...fins.flatMap(({ name, snapshot }) => detoursOf(name, fin, snapshot))],
    load: input.load,
  }
}
