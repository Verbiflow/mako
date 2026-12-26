import type { ReportStatus } from "../contracts/agents.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { RestingThread } from "./done-build-output.js"

/** What tells a Thread at rest, as Mako's Thread store and conversations read it. */
export interface RestReadings {
  /** Every Thread marked Done, and when. */
  doneMarks(): readonly { thread: ThreadId; at: number }[]
  /** When `thread` was marked Done, read afresh; undefined without a Done mark. */
  doneAt(thread: ThreadId): number | undefined
  /** The Threads with a worktree or scratch here: the only ones an archive or a finish can bring to rest. */
  holders(): Promise<readonly ThreadId[]>
  archived(thread: ThreadId): boolean
  /** When the Thread went quiet; undefined while a turn runs or one is queued, or when that's unknown. */
  quietAt(thread: ThreadId): number | undefined
  /** The Fin's delegation, when `thread` is a Fin: placed when it runs on another device and this row is only its record. */
  fin(thread: ThreadId): { placed: boolean } | undefined
  /** The status of the Fin's last report. */
  lastReport(thread: ThreadId): ReportStatus | undefined
  /** When the Fin finished and went quiet, as its row reads (`finishedThreadAt`); undefined while it isn't ended or quiet. */
  finishedAt(thread: ThreadId): number | undefined
}

/** Who rests and whether one still does, as `DoneBuildOutput` reads them. */
export interface RestingRule {
  resting(): Promise<RestingThread[]>
  stillResting(thread: ThreadId, since: number): boolean
}

/**
 * Which Threads give back their build output (`DoneBuildOutput`), and since when: one marked Done, since its mark; one
 * archived, since it went quiet; and a Fin that finished, since it finished and went quiet. A finished Fin is one whose
 * last report is done and whose row reads as ended, with no turn running or queued; it never carries a Done mark, and
 * without this its build caches stayed for good. A Fin that runs on another device holds nothing here.
 */
export function restingThreads(read: RestReadings): RestingRule {
  const finishedSince = (thread: ThreadId): number | undefined => {
    const fin = read.fin(thread)
    if (!fin || fin.placed || read.lastReport(thread) !== "done") return undefined
    return read.finishedAt(thread)
  }
  return {
    resting: async () => {
      const resting = new Map<ThreadId, RestingThread>()
      for (const { thread, at } of read.doneMarks()) resting.set(thread, { thread, since: at })
      for (const thread of new Set(await read.holders())) {
        if (resting.has(thread)) continue
        // Archive goes further than Done: an archived Thread, with a worktree or only scratch, rests since it went quiet.
        const quiet = read.archived(thread) ? read.quietAt(thread) : undefined
        if (quiet !== undefined) {
          resting.set(thread, { thread, since: quiet })
          continue
        }
        const finished = finishedSince(thread)
        if (finished !== undefined) resting.set(thread, { thread, since: finished, finished: true })
      }
      return [...resting.values()]
    },
    // Reopened, a Thread no longer rests: any turn ends Done, and a Fin sent back to work no longer reads as finished,
    // or finishes again later than `since`.
    stillResting: (thread, since) => read.doneAt(thread) === since || read.archived(thread) || finishedSince(thread) === since,
  }
}
