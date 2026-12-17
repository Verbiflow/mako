import type { ColdOutcome, HeldQuery } from "@mako/sessions/scoped-uploads"
import { hostLog } from "../base/host-log.js"
import type { ReclaimItem } from "../contracts/storage.js"

/** How many Threads one of Mako's own passes takes: each Session is asked of the account, by hash, before it goes. */
const PASS_THREADS = 3
const CHECK_THREADS = 24
const ROUND_MS = 60 * 60_000
const DAY_MS = 86_400_000
/** Cold records' items, beside the cold tier's worktrees under the same store (`MakoStorage` routes by `owns`). */
const PREFIX = "cold-records:"

/** A catalogued Session, placed in its Thread, as the cold tier reads it. */
export interface ColdSession {
  thread?: string
  harness: string
  nativeId?: string
  path: string
  /** When its harness last wrote it (`ThreadRef.updatedAt`). */
  updatedAt?: string
  /** Listed from Mako's records alone, its harness having pruned it: never the cold tier's. */
  archived?: boolean
}

export interface ColdRecordsDeps {
  /** Why the account can't take records now (signed out, no cloud plan); undefined when it can. */
  unavailable(): Promise<string | undefined>
  /** The hot days: a Thread worked in within them keeps everything here (Settings › Maintenance). */
  hotDays(): Promise<number>
  /** Every catalogued Session, placed in its Thread. */
  sessions(): readonly ColdSession[]
  installed?(harness: string): HeldQuery["installed"]
  /**
   * When the Thread's own conversations in Mako settled (`scratchQuietSince`); undefined while one works or its state
   * is unknown; null for a Thread with none of Mako's (a harness's own Session), quiet since its harness last wrote it.
   */
  quietAt(thread: string): number | null | undefined
  /** Whether the Thread is an Apex with a Fin still open: it stays hot while its Fins work. */
  leadsOpenFins(thread: string): boolean
  /** Whether another app runs the Session at `path` now. */
  running(path: string): boolean
  title(thread: string): string | undefined
  /** The catalog's cold records (`HostCatalog.evictCold`): which Sessions' records may go, and with `evict`, they go. */
  evict(sessions: readonly HeldQuery[], evict: boolean): Promise<ColdOutcome[]>
  now?(): number
}

/**
 * A quiet Thread can give up verified records only under its current account. Native
 * cleanup requires a provider that also proves it can reconstruct the same Session.
 * Keep only Thread IDs between slices. They never authorize removal.
 */
export class ColdRecords {
  readonly store = "cold"
  readonly #deps: ColdRecordsDeps
  readonly #remaining = new Set<string>()
  #lastRound?: number
  #pass: Promise<number> | undefined

  constructor(deps: ColdRecordsDeps) { this.#deps = deps }

  owns(item: Pick<ReclaimItem, "id">): boolean {
    return item.id.startsWith(PREFIX)
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** The Threads past the hot days, each with its Sessions that may go: harness, native session and where it's listed. */
  async #cold(only?: ReadonlySet<string>, background = false) {
    const days = await this.#deps.hotDays()
    const beforeMs = this.#now() - days * DAY_MS
    const byThread = new Map<string, ColdSession[]>()
    for (const session of this.#deps.sessions()) {
      if (!session.thread || !session.nativeId || (only && !only.has(session.thread))) continue
      const group = byThread.get(session.thread)
      if (group) group.push(session)
      else byThread.set(session.thread, [session])
    }
    const cold = new Map<string, { quietAt: number; sessions: ColdSession[] }>()
    if (!Number.isSafeInteger(beforeMs) || beforeMs <= 0 || !Number.isSafeInteger(days) || days < 1) return { cold, days, beforeMs }
    // Bound journal lookups and account checks separately from the cheap in-memory catalog walk.
    const candidates = new Map<string, number>()
    for (const [thread, sessions] of byThread) {
      if (sessions.every(session => session.archived)) continue
      const written = sessions.reduce((last, session) => Math.max(last, Date.parse(session.updatedAt ?? "") || 0), 0)
      if (written < beforeMs) candidates.set(thread, written)
    }
    if (background) {
      for (const id of this.#remaining) if (!candidates.has(id)) this.#remaining.delete(id)
      if (!this.#remaining.size) {
        this.#lastRound = this.#now()
        for (const [id] of [...candidates].sort((a, b) => a[1] - b[1])) this.#remaining.add(id)
      }
    }
    let checked = 0
    for (const thread of background ? this.#remaining : candidates.keys()) {
      if (background && checked++ >= CHECK_THREADS) break
      const sessions = byThread.get(thread)!
      const written = candidates.get(thread)!
      const own = this.#deps.quietAt(thread)
      if (own === undefined || this.#deps.leadsOpenFins(thread) || sessions.some((session) => this.#deps.running(session.path))) continue
      // Quiet since its conversations settled, and its harness last wrote any of its Sessions.
      const quietAt = Math.max(own ?? 0, written)
      if (!Number.isFinite(quietAt) || quietAt <= 0 || quietAt >= beforeMs) continue
      cold.set(thread, { quietAt, sessions: sessions.filter(session => !session.archived) })
    }
    return { cold, days, beforeMs }
  }

  #queries(sessions: ColdSession[], beforeMs: number, background = false): HeldQuery[] {
    const installed = new Map<string, HeldQuery["installed"]>()
    return sessions.map(session => {
      if (!installed.has(session.harness)) installed.set(session.harness, this.#deps.installed?.(session.harness) ?? null)
      return { ...queryOf(session), beforeMs, installed: installed.get(session.harness), ...background && { background: true as const } }
    })
  }

  /** Settings › Maintenance's rows: each cold Thread with Sessions whose records may go now, by the bytes they take here. */
  async items(): Promise<ReclaimItem[]> {
    if (await this.#deps.unavailable()) return []
    return this.#ready(await this.#cold())
  }

  async #ready({ cold, days, beforeMs }: { cold: Map<string, { quietAt: number; sessions: ColdSession[] }>; days: number; beforeMs: number }) {
    const asked = this.#queries([...cold.values()].flatMap(thread => thread.sessions), beforeMs)
    if (!asked.length) return []
    const ready = new Map((await this.#deps.evict(asked, false)).filter((outcome) => outcome.state === "ready").map((outcome) => [keyOf(outcome), outcome]))
    const items: ReclaimItem[] = []
    for (const [thread, { quietAt, sessions }] of cold) {
      const going = sessions.filter((session) => ready.has(keyOf(queryOf(session))))
      const [first] = going
      if (!first) continue
      const bytes = going.reduce((total, session) => total + (ready.get(keyOf(queryOf(session)))?.bytes ?? 0), 0)
      items.push({
        id: `${PREFIX}${thread}`, store: "cold", path: first.path, thread, label: this.#deps.title(thread) ?? `Thread ${thread.slice(0, 8)}`,
        bytes, usedAt: quietAt, class: "now",
        reason: `Quiet for over ${days} days. Mako checks Cloud recovery before removing eligible local records, including supported app-managed originals.`,
      })
    }
    return items
  }

  /** The cold Threads asked for: each looked at again, and its Sessions' records gone where the account holds them whole. */
  reclaim(items: readonly ReclaimItem[]): Promise<Map<string, true | string>> {
    return this.#reclaim(items, false)
  }

  async #reclaim(items: readonly ReclaimItem[], background: boolean): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    const unavailable = await this.#deps.unavailable()
    if (!items.length) return outcome
    const plan = unavailable ? undefined : await this.#cold(new Set(items.map(item => item.id.slice(PREFIX.length))))
    for (const item of items) {
      const thread = item.id.slice(PREFIX.length)
      const sessions = plan?.cold.get(thread)?.sessions
      if (!plan || !sessions) {
        outcome.set(item.id, unavailable ?? "Its Thread was worked in since; its records stay.")
        continue
      }
      try {
        const results = await this.#deps.evict(this.#queries(sessions, plan.beforeMs, background), true)
        const went = results.filter((each) => each.state === "evicted")
        if (went.length) {
          outcome.set(item.id, true)
          hostLog("storage", "a cold Thread's records went to the account", { thread, sessions: went.length, bytes: went.reduce((total, each) => total + each.bytes, 0), kept: results.filter((each) => each.state === "kept").length })
        } else outcome.set(item.id, results.find((each) => each.state === "kept")?.why ?? "Its records were already in the account.")
      } catch (error) {
        outcome.set(item.id, error instanceof Error ? error.message : "Its records couldn't go to the account; they stay.")
      }
    }
    return outcome
  }

  /** A short slice while a backlog remains, at most one new round per hour. */
  due(): boolean {
    const now = this.#now()
    return !!this.#remaining.size || this.#lastRound === undefined || now < this.#lastRound || now - this.#lastRound >= ROUND_MS
  }

  /** Verify a few candidates at a time. The next slice reaches past any failed verifications. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<number> {
    if (await this.#deps.unavailable()) {
      this.#remaining.clear()
      return 0
    }
    const plan = await this.#cold(undefined, true)
    const candidates = (await this.#ready(plan)).sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0))
    const ready = candidates.slice(0, PASS_THREADS)
    const deferred = new Set(candidates.slice(PASS_THREADS).map(item => item.id.slice(PREFIX.length)))
    let checked = 0
    for (const thread of this.#remaining) {
      if (checked++ >= CHECK_THREADS) break
      if (!deferred.has(thread)) this.#remaining.delete(thread)
    }
    let went = 0
    for (const [id, result] of await this.#reclaim(ready, true)) {
      if (result === true) went += 1
      else hostLog("storage", "a cold Thread's records stayed", { id, why: result })
    }
    return went
  }
}

const queryOf = (session: ColdSession): HeldQuery => ({ harness: session.harness, nativeId: session.nativeId ?? "" })
const keyOf = (session: HeldQuery) => `${session.harness}\n${session.nativeId}`
