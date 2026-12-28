import { createHash } from "node:crypto"
import { readFile, rm } from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Git, RunOptions } from "@mako/git"
import { reservedOnWindows, windowsKey } from "../base/portable-names.js"
import { windowsStyle } from "../base/path-style.js"
import { diskFiles } from "../base/physical-files.js"
import { realPath, relativeInFolder } from "../base/real-folders.js"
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
 * the disk one file, and nothing else says whose text that is once it's in no commit. `text` is what the disk held,
 * `spelled` the name it held it under, `exec` whether that could be run. A name says what it was laid as, what the index
 * had of it (`stat`: when Git last found the disk holding that), and whether the disk's file is its own (`holds`), so
 * what's written there later is its too. `added`: the files the index didn't have, in one of `folders`, which the disk
 * holds as one; `indexed`, those of them the index had.
 *
 * It stands while the checkout is still what it describes, edits of that one file aside. Once anything else is seen
 * there (`overtaken`), that part never decides again (`retire`), whatever the checkout goes back to: the next edit is of
 * the file that was put there.
 */
const LaidNamesSchema = z.lazy(() => z.object({
  files: z.array(z.object({
    text: z.string(), spelled: z.string(), exec: z.boolean(),
    names: z.array(z.object({ path: z.string(), laid: z.object({ mode: z.string(), object: z.string() }).optional(), index: z.string().optional(), stat: z.string().optional(), holds: z.literal(true).optional() })),
  })),
  added: z.array(z.object({ paths: z.array(z.string()), folders: z.array(z.string()), indexed: z.array(z.string()), spelled: z.string() })),
}))
type KeptNames = z.infer<typeof LaidNamesSchema>
type KeptFile = KeptNames["files"][number]
type KeptFolder = KeptNames["added"][number]
/** What's known of them before a file is written: how the disk spells each, and when Git last saw it, is read after. */
export type LaidNames = {
  files: Array<Pick<KeptFile, "text"> & { names: Array<Omit<KeptFile["names"][number], "stat">> }>
  added: Array<Omit<KeptFolder, "spelled">>
}
/** The parts of a record that were overtaken, by its text's hash: a later lay's record starts with none. */
const RetiredSchema = z.lazy(() => z.object({ of: z.string(), names: z.array(z.string()) }))

const laidFile = (index: string) => join(dirname(index), "mako-shared-names.json")
const retiredFile = (index: string) => join(dirname(index), "mako-shared-names-retired.json")
/** Keeps the texts a record names from Git's clean-up, this worktree's alone: a commit made since may hold none of them. */
const LAID_REF = "refs/worktree/mako/shared-names"

/** How the disk spells `path`, from the checkout's folder. */
function spelledAt(checkout: string, path: string): string {
  return (relativeInFolder(realPath(checkout), realPath(join(checkout, path))) ?? path).split(sep).join("/")
}

/**
 * When Git last found the disk holding what the index has at each of `paths`, by path: it writes that beside an entry
 * only as it writes the file, or reads the same text there. Its size is left out, which Git clears for its own reasons.
 */
async function seenAt(git: Git, checkout: string, index: string, paths: readonly string[]): Promise<Map<string, string>> {
  const seen = new Map<string, string>()
  for (let from = 0; from < paths.length; from += PATHS_AT_ONCE) {
    const rows = await output(git, { cwd: checkout, env: { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: "1" }, args: ["ls-files", "--debug", "-z", "--", ...paths.slice(from, from + PATHS_AT_ONCE)] })
    // Each path ends with a NUL, and what follows, in lines set in by two spaces, is about it.
    let path = ""
    for (const part of rows.split("\0")) {
      const lines = part.split("\n")
      const about = lines.filter((line) => line.startsWith("  "))
      if (about.length) seen.set(path, about.filter((line) => !line.startsWith("  size:")).join("\n"))
      path = lines.at(-1)!
    }
  }
  return seen
}

/** A lay under way (`beginLay`): kept once its files are written, or put back as it was when Git refused to write them. */
type Lay = { keep(index: string): Promise<void>; undo(): Promise<void> }

/**
 * Begins a lay of `names`: what an earlier one kept goes before a file is written, so a host that stops partway leaves
 * no record of a checkout that's gone.
 */
export async function beginLay(git: Git, checkout: string, index: string, names: LaidNames): Promise<Lay> {
  const file = laidFile(index)
  const was = await readFile(file, "utf8").catch(() => undefined)
  if (was !== undefined) await rm(file, { force: true })
  return {
    async keep(written) {
      if (names.files.length || names.added.length) {
        const seen = await seenAt(git, checkout, written, names.files.flatMap((file) => file.names.flatMap(({ path, index }) => index === undefined ? [] : [path])))
        const files: KeptFile[] = []
        for (const { text, names: each } of names.files) {
          const at = each[0]!.path
          files.push({ text, spelled: spelledAt(checkout, at), exec: await runs(checkout, at), names: each.map((name) => ({ ...name, ...seen.has(name.path) && { stat: seen.get(name.path)! } })) })
        }
        await holdTexts(git, checkout, files)
        await writeFileAtomically(file, JSON.stringify({ files, added: names.added.map((each) => ({ ...each, spelled: spelledAt(checkout, each.folders[0]!) })) } satisfies KeptNames), { mode: 0o600 })
      } else if (was !== undefined) await output(git, { cwd: checkout, args: ["update-ref", "-d", LAID_REF] })
      await rm(retiredFile(index), { force: true })
    },
    async undo() {
      if (was !== undefined) await writeFileAtomically(file, was, { mode: 0o600 })
    },
  }
}

/** Points `LAID_REF` at a tree of every text `files` names. Without it they're only sooner gone (`missing`), so no lay fails for it. */
async function holdTexts(git: Git, checkout: string, files: readonly KeptFile[]): Promise<void> {
  const texts = [...new Set(files.flatMap((file) => file.names.flatMap(({ laid }) => laid ? [laid.object] : [])))]
  if (!texts.length) return
  const tree = (await output(git, { cwd: checkout, args: ["mktree", "--missing"], input: texts.map((object) => `100644 blob ${object}\t${object}\n`).join("") })).trim()
  await output(git, { cwd: checkout, args: ["update-ref", LAID_REF, tree] }).catch(() => "")
}

/** Whether the file at `path` can be run. */
const runs = (checkout: string, path: string) => diskFiles.lstat(join(checkout, path)).then((entry) => (entry.mode & 0o111) !== 0, () => false)

/** Whether Git reads from this disk which files can be run. */
async function readsModes(git: Git, checkout: string): Promise<boolean> {
  return !windowsStyle(checkout) && (await output(git, { cwd: checkout, args: ["config", "--type=bool", "--get", "core.filemode"], codes: [0, 1] })).trim() !== "false"
}

/** What was kept beside `index`, less what was overtaken since; one that's gone or can't be read says nothing. */
type Kept = KeptNames & { of: string; retired: readonly string[] }
async function readLaid(index: string): Promise<Kept> {
  const nothing = { files: [], added: [], of: "", retired: [] }
  const text = await readFile(laidFile(index), "utf8").catch(() => undefined)
  if (text === undefined) return nothing
  try {
    const of = createHash("sha256").update(text).digest("hex")
    const { files, added } = LaidNamesSchema.parse(JSON.parse(text))
    const read = await readFile(retiredFile(index), "utf8").then((held) => RetiredSchema.parse(JSON.parse(held)), () => undefined)
    const retired = read?.of === of ? read.names : []
    const stands = (name: string) => !retired.includes(name)
    return { files: files.filter((file) => stands(fileKey(file))), added: added.filter((each) => stands(folderKey(each))), of, retired }
  } catch {
    return nothing
  }
}
const fileKey = (file: KeptFile) => file.names[0]!.path
const folderKey = (added: KeptFolder) => `${added.folders[0]!}/`

/** Keeps `names`, parts of `kept`, from ever deciding again. One this can't write is found overtaken again next time, if it still shows. */
async function retire(index: string, kept: Kept, names: readonly string[]): Promise<void> {
  if (names.length) await writeFileAtomically(retiredFile(index), JSON.stringify({ of: kept.of, names: [...kept.retired, ...names] }), { mode: 0o600 }).catch(() => undefined)
}

/** The names the disk may give a file and still hold it for the ones it was laid for: as it was laid, or as theirs are. */
function own(shared: KeptFile, spelled: string): boolean {
  const beside = dirname(shared.spelled)
  return spelled === shared.spelled || shared.names.some(({ path, holds }) => holds && (path === spelled || join(beside, basename(path)).split(sep).join("/") === spelled))
}

/** Each shared name of `kept` that still stands, as it reads now (`LaidNamesSchema`), and those that never will again. `index`: the checkout's index, as a tree. */
async function asLaid(git: Git, checkout: string, env: RunOptions["env"], kept: KeptNames["files"], index: { at: string; tree: string }): Promise<{ edits: IndexEdit[]; overtaken: string[] }> {
  if (!kept.length) return { edits: [], overtaken: [] }
  const paths = kept.flatMap((shared) => shared.names.map(({ path }) => path))
  const [staged, seen, modes, gone] = await Promise.all([filesAt(git, checkout, index.tree, paths, env), seenAt(git, checkout, index.at, paths), readsModes(git, checkout), missing(git, checkout, env, kept)])
  const overtaken: string[] = []
  const here: KeptFile[] = []
  for (const shared of kept) {
    // A name whose text the disk holds already is seen again whenever Git looks; another's only once it was put back.
    if (shared.names.some(({ path, index: was, stat }) => staged.get(path)?.object !== was || was !== shared.text && seen.get(path) !== stat)) overtaken.push(fileKey(shared))
    // One that isn't there says nothing for now: it may be on its way to being written again.
    else if (await diskFiles.lstat(`${checkout}/${fileKey(shared)}`).then((entry) => entry.isFile(), () => false)) {
      if (own(shared, spelledAt(checkout, fileKey(shared)))) here.push(shared)
      else overtaken.push(fileKey(shared))
    }
  }
  const held = await heldAt(git, checkout, env, here.map(fileKey), true)
  const edits: IndexEdit[] = []
  for (const [at, shared] of here.entries()) {
    const now = held[at]!
    // Someone put back what the index has: that's what it reads as, and what's typed next is that file's.
    if (now !== shared.text && shared.names.some(({ index: was }) => was === now)) {
      overtaken.push(fileKey(shared))
      continue
    }
    const exec = await runs(checkout, fileKey(shared))
    for (const { path, laid, holds } of shared.names) {
      if (!laid) edits.push(goneFrom(path, index.tree))
      else if (holds) edits.push({ path, mode: modes && exec !== shared.exec ? modeOf(exec) : laid.mode, object: now !== shared.text ? now : laid.object })
      // A text Git has since cleaned away is nowhere: the name reads as the index has it.
      else edits.push(gone.has(laid.object) ? staged.get(path) ?? goneFrom(path, index.tree) : { path, ...laid })
    }
  }
  return { edits, overtaken }
}
const modeOf = (exec: boolean) => exec ? "100755" : "100644"

/** The texts `kept` names that are nowhere now: not in this repository, nor at a remote a partial clone reads the rest from. */
async function missing(git: Git, checkout: string, env: RunOptions["env"], kept: readonly KeptFile[]): Promise<Set<string>> {
  const texts = [...new Set(kept.flatMap((shared) => shared.names.flatMap(({ laid }) => laid ? [laid.object] : [])))]
  if (!texts.length) return new Set()
  const rows = (await output(git, { cwd: checkout, env: { ...env, GIT_NO_LAZY_FETCH: "1" }, args: ["cat-file", "--batch-check"], input: `${texts.join("\n")}\n` })).split("\n")
  const gone = texts.filter((_, at) => rows[at]?.endsWith(" missing"))
  return new Set(gone.length && !(await output(git, { cwd: checkout, args: ["config", "--get", "extensions.partialclone"], codes: [0, 1] })).trim() ? gone : [])
}

/** The files `kept` added that still stand as it names them, and the folders that never will again. */
async function asAdded(git: Git, checkout: string, env: RunOptions["env"], kept: KeptNames["added"], index: string): Promise<{ paths: string[]; overtaken: string[] }> {
  if (!kept.length) return { paths: [], overtaken: [] }
  const indexed = await filesAt(git, checkout, index, kept.flatMap(({ folders }) => folders), env)
  const stands = (each: KeptFolder) => each.folders.every((folder) => indexed.has(folder) === each.indexed.includes(folder)) && spelledAt(checkout, each.folders[0]!) === each.spelled
  return { paths: kept.filter(stands).flatMap(({ paths }) => paths), overtaken: kept.filter((each) => !stands(each)).map(folderKey) }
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
 * disk holds one file for several. What the last lay kept beside the checkout's index says which first (`index`: its path,
 * and what it holds as a tree). Else, while the disk still holds what `like`, then that index, has under one of them,
 * nobody changed any. A tree this repository no longer has says nothing. The index `env` names is left holding the answer.
 */
export async function readShared(git: Git, checkout: string, env: RunOptions["env"], tree: string, { like, index }: { like?: string; index: { at: string; tree: string } }): Promise<string> {
  const kept = await readLaid(index.at)
  const references = [...like !== undefined ? [like] : [], index.tree]
  if (!kept.files.length && !kept.added.length && references.every((each) => each === tree) || !await ignoresCase(git, checkout)) return tree
  const as: string[] = []
  for (const each of references)
    if (each === tree || !(await git.run({ cwd: checkout, env: { ...env, GIT_NO_LAZY_FETCH: "1" }, args: ["cat-file", "-e", `${each}^{tree}`], codes: [0, 1, 128], timeoutMs: TIMEOUT_MS })).code) as.push(each)
  const { edits, overtaken } = await asLaid(git, checkout, env, kept.files, index)
  const added = await asAdded(git, checkout, env, kept.added, index.tree)
  await retire(index.at, kept, [...overtaken, ...added.overtaken])
  const laid = new Set(edits.map(({ path }) => path))
  let open = (await sharedNames(git, checkout, as, env)).filter(({ paths }) => !paths.some((path) => laid.has(path)))
  for (const each of as) {
    if (!open.length) break
    const files = await filesAt(git, checkout, each, open.flatMap((name) => name.paths), env)
    const settled = open.filter(({ paths, held }) => paths.some((path) => files.get(path)?.object === held))
    for (const { paths, held } of settled) {
      const holders = paths.filter((path) => files.get(path)?.object === held)
      // Only what can be run changed here: that's of the one the disk holds.
      const mode = modeOf(await runs(checkout, holders[0]!))
      const changed = !holders.some((path) => files.get(path)!.mode === mode) && await readsModes(git, checkout)
      for (const path of paths) {
        const was = files.get(path) ?? goneFrom(path, tree)
        edits.push(changed && holders.includes(path) ? { ...was, mode } : was)
      }
    }
    open = open.filter((name) => !settled.includes(name))
  }
  edits.unshift(...await respelled(git, checkout, env, tree, as.find((each) => each !== index.tree), index.tree, added.paths))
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

/** The files of `tree` that `index` doesn't have, in folders this disk holds as one (`Src` and `src`), by those. */
async function addedUnderShared(git: Git, checkout: string, env: RunOptions["env"], index: string, tree: string): Promise<LaidNames["added"]> {
  const shared = [...(await namesOf(git, checkout, tree, env)).clashes].flatMap(([key, entries]) => {
    const folders = entries.filter(({ mode }) => mode === "040000").map(({ path }) => path)
    return folders.length > 1 ? [{ within: `${key}/`, folders }] : []
  })
  if (!shared.length) return []
  const [added, had] = await Promise.all([addedTo(git, checkout, env, index, tree), filesAt(git, checkout, index, shared.flatMap(({ folders }) => folders), env)])
  return shared.flatMap(({ within, folders }) => {
    const paths = added.flatMap(({ path }) => windowsKey(path).startsWith(within) ? [path] : [])
    return paths.length ? [{ paths, folders, indexed: folders.filter((folder) => had.has(folder)) }] : []
  })
}

/**
 * Untracked files Git staged under the other of two folders this disk holds as one, named as `like` names them, else as
 * the last lay did (`added`). What the checkout's index has stays as it names it.
 */
async function respelled(git: Git, checkout: string, env: RunOptions["env"], tree: string, like: string | undefined, index: string, added: readonly string[]): Promise<IndexEdit[]> {
  const named = new Map([...added, ...like === undefined || like === index ? [] : (await addedUnderShared(git, checkout, env, index, like)).flatMap(({ paths }) => paths)].map((path) => [windowsKey(path), path]))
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
    // Committing them, the way out of two such texts, would leave Git here three names it tracks.
    const tracked = paths.filter((path) => there.includes(path) || committed.some((tree) => tree.has(path)))
    if (texts.size > 1 && tracked.length > 2) throw new SharedNamesError(tracked)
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
 * `laid`: what to keep beside the checkout's index once it's written (`beginLay`), absent on a disk that holds both.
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
