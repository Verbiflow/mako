import { ReaderEvidence } from "../base/worker-evidence.js"
import { StoppableWorker } from "../base/worker-stop.js"
import type { HostUsageSummary as UsageSummary } from "./worker-contract.js"
import { UsageWorkerReplySchema, type UsageRead, type UsageWorkerData } from "./worker-contract.js"
import type { OwnPrices } from "../contracts/own-prices.js"

interface Pending {
  digestSince?: number
  promise: Promise<UsageSummary>
  resolve(summary: UsageSummary): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

/** Scans, SQLite writes and aggregation stay off the host, including cold history reads. */
export class UsageReader {
  private worker: StoppableWorker | undefined
  private pending: Pending | undefined
  private idle: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private stopping: Promise<void> | undefined

  private readonly entry: URL
  private readonly data: UsageWorkerData

  /** `entry` is the worker's script: it supplies the harnesses and answers with `usageSummary`. */
  constructor(entry: URL, data: UsageWorkerData) {
    this.entry = entry
    this.data = data
  }

  /** Concurrent views share one read; the next read resumes the durable ledger's cursors. `prices` are the person's own. */
  read(prices?: OwnPrices, digestSince?: number): Promise<UsageSummary> {
    if (this.closed) return Promise.reject(new Error("Usage history reader is closed"))
    if (this.pending) {
      // Local views only use the windows. An upload needs hours cut at its own enrollment, even mid-hour.
      if (digestSince === undefined || digestSince === this.pending.digestSince) return this.pending.promise
      return this.pending.promise.then(() => this.read(prices, digestSince))
    }
    if (this.stopping) return this.stopping.then(() => this.read(prices, digestSince))
    clearTimeout(this.idle)
    let reader: StoppableWorker
    try {
      reader = this.worker ?? this.start()
    } catch (error) {
      return Promise.reject(error)
    }
    reader.ref()
    let resolve!: Pending["resolve"]
    let reject!: Pending["reject"]
    const promise = new Promise<UsageSummary>((yes, no) => { resolve = yes; reject = no })
    const timer = setTimeout(() => this.stop(reader, new Error("Usage history could not be read in time")), 120_000)
    this.pending = { promise, resolve, reject, timer, digestSince }
    const request: UsageRead = { type: "read", digestSince, ...prices && { prices } }
    try { reader.postMessage(request) }
    catch (error) { void this.stop(reader, error instanceof Error ? error : new Error(String(error))) }
    return promise
  }

  private start(): StoppableWorker {
    const evidence = new ReaderEvidence("usage")
    const reader = evidence.track(new StoppableWorker(this.entry, {
      workerData: { ...this.data, readerState: evidence.state },
      resourceLimits: { maxOldGenerationSizeMb: 768 },
    }))
    this.worker = reader
    reader.on("message", raw => {
      if (this.worker !== reader) return
      const reply = UsageWorkerReplySchema.safeParse(raw)
      if (!reply.success) { void this.stop(reader, new Error("Usage history returned an invalid summary")); return }
      const pending = this.pending
      if (!pending) return
      this.pending = undefined
      clearTimeout(pending.timer)
      if (reply.data.type === "error") pending.reject(new Error(reply.data.error))
      else pending.resolve(reply.data.summary)
      reader.unref()
      this.idle = setTimeout(() => this.stop(reader, new Error("Usage history reader retired while idle")), 30_000)
      this.idle.unref()
    })
    reader.once("error", error => { void this.stop(reader, error) })
    reader.once("exit", () => { void this.stop(reader, new Error("Usage history reader exited")) })
    return reader
  }

  private async stop(reader: StoppableWorker, error: Error): Promise<void> {
    if (this.worker !== reader) return
    this.worker = undefined
    clearTimeout(this.idle)
    const pending = this.pending
    this.pending = undefined
    const stopped = reader.stop().then(() => undefined)
    this.stopping = stopped
    if (pending) { clearTimeout(pending.timer); pending.reject(error) }
    try { await stopped }
    finally { if (this.stopping === stopped) this.stopping = undefined }
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.worker) await this.stop(this.worker, new Error("Usage history reader is closed"))
    else await this.stopping
  }
}
