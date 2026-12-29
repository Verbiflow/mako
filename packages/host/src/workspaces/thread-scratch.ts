import type { TreeWalks } from "./tree-walks.js"
import { previewFiles, type OpenFiles } from "./open-files.js"
import { randomUUID } from "node:crypto"
import type { BigIntStats } from "node:fs"
import { dirname, join, sep } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { recoveryFolder, scratchTree, visitRetirement } from "./retirement-tree.js"
import { diskFiles } from "../base/physical-files.js"
import { edgeStopped } from "../contracts/agents.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { ThreadScratchEntry, ThreadScratchReport, ThreadScratchSettings } from "../contracts/thread-scratch.js"
import { SCRATCH_BUDGET_QUIET_MS, type ReclaimItem, type ScratchBudget } from "../contracts/storage.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, mkdir, readFile, readdir, realpath, rm, rmdir } = diskFiles

async function present(path: string): Promise<boolean> {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT")
}

export const SCRATCH_PASS_MS = 60 * 60_000
export const ThreadScratchSettingsSchema = z.lazy(() => z.object({
  mode: z.enum(["preview", "remove"]), dataMode: z.enum(["preview", "remove"]).default("preview"), idleDays: z.number().int().min(1).max(3650), kept: z.array(ThreadIdSchema).max(10_000),
}).strict())
const RecordSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema, generation: z.string().uuid(), usedAt: z.number().finite(),
  retiring: z.boolean().optional(),
  identity: z.object({ device: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/), born: z.string().regex(/^\d+$/).optional() }).strict().optional(),
}).strict())
type Record = z.infer<typeof RecordSchema>
/** When `folder` was made, to the nanosecond, where its disk says (APFS, NTFS, ext4 through statx); none where it doesn't. */
function bornAt(folder: BigIntStats): string | undefined {
  return folder.birthtimeNs > 0n ? String(folder.birthtimeNs) : undefined
}
function identityOf(folder: BigIntStats): NonNullable<Record["identity"]> {
  const born = bornAt(folder)
  return { device: String(folder.dev), inode: String(folder.ino), ...born !== undefined && { born } }
}
/**
 * Whether `folder` is the one registered. An inode alone doesn't say: ext4 gives the next folder made the inode of one
 * just removed (20 of 20 in an Ubuntu container), so a folder removed and made again in its place has the registered
 * one's number. When it was made does say, and a record names it once its folder was looked at since 2026-12-24: the
 * inode and that time are the folder, whatever the disk's number. A disk's number can change when the computer
 * restarts (a Mac's went from 16777233 to 16777232 on 2026-12-19, and 516 Threads' folders were taken for replaced
 * ones). An older record has no such time, so a folder made after the record was last written is a replacement, since
 * the registered one was looked at then; one made before is still it, on either disk number, and is named in full the
 * next time its Thread uses it.
 */
function sameFolder(record: Record, folder: BigIntStats): boolean {
  const identity = record.identity, born = bornAt(folder)
  if (identity?.inode !== String(folder.ino)) return false
  if (identity.born !== undefined) return identity.born === born
  if (born !== undefined) return folder.birthtimeMs <= BigInt(Math.trunc(record.usedAt))
  return identity.device === String(folder.dev)
}
/**
 * Whether `folder` is the registered one surely enough to remove: where its disk keeps no time it was made, a folder
 * made in the registered one's place can't be told from it (`sameFolder`), so it's kept rather than risked.
 */
function removableFolder(record: Record, folder: BigIntStats): boolean {
  return bornAt(folder) !== undefined && sameFolder(record, folder)
}
const INTERRUPTED = "A previous retirement is unconfirmed; its generation is kept for review."
const UNDATED = "This disk doesn't keep when a folder was made, so this folder can't be told from one made in its place; it is kept."
const OwnerReceiptSchema = z.lazy(() => z.object({ pid: z.number().int().positive().max(2_147_483_647) }))
class ScratchRefused extends Error {}
/** A guard the person may waive (Settings › Maintenance, "Needs your OK"): a waiting period, or an ancestor still open. */
class ScratchWaits extends ScratchRefused {}
/**
 * Who lets a waiting period go: nobody, the person (who waives every wait), or the budget, which waives only a Thread's
 * quiet days and only for a Thread quiet since `quietBefore`.
 */
type Waiver = boolean | { quietBefore: number }
/**
 * Nothing goes by itself unless the person turns it on: on 2026-12-23 they chose never to have scratch cleared
 * automatically, since Threads doing important work keep renders and builds there. A profile with no saved settings is
 * off, older ones included; one the person saved keeps what they chose. Three quiet days once they turn it on, since a
 * personal Thread "finishes" with every turn.
 */
const DEFAULT_SCRATCH_SETTINGS: ThreadScratchSettings = { mode: "preview", dataMode: "preview", idleDays: 3, kept: [] }
/** What a root that could go waits for while removing it by itself is off: the person's own choice to remove it. */
const OFF_REASON = "Mako removes nothing here by itself; it goes when you choose to remove it."
interface Deps {
  walks?: TreeWalks
  /** Only registered roots under this namespace are removable; legacy app folders are never adopted. */
  root: string
  kind?: "data"
  /** Host-owned metadata, outside the disposable folder. */
  registry: string
  settings: string
  owner(thread: ThreadId): { quietAt: number; finishedAt?: number } | undefined
  /** Data may outlive its Fin while any ancestor still relies on its packets. Unknown is a hold. */
  ancestorsClosed?(thread: ThreadId): boolean
  /** Every Session of the Thread archived: it goes without waiting out its quiet days. Unknown is false. */
  archived?(thread: ThreadId): boolean
  /** A Fin's finish is its end; a personal Thread finishes with every turn, so only its quiet days count. */
  fin?(thread: ThreadId): boolean
  title?(thread: ThreadId): string | undefined
  using(path: string, thread: ThreadId): Promise<string[]>
  /** A complete open-file snapshot; rejection is unknown, not an empty list. */
  openFiles: OpenFiles
  /** Exclusive bytes where the platform can measure them; null is never represented as zero. */
  privateBytes(path: string): Promise<number | null>
  /**
   * What this store's registered roots may hold together (`scratchBudgetBytes`). Over it, the roots whose Threads were
   * quiet longest go before their quiet days, under every other guard. Absent or null: no budget.
   */
  budget?(): Promise<number | null>
  /** A root's allocated bytes, as `du` counts them, for the budget; null unreadable. */
  allocated?(path: string): Promise<number | null>
  now?(): number
}

/** Every ancestor must be explicitly closed or archived, including a top Apex with no parent edge. */
export function threadDataAncestorsClosed(store: Pick<ThreadStore, "thread" | "edges" | "threadConversations">, archived: ((conversation: string) => boolean | undefined) | undefined, thread: ThreadId): boolean {
  const edges = store.edges(), edge = edges.of(thread)
  if (!edge) return false
  const seen = new Set<ThreadId>([thread])
  let ancestor = edge.parent
  for (;;) {
    if (seen.has(ancestor) || !store.thread(ancestor)) return false
    seen.add(ancestor)
    const parent = edges.of(ancestor)
    // Stopped, never only closed for having finished (`closedFinished`): that close is Mako's own, and says nothing of
    // whether its Thread's data is still wanted.
    if (!edgeStopped(parent)) {
      const sessions = store.threadConversations([ancestor]).get(ancestor)
      if (!sessions?.length || !sessions.every(journals => {
        const current = journals.at(-1)
        return current !== undefined && archived?.(current) === true
      })) return false
    }
    if (!parent) return true
    ancestor = parent.parent
  }
}

/** Every Session of the Thread archived on this host; a Thread with none, or any unknown, is not. */
export function threadArchived(store: Pick<ThreadStore, "thread" | "threadConversations">, archived: ((conversation: string) => boolean | undefined) | undefined, thread: ThreadId): boolean {
  if (!archived || !store.thread(thread)) return false
  const sessions = store.threadConversations([thread]).get(thread)
  return Boolean(sessions?.length) && sessions!.every((journals) => {
    const current = journals.at(-1)
    return current !== undefined && archived(current) === true
  })
}

/** One registered data or scratch root per Thread, never a shared app folder or a name-based sweep. */
export class ThreadScratch {
  readonly #deps: Deps
  readonly #acquisitions = new Map<ThreadId, Promise<string>>()
  #pass: Promise<ThreadScratchReport> | undefined
  #budget: ScratchBudget | undefined
  #timer: NodeJS.Timeout | undefined
  #closed = false
  constructor(deps: Deps) { this.#deps = deps }

  get kind(): "scratch" | "data" { return this.#deps.kind ?? "scratch" }
  get store(): "scratch" | "thread-data" { return this.kind === "data" ? "thread-data" : "scratch" }
  path(thread: ThreadId): string { return join(this.#deps.root, ThreadIdSchema.parse(thread), this.kind) }
  #note(thread: ThreadId): string { return join(this.#deps.registry, `${ThreadIdSchema.parse(thread)}.json`) }
  #now(): number { return (this.#deps.now ?? Date.now)() }

  async settings(): Promise<ThreadScratchSettings> {
    const text = await readFile(this.#deps.settings, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    return text === null ? { ...DEFAULT_SCRATCH_SETTINGS, kept: [] } : ThreadScratchSettingsSchema.parse(JSON.parse(text))
  }

  async configure(value: ThreadScratchSettings): Promise<void> {
    const settings = ThreadScratchSettingsSchema.parse(value)
    await this.#settingsLocked(() => this.#publish(this.#deps.settings, settings))
  }

  async #publish(path: string, value: Record | ThreadScratchSettings): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileAtomically(path, JSON.stringify(value), { mode: 0o600 })
  }

  async #record(thread: ThreadId): Promise<Record | undefined> {
    const path = this.#note(thread)
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error })
    if (!info) return undefined
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new ScratchRefused("Scratch ownership metadata is not a private regular file.")
    const record = RecordSchema.parse(JSON.parse(await readFile(path, "utf8")))
    if (record.thread !== thread) throw new ScratchRefused("Scratch ownership does not match its Thread.")
    return record
  }

  async #folder(thread: ThreadId): Promise<BigIntStats> {
    const root = await realpath(this.#deps.root), path = this.path(thread)
    const expected = join(root, thread, this.kind)
    const info = await lstat(path, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== expected)
      throw new ScratchRefused("The scratch root or its parent is linked or no longer owned here.")
    return info
  }

  async #locked<T>(thread: ThreadId, work: () => Promise<T>): Promise<T> {
    await mkdir(this.#deps.registry, { recursive: true, mode: 0o700 })
    if (await realpath(this.#deps.registry) !== this.#deps.registry) throw new ScratchRefused("Scratch ownership metadata is linked.")
    return this.#guardedLock(join(this.#deps.registry, `${thread}.lock`), work)
  }

  async #settingsLocked<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.#deps.settings), { recursive: true, mode: 0o700 })
    return this.#guardedLock(`${this.#deps.settings}.lock`, work)
  }

  async #guardedLock<T>(lock: string, work: () => Promise<T>): Promise<T> {
    await mkdir(lock, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new ScratchRefused("Scratch ownership or settings are busy, or an earlier owner needs review.")
      throw error
    })
    const identity = await lstat(lock, { bigint: true })
    const result = await work().then(value => ({ kind: "value", value } as const), error => ({ kind: "error", error } as const))
    try {
      const current = await lstat(lock, { bigint: true })
      if (current.dev !== identity.dev || current.ino !== identity.ino) throw new ScratchRefused("Scratch lock ownership changed; it is kept for review.")
      await rmdir(lock)
    } catch (cleanup) {
      if (result.kind === "error") throw new AggregateError([result.error, cleanup], "Scratch operation and lock cleanup failed.", { cause: cleanup })
      throw cleanup
    }
    if (result.kind === "error") throw result.error
    return result.value
  }

  /** A cheap hold for display. This cannot substitute for use checks or a reviewed generation. */
  async storageHold(thread: ThreadId): Promise<string | undefined> {
    try {
      const record = await this.#record(thread)
      if (!record || record.retiring || !removableFolder(record, await this.#folder(thread))) return "Ownership changed or is unknown."
      if (await present(join(this.path(thread), ".keep")) || await present(join(dirname(this.path(thread)), ".keep"))) return "Protected by .keep."
      if (!record.identity?.born) return "Legacy registration. No verified creation time."
    } catch {
      return "The registered folder could not be checked."
    }
  }

  /** Done may examine named fixtures only in a root whose launch record still matches. */
  async doneRoot(thread: ThreadId) {
    if (this.#closed || this.kind !== "scratch") return
    const record = await this.#record(thread)
    if (!record?.identity?.born || record.retiring || await realpath(this.#deps.registry) !== this.#deps.registry) return
    const folder = await this.#folder(thread)
    if (record.identity.device !== String(folder.dev) || !removableFolder(record, folder)) return
    return record
  }

  async withDoneLocks(thread: ThreadId, work: () => Promise<void>): Promise<void> {
    await this.#settingsLocked(() => this.#locked(thread, work))
  }

  /** Called before a provider launch; an existing unregistered folder is never adopted. */
  ensure(thread: ThreadId): Promise<string> {
    ThreadIdSchema.parse(thread)
    const held = this.#acquisitions.get(thread)
    if (held) return held
    const pending = this.#ensure(thread).finally(() => { if (this.#acquisitions.get(thread) === pending) this.#acquisitions.delete(thread) })
    this.#acquisitions.set(thread, pending)
    return pending
  }

  async #ensure(thread: ThreadId): Promise<string> {
    return this.#locked(thread, async () => {
      if (this.#closed) throw new ScratchRefused("Scratch ownership is stopping.")
      let record = await this.#record(thread)
      if (record && (record.retiring || !record.identity))
        throw new ScratchRefused("Scratch acquisition is incomplete or its folder was replaced.")
      const path = this.path(thread)
      const present = await lstat(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error })
      if (!record || !present) {
        if (present)
          throw new ScratchRefused("An unregistered scratch folder already exists; it is kept for review.")
        record = { thread, generation: randomUUID(), usedAt: this.#now() }
        // Durable intent precedes acquiring the disposable folder. An incomplete acquisition remains held.
        await this.#publish(this.#note(thread), record)
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        if (await realpath(dirname(path)) !== join(await realpath(this.#deps.root), thread)) throw new ScratchRefused("Scratch parent is linked.")
        await mkdir(path, { mode: 0o700 })
        record.identity = identityOf(await this.#folder(thread))
      }
      const folder = await this.#folder(thread)
      if (record.retiring || !sameFolder(record, folder))
        throw new ScratchRefused("Scratch acquisition is incomplete or its folder was replaced.")
      record.identity = identityOf(folder)
      record.usedAt = this.#now()
      await this.#publish(this.#note(thread), record)
      return this.path(thread)
    })
  }

  /** A receipt holds its tree until its creator is positively absent, even with no open files. */
  async #receiptHeld(path: string, budget = { left: 500_000 }): Promise<boolean> {
    for await (const entry of await diskFiles.opendir(path)) {
      if (--budget.left < 0) return true
      if (recoveryFolder(entry.name)) return true
      const child = join(path, entry.name)
      if (entry.name.endsWith(".owner.json")) {
        const info = await lstat(child)
        if (!info.isFile() || info.isSymbolicLink() || info.size > 16_384) return true
        const parsed = OwnerReceiptSchema.safeParse(JSON.parse(await readFile(child, "utf8")))
        if (!parsed.success) return true
        try { process.kill(parsed.data.pid, 0); return true }
        catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) return true }
      } else if (entry.isDirectory() && await this.#receiptHeld(child, budget)) return true
    }
    return false
  }

  /** `waiver`: who agreed to remove it (`Waiver`), so a waiting period, or for the person an open ancestor, no longer keeps it. */
  async #inspect(thread: ThreadId, settings: ThreadScratchSettings, openFiles: OpenFiles, waiver: Waiver = false): Promise<ThreadScratchEntry> {
    const entry: ThreadScratchEntry = { kind: this.kind, thread, title: this.#deps.title?.(thread), path: this.path(thread), privateBytes: null, reason: "Ownership is unavailable.", eligible: false, class: "keep" }
    // A waiting period or an open ancestor is noted and the rest still looked at, so "Needs your OK" lists only roots
    // nothing uses.
    let waits: string | undefined
    const wait = (reason: string) => { waits ??= reason }
    try {
      if (this.#closed) throw new ScratchRefused("The host is stopping.")
      const record = await this.#record(thread)
      if (record?.retiring) {
        entry.retainedPath = join(dirname(entry.path), `.${this.kind}-retiring-${record.generation}`)
        throw new ScratchRefused(INTERRUPTED)
      }
      if (!record?.identity) throw new ScratchRefused("No complete ownership record; legacy and incomplete scratch are kept.")
      entry.generation = record.generation; entry.usedAt = record.usedAt
      const folder = await this.#folder(thread)
      if (!sameFolder(record, folder)) throw new ScratchRefused("The owned scratch folder was replaced.")
      if (!removableFolder(record, folder)) throw new ScratchRefused(UNDATED)
      if (settings.kept.includes(thread) || await present(join(entry.path, ".keep")) || await present(join(dirname(entry.path), ".keep")))
        throw new ScratchRefused("Explicitly kept.")
      const owner = this.#deps.owner(thread)
      if (!owner) throw new ScratchRefused("The Thread is active, elsewhere, or its state is unknown.")
      const quietAt = Math.max(owner.quietAt, record.usedAt)
      entry.quietAt = quietAt
      // The budget waives the quiet days only, and only for a Thread quiet long enough; the person waives any wait.
      const waive = waiver === true || (waiver !== false && this.kind !== "data" && quietAt <= waiver.quietBefore)
      const finished = owner.finishedAt !== undefined && owner.finishedAt >= record.usedAt
      const archived = this.#deps.archived?.(thread) === true, fin = this.#deps.fin?.(thread) === true
      const quiet = this.#now() - quietAt >= settings.idleDays * 86_400_000
      if (this.kind === "data" && !archived) {
        if (!fin) throw new ScratchRefused("A personal Thread keeps its data until it is archived.")
        if (!finished) throw new ScratchRefused("Thread data requires a finished owner; idle alone is not enough.")
        if (this.#deps.ancestorsClosed?.(thread) !== true) wait("A Thread above it is open, or whether it closed is unknown.")
      }
      if (this.kind !== "data" && !archived && !(fin && finished) && !quiet)
        wait(`The Thread has not been quiet for ${settings.idleDays} days.`)
      const open = await openFiles(entry.path).catch(() => undefined)
      if (!open) throw new ScratchRefused("Open-file inspection is unavailable.")
      if ((await this.#deps.using(entry.path, thread)).length || open.some(path => path === entry.path || path.startsWith(`${entry.path}${sep}`)))
        throw new ScratchRefused("A provider, terminal or process has this scratch open.")
      if (await this.#receiptHeld(entry.path)) throw new ScratchRefused("A scratch receipt's process is live or its absence is unknown.")
      entry.privateBytes = await this.#deps.privateBytes(entry.path)
      if (JSON.stringify(this.#deps.owner(thread)) !== JSON.stringify(owner) || JSON.stringify(await this.#record(thread)) !== JSON.stringify(record) ||
        !removableFolder(record, await this.#folder(thread))) throw new ScratchRefused("The Thread or scratch changed during inspection.")
      if (this.kind === "data" && !waive && !archived && this.#deps.ancestorsClosed?.(thread) !== true) throw new ScratchRefused("An ancestor reopened during inspection.")
      if ((this.#deps.archived?.(thread) === true) !== archived) throw new ScratchRefused("The Thread or scratch changed during inspection.")
      if (waits && !waive) throw new ScratchWaits(waits)
      entry.eligible = true; entry.class = "now"
      entry.reason = waits ?? (archived ? "The Thread is archived." : fin && finished ? "The Fin finished." : `Quiet for ${settings.idleDays} days.`)
    } catch (error) {
      entry.reason = error instanceof ScratchRefused ? error.message : "A scratch guard could not be read; it is kept for review."
      if (error instanceof ScratchWaits) entry.class = "approve"
    }
    return entry
  }

  async preview(): Promise<ThreadScratchReport> {
    const settings = await this.settings(), entries: ThreadScratchEntry[] = []
    const names = await readdir(this.#deps.registry).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error })
    const open = previewFiles(this.#deps.openFiles)
    for (const name of names) {
      const parsed = ThreadIdSchema.safeParse(name.endsWith(".json") ? name.slice(0, -5) : "")
      if (parsed.success) entries.push(await this.#inspect(parsed.data, settings, open))
    }
    return { settings, entries, at: this.#now(), everyMs: SCRATCH_PASS_MS }
  }

  run(): Promise<ThreadScratchReport> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<ThreadScratchReport> {
    const settings = await this.settings()
    if (!this.#removing(settings) || this.#closed) return { settings, entries: [], at: this.#now(), everyMs: SCRATCH_PASS_MS }
    // The same generation can gain new files after a rename. Leave interrupted removals for review.
    const report = await this.preview()
    for (const planned of report.entries) {
      if (!planned.eligible) continue
      try {
        await this.#retire(planned, false, (settings) => (this.kind === "data" ? settings.dataMode : settings.mode) === "remove")
        planned.removed = true
      } catch (error) { planned.eligible = false; planned.class = "keep"; planned.reason = error instanceof ScratchRefused ? error.message : "Scratch cleanup is unknown; kept for review." }
    }
    if (this.kind === "scratch") {
      const budget = await this.#overBudget(report.entries)
      if (budget) {
        report.budget = budget
        this.#budget = { at: new Date(this.#now()).toISOString(), ...budget }
      }
    }
    return report
  }

  /**
   * Over the budget, the roots only their quiet days keep go, the longest quiet first, until the rest are a sixteenth
   * under it. Each is looked at again as it goes, with every guard but the quiet days.
   */
  async #overBudget(entries: ThreadScratchEntry[]): Promise<ThreadScratchReport["budget"]> {
    const bytes = await this.#deps.budget?.().catch(() => null)
    const allocated = this.#deps.allocated
    if (!bytes || !allocated) return undefined
    const sizes = new Map<ThreadScratchEntry, number>()
    let used = 0
    for (const entry of entries) {
      if (entry.removed || this.#closed) continue
      const size = await allocated(entry.path).catch(() => null)
      if (size === null) continue
      sizes.set(entry, size)
      used += size
    }
    const budget = { bytes, usedBytes: used, freedBytes: 0 }
    if (used <= bytes) return budget
    const goal = bytes - bytes / 16, quietBefore = this.#now() - SCRATCH_BUDGET_QUIET_MS
    const candidates = entries
      .filter((entry) => entry.class === "approve" && !entry.removed && entry.quietAt !== undefined && entry.quietAt <= quietBefore && sizes.has(entry))
      .sort((a, b) => a.quietAt! - b.quietAt!)
    for (const entry of candidates) {
      if (used <= goal || this.#closed) break
      try {
        await this.#retire(entry, { quietBefore }, (settings) => settings.mode === "remove")
        const size = sizes.get(entry)!
        Object.assign(entry, { removed: true, overBudget: true, eligible: true, class: "now", reason: "Scratch was over its budget, and this Thread had been quiet longest." })
        used -= size
        budget.freedBytes += size
      } catch (error) { entry.reason = error instanceof ScratchRefused ? error.message : "Scratch cleanup is unknown; kept for review." }
    }
    return budget
  }

  #reviewId(path: string, generation: string, usedAt: number, fingerprint: string): string {
    return [this.kind === "data" ? "thread-data" : "scratch", path, generation, usedAt, fingerprint].join(":")
  }

  /** Settings › Maintenance's rows: each registered root with how expendable it is. Sizes are the caller's to measure. */
  async items(): Promise<ReclaimItem[]> {
    const store = this.kind === "data" ? "thread-data" : "scratch"
    const report = await this.preview(), on = this.#removing(report.settings)
    // Off, nothing is `now`: the low-disk pass takes only those, so a root goes only when the person asks.
    const items: ReclaimItem[] = []
    for (const entry of report.entries) {
      const off = !on && entry.class === "now"
      const item: ReclaimItem = {
        id: `${store}:${entry.path}`, store, path: entry.path, label: entry.title ?? `Thread ${entry.thread}`, thread: entry.thread,
        bytes: entry.privateBytes, ...(entry.usedAt !== undefined && { usedAt: entry.usedAt }), class: off ? "approve" : entry.class ?? "keep", reason: off ? OFF_REASON : entry.reason,
      }
      if (item.class !== "keep" && entry.generation && entry.usedAt !== undefined) {
        try {
          const fingerprint = this.#deps.walks ? await this.#deps.walks.scratchFingerprint(entry.path) : (await scratchTree(entry.path, true)).fingerprint
          item.id = this.#reviewId(entry.path, entry.generation, entry.usedAt, fingerprint)
        } catch {
          item.class = "keep"
          item.reason = "The files could not all be verified for removal."
        }
      }
      items.push(item)
    }
    return items
  }

  #removing(settings: ThreadScratchSettings): boolean {
    return (this.kind === "data" ? settings.dataMode : settings.mode) === "remove"
  }

  /**
   * Removes what the person or the low-disk pass asked for, each looked at again first: `now` only what is still
   * eligible, `approve` also what only a waiting period or an open ancestor kept. Nothing in use, kept or held goes.
   */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    for (const item of items) {
      if (item.class === "keep") { outcome.set(item.id, item.reason); continue }
      const thread = ThreadIdSchema.safeParse(item.thread)
      if (!thread.success || item.path !== this.path(thread.data)) { outcome.set(item.id, "Not a registered root of this store."); continue }
      try {
        // `now` is what Mako may do by itself (the low-disk pass); off, only the person's own OK removes a root.
        await this.#retire({ thread: thread.data, path: item.path, review: item.id }, consent === "approve", (settings) => consent === "approve" || this.#removing(settings))
        outcome.set(item.id, true)
      } catch (error) { outcome.set(item.id, error instanceof ScratchRefused ? error.message : "Scratch cleanup is unknown; kept for review.") }
    }
    return outcome
  }

  async #retire(planned: { thread: ThreadId; path: string; generation?: string; review?: string }, waive: Waiver, enabled: (settings: ThreadScratchSettings) => boolean): Promise<void> {
    await this.#settingsLocked(() => this.#locked(planned.thread, async () => {
      const record = await this.#record(planned.thread)
      if (record?.retiring) throw new ScratchRefused(INTERRUPTED)
      if (!record?.identity || !removableFolder(record, await this.#folder(planned.thread))) throw new ScratchRefused("Scratch ownership disappeared.")
      const { tree, fingerprint } = await scratchTree(planned.path, planned.review !== undefined)
      if (planned.review !== undefined && planned.review !== this.#reviewId(planned.path, record.generation, record.usedAt, fingerprint))
        throw new ScratchRefused("Scratch changed since review. Review the files again.")
      const owner = this.#deps.owner(planned.thread)
      const archived = this.#deps.archived?.(planned.thread)
      const settings = await this.settings()
      const current = await this.#inspect(planned.thread, settings, this.#deps.openFiles, waive)
      if (!enabled(settings)) throw new ScratchRefused(OFF_REASON)
      if (!current.eligible || (planned.generation !== undefined && current.generation !== planned.generation)) throw new ScratchRefused(current.eligible ? "Scratch retirement changed or was cancelled." : current.reason)
      await visitRetirement(planned.path, tree, false)
      if (current.generation !== record.generation || JSON.stringify(await this.#record(planned.thread)) !== JSON.stringify(record) ||
        this.#deps.archived?.(planned.thread) !== archived || !owner || JSON.stringify(this.#deps.owner(planned.thread)) !== JSON.stringify(owner))
        throw new ScratchRefused("Scratch changed during inspection.")
      const parent = dirname(planned.path), retired = join(parent, `.${this.kind}-retiring-${record.generation}`)
      if (this.#closed) throw new ScratchRefused("The host is stopping; scratch retirement was cancelled.")
      await this.#publish(this.#note(planned.thread), { ...record, retiring: true })
      if (this.#closed) throw new ScratchRefused("The host stopped after retirement intent; the generation is kept for review.")
      if (this.kind === "data" && waive !== true && this.#deps.archived?.(planned.thread) !== true && this.#deps.ancestorsClosed?.(planned.thread) !== true) throw new ScratchRefused("An ancestor reopened after retirement intent; the generation is kept for review.")
      if (await present(retired))
        throw new ScratchRefused("A previous retirement is kept for review.")
      if (await present(join(planned.path, ".keep")) || await present(join(parent, ".keep")))
        throw new ScratchRefused("Explicitly kept.")
      await diskFiles.rename(planned.path, retired)
      const info = await lstat(retired, { bigint: true })
      if (!removableFolder(record, info) || !info.isDirectory() || info.isSymbolicLink())
        throw new ScratchRefused("Scratch retirement identity is unknown; it is kept for review.")
      await visitRetirement(retired, tree, false)
      const paths = [planned.path, retired]
      const opened = await this.#deps.openFiles(retired)
      if (opened.some(file => paths.some(path => file === path || file.startsWith(path + sep))) ||
        (await this.#deps.using(retired, planned.thread)).length || (await this.#deps.using(planned.path, planned.thread)).length ||
        await present(planned.path) ||
        await this.#receiptHeld(retired) || this.#deps.archived?.(planned.thread) !== archived ||
        (this.kind === "data" && !archived && waive !== true && this.#deps.ancestorsClosed?.(planned.thread) !== true) ||
        this.#closed || JSON.stringify(this.#deps.owner(planned.thread)) !== JSON.stringify(owner))
        throw new ScratchRefused("Scratch use changed during retirement. Its files are kept for review.")
      // A writer may still have the moved directory open, or recreate the original.
      const guard = async () => {
        if (this.#closed || await present(planned.path) || await present(join(parent, ".keep")) || await present(join(retired, ".keep")))
          throw new ScratchRefused("Scratch use changed during retirement. Its files are kept for review.")
      }
      await visitRetirement(retired, tree, true, { guard })
      await rm(this.#note(planned.thread))
    }))
  }

  /** Scratch against its budget as the last pass measured it, for Settings › Storage. */
  budgetReport(): ScratchBudget | undefined { return this.#budget }

  changed(): void {
    if (this.#closed || this.#timer) return
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.run().catch(() => undefined) }, 60_000)
    this.#timer.unref()
  }
  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#timer = undefined }
}
