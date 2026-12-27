import { createHash, randomBytes } from "node:crypto"
import { present } from "../base/present.js"
import { dirname, join, relative, sep } from "node:path"
import { z } from "zod"
import type { Git, RunOptions } from "@mako/git"
import { checkName } from "../base/portable-names.js"
import { pathInside } from "../contracts/worktree-paths.js"
import { errorMessage } from "../base/error-message.js"
import { ThreadFileHistorySchema, type ThreadFileHistory } from "@mako/protocol"
import { GLOBAL_INSTRUCTION_BYTES, GLOBAL_INSTRUCTION_FILE_BYTES, GLOBAL_INSTRUCTION_FILES, globalInstructionPath, type GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import {
  MOVE_CHECKPOINT_MAX_BYTES, MOVE_OUTSIDE_BYTES, MOVE_OUTSIDE_FILE_BYTES, MoveCarrySchema, MoveTreeSchema,
  type MoveCarry, type MoveCarryRef, type MoveCarryRepository, type MoveLeft, type MoveOutsideFile, type MoveTree,
} from "@mako/protocol/moves"
import { disk, diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { createReadStream } = disk
const { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } = diskFiles

/**
 * A move's carry (`MoveCarrySchema`): what a Thread takes besides its checkout, in one Git bundle named by its SHA-256.
 * Its one commit, `refs/mako/carry`, holds the manifest (`carry.json`), the Thread's file history (`history.json`) and
 * each file outside the Thread's folder at `outside/<absolute path>`. Capture writes nothing outside the folder the
 * caller gives it, and the commit carries a fixed author and date, so the same carry makes the same bundle, byte for
 * byte. Opened where it lands, the manifest is read first; nothing is written anywhere until the caller places it.
 *
 * Which outside paths a Thread may carry is one rule on both sides (`carriable`): under the person's home folder (the
 * first two parts of the Thread's folder, which a machine makes at the same path) or under `/tmp`, never inside the
 * Thread's folder, never in Mako's own data, never a Git folder. A Mac's `/private/tmp` is `/tmp` on the wire.
 */

const REF = "refs/mako/carry"
const MANIFEST = "carry.json"
const HISTORY = "history.json"
const TREE = "tree.json"
const OUTSIDE = "outside"
/**
 * The Thread's notes files and its Apex's profile (`CarriedNotes`), each a file under this folder of the carry's tree.
 * The manifest doesn't name them: a host from before reads none of them and takes the rest as it did, so neither side
 * needs the other's version.
 */
const NOTES = "notes/"
/** What `NOTES` may hold, and the most each may weigh. */
const NOTES_FILES = new Set(["PLAN.md", "RULES.md", "FIN-RULES.md", "NOTES.md", "apex.json", "api-run.json"])
const NOTES_BYTES = 64 * 1024

/**
 * A Thread's notes as a move carries them, there and back: its PLAN.md, RULES.md, FIN-RULES.md and NOTES.md by name, the
 * profile of the deliberate Apex it is, which only the way out takes (the device keeps its own), and the public API
 * run binding its tree has (`ApiRunBound`), which the host it lands on keeps on it, so its key's limits go with it.
 */
export type CarriedNotes = { files: Record<string, string>; apex?: unknown; apiRun?: unknown }

/**
 * A project folder's own instruction files (`ProjectFiles`), under this folder of the carry's tree by their path in the
 * folder: the files a folder of several repositories keeps beside them, which no repository's checkpoint holds. The
 * manifest doesn't name them either, so a host from before neither sends nor reads them.
 */
const PROJECT = "project/"
/** The names a project folder's instruction files go by, and the rule folders whose files go too. */
const PROJECT_FILES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.local.md", "GEMINI.md"]
const PROJECT_RULES = [".cursor/rules", ".claude/rules", ".agents/rules"]
/** The most one may weigh, and all of them together; past either, a file stays behind. */
const PROJECT_FILE_BYTES = 64 * 1024
const PROJECT_BYTES = 256 * 1024
/** A path a project's instruction files may take: one of the names, or a Markdown file at most two folders into a rule folder. */
function projectPath(path: string): boolean {
  if (PROJECT_FILES.includes(path)) return true
  const rules = PROJECT_RULES.find((folder) => path.startsWith(`${folder}/`))
  if (!rules) return false
  const rest = path.slice(rules.length + 1).split("/")
  return rest.length <= 3 && rest.every((part) => part && part !== "." && part !== "..") && /\.(md|mdc)$/.test(path)
}

/** A project folder's instruction files, as text by their path in the folder (`PROJECT`). */
export type ProjectFiles = Record<string, string>

/**
 * The instruction files a project folder of several repositories keeps outside them (CLAUDE.md, AGENTS.md, GEMINI.md,
 * their local files, and the rule folders' files), for a move to carry: none for a folder that is a repository itself,
 * whose checkpoint has them, and never a file inside one of `repositories`, a link, or one past the limits.
 */
export async function readProjectFiles(folder: string, repositories: readonly string[]): Promise<ProjectFiles | undefined> {
  if (repositories.some((path) => path === folder)) return undefined
  const files: ProjectFiles = {}
  let total = 0
  const take = async (path: string) => {
    const at = join(folder, path)
    if (repositories.some((repository) => pathInside(repository, at))) return
    const info = await lstat(at).catch(() => undefined)
    if (!info?.isFile() || info.size > PROJECT_FILE_BYTES || total + info.size > PROJECT_BYTES) return
    const text = await readFile(at, "utf8").catch(() => undefined)
    if (text === undefined) return
    files[path] = text
    total += info.size
  }
  for (const name of PROJECT_FILES) await take(name)
  for (const rules of PROJECT_RULES) {
    const entries = await readdir(join(folder, rules), { recursive: true }).catch(() => [])
    for (const entry of entries.map((each) => `${rules}/${each.split(sep).join("/")}`).sort()) if (projectPath(entry)) await take(entry)
  }
  return Object.keys(files).length ? files : undefined
}

/** A device may already have instructions of its own, including ignored files and linked directories.
 * Inspect every rule before the first checkout write and repeat the check when publishing. */
export async function checkProjectFiles(folder: string, files: ProjectFiles, repositories: readonly string[]) {
  for (const [path, text] of Object.entries(files)) {
    const at = join(folder, path)
    if (!projectPath(path) || relative(folder, at).split(sep).join("/") !== path || repositories.some(repo => pathInside(repo, at)))
      throw new Error("A project instruction falls outside the prepared project.")
    let current = folder
    for (const part of path.split("/")) {
      checkName(part)
      current = join(current, part)
      const entry = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
      })
      if (!entry) continue
      if (current === at ? !entry.isFile() || entry.size !== Buffer.byteLength(text) || await readFile(at, "utf8") !== text : !entry.isDirectory())
        throw new Error("The receiving device has different project instructions. Save them elsewhere before moving.")
    }
  }
}

/**
 * Puts a carry's project files in the project folder they came from, each where it differs: a machine's folder of
 * several repositories then reads the instructions the person keeps beside them. A path the carry may not hold is
 * never written; one that can't be written is said, never failing the move.
 */
export async function placeProjectFiles(folder: string, files: ProjectFiles, repositories?: readonly string[]): Promise<{ placed: string[]; failed: string[] }> {
  const placed: string[] = []
  const failed: string[] = []
  for (const [path, text] of Object.entries(files)) {
    const at = join(folder, path)
    if (!projectPath(path) || relative(folder, at).split(sep).join("/") !== path) continue
    try {
      if (repositories) await checkProjectFiles(folder, { [path]: text }, repositories)
      if ((await readFile(at, "utf8").catch(() => undefined)) !== text) await writeBeneath(folder, path, "file", Buffer.from(text), !!repositories)
      placed.push(path)
    } catch {
      failed.push(path)
    }
  }
  return { placed, failed }
}

/**
 * The person's own instruction files (`contracts/cloud-global-instructions.ts`), under this folder of the carry's tree
 * by their path under the home folder, when they said they go. Unnamed in the manifest, as the project's are.
 */
const HOME = "home/"

/** The carry's commit is Mako's, at a fixed moment, so the same carry makes the same commit. */
const FIXED = {
  GIT_AUTHOR_NAME: "Mako",
  GIT_AUTHOR_EMAIL: "mako@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "Mako",
  GIT_COMMITTER_EMAIL: "mako@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
}
const TIMEOUT_MS = 5 * 60_000

async function run(git: Git, options: RunOptions): Promise<Buffer> {
  const result = await git.run({ timeoutMs: TIMEOUT_MS, maxBytes: MOVE_OUTSIDE_FILE_BYTES + 1024, ...options, args: ["-c", "core.fsmonitor=false", ...options.args] })
  if (result.truncated) throw new Error(`git ${options.args[0] ?? ""} wrote more than it may`)
  return result.stdout
}
const text = async (git: Git, options: RunOptions) => (await run(git, options)).toString("utf8").trim()

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

/** A path as the wire spells it: the Mac's `/private/tmp` is `/tmp`, as on Linux. */
export function carriedPath(path: string): string {
  return path === "/private/tmp" || path.startsWith("/private/tmp/") ? path.slice("/private".length) : path
}

/** The person's home folder a Thread's folder is in, as a machine makes it: `/Users/<name>` or `/home/<name>`. */
export function homeOf(folder: string): string | undefined {
  const match = /^\/(Users|home)\/[^/]+/.exec(folder)
  return match?.[0]
}

const inside = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`)

/**
 * Whether a path outside the Thread's folder can go with it, or why not: one the machine holds at the same path, under
 * the person's home or `/tmp`, that isn't Mako's own, a Git folder's, or inside the Thread's folder (its checkout).
 */
export function carriable(path: string, folder: string): MoveLeft["why"] | undefined {
  const at = carriedPath(path)
  const home = homeOf(folder)
  if (pathInside(folder, at)) return "folder"
  if (at.split("/").includes(".git")) return "elsewhere"
  if (home && (inside(join(home, ".mako"), at))) return "elsewhere"
  if (!(home && inside(home, at)) && !inside("/tmp", at)) return "elsewhere"
  return undefined
}

/** A path the Thread used outside its folder, as the footprint has it, to carry if it can. */
export type OutsideCandidate = { path: string; access: "read" | "write"; secret?: boolean }

/** What a carry holds before it's sent: its manifest, and where its bundle is. */
type CapturedCarry = { ref: MoveCarryRef; file: string; carry: MoveCarry }

/** A file outside the folder, read for the carry: its manifest entry and its bytes (a symlink's are its target). */
type ReadOutside = { entry: MoveOutsideFile; bytes: Buffer }

/**
 * Reads each candidate that can go, deciding what's left and why; at most the per-file and whole limits. `there`: the
 * Thread's folder where it lands, when it has another path there. A file goes only where both ends keep it at one path.
 */
export async function readOutside(candidates: readonly OutsideCandidate[], folder: string, projectOnly = false, there = folder): Promise<{ read: ReadOutside[]; left: MoveLeft[] }> {
  const read: ReadOutside[] = []
  const left: MoveLeft[] = []
  const seen = new Map<string, OutsideCandidate>()
  for (const candidate of candidates) {
    const at = carriedPath(candidate.path)
    const known = seen.get(at)
    // A path both read and written goes as written, and one ever marked secret stays secret.
    seen.set(at, { path: at, access: known?.access === "write" || candidate.access === "write" ? "write" : "read", secret: Boolean(known?.secret || candidate.secret) })
  }
  let total = 0
  for (const candidate of [...seen.values()].sort((left, right) => left.path.localeCompare(right.path))) {
    if (candidate.secret) {
      left.push({ path: candidate.path, why: "secret" })
      continue
    }
    const why = carriable(candidate.path, folder) ?? (there === folder ? undefined : carriable(candidate.path, there)) ?? (projectOnly ? "elsewhere" : undefined)
    if (why) {
      // Its own checkout's files are the checkpoint's, not left behind.
      if (why !== "folder") left.push({ path: candidate.path, why })
      continue
    }
    const info = await lstat(candidate.path).catch(() => undefined)
    // Gone since it was used: nothing to carry, and nothing to say.
    if (!info) continue
    if (!info.isFile() && !info.isSymbolicLink()) {
      left.push({ path: candidate.path, why: "unreadable" })
      continue
    }
    if (info.size > MOVE_OUTSIDE_FILE_BYTES || total + info.size > MOVE_OUTSIDE_BYTES) {
      left.push({ path: candidate.path, why: "too-large" })
      continue
    }
    const bytes = await (info.isSymbolicLink() ? readlink(candidate.path).then((target) => Buffer.from(target)) : readFile(candidate.path)).catch(() => undefined)
    if (!bytes || bytes.length > MOVE_OUTSIDE_FILE_BYTES) {
      left.push({ path: candidate.path, why: bytes ? "too-large" : "unreadable" })
      continue
    }
    total += bytes.length
    const kind: MoveOutsideFile["kind"] = info.isSymbolicLink() ? "symlink" : info.mode & 0o111 ? "executable" : "file"
    read.push({ entry: { path: candidate.path, kind, sha256: sha256(bytes), bytes: bytes.length, access: candidate.access }, bytes })
  }
  return { read, left }
}

const GIT_MODE = { file: "100644", executable: "100755", symlink: "120000" } satisfies Record<MoveOutsideFile["kind"], string>

/**
 * Captures a carry into `<scratch>/carry.bundle`: the manifest, the history and every outside file already read
 * (`readOutside`). `scratch` is a directory the caller owns and removes. Refused past the checkpoints' limit.
 */
export async function captureCarry(
  git: Git,
  input: { folder: string; repositories: MoveCarryRepository[]; outside: readonly ReadOutside[]; left: readonly MoveLeft[]; gone?: readonly string[]; history?: ThreadFileHistory; tree?: MoveTree; notes?: CarriedNotes; project?: ProjectFiles; home?: readonly GlobalInstructionFile[] },
  scratch: string,
): Promise<CapturedCarry> {
  const carry = MoveCarrySchema.parse({
    version: 1,
    folder: input.folder,
    repositories: input.repositories,
    outside: input.outside.map((each) => each.entry),
    gone: [...input.gone ?? []],
    left: [...input.left],
    history: input.history !== undefined,
    ...(input.tree?.fins.length && { tree: true }),
  })
  const work = await mkdtemp(join(scratch, "carry-"))
  try {
    const repository = join(work, "carry.git")
    await run(git, { cwd: work, args: ["init", "--bare", "--quiet", "--template=", repository] })
    const at = { ...FIXED, GIT_DIR: repository, GIT_INDEX_FILE: join(work, "index") }
    const blob = async (bytes: Buffer | string) => text(git, { cwd: work, args: ["hash-object", "-w", "--no-filters", "--stdin"], input: bytes, env: at })
    const entries: string[] = []
    entries.push(`100644 ${await blob(`${JSON.stringify(carry, null, 1)}\n`)}\t${MANIFEST}`)
    if (input.history) entries.push(`100644 ${await blob(JSON.stringify(input.history))}\t${HISTORY}`)
    if (input.tree?.fins.length) entries.push(`100644 ${await blob(JSON.stringify(MoveTreeSchema.parse(input.tree)))}\t${TREE}`)
    for (const [name, text] of Object.entries(input.notes?.files ?? {})) if (NOTES_FILES.has(name)) entries.push(`100644 ${await blob(text)}\t${NOTES}${name}`)
    if (input.notes?.apex !== undefined) entries.push(`100644 ${await blob(JSON.stringify(input.notes.apex))}\t${NOTES}apex.json`)
    if (input.notes?.apiRun !== undefined) entries.push(`100644 ${await blob(JSON.stringify(input.notes.apiRun))}\t${NOTES}api-run.json`)
    for (const [path, text] of Object.entries(input.project ?? {})) if (projectPath(path)) entries.push(`100644 ${await blob(text)}\t${PROJECT}${path}`)
    for (const { path, text } of input.home ?? []) if (globalInstructionPath(path)) entries.push(`100644 ${await blob(text)}\t${HOME}${path}`)
    for (const { entry, bytes } of input.outside) entries.push(`${GIT_MODE[entry.kind]} ${await blob(bytes)}\t${OUTSIDE}${entry.path}`)
    await run(git, { cwd: work, args: ["update-index", "--add", "--index-info"], input: `${entries.join("\n")}\n`, env: at })
    const tree = await text(git, { cwd: work, args: ["write-tree"], env: at })
    const commit = await text(git, { cwd: work, args: ["commit-tree", tree, "-m", "carry"], env: at })
    await run(git, { cwd: work, args: ["update-ref", REF, commit], env: at })
    const file = join(scratch, "carry.bundle")
    await run(git, { cwd: work, args: ["bundle", "create", "--quiet", file, REF], env: at })
    const bytes = (await stat(file)).size
    if (bytes > MOVE_CHECKPOINT_MAX_BYTES) throw new Error(`What this Thread carries comes to ${Math.ceil(bytes / 1024 / 1024)} MB, past what a move takes.`)
    return { ref: { sha256: await fileSha256(file), bytes }, file, carry }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** A carry where it landed: its manifest, its history, and each outside file's bytes read as they're placed. */
export type OpenedCarry = {
  carry: MoveCarry
  history: ThreadFileHistory | undefined
  /** The records of the Fins a moving Apex leads that report through the account (`MoveTreeSchema`), when it carried them. */
  tree?: MoveTree
  /** The Thread's notes, when a host that carries them packed it; none from a host before. */
  notes?: CarriedNotes
  /** A project folder's own instruction files (`readProjectFiles`), when it carried any. */
  project?: ProjectFiles
  /** The person's own instruction files, by their path under the home folder, when they said they go. */
  home?: GlobalInstructionFile[]
  bytes(path: string): Promise<Buffer>
}

/**
 * Opens the carry bundle at `file`, checked against `ref`, into a private repository under `scratch` (which the caller
 * owns and removes), and reads its manifest and history.
 */
export async function openCarry(git: Git, file: string, ref: MoveCarryRef, scratch: string): Promise<OpenedCarry> {
  if ((await fileSha256(file)) !== ref.sha256) throw new Error("The carry's bytes aren't the ones it names.")
  const repository = await mkdtemp(join(scratch, "opened-"))
  await run(git, { cwd: repository, args: ["init", "--bare", "--quiet", "--template=", repository] })
  await run(git, { cwd: repository, args: ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", file, `${REF}:${REF}`] })
  const show = (path: string) => run(git, { cwd: repository, args: ["cat-file", "blob", `${REF}:${path}`], maxBytes: MOVE_CHECKPOINT_MAX_BYTES })
  const carry = MoveCarrySchema.parse(JSON.parse((await show(MANIFEST)).toString("utf8")))
  const history = carry.history ? ThreadFileHistorySchema.parse(JSON.parse((await show(HISTORY)).toString("utf8"))) : undefined
  const tree = carry.tree ? MoveTreeSchema.parse(JSON.parse((await show(TREE)).toString("utf8"))) : undefined
  const notes = await openNotes(git, repository)
  const project = await openSection(git, repository, PROJECT, projectPath, PROJECT_FILE_BYTES, PROJECT_BYTES)
  const home = await openSection(git, repository, HOME, globalInstructionPath, GLOBAL_INSTRUCTION_FILE_BYTES, GLOBAL_INSTRUCTION_BYTES, GLOBAL_INSTRUCTION_FILES)
  return { carry, history, ...(tree && { tree }), ...(notes && { notes }), ...(project && { project }), ...(home && { home: Object.entries(home).map(([path, text]) => ({ path, text })) }), bytes: (path) => show(`${OUTSIDE}${path}`) }
}

/**
 * The text files a carry holds under one of its folders (`PROJECT`, `HOME`), by their path in it: each at a path it
 * may take, within the per-file and whole limits and the most files; none when it holds none.
 */
async function openSection(git: Git, repository: string, folder: string, may: (path: string) => boolean, fileBytes: number, allBytes: number, most = Infinity): Promise<Record<string, string> | undefined> {
  const listed = (await run(git, { cwd: repository, args: ["ls-tree", "-r", "-l", REF, folder] })).toString("utf8").split("\n").filter(Boolean)
  const files: Record<string, string> = {}
  let total = 0
  for (const line of listed) {
    const match = /^\d+ blob [0-9a-f]+\s+(\d+)\t(.+)$/.exec(line)
    const path = match?.[2]?.slice(folder.length)
    const bytes = Number(match?.[1])
    if (!path || !may(path) || bytes > fileBytes || total + bytes > allBytes || Object.keys(files).length >= most) continue
    files[path] = (await run(git, { cwd: repository, args: ["cat-file", "blob", `${REF}:${folder}${path}`], maxBytes: fileBytes })).toString("utf8")
    total += bytes
  }
  return Object.keys(files).length ? files : undefined
}

/** The notes a carry holds under `NOTES`, each a file it may hold and no larger than one may be; none when it holds none. */
async function openNotes(git: Git, repository: string): Promise<CarriedNotes | undefined> {
  const listed = (await run(git, { cwd: repository, args: ["ls-tree", "-l", REF, NOTES] })).toString("utf8").split("\n").filter(Boolean)
  if (!listed.length) return undefined
  const notes: CarriedNotes = { files: {} }
  for (const line of listed) {
    const match = /^\d+ blob [0-9a-f]+\s+(\d+)\t(.+)$/.exec(line)
    const name = match?.[2]?.slice(NOTES.length)
    if (!match || !name || !NOTES_FILES.has(name) || Number(match[1]) > NOTES_BYTES) continue
    const text = (await run(git, { cwd: repository, args: ["cat-file", "blob", `${REF}:${NOTES}${name}`], maxBytes: NOTES_BYTES })).toString("utf8")
    if (name === "apex.json" || name === "api-run.json") {
      try {
        if (name === "apex.json") notes.apex = JSON.parse(text)
        else notes.apiRun = JSON.parse(text)
      } catch {
        // Not JSON: no profile or binding came; the files did.
      }
    } else notes.files[name] = text
  }
  return notes
}

/** What a file at `path` holds now, as the carry names files: its SHA-256, or undefined when there's none. */
export async function currentSha256(path: string): Promise<string | undefined> {
  const info = await lstat(path).catch(() => undefined)
  if (!info) return undefined
  if (info.isSymbolicLink()) return sha256(Buffer.from(await readlink(path)))
  if (!info.isFile()) return "not-a-file"
  return fileSha256(path)
}

/** Writes a carried file at `path`, whole or not at all: beside it, then renamed in. */
export async function writeCarried(path: string, kind: MoveOutsideFile["kind"], bytes: Buffer, exclusive = false): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const beside = `${path}.mako-${randomBytes(4).toString("hex")}`
  try {
    if (kind === "symlink") await symlink(bytes.toString("utf8"), beside)
    else {
      await writeFile(beside, bytes)
      await chmod(beside, kind === "executable" ? 0o755 : 0o644)
    }
    if (exclusive) {
      await link(beside, path)
      await unlink(beside)
    } else await rename(beside, path)
  } catch (error) {
    await unlink(beside).catch(() => undefined)
    throw error
  }
}

/**
 * Places a carry's outside files where it lands: each at its own path, as the side it left had it. Answers what it
 * placed and what it couldn't (a path this machine can't make), never failing the move for one.
 */
export async function placeOutside(opened: OpenedCarry): Promise<{ placed: string[]; failed: Array<{ path: string; error: string }> }> {
  const placed: string[] = []
  const failed: Array<{ path: string; error: string }> = []
  for (const entry of opened.carry.outside) {
    try {
      if ((await currentSha256(entry.path)) !== entry.sha256) await writeCarried(entry.path, entry.kind, await opened.bytes(entry.path))
      placed.push(entry.path)
    } catch (error) {
      failed.push({ path: entry.path, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { placed, failed }
}

/**
 * What the way back does with each outside file the cloud sent, by `left`: this side's own record of what it sent
 * forward (each path's SHA-256 as it left), never the other side's word. `place` when this side's copy is still the one
 * that left; `remove` when the cloud removed one this side still has as it left; `same` when this side already has the
 * cloud's; `wait` when this side changed it since (the person's newer file is never written over: the cloud's waits
 * beside, to be put in place); `unsent` when this side never sent that path, so the cloud has no word over it: its copy
 * waits beside, never put in place. A removal of a path this side never sent is no step at all.
 */
type OutsideReturn = { path: string; action: "place" | "remove" | "same" | "wait" | "unsent"; entry?: MoveOutsideFile }

export async function planOutsideReturn(carry: MoveCarry, left: ReadonlyMap<string, string>): Promise<OutsideReturn[]> {
  const plan: OutsideReturn[] = []
  for (const entry of carry.outside) {
    if (!left.has(entry.path)) {
      plan.push({ path: entry.path, action: "unsent", entry })
      continue
    }
    const here = await currentSha256(entry.path)
    if (here === entry.sha256) plan.push({ path: entry.path, action: "same", entry })
    else plan.push({ path: entry.path, action: here === left.get(entry.path) ? "place" : "wait", entry })
  }
  for (const path of carry.gone) {
    if (!left.has(path)) continue
    const here = await currentSha256(path)
    if (here === undefined) continue
    plan.push({ path, action: here === left.get(path) ? "remove" : "wait" })
  }
  return plan
}

/**
 * What the way back did with the outside files: put in place, removed, kept apart because the person changed them
 * (`waiting`) or because this side never sent them (`unsent`), and each it couldn't write, with why.
 */
export type OutsideReturned = { placed: string[]; removed: string[]; waiting: string[]; unsent: string[]; failed: Array<{ path: string; why: string }> }

/**
 * Writes a carried file at `path` beneath `root`, refusing one a link inside `root` would lead out of it: what's kept
 * apart stays apart, whatever the files before it made there.
 */
async function writeBeneath(root: string, path: string, kind: MoveOutsideFile["kind"], bytes: Buffer, exclusive = false): Promise<void> {
  const target = join(root, path)
  await mkdir(dirname(target), { recursive: true })
  const [inside, folder] = await Promise.all([realpath(root), realpath(dirname(target))])
  if (!pathInside(inside, folder)) throw new Error("a link in its path leads outside the folder it's kept in")
  await writeCarried(target, kind, bytes, exclusive)
}

/** Why a file couldn't be written, in the person's words, for the system's codes that have them. */
function notWritten(code: string): string | undefined {
  switch (code) {
    case "EACCES":
    case "EPERM":
      return "permission denied"
    case "EROFS":
      return "its disk is read-only"
    case "ENOSPC":
      return "the disk is full"
    // Making its folder where a file is: `mkdir` says EEXIST, opening beneath it ENOTDIR.
    case "EEXIST":
    case "ENOTDIR":
      return "a file is where its folder would be"
    case "EISDIR":
      return "a folder is where it would be"
    default:
      return undefined
  }
}

const SystemErrorSchema = z.lazy(() => z.object({ code: z.string(), message: z.string() }))

/**
 * Carries out the way back's plan for outside files: placed or removed where this side's copy is the one that left,
 * and kept under `waiting` (at `<waiting>/<absolute path>`) where the person changed it since or this side never sent
 * it. Each file on its own, as the machine places them (`placeOutside`): one that can't be written is named with why,
 * and the rest still go.
 */
export async function returnOutside(opened: OpenedCarry, plan: readonly OutsideReturn[], waiting: string): Promise<OutsideReturned> {
  const done: OutsideReturned = { placed: [], removed: [], waiting: [], unsent: [], failed: [] }
  for (const step of plan) {
    if (step.action === "same") continue
    try {
      if (step.action === "remove") {
        await rm(step.path, { force: true })
        done.removed.push(step.path)
        continue
      }
      const entry = step.entry
      if (!entry) {
        // Removed in the cloud, changed here: what's here stays, and nothing waits.
        done.waiting.push(step.path)
        continue
      }
      const bytes = await opened.bytes(entry.path)
      if (step.action === "place") {
        await writeCarried(entry.path, entry.kind, bytes)
        done.placed.push(entry.path)
      } else {
        await mkdir(waiting, { recursive: true })
        await writeBeneath(waiting, entry.path, entry.kind, bytes)
        done[step.action === "unsent" ? "unsent" : "waiting"].push(entry.path)
      }
    } catch (error) {
      const failure = SystemErrorSchema.safeParse(error).data
      done.failed.push({ path: step.path, why: (failure && (notWritten(failure.code) ?? failure.message)) ?? errorMessage({ error }) })
    }
  }
  return done
}

/**
 * Clones a project's other repository at `path` on a machine, as its agent clones the Thread's first: its blobs fetched
 * as they're read, beside its place and renamed in, so `path` holds a whole clone or nothing. One already there (a host
 * that restarted) is kept. Never asks for a credential: a repository the machine can't read fails at once. Its failure
 * is said in the machine's own words when its credential helper gave some (a line starting "Mako", such as why Mako
 * can't read the repository and what would let it), which Git follows with its own last line; otherwise in Git's.
 */
/** A failed clone's words: the machine's own line, the last of them, before Git's last. */
export function cloneFailureSaid(stderr: string): string {
  const lines = stderr.trim().split("\n").map((line) => line.trim()).filter(Boolean)
  return lines.filter((line) => line.startsWith("Mako ")).at(-1) ?? lines.at(-1) ?? "git clone failed"
}

export async function cloneRepository(git: Git, repository: { path: string; url: string; branch?: string }): Promise<void> {
  if (await present(join(repository.path, ".git"))) return
  await mkdir(dirname(repository.path), { recursive: true })
  const beside = `${repository.path}.cloning-${randomBytes(4).toString("hex")}`
  try {
    const result = await git.run({
      cwd: dirname(repository.path),
      args: ["clone", "--quiet", "--filter=blob:none", ...repository.branch ? ["--branch", repository.branch] : [], "--", repository.url, beside],
      env: { GIT_TERMINAL_PROMPT: "0" },
      timeoutMs: 10 * 60_000,
      codes: [128],
    })
    if (result.code !== 0) throw new Error(cloneFailureSaid(result.stderr))
    await rename(beside, repository.path)
  } finally {
    await rm(beside, { recursive: true, force: true })
  }
}
