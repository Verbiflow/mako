import type { ThreadId } from "./thread-identity.js"

const GIB = 1024 ** 3

/**
 * The first size at which a Thread's own files earn a word: 20 GB, as the person asked on 2026-12-25 after a PC was down
 * to 21 GB free with most of it in Threads' scratch. Each later word comes at double the last (40, 80, 160 GB…): a
 * Thread hears once each time it doubles, so a Thread growing without end hears a handful of lines, never one per file
 * or per write.
 */
export const FOOTPRINT_FIRST_STEP_BYTES = 20 * GIB

/** Below this share of the step it heard of, a Thread that cleaned up can hear of it again when it grows back. */
export const FOOTPRINT_REARM_SHARE = 0.75

/** The step `bytes` has reached: 0 under the first, else the largest 20 GB × 2ⁿ at or under it. */
export function footprintStep(bytes: number): number {
  if (!(bytes >= FOOTPRINT_FIRST_STEP_BYTES)) return 0
  let step = FOOTPRINT_FIRST_STEP_BYTES
  while (step * 2 <= bytes) step *= 2
  return step
}

/** The step after `step`: the first for none yet. */
export function nextFootprintStep(step: number): number {
  return step ? step * 2 : FOOTPRINT_FIRST_STEP_BYTES
}

/** A Thread's own files on this device, by where they are: what it wrote, never its Fins'. */
export interface FootprintParts {
  /** Its registered scratch root. */
  scratch: number
  /** Its own data folder. */
  data: number
  /** The worktree Mako made for it, without Git's metadata: its build output, installs and untracked files. */
  worktree: number
}

/** One Thread's own footprint as its last measurement found it. */
export interface ThreadFootprint {
  thread: ThreadId
  title?: string
  bytes: number
  parts: FootprintParts
  /** Its biggest folders, biggest first, each with its absolute path. */
  largest: { path: string; bytes: number }[]
  measuredAt: number
  /** The step it last reached (`footprintStep`); 0 for none. */
  step: number
}

/** A Thread that has just reached a step it wasn't told of. */
export interface FootprintCrossing {
  footprint: ThreadFootprint
}

/** Each part of a footprint, in the order they're measured and named. */
export const FOOTPRINT_PARTS = ["scratch", "data", "worktree"] as const satisfies readonly (keyof FootprintParts)[]
