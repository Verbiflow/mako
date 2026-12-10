/**
 * What a ready automatic update waits on: a turn running or one that ended within the quiet period (`turns`), the
 * person at the Mac (`person`), the next release's harness builds still downloading (`harness-builds`), the Mac too
 * busy to measure its performance (`performance`), or an install, quit or restart the person asked for (`pending`).
 */
export type AutoUpdateWait = "turns" | "person" | "harness-builds" | "performance" | "pending"

/**
 * A locally signed install keeping itself current: it looks at the upstream now and then, builds a newer commit in
 * its own clean copy, and installs it once no turn has run for a while and nobody is at the Mac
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
    /** A build of its own is ready, and it waits for quiet: `for` says what it waits on now. */
    | { kind: "waiting"; revision: string; for: AutoUpdateWait; since: string }
    | { kind: "installing"; revision: string }
    /** It can't run here: `why` in a sentence. */
    | { kind: "unavailable"; why: string }
  /** When it last fetched the upstream, and when it looks next. */
  lookedAt: string | null
  nextAt: string | null
  /** The last build or install of its own that failed, and how many in a row; it tries again at `nextAt`. */
  failed: { revision: string; at: string; count: number; message: string } | null
}
