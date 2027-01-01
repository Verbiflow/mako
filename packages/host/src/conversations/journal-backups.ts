import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn, logOutcome, traceOp } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { syncArea } from "../base/sync-areas.js"
import { JournalBackupStateSchema, type JournalBackupState } from "./journal-backup-state.js"
import { journalSignature } from "./journal-retirements.js"
import { journalIds } from "./live-journal.js"
import { workerLimits } from "../base/worker-limits.js"

/** A journal last written this long ago is quiet enough to back up: one still being written waits for the next pass. */
const QUIET_MS = 10 * 60_000
/** Give foreground work a turn between batches of synchronous database and WAL stats. */
const SCAN_BATCH = 128
/** Rows one pass sends at most, so the first pass over a Mac's old journals spreads over hours, not one evening. */
const PASS_BYTES = 256 * 1024 * 1024
/** A backup or restore that runs longer than this is stopped, and tried again by the next pass or open. */
const JOB_TIMEOUT_MS = 10 * 60_000
/** How long a restore the account had nothing for is not asked again. */
const MISS_MS = 10 * 60_000

/** How backups stand, in Settings › Diagnostics › Sync and the log (`docs/tracing.md`). */
const area = syncArea("journal-backups", "Conversation journals backed up to the account")

/** Where the account keeps this device's records: a link as `CloudAccounts.deviceOriginals` gives it. */
const LinkSchema = z.lazy(() => z.object({ id: z.string(), base: z.string(), authorization: z.string() }))
type JournalBackupLink = z.infer<typeof LinkSchema>

const Cancellation = z.instanceof(SharedArrayBuffer).refine(buffer => buffer.byteLength === Int32Array.BYTES_PER_ELEMENT)
export const JournalBackupJobSchema = z.lazy(() => z.discriminatedUnion("op", [
  z.object({ op: z.literal("backup"), path: z.string(), conversation: z.string(), signature: z.string(), previous: JournalBackupStateSchema.optional(), link: LinkSchema, cancellation: Cancellation }),
  z.object({ op: z.literal("restore"), root: z.string(), conversation: z.string(), link: LinkSchema, cancellation: Cancellation }),
]))
export type JournalBackupJob = z.infer<typeof JournalBackupJobSchema>

const OutcomeSchema = z.lazy(() => z.union([
  z.object({ state: z.literal("unchanged") }),
  z.object({ state: z.literal("verified"), backup: JournalBackupStateSchema, sent: z.number(), appended: z.boolean(), bytes: z.number() }),
  z.object({ restored: z.enum(["restored", "none", "present"]) }),
  z.object({ error: z.string(), unsettled: z.literal(true).optional() }),
]))
export type JournalBackupOutcome = z.infer<typeof OutcomeSchema>

/** Runs one job and answers its outcome: in a worker unless a test gives its own. */
type JournalBackupRunner = (job: JournalBackupJob) => Promise<JournalBackupOutcome>

const StateFileSchema = z.lazy(() => z.object({ version: z.literal(1), journals: z.record(z.string(), JournalBackupStateSchema) }))

/** How far this device's journals are backed up, as the last pass counted them. */
interface JournalBackupStatus {
  /** Journals here the account's person owns: what is backed up. */
  journals: number
  /** Backed up and verified as they are now. */
  current: number
  /** Backed up, and written since. */
  behind: number
  never: number
  /** Journals the last pass couldn't back up (an error, said in the log). */
  failing: number
  /** Rows sent by the last pass, compressed. */
  sentBytes: number
  /** Why nothing is backed up: not signed in, or not enrolled. */
  off?: string
}

interface JournalBackupsDeps {
  /** The folder of this profile's journals. */
  root: string
  /** Where what is backed up is remembered across restarts. */
  stateFile: string
  /** The conversations the signed-in person owns here (`ThreadStore.publication`); undefined when none may go. */
  owned(): ReadonlySet<string> | undefined
  /** Whether a conversation is open in memory: its journal is still being written, so it waits. */
  open(id: string): boolean
  /** This device's records in the account, or why there's none. */
  link(): Promise<JournalBackupLink | { off: string }>
  run?: JournalBackupRunner
  now?: () => number
  quietMs?: number
  passBytes?: number
}

/**
 * Backs up this device's closed journals to the account and brings one back when its file is gone
 * (`docs/cold-journal-safety.md`). Journals stay on disk: a backup makes losing one recoverable, and nothing here
 * deletes a journal.
 */
export class JournalBackups {
  private readonly deps: JournalBackupsDeps
  private readonly run: JournalBackupRunner
  private readonly now: () => number
  private states: Map<string, JournalBackupState> | undefined
  private running?: Promise<JournalBackupStatus>
  private readonly restoring = new Map<string, Promise<boolean>>()
  private readonly misses = new Map<string, number>()
  private readonly failing = new Map<string, string>()
  private readonly cancellations = new Set<Int32Array>()
  private stopped = false

  constructor(deps: JournalBackupsDeps) {
    this.deps = deps
    this.run = deps.run ?? runInWorker
    this.now = deps.now ?? Date.now
  }

  /** Backs up every changed, quiet journal, newest first, up to a pass's bytes. One pass at a time. */
  pass(): Promise<JournalBackupStatus> {
    this.running ??= this.passNow().finally(() => { this.running = undefined })
    return this.running
  }

  /**
   * Brings back conversation `id`'s journal from the account when its file is gone: true when it's on disk again.
   * Only a conversation the person owns here is asked for, and one the account had nothing for isn't asked again soon.
   */
  restore(id: string): Promise<boolean> {
    const running = this.restoring.get(id)
    if (running) return running
    const work = this.restoreNow(id).finally(() => this.restoring.delete(id))
    this.restoring.set(id, work)
    return work
  }

  stop(): void {
    this.stopped = true
    for (const flag of this.cancellations) Atomics.store(flag, 0, 1)
  }

  private async restoreNow(id: string): Promise<boolean> {
    if (this.stopped || !this.deps.owned()?.has(id)) return false
    if (statSync(this.path(id), { throwIfNoEntry: false })) return false
    const missed = this.misses.get(id)
    if (missed !== undefined && this.now() - missed < MISS_MS) return false
    const traced = traceOp("journal-backups", "restore journal", { conversation: id })
    const link = await this.deps.link()
    if ("off" in link) {
      traced.held(link.off)
      return false
    }
    const outcome = await this.job({ op: "restore", root: this.deps.root, conversation: id, link })
    if ("restored" in outcome) {
      if (outcome.restored === "none") {
        this.misses.set(id, this.now())
        traced.skipped("no-backup")
      } else if (outcome.restored === "present") traced.skipped("present")
      else traced.ok()
      // Written again as it's restored: the next pass reads it whole and sends what differs.
      this.loaded().delete(id)
      return outcome.restored !== "none"
    }
    this.misses.set(id, this.now())
    traced.failed({ error: "error" in outcome ? outcome.error : "unexpected answer" }, { reason: "restore-failed" })
    return false
  }

  private async passNow(): Promise<JournalBackupStatus> {
    const traced = area.op("back up journals")
    const status = await this.passCounted().catch((error: Error) => {
      traced.end({ outcome: "failed", reason: "pass-failed", failure: { error } })
      throw error
    })
    const { off, journals, current, behind, never, failing, sentBytes } = status
    const fields = { journals, current, behind, never, failing, sentBytes }
    const pending = behind + never
    if (off) traced.end({ outcome: "held", reason: off, pending, fields })
    else if (failing) traced.end({ outcome: "failed", reason: "journal-failed", pending, fields, ...this.firstFailure && { failure: { error: this.firstFailure } } })
    else traced.end({ outcome: pending ? "pending" : "ok", pending, fields })
    return status
  }

  /** The first failure still failing, for the area's line: each journal's own is its own line. */
  private get firstFailure(): string | undefined {
    return this.failing.values().next().value
  }

  private async passCounted(): Promise<JournalBackupStatus> {
    const owned = this.deps.owned()
    const counts: JournalBackupStatus = { journals: 0, current: 0, behind: 0, never: 0, failing: 0, sentBytes: 0 }
    if (!owned) return { ...counts, off: "not-enrolled" }
    const states = this.loaded()
    const due: { id: string; path: string; signature: string; writtenAt: number }[] = []
    let scanned = 0
    for (const id of journalIds(this.deps.root)) {
      if (scanned && scanned % SCAN_BATCH === 0) {
        await new Promise<void>(resolve => setImmediate(resolve))
        if (this.stopped) return counts
      }
      scanned++
      if (!owned.has(id)) continue
      const path = this.path(id)
      const signature = journalSignature(path)
      if (!signature) continue
      counts.journals++
      const state = states.get(id)
      if (state?.signature === signature) {
        counts.current++
        continue
      }
      if (state) counts.behind++
      else counts.never++
      const writtenAt = lastWritten(path)
      if (this.deps.open(id) || this.now() - writtenAt < (this.deps.quietMs ?? QUIET_MS)) continue
      due.push({ id, path, signature, writtenAt })
    }
    if (!due.length) return counts
    // Ownership can change while the host handles foreground work between batches.
    const current = scanned > SCAN_BATCH ? this.deps.owned() : owned
    if (!current) return { ...counts, off: "not-enrolled" }
    const link = await this.deps.link()
    if ("off" in link) return { ...counts, off: link.off }
    // Newest first: what the person worked on last is what they'd miss first.
    due.sort((a, b) => b.writtenAt - a.writtenAt)
    for (const journal of due) {
      if (this.stopped || counts.sentBytes >= (this.deps.passBytes ?? PASS_BYTES)) break
      if (!current.has(journal.id) || this.deps.open(journal.id)) continue
      const previous = states.get(journal.id)
      const outcome = await this.job({ op: "backup", path: journal.path, conversation: journal.id, signature: journal.signature, ...previous && { previous }, link })
      if ("state" in outcome) {
        this.failing.delete(journal.id)
        if (outcome.state !== "verified") continue
        states.set(journal.id, outcome.backup)
        await this.save()
        counts.sentBytes += outcome.sent
        if (previous) counts.behind--
        else counts.never--
        counts.current++
        continue
      }
      // Still being written by a turn: the next pass, once it settles.
      if ("unsettled" in outcome) continue
      const error = "error" in outcome ? outcome.error : "unexpected answer"
      if (this.failing.get(journal.id) !== error)
        logOutcome({ area: "journal-backups", op: "back up journal", outcome: "failed", reason: "backup-failed", ids: { conversation: journal.id }, failure: { error } })
      this.failing.set(journal.id, error)
    }
    for (const id of this.failing.keys()) if (!current.has(id)) this.failing.delete(id)
    counts.failing = this.failing.size
    return counts
  }

  private path(id: string): string {
    return join(this.deps.root, `${id}.sqlite`)
  }

  private loaded(): Map<string, JournalBackupState> {
    if (this.states) return this.states
    let read: Map<string, JournalBackupState> = new Map()
    try {
      const parsed = StateFileSchema.safeParse(JSON.parse(readFileSync(this.deps.stateFile, "utf8")))
      if (parsed.success) read = new Map(Object.entries(parsed.data.journals))
    } catch (error) {
      // None yet: everything is read and compared with the account's holdings, which a lost file costs only time.
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) hostWarn("journal-backups", "what was backed up couldn't be read; journals are compared again", { error: errorMessage({ error }) })
    }
    this.states = read
    return read
  }

  private async save(): Promise<void> {
    const journals = Object.fromEntries(this.loaded())
    await publishFile(this.deps.stateFile, JSON.stringify({ version: 1, journals }))
  }

  private async job(input: DistributiveOmit<JournalBackupJob, "cancellation">): Promise<JournalBackupOutcome> {
    const cancellation = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
    const flag = new Int32Array(cancellation)
    this.cancellations.add(flag)
    try {
      return await this.run({ ...input, cancellation })
    } catch (error) {
      return { error: errorMessage({ error }) }
    } finally {
      this.cancellations.delete(flag)
    }
  }
}

/**
 * What a conversation's reads and messages wait on first: a conversation whose journal is gone from this computer
 * comes back from the account's backup and is listed (`adopt`); one whose journal is here goes on at once, without
 * waiting a turn.
 */
export function restoreBeforeUse(live: { session(id: string): object | null | undefined; adoptRestored(id: string): void }, restore: ((id: string) => Promise<boolean>) | undefined): (id: string) => Promise<void> | undefined {
  return (id) => {
    if (!restore || live.session(id)) return undefined
    return restore(id).then((landed) => { if (landed) live.adoptRestored(id) }, () => {})
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** When the journal or its log was last written. */
function lastWritten(path: string): number {
  const db = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
  const wal = statSync(`${path}-wal`, { throwIfNoEntry: false })
  return wal?.size ? Math.max(db, wal.mtimeMs) : db
}

function runInWorker(job: JournalBackupJob): Promise<JournalBackupOutcome> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./journal-backup-worker.js", import.meta.url), { workerData: job, resourceLimits: workerLimits({ maxOldGenerationSizeMb: 512 }) })
    let settled = false
    const finish = (outcome: JournalBackupOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().finally(() => resolve(outcome))
    }
    const timer = setTimeout(() => {
      Atomics.store(new Int32Array(job.cancellation), 0, 1)
      finish({ error: "timed out" })
    }, JOB_TIMEOUT_MS)
    timer.unref?.()
    worker.once("message", (value) => {
      const parsed = OutcomeSchema.safeParse(value)
      finish(parsed.success ? parsed.data : { error: "unreadable reply" })
    })
    worker.once("error", (error) => finish({ error: errorMessage({ error }) }))
    worker.once("exit", (code) => finish({ error: `exited with ${code}` }))
  })
}
