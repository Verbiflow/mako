/** Threshold for showing historical savings from earlier hosts in the rail. */
export const BUILD_CACHE_MIN_BYTES = 50 * 1024 ** 2

/** Hold reasons sent by older hosts. No reason authorizes removal. */
export type DoneBuildHold =
  | "working"
  | "in use"
  | "starter working"
  | "just done"
  | "refused"

export interface DoneBuildHeld {
  thread: string
  title?: string
  bytes: number
  folders: number
  hold: DoneBuildHold
  /** What the person reads, in a sentence. */
  reason: string
}

/** What Done Threads' build output came to (`mako:done-builds`, and told to windows as `done-builds`). */
export interface DoneBuildsReport {
  /** When the last pass ended; null before the first. */
  at: number | null
  /** The build output each Thread's removals freed in all, kept across restarts, so the rail can say what Done freed. */
  freed: { thread: string; bytes: number; at: number }[]
  /** What Done Threads still hold, and why, as the last pass found it. */
  held: DoneBuildHeld[]
  /** A pass running now, or one waiting to. */
  freeing: boolean
}

/** One pass (`mako:done-builds-free`): the report after it, and what that pass itself freed. */
export interface DoneBuildsPass {
  report: DoneBuildsReport
  freedBytes: number
}
