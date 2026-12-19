import { createHash } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { join, sep } from "node:path"
import { relativeInFolder, strictlyInside } from "../base/real-folders.js"
import { setImmediate } from "node:timers/promises"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { localWords } from "@mako/protocol/computer-words"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { ReclaimItem } from "../contracts/storage.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, type ThreadWorktree, type WorktreeRetentionSettings } from "../contracts/thread-worktrees.js"
import { coveredCheckout, type ColdCapture } from "./cold-worktree-checkpoint.js"
import { MoveCheckpointError } from "./move-checkpoint.js"
import { UnavailableSource } from "./worktree-sources.js"

/** How many checkouts one of Mako's own passes takes to the account: each is a capture and an upload. */
const PASS_CHECKOUTS = 4
/** Bound process and filesystem probes even when every old checkout is busy. */
const PASS_PROBES = 16

/** The account, as cold worktrees reach it: this device's checkpoints, kept by their hash. */
export interface ColdAccount {
  /** Why a checkout can't go to the account now (signed out, no cloud plan); undefined when it can. */
  unavailable(): Promise<string | undefined>
  send(checkpoint: MoveCheckpoint, file: string): Promise<void>
  /** The size the account holds for that hash; null when it holds none. */
  heldBytes(sha256: string): Promise<number | null>
}

type Retention = Pick<WorktreeRetentionSettings, "days" | "kept" | "finishedFins">

interface Deps {
  /** Where Thread worktrees live; nothing outside it is ever taken. */
  root: string
  worktrees(): ThreadWorktree[]
  settings(): Promise<Retention>
  closedFinished(thread: ThreadId): boolean
  /** When the Thread was last worked in, settled; undefined while it's at work or its state is unknown. */
  quietAt(thread: ThreadId): number | undefined
  /** Whether the Thread is an Apex with a Fin still open: it stays hot while its Fins work. */
  leadsOpenFins(thread: ThreadId): boolean
  title(thread: ThreadId): string | undefined
  /** Who has the checkout open (providers, terminals, apps); rejecting is unknown, and the checkout stays. */
  using(path: string): Promise<string[]>
  openFiles(): Promise<string[]>
  account(): ColdAccount | undefined
  /**
   * A checkout whose recorded project was another Thread's worktree, deleted since, recorded under its repository's
   * main checkout instead (`ThreadWorktreeService.rehomeToMainCheckout`), so it can go and be made again there.
   */
  rehome?(path: string): Promise<void>
  /** One repository as it stands, into `folder` (`ThreadWorktreeService.coldCapture`). */
  capture(worktree: ThreadWorktree, folder: string): Promise<ColdCapture>
  /** The checkout retired, kept on record with each repository's checkpoint (`ThreadWorktreeService.remove`). */
  retire(path: string, checkpoints: ReadonlyMap<string, MoveCheckpoint>): Promise<void>
  /** A folder of Mako's for the bundles while they go up. */
  scratch: string
  now?(): number
}

class Kept extends Error {}

const HOUR = 3_600_000
const blockers = {
  source: "Restore the original project before retiring this checkout.",
  conflicts: "Resolve the Git conflicts before retiring this checkout.",
  "too-large": "This checkout exceeds the checkpoint size limit. It stays local.",
}
interface Retry {
  reason: keyof typeof blockers
  registration: string
  hours: number
  time: number
}

function registration(members: ThreadWorktree[], quietAt: number): string {
  return createHash("sha256").update(JSON.stringify([quietAt, members])).digest("hex")
}

/**
 * Cold Threads' worktrees, on the cloud plan (docs/storage.md): a Thread quiet past the hot days gives back its checkout,
 * uncommitted work, unpushed commits and ignored files only it holds included, once the account holds each repository
 * as it stands, checked by the size the account answers for its hash. The next message makes it again from its branch
 * and lays the checkpoint back (`restoreRetired`). On 2026-11-30, 39.6 GB of one Mac's worktrees were held by
 * uncommitted work or files only they had, which nothing else could free without losing them.
 *
 * Never: a Thread worked in within the hot days, at work, leading open Fins, or of unknown state; a checkout anything
 * has open, outside the worktrees' root, or shared with another Thread; a repository too large for one checkpoint.
 */
/** The cold worktree pass as it last went: candidates past the hot days, those it tried, retired, and why the rest stayed. */
export interface ColdWorktreesStatus {
  at: number
  candidates: number
  /** Candidates waiting out a retry after a failure. */
  deferred: number
  attempted: number
  retired: number
  reasons: Record<string, number>
}

export class ColdWorktrees {
  readonly store = "cold"
  readonly #deps: Deps
  #pass: Promise<number> | undefined
  #remaining = new Set<string>()
  // Scheduling hints only. Never cache evidence that a checkout may be removed.
  readonly #retries = new Map<string, Retry>()
  /** What the last pass found: its candidates, what it retired, and why each checkout it tried stayed. */
  #last?: ColdWorktreesStatus

  constructor(deps: Deps) { this.#deps = deps }

  /** The last pass, for the storage status: undefined before the first. */
  status(): ColdWorktreesStatus | undefined {
    return this.#last
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** Settings › Maintenance's rows: each checkout of a Thread past the hot days, `now` when the account can take it. */
  async items(): Promise<ReclaimItem[]> {
    const account = this.#deps.account()
    // Without the cloud plan there's no cold tier at all, rather than a row of things it can't do.
    if (!account || (await account.unavailable())) return []
    const settings = await this.#deps.settings()
    // A preview needs one process snapshot. Retirement checks again before capture and after upload.
    let files: Promise<string[]> | undefined
    const openFiles = () => files ??= this.#deps.openFiles()
    const items: ReclaimItem[] = []
    for (const [path, members] of this.#checkouts()) {
      const [first] = members
      if (!first) continue
      const verdict = await this.#verdict(path, members, settings, openFiles).catch((error) => (error instanceof Kept ? error.message : "Its state couldn't be read; it stays."))
      const quietAt = this.#deps.quietAt(first.thread)
      // Hot ones aren't the cold tier's to list: their worktrees are what Settings › Maintenance counts as kept.
      if (verdict === HOT) continue
      items.push({
        id: `cold:${path}`, store: "cold", path, thread: first.thread, label: this.#deps.title(first.thread) ?? `Thread ${first.thread.slice(0, 8)}`,
        project: first.project.slice(first.project.lastIndexOf(sep) + 1), bytes: null, ...(quietAt !== undefined && { usedAt: quietAt }),
        class: verdict ? "keep" : "now",
        reason: verdict || `Quiet for ${settings.days} days. Its worktree goes to your Mako cloud and comes back with the next message.`,
      })
    }
    return items
  }

  /**
   * Takes the checkouts asked for to the account, each looked at again first: captured, sent, the account's size for
   * each hash read back, and only then retired. Anything that fails on the way leaves the checkout as it was.
   */
  async reclaim(items: readonly ReclaimItem[]): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    for (const item of items) outcome.set(item.id, await this.#takeResult(item.path))
    return outcome
  }

  async #takeResult(path: string, background?: { members: ThreadWorktree[]; at: number }): Promise<true | string> {
    const previous = this.#retries.get(path)
    this.#retries.delete(path)
    try {
      await this.#takeToAccount(path)
      return true
    } catch (error) {
      const reason = error instanceof UnavailableSource ? "source" : error instanceof MoveCheckpointError &&
        (error.kind === "too-large" || error.kind === "conflicts") ? error.kind : undefined
      if (reason) {
        if (background) {
          const hours = previous?.reason === reason ? Math.min(previous.hours * 2, 24) : 1
          if (this.#retries.size >= 256) this.#retries.delete(this.#retries.keys().next().value!)
          this.#retries.set(path, { reason, hours, registration: registration(background.members, background.at), time: this.#now() })
        }
        return blockers[reason]
      }
      return error instanceof Kept ? error.message : "The checkout could not be verified or retired."
    }
  }

  /** Mako's own pass: a few cold checkouts at a time, oldest first. How many went. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<number> {
    const start = performance.now()
    const account = this.#deps.account()
    if (!account || await account.unavailable()) {
      this.#remaining.clear()
      this.#retries.clear()
      return 0
    }
    const settings = await this.#deps.settings()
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
    let files: Promise<string[]> | undefined
    const openFiles = () => files ??= this.#backgroundFiles()
    const batch: typeof candidates = []
    let inspected = 0
    for (const candidate of round) {
      if (inspected === PASS_PROBES || batch.length === PASS_CHECKOUTS) break
      inspected++
      try {
        await this.#available(candidate.path, candidate.thread, openFiles, rows)
        batch.push(candidate)
      } catch { /* A busy or unverifiable checkout stays. */ }
    }
    this.#remaining = new Set(round.slice(inspected).map(item => item.path))
    const capture = performance.now()
    let went = 0
    const reasons: Record<string, number> = {}
    for (const candidate of batch) {
      const result = await this.#takeResult(candidate.path, candidate)
      if (result === true) went++
      else {
        reasons[result] = (reasons[result] ?? 0) + 1
        hostLog("storage", "a cold worktree stayed", { path: candidate.path, why: result })
      }
    }
    this.#last = { at: this.#now(), candidates: candidates.length + deferred, deferred, attempted: batch.length, retired: went, reasons }
    if (rows.length) hostLog("storage", "checked quiet worktrees", {
      candidates: candidates.length + deferred, deferred, inspected, attempted: batch.length, retired: went,
      setupMs: Math.round(scan - start), scanMs: Math.round(probe - scan),
      probeMs: Math.round(capture - probe), transferMs: Math.round(performance.now() - capture),
    })
    return went
  }

  // Most open files are outside the worktrees root. Discard them once for the
  // preview only. Capture and retirement each read a fresh, complete list.
  async #backgroundFiles(): Promise<string[]> {
    const relevant: string[] = []
    for (const [index, file] of (await this.#deps.openFiles()).entries()) {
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
    if (settings.kept.some(kept => relativeInFolder(kept, path) !== undefined) ||
        (settings.finishedFins === false && this.#deps.closedFinished(thread))) throw new Kept("Explicitly kept.")
    return quietAt
  }

  /** Why it stays (`HOT` for a hot Thread), or "" when it may go. */
  async #verdict(path: string, members: readonly ThreadWorktree[], settings: Retention, openFiles = () => this.#deps.openFiles()): Promise<string> {
    const [first] = members
    if (!first) throw new Kept("It has no repository.")
    if (this.#cold(path, first.thread, settings) === undefined) return HOT
    await this.#available(path, first.thread, openFiles)
    await this.#covered(path, members)
    return ""
  }

  async #covered(path: string, members: readonly ThreadWorktree[]): Promise<void> {
    if (!await coveredCheckout(path, members).catch(() => false)) throw new Kept("Mako couldn't confirm that the repositories cover this whole checkout. It stays local.")
  }

  #registered(path: string, members: readonly ThreadWorktree[]): void {
    if (JSON.stringify(this.#checkouts().get(path)) !== JSON.stringify(members)) throw new Kept("The checkout's ownership changed.")
  }

  /** Only a preliminary background probe can reuse the initial registry. */
  async #available(path: string, thread: ThreadId, openFiles: () => Promise<string[]>, preview?: readonly ThreadWorktree[]) {
    if (!strictlyInside(this.#deps.root, path) || (await realpath(path).catch(() => "")) !== path) throw new Kept("The checkout is outside Mako's worktrees or uses a link.")
    if ((preview ?? this.#deps.worktrees()).some((row) => row.thread !== thread && (relativeInFolder(path, row.path) !== undefined || relativeInFolder(worktreeCheckout(row), path) !== undefined))) throw new Kept("Shared with another Thread.")
    const open = await openFiles().catch(() => null)
    if (!open) throw new Kept("Open-file state is unavailable.")
    const occupied = "A process, provider, terminal or app has the checkout open."
    for (const [index, file] of open.entries()) {
      if (preview && index && index % 512 === 0) await setImmediate()
      if (relativeInFolder(path, file) !== undefined) throw new Kept(occupied)
    }
    if ((await this.#deps.using(path)).length) throw new Kept(occupied)
  }

  async #takeToAccount(path: string): Promise<void> {
    const account = this.#deps.account()
    const unavailable = account ? await account.unavailable() : localWords("This Mac isn't connected to the Mako cloud.")
    if (!account || unavailable) throw new Kept(unavailable ?? "The account is unavailable.")
    const first = this.#checkouts().get(path)?.[0]
    if (first) await this.#deps.rehome?.(first.path)
    const members = this.#checkouts().get(path)?.map(row => ({ ...row }))
    if (!members?.length) throw new Kept("The checkout is no longer registered.")
    const verdict = await this.#verdict(path, members, await this.#deps.settings())
    if (verdict === HOT) throw new Kept("Its Thread was worked in since; it stays.")
    if (verdict) throw new Kept(verdict)
    await mkdir(this.#deps.scratch, { recursive: true, mode: 0o700 })
    const folder = await mkdtemp(join(this.#deps.scratch, "cold-"))
    const started = performance.now()
    try {
      const checkpoints = new Map<string, MoveCheckpoint>()
      const captures = new Map<string, ColdCapture>()
      let bytes = 0
      for (const [index, member] of members.entries()) {
        const at = await mkdtemp(join(folder, `repository-${index}-`))
        captures.set(member.path, await this.#deps.capture(member, at))
      }
      // Fix the whole set before sending anything. An edit made while the
      // first upload is in flight must not be swept into the second one.
      await this.#covered(path, members)
      this.#registered(path, members)
      for (const [repository, { checkpoint, file }] of captures) {
        await account.send(checkpoint, file)
        // The account's own answer for the hash, not the upload's: only what it holds now lets the checkout go.
        const held = await account.heldBytes(checkpoint.sha256)
        if (held !== checkpoint.bytes) throw new Kept("The account doesn't hold the whole repository yet. It stays local.")
        checkpoints.set(repository, checkpoint)
        bytes += checkpoint.bytes
      }
      // An earlier repository can change while a later one is sent. Compare
      // all of them before the final open-file, ownership and layout checks.
      for (const captured of captures.values()) await captured.verify()
      const again = await this.#verdict(path, members, await this.#deps.settings())
      if (again) throw new Kept(again === HOT ? "Its Thread was worked in since; it stays." : again)
      this.#registered(path, members)
      await this.#deps.retire(path, checkpoints)
      hostLog("storage", "a cold Thread's worktree went to the account", { repositories: members.length, bytes, ms: Math.round(performance.now() - started) })
    } catch (error) {
      if (!(error instanceof Kept)) hostWarn("storage", "a cold Thread's worktree couldn't go to the account", { path, repositories: members.length, error: errorMessage({ error }) })
      throw error
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}

/** A verdict that isn't the cold tier's: the Thread is hot. */
const HOT = "hot"
