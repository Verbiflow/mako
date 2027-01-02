import { WorktreeHold, worktreeHolds } from "./worktree-hold.js"
import { previewFiles, type OpenFiles } from "./open-files.js"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { join, sep } from "node:path"
import { relativeInFolder, strictlyInside } from "../base/real-folders.js"
import { setImmediate } from "node:timers/promises"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { hostLog, hostWarn, traceOp } from "../base/host-log.js"
import { syncArea } from "../base/sync-areas.js"
import type { ReclaimItem } from "../contracts/storage.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, type ThreadWorktree, type WorktreeRetentionSettings } from "../contracts/thread-worktrees.js"
import { coveredCheckout, type ColdCapture } from "./cold-worktree-checkpoint.js"
import { MoveCheckpointError } from "./move-checkpoint.js"
import { explicitlyKept } from "./worktree-retention.js"
import { UnavailableSource } from "./worktree-sources.js"

/** How many checkouts one of Mako's own passes retires: each is a capture, a copy and a read back. */
const PASS_CHECKOUTS = 4
/** Bound process and filesystem probes even when every old checkout is busy. */
const PASS_PROBES = 16

/** Where cold worktrees' checkpoints are kept, by their hash: this Mac's store, which copies to the account too (`ColdCheckpoints`). */
export interface ColdAccount {
  /** Why no checkout can go now (the store is full); undefined when one can. */
  unavailable(): Promise<string | undefined>
  /** `leftOut`: the ignored entries the checkpoint leaves out because an install or a build makes them again. */
  send(checkpoint: MoveCheckpoint, file: string, leftOut?: ColdCapture["leftOut"]): Promise<void>
  /** The size held for that hash, read back; null when none is held whole. */
  heldBytes(sha256: string): Promise<number | null>
}

type Retention = Pick<WorktreeRetentionSettings, "days" | "kept" | "finishedFins">

interface Deps {
  /** Where Thread worktrees live; nothing outside it is ever taken. */
  root: string
  worktrees(): ThreadWorktree[]
  settings(): Promise<Retention>
  /** When the Thread was last worked in, settled; undefined while it's at work or its state is unknown. */
  quietAt(thread: ThreadId): number | undefined
  /** Whether the Thread is an Apex with a Fin still open: it stays hot while its Fins work. */
  leadsOpenFins(thread: ThreadId): boolean
  title(thread: ThreadId): string | undefined
  /** Who has the checkout open (providers, terminals, apps); rejecting is unknown, and the checkout stays. */
  using(path: string): Promise<string[]>
  openFiles: OpenFiles
  account(): ColdAccount | undefined
  checkDependency?(path: string, members: readonly ThreadWorktree[]): void
  /** One repository as it stands, into `folder` (`ThreadWorktreeService.coldCapture`). */
  capture(worktree: ThreadWorktree, folder: string): Promise<ColdCapture>
  /** The checkout retired, kept on record with each repository's checkpoint (`ThreadWorktreeService.remove`). */
  retire(path: string, checkpoints: ReadonlyMap<string, MoveCheckpoint>, check: () => Promise<void>): Promise<void>
  /** A folder of Mako's for the bundles while they go up. */
  scratch: string
  /** Points worktrees whose source checkout is gone at their repository's own (`reanchorStranded`); how many moved. */
  reanchor?(): Promise<number>
  /** Retired worktrees on record, and how many of them have every checkpoint held. */
  retired?(): Promise<{ retired: number; restorable: number }>
  /** A checkout's size before it goes, as `du` counts it (clones in full); null when unknown. */
  size?(path: string): Promise<number | null>
  /** Where the passes' waits for checkouts that failed are kept, so a host restart doesn't try them all again at once. */
  retries?: string
  now?(): number
}

/** Why a checkout stays, in words for Settings and as a slug for the log and sync status. */
class Kept extends Error {
  readonly slug: string
  constructor(message: string, slug = "kept") {
    super(message)
    this.slug = slug
  }
}

/** Settings › Diagnostics' row for cold worktrees, and each pass's line (`docs/tracing.md`). */
const status = syncArea("worktree-retirement", "Quiet worktrees saved and removed")

const HOUR = 3_600_000
const blockers = {
  source: "Restore the original project before retiring this checkout.",
  conflicts: "Resolve the Git conflicts before retiring this checkout.",
  "too-large": "This checkout exceeds the checkpoint size limit. It stays local.",
}
/** What the background pass waits out before trying a checkout again: the blockers, and failures nothing explains. */
const RETRIED: ReadonlySet<string> = new Set([...Object.keys(blockers), ...Object.keys(worktreeHolds), "unverified"])

/** What stopped a checkout last (`Stayed.slug`), and how long the background pass leaves it before trying again. */
const RetrySchema = z.lazy(() => z.object({
  path: z.string().min(1),
  reason: z.string().min(1),
  registration: z.string().min(1),
  hours: z.number().positive().max(24),
  time: z.number().nonnegative(),
}))
const RetriesSchema = z.lazy(() => z.object({ version: z.literal(1), retries: z.array(RetrySchema).max(256) }))
type Retry = Omit<z.infer<typeof RetrySchema>, "path">

interface Stayed {
  why: string
  slug: string
}

/** Why a checkout stayed, from what stopped its retirement. */
function stayed(error: Error): Stayed {
  const blocker = error instanceof UnavailableSource ? "source" : error instanceof MoveCheckpointError &&
    (error.kind === "too-large" || error.kind === "conflicts") ? error.kind : undefined
  if (blocker) return { why: blockers[blocker], slug: blocker }
  if (error instanceof WorktreeHold) return { why: error.message, slug: error.reason }
  if (error instanceof Kept) return { why: error.message, slug: error.slug }
  return { why: "The checkout could not be verified or retired.", slug: "unverified" }
}

function registration(members: ThreadWorktree[], quietAt: number): string {
  return createHash("sha256").update(JSON.stringify([quietAt, members])).digest("hex")
}

/**
 * Cold Threads' worktrees (docs/storage.md): a Thread quiet past the hot days gives back its checkout, uncommitted
 * work, unpushed commits and ignored files only it holds included, once a checkpoint of each repository as it stands is
 * held, read back and hashed to its name (`ColdCheckpoints`, on this Mac, and in the account on the cloud plan). The next message makes it again from its branch
 * and lays the checkpoint back (`restoreRetired`). On 2026-11-30, 39.6 GB of one Mac's worktrees were held by
 * uncommitted work or files only they had, which nothing else could free without losing them.
 *
 * Never: a Thread worked in within the hot days, at work, leading open Fins, or of unknown state; a checkout anything
 * has open, outside the worktrees' root, or shared with another Thread; a repository too large for one checkpoint.
 */
export class ColdWorktrees {
  readonly store = "cold"
  readonly #deps: Deps
  #pass: Promise<number> | undefined
  #remaining = new Set<string>()
  // Scheduling hints only. Never cache evidence that a checkout may be removed.
  readonly #retries = new Map<string, Retry>()
  #retriesRead: Promise<void> | undefined
  /** What this host's retirements freed, as `du` counts each checkout (clones in full). */
  #reclaimed = 0

  constructor(deps: Deps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** Settings › Maintenance's rows: each checkout of a Thread past the hot days, `now` when it can go. */
  async items(): Promise<ReclaimItem[]> {
    const account = this.#deps.account()
    // With no place for checkpoints there's no cold tier at all, rather than a row of things it can't do.
    if (!account || (await account.unavailable())) return []
    const settings = await this.#deps.settings()
    // A preview needs one process snapshot. Retirement checks again before capture and after upload.
    const openFiles = previewFiles(this.#deps.openFiles)
    const items: ReclaimItem[] = []
    for (const [path, members] of this.#checkouts()) {
      const [first] = members
      if (!first) continue
      const verdict = await this.#verdict(path, members, settings, openFiles).catch((error) => (error instanceof Kept || error instanceof WorktreeHold ? error.message : "Its state couldn't be read; it stays."))
      const quietAt = this.#deps.quietAt(first.thread)
      // Hot ones aren't the cold tier's to list: their worktrees are what Settings › Maintenance counts as kept.
      if (verdict === HOT) continue
      items.push({
        id: `cold:${path}`, store: "cold", path, thread: first.thread, label: this.#deps.title(first.thread) ?? `Thread ${first.thread.slice(0, 8)}`,
        project: first.project.slice(first.project.lastIndexOf(sep) + 1), bytes: null, ...(quietAt !== undefined && { usedAt: quietAt }),
        class: verdict ? "keep" : "now",
        reason: verdict || `Quiet for ${settings.days} days. Its worktree is saved and removed, and comes back with the next message.`,
      })
    }
    return items
  }

  /**
   * Retires the checkouts asked for, each looked at again first: captured, kept, each checkpoint read back and hashed,
   * and only then removed. Anything that fails on the way leaves the checkout as it was.
   */
  async reclaim(items: readonly ReclaimItem[]): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    for (const item of items) {
      const result = await this.#takeResult(item.path, item.thread)
      outcome.set(item.id, result === true ? true : result.why)
    }
    return outcome
  }

  async #takeResult(path: string, thread: string | undefined, background?: { members: ThreadWorktree[]; at: number }): Promise<true | Stayed> {
    const previous = this.#retries.get(path)
    this.#retries.delete(path)
    try {
      await this.#takeToAccount(path, thread)
      return true
    } catch (error) {
      const why = stayed(error instanceof Error ? error : new Error(String(error)))
      // A blocker or a failure nothing explains, the background pass waits out, longer each time the same one comes
      // back: otherwise a checkout that fails every time takes one of the pass's few turns every hour. On 2026-12-26
      // one Mac's pass retired nothing for hours while 123 checkouts waited, its turns spent on the same failing ones.
      // A reason Mako keeps a checkout for (the person's keep, work since) is read again each pass instead.
      if (background && RETRIED.has(why.slug)) {
        const hours = previous?.reason === why.slug ? Math.min(previous.hours * 2, 24) : 1
        if (this.#retries.size >= 256) this.#retries.delete(this.#retries.keys().next().value!)
        this.#retries.set(path, { reason: why.slug, hours, registration: registration(background.members, background.at), time: this.#now() })
      }
      return why
    }
  }

  /** Mako's own pass: a few cold checkouts at a time, oldest first. How many went. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  /** The waits an earlier host kept, read once: an unreadable file is no wait, as before it was kept. */
  #readRetries(): Promise<void> {
    const file = this.#deps.retries
    this.#retriesRead ??= file ? readFile(file, "utf8").then((text) => {
      for (const { path, ...retry } of RetriesSchema.parse(JSON.parse(text)).retries) this.#retries.set(path, retry)
    }).catch(() => undefined) : Promise.resolve()
    return this.#retriesRead
  }

  async #saveRetries(): Promise<void> {
    const file = this.#deps.retries
    if (!file) return
    const retries = [...this.#retries].map(([path, retry]) => ({ path, ...retry }))
    await writeFileAtomically(file, JSON.stringify(RetriesSchema.parse({ version: 1, retries })), { mode: 0o600 })
      .catch((error: Error) => hostWarn("storage", "quiet worktrees' retry waits couldn't be kept", { error: error.message }))
  }

  async #run(): Promise<number> {
    const start = performance.now()
    const settings = await this.#deps.settings()
    // Keep all also rules out moving a stranded checkout in preparation for retirement.
    if (settings.finishedFins === false) return 0
    await this.#readRetries()
    await this.#deps.reanchor?.().catch((error: Error) => hostWarn("storage", "stranded worktrees couldn't be re-anchored", { error: error.message }))
    const account = this.#deps.account()
    const unavailable = account ? await account.unavailable() : "No place holds checkpoints."
    if (unavailable) {
      this.#remaining.clear()
      this.#retries.clear()
      await this.#saveRetries()
      status.stands({ op: "retire quiet worktrees", outcome: "held", reason: unavailable, fields: { live: this.#checkouts().size, ...await this.#deps.retired?.() } })
      return 0
    }
    const scan = performance.now()
    const rows = this.#deps.worktrees()
    const candidates: Array<{ path: string; thread: ThreadId; at: number; members: ThreadWorktree[] }> = []
    const groups = this.#checkouts(rows)
    for (const path of this.#retries.keys()) if (!groups.has(path)) this.#retries.delete(path)
    // Establish age once, without building Maintenance rows. Looking up quiet time can
    // touch several journals synchronously. Even a pass that finds nothing must yield.
    let count = 0, started = scan, deferred = 0
    for (const [path, members] of groups) {
      if (++count > 8 || performance.now() - started >= 4) {
        await setImmediate()
        started = performance.now()
        count = 1
      }
      const [first] = members
      if (!first) continue
      try {
        const at = this.#cold(path, first.thread, settings)
        const retry = this.#retries.get(path)
        if (retry) {
          const elapsed = this.#now() - retry.time
          if (at === undefined || elapsed < 0 || retry.registration !== registration(members, at)) this.#retries.delete(path)
          else if (elapsed < retry.hours * HOUR) {
            deferred++
            continue
          }
        }
        if (at !== undefined) candidates.push({ path, thread: first.thread, at, members })
      } catch { /* Unknown or explicitly kept. */ }
    }
    candidates.sort((a, b) => a.at - b.at)
    // As with cold records, finish the previous round before retrying failures.
    // Only paths survive the pass. A blocked probe also gives the next path a turn.
    const left = candidates.filter(item => this.#remaining.has(item.path))
    const round = left.length ? left : candidates
    const probe = performance.now()
    const openFiles = previewFiles(this.#deps.openFiles, files => this.#backgroundFiles(files))
    const batch: typeof candidates = []
    const blocked = new Map<string, number>()
    let inspected = 0
    for (const candidate of round) {
      if (inspected === PASS_PROBES || batch.length === PASS_CHECKOUTS) break
      inspected++
      try {
        this.#deps.checkDependency?.(candidate.path, candidate.members)
        await this.#available(candidate.path, candidate.thread, openFiles, rows)
        batch.push(candidate)
      } catch (error) {
        const reason = error instanceof Kept ? error.slug : error instanceof WorktreeHold ? error.reason : "probe-failed"
        blocked.set(reason, (blocked.get(reason) ?? 0) + 1)
      }
    }
    this.#remaining = new Set(round.slice(inspected).map(item => item.path))
    const capture = performance.now()
    let went = 0
    for (const candidate of batch) {
      const result = await this.#takeResult(candidate.path, candidate.thread, candidate)
      if (result === true) went++
      else blocked.set(result.slug, (blocked.get(result.slug) ?? 0) + 1)
    }
    await this.#saveRetries()
    const [reason] = [...blocked].sort((a, b) => b[1] - a[1])[0] ?? []
    const blockedCount = [...blocked.values()].reduce((sum, count) => sum + count, 0) + deferred
    status.stands({
      op: "retire quiet worktrees", outcome: blockedCount && !went ? "held" : "ok", ...(reason && { reason }), pending: candidates.length - went,
      fields: { live: groups.size - went, ...await this.#deps.retired?.(), retiredNow: went, blocked: blockedCount, deferred, reclaimedBytes: this.#reclaimed },
    })
    if (rows.length) hostLog("storage", "checked quiet worktrees", {
      holds: [...blocked].map(([slug, count]) => `${slug}=${count}`).join(","),
      candidates: candidates.length + deferred, deferred, inspected, attempted: batch.length, retired: went,
      setupMs: Math.round(scan - start), scanMs: Math.round(probe - scan),
      probeMs: Math.round(capture - probe), transferMs: Math.round(performance.now() - capture),
    })
    return went
  }

  // Most open files are outside the worktrees root. Discard them once for the
  // preview only. Capture and retirement each read a fresh, complete list.
  async #backgroundFiles(files: string[]): Promise<string[]> {
    const relevant: string[] = []
    for (const [index, file] of files.entries()) {
      if (index && index % 512 === 0) await setImmediate()
      if (strictlyInside(this.#deps.root, file)) relevant.push(file)
    }
    return relevant
  }

  #checkouts(rows = this.#deps.worktrees()): Map<string, ThreadWorktree[]> {
    const groups = new Map<string, ThreadWorktree[]>()
    for (const row of rows) {
      const path = worktreeCheckout(row)
      const group = groups.get(path)
      if (group) group.push(row)
      else groups.set(path, [row])
    }
    return groups
  }

  #cold(path: string, thread: ThreadId, settings: Retention) {
    const quietAt = this.#deps.quietAt(thread)
    if (quietAt === undefined || this.#now() - quietAt < settings.days * 86_400_000 || this.#deps.leadsOpenFins(thread)) return
    if (settings.finishedFins === false || explicitlyKept(settings, path)) throw new Kept("Explicitly kept.", "explicitly-kept")
    return quietAt
  }

  /** Why it stays (`HOT` for a hot Thread), or "" when it may go. */
  async #verdict(path: string, members: readonly ThreadWorktree[], settings: Retention, openFiles = this.#deps.openFiles): Promise<string> {
    const [first] = members
    if (!first) throw new Kept("It has no repository.", "no-repository")
    if (this.#cold(path, first.thread, settings) === undefined) return HOT
    this.#deps.checkDependency?.(path, members)
    await this.#available(path, first.thread, openFiles)
    await this.#covered(path, members)
    return ""
  }

  async #covered(path: string, members: readonly ThreadWorktree[]): Promise<void> {
    if (!await coveredCheckout(path, members).catch(() => false)) throw new Kept("Mako couldn't confirm that the repositories cover this whole checkout. It stays local.", "uncovered")
  }

  #registered(path: string, members: readonly ThreadWorktree[]): void {
    if (JSON.stringify(this.#checkouts().get(path)) !== JSON.stringify(members)) throw new Kept("The checkout's ownership changed.", "ownership-changed")
  }

  /** Only a preliminary background probe can reuse the initial registry. */
  async #available(path: string, thread: ThreadId, openFiles: OpenFiles, preview?: readonly ThreadWorktree[]) {
    if (!strictlyInside(this.#deps.root, path) || (await realpath(path).catch(() => "")) !== path) throw new Kept("The checkout is outside Mako's worktrees or uses a link.", "outside-worktrees")
    if ((preview ?? this.#deps.worktrees()).some((row) => row.thread !== thread && (relativeInFolder(path, row.path) !== undefined || relativeInFolder(worktreeCheckout(row), path) !== undefined))) throw new Kept("Shared with another Thread.", "shared")
    const open = await openFiles(path).catch(() => null)
    if (!open) throw new Kept("Open-file state is unavailable.", "open-files-unknown")
    const occupied = "A process, provider, terminal or app has the checkout open."
    for (const [index, file] of open.entries()) {
      if (preview && index && index % 512 === 0) await setImmediate()
      if (relativeInFolder(path, file) !== undefined) throw new Kept(occupied, "in-use")
    }
    if ((await this.#deps.using(path)).length) throw new Kept(occupied, "in-use")
  }

  async #takeToAccount(path: string, thread: string | undefined): Promise<void> {
    const account = this.#deps.account()
    const unavailable = account ? await account.unavailable() : "No place holds checkpoints."
    if (!account || unavailable) throw new Kept(unavailable ?? "The account is unavailable.", "store-unavailable")
    const members = this.#checkouts().get(path)?.map(row => ({ ...row }))
    if (!members?.length) throw new Kept("The checkout is no longer registered.", "unregistered")
    if (members[0]?.thread !== thread) throw new Kept("The checkout's ownership changed.", "ownership-changed")
    const verdict = await this.#verdict(path, members, await this.#deps.settings())
    if (verdict === HOT) throw new Kept("Its Thread was worked in since; it stays.", "hot")
    if (verdict) throw new Kept(verdict)
    const check = async () => {
      const settings = await this.#deps.settings()
      this.#registered(path, members)
      if (this.#cold(path, members[0]!.thread, settings) === undefined) throw new Kept("Its Thread was worked in since; it stays.", "hot")
    }
    await mkdir(this.#deps.scratch, { recursive: true, mode: 0o700 })
    const folder = await mkdtemp(join(this.#deps.scratch, "cold-"))
    const op = traceOp("worktree-retirement", "retire worktree", { thread: members[0]!.thread })
    try {
      const checkpoints = new Map<string, MoveCheckpoint>()
      const captures = new Map<string, ColdCapture>()
      let bytes = 0
      for (const [index, member] of members.entries()) {
        const at = await mkdtemp(join(folder, `repository-${index}-`))
        await check()
        captures.set(member.path, await this.#deps.capture(member, at))
      }
      // Fix the whole set before sending anything. An edit made while the
      // first upload is in flight must not be swept into the second one.
      await this.#covered(path, members)
      for (const [repository, { checkpoint, file, leftOut }] of captures) {
        await check()
        await account.send(checkpoint, file, leftOut)
        // The account's own answer for the hash, not the upload's: only what it holds now lets the checkout go.
        const held = await account.heldBytes(checkpoint.sha256)
        if (held !== checkpoint.bytes) throw new Kept("The checkpoint isn't held whole yet. It stays local.", "not-held")
        checkpoints.set(repository, checkpoint)
        bytes += checkpoint.bytes
      }
      // An earlier repository can change while a later one is sent. Compare
      // all of them before the final open-file, ownership and layout checks.
      for (const captured of captures.values()) await captured.verify()
      const again = await this.#verdict(path, members, await this.#deps.settings())
      if (again) throw new Kept(again === HOT ? "Its Thread was worked in since; it stays." : again, again === HOT ? "hot" : "kept")
      const freed = await this.#deps.size?.(path).catch(() => null) ?? null
      await check()
      await this.#deps.retire(path, checkpoints, check)
      this.#reclaimed += freed ?? 0
      op.ok({ repositories: members.length, checkpointBytes: bytes, ...(freed !== null && { freedBytes: freed }), leftOut: [...captures.values()].reduce((sum, { leftOut }) => sum + leftOut.count, 0) })
    } catch (error) {
      const why = stayed(error instanceof Error ? error : new Error(String(error)))
      if (why.slug === "unverified") op.failed({ error: new Error(why.why) }, { repositories: members.length })
      else op.held(why.slug, { repositories: members.length })
      throw error
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}

/** A verdict that isn't the cold tier's: the Thread is hot. */
const HOT = "hot"
