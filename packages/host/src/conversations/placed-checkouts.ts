import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises"
import { basename, dirname, join, normalize } from "node:path"
import type { CloudAccount } from "../usage/index.js"
import { mapLimit } from "@mako/protocol/map-limit"
import type { Git } from "@mako/git"
import type { ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ProjectPreview, ProjectRequest } from "../contracts/synced-project.js"
import { discoverRepositories } from "../git/index.js"
import { onWindows } from "../base/platform.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { checkName, nameKey } from "../base/portable-names.js"
import { absolutePath, insideOf, kept, separatorOf, within } from "../base/path-style.js"
import { errorMessage } from "../base/error-message.js"
import { UnlistedProjectSigner, checkoutFailure, isolatedProjectGit, populateProjectClone, projectClone, projectOutput, projectSpace } from "../base/project-clone.js"
import { workspaceLog } from "../base/workspace-log.js"

/** How long a clone for a placed Fin may take before it's given up. */
const CLONE_MS = 15 * 60_000
/** How long a look at whether this device reaches a remote may take: a move's weighing waits on it. */
const REACH_MS = 20_000
const LOOKUP_LIMIT = 3
/** The most folders a look for this device's own folder of a project asks the identity of. */
const SAME_PROJECT_CANDIDATES = 256
// Beyond the recent checkout hint budget, defer to a foreground search instead of making a duplicate.
const BACKGROUND_CANDIDATES = 1_024

type DesktopRead = Omit<Parameters<NonNullable<CloudAccount["desktopGitRead"]>>[0], "account" | "device">
/** A missing sign-in ID needs a fresh linked identity before the first private read. */
export type ClonePermission = false | "public" | { githubId: string | null }

interface Preparation {
  signal?: AbortSignal
  canClone: ClonePermission
  verify(folder: string): Promise<void>
}

export interface DesktopGitAccess {
  preparation?: Preparation
  current(): Promise<boolean>
  read?(input: DesktopRead): Promise<boolean>
}

type Found = { folder: string } | { refused: string }
type Member = { path: string; remote: string }

export interface PlacedCheckoutsDeps {
  desktop?(): Pick<CloudAccount, "desktopGitRead" | "deviceId" | "accountId"> | undefined
  git: Git
  knownCheckout?(folder: string): boolean
  /** Where this device clones a project it has no checkout of. */
  projects: string
  /** Folders this device already works in (its Threads' project folders), each maybe a checkout of the remote asked for. */
  known(): readonly string[]
  worktrees?(): readonly Pick<ThreadWorktree, "repoRoot" | "project" | "path">[]
  /** A folder's project identity as the account records it (`ProjectIdentities`): another device's project is found here by it. */
  identity?(folder: string): Promise<string | undefined>
}

/** `text` without the slashes it ends with, read by hand: a pattern for it slows down on a long run of them. */
function withoutTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === "/") end -= 1
  return text.slice(0, end)
}

/**
 * A Git remote as two spellings of it compare: its host without case and its path without `.git`, whatever the
 * transport (`git@host:owner/repo.git`, `https://host/owner/repo`, `ssh://git@host/owner/repo`); a path on this
 * machine as it is.
 */
export function remoteKey(remote: string): string {
  const text = withoutTrailingSlashes(remote.trim()).replace(/\.git$/, "")
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(text)
  if (scp && !text.includes("://")) return `${scp[1]!.toLowerCase()}/${scp[2]!.replace(/^\/+/, "")}`.toLowerCase()
  try {
    const url = new URL(text)
    if (url.protocol === "file:") return `file:${decodeURIComponent(url.pathname)}`
    if (url.hostname) return `${url.hostname}${url.pathname}`.toLowerCase()
  } catch {
    // Not a URL: a path, compared as written.
  }
  return `file:${text}`
}

/** Compare in the sender's path style. Join only the relative components on this device. */
export function memberPath(project: string, path: string): string {
  const root = kept(project)
  const folder = kept(path)
  const inside = insideOf(root, folder)
  const parts = inside.split("/")
  if (!absolutePath(root) || root.endsWith(separatorOf(root)) || !within(root, folder) || parts.some((part) => !part || part === "." || part === ".." || /[\\:\0]/.test(part)))
    throw new Error(`${path} isn't inside the Thread's project folder, ${project}.`)
  return join(...parts)
}

/** Device arrivals and cloud returns preserve the primary slot and reject overlapping checkouts before cloning. */
export function projectMembers(project: string, repositories: readonly { path: string; url?: string }[]) {
  const members = repositories.map(({ path: from, url }) => {
    const path = memberPath(project, from)
    if (!url) throw new Error(`The move didn't say which repository ${path} is, so the project can't be cloned here.`)
    return { path, remote: url, from }
  })
  checkSlots(members)
  return members
}

function checkSlots(members: readonly Member[]) {
  const slots: string[] = []
  for (const member of members) {
    const parts = member.path.split(/[\\/]/)
    for (const part of parts) checkName(part)
    const slot = nameKey(parts.join("/"))
    if (slots.some(other => within(other, slot) || within(slot, other))) throw new Error("Choose separate folders for each repository.")
    slots.push(slot)
  }
}

function missing(error: NodeJS.ErrnoException): false {
  if (error.code === "ENOENT") return false
  throw error
}

/** Git walks physical parents, including above a symlink target. Siblings can share that walk
 * within one lookup. Never carry the absence of a marker over to the next request. */
function checkoutProbe() {
  const parents = new Map<string, Promise<boolean>>()
  const probe = async (dir: string): Promise<boolean> => {
    try {
      await lstat(join(dir, ".git"))
      return true
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) return true
    }
    const parent = dirname(dir)
    if (parent === dir) return false
    const known = parents.get(parent)
    if (known) return known
    const reading = probe(parent)
    if (parents.size < 1_024) parents.set(parent, reading)
    return reading
  }
  return (folder: string) => realpath(folder).then(probe, () => true)
}

/**
 * The checkout a Fin placed here works in a worktree of: one this device has of the project's Git remote (a clone it
 * made before, or a folder one of its Threads works in), else a clone it makes in its projects folder. A clone is made
 * beside its final name and renamed there once whole, so one cut short is never taken for a checkout.
 */
export class PlacedCheckouts {
  private readonly deps: PlacedCheckoutsDeps
  private readonly opening = new Map<string, Promise<Found>>()
  private readonly ordinary = new Map<string, Promise<Found>>()
  private readonly authorized = new WeakMap<DesktopGitAccess, Map<string, Promise<Found>>>()

  constructor(deps: PlacedCheckoutsDeps) {
    this.deps = deps
  }

  canRead(account: string): boolean {
    const cloud = this.deps.desktop?.()
    return !!cloud?.desktopGitRead && cloud.accountId?.() === account
  }

  /** Duplicate approvals can share one clone only for the same published Session, placement and reviewed list.
   * Keep that work separate from ordinary lookups and signed transfers, even for the same remote. */
  openProject(request: ProjectRequest, preview: ProjectPreview, name: string, allowed: () => Promise<boolean>, preparation: Preparation) {
    const { repositories, github } = preview
    const key = JSON.stringify([request.source.account, preview.device, repositories])
    const desktop = this.deps.desktop?.()
    const open = async (): Promise<Found> => {
      const current = async () => {
        if (preparation.signal?.aborted || !await allowed() || this.canRead(request.source.account) !== github) return false
        if (preparation.signal && desktop && (desktop.accountId?.() !== request.source.account || await desktop.deviceId() !== preview.device)) return false
        return this.deps.desktop?.() === desktop && !preparation.signal?.aborted
      }
      if (!await current()) return { refused: "The project changed. Reopen it and check its repositories." }
      const permission = preparation.canClone
      const grant = github && permission && permission !== "public"
        ? this.explicit(repositories.map(row => row.remote), async id => id === preview.device && await current()) : undefined
      const access = { ...grant, current: grant?.current ?? current, preparation }
      const first = repositories[0]!
      const result = await (first.path ? this.findProject(name, repositories, access) : this.find(first.remote, access))
      return await current() ? result : { refused: "The project changed. Reopen it and check its repositories." }
    }
    // Different authorizations never borrow each other's result. Recheck locally after the first writer publishes.
    const start = async () => {
      const previous = this.opening.get(key)
      const work = previous ? previous.then(open, open) : open()
      this.opening.set(key, work)
      try {
        return await work
      } finally {
        if (this.opening.get(key) === work) this.opening.delete(key)
      }
    }
    const scope = preparation.signal ? "prepare" : "open"
    return this.once(JSON.stringify([scope, request, preview, preparation.canClone]), undefined, start)
  }

  /** Only a verified project sync, a local review or a signed move may request a repository read.
   * The account and device are captured now. No credential leaves the account implementation. */
  explicit(remotes: readonly string[], allowed?: (device: string) => Promise<boolean>): DesktopGitAccess | undefined {
    const cloud = this.deps.desktop?.()
    const account = cloud?.accountId?.()
    if (!account || !cloud?.desktopGitRead) return
    const device = cloud.deviceId().catch(() => undefined)
    const approved = new Set(remotes.filter(remote => githubRepositoryUrl(remote)))
    const current = async () => {
      const id = await device
      return !!id && await cloud.deviceId() === id && (!allowed || await allowed(id)) &&
        this.deps.desktop?.() === cloud && cloud.accountId?.() === account
    }
    return {
      current,
      read: async input => {
        const id = await device
        if (!id || !approved.has(input.remote) || !await current()) return false
        const read = await cloud.desktopGitRead?.({ ...input, account, device: id }, current)
        return !!read && await current()
      },
    }
  }

  private once(key: string, access: DesktopGitAccess | undefined, start: () => Promise<Found>) {
    const finding = access ? this.authorized.get(access) ?? new Map<string, Promise<Found>>() : this.ordinary
    if (access) this.authorized.set(access, finding)
    const under = finding.get(key)
    if (under) return under
    const work = start().finally(() => finding.delete(key))
    finding.set(key, work)
    return work
  }

  /**
   * Whether this device could work in the remote's project, asked before a move here is offered and nothing made: it
   * has a checkout (`held`), or its Git reaches the remote on this device's own credentials (`reachable`), or why not.
   * Clones nothing.
   */
  async reach(remote: string): Promise<{ held: string } | { reachable: true } | { refused: string }> {
    const key = remoteKey(remote)
    const held = await this.held(key)
    if (held) return { held }
    try {
      await mkdir(this.deps.projects, { recursive: true })
      await this.deps.git.run({ cwd: this.deps.projects, args: ["ls-remote", "--quiet", "--", remote, "HEAD"], timeoutMs: REACH_MS })
      return { reachable: true }
    } catch (error) {
      workspaceLog(this.deps.git).note("project-sync", "source", "failed", "unavailable")
      return { refused: `Git can't reach it from here (${errorMessage({ error })}). Give this device access to the remote, then try again.` }
    }
  }

  /**
   * The checkout of a project folder of several repositories, each at its own place inside (`members`, a remote by its
   * folder's path in the project): a folder of this device's own clones that has each, else one cloned whole beside
   * its final name and renamed there once every repository is in. Named for the project (`name`). Asked for the same
   * repositories meanwhile, the first find answers both.
   */
  findProject(name: string, members: readonly Member[], access?: DesktopGitAccess, peer = false): Promise<Found> {
    checkSlots(members)
    const key = JSON.stringify([peer, members.map(member => [member.path, remoteKey(member.remote)]).sort()])
    return this.once(key, access, () => this.findProjectNow(name, members, access, peer))
  }

  private async findProjectNow(name: string, members: readonly Member[], access: DesktopGitAccess | undefined, peer: boolean): Promise<Found> {
    const candidates = await this.candidates(true)
    const slots = members.map(member => ({ path: member.path, key: remoteKey(member.remote) }))
    const signal = access?.preparation?.signal
    const reusable = access?.preparation?.canClone
    let partial: Map<string, string> | undefined
    for (const [index, folder] of candidates.entries()) {
      signal?.throwIfAborted()
      if (signal && index >= BACKGROUND_CANDIDATES) throw new Error("Choose a project to finish searching this device.")
      if (signal && !linkableLocalFolder(folder, onWindows())) continue
      // Check markers before running Git. Ordinary placement needs all of them.
      const present = []
      for (const slot of slots) {
        if (await lstat(join(folder, slot.path, ".git")).then(entry => entry.isDirectory(), () => false)) present.push(slot)
        else if (!reusable) break
      }
      if (!present.length || (present.length < slots.length && (!reusable || present.length <= (partial?.size ?? 0)))) continue
      const project = await realpath(folder).catch(() => undefined)
      if (!project) continue
      const holds = await mapLimit(present, LOOKUP_LIMIT, ({ path, key }) => this.matches(join(folder, path), key, kept(join(project, path)), signal))
      if (!holds.every(Boolean)) continue
      if (present.length === slots.length) {
        if (access?.preparation) workspaceLog(this.deps.git).note("project-sync", "reuse", "ok", undefined, { repositories: slots.length })
        return { folder }
      }
      // Only reuse objects from one matching subset. Never combine independent or mismatched projects.
      const found = await discoverRepositories(project)
      if (!found.limited && found.roots.length === present.length && present.every(slot => found.roots.includes(join(project, slot.path))))
        partial = new Map(present.map(slot => [slot.key, join(project, slot.path)]))
    }
    const sources = peer && members.length > 1 ? await this.sources(candidates, slots.map(slot => slot.key)) : partial
    return this.clone(name, members, access, peer, sources)
  }

  /**
   * Another device's project folder of several repositories, for a Thread it starts here (`mako:place-checkout`): this
   * device's own folder of the same project by the identity the account records for it (`identity`), which may hold
   * more or fewer of its repositories, at other folders inside, since the account takes a folder sharing most of a
   * project's repositories as that project (`settleProjectFolder`); else a folder holding each member at its path, else
   * every member cloned into a new folder named for the project (`findProject`). Only a project folder its Threads
   * work in, one it cloned, or one its Thread worktrees were made from counts, never a Thread's worktree: a new Thread
   * there would work in another's branch.
   */
  async findSameProject({ name, identity, members }: { name: string; identity?: string | undefined; members: readonly Member[] }): Promise<Found> {
    const read = this.deps.identity
    if (identity && read) {
      const worktrees = (this.deps.worktrees?.() ?? []).map((row) => row.path)
      const folders = new Set<string>()
      for (const row of this.deps.worktrees?.() ?? []) folders.add(row.project)
      for (const folder of await this.candidates()) folders.add(folder)
      for (const folder of this.deps.known()) folders.add(dirname(folder))
      let asked = 0
      for (const folder of folders) {
        if (asked >= SAME_PROJECT_CANDIDATES) break
        if (worktrees.some((path) => within(kept(path), kept(folder)))) continue
        // A repository is a project of its own; the project folder holding it is the one asked for.
        if (await lstat(join(folder, ".git")).then(() => true, () => false)) continue
        asked += 1
        if (await read(folder).catch(() => undefined) === identity) return { folder }
      }
    }
    return this.findProject(name, members)
  }

  find(remote: string, access?: DesktopGitAccess, peer = false): Promise<Found> {
    const key = remoteKey(remote)
    return this.once(JSON.stringify([peer, key]), access, async () => {
      const held = await this.held(key, access?.preparation?.signal)
      if (held && access?.preparation) workspaceLog(this.deps.git).note("project-sync", "reuse", "ok", undefined, { repositories: 1 })
      return held ? { folder: held } : this.clone(key.split("/").at(-1) ?? "project", [{ remote, path: "" }], access, peer)
    })
  }

  private async candidates(project = false): Promise<string[]> {
    const clones = await readdir(this.deps.projects, { withFileTypes: true }).then(
      (entries) => entries.filter((entry) => entry.isDirectory() && !entry.name.includes(".cloning-")).map((entry) => join(this.deps.projects, entry.name)),
      () => [])
    // A multi-repository Thread has one row per repository. Its project holds the slots,
    // even when the only open Session is in a separate worktree.
    const folders = new Set(clones)
    for (const row of this.deps.worktrees?.() ?? []) {
      folders.add(row.repoRoot)
      if (project) folders.add(row.project)
    }
    for (const folder of this.deps.known()) folders.add(folder)
    return [...folders]
  }

  private async held(key: string, signal?: AbortSignal): Promise<string | undefined> {
    return (await this.sources(await this.candidates(), [key], signal)).get(key)
  }

  /** Look up all missing origins in one pass. Prefer our own clones in candidate order, even when
   * a later probe finishes first. Linked worktrees share their main checkout's origin and HEAD. */
  private async sources(candidates: string[], keys: string[], signal?: AbortSignal) {
    const mayHaveCheckout = checkoutProbe()
    const wanted = new Set(keys)
    const found = new Map<string, string>()
    const seen = new Set<string>()
    for (let i = 0; i < candidates.length && found.size < wanted.size; i += LOOKUP_LIMIT) {
      signal?.throwIfAborted()
      if (signal && i >= BACKGROUND_CANDIDATES) throw new Error("Choose a project to finish searching this device.")
      const batch = candidates.slice(i, signal ? Math.min(i + LOOKUP_LIMIT, BACKGROUND_CANDIDATES) : i + LOOKUP_LIMIT)
      const roots = await mapLimit(batch, LOOKUP_LIMIT, async folder => {
        if (signal && !linkableLocalFolder(folder, onWindows())) return
        if (this.deps.knownCheckout?.(folder) || await mayHaveCheckout(folder)) return this.mainCheckout(folder, signal)
      })
      const matches = await mapLimit(roots, LOOKUP_LIMIT, async root => {
        if (!root || seen.has(root)) return
        seen.add(root)
        const key = await this.origin(root, signal)
        if (key && wanted.has(key) && !found.has(key) && await this.populated(root, signal)) return { key, root }
      })
      for (const match of matches) if (match && !found.has(match.key)) found.set(match.key, match.root)
    }
    return found
  }

  private async matches(folder: string, key: string, root = folder, signal?: AbortSignal): Promise<boolean> {
    return await this.mainCheckout(folder, signal) === root && await this.origin(root, signal) === key && this.populated(root, signal)
  }

  private async origin(root: string, signal?: AbortSignal) {
    const url = await projectOutput(this.deps.git, root, ["remote", "get-url", ...signal ? ["--all"] : [], "origin"], signal).catch(() => "")
    if (signal && (!githubRepositoryUrl(url) || url.includes("\n"))) return undefined
    return url ? remoteKey(url) : undefined
  }

  /** Empty object stores made for a peer move are not populated projects. */
  private async populated(root: string, signal?: AbortSignal) {
    return !!await projectOutput(this.deps.git, root, ["rev-parse", "--verify", "HEAD^{commit}"], signal).catch(() => "")
  }

  /** A linked worktree belongs to its main checkout. */
  private async mainCheckout(folder: string, signal?: AbortSignal): Promise<string | undefined> {
    const common = await projectOutput(this.deps.git, folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal).catch(() => "")
    // Git for Windows uses forward slashes even when the project path came from Node.
    return basename(common) === ".git" ? kept(dirname(normalize(common))) : undefined
  }

  /** Independent requests may share a display name. Each builds privately until every member is complete. */
  private async clone(name: string, members: readonly Member[], access: DesktopGitAccess | undefined, peer: boolean, sources?: ReadonlyMap<string, string>): Promise<Found> {
    const preparation = access?.preparation
    const signal = preparation?.signal
    if (preparation && !preparation.canClone) {
      workspaceLog(this.deps.git).note("project-sync", "checkout", "skipped", "missing-permission")
      return { refused: "Review this project before cloning it here." }
    }
    const check = async () => {
      signal?.throwIfAborted()
      if (access && !await access.current()) throw new Error("The project changed. Reopen it and check its repositories.")
    }
    const began = performance.now()
    let attempts = 0
    const base = name.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+$/, "") || "project"
    try {
      // A slow lookup can outlast the placement that approved it.
      await check()
      await mkdir(this.deps.projects, { recursive: true })
      if (signal) await projectSpace(this.deps.projects)
      const privateDir = await mkdtemp(join(this.deps.projects, ".cloning-"))
      const making = join(privateDir, "project")
      try {
        // A separately linked account can be absent from the cached sign-in. Pin the
        // first verified identity across all private members of this checkout.
        const permission = preparation?.canClone
        let githubId = permission && permission !== "public" ? permission.githubId : null
        const confirm = (id: string) => (githubId ??= id) === id
        // Keep approved reads serial. For independent clones mapLimit drains both writers before cleanup.
        await mapLimit(members, access ? 1 : 2, async ({ path: relative, remote }) => {
          attempts++
          const path = join(making, relative)
          await mkdir(dirname(path), { recursive: true })
          // A previous clone may have taken minutes. Recheck this source before using its objects.
          const key = remoteKey(remote)
          const held = sources?.get(key)
          const local = held && await this.matches(held, key, held, signal) ? held : undefined
          if (held && preparation) {
            const raw = await projectOutput(this.deps.git, held, ["config", "--local", "--get-all", "remote.origin.url"], signal)
            if (!local || raw.includes("\n") || githubRepositoryUrl(raw)?.toLowerCase() !== remote)
              throw new Error("The local project changed during preparation.")
          }
          await check()
          if (signal) await projectSpace(privateDir)
          const env = signal || (local && preparation) ? isolatedProjectGit(this.deps.git, privateDir, local ? "file" : "https") : { GIT_TERMINAL_PROMPT: "0" }
          try {
            await this.deps.git.run({
              cwd: privateDir, env, signal, background: !!signal, timeoutMs: CLONE_MS,
              args: [...projectClone, ...local ? ["--no-hardlinks"] : [], ...local && preparation ? ["--local", "--dissociate"] : [],
                ...signal ? ["--template=", "--no-checkout"] : [],
                "--", local ?? remote, path],
            })
          } catch (error) {
            if (local || checkoutFailure(errorMessage({ error }))) throw error
            await check()
            await rm(path, { recursive: true, force: true })
            if (await access?.read?.({ operation: "clone", remote, folder: path, ...signal && { signal }, ...preparation && { confirm } })) return
            if (!peer) throw error
            await check()
            // Only a move has a verified peer bundle to populate an initially unborn repository.
            await rm(path, { recursive: true, force: true })
            await this.deps.git.output(privateDir, ["init", "--quiet", "--", path])
            await this.deps.git.output(path, ["remote", "add", "origin", remote])
            return
          }
          if (local) await this.deps.git.run({ cwd: path, args: ["remote", "set-url", "origin", remote], env, signal, background: !!signal })
          if (signal) {
            await check()
            await populateProjectClone(this.deps.git, path, privateDir, signal)
          }
        })
        await check()
        await preparation?.verify(making)
        // Git can report a successful clone with no checkout when the default branch is missing.
        // Only a move has a checkpoint that can populate an empty object store.
        if (access && !peer) {
          const root = await realpath(making)
          for (const member of members)
            if (!await this.matches(join(root, member.path), remoteKey(member.remote), join(root, member.path), signal)) throw new Error("Incomplete project checkout.")
        }
        let folder = join(this.deps.projects, base)
        for (let n = 2; await lstat(folder).then(() => true, missing); n += 1) folder = join(this.deps.projects, `${base}-${n}`)
        await check()
        await rename(making, folder)
        workspaceLog(this.deps.git).note("project-sync", "checkout", "ok", undefined, { repositories: members.length, started: began })
        return { folder }
      } finally {
        await rm(privateDir, { recursive: true, force: true })
      }
    } catch (error) {
      // Only the first member can stop before any other clone or grant. A failed
      // cleanup replaces this exception, so an uncertain result cannot be resumed.
      if (preparation && error instanceof UnlistedProjectSigner) {
        if (!signal) return { refused: error.message }
        if (attempts === 1) throw error
      }
      const message = errorMessage({ error })
      workspaceLog(this.deps.git).note("project-sync", "checkout", "failed", signal?.aborted ? "stale-placement" : "unavailable",
        { repositories: members.length, started: began })
      if (signal) return { refused: checkoutFailure(message) ?? "The project is not ready on this device." }
      const failure = checkoutFailure(message)
      if (failure) return { refused: failure }
      return { refused: "git clone failed (" + message + "). Clone it on this device, or give this device access to " + (members.length > 1 ? "the remotes." : "the remote.") }
    }
  }
}
