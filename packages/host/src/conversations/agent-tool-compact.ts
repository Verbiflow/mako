import { z } from "zod"
import { STATUS_SPEND_BASIS } from "../contracts/agent-tools.js"
import type { AgentAnswer } from "./agent-tools.js"

/** A Shiver mate's topic as the model reads it: what it was asked, cut here. */
export const TOPIC_CHARS = 80

/** How long ago, in one short word a model reads at a glance: "40s", "12m", "3h", "2d". */
export function age(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

export const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

/** What compaction reads of a listed Fin (`AgentStrip`, a Shiver mate, a summary row); every other field passes through. */
const ListedRowSchema = z.lazy(() => z.looseObject({
  name: z.string().optional(),
  title: z.string().optional(),
  runsOn: z.string().optional(),
  model: z.string().optional(),
  origin: z.string().optional(),
  topic: z.string().optional(),
  idleFor: z.number().optional(),
  startedAt: z.number().optional(),
  changedAt: z.number().optional(),
  report: z.looseObject({ at: z.number() }).optional(),
  state: z.looseObject({ since: z.number().optional(), quiet: z.looseObject({ since: z.number() }).optional() }).optional(),
  openPRs: z.array(z.object({ repository: z.string().optional(), number: z.number(), url: z.string().optional(), state: z.enum(["open", "draft", "reported"]) })).optional(),
}))
type ListedRow = z.infer<typeof ListedRowSchema>
const ListedSchema = z.lazy(() => z.looseObject({ children: z.array(ListedRowSchema).optional(), shiver: z.array(ListedRowSchema).optional() }))

/** What compaction reads of `agents_move`'s answer: each moved Fin's name and the sentence it hears, its other facts JSON. */
const MovedRowSchema = z.lazy(() => z.object({ name: z.string(), hears: z.string() }).catchall(z.json()))
type MovedRow = z.infer<typeof MovedRowSchema>
const MovedSchema = z.lazy(() => z.looseObject({ moved: z.array(MovedRowSchema) }))

const ago = (now: number, at: number) => `${age(now - at)} ago`

function compactState(state: NonNullable<ListedRow["state"]>, now: number) {
  const { since, quiet } = state
  return {
    ...state,
    ...(since !== undefined && { since: ago(now, since) }),
    ...(quiet && { quiet: { ...quiet, since: ago(now, quiet.since) } }),
  }
}

/** A pull request in the one form every tool takes: `acme/app#12`, or its address where that isn't GitHub's own. */
function pullName({ repository, number, url }: NonNullable<ListedRow["openPRs"]>[number]): string {
  return url && !(repository && url.toLowerCase().startsWith(`https://github.com/${repository}/`)) ? url : `${repository ?? ""}#${number}`
}

/**
 * One listed Fin as a model reads it: every identity, state, question, wait and pull request kept (`pullName`, those no
 * reading of GitHub holds apart as `reportedPRs`), the clock readings in
 * words (`idleFor` seconds as `idle`, `report.at` as `report.ago`, a waiting or quiet `since` as its age), and what
 * repeats on every row left out: `startedAt` and `changedAt` (the list's `mark` is what `since` takes), `origin` when it is
 * `started`, `said` (a device's own count), `model` beside `runsOn` (which names it), a `title` that is its name or one other rows share, a topic past
 * `TOPIC_CHARS`.
 */
function compactRow(row: ListedRow, now: number, shared: ReadonlySet<string>) {
  const { idleFor, origin, model, title, topic, report, state, openPRs = [], ...rest } = row
  delete rest["said"]
  delete rest.startedAt
  delete rest.changedAt
  const kept = (value: string | undefined, drop: boolean) => (value !== undefined && !drop ? value : undefined)
  const keptOrigin = kept(origin, origin === "started")
  const keptModel = kept(model, row.runsOn !== undefined)
  const keptTitle = kept(title, title === row.name || (title !== undefined && shared.has(title)))
  const open = openPRs.filter((pull) => pull.state !== "reported").map((pull) => `${pullName(pull)}${pull.state === "draft" ? " (draft)" : ""}`)
  const reported = openPRs.filter((pull) => pull.state === "reported").map(pullName)
  const at = report?.at
  const reportRest = { ...report }
  delete reportRest.at
  return {
    ...rest,
    ...(keptOrigin && { origin: keptOrigin }),
    ...(keptModel && { model: keptModel }),
    ...(keptTitle && { title: keptTitle }),
    ...(topic !== undefined && { topic: cut(topic, TOPIC_CHARS) }),
    ...(state && { state: compactState(state, now) }),
    ...(at !== undefined && { report: { ...reportRest, ago: age(now - at) } }),
    ...(idleFor !== undefined && { idle: age(idleFor * 1000) }),
    ...(open.length && { openPRs: open }),
    ...(reported.length && { reportedPRs: reported }),
  }
}

/** Titles more than one row carries: a Thread title its Fins inherit says nothing about any one of them. */
function sharedTitles(rows: readonly ListedRow[]): Set<string> {
  const seen = new Map<string, number>()
  for (const { title } of rows) if (title !== undefined) seen.set(title, (seen.get(title) ?? 0) + 1)
  return new Set([...seen].filter(([, count]) => count > 1).map(([title]) => title))
}

function compactRows(rows: readonly ListedRow[], now: number) {
  const shared = sharedTitles(rows)
  return rows.map((row) => compactRow(row, now, shared))
}

/** `agents_list` as a model reads it: `children` and `shiver` rows compacted (`compactRow`); every other field as it was. */
function compactList(answer: AgentAnswer, now: number): AgentAnswer {
  const listed = ListedSchema.safeParse(answer)
  if (!listed.success) return answer
  const { children, shiver } = listed.data
  return { ...answer, ...(children && { children: compactRows(children, now) }), ...(shiver && { shiver: compactRows(shiver, now) }) }
}

/** What compaction reads of `agents_read`'s answer: its follow-ups' identities, and the decision its report leaves. */
const ActionRowSchema = z.lazy(() => z.looseObject({
  report: z.string(), child: z.string(), parent: z.string(), owner: z.string(),
  at: z.number(), updatedAt: z.number(), disposition: z.looseObject({ kind: z.string() }),
}))
type ActionRow = z.infer<typeof ActionRowSchema>
const AskedSchema = z.lazy(() => z.looseObject({ question: z.string() }))
const ReadSchema = z.lazy(() => z.looseObject({
  child: z.string(),
  text: z.string().optional(),
  state: z.looseObject({ kind: z.string(), question: z.string().optional(), decision: AskedSchema.optional() }).optional(),
  actions: z.looseObject({ items: z.array(ActionRowSchema) }).optional(),
  followUp: ActionRowSchema.optional(),
  pending: z.looseObject({ asks: z.array(z.looseObject({ id: z.string(), question: z.string() })) }).optional(),
}))

/** A follow-up as its reader settles it: which report, what to do, on what target, at which version. Who and when only where they say something. */
function compactAction(action: ActionRow, child: string, now: number) {
  const { child: of, parent, owner, at, updatedAt, disposition, ...rest } = action
  return {
    ...rest,
    ...(of !== child && { child: of }),
    ...(owner !== parent && { owner }),
    ...(disposition.kind !== "pending" && { disposition }),
    ago: age(now - Math.max(at, updatedAt)),
  }
}

/** Enough of a question the text gives whole to tell which one its ID names. */
const ASK_NAMED_CHARS = 80

/**
 * `agents_read` as a model reads it: a follow-up said once, without the IDs the reader asked by, and a question the
 * report's text gives whole not said again beside its ID and in the state.
 */
function compactRead(answer: AgentAnswer, now: number): AgentAnswer {
  const parsed = ReadSchema.safeParse(answer)
  if (!parsed.success) return answer
  const { child, text = "", state, actions, followUp, pending } = parsed.data
  const flat = text.replace(/\s+/g, " ")
  const inText = (question: string) => flat.includes(question.replace(/\s+/g, " ").trim())
  const listed = actions?.items.some((action) => action.report === followUp?.report)
  const read: AgentAnswer = { ...answer }
  if (state?.decision && inText(state.decision.question)) read["state"] = { ...state, decision: { ...state.decision, question: clipped(state.decision.question, ASK_NAMED_CHARS) } }
  if (actions) read["actions"] = { ...actions, items: actions.items.map((action) => compactAction(action, child, now)) }
  if (followUp && listed) delete read["followUp"]
  else if (followUp) read["followUp"] = compactAction(followUp, child, now)
  if (pending) read["pending"] = { ...pending, asks: pending.asks.map((ask) => inText(ask.question) ? { ...ask, question: clipped(ask.question, ASK_NAMED_CHARS) } : ask) }
  return read
}

/** A moved Fin's row without its ID, the sentence it hears said of "Each" when it begins with its name. */
function movedRow(row: MovedRow): MovedRow {
  const rest = { ...row }
  delete rest["child"]
  return row.hears.startsWith(`${row.name} `) ? { ...rest, hears: `Each ${row.hears.slice(row.name.length + 1)}` } : rest
}

/**
 * `agents_move { all }` as a model reads it: what every moved Fin shares (its harness, where it came from, its state, what
 * it runs on, the sentence it hears, its name aside) said once under `each`, and each row only what differs. The Fins'
 * IDs go: each is named, which every `agents_*` takes. A single move, and every `left` refusal, stay as they were.
 */
function compactMove(answer: AgentAnswer): AgentAnswer {
  const parsed = MovedSchema.safeParse(answer)
  if (!parsed.success || parsed.data.moved.length < 2) return answer
  const { moved } = parsed.data
  const rows = moved.map(movedRow)
  const [first] = rows
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((key) => key !== "name")
  const same = keys.filter((key) => first[key] !== undefined && rows.every((row) => JSON.stringify(row[key]) === JSON.stringify(first[key])))
  const each = Object.fromEntries(same.map((key) => [key, first[key]]))
  const differing = rows.map((row, index) => {
    const own = Object.fromEntries(Object.entries(row).filter(([key]) => !same.includes(key)))
    // A sentence only some Fins hear reads with its own name again.
    return "hears" in own ? { ...own, hears: moved[index].hears } : own
  })
  return { ...answer, each, moved: differing }
}

/** What a door says of an operation, cut for the model where it repeats itself; every other answer as it was. */
export function compactAnswer(tool: string | undefined, answer: AgentAnswer, now = Date.now()): AgentAnswer {
  if (answer.refused !== undefined) return answer
  if (tool === "agents_list") return compactList(answer, now)
  if (tool === "agents_read") return compactRead(answer, now)
  if (tool === "agents_move") return compactMove(answer)
  return answer
}

const StatusHarnesses = z.lazy(() => z.array(z.looseObject({ account: z.unknown().optional() })))
const StatusSummary = z.lazy(() => z.looseObject({
  list: z.array(z.looseObject({ state: z.string(), why: z.string().optional(), report: z.string().optional() })),
  spend: z.looseObject({ basis: z.string() }),
}))

/** The model needs room, never the account label. Keep model spend (including unpriced turns and native
 * units) and exact action reads in both views. A failure may be explained only in its report. */
export function statusForModel(answer: AgentAnswer, detail: boolean): AgentAnswer {
  if (answer.refused !== undefined) return answer
  const harnesses = StatusHarnesses.safeParse(answer["harnesses"])
  for (const row of harnesses.data ?? []) delete row.account
  const result = harnesses.success ? { ...answer, harnesses: harnesses.data } : answer
  if (detail) return result
  const summary = StatusSummary.safeParse(result)
  if (!summary.success) return result
  const { list, spend } = summary.data
  const unconfirmedWhy = sharedWhy(list, "unconfirmed")
  const asleepWhy = sharedWhy(list, "asleep")
  delete spend["byRole"]
  if (spend.basis === STATUS_SPEND_BASIS) spend.basis = "API prices, excludes billed units"
  for (const row of list) {
    delete row["on"]
    delete row["prs"]
    if ((unconfirmedWhy && row.state === "unconfirmed") || (asleepWhy && row.state === "asleep")) delete row.why
    if (LAST_KNOWN_WORKING.has(row.state) && (row.report?.startsWith("done ") || row.report?.startsWith("progress "))) delete row.report
  }
  return { ...result, list, spend, ...(unconfirmedWhy && { unconfirmedWhy }), ...(asleepWhy && { asleepWhy }) }
}

/** States whose Fin was last known at work, so a routine report of its own says nothing status doesn't. */
const LAST_KNOWN_WORKING = new Set(["working", "unconfirmed", "asleep"])

/** The reason every listed Fin in `state` gives, when more than one shares it: said once beside the list. */
function sharedWhy(list: readonly { state: string; why?: string | undefined }[], state: "unconfirmed" | "asleep"): string | undefined {
  const rows = list.filter(row => row.state === state)
  return rows.length > 1 && rows.every(row => row.why === rows[0]?.why) ? rows[0]?.why : undefined
}

/** A note's first sentence on one line, clipped to `max`. */
export function noteLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(flat)?.[1] ?? flat
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence
}

/** `text` cut to `max` characters, an ellipsis saying so. */
export function clipped(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
