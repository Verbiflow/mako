import { folderPause, releaseFolder, type FolderGone, type FolderHold } from "../contracts/folder-hold.js"
import type { FolderRecovery, LiveSummary } from "../contracts/live-conversations.js"
import { followFolder, isFolder, unmountedVolume } from "../base/folder-return.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { LiveAccess, Resident } from "./live-runtime.js"

type FolderAccess = Pick<LiveAccess, "dependencies" | "load" | "flush">

/**
 * Why a start found `path` gone, for its hold: a disk that isn't mounted; the Thread's worktree Mako couldn't make
 * again just before (`Resident.folderRemake`), or the project it's made from that moved; else moved, renamed or deleted.
 */
export function folderGone(path: string, remake: Resident["folderRemake"]): FolderGone {
  const volume = unmountedVolume(path)
  if (volume) return { kind: "volume", volume }
  if (remake?.path === path) return remake.project ? { kind: "moved", project: remake.project } : { kind: "worktree", why: sentence(remake.why) }
  return { kind: "moved" }
}

/** "its branch … was deleted" as a sentence of its own. */
const sentence = (why: string) => {
  const said = why.charAt(0).toUpperCase() + why.slice(1)
  return /[.!?]$/.test(said) ? said : `${said}.`
}

/**
 * Messages waiting for their conversation's folder (`FolderHold`). While any wait, the folder is followed
 * (`followFolder`, never polled), loaded conversation or not, across a restart too (`LiveSummary.folderHold`); once
 * it's there again they queue in order and the conversation starts as for a message just sent (`release`). The ways
 * back the hold offers are here too: Remake worktree, and Choose folder where the folder or its project moved.
 */
export class LiveFolderHolds {
  private readonly access: FolderAccess
  private readonly release: (resident: Resident) => void
  private readonly relocate: (id: string, cwd: string) => Promise<string | undefined>
  private readonly following = new Map<string, { path: string; stop: () => void }>()
  private stopped = false

  constructor(access: FolderAccess, parts: { release(resident: Resident): void; relocate(id: string, cwd: string): Promise<string | undefined> }) {
    this.access = access
    this.release = parts.release
    this.relocate = parts.relocate
  }

  /** On every write of a conversation's requests: its folder followed while any of them wait for it, and no longer after. */
  sync(resident: Resident): void {
    const id = resident.snapshot.session.id
    const path = folderPause(resident.snapshot.requests)?.hold.path
    this.follow(id, path)
  }

  /** At start: each conversation whose journal says a message waits for its folder, read in or not. */
  followListed(listing: readonly LiveSummary[]): void {
    for (const summary of listing) if (summary.folderHold) this.follow(summary.session.id, summary.folderHold)
  }

  stop(): void {
    this.stopped = true
    for (const { stop } of this.following.values()) stop()
    this.following.clear()
  }

  private follow(id: string, path: string | undefined): void {
    const current = this.following.get(id)
    if (current?.path === path) return
    current?.stop()
    this.following.delete(id)
    if (path === undefined || this.stopped) return
    // Heard off the write path that started it: a folder that's there already is let go of after this write, not in it.
    const stop = followFolder(path, () => queueMicrotask(() => this.back(id)))
    this.following.set(id, { path, stop })
  }

  /**
   * The folder is there again: what waited for it queues, in order, and goes. Nothing when it isn't, or nothing waits.
   * `there` is where the conversation goes on, when the person chose another folder for it.
   */
  back(id: string, there?: string): boolean {
    let resident: Resident | undefined
    try {
      resident = this.access.load(id)
    } catch (error) {
      hostWarn("live", "a conversation's folder is back, and the conversation couldn't be read", { conversation: id, error: errorMessage({ error }) })
      return false
    }
    const pause = resident && folderPause(resident.snapshot.requests)
    if (!resident || !pause) {
      this.follow(id, undefined)
      return false
    }
    if (!isFolder(there ?? pause.hold.path)) {
      this.follow(id, pause.hold.path)
      return false
    }
    const previous = resident.snapshot
    const session = previous.session
    resident.snapshot = {
      ...previous,
      session: session.status === "failed" ? { ...session, status: "ready", error: undefined, failureEvidence: undefined } : session,
      requests: releaseFolder(previous.requests),
    }
    resident.folderRemake = undefined
    try {
      this.access.flush(resident)
    } catch (error) {
      resident.snapshot = previous
      throw error
    }
    hostLog("live", "a conversation's folder is back; what waited for it goes", { conversation: id, path: pause.hold.path, waiting: pause.waiting })
    this.release(resident)
    return true
  }

  /** Remake worktree: the Thread's worktree made again where it was, and what waited for it sent. */
  async remake(id: string): Promise<FolderRecovery> {
    const { resident, hold } = this.held(id)
    if (!hold) return { kind: "back" }
    if (isFolder(hold.path)) return this.backNow(id)
    const made = await this.access.dependencies.restoreWorktree?.(id, hold.path)
    if (made?.kind === "failed") {
      resident.folderRemake = { path: hold.path, why: made.why, ...(made.project && { project: made.project }) }
      this.regone(resident, hold, folderGone(hold.path, resident.folderRemake))
      return { kind: "failed", why: sentence(made.why) }
    }
    if (!isFolder(hold.path)) return { kind: "failed", why: `Mako made no worktree here: ${hold.path} isn't in a worktree Mako made for this Thread.` }
    return this.backNow(id, made?.kind === "restored" ? made.note : undefined)
  }

  /**
   * Choose folder: `folder` is where the person says the conversation's folder is now. A worktree whose project moved is
   * made again from the project there (`remakeFrom`); any other folder becomes the conversation's own, its session
   * going on there as a move into a worktree's does (`LiveRelocations.relocate`). Then what waited goes.
   */
  async choose(id: string, folder: string): Promise<FolderRecovery> {
    const { resident, hold } = this.held(id)
    if (!hold) return { kind: "back" }
    if (!isFolder(folder)) return { kind: "failed", why: `${folder} isn't a folder on this computer.` }
    if (hold.gone.kind === "moved" && hold.gone.project) {
      const made = await this.access.dependencies.remakeWorktreeFrom?.(id, hold.path, folder)
      if (made?.kind === "failed") {
        resident.folderRemake = { path: hold.path, why: made.why, ...(made.project && { project: made.project }) }
        return { kind: "failed", why: sentence(made.why) }
      }
      return this.backNow(id, made?.kind === "restored" ? made.note : undefined)
    }
    const from = await this.relocate(id, folder)
    if (from === undefined) return { kind: "failed", why: "This conversation can't move to another folder now: its harness doesn't go on in another folder, or it's busy. Start a new Thread there and paste the message." }
    hostLog("live", "a conversation's missing folder was chosen where it is now", { conversation: id, from, to: folder })
    return this.backNow(id, undefined, folder)
  }

  private held(id: string) {
    const resident = this.access.load(id)
    if (!resident) throw new Error("This conversation isn't open on this computer.")
    return { resident, hold: folderPause(resident.snapshot.requests)?.hold }
  }

  private backNow(id: string, note?: string, there?: string): FolderRecovery {
    this.back(id, there)
    return note ? { kind: "back", note } : { kind: "back" }
  }

  /** What a try found the folder gone for now, on every message waiting for it. */
  private regone(resident: Resident, hold: FolderHold, gone: FolderGone): void {
    const next: FolderHold = { ...hold, gone }
    resident.snapshot = { ...resident.snapshot, requests: resident.snapshot.requests.map((request) => (request.folder ? { ...request, folder: next } : request)) }
    this.access.flush(resident)
  }
}
