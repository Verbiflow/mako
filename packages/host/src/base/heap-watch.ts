import { PerformanceObserver, constants, performance } from "node:perf_hooks"
import { getHeapStatistics } from "node:v8"
import { z } from "zod"

/**
 * The shares of the heap limit at which the host says it's under pressure:
 * once past the first, again past the second. Chosen so the first line lands
 * while the host still has the room to write it: a host that ran out of heap
 * 90 seconds after each start left an out-of-memory report with no
 * JavaScript stack and nothing naming who filled it.
 */
export const HEAP_PRESSURE = [0.6, 0.8] as const
/** How far below a line the heap must ease before that line is said again. */
const HYSTERESIS = 0.1
/**
 * How often the heap is said whatever its level: below the first line it said nothing, so on 2026-11-12 the person's
 * host sat at 1.4 to 2.4 GB with no line in its log saying what the heap held of it.
 */
export const HEAP_SAID_EVERY_MS = 5 * 60_000

export type HeapLevel = 0 | 1 | 2

export interface HeapReading {
  /** Bytes in use on the JavaScript heap. */
  used: number
  /** The most V8 will grow the heap to before it dies. */
  limit: number
  /** The process's resident set, when read. */
  rss?: number
  /** What V8 has taken from the system for the heap, `used` and the room it keeps beside it, when read. */
  committed?: number
  /** Memory outside the heap that its objects hold: buffers, typed arrays and what native modules count to them. */
  external?: number
}

export type HeapChange = "rising" | "easing"

/** The pressure level a reading is at. */
export function heapLevel(reading: HeapReading): HeapLevel {
  const share = heapShare(reading)
  return share >= HEAP_PRESSURE[1] ? 2 : share >= HEAP_PRESSURE[0] ? 1 : 0
}

function heapShare(reading: HeapReading): number {
  return reading.limit > 0 ? reading.used / reading.limit : 0
}

/** This process's heap, as V8 reports it. */
export function readHeap(): HeapReading {
  const stats = getHeapStatistics()
  return { used: stats.used_heap_size, limit: stats.heap_size_limit, rss: process.memoryUsage.rss(), committed: stats.total_heap_size, external: stats.external_memory }
}

/**
 * Watches the heap on the host's tick and says once, each way, when it
 * crosses a pressure line: rising, so whoever answers can write what memory
 * holds while the process can still say it; easing, so the line has an end.
 * A line is said again only after the heap has eased a tenth of the limit
 * below it, so a heap hovering at a line isn't said every tick.
 */
export class HeapWatch {
  readonly #read: () => HeapReading
  readonly #crossed: (change: HeapChange, level: HeapLevel, reading: HeapReading) => void
  readonly #steady: ((reading: HeapReading) => void) | undefined
  readonly #now: () => number
  #level: HeapLevel = 0
  #saidAt = Number.NEGATIVE_INFINITY

  /** `steady` hears a reading every `HEAP_SAID_EVERY_MS`, at any level. */
  constructor(read: () => HeapReading, crossed: (change: HeapChange, level: HeapLevel, reading: HeapReading) => void, steady?: (reading: HeapReading) => void, now: () => number = Date.now) {
    this.#read = read
    this.#crossed = crossed
    this.#steady = steady
    this.#now = now
  }

  /** The level the heap stands at after this tick. */
  level(): HeapLevel {
    return this.#level
  }

  tick(): HeapLevel {
    const reading = this.#read()
    const now = this.#now()
    if (this.#steady && now - this.#saidAt >= HEAP_SAID_EVERY_MS) {
      this.#saidAt = now
      this.#steady(reading)
    }
    const level = heapLevel(reading)
    if (level > this.#level) {
      this.#level = level
      this.#crossed("rising", level, reading)
    } else if (level < this.#level) {
      const share = heapShare(reading)
      // Eased below the line it crossed, with room to spare.
      const line = HEAP_PRESSURE[this.#level - 1] ?? HEAP_PRESSURE[0]
      if (share < line - HYSTERESIS) {
        this.#level = level
        this.#crossed("easing", level, reading)
      }
    }
    return this.#level
  }
}

/**
 * Runs `run` after a garbage collection, at most every `everyMs`: the heap grows only with what's allocated, which
 * collects, so a host that allocates nothing is never woken to read it, and one that does is read as often as a timer
 * did. Returns the stop.
 */
export function afterCollections(everyMs: number, run: () => void, now: () => number = () => performance.now()): () => void {
  let last = Number.NEGATIVE_INFINITY
  const observer = new PerformanceObserver(() => {
    const at = now()
    if (at - last < everyMs) return
    last = at
    run()
  })
  observer.observe({ entryTypes: ["gc"] })
  return () => observer.disconnect()
}

/** What a `gc` performance entry says of its collection: its kind, of `perf_hooks.constants`. */
const CollectionSchema = z.lazy(() => z.object({ kind: z.number() }))

/**
 * Runs `run` with what the heap holds after each full collection (a mark-compact): what is live then, not the garbage
 * a reading after any collection counts beside it. The host's heap read 550 to 1,270 MB in an hour with what its
 * conversations held flat, and nothing said how much of that was live. Returns the stop.
 */
export function afterFullCollections(run: (used: number) => void): () => void {
  const observer = new PerformanceObserver((list) => {
    if (list.getEntries().some((entry) => CollectionSchema.safeParse("detail" in entry ? entry.detail : undefined).data?.kind === constants.NODE_PERFORMANCE_GC_MAJOR))
      run(getHeapStatistics().used_heap_size)
  })
  observer.observe({ entryTypes: ["gc"] })
  return () => observer.disconnect()
}
