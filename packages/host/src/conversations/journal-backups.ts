import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import type { RecordRemote } from "@mako/protocol/records"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { JournalBackupStateSchema, backUpJournal, restoreJournal, type JournalBackupState } from "./journal-backup.js"
import { journalSignature } from "./journal-retirements.js"
import { journalIds } from "./live-journal.js"

/** A journal last written this long ago is quiet enough to back up: one still being written waits for the next pass. */
const QUIET_MS = 10 * 60_000
/** Rows one pass sends at most, so the first pass over a Mac's old journals spreads over hours, not one evening. */
const PASS_BYTES = 256 * 1024 * 1024
/** A backup or restore that runs longer than this is stopped, and tried again by the next pass or open. */
const JOB_TIMEOUT_MS = 10 * 60_000
/** How long a restore the account had nothing for is not asked again. */
const MISS_MS = 10 * 60_000

/** Where the account keeps this device's records: a link as `CloudAccounts.deviceOriginals` gives it. */
const LinkSchema = z.lazy(() => z.object({ id: z.string(), base: z.string(), authorization: z.string() }))
export type JournalBackupLink = z.infer<typeof LinkSchema>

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

/** One job, wherever it runs: the worker runs it against the account's link, a test against its own account. */
export async function runJournalBackupJob(job: JournalBackupJob, remote: RecordRemote, cancelled: () => boolean): Promise<JournalBackupOutcome> {
  if (job.op === "restore") return { restored: await restoreJournal({ root: job.root, conversation: job.conversation, remote }) }
  return backUpJournal({ path: job.path, conversation: job.conversation, signature: job.signature, previous: job.previous, remote, now: Date.now, cancelled })
}

/** Runs one job and answers its outcome: in a worker unless a test gives its own. */
export type JournalBackupRunner = (job: JournalBackupJob) => Promise<JournalBackupOutcome>

const StateFileSchema = z.lazy(() => z.object({ version: z.literal(1), journals: z.record(z.string(), JournalBackupStateSchema) }))

/** How far this device's journals are backed up, as the last pass counted them. */
export interface JournalBackupStatus {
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
  lastPassAt?: number
  /** Why nothing is backed up: not signed in, or not enrolled. */
  off?: string
}

export interface JournalBackupsDeps {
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
  private last: JournalBackupStatus = { journals: 0, current: 0, behind: 0, never: 0, failing: 0, sentBytes: 0 }
  private readonly cancellations = new Set<Int32Array>()
  private stopped = false

  constructor(deps: JournalBackupsDeps) {
    this.deps = deps
    this.run = deps.run ?? runInWorker
    this.now = deps.now ?? Date.now
  }

  status(): JournalBackupStatus {
    return this.last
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
    const link = await this.deps.link()
    if ("off" in link) return false
    const outcome = await this.job({ op: "restore", root: this.deps.root, conversation: id, link })
    if ("restored" in outcome) {
      if (outcome.restored === "none") this.misses.set(id, this.now())
      if (outcome.restored === "restored") hostLog("journal", "a missing journal came back from the account's backup", { conversation: id })
      // Written again as it's restored: the next pass reads it whole and sends what differs.
      this.loaded().delete(id)
      return outcome.restored !== "none"
    }
    this.misses.set(id, this.now())
    hostWarn("journal", "a missing journal couldn't be restored from the account's backup", { conversation: id, error: "error" in outcome ? outcome.error : "unexpected answer" })
    return false
  }

  private async passNow(): Promise<JournalBackupStatus> {
    const owned = this.deps.owned()
    const counts: JournalBackupStatus = { journals: 0, current: 0, behind: 0, never: 0, failing: 0, sentBytes: 0, lastPassAt: this.now() }
    if (!owned) return this.finish({ ...counts, off: "not-enrolled" })
    const states = this.loaded()
    const due: { id: string; path: string; signature: string; writtenAt: number }[] = []
    for (const id of journalIds(this.deps.root)) {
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
    if (!due.length) return this.finish(counts)
    const link = await this.deps.link()
    if ("off" in link) return this.finish({ ...counts, off: link.off })
    // Newest first: what the person worked on last is what they'd miss first.
    due.sort((a, b) => b.writtenAt - a.writtenAt)
    let backedUp = 0
    for (const journal of due) {
      if (this.stopped || counts.sentBytes >= (this.deps.passBytes ?? PASS_BYTES)) break
      if (this.deps.open(journal.id)) continue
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
        backedUp++
        continue
      }
      // Still being written by a turn: the next pass, once it settles.
      if ("unsettled" in outcome) continue
      const error = "error" in outcome ? outcome.error : "unexpected answer"
      if (this.failing.get(journal.id) !== error)
        hostWarn("journal", "a journal couldn't be backed up to the account; the next pass tries again", { conversation: journal.id, error })
      this.failing.set(journal.id, error)
    }
    for (const id of this.failing.keys()) if (!owned.has(id)) this.failing.delete(id)
    counts.failing = this.failing.size
    if (backedUp) hostLog("journal", "journals backed up to the account", { backedUp, sentBytes: counts.sentBytes, current: counts.current, journals: counts.journals })
    return this.finish(counts)
  }

  private finish(counts: JournalBackupStatus): JournalBackupStatus {
    this.last = counts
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
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) hostWarn("journal", "what was backed up couldn't be read; journals are compared again", { error: errorMessage({ error }) })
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
    const worker = new Worker(new URL("./journal-backup-worker.js", import.meta.url), { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 512 } })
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
