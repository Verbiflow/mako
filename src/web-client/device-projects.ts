import { windowsPath } from "@mako/protocol/attribution"
import type { ThreadWorktrees } from "@mako/host/contracts/thread-worktrees"
import { pathInside, projectFolderOf, worktreeIn } from "@mako/host/contracts/worktree-paths"
import { z } from "zod"
import { ProjectSlotSchema } from "@mako/protocol/handoff-project"
import { sameRunsOn, type ListedSession } from "@mako/protocol/thread-listing"

const ProjectOrigin = ProjectSlotSchema.pick({ url: true })

export interface StartProject {
  /** The folder on its owner, or the repository's URL for a hosted start. */
  id: string
  name: string
  usedAt: number
}

export interface DeviceProject extends StartProject {
  device: string
  source: ListedSession
  repository?: string
  /** The project's identity as its owner lists it (`ListedProject.identity`): one project on every device that has it. */
  identity?: string
}

/** What a set-up choice starts with: another device's folder of a project, which the chosen device finds or clones. */
const SET_UP = "set-up:"
const SetUpSchema = z.lazy(() => z.tuple([z.string().min(1), z.string().min(1), z.string().nullable(), z.string()]))

/** A project another device has, to set up on the chosen one: its owner, its folder there, and its identity. */
export function setUpChoice(project: DeviceProject): string {
  return SET_UP + JSON.stringify([project.device, project.id, project.identity ?? null, project.name])
}

export function setUpOf(choice: string | undefined): { device: string; folder: string; identity?: string; name: string } | undefined {
  if (!choice?.startsWith(SET_UP)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(choice.slice(SET_UP.length))
  } catch {
    return undefined
  }
  const read = SetUpSchema.safeParse(parsed).data
  if (!read) return undefined
  const [device, folder, identity, name] = read
  return { device, folder, name, ...identity && { identity } }
}

export function projectName(folder: string): string {
  const separator = windowsPath(folder) ? /[\\/]/ : "/"
  return folder.split(separator).filter(Boolean).at(-1) ?? folder
}

/** The owner knows what its Thread's worktree mirrors, including a folder holding several repositories. */
export function projectRoot(row: ListedSession, known?: ThreadWorktrees): string | undefined {
  if (row.project) return row.project.folder
  if (!row.folder || !known) return
  const found = worktreeIn(known.worktrees, row.folder)
  if (found) return projectFolderOf(found, row.folder, known.worktrees)
  if (row.worktree || (known.root && pathInside(known.root, row.folder))) return
  return row.folder
}

/** Ignore turn activity, but never let a move or a replacement at the same path inherit a draft. */
export function sameSource(source: ListedSession, row: ListedSession): boolean {
  return !row.move && row.state !== "moving" && row.session === source.session && row.thread === source.thread &&
    row.conversation === source.conversation && row.generation === source.generation && sameRunsOn(row.runsOn, source.runsOn) &&
    row.folder === source.folder && row.project?.folder === source.project?.folder && row.worktree?.branch === source.worktree?.branch
}

/**
 * One list per open composer. The account publishes fresh arrays, often with only a turn's state changed.
 * Keep each session's contribution and revisit only the folders that gained, lost or changed one.
 */
export class DeviceProjects {
  readonly #sessions = new Map<string, { row: ListedSession; folder: string }>()
  readonly #folders = new Map<string, Set<ListedSession>>()
  readonly #projects = new Map<string, DeviceProject>()
  #rows?: readonly ListedSession[]
  #known?: ReadonlyMap<string, ThreadWorktrees>
  #ordered: DeviceProject[] = []

  read(rows: readonly ListedSession[], known?: ReadonlyMap<string, ThreadWorktrees>): readonly DeviceProject[] {
    if (rows === this.#rows && known === this.#known) return this.#ordered
    const removed = new Set(this.#sessions.keys())
    const changed = new Set<string>()
    for (const row of rows) {
      if (row.runsOn.kind !== "device" || !row.folder || row.move || row.state === "moving") continue
      const previous = this.#sessions.get(row.session)
      if (previous?.row === row && (row.project || known === this.#known)) {
        removed.delete(row.session)
        continue
      }
      const device = row.runsOn.deviceId
      const path = projectRoot(row, known?.get(device))
      if (!path) continue
      removed.delete(row.session)
      const folder = device + "\0" + path
      if (previous?.folder === folder && previous.row.activityAt === row.activityAt && previous.row.repository?.url === row.repository?.url && previous.row.project?.identity === row.project?.identity && sameSource(previous.row, row)) continue
      if (previous) {
        this.#folders.get(previous.folder)?.delete(previous.row)
        changed.add(previous.folder)
      }
      const sessions = this.#folders.get(folder) ?? new Set<ListedSession>()
      sessions.add(row)
      this.#folders.set(folder, sessions)
      this.#sessions.set(row.session, { row, folder })
      changed.add(folder)
    }
    for (const session of removed) {
      const previous = this.#sessions.get(session)!
      this.#sessions.delete(session)
      this.#folders.get(previous.folder)?.delete(previous.row)
      changed.add(previous.folder)
    }
    this.#rows = rows
    this.#known = known
    for (const key of changed) {
      const sessions = this.#folders.get(key)!
      if (!sessions.size) {
        this.#folders.delete(key)
        this.#projects.delete(key)
        continue
      }
      const split = key.indexOf("\0")
      const device = key.slice(0, split)
      const id = key.slice(split + 1)
      let source: ListedSession | undefined
      let usedAt = 0
      let identity: string | undefined
      const origins = new Set<string>()
      for (const row of sessions) {
        const at = Date.parse(row.activityAt)
        if (!source || at > usedAt) {
          source = row
          usedAt = at
        }
        if (row.repository) origins.add(row.repository.url.toLowerCase())
        identity ??= row.project?.identity
      }
      // An origin is evidence for display alone. Never infer a checkout, permission or transfer from it.
      const repository = origins.size === 1 ? ProjectOrigin.safeParse({ url: origins.values().next().value }).data?.url : undefined
      this.#projects.set(key, { device, source: source!, id, name: projectName(id), usedAt, repository, ...identity && { identity } })
    }
    if (changed.size) this.#ordered = [...this.#projects.values()].sort((a, b) => b.usedAt - a.usedAt)
    return this.#ordered
  }
}

/**
 * Keep every destination selectable, including two checkouts of one origin on the same computer. One project is one
 * group on every device that has it, by its identity (a project folder of several repositories, whatever each device
 * calls its folder), else its repository.
 */
export function projectLocations(projects: readonly DeviceProject[], devices: ReadonlySet<string>): DeviceProject[][] {
  const groups = new Map<string, DeviceProject[]>()
  for (const project of projects) {
    if (!devices.has(project.device)) continue
    const key = project.identity ?? project.repository ?? project.device + "\0" + project.id
    const group = groups.get(key)
    if (group) group.push(project)
    else groups.set(key, [project])
  }
  return [...groups.values()]
}
