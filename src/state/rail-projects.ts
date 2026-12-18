import { projectLinks, useProjectLinks } from "./project-links"
import { projectPathKey } from "@mako/host/contracts/worktree-paths"
import { useMemo } from "react"
import { threadFolderKey, type FolderMap, type ProjectRow } from "@/lib/thread-folders"
import { railAcpStore, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence } from "@/state/acp-presence"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { threadsStore, useThreads } from "@/state/thread-store"
import { useWorktrees, worktreesStore } from "@/state/worktrees"
import { PROJECT_THREADS, projectListFits } from "@mako/host/contracts/rail-choices"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * Worktree mappings tell us which folder a row belongs to here. There is no shared project ID.
 * A single Thread can move, and several Sessions can move with it. Count it once, and ignore
 * Threads filed in multiple folders. Never match by title, device name or path across desktops.
 */
export function projectThreads(refs: readonly ProjectRow[], live: readonly ProjectRow[], folderMap: FolderMap) {
  const folders = new Map<string, string>()
  const collect = (row: ProjectRow) => {
    if (!row.threadId) return
    const folder = threadFolderKey(row, folderMap)
    if (!folder) return
    const held = folders.get(row.threadId)
    folders.set(row.threadId, held === undefined || held === folder ? folder : "")
  }
  refs.forEach(collect)
  live.forEach(collect)

  // Only an edit needs candidates. Prefer recent Threads so an old row leaving the list costs less.
  const evidence = (path: string) => {
    const starts = new Map<string, number>()
    const remember = (row: ProjectRow) => {
      if (!row.threadId || folders.get(row.threadId) !== path) return
      const at = "path" in row ? Date.parse(row.startedAt ?? "") : row.createdAt
      starts.set(row.threadId, Math.max(starts.get(row.threadId) ?? 0, at || 0))
    }
    refs.forEach(remember)
    live.forEach(remember)
    const ids = [...starts.keys()].filter((id) => ThreadIdSchema.safeParse(id).success)
    ids.sort((a, b) => starts.get(b)! - starts.get(a)! || a.localeCompare(b))
    return ids.length >= 2 ? ids.slice(0, PROJECT_THREADS).join(".") : undefined
  }
  const folder = (choice: string) => {
    let match: string | undefined
    const seen = new Set<string>()
    for (const id of new Set(choice.split("."))) {
      const path = folders.get(id)
      if (!path) continue
      if (seen.has(path)) {
        if (match && match !== path) return undefined
        match = path
      }
      seen.add(path)
    }
    return match
  }
  return {
    evidence, folder,
    paths: (ids: string[], local: string[]) => ids.length ? [...new Set([...ids.flatMap((id) => folder(id) ?? []), ...local])] : local,
    order: (ids: readonly string[]) => ids.map((id) => folder(id) ?? id),
  }
}

function linkedFolders(map: FolderMap, linked: ReadonlyMap<string, string>): FolderMap {
  return linked.size ? Object.assign((path: string) => map(path), { linked }) : map
}

export function projectHeading(path: string) {
  const key = projectPathKey(path)
  return projectLinks.get().paths.get(key) ?? key
}

export function currentProjects() {
  return projectThreads(threadsStore.get().threads, selectAcpPresence(railAcpStore.get()), linkedFolders(worktreesStore.get().folderMap, projectLinks.get().rows))
}

/** Reuse the rail's unfiltered lists. No lookup waits on the host or needs a repository scan. */
export function useRailProjects() {
  const refs = useThreads((state) => state.threads)
  const live = useRailAcp(selectAcpPresence)
  const map = useWorktrees((state) => state.folderMap)
  const linked = useProjectLinks(state => state.rows)
  const folderMap = useMemo(() => linkedFolders(map, linked), [map, linked])
  const pins = usePrefs((prefs) => prefs.railProjectPins)
  const hidden = usePrefs((prefs) => prefs.railHiddenProjects)
  const slots = usePrefs((prefs) => prefs.railProjectSlots)
  const localPins = usePrefs((prefs) => prefs.pinnedProjects)
  const localHidden = usePrefs((prefs) => prefs.hiddenProjects)
  return useMemo(() => {
    const pinnedProjects = localPins.map(projectHeading)
    const hiddenProjects = localHidden.map(projectHeading)
    if (!linked.size && !pins.length && !hidden.length && !slots.length) return { folderMap, pinnedProjects, hiddenProjects, slots }
    const projects = projectThreads(refs, live, folderMap)
    return { folderMap, pinnedProjects: projects.paths(pins, pinnedProjects), hiddenProjects: projects.paths(hidden, hiddenProjects), slots: projects.order(slots) }
  }, [refs, live, linked, folderMap, pins, hidden, slots, localPins, localHidden])
}

function chooseProject(path: string, name: "railProjectPins" | "railHiddenProjects", chosen?: boolean) {
  const local = name === "railProjectPins" ? "pinnedProjects" : "hiddenProjects"
  const prefs = prefsStore.get()
  if (chosen === false && !prefs[name].length && !prefs[local].length) return
  const projects = currentProjects()
  const remaining = prefs[name].filter((id) => projects.folder(id) !== path)
  const here = prefs[local].some(key => projectHeading(key) === path)
  const there = remaining.length !== prefs[name].length
  if (chosen === (here || there)) return
  if (here || there) {
    if (here) setPref(local, prefs[local].filter((key) => projectHeading(key) !== path))
    if (there) setPref(name, remaining)
    return
  }
  const evidence = projects.evidence(path)
  const next = evidence && [evidence, ...remaining]
  if (next && projectListFits(next)) setPref(name, next)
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
