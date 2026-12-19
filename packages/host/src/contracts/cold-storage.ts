/**
 * How much of what this Mac keeps is safe in the account, and what holds the rest here (`mako:cold-storage-status`):
 * journals backed up, Sessions sent and why some aren't, quiet Sessions' records and why they stay, and cold worktrees.
 * Each part is null where this host keeps none (a cloud machine, the fixture desk) or before its first pass.
 */
export interface ColdStorageStatus {
  journals: {
    /** Journals here that the signed-in person owns. */
    journals: number
    /** Backed up and verified as they are now; `behind` were written since; `never` have no backup yet. */
    current: number
    behind: number
    never: number
    failing: number
    sentBytes: number
    lastPassAt?: number
    /** Why none goes: not signed in, no cloud, or not enrolled. */
    off?: string
  } | null
  sessions: {
    /** Of the whole history this device sends, how many Sessions the account holds whole. */
    sessions?: number
    whole?: number
    /** Sessions held back from the account, counted by why (their Thread has no owner recorded here, mostly). */
    withheld: { why: string; sessions: number }[]
  } | null
  coldRecords: {
    /** Quiet Sessions the last round asked about: ready to go, already cold, and why the rest stay. */
    sessions: number
    ready: number
    cold: number
    reasons: Record<string, number>
    remaining: number
    lastRound?: number
  } | null
  worktrees: {
    at: number
    candidates: number
    deferred: number
    attempted: number
    retired: number
    reasons: Record<string, number>
  } | null
}
