import { useEffect, type ReactNode } from "react"
import {
  WorkspaceFocusContext,
  workspaceFocusOf,
} from "@/components/stage/workspace-focus-context"
import { activeAcp, useAcp } from "@/state/acp"
import { actions, useSession } from "@/state/session"
import { useWorkspaceTransition } from "@/state/workspace-transition"
import { useTranscriptOwner } from "@/state/transcript-owner"
import { movedTo } from "@/state/thread-sessions"
import { useThreads } from "@/state/threads"
import { useWorktrees, workingFolder } from "@/state/worktrees"

export function WorkspaceFocusProvider({ children }: { children: ReactNode }) {
  const sessionCwd = useSession((state) => state.meta?.cwd)
  const sessionTitle = useSession((state) => state.meta?.sessionName)
  const sessionElsewhere = useSession((state) => state.elsewhere)
  const opened = useSession(state => state.workspaceOwner)
  const viewing = useThreads(
    (state) => state.opening?.ref ?? state.viewing?.ref
  )
  const liveId = useAcp((state) => activeAcp(state)?.key)
  const owner = useTranscriptOwner(liveId)
  const startedIn = useAcp((state) => activeAcp(state)?.cwd)
  const liveTitle = useAcp((state) => activeAcp(state)?.title)
  const liveThreadPath = useAcp((state) => activeAcp(state)?.threadPath)
  const peer = useAcp(state => {
    const active = activeAcp(state)
    return !!active?.rail?.source || active?.elsewhereKind === "runtime"
  })
  const startingOnDevice = useAcp(state => {
    const active = activeAcp(state)
    return active?.kind === "starting" && !!active.deviceTuning
  })
  const device = useAcp(state => activeAcp(state)?.elsewhere)
  const liveElsewhere = Boolean(device)
  // Follow a harness move the same way the on-screen Session does. A shell changing directories stays put.
  const moved = useThreads(state => movedTo(state, { threadPath: liveThreadPath, elsewhere: device }))
  const liveCwd = useWorktrees(state => moved ? workingFolder(state, { cwd: startedIn, currentCwd: moved }) : startedIn)
  const viewedCwd = useWorktrees(state => viewing && workingFolder(state, viewing))
  const remoteWorktree = useAcp(state => Boolean(activeAcp(state)?.rail?.worktree))
  // A saved page or a refused read cannot open the remote workspace.
  const liveOff = useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" && (active.copy || active.readRefusal) ? (active.elsewhere ?? "Its computer") : undefined
  })
  const focus = workspaceFocusOf({
    sessionCwd,
    sessionTitle,
    viewing: viewing ? { path: viewing.path, title: viewing.title, cwd: viewedCwd } : undefined,
    live:
      liveId && (liveCwd || liveElsewhere)
        ? { owner: owner.generation, id: liveId, cwd: liveCwd ?? "", title: liveTitle, elsewhere: liveElsewhere, startingOnDevice, off: liveOff }
        : undefined,
    liveThreadPath,
    sessionElsewhere,
    sessionOwner: opened,
    switching: useWorkspaceTransition(state => state.kind !== "ready"),
  })

  if (focus.elsewhere) {
    if (peer) focus.peer = true
    focus.device = device
    focus.remoteWorktree = remoteWorktree
  }

  useEffect(() => {
    if (focus.cwd && !focus.ready) void actions.openWorkspace(focus.cwd, focus.elsewhere)
  }, [focus.cwd, focus.ready, focus.elsewhere, focus.identity])

  return (
    <WorkspaceFocusContext.Provider value={focus}>
      {children}
    </WorkspaceFocusContext.Provider>
  )
}
