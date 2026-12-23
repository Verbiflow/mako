import type { ThreadId } from "./thread-identity.js"

/**
 * Nothing is removed by itself until the person turns it on (`mode`, `dataMode`: "remove"). Then scratch goes once its
 * Thread is archived, is a Fin that finished, or stayed quiet `idleDays`, and sooner over its budget; Thread data once
 * its Fin finished under closed Threads. Off, a root goes only when the person chooses to remove it.
 */
export interface ThreadScratchSettings {
  mode: "preview" | "remove"
  /** Separate consent: an existing scratch-removal setting never opts Thread data into removal. */
  dataMode?: "preview" | "remove"
  idleDays: number
  kept: ThreadId[]
}

export interface ThreadScratchEntry {
  kind: "scratch" | "data"
  thread: ThreadId
  title?: string
  path: string
  generation?: string
  retainedPath?: string
  privateBytes: number | null
  usedAt?: number
  /** Since when its Thread and the root itself have been quiet, when its owner is known. */
  quietAt?: number
  reason: string
  eligible: boolean
  /** `now` when eligible; `approve` when only a waiting period or an open ancestor keeps it; `keep` otherwise. */
  class?: "now" | "approve" | "keep"
  removed?: boolean
  /** Removed before its quiet days because scratch was over its budget (`scratchBudgetBytes`). */
  overBudget?: boolean
}

export interface ThreadScratchReport {
  settings: ThreadScratchSettings
  at: number
  everyMs: number
  entries: ThreadScratchEntry[]
  /** Scratch's budget and what the registered roots held at the pass, where it was measured. */
  budget?: { bytes: number; usedBytes: number; freedBytes: number }
}
