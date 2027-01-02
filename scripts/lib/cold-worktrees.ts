import { WorktreeHold } from "@mako/host/workspaces/worktree-hold"
import { previewFiles, type OpenFiles } from "@mako/host/workspaces/open-files"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { join, sep } from "node:path"
import { relativeInFolder, strictlyInside } from "@mako/host/base/real-folders"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { traceOp } from "@mako/host/base/host-log"
import type { ReclaimItem } from "@mako/host/contracts/storage"
import type { ThreadId } from "@mako/host/contracts/thread-identity"
import { worktreeCheckout, type ThreadWorktree, type WorktreeRetentionSettings } from "@mako/host/contracts/thread-worktrees"
import { coveredCheckout, type ColdCapture } from "@mako/host/workspaces/cold-worktree-checkpoint"
import { MoveCheckpointError } from "@mako/host/workspaces/move-checkpoint"
import { explicitlyKept } from "@mako/host/workspaces/worktree-retention"
import { UnavailableSource } from "@mako/host/workspaces/worktree-sources"

export type { ColdAccount } from "@mako/host/workspaces/cold-checkpoint-store"
import type { ColdAccount } from "@mako/host/workspaces/cold-checkpoint-store"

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

const blockers = {
  source: "Restore the original project before retiring this checkout.",
  conflicts: "Resolve the Git conflicts before retiring this checkout.",
  "too-large": "This checkout exceeds the checkpoint size limit. It stays local.",
}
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

/** Create retired checkout fixtures for restore and failure tests. */
export class ColdWorktrees {
  readonly store = "cold"
  readonly #deps: Deps
  constructor(deps: Deps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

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
        class: verdict ? "keep" : "approve",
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
      if (item.class !== "approve") {
        outcome.set(item.id, item.reason)
        continue
      }
      try {
        await this.#takeToAccount(item.path, item.thread)
        outcome.set(item.id, true)
      } catch (error) {
        outcome.set(item.id, stayed(error instanceof Error ? error : new Error()).why)
      }
    }
    return outcome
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

  async #available(path: string, thread: ThreadId, openFiles: OpenFiles) {
    if (!strictlyInside(this.#deps.root, path) || (await realpath(path).catch(() => "")) !== path) throw new Kept("The checkout is outside Mako's worktrees or uses a link.", "outside-worktrees")
    if (this.#deps.worktrees().some((row) => row.thread !== thread && (relativeInFolder(path, row.path) !== undefined || relativeInFolder(worktreeCheckout(row), path) !== undefined))) throw new Kept("Shared with another Thread.", "shared")
    const open = await openFiles(path).catch(() => null)
    if (!open) throw new Kept("Open-file state is unavailable.", "open-files-unknown")
    const occupied = "A process, provider, terminal or app has the checkout open."
    for (const file of open) {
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
      await check()
      await this.#deps.retire(path, checkpoints, check)
      op.ok({ repositories: members.length, checkpointBytes: bytes, leftOut: [...captures.values()].reduce((sum, { leftOut }) => sum + leftOut.count, 0) })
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

export async function retireFixture(cold: ColdWorktrees) {
  const results = await cold.reclaim(await cold.items())
  return [...results.values()].filter(value => value === true).length
}
