import { createHash } from "node:crypto"
import { lstat, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, relative, sep } from "node:path"
import { locate, type Git } from "@mako/git"
import { CHECKPOINT_HEAVY_FOLDERS, namedLikeSecret } from "@mako/protocol/device-checkpoints"
import { z } from "zod"
import { WorkspaceRefusal } from "../base/workspace-log.js"
import { looksSecret } from "../contracts/cloud-global-instructions.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import type { PeerWorkspaceRead, ProjectPreview } from "../contracts/synced-project.js"
import type { ThreadWorktree } from "../contracts/thread-worktrees.js"
import { checkoutOf, pathInside, plainPath } from "../contracts/worktree-paths.js"
import { discoverRepositories } from "../git/index.js"
import type { HistoryMark } from "../contracts/watcher-child.js"
import { type FileHistory, openConfined, readBlobs, secretPath, verifyReturningWorktree } from "../workspaces/index.js"
import { projectOrigins } from "./synced-project.js"
import { checkProjectFolder, checkProjectLinks, checkProjectSlots } from "./device-project.js"

export const snapshotChannel = "mako:peer-worktree-snapshot-v1"
export { SYNC_WINDOW_MS as snapshotWindow } from "../contracts/sync-window.js"
export const snapshotBytes = 1024 * 1024
const fileBytes = 256 * 1024
const paths = 1000
const heavy = new Set([...CHECKPOINT_HEAVY_FOLDERS].map(name => name.toLowerCase()))
const changed = "The worktree snapshot is unavailable."
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const oid = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
const version = z.lazy(() => z.object({ mode: z.enum(["100644", "100755"]), hash, blob: oid }).strict().nullable())
const member = z.lazy(() => z.object({
  slot: z.string(), origin: hash, head: oid, base: oid.optional(), withheld: z.number().int().nonnegative().max(paths),
  files: z.array(z.object({ path: z.string(), head: version, index: version, work: version }).strict()).max(paths),
}).strict())
export const snapshotManifest = z.lazy(() => z.object({ binding: hash, members: z.array(member).min(1).max(8) }).strict())
export const snapshotReply = z.lazy(() => z.object({
  manifest: snapshotManifest, digest: hash,
  blobs: z.array(z.object({ hash, content: z.string().max(fileBytes * 2) }).strict()).max(paths * 3),
}).strict())
export type SnapshotReply = z.infer<typeof snapshotReply>
export type SnapshotManifest = z.infer<typeof snapshotManifest>
export const snapshotArgs = z.lazy(() => z.tuple([z.string().min(1).max(128), z.string().min(1).max(1024), z.number().int().positive(), z.array(hash).max(paths * 3), z.union([z.literal("full"), z.literal("inventory"), z.string().regex(/^git:[0-9a-f]{1,2}(?::[0-9a-f]{64})?$/), hash])]))
export type SnapshotCheck = (() => Promise<boolean>) & { history?: FileHistory; holds?: (bytes: Buffer) => boolean }
export type SnapshotPermit = { request: PeerWorkspaceRead; grant: string; branch: string; activity: number }

export function snapshotCounts({ members }: SnapshotManifest) {
  return {
    repositories: members.length,
    files: members.reduce((sum, row) => sum + row.files.length, 0),
    withheld: members.reduce((sum, row) => sum + row.withheld, 0),
  }
}

export function sha(bytes: string | Buffer) {
  return createHash("sha256").update(bytes).digest("hex")
}

function objectName(bytes: Buffer, object: string, kind = "blob") {
  return createHash(object.length === 40 ? "sha1" : "sha256").update(kind + " " + bytes.length + "\0").update(bytes).digest("hex")
}

export function binding(device: string, { source, folder, cwd, args }: PeerWorkspaceRead) {
  return sha(JSON.stringify([snapshotChannel, device, source.account, source.device, source.thread, source.session,
    source.conversation, source.generation, folder, cwd, ...args.slice(0, 3)]))
}

export function eligible(bytes: Buffer) {
  if (bytes.length > fileBytes) throw new Error(changed)
  const text = bytes.toString("utf8")
  return !bytes.includes(0) && Buffer.from(text).equals(bytes) && !looksSecret(text) && !text.startsWith("version https://git-lfs.github.com/spec/")
}

function withheld(path: string) {
  return path.split("/").some(part => namedLikeSecret(part) || heavy.has(part.toLowerCase())) ||
    secretPath(path.split("/").join(sep)) || /(^|\/)(\.git|\.mako|\.ssh|\.gnupg|\.aws)(\/|$)/i.test(path)
}

// All paths are virtual. Check both ends even though no received name becomes a local path.
export function snapshotHashes(manifest: SnapshotManifest) {
  const slots = new Set<string>(), names = new Set<string>(), hashes = new Set<string>()
  let count = 0
  for (const repo of manifest.members) {
    if (repo.slot.includes("\\") || repo.slot.length > 1024 || slots.has(repo.slot) || (!repo.slot && manifest.members.length !== 1) || withheld(repo.slot)) throw new Error(changed)
    slots.add(repo.slot)
    if (repo.base && (repo.base.length !== repo.head.length || repo.withheld)) throw new Error(changed)
    count += repo.withheld + repo.files.length
    if (count > paths) throw new Error(changed)
    for (const file of repo.files) {
      const name = repo.slot ? repo.slot + "/" + file.path : file.path
      if (!(file.head || file.index || file.work || repo.base && repo.base !== repo.head) || !file.path || names.has(name) || withheld(name) || name.length > 1024 || name.includes("\\")) throw new Error(changed)
      names.add(name)
      for (const part of [file.head, file.index, file.work]) if (part) {
        if (part.blob.length !== repo.head.length) throw new Error(changed)
        hashes.add(part.hash)
      }
    }
  }
  checkProjectSlots([...slots, ...names].filter(Boolean).map(name => name.split("/").join(sep)))
  return hashes
}

const env = { GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" }
async function read(git: Git, cwd: string, args: string[], input?: string) {
  const result = await git.run({ cwd, args: ["-c", "core.fsmonitor=false", ...args], env, input, codes: input ? [0, 1] : [0],
    timeoutMs: 10_000, maxBytes: snapshotBytes, read: true, idle: true, background: true })
  const text = result.stdout.toString("utf8")
  if (result.truncated || !Buffer.from(text).equals(result.stdout)) throw new Error(changed)
  return text
}

function records(text: string) {
  if (text && !text.endsWith("\0")) throw new Error(changed)
  return text ? text.slice(0, -1).split("\0") : []
}

type Entry = { mode: "100644" | "100755"; blob: string }
function entries(text: string, staged: boolean) {
  const result = new Map<string, Entry>()
  const format = staged ? /^H (100644|100755) ([a-f0-9]+) 0\t(.+)$/s : /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/s
  for (const line of records(text)) {
    const [, mode, id, name] = format.exec(line) ?? []
    if (!name || (mode !== "100644" && mode !== "100755") || result.has(name)) throw new Error(changed)
    result.set(name, { mode, blob: oid.parse(id) })
  }
  return result
}

type Changes = { names: string[]; committed: Set<string> }
interface LastScan {
  mark: HistoryMark
  entries: Map<string, { state: string; paths: Changes }>
}

const scans = new WeakMap<FileHistory, Map<string, LastScan>>()

// A journal covers working files, but the index and shared exclude files can be
// outside the worktree. Unknown or redirected metadata disables the shortcut.
async function scanState(git: Git, root: string, common: string, index: string) {
  const config = await git.run({ cwd: root, args: ["config", "--get", "core.excludesFile"], env,
    read: true, idle: true, background: true, codes: [0, 1], timeoutMs: 5000, maxBytes: 1024 })
  if (config.code !== 1) return
  const user = git.environment()
  const ignore = join(user.XDG_CONFIG_HOME || join(user.HOME || homedir(), ".config"), "git", "ignore")
  const stamps = await Promise.all([index, join(common, "config"), join(dirname(index), "config.worktree"),
    join(common, "info", "exclude"), ignore].map(async path => {
    const info = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) return ""
    if (!info.isFile() || info.nlink !== 1n) throw new Error(changed)
    return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join(":")
  }))
  if (stamps[0]) return JSON.stringify([index, common, ignore, ...stamps])
}

// Cache no file contents or authorizations. Even on a hit the owner reads and
// screens all edits again. Take the next mark before querying the previous one.
async function scanHistory(history: FileHistory, scope: string) {
  const prior = scans.get(history) ?? new Map<string, LastScan>()
  const previous = prior.get(scope)
  const mark = await history.mark().catch(() => undefined)
  if (!mark) return
  const entries: LastScan["entries"] = new Map()
  const since = previous && await history.since(previous.mark, [...previous.entries.keys()], { perFolder: 1 }).catch(() => undefined)
  return {
    unchanged(root: string, state: string) {
      if (!since || since.lost.length || since.capped?.length || since.paths.some(path => pathInside(root, path))) return
      const row = previous?.entries.get(root)
      if (row?.state === state) return row.paths
    },
    entries,
    finish() {
      prior.delete(scope)
      if (!entries.size) return
      if (prior.size >= 16) prior.delete(prior.keys().next().value!)
      prior.set(scope, { mark, entries })
      scans.set(history, prior)
    },
  }
}

// Git compares its index and ignore rules in one pass. The host reads only changed
// files. A hidden index entry (skip-worktree or assume-unchanged) defeats that proof.
async function changes(git: Git, root: string, base: string, head: string) {
  const diff = ["--no-renames", "--no-ext-diff", "--no-textconv", "-z", "--name-only"]
  const committed = new Set(base === head ? [] : records(await read(git, root,
    ["diff-tree", "-r", "--no-commit-id", ...diff, base, head, "--"])))
  const names = new Set([...committed, ...records(await read(git, root,
    ["diff-index", "--cached", ...diff, head, "--"]))])
  const { stdout, truncated } = await git.run({ cwd: root, env,
    args: ["-c", "core.fsmonitor=false", "ls-files", "-v", "-z", "--cached", "--modified", "--others", "--exclude-standard"],
    timeoutMs: 15_000, maxBytes: 16 * snapshotBytes, read: true, idle: true, background: true })
  if (truncated || names.size > paths) throw new Error(changed)
  for (let offset = 0; offset < stdout.length;) {
    const end = stdout.indexOf(0, offset)
    if (end <= offset + 2 || stdout[offset + 1] !== 32) throw new Error(changed)
    const flag = String.fromCharCode(stdout[offset]!)
    if (flag !== "H") {
      if (flag !== "C" && flag !== "?") throw new Error(changed)
      const bytes = stdout.subarray(offset + 2, end)
      const name = bytes.toString("utf8")
      if (!Buffer.from(name).equals(bytes)) throw new Error(changed)
      names.add(name)
      if (names.size > paths) throw new Error(changed)
    }
    offset = end + 1
  }
  return { names: [...names].sort(), committed }
}

// Bound command lines on Windows as well as POSIX. No empty pathspec may mean "all".
async function selected(git: Git, root: string, args: string[], names: string[], staged: boolean) {
  const result = new Map<string, Entry>()
  for (let start = 0; start < names.length;) {
    let end = start, bytes = 0
    while (end < names.length && bytes < 12_000) bytes += Buffer.byteLength(names[end++]!) + 3
    const group = names.slice(start, end)
    const rows = entries(await read(git, root, ["--literal-pathspecs", ...args, "--", ...group]), staged)
    for (const [path, item] of rows) {
      if (!group.includes(path)) throw new Error(changed)
      result.set(path, item)
    }
    start = end
  }
  return result
}

async function working(root: string, path: string, index?: Entry) {
  const absolute = join(root, path)
  const info = await lstat(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1 || info.size > fileBytes) throw new Error(changed)
  const file = await openConfined(absolute, [root])
  if (!file) throw new Error(changed)
  try {
    const opened = await file.handle.stat()
    if (absolute !== file.real || opened.dev !== info.dev || opened.ino !== info.ino || opened.nlink !== 1) throw new Error(changed)
    const bytes = Buffer.alloc(info.size + 1)
    if ((await file.handle.read(bytes)).bytesRead !== info.size) throw new Error(changed)
    return { bytes: bytes.subarray(0, info.size), mode: sep === "\\" && index ? index.mode : opened.mode & 0o100 ? "100755" as const : "100644" as const }
  } finally { await file.handle.close() }
}

async function originOf(git: Git, row: ThreadWorktree) {
  const parent = await locate(git, row.repoRoot)
  if (!parent || basename(parent.commonDir) !== ".git") throw new Error(changed)
  const origin = githubRepositoryUrl((await read(git, row.repoRoot, ["config", "--local", "--get", "remote.origin.url"])).trim())
  if (!origin) throw new Error(changed)
  await verifyReturningWorktree(git, row.repoRoot, dirname(parent.commonDir), origin)
  await verifyReturningWorktree(git, row.path, row.repoRoot, origin)
  return { origin: sha(origin.toLowerCase()), common: parent.commonDir }
}

async function capture(git: Git, request: PeerWorkspaceRead, rows: ThreadWorktree[], branch: string, key: string, check: SnapshotCheck, missing?: number) {
  const { cwd, folder } = request
  if (cwd === folder || !rows.length || rows.length > 8) throw new Error(changed)
  if (rows.length > 1) {
    await checkProjectLinks({ root: folder, members: rows }, cwd, "optional")
    for (const base of [cwd, folder]) {
      const found = await discoverRepositories(base)
      if (found.limited || found.roots.length !== rows.length || rows.some(row => !found.roots.includes(base === cwd ? row.path : row.repoRoot)))
        throw new Error(changed)
    }
  }
  const history = missing !== undefined && check.history ? await scanHistory(check.history,
    sha(JSON.stringify([request.source, folder, cwd, request.args[0], branch, rows.map(row => row.path)]))) : undefined
  const manifest: SnapshotManifest = { binding: key, members: [] }
  const blobs = new Map<string, Buffer>()
  let remaining = snapshotBytes * 3, left = paths
  for (const row of rows) {
    const root = await realpath(row.path)
    const slot = relative(cwd, row.path).split(sep).join("/")
    if (row.branch !== branch || plainPath(row.project) !== plainPath(folder) || checkoutOf(row) !== cwd ||
        plainPath(root) !== plainPath(row.path) || join(folder, slot) !== row.repoRoot || row.repoRoot === row.path) throw new Error(changed)
    if (slot) {
      if (check.holds?.(Buffer.from(slot)) || withheld(slot)) throw new Error(changed)
      await checkProjectFolder(folder, row.repoRoot)
    }
    const { origin, common } = await originOf(git, row)
    const run = (...args: string[]) => read(git, root, args)
    const [commit, location] = (await run("rev-parse", "--path-format=absolute", "HEAD", "--git-path", "index")).trim().split("\n")
    const head = oid.parse(commit)
    if ((await run("symbolic-ref", "HEAD")).trim() !== "refs/heads/" + branch) throw new Error(changed)
    // Only the owner chooses a base. A peer can indicate which slots lack HEAD,
    // never name an arbitrary commit or request a file outside the worktree.
    let base = missing === undefined ? undefined : head
    if (missing && (missing & (1 << manifest.members.length))) {
      const parent = oid.parse((await read(git, row.repoRoot, ["rev-parse", "--verify", "HEAD"])).trim())
      const common = await git.run({ cwd: root, env, args: ["merge-base", head, parent], codes: [0, 1],
        timeoutMs: 5000, maxBytes: 128, read: true, idle: true, background: true })
      if (common.code === 0) base = oid.parse(common.stdout.toString().trim())
    }
    const stamp = history && location && await scanState(git, root, common, location).catch(() => undefined)
    const state = stamp && JSON.stringify([stamp, head, origin, base])
    const prior = state ? history?.unchanged(root, state) : undefined
    const delta = base ? prior ?? await changes(git, root, base, head) : undefined
    const tree = delta ? await selected(git, root, ["ls-tree", "-z", head], delta.names, false)
      : entries(await run("ls-tree", "-rz", head), false)
    const index = delta ? await selected(git, root, ["ls-files", "--stage", "-v", "-z"], delta.names, true)
      : entries(await run("ls-files", "--stage", "-v", "-z"), true)
    const names = delta ? delta.names : [...new Set([...tree.keys(), ...index.keys(),
      ...records(await run("ls-files", "--others", "--exclude-standard", "-z"))])].sort()
    left -= names.length
    if (left < 0) throw new Error(changed)
    checkProjectSlots(names.map(name => name.split("/").join(sep)))
    const ignored = new Set(names.length ? records(await read(git, root, ["check-ignore", "--no-index", "--stdin", "-z"], names.join("\0") + "\0")) : [])
    const keep = names.filter(path => !ignored.has(path) && !withheld(path))
    const ids = new Set<string>()
    for (const path of keep) for (const item of [tree.get(path), index.get(path)]) if (item) ids.add(item.blob)
    const data = new Map<string, Buffer>()
    for await (const [id, bytes] of readBlobs(git, root, env, [...ids], fileBytes)) {
      remaining -= bytes.length
      if (remaining < 0 || objectName(bytes, id) !== id)
        throw new Error(changed)
      data.set(id, bytes)
    }
    const files: z.infer<typeof member>["files"] = []
    for (const path of keep) {
      const work = await working(root, path, index.get(path))
      remaining -= work?.bytes.length ?? 0
      if (remaining < 0 || (!work && !tree.has(path) && !index.has(path) && !delta?.committed.has(path))) throw new Error(changed)
      const from = (entry?: Entry) => entry && { bytes: data.get(entry.blob)!, mode: entry.mode }
      const a = from(tree.get(path)), b = from(index.get(path))
      if (check.holds?.(Buffer.from(path)) || [a, b, work].some(item => item && (!eligible(item.bytes) || check.holds?.(item.bytes)))) continue
      const save = (item: typeof a | null) => {
        if (!item) return null
        const id = sha(item.bytes)
        blobs.set(id, item.bytes)
        return { hash: id, mode: item.mode, blob: objectName(item.bytes, head) }
      }
      files.push({ path, head: save(a), index: save(b), work: save(work) })
    }
    // An omitted edit must never reveal the previous content as today's file.
    if (base && names.length !== files.length) throw new WorkspaceRefusal(changed, "withheld")
    if (state && delta && names.length <= 64) history?.entries.set(root, { state, paths: delta })
    manifest.members.push({ slot, head, ...base && { base }, origin, files, withheld: names.length - files.length })
  }
  snapshotHashes(manifest)
  if ([...blobs.values()].reduce((sum, bytes) => sum + bytes.length, 0) > snapshotBytes) throw new Error(changed)
  history?.finish()
  return { manifest: snapshotManifest.parse(manifest), blobs }
}

/** Repeat the whole set after the last member. A per-repository check misses an earlier member changing. */
export async function captureSnapshot(git: Git, device: string, request: PeerWorkspaceRead, rows: ThreadWorktree[], allowed: SnapshotCheck) {
  const [, branch, , have, phase] = snapshotArgs.parse(request.args)
  const key = binding(device, request)
  const sparse = phase.startsWith("git:") ? phase.split(":") : undefined
  const first = await capture(git, request, rows, branch, key, allowed, sparse ? parseInt(sparse[1]!, 16) : undefined)
  const json = JSON.stringify(first.manifest)
  if (Buffer.byteLength(json) > snapshotBytes) throw new Error(changed)
  const digest = sha(json)
  if (!await allowed()) throw new WorkspaceRefusal(changed, "missing-permission")
  if (phase === "inventory" || sparse?.length === 2) return { manifest: first.manifest, digest, blobs: [] }
  if (phase === "full") {
    const again = await capture(git, request, rows, branch, key, allowed)
    if (digest !== sha(JSON.stringify(again.manifest))) throw new WorkspaceRefusal(changed, "changed")
  } else if ((sparse?.[2] ?? phase) !== digest) throw new WorkspaceRefusal(changed, "changed")
  const held = new Set(have)
  return { manifest: first.manifest, digest, blobs: [...first.blobs].flatMap(([hash, bytes]) =>
    held.has(hash) ? [] : [{ hash, content: bytes.toString("base64") }]) }
}

/** Read only committed objects of the separately linked local project. A matching URL alone never chooses it.
 * A missing commit can still share blobs with other branches. Never resolve or update a local branch. */
export interface LocalProject {
  git: Git
  root: string
  repositories: ProjectPreview["repositories"]
  signal: AbortSignal
}

function checkOrigins(repos: ProjectPreview["repositories"], manifest: SnapshotManifest) {
  if (repos.length !== manifest.members.length || repos.some(repo => !manifest.members.some(member =>
    member.slot === repo.path && sha(repo.remote.toLowerCase()) === member.origin))) throw new Error(changed)
}

// A Git reference is a local dependency. Check the raw commit, its root tree and
// the repository's completeness policy without fetching or naming a local ref.
export async function missingBases(project: LocalProject, manifest: SnapshotManifest) {
  const { git, root, signal, repositories } = project
  checkOrigins(repositories, manifest)
  let missing = 0
  for (const [i, { base, slot }] of manifest.members.entries()) {
    if (!base) continue
    const cwd = join(root, slot)
    const run = (args: string[], input?: string) => git.run({ cwd, args, env, input, signal, read: true, idle: true,
      background: true, maxBytes: fileBytes, timeoutMs: 5000, codes: input ? [0] : [0, 1] })
    const partial = await run(["config", "--local", "--name-only", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"])
    if (partial.code === 0) {
      missing |= 1 << i
      continue
    }
    const { stdout, truncated } = await run(["cat-file", "--batch"], base + "\n")
    if (stdout.toString("ascii", 0, 80) === base + " missing\n") {
      missing |= 1 << i
      continue
    }
    const line = stdout.indexOf(10)
    const bytes = stdout.subarray(line + 1, -1)
    const tree = bytes.toString("ascii", 5, 5 + base.length)
    if (truncated || stdout.toString("ascii", 0, line) !== base + " commit " + bytes.length ||
        objectName(bytes, base, "commit") !== base || !bytes.subarray(0, tree.length + 6).equals(Buffer.from("tree " + oid.parse(tree) + "\n")))
      throw new Error(changed)
    const result = await run(["cat-file", "--batch-check=%(objectname) %(objecttype)"], tree + "\n")
    if (result.stdout.toString() !== tree + " tree\n") missing |= 1 << i
  }
  return missing
}

/** Read a literal, unchanged file from the verified local base, never the worktree or index. */
export async function baseFile(project: LocalProject, manifest: SnapshotManifest, slot: string, path: string) {
  const member = manifest.members.find(row => row.slot === slot)
  if (!member?.base || !path || path.length > 1024 || path.includes("\\") || withheld(path)) throw new Error(changed)
  checkProjectSlots([path.split("/").join(sep)])
  const { git, root, signal } = project
  const cwd = join(root, slot)
  if (await realpath(root) !== root) throw new Error(changed)
  checkOrigins(await projectOrigins(git, root, "destination", signal), manifest)
  if (await read(git, cwd, ["check-ignore", "--no-index", "--stdin", "-z"], path + "\0")) throw new Error(changed)
  const entry = (await selected(git, cwd, ["ls-tree", "-z", member.base], [path], false)).get(path)
  if (!entry) throw new Error(changed)
  for await (const [id, bytes] of readBlobs(git, cwd, env, [entry.blob], fileBytes)) {
    signal.throwIfAborted()
    if (objectName(bytes, id) !== id || !eligible(bytes)) throw new Error(changed)
    return { bytes, mode: entry.mode }
  }
  throw new Error(changed)
}

export async function reuseCommitted({ git, root: folder, repositories, signal }: LocalProject, manifest: SnapshotManifest, have: ReadonlySet<string>) {
  const found = new Map<string, Buffer>()
  checkOrigins(repositories, manifest)
  let remaining = snapshotBytes
  for (const repo of manifest.members) {
    signal.throwIfAborted()
    const root = join(folder, repo.slot)
    const wanted = new Map<string, string>()
    for (const file of repo.files) {
      for (const part of [file.head, file.index, file.work]) {
        if (!part || have.has(part.hash) || found.has(part.hash)) continue
        wanted.set(part.blob, part.hash)
      }
    }
    if (!wanted.size) continue
    // Check only the owner's requested object IDs. Batch-check does not materialize missing objects.
    const ids = [...wanted.keys()]
    const available = await read(git, root, ["cat-file", "--batch-check"], ids.join("\n") + "\n")
    const local = available.split("\n").flatMap((line, i) => {
      const [id, kind, length] = line.split(" ")
      return id && id === ids[i] && kind === "blob" && Number(length) <= fileBytes ? [id] : []
    })
    try {
      for await (const [blob, bytes] of readBlobs(git, root, env, local, fileBytes)) {
        signal.throwIfAborted()
        remaining -= bytes.length
        if (remaining < 0) break
        const id = sha(bytes)
        if (wanted.get(blob) === id && objectName(bytes, blob) === blob && eligible(bytes)) found.set(id, bytes)
      }
    } catch {
      // Missing objects or incomplete packs are a cache miss. Only the owner can supply the rest.
      signal.throwIfAborted()
    }
  }
  checkOrigins(await projectOrigins(git, folder, "destination", signal), manifest)
  return found
}
