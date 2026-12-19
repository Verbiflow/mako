import { realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import type { Git, Repository } from "@mako/git"
import { QUIET_FOLDERS, quietFolder } from "../base/quiet-folders.js"
import { discoverRepositories } from "../git/index.js"
import type { GitDirWatch } from "./git-dir-watch.js"
import type { TreeWatch } from "./tree-watcher.js"

export type FolderWatch = (root: string, changed: (paths: string[]) => void, gone: () => void, dropped: () => void) => TreeWatch | undefined
export type GitDirWatcher = (folder: string, changed: () => void) => GitDirWatch

type Listener = { changed: (paths: string[]) => void; gone: () => void; dropped: () => void }

/**
 * One tree watch per folder, however many listen: a conversation's Files index and its kept Git both hear its
 * folder, and two recursive watches cost twice on a Windows owner (one directory handle and change buffer each) and
 * poll twice wherever events go quiet. The watch closes when its last listener does; a lost one tells every listener.
 */
export function sharedWatches(watch: FolderWatch): FolderWatch {
  const shared = new Map<string, { tree: TreeWatch; listeners: Set<Listener> }>()
  return (root, changed, gone, dropped) => {
    const key = resolve(root)
    let entry = shared.get(key)
    if (!entry) {
      const listeners = new Set<Listener>()
      const each = (hear: (listener: Listener) => void) => { for (const listener of [...listeners]) hear(listener) }
      const tree = watch(root, paths => each(listener => listener.changed(paths)), () => {
        const current = shared.get(key)
        const ours = current?.listeners === listeners
        if (ours) shared.delete(key)
        each(listener => listener.gone())
        if (ours) current.tree.close()
      }, () => each(listener => listener.dropped()))
      if (!tree) return undefined
      entry = { tree, listeners }
      shared.set(key, entry)
    }
    const held = entry
    const listener = { changed, gone, dropped }
    held.listeners.add(listener)
    let closed = false
    return {
      ready: held.tree.ready,
      close() {
        if (closed) return
        closed = true
        held.listeners.delete(listener)
        if (held.listeners.size || shared.get(key) !== held) return
        shared.delete(key)
        held.tree.close()
      },
    }
  }
}

/** Members are looked for again at most this often while the folder is kept. */
const DISCOVERY_MS = 5_000

interface Member {
  repository: Repository
  release: () => void
  gitDir?: GitDirWatch
}

/**
 * The repositories in one folder another device reads, watched between its reads. A peer read builds a new
 * `WorkspaceGit` for each call, so without this every Changes refresh and every diff ran a full `git status` (and
 * counted every file's lines again) in each repository of the folder: 300 to 600 ms a call on a two-repository
 * project. `Git.openRepository` shares one `Repository` per working tree, and a watched one keeps its status and line
 * counts between reads, rereading only the paths a watcher reported, as the desk's own tab does.
 *
 * Each repository is marked watched only after the folder's watch and its outside Git folder's are listening, so a
 * change made before then is in the full read that marking it forces. A lost watch forgets every member: the next
 * read is a full one again.
 */
export class KeptGit {
  readonly #git: Git
  readonly #folder: string
  readonly #gitDirs: GitDirWatcher | undefined
  readonly #members = new Map<string, Member>()
  #tree: TreeWatch | undefined
  #closed = false
  #discovered = 0
  #discovering: Promise<void> | undefined

  private constructor(git: Git, folder: string, gitDirs: GitDirWatcher | undefined) {
    this.#git = git
    this.#folder = folder
    this.#gitDirs = gitDirs
  }

  /** Undefined where the folder can't be watched (the home folder, a temporary one, one that's gone). */
  static start(git: Git, folder: string, watch: FolderWatch, gitDirs?: GitDirWatcher): KeptGit | undefined {
    let real: string
    try { real = realpathSync(folder) }
    catch { return undefined }
    const kept = new KeptGit(git, real, gitDirs)
    const tree = watch(folder, paths => kept.#changed(paths), () => kept.close(), () => kept.#everything("the folder's watch dropped events"))
    if (!tree) return undefined
    kept.#tree = tree
    void tree.ready.then(() => kept.refresh(), () => kept.close())
    return kept
  }

  get closed(): boolean { return this.#closed }

  /** The roots of the repositories kept current, for diagnostics and tests. */
  roots(): string[] { return [...this.#members.keys()] }

  /** Looks for the folder's repositories again when the last look is old: one made or removed since joins or leaves. */
  refresh(): Promise<void> {
    if (this.#closed || Date.now() - this.#discovered < DISCOVERY_MS) return this.#discovering ?? Promise.resolve()
    this.#discovered = Date.now()
    const discovering = this.#discover().catch(() => {}).finally(() => {
      if (this.#discovering === discovering) this.#discovering = undefined
    })
    this.#discovering = discovering
    return discovering
  }

  async #discover(): Promise<void> {
    const own = await this.#git.openRepository(this.#folder)
    // A folder inside a larger repository is refused by every peer read; nothing of it is kept.
    const roots = own ? (sameFolder(own.root, this.#folder) ? [own.root] : []) : (await discoverRepositories(this.#folder)).roots
    if (this.#closed) return
    for (const [root, member] of this.#members) if (!roots.includes(root)) this.#forget(root, member)
    await Promise.all(roots.filter(root => !this.#members.has(root)).map(root => this.#add(root)))
  }

  async #add(root: string): Promise<void> {
    const prefix = relative(this.#folder, resolve(root))
    // The folder's watch hears nothing inside a dependency or build folder, so a repository there can't be kept.
    if (prefix.startsWith("..") || isAbsolute(prefix) || prefix.split(sep).some(quietFolder)) return
    const repository = await this.#git.openRepository(root)
    if (!repository || this.#closed || this.#members.has(root)) return
    const gitDir = this.#gitDirs?.(root, () => repository.changedAll("this checkout's index or HEAD changed in its Git folder"))
    await gitDir?.ready.catch(() => {})
    if (this.#closed || this.#members.has(root)) {
      void gitDir?.close()
      return
    }
    this.#members.set(root, { repository, gitDir, release: repository.watch([...QUIET_FOLDERS]) })
  }

  #changed(paths: readonly string[]): void {
    for (const [root, { repository }] of this.#members) {
      const inside: string[] = []
      for (const path of paths) {
        const from = relative(resolve(root), join(this.#folder, path))
        if (!from.startsWith("..") && !isAbsolute(from)) inside.push(from.split(sep).join("/"))
      }
      if (inside.length) repository.changed(inside)
    }
    // A repository made or removed inside the folder announces itself with its `.git`.
    if (paths.some(path => path.split(/[\\/]/).includes(".git"))) this.#discovered = 0
  }

  #everything(why: string): void {
    this.#discovered = 0
    for (const { repository } of this.#members.values()) repository.changedAll(why)
  }

  #forget(root: string, member: Member): void {
    this.#members.delete(root)
    member.release()
    void member.gitDir?.close()
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#tree?.close()
    for (const [root, member] of this.#members) this.#forget(root, member)
  }
}

function sameFolder(a: string, b: string): boolean {
  return relative(resolve(a), resolve(b)) === ""
}
