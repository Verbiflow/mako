import { getHeapStatistics } from "node:v8"
import { isMainThread, workerData, type Worker } from "node:worker_threads"
import { z } from "zod"

type Role = "native-questions" | "usage" | "journal-collection" | "storage-walk"
const phases = ["starting", "collect", "walk", "join", "decode", "parse"] as const
type Phase = typeof phases[number]
const MIB = 1024 * 1024
const STRIDE = 32

/** Only the parent knows the role. Keep the two words after a worker dies, until the census handles its exit. */
export const readerEvidence = new WeakMap<Worker, ReaderEvidence>()

export class ReaderEvidence {
  readonly role: Role
  readonly state = new Uint32Array(new SharedArrayBuffer(8))

  constructor(role: Role) {
    this.role = role
  }

  track<T extends Worker>(worker: T): T {
    readerEvidence.set(worker, this)
    return worker
  }

  snapshot() {
    const last = Atomics.load(this.state, 1)
    const power = last % STRIDE
    return {
      role: this.role,
      limitMiB: Atomics.load(this.state, 0) || undefined,
      phase: phases[Math.floor(last / STRIDE)],
      ...power && { inputMiBAtLeast: 2 ** (power - 1) },
    }
  }
}

const ReaderDataSchema = z.lazy(() => z.object({
  readerState: z.instanceof(Uint32Array).refine(words => words.buffer instanceof SharedArrayBuffer && words.length === 2),
}))

function sharedState() {
  if (isMainThread) return
  const parsed = ReaderDataSchema.safeParse(workerData)
  if (!parsed.success) return
  const { readerState } = parsed.data
  Atomics.store(readerState, 0, getHeapStatistics().heap_size_limit / MIB)
  return readerState
}

const state = sharedState()

/** A single atomic store pairs the last significant phase with its input size, even mid-allocation. */
export function readerPhase(phase: Phase, bytes?: number): void {
  if (!state || (bytes !== undefined && bytes < MIB)) return
  const power = bytes === undefined ? 0 : Math.min(STRIDE - 1, 1 + Math.floor(Math.log2(bytes / MIB)))
  Atomics.store(state, 1, phases.indexOf(phase) * STRIDE + power)
}
