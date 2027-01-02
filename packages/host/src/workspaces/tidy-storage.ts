import { familyRoot } from "./tidy-family.js"
import { join } from "node:path"
import { publishFile } from "../base/published-files.js"
import { diskFiles } from "../base/physical-files.js"
import type { TidyStorage, TidyCache } from "../contracts/storage.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadFootprint } from "../contracts/thread-footprint.js"
import type { MeasuredFootprint } from "./tree-walks.js"

interface Sources {
  root: string
  position?: string
  footprints(): Promise<ThreadFootprint[]>
  measure(path: string): Promise<MeasuredFootprint>
  registrations?(): Map<ThreadId, { project: string; name?: string; reserved: boolean }>
  closed(thread: ThreadId): boolean
  parent(thread: ThreadId): ThreadId | undefined
  copies(thread: ThreadId): Promise<number | undefined>
  title(thread: ThreadId): string | undefined
  done(thread: ThreadId): boolean
  checkoutState?(thread: ThreadId): { quietAt?: number; held: boolean; done?: "request" | "status" }
  hold(row: ThreadFootprint): Promise<string | undefined>
  consumers(): Map<string, Set<string>>
}

const DAY = 86_400_000

function needsReview(rows: TidyStorage["threads"]) {
  return rows.some(row => ((row.closedFins ?? 0) > 0 || (row.familyMembers ?? 0) > 32) && (row.familyBytes ?? 0) >= 1024 ** 3)
}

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
  #offset?: number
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
    if (needsReview(report.threads)) {
      report.attention = { inbox }
    }
    const candidates = new Set<string>()
    for (const row of report.threads) {
      if (!row.parts.scratch || row.partial || (row.familyMembers ?? 0) > 32) continue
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
    const totals = new Map<ThreadId, { familyBytes: number; familyMembers: number; closedFins: number }>()
    const ranked = rows.map(row => {
      const family = familyRoot(row.thread, sources.parent)
      const closed = sources.closed(row.thread)
      const total = totals.get(family) ?? { familyBytes: 0, familyMembers: 0, closedFins: 0 }
      total.familyBytes += row.bytes
      total.familyMembers++
      if (closed) total.closedFins++
      totals.set(family, total)
      return { row, family, closed, total }
    })
    ranked.sort((a, b) => b.total.familyBytes - a.total.familyBytes || b.row.bytes - a.row.bytes)
    // Keep a representative from each large family visible. Rotate the actual probes across the
    // whole index so the largest family cannot monopolize verification.
    const selected = new Set<(typeof ranked)[number]>()
    const represented = new Set<ThreadId>()
    for (const item of ranked) {
      if (represented.has(item.family)) continue
      selected.add(item)
      represented.add(item.family)
      if (represented.size === 50) break
    }
    if (this.#offset === undefined && sources.position) {
      const saved = await diskFiles.readFile(sources.position, "utf8").catch(() => "")
      if (/^\d{1,9}$/.test(saved)) this.#offset = Number(saved)
    }
    if (this.#offset === undefined || this.#offset >= ranked.length) this.#offset = 0
    const batch = ranked.slice(this.#offset, this.#offset + 12)
    const checking = new Set(batch)
    for (const item of batch) selected.add(item)
    for (const item of ranked) {
      if (selected.size >= 100) break
      selected.add(item)
    }
    const threads: TidyStorage["threads"] = []
    const roots = new Map<ThreadId, { familyTitle?: string; familyDone: boolean }>()
    for (const item of ranked) {
      if (!selected.has(item)) continue
      const { row, family, total, closed } = item
      const { thread, parts, bytes, partial, lengths, measuredAt } = row
      const hold = checking.has(item) ? await sources.hold(row) : "Cached only. Ownership needs review."
      const root = roots.get(family) ?? { familyTitle: sources.title(family), familyDone: sources.done(family) }
      roots.set(family, root)
      const title = thread === family ? root.familyTitle : sources.title(thread)
      const done = thread === family ? root.familyDone : sources.done(thread)
      threads.push({ thread, title, parts, bytes, partial, lengths, measuredAt, family, ...root, ...total, closed, done, hold })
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
    this.#offset += batch.length
    // The cursor carries no selection or permission. Losing it only repeats metadata checks.
    if (sources.position) await publishFile(sources.position, String(this.#offset), { mode: 0o600 }).catch(() => undefined)
    const attention = needsReview(threads) ? this.report?.attention : undefined
    // Once a move starts, the original checkout can measure zero even while its hold needs review.
    const registrations = sources.registrations?.()
    const copies = new Map<ThreadId, ThreadFootprint | undefined>()
    for (const [id, info] of registrations ?? []) if (info.reserved && sources.closed(id)) copies.set(id, undefined)
    for (const { row, closed } of ranked) if (closed && row.parts.worktree > 0) copies.set(row.thread, row)
    const checkouts = Array.from(copies, ([thread, row]) => {
      const info = registrations?.get(thread)
      const parent = sources.parent(thread)
      return {
        thread, title: sources.title(thread) || info?.name, parent, parentTitle: parent && sources.title(parent),
        project: info?.project, reserved: info?.reserved, bytes: row?.parts.worktree, partial: row?.partial,
      }
    })
    // Count only this pass's bounded sample. Missing evidence never implies inactivity.
    const sample = { sampled: 0, unknown: 0, recent: 0, quiet: 0, held: 0, requested: 0, statusOnly: 0 }
    if (sources.checkoutState) for (const { row } of batch) {
      if (!row.parts.worktree) continue
      sample.sampled++
      const state = sources.checkoutState(row.thread)
      const registration = registrations?.get(row.thread)
      if (state.quietAt === undefined || !Number.isFinite(state.quietAt) || state.quietAt <= 0 || state.quietAt > at) sample.unknown++
      else if (at - state.quietAt < 7 * DAY) sample.recent++
      else sample.quiet++
      if (state.held || !registration || registration.reserved || threads.find(item => item.thread === row.thread)?.hold) sample.held++
      if (state.done === "request") sample.requested++
      if (state.done === "status") sample.statusOnly++
    }
    this.report = { at, ...(sample.sampled && { worktreeCheck: sample }), threads, checkouts, caches, attention, checked: this.#offset, total: ranked.length, remaining: rows.length - threads.length, pending: names.length - caches.length }
  }
}
