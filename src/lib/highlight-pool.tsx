import { useSyncExternalStore, type ReactNode } from "react"
import { WorkerPoolContext } from "@pierre/diffs/react"
import { WorkerPoolManager } from "@pierre/diffs/worker"
import HighlightWorker from "@pierre/diffs/worker/worker.js?worker"
import { DIFF_THEME } from "@/lib/diff-theme"
import { clearReviewHighlightKeys } from "@/lib/review-highlight-keys"
import { idlePool, TIMERS } from "@/lib/idle-pool"

/**
 * Highlighting off the window's thread: every view that draws code (the file viewer, the Changes panel's diffs, the
 * review's) tokenizes in one small pool of workers, so a twenty-thousand-line file scrolls while its colours arrive
 * and opening a Thread never waits on its diff's highlighting. The renderer draws the plain text first and the tokens
 * as each worker answers. The pool outlives its last view by `IDLE_MS`: closing a file and opening the next, or
 * moving between Threads, keeps the workers and what they've highlighted rather than starting them again.
 */
const IDLE_MS = 30_000
const POOL_SIZE = Math.max(1, Math.min(3, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2)))

/**
 * The pool, made on its first read: a view's first render already highlights in it. A render can be read and never
 * committed (it suspends, or its root goes), so the pool starts its idle wait as it's made, and a view that commits
 * stops it; the last view to let go starts it again (`idlePool`).
 */
const shared = idlePool(
  () => new WorkerPoolManager({ workerFactory: () => new HighlightWorker(), poolSize: POOL_SIZE }, { theme: DIFF_THEME }),
  (workers) => {
    clearReviewHighlightKeys()
    workers.terminate()
  },
  IDLE_MS,
  TIMERS
)

export function HighlightPool({ children }: { children: ReactNode }) {
  const pool = useSyncExternalStore(shared.hold, shared.current, () => undefined)
  return <WorkerPoolContext value={pool}>{children}</WorkerPoolContext>
}
