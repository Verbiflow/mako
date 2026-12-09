import { formatChord } from "@/extend/commands"
import { fuzzy } from "@/lib/fuzzy"
import { completePath, projectNameProblem, tildePath, type ProjectQuery } from "@/lib/project-query"
import type { FolderBrowse, FoundCheckout, FoundCheckouts } from "@mako/host/contracts/projects"
import type { CloneView, OpenProjectMode, RecentProject } from "@/state/open-project"
import { localWords } from "@mako/protocol/computer-words"

/** Recents the palette shows with nothing typed. */
export const RECENT_SHOWN = 8
/** Found checkouts it shows with nothing typed. */
export const FOUND_SHOWN = 5

/** What a row's icon shows, which the palette draws. */
export type ProjectRowIcon = "folder" | "folder-git" | "folder-open" | "folder-plus" | "folder-search" | "download" | "file" | "shield"

/**
 * What choosing a row does. `recent` opens its newest Thread under ⌘; `clone` and a named `make` choose another
 * folder under ⌥.
 */
export type ProjectRowAction =
  | { kind: "open"; path: string }
  | { kind: "recent"; project: RecentProject }
  | { kind: "mode"; mode: OpenProjectMode }
  | { kind: "finder" }
  | { kind: "clone"; repository: string; into: string }
  | { kind: "clone-elsewhere"; repository: string }
  | { kind: "retry-clone"; id: string; repository: string; into: string; signIn: boolean }
  | { kind: "make"; path: string; git: boolean; name?: string }
  | { kind: "privacy" }
  | { kind: "scan-guarded" }

/** One line of the palette. Without `action` it's a quiet line to read, which the cursor steps over. */
export interface ProjectRow {
  id: string
  section: string
  icon: ProjectRowIcon
  title: string
  detail?: string
  badge?: string
  keys?: string[]
  /** What the selected row says its keys do, beside them. */
  keysLabel?: string
  /** Tab puts this in the field: a folder's path with a slash, to go into it. */
  complete?: string
  action?: ProjectRowAction
  /** A clone under way: its progress in percent, or null before Git says. */
  progress?: number | null
  wrap?: boolean
}

/** What Open project's list is drawn from: what's typed and what the window and the host know. */
export interface ProjectRowsInput {
  query: string
  parsed: ProjectQuery
  mode: OpenProjectMode
  recent: readonly RecentProject[]
  /** Checkouts found on this Mac that Mako has no Thread in (`newFound`). */
  fresh: readonly FoundCheckout[]
  found: FoundCheckouts | undefined
  home: string | undefined
  /** Where a clone or a new project goes (`cloneDirectory`). */
  into: string | undefined
  /** The folders under what's typed, once the host has answered for it. */
  listing: FolderBrowse | undefined
  /** The clone this palette started, as the host last reported it. */
  clone: CloneView | undefined
  /** Making a folder: its failure, once the host said it. */
  creating: { path: string; error?: string } | undefined
  adopt: { folder: string; title: string } | undefined
  /** A recent project's checked-out branch, as the rail says it. */
  branch: (path: string) => string | undefined
  /** When a recent project was last worked in, as words. */
  when: (at: number) => string
}

/**
 * Open project's rows for what's typed: nothing, its recent projects, the checkouts found on this Mac and the ways to
 * start something new; a path, its folders (Tab goes in) and Create for one that's missing; a GitHub address, its
 * clone (or the checkout already here); words, the projects they find. A clone this palette started stands alone
 * while it runs or after it failed.
 */
export function projectRows(input: ProjectRowsInput): ProjectRow[] {
  const { parsed, mode, recent, fresh, found, into, listing, clone, creating, adopt } = input
  const name = input.query.trim()
  const tilde = (path: string) => tildePath(path, input.home)
  const known = new Set(recent.map((each) => each.path))
  const list: ProjectRow[] = []
  const recentRow = (project: RecentProject): ProjectRow => ({
    id: `recent:${project.path}`,
    section: "Recent",
    icon: "folder",
    title: project.name,
    detail: [tilde(project.path), input.branch(project.path), input.when(project.at)].filter(Boolean).join(" · "),
    action: { kind: "recent", project },
    ...(project.latest && { keys: formatChord("mod+enter"), keysLabel: "Latest Thread" }),
  })
  const foundRow = (checkout: FoundCheckout): ProjectRow => ({
    id: `found:${checkout.path}`,
    section: localWords("On this Mac"),
    icon: "folder-git",
    title: checkout.name,
    detail: [tilde(checkout.path), checkout.remote, checkout.branch].filter(Boolean).join(" · "),
    action: { kind: "open", path: checkout.path },
  })
  const startRows: ProjectRow[] = [
    { id: "start:clone", section: "Start something new", icon: "download", title: "Clone from GitHub…", action: { kind: "mode", mode: "clone" } },
    { id: "start:new", section: "Start something new", icon: "folder-plus", title: "New empty project…", action: { kind: "mode", mode: "create" } },
    { id: "start:finder", section: "Start something new", icon: "folder-search", title: "Choose in Finder…", keys: formatChord("mod+shift+o"), action: { kind: "finder" } },
  ]

  if (clone && (clone.state.kind === "cloning" || clone.state.kind === "failed")) {
    if (clone.state.kind === "cloning")
      list.push({
        id: `clone:${clone.id}`,
        section: "Clone",
        icon: "download",
        title: `Cloning ${clone.repository} into ${tilde(clone.path)}`,
        detail: clone.state.phase,
        keys: ["Esc"],
        keysLabel: "Cancel",
        progress: clone.state.percent ?? null,
        wrap: true,
      })
    else {
      const signIn = clone.state.signIn
      list.push({
        id: `clone:${clone.id}`,
        section: "Clone",
        icon: "download",
        title: clone.state.message,
        wrap: true,
        keys: ["↩"],
        keysLabel: signIn ? "Try again" : "Clone into…",
        action: { kind: "retry-clone", id: clone.id, repository: clone.repository, into: clone.into, signIn },
      })
    }
    return list
  }

  if (mode === "create") {
    const problem = projectNameProblem(name)
    if (!name) list.push({ id: "create:hint", section: "New project", icon: "folder-plus", title: `Type a name; it's made in ${into ? tilde(into) : "your home folder"}`, detail: "with git init" })
    else if (problem) list.push({ id: "create:problem", section: "New project", icon: "folder-plus", title: problem, wrap: true })
    else if (into) {
      const path = `${into}/${name}`
      if (listing?.exact.kind === "folder") list.push({ id: "create:open", section: "New project", icon: "folder-open", title: `Open ${tilde(path)}`, detail: "already there", action: { kind: "open", path } })
      else if (listing?.exact.kind === "file") list.push({ id: "create:file", section: "New project", icon: "file", title: `${tilde(path)} is a file; pick another name` })
      else list.push({ id: "create:make", section: adopt ? `Turn “${adopt.title}” into a project` : "New project", icon: "folder-plus", title: adopt ? `Move it to ${tilde(path)}` : `Create ${tilde(path)}`, detail: adopt ? "with git init; its Thread goes on there" : "with git init", keys: formatChord("alt+enter"), keysLabel: "Make it elsewhere", action: { kind: "make", path, git: true, name } })
    }
    if (creating?.error) list.push({ id: "create:error", section: "New project", icon: "folder-plus", title: creating.error, wrap: true })
    return list
  }

  if (mode === "clone" && parsed.kind !== "repository") {
    list.push({ id: "clone:hint", section: "Clone", icon: "download", title: name ? "That isn't a GitHub repository. Try owner/name, or paste its address." : `Clones go in ${into ? tilde(into) : "your home folder"}`, detail: name ? undefined : "Settings › Projects & Git › Clone into" })
    return list
  }

  if (parsed.kind === "repository") {
    const { owner, name: repo } = parsed.repository
    const label = `${owner}/${repo}`
    const target = into ? `${into}/${repo}` : undefined
    const cloned =
      listing?.exact.kind === "folder" && listing.exact.repository?.toLowerCase() === label.toLowerCase() ? listing.exact.path
        : (found?.checkouts ?? []).find((each) => each.remote?.toLowerCase() === label.toLowerCase())?.path
    if (cloned) list.push({ id: "repo:open", section: "Clone", icon: "folder-git", title: `Open ${tilde(cloned)}`, detail: "already cloned", badge: known.has(cloned) ? "In Mako" : undefined, action: { kind: "open", path: cloned } })
    if (into && target && cloned !== target) {
      const taken = listing?.exact.kind === "folder" || listing?.exact.kind === "file"
      list.push(taken
        ? { id: "repo:taken", section: "Clone", icon: "download", title: `${tilde(target)} already exists`, detail: "Clone into another folder", keys: ["↩"], action: { kind: "clone-elsewhere", repository: label } }
        : { id: "repo:clone", section: "Clone", icon: "download", title: `Clone ${label} into ${tilde(target)}`, action: { kind: "clone", repository: label, into } })
    }
    list.push({ id: "repo:elsewhere", section: "Clone", icon: "folder-search", title: "Clone into…", keys: formatChord("alt+enter"), action: { kind: "clone-elsewhere", repository: label } })
    return list
  }

  if (parsed.kind === "path") {
    const exact = listing?.exact
    const entries: ProjectRow[] = (listing?.entries ?? []).map((entry) => ({
      id: `dir:${entry.path}`,
      section: "Folders",
      icon: entry.git ? "folder-git" : "folder",
      title: `${entry.name}/`,
      badge: known.has(entry.path) ? "In Mako" : undefined,
      complete: completePath(parsed.text, entry.name),
      keys: ["⇥"],
      keysLabel: "Go in",
      action: { kind: "open", path: entry.path },
    }))
    if (exact?.kind === "folder") list.push({ id: `open:${exact.path}`, section: "Folders", icon: exact.git ? "folder-git" : "folder-open", title: `Open ${tilde(exact.path)}`, badge: known.has(exact.path) ? "In Mako" : undefined, action: { kind: "open", path: exact.path } })
    list.push(...entries)
    if (exact?.kind === "missing") list.push({ id: `create:${exact.path}`, section: "Folders", icon: "folder-plus", title: `Create ${tilde(exact.path)} and open it`, action: { kind: "make", path: exact.path, git: false } })
    if (exact?.kind === "file") {
      const parent = exact.path.split("/").slice(0, -1).join("/") || "/"
      list.push({ id: `open:${parent}`, section: "Folders", icon: "folder-open", title: `Open ${tilde(parent)}`, detail: `the folder ${exact.path.split("/").at(-1)} is in`, action: { kind: "open", path: parent } })
    }
    if (creating?.error) list.push({ id: "path:error", section: "Folders", icon: "folder-plus", title: creating.error, wrap: true })
    if (!listing) list.push({ id: "path:reading", section: "Folders", icon: "folder", title: "Reading folders…" })
    return list
  }

  if (parsed.kind === "search") {
    const score = (text: string) => fuzzy(parsed.term, text)?.score
    const ranked = <T,>(items: readonly T[], text: (item: T) => string) =>
      items.map((item) => ({ item, score: score(text(item)) })).filter((each) => each.score !== undefined).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).map((each) => each.item)
    list.push(...ranked(recent, (each) => `${each.name} ${each.path}`).slice(0, RECENT_SHOWN).map(recentRow))
    list.push(...ranked(fresh, (each) => `${each.name} ${each.path} ${each.remote ?? ""}`).slice(0, FOUND_SHOWN).map(foundRow))
    list.push(...startRows.filter((row) => row.id === "start:finder" || score(row.title) !== undefined))
    return list
  }

  list.push(...recent.slice(0, RECENT_SHOWN).map(recentRow))
  list.push(...fresh.slice(0, FOUND_SHOWN).map(foundRow))
  if (found?.state === "scanning" && fresh.length === 0) list.push({ id: "found:scanning", section: localWords("On this Mac"), icon: "folder-git", title: localWords("Looking for projects on this Mac…") })
  const guardedNames = (paths: string[]) => paths.map((path) => path.split("/").at(-1)).join(", ")
  if (found?.refused.length) list.push({ id: "found:refused", section: localWords("On this Mac"), icon: "shield", title: `macOS keeps Mako out of ${guardedNames(found.refused)}`, detail: "Privacy & Security › Files and Folders", keys: ["↩"], keysLabel: "Open settings", action: { kind: "privacy" } })
  else if (found?.skipped.length) list.push({ id: "found:skipped", section: localWords("On this Mac"), icon: "folder-search", title: `Also look in ${guardedNames(found.skipped)}`, detail: "macOS may ask first", action: { kind: "scan-guarded" } })
  list.push(...startRows)
  return list
}

/** The row Tab completes into: the selected one when it's a folder, else the first folder listed. */
export function completionRow(rows: readonly ProjectRow[], selected: ProjectRow | undefined): ProjectRow | undefined {
  return selected?.complete ? selected : rows.find((row) => row.action && row.complete)
}
