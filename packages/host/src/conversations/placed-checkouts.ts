import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join, normalize } from "node:path"
import type { CloudAccount } from "../usage/index.js"
import { mapLimit } from "@mako/protocol/map-limit"
import type { Git } from "@mako/git"
import type { ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ProjectPreview, ProjectRequest } from "../contracts/synced-project.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { checkName, nameKey } from "../base/portable-names.js"
import { absolutePath, insideOf, kept, separatorOf, within } from "../base/path-style.js"
import { errorMessage } from "../base/error-message.js"
import { checkoutFailure, projectClone } from "../base/project-clone.js"
import { hostLog, hostWarn } from "../base/host-log.js"

/** How long a clone for a placed Fin may take before it's given up. */
const CLONE_MS = 15 * 60_000
/** How long a look at whether this device reaches a remote may take: a move's weighing waits on it. */
const REACH_MS = 20_000
const LOOKUP_LIMIT = 3

type DesktopRead = Omit<Parameters<NonNullable<CloudAccount["desktopGitRead"]>>[0], "account" | "device">
export interface DesktopGitAccess {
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
  worktrees?(): readonly Pick<ThreadWorktree, "repoRoot" | "project">[]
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

async function hasMembers(folder: string, members: readonly Member[]): Promise<boolean> {
  for (const { path } of members) {
    if (!await stat(join(folder, path, ".git")).then(entry => entry.isDirectory(), () => false)) return false
  }
  return true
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
  openProject(request: ProjectRequest, preview: ProjectPreview, name: string, allowed: () => Promise<boolean>) {
    return this.once(JSON.stringify(["open", request, preview]), undefined, async () => {
      const { repositories, github } = preview
      const current = async () => await allowed() && this.canRead(request.source.account) === github
      if (!await current()) return { refused: "The project changed. Reopen it and check its repositories." }
      const grant = github ? this.explicit(repositories.map(row => row.remote), async id => id === preview.device && await current()) : undefined
      const access = grant ?? { current }
      const first = repositories[0]!
      return first.path ? this.findProject(name, repositories, access) : this.find(first.remote, access)
    })
  }

  /** Called only after local human admission, or with the live grant of a signed explicit move.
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
      hostLog("agents", "a remote couldn't be reached from this device", { remote: key, error: errorMessage({ error }) })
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
    for (const folder of candidates) {
      // Reject incomplete projects before running Git. Most known folders lack even the first slot.
      if (!await hasMembers(folder, members)) continue
      const project = await realpath(folder).catch(() => undefined)
      if (!project) continue
      // Git resolves links above the project. A member must still be the main checkout at its own slot.
      const holds = await mapLimit(slots, LOOKUP_LIMIT, ({ path, key }) => this.matches(join(folder, path), key, kept(join(project, path))))
      if (holds.every(Boolean)) return { folder }
    }
    const sources = peer && members.length > 1 ? await this.sources(candidates, slots.map(slot => slot.key)) : undefined
    return this.clone(name, members, access, peer, sources)
  }

  find(remote: string, access?: DesktopGitAccess, peer = false): Promise<Found> {
    const key = remoteKey(remote)
    return this.once(JSON.stringify([peer, key]), access, async () => {
      const held = await this.held(key)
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

  private async held(key: string): Promise<string | undefined> {
    return (await this.sources(await this.candidates(), [key])).get(key)
  }

  /** Look up all missing origins in one pass. Prefer our own clones in candidate order, even when
   * a later probe finishes first. Linked worktrees share their main checkout's origin and HEAD. */
  private async sources(candidates: string[], keys: string[]) {
    const mayHaveCheckout = checkoutProbe()
    const wanted = new Set(keys)
    const found = new Map<string, string>()
    const seen = new Set<string>()
    for (let i = 0; i < candidates.length && found.size < wanted.size; i += LOOKUP_LIMIT) {
      const batch = candidates.slice(i, i + LOOKUP_LIMIT)
      const roots = await mapLimit(batch, LOOKUP_LIMIT, async folder => {
        if (this.deps.knownCheckout?.(folder) || await mayHaveCheckout(folder)) return this.mainCheckout(folder)
      })
      const matches = await mapLimit(roots, LOOKUP_LIMIT, async root => {
        if (!root || seen.has(root)) return
        seen.add(root)
        const key = await this.origin(root)
        if (key && wanted.has(key) && !found.has(key) && await this.populated(root)) return { key, root }
      })
      for (const match of matches) if (match && !found.has(match.key)) found.set(match.key, match.root)
    }
    return found
  }

  private async matches(folder: string, key: string, root = folder): Promise<boolean> {
    return await this.mainCheckout(folder) === root && await this.origin(root) === key && this.populated(root)
  }

  private async origin(root: string) {
    const url = await this.deps.git.output(root, ["remote", "get-url", "origin"]).catch(() => "")
    return url ? remoteKey(url) : undefined
  }

  /** Empty object stores made for a peer move are not populated projects. */
  private async populated(root: string) {
    return !!await this.deps.git.output(root, ["rev-parse", "--verify", "HEAD^{commit}"]).catch(() => "")
  }

  /** A linked worktree belongs to its main checkout. */
  private async mainCheckout(folder: string): Promise<string | undefined> {
    const common = await this.deps.git.output(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => "")
    // Git for Windows uses forward slashes even when the project path came from Node.
    return basename(common) === ".git" ? kept(dirname(normalize(common))) : undefined
  }

  /** Independent requests may share a display name. Each builds privately until every member is complete. */
  private async clone(name: string, members: readonly Member[], access: DesktopGitAccess | undefined, peer: boolean, sources?: ReadonlyMap<string, string>): Promise<Found> {
    const check = async () => {
      if (access && !await access.current()) throw new Error("The project changed. Reopen it and check its repositories.")
    }
    const began = performance.now()
    const base = name.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+$/, "") || "project"
    try {
      // A slow lookup can outlast the placement that approved it.
      await check()
      await mkdir(this.deps.projects, { recursive: true })
      const privateDir = await mkdtemp(join(this.deps.projects, ".cloning-"))
      const making = join(privateDir, "project")
      try {
        // Keep approved reads serial. For independent clones mapLimit drains both writers before cleanup.
        await mapLimit(members, access ? 1 : 2, async ({ path: relative, remote }) => {
          const path = join(making, relative)
          await mkdir(dirname(path), { recursive: true })
          // A previous clone may have taken minutes. Recheck this source before using its objects.
          const key = remoteKey(remote)
          const held = sources?.get(key)
          const local = held && await this.matches(held, key) ? held : undefined
          await check()
          if (local) {
            await this.deps.git.run({ cwd: privateDir, args: [...projectClone, "--no-hardlinks", "--", local, path], timeoutMs: CLONE_MS })
            await this.deps.git.output(path, ["remote", "set-url", "origin", remote])
            return
          }
          try {
            await this.deps.git.run({ cwd: privateDir, args: [...projectClone, "--", remote, path], timeoutMs: CLONE_MS, env: { GIT_TERMINAL_PROMPT: "0" } })
          } catch (error) {
            if (checkoutFailure(errorMessage({ error }))) throw error
            await rm(path, { recursive: true, force: true })
            if (await access?.read?.({ operation: "clone", remote, folder: path })) return
            if (!peer) throw error
            await check()
            // Only a move has a verified peer bundle to populate an initially unborn repository.
            await rm(path, { recursive: true, force: true })
            await this.deps.git.output(privateDir, ["init", "--quiet", "--", path])
            await this.deps.git.output(path, ["remote", "add", "origin", remote])
          }
        })
        // Git can report a successful clone with no checkout when the default branch is missing.
        // Only a move has a checkpoint that can populate an empty object store.
        if (access && !peer) {
          const root = await realpath(making)
          for (const member of members)
            if (!await this.matches(join(root, member.path), remoteKey(member.remote))) throw new Error("Incomplete project checkout.")
        }
        let folder = join(this.deps.projects, base)
        for (let n = 2; await stat(folder).then(() => true, () => false); n += 1) folder = join(this.deps.projects, `${base}-${n}`)
        await check()
        await rename(making, folder)
        hostLog("agents", "cloned a project", { repositories: members.length, folder, ms: Math.round(performance.now() - began) })
        return { folder }
      } finally {
        await rm(privateDir, { recursive: true, force: true })
      }
    } catch (error) {
      const message = errorMessage({ error })
      hostWarn("agents", "a project couldn't be cloned", { project: base, error: message })
      const failure = checkoutFailure(message)
      if (failure) return { refused: failure }
      return { refused: "git clone failed (" + message + "). Clone it on this device, or give this device access to " + (members.length > 1 ? "the remotes." : "the remote.") }
    }
  }
}
