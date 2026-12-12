import { mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { Git } from "@mako/git"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"

/** How long a clone for a placed Fin may take before it's given up. */
const CLONE_MS = 15 * 60_000
/** How long a look at whether this device reaches a remote may take: a move's weighing waits on it. */
const REACH_MS = 20_000

export interface PlacedCheckoutsDeps {
  git: Git
  /** Where this device clones a project it has no checkout of. */
  projects: string
  /** Folders this device already works in (its Threads' project folders), each maybe a checkout of the remote asked for. */
  known(): readonly string[]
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

/**
 * The checkout a Fin placed here works in a worktree of: one this device has of the project's Git remote (a clone it
 * made before, or a folder one of its Threads works in), else a clone it makes in its projects folder. A clone is made
 * beside its final name and renamed there once whole, so one cut short is never taken for a checkout.
 */
export class PlacedCheckouts {
  private readonly deps: PlacedCheckoutsDeps
  /**
   * Finds under way, by remote, from the look for a checkout to the clone's end: whoever asks for the same project
   * meanwhile (a second Fin, a Thread started here, a Thread moved here) waits for that one, so it's cloned once. Keyed
   * before anything is awaited, so no ask can look, find nothing and clone beside a clone that just finished.
   */
  private readonly finding = new Map<string, Promise<{ folder: string } | { refused: string }>>()

  constructor(deps: PlacedCheckoutsDeps) {
    this.deps = deps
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
  findProject(name: string, members: ReadonlyArray<{ path: string; remote: string }>): Promise<{ folder: string } | { refused: string }> {
    const key = `project\0${members.map((member) => `${member.path}\0${remoteKey(member.remote)}`).sort().join("\0")}`
    const under = this.finding.get(key)
    if (under) return under
    const finding = this.findProjectNow(name, members).finally(() => this.finding.delete(key))
    this.finding.set(key, finding)
    return finding
  }

  private async findProjectNow(name: string, members: ReadonlyArray<{ path: string; remote: string }>): Promise<{ folder: string } | { refused: string }> {
    const folders = await readdir(this.deps.projects, { withFileTypes: true }).then(
      (entries) => entries.filter((entry) => entry.isDirectory() && !entry.name.includes(".cloning-")).map((entry) => join(this.deps.projects, entry.name)),
      () => [])
    for (const folder of [...folders, ...this.deps.known()]) {
      // Git resolves a symlink above the project. A retry should reuse that clone, but never a linked
      // worktree or a repository outside the project in place of a member.
      const project = await realpath(folder).catch(() => undefined)
      if (!project) continue
      const holds = await Promise.all(members.map(async (member) => {
        const root = await this.mainCheckout(join(folder, member.path))
        if (root !== join(project, member.path)) return false
        const origin = await this.deps.git.output(root, ["remote", "get-url", "origin"]).then((text) => text.trim(), () => "")
        return origin !== "" && remoteKey(origin) === remoteKey(member.remote)
      }))
      if (holds.every(Boolean)) return { folder }
    }
    const began = performance.now()
    const base = name.replace(/[^A-Za-z0-9._-]/g, "-") || "project"
    try {
      await mkdir(this.deps.projects, { recursive: true })
      let folder = join(this.deps.projects, base)
      for (let n = 2; await stat(folder).then(() => true, () => false); n += 1) folder = join(this.deps.projects, `${base}-${n}`)
      const making = `${folder}.cloning-${process.pid}`
      await rm(making, { recursive: true, force: true })
      try {
        for (const member of members) {
          await mkdir(dirname(join(making, member.path)), { recursive: true })
          await this.deps.git.run({ cwd: this.deps.projects, args: ["clone", "--quiet", "--", member.remote, join(making, member.path)], timeoutMs: CLONE_MS })
        }
        await rename(making, folder)
      } catch (error) {
        await rm(making, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      hostLog("agents", "cloned a project of several repositories", { project: base, repositories: members.length, folder, ms: Math.round(performance.now() - began) })
      return { folder }
    } catch (error) {
      hostWarn("agents", "a project of several repositories couldn't be cloned", { project: base, error: errorMessage({ error }) })
      return { refused: `git clone failed (${errorMessage({ error })}). Clone it on this device, or give this device access to the remotes.` }
    }
  }

  find(remote: string): Promise<{ folder: string } | { refused: string }> {
    const key = remoteKey(remote)
    const under = this.finding.get(key)
    if (under) return under
    const finding = this.findNow(remote, key).finally(() => this.finding.delete(key))
    this.finding.set(key, finding)
    return finding
  }

  private async findNow(remote: string, key: string): Promise<{ folder: string } | { refused: string }> {
    const held = await this.held(key)
    return held ? { folder: held } : this.clone(remote, key)
  }

  /** A checkout of the remote this device has: its own clones first, then the folders its Threads work in. */
  private async held(key: string): Promise<string | undefined> {
    const clones = await readdir(this.deps.projects, { withFileTypes: true }).then(
      (entries) => entries.filter((entry) => entry.isDirectory() && !entry.name.includes(".cloning-")).map((entry) => join(this.deps.projects, entry.name)),
      () => [])
    const seen = new Set<string>()
    for (const folder of [...clones, ...this.deps.known()]) {
      const root = await this.mainCheckout(folder)
      if (!root || seen.has(root)) continue
      seen.add(root)
      const origin = await this.deps.git.output(root, ["remote", "get-url", "origin"]).then((text) => text.trim(), () => "")
      if (origin && remoteKey(origin) === key) return root
    }
    return undefined
  }

  /** The main checkout `folder` belongs to: itself, or the one a linked worktree was added to; undefined outside a repository. */
  private async mainCheckout(folder: string): Promise<string | undefined> {
    const common = await this.deps.git.output(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then((text) => text.trim(), () => "")
    if (!common) return undefined
    return basename(common) === ".git" ? dirname(common) : undefined
  }

  private async clone(remote: string, key: string): Promise<{ folder: string } | { refused: string }> {
    const began = performance.now()
    const name = (key.split("/").at(-1) ?? "project").replace(/[^A-Za-z0-9._-]/g, "-") || "project"
    try {
      await mkdir(this.deps.projects, { recursive: true })
      let folder = join(this.deps.projects, name)
      for (let n = 2; await stat(folder).then(() => true, () => false); n += 1) folder = join(this.deps.projects, `${name}-${n}`)
      const making = `${folder}.cloning-${process.pid}`
      await rm(making, { recursive: true, force: true })
      try {
        await this.deps.git.run({ cwd: this.deps.projects, args: ["clone", "--quiet", "--", remote, making], timeoutMs: CLONE_MS })
        await rename(making, folder)
      } catch (error) {
        await rm(making, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      hostLog("agents", "cloned a project for a placed Fin", { remote: key, folder, ms: Math.round(performance.now() - began) })
      return { folder }
    } catch (error) {
      hostWarn("agents", "a project couldn't be cloned for a placed Fin", { remote: key, error: errorMessage({ error }) })
      return { refused: `git clone failed (${errorMessage({ error })}). Clone it on this device, or give this device access to the remote.` }
    }
  }
}
