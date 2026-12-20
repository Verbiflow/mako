import { setFlagsFromString } from "node:v8"
import type { ResourceLimits } from "node:worker_threads"
import { WORKER_YOUNG_MB } from "./worker-stop.js"

/**
 * A worker's limits, its young generation `WORKER_YOUNG_MB` unless it names one: the host's workers mostly answer a
 * message, and at the host's 32 MB fourteen of them held 505 MB of heap with 225 MB in use (`docs/architecture.md`).
 * `StoppableWorker` applies the same default; a plain `Worker` takes this.
 */
export function workerLimits(limits: ResourceLimits = {}): ResourceLimits {
  return { maxYoungGenerationSizeMb: WORKER_YOUNG_MB, ...limits }
}

/**
 * V8 reads `HOST_YOUNG_GENERATION` as each isolate is made and takes it over a worker's own limit. Cleared once the
 * host's heap is made, it leaves that heap as it is and each later worker its own size; one naming none gets V8's,
 * up to 128 MB, so every worker the host starts takes `workerLimits`.
 */
export function releaseWorkerYoungGenerations(): void {
  setFlagsFromString("--max-semi-space-size=0")
}
