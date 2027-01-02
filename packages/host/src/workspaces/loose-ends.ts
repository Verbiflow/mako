import { createHash } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { present } from "../base/present.js"
import { USER_AUTOMATIONS } from "../contracts/automations.js"
import { remembered } from "./automation-memory.js"
import { automationRunConversations } from "./automation-store.js"
import { readPullWaits, type LooseEndsGitHub, type PullWaitsReading } from "./loose-ends-github.js"

/**
 * `mako diagnostics loose-ends`: work the person left behind on this device, read from what Mako already keeps, read
 * only. It's the free gate of the Loose ends default (`automation-defaults.ts`): it asks no model. Its one network read
 * is GitHub, given `github`, for what waits on the pull requests this device's Threads opened, within a day's budget and
 * conditionally, so an unchanged pull request costs nothing (`loose-ends-github.ts`); checks are what the worktree
 * summaries last cached.
 *
 * - Threads quiet a day or more whose worktree holds uncommitted changes, or commits in no pull request;
 * - Fins whose last report said failed or blocked, with nothing after it;
 * - asks waiting on the person a day or more: a Fin's question, an automation's proposal;
 * - Threads whose last turn ended failed;
 * - pull requests from Mako's worktrees open three days or more whose checks failed;
 * - pull requests a Thread opened with review comments nobody on its side answered, changes requested with nothing
 *   pushed since, or merge conflicts (given `github`);
 * - worktrees whose branch merged but which are still here.
 *
 * An item whose `key` the Loose ends automation's memory names (reported or dismissed) is left out. Each item names
 * its Thread. `key` of the whole is a hash of the items' keys, so the same findings never run twice.
 */

type LooseEndKind = "unsaved-work" | "fin-stopped" | "unanswered" | "turn-failed" | "pull-request" | "pull-comments" | "pull-changes" | "pull-conflict" | "merged-worktree"

export interface LooseEnd {
  /** Stable across reads, short enough for a run's memory to list: `<kind>:<thread>[:<detail>]`. */
  key: string
  kind: LooseEndKind
  /** The Thread it's in, and its title as last named. */
  thread?: string
  title?: string
  /** A conversation of that Thread, to open it with. */
  conversation?: string
  /** Its worktree and branch, when the item is one. */
  worktree?: string
  branch?: string
  /** Since when it's been so. */
  since: number
  /** One line: what was left. */
  detail: string
  /** What Mako can do about it in one press. */
  actions: Array<"continue" | "archive" | "remove-worktree" | "open-pull">
  pull?: { url: string; number: number }
}

export interface LooseEndsReading {
  /** A hash of the items' keys: the gate's dedupe key. */
  key: string
  items: LooseEnd[]
  /** Items left out because the automation's memory already holds them. */
  remembered: number
  /** What couldn't be read, in words; the rest still counts. */
  unread: string[]
  /** What the read asked GitHub, when it was given GitHub (`PullWaitsReading.asked`). */
  github?: PullWaitsReading["asked"]
}

export interface LooseEndsInput {
  /** `HostEnvironment.userRoot`: `threads.sqlite` and `worktrees/`. */
  userRoot: string
  /** `HostEnvironment.dataRoot`: `conversations/`, `thread-archives.sqlite`, `automations/state.json`. */
  dataRoot: string
  now: number
  /** The memory to drop items by; absent, the Loose ends automation's own, from Markdown or older inline notes. */
  memory?: string
  /** Completed batches in this automation's local history. */
  covered?: ReadonlySet<string>
  /** GitHub, to read what waits on the Threads' pull requests; absent, nothing is asked of the network. */
  github?: LooseEndsGitHub
  /** Where that read keeps what it read and its day's budget; `<dataRoot>/automations/loose-ends-github.json` by default. */
  githubKept?: string
  /**
   * The worktrees whose pull requests are their Threads' own (`ThreadWorktreeService.pullsHeld`): a branch a Thread took
   * up that existed before it may be anyone's. Absent, every Thread worktree's pull request counts.
   */
  ownPulls?: ReadonlySet<string>
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Quiet this long before a Thread's leftovers count: anything newer is still being worked on. */
const IDLE_MS = DAY
/** A turn that failed within this long may be retried by its own agent or the person right now. */
const SETTLE_MS = HOUR
/** Journals not written in this long are history, not loose ends. */
const RECENT_MS = 14 * DAY
const PULL_AGE_MS = 3 * DAY
/** More than a run reports (five): it picks from these; the rest wait for a later morning. */
const ITEMS_MAX = 12

const ThreadRow = z.lazy(() => z.object({ id: z.string(), title: z.string().nullable() }))
const JournalRow = z.lazy(() => z.object({ conversation_id: z.string(), thread_id: z.string() }))
const WorktreeRow = z.lazy(() => z.object({ path: z.string(), thread_id: z.string(), branch: z.string(), created_at: z.number() }))
const FinRow = z.lazy(() => z.object({ child_thread: z.string(), name: z.string() }))
const ReportRow = z.lazy(() => z.object({ child_thread: z.string(), record: z.string(), at: z.number() }))
const PendingRow = z.lazy(() => z.object({ child_thread: z.string(), parent_thread: z.string(), record: z.string(), at: z.number() }))
const KeyRow = z.lazy(() => z.object({ key: z.string() }))
const RequestRow = z.lazy(() => z.object({ status: z.string().nullable(), at: z.number().nullable() }))
const ReportRecord = z.lazy(() => z.looseObject({ status: z.string(), summary: z.string().default(""), question: z.string().optional() }))
const SummaryFile = z.lazy(() => z.looseObject({ worktrees: z.record(z.string(), z.json()).default({}) }))
const HeldSummary = z.lazy(() => z.looseObject({
  summary: z.looseObject({
    changes: z.number().default(0),
    ahead: z.number().default(0),
    landing: z.looseObject({ kind: z.string() }).default({ kind: "unknown" }),
    pull: z.looseObject({ number: z.number(), url: z.string(), state: z.string(), checks: z.string().nullable() }).nullable().default(null),
  }),
}))
const StateFile = z.lazy(() => z.looseObject({
  projects: z.record(z.string(), z.looseObject({ automations: z.record(z.string(), z.looseObject({ local: z.looseObject({ memory: z.looseObject({ text: z.string() }).optional() }).optional() })).default({}) })).default({}),
  proposals: z.array(z.looseObject({ id: z.string(), status: z.string(), at: z.number(), automation: z.string(), change: z.string(), by: z.looseObject({ conversation: z.string(), title: z.string().optional() }).optional() })).default([]),
}))

/** Opens a SQLite file read-only, or undefined when it isn't there or can't be read. */
async function readOnly(path: string, unread: string[], what: string): Promise<DatabaseSync | undefined> {
  if (!(await present(path))) return undefined
  try {
    return new DatabaseSync(path, { readOnly: true })
  } catch (error) {
    unread.push(`${what}: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function rows<T>(db: DatabaseSync, schema: z.ZodType<T>, sql: string, ...args: Array<string | number>): T[] {
  try {
    return db.prepare(sql).all(...args).flatMap((row) => {
      const parsed = schema.safeParse(row)
      return parsed.success ? [parsed.data] : []
    })
  } catch {
    // A table an older store doesn't have yet holds nothing to report.
    return []
  }
}

function mtime(path: string): Promise<number | undefined> {
  return stat(path).then((info) => info.mtimeMs, () => undefined)
}

function firstLine(text: string, max = 160): string {
  const line = text.trim().split("\n")[0]?.trim() ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export async function readLooseEnds(input: LooseEndsInput): Promise<LooseEndsReading> {
  const { userRoot, dataRoot, now } = input
  const unread: string[] = []
  const items: LooseEnd[] = []
  const conversations = join(dataRoot, "conversations")

  const stateText = await readFile(join(dataRoot, "automations", "state.json"), "utf8").catch(() => undefined)
  let state: z.infer<typeof StateFile> | undefined
  try {
    state = stateText === undefined ? undefined : StateFile.parse(JSON.parse(stateText))
  } catch (error) {
    unread.push(`the automations state: ${error instanceof Error ? error.message : String(error)}`)
  }
  const memory = input.memory ?? await remembered(join(dataRoot, "automations"), USER_AUTOMATIONS, "loose-ends", state?.projects[USER_AUTOMATIONS]?.automations["loose-ends"]?.local?.memory?.text)
  // Automations' own Threads are theirs to report on, never loose ends of the person's.
  const runThreads = await automationRunConversations(join(dataRoot, "automations"))

  const archives = await readOnly(join(dataRoot, "thread-archives.sqlite"), unread, "the archive")
  const archived = archives ? rows(archives, KeyRow, "SELECT key FROM archives").map((row) => row.key) : []
  archives?.close()
  const isArchived = (ids: readonly string[]) => archived.some((key) => ids.some((id) => key === id || key.includes(id)))

  const store = await readOnly(join(userRoot, "threads.sqlite"), unread, "the Thread store")
  const titles = new Map<string, string>()
  const byThread = new Map<string, string[]>()
  const threadOf = new Map<string, string>()
  if (store) {
    for (const row of rows(store, ThreadRow, "SELECT id, title FROM threads WHERE merged_into IS NULL")) if (row.title) titles.set(row.id, row.title)
    for (const row of rows(store, JournalRow, "SELECT j.conversation_id, m.thread_id FROM journals j JOIN memberships m ON m.session_id = j.session_id")) {
      threadOf.set(row.conversation_id, row.thread_id)
      byThread.set(row.thread_id, [...(byThread.get(row.thread_id) ?? []), row.conversation_id])
    }
  }
  /** When a Thread was last written: its newest journal's time. */
  const lastActive = async (thread: string): Promise<number | undefined> => {
    let newest: number | undefined
    for (const conversation of byThread.get(thread) ?? []) {
      const at = await mtime(join(conversations, `${conversation}.sqlite`))
      if (at !== undefined && (newest === undefined || at > newest)) newest = at
    }
    return newest
  }
  const skip = (thread: string) => {
    const ids = [thread, ...(byThread.get(thread) ?? [])]
    return isArchived(ids) || (byThread.get(thread) ?? []).some((conversation) => runThreads.has(conversation))
  }
  const about = (thread: string) => ({ thread, ...(titles.get(thread) && { title: titles.get(thread)! }), ...(byThread.get(thread)?.[0] && { conversation: byThread.get(thread)!.at(-1)! }) })

  // Worktrees, as their summaries were last cached: uncommitted or unpushed work, merged branches, failed checks.
  const summariesText = await readFile(join(userRoot, "worktrees", "summaries.json"), "utf8").catch(() => undefined)
  let summaries: z.infer<typeof SummaryFile>["worktrees"] = {}
  try {
    summaries = summariesText === undefined ? {} : SummaryFile.parse(JSON.parse(summariesText)).worktrees
  } catch (error) {
    unread.push(`the worktree summaries: ${error instanceof Error ? error.message : String(error)}`)
  }
  /** Open pull requests the Threads opened, for GitHub's read of what waits on them. */
  const threadPulls: Array<{ thread: string; worktree: string; branch: string; url: string; number: number }> = []
  if (store) {
    for (const worktree of rows(store, WorktreeRow, "SELECT path, thread_id, branch, created_at FROM thread_worktrees")) {
      if (skip(worktree.thread_id) || !(await present(worktree.path))) continue
      const held = HeldSummary.safeParse(summaries[worktree.path]).data?.summary
      const active = await lastActive(worktree.thread_id) ?? worktree.created_at
      const idle = now - active
      const thread = about(worktree.thread_id)
      const pull = held?.pull ?? null
      if (pull && (pull.state === "open" || pull.state === "draft") && (!input.ownPulls || input.ownPulls.has(worktree.path))) {
        threadPulls.push({ thread: worktree.thread_id, worktree: worktree.path, branch: worktree.branch, url: pull.url, number: pull.number })
      }
      if (held && (held.landing.kind === "merged" || pull?.state === "merged") && idle > HOUR) {
        items.push({ key: `merged-worktree:${worktree.thread_id}`, kind: "merged-worktree", ...thread, worktree: worktree.path, branch: worktree.branch, since: active, detail: `${worktree.branch} merged; its worktree is still here`, actions: ["remove-worktree", "archive"] })
        continue
      }
      if (pull && (pull.state === "open" || pull.state === "draft") && pull.checks === "failed" && now - worktree.created_at > PULL_AGE_MS) {
        items.push({ key: `pull-request:${pull.number}:${worktree.thread_id}`, kind: "pull-request", ...thread, worktree: worktree.path, branch: worktree.branch, since: worktree.created_at, detail: `Pull request #${pull.number} has failing checks, open ${Math.floor((now - worktree.created_at) / DAY)} days`, actions: ["continue", "open-pull"], pull: { url: pull.url, number: pull.number } })
        continue
      }
      if (held && idle > IDLE_MS && (held.changes > 0 || (held.ahead > 0 && !pull))) {
        const what = held.changes > 0 ? `${held.changes} uncommitted change${held.changes === 1 ? "" : "s"}` : `${held.ahead} commit${held.ahead === 1 ? "" : "s"} in no pull request`
        items.push({ key: `unsaved-work:${worktree.thread_id}`, kind: "unsaved-work", ...thread, worktree: worktree.path, branch: worktree.branch, since: active, detail: `${what} on ${worktree.branch}, quiet ${Math.floor(idle / DAY)} days`, actions: ["continue", "archive"] })
      }
    }

    // Fins whose last word was failed or blocked, with nothing after it.
    const names = new Map(rows(store, FinRow, "SELECT child_thread, name FROM thread_parents").map((row) => [row.child_thread, row.name]))
    const latest = new Map<string, z.infer<typeof ReportRow>>()
    for (const row of rows(store, ReportRow, "SELECT child_thread, record, at FROM thread_reports WHERE at > ? ORDER BY at", now - RECENT_MS)) latest.set(row.child_thread, row)
    for (const [child, report] of latest) {
      if (!names.has(child) || skip(child)) continue
      const record = ReportRecord.safeParse(JSON.parse(report.record)).data
      if (!record || (record.status !== "failed" && record.status !== "blocked")) continue
      const active = await lastActive(child) ?? report.at
      if (active > report.at + 5 * 60_000 || now - report.at < SETTLE_MS) continue
      items.push({ key: `fin-stopped:${child}:${report.at}`, kind: "fin-stopped", ...about(child), since: report.at, detail: `Fin ${names.get(child)} ended ${record.status}: ${firstLine(record.question ?? record.summary)}`, actions: ["continue", "archive"] })
    }

    // A Fin's question still waiting on an answer a day on.
    for (const row of rows(store, PendingRow, "SELECT a.child_thread, a.parent_thread, r.record, r.at FROM agent_report_actions a JOIN thread_reports r ON r.id = a.report WHERE a.pending = 1 AND r.at < ?", now - IDLE_MS)) {
      if (skip(row.child_thread)) continue
      const record = ReportRecord.safeParse(JSON.parse(row.record)).data
      if (!record) continue
      items.push({ key: `unanswered:${row.child_thread}:${row.at}`, kind: "unanswered", ...about(row.child_thread), since: row.at, detail: `Waiting on you ${Math.floor((now - row.at) / DAY)} days: ${firstLine(record.question ?? record.summary)}`, actions: ["continue"] })
    }
  }
  // An automation's proposal no one decided.
  for (const proposal of state?.proposals ?? []) {
    if (proposal.status !== "pending" || now - proposal.at < IDLE_MS) continue
    const thread = proposal.by ? threadOf.get(proposal.by.conversation) : undefined
    const item: LooseEnd = { key: `unanswered:proposal:${proposal.id}`, kind: "unanswered", since: proposal.at, detail: `A proposal to ${proposal.change} the automation ${proposal.automation} waits ${Math.floor((now - proposal.at) / DAY)} days`, actions: ["continue"] }
    if (thread) Object.assign(item, about(thread))
    if (proposal.by) item.conversation = proposal.by.conversation
    items.push(item)
  }

  // Threads whose last turn ended failed, read from their journals' newest request.
  let names: string[] = []
  try {
    names = (await readdir(conversations).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error })).filter((name) => /^[0-9a-f-]{36}\.sqlite$/.test(name))
  } catch (error) {
    unread.push(`the journals: ${error instanceof Error ? error.message : String(error)}`)
  }
  for (const name of names) {
    const conversation = name.slice(0, -7)
    const written = await mtime(join(conversations, name))
    if (written === undefined || now - written > RECENT_MS || now - written < SETTLE_MS || runThreads.has(conversation)) continue
    const thread = threadOf.get(conversation)
    if (thread ? skip(thread) : isArchived([conversation])) continue
    const journal = await readOnly(join(conversations, name), unread, `a journal`)
    if (!journal) continue
    const [last] = rows(journal, RequestRow, "SELECT json_extract(value, '$.status') AS status, COALESCE(json_extract(value, '$.dispatchedAt'), json_extract(value, '$.createdAt')) AS at FROM requests ORDER BY rowid DESC LIMIT 1")
    journal.close()
    if (last?.status !== "failed" && last?.status !== "uncertain") continue
    const item: LooseEnd = { key: `turn-failed:${conversation}:${last.at ?? written}`, kind: "turn-failed", since: last.at ?? written, detail: `Its last turn ${last.status === "failed" ? "failed" : "ended without knowing whether it finished"}`, actions: ["continue", "archive"] }
    if (thread) Object.assign(item, about(thread))
    item.conversation = conversation
    items.push(item)
  }
  store?.close()

  // What waits on the Threads' pull requests, from GitHub within its budget, or from what was kept.
  let github: PullWaitsReading["asked"] | undefined
  if (input.github && threadPulls.length) {
    const read = await readPullWaits({ pulls: threadPulls, github: input.github, path: input.githubKept ?? join(dataRoot, "automations", "loose-ends-github.json"), now })
    github = read.asked
    unread.push(...read.unread)
    for (const wait of read.waits) {
      const pull = threadPulls.find((each) => each.url === wait.url)
      if (!pull) continue
      items.push({ key: `${wait.kind}:${wait.number}:${pull.thread}:${wait.mark}`, kind: wait.kind, ...about(pull.thread), worktree: pull.worktree, branch: pull.branch, since: wait.since, detail: wait.detail, actions: ["continue", "open-pull"], pull: { url: wait.url, number: wait.number } })
    }
  }

  const kept = items.filter((item) => !memory.includes(item.key))
  const sorted = kept.sort((a, b) => a.since - b.since)
  const shared = { remembered: items.length - kept.length, unread, ...(github && { github }) }
  // An unchanged first dozen must not hide newer work when a previous run left no notebook entry.
  for (let offset = 0; offset < sorted.length; offset += ITEMS_MAX) {
    const batch = sorted.slice(offset, offset + ITEMS_MAX)
    const key = looseEndsKey(batch)
    if (!input.covered?.has(key)) return { key, items: batch, ...shared }
  }
  return { key: looseEndsKey([]), items: [], ...shared, remembered: items.length }
}

function looseEndsKey(items: readonly { key: string }[]) {
  return "loose-ends:" + createHash("sha256").update(items.map(item => item.key).sort().join("\n")).digest("hex").slice(0, 16)
}

/** An item as the gate prints it: what a run reads, and a worktree or pull request where its button needs one. */
interface PrintedLooseEnd {
  key: string
  kind: LooseEndKind
  title?: string
  conversation?: string
  /** Its Thread as `thread_history` reads it (`thread:<harness>:<id>`); a run's first message grants it. */
  ref?: string
  detail: string
  worktree?: string
  branch?: string
  pull?: { url: string; number: number }
}

export interface PrintedLooseEnds {
  key: string
  items: PrintedLooseEnd[]
  remembered?: number
  unread?: string[]
  /** What it asked GitHub: reads that counted, 304s, GraphQL queries, pull requests answered from what was kept. */
  github?: PullWaitsReading["asked"]
}

/**
 * What `mako diagnostics loose-ends --json` and the Loose ends gate print: a run's message holds it whole, within its
 * goal's limit, for the few items a morning finds; Automations draws each item's buttons from its kind.
 */
export function printedLooseEnds(reading: LooseEndsReading, refOf: (conversation: string) => string | undefined = () => undefined): PrintedLooseEnds {
  const items = reading.items.map((item): PrintedLooseEnd => {
    const printed: PrintedLooseEnd = { key: item.key, kind: item.kind, detail: item.detail }
    if (item.title) printed.title = item.title
    if (item.conversation) printed.conversation = item.conversation
    const ref = item.conversation ? refOf(item.conversation) : undefined
    if (ref) printed.ref = ref
    if (item.actions.includes("remove-worktree") && item.worktree) {
      printed.worktree = item.worktree
      if (item.branch) printed.branch = item.branch
    }
    if (item.pull) printed.pull = item.pull
    return printed
  })
  const printed: PrintedLooseEnds = { key: reading.key, items }
  if (reading.remembered) printed.remembered = reading.remembered
  if (reading.unread.length) printed.unread = reading.unread
  if (reading.github) printed.github = reading.github
  return printed
}

/** The text form: a line an item. */
export function looseEndsText(reading: LooseEndsReading): string {
  if (!reading.items.length) return `No loose ends${reading.remembered ? ` (${reading.remembered} already reported or dismissed)` : ""}.`
  return reading.items.map((item) => `${item.kind}  ${item.title ?? item.thread ?? item.worktree ?? ""}  ${item.detail}`).join("\n")
}
