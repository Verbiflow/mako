import { performance } from "node:perf_hooks"

/**
 * How long a conversation in memory goes without its journal being read or written before the journal's connection
 * closes (`LiveJournal.sleep`). Its next read or write opens it again, in about half a millisecond.
 */
export const DORMANT_MS = 60_000
/** How long one pass closes connections before it lets the rest of the host run: each close is a few tenths of a millisecond. */
const SLICE_MS = 8

/** What `JournalDormancy` asks of a journal it holds: to close its connection if it has been unused `idleMs`. */
export interface Sleeper {
  /** `slept` or `gone` once its connection is closed, `awake` while it is still at work or used within `idleMs`. */
  sleep(now: number, idleMs: number): "slept" | "awake" | "gone"
}

/**
 * Closes the connections of journals nothing has used for a while. Every conversation in memory kept its journal open,
 * and with it about six descriptors (its database file once for its own connection and once more for each kind of
 * connection another thread had opened and closed on it, which SQLite keeps open while any connection in the process
 * holds the file: the WAL primer's and the writer's, and a reader's), its WAL, its shared memory and SQLite's own
 * memory for the connection. A world of 5,336 sessions held 312 such conversations, about 2,000 descriptors, nearly
 * all of them at rest. One timer for every journal, armed only while one is open, and the closes a slice at a time.
 */
export class JournalDormancy {
  private readonly awake = new Set<Sleeper>()
  private timer?: ReturnType<typeof setTimeout>
  private passing = false
  private stopped = false
  private readonly idleMs: number

  constructor(idleMs = DORMANT_MS) {
    this.idleMs = idleMs
  }

  /** A journal opened its connection: it closes again once unused for `idleMs`. */
  woke(journal: Sleeper): void {
    if (this.stopped) return
    this.awake.add(journal)
    this.arm()
  }

  /** How many journals hold their connection open, for a test. */
  open(): number {
    return this.awake.size
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
    this.awake.clear()
  }

  private arm(): void {
    if (this.timer || this.passing || this.stopped || !this.awake.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.pass()
    }, this.idleMs)
    this.timer.unref()
  }

  private async pass(): Promise<void> {
    this.passing = true
    try {
      let until = performance.now() + SLICE_MS
      // A journal that sleeps leaves the set as it's passed, and one that wakes meanwhile joins it: both are a Set's to iterate.
      for (const journal of this.awake) {
        if (this.stopped) return
        if (performance.now() >= until) {
          await new Promise((resolve) => setImmediate(resolve))
          if (this.stopped) return
          until = performance.now() + SLICE_MS
        }
        if (journal.sleep(performance.now(), this.idleMs) !== "awake") this.awake.delete(journal)
      }
    } finally {
      this.passing = false
      this.arm()
    }
  }
}
