import type { ThreadId } from "./thread-identity.js"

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
}

/** Each part of a footprint, in the order they're measured and named. */
export const FOOTPRINT_PARTS = ["scratch", "data", "worktree"] as const satisfies readonly (keyof FootprintParts)[]
