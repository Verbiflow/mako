import { readFile, readdir } from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"
import { setImmediate } from "node:timers/promises"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostLog, hostWarn } from "../base/host-log.js"
import { SnapshotBudgetSettingsSchema, type SnapshotBudgetEntry, type SnapshotBudgetReport, type SnapshotBudgetSettings, type SnapshotSettlement } from "../contracts/snapshot-budget.js"
import { snapshotPayloadBytes } from "./snapshot-git.js"
import type { SnapshotRecord } from "./snapshot-retention.js"
import type { ReclaimClass, ReclaimItem } from "../contracts/storage.js"

interface Deps {
  root: string
  /** Every record, from the catalog's copy: asked many times a pass, so it parses nothing. */
  records(): readonly SnapshotRecord[]
  record(id: string): SnapshotRecord | undefined
  /** Includes running turns, preview leases, pending restores and retirement intents. */
  protectedIds(): ReadonlySet<string>
  settlement(): SnapshotSettlement | Promise<SnapshotSettlement>
  expand(ids: readonly string[]): Set<string>
  /** Revalidates the same record, live holds and journal evidence under its existing repository lock. */
  remove(record: SnapshotRecord, authorised: () => Promise<boolean>, enabled: () => boolean): Promise<boolean>
}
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
  #drained: { removed: number; bytes: number; passes: number; since: number; logged: number } | undefined
  /** When each checkpoint's eviction was last refused. */
  #refused = new Map<string, number>()
  /** Whether each workspace is blocked, by the settlement evidence that says so: each pass asks it of every record. */
  #blocked = new WeakMap<SnapshotSettlement, (scope: string) => boolean>()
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
  #scopeBlocked(proof: SnapshotSettlement, scope: string): boolean {
    let blocked = this.#blocked.get(proof)
    if (!blocked) {
      blocked = overlapsScopes(proof.blockedScopes)
      this.#blocked.set(proof, blocked)
    }
    return blocked(scope)
  }
  #eligible(record: SnapshotRecord, proof: SnapshotSettlement, settled: ReadonlySet<string>, held: ReadonlySet<string>): string | undefined {
    if (this.#closed || this.#configuring) return "The host is stopping."
    if (!proof.valid) return "Conversation settlement evidence is unavailable."
    if (!record.storage) return "Legacy Git-backed checkpoint; retained for its repository."
    if (!settled.has(record.id)) return "No settled owning turn is proven."
    if (held.has(record.id)) return "An active turn, rewind, preview or retirement holds this checkpoint."
    if (this.#scopeBlocked(proof, record.scope)) return "A conversation in this workspace has pending or active work."
    return undefined
  }
  preview(): Promise<SnapshotBudgetReport> { return this.#plan(0) }
  /**
   * Settings › Maintenance's rows, one per workspace and class: `now` the oldest settled checkpoints over the budget,
   * `approve` the other settled ones (Rewind no longer reaches their turns once they go), `keep` what a running turn,
   * a rewind or unproven settlement holds.
   */
  async items(): Promise<ReclaimItem[]> {
    const report = await this.preview()
    const groups = new Map<string, ReclaimItem>()
    for (const entry of report.entries) {
      const verdict: ReclaimClass = entry.selected ? "now" : entry.eligible ? "approve" : "keep"
      const key = `${entry.scope}\0${verdict}`
      const item = groups.get(key) ?? {
        id: `snapshots:${verdict}:${entry.scope}`, store: "snapshots" as const, path: entry.scope, label: `Rewind checkpoints in ${basename(entry.scope) || entry.scope}`,
        project: basename(entry.scope), parts: [], bytes: 0, class: verdict,
        reason: verdict === "now" ? "Settled turns past the rewind budget, oldest first." : verdict === "approve" ? "Settled turns; Rewind no longer reaches them once they go." : entry.reason,
      }
      item.parts!.push(join(this.#deps.root, entry.id))
      item.bytes = (item.bytes ?? 0) + entry.bytes
      item.usedAt = Math.max(item.usedAt ?? 0, entry.createdAt)
      groups.set(key, item)
    }
    return [...groups.values()].filter((item) => (item.bytes ?? 0) > 0)
  }
  /** Evicts the checkpoints of the items asked for, each only while it is still settled and nothing holds it. */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    for (const item of items) {
      if (item.class === "keep" || (item.class === "approve" && consent === "now")) { outcome.set(item.id, item.reason); continue }
      let removed = 0
      for (const part of item.parts ?? []) {
        const record = this.#deps.record(basename(part))
        if (!record || join(this.#deps.root, record.id) !== part) continue
        const authorised = async () => {
          const proof = await this.#deps.settlement()
          return !this.#eligible(record, proof, this.#deps.expand(proof.settledIds), this.#deps.protectedIds())
        }
        try {
          if (await this.#deps.remove(record, authorised, () => !this.#closed && !this.#configuring)) removed++
        } catch (error) { hostWarn("checkpoints", "A checkpoint asked to be freed was kept.", { error: error instanceof Error ? error.message : String(error) }) }
      }
      outcome.set(item.id, removed ? true : "A running turn, a rewind or unproven settlement holds these checkpoints.")
    }
    return outcome
  }
  async #plan(reservedBytes: number): Promise<SnapshotBudgetReport> {
    const settings = await this.settings()
    await this.#inventory()
    const records = this.#deps.records(), proof = await this.#deps.settlement()
    const settled = this.#deps.expand(proof.settledIds), held = this.#deps.protectedIds()
    const entries: SnapshotBudgetEntry[] = records.map(record => {
      const reason = this.#eligible(record, proof, settled, held)
      return { id: record.id, scope: record.scope, createdAt: record.createdAt, bytes: record.storage?.bytes ?? this.#legacyBytes.get(record.id) ?? 0, eligible: !reason, reason: reason ?? "Settled turn, oldest first.", selected: false }
    }).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const untrackedBytes = this.#untrackedBytes(), payloadBytes = untrackedBytes + entries.reduce((sum, row) => sum + row.bytes, 0)
    let remainingBytes = payloadBytes, selectedBytes = 0
    for (const entry of entries) {
      if (remainingBytes <= Math.max(0, settings.maxBytes - reservedBytes)) break
      if (!entry.eligible) continue
      entry.selected = true; selectedBytes += entry.bytes; remainingBytes -= entry.bytes
    }
    return { settings, at: Date.now(), payloadBytes, untrackedBytes, inventoryKnown: this.#inventoryKnown, remainingBytes, selectedBytes, entries }
  }
  run(reservedBytes = 0): Promise<SnapshotBudgetReport> {
    if (!Number.isSafeInteger(reservedBytes) || reservedBytes < 0) throw new Error("Invalid checkpoint reservation.")
    this.#reservedBytes = Math.max(this.#reservedBytes, reservedBytes)
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined; this.#reservedBytes = 0 })
    return this.#pass
  }
  async #run(): Promise<SnapshotBudgetReport> {
    const started = Date.now(), reserved = this.#reservedBytes
    let report = await this.#plan(reserved)
    if (this.#reservedBytes > reserved) report = await this.#plan(this.#reservedBytes)
    if (report.settings.mode !== "evict" || this.#closed) return report
    // Oldest eligible first, past any a guard keeps or that was refused within the hour, so one that can't go never
    // holds back the rest: a pass that tried only the first selected ones retried the same failing ones every hour while
    // the store grew to 2.6 times its budget. A running total of what's left, not a fresh sum per attempt.
    let remaining = report.payloadBytes
    const over = () => remaining > Math.max(0, this.#settings.maxBytes - this.#reservedBytes)
    let removedCount = 0, attempts = 0, slice = performance.now()
    for (const entry of report.entries.filter(row => row.eligible)) {
      if (removedCount >= PASS_REMOVALS || attempts >= PASS_ATTEMPTS || !over()) break
      // Immediate refusals can otherwise keep the host in one chain of promises for the entire pass.
      if (performance.now() - slice >= 4) {
        await setImmediate()
        slice = performance.now()
      }
      if (this.#closed || this.#configuring) break
      const record = this.#deps.record(entry.id)
      if (!record) continue
      if ((this.#refused.get(entry.id) ?? Number.NEGATIVE_INFINITY) > Date.now() - REFUSED_RETRY_MS) {
        entry.reason = "Eviction was refused within the hour; retained for review."; entry.eligible = false
        continue
      }
      attempts++
      entry.selected = true
      const authorised = async () => {
        const proof = await this.#deps.settlement()
        return this.#settings.mode === "evict" && !this.#configuring && !this.#eligible(record, proof, this.#deps.expand(proof.settledIds), this.#deps.protectedIds()) &&
          this.#recordBytes() + this.#untrackedBytes() > Math.max(0, this.#settings.maxBytes - this.#reservedBytes)
      }
      try {
        entry.removed = await this.#deps.remove(record, authorised, () => !this.#closed && !this.#configuring && this.#settings.mode === "evict")
        if (entry.removed) { removedCount++; remaining -= entry.bytes }
        else { entry.eligible = false; entry.reason = "A current guard changed or no more eviction is needed." }
      }
      catch {
        this.#refused.set(entry.id, Date.now())
        entry.reason = "Eviction was refused or is unconfirmed; retained for review."; entry.eligible = false
      }
    }
    report.remainingBytes = this.#recordBytes() + this.#untrackedBytes()
    const removed = report.entries.filter(row => row.removed)
    // Still over with some gone: the next pass soon, until it's under or nothing more can go.
    const draining = report.remainingBytes > this.#settings.maxBytes && removed.length > 0
    if (draining) this.#schedule(DRAIN_PASS_MS)
    this.#tally(report, removed, draining, started)
    return report
  }
  /** One line for the passes that bring a store under its budget: every few minutes while they run, and when done. */
  #tally(report: SnapshotBudgetReport, removed: readonly SnapshotBudgetEntry[], draining: boolean, started: number): void {
    if (removed.length) {
      const drained = this.#drained ??= { removed: 0, bytes: 0, passes: 0, since: started, logged: started }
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
  /** Eviction is best effort. Missing evidence or overage never denies a new rewind point. */
  async prepareCapture(additionalBytes: number): Promise<void> {
    try {
      if ((await this.settings()).mode === "evict" && !this.#closed && !this.withinTarget(additionalBytes, "")) await this.run(additionalBytes)
    } catch {
      hostWarn("checkpoints", "Rewind eviction is unavailable; retaining the new checkpoint over budget.")
    }
  }
  /** Advisory at publication, including concurrent captures and retained unknown payload. */
  withinTarget(additionalBytes: number, currentId: string): boolean {
    return this.#settings.mode !== "evict" || (this.#inventoryKnown && this.#deps.records().every(row => Boolean(row.storage) || this.#legacyBytes.has(row.id)) &&
      this.#recordBytes() + this.#untrackedBytes(currentId) + additionalBytes <= this.#settings.maxBytes)
  }
  /** A turn settled: a pass a minute later, unless one is due sooner. */
  changed(): void { this.#schedule(SETTLED_PASS_MS) }
  #schedule(afterMs: number): void {
    if (this.#closed || (this.#timer && this.#timerAt <= Date.now() + afterMs)) return
    clearTimeout(this.#timer)
    this.#timerAt = Date.now() + afterMs
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.settings().then(settings => settings.mode === "evict" ? this.run() : undefined).catch(() => undefined)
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
