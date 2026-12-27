import { readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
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
  const held = await heldAt(git, checkout, env, found.map((paths) => paths[0]!), keep)
  return found.map((paths, at) => ({ paths, held: held[at]! }))
}

/** What the disk holds at each of `paths`, as Git would keep it; `keep` has Git keep it. */
async function heldAt(git: Git, checkout: string, env: RunOptions["env"], paths: readonly string[], keep = false): Promise<string[]> {
  if (!paths.length) return []
  return (await output(git, { cwd: checkout, env, args: ["hash-object", ...keep ? ["-w"] : [], "--stdin-paths"], input: paths.map((path) => `${path}\n`).join("") })).split("\n")
}

/**
 * What a lay left of the names it found shared, kept beside the checkout's index: Git's index has an entry for each and
 * the disk one file, and nothing else says whose text that is once it's in no commit. `text` is what the disk held. A
 * name says what it was laid as, what the index had of it, and whether the disk's file is its own (`holds`), so what's
 * written there later is its too. It says nothing once the index has changed any of them. `added`: the files the index
 * didn't have, in one of two folders the disk holds as one.
 */
const LaidNamesSchema = z.lazy(() => z.object({
  files: z.array(z.object({
    text: z.string(),
    names: z.array(z.object({ path: z.string(), laid: z.object({ mode: z.string(), object: z.string() }).optional(), index: z.string().optional(), holds: z.literal(true).optional() })),
  })),
  added: z.array(z.string()),
}))
export type LaidNames = z.infer<typeof LaidNamesSchema>
const laidFile = (index: string) => join(dirname(index), "mako-shared-names.json")

/** Keeps `names` beside `index`, in place of what an earlier lay kept. */
export async function keepLaid(index: string, names: LaidNames): Promise<void> {
  if (names.files.length || names.added.length) await writeFile(laidFile(index), JSON.stringify(names), { mode: 0o600 })
  else await rm(laidFile(index), { force: true })
}

/** What was kept beside `index`; one that's gone or can't be read says nothing. */
async function readLaid(index: string): Promise<LaidNames> {
  const text = await readFile(laidFile(index), "utf8").catch(() => undefined)
  if (text === undefined) return { files: [], added: [] }
  try {
    return LaidNamesSchema.parse(JSON.parse(text))
  } catch {
    return { files: [], added: [] }
  }
}

/** Each shared name of `names` that still stands, as it reads now (`LaidNamesSchema`). `index`: the checkout's index, as a tree. */
async function asLaid(git: Git, checkout: string, env: RunOptions["env"], names: LaidNames["files"], index: string): Promise<IndexEdit[]> {
  if (!names.length) return []
  const staged = await filesAt(git, checkout, index, names.flatMap((shared) => shared.names.map(({ path }) => path)), env)
  const standing: LaidNames["files"] = []
  for (const shared of names) {
    if (shared.names.some(({ path, index: was }) => staged.get(path)?.object !== was)) continue
    if (await diskFiles.lstat(`${checkout}/${shared.names[0]!.path}`).then((entry) => entry.isFile(), () => false)) standing.push(shared)
  }
  const held = await heldAt(git, checkout, env, standing.map((shared) => shared.names[0]!.path))
  return standing.flatMap((shared, at) => {
    const now = held[at]!
    // Someone put back what the index has: that's what it reads as.
    if (now !== shared.text && shared.names.some(({ index: was }) => was === now)) return []
    return shared.names.map(({ path, laid, holds }) => laid ? { path, mode: laid.mode, object: holds && now !== shared.text ? now : laid.object } : goneFrom(path, index))
  })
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
 * disk holds one file for several, so while that's still what `like`, then the checkout's index, has under one of them,
 * nobody changed any. Between the two goes what the last lay kept beside that index, which is `at` its path and `tree` as
 * Git's. A tree this repository no longer has says nothing. The index `env` names is left holding the answer.
 */
export async function readShared(git: Git, checkout: string, env: RunOptions["env"], tree: string, { like, index }: { like?: string; index: { at: string; tree: string } }): Promise<string> {
  const kept = await readLaid(index.at)
  const references = [...like !== undefined ? [like] : [], index.tree]
  if (!kept.files.length && !kept.added.length && references.every((each) => each === tree) || !await ignoresCase(git, checkout)) return tree
  const as: string[] = []
  for (const each of references)
    if (each === tree || !(await git.run({ cwd: checkout, env: { ...env, GIT_NO_LAZY_FETCH: "1" }, args: ["cat-file", "-e", `${each}^{tree}`], codes: [0, 1, 128], timeoutMs: TIMEOUT_MS })).code) as.push(each)
  let open = await sharedNames(git, checkout, as, env)
  const edits: IndexEdit[] = []
  /** What the last lay kept, of the names `like` didn't settle. */
  const lately = async () => {
    const read = await asLaid(git, checkout, env, kept.files.filter((shared) => !shared.names.some(({ path }) => edits.some((edit) => edit.path === path))), index.tree)
    edits.push(...read)
    open = open.filter(({ paths }) => !paths.some((path) => read.some((edit) => edit.path === path)))
  }
  for (const each of as) {
    if (each === index.tree) await lately()
    if (!open.length) continue
    const files = await filesAt(git, checkout, each, open.flatMap((name) => name.paths), env)
    const settled = open.filter(({ paths, held }) => paths.some((path) => files.get(path)?.object === held))
    for (const path of settled.flatMap(({ paths }) => paths)) edits.push(files.get(path) ?? goneFrom(path, tree))
    open = open.filter((name) => !settled.includes(name))
  }
  edits.unshift(...await respelled(git, checkout, env, tree, as.find((each) => each !== index.tree), index.tree, kept.added))
  return edits.length ? edited(git, checkout, env, edits) : tree
}

/** The files `to` has and `from` doesn't. */
async function addedTo(git: Git, checkout: string, env: RunOptions["env"], from: string, to: string): Promise<IndexEdit[]> {
  const fields = (await output(git, { cwd: checkout, env, args: ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=A", from, to] })).split("\0")
  const added: IndexEdit[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [, mode = "", , object = ""] = fields[at]!.slice(1).split(" ")
    added.push({ path: fields[at + 1]!, mode, object })
  }
  return added
}

/** The files of `tree` that `index` doesn't have, in one of two folders this disk holds as one (`Src` and `src`). */
async function addedUnderShared(git: Git, checkout: string, env: RunOptions["env"], index: string, tree: string): Promise<string[]> {
  const folders = new Set([...(await namesOf(git, checkout, tree, env)).clashes].flatMap(([key, entries]) => entries.filter(({ mode }) => mode === "040000").length > 1 ? [`${key}/`] : []))
  if (!folders.size) return []
  const within = (key: string) => [...folders].some((folder) => key.startsWith(folder))
  return (await addedTo(git, checkout, env, index, tree)).flatMap(({ path }) => within(windowsKey(path)) ? [path] : [])
}

/**
 * Untracked files Git staged under the other of two folders this disk holds as one, named as `like` names them, else as
 * the last lay did (`added`). What the checkout's index has stays as it names it.
 */
async function respelled(git: Git, checkout: string, env: RunOptions["env"], tree: string, like: string | undefined, index: string, added: readonly string[]): Promise<IndexEdit[]> {
  const named = new Map([...added, ...like === undefined || like === index ? [] : await addedUnderShared(git, checkout, env, index, like)].map((path) => [windowsKey(path), path]))
  if (!named.size) return []
  return (await addedTo(git, checkout, env, index, tree)).flatMap((file) => {
    const path = named.get(windowsKey(file.path))
    return path === undefined || path === file.path ? [] : [goneFrom(file.path, tree), { ...file, path }]
  })
}

/** The texts of `committed` stay in Git whatever is on disk: the commit a checkout stands on, and its index. */
type LaidTree = { work: string; committed: readonly string[] }

/** A name several files have on this disk: what each is `now` and `next`, what the disk holds, and whose text it's to hold; `only`, those whose text is nowhere else. */
type SharedLay = { paths: readonly string[]; now: ReadonlyMap<string, IndexEdit>; next: ReadonlyMap<string, IndexEdit>; only: readonly string[]; held?: string; writes?: string }

const listed = (paths: readonly string[]) => paths.length > 2 ? `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)!}` : paths.join(" and ")

/** Several files of a checkout have one name on this disk, and more of their texts are in no commit than it can hold. */
export class SharedTextsError extends Error {
  readonly paths: readonly string[]
  constructor(paths: readonly string[]) {
    super(`${localWords("This Mac")} keeps ${listed(paths)} as one file, and more than one of them has changes in no commit. Only one would be kept.`)
    this.name = "SharedTextsError"
    this.paths = paths
  }
}

/** More than two files of a checkout have one name on this disk, which Git here lives with only for two. */
export class SharedNamesError extends Error {
  readonly paths: readonly string[]
  constructor(paths: readonly string[]) {
    super(`${localWords("This Mac")} keeps ${listed(paths)} as one file, and Git here can't read more than two names for one. Rename all but one, then try again.`)
    this.name = "SharedNamesError"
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
    if (texts.size > 1 && there.length > 2) throw new SharedNamesError(there)
    if (texts.size > 1 || whole.has(key) && changed.length && texts.size && there.length > 1) throw new SharedTextsError(there)
    if (whole.has(key)) continue
    const kept = only[0]
    const stands = kept !== undefined ? next!.get(kept)!.object === onDisk : !changed.length
    const writes = stands && there.length === paths.length ? undefined : kept ?? there.filter((path) => changed.includes(path)).at(-1) ?? there.at(-1)
    lays.push({ paths, now: now!, next: next!, only, ...onDisk !== undefined && { held: onDisk }, ...writes !== undefined && { writes } })
  }
  return lays
}

/**
 * Refuses, with nothing written, a lay that would leave the only copy of a text nowhere (`sharedLays`), and one whose
 * commit or index has three names for one file: Git's `add --all` refuses such a checkout, so Mako couldn't read it again.
 */
export async function checkShared(git: Git, checkout: string, env: RunOptions["env"], from: string, to: LaidTree): Promise<void> {
  if (!await ignoresCase(git, checkout)) return
  for (const tree of to.committed)
    for (const entries of (await namesOf(git, checkout, tree, env)).clashes.values()) {
      const files = entries.filter(({ mode }) => mode !== "040000")
      if (files.length > 2) throw new SharedNamesError(files.map(({ path }) => path))
    }
  await sharedLays(git, checkout, env, from, to)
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
 * `laid`: what to keep beside the checkout's index once it's written (`keepLaid`), absent on a disk that holds both.
 */
export async function layShared(git: Git, checkout: string, env: RunOptions["env"], scratchIndex: string, from: string, to: LaidTree & { index: string }): Promise<{ from: string; to: string; laid?: LaidNames }> {
  if (!await ignoresCase(git, checkout)) return { from, to: to.work }
  const before: IndexEdit[] = [], after: IndexEdit[] = []
  const laid: LaidNames = { files: [], added: await addedUnderShared(git, checkout, env, to.index, to.work) }
  const lays = await sharedLays(git, checkout, env, from, to, true)
  const staged = await filesAt(git, checkout, to.index, lays.flatMap(({ paths }) => paths), env)
  for (const { paths, now, next, only, held, writes } of lays) {
    const text = writes === undefined ? held : next.get(writes)!.object
    const own = only.length ? only : [writes ?? paths.find((path) => next.get(path)?.object === held)]
    if (text !== undefined) laid.files.push({ text, names: paths.map((path) => {
      const will = next.get(path), index = staged.get(path)
      return { path, ...will && { laid: { mode: will.mode, object: will.object } }, ...index && { index: index.object }, ...own.includes(path) && { holds: true as const } }
    }) })
    const passes = writes !== undefined && paths.some((path) => !next.has(path))
    for (const path of paths) {
      const will = next.get(path)
      const stands = held === undefined || passes && will ? goneFrom(path, from) : { ...(now.get(path) ?? will)!, object: held }
      before.push(stands)
      if (will && path !== writes) after.push(stands)
    }
  }
  if (!before.length) return { from, to: to.work, laid }
  const at = { ...env, GIT_INDEX_FILE: scratchIndex }
  await output(git, { cwd: checkout, env: at, args: ["read-tree", to.work] })
  return { from: await edited(git, checkout, env, before), to: after.length ? await edited(git, checkout, at, after) : to.work, laid }
}

/** Pathspecs that leave out of a comparison with `tree` each shared name whose file on disk is one of `tree`'s. */
export async function withoutShared(git: Git, checkout: string, tree: string): Promise<string[]> {
  if (!await ignoresCase(git, checkout)) return []
  const shared = await sharedNames(git, checkout, [tree], undefined)
  if (!shared.length) return []
  const files = await filesAt(git, checkout, tree, shared.flatMap(({ paths }) => paths), undefined)
  return shared.filter(({ paths, held }) => paths.some((path) => files.get(path)?.object === held)).flatMap(({ paths }) => paths.map((path) => `:(exclude,literal)${path}`))
}
