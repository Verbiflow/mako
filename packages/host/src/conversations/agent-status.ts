import { bindingWindow, resetWords, spentUntil, windowsAt, type BillingRoute, type HarnessStanding } from "../contracts/account-usage.js"
import type { UsageWindow } from "../contracts/accounts.js"
import { STATUS_LISTED, STATUS_SPEND_BASIS, type AgentsStatus, type SpendFigure, type StatusFin, type StatusHarness, type StatusModelSpend, type StatusRoleSpend, type StatusWait, type ThreadSpend } from "../contracts/agent-tools.js"
import { queuedWords, reportWord, type ChildRole, type ChildState, type FinPullRequest } from "../contracts/agents.js"
import { CHILD_GROUPS, childGroup, type ChildGroup } from "../contracts/children.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import type { LiveSessionState, TokenCounts } from "../contracts/providers-acp.js"
import { addBilled, BILLING_UNITS, contextOf, spendBetween, type BilledUnits, type TurnSpend } from "../contracts/usage-ledger.js"
import { age, cut } from "./agent-tool-compact.js"

/**
 * `agents_status`'s answer, worked out from facts the engine already holds (`Agents.status`): each Fin's state and
 * reading, each conversation's spend as memory holds it, and each harness's account as its last reading left it.
 * Nothing here reads a journal, a transcript or a provider.
 */

/** A Fin as the engine hands it over: what its row and its counts are made of. */
export interface StatusFinFacts {
  name: string
  state: ChildState
  harness: string
  /** Its model, reasoning and fast lane in words, else its model's ID. */
  runsOn?: string
  recovery?: string
  where?: string
  unconfirmed?: string
  /** A cloud Fin last known working whose machine a passive look found asleep, in words. */
  asleep?: string
  startedAt: number
  /** Working with nothing to show since. */
  quietSince?: number
  /** What keeps a Fin at work between turns. */
  awaiting?: string
  report?: { status: Parameters<typeof reportWord>[0]["status"]; unfinished?: true; line: string; at: number }
  prs?: readonly FinPullRequest[]
  /** What it waits on when it reads as working only because its harness's usage limit must reset first. */
  limit?: string
  /** What its Thread spent here, when memory holds it. */
  spent?: { usd: number; tokens: number }
}

/** A queued Fin's reason, from its state (`queuedWords` says the same in words). */
function statusWait(state: ChildState): StatusWait | undefined {
  if (state.kind !== "queued") return undefined
  if (state.refused || state.held || state.apexStopped) return "held"
  if (state.after?.length) return "after"
  return state.reason === "device-offline" ? "device" : "slot"
}

/** Where a Fin stands for `agents_status`: its group, but queued while it only waits out a usage limit. */
function statusGroup(fin: StatusFinFacts): ChildGroup {
  return fin.limit ? "queued" : childGroup(fin.state)
}

/** The Fins that count for the person and the Apex first: what needs someone, then work, waits and failures. */
const NAMED: ReadonlySet<ChildGroup> = new Set(["needs", "working", "queued", "failed"])

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

function whyOf(fin: StatusFinFacts, now: number): string | undefined {
  if (fin.limit) return fin.limit
  const state = fin.state
  switch (state.kind) {
    case "working":
      return fin.awaiting && cut(oneLine(fin.awaiting), 160)
    case "queued":
      return queuedWords(state)
    case "blocked":
      return `${state.on === "lead" ? "asks you" : state.on === "approval" ? "asks for approval" : "asks the person"}: ${cut(oneLine(state.question), 160)}`
    case "ended":
      if (state.decision) return `${state.decision.on === "lead" ? "you decide" : "the person decides"}: ${cut(oneLine(state.decision.question), 160)}`
      return state.outcome === "failed" && state.reason ? cut(oneLine(state.reason), 160) : undefined
    case "idle":
      return state.waitingOn?.length ? `waiting since ${age(now - (state.since ?? now))}` : undefined
    default:
      return undefined
  }
}

function prWords(pull: FinPullRequest, detail: boolean, oneRepository: boolean): string {
  const ref = `${pull.repository && !oneRepository ? pull.repository : ""}#${pull.number}${pull.state === "draft" ? " draft" : ""}`
  return detail && pull.url ? `${ref} ${pull.url}` : ref
}

function finRow(fin: StatusFinFacts, detail: boolean, now: number, oneRepository: boolean): StatusFin {
  const state = fin.asleep ? "asleep" : fin.unconfirmed ? "unconfirmed" : statusGroup(fin)
  const wait = fin.limit ? "limit" : statusWait(fin.state)
  const report = fin.report && `${reportWord(fin.report)} ${age(now - fin.report.at)} ago: ${cut(oneLine(fin.report.line), detail ? 400 : 120)}`
  // A failure its report already says isn't said twice.
  const said = fin.asleep ?? fin.unconfirmed ?? whyOf(fin, now)
  const why = said && !(fin.state.kind === "ended" && report?.includes(said.replace(/…$/, ""))) ? said : undefined
  return {
    name: fin.name,
    state,
    ...(wait && { wait }),
    ...((why || fin.recovery) && { why: [why, fin.recovery].filter(Boolean).join(" ") }),
    on: fin.runsOn ? `${fin.harness} · ${fin.runsOn}` : fin.harness,
    ...(fin.where && { where: fin.where }),
    age: age(now - fin.startedAt),
    ...(fin.quietSince !== undefined && { quiet: age(now - fin.quietSince) }),
    ...(report && { report }),
    ...(fin.prs?.length && { prs: fin.prs.map((pull) => prWords(pull, detail, oneRepository)) }),
    ...(detail && fin.spent && { usd: round(fin.spent.usd), tokens: fin.spent.tokens }),
  }
}

/** Dollars to the hundredth of a cent: a scripted or cheap model's turns are fractions of a cent, never $0. */
const round = (usd: number) => Math.round(usd * 10_000) / 10_000

/** Billed units to the hundredth, as Devin shows its credits. */
function roundedUnits(billed: BilledUnits): BilledUnits {
  const rounded: BilledUnits = {}
  for (const unit of BILLING_UNITS) {
    const amount = billed[unit]
    if (amount !== undefined) rounded[unit] = Math.round(amount * 100) / 100
  }
  return rounded
}

/** One model's spend on one route, as conversations add to it. */
export interface SpendBucket {
  model: string
  harness: string
  route: BillingRoute
  usd: number
  tokens: number
  unpriced: number
  /** Turns priced by Mako's estimate where the harness said no cost. */
  estimated?: number
  billed?: BilledUnits
}

/** Prices tokens Mako measured no cost for: the harness's own word, else Mako's table (`priceEstimate`). */
export type Price = (model: string | undefined, tokens: TokenCounts, at: number) => number | undefined

/**
 * What one conversation spent, by model, from what memory holds: every turn's measured spend and the turn running now
 * (`conversationSpend`) when the conversation is in memory, else its harness's own totals for the session when it keeps
 * them (`LiveSessionUsage.native`). Undefined when neither is held: the conversation isn't read in for this.
 */
export function conversationBuckets(
  held: (Pick<LiveSnapshot, "harnessTurns" | "spentThrough" | "session"> & { requests: readonly Pick<LiveRequest, "status" | "spend" | "usageFrom">[] }) | undefined,
  session: LiveSessionState | undefined,
  route: (harness: string) => BillingRoute,
  price: Price | undefined,
  now: number,
  /** The model its requests were sent with (`settingsIn`), for a turn whose spend names none. */
  sentWith?: string
): SpendBucket[] | undefined {
  const buckets = new Map<string, SpendBucket>()
  const model = (held?.session ?? session)?.settings?.model ?? sentWith
  const add = (spend: Pick<TurnSpend, "provider" | "model" | "tokens" | "cost" | "estimate" | "billed" | "at">) => {
    if (!spend.tokens && spend.cost === undefined && !spend.estimate && !spend.billed) return
    const named = spend.model ?? model ?? "unknown"
    const key = `${spend.provider}\u0000${named}`
    const bucket = buckets.get(key) ?? { model: named, harness: spend.provider, route: route(spend.provider), usd: 0, tokens: 0, unpriced: 0 }
    const usd = spend.cost ?? spend.estimate?.amount ?? (spend.tokens ? price?.(named, spend.tokens, spend.at) : undefined)
    if (usd !== undefined) bucket.usd += usd
    else if (spend.tokens) bucket.unpriced += 1
    if (usd && spend.cost === undefined) bucket.estimated = (bucket.estimated ?? 0) + 1
    if (spend.tokens) bucket.tokens += contextOf(spend.tokens)
    if (spend.billed) bucket.billed = addBilled(bucket.billed, spend.billed)
    buckets.set(key, bucket)
  }
  if (held) {
    for (const request of held.requests) if (request.spend) add(request.spend)
    for (const turn of held.harnessTurns ?? []) add(turn.spend)
    // The turn running now, else work since the last turn ended, as far as the meter has gone (`conversationSpend`'s
    // `running` and `since`): in no request yet.
    const dispatching = held.requests.find((request) => request.status === "dispatching")
    const from = dispatching ? dispatching.usageFrom : held.spentThrough?.usage
    if (dispatching || from) add({ provider: held.session.harness, ...spendBetween(from, held.session.usage), at: now })
    return [...buckets.values()]
  }
  const native = session?.usage?.native
  if (!session || !native) return undefined
  add({ provider: session.harness, tokens: native.tokens, ...(native.cost !== undefined && { cost: native.cost }), at: now })
  return [...buckets.values()]
}

/** The buckets of every conversation, summed by harness, model and route, most spent first. */
export function spendOf(each: readonly (readonly SpendBucket[])[]): StatusModelSpend[] {
  const sums = new Map<string, SpendBucket>()
  for (const buckets of each)
    for (const bucket of buckets) {
      const key = `${bucket.harness}\u0000${bucket.model}\u0000${bucket.route}`
      const sum = sums.get(key) ?? { ...bucket, usd: 0, tokens: 0, unpriced: 0, billed: undefined }
      sum.usd += bucket.usd
      sum.tokens += bucket.tokens
      sum.unpriced += bucket.unpriced
      for (const unit of BILLING_UNITS) {
        const amount = bucket.billed?.[unit]
        if (amount) sum.billed = addBilled(sum.billed, { amount, unit })
      }
      sums.set(key, sum)
    }
  return [...sums.values()]
    .sort((left, right) => right.usd - left.usd || right.tokens - left.tokens)
    .map(({ model, harness, route, tokens, unpriced, usd, billed }) => ({ model, harness, route, tokens, usd: round(usd), ...(unpriced && { unpriced }), ...(billed && { billed: roundedUnits(billed) }) }))
}

/** One Thread of a Thread's tree and what memory holds of its spend (`conversationBuckets`), for `threadSpendOf`. */
export interface TreeThreadSpend {
  /** The Thread's own Fin it is or is under, by its Thread; none for the Thread itself. */
  fin?: { thread: string; name: string }
  /** A Fin under that Fin, not the Fin itself. */
  under?: boolean
  buckets: readonly SpendBucket[]
  /** Whether that is all it spent: not for one placed elsewhere, or with a conversation memory holds no spend of. */
  whole: boolean
}

/** Buckets as one figure: what any part of the composer meter's tree spend reads (`SpendFigure`). */
function figureOf(buckets: readonly SpendBucket[]): SpendFigure {
  let usd = 0
  let tokens = 0
  let unpriced = 0
  let estimated = false
  let billed: BilledUnits | undefined
  for (const bucket of buckets) {
    usd += bucket.usd
    tokens += bucket.tokens
    unpriced += bucket.unpriced
    if (bucket.estimated) estimated = true
    for (const unit of BILLING_UNITS) {
      const amount = bucket.billed?.[unit]
      if (amount) billed = addBilled(billed, { amount, unit })
    }
  }
  return { usd: round(usd), tokens, ...(estimated && { estimated: true as const }), ...(unpriced && { unpriced }), ...(billed && { billed: roundedUnits(billed) }) }
}

/**
 * A Thread's spend with its Fins' (`ThreadSpend`): its own, each of its Fins with the Fins under it, and all of it by
 * model. A Fin whose spend memory doesn't hold is counted as unread, never read in; one that spent nothing yet is no row.
 */
export function threadSpendOf(tree: readonly TreeThreadSpend[]): ThreadSpend {
  const own: SpendBucket[] = []
  const fins = new Map<string, { name: string; buckets: SpendBucket[]; under: number }>()
  let unread = 0
  for (const each of tree) {
    if (!each.fin) {
      own.push(...each.buckets)
      continue
    }
    if (!each.whole) unread += 1
    const fin = fins.get(each.fin.thread) ?? { name: each.fin.name, buckets: [], under: 0 }
    fin.buckets.push(...each.buckets)
    if (each.under && each.buckets.length) fin.under += 1
    fins.set(each.fin.thread, fin)
  }
  const all = tree.flatMap((each) => each.buckets)
  const key = (spend: Pick<SpendBucket, "harness" | "model" | "route">) => `${spend.harness}\u0000${spend.model}\u0000${spend.route}`
  const estimated = new Set(all.filter((bucket) => bucket.estimated).map(key))
  return {
    ...figureOf(all),
    own: figureOf(own),
    fins: [...fins.values()]
      .filter((fin) => fin.buckets.length)
      .map((fin) => ({ name: fin.name, under: fin.under, ...figureOf(fin.buckets) }))
      .sort((left, right) => right.usd - left.usd || right.tokens - left.tokens),
    models: spendOf([all]).map((model) => (estimated.has(key(model)) ? { ...model, estimated: true as const } : model)),
    unread,
  }
}

/** A window's length as a person says it: "5h", "7d", "30d", and its scope after it ("7d Opus"). */
function windowWords(window: UsageWindow): string {
  const minutes = window.windowMinutes
  const length = minutes <= 0 ? "" : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
  return [length, window.scope].filter(Boolean).join(" ") || "plan"
}

/** How much a harness has left as its account's last reading says: of the window that runs out first. */
export function harnessRow(harness: string, standing: HarnessStanding, working: number, now: number): StatusHarness {
  const usage = standing.usage
  const binding = usage && bindingWindow(windowsAt(usage.windows, now))
  const out = usage && spentUntil(usage, now)
  return {
    harness,
    ...(standing.account && { account: standing.account }),
    route: standing.route,
    ...(binding && {
      left: Math.max(0, Math.round(100 - binding.usedPercent)),
      window: windowWords(binding),
      ...(binding.resetsAt !== null && binding.resetsAt > now && { resets: resetWords(binding.resetsAt, now) }),
    }),
    ...(out && { out: true as const }),
    ...(usage?.readAt !== undefined && { read: `${age(now - usage.readAt)} ago` }),
    working,
  }
}

export interface StatusFacts {
  fins: readonly StatusFinFacts[]
  actions?: AgentsStatus["actions"]
  room: AgentsStatus["room"]
  spend: { models: StatusModelSpend[]; byRole?: StatusRoleSpend[]; threads: number; unread: number }
  harnesses: StatusHarness[]
  context?: AgentsStatus["context"]
  next?: string
}

/** Sums per-thread spend buckets grouped by role (`apex`, `lead`, `researcher`, `worker`, `reviewer`, `verifier`). */
export function spendByRole(entries: readonly { role: ChildRole | "apex"; buckets: readonly SpendBucket[] }[]): StatusRoleSpend[] {
  const sums = new Map<ChildRole | "apex", StatusRoleSpend>()
  for (const entry of entries) {
    const usd = entry.buckets.reduce((sum, bucket) => sum + bucket.usd, 0)
    const tokens = entry.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0)
    if (!usd && !tokens) continue
    const row = sums.get(entry.role) ?? { role: entry.role, usd: 0, tokens: 0, fins: 0 }
    row.usd += usd
    row.tokens += tokens
    row.fins += 1
    sums.set(entry.role, row)
  }
  return [...sums.values()]
    .sort((left, right) => right.usd - left.usd || right.tokens - left.tokens)
    .map((row) => ({ ...row, usd: round(row.usd) }))
}

/** The answer: counts of every Fin, the ones worth naming, and the rest as numbers. */
export function statusAnswer(facts: StatusFacts, detail: boolean, now: number): AgentsStatus {
  const fins: AgentsStatus["fins"] = { total: facts.fins.length, needs: 0, working: 0, queued: 0, idle: 0, failed: 0, done: 0 }
  const waits: Partial<Record<StatusWait, number>> = {}
  for (const fin of facts.fins) {
    if (fin.asleep) fins.asleep = (fins.asleep ?? 0) + 1
    else if (fin.unconfirmed) fins.unconfirmed = (fins.unconfirmed ?? 0) + 1
    else fins[statusGroup(fin)] += 1
    const wait = fin.limit ? "limit" : statusWait(fin.state)
    if (wait) waits[wait] = (waits[wait] ?? 0) + 1
  }
  const order = (fin: StatusFinFacts) => CHILD_GROUPS.indexOf(statusGroup(fin))
  const named = [...facts.fins].filter((fin) => detail || NAMED.has(statusGroup(fin))).sort((left, right) => order(left) - order(right) || right.startedAt - left.startedAt)
  const listed = detail ? named : named.slice(0, STATUS_LISTED)
  const repositories = new Set(facts.fins.flatMap((fin) => fin.prs ?? []).map((pull) => pull.repository ?? ""))
  const list = listed.map((fin) => finRow(fin, detail, now, repositories.size <= 1))
  const more = facts.fins.length - list.length
  return {
    fins,
    ...(facts.actions && { actions: facts.actions }),
    ...(Object.keys(waits).length && { waits }),
    room: facts.room,
    list,
    ...(more > 0 && { more }),
    spend: {
      usd: round(facts.spend.models.reduce((sum, model) => sum + model.usd, 0)),
      models: facts.spend.models,
      ...(facts.spend.byRole?.length && { byRole: facts.spend.byRole }),
      threads: facts.spend.threads,
      ...(facts.spend.unread && { unread: facts.spend.unread }),
      basis: STATUS_SPEND_BASIS,
    },
    harnesses: facts.harnesses,
    ...(facts.context && { context: facts.context }),
    ...(facts.next && { next: facts.next }),
  }
}
