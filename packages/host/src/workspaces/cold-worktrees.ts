import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { localWords } from "@mako/protocol/computer-words"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { ReclaimItem } from "../contracts/storage.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, type ThreadWorktree, type WorktreeRetentionSettings } from "../contracts/thread-worktrees.js"

/** How many checkouts one of Mako's own passes takes to the account: each is a capture and an upload. */
const PASS_CHECKOUTS = 4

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
  /** One repository as it stands, into `folder` (`ThreadWorktreeService.coldCapture`). */
  capture(worktree: ThreadWorktree, folder: string): Promise<{ checkpoint: MoveCheckpoint; file: string }>
  /** The checkout retired, kept on record with each repository's checkpoint (`ThreadWorktreeService.remove`). */
  retire(path: string, checkpoints: ReadonlyMap<string, MoveCheckpoint>): Promise<void>
  /** A folder of Mako's for the bundles while they go up. */
  scratch: string
  now?(): number
}

class Kept extends Error {}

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
export class ColdWorktrees {
  readonly store = "cold"
  readonly #deps: Deps
  #pass: Promise<number> | undefined
  #remaining = new Set<string>()

  constructor(deps: Deps) { this.#deps = deps }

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
    for (const item of items) {
      try {
        await this.#takeToAccount(item.path)
        outcome.set(item.id, true)
      } catch (error) {
        outcome.set(item.id, error instanceof Error ? error.message : "It couldn't go to the account; it stays.")
      }
    }
    return outcome
  }

  /** Mako's own pass: a few cold checkouts at a time, oldest first. How many went. */
  run(): Promise<number> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<number> {
    // A few permanently oversized checkouts must not take every hourly pass.
    const ready = (await this.items()).filter((item) => item.class === "now").sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0))
    const left = ready.filter((item) => this.#remaining.has(item.id))
    const round = left.length ? left : ready
    const batch = round.slice(0, PASS_CHECKOUTS)
    this.#remaining = new Set(round.slice(PASS_CHECKOUTS).map((item) => item.id))
    const outcome = await this.reclaim(batch)
    let went = 0
    for (const [id, result] of outcome) {
      if (result === true) went += 1
      else hostLog("storage", "a cold worktree stayed", { id, why: result })
    }
    return went
  }

  #checkouts(): Map<string, ThreadWorktree[]> {
    const groups = new Map<string, ThreadWorktree[]>()
    for (const row of this.#deps.worktrees()) {
      const path = worktreeCheckout(row)
      groups.set(path, [...groups.get(path) ?? [], row])
    }
    return groups
  }

  /** Why it stays (`HOT` for a hot Thread), or "" when it may go. */
  async #verdict(path: string, members: readonly ThreadWorktree[], settings: Retention, openFiles = () => this.#deps.openFiles()): Promise<string> {
    const [first] = members
    if (!first) throw new Kept("It has no repository.")
    const quietAt = this.#deps.quietAt(first.thread)
    if (quietAt === undefined || this.#now() - quietAt < settings.days * 86_400_000 || this.#deps.leadsOpenFins(first.thread)) return HOT
    if (settings.kept.some(kept => kept === path || inside(kept, path)) || (settings.finishedFins === false && this.#deps.closedFinished(first.thread))) throw new Kept("Explicitly kept.")
    if (!inside(this.#deps.root, path) || (await realpath(path).catch(() => "")) !== path) throw new Kept("The checkout is outside Mako's worktrees or uses a link.")
    if (this.#deps.worktrees().some((row) => row.thread !== first.thread && (worktreeCheckout(row) === path || inside(path, row.path)))) throw new Kept("Shared with another Thread.")
    const open = await openFiles().catch(() => null)
    if (!open) throw new Kept("Open-file state is unavailable.")
    if (open.some((file) => file === path || inside(path, file)) || (await this.#deps.using(path)).length) throw new Kept("A process, provider, terminal or app has the checkout open.")
    return ""
  }

  async #takeToAccount(path: string): Promise<void> {
    const account = this.#deps.account()
    const unavailable = account ? await account.unavailable() : localWords("This Mac isn't connected to the Mako cloud.")
    if (!account || unavailable) throw new Kept(unavailable ?? "The account is unavailable.")
    const members = this.#checkouts().get(path)
    if (!members?.length) throw new Kept("The checkout is no longer registered.")
    const verdict = await this.#verdict(path, members, await this.#deps.settings())
    if (verdict === HOT) throw new Kept("Its Thread was worked in since; it stays.")
    if (verdict) throw new Kept(verdict)
    await mkdir(this.#deps.scratch, { recursive: true, mode: 0o700 })
    const folder = await mkdtemp(join(this.#deps.scratch, "cold-"))
    const started = performance.now()
    try {
      const checkpoints = new Map<string, MoveCheckpoint>()
      let bytes = 0
      for (const [index, member] of members.entries()) {
        const at = await mkdtemp(join(folder, `repository-${index}-`))
        const { checkpoint, file } = await this.#deps.capture(member, at)
        await account.send(checkpoint, file)
        // The account's own answer for the hash, not the upload's: only what it holds now lets the checkout go.
        const held = await account.heldBytes(checkpoint.sha256)
        if (held !== checkpoint.bytes) throw new Kept(`The account doesn't hold ${relative(path, member.path) || "the repository"} whole yet; it stays.`)
        checkpoints.set(member.path, checkpoint)
        bytes += checkpoint.bytes
      }
      // Looked at again after the uploads: a Thread worked in meanwhile keeps its checkout.
      const again = await this.#verdict(path, members, await this.#deps.settings())
      if (again) throw new Kept(again === HOT ? "Its Thread was worked in since; it stays." : again)
      await this.#deps.retire(path, checkpoints)
      hostLog("storage", "a cold Thread's worktree went to the account", { path, repositories: members.length, bytes, ms: Math.round(performance.now() - started) })
    } catch (error) {
      if (!(error instanceof Kept)) hostWarn("storage", "a cold Thread's worktree couldn't go to the account", { path, error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}

/** A verdict that isn't the cold tier's: the Thread is hot. */
const HOT = "hot"

function inside(root: string, path: string): boolean {
  const part = relative(root, path)
  return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !part.startsWith(sep)
}
