import type { Git, RunOptions } from "@mako/git"
import { reservedOnWindows, windowsKey } from "../base/portable-names.js"
import { windowsStyle } from "../base/path-style.js"
import { diskFiles } from "../base/physical-files.js"
import { localWords } from "@mako/protocol/computer-words"

/*
 * Names a tree has and a disk doesn't: Windows, and a Mac's usual disk, take `A.txt` and `a.txt` for one file, and
 * Windows holds no `aux.ts`. A repository can have both names all the same. Git then keeps both in its index and one
 * file on disk, the last it wrote, and calls the other changed. A checkout lives with that, so a Thread that left it can
 * come back to it: what's here reads a shared name as Git has it while the disk holds one of its files, and writes the
 * one the cloud changed. Only a clash the checkout never had is refused, on Windows (`newNames`).
 */

const TIMEOUT_MS = 5 * 60_000

export type TreeEntry = { path: string; name: string; mode: string; object: string }

async function output(git: Git, options: RunOptions): Promise<string> {
  const result = await git.run({ timeoutMs: TIMEOUT_MS, ...options, args: ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", ...options.args] })
  if (result.truncated) throw new Error(`Git wrote too much for ${options.args[0] ?? "it"}`)
  return result.stdout.toString("utf8")
}

/** A row of `ls-tree -z`. */
function entryOf(row: string): TreeEntry {
  const tab = row.indexOf("\t")
  const [mode = "", , object = ""] = row.slice(0, tab).split(" ")
  const path = row.slice(tab + 1)
  return { path, name: path.slice(path.lastIndexOf("/") + 1), mode, object }
}

/** Every file and folder of `tree`, each folder before what it holds, however many there are. */
export async function eachEntry(git: Git, cwd: string, tree: string, env: RunOptions["env"], each: (entry: TreeEntry) => void): Promise<void> {
  let left: Buffer = Buffer.alloc(0)
  await git.run({
    cwd, env, timeoutMs: TIMEOUT_MS, args: ["ls-tree", "-rtz", tree],
    onOutput(chunk) {
      const held = left.length ? Buffer.concat([left, chunk]) : chunk
      const end = held.lastIndexOf(0) + 1
      left = held.subarray(end)
      for (const row of held.toString("utf8", 0, end).split("\0")) {
        if (row) each(entryOf(row))
      }
    },
  })
}

/** What of a tree Windows, and for `clashes` a Mac's usual disk, can't hold as it's named. */
type TreeNames = {
  /** Entries whose names are one name there, folders among them, by that name. */
  clashes: ReadonlyMap<string, readonly TreeEntry[]>
  /** Entries Windows holds under no such name. */
  reserved: readonly TreeEntry[]
}

/** By tree, whose object never changes: a capture asks again of the same few (`KNOWN` at most), of the same Git. */
const readings = new WeakMap<Git, Map<string, Promise<TreeNames>>>()
const KNOWN = 64

function namesOf(git: Git, cwd: string, tree: string, env?: RunOptions["env"]): Promise<TreeNames> {
  const known = readings.get(git) ?? new Map<string, Promise<TreeNames>>()
  readings.set(git, known)
  const held = known.get(tree)
  if (held) return held
  const reading = (async () => {
    const first = new Map<string, TreeEntry>()
    const clashes = new Map<string, TreeEntry[]>()
    const reserved: TreeEntry[] = []
    await eachEntry(git, cwd, tree, env, (entry) => {
      if (reservedOnWindows(entry.name)) reserved.push(entry)
      const key = windowsKey(entry.path)
      const other = first.get(key)
      if (!other) first.set(key, entry)
      else clashes.set(key, [...clashes.get(key) ?? [other], entry])
    })
    return { clashes, reserved }
  })()
  known.set(tree, reading)
  if (known.size > KNOWN) known.delete(known.keys().next().value!)
  reading.catch(() => known.delete(tree))
  return reading
}

/** Why a checkout on Windows can't take a tree, and the paths there it's about: renaming one is enough. */
export type NamesRefusal = { reason: string; names: string[] }

/**
 * What of `tree` a checkout on Windows can't take: a name Windows can't hold, or two it takes for one. Asked before
 * anything of it is written: Git would keep one of the two, and fail part-way at a name Windows reserves. One in `own`,
 * the trees this checkout has already, stops nothing: it's here as Git left it. A submodule's folder is only a name.
 */
export async function newNames(git: Git, cwd: string, tree: string, own: readonly string[], env?: RunOptions["env"]): Promise<NamesRefusal | undefined> {
  const { clashes, reserved } = await namesOf(git, cwd, tree, env)
  if (!clashes.size && !reserved.length) return undefined
  const here = await Promise.all([...new Set(own)].map((each) => namesOf(git, cwd, each, env)))
  for (const { name, path } of reserved)
    if (!here.some((each) => each.reserved.some((entry) => entry.path === path)))
      return { reason: `Windows can't hold a file named ${JSON.stringify(name)} (${path}). Rename it, then try again.`, names: [path] }
  for (const [key, entries] of clashes) {
    const lived = here.map((each) => new Set(each.clashes.get(key)?.map((entry) => entry.path)))
    if (lived.some((paths) => entries.every((entry) => paths.has(entry.path)))) continue
    const [one, other] = entries
    return { reason: `Windows can't hold both ${one!.path} and ${other!.path}, whose names differ only by case. Rename one, then try again.`, names: entries.map((entry) => entry.path) }
  }
  return undefined
}

/** Whether `checkout`'s disk takes names that differ only by case for one, as Git found when it made the repository. */
async function ignoresCase(git: Git, checkout: string): Promise<boolean> {
  return windowsStyle(checkout) || (await output(git, { cwd: checkout, args: ["config", "--type=bool", "--get", "core.ignorecase"], codes: [0, 1] })).trim() === "true"
}

/** Files that share a name on this disk, and what the disk holds under it, as Git would keep it. */
type SharedName = { paths: readonly string[]; held: string }

/** The names shared by files of any of `trees` that the disk holds a file under; `keep` has Git keep what it holds. */
async function sharedNames(git: Git, checkout: string, trees: readonly string[], env: RunOptions["env"], keep = false): Promise<SharedName[]> {
  const byName = new Map<string, Set<string>>()
  for (const tree of trees)
    for (const [key, entries] of (await namesOf(git, checkout, tree, env)).clashes) {
      const files = entries.filter(({ mode }) => mode.startsWith("100"))
      if (files.length > 1) byName.set(key, new Set([...byName.get(key) ?? [], ...files.map((file) => file.path)]))
    }
  const found: string[][] = []
  for (const paths of [...byName.values()].map((each) => [...each])) {
    if (paths.some((path) => path.includes("\n"))) continue
    if (await diskFiles.lstat(`${checkout}/${paths[0]!}`).then((entry) => entry.isFile(), () => false)) found.push(paths)
  }
  if (!found.length) return []
  const held = (await output(git, { cwd: checkout, env, args: ["hash-object", ...keep ? ["-w"] : [], "--stdin-paths"], input: found.map((paths) => `${paths[0]!}\n`).join("") })).split("\n")
  return found.map((paths, at) => ({ paths, held: held[at]! }))
}

const PATHS_AT_ONCE = 64

/** What `tree` has at each of `paths` it has. */
export async function filesAt(git: Git, checkout: string, tree: string, paths: readonly string[], env: RunOptions["env"]): Promise<Map<string, IndexEdit>> {
  const at = new Map<string, IndexEdit>()
  // Some at a time: Windows takes 32,767 letters in a command.
  for (let from = 0; from < paths.length; from += PATHS_AT_ONCE) {
    const rows = await output(git, { cwd: checkout, env: { ...env, GIT_LITERAL_PATHSPECS: "1" }, args: ["ls-tree", "-z", tree, "--", ...paths.slice(from, from + PATHS_AT_ONCE)] })
    for (const row of rows.split("\0").filter(Boolean)) {
      const { path, mode, object } = entryOf(row)
      at.set(path, { path, mode, object })
    }
  }
  return at
}

type IndexEdit = { path: string; mode: string; object: string }
/** An edit that takes `path` out; `like` says how long this repository's IDs are. */
const goneFrom = (path: string, like: string): IndexEdit => ({ path, mode: "0", object: "0".repeat(like.length) })

/** The index `env` names with `edits` made, as a tree. */
async function edited(git: Git, checkout: string, env: RunOptions["env"], edits: readonly IndexEdit[]): Promise<string> {
  await output(git, { cwd: checkout, env, args: ["-c", "core.ignorecase=false", "-c", "core.protectNTFS=false", "update-index", "-z", "--add", "--index-info"], input: edits.map(({ path, mode, object }) => `${mode} ${object}\t${path}\0`).join("") })
  return (await output(git, { cwd: checkout, env, args: ["write-tree"] })).trim()
}

/**
 * `tree`, what `checkout`'s files were staged as in the index `env` names, with each shared name read as Git has it: the
 * disk holds one file for several, so while that's still what the first of `references` to have it has under one of them, nobody
 * changed any. One this repository no longer has says nothing. The index is left holding the answer.
 */
export async function readShared(git: Git, checkout: string, env: RunOptions["env"], tree: string, references: readonly string[]): Promise<string> {
  if (references.every((each) => each === tree) || !await ignoresCase(git, checkout)) return tree
  const as: string[] = []
  for (const each of references)
    if (each === tree || !(await git.run({ cwd: checkout, env: { ...env, GIT_NO_LAZY_FETCH: "1" }, args: ["cat-file", "-e", `${each}^{tree}`], codes: [0, 1, 128], timeoutMs: TIMEOUT_MS })).code) as.push(each)
  let open = await sharedNames(git, checkout, as, env)
  const edits: IndexEdit[] = []
  for (const each of open.length ? as : []) {
    const files = await filesAt(git, checkout, each, open.flatMap((name) => name.paths), env)
    const settled = open.filter(({ paths, held }) => paths.some((path) => files.get(path)?.object === held))
    for (const path of settled.flatMap(({ paths }) => paths)) edits.push(files.get(path) ?? goneFrom(path, tree))
    open = open.filter((name) => !settled.includes(name))
    if (!open.length) break
  }
  edits.push(...await respelled(git, checkout, env, tree, as))
  return edits.length ? edited(git, checkout, env, edits) : tree
}

/**
 * Untracked files Git staged under the other of two folders this disk holds as one (`Src` and `src`), named as the first
 * of `as` names them; the last of `as` is the checkout's index, whose names stay as they are.
 */
async function respelled(git: Git, checkout: string, env: RunOptions["env"], tree: string, as: readonly string[]): Promise<IndexEdit[]> {
  const [laid, index] = [as[0], as.at(-1)]
  if (laid === undefined || index === undefined || laid === index) return []
  if (![...(await namesOf(git, checkout, laid, env)).clashes.values()].some((entries) => entries.filter(({ mode }) => mode === "040000").length > 1)) return []
  const fields = (await output(git, { cwd: checkout, env, args: ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=AD", tree, laid] })).split("\0")
  const here: IndexEdit[] = [], there = new Map<string, string>()
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [mode = "", , object = "", , status] = fields[at]!.slice(1).split(" ")
    const path = fields[at + 1]!
    if (status === "D") here.push({ path, mode, object })
    else there.set(windowsKey(path), path)
  }
  const other = here.filter(({ path }) => there.has(windowsKey(path)))
  if (!other.length) return []
  const tracked = await filesAt(git, checkout, index, other.map(({ path }) => path), env)
  return other.filter(({ path }) => !tracked.has(path)).flatMap((file) => [goneFrom(file.path, tree), { ...file, path: there.get(windowsKey(file.path))! }])
}

/** The texts of `committed` stay in Git whatever is on disk: the commit a checkout stands on, and its index. */
type LaidTree = { work: string; committed: readonly string[] }

/** A name several files have on this disk: what each is `now` and `next`, what the disk holds, and whose text it's to hold. */
type SharedLay = { paths: readonly string[]; now: ReadonlyMap<string, IndexEdit>; next: ReadonlyMap<string, IndexEdit>; held?: string; writes?: string }

/** Several files of a checkout have one name on this disk, and more of their texts are in no commit than it can hold. */
export class SharedTextsError extends Error {
  readonly paths: readonly string[]
  constructor(paths: readonly string[]) {
    super(`${localWords("This Mac")} keeps ${paths.join(" and ")} as one file, and more than one of them has changes in no commit. Only one would be kept.`)
    this.name = "SharedTextsError"
    this.paths = paths
  }
}

/**
 * What the disk is to hold of each name several files of `to` share, given `from`, what its files read as. Git's own
 * checkout writes them one over another and keeps the last. Here the one whose text is in no commit or index is kept,
 * and with two such texts nothing is written at all: `SharedTextsError`, before a file changes.
 */
async function sharedLays(git: Git, checkout: string, env: RunOptions["env"], from: string, to: LaidTree, keep = false): Promise<SharedLay[]> {
  const byName = new Map<string, Set<string>>()
  const whole = new Set<string>()
  for (const tree of [from, to.work])
    for (const [key, entries] of (await namesOf(git, checkout, tree, env)).clashes) {
      const files = entries.filter(({ mode }) => mode !== "040000" && mode !== "160000")
      if (!files.length) continue
      byName.set(key, new Set([...byName.get(key) ?? [], ...entries.map(({ path }) => path)]))
      // One this can't steer: a link, a folder under a file's name, or a name Git's list of paths can't carry.
      if (entries.some(({ mode, path }) => !mode.startsWith("100") || path.includes("\n"))) whole.add(key)
    }
  if (!byName.size) return []
  const every = [...byName.values()].flatMap((paths) => [...paths])
  const [now, next, ...committed] = await Promise.all([from, to.work, ...to.committed].map((tree) => filesAt(git, checkout, tree, every, env)))
  const held = new Map((await sharedNames(git, checkout, [from, to.work], env, keep)).flatMap(({ paths, held }) => paths.map((path) => [path, held])))
  const lays: SharedLay[] = []
  for (const [key, names] of byName) {
    const paths = [...names].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
    const there = paths.filter((path) => next!.has(path))
    const changed = paths.filter((path) => now!.get(path)?.object !== next!.get(path)?.object || now!.get(path)?.mode !== next!.get(path)?.mode)
    const only = there.filter((path) => !committed.some((tree) => tree.get(path)?.object === next!.get(path)!.object))
    const texts = new Set(only.map((path) => next!.get(path)!.object))
    const onDisk = held.get(paths[0]!)
    // Untouched, a name this can't steer is as it was found; any other must have its one uncommitted text on disk.
    if (texts.size > 1 || whole.has(key) && changed.length && texts.size && there.length > 1) throw new SharedTextsError(there)
    if (whole.has(key)) continue
    const kept = only[0]
    const stands = kept !== undefined ? next!.get(kept)!.object === onDisk : !changed.length
    const writes = stands && there.length === paths.length ? undefined : kept ?? there.filter((path) => changed.includes(path)).at(-1) ?? there.at(-1)
    lays.push({ paths, now: now!, next: next!, ...onDisk !== undefined && { held: onDisk }, ...writes !== undefined && { writes } })
  }
  return lays
}

/** Refuses, with nothing written, a lay that would leave the only copy of a text nowhere (`sharedLays`). */
export async function checkShared(git: Git, checkout: string, env: RunOptions["env"], from: string, to: LaidTree): Promise<void> {
  if (await ignoresCase(git, checkout)) await sharedLays(git, checkout, env, from, to)
}

/** Whether the disk holds, of each name several files of `tree` share, the text that's in no commit or index, if one is. */
export async function holdsShared(git: Git, checkout: string, env: RunOptions["env"], tree: LaidTree): Promise<boolean> {
  return !await ignoresCase(git, checkout) || (await sharedLays(git, checkout, env, tree.work, tree)).every(({ writes }) => writes === undefined)
}

/**
 * The trees a checkout goes between so Git writes the right one of a shared name, given `from`, what its files read as in
 * the index `env` names, and `to`, what they become. Git compares each name with the one file on disk, so to it the
 * others hold local changes, and it refuses to write over them: here each is what the disk holds, and only the name
 * whose text it's to hold is written. When one goes and another stays, the disk's file passes from the one to the other.
 */
export async function layShared(git: Git, checkout: string, env: RunOptions["env"], scratchIndex: string, from: string, to: LaidTree): Promise<{ from: string; to: string }> {
  if (!await ignoresCase(git, checkout)) return { from, to: to.work }
  const before: IndexEdit[] = [], after: IndexEdit[] = []
  for (const { paths, now, next, held, writes } of await sharedLays(git, checkout, env, from, to, true)) {
    const passes = writes !== undefined && paths.some((path) => !next.has(path))
    for (const path of paths) {
      const will = next.get(path)
      const stands = held === undefined || passes && will ? goneFrom(path, from) : { ...(now.get(path) ?? will)!, object: held }
      before.push(stands)
      if (will && path !== writes) after.push(stands)
    }
  }
  if (!before.length) return { from, to: to.work }
  const at = { ...env, GIT_INDEX_FILE: scratchIndex }
  await output(git, { cwd: checkout, env: at, args: ["read-tree", to.work] })
  return { from: await edited(git, checkout, env, before), to: after.length ? await edited(git, checkout, at, after) : to.work }
}

/** Pathspecs that leave out of a comparison with `tree` each shared name whose file on disk is one of `tree`'s. */
export async function withoutShared(git: Git, checkout: string, tree: string): Promise<string[]> {
  if (!await ignoresCase(git, checkout)) return []
  const shared = await sharedNames(git, checkout, [tree], undefined)
  if (!shared.length) return []
  const files = await filesAt(git, checkout, tree, shared.flatMap(({ paths }) => paths), undefined)
  return shared.filter(({ paths, held }) => paths.some((path) => files.get(path)?.object === held)).flatMap(({ paths }) => paths.map((path) => `:(exclude,literal)${path}`))
}
