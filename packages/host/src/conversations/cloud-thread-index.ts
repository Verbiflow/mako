import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { isJournalRecords } from "@mako/sessions/journal-records"
import { THREAD_INDEX_SESSIONS, THREAD_INDEX_TEXT_CHARS, THREAD_INDEX_TITLE_CHARS, THREAD_INDEX_WRITE_ROWS, ThreadIndexRowSchema, type ThreadIndexQuery, type ThreadIndexResults, type ThreadIndexRow, type ThreadIndexSession } from "@mako/protocol/thread-index"
import { z } from "zod"
import type { CloudAccount } from "../usage/index.js"
import type { MethodTable } from "../base/methods.js"
import { describeThreadIndex, type ThreadIndexStatus } from "../contracts/sync-status.js"
import { syncArea, type SyncAreaReporter } from "../base/sync-areas.js"
import { localWords } from "@mako/protocol/computer-words"
import { journalWords, maskedWords } from "./journal-words.js"
import type { ArchiveSource } from "./session-report.js"

type Owner = Pick<CloudAccount, "accountId" | "deviceId" | "publishThreadIndex">

/** Threads whose words are read and rows built in one batch; the rest go in the next. */
const BATCH_THREADS = 100
/** How soon the next batch goes while some are waiting: a first publication of 6,000 Threads takes about 5 minutes. */
const BATCH_EVERY_MS = 5_000
/** A Thread's journals read for its words, newest first. */
const JOURNALS_PER_THREAD = 3
/** Sweeps a Thread must be missing from before its row is withdrawn: one report short of a Thread never withdraws it. */
const ABSENT_SWEEPS = 2

const StateSchema = z.lazy(() => z.strictObject({
  scope: z.string(),
  sent: z.record(z.string(), z.strictObject({ basis: z.string(), refused: z.boolean().optional() })),
  held: z.int().nonnegative().optional(),
}))
type State = z.infer<typeof StateSchema>

export interface CloudThreadIndexOptions {
  account: () => Owner | undefined
  /** A folder's portable project key, as the history inventory resolves it. */
  project: (folder: string) => Promise<string | undefined>
  /** Whether a Session's records went to the account and left this device. */
  cold: (harness: string, nativeId: string) => boolean
  /** The folder holding this device's journals (`<conversation>.sqlite`). */
  journals: string
  /** Where what the account took is remembered, so a restart sends only what changed. */
  file: string
  words?: typeof journalWords
  now?: () => number
  /** What each publication reports through: its log line and Diagnostics' line (`docs/tracing.md`). */
  area?: SyncAreaReporter
  /** Runs a later batch; the host's timer, a test's hand. */
  later?: (run: () => void, ms: number) => void
}

type Digested = string | number | boolean | null | undefined | readonly Digested[]

function digest(value: Digested): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32)
}

interface Group {
  thread: string
  rows: ArchiveSource[]
  activity: number
  basis: string
}

/**
 * This device's part of the account's Thread index (`@mako/protocol/thread-index`): a row for every Thread it owns, at
 * any age, sent when the Thread changes and withdrawn once it's gone. The rows come from the same full report as
 * the history inventory, so they cover the same Sessions the account may know: this owner's, never one under review.
 * Words are read from journals off the host's thread and masked before they leave. Every publication is a line, and
 * Diagnostics › Sync says how many of this device's Threads the account holds (`syncArea`).
 */
export class CloudThreadIndex {
  readonly #options: CloudThreadIndexOptions
  readonly #area: SyncAreaReporter
  #state?: State
  #latest?: readonly ArchiveSource[]
  #running?: Promise<void>
  #again = false
  #scheduled = false
  #absent = new Map<string, number>()
  #status: ThreadIndexStatus = { total: 0, waiting: 0, off: "signed-out" }
  #lastBatch = 0

  constructor(options: CloudThreadIndexOptions) {
    this.#options = options
    this.#area = options.area ?? syncArea("thread-index", localWords("This Mac's Threads in the account"))
  }

  status(): ThreadIndexStatus {
    return this.#status
  }

  /** The latest full inventory; one batch goes now or soon, and the next follows while any wait. */
  update(archive: readonly ArchiveSource[]): Promise<void> {
    this.#latest = archive
    if (this.#running) {
      this.#again = true
      return this.#running
    }
    this.#running = this.#run().catch((error: Error) => {
      this.#area.outcome({ op: "publish", outcome: "failed", failure: { error }, said: describeThreadIndex(this.#status) })
    }).finally(() => {
      this.#running = undefined
      if (this.#again) {
        this.#again = false
        void this.update(this.#latest ?? [])
      }
    })
    return this.#running
  }

  async #run() {
    const now = this.#options.now ?? Date.now
    if (now() - this.#lastBatch < BATCH_EVERY_MS) return this.#later(BATCH_EVERY_MS - (now() - this.#lastBatch))
    const cloud = this.#options.account()
    const account = cloud?.accountId?.()
    const device = account ? await cloud?.deviceId() : undefined
    if (!cloud?.publishThreadIndex || !account || !device) {
      this.#status = { ...this.#status, off: "signed-out" }
      this.#area.stands({ op: "publish", outcome: "held", reason: "signed-out", said: describeThreadIndex(this.#status) })
      return
    }
    const state = await this.#load(digest([account, device]))
    const groups = this.#groups(this.#latest ?? [])
    const changed = [...groups.values()].filter(group => state.sent[group.thread]?.basis !== group.basis)
      .sort((a, b) => b.activity - a.activity)
    const gone = this.#gone(groups, state)
    const batch = changed.slice(0, BATCH_THREADS)
    this.#lastBatch = now()
    const rows = await this.#rows(batch)
    let sent = 0
    let refused = 0
    let withdrawn = 0
    for (let at = 0; at < rows.length || (at === 0 && gone.length); at += THREAD_INDEX_WRITE_ROWS) {
      const page = rows.slice(at, at + THREAD_INDEX_WRITE_ROWS)
      const leaving = at === 0 ? gone.slice(0, THREAD_INDEX_WRITE_ROWS) : []
      const receipt = await cloud.publishThreadIndex({ account, device, rows: page.map(([row]) => row), ...leaving.length && { withdrawn: leaving } })
      if (!receipt) {
        this.#status = { total: groups.size, waiting: changed.length + gone.length, off: "unsupported" }
        this.#area.stands({ op: "publish", outcome: "held", reason: "unsupported", pending: this.#status.waiting, said: describeThreadIndex(this.#status) })
        return
      }
      const refusals = new Set(receipt.refused)
      for (const [row, basis] of page) state.sent[row.thread] = { basis, ...refusals.has(row.thread) && { refused: true } }
      for (const thread of leaving) {
        delete state.sent[thread]
        this.#absent.delete(thread)
      }
      sent += page.length - refusals.size
      refused += refusals.size
      withdrawn += leaving.length
      state.held = receipt.held
      await this.#save(state)
    }
    const waiting = changed.length - batch.length + gone.length - withdrawn
    this.#status = { total: groups.size, held: state.held, waiting }
    // A pass that sent something is a line; one with nothing to send says where it stands, a line only once it changed.
    const outcome = { op: "publish", outcome: waiting ? "pending" : "ok", pending: waiting, said: describeThreadIndex(this.#status),
      fields: { sent, refused, withdrawn, held: state.held ?? 0, threads: groups.size } } as const
    if (sent || refused || withdrawn) this.#area.outcome(outcome)
    else this.#area.stands(outcome)
    if (waiting > 0) this.#later(BATCH_EVERY_MS)
  }

  #later(ms: number) {
    if (this.#scheduled) return
    this.#scheduled = true
    const later = this.#options.later ?? ((run, wait) => { setTimeout(run, wait).unref?.() })
    later(() => {
      this.#scheduled = false
      void this.update(this.#latest ?? [])
    }, ms)
  }

  /** Threads sent before and missing from this many full reports in a row; never any when the report is empty. */
  #gone(groups: ReadonlyMap<string, Group>, state: State): string[] {
    if (!groups.size) return []
    const gone: string[] = []
    for (const thread of Object.keys(state.sent)) {
      if (groups.has(thread)) {
        this.#absent.delete(thread)
        continue
      }
      const missed = (this.#absent.get(thread) ?? 0) + 1
      this.#absent.set(thread, missed)
      if (missed >= ABSENT_SWEEPS) gone.push(thread)
    }
    return gone
  }

  #groups(archive: readonly ArchiveSource[]): Map<string, Group> {
    const groups = new Map<string, Group>()
    for (const source of archive) {
      // A journal's backup is a record, not a Session: a Thread's row never names it.
      if (!source.nativeId || isJournalRecords(source.harness)) continue
      const group = groups.get(source.thread) ?? { thread: source.thread, rows: [], activity: 0, basis: "" }
      group.rows.push(source)
      group.activity = Math.max(group.activity, Date.parse(source.activityAt) || 0)
      groups.set(source.thread, group)
    }
    for (const group of groups.values()) {
      group.rows.sort((a, b) => Date.parse(b.activityAt) - Date.parse(a.activityAt) || a.session.localeCompare(b.session))
      group.basis = digest(group.rows.map(row => [row.session, row.conversation, row.harness, row.nativeId, row.generation,
        row.activityAt, row.kind, row.parent?.thread, row.threadTitle, row.project?.folder ?? row.localFolder,
        this.#options.cold(row.harness, row.nativeId ?? "")]))
    }
    return groups
  }

  async #rows(batch: readonly Group[]): Promise<[ThreadIndexRow, string][]> {
    const read = this.#options.words ?? journalWords
    const paths: string[] = []
    const owners: string[] = []
    for (const group of batch) {
      for (const row of group.rows.filter(row => row.kind !== "native").slice(0, JOURNALS_PER_THREAD)) {
        const path = join(this.#options.journals, `${row.conversation}.sqlite`)
        if (!existsSync(path)) continue
        paths.push(path)
        owners.push(group.thread)
      }
    }
    const words = await read(paths, THREAD_INDEX_TEXT_CHARS)
    const text = new Map<string, string>()
    words.forEach((said, at) => {
      if (!said) return
      const thread = owners[at]!
      const before = text.get(thread)
      text.set(thread, before ? `${before}\n${said}`.slice(0, THREAD_INDEX_TEXT_CHARS) : said)
    })
    const projects = new Map<string, string | undefined>()
    const built: [ThreadIndexRow, string][] = []
    for (const group of batch) {
      const newest = group.rows[0]!
      const folder = group.rows.find(row => row.project?.folder)?.project?.folder
      if (folder && !projects.has(folder)) projects.set(folder, await this.#options.project(folder))
      const project = folder ? projects.get(folder) : undefined
      const title = group.rows.find(row => row.threadTitle)?.threadTitle
      const created = Math.min(...group.rows.map(row => Date.parse(row.createdAt ?? row.activityAt) || group.activity))
      const sessions: ThreadIndexSession[] = group.rows.slice(0, THREAD_INDEX_SESSIONS).flatMap(row => row.nativeId
        ? [{ session: row.session, conversation: row.conversation, harness: row.harness, nativeId: row.nativeId, generation: row.generation,
          kind: row.kind ?? "journal" }] : [])
      const parsed = ThreadIndexRowSchema.safeParse({
        thread: group.thread, harness: newest.harness, created: Math.min(created, group.activity), activity: group.activity,
        state: group.rows.every(row => this.#options.cold(row.harness, row.nativeId ?? "")) ? "cold" : "hot", sessions,
        ...title && { title: maskedWords(title).slice(0, THREAD_INDEX_TITLE_CHARS) },
        ...project && { project },
        ...newest.parent && { parent: newest.parent.thread },
        ...text.has(group.thread) && { text: text.get(group.thread) },
      })
      if (parsed.success) built.push([parsed.data, group.basis])
    }
    return built
  }

  async #load(scope: string): Promise<State> {
    if (this.#state?.scope === scope) return this.#state
    const saved = await readFile(this.#options.file, "utf8").then(text => StateSchema.parse(JSON.parse(text))).catch(() => undefined)
    // A new account or device starts again: what another enrollment sent says nothing of this one's index.
    this.#state = saved?.scope === scope ? saved : { scope, sent: {} }
    this.#absent.clear()
    return this.#state
  }

  async #save(state: State) {
    await writeFileAtomically(this.#options.file, JSON.stringify(state), { mode: 0o600 })
  }
}

/** A page of the account's Threads, for the desk: words or a project narrow it, `before` follows the last page. */
export type ThreadIndexSearch = Omit<ThreadIndexQuery, "account" | "limit">

type IndexReader = Pick<CloudAccount, "accountId" | "threadIndexPage">

/** A page of the signed-in account's index, never another's; null without Mako Cloud or before its service has one. */
export async function searchThreadIndex(account: IndexReader | undefined, search: ThreadIndexSearch): Promise<ThreadIndexResults | null> {
  const id = account?.accountId?.()
  if (!account?.threadIndexPage || !id) return null
  return await account.threadIndexPage({ ...search, account: id }) ?? null
}

/** The desk's reads of the account's Thread index. How this device's part of it stands is its sync area's (`syncArea`). */
export function declareThreadIndexMethods(methods: MethodTable, cloud: () => IndexReader | undefined): void {
  methods.handle("mako:account-thread-index", (search: ThreadIndexSearch) => searchThreadIndex(cloud(), search))
}
