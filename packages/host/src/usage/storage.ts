import { ReaderEvidence } from "../base/worker-evidence.js"
import { hostCommand } from "../base/host-command.js"
import { basename, dirname, join } from "node:path"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { HostJobs } from "../base/host-jobs.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { nodePlatform } from "../base/platform.js"
import { workerLimits } from "../base/worker-limits.js"
import type { ProcessPlatform } from "../contracts/platform.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import {
  storageLowBytes,
  STORAGE_LOW_BYTES,
  PartialReclaim,
  type ReclaimResult,
  type ReclaimItem,
  type ReclaimOutcome,
  type ReclaimPlan,
  type ReclaimStore,
  type StorageBudgetSettings,
  type StorageCollection,
  type StoragePart,
  type StorageReport,
} from "../contracts/storage.js"
import { computerWordsFor, localComputerWords, type ComputerWords } from "@mako/protocol/computer-words"
import { diskNoticeBytes, diskNoticeWords, type ThreadFootprint } from "../contracts/thread-footprint.js"
import { diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { mkdir, readdir, readFile, statfs } = diskFiles
const run = hostCommand

/** Collectors run this often, the first a while after the host starts, so a start's own work goes first. */
const COLLECT_EVERY_MS = 6 * 60 * 60_000
const FIRST_COLLECT_MS = 10 * 60_000
const DISK_EVERY_MS = 10 * 60_000
/** Recheck eligibility at the cold stores' hourly cadence while the disk stays low. */
const RECLAIM_EVERY_MS = 60 * 60_000
/** Once warned, free space must climb this far over the line before Mako warns again. */
const REARM_BYTES = 2 * 1024 ** 3
/** Free space must climb back past this share of the step last noticed before that step is noticed again. */
const DISK_NOTICE_REARM = 1.25
const DiskNoticeSchema = z.lazy(() => z.object({ version: z.literal(1), step: z.number().nonnegative() }).strict())
/** A part smaller than this is counted under the rest. */
const SHOWN_BYTES = 50 * 1024 ** 2
const MEASURE_TIMEOUT_MS = 5 * 60_000
/** A walk (`storage-measure-worker.ts`) that doesn't answer this long after its own deadline is ended. */
const WALK_GRACE_MS = 30_000
const PartialOutputSchema = z.lazy(() => z.object({ stdout: z.string().min(1) }))
const WalkedSchema = z.lazy(() => z.union([
  z.object({ ok: z.literal(true), total: z.number(), entries: z.array(z.tuple([z.string(), z.number()])), partial: z.boolean(), timedOut: z.boolean() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]))
const BudgetSchema = z.lazy(() => z.object({ autoFree: z.boolean() }).strict())
/** A folder's measured size stands this long: a preview opened twice in a row measures once. */
const SIZE_FRESH_MS = 30 * 60_000
/** How many removals Settings › Maintenance lists. */
const KEPT_OUTCOMES = 8

/** What each of Mako's folders holds, by its name under its root; one not named here is listed by its name. */
const KNOWN = new Map([
  ["cursor-sdk", {
    label: "Cursor agents",
    detail: "Each Cursor agent's conversation as Cursor's SDK keeps it. The SDK saves the whole conversation again after every step and deletes none of those copies; once an agent has been idle for half an hour, Mako keeps only the newest. An agent whose Thread ended (archived, a Fin that finished, or quiet for as long as worktrees are kept) goes once Mako's session records hold it, and comes back from them with the Thread's next message.",
  }],
  ["records", {
    label: "Session records",
    detail: "Every version of every session, compressed and shared between versions, so a conversation reads as it was at any turn and syncs. After each sync pass, what a deleted session alone used is removed, and a pack is rewritten once a fifth of it is no longer used.",
  }],
  ["worktrees", { label: "Thread worktrees", detail: "Checkouts of Threads on their own branch. Ignored files and installed packages can keep a checkout here after its quiet period." }],
  ["thread-data", { label: "Thread data and scratch", detail: "What agents keep for each Thread. Mako removes none of it by itself unless you turn that on in \"Thread scratch and Fins' data\": then scratch goes some quiet days after its Thread finishes, or once it's archived, and over its budget (5% of the disk, 10 to 64 GB) the longest quiet Threads' goes first." }],
  ["archive", { label: "Archived Threads", detail: "What an archived Thread kept, to bring it back." }],
  ["transcripts", { label: "Transcripts", detail: "Readable copies of sessions, written for agents to read." }],
  ["views", { label: "Views", detail: "Prepared views of sessions, made again when needed." }],
  ["catalogs", { label: "Catalogs", detail: "Each harness's list of sessions, made again when needed." }],
  ["attribution", { label: "Line attribution", detail: "Who wrote each changed line, for moves and Undo." }],
  ["conversations", { label: "Conversation journals", detail: "Each conversation's journal; a closed one is compacted." }],
  ["workspace-snapshots", { label: "Rewind snapshots", detail: "Files as they were before each turn, for Rewind. The newest 8 GB are kept; older settled turns' go first." }],
  ["updates", { label: "Update builds", detail: "The copies of the source Mako builds its updates from, and the last build. A copy no build has used for two weeks goes; the next build from it makes it again." }],
  ["logs", { label: "Logs", detail: "The host's and sync's logs." }],
])

/** A harness session whose Thread ended, as the catalog lists it. */
export interface EndedSession {
  nativeId: string
  path: string
}

/**
 * What a collector is told of Mako's Threads and records, so it can take an ended Thread's session out of its
 * harness's store: the session comes back from Mako's records with the Thread's next message (`restoringResume`).
 */
export interface CollectContext {
  /** Sessions whose Thread ended (archived, a Fin closed as finished, or finished). */
  ended(provider: string): EndedSession[]
  /** Read again before removal because taking the Session into records can take time. */
  hotDays(): Promise<number>
  /** Takes the session at `path` into Mako's records now (`SessionCatalog.hold`); true once they hold it. */
  hold(path: string): Promise<boolean>
}

/** A harness's collector of what it leaves in a folder of Mako's user root, which `MakoStorage` schedules and shows. */
export interface HarnessStorage {
  readonly provider: string
  /** The folder it frees, by its name under the user root (`StoragePart.id`). */
  readonly part: string
  collect(trigger: StorageCollection["trigger"], context?: CollectContext): Promise<StorageCollection>
  collecting(): boolean
  last(): StorageCollection | undefined
}

/**
 * A store of Mako's whose folders belong to Threads, projects or turns, and which knows when each is expendable
 * (`ReclaimClass`). Its `reclaim` looks at each item again before removing it and keeps what no longer qualifies.
 */
export interface StorageReclaimer {
  readonly store: ReclaimStore
  /**
   * Whether an item of its store is this reclaimer's, where two share one (the cold tier's worktrees and its records):
   * an item goes to the first of its store that owns it, and one without `owns` takes any.
   */
  owns?(item: ReclaimItem): boolean
  items(): Promise<ReclaimItem[]>
  reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, ReclaimResult>>
}

// A checkpoint probe cannot clear a Git, ignored-file or consent blocker.
// Keep the ordinary action and count its bytes once. If inspection failed or
// the registry changed between reads, never fall back to a cold removal.
function checkoutPlan(previews: ReclaimItem[]): ReclaimItem[] {
  const checkouts = new Map(previews.filter(item => item.store === "worktrees").map(item => [item.path, item]))
  return previews.filter(item => {
    if (item.store !== "cold" || item.id !== `cold:${item.path}`) return true
    const row = checkouts.get(item.path)
    if (row && row.thread !== item.thread) {
      row.class = "keep"
      row.reason = "The checkout's ownership changed."
    } else if (row?.class === "now" && item.class === "keep") {
      row.class = "keep"
      row.reason = item.reason
    }
    return false
  })
}

interface Relationships {
  checkout?(path: string): string | undefined
  parent(thread: string): string | undefined
  title(thread: string): string | undefined
}

/** Read each edge once per preview, including ancestors without folders. Broken cycles stay ungrouped. */
function groupFamilies(items: ReclaimItem[], edges: Relationships): void {
  const families = new Map<string, ReclaimItem["family"]>()
  const titles = new Map(items.filter(item => item.thread).map(item => [item.thread, item.label]))
  for (const item of items) {
    if (item.store !== "snapshots" || item.thread) continue
    const thread = edges.checkout?.(item.path)
    if (!thread) continue
    item.thread = thread
    item.label = [item.label, edges.title(thread) ?? `Thread ${thread.slice(0, 8)}`].join(" · ")
  }
  for (const item of items) {
    if (!item.thread) continue
    let thread = item.thread
    const path = new Set<string>()
    while (!families.has(thread) && !path.has(thread)) {
      path.add(thread)
      const parent = edges.parent(thread)
      if (!parent) {
        families.set(thread, { thread, title: titles.get(thread) ?? edges.title(thread) ?? `Thread ${thread.slice(0, 8)}` })
        break
      }
      thread = parent
    }
    const family = families.get(thread)
    for (const id of path) families.set(id, family)
    if (family) item.family = family
  }
}

interface StorageDeps {
  tidy?: { report?: StorageReport["tidy"]; refresh(): Promise<void> }
  relationships?: () => Relationships
  /** `~/.mako` and the app's data folder: every part is a folder at the top of one. */
  roots: readonly string[]
  collectors: () => readonly HarnessStorage[]
  /** Mako's Threads and records, for a collector that takes an ended Thread's session out of its harness's store. */
  context?: CollectContext
  /** The stores whose folders Settings › Maintenance previews and removes, and the low-disk pass frees. */
  reclaimers?: () => readonly StorageReclaimer[]
  /** Where the person's low-disk switch is kept. */
  budgetFile?: string
  /** Every Thread's scratch against its budget, as its last pass measured it. */
  scratch?: () => StorageReport["scratch"]
  /** Each Thread's own footprint as last measured, biggest first, for the notices to name. */
  threads?: () => Promise<readonly ThreadFootprint[]>
  /** Where the step of free space last noticed is kept, so a restart doesn't notice it again. */
  noticesFile?: string
  emit: (event: HostEvent) => void
  /** The system Mako measures and words its notices for: `du` where there is one, a walk on a worker on Windows. */
  platform?: ProcessPlatform
  /** Test hooks. */
  measure?: (root: string) => Promise<Map<string, number>>
  measureFolder?: (path: string) => Promise<number | null>
  disk?: (path: string) => Promise<{ freeBytes: number; totalBytes: number }>
}

/**
 * What Mako keeps on this Mac (Settings › Maintenance): each folder at the top
 * of its roots, measured by `du` in its own process (a walk on a worker on
 * Windows, which has no `du`), and the harnesses'
 * collectors, run every six hours, when the person asks, and when the disk
 * runs low; and each store's folders that belong to Threads, projects or
 * turns (`StorageReclaimer`), previewed by how expendable they are and removed
 * when the person chooses, or, the expendable ones, when the disk runs low.
 */
export class MakoStorage {
  readonly #deps: StorageDeps
  #parts: StoragePart[] = []
  #at: string | null = null
  #disk: StorageReport["disk"] = null
  #measuring: Promise<void> | undefined
  #collecting: Promise<StorageCollection[]> | undefined
  #lastLowPass: number | undefined
  #plan: ReclaimPlan | null = null
  #planning: Promise<ReclaimPlan> | undefined
  #reclaiming: Promise<void> | undefined
  #reclaims: ReclaimOutcome[] = []
  #budget: StorageBudgetSettings = { autoFree: true }
  /** The step of free space last noticed (`diskNoticeBytes` and its halvings); 0 for none; read once. */
  #noticed: number | undefined
  readonly #sizes = new Map<string, { bytes: number | null; at: number }>()

  constructor(deps: StorageDeps) {
    this.#deps = deps
  }

  schedule(jobs: Pick<HostJobs, "every">): () => void {
    const stopCollecting = jobs.every("collect what harnesses leave behind", COLLECT_EVERY_MS, async () => {
      await this.collect("scheduled")
    }, { firstAfterMs: FIRST_COLLECT_MS })
    const stopWatching = jobs.every("watch the disk's free space", DISK_EVERY_MS, () => this.watch(), { firstAfterMs: FIRST_COLLECT_MS })
    return () => {
      stopCollecting()
      stopWatching()
    }
  }

  report(): StorageReport {
    const collectors = this.#deps.collectors(), scratch = this.#deps.scratch?.()
    return {
      ...(this.#deps.tidy?.report && { tidy: this.#deps.tidy.report }),
      at: this.#at,
      disk: this.#disk,
      lowBytes: this.#disk ? storageLowBytes(this.#disk.totalBytes) : STORAGE_LOW_BYTES,
      parts: this.#parts,
      collections: collectors.flatMap((collector) => collector.last() ?? []).sort((a, b) => b.at.localeCompare(a.at)),
      measuring: this.#measuring !== undefined,
      collecting: this.#collecting !== undefined || collectors.some((collector) => collector.collecting()),
      plan: this.#plan,
      planning: this.#planning !== undefined,
      reclaiming: this.#reclaiming !== undefined,
      reclaims: this.#reclaims,
      budget: this.#budget,
      ...(scratch && { scratch }),
    }
  }

  /** The person's low-disk switch, read once; unreadable reads as on, the default. */
  async budget(): Promise<StorageBudgetSettings> {
    const file = this.#deps.budgetFile
    if (!file) return this.#budget
    const text = await readFile(file, "utf8").catch(() => null)
    const parsed = text === null ? null : BudgetSchema.safeParse(JSON.parse(text))
    this.#budget = parsed?.success ? parsed.data : { autoFree: true }
    return this.#budget
  }

  async configureBudget(value: StorageBudgetSettings): Promise<StorageReport> {
    const settings = BudgetSchema.parse(value)
    const file = this.#deps.budgetFile
    if (file) {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFileAtomically(file, JSON.stringify(settings), { mode: 0o600 })
    }
    this.#budget = settings
    return this.report()
  }

  /** What each store could give back, each item measured; one preview at a time, which a second asker joins. */
  plan(): Promise<ReclaimPlan> {
    this.#planning ??= this.#makePlan().finally(() => {
      this.#planning = undefined
    })
    return this.#planning
  }

  async #makePlan(): Promise<ReclaimPlan> {
    const started = performance.now()
    await this.#deps.tidy?.refresh().catch(error => hostWarn("storage", "Thread estimates unavailable", { error: errorMessage({ error }) }))
    const previews: ReclaimItem[] = []
    const reclaimers = this.#deps.reclaimers?.() ?? []
    for (const reclaimer of reclaimers) {
      try {
        previews.push(...await reclaimer.items())
      } catch (error) {
        hostWarn("storage", "a store could not be previewed", { store: reclaimer.store, error: errorMessage({ error }) })
      }
    }
    const items = reclaimers.some(store => store.store === "worktrees") ? checkoutPlan(previews) : previews
    if (this.#deps.relationships) groupFamilies(items, this.#deps.relationships())
    for (const item of items) if (item.bytes === null) await this.#size(item)
    items.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    this.#plan = { at: new Date().toISOString(), items }
    hostLog("storage", "previewed", {
      items: items.length, now: classBytes(items, "now"), approve: classBytes(items, "approve"), keep: classBytes(items, "keep"), ms: Math.round(performance.now() - started),
    })
    return this.#plan
  }

  async #size(item: ReclaimItem): Promise<void> {
    const paths = item.parts ?? [item.path]
    if (!paths.length) return
    let at = Date.now()
    let cached = false
    let total = 0
    for (const path of paths) {
      const held = this.#sizes.get(path)
      let bytes = held && Date.now() - held.at < SIZE_FRESH_MS ? held.bytes : undefined
      if (bytes === undefined) {
        bytes = await (this.#deps.measureFolder ?? ((folder) => measureFolder(folder, this.#platform())))(path).catch(() => null)
        this.#sizes.set(path, { bytes, at: Date.now() })
      } else if (held) {
        cached = true
        at = Math.min(at, held.at)
      }
      if (bytes === null) return
      total += bytes
    }
    item.bytes = total
    item.measurement = { kind: this.#platform() === "win32" ? "logical" : "allocated", at, cached }
  }

  /**
   * Removes the previewed items the person chose (`ids`), within what they agreed to: `now` takes only what still
   * reads `now`, `approve` also what needed their OK. `keep` never goes. One removal at a time.
   */
  reclaim(consent: "now" | "approve", ids: readonly string[], trigger: ReclaimOutcome["trigger"] = "person"): Promise<ReclaimOutcome> {
    const previous = this.#reclaiming ?? Promise.resolve()
    const work = previous.then(() => this.#reclaim(consent, ids, trigger))
    const tracked: Promise<void> = work.then(() => undefined, () => undefined).finally(() => {
      if (this.#reclaiming === tracked) this.#reclaiming = undefined
    })
    this.#reclaiming = tracked
    return work
  }

  async #reclaim(consent: "now" | "approve", ids: readonly string[], trigger: ReclaimOutcome["trigger"]): Promise<ReclaimOutcome> {
    const plan = this.#plan ?? await this.plan()
    const wanted = new Set(ids)
    const chosen = plan.items.filter((item) => wanted.has(item.id) && (item.class === "now" || (item.class === "approve" && consent === "approve")))
    const [root] = this.#deps.roots
    const before = root ? await this.#readDisk(root) : null
    const outcome: ReclaimOutcome = { at: new Date().toISOString(), trigger, consent, freedBytes: 0, removed: [], kept: [] }
    if (wanted.size > chosen.length) outcome.unmatched = wanted.size - chosen.length
    const reclaimers = this.#deps.reclaimers?.() ?? []
    const ownerOf = (item: ReclaimItem) => reclaimers.find((reclaimer) => reclaimer.store === item.store && (reclaimer.owns?.(item) ?? true))
    for (const reclaimer of new Set(chosen.map(ownerOf))) {
      const items = chosen.filter((item) => ownerOf(item) === reclaimer)
      const results = reclaimer ? await reclaimer.reclaim(items, consent).catch((error) => new Map(items.map((item) => [item.id, errorMessage({ error })]))) : new Map<string, string>()
      for (const item of items) {
        const result = results.get(item.id) ?? "Its store is unavailable on this host."
        if (result === true) {
          outcome.removed.push(item)
          continue
        }
        const kept: ReclaimItem = { ...item, class: "keep", reason: result instanceof PartialReclaim ? result.keptReason : result }
        delete kept.reviewedSet
        if (result instanceof PartialReclaim) {
          const removed = { ...item, id: `${item.id}:removed`, bytes: result.removedBytes }
          delete removed.reviewedSet
          kept.bytes = result.parts?.keptBytes ?? null
          if (result.parts) {
            removed.parts = result.parts.removed
            kept.parts = result.parts.kept
          }
          if (!result.parts || result.parts.removed.length) outcome.removed.push(removed)
        }
        outcome.kept.push(kept)
      }
    }
    for (const path of outcome.removed.flatMap((item) => item.parts ?? [item.path])) this.#sizes.delete(path)
    const after = root ? await this.#readDisk(root) : null
    if (after) this.#disk = after
    // The items retain their estimates even when the volume cannot be measured.
    outcome.measuredFreeSpace = Boolean(outcome.removed.length && before && after)
    outcome.freedBytes = outcome.removed.length && before && after ? Math.max(0, after.freeBytes - before.freeBytes) : 0
    if (this.#plan) {
      const removed = new Set(outcome.removed.map((item) => item.id))
      const kept = new Map(outcome.kept.map((item) => [item.id, item]))
      this.#plan = { ...this.#plan, items: this.#plan.items.filter((item) => !removed.has(item.id)).map((item) => kept.get(item.id) ?? item) }
    }
    this.#reclaims = [outcome, ...this.#reclaims].slice(0, KEPT_OUTCOMES)
    hostLog("storage", "reclaimed", { trigger, consent, asked: ids.length, removed: outcome.removed.length, kept: outcome.kept.length, freed: outcome.freedBytes })
    return outcome
  }

  /**
   * The disk budget: under the low line, what is expendable now goes, oldest first, one item at a time, until the disk
   * is back over the line. Only `now` items: never anything in use, holding uncommitted work, or needing the person's
   * OK. Undefined when nothing went.
   */
  async #freeForDisk(lowBytes: number): Promise<ReclaimOutcome | undefined> {
    const plan = await this.plan()
    const candidates = plan.items.filter((item) => item.class === "now").sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0))
    const [root] = this.#deps.roots
    const before = root ? await this.#readDisk(root) : null
    const total: ReclaimOutcome = { at: new Date().toISOString(), trigger: "low disk", consent: "now", freedBytes: 0, removed: [], kept: [] }
    for (const item of candidates) {
      const disk = root ? await this.#readDisk(root) : null
      if (!disk || disk.freeBytes >= lowBytes + REARM_BYTES) break
      const outcome = await this.reclaim("now", [item.id], "low disk")
      total.removed.push(...outcome.removed)
      total.kept.push(...outcome.kept)
    }
    if (!total.removed.length) return undefined
    const after = root ? await this.#readDisk(root) : null
    total.measuredFreeSpace = Boolean(before && after)
    if (before && after) total.freedBytes = Math.max(0, after.freeBytes - before.freeBytes)
    // The pass's removals read as one in Settings › Maintenance, not one line an item.
    this.#reclaims = [total, ...this.#reclaims.filter((outcome) => outcome.trigger !== "low disk" || outcome.at < total.at)].slice(0, KEPT_OUTCOMES)
    return total
  }

  /** Every part measured again; one measurement at a time. */
  async measure(): Promise<StorageReport> {
    this.#measuring ??= this.#measure().finally(() => {
      this.#measuring = undefined
    })
    await this.#measuring
    return this.report()
  }

  /** What every collector can free now, then measured again. */
  async free(): Promise<StorageReport> {
    await this.collect("person")
    return this.measure()
  }

  collect(trigger: StorageCollection["trigger"]): Promise<StorageCollection[]> {
    this.#collecting ??= Promise.all(this.#deps.collectors().map((collector) => collector.collect(trigger, this.#deps.context).catch((error): StorageCollection => {
      hostWarn("storage", "a collector failed", { part: collector.part, trigger, error: errorMessage({ error }) })
      return { part: collector.part, at: new Date().toISOString(), trigger, freedBytes: 0, collected: 0, skipped: 0, ms: 0, error: errorMessage({ error }) }
    }))).finally(() => {
      this.#collecting = undefined
    })
    return this.#collecting
  }

  /**
   * Under the low line (`storageLowBytes`) Mako collects, then frees what is expendable now, oldest first, and says what
   * it freed. Notify once per episode. Cloud verification can recover or a busy checkout can become idle
   * without the disk ever crossing the line, so keep checking what can go.
   */
  async watch(): Promise<void> {
    const [root] = this.#deps.roots
    if (!root) return
    let disk = await this.#readDisk(root)
    if (!disk) return
    this.#disk = disk
    const low = storageLowBytes(disk.totalBytes)
    await this.#noticeDisk(disk, low).catch((error) => hostWarn("storage", "the free-space notice failed", { error: errorMessage({ error }) }))
    if (disk.freeBytes >= low + REARM_BYTES) this.#lastLowPass = undefined
    if (disk.freeBytes >= low) return
    const now = Date.now()
    const last = this.#lastLowPass
    if (last !== undefined && now >= last && now - last < RECLAIM_EVERY_MS) return
    this.#lastLowPass = now
    // The independent collectors already have their own schedule. Only bring them forward on first crossing.
    if (last === undefined) await this.collect("low disk")
    if ((await this.budget()).autoFree) {
      const freed = await this.#freeForDisk(low).catch((error) => {
        hostWarn("storage", "the low-disk pass failed", { error: errorMessage({ error }) })
        return undefined
      })
      if (freed && last === undefined) {
        this.#deps.emit({
          type: "notice",
          level: "info",
          message: freed.measuredFreeSpace
            ? `Free space increased by ${gigabytes(freed.freedBytes)} after Mako removed ${describeRemoved(freed.removed)}.`
            : `Mako removed ${describeRemoved(freed.removed)}. The change in free space is unknown.`,
          action: { label: "See what went", does: "open-storage" },
        })
      }
      disk = await this.#readDisk(root) ?? disk
      this.#disk = disk
    }
    if (disk.freeBytes >= low || last !== undefined) return
    hostWarn("storage", "the disk is nearly full", { free: disk.freeBytes, total: disk.totalBytes })
    this.#deps.emit({
      type: "notice",
      level: "error",
      message: diskNoticeWords(disk.freeBytes, await this.#biggest(), this.#computerWords()),
      action: { label: `Free ${gigabytes(low - disk.freeBytes)}`, does: "open-storage" },
    })
  }

  /** The Threads keeping the most here, by their own footprint; none when unmeasured or unreadable. */
  async #biggest(): Promise<readonly ThreadFootprint[]> {
    return (await this.#deps.threads?.().catch(() => []) ?? []).slice(0, 3)
  }

  /**
   * One calm notice as free space falls under `diskNoticeBytes`, and one at each halving after, down to the low line,
   * where the low-disk pass speaks instead. Each names the Threads keeping the most. The step is kept, so neither the
   * next look nor a restart says it again; free space climbing a quarter back over a step lets it be said again.
   */
  async #noticeDisk(disk: NonNullable<StorageReport["disk"]>, low: number): Promise<void> {
    const file = this.#deps.noticesFile
    if (this.#noticed === undefined) {
      const text = file ? await readFile(file, "utf8").catch(() => null) : null
      this.#noticed = text === null ? 0 : keptStep(text)
    }
    const step = diskStep(disk.freeBytes, diskNoticeBytes(disk.totalBytes), low)
    let noticed = this.#noticed
    if (noticed && disk.freeBytes >= noticed * DISK_NOTICE_REARM) noticed = step
    const say = step !== 0 && (noticed === 0 || step < noticed) && disk.freeBytes >= low
    if (say || (step !== 0 && disk.freeBytes < low)) noticed = Math.min(noticed || step, step)
    if (noticed !== this.#noticed) {
      this.#noticed = noticed
      if (file) {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        await writeFileAtomically(file, JSON.stringify({ version: 1, step: noticed }), { mode: 0o600 })
      }
    }
    if (!say) return
    hostLog("storage", "free space is getting low", { free: disk.freeBytes, step })
    this.#deps.emit({ type: "notice", level: "info", message: diskNoticeWords(disk.freeBytes, await this.#biggest(), this.#computerWords()), action: { label: "Review storage", does: "open-storage" } })
  }

  async #measure(): Promise<void> {
    const started = performance.now()
    const collected = new Set(this.#deps.collectors().map((collector) => collector.part))
    const parts: StoragePart[] = []
    let rest = 0
    for (const root of this.#deps.roots) {
      const sizes = await (this.#deps.measure ?? ((folder) => measureFolders(folder, this.#platform())))(root).catch((error) => {
        hostWarn("storage", "a folder could not be measured", { root, error: errorMessage({ error }) })
        return new Map<string, number>()
      })
      for (const [path, bytes] of sizes) {
        const id = basename(path)
        if (bytes < SHOWN_BYTES) {
          rest += bytes
          continue
        }
        const known = KNOWN.get(id)
        parts.push({ id, label: known?.label ?? id, detail: known?.detail ?? "", path, bytes, collected: collected.has(id) })
      }
    }
    parts.sort((a, b) => b.bytes - a.bytes)
    if (rest) parts.push({ id: "rest", label: "Everything else", detail: `Folders and files under ${SHOWN_BYTES / 1024 ** 2} MB each. Copies of a file a process stopped before saving are removed.`, path: "", bytes: rest, collected: collected.has("rest") })
    this.#parts = parts
    this.#at = new Date().toISOString()
    const [root] = this.#deps.roots
    const disk = root ? await this.#readDisk(root) : null
    if (disk) this.#disk = disk
    hostLog("storage", "measured", { parts: parts.length, bytes: parts.reduce((sum, part) => sum + part.bytes, 0), free: this.#disk?.freeBytes ?? -1, ms: Math.round(performance.now() - started) })
  }

  #platform(): ProcessPlatform {
    return this.#deps.platform ?? nodePlatform()
  }

  /** The words for the platform Mako was given, else those `localWords` uses. */
  #computerWords(): ComputerWords {
    return this.#deps.platform ? computerWordsFor(this.#deps.platform) : localComputerWords()
  }

  async #readDisk(path: string): Promise<StorageReport["disk"]> {
    try {
      if (this.#deps.disk) return await this.#deps.disk(path)
      const stats = await statfs(path)
      return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
    } catch {
      return null
    }
  }
}

/** Each file and folder at the top of `root` with its size in bytes, as `du` counts it, or the walk on Windows. */
async function measureFolders(root: string, platform: ProcessPlatform): Promise<Map<string, number>> {
  if (platform === "win32") return new Map((await walk(root)).entries.map(([name, bytes]) => [join(root, name), bytes]))
  const sizes = new Map<string, number>()
  // Each entry named to one `du -s`, which counts a hard link once across them: macOS 26's `du` refuses `-a` with
  // `-d 1`, and on 2026-12-26 that left Settings › Maintenance with nothing measured on a Mac.
  const paths = (await readdir(root)).map((name) => join(root, name))
  if (!paths.length) return sizes
  let stdout: string
  try {
    ;({ stdout } = await run("/usr/bin/nice", ["-n", "10", "du", "-sk", "--", ...paths], { timeout: MEASURE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }))
  } catch (error) {
    // `du` exits 1 when a file vanished or can't be read, and still prints the rest.
    const partial = PartialOutputSchema.safeParse(error)
    if (!partial.success) throw error
    stdout = partial.data.stdout
  }
  for (const line of stdout.split("\n")) {
    const tab = line.indexOf("\t")
    if (tab <= 0) continue
    const kilobytes = Number(line.slice(0, tab))
    if (Number.isFinite(kilobytes)) sizes.set(line.slice(tab + 1), kilobytes * 1024)
  }
  return sizes
}

/** `du -sk` of one folder, in its own low-priority process, or the walk on Windows. */
async function measureFolder(path: string, platform: ProcessPlatform): Promise<number | null> {
  if (platform === "win32") return walk(path).then((walked) => walked.partial ? null : walked.total, () => null)
  let stdout: string
  try {
    ;({ stdout } = await run("/usr/bin/nice", ["-n", "10", "du", "-sk", path], { timeout: MEASURE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }))
  } catch {
    return null
  }
  const match = /^(\d+)\s/.exec(stdout)
  return match ? Number(match[1]) * 1024 : null
}

/**
 * `root` walked on a worker (`storage-measure-worker.ts`), for a system without `du`: a file's length rather than its
 * allocated blocks, links and junctions not followed, and a hard-linked file once a walk. What vanished or
 * couldn't be read is left out, and a walk past `MEASURE_TIMEOUT_MS` answers with what it counted, as `du` does.
 */
function walk(root: string): Promise<{ partial: boolean; total: number; entries: [string, number][] }> {
  return new Promise((resolve, reject) => {
    const evidence = new ReaderEvidence("storage-walk")
    const worker = evidence.track(new Worker(new URL("./storage-measure-worker.js", import.meta.url), {
      workerData: { root, deadline: Date.now() + MEASURE_TIMEOUT_MS, readerState: evidence.state },
      resourceLimits: workerLimits({ maxOldGenerationSizeMb: 128 }),
    }))
    let done = false
    const finish = (outcome: { partial: boolean; total: number; entries: [string, number][] } | Error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      void worker.terminate()
      if (outcome instanceof Error) reject(outcome)
      else resolve(outcome)
    }
    const timer = setTimeout(() => finish(new Error("The walk didn't answer.")), MEASURE_TIMEOUT_MS + WALK_GRACE_MS)
    timer.unref?.()
    worker.once("message", (message) => {
      const reply = WalkedSchema.safeParse(message)
      if (!reply.success) return finish(new Error("The walk's answer couldn't be read."))
      if (!reply.data.ok) return finish(new Error(reply.data.error))
      if (reply.data.timedOut) hostWarn("storage", "a walk ran out of time", { root, ms: MEASURE_TIMEOUT_MS })
      finish(reply.data)
    })
    worker.once("error", (error) => finish(error))
    worker.once("exit", (code) => finish(new Error(`The walk exited with ${code}.`)))
  })
}

/** The lowest step still over both `free` and the low line: `line`, then each halving; 0 at or over `line`. */
function diskStep(free: number, line: number, low: number): number {
  if (free >= line) return 0
  let step = line
  while (step / 2 > free && step / 2 > low) step /= 2
  return step
}

/** The step a notices file keeps; 0 for a torn or hand-edited one. */
function keptStep(text: string): number {
  try {
    const parsed = DiskNoticeSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.step : 0
  } catch {
    return 0
  }
}

function classBytes(items: readonly ReclaimItem[], kind: ReclaimItem["class"]): number {
  return items.reduce((sum, item) => sum + (item.class === kind ? item.bytes ?? 0 : 0), 0)
}

const STORE_WORDS = {
  scratch: ["Thread's scratch", "Threads' scratch"],
  "thread-data": ["Thread's data", "Threads' data"],
  "app-data": ["Thread's old data folder", "Threads' old data folders"],
  worktrees: ["worktree", "worktrees"],
  snapshots: ["workspace's old rewind checkpoints", "workspaces' old rewind checkpoints"],
  cold: ["cold Thread's copy taken to the account", "cold Threads' copies taken to the account"],
  "build-output": ["Done Thread's build output", "Done Threads' build output"],
} satisfies Record<ReclaimStore, [string, string]>

/** "3 Threads' scratch, 2 worktrees": what a pass removed, by store. */
function describeRemoved(items: readonly ReclaimItem[]): string {
  const counts = new Map<ReclaimStore, number>()
  for (const item of items) counts.set(item.store, (counts.get(item.store) ?? 0) + 1)
  return [...counts].map(([store, count]) => `${count} ${STORE_WORDS[store][count === 1 ? 0 : 1]}`).join(", ")
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
