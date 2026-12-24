import { statSync } from "node:fs"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import { hostLog } from "../base/host-log.js"

const IDLE_MS = 5_000
const REQUEST_MS = 10_000
/** Journals with a turn running at once: a place is held only while one runs (`LiveJournal.checkpointWhile`). */
const MAX_OPEN = 64
const MAX_PENDING = 128
/**
 * The pages a journal's log runs ahead of what is checkpointed before the worker checkpoints it again: well below the
 * foreground's usual 1,000, and counted from the last checkpoint, never from the log's start. A log that a commit
 * landed in during its checkpoint doesn't start over, and checkpointed again at once for being long, each of its
 * commits brought two more syncs: on a busy disk every journal at work did that at once.
 */
const CHECKPOINT_PAGES = 250
/** This exits background mode; a reader can still pin the WAL after foreground checkpoints resume. */
export const CHECKPOINT_WAL_LIMIT = 4 * 1024 * 1024

/** Workers use this process's SQLite build. Unknown NOOP used to mean PASSIVE before SQLite 3.51. */
export function checkpointCountersAvailable(): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(process.versions.sqlite ?? "")
  if (!parts) return false
  const [major, minor, patch] = parts.slice(1).map(Number)
  return [major, minor, patch].every(Number.isSafeInteger) && (major > 3 || (major === 3 && minor >= 51))
}

const PRIMER_SOURCE = `
const { DatabaseSync } = require("node:sqlite")
const { parentPort } = require("node:worker_threads")
const { statSync } = require("node:fs")
const journals = new Map()
const held = new Map()
parentPort.on("message", ({ id, kind, path, lease, pages }) => {
  try {
    if (kind === "prime") {
      const db = new DatabaseSync(path)
      try {
        db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL")
        const { user_version } = db.prepare("PRAGMA user_version").get()
        db.exec("PRAGMA user_version=" + Number(user_version))
      } finally { db.close() }
    } else if (kind === "checkpoint") {
      const db = new DatabaseSync(path)
      try {
        db.exec("PRAGMA busy_timeout=0")
        db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get()
      } finally { db.close() }
    } else if (kind === "open") {
      if (journals.size >= ${MAX_OPEN}) throw new Error("Checkpoint connection limit")
      const db = new DatabaseSync(path)
      try {
        db.exec("PRAGMA busy_timeout=0; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0; PRAGMA cache_size=-128")
        const progress = db.prepare("PRAGMA wal_checkpoint(NOOP)")
        const checkpoint = db.prepare("PRAGMA wal_checkpoint(PASSIVE)")
        const row = progress.get()
        if (row.log < 0) throw new Error("No WAL to checkpoint")
        journals.set(lease, { db, path, progress, checkpoint })
      } catch (error) { db.close(); throw error }
    } else if (kind === "check") {
      const journal = journals.get(lease)
      if (!journal) throw new Error("Checkpoint lease has closed")
      let row = journal.progress.get()
      if (row.log - row.checkpointed >= pages) row = journal.checkpoint.get()
      const bytes = statSync(journal.path + "-wal", { throwIfNoEntry: false })?.size ?? 0
      parentPort.postMessage({ id, kind, ok: true, bytes, log: row.log, checkpointed: row.checkpointed })
      return
    } else if (kind === "hold") {
      const db = new DatabaseSync(path)
      try {
        // A read takes the shared lock a connection to a WAL database keeps while it's open.
        db.prepare("PRAGMA wal_checkpoint(NOOP)").get()
        held.set(lease, db)
      } catch (error) { db.close(); throw error }
    } else if (kind === "drop") {
      const db = held.get(lease)
      held.delete(lease)
      db?.close()
    } else if (kind === "release") {
      const journal = journals.get(lease)
      journals.delete(lease)
      // What its turn left in the log is checkpointed here, not in its next commit on the host's thread.
      try { journal?.checkpoint.get() } catch {}
      journal?.db.close()
    } else throw new Error("Unknown checkpoint request")
    parentPort.postMessage({ id, kind, ok: true })
  } catch { parentPort.postMessage({ id, kind, ok: false }) }
})
`

const ReplyId = z.number().int().positive()
const Reply = z.lazy(() => z.union([
  z.object({ id: ReplyId, kind: z.enum(["prime", "checkpoint", "open", "release", "hold", "drop"]), ok: z.boolean() }),
  z.object({ id: ReplyId, kind: z.literal("check"), ok: z.literal(true), bytes: z.number().nonnegative(), log: z.number().int(), checkpointed: z.number().int() }),
  z.object({ id: ReplyId, kind: z.literal("check"), ok: z.literal(false) }),
]))
type Answer = z.infer<typeof Reply>
type Ask = { kind: "prime"; path: string } | { kind: "checkpoint"; path: string } | { kind: "open"; lease: number; path: string } | { kind: "check"; lease: number; pages: number } | { kind: "release"; lease: number }
  | { kind: "hold"; lease: number; path: string } | { kind: "drop"; lease: number }
interface Generation {
  thread: Worker
  exited: Promise<void>
  closing?: Promise<void>
}
interface Pending { kind: Ask["kind"]; generation: Generation; timer: NodeJS.Timeout; settle(answer: Answer | undefined): void }
interface Lease {
  id: number
  path: string
  generation: Generation
  active: boolean
  disposed: boolean
  checking: boolean
  dirty: boolean
  pages: number
  changed(): void
  closing?: Promise<void>
}

/** A journal's checkpoint ownership, distinct from its data-writing connection on the host. */
export interface WalCheckpoint {
  active(): boolean
  committed(): void
  pages(pages: number): void
  close(): Promise<void>
}

/**
 * The existing slim SQLite primer also checks live journals on its own thread. Acknowledged leases alone may
 * disable the host's autocheckpoint. Lost/dead/timed-out ownership restores the foreground policy before another
 * write; a per-commit byte guard exits background mode too. No journal data or publish ordering moves here.
 */
export class WalPrimer {
  private generation: Generation | undefined
  private nextId = 1
  private readonly waiting = new Map<number, Pending>()
  private readonly leases = new Set<Lease>()
  /** Files the worker holds for a close (`hold`), which keep it from retiring while idle. */
  private holds = 0
  private idle: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private closing?: Promise<void>
  private readonly retiring = new Set<Promise<void>>()
  private readonly options: { source?: string; requestMs?: number }
  /** Source/deadline injection keeps worker death and timeout tests on the actual message/lifetime path. */
  constructor(options: { source?: string; requestMs?: number } = {}) { this.options = options }

  /** The old header primer: a nonempty WAL is unchanged. */
  async prime(path: string): Promise<boolean> {
    if (this.stopped || !walEmpty(path)) return false
    return Boolean((await this.ask(this.worker(), { kind: "prime", path }))?.ok)
  }

  /**
   * Checkpoints a journal's WAL on the worker, before its connection at rest closes (`LiveJournal.sleep`): closing the
   * last connection checkpoints whatever the WAL holds on the thread that closes it. Settles once the worker's
   * connection is closed again, true if it checkpointed; undefined when the worker has too much waiting to take it
   * now, and the journal asks again later.
   */
  checkpoint(path: string): Promise<boolean> | undefined {
    if (this.stopped || this.waiting.size >= MAX_PENDING / 2) return undefined
    return this.ask(this.worker(), { kind: "checkpoint", path }).then((answer) => Boolean(answer?.ok))
  }

  /**
   * A connection on the worker that holds a journal's file while the host's own closes, so that one isn't the last:
   * closing the last connection to a WAL database checkpoints its log and removes its files on the thread that closes
   * it, a few milliseconds a journal on a busy disk, and the memory sweep closed hundreds. Settles once the worker holds
   * the file, with what lets it go, whose close then does that work on the worker; undefined when the worker can't
   * take it now, and the host's close does it as before.
   */
  async hold(path: string): Promise<(() => Promise<void>) | undefined> {
    if (this.stopped || this.waiting.size >= MAX_PENDING / 2) return undefined
    const generation = this.worker()
    const lease = this.nextId++
    const answer = await this.ask(generation, { kind: "hold", lease, path })
    if (!answer?.ok) return undefined
    this.holds += 1
    let dropping: Promise<void> | undefined
    return () => dropping ??= (async () => {
      // A worker that died or is retiring closed what it held as it went.
      if (!generation.closing) {
        const dropped = await this.ask(generation, { kind: "drop", lease })
        if (!dropped?.ok) await this.retire(generation)
      }
      this.holds -= 1
      this.rest()
    })()
  }

  /** Foreground until this path's own connection is acknowledged; capacity refusal changes no policy. */
  watch(path: string, changed: () => void): WalCheckpoint | undefined {
    if (this.stopped || this.leases.size >= MAX_OPEN || !checkpointCountersAvailable()) return undefined
    const generation = this.worker()
    const lease: Lease = { id: this.nextId++, path, generation, active: false, disposed: false, checking: false, dirty: false, pages: CHECKPOINT_PAGES, changed }
    this.leases.add(lease)
    void this.ask(generation, { kind: "open", lease: lease.id, path }).then(answer => {
      if (lease.disposed || generation.closing) return
      if (!answer?.ok) { void this.release(lease, "its connection wasn't opened"); return }
      lease.active = true
      changed()
      this.check(lease)
    })
    return {
      active: () => lease.active,
      pages: pages => { lease.pages = Math.min(CHECKPOINT_PAGES, pages) },
      committed: () => {
        if (!lease.active || lease.disposed) return
        try {
          const bytes = statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0
          if (bytes >= CHECKPOINT_WAL_LIMIT) {
            void this.release(lease, `its log reached ${bytes} bytes at a commit`)
            return
          }
        } catch { void this.release(lease, "its log couldn't be measured"); return }
        if (lease.checking) lease.dirty = true
        else this.check(lease)
      },
      close: () => this.release(lease),
    }
  }

  stop(): Promise<void> {
    this.stopped = true
    this.closing ??= (async () => {
      await Promise.all([...this.leases].map(lease => this.release(lease)))
      if (this.generation) void this.retire(this.generation)
      await Promise.all(this.retiring)
    })()
    return this.closing
  }

  private check(lease: Lease): void {
    if (!lease.active || lease.disposed) return
    lease.checking = true
    lease.dirty = false
    void this.ask(lease.generation, { kind: "check", lease: lease.id, pages: lease.pages }).then(answer => {
      lease.checking = false
      if (lease.disposed) return
      if (answer?.kind !== "check" || !answer.ok || answer.bytes >= CHECKPOINT_WAL_LIMIT) {
        void this.release(lease, answer?.kind === "check" && answer.ok ? `its log was ${answer.bytes} bytes after a check, ${answer.checkpointed} of ${answer.log} pages checkpointed` : "a check went unanswered")
        return
      }
      if (lease.dirty) this.check(lease)
    })
  }

  private release(lease: Lease, lost?: string): Promise<void> {
    if (lease.closing) return lease.closing
    // Its commits checkpoint on the host's thread from here: said, since that is where a slow commit comes from.
    if (lost) hostLog("journal", "a journal's checkpoints left the worker", { path: lease.path, why: lost })
    lease.disposed = true
    lease.active = false
    lease.changed()
    lease.closing = (async () => {
      // A release reply follows every earlier check on this worker. A lost worker must actually exit before a
      // journal's file can be reclaimed, not merely before the caller was told it failed.
      if (lease.generation.closing) await lease.generation.closing
      else {
        const answer = await this.ask(lease.generation, { kind: "release", lease: lease.id })
        if (!answer?.ok) await this.retire(lease.generation)
      }
      this.leases.delete(lease)
      this.rest()
    })()
    return lease.closing
  }

  private worker(): Generation {
    if (this.generation) return this.generation
    clearTimeout(this.idle)
    const thread = new Worker(this.options.source ?? PRIMER_SOURCE, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 4 } })
    const generation: Generation = { thread, exited: new Promise(resolve => thread.once("exit", () => resolve())) }
    this.generation = generation
    thread.on("message", raw => {
      const reply = Reply.safeParse(raw)
      if (!reply.success) return
      const pending = this.waiting.get(reply.data.id)
      if (!pending || pending.generation !== generation) return
      if (reply.data.kind !== pending.kind) { void this.retire(generation); return }
      clearTimeout(pending.timer)
      this.waiting.delete(reply.data.id)
      pending.settle(reply.data)
      this.rest()
    })
    thread.once("error", () => { void this.retire(generation) })
    thread.once("exit", () => { void this.retire(generation) })
    thread.unref()
    return generation
  }

  private ask(generation: Generation, request: Ask): Promise<Answer | undefined> {
    if (generation.closing || this.waiting.size >= MAX_PENDING) return Promise.resolve(undefined)
    clearTimeout(this.idle)
    const id = this.nextId++
    return new Promise(resolve => {
      const timer = setTimeout(() => { void this.retire(generation) }, this.options.requestMs ?? REQUEST_MS)
      this.waiting.set(id, { kind: request.kind, generation, timer, settle: resolve })
      generation.thread.ref()
      try { generation.thread.postMessage({ ...request, id }) }
      catch { void this.retire(generation) }
    })
  }

  private retire(generation: Generation): Promise<void> {
    if (generation.closing) return generation.closing
    if (this.generation === generation) this.generation = undefined
    clearTimeout(this.idle)
    generation.closing = generation.thread.terminate().then(() => generation.exited)
    this.retiring.add(generation.closing)
    void generation.closing.finally(() => this.retiring.delete(generation.closing!))
    // Invalidate every lease before settling callers: reentrant opens belong to a new generation.
    for (const lease of this.leases) if (lease.generation === generation && !lease.disposed) {
      lease.active = false
      lease.changed()
      void this.release(lease)
    }
    for (const [id, pending] of this.waiting) if (pending.generation === generation) {
      clearTimeout(pending.timer)
      this.waiting.delete(id)
      pending.settle(undefined)
    }
    return generation.closing
  }

  private rest(): void {
    if (this.waiting.size) return
    this.generation?.thread.unref()
    if (this.leases.size || this.holds || this.stopped || !this.generation) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => { if (this.generation) void this.retire(this.generation) }, IDLE_MS)
    this.idle.unref()
  }
}

function walEmpty(path: string): boolean {
  const size = statSync(`${path}-wal`, { throwIfNoEntry: false })?.size
  return size === undefined || size <= 32
}
