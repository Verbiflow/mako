import { useMemo } from "react"
import { threadFolderKey, type FolderMap, type ProjectRow } from "@/lib/thread-folders"
import { railAcpStore, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence } from "@/state/acp-presence"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { threadsStore, useThreads } from "@/state/thread-store"
import { useWorktrees, worktreesStore } from "@/state/worktrees"
import { SessionIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * A desktop knows folders, but no portable project ID. Save a Session filed there and resolve its owner’s
 * grouping on the other desktop. Never infer a match from a path, a repository name or a provider ID.
 * A Session listed under two different projects is ambiguous until the lists agree.
 */
export function projectSessions(refs: readonly ProjectRow[], live: readonly ProjectRow[], folderMap: FolderMap) {
  const folders = new Map<string, string>()
  const collect = (row: ProjectRow) => {
    if (!row.sessionId) return
    const folder = threadFolderKey(row, folderMap)
    if (!folder) return
    const held = folders.get(row.sessionId)
    folders.set(row.sessionId, held === undefined || held === folder ? folder : "")
  }
  refs.forEach(collect)
  live.forEach(collect)
  // Only a deliberate edit needs the reverse index. Pick the same Session in either input order.
  let sessions: Map<string, string> | undefined
  const session = (path: string) => {
    if (!sessions) {
      sessions = new Map()
      for (const [id, folder] of folders) {
        if (!folder) continue
        const held = sessions.get(folder)
        if ((held === undefined || id < held) && SessionIdSchema.safeParse(id).success) sessions.set(folder, id)
      }
    }
    return sessions.get(path)
  }
  return {
    session,
    folder: (session: string) => folders.get(session) || undefined,
    paths: (ids: string[], local: string[]) => ids.length ? [...new Set([...ids.flatMap((id) => folders.get(id) || []), ...local])] : local,
    order: (ids: readonly string[]) => ids.map((id) => folders.get(id) || id),
  }
}

export function currentProjects() {
  return projectSessions(threadsStore.get().threads, selectAcpPresence(railAcpStore.get()), worktreesStore.get().folderMap)
}

/** Reuse the rail's unfiltered lists. No lookup waits on the host or needs a repository scan. */
export function useRailProjects() {
  const refs = useThreads((state) => state.threads)
  const live = useRailAcp(selectAcpPresence)
  const folderMap = useWorktrees((state) => state.folderMap)
  const pins = usePrefs((prefs) => prefs.railProjectPins)
  const hidden = usePrefs((prefs) => prefs.railHiddenProjects)
  const slots = usePrefs((prefs) => prefs.railProjectSlots)
  const localPins = usePrefs((prefs) => prefs.pinnedProjects)
  const localHidden = usePrefs((prefs) => prefs.hiddenProjects)
  return useMemo(() => {
    if (!pins.length && !hidden.length && !slots.length) return { pinnedProjects: localPins, hiddenProjects: localHidden, slots }
    const projects = projectSessions(refs, live, folderMap)
    return { pinnedProjects: projects.paths(pins, localPins), hiddenProjects: projects.paths(hidden, localHidden), slots: projects.order(slots) }
  }, [refs, live, folderMap, pins, hidden, slots, localPins, localHidden])
}

function chooseProject(path: string, name: "railProjectPins" | "railHiddenProjects", chosen?: boolean) {
  const local = name === "railProjectPins" ? "pinnedProjects" : "hiddenProjects"
  const prefs = prefsStore.get()
  if (chosen === false && !prefs[name].length && !prefs[local].length) return
  const projects = currentProjects()
  const remaining = prefs[name].filter((id) => projects.folder(id) !== path)
  const here = prefs[local].includes(path)
  const there = remaining.length !== prefs[name].length
  if (chosen === (here || there)) return
  if (here || there) {
    if (here) setPref(local, prefs[local].filter((key) => key !== path))
    if (there) setPref(name, remaining)
    return
  }
  const session = projects.session(path)
  if (session) setPref(name, [session, ...remaining].slice(0, 400))
  else setPref(local, [path, ...prefs[local]])
}

export function togglePinnedProject(path: string) {
  chooseProject(path, "railProjectPins")
}

export function setProjectHidden(path: string, hidden: boolean) {
  chooseProject(path, "railHiddenProjects", hidden)
}

/** Working in a hidden project brings it back. */
export function revealWorkedProject(cwd: string | undefined) {
  const key = threadFolderKey({ cwd })
  if (key) setProjectHidden(key, false)
}
