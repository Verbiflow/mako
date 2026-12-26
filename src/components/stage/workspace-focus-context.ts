import { createContext, useContext } from "react"
import { drivePath } from "@mako/host/contracts/worktree-paths"

interface WorkspaceFocus {
  cwd?: string
  title?: string
  identity: string
  ready: boolean
  peer?: boolean
  remoteWorktree?: boolean
  device?: string
  /** The cloud conversation whose folder `cwd` is, read on its machine. Two of one repository share a path, never this. */
  elsewhere?: string
  /**
   * The computer that has the folder is off, so the conversation reads from its copy in the account: nothing of its
   * folder is asked for, and its panels say so (the device's name) instead of waiting on it.
   */
  off?: string
}

export const WorkspaceFocusContext = createContext<WorkspaceFocus>({
  identity: "none",
  ready: true,
})

export function workspaceFocusOf({
  sessionCwd,
  sessionTitle,
  viewing,
  live,
  liveThreadPath,
  sessionElsewhere,
  sessionOwner,
  switching,
}: {
  sessionCwd?: string
  /** The cloud conversation the workspace's folder was opened for, if any. */
  sessionElsewhere?: string
  sessionOwner?: number
  switching?: boolean
  sessionTitle?: string
  viewing?: { path: string; cwd?: string; title?: string }
  live?: { owner?: number; id: string; cwd: string; title?: string; elsewhere?: boolean; startingOnDevice?: boolean; off?: string }
  liveThreadPath?: string
}): WorkspaceFocus {
  const viewingOwnsFocus = Boolean(
    viewing && (!live || viewing.path !== liveThreadPath)
  )
  // A harness on Windows can report a local drive's folder in the extended spelling (`\\?\C:\…`, Codex does), which
  // the host refuses to open as written: it's opened, and compared with the host's folder, in the plain one.
  const reported = viewingOwnsFocus ? viewing?.cwd : live?.cwd ?? sessionCwd
  const cwd = reported && drivePath(reported)
  const title = viewingOwnsFocus
    ? viewing?.title
    : live?.title ?? sessionTitle
  const identity = viewingOwnsFocus
    ? `thread:${viewing?.path}`
    : live
      ? `live:${live.id}`
      : `workspace:${sessionCwd ?? "none"}`
  // An unlisted or closed remote Thread cannot donate its last path to a local workspace.
  if (!viewing && !live && sessionElsewhere) return { identity, title, elsewhere: sessionElsewhere, ready: false }
  // The starting folder may only exist on the other device. Wait for its actual checkout and owner.
  if (!viewingOwnsFocus && live?.startingOnDevice) return { identity, title, ready: false }
  const elsewhere = !viewingOwnsFocus && live?.elsewhere ? live.id : undefined
  const off = !viewingOwnsFocus ? live?.off : undefined
  // A folder on a computer that's off isn't opened: there's nothing to read it with until it's back.
  const focus: WorkspaceFocus = { cwd, title, identity, ready: Boolean(off) || !cwd || (cwd === sessionCwd && elsewhere === sessionElsewhere) }
  if (elsewhere) {
    focus.elsewhere = elsewhere
    if (!off && live?.owner !== undefined) {
      focus.identity += ":" + live.owner
      if (cwd && live.owner !== sessionOwner) focus.ready = false
    }
  }
  // Returning to A before B answers still requires rebinding A. The session
  // snapshot may say A while the host has already started switching to B.
  if (switching && cwd && live && !off) focus.ready = false
  if (off) focus.off = off
  return focus
}

export function useWorkspaceFocus() {
  return useContext(WorkspaceFocusContext)
}
