import type { BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import { basename, dirname, join, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Git } from "@mako/git"
import { hostCommand } from "../base/host-command.js"
import { disk, diskFiles } from "../base/physical-files.js"
import { onMac } from "../base/platform.js"
import { strictlyInside } from "../base/real-folders.js"
import type { ReclaimItem } from "../contracts/storage.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import { worktreeCheckout, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import { inspectCheckout, type CheckoutDeps } from "./done-checkout.js"
import { Protection } from "./done-retirement.js"
import { readLockfile, type SharedInstalls } from "./shared-installs.js"
import { PrivateSizes } from "./private-sizes.js"
import { previewFiles } from "./open-files.js"
import type { ThreadStore } from "../threads/index.js"
import { verifySource } from "./worktree-sources.js"
import { LINKED_MARK } from "./worktree-carry.js"

const { lstat, realpath } = diskFiles
const changed = "The install or its checkout changed. Review storage again."
const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const minimum = 8 * 1024 * 1024

interface Candidate {
  path: string
  modules: string
  file: string
  original: BigIntStats
}

interface Deps extends Omit<CheckoutDeps, "allocated"> {
  store: CheckoutDeps["store"] & Pick<ThreadStore, "pendingActionThreads" | "openReportAsks">
  helper?: string
  git: Git
  installs: SharedInstalls
  busy(path: string, conversations: string[]): boolean
  permitted(mark: ThreadMarkEntry): Promise<boolean>
  current(id: ThreadId): ThreadMarkEntry | undefined
}

async function exists(path: string) {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return false
  })
}

async function ordinary(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || info.birthtimeNs <= 0n || info.uid !== BigInt(process.getuid!()) ||
    info.mode & 0o7000n || await realpath(path) !== path) throw new Protection(changed)
  return info
}

async function privateBytes(path: string, info: BigIntStats, helper?: string) {
  const sample = new PrivateSizes()
  sample.offer(path, info, Number(info.blocks * 512n))
  return (await sample.measure(helper))?.privateBytes
}

async function contents(path: string) {
  const hash = createHash("sha256")
  for await (const bytes of disk.createReadStream(path)) hash.update(bytes)
  return hash.digest("hex")
}

// Finder tags, resource forks, custom ACLs and other private metadata must stay on the original.
async function metadata(path: string) {
  const { stdout } = await hostCommand("/bin/ls", ["-ldeO@", path], { env: { LC_ALL: "C" } })
  const [line, ...attributes] = stdout.trimEnd().split("\n")
  if (!line?.match(/^-\S+\s+1\s+\S+\s+\S+\s+-\s/) || attributes.some(entry => !/^\s+com\.apple\.provenance\s+\d+\s*$/.test(entry)))
    throw new Protection("The file has private metadata.")
}

async function record(path: string) {
  const info = await ordinary(path)
  if (info.size > 16_777_216n) throw new Protection(changed)
  const lock = await readLockfile(path)
  if (!lock) throw new Protection(changed)
  return lock.packages
}

async function verifyGit(git: Git, row: ThreadWorktree) {
  await verifySource(git, row)
  const read = (...args: string[]) => git.readOutput(row.path, args)
  if (await read("symbolic-ref", "-q", "--short", "HEAD") !== row.branch ||
    await read("ls-files", "--", "node_modules") || await read("check-ignore", "--", "node_modules/") !== "node_modules/" ||
    await read("ls-files", "--error-unmatch", "--", "package-lock.json") !== "package-lock.json" ||
    await read("rev-parse", "HEAD:package-lock.json") !== await read("hash-object", "--no-filters", "--", "package-lock.json")) throw new Protection(changed)
}

async function unprotected(root: string, file: string) {
  if (!strictlyInside(root, file)) throw new Protection(changed)
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (await exists(join(folder, ".keep")) || await exists(join(folder, ".mako-build.lock"))) throw new Protection(changed)
    if (folder === root) break
    if (folder === dirname(folder)) throw new Protection(changed)
  }
}

/** A match explains private allocation. It cannot authorize a move or unlink. */
export class DonePackages {
  readonly store = "build-output"
  readonly #deps: Deps
  local = () => false

  constructor(deps: Deps) {
    this.#deps = deps
  }

  async #checkout(row: ThreadWorktree, deps = this.#deps) {
    const mark = deps.current(row.thread)
    if (mark?.thread !== row.thread || mark.status !== "done" || !mark.by || mark.statusAt === null || !await deps.permitted(mark)) throw new Protection(changed)
    const approvedAt = mark.statusAt
    const checkout = await inspectCheckout(deps, row.thread, mark)
    const { path, activity, rows } = checkout
    const pending = deps.store.pendingActionThreads()
    const conversations = activity.flatMap(state => state.sessions.flat())
    const family = new Set(activity.map(state => state.id))
    const members = deps.store.worktrees().filter(member => family.has(member.thread))
    if (members.some(member => deps.busy(worktreeCheckout(member), conversations))) throw new Protection(changed)
    for (const state of activity) {
      if (pending.has(state.id) || deps.store.openReportAsks(state.id).length) throw new Protection(changed)
      if ((state.at ?? Infinity) > approvedAt || state.edge && (state.edge.closedAt ?? Infinity) > approvedAt ||
        await deps.kept?.(state.id) || await deps.using(path, state.id)) throw new Protection(changed)
      const data = join(deps.root, "thread-data", state.id)
      if (await exists(join(data, ".keep")) || await exists(join(data, "scratch", ".keep"))) throw new Protection(changed)
    }
    for (const member of members) {
      if (await exists(join(worktreeCheckout(member), ".keep")) || await exists(join(member.path, ".keep")) ||
        await exists(join(member.path, ".mako-build.lock")) || await deps.using(member.path, member.thread)) throw new Protection(changed)
    }
    if (rows.some(member => member.createdAt > approvedAt) || !rows.some(member => isDeepStrictEqual(member, row))) throw new Protection(changed)
    await verifyGit(deps.git, row)
    const settings = await deps.retention.settings()
    if (members.some(member => settings.kept.some(kept => kept === member.path || strictlyInside(member.path, kept) || strictlyInside(kept, member.path))))
      throw new Protection(changed)
  }

  async #candidate(row: ThreadWorktree, file: string) {
    const { root } = this.#deps
    const path = worktreeCheckout(row)
    const modules = join(row.path, "node_modules")
    if (!strictlyInside(path, modules) || !strictlyInside(modules, file) || await realpath(modules) !== modules ||
      file.includes("\uFFFD") || basename(file) === ".keep" || await exists(join(modules, LINKED_MARK))) throw new Protection(changed)
    const original = await ordinary(file)
    if (original.size < BigInt(minimum) || original.dev !== (await lstat(root, { bigint: true })).dev) throw new Protection(changed)
    const exclusive = await privateBytes(file, original, this.#deps.helper)
    if (!exclusive) throw new Protection(changed)
    await unprotected(path, file)
    await metadata(file)
    return { path, modules, file, original }
  }

  async #proof(row: ThreadWorktree, candidate: Candidate, key: string, read: typeof record) {
    const { installs } = this.#deps
    const { path, modules, file, original } = candidate
    const entry = relative(path, modules)
    const sub = relative(row.path, file)
    const seed = installs.folder(key)
    const source = join(seed, relative(path, file))
    if (await exists(seed + ".lock")) throw new Protection(changed)
    await ordinary(join(seed, ".mako-install.json"))
    const stamp = await installs.stamp(key)
    if (!stamp?.entries.includes(entry)) throw new Protection(changed)
    const [wanted, own, shared] = await Promise.all([
      read(join(row.path, "package-lock.json")), read(join(modules, ".package-lock.json")), read(join(seed, entry, ".package-lock.json")),
    ])
    const name = sub.split(sep).slice(0, sub.startsWith("node_modules/@") ? 3 : 2).join("/")
    const pkg = wanted[name]
    if (!pkg?.version || pkg.link || !pkg.integrity?.match(/^sha512-[A-Za-z0-9+/]{86}==$/) || sub.includes("/node_modules/") ||
      [own[name], shared[name]].some(value => value?.integrity !== pkg.integrity || value?.version !== pkg.version || value.link))
      throw new Protection(changed)
    const other = await ordinary(source)
    if (original.size !== other.size || original.dev !== other.dev || original.mode !== other.mode || original.gid !== other.gid)
      throw new Protection(changed)
    await unprotected(seed, source)
    await metadata(source)
    const hash = await contents(file)
    if (hash !== await contents(source)) throw new Protection(changed)
    return true
  }

  async items(): Promise<ReclaimItem[]> {
    if (!onMac() || !this.local()) return []
    const { store, installs, current } = this.#deps
    const keys = await installs.keys()
    if (!keys.length) return []
    const deps = { ...this.#deps, openFiles: previewFiles(this.#deps.openFiles) }
    const records = new Map<string, ReturnType<typeof record>>()
    const cached = (path: string) => {
      const held = records.get(path)
      if (held) return held
      if (records.size >= 32) records.clear()
      const read = record(path)
      records.set(path, read)
      return read
    }
    const items: ReclaimItem[] = []
    for (const row of store.worktrees()) {
      if (current(row.thread)?.status !== "done") continue
      const modules = join(row.path, "node_modules")
      try {
        if (await realpath(modules) !== modules || await exists(join(modules, LINKED_MARK))) continue
        // Most old installs lack npm’s record. Skip them before walking a large family or reading move receipts.
        await ordinary(join(modules, ".package-lock.json"))
        await this.#checkout(row, deps)
        const { stdout } = await hostCommand("/usr/bin/find", ["-x", modules, "-type", "f", "-size", "+8M", "-print0"])
        for (const file of stdout.split("\0").filter(Boolean)) {
          const candidate = await this.#candidate(row, file).catch(() => undefined)
          if (!candidate) continue
          for (const key of keys) {
            const proof = await this.#proof(row, candidate, key, cached).catch(() => undefined)
            if (!proof) continue
            items.push({
              id: "build-output:" + digest(file), store: this.store, path: file, thread: row.thread, label: store.thread(row.thread)?.title ?? row.branch,
              class: "keep", project: basename(row.path),
              bytes: Number(candidate.original.blocks) * 512, measurement: { kind: "allocated", cached: false, at: Date.now() },
              reason: relative(row.path, file) + " matches a shared install. This private copy stays in the checkout.",
            })
            break
          }
        }
      } catch { /* Missing proof keeps the whole checkout. */ }
    }
    return items
  }

  async reclaim(items: readonly ReclaimItem[]) {
    return new Map(items.map(item => [item.id, "Package comparisons are read-only."]))
  }
}
