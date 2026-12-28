import { readFileSync } from "node:fs"
import { z } from "zod"
import { ColdStateSchema, type ColdOutcome, type HeldQuery } from "@mako/sessions/scoped-uploads"
import { errorMessage } from "../base/error-message.js"
import { hostWarn, logOutcome } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { syncArea } from "../base/sync-areas.js"
import type { ReclaimItem } from "../contracts/storage.js"
import { PartialReclaim, type ReclaimResult } from "./storage.js"

/** The account verifies one Session at a time. A Thread can have many Sessions. */
const PASS_SESSIONS = 3
const CHECK_LIMIT = 24
const ROUND_MS = 60 * 60_000
const DAY_MS = 86_400_000
/** Cold records' items, beside the cold tier's worktrees under the same store (`MakoStorage` routes by `owns`). */
const PREFIX = "cold-records:"
/** Threads whose reason to stay changed, said one by one in a round; past this, the round's counts say the rest. */
const SAID_REASONS = 40
/** The reason counted for a Thread worked in, open, or leading open Fins: it isn't asked about at all. */
const IN_USE = "Its Thread is in use or was worked in lately."

/** How the cold check stands, in Settings › Diagnostics › Sync and the log (`docs/tracing.md`). */
const area = syncArea("cold-records", "Quiet Sessions' records moved to the account")

const VerdictSchema = z.lazy(() => z.object({ thread: z.string(), state: ColdStateSchema, why: z.string().optional(), stamp: z.string().optional(), at: z.number() }))
type Verdict = z.infer<typeof VerdictSchema>
/**
 * Where a round of checks stands, kept across restarts: the round's start, the Threads it has yet to ask about (with
 * the Session keys left of one split across batches), each Session's last answer, and the round's reasons so far.
 */
const RoundFileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  lastRound: z.number().optional(),
  remaining: z.array(z.tuple([z.string(), z.array(z.string()).nullable()])),
  verdicts: z.record(z.string(), VerdictSchema),
  reasons: z.record(z.string(), z.number()),
  said: z.number(),
}))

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
  /** Where the round's place and each Session's last answer are kept, so a restart goes on rather than starting over. */
  stateFile?: string
  now?(): number
}

/**
 * A quiet Thread can give up verified records only under its current account. Native
 * cleanup requires a provider that also proves it can reconstruct the same Session.
 * Queued identities only schedule a fresh check. They never authorize removal.
 */
export class ColdRecords {
  readonly store = "cold"
  readonly #deps: ColdRecordsDeps
  /** Only a Thread split across batches needs its remaining Session keys. */
  readonly #remaining = new Map<string, Set<string> | undefined>()
  readonly #waiting: { thread: string; key: string }[] = []
  /** Each Session's last answer, by key: its stamp is sent back so an unchanged Session isn't looked at again. */
  readonly #verdicts = new Map<string, Verdict>()
  /** The round's counts by reason, and how many Threads' changed reasons it said. */
  #reasons: Record<string, number> = {}
  #said = 0
  #lastRound?: number
  #pass: Promise<number> | undefined

  constructor(deps: ColdRecordsDeps) {
    this.#deps = deps
    this.#load()
  }

  #load(): void {
    const file = this.#deps.stateFile
    if (!file) return
    try {
      const saved = RoundFileSchema.parse(JSON.parse(readFileSync(file, "utf8")))
      this.#lastRound = saved.lastRound
      for (const [thread, keys] of saved.remaining) this.#remaining.set(thread, keys ? new Set(keys) : undefined)
      for (const [key, verdict] of Object.entries(saved.verdicts)) this.#verdicts.set(key, verdict)
      this.#reasons = saved.reasons
      this.#said = saved.said
    } catch (error) {
      // None yet, or unreadable: a new round asks about every Session once, as before.
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) hostWarn("storage", "the cold check's place couldn't be read; it starts a new round", { error: errorMessage({ error }) })
    }
  }

  async #save(): Promise<void> {
    const file = this.#deps.stateFile
    if (!file) return
    const remaining = [...this.#remaining].map(([thread, keys]): [string, string[] | null] => [thread, keys ? [...keys] : null])
    await publishFile(file, JSON.stringify({
      version: 1, ...this.#lastRound !== undefined && { lastRound: this.#lastRound }, remaining,
      verdicts: Object.fromEntries(this.#verdicts), reasons: this.#reasons, said: this.#said,
    })).catch((error: Error) => hostWarn("storage", "the cold check's place couldn't be kept", { error: errorMessage({ error }) }))
  }

  /** The Sessions the last answers left: how many are ready to go, already in the account, and kept here. */
  #counts() {
    let ready = 0
    let cold = 0
    for (const verdict of this.#verdicts.values()) {
      if (verdict.state === "ready") ready++
      else if (verdict.state === "cold" || verdict.state === "evicted") cold++
    }
    return { sessions: this.#verdicts.size, ready, cold, kept: this.#verdicts.size - ready - cold }
  }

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
      if (!session.thread || (only && !only.has(session.thread))) continue
      const group = byThread.get(session.thread)
      if (group) group.push(session)
      else byThread.set(session.thread, [session])
    }
    if (!Number.isSafeInteger(beforeMs) || beforeMs <= 0 || !Number.isSafeInteger(days) || days < 1) byThread.clear()
    // Bound journal lookups and account checks separately from the cheap in-memory catalog walk.
    const candidates = new Map<string, number>()
    for (const [thread, sessions] of byThread) {
      if (sessions.every(session => session.archived || !session.nativeId)) continue
      const written = sessions.reduce((last, session) => Math.max(last, Date.parse(session.updatedAt ?? "")), 0)
      if (written < beforeMs) candidates.set(thread, written)
    }
    if (background) {
      if (!this.#remaining.size) {
        this.#lastRound = this.#now()
        this.#reasons = {}
        this.#said = 0
        for (const [id] of [...candidates].sort((a, b) => a[1] - b[1])) this.#remaining.set(id, undefined)
        // Answers about Sessions no longer cold candidates go: their Threads were worked in or their Sessions went.
        const sessions = new Set([...byThread].flatMap(([thread, group]) => candidates.has(thread) ? group.map(session => keyOf(queryOf(session))) : []))
        for (const key of this.#verdicts.keys()) if (!sessions.has(key)) this.#verdicts.delete(key)
      } else {
        for (const id of this.#remaining.keys()) if (!candidates.has(id)) this.#remaining.delete(id)
      }
    }
    // A previous recovery can take seconds. Read current activity only when
    // considering this Thread, including siblings with no native ID yet.
    const group = (thread: string) => {
      const written = candidates.get(thread)
      if (written === undefined) return
      const sessions = byThread.get(thread)!
      const own = this.#deps.quietAt(thread)
      if (own === undefined || this.#deps.leadsOpenFins(thread) || sessions.some(session => this.#deps.running(session.path))) return
      const quietAt = Math.max(own ?? 0, written)
      if (!Number.isFinite(quietAt) || quietAt <= 0 || quietAt >= beforeMs) return
      return { quietAt, sessions: sessions.filter(session => session.nativeId && !session.archived) }
    }
    return { candidates, group, days, beforeMs }
  }

  #queries(sessions: ColdSession[], beforeMs: number, background = false): HeldQuery[] {
    const installed = new Map<string, HeldQuery["installed"]>()
    return sessions.map(session => {
      if (!installed.has(session.harness)) installed.set(session.harness, this.#deps.installed?.(session.harness) ?? null)
      return { ...queryOf(session), beforeMs, installed: installed.get(session.harness), ...background && { background: true as const } }
    })
  }

  /** The answers of a round's batch: kept as each Session's verdict, counted by reason, and a Thread's changed reason said. */
  #heard(found: readonly ColdOutcome[], threads: ReadonlyMap<string, string>): void {
    const at = this.#now()
    for (const outcome of found) {
      const key = keyOf(outcome)
      const thread = threads.get(key) ?? this.#verdicts.get(key)?.thread
      if (thread === undefined) continue
      const before = this.#verdicts.get(key)
      // Unchanged since its stamp: kept for the reason it was kept for.
      const verdict: Verdict = outcome.unchanged && before ? { ...before, at } :
        { thread, state: outcome.state, ...outcome.why !== undefined && { why: outcome.why }, ...outcome.stamp !== undefined && { stamp: outcome.stamp }, at }
      this.#verdicts.set(key, verdict)
      const reason = verdict.state === "kept" ? verdict.why ?? "kept" : verdict.state
      this.#reasons[reason] = (this.#reasons[reason] ?? 0) + 1
      if (verdict.state !== "kept" || before?.why === verdict.why) continue
      if (this.#said++ < SAID_REASONS)
        logOutcome({ area: "cold-records", op: "keep session", outcome: "skipped", reason: "kept", ids: { thread, session: outcome.nativeId }, fields: { harness: outcome.harness, why: reason } })
    }
  }

  /** Settings › Maintenance's rows: each cold Thread with Sessions whose records may go now, by the bytes they take here. */
  async items(): Promise<ReclaimItem[]> {
    if (await this.#deps.unavailable()) return []
    const { candidates, group, days, beforeMs } = await this.#cold()
    const cold = new Map<string, { quietAt: number; sessions: ColdSession[] }>()
    for (const thread of candidates.keys()) {
      const row = group(thread)
      if (row) cold.set(thread, row)
    }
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
  async reclaim(items: readonly ReclaimItem[]): Promise<Map<string, ReclaimResult>> {
    const outcome = new Map<string, ReclaimResult>()
    if (!items.length) return outcome
    const unavailable = await this.#deps.unavailable()
    const plan = unavailable ? undefined : await this.#cold(new Set(items.map(item => item.id.slice(PREFIX.length))))
    for (const item of items) {
      const thread = item.id.slice(PREFIX.length)
      const sessions = plan?.group(thread)?.sessions
      outcome.set(item.id, plan && sessions ? await this.#take(thread, sessions, plan.beforeMs, plan.days, false)
        : unavailable ?? "Its Thread was worked in since; its records stay.")
    }
    return outcome
  }

  async #take(thread: string, sessions: ColdSession[], beforeMs: number, days: number, background: boolean): Promise<ReclaimResult> {
    const results: ColdOutcome[] = []
    let stopped: string | undefined
    try {
      // Account verification can outlast a settings change, even between siblings in a manual request.
      for (const session of sessions) {
        if (await this.#deps.hotDays() !== days) {
          stopped = "The quiet period changed. Review storage again."
          break
        }
        results.push(...await this.#deps.evict(this.#queries([session], beforeMs, background), true))
      }
    } catch (error) {
      stopped = error instanceof Error ? error.message : "The remaining records could not be verified."
    }
    const went = results.filter(each => each.state === "evicted")
    const why = stopped ?? results.find(each => each.state === "kept")?.why ?? "Its records were already in the account."
    if (!went.length) return why
    const bytes = went.reduce((total, each) => total + each.bytes, 0)
    const kept = sessions.length - went.length
    logOutcome({ area: "cold-records", op: "move records", outcome: "ok", ids: { thread }, fields: { sessions: went.length, bytes, kept } })
    return kept ? new PartialReclaim(bytes, why) : true
  }

  /** A short slice while a backlog remains, at most one new round per hour. */
  due(): boolean {
    const now = this.#now()
    return !!this.#waiting.length || !!this.#remaining.size || this.#lastRound === undefined || now < this.#lastRound || now - this.#lastRound >= ROUND_MS
  }

  /** Verify a few candidates at a time. The next slice reaches past any failed verifications. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  /** Check each Session once per round. A later lookup can reorder or remove siblings. */
  async #fill() {
    const { group, beforeMs } = await this.#cold(undefined, true)
    const batch = new Map<string, { thread: string; session: ColdSession; quietAt: number }>()
    let checked = 0
    for (const [thread, remaining] of this.#remaining) {
      if (checked === CHECK_LIMIT || batch.size === CHECK_LIMIT) break
      checked++
      const row = group(thread)
      if (!row) {
        this.#remaining.delete(thread)
        this.#reasons[IN_USE] = (this.#reasons[IN_USE] ?? 0) + 1
        continue
      }
      const later = new Set<string>()
      for (const session of row.sessions) {
        const key = keyOf(queryOf(session))
        if ((remaining && !remaining.has(key)) || batch.has(key)) continue
        if (batch.size === CHECK_LIMIT) later.add(key)
        else batch.set(key, { thread, session, quietAt: row.quietAt })
      }
      if (later.size) this.#remaining.set(thread, later)
      else this.#remaining.delete(thread)
    }
    if (batch.size) {
      // A Session kept for a lasting reason carries its stamp back; the catalog answers `unchanged` while it holds.
      const asked = this.#queries([...batch.values()].map(row => row.session), beforeMs, true).map((query) => {
        const before = this.#verdicts.get(keyOf(query))
        return before?.state === "kept" && before.stamp ? { ...query, known: before.stamp } : query
      })
      const found = await this.#deps.evict(asked, false)
      this.#heard(found, new Map([...batch].map(([key, row]) => [key, row.thread])))
      const ready = new Set(found.filter(result => result.state === "ready").map(keyOf))
      for (const [key, row] of [...batch].sort((a, b) => a[1].quietAt - b[1].quietAt)) {
        if (ready.has(key)) this.#waiting.push({ thread: row.thread, key })
      }
      // A line when the check starts or rests, not each slice: the counts move every few minutes in a long round.
      area.stands({ op: "check quiet sessions", outcome: "pending", pending: this.#remaining.size, fields: { ...this.#counts(), unchanged: found.filter(result => result.unchanged).length } })
    }
    // The round's end: why its Sessions stay, counted, so a round that frees nothing says what holds it back.
    if (!this.#remaining.size && this.#lastRound !== undefined)
      area.outcome({ op: "check a round", outcome: "ok", durationMs: this.#now() - this.#lastRound, pending: this.#waiting.length,
        fields: { ...this.#counts(), reasons: JSON.stringify(this.#reasons), ...this.#said > SAID_REASONS && { unsaid: this.#said - SAID_REASONS } } })
    await this.#save()
  }

  async #run(): Promise<number> {
    const unavailable = await this.#deps.unavailable()
    if (unavailable) {
      this.#remaining.clear()
      this.#waiting.length = 0
      area.stands({ op: "check quiet sessions", outcome: "held", reason: "account-unavailable", fields: { why: unavailable } })
      return 0
    }
    if (!this.#waiting.length) {
      await this.#fill()
      if (!this.#waiting.length || await this.#deps.unavailable()) return 0
    }
    const { group, beforeMs, days } = await this.#cold(new Set(this.#waiting.map(row => row.thread)))
    const went = new Set<string>()
    let attempted = 0
    while (this.#waiting.length && attempted < PASS_SESSIONS) {
      const { thread, key } = this.#waiting.shift()!
      const session = group(thread)?.sessions.find(row => keyOf(queryOf(row)) === key)
      if (!session) continue
      attempted++
      const result = await this.#take(thread, [session], beforeMs, days, true)
      const evicted = result === true || result instanceof PartialReclaim
      this.#verdicts.set(key, evicted ? { thread, state: "evicted", at: this.#now() } : { thread, state: "kept", why: result, at: this.#now() })
      if (evicted) went.add(thread)
      else logOutcome({ area: "cold-records", op: "move records", outcome: "skipped", reason: "kept", ids: { thread, session: session.nativeId }, fields: { why: result } })
    }
    await this.#save()
    return went.size
  }
}

const queryOf = (session: ColdSession): HeldQuery => ({ harness: session.harness, nativeId: session.nativeId ?? "" })
const keyOf = (session: HeldQuery) => `${session.harness}\n${session.nativeId}`
