import { createHash } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"
import { setImmediate } from "node:timers/promises"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostLog, hostWarn } from "../base/host-log.js"
import { SnapshotBudgetSettingsSchema, type SnapshotBudgetEntry, type SnapshotBudgetReport, type SnapshotBudgetSettings, type SnapshotSettlement } from "../contracts/snapshot-budget.js"
import { snapshotPayloadBytes } from "./snapshot-git.js"
import type { SnapshotGroup } from "./snapshot-catalog.js"
import type { SnapshotRecord } from "./snapshot-retention.js"
import { PartialReclaim, type ReclaimResult, type ReclaimClass, type ReclaimItem } from "../contracts/storage.js"

interface Deps {
  root: string
  /** Every record, from the catalog's copy: asked many times a pass, so it parses nothing. */
  records(): readonly SnapshotRecord[]
  record(id: string): SnapshotRecord | undefined
  groups(): Iterable<SnapshotGroup>
  /** Forgets a group whose point went while another point still uses one of its parts. */
  forgetGroup(id: string): Promise<void>
  /** Forgets groups with no part left, a bounded number a call; how many went. */
  sweepGroups(): Promise<number>
  /** What this host is using now, a group's parts with it: running turns, rewinds, previews, captures under way, retirements. */
  needed(): ReadonlySet<string>
  /** The same for one record, or whether a turn took it again since `at`: asked as it's about to go. */
  neededNow(id: string, at: number): boolean
  settlement(): Promise<SnapshotSettlement>
  /** Whether this host took the checkpoint: the turn it's for may be about to name it. One from before was handed over. */
  takenHere(id: string): boolean
  /** Removes one checkpoint for good; `allowed` is asked again with nothing between its answer and the removal's start. */
  remove(record: SnapshotRecord, allowed: () => boolean): Promise<boolean>
}

/**
 * What one rewind goes back to: a checkpoint, or a project's group of one of each repository, which is whole or no use.
 * Its age is that of the newest turn that uses it, not its files': a turn that starts where an old one ended takes that
 * one's checkpoint again.
 */
interface Point {
  id: string
  at: number
  parts: SnapshotRecord[]
  /** Why it stays; absent when it may go. */
  kept?: string
  /** Nothing will ever use it (`SnapshotRecord.unnamed`): it goes whether or not the store is over its budget. */
  spent: boolean
}
interface Plan { report: SnapshotBudgetReport; points: Point[]; uses: Map<string, number>; at: number }

/**
 * Evicting by default: Rewind reaches a turn only while its checkpoint is kept, and the newest 8 GiB keep every recent
 * turn of every conversation; preview-only, one Mac's checkpoints reached 20.6 GB, mostly of turns weeks old.
 */
const defaults: SnapshotBudgetSettings = { mode: "evict", maxBytes: 8 * 1024 ** 3 }
/**
 * How long a checkpoint whose eviction was refused (its retirement threw) waits before a pass tries it again. A pass
 * at every capture tried the same 64 refused ones each time, each with Git processes under its workspace's index lock.
 */
const REFUSED_RETRY_MS = 60 * 60_000
/** What one pass removes at most, and how many it tries; a pass that removed some schedules the next. */
const PASS_REMOVALS = 64
const PASS_ATTEMPTS = 128
/**
 * How far below its budget a pass that finds the store over brings it, so the next few hundred checkpoints need none:
 * brought to the budget exactly, every capture put it over again and ran a pass of its own.
 */
const HEADROOM = 1 / 16
/** How long a store that's over with nothing that can go waits for its next look, unless its settings change. */
const REST_MS = 60 * 60_000
/** How long after a settled turn a pass looks: turns settle in bursts. */
const SETTLED_PASS_MS = 60_000
/**
 * How soon a pass follows one that removed some while the store is still over its budget. A minute, as after a settled
 * turn, left 64 checkpoints a minute: on 2026-12-01 one Mac's 11,194 over the budget, about a megabyte each, would
 * have taken three and a half hours of the host running, and none went until a turn settled or an hour had passed.
 */
const DRAIN_PASS_MS = 5_000
/** While a store is brought under its budget, what went is logged this often, and once it's done. */
const DRAIN_LOG_MS = 5 * 60_000

/** One payload budget over all conversations/repositories in this host profile. */
export class SnapshotBudget {
  readonly store = "snapshots"
  readonly #deps: Deps
  #settings: SnapshotBudgetSettings = { ...defaults }
  #load: Promise<void> | undefined
  #configuring = 0
  #untracked = new Map<string, number>()
  #inventoryKnown = false
  #legacyBytes = new Map<string, number>()
  #writes: Promise<void> = Promise.resolve()
  #pass: Promise<SnapshotBudgetReport> | undefined
  #reservedBytes = 0
  #closed = false
  #timer: NodeJS.Timeout | undefined
  #timerAt = 0
  /** What the passes bringing the store under its budget removed so far, and when that was last logged. */
  #drained: { removed: number; bytes: number; passes: number; since: number; logged: number; reserved: number } | undefined
  /** When each checkpoint's eviction was last refused. */
  #refused = new Map<string, number>()
  /** No turn or capture starts a pass before then: the last one found the store over its budget and nothing to free. */
  #restUntil = 0
  /** Whether the store was over its budget as the last checkpoint was saved, so the log says when that changes. */
  #over = false
  constructor(deps: Deps) { this.#deps = deps }
  async settings(): Promise<SnapshotBudgetSettings> {
    this.#load ??= (async () => {
      const text = await readFile(join(this.#deps.root, "budget.json"), "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error })
      this.#settings = text === null ? { ...defaults } : SnapshotBudgetSettingsSchema.parse(JSON.parse(text))
    })()
    await this.#load
    return { ...this.#settings }
  }
  configure(value: SnapshotBudgetSettings): Promise<void> {
    const next = SnapshotBudgetSettingsSchema.parse(value)
    this.#configuring++
    const write = this.#writes.then(async () => {
      await this.settings()
      await this.#pass
      if (next.mode === "evict") await this.#inventory()
      await writeFileAtomically(join(this.#deps.root, "budget.json"), JSON.stringify(next), { mode: 0o600 })
      this.#settings = next
      this.#restUntil = 0
    }).finally(() => { this.#configuring-- })
    this.#writes = write.catch(() => undefined)
    return write
  }
  /**
   * What the store's folder holds besides its records. A capture being taken is one of those: its files come and go as
   * they're counted, which failed the whole pass ("Rewind eviction is unavailable") while turns were starting.
   */
  async #inventory(): Promise<void> {
    try {
    const records = this.#deps.records(), known = new Set(records.map(row => row.id)), untracked = new Map<string, number>()
    for (const entry of await readdir(this.#deps.root, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error("Linked checkpoint storage needs review before budget enforcement.")
      if (entry.isFile()) {
        if (!["snapshots.sqlite", "snapshots.sqlite-wal", "snapshots.sqlite-shm", "budget.json"].includes(entry.name) && !/^budget\.json\..+\.tmp$/.test(entry.name)) untracked.set(entry.name, await snapshotPayloadBytes(join(this.#deps.root, entry.name), true))
        continue
      }
      if (!entry.isDirectory()) throw new Error("Unknown checkpoint storage needs review before budget enforcement.")
      if (known.has(entry.name) || (entry.name.startsWith(".budget-retiring-") && known.has(entry.name.slice(17)))) continue
      untracked.set(entry.name, await snapshotPayloadBytes(join(this.#deps.root, entry.name), true))
    }
    const legacy = new Map<string, number>()
    for (const record of records) if (!record.storage) legacy.set(record.id, await snapshotPayloadBytes(join(this.#deps.root, record.id)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return 0; throw error }))
    this.#legacyBytes = legacy; this.#untracked = untracked; this.#inventoryKnown = true
    } catch (error) { this.#inventoryKnown = false; throw error }
  }
  #untrackedBytes(except?: string): number {
    let sum = 0
    for (const [id, bytes] of this.#untracked) if (id !== except && !this.#deps.record(id)) sum += bytes
    return sum
  }
  /** What the records count against the budget. */
  #recordBytes(): number {
    let sum = 0
    for (const row of this.#deps.records()) sum += row.storage?.bytes ?? this.#legacyBytes.get(row.id) ?? 0
    return sum
  }
  #bytes(except?: string): number {
    return this.#recordBytes() + this.#untrackedBytes(except)
  }
  /**
   * Why a point stays, or undefined when it may go. Age decides among those that may; a conversation's open question,
   * a turn running beside it or in a folder above it keeps only the points that conversation or turn still needs.
   */
  #kept(point: Point, proof: SnapshotSettlement, needed: ReadonlySet<string>, unread: (scope: string) => boolean): string | undefined {
    const any = (ids: { has(id: string): boolean }) => ids.has(point.id) || point.parts.some((part) => ids.has(part.id))
    if (this.#closed || this.#configuring) return "The host is stopping."
    if (!proof.valid) return "Conversation settlement evidence is unavailable."
    if (point.parts.some((part) => !part.storage)) return "Legacy Git-backed checkpoint; retained for its repository."
    if (any(needed)) return "A running turn, rewind, preview or retirement is using this checkpoint."
    if (any(proof.held)) return "A conversation's unfinished turn can still be rewound to this checkpoint."
    if (point.parts.some((part) => unread(part.scope))) return "A conversation in this workspace couldn't be read."
    if (proof.named.has(point.id)) return undefined
    // Named by no turn. Only once every conversation says so, and never one this host took unless its turn gave it up:
    // it may be about to name it.
    if (!proof.complete) return "No turn is known to use this checkpoint, and not every conversation could be read."
    if (!point.spent && point.parts.some((part) => this.#deps.takenHere(part.id))) return "No turn is known to use this checkpoint yet."
    return undefined
  }
  /** Every rewind point there is, the ones nothing will use first, then oldest first; `uses` counts each record's points. */
  #points(proof: SnapshotSettlement): Pick<Plan, "points" | "uses"> {
    const points: Point[] = [], uses = new Map<string, number>(), needed = this.#deps.needed(), unread = overlapsScopes(proof.unread)
    const add = (id: string, parts: SnapshotRecord[]) => {
      const point: Point = { id, parts, at: Math.max(proof.named.get(id) ?? 0, ...parts.map((part) => part.createdAt)), spent: !proof.named.has(id) && parts.every((part) => part.unnamed) }
      const kept = this.#kept(point, proof, needed, unread)
      if (kept) point.kept = kept
      points.push(point)
      for (const part of parts) uses.set(part.id, (uses.get(part.id) ?? 0) + 1)
    }
    // Looked up here, not in the catalog: each look there asks SQLite whether anyone else wrote, 0.1 s for 30,000 parts.
    const all = this.#deps.records(), records = new Map(all.map((record) => [record.id, record]))
    for (const group of this.#deps.groups()) {
      const parts = group.parts.flatMap((part) => records.get(part.id) ?? [])
      if (parts.length) add(group.id, parts)
    }
    // A record of a group is a point of its own too when a turn names it: a submodule another conversation works in.
    for (const record of all) if (!uses.has(record.id) || proof.named.has(record.id)) add(record.id, [record])
    points.sort((a, b) => Number(b.spent) - Number(a.spent) || a.at - b.at || (a.id < b.id ? -1 : 1))
    return { points, uses }
  }
  async preview(): Promise<SnapshotBudgetReport> { return (await this.#plan(0)).report }
  /**
   * Settings › Maintenance's rows, one per workspace and class: `now` the oldest settled checkpoints over the budget,
   * `approve` the other settled ones (Rewind no longer reaches their turns once they go), `keep` what a running turn,
   * a rewind or unproven settlement holds.
   */
  async items(): Promise<ReclaimItem[]> {
    const report = await this.preview()
    const groups = new Map<string, ReclaimItem>()
    for (const entry of report.entries) {
      const verdict: ReclaimClass = report.settings.mode === "preview" ? "keep" : entry.selected ? "now" : entry.eligible ? "approve" : "keep"
      const key = `${entry.scope}\0${verdict}`
      const item = groups.get(key) ?? {
        id: `snapshots:${verdict}:${entry.scope}`, store: "snapshots" as const, path: entry.scope, label: `Rewind checkpoints in ${basename(entry.scope) || entry.scope}`,
        project: basename(entry.scope), parts: [], bytes: 0, class: verdict,
        reason: report.settings.mode === "preview" ? "Rewind is set to keep all checkpoints." : verdict === "now" ? "Settled turns past the rewind budget, oldest first." : verdict === "approve" ? "Settled turns; Rewind no longer reaches them once they go." : entry.reason,
      }
      item.parts!.push(join(this.#deps.root, entry.id))
      item.bytes = (item.bytes ?? 0) + entry.bytes
      item.usedAt = Math.max(item.usedAt ?? 0, entry.createdAt)
      groups.set(key, item)
    }
    // A new preview for the same workspace must never substitute other checkpoints at confirmation.
    for (const item of groups.values()) {
      if (item.class === "now") item.reviewedSet = true
      item.id += `:${createHash("sha256").update(JSON.stringify(item.parts)).digest("hex")}`
    }
    return [...groups.values()].filter((item) => (item.bytes ?? 0) > 0)
  }
  /** Evicts the checkpoints of the items asked for, each only while no conversation or work needs it. */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, ReclaimResult>> {
    const outcome = new Map<string, ReclaimResult>()
    const settingsAtStart = this.#settings
    const { report, at } = await this.#plan(0)
    const entries = new Map(report.entries.map(entry => [entry.id, entry]))
    for (const item of items) {
      if (report.settings.mode !== "evict") { outcome.set(item.id, "Rewind is set to keep all checkpoints."); continue }
      if (item.class === "keep" || (item.class === "approve" && consent === "now")) { outcome.set(item.id, item.reason); continue }
      const removed: string[] = []
      const kept: string[] = []
      let removedBytes = 0
      let keptBytes: number | null = 0
      let reason = "The budget or checkpoint use changed. Look again to review what remains."
      for (const part of item.parts ?? []) {
        const record = this.#deps.record(basename(part))
        const entry = entries.get(basename(part))
        if (!record || !entry || join(this.#deps.root, record.id) !== part) {
          kept.push(part)
          keptBytes = null
          reason = "The checkpoint set changed. Look again to check what remains."
          continue
        }
        if (entry.eligible && (consent === "approve" || entry.selected)) {
          try {
            if (await this.#deps.remove(record, () => !this.#closed && !this.#configuring && this.#settings === settingsAtStart && !this.#deps.neededNow(record.id, at))) {
              removed.push(part)
              removedBytes += entry.bytes
              continue
            }
          } catch (error) {
            hostWarn("checkpoints", "Checkpoint removal was not confirmed.", { error: error instanceof Error ? error.message : String(error) })
            reason = "Removal could not be confirmed. Look again to check what remains."
            keptBytes = null
          }
        }
        kept.push(part)
        if (keptBytes !== null) keptBytes += entry.bytes
      }
      if (!removed.length && keptBytes !== null) outcome.set(item.id, reason)
      else if (!kept.length) outcome.set(item.id, true)
      else outcome.set(item.id, new PartialReclaim(removedBytes, reason, { removed, kept, keptBytes }))
    }
    return outcome
  }
  async #plan(reservedBytes: number): Promise<Plan> {
    const settings = await this.settings()
    await this.#inventory()
    const at = Date.now(), proof = await this.#deps.settlement()
    // The list of thousands is walked a few times below; each walk takes a turn of the host's thread of its own.
    await setImmediate()
    const { points, uses } = this.#points(proof)
    await setImmediate()
    const reasons = new Map<string, string>(), selected = new Set<string>(), left = new Map(uses)
    const untrackedBytes = this.#untrackedBytes(), payloadBytes = this.#recordBytes() + untrackedBytes
    const bytesOf = (record: SnapshotRecord) => record.storage?.bytes ?? this.#legacyBytes.get(record.id) ?? 0
    let remainingBytes = payloadBytes
    for (const point of points) {
      // Kept by one of its points, a record is kept.
      if (point.kept) for (const part of point.parts) reasons.set(part.id, reasons.get(part.id) ?? point.kept)
      else if (point.spent || remainingBytes > Math.max(0, settings.maxBytes - reservedBytes)) for (const part of point.parts) {
        const others = left.get(part.id)! - 1
        left.set(part.id, others)
        if (others) continue
        selected.add(part.id)
        remainingBytes -= bytesOf(part)
      }
    }
    await setImmediate()
    const entries: SnapshotBudgetEntry[] = this.#deps.records().map(record => {
      const reason = reasons.get(record.id)
      return { id: record.id, scope: record.scope, createdAt: record.createdAt, bytes: bytesOf(record), eligible: !reason, reason: reason ?? "Settled turn, oldest first.", selected: selected.has(record.id) }
    }).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
    return { report: { settings, at, payloadBytes, untrackedBytes, inventoryKnown: this.#inventoryKnown, remainingBytes, selectedBytes: payloadBytes - remainingBytes, entries }, points, uses, at }
  }
  run(reservedBytes = 0): Promise<SnapshotBudgetReport> {
    if (!Number.isSafeInteger(reservedBytes) || reservedBytes < 0) throw new Error("Invalid checkpoint reservation.")
    this.#reservedBytes = Math.max(this.#reservedBytes, reservedBytes)
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined; this.#reservedBytes = 0 })
    return this.#pass
  }
  async #run(): Promise<SnapshotBudgetReport> {
    const started = Date.now(), reserved = this.#reservedBytes
    let plan = await this.#plan(reserved)
    if (this.#reservedBytes > reserved) plan = await this.#plan(this.#reservedBytes)
    const { report, points, uses, at } = plan
    if (report.settings.mode !== "evict" || this.#closed) return report
    const entries = new Map(report.entries.map((entry) => [entry.id, entry]))
    const over = () => this.#bytes() > Math.max(0, this.#settings.maxBytes - this.#reservedBytes)
    const allowed = (id: string) => () => !this.#closed && !this.#configuring && this.#settings.mode === "evict" && !this.#deps.neededNow(id, at)
    // Oldest point first, past any that's kept or was refused within the hour, so one that can't go never holds back the
    // rest: a pass that tried only the first selected ones retried the same failing ones every hour while the store grew
    // to 2.6 times its budget.
    let attempts = 0, slice = performance.now(), full = false
    const removed: SnapshotBudgetEntry[] = []
    for (const point of points) {
      if (this.#closed || this.#configuring || (!point.spent && !over())) break
      full = removed.length >= PASS_REMOVALS || attempts >= PASS_ATTEMPTS
      if (full) break
      // Immediate refusals can otherwise keep the host in one chain of promises for the entire pass.
      if (performance.now() - slice >= 4) {
        await setImmediate()
        slice = performance.now()
      }
      if (point.kept) continue
      // What no newer point uses goes with it.
      const own = point.parts.filter((part) => uses.get(part.id) === 1)
      const keep = (reason: string) => { for (const part of own) Object.assign(entries.get(part.id)!, { eligible: false, reason }) }
      if (own.some((part) => (this.#refused.get(part.id) ?? Number.NEGATIVE_INFINITY) > Date.now() - REFUSED_RETRY_MS)) {
        keep("Eviction was refused within the hour; retained for review.")
        continue
      }
      // Whole or not at all: one part in use keeps the others.
      if (point.parts.some((part) => this.#deps.neededNow(part.id, at))) {
        keep("A current guard changed or no more eviction is needed.")
        continue
      }
      for (const part of point.parts) uses.set(part.id, uses.get(part.id)! - 1)
      for (const part of own) {
        const entry = entries.get(part.id)!
        attempts++
        try {
          entry.removed = await this.#deps.remove(part, allowed(part.id))
          if (entry.removed) removed.push(entry)
          else { entry.eligible = false; entry.reason = "A current guard changed or no more eviction is needed." }
        }
        catch {
          this.#refused.set(part.id, Date.now())
          entry.reason = "Eviction was refused or is unconfirmed; retained for review."; entry.eligible = false
        }
      }
      if (own.length < point.parts.length && own.every((part) => entries.get(part.id)!.removed)) await this.#deps.forgetGroup(point.id)
    }
    while (!this.#closed && await this.#deps.sweepGroups());
    report.remainingBytes = this.#bytes()
    // It stopped at what one pass may do: the next soon, until the store is under and nothing more can go.
    const draining = removed.length > 0 && (full || over())
    // Over its budget with nothing to free: what's kept settles in its own time, so no turn asks again for a while.
    this.#restUntil = !removed.length && report.remainingBytes > this.#settings.maxBytes ? Date.now() + REST_MS : 0
    if (draining) this.#schedule(DRAIN_PASS_MS)
    this.#tally(report, removed, draining, started)
    return report
  }
  /** One line for the passes that bring a store under its budget: every few minutes while they run, and when done. */
  #tally(report: SnapshotBudgetReport, removed: readonly SnapshotBudgetEntry[], draining: boolean, started: number): void {
    if (removed.length) {
      const drained = this.#drained ??= { removed: 0, bytes: 0, passes: 0, since: started, logged: started, reserved: this.#reservedBytes }
      drained.removed += removed.length; drained.passes++
      for (const row of removed) drained.bytes += row.bytes
    }
    const drained = this.#drained
    if (!drained || (draining && Date.now() - drained.logged < DRAIN_LOG_MS)) return
    // Done but still over: what the guards keep (running turns, unproven settlement, legacy checkpoints).
    const kept = !draining && report.remainingBytes > this.#settings.maxBytes ? report.entries.filter(row => !row.removed && !row.eligible) : []
    hostLog("checkpoints", draining ? "evicting rewind checkpoints over the budget" : "rewind checkpoints evicted", {
      removed: drained.removed, freed: drained.bytes, passes: drained.passes, left: report.remainingBytes, budget: this.#settings.maxBytes,
      ...(kept.length && { kept: kept.length, keptBytes: kept.reduce((sum, row) => sum + row.bytes, 0) }),
      ms: Date.now() - drained.since,
    })
    drained.logged = Date.now()
    if (!draining) this.#drained = undefined
  }
  /** Whether a pass is worth running: the store is over its budget, and the last one didn't just find nothing to free. */
  async #due(): Promise<boolean> {
    if ((await this.settings()).mode !== "evict" || this.#closed || Date.now() < this.#restUntil) return false
    if (!this.#inventoryKnown) await this.#inventory()
    return this.#bytes() > this.#settings.maxBytes
  }
  #headroom(): number {
    return Math.floor(this.#settings.maxBytes * HEADROOM)
  }
  /** Eviction is best effort. Missing evidence or overage never denies a new rewind point. */
  async prepareCapture(additionalBytes: number): Promise<void> {
    try {
      if (await this.#due()) await this.run(Math.min(additionalBytes, this.#headroom()))
    } catch (error) {
      // The next regular look tries again; the captures until then would fail the same way.
      this.#restUntil = Date.now() + REST_MS
      hostWarn("checkpoints", "Rewind eviction is unavailable; retaining the new checkpoint over budget.", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  /** The regular look (`deps.jobs`): a pass while the store is over its budget, and what nothing uses goes either way. */
  async maintain(): Promise<void> {
    if ((await this.settings()).mode !== "evict" || this.#closed) return
    await this.#inventory()
    await this.run(this.#bytes() > this.#settings.maxBytes ? this.#headroom() : 0)
  }
  /** Advisory at publication, including concurrent captures and retained unknown payload. */
  withinTarget(additionalBytes: number, currentId: string): boolean {
    return this.#settings.mode !== "evict" || (this.#inventoryKnown && this.#deps.records().every(row => Boolean(row.storage) || this.#legacyBytes.has(row.id)) &&
      this.#bytes(currentId) + additionalBytes <= this.#settings.maxBytes)
  }
  /** A checkpoint is being saved: the log says when the store goes over its budget and when it's back, not at each one. */
  saving(bytes: number, id: string): void {
    // Before its folder is first counted, whether it's over isn't known.
    const over = this.#inventoryKnown && !this.withinTarget(bytes, id)
    if (over === this.#over) return
    this.#over = over
    const figures = { bytes: this.#bytes(id) + bytes, budget: this.#settings.maxBytes }
    if (over) hostWarn("checkpoints", "rewind storage is over its budget; new checkpoints are still saved", figures)
    else hostLog("checkpoints", "rewind storage is within its budget again", figures)
  }
  /** A turn settled: while the store is over its budget, a pass a minute later, unless one is due sooner. */
  changed(): void { if (!this.#timer) this.#schedule(SETTLED_PASS_MS) }
  #schedule(afterMs: number): void {
    if (this.#closed || (this.#timer && this.#timerAt <= Date.now() + afterMs)) return
    clearTimeout(this.#timer)
    this.#timerAt = Date.now() + afterMs
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      // While it's being brought under, on with what the first pass set out to free.
      const drained = this.#drained
      const next = drained ? this.settings().then(settings => settings.mode === "evict" ? this.run(drained.reserved) : undefined)
        : this.#due().then(due => due ? this.run(this.#headroom()) : undefined)
      void next.catch(() => undefined)
    }, afterMs)
    this.#timer.unref()
  }
  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#timer = undefined }
}

/**
 * Compare a catalog with one reading of the active workspaces. Each check walks the folder's parents
 * once. Taking relative paths between every pair repeatedly dominated eviction on a busy host.
 */
export function overlapsScopes(scopes: readonly string[]): (scope: string) => boolean {
  if (!scopes.length) return () => false
  const key = (scope: string) => sep === "/" ? resolve(scope) : resolve(scope).toLowerCase()
  const active = new Set(scopes.map(key))
  const ancestors = new Set<string>()
  for (let scope of active) {
    while (!ancestors.has(scope)) {
      ancestors.add(scope)
      scope = dirname(scope)
    }
  }
  return (path) => {
    let scope = key(path)
    if (ancestors.has(scope)) return true
    for (;;) {
      const parent = dirname(scope)
      if (scope === parent) return false
      if (active.has(parent)) return true
      scope = parent
    }
  }
}
