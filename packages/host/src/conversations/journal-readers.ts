import { StoppableWorker } from "../base/worker-stop.js"
import { availableParallelism } from "node:os"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { ColdScanSchema, type ColdScan, type JournalRows } from "./live-journal.js"

/** At most this many readers at once, fewer on a machine with fewer cores: T3 Code reads on four beside its writer. */
const READERS = Math.max(1, Math.min(4, availableParallelism() - 1))
/** A reader with nothing to read for this long ends; the next read starts one. */
const READER_IDLE_MS = 60_000
const READER_YOUNG_MB = 32
/** A read that takes longer than this is given up on, and its journal read on the loop instead. */
const READ_TIMEOUT_MS = 120_000

const ReplySchema = z.lazy(() => z.object({ id: z.number(), rows: z.unknown().optional(), scan: ColdScanSchema.optional(), error: z.string().optional() }))
const PartSchema = z.lazy(() => z.object({ id: z.number(), part: z.enum(["base", "blocks"]), entries: z.array(z.unknown()) }))

interface Reader {
  worker: StoppableWorker
  busy: number
  idle?: ReturnType<typeof setTimeout>
  closing?: Promise<number>
}

interface Asked {
  resolve: (rows: JournalRows | null) => void
  /** A scan's answer goes here (`scan`); its `resolve` is never called. */
  scanned?: (scan: ColdScan) => void
  reject: (error: Error) => void
  reader: Reader
  timer: ReturnType<typeof setTimeout>
  /** What came before the rows, a part at a time: its history's entries and its blocks. */
  base: unknown[][]
  blocks: unknown[][]
}

/**
 * Reads journals off the host's loop: each read goes to the least busy of a few worker threads, which opens the file
 * read-only, reads and parses its rows (`journalRowSteps`) and hands them back; the journal that owns the file makes
 * its snapshot of them (`LiveJournal.readSliced`). Read on the loop, a slice at a time, a day's journals held it
 * 11.6 s across the host's own profiles. A reader that fails or ends fails only the reads it had, which the journal
 * then reads itself.
 */
export class JournalReaders {
  private readonly readers: Reader[] = []
  private readonly asked = new Map<number, Asked>()
  private next = 0
  private stopped = false
  /** The first reader started and hasn't answered yet: the others start once it has (`fill`). */
  private filling = false
  private closing?: Promise<void>
  private readonly retiring = new Set<Promise<number>>()

  private readonly entry: URL

  constructor(entry = new URL("./journal-reader-worker.js", import.meta.url)) {
    this.entry = entry
  }

  /** `path`'s rows; null for a journal with nothing kept yet. */
  read(path: string, withLog: boolean): Promise<JournalRows | null> {
    if (this.stopped) return Promise.reject(new Error("The journal readers are stopped."))
    const reader = this.reader()
    const id = (this.next += 1)
    // An idle reader leaves the process free to end; one with a read under way holds it until the answer comes.
    if ((reader.busy += 1) === 1) reader.worker.ref()
    if (reader.idle) clearTimeout(reader.idle)
    reader.idle = undefined
    return new Promise<JournalRows | null>((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, { error: "it took too long" }), READ_TIMEOUT_MS)
      timer.unref?.()
      this.asked.set(id, { resolve, reject, reader, timer, base: [], blocks: [] })
      reader.worker.postMessage({ id, path, withLog })
    })
  }

  /** What a cold opening reads of every block of `path` (`ColdScan`), read on a reader's thread. */
  scan(path: string, factsRevision?: number): Promise<ColdScan> {
    if (this.stopped) return Promise.reject(new Error("The journal readers are stopped."))
    const reader = this.reader()
    const id = (this.next += 1)
    // An idle reader leaves the process free to end; one with a read under way holds it until the answer comes.
    if ((reader.busy += 1) === 1) reader.worker.ref()
    if (reader.idle) clearTimeout(reader.idle)
    reader.idle = undefined
    return new Promise<ColdScan>((scanned, reject) => {
      const timer = setTimeout(() => this.settle(id, { error: "it took too long" }), READ_TIMEOUT_MS)
      timer.unref?.()
      this.asked.set(id, { resolve: () => reject(new Error("The reader answered a scan with rows.")), scanned, reject, reader, timer, base: [], blocks: [] })
      reader.worker.postMessage({ id, path, withLog: false, scan: true, factsRevision })
    })
  }

  /** Ends every reader; reads under way fail, and their journals are read on the loop. */
  stop(): Promise<void> {
    if (this.closing) return this.closing
    this.stopped = true
    // Snapshots: settling and retiring take each out of its collection as they go.
    for (const id of Array.from(this.asked.keys())) this.settle(id, { error: "the host is stopping" })
    for (const reader of Array.from(this.readers)) this.retire(reader)
    return this.closing = Promise.allSettled(this.retiring).then(results => {
      const failed = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (failed.length) throw new AggregateError(failed, "Journal readers could not be released")
    })
  }

  private retire(reader: Reader): Promise<number> {
    if (reader.closing) return reader.closing
    clearTimeout(reader.idle)
    const at = this.readers.indexOf(reader)
    if (at >= 0) this.readers.splice(at, 1)
    const closing = reader.closing = reader.worker.stop()
    this.retiring.add(closing)
    // An unknown failed termination stays owned for stop() to report; a completed one holds nothing.
    void closing.then(() => this.retiring.delete(closing), () => {})
    return closing
  }

  private reader(): Reader {
    const free = this.readers.reduce<Reader | undefined>((least, reader) => (!least || reader.busy < least.busy ? reader : least), undefined)
    if (free && (free.busy === 0 || this.readers.length >= READERS)) return free
    const reader = this.spawn()
    if (this.readers.length === 1) this.filling = true
    return reader
  }

  /**
   * Once the first reader has answered, every other starts, and idles until a read comes: a reader takes 100 to
   * 300 ms to load what it reads with, and a host starting reads its Fins in one at a time, so one reader was warm
   * when 16 windows opened at once and three started then, each window's journal waiting for them (2026-12-02
   * bench). Started with the first, they slowed its read.
   */
  private fill(): void {
    if (!this.filling || this.stopped) return
    this.filling = false
    while (this.readers.length < READERS) this.idleOut(this.spawn())
  }

  private spawn(): Reader {
    // A reader's young generation grows to 120 MB while it parses a journal and stays that size while it is idle
    // with 3 MB of it in use: held to `READER_YOUNG_MB`, it collects more often, on its own thread.
    const worker = new StoppableWorker(this.entry, { resourceLimits: { maxOldGenerationSizeMb: 1024, maxYoungGenerationSizeMb: READER_YOUNG_MB } })
    const reader: Reader = { worker, busy: 0 }
    worker.on("message", (message) => {
      const part = PartSchema.safeParse(message)
      if (part.success) {
        this.asked.get(part.data.id)?.[part.data.part].push(part.data.entries)
        return
      }
      const reply = ReplySchema.safeParse(message)
      if (!reply.success) return
      if (reply.data.scan) return void this.settle(reply.data.id, { scan: reply.data.scan })
      // SAFETY: the reader posts what `journalRowSteps` returned, parsed by the same schemas the journal reads with.
      this.settle(reply.data.id, reply.data.error === undefined ? { rows: reply.data.rows as JournalRows | null } : { error: reply.data.error })
    })
    const gone = (why: string) => {
      const at = this.readers.indexOf(reader)
      if (at >= 0) this.readers.splice(at, 1)
      for (const [id, asked] of this.asked) if (asked.reader === reader) this.settle(id, { error: why })
    }
    worker.on("error", (error) => {
      hostWarn("journal", "a journal reader failed", { error: errorMessage({ error }) })
      gone(errorMessage({ error }))
      this.retire(reader)
    })
    worker.on("exit", (code) => gone(`it exited with ${code}`))
    // Last: a "message" listener added after `unref` refs the worker's port again, and the process stays up for it.
    worker.unref()
    this.readers.push(reader)
    return reader
  }

  /** A reader with nothing to read ends after `READER_IDLE_MS`, unless a read comes first. */
  private idleOut(reader: Reader): void {
    if (reader.busy || this.stopped || !this.readers.includes(reader)) return
    reader.idle = setTimeout(() => {
      const at = this.readers.indexOf(reader)
      if (reader.busy || at < 0) return
      this.retire(reader)
    }, READER_IDLE_MS)
    reader.idle.unref?.()
  }

  private settle(id: number, outcome: { rows: JournalRows | null } | { scan: ColdScan } | { error: string }): void {
    const asked = this.asked.get(id)
    if (!asked) return
    this.asked.delete(id)
    clearTimeout(asked.timer)
    const { reader } = asked
    reader.busy = Math.max(0, reader.busy - 1)
    if (!reader.busy) reader.worker.unref()
    if (!reader.busy) this.idleOut(reader)
    this.fill()
    if ("error" in outcome) return asked.reject(new Error(`A journal reader couldn't read it: ${outcome.error}`))
    if ("scan" in outcome) return asked.scanned ? asked.scanned(outcome.scan) : asked.reject(new Error("The reader answered a read with a scan."))
    const { rows } = outcome
    if (rows) {
      // SAFETY: each part is a slice of the `Entry[]` the reader parsed, in order.
      rows.blocks = asked.blocks.flat() as JournalRows["blocks"]
      if (rows.base?.kind === "rows") {
        // SAFETY: as the blocks: the history's entries, a slice at a time, in order.
        const entries = asked.base.flat() as JournalRows["blocks"]
        rows.base = { ...rows.base, entries }
      }
    }
    asked.resolve(rows)
  }
}
