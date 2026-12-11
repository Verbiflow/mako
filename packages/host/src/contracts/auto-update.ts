/**
 * What a ready automatic update waits on: a turn running or one that ended within the quiet period, before its safe
 * point (`turns`), the person at the Mac (`person`), the next release's harness builds still downloading
 * (`harness-builds`), the Mac too busy to measure its performance (`performance`), an install, quit or restart the
 * person asked for (`pending`), or, past its safe point, work a restart wouldn't continue by itself (`held`: a headless
 * run, a workspace operation, a permission waiting, a Thread whose person turned continuing off).
 */
export type AutoUpdateWait = "turns" | "person" | "harness-builds" | "performance" | "pending" | "held"

/**
 * A locally signed install keeping itself current: it looks at the upstream now and then, builds a newer commit in
 * its own clean copy, and installs it once no turn has run for a while and nobody is at the Mac, or, when agents keep
 * working, at a safe point: their turns pause as a restart pauses them and go on once Mako reopens
 * (`application/local-auto-updates.ts`).
 */
export interface AutoUpdateState {
  /** The person's choice in Settings › Maintenance; on unless they turned it off. */
  on: boolean
  /** What it's doing now. */
  step:
    | { kind: "off" }
    /** Nothing newer upstream, or it waits for its next look. */
    | { kind: "watching" }
    | { kind: "building"; revision: string }
    /**
     * A build of its own is ready, and it waits for quiet: `for` says what it waits on now. From `safeAt`, agents still
     * working don't hold it: it installs at a safe point, handing their turns to the next start.
     */
    | { kind: "waiting"; revision: string; for: AutoUpdateWait; since: string; safeAt: string }
    /** Installing; `handingOff` turns pause for it and go on once Mako reopens. */
    | { kind: "installing"; revision: string; handingOff?: number }
    /** It can't run here: `why` in a sentence. */
    | { kind: "unavailable"; why: string }
  /** When it last fetched the upstream, and when it looks next. */
  lookedAt: string | null
  nextAt: string | null
  /** The last build or install of its own that failed, and how many in a row; it tries again at `nextAt`. */
  failed: { revision: string; at: string; count: number; message: string } | null
  /**
   * The install of its own the running build came from, for the window to say once: when, and how many turns it
   * paused and handed to this start. Absent once that's a day old, or when this build wasn't its own install.
   */
  installed?: { revision: string; at: string; handedOff: number }
}
