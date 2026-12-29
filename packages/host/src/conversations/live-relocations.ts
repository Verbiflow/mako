import { hostLog, hostWarn } from "../base/host-log.js"
import { present } from "../base/present.js"
import { nativeVerificationPending } from "../contracts/native-verification.js"
import { resumesElsewhere } from "../harnesses/index.js"
import type { Relocation } from "../workspaces/index.js"
import { activeBinding, launched, type LiveAccess, type Resident } from "./live-runtime.js"

type RelocationAccess = Pick<LiveAccess, "dependencies" | "load" | "flush" | "hibernate" | "wake" | "reopens" | "moves">

/**
 * Conversations moving to another folder under their own native session, as
 * a Thread's move into its worktree moves them, when their harness goes on
 * there (`resume.elsewhere`).
 */
export class LiveRelocations {
  private readonly access: RelocationAccess
  private readonly waiters = new Set<() => void>()

  constructor(access: RelocationAccess) {
    this.access = access
  }

  /**
   * Move an idle conversation to another folder: the provider sleeps and the
   * folder changes. One that hasn't launched yet just changes folder, and
   * like any fork made in another folder, forks its source's native session
   * there where its harness goes on in another folder (`resume.elsewhere`),
   * and otherwise starts there from its transcript. Returns the folder it
   * left, or undefined, with nothing changed, when it can't; the caller forks
   * instead. `resumeMoved` proves the move. `closed`: one the person closed goes too, for when they open it again. A
   * folder that isn't there is none to go on in, unless the caller makes it once the conversation sleeps (`making`).
   */
  async relocate(id: string, cwd: string, { closed = false, making = false }: { closed?: boolean; making?: boolean } = {}): Promise<string | undefined> {
    if (!making && !await present(cwd)) {
      hostWarn("residency", "a conversation isn't moved to a folder that isn't there", { conversation: id, folder: cwd })
      return undefined
    }
    const resident = this.access.load(id)
    if (!resident) return undefined
    const shut = closed && resident.snapshot.session.status === "closed" && this.goesElsewhere(activeBinding(resident))
    if (!shut && this.relocates(resident).kind !== "now") return undefined
    const from = resident.snapshot.session.cwd
    if (from === cwd) return from
    if (resident.driver) await this.access.hibernate(resident, "workspace-move")
    const native = launched(activeBinding(resident))
    if (resident.driver || resident.waking || resident.opening || resident.closing || (native && !shut && !this.access.reopens(resident))) return undefined
    const { control } = resident.snapshot
    const ancestry = control?.ancestry
    const dropsFork = !native && control && ancestry?.nativeFork && !resumesElsewhere(this.access.dependencies.driver(ancestry.nativeFork.provider))
    resident.snapshot = {
      ...resident.snapshot,
      session: { ...resident.snapshot.session, cwd },
      ...dropsFork && { control: { ...control, ancestry: { ...ancestry, nativeFork: undefined } } },
    }
    this.access.flush(resident)
    hostLog("residency", "conversation relocated", { conversation: id, harness: resident.snapshot.session.harness, nativeId: activeBinding(resident)?.nativeId })
    return from
  }

  /**
   * Resume a relocated conversation's native session in its new folder now,
   * sending nothing, so a harness that no longer goes on there is found out
   * during the move and not at the person's next message. When it doesn't
   * resume, the conversation goes back to `from`, asleep as it was, and the
   * reason comes back for the caller to fork instead. One that hasn't
   * launched has nothing to resume. A check that couldn't finish yet (whether
   * another process has the session open) says nothing against the new
   * folder: the conversation stays moved, asleep, and its next message checks
   * again, as that refusal says, rather than forking the Thread over it.
   */
  async resumeMoved(id: string, from: string): Promise<string | undefined> {
    const resident = this.access.load(id)
    if (!resident) return "The conversation closed during the move."
    if (!launched(activeBinding(resident))) return undefined
    if (resident.snapshot.session.connection === "hibernated") await this.access.wake(resident)
    const { connection, status, error } = resident.snapshot.session
    if (connection === "connected" && status === "ready") return undefined
    const reason = error ?? `The harness didn't resume the session (${connection}, ${status}).`
    const pending = error !== undefined && nativeVerificationPending(error)
    if (!resident.driver && !resident.waking && !resident.opening) {
      resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, ...!pending && { cwd: from }, connection: "hibernated", status: "ready", error: undefined } }
      this.access.flush(resident)
    }
    if (pending) {
      hostLog("residency", "a relocated conversation stays moved; its next message checks it again", { conversation: id, harness: resident.snapshot.session.harness })
      return undefined
    }
    hostWarn("residency", "a relocated conversation didn't resume", { conversation: id, harness: resident.snapshot.session.harness, error: reason })
    return reason
  }

  /** The project folder a conversation whose worktree was removed goes on in, when its harness resumes a session there. */
  homeFromRemovedWorktree(resident: Resident): string | undefined {
    const to = this.access.dependencies.projectFolderOfRemoved?.(resident.snapshot.session.cwd)
    if (!to) return undefined
    const binding = activeBinding(resident)
    if (binding?.nativeId && !resumesElsewhere(this.access.dependencies.driver(binding.provider))) return undefined
    return to
  }

  /**
   * Before a native start, and before `returnFromRemovedWorktree`: a conversation whose Thread worktree is gone (Mako
   * retired it once its Fin finished, or it was removed outside Mako) gets that worktree made again at the same path, so
   * its session resumes where it began, on its branch, and never in the project's own checkout. Undefined, with nothing
   * to wait for, when its folder is there. When it can't be made again the start goes on as for any removed worktree,
   * and why is kept for the hold its messages wait under if that start finds the folder gone (`folderRemake`).
   */
  restoreRetiredWorktree(resident: Resident): Promise<void> | undefined {
    if (resident.driver || resident.opening || resident.closing) return undefined
    return this.remake(resident, resident.snapshot.session.cwd)
  }

  /** `restoreRetiredWorktree` for a start already under way (`LiveLaunches`), in the folder it starts in. */
  remake(resident: Resident, cwd: string): Promise<void> | undefined {
    const remaking = this.access.dependencies.restoreWorktree?.(resident.snapshot.session.id, cwd)
    if (!remaking) return undefined
    return remaking.then((made) => {
      resident.folderRemake = made?.kind === "failed" ? { path: cwd, why: made.why, ...(made.project && { project: made.project }) } : undefined
    }, () => undefined)
  }

  /** Before a native start: a conversation whose worktree was removed goes on in the project folder it was made from. */
  returnFromRemovedWorktree(resident: Resident): void {
    if (resident.driver || resident.opening || resident.closing) return
    const from = resident.snapshot.session.cwd
    const to = this.homeFromRemovedWorktree(resident)
    if (!to) return
    resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, cwd: to } }
    this.access.flush(resident)
    hostLog("residency", "conversation returned from a removed worktree", { conversation: resident.snapshot.session.id, from, to })
  }

  /** Whether `relocate` would move this conversation now, and if not, why. */
  relocation(id: string): Relocation {
    const resident = this.access.load(id)
    return resident ? this.relocates(resident) : { kind: "never", reason: "isn't open" }
  }

  /**
   * `relocation` once nothing in the conversation holds it any longer, or
   * after `ms` as it is then.
   */
  async relocationWithin(id: string, ms: number): Promise<Relocation> {
    const deadline = Date.now() + ms
    let relocation = this.relocation(id)
    while (relocation.kind === "wait" && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          this.waiters.delete(done)
          resolve()
        }
        const timer = setTimeout(done, deadline - Date.now())
        this.waiters.add(done)
      })
      relocation = this.relocation(id)
    }
    return relocation
  }

  /** Whether nothing of it is stored against its folder yet, or its harness resumes a session in another. */
  private goesElsewhere(binding: ReturnType<typeof activeBinding>): boolean {
    return !launched(binding) || resumesElsewhere(this.access.dependencies.driver(binding.provider))
  }

  private relocates(resident: Resident): Relocation {
    const { session } = resident.snapshot
    const binding = activeBinding(resident)
    if (session.status === "closed") return { kind: "never", reason: "is closed" }
    if (!launched(binding)) {
      // Nothing of it is stored against its folder yet, so it starts wherever it is at its first launch.
      if (resident.driver) return { kind: "never", reason: "is starting its native session" }
    } else {
      if (!this.goesElsewhere(binding))
        return { kind: "never", reason: `runs on ${binding.provider}, which doesn't resume a session in another folder` }
    }
    // A Fin owns another Thread and provider; pausing this one leaves it running in its own checkout.
    const busy = this.access.moves.busy(resident, "provider")
    if (busy) return { kind: "wait", reason: busy }
    if (!resident.driver && !["hibernated", "disconnected"].includes(session.connection))
      return { kind: "never", reason: `is ${session.connection}` }
    return { kind: "now" }
  }

  /** Something that holds a move may have cleared: waiters look again, and so does the host. */
  changed(resident: Resident): void {
    for (const wake of this.waiters) wake()
    this.access.dependencies.settled?.(resident.snapshot.session.id)
  }
}
