/**
 * The disk's low line: 5% of it, at least 15 GB and at most 30 GB. Under it Mako frees what is expendable, oldest
 * first, and says what it freed; still under it, Mako warns. On 2026-11-19 a 926 GB Mac reached 15 GB free with 140 GB
 * of finished Threads' scratch, worktrees and rewind checkpoints nothing read.
 */
export const STORAGE_LOW_BYTES = 15 * 1024 ** 3
const STORAGE_LOW_MAX_BYTES = 30 * 1024 ** 3
const STORAGE_LOW_SHARE = 0.05

export function storageLowBytes(totalBytes: number): number {
  return Math.min(STORAGE_LOW_MAX_BYTES, Math.max(STORAGE_LOW_BYTES, Math.round(totalBytes * STORAGE_LOW_SHARE)))
}

/**
 * What every Thread's registered scratch may hold together: 5% of the disk, at least 10 GiB and at most 64 GiB. Over
 * it, the roots quiet longest go before their quiet days are up (`SCRATCH_BUDGET_QUIET_MS`). On 2026-12-22 a PC held
 * 600 GB in 415 Threads' scratch, all written within four days, so the quiet days alone had freed none of it.
 */
const SCRATCH_BUDGET_MIN_BYTES = 10 * 1024 ** 3
const SCRATCH_BUDGET_MAX_BYTES = 64 * 1024 ** 3
const SCRATCH_BUDGET_SHARE = 0.05
/** Over the budget, a root goes only once its Thread has been quiet this long: a turn tomorrow morning still finds it. */
export const SCRATCH_BUDGET_QUIET_MS = 12 * 60 * 60_000

export function scratchBudgetBytes(totalBytes: number): number {
  return Math.min(SCRATCH_BUDGET_MAX_BYTES, Math.max(SCRATCH_BUDGET_MIN_BYTES, Math.round(totalBytes * SCRATCH_BUDGET_SHARE)))
}

/**
 * How expendable a folder is. `now`: its Thread is archived or finished and quiet, nothing reads it and it holds no
 * uncommitted work, so Mako removes it on its own (on its schedule, or when the disk runs low). `approve`: nothing
 * reads it, but it goes only when the person says so (a finished Thread not yet archived, a folder's shared app
 * data). `keep`: in use, holding work, or of an owner Mako can't read.
 */
export type ReclaimClass = "now" | "approve" | "keep"
export type ReclaimStore = "scratch" | "thread-data" | "app-data" | "worktrees" | "snapshots" | "cold" | "build-output"

export interface ReclaimItem {
  /** `<store>:<path>`, stable between a preview and the removal it authorises. */
  id: string
  store: ReclaimStore
  path: string
  /** The Thread's title, or what the folder is. */
  label: string
  thread?: string
  /** The project a worktree or a folder's app data belongs to, by its folder's name. */
  project?: string
  /** What it is made of, where that isn't the whole folder: a Thread's app data without its registered scratch. */
  parts?: string[]
  /** A checkpoint set whose ID covers every part and whose budget is checked again on removal. */
  reviewedSet?: boolean
  /** A display group only. It grants no authority over relatives. */
  family?: { thread: string; title: string }
  /** Only complete folder walks have a basis and time. Other stores supply their own estimates. */
  measurement?: { kind: "allocated" | "logical"; at: number; cached: boolean }
  /** A clone sharing blocks with another file counts in full. Null if the measurement is missing or incomplete. */
  bytes: number | null
  /** When it, or its Thread, was last used. */
  usedAt?: number
  class: ReclaimClass
  reason: string
}

/** A grouped removal can finish some Sessions or checkpoints before the rest must stay. */
export class PartialReclaim {
  readonly removedBytes: number
  readonly keptReason: string
  readonly parts?: { removed: string[]; kept: string[]; keptBytes: number | null }

  constructor(removedBytes: number, keptReason: string, parts?: PartialReclaim["parts"]) {
    this.removedBytes = removedBytes
    this.keptReason = keptReason
    if (parts) this.parts = parts
  }
}

export type ReclaimResult = true | string | PartialReclaim

export interface ReclaimPlan {
  at: string
  items: ReclaimItem[]
}

export interface ReclaimOutcome {
  at: string
  /** `done`: Threads marked Done gave back their build output (`contracts/done-builds.ts`). */
  trigger: "person" | "low disk" | "done"
  /** What the person agreed to, or `now` for Mako's own pass. */
  consent: "now" | "approve"
  /** Absent on older hosts. Only a disk reading shows a change in free space. */
  measuredFreeSpace?: boolean
  /** Observed increase in free space. Zero when unknown. Check measuredFreeSpace before showing a change. */
  freedBytes: number
  /** Choices no longer present or eligible in the active preview. */
  unmatched?: number
  removed: ReclaimItem[]
  /** Items asked for that a fresh look kept, each with why. */
  kept: ReclaimItem[]
}

/** The person's switch for the low-disk pass, kept in `<user root>/storage-budget.json`. */
export interface StorageBudgetSettings {
  autoFree: boolean
}

/** What Mako keeps on this Mac, part by part, and what its collectors last freed (`mako:storage`). */
export interface StorageReport {
  tidy?: TidyStorage
  /** When the parts were measured; null until the first measurement ends. */
  at: string | null
  /** The disk Mako's folders are on. */
  disk: { freeBytes: number; totalBytes: number } | null
  lowBytes: number
  parts: StoragePart[]
  /** Each collector's last pass, newest first. */
  collections: StorageCollection[]
  /** A measurement or a collection running now. */
  measuring: boolean
  collecting: boolean
  /** What each store could give back, from the last preview; null until one ran. */
  plan: ReclaimPlan | null
  planning: boolean
  /** A removal the person asked for, or the low-disk pass, running now. */
  reclaiming: boolean
  /** The latest removals, newest first. */
  reclaims: ReclaimOutcome[]
  budget: StorageBudgetSettings
  /** Every Thread's scratch against its budget (`scratchBudgetBytes`), as its last hourly pass measured it. */
  scratch?: ScratchBudget
}

export interface ScratchBudget {
  at: string
  bytes: number
  usedBytes: number
  /** What that pass freed for being over it. */
  freedBytes: number
}

export interface StoragePart {
  /** The folder's name under its root. */
  id: string
  label: string
  /** What it holds, and what keeps it from growing without end. */
  detail: string
  path: string
  /** Its files' sizes; a clone that shares blocks with another file counts in full. */
  bytes: number
  /** Whether a collector of Mako's own frees what this part no longer needs. */
  collected: boolean
}

export interface StorageCollection {
  /** The part it frees (`StoragePart.id`). */
  part: string
  at: string
  trigger: "scheduled" | "person" | "low disk"
  freedBytes: number
  /** Stores it went through, and those it left for later: running, open in a session, or written recently. */
  collected: number
  skipped: number
  ms: number
  error?: string
}

/** Local estimates only. No row or family grants permission to remove a file. */
export interface TidyCache {
  name: string
  bytes: number
  incremental: number
  consumers: number
  lengths: boolean
  partial: boolean
  measuredAt: number
}

export interface TidyStorage {
  /** This device's current sample of Threads with worktrees. Age and known holds never imply permission. */
  worktreeCheck?: {
    sampled: number
    unknown: number
    recent: number
    quiet: number
    held: number
    requested: number
    statusOnly: number
  }
  /** Closed Fins with measured or partially retired checkouts, including those outside the detail page. Never a removal grant. */
  checkouts?: {
    thread: string
    title?: string
    parent?: string
    parentTitle?: string
    project?: string
    bytes?: number
    partial?: boolean
    reserved?: boolean
  }[]
  /** Informational only, even if a family has many closed Fins. */
  attention?: { inbox: boolean }
  checked?: number
  total?: number
  /** A reason to offer review. A fresh, generation-bound preview is still required. */
  choice?: { thread: string; allocatedBytes: number; inbox: boolean }
  at: number
  threads: {
    thread: string
    title?: string
    family: string
    familyTitle?: string
    familyDone: boolean
    familyMembers?: number
    closedFins?: number
    familyBytes?: number
    closed?: boolean
    done: boolean
    hold?: string
    parts: { scratch: number; data: number; worktree: number }
    bytes: number
    partial?: boolean
    lengths?: boolean
    measuredAt: number
  }[]
  caches: TidyCache[]
  remaining: number
  pending: number
}
