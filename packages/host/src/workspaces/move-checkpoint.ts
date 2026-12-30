import { createHash, randomUUID } from "node:crypto"
import { present } from "../base/present.js"
import { tmpdir } from "node:os"
import { dirname, join, normalize, resolve } from "node:path"
import { z } from "zod"
import { locate, type Git, type RunOptions } from "@mako/git"
import { mapLimit } from "@mako/protocol/map-limit"
import { MOVE_CHECKPOINT_MAX_BYTES, MoveCheckpointSchema, type MoveCheckpoint } from "@mako/protocol/moves"
import { checkName, nameKey } from "../base/portable-names.js"
import { windowsStyle } from "../base/path-style.js"
import { sameFolder } from "../base/real-folders.js"
import { planReturnMerge, type MergeInput, type ReturnMerge } from "./move-merge.js"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { copyGitIndex } from "./index-copy.js"
import type { ReturnFix } from "../contracts/cloud-threads.js"
import { beginLay, checkShared, eachEntry, filesAt, holdsShared, layShared, newNames, readShared, SharedNamesError, SharedTextsError, withoutShared } from "./shared-names.js"
import { hostWarn } from "../base/host-log.js"
import { disk, diskFiles, removeTree } from "../base/physical-files.js"
import { fillWorktree } from "./worktree-reattach.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { createReadStream } = disk
const { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } = diskFiles

/**
 * A checkout as it stands, carried to another computer: its commits that the repository's remote doesn't have, what's
 * staged, and every file in the folder that Git doesn't ignore, untracked ones included, as one Git bundle. Applied to
 * a clone of the same repository, the clone reads back the same: the same HEAD on the same branch, the same index, the
 * same files. Ignored files (installs, builds, `.env` files) are never carried; the recipe makes what a checkout needs.
 *
 * Capture writes nothing into the repository: its objects go to a private object store beside the bundle, and its refs
 * live in a private bare repository that borrows the repository's objects. Capture's commits carry a fixed author and
 * date, so a checkout that hasn't changed makes the same bundle, byte for byte, and the same hash.
 */
export class MoveCheckpointError extends Error {
  readonly kind: "no-commits" | "conflicts" | "too-large" | "missing-base" | "mismatch"
  /** What the agent the checkpoint comes from can do there to let it in. */
  readonly fix?: ReturnFix
  constructor(kind: MoveCheckpointError["kind"], message: string, fix?: ReturnFix) {
    super(message)
    this.name = "MoveCheckpointError"
    this.kind = kind
    if (fix) this.fix = fix
  }
}

const REFS = { head: "refs/mako/head", index: "refs/mako/index", work: "refs/mako/work" } as const

/** Capture's commits are Mako's, at a fixed moment, so the same checkout makes the same commits. */
const FIXED = {
  GIT_AUTHOR_NAME: "Mako",
  GIT_AUTHOR_EMAIL: "mako@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "Mako",
  GIT_COMMITTER_EMAIL: "mako@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
}

const TIMEOUT_MS = 5 * 60_000

async function run(git: Git, options: RunOptions): Promise<string> {
  const result = await git.run({ timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024 * 1024, ...options, args: ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", ...options.args] })
  if (result.truncated) throw new Error(`git ${options.args[0] ?? ""} wrote more than 16 MB`)
  const output = result.stdout.toString("utf8")
  return options.args.includes("-z") ? output : output.trim()
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

/** A capture's index and files as trees: what it holds, whoever its commits name (`sameCheckout`). */
export type CheckpointTrees = { index: string; work: string }

/**
 * A capture made earlier of the same checkout, with its trees: one that finds the same HEAD, branch and trees answers
 * with it (`reused`), the whole cost then being Git reading the index and the files' stat once.
 */
export type CapturedBefore = { checkpoint: MoveCheckpoint; trees: CheckpointTrees; verifyOnly?: boolean; kept?: KeptIndex }

/**
 * A capture's files index, kept beside its bundle (`CaptureScreen.keep`) so a later capture of the same checkout can
 * start from it rather than from the live index. Git then writes nothing when nothing changed: `add` leaves an index it
 * doesn't change alone, and an index whose bytes are the same names the same tree, so neither is written again.
 *
 * The two starts agree only where staging didn't move a path in or out of the index, so these are kept too: `added`,
 * the paths staging added that no ignore rule hid, and `deleted`, the tracked paths it took out because they were gone.
 * A later start from here holds while each added path is still not ignored and each deleted one is still gone.
 */
export type KeptIndex = {
  /** The kept files index, in the caller's folder. */
  file: string
  /** sha256 of the kept file, and of the live index's bytes as this capture copied them. */
  digest: string
  live: string
  /** The ignored paths carried, as asked (`ignored`). */
  forced: string
  added: readonly string[]
  deleted: readonly string[]
}

/** Past this many paths staging moved, a later capture starts from the live index again. */
const KEPT_PATHS = 20_000

async function gone(path: string): Promise<boolean> {
  return lstat(path).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT")
}

/** Whether starting from `kept` still stages what starting from the live index would (`KeptIndex`). */
async function keptHolds(git: Git, checkout: string, kept: KeptIndex, live: string, ignored: readonly string[]): Promise<boolean> {
  if (live !== kept.live || ignored.join("\0") !== kept.forced) return false
  for (const path of kept.deleted) if (!await gone(join(checkout, path))) return false
  if (!kept.added.length) return true
  // Ignore rules alone, as `add --all` weighs an untracked path; this reads no index.
  const hidden = await git.run({ cwd: checkout, args: ["-c", "core.fsmonitor=false", "check-ignore", "--no-index", "-z", "--stdin"], input: `${kept.added.join("\0")}\0`, timeoutMs: TIMEOUT_MS, codes: [0, 1], read: true, maxBytes: 1024 })
  return hidden.code === 1 && !hidden.truncated && hidden.stdout.length === 0
}

/** What staging moved in and out of the index between its two trees, for `KeptIndex`; undefined past `KEPT_PATHS`. */
async function stagingMoved(git: Git, checkout: string, env: Record<string, string>, trees: CheckpointTrees, ignored: readonly string[]): Promise<Pick<KeptIndex, "added" | "deleted"> | undefined> {
  const forced = ignored.map((each) => each.replace(/^:\(literal\)/, ""))
  const covered = (path: string) => forced.some((each) => path === each || path.startsWith(each + "/"))
  const fields = (await run(git, { cwd: checkout, args: ["diff-tree", "-r", "-z", "--no-renames", "--name-status", trees.index, trees.work], env })).split("\0")
  const added: string[] = [], deleted: string[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [status, path] = [fields[at], fields[at + 1]!]
    if (status === "A" && !covered(path)) added.push(path)
    else if (status === "D") deleted.push(path)
  }
  return added.length + deleted.length > KEPT_PATHS ? undefined : { added, deleted }
}

/** Where capture writes: a private bare repository that reads the checkout's objects through an alternate. */
export interface PrivateStore {
  carry: string
  /** Capture's environment: its own object directory, the checkout's as an alternate, and the fixed author. */
  env: Record<string, string>
  /** The checkout's own index file, which capture copies and never writes. */
  index: string
}

/** Opens a private store under `scratch` for `checkout`. */
export async function privateStore(git: Git, checkout: string, scratch: string): Promise<PrivateStore> {
  const [index = "", objects = "", format = ""] = (await run(git, { cwd: checkout, args: ["rev-parse", "--path-format=absolute", "--git-path", "index", "--git-path", "objects", "--show-object-format"] })).split("\n")
  const carry = join(scratch, "carry.git")
  await run(git, { cwd: scratch, args: ["init", "--bare", "--quiet", "--template=", `--object-format=${format}`, carry] })
  await writeFile(join(carry, "objects", "info", "alternates"), `${objects}\n`)
  return { carry, index, env: { ...FIXED, GIT_OBJECT_DIRECTORY: join(carry, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects } }
}

/** Commits `tree` on `head` in the private store, with the fixed author and date. */
export function commitIn(git: Git, store: PrivateStore, tree: string, head: string, message: "index" | "work", background = false): Promise<string> {
  return run(git, { cwd: store.carry, args: ["commit-tree", tree, "-p", head, "-m", message], env: store.env, background })
}

/**
 * Bundles a checkpoint's three commits into `<folder>/checkpoint.bundle`, less what the checkout's remotes have, which
 * the other end clones from there. A bundle past `maxBytes` is refused.
 */
export async function writeCheckpoint(git: Git, checkout: string, store: PrivateStore, folder: string, commits: { head: string; index: string; work: string; branch?: string }, maxBytes: number, background = false, base?: string | null): Promise<{ checkpoint: MoveCheckpoint; file: string }> {
  const { carry, env } = store
  const parts = ["head", "index", "work"] as const
  const input = parts.map((key) => "update " + REFS[key] + " " + commits[key] + "\n").join("")
  await run(git, { cwd: carry, args: ["update-ref", "--stdin"], input, env, background })
  const remote = base !== undefined ? (base ? [base] : []) : (await run(git, { cwd: checkout, args: ["for-each-ref", "--format=%(objectname)", "refs/remotes"], background })).split("\n").filter(Boolean)
  const file = join(folder, "checkpoint.bundle")
  const revisions = [...Object.values(REFS), ...[...new Set(remote)].map((tip) => `^${tip}`)].join("\n") + "\n"
  await run(git, { cwd: carry, args: ["bundle", "create", "--quiet", file, "--stdin"], input: revisions, env, background })
  const bytes = (await stat(file)).size
  if (bytes > maxBytes) {
    await rm(file, { force: true })
    throw new MoveCheckpointError("too-large", `This checkout's changes come to ${Math.ceil(bytes / 1024 / 1024)} MB, past the ${Math.floor(maxBytes / 1024 / 1024)} MB a move carries. Files Git doesn't ignore count too: ignore build output, or commit and push what's large.`)
  }
  const read: MoveCheckpoint = { version: 1, sha256: await fileSha256(file), bytes, head: commits.head, index: commits.index, work: commits.work }
  if (commits.branch) read.branch = commits.branch
  return { checkpoint: MoveCheckpointSchema.parse(read), file }
}

/**
 * Files `like` carried that this checkout's ignore rules hide, added as they stand on disk. A machine has none of the
 * person's own ignore rules (`core.excludesFile`, `.git/info/exclude`), so what it captures can hold a file, such as a
 * harness's `.claude/settings.local.json`, that a capture here would leave out: laid here, the worktree then read as
 * changed though nobody touched it, and following stopped and the way back merged for nothing. A file of `like`'s the
 * person deleted stays deleted; one whose objects aren't here (never laid) adds nothing.
 */
async function addIgnoredOf(git: Git, checkout: string, like: Pick<MoveCheckpoint, "head" | "work">, env: Record<string, string>): Promise<void> {
  const carried = await git.run({ cwd: checkout, args: ["diff", "--name-only", "--no-renames", "-z", "--diff-filter=AM", like.head, like.work], env, timeoutMs: TIMEOUT_MS, codes: [0, 128] })
  if (carried.code !== 0) return
  if (carried.truncated) throw new Error("Git truncated the checkpoint path list")
  const paths = carried.stdout.toString("utf8").split("\0").filter(Boolean)
  if (!paths.length) return
  const ignored = await git.run({ cwd: checkout, args: ["check-ignore", "-z", "--stdin"], input: `${paths.join("\0")}\0`, env, timeoutMs: TIMEOUT_MS, codes: [0, 1] })
  if (ignored.truncated) throw new Error("Git truncated the checkpoint path list")
  const candidates = ignored.stdout.toString("utf8").split("\0").filter(Boolean)
  const present = await mapLimit(candidates, 32, async (path) => lstat(join(checkout, path)).then((entry) => entry.isFile() || entry.isSymbolicLink(), () => false))
  const hidden = candidates.filter((_, index) => present[index])
  if (!hidden.length) return
  await run(git, { cwd: checkout, args: ["add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${hidden.join("\0")}\0`, env: { ...env, GIT_LITERAL_PATHSPECS: "1" } })
}

/** A blob of the files' tree that isn't HEAD's, by path and object ID, for a capture's `screen`. */
export type ScreenedBlob = { path: string; blob: string }

/**
 * What a capture asks of its caller before it writes anything: `skip`, pathspecs never staged in the files' tree
 * (`:(exclude,glob)**\/node_modules/**`), which Git then never reads or hashes; `screen`, handed each blob either
 * tree adds or changes over HEAD and a reader of their contents up to a size, answers the paths that stay out after all.
 */
export type CaptureScreen = {
  /** A peer confirmed this commit, or null when it has none of this history. */
  base?: string | null
  skip?: readonly string[]
  screen?: (blobs: readonly ScreenedBlob[], read: (blobs: readonly string[], maxBytes: number) => AsyncIterable<[string, Buffer]>) => Promise<readonly string[]>
  /** Keep the files index beside the bundle (`kept`) for a later capture's `previous`. Only a capture that leaves
   * nothing out and weighs no other checkpoint keeps one. */
  keep?: boolean
}

/** Size first, then at most one file limit of payload at a time. Never treat an incomplete read
 * or a blob too large to check as a clean scan. Read in request order and verify the framing. */
export async function* readBlobs(git: Git, cwd: string, env: Record<string, string> | undefined, blobs: readonly string[], maxBytes: number): AsyncGenerator<[string, Buffer]> {
  const cat = async (mode: string, ids: readonly string[], limit: number) => {
    const result = await git.run({ cwd, args: ["cat-file", mode], input: ids.join("\n") + "\n", env, timeoutMs: TIMEOUT_MS, read: true, maxBytes: limit })
    if (result.truncated) throw new Error("Git truncated the checkpoint scan")
    return result.stdout
  }
  for (let start = 0; start < blobs.length; start += 4096) {
    const ids = blobs.slice(start, start + 4096)
    const rows = (await cat("--batch-check", ids, ids.length * 128)).toString("utf8").split("\n")
    const sizes = ids.map((id, i) => {
      const [name, type, length] = rows[i]?.split(" ") ?? []
      const size = Number(length)
      if (name !== id || type !== "blob" || !Number.isSafeInteger(size) || size < 0) throw new Error("Git could not read a checkpoint file")
      if (size > maxBytes) throw new Error("A checkpoint file is too large to check for secrets")
      return size
    })
    for (let first = 0; first < ids.length;) {
      let end = first, bytes = 0
      while (end < ids.length && bytes + sizes[end]! <= maxBytes) bytes += sizes[end++]!
      const out = await cat("--batch", ids.slice(first, end), bytes + (end - first) * 128)
      let offset = 0
      for (let i = first; i < end; i++) {
        const id = ids[i]!, size = sizes[i]!
        const newline = out.indexOf(10, offset)
        if (newline < 0 || out.toString("utf8", offset, newline) !== id + " blob " + size || out[newline + 1 + size] !== 10)
          throw new Error("Git returned an incomplete checkpoint file")
        yield [id, out.subarray(newline + 1, newline + 1 + size)]
        offset = newline + size + 2
      }
      first = end
    }
  }
}

/**
 * Refuses a tree with a name Windows can't hold and the checkout there doesn't have yet (`newNames`). `arriving`: the
 * files as they come, whose names their agent can change; the rest of a merge's are this checkout's own.
 */
async function windowsTree(git: Git, cwd: string, tree: string, own: readonly string[], arriving: readonly string[], env: RunOptions["env"]) {
  const refusal = await newNames(git, cwd, tree, own, env)
  if (!refusal) return
  const held = await Promise.all(arriving.map((each) => filesAt(git, cwd, each, refusal.names, env)))
  const [there, here] = [refusal.names.filter((path) => held.some((files) => files.has(path))), refusal.names.filter((path) => !held.some((files) => files.has(path)))]
  const reason = there.length && here.length ? `Windows can't hold both ${there.join(" and ")} from the cloud and your own ${here.join(" and ")}, whose names differ only by case. Rename one, then try again.` : refusal.reason
  throw new MoveCheckpointError("mismatch", reason, there.length ? { kind: "rename", there, ...here.length && { here } } : undefined)
}

/** Refuses a lay this disk's shared names stop (`checkShared`), saying which file to commit first, or which to rename. */
async function keepShared<Value>(git: Git, cwd: string, checkpoint: CheckoutState, env: RunOptions["env"], lay: () => Promise<Value>): Promise<Value> {
  try {
    return await lay()
  } catch (error) {
    if (error instanceof SharedNamesError) {
      const held = await Promise.all([checkpoint.work, checkpoint.index, checkpoint.head].map((tree) => filesAt(git, cwd, tree, error.paths, env)))
      const there = error.paths.filter((path) => held.some((files) => files.has(path))), here = error.paths.filter((path) => !there.includes(path))
      throw new MoveCheckpointError("mismatch", error.message, there.length ? { kind: "rename", there, ...here.length && { here } } : undefined)
    }
    if (!(error instanceof SharedTextsError)) throw error
    const [work, ...committed] = await Promise.all([checkpoint.work, checkpoint.head, checkpoint.index].map((tree) => filesAt(git, cwd, tree, error.paths, env)))
    const there = error.paths.filter((path) => work!.has(path) && !committed.some((tree) => tree.get(path)?.object === work!.get(path)!.object))
    throw new MoveCheckpointError("mismatch", error.message, there.length ? { kind: "commit", there } : undefined)
  }
}

/** Check directories as well as leaves so two differently spelled parents cannot collapse on Windows. */
async function portableTree(git: Git, cwd: string, tree: string, env?: Record<string, string>) {
  const names = new Set<string>()
  await eachEntry(git, cwd, tree, env, ({ name, path, mode }) => {
    checkName(name)
    const key = nameKey(path)
    if (names.has(key) || nameKey(name) === ".GIT" || path.includes("\uFFFD"))
      throw new Error("The checkout includes names that another device cannot distinguish. Rename them before moving.")
    if (mode === "160000") throw new Error("A submodule needs its own checkout. Keep this Thread here or use a project with separate repositories.")
    names.add(key)
  })
}

/**
 * Captures `checkout` into `<folder>/checkpoint.bundle`, `folder` being a directory the caller owns and removes. A
 * repository with no commits, or an index with conflicts, is refused with the reason; so is a bundle past the limit.
 * `like`: the checkpoint this capture is weighed against (one laid here), whose files this checkout ignores count too.
 * `previous`: an earlier capture of it, which stands when nothing changed since (`reused`, with no bundle written).
 * `ignored`: ignored paths of the checkout carried in its files all the same.
 */
export async function captureMoveCheckpoint(git: Git, checkout: string, folder: string, maxBytes = MOVE_CHECKPOINT_MAX_BYTES, like?: MoveCheckpoint, previous?: CapturedBefore, ignored: readonly string[] = [], leave: readonly string[] = [], screening: CaptureScreen = {}): Promise<{ checkpoint: MoveCheckpoint; file: string; trees: CheckpointTrees; reused?: true; screened: readonly string[]; kept?: KeptIndex }> {
  const head = await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], codes: [0, 1] })
  if (!head) throw new MoveCheckpointError("no-commits", "This checkout has no commits yet, so there's nothing to start a clone from.")
  const branch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--short", "--quiet", "HEAD"], codes: [0, 1] })
  const scratch = await mkdtemp(join(folder, "capture-"))
  try {
    const store = await privateStore(git, checkout, scratch)
    // Take the live index once. Copy it before write-tree refreshes its timestamp so Git still
    // detects same-size edits made in the second the original was written.
    const index = join(scratch, "index"), work = join(scratch, "work")
    const hasLive = await present(store.index)
    const plain = !like && !leave.length && !screening.skip && !screening.screen
    const stage = async (indexFile: string) => {
      const at = { ...store.env, GIT_INDEX_FILE: indexFile }
      await run(git, { cwd: checkout, args: ["add", "--all", "--", ".", ...screening.skip ?? []], env: at })
      if (like) await addIgnoredOf(git, checkout, like, at)
      // Ignored files only this checkout holds, carried too where the caller names them (a cold Thread's worktree
      // going to the account): what isn't made again goes with it, whatever Git ignores.
      if (ignored.length) await run(git, { cwd: checkout, args: ["add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${ignored.join("\0")}\0`, env: at })
    }
    // The last capture's files index, where it still stages as the live index would (`KeptIndex`), answers only
    // that nothing changed: staging leaves it byte for byte, so it names the same trees. The live index is then only
    // read, and Git writes no index. Anything else is answered from the live index, as without one.
    let trees: CheckpointTrees | undefined
    const seen = hasLive && plain && previous?.kept ? await fileSha256(store.index) : undefined
    if (previous?.kept && seen && await keptHolds(git, checkout, previous.kept, seen, ignored)) {
      await copyGitIndex(previous.kept.file, work)
      await stage(work)
      if (await fileSha256(work) === previous.kept.digest) trees = { ...previous.trees }
      else await rm(work)
    }
    let kept: KeptIndex | undefined
    if (!trees) {
      if (hasLive) await copyGitIndex(store.index, index)
      else await run(git, { cwd: checkout, args: ["read-tree", head], env: { ...store.env, GIT_INDEX_FILE: index } })
      const live = plain && hasLive && screening.keep ? await fileSha256(index) : undefined
      await copyGitIndex(index, work)
      const tree = async (indexFile: string, staged: boolean): Promise<string> => {
        const at = { ...store.env, GIT_INDEX_FILE: indexFile }
        if (staged) await stage(indexFile)
        // Both trees go in the bundle. What stays local must be absent from both, even when staged.
        if (leave.length) await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${leave.join("\0")}\0`, env: { ...at, GIT_LITERAL_PATHSPECS: "1" } })
        if (screening.skip?.length) await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${screening.skip.map((each) => each.replace(":(exclude,", ":(")).join("\0")}\0`, env: at })
        const written = await git.run({ cwd: checkout, args: ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "write-tree"], env: at, timeoutMs: TIMEOUT_MS, codes: [0, 128] })
        if (written.code !== 0) throw new MoveCheckpointError("conflicts", "This checkout has conflicts to resolve first: Git can't record an index with unmerged files.")
        return written.stdout.toString("utf8").trim()
      }
      const indexed = await tree(index, false)
      const staged = await tree(work, true)
      trees = { index: indexed, work: await readShared(git, checkout, { ...store.env, GIT_INDEX_FILE: work }, staged, { ...like && { like: like.work }, index: { at: store.index, tree: indexed } }) }
      const moved = live ? await stagingMoved(git, checkout, store.env, trees, ignored) : undefined
      if (live && moved) {
        const file = join(folder, "files.index")
        await rename(work, file)
        kept = { file, digest: await fileSha256(file), live, forced: ignored.join("\0"), ...moved }
      }
    }
    // A staged file can differ from both HEAD and the worktree. Screen both immutable versions.
    let screened: readonly string[] = []
    if (screening.screen) {
      const blobs: ScreenedBlob[] = []
      for (const tree of new Set([trees.work, trees.index])) {
        const added = await run(git, { cwd: checkout, args: ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=AMT", head, tree], env: store.env })
        const fields = added.split("\0")
        for (let i = 0; i + 1 < fields.length; i += 2) {
          const [, mode, , blob] = fields[i]!.split(" ")
          if (mode?.startsWith("100") && blob) blobs.push({ path: fields[i + 1]!, blob })
        }
      }
      if (blobs.length) screened = [...new Set(await screening.screen(blobs, (ids, max) => readBlobs(git, checkout, store.env, ids, max)))]
      if (screened.length) for (const part of ["index", "work"] as const) {
        const at = { ...store.env, GIT_INDEX_FILE: join(scratch, part), GIT_LITERAL_PATHSPECS: "1" }
        await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: screened.join("\0") + "\0", env: at })
        trees[part] = await run(git, { cwd: checkout, args: ["write-tree"], env: at })
      }
    }
    // Nothing changed since `previous`: its checkpoint stands, and no commits, refs or bundle are made again (no `file`).
    if (previous && previous.checkpoint.head === head && (previous.checkpoint.branch ?? "") === branch && previous.trees.index === trees.index && previous.trees.work === trees.work)
      return { checkpoint: previous.checkpoint, file: "", trees, reused: true, screened, ...kept && { kept } }
    // A returning device needs a comparison only. Never bundle local changes just to refuse a replacement.
    if (previous?.verifyOnly) throw new MoveCheckpointError("mismatch", "The worktree changed while the Thread was away.")
    if (screening.base !== undefined) for (const tree of new Set([trees.index, trees.work])) await portableTree(git, checkout, tree, store.env)
    const indexCommit = await commitIn(git, store, trees.index, head, "index")
    const workCommit = await commitIn(git, store, trees.work, head, "work")
    return { ...await writeCheckpoint(git, checkout, store, folder, { head, index: indexCommit, work: workCommit, ...branch && { branch } }, maxBytes, false, screening.base), trees, screened, ...kept && { kept } }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A kept copy may only have tree IDs locally. A previously applied checkout has its commits here. */
type CheckoutState = Pick<MoveCheckpoint, "head" | "branch" | "index" | "work">
export type BeforeReplacement = { checkpoint: CheckoutState; created?: CreatedCheckout; repoRoot?: string; origin?: string; trees?: CheckpointTrees; like?: MoveCheckpoint }

/** Local evidence only. A Git directory name can be reused after a worktree is removed. */
export const CreatedCheckoutSchema = z.lazy(() => z.object({ gitDir: z.string(), head: z.string(), identity: z.string().optional() }))
export type CreatedCheckout = z.infer<typeof CreatedCheckoutSchema>

async function directoryIdentity(gitDir: string): Promise<string> {
  const entry = await lstat(gitDir, { bigint: true })
  if (!entry.isDirectory()) throw new MoveCheckpointError("mismatch", "The original Git directory is missing.")
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`
}

/** Reserve a new path and name the exact commit before Git writes any files.
 * Never adopt a folder that appeared after the destination chose its name.
 * `mark`: Git records the worktree locked under these words before it writes a file of it, so one left by a host that
 * stopped, or one whose files wouldn't go after a hook failed, is known for Mako's own (`markedWorktrees`) until the caller unlocks it. */
export async function createMoveWorktree(git: Git, repoRoot: string, path: string, { peer = false, mark }: { peer?: boolean; mark?: string } = {}): Promise<CreatedCheckout> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await mkdir(path, { mode: 0o700 })
  let head = await run(git, { cwd: repoRoot, args: ["rev-parse", "--verify", "--quiet", "HEAD"], codes: [0, 1] })
  if (!head && peer) {
    // An offline move starts with an unborn repository. Anchor only this detached worktree,
    // leaving the main checkout and every named ref alone.
    const tree = await run(git, { cwd: repoRoot, args: ["mktree"], input: Buffer.alloc(0) })
    head = await run(git, { cwd: repoRoot, args: ["commit-tree", tree, "-m", "Empty device checkout"], env: FIXED })
  }
  if (!head) throw new MoveCheckpointError("no-commits", "Choose a checkout with a commit before moving.")
  // A move with Fins makes several of these at once, and an `add` fails when it reads another's record half written.
  // Added without files it takes the repository's turn (`Git.run`), so no two overlap; the files come after it.
  await git.output(repoRoot, ["worktree", "add", "--quiet", "--no-checkout", ...mark === undefined ? [] : ["--lock", "--reason", mark], "--detach", path, head])
  try {
    await fillWorktree(git, path)
  } catch (error) {
    // Nobody knows of this folder yet, so nobody else would take it away; one that stays keeps its mark, for the next try.
    await takeAway(git, repoRoot, path).catch((left: Error) => hostWarn("worktrees", "a worktree whose files couldn't be written isn't taken away yet", { marked: mark !== undefined, error: left.message }))
    throw error
  }
  const gitDir = await git.output(path, ["rev-parse", "--absolute-git-dir"])
  return { gitDir, head, identity: await directoryIdentity(gitDir) }
}

/**
 * Takes away a worktree of Mako's own that nobody has used. Its files go first: Git forgets a worktree it couldn't delete
 * whole, its mark too, and nothing would find what's left. Forced twice, as Git asks for a locked one.
 */
async function takeAway(git: Git, repoRoot: string, path: string): Promise<void> {
  for (const name of await readdir(path)) if (name !== ".git") await removeTree(join(path, name), { force: true })
  await git.output(repoRoot, ["worktree", "remove", "--force", "--force", path])
}

export function initialCheckout(created: CreatedCheckout): BeforeReplacement {
  const { head } = created
  return { created, checkpoint: { head, index: head, work: head } }
}

async function verifyCreatedCheckout(created: CreatedCheckout, index: string): Promise<void> {
  if (normalize(index) !== join(created.gitDir, "index") || !created.identity || created.identity !== await directoryIdentity(created.gitDir))
    throw new MoveCheckpointError("mismatch", "The worktree was replaced. Keep your local changes and try again.")
}

/** Read Git afresh. An independent clone can have the exact contents of the worktree that left. */
export async function verifyReturningWorktree(git: Git, checkout: string, repoRoot: string, origin?: string, created?: CreatedCheckout): Promise<void> {
  const changed = new MoveCheckpointError("mismatch", "Restore the original worktree before returning the Thread.")
  // The main checkout is found alongside the worktree, not after it: each is a Git process.
  const [work, main] = await Promise.all([locate(git, checkout), checkout === repoRoot ? undefined : locate(git, repoRoot)])
  if (!work || !sameFolder(work.root, checkout)) throw changed
  if (created) await verifyCreatedCheckout(created, join(work.gitDir, "index"))
  if (origin) {
    const remote = await git.output(checkout, ["config", "--local", "--get", "remote.origin.url"]).catch(() => "")
    if (githubRepositoryUrl(remote)?.toLowerCase() !== origin.toLowerCase()) throw changed
  }
  // A registered ordinary checkout has no separate worktree directory or backlink.
  if (checkout === repoRoot) {
    if (!sameFolder(work.gitDir, work.commonDir)) throw changed
    return
  }
  if (sameFolder(work.gitDir, work.commonDir)) throw changed
  const link = await readFile(join(work.gitDir, "gitdir"), "utf8").catch(() => "")
  if (!main || !sameFolder(main.root, repoRoot) || !sameFolder(main.commonDir, work.commonDir) ||
      !link || !sameFolder(resolve(work.gitDir, link.trimEnd()), join(checkout, ".git"))) throw changed
}

type Replacement = { before?: BeforeReplacement; merge?: MergeInput }
type ApplyOptions = Replacement & { replace?: boolean; peer?: boolean }
export type ProjectCheckpoint = { path: string; file: string; checkpoint: MoveCheckpoint; before: BeforeReplacement; merge?: MergeInput }

async function checkpointTrees(git: Git, checkout: string, checkpoint: CheckoutState): Promise<CheckpointTrees> {
  const [index, work] = (await run(git, { cwd: checkout, args: ["rev-parse", checkpoint.index + "^{tree}", checkpoint.work + "^{tree}"] })).split("\n")
  if (!index || !work) throw new MoveCheckpointError("mismatch", "Git could not verify the earlier checkout.")
  return { index, work }
}

/**
 * Applies a checkpoint to `checkout`, a clean clone of the same repository: HEAD, the branch, the index and the files
 * become the checkpoint's, then are read back. A bundle whose base the clone lacks (the remote lost a commit the
 * checkout had) is refused before anything changes; one that reads back otherwise throws `mismatch`.
 *
 * `replace`: the checkout isn't a clean clone but a person's own, a Thread's worktree coming back from the cloud,
 * whose state the caller kept first (a checkpoint of its own). Its base is fetched from its remote when the bundle
 * needs a commit it lacks. Only the files in the verified worktree are replaced. Ignored files stay local.
 */
export async function applyMoveCheckpoint(git: Git, checkout: string, file: string, checkpoint: MoveCheckpoint, options: ApplyOptions = {}): Promise<void> {
  const apply = await prepareMoveCheckpoint(git, checkout, file, checkpoint, options)
  await apply()
}

/** Verify the complete private bundle before a device releases its owner. */
export async function checkMoveBundle(git: Git, checkout: string, file: string, checkpoint: Pick<MoveCheckpoint, "sha256">, fetchMissing = false): Promise<void> {
  if ((await fileSha256(file)) !== checkpoint.sha256) throw new MoveCheckpointError("mismatch", "The checkpoint's bytes aren't the ones it names.")
  const verify = () => git.run({ cwd: checkout, args: ["bundle", "verify", "--quiet", file], codes: [0, 1], timeoutMs: TIMEOUT_MS })
  let verified = await verify()
  if (verified.code !== 0 && fetchMissing) {
    // The cloud's clone may stand on newer commits of the remote than this checkout has seen.
    await run(git, { cwd: checkout, args: ["fetch", "--quiet", "--no-tags", "origin"] })
    verified = await verify()
  }
  if (verified.code !== 0) throw new MoveCheckpointError("missing-base", `This clone lacks a commit the checkpoint builds on: ${verified.stderr.trim().split("\n").at(-1) ?? "Git refused the bundle"}`)
}

/**
 * The checkpoint a bundle holds, for a caller that knows it only by its hash. Its objects are kept in `checkout`'s
 * repository, whose clone must have what the bundle builds on; no file, index or ref changes. A bundle names no branch.
 */
export async function bundledCheckpoint(git: Git, checkout: string, file: string, sha256: string): Promise<MoveCheckpoint> {
  await checkMoveBundle(git, checkout, file, { sha256 }, true)
  const refs = new Map((await run(git, { cwd: checkout, args: ["bundle", "unbundle", file] })).split("\n").map((line): [string, string] => {
    const [commit = "", ref = ""] = line.split(" ")
    return [ref, commit]
  }))
  const [index, work] = [refs.get(REFS.index), refs.get(REFS.work)]
  if (!index || !work) throw new MoveCheckpointError("mismatch", "The bundle doesn't name the checkpoint's index and files.")
  const head = await run(git, { cwd: checkout, args: ["rev-parse", `${index}^`] })
  return MoveCheckpointSchema.parse({ version: 1, sha256, bytes: (await stat(file)).size, head, index, work })
}

/**
 * Import the objects without touching the working tree, index or any refs. A project can discard this bundle
 * before downloading the next and wait for every import to succeed before applying the first.
 */
export async function prepareMoveCheckpoint(git: Git, checkout: string, file: string, checkpoint: MoveCheckpoint, options: ApplyOptions = {}): Promise<PreparedCheckpoint> {
  const before = options.before
  if (before?.repoRoot) await verifyReturningWorktree(git, checkout, before.repoRoot, before.origin)
  await checkMoveBundle(git, checkout, file, checkpoint, !options.peer && options.replace)
  const refs = (await run(git, { cwd: checkout, args: ["bundle", "unbundle", file] })).split("\n")
  // A HEAD already on the remote can be excluded by the sender. The two synthetic commits must be present.
  if (!refs.includes(checkpoint.index + " " + REFS.index) || !refs.includes(checkpoint.work + " " + REFS.work))
    throw new MoveCheckpointError("mismatch", "The bundle doesn't name the checkpoint's index and files.")
  const parents = await run(git, { cwd: checkout, args: ["rev-parse", checkpoint.index + "^", checkpoint.work + "^"] })
  if (parents !== checkpoint.head + "\n" + checkpoint.head)
    throw new MoveCheckpointError("mismatch", "The bundle's index and files aren't based on the expected HEAD.")
  if (checkpoint.branch && await run(git, { cwd: checkout, args: ["check-ref-format", "--branch", checkpoint.branch] }) !== checkpoint.branch)
    throw new MoveCheckpointError("mismatch", "The checkpoint must name its branch directly.")
  if (options.peer) for (const tree of [checkpoint.index, checkpoint.work]) await portableTree(git, checkout, tree)
  const trees = before && (before.trees ?? await checkpointTrees(git, checkout, before.checkpoint))
  const like = before?.like ?? (before?.trees ? undefined : before?.checkpoint)
  let merge: ReturnMerge | undefined
  let expected: string | undefined
  const inspect = async (apply: boolean) => {
    const scratch = await mkdtemp(join(tmpdir(), "mako-replace-"))
    try {
      const store = await privateStore(git, checkout, scratch)
      if (before?.created) await verifyCreatedCheckout(before.created, store.index)
      if (before?.repoRoot) await verifyReturningWorktree(git, checkout, before.repoRoot, before.origin)
      const env = { ...store.env, GIT_INDEX_FILE: join(scratch, "work") }
      const read = (...args: string[]) => run(git, { cwd: checkout, args, env })
      const head = await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", "HEAD"], codes: [0, 1] })
      const branch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--quiet", "HEAD"], codes: [0, 1] })
      const ref = checkpoint.branch && "refs/heads/" + checkpoint.branch
      const tip = ref === branch ? head : ref && await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", ref], codes: [0, 1] })
      if (ref && branch !== ref && tip && (await read("worktree", "list", "--porcelain", "-z")).split("\0").includes("branch " + ref))
        throw new MoveCheckpointError("mismatch", "The incoming branch is open in another worktree. Close that worktree first.")

      // The temporary index owns exactly what was visible before the switch, including the old
      // checkpoint's untracked files. Never run clean under the incoming checkout's ignore rules.
      const copy = join(scratch, "index")
      if (await present(store.index)) {
        await copyGitIndex(store.index, copy)
        await copyGitIndex(copy, env.GIT_INDEX_FILE)
      }
      const index = await run(git, { cwd: checkout, args: ["write-tree"], env: { ...env, GIT_INDEX_FILE: copy } })
      await read("add", "--all", "--", ".")
      if (like) await addIgnoredOf(git, checkout, like, env)
      const work = await readShared(git, checkout, env, await read("write-tree"), { ...like && { like: like.work }, index: { at: store.index, tree: index } })
      if (!options.replace && (work !== index || head && await present(store.index) && index !== await read("rev-parse", "HEAD^{tree}")))
        throw new MoveCheckpointError("mismatch", "The new checkout already has local changes. Save them elsewhere before retrying.")
      // The first inspection is already after an import. It cannot authorize replacing an
      // edit made after the copy was kept. Compare in this pass, using the exact index Git will use.
      const identity = JSON.stringify([head, branch, tip, index, work])
      const saved = before?.checkpoint
      const changed = saved && trees && (saved.head !== head || (saved.branch ? "refs/heads/" + saved.branch : "") !== branch || trees.index !== index || trees.work !== work)
      if (changed || expected && expected !== identity)
        throw new MoveCheckpointError("mismatch", "The checkout changed while preparing the move. Save your local changes and try again.")
      if (before?.origin && ref && branch !== ref && tip && tip !== checkpoint.head)
        throw new MoveCheckpointError("mismatch", "The incoming branch already exists here. Rename it before trying again.")
      expected = identity
      if (options.merge && !merge) {
        merge = await planReturnMerge(git, checkout, store, { ...options.merge, theirs: checkpoint })
      }
      // A name Windows can't hold stops the write here, unless this checkout has it already and lives with it.
      if (windowsStyle(checkout)) for (const tree of new Set([checkpoint.index, checkpoint.work, ...merge ? [merge.tree] : []])) await windowsTree(git, checkout, tree, [index, work], [checkpoint.index, checkpoint.work], env)
      const target = merge ? { ...checkpoint, work: merge.tree } : checkpoint
      const lay = { work: target.work, committed: [checkpoint.head, checkpoint.index] }
      await keepShared(git, checkout, checkpoint, env, () => checkShared(git, checkout, env, work, lay))
      await protectLocalFiles(read, work, target)
      if (!apply) return

      // Use a private detached HEAD for the one worktree update. Git itself rechecks tracked
      // edits and untracked obstructions, even ignored ones. Neither intermediate tree (HEAD
      // or the staging area) ever lands on disk. Share the repository's checkout settings.
      const laid = await keepShared(git, checkout, checkpoint, env, () => layShared(git, checkout, env, join(scratch, "incoming"), work, { ...lay, index: checkpoint.index }))
      const prior = await commitIn(git, store, laid.from, head || checkpoint.head, "work")
      const next = merge || laid.to !== target.work ? await commitIn(git, store, laid.to, checkpoint.head, "work") : checkpoint.work
      const common = await read("rev-parse", "--path-format=absolute", "--git-common-dir")
      await writeFile(join(store.carry, "commondir"), common + "\n")
      await writeFile(join(store.carry, "HEAD"), prior + "\n")
      const repository = await git.openRepository(checkout)
      if (!repository || join(repository.gitDir, "index") !== normalize(store.index))
        throw new MoveCheckpointError("mismatch", "The worktree changed. Keep your local changes and try again.")
      // Stage beside the real index so publication is one rename, even with scratch
      // on a separate disk. Keep Git writers excluded from the comparison through publication.
      const prepared = join(repository.gitDir, `mako-index-${randomUUID()}`)
      try {
        // Keep Git's stat cache for unchanged files instead of rehashing the entire checkout.
        if (await present(copy)) await copyGitIndex(copy, prepared)
        await run(git, { cwd: checkout, args: ["read-tree", "--reset", checkpoint.index], env: { ...env, GIT_INDEX_FILE: prepared } })
        await repository.withLockedIndex(async () => {
          const write = (...args: string[]) => run(git, { cwd: checkout, args })
          const currentHead = await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], codes: [0, 1] })
          const currentBranch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--quiet", "HEAD"], codes: [0, 1] })
          const staged = await git.run({ cwd: checkout, args: ["diff-index", "--cached", "--quiet", index, "--"], env: store.env, codes: [0, 1], timeoutMs: TIMEOUT_MS })
          if (head !== currentHead || branch !== currentBranch || staged.code !== 0) throw new MoveCheckpointError("mismatch", "The branch or staging area changed during checkout. Save your local changes and try again.")
          if (before?.repoRoot) await verifyReturningWorktree(git, checkout, before.repoRoot, before.origin)
          const names = laid.laid && await beginLay(git, checkout, store.index, laid.laid)
          try {
            await run(git, {
              cwd: checkout, env: { ...env, GIT_DIR: store.carry, GIT_WORK_TREE: checkout },
              args: ["-c", "core.hooksPath=" + join(scratch, "hooks"), "checkout", "--quiet", "--no-overwrite-ignore", "--no-recurse-submodules", "--detach", next],
            })
          } catch (error) {
            await names?.undo()
            throw error
          }
          if (ref) {
            await write("update-ref", ref, checkpoint.head, tip || "")
            if (branch !== ref) await write("symbolic-ref", "HEAD", ref)
          } else await write("update-ref", "--no-deref", "HEAD", checkpoint.head, head)
          await names?.keep(prepared)
          await rename(prepared, store.index)
        })
      } finally {
        await rm(prepared, { force: true })
      }
      if (checkpoint.branch) await trackPushed(git, checkout, checkpoint.branch)
      await verifyMoveCheckpoint(git, checkout, target, before?.created)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  const check = () => inspect(false)
  await check()
  return Object.assign(() => inspect(true), { check, merge })
}

type PreparedCheckpoint = { (): Promise<void>; check(): Promise<void>; merge?: ReturnMerge }

/** Prepare a downloaded project before any member changes. Each write checks its own files again. */
export async function prepareProjectCheckpoints(git: Git, members: readonly ProjectCheckpoint[]): Promise<Map<string, PreparedCheckpoint>> {
  const pending = new Map<string, PreparedCheckpoint>()
  for (const { path, file, checkpoint, before, merge } of members) {
    if (pending.has(path)) throw new MoveCheckpointError("mismatch", "A checkout was named twice. Choose separate repository folders.")
    pending.set(path, await prepareMoveCheckpoint(git, path, file, checkpoint, { replace: true, before, merge }))
  }
  if (pending.size > 1) for (const apply of pending.values()) await apply.check()
  return pending
}

/**
 * After staging the visible files, every remaining path belongs to the device. List directory
 * roots without exclusions so Git stops at an untracked directory, even a huge ignored install.
 * Refuse both directions of a file/directory collision and changes to applicable ignore rules.
 */
async function protectLocalFiles(read: (...args: string[]) => Promise<string>, work: string, incoming: CheckoutState, purpose: "replace" | "verify" | "discard" = "replace"): Promise<void> {
  const local = await read("ls-files", "--others", "--directory", "-z")
  if (!local) return
  // Discard removes everything. A fresh verification may tolerate only ignored
  // extras. During replacement the staged tree already accounts for visible files.
  if (purpose === "discard" || purpose === "verify" && await read("ls-files", "--others", "--directory", "--no-empty-directory", "--exclude-standard", "-z"))
    throw unexpectedFiles()
  const normalize = (path: string) => path.normalize("NFC").toLowerCase()
  const files = new Set<string>(), parents = new Set<string>()
  for (const entry of local.split("\0")) {
    if (!entry) continue
    let path = normalize(entry.replace(/\/$/, ""))
    files.add(path)
    while (path.includes("/")) {
      path = path.slice(0, path.lastIndexOf("/"))
      parents.add(path)
    }
  }
  for (const tree of new Set([incoming.head, incoming.index, incoming.work])) {
    if (work === tree) continue
    const changes = (await read("diff-tree", "-r", "-z", "--name-status", "--no-renames", work, tree)).split("\0")
    for (let i = 0; i + 1 < changes.length; i += 2) {
      let path = normalize(changes[i + 1]!)
      const rules = tree === incoming.work && (path === ".gitignore" || path.endsWith("/.gitignore") && parents.has(path.slice(0, path.lastIndexOf("/"))))
      if (!rules && changes[i] === "D") continue
      if (!rules && !parents.has(path)) {
        while (!files.has(path) && path.includes("/")) path = path.slice(0, path.lastIndexOf("/"))
        if (!files.has(path)) continue
      }
      throw new MoveCheckpointError("mismatch", "The incoming checkout could overwrite or expose local files. Move the affected files aside and try again.")
    }
  }
}

/**
 * A branch the checkpoint made here that tracks nothing tracks what the device's does: its own on the remote, else the
 * remote's default branch, which a Thread's branch is cut from. So the commits the checkpoint carried read as commits
 * not yet pushed (`ahead`), and a push or a pull request from here goes from them, with their messages and authors. A
 * branch that already tracks one keeps it.
 */
async function trackPushed(git: Git, checkout: string, branch: string): Promise<void> {
  const tracked = await git.run({ cwd: checkout, args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${branch}@{upstream}`], codes: [0, 128], timeoutMs: TIMEOUT_MS })
  if (tracked.code === 0) return
  const own = await git.run({ cwd: checkout, args: ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], codes: [0, 1], timeoutMs: TIMEOUT_MS })
  const base = own.code === 0 ? `origin/${branch}` : await run(git, { cwd: checkout, args: ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], codes: [0, 1] })
  if (base) await run(git, { cwd: checkout, args: ["branch", "--quiet", `--set-upstream-to=${base}`, branch] })
}

function unexpectedFiles() {
  return new MoveCheckpointError("mismatch", "The new worktree contains local files. Save them elsewhere before retrying.")
}

/** Compare a new worktree without adding local bytes to Git. A whole ignored
 * install counts as one path. This works with the real index locked too. */
async function verifyFresh(git: Git, cwd: string, expected: CheckoutState, created: CreatedCheckout, discard: boolean): Promise<void> {
  const [index, head] = (await run(git, { cwd, args: ["rev-parse", "--path-format=absolute", "--git-path", "index", "HEAD"] })).split("\n")
  if (!index) throw new MoveCheckpointError("mismatch", "The original index is missing.")
  await verifyCreatedCheckout(created, index)
  const branch = await run(git, { cwd, args: ["symbolic-ref", "--quiet", "HEAD"], codes: [0, 1] })
  if (head !== expected.head || branch !== (expected.branch ? "refs/heads/" + expected.branch : ""))
    throw new MoveCheckpointError("mismatch", "The worktree or branch changed.")
  const scratch = await mkdtemp(join(tmpdir(), "mako-verify-"))
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index"), GIT_OPTIONAL_LOCKS: "0" }
    const staged = await git.run({ cwd, args: ["diff-index", "--cached", "--quiet", expected.index, "--"], codes: [0, 1] })
    if (staged.code) throw new MoveCheckpointError("mismatch", "The staging area changed.")
    // Never trust a user's cached stat or assume-unchanged flag to authorize removal.
    if (!discard) await copyGitIndex(index, env.GIT_INDEX_FILE)
    await run(git, { cwd, args: ["read-tree", "--reset", expected.work], env })
    const changed = await git.run({ cwd, args: ["-c", "core.fsmonitor=false", "diff", "--quiet", "--no-ext-diff", expected.work, "--", ".", ...await withoutShared(git, cwd, expected.work)], env, codes: [0, 1], timeoutMs: TIMEOUT_MS })
    if (changed.code || !await holdsShared(git, cwd, env, { work: expected.work, committed: [expected.head, expected.index] })) throw unexpectedFiles()
    await protectLocalFiles((...args) => run(git, { cwd, args, env }), expected.work, expected, discard ? "discard" : "verify")
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * Whether a worktree Mako was still making holds nothing but what Mako was putting there: its commit and staging area
 * are one of `states`', and so is every file, whichever of them it was on its way from or to. A file not written yet
 * takes nothing away from that. Throws for anything else, ignored files included.
 */
export async function verifyOnlyFrom(git: Git, cwd: string, states: readonly CheckoutState[]): Promise<void> {
  const [index, head] = (await run(git, { cwd, args: ["rev-parse", "--path-format=absolute", "--git-path", "index", "HEAD"] })).split("\n")
  if (!index || !states.some((state) => state.head === head)) throw new MoveCheckpointError("mismatch", "The worktree or branch changed.")
  // One whose objects never came down was never being laid.
  const known: CheckoutState[] = []
  for (const state of states) if (await git.succeeds(cwd, ["cat-file", "-e", `${state.work}^{tree}`])) known.push(state)
  const staged = await present(index)
    ? await Promise.all(known.map((state) => git.run({ cwd, args: ["diff-index", "--cached", "--quiet", state.index, "--"], codes: [0, 1] })))
    : []
  if (staged.length && staged.every((each) => each.code !== 0)) throw new MoveCheckpointError("mismatch", "The staging area changed.")
  const scratch = await mkdtemp(join(tmpdir(), "mako-verify-"))
  try {
    let foreign: Set<string> | undefined
    for (const [at, state] of known.entries()) {
      const env = { GIT_INDEX_FILE: join(scratch, `index-${at}`), GIT_OPTIONAL_LOCKS: "0" }
      await run(git, { cwd, args: ["read-tree", state.work], env })
      const changed = await run(git, { cwd, args: ["-c", "diff.autoRefreshIndex=true", "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--diff-filter=d", state.work, "--", "."], env })
      const others = await run(git, { cwd, args: ["ls-files", "--others", "-z"], env })
      const differs = new Set([...changed.split("\0"), ...others.split("\0")].filter(Boolean))
      foreign = foreign ? new Set([...foreign].filter((path) => differs.has(path))) : differs
    }
    if (!foreign || foreign.size) throw unexpectedFiles()
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Whether `checkout` reads as the checkpoint: HEAD, the index's tree and the files' tree. Throws `mismatch` if not. */
export async function verifyMoveCheckpoint(git: Git, checkout: string, checkpoint: CheckoutState, created?: CreatedCheckout, options: { discard?: true } = {}): Promise<void> {
  if (created) return verifyFresh(git, checkout, checkpoint, created, !!options.discard)
  const head = await run(git, { cwd: checkout, args: ["rev-parse", "HEAD"] })
  const { index: indexTree, work: workTree } = await checkpointTrees(git, checkout, checkpoint)
  const index = await run(git, { cwd: checkout, args: ["write-tree"] })
  const scratch = await mkdtemp(join(tmpdir(), "mako-verify-"))
  let files: string
  let kept: boolean
  try {
    const at = { GIT_INDEX_FILE: join(scratch, "index") }
    // From a copy of the checkout's index, which knows each file's stat: an index read fresh from HEAD knows none, and
    // `add` then hashes every file of the checkout (seconds in a large one, on the hand-over's path both ways).
    const own = (await run(git, { cwd: checkout, args: ["rev-parse", "--path-format=absolute", "--git-path", "index"] }))
    const indexed = await present(own)
    if (indexed) await copyGitIndex(own, at.GIT_INDEX_FILE)
    await run(git, { cwd: checkout, args: ["read-tree", ...indexed ? ["--reset"] : [], "HEAD"], env: at })
    await run(git, { cwd: checkout, args: ["add", "--all", "--", "."], env: at })
    // What the checkpoint carries that this checkout ignores is still the checkpoint's: read as it lies.
    await addIgnoredOf(git, checkout, checkpoint, at)
    files = await readShared(git, checkout, at, await run(git, { cwd: checkout, args: ["write-tree"], env: at }), { like: workTree, index: { at: own, tree: indexTree } })
    kept = await holdsShared(git, checkout, at, { work: workTree, committed: [checkpoint.head, indexTree] })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  const branch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--short", "--quiet", "HEAD"], codes: [0, 1] })
  const off = [
    head !== checkpoint.head && "HEAD",
    (branch || undefined) !== checkpoint.branch && "the branch",
    index !== indexTree && "the index",
    (files !== workTree || !kept) && "the files",
  ].filter(Boolean)
  if (off.length) throw new MoveCheckpointError("mismatch", `The checkout doesn't read as the checkpoint: ${off.join(", ")} differ.`)
}
