import { createHash } from "node:crypto"
import { lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import type { Json } from "@mako/protocol"
import type { Git } from "@mako/git"
import { chatsRoot } from "../base/chats.js"
import { CHATS_FOLDER, looksLikePersonalRuns, personalRunsFolder } from "../contracts/chat-folders.js"
import { WorkspaceRefusal } from "../base/workspace-log.js"
import { nameOf } from "../base/path-style.js"
import type { ProjectPreview, ProjectRequest, ProjectSyncScope } from "../contracts/synced-project.js"
import { worktreePathKey } from "../contracts/worktree-paths.js"
import type { ClonePermission } from "./placed-checkouts.js"
import { projectOrigins } from "./synced-project.js"

// This candidate response describes a heading only. It is never a Git identity or a saved opening.
const personalRuns = "personal-automation-runs"

async function runsHere() {
  // Resolve only the host's own ordinary path, never a device spelling from a listing.
  const [path, home] = await Promise.all([realpath(join(chatsRoot(), "Automations")), realpath(homedir())])
  if (!personalRunsFolder(path, join(home, ...CHATS_FOLDER))) return false
  return lstat(join(path, ".git")).then(() => false, error => error.code === "ENOENT")
}

const digest = (parts: readonly unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const key = (account: string, device: string, folder: string) => digest([account, device, worktreePathKey(folder)])
const proof = z.lazy(() => z.object({
  slots: z.string().length(64),
  managed: z.boolean(),
  opened: z.string().length(64).optional(),
  from: z.string().length(64).optional(),
}).strict())

const receipt = z.lazy(() => z.object({ opened: z.string().length(64), from: z.string().length(64) }))
const mapping = z.lazy(() => z.object({ local: z.string(), approved: z.string() }))
const pausedKeys = z.lazy(() => z.array(z.string().length(64)))

type PreparedWorktreeProject = Pick<ProjectPreview, "repositories"> & { folder: string }
type WorktreeProjectLookup = (
  request: ProjectRequest, current: () => boolean, signal: AbortSignal,
) => Promise<PreparedWorktreeProject | undefined>

type LinkChange = (matches: (request: ProjectRequest) => boolean) => void

/** Heading matches and verified receipts have separate readers. */
export class ProjectLinks {
  private readonly userRoot: string
  constructor(userRoot: string) {
    this.userRoot = userRoot
  }

  private readonly readers = new Set<LinkChange>()
  private readonly changing = new Set<string>()

  watchWorktrees(reader: LinkChange) {
    this.readers.add(reader)
    return () => { this.readers.delete(reader) }
  }

  worktreeProject(git: Git, device: string): WorktreeProjectLookup {
    return async (request, current, caller) => {
      const signal = AbortSignal.any([caller, this.signal()])
      const { source, folder } = request
      const from = key(source.account, source.device, folder)
      const check = (ok = true) => {
        if (!ok || signal.aborted || !current()) throw new Error("Project sync stopped.")
      }
      const enabled = async (owner: string, root: string) => {
        check()
        if (!await this.enabled(source.account, device, owner, root))
          throw new WorkspaceRefusal("Project sync stopped.", signal.aborted ? "stale-placement" : "opt-out")
        check()
      }
      await enabled(source.device, folder)
      check(!this.changing.has(from))
      const held = await this.saved(request, device)
      check()
      if (!held) return
      const local = held.local
      await enabled(device, local)
      const first = await this.opening(local)
      check(!!first.opened && first.from === from)
      check(worktreePathKey(await realpath(local)) === worktreePathKey(local))
      const repositories = await projectOrigins(git, local, "destination", signal)
      check(first.opened === digest([key(source.account, device, local), from, digest(repositories)]))
      await enabled(source.device, folder)
      await enabled(device, local)
      check((await this.saved(request, device))?.local === local)
      const last = await this.opening(local)
      check(!this.changing.has(from) && last.from === from && last.opened === first.opened)
      return { folder: local, repositories }
    }
  }

  private saving = Promise.resolve()
  private policyLifetime = new AbortController()
  private published: { folders: Iterable<string>; profile: string; keys: Map<string, string>; runs: boolean } | undefined

  private indexed(folders: Iterable<string>, account: string, device: string) {
    const profile = digest([account, device])
    if (this.published?.folders === folders && this.published.profile === profile) return this.published
    const keys = new Map<string, string>()
    let runs = false
    for (const folder of folders) {
      keys.set(key(account, device, folder), folder)
      if (!runs && looksLikePersonalRuns(folder)) runs = personalRunsFolder(folder, chatsRoot())
    }
    this.published = { folders, profile, keys, runs }
    return this.published
  }

  /** An opt-out applies to the enrollment that made it, including before a renderer opens. */
  private policy(account: string, device: string) {
    return join(this.userRoot, "project-links", "off-" + digest([account, device]))
  }

  private async paused(account: string, device: string) {
    const stored = await readFile(this.policy(account, device), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error
      return "[]"
    })
    return new Set(pausedKeys.parse(JSON.parse(stored)))
  }

  /** A checkout or worktree captures this before its first permission check. */
  signal(): AbortSignal {
    return this.policyLifetime.signal
  }

  async enabled(account: string, device: string, owner: string, folder: string) {
    const lifetime = this.signal()
    await this.saving
    const paused = await this.paused(account, device)
    return !lifetime.aborted && !paused.has(key(account, owner, folder))
  }

  async sync(scope: ProjectSyncScope, enabled?: boolean) {
    const { account, device, roots } = scope
    const keys = roots.map(root => key(account, root.device, root.folder))
    if (!keys.length) return false
    if (enabled === undefined) {
      await this.saving
      const paused = await this.paused(account, device)
      return keys.every(id => !paused.has(id))
    }
    const saving = this.saving.then(async () => {
      const paused = await this.paused(account, device)
      for (const id of keys) {
        if (enabled) paused.delete(id)
        else paused.add(id)
      }
      const file = this.policy(account, device)
      await mkdir(dirname(file), { recursive: true })
      await writeFileAtomically(file, JSON.stringify([...paused]), { mode: 0o600 })
    })
    this.saving = saving.catch(() => {})
    const previous = this.policyLifetime
    this.policyLifetime = new AbortController()
    previous.abort()
    await saving
    return enabled
  }

  private directory(account: string, device: string) {
    return join(this.userRoot, "project-links", digest([account, device]))
  }

  /** A single directory listing filters known placements before contacting any owner. */
  async hints({ account, device, roots }: ProjectSyncScope) {
    const held = new Set(await readdir(this.directory(account, device)).catch(() => []))
    return roots.flatMap((item, index) => held.has(key(account, item.device, item.folder)) ? [index] : [])
  }

  private async saved({ source, folder }: ProjectRequest, device: string) {
    const file = join(this.directory(source.account, device), key(source.account, source.device, folder))
    const data = await readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    return data === undefined ? undefined : mapping.parse(JSON.parse(data))
  }

  /** Only a scheduled, owner-confirmed sync can prepare a first checkout. An old
   * mapping with a changed identity or repository set is never a first checkout. */
  async approved(request: ProjectRequest, preview: ProjectPreview, githubId?: string | null, mode: "recent" | "preview" = "preview"): Promise<ClonePermission> {
    const held = await this.saved(request, preview.device)
    if (!held && mode === "recent") return preview.github ? { githubId: githubId ?? null } : "public"
    return held && preview.github && githubId && held.approved === digest([githubId, preview.repositories]) ? { githubId } : false
  }

  private file(folder: string) {
    return join(this.userRoot, "project-links", digest([worktreePathKey(folder)]))
  }

  /** An independent checkout with matching origins still needs an explicit local choice. */
  async automatic(request: ProjectRequest, device: string, local: string, repositories: ProjectPreview["repositories"], githubId?: string | null) {
    const prior = await this.saved(request, device)
    const opening = await this.opening(local)
    const from = key(request.source.account, request.source.device, request.folder)
    if (opening.opened) return opening.opened === digest([key(request.source.account, device, local), from, digest(repositories)])
    return opening.managed && (!prior || prior.local === local || (!!githubId && prior.approved === digest([githubId, repositories])))
  }

  /** Only an explicit Open here may record the linked identity used for that exact set. */
  async remember(request: ProjectRequest, preview: ProjectPreview, local: string, githubId?: string | null) {
    const { account, device } = request.source
    const directory = this.directory(account, preview.device)
    const from = key(account, device, request.folder)
    const opened = digest([key(account, preview.device, local), from, digest(preview.repositories)])
    const prior = await this.saved(request, preview.device)
    const approved = preview.github && githubId ? digest([githubId, preview.repositories]) :
      githubId === undefined && prior ? prior.approved : ""
    const previous = await this.opening(local)
    if (prior?.local === local && prior.approved === approved && previous.opened === opened && previous.from === from) return
    // A remap invalidates both sides, including a reader pinned to the prior mapping.
    const affected = new Set([from, ...previous.from ? [previous.from] : []])
    const notify = () => {
      for (const reader of this.readers) reader(row => affected.has(key(row.source.account, row.source.device, row.folder)))
    }
    for (const id of affected) if (this.changing.has(id)) throw new Error("The project link changed.")
    for (const id of affected) this.changing.add(id)
    try {
      notify()
      await mkdir(directory, { recursive: true })
      await writeFileAtomically(this.file(local), JSON.stringify({ opened, from }), { mode: 0o600 })
      await writeFileAtomically(join(directory, from), JSON.stringify({ local, approved }), { mode: 0o600 })
    } finally {
      for (const id of affected) this.changing.delete(id)
      notify()
    }
  }

  private async opening(folder: string) {
    const data = await readFile(this.file(folder), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    const projects = join(this.userRoot, "projects")
    const managed = worktreePathKey(dirname(folder)) === worktreePathKey(projects) &&
      worktreePathKey(await realpath(folder)) === worktreePathKey(folder)
    return { managed, ...data !== undefined && receipt.parse(JSON.parse(data)) }
  }

  async identity(git: Git, folder: string, requireOpening: boolean) {
    if (personalRunsFolder(folder, chatsRoot())) return await runsHere() ? personalRuns : null
    const opening = await this.opening(folder)
    // Independently chosen folders of the same name require no repository scans.
    if (requireOpening && !opening.managed && !opening.opened) return null
    const slots = await projectOrigins(git, folder, opening.managed ? "destination" : "source")
    return { slots: digest(slots), ...opening }
  }

  async resolve(git: Git, hint: string, request: ProjectRequest, destination: () => Promise<string>, read: (mode: "candidate" | "paired") => Promise<Json | undefined>, known: () => Iterable<string>) {
    const here = await destination()
    const { account, device } = request.source
    const saved = await this.saved(request, here)
    const published = () => this.indexed(known(), account, here)
    let local = saved?.local ?? (hint && published().keys.get(key(account, here, hint))) ?? ""
    const opening = local ? await this.opening(local) : undefined
    const reply = await read(opening?.managed || opening?.opened ? "paired" : "candidate")
    if (await destination() !== here) return null
    if (reply === personalRuns) {
      if (saved || opening?.opened || !looksLikePersonalRuns(request.folder) ||
          !personalRunsFolder(hint, chatsRoot()) || !published().runs || !await runsHere()) return null
      if (await destination() !== here || !published().runs) return null
      return join(chatsRoot(), "Automations")
    }
    const there = proof.safeParse(reply)
    if (!there.success) return null
    // On the original computer the other desktop can have a differently named checkout.
    // Resolve its opaque source against our own published roots, never an arbitrary peer path.
    if (!saved && there.data.from) local = published().keys.get(there.data.from) ?? ""
    if (!local) return null
    const ours = await this.identity(git, local, false)
    if (!ours || ours === personalRuns || ours.slots !== there.data.slots || await destination() !== here) return null
    if (!saved && published().keys.get(key(account, here, local)) !== local) return null
    const a = key(account, here, local)
    const b = key(account, device, request.folder)
    if (ours.opened || there.data.opened)
      return ours.opened === digest([a, b, ours.slots]) || there.data.opened === digest([b, a, ours.slots]) ? local : null
    return !saved && ours.managed !== there.data.managed && nameOf(local) === nameOf(request.folder) ? local : null
  }
}
