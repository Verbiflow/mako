import { projectLinks, useProjectLinks } from "./project-links"
import { projectPathKey } from "@mako/host/contracts/worktree-paths"
import { useEffect, useMemo } from "react"
import { toast } from "sonner"
import { workspaceName } from "@/lib/format"
import { threadFolderKey, type FolderMap, type ProjectRow } from "@/lib/thread-folders"
import { railAcpStore, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence } from "@/state/acp-presence"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { threadsStore, useThreads } from "@/state/thread-store"
import { useWorktrees, worktreesStore } from "@/state/worktrees"
import { PROJECT_THREADS, projectListFits } from "@mako/host/contracts/rail-choices"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { createHook } from "@/state/store"
import { preferenceScope } from "./preference"
import { learnProjectNames, projectNamesStore, unnamedProject, type ElsewhereFolder, type ProjectNames } from "./project-names"

const useProjectNames = createHook(projectNamesStore)

/** Each rail heading's project identity, by its folder key (`project-names.ts`). */
export function useProjectIdentities() {
  return useProjectNames((state) => state.identities)
}

/**
 * How a project is known on every device, for the account's pins, hides and places. First by its repository: the
 * token its portable name makes (`project-names.ts`), the same on every device with a clone of it. Then, for a folder
 * with no such name, by the Threads filed in it: worktree mappings tell us which folder a row belongs to here, a single
 * Thread can move and several Sessions can move with it, so each counts once and one filed in several folders is
 * ignored, and two or more must agree. Never by title, device name or path across desktops.
 */
export function projectThreads(refs: readonly ProjectRow[], live: readonly ProjectRow[], folderMap: FolderMap, tokens: ReadonlyMap<string, string> = projectNamesStore.get().tokens) {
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
  const byToken = new Map([...tokens].map(([folder, token]) => [token, folder]))
  const threadEvidence = (path: string) => {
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
  const evidence = (path: string) => tokens.get(path) ?? threadEvidence(path)
  const folder = (choice: string) => {
    const named = byToken.get(choice)
    if (named) return named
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

/** The rail's map: the worktrees' map, with the rows another device's verified link files here and the folders of one project (`project-names.ts`). */
function linkedFolders(map: FolderMap, linked: ReadonlyMap<string, string>, names?: Pick<ProjectNames, "same" | "names">): FolderMap {
  const same = names?.same ?? new Map<string, string>()
  const named = names?.names ?? new Map<string, string>()
  return linked.size || same.size || named.size
    ? Object.assign((path: string) => map(path), { ...linked.size && { linked }, ...same.size && { same }, ...named.size && { names: named } })
    : map
}

export function projectHeading(path: string) {
  const key = projectPathKey(path)
  return projectLinks.get().paths.get(key) ?? key
}

export function currentProjects() {
  return projectThreads(threadsStore.get().threads, selectAcpPresence(railAcpStore.get()), linkedFolders(worktreesStore.get().folderMap, projectLinks.get().rows, projectNamesStore.get()))
}

/**
 * The folders the rows are filed in, before folders of one project are one (`learnProjectNames`): this device's, each
 * asked its identity once, and other devices', each with its device and the identity its owner listed, where it did.
 */
function rowFolders(refs: readonly ProjectRow[], live: readonly ProjectRow[], folderMap: FolderMap): [Set<string>, Map<string, ElsewhereFolder>] {
  const folders = new Set<string>()
  const others = new Map<string, ElsewhereFolder>()
  for (const row of [...refs, ...live]) {
    const folder = threadFolderKey(row, folderMap)
    if (!folder) continue
    if (!("elsewhere" in row && row.elsewhere)) folders.add(folder)
    // One of its rows without the identity says nothing against another's that has it.
    else if (!folderMap.linked?.has(row.key) && !others.get(folder)?.identity)
      others.set(folder, { device: row.elsewhere, ...row.projectIdentity && { identity: row.projectIdentity } })
  }
  return [folders, others]
}

/** Reuse the rail's unfiltered lists. No lookup waits on the host or needs a repository scan. */
export function useRailProjects() {
  const refs = useThreads((state) => state.threads)
  const live = useRailAcp(selectAcpPresence)
  const map = useWorktrees((state) => state.folderMap)
  const linked = useProjectLinks(state => state.rows)
  const same = useProjectNames((state) => state.same)
  const names = useProjectNames((state) => state.names)
  const filedMap = useMemo(() => linkedFolders(map, linked), [map, linked])
  const folderMap = useMemo(() => linkedFolders(map, linked, { same, names }), [map, linked, same, names])
  const pins = usePrefs((prefs) => prefs.railProjectPins)
  const hidden = usePrefs((prefs) => prefs.railHiddenProjects)
  const slots = usePrefs((prefs) => prefs.railProjectSlots)
  const localPins = usePrefs((prefs) => prefs.pinnedProjects)
  const localHidden = usePrefs((prefs) => prefs.hiddenProjects)
  const tokens = useProjectNames((state) => state.tokens)
  useEffect(() => learnProjectNames(...rowFolders(refs, live, filedMap)), [refs, live, filedMap])
  return useMemo(() => {
    const pinnedProjects = localPins.map(projectHeading)
    const hiddenProjects = localHidden.map(projectHeading)
    if (!linked.size && !pins.length && !hidden.length && !slots.length) return { folderMap, pinnedProjects, hiddenProjects, slots }
    const projects = projectThreads(refs, live, folderMap, tokens)
    return { folderMap, pinnedProjects: projects.paths(pins, pinnedProjects), hiddenProjects: projects.paths(hidden, hiddenProjects), slots: projects.order(slots) }
  }, [refs, live, linked, folderMap, pins, hidden, slots, localPins, localHidden, tokens])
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
  if (next && projectListFits(next)) {
    setPref(name, next)
    return
  }
  setPref(local, [path, ...prefs[local]])
  // A project whose remote is still being read moves to the account once it is (`promoteLocalChoices`). Otherwise the
  // person's other devices won't have this choice: say so, and why, rather than let it look like it follows them.
  if (!evidence && !unnamedProject(path)) return
  const what = name === "railProjectPins" ? "Pinned" : "Hidden"
  const why = evidence ? "Your account keeps no more project choices." : "It has no Git remote your other devices know it by."
  console.warn(`a project choice stays on this device ${JSON.stringify({ choice: name, why })}`)
  toast(`${what} ${workspaceName(path)} on this device only`, { description: why })
}

/**
 * Choices kept on this device only because the project had no name yet (`project-names.ts`) move to the account once
 * it has one, so they follow the person from then on. Only once this window knows the account's own lists.
 */
function promoteLocalChoices(): void {
  if (!preferenceScope.get().generation) return
  const { tokens } = projectNamesStore.get()
  for (const [name, local] of [["railProjectPins", "pinnedProjects"], ["railHiddenProjects", "hiddenProjects"]] as const) {
    const prefs = prefsStore.get()
    const moving = prefs[local].filter((key) => tokens.has(projectHeading(key)))
    if (!moving.length) continue
    const projects = currentProjects()
    const held = new Set(prefs[name].map((choice) => projects.folder(choice)))
    const added = moving.flatMap((key) => (held.has(projectHeading(key)) ? [] : [tokens.get(projectHeading(key))!]))
    const next = [...added, ...prefs[name]]
    if (!projectListFits(next)) continue
    if (added.length) setPref(name, next)
    setPref(local, prefs[local].filter((key) => !moving.includes(key)))
  }
}
projectNamesStore.subscribe(promoteLocalChoices)
preferenceScope.subscribe(promoteLocalChoices)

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
