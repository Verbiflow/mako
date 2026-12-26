/**
 * A Done Thread's build output, and a finished Fin's, which never carries a Done mark: the cache folders a build tool tagged as its own (`CACHEDIR.TAG`, as Cargo's `target`
 * does) in the Thread's own worktree and scratch, and its checkouts' Git-ignored `node_modules`. The next build or
 * install makes them again from what's tracked, so once a Thread is Done and nothing runs in it they go, even from a
 * checkout kept for its uncommitted changes. Sources, uncommitted files and the rest of scratch stay. `docs/storage.md`, "Build output of Done Threads", says why.
 */

/** A Thread stays Done this long before its build output goes: a merge lands while its agent's turn ends, and a mistaken Done is undone in seconds. */
export const DONE_FREES_AFTER_MS = 10 * 60_000

/** A cache folder smaller than this isn't worth a rebuild: it stays. */
export const BUILD_CACHE_MIN_BYTES = 50 * 1024 ** 2

/** The first bytes of a cache directory tag (https://bford.info/cachedir/), as Cargo, uv and others write it. */
export const CACHE_TAG_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55"

/** A cache directory tag is a short file; a bigger one is something else of the same name. */
export const CACHE_TAG_MAX_BYTES = 4096

/** Why a Done Thread still holds its build output. */
export type DoneBuildHold =
  /** Its turn runs, one is queued, or whether it's idle is unknown: nothing goes. */
  | "working"
  /** A provider, an app, a server or a terminal has its checkout open: nothing goes. */
  | "in use"
  /** A Fin that finished with no Done mark while its starting Thread works: it may still build here before the work lands. The person's Remove lets it go. */
  | "starter working"
  /** Done, or a Fin finished, under `DONE_FREES_AFTER_MS` ago. The person's Remove lets it go. */
  | "just done"
  /** A removal was refused (a file open on Windows, a lock); the next pass tries again. */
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

/** What the person's Remove may take: every hold but a Thread at work or a checkout in use. */
export function personMayFree(hold: DoneBuildHold): boolean {
  return hold === "starter working" || hold === "just done" || hold === "refused"
}
