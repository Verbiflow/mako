import { subscribe, unsubscribe, type ChannelListener } from "node:diagnostics_channel"
import { Worker } from "node:worker_threads"
import { withHostClient } from "./host-client.js"
import { hostLog } from "./host-log.js"
import { readerEvidence } from "./worker-evidence.js"
import { z } from "zod"

/**
 * Every worker thread this process has running, each named by the code that started it, and what its heap holds.
 *
 * Each worker is a V8 isolate of its own: ten megabytes or more before it does anything, and its heap is not in the
 * host's (`getHeapStatistics`). On 2026-12-22 the person's host ran 42 threads at 1.5 GB resident with 600 to 900 MB
 * on its own heap, and nothing in its log said how many workers held the rest. Node says each worker as it is made
 * (`worker_threads` diagnostics channel), so every one is counted, whoever made it and however.
 */
export interface WorkerCount {
  /** Who started it: the first function on its creator's stack outside Node and the worker wrappers. */
  by: string
  count: number
  /** What their heaps hold, in bytes, as each last answered; undefined while none has. */
  heapBytes?: number
}

/** What Node publishes on `worker_threads` as each worker is made. */
const WorkerMadeSchema = z.lazy(() => z.object({ worker: z.instanceof(Worker) }))

/**
 * Frames the name passes over: Node's own, the census's own listener and the worker wrappers (the host's, and in a
 * test's process the launch guard's `GuardedWorker`), known by their names as the bundle keeps them (its files are
 * chunks, so a file says nothing of what's in it).
 */
const WRAPPER = /\(node:|at node:|countMadeWorker|new StoppableWorker |new GuardedWorker /

/** The function that started a worker, from the stack the channel is published on. */
export function starterOf(stack: string | undefined): string {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    if (WRAPPER.test(line)) continue
    const named = /at (?:async )?(?:new )?([^\s(]+) \(/.exec(line)
    if (named) return named[1]!
  }
  return "unknown"
}

/** The workers this process has running, counted from when it was made: the host's entry makes one, before any worker. */
export class WorkerCensus {
  private readonly workers = new Map<Worker, string>()
  private readonly pendingSample = new WeakMap<Worker, () => void>()
  private readonly countMadeWorker: ChannelListener = (message) => {
    const made = WorkerMadeSchema.safeParse(message)
    if (!made.success) return
    const { worker } = made.data
    this.workers.set(worker, starterOf(new Error().stack))
    // The creator registers its reader after the Worker constructor returns. Capture the number before exit resets it.
    worker.once("online", () => {
      if (!this.workers.has(worker)) return
      const evidence = readerEvidence.get(worker)
      if (!evidence) return
      const number = worker.threadId
      const record = (event: string, code?: number, initial?: number) => {
        const snapshot = evidence.snapshot()
        withHostClient("app", () => hostLog("worker", event, {
          pid: process.pid, startedAt: Math.floor(performance.timeOrigin), worker: number,
          ...snapshot, limitMiB: snapshot.limitMiB ?? initial, code,
        }))
      }
      // At most one additional line, on the existing memory census. A whole-process failure has no exit callback.
      this.pendingSample.set(worker, () => {
        if (!evidence.snapshot().inputMiBAtLeast) return
        this.pendingSample.delete(worker)
        record("large reader input")
      })
      worker.prependOnceListener("exit", code => {
        if (this.workers.has(worker)) record("reader exited", code)
      })
      void worker.getHeapStatistics().then(heap => {
        if (this.workers.has(worker)) record("reader online", undefined, heap.heap_size_limit / 1024 / 1024)
      }).catch(() => undefined)
    })
    worker.once("exit", () => this.workers.delete(worker))
  }

  constructor() {
    subscribe("worker_threads", this.countMadeWorker)
  }

  /** Stops counting, for a test. */
  stop(): void {
    unsubscribe("worker_threads", this.countMadeWorker)
    this.workers.clear()
  }

  /**
   * The workers running now, by who started them, most heap first. Each heap is asked of its worker, which answers
   * between its own tasks; one that doesn't within `waitMs` is counted without its heap.
   */
  async counts(waitMs = 1_000): Promise<WorkerCount[]> {
    const byStarter = new Map<string, WorkerCount>()
    await Promise.all([...this.workers].map(async ([worker, by]) => {
      this.pendingSample.get(worker)?.()
      const count = byStarter.get(by) ?? { by, count: 0 }
      byStarter.set(by, count)
      count.count++
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs)
        timer.unref()
      })
      const heap = await Promise.race([worker.getHeapStatistics().catch(() => undefined), late])
      clearTimeout(timer)
      if (heap) count.heapBytes = (count.heapBytes ?? 0) + heap.total_heap_size
    }))
    return [...byStarter.values()].sort((left, right) => (right.heapBytes ?? 0) - (left.heapBytes ?? 0) || right.count - left.count)
  }
}
