import { useEffect } from "react"
import { drivePath } from "@mako/host/contracts/worktree-paths"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { workspaceName } from "@/lib/format"
import type { GitStatus } from "@/lib/types"
import { followCheckouts, useCheckoutHead } from "@/state/checkout-heads"
import { useCloudHold } from "@/state/cloud-recovery"
import { useSession } from "@/state/session"
import { useWorkspaceTransition } from "@/state/workspace-transition"
import { useRepositoryWorktree } from "@/state/worktrees"

/** Changes owns repository selection. A matching path alone says nothing about which computer supplied it. */
export function useWorkspaceGit() {
  const focus = useWorkspaceFocus()
  const transition = useWorkspaceTransition(state => state)
  const held = useCloudHold(focus.elsewhere)
  const git = useSession(state => state.git)
  const failure = useSession(state => state.gitFailure)
  const elsewhere = useSession(state => state.elsewhere)
  const ready = focus.ready && transition.kind === "ready" && focus.elsewhere === elsewhere
  const snapshot = ready && !focus.off && !held && !failure && (focus.cwd ? git?.cwd === focus.cwd : !focus.elsewhere) ? git : undefined
  return { focus, transition, held, failure, snapshot }
}

export function selectedCheckout(git: GitStatus) {
  const { root, branch, head, repositories } = git
  const member = repositories?.find(entry => entry.root === root)
  if (!root || member?.unavailable || (repositories?.length && !member) || (!branch && !head)) return
  const name = branch ?? `Detached at ${head?.slice(0, 7)}`
  const label = git.operation === "rebase" ? `Rebasing · ${name}` : name
  const tracking = branch && git.upstream
  return {
    root, branch, label, repository: member?.label ?? workspaceName(root), member: member?.label,
    changed: git.files.length, ahead: tracking ? git.ahead : 0, behind: tracking ? git.behind : 0,
  }
}

/** A local checkout head tells us about a linked worktree. Only Git status names the selected branch. */
export function useCurrentCheckout(reported?: string, device?: string) {
  // The host reads Git in a local drive's plain spelling, whichever one the harness reported (`workspaceFocusOf`).
  const cwd = reported && drivePath(reported)
  const { focus, transition, held, failure, snapshot } = useWorkspaceGit()
  const sameDevice = focus.elsewhere ? !!device && device === focus.device : !device
  const git = snapshot?.cwd === cwd && sameDevice ? snapshot : undefined
  const selected = git && selectedCheckout(git)
  const root = focus.elsewhere ? undefined : selected?.root
  const worktree = useRepositoryWorktree(root)
  const local = root && !worktree && !selected?.member ? cwd : undefined
  useEffect(() => {
    if (local) followCheckouts([local])
  }, [local])
  const head = useCheckoutHead(local)
  const outside = head?.linked
  if (!selected) {
    const unavailable = focus.off || held || failure || transition.kind === "failed"
    const empty = git && !git.root && !git.repositories?.length && !git.discoveryLimited
    if (empty) return { message: device ? "No repository" : "No Git" }
    return { message: git || unavailable ? "Git unavailable" : "Reading Git…" }
  }
  const folder = worktree?.path ?? (selected.member ? selected.root : cwd ?? selected.root)
  const linked = Boolean(worktree || outside || focus.remoteWorktree)
  const kind = linked ? "Worktree" : device ? "Checkout" : "Project folder"
  const where = [device, selected.repository, kind + (outside ? " made outside Mako" : "")].filter(Boolean).join(" · ")
  return { selected, folder, worktree, outside, where, linked, checking: Boolean(local && head === undefined) }
}
