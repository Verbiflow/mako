import type { ColdOutcome, HeldQuery } from "@mako/sessions/scoped-uploads"
import { ColdBatch } from "../base/cold-batch.js"
import { hostLog } from "../base/host-log.js"
import type { ReclaimItem } from "../contracts/storage.js"

/** How many Threads one of Mako's own passes takes: each Session is asked of the account, by hash, before it goes. */
const PASS_THREADS = 3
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
 * The cold tier's records (docs/storage.md), on the cloud plan: a Thread quiet past the hot days, not leading open
 * Fins, gives back Mako's own copy of its Sessions' records once the account holds each whole, verified by hash just
 * before (`SessionCatalog.evictCold`). Its harness keeps its own files, which the catalog reads as ever, so nothing the
 * person sees changes; the harness pruning them brings the records back from the account. A Session kept only by its
 * records never goes. Hourly, a few Threads at a time, and from Settings › Maintenance.
 */
export class ColdRecords {
  readonly store = "cold"
  readonly #deps: ColdRecordsDeps
  readonly #batch = new ColdBatch()
  #pass: Promise<number> | undefined

  constructor(deps: ColdRecordsDeps) { this.#deps = deps }

  owns(item: Pick<ReclaimItem, "id">): boolean {
    return item.id.startsWith(PREFIX)
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** The Threads past the hot days, each with its Sessions that may go: harness, native session and where it's listed. */
  async #cold(): Promise<Map<string, { quietAt: number; sessions: ColdSession[] }>> {
    const days = await this.#deps.hotDays()
    const byThread = new Map<string, ColdSession[]>()
    for (const session of this.#deps.sessions()) {
      if (!session.thread || !session.nativeId) continue
      byThread.set(session.thread, [...byThread.get(session.thread) ?? [], session])
    }
    const cold = new Map<string, { quietAt: number; sessions: ColdSession[] }>()
    for (const [thread, sessions] of byThread) {
      const own = this.#deps.quietAt(thread)
      if (own === undefined || this.#deps.leadsOpenFins(thread) || sessions.some((session) => this.#deps.running(session.path))) continue
      // Quiet since its conversations settled, and its harness last wrote any of its Sessions.
      const written = Math.max(0, ...sessions.map((session) => Date.parse(session.updatedAt ?? "") || 0))
      const quietAt = Math.max(own ?? 0, written)
      if (!quietAt || this.#now() - quietAt < days * DAY_MS) continue
      const candidates = sessions.filter((session) => !session.archived)
      if (candidates.length) cold.set(thread, { quietAt, sessions: candidates })
    }
    return cold
  }

  /** Settings › Maintenance's rows: each cold Thread with Sessions whose records may go now, by the bytes they take here. */
  async items(): Promise<ReclaimItem[]> {
    // Without the cloud plan there's no cold tier at all, rather than a row of things it can't do.
    if (await this.#deps.unavailable()) return []
    const cold = await this.#cold()
    const asked = [...cold.values()].flatMap((thread) => thread.sessions.map((session) => queryOf(session)))
    if (!asked.length) return []
    const ready = new Map((await this.#deps.evict(asked, false)).filter((outcome) => outcome.state === "ready").map((outcome) => [keyOf(outcome), outcome]))
    const days = await this.#deps.hotDays()
    const items: ReclaimItem[] = []
    for (const [thread, { quietAt, sessions }] of cold) {
      const going = sessions.filter((session) => ready.has(keyOf(queryOf(session))))
      const [first] = going
      if (!first) continue
      const bytes = going.reduce((total, session) => total + (ready.get(keyOf(queryOf(session)))?.bytes ?? 0), 0)
      items.push({
        id: `${PREFIX}${thread}`, store: "cold", path: first.path, thread, label: this.#deps.title(thread) ?? `Thread ${thread.slice(0, 8)}`,
        bytes, usedAt: quietAt, class: "now",
        reason: `Quiet for ${days} days: Mako's copy of its records is in your Mako cloud, checked by hash before it goes here. Its harness keeps its own.`,
      })
    }
    return items
  }

  /** The cold Threads asked for: each looked at again, and its Sessions' records gone where the account holds them whole. */
  async reclaim(items: readonly ReclaimItem[]): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    const unavailable = await this.#deps.unavailable()
    const cold = unavailable ? new Map() : await this.#cold()
    for (const item of items) {
      const thread = item.id.slice(PREFIX.length)
      const sessions = cold.get(thread)?.sessions
      if (unavailable || !sessions) {
        outcome.set(item.id, unavailable ?? "Its Thread was worked in since; its records stay.")
        continue
      }
      try {
        const results = await this.#deps.evict(sessions.map(queryOf), true)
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

  /** Mako's own pass: a few cold Threads at a time, the longest quiet first. How many gave records back. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<number> {
    const ready = this.#batch.take(await this.items(), PASS_THREADS)
    let went = 0
    for (const [id, result] of await this.reclaim(ready)) {
      if (result === true) went += 1
      else hostLog("storage", "a cold Thread's records stayed", { id, why: result })
    }
    return went
  }
}

const queryOf = (session: ColdSession): HeldQuery => ({ harness: session.harness, nativeId: session.nativeId ?? "" })
const keyOf = (session: HeldQuery) => `${session.harness}\n${session.nativeId}`
