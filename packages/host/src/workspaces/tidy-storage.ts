import { familyRoot } from "./tidy-family.js"
import { join } from "node:path"
import { diskFiles } from "../base/physical-files.js"
import type { TidyStorage, TidyCache } from "../contracts/storage.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadFootprint } from "../contracts/thread-footprint.js"
import type { MeasuredFootprint } from "./tree-walks.js"

interface Sources {
  root: string
  footprints(): Promise<ThreadFootprint[]>
  measure(path: string): Promise<MeasuredFootprint>
  parent(thread: ThreadId): ThreadId | undefined
  copies(thread: ThreadId): Promise<number | undefined>
  title(thread: ThreadId): string | undefined
  done(thread: ThreadId): boolean
  hold(row: ThreadFootprint): Promise<string | undefined>
  consumers(): Map<string, Set<string>>
}

const DAY = 86_400_000

/** Cache ownership is a hint only. Even one registered checkout can share a target with other builds. */
async function cacheNames(root: string) {
  const names: string[] = []
  try {
    if ((await diskFiles.lstat(root)).isSymbolicLink() || await diskFiles.realpath(root) !== root) return []
    let visited = 0
    for await (const entry of await diskFiles.opendir(root)) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) names.push(entry.name)
      if (++visited >= 256) break
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
  return names.sort()
}

/** The scheduled review reuses the footprint pass. Never run Maintenance's whole inventory to rank Threads. */
export class TidyStorageReview {
  readonly #sources: Sources
  readonly #caches = new Map<string, TidyCache>()
  #pending?: Promise<void>
  report?: TidyStorage
  #cursor = 0
  #revision = 0

  invalidate() {
    this.#revision++
    if (this.report) delete this.report.choice
  }

  /** One already Done family per scheduled run, including one with only its Fins on disk. */
  async review(current: () => boolean, inbox: boolean) {
    await this.refresh()
    const report = this.report
    if (!report || !current()) return
    const candidates = new Set<string>()
    for (const row of report.threads) {
      if (!row.parts.scratch || row.partial) continue
      if (row.familyDone) candidates.add(row.family)
      else if (row.done) candidates.add(row.thread)
    }
    if (!candidates.size) return report
    const thread = ThreadIdSchema.parse([...candidates][this.#cursor++ % candidates.size])
    const revision = this.#revision
    const allocatedBytes = await this.#sources.copies(thread)
    if (current() && this.#revision === revision && this.report === report && allocatedBytes && allocatedBytes > 0) {
      report.choice = { thread, allocatedBytes, inbox }
    }
    return report
  }

  constructor(sources: Sources) { this.#sources = sources }

  refresh() {
    return this.#pending ??= this.#read().finally(() => { this.#pending = undefined })
  }

  async #read() {
    const sources = this.#sources
    const at = Date.now()
    const rows = (await sources.footprints()).filter(row => row.bytes > 0)
    const totals = new Map<ThreadId, number>()
    const ranked = rows.map(row => {
      const family = familyRoot(row.thread, sources.parent)
      totals.set(family, (totals.get(family) ?? 0) + row.bytes)
      return { row, family }
    })
    ranked.sort((a, b) => totals.get(b.family)! - totals.get(a.family)! || b.row.bytes - a.row.bytes)
    const threads: TidyStorage["threads"] = []
    const roots = new Map<ThreadId, { familyTitle?: string; familyDone: boolean }>()
    for (const { row, family } of ranked.slice(0, 100)) {
      const { thread, parts, bytes, partial, lengths, measuredAt } = row
      const hold = threads.length < 12 ? await sources.hold(row) : "Cached only. Ownership needs review."
      const root = roots.get(family) ?? { familyTitle: sources.title(family), familyDone: sources.done(family) }
      roots.set(family, root)
      const title = thread === family ? root.familyTitle : sources.title(thread)
      const done = thread === family ? root.familyDone : sources.done(thread)
      threads.push({ thread, title, parts, bytes, partial, lengths, measuredAt, family, ...root, done, hold })
    }
    const names = await cacheNames(sources.root)
    const users = sources.consumers()
    const present = new Set(names)
    for (const key of this.#caches.keys()) if (!present.has(key)) this.#caches.delete(key)
    const oldest = [...this.#caches.values()].sort((a, b) => a.measuredAt - b.measuredAt)[0]
    const next = names.find(name => !this.#caches.has(name)) ??
      (oldest && at - oldest.measuredAt >= DAY ? oldest.name : undefined)
    if (next) {
      const path = join(sources.root, next)
      const reading = await sources.measure(path)
      this.#caches.set(next, { name: next, bytes: reading.bytes, incremental: reading.incremental ?? 0,
        partial: reading.partial, lengths: reading.lengths, measuredAt: at, consumers: 0 })
    }
    const caches = names.flatMap(name => {
      const reading = this.#caches.get(name)
      return reading ? [{ ...reading, consumers: users.get(name)?.size ?? 0 }] : []
    }).sort((a, b) => b.bytes - a.bytes)
    this.report = { at, threads, caches, remaining: rows.length - threads.length, pending: names.length - caches.length }
  }
}
