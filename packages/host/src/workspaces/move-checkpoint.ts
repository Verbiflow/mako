import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Git, RunOptions } from "@mako/git"
import { MOVE_CHECKPOINT_MAX_BYTES, MoveCheckpointSchema, type MoveCheckpoint } from "@mako/protocol/moves"
import { copyGitIndex } from "./index-copy.js"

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
  constructor(kind: MoveCheckpointError["kind"], message: string) {
    super(message)
    this.name = "MoveCheckpointError"
    this.kind = kind
  }
}

const REFS = { head: "refs/mako/head", index: "refs/mako/index", work: "refs/mako/work" } as const
const ARRIVED = "refs/mako/arrived"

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
  return result.stdout.toString("utf8").trim()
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
export type CapturedBefore = { checkpoint: MoveCheckpoint; trees: CheckpointTrees }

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
export async function writeCheckpoint(git: Git, checkout: string, store: PrivateStore, folder: string, commits: { head: string; index: string; work: string; branch?: string }, maxBytes: number, background = false): Promise<{ checkpoint: MoveCheckpoint; file: string }> {
  const { carry, env } = store
  for (const [ref, value] of [[REFS.head, commits.head], [REFS.index, commits.index], [REFS.work, commits.work]] as const)
    await run(git, { cwd: carry, args: ["update-ref", ref, value], env, background })
  const remote = (await run(git, { cwd: checkout, args: ["for-each-ref", "--format=%(objectname)", "refs/remotes"], background })).split("\n").filter(Boolean)
  const file = join(folder, "checkpoint.bundle")
  const revisions = [REFS.head, REFS.index, REFS.work, ...[...new Set(remote)].map((tip) => `^${tip}`)].join("\n") + "\n"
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
async function addIgnoredOf(git: Git, checkout: string, like: MoveCheckpoint, env: Record<string, string>): Promise<void> {
  const carried = await git.run({ cwd: checkout, args: ["diff", "--name-only", "--no-renames", "-z", "--diff-filter=AM", like.head, like.work], env, timeoutMs: TIMEOUT_MS, codes: [0, 128] })
  if (carried.code !== 0) return
  const paths = carried.stdout.toString("utf8").split("\0").filter(Boolean)
  if (!paths.length) return
  const ignored = await git.run({ cwd: checkout, args: ["check-ignore", "-z", "--stdin"], input: `${paths.join("\0")}\0`, env, timeoutMs: TIMEOUT_MS, codes: [0, 1] })
  const hidden = ignored.stdout.toString("utf8").split("\0").filter((path) => path && existsSync(join(checkout, path)))
  if (!hidden.length) return
  await run(git, { cwd: checkout, args: ["add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${hidden.join("\0")}\0`, env })
}

/** A blob of the files' tree that isn't HEAD's, by path and object ID, for a capture's `screen`. */
export type ScreenedBlob = { path: string; blob: string }

/**
 * What a capture asks of its caller before it writes anything: `skip`, pathspecs never staged in the files' tree
 * (`:(exclude,glob)**\/node_modules/**`), which Git then never reads or hashes; `screen`, handed each blob the files'
 * tree adds or changes over HEAD and a reader of their contents up to a size, answers the paths that stay out after all.
 */
export type CaptureScreen = {
  skip?: readonly string[]
  screen?: (blobs: readonly ScreenedBlob[], read: (blobs: readonly string[], maxBytes: number) => Promise<Map<string, Buffer>>) => Promise<readonly string[]>
}

/**
 * The contents of `blobs` no larger than `maxBytes`, by object ID, in two Git calls: their sizes, then the ones under
 * the cap. One that isn't a blob, or is past the cap, isn't in the answer.
 */
export async function readBlobs(git: Git, cwd: string, env: Record<string, string> | undefined, blobs: readonly string[], maxBytes: number): Promise<Map<string, Buffer>> {
  const read = new Map<string, Buffer>()
  if (!blobs.length) return read
  const sized = await git.run({ cwd, args: ["cat-file", "--batch-check"], input: `${blobs.join("\n")}\n`, ...env && { env }, timeoutMs: TIMEOUT_MS, read: true })
  const small: string[] = []
  let total = 0
  for (const line of sized.stdout.toString("utf8").split("\n")) {
    const [id, type, size] = line.split(" ")
    if (id && type === "blob" && Number(size) <= maxBytes) {
      small.push(id)
      total += Number(size)
    }
  }
  if (!small.length) return read
  const out = (await git.run({ cwd, args: ["cat-file", "--batch"], input: `${small.join("\n")}\n`, ...env && { env }, timeoutMs: TIMEOUT_MS, read: true, maxBytes: total + small.length * 128 })).stdout
  // `--batch` answers "<id> blob <size>\n<bytes>\n" for each, in order.
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(0x0a, at)
    if (end < 0) break
    const [id, , size] = out.subarray(at, end).toString("utf8").split(" ")
    const bytes = Number(size)
    read.set(id!, out.subarray(end + 1, end + 1 + bytes))
    at = end + 1 + bytes + 1
  }
  return read
}

/**
 * Captures `checkout` into `<folder>/checkpoint.bundle`, `folder` being a directory the caller owns and removes. A
 * repository with no commits, or an index with conflicts, is refused with the reason; so is a bundle past the limit.
 * `like`: the checkpoint this capture is weighed against (one laid here), whose files this checkout ignores count too.
 * `previous`: an earlier capture of it, which stands when nothing changed since (`reused`, with no bundle written).
 * `ignored`: ignored paths of the checkout carried in its files all the same.
 */
export async function captureMoveCheckpoint(git: Git, checkout: string, folder: string, maxBytes = MOVE_CHECKPOINT_MAX_BYTES, like?: MoveCheckpoint, previous?: CapturedBefore, ignored: readonly string[] = [], leave: readonly string[] = [], screening: CaptureScreen = {}): Promise<{ checkpoint: MoveCheckpoint; file: string; trees: CheckpointTrees; reused?: true; screened: readonly string[] }> {
  const head = await run(git, { cwd: checkout, args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], codes: [0, 1] })
  if (!head) throw new MoveCheckpointError("no-commits", "This checkout has no commits yet, so there's nothing to start a clone from.")
  const branch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--short", "--quiet", "HEAD"], codes: [0, 1] })
  const scratch = await mkdtemp(join(folder, "capture-"))
  try {
    const store = await privateStore(git, checkout, scratch)
    const { index } = store
    const tree = async (indexFile: string, stage: boolean): Promise<string> => {
      const at = { ...store.env, GIT_INDEX_FILE: indexFile }
      // A checkout with no index yet reads as HEAD.
      if (existsSync(index)) await copyGitIndex(index, indexFile)
      else await run(git, { cwd: checkout, args: ["read-tree", head], env: at })
      if (stage) {
        await run(git, { cwd: checkout, args: ["add", "--all", "--", ".", ...screening.skip ?? []], env: at })
        if (like) await addIgnoredOf(git, checkout, like, at)
        // Ignored files only this checkout holds, carried too where the caller names them (a cold Thread's worktree
        // going to the account): what isn't made again goes with it, whatever Git ignores.
        if (ignored.length) await run(git, { cwd: checkout, args: ["add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${ignored.join("\0")}\0`, env: at })
        // Paths that stay on this device whatever Git says of them (a cloud checkpoint's secrets and large files), held at
        // HEAD's version, or out, in the files' tree.
        if (leave.length) await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${leave.join("\0")}\0`, env: at })
        // What the person staged in a skipped folder doesn't go either.
        if (screening.skip?.length) await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${screening.skip.map((each) => each.replace(":(exclude,", ":(")).join("\0")}\0`, env: at })
      }
      const written = await git.run({ cwd: checkout, args: ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "write-tree"], env: at, timeoutMs: TIMEOUT_MS, codes: [0, 128] })
      if (written.code !== 0) throw new MoveCheckpointError("conflicts", "This checkout has conflicts to resolve first: Git can't record an index with unmerged files.")
      return written.stdout.toString("utf8").trim()
    }
    const trees = { index: await tree(join(scratch, "index"), false), work: await tree(join(scratch, "work"), true) }
    // The files' tree, screened: each blob it adds or changes over HEAD is the caller's to keep out, from the copied
    // index the tree was written from, so nothing of the checkout is read again.
    let screened: readonly string[] = []
    if (screening.screen) {
      const added = await run(git, { cwd: checkout, args: ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=AMT", head, trees.work], env: store.env })
      const fields = added.split("\0")
      const blobs: ScreenedBlob[] = []
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const [, mode, , blob] = fields[i]!.split(" ")
        if (mode?.startsWith("100") && blob) blobs.push({ path: fields[i + 1]!, blob })
      }
      screened = blobs.length ? await screening.screen(blobs, (ids, max) => readBlobs(git, checkout, store.env, ids, max)) : []
      if (screened.length) {
        const at = { ...store.env, GIT_INDEX_FILE: join(scratch, "work") }
        await run(git, { cwd: checkout, args: ["reset", "--quiet", head, "--pathspec-from-file=-", "--pathspec-file-nul"], input: `${screened.join("\0")}\0`, env: { ...at, GIT_LITERAL_PATHSPECS: "1" } })
        trees.work = await run(git, { cwd: checkout, args: ["write-tree"], env: at })
      }
    }
    // Nothing changed since `previous`: its checkpoint stands, and no commits, refs or bundle are made again (no `file`).
    if (previous && previous.checkpoint.head === head && (previous.checkpoint.branch ?? "") === branch && previous.trees.index === trees.index && previous.trees.work === trees.work)
      return { checkpoint: previous.checkpoint, file: "", trees, reused: true, screened }
    const indexCommit = await commitIn(git, store, trees.index, head, "index")
    const workCommit = await commitIn(git, store, trees.work, head, "work")
    return { ...await writeCheckpoint(git, checkout, store, folder, { head, index: indexCommit, work: workCommit, ...branch && { branch } }, maxBytes), trees, screened }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * Applies a checkpoint to `checkout`, a clean clone of the same repository: HEAD, the branch, the index and the files
 * become the checkpoint's, then are read back. A bundle whose base the clone lacks (the remote lost a commit the
 * checkout had) is refused before anything changes; one that reads back otherwise throws `mismatch`.
 *
 * `replace`: the checkout isn't a clean clone but a person's own, a Thread's worktree coming back from the cloud,
 * whose state the caller kept first (a checkpoint of its own). Its base is fetched from its remote when the bundle
 * needs a commit it lacks, what's checked out is replaced whatever it held, and files Git doesn't track and doesn't
 * ignore are cleared, as the checkpoint's own are what stands; ignored files (installs, builds) stay.
 */
export async function applyMoveCheckpoint(git: Git, checkout: string, file: string, checkpoint: MoveCheckpoint, options: { replace?: boolean } = {}): Promise<void> {
  if ((await fileSha256(file)) !== checkpoint.sha256) throw new MoveCheckpointError("mismatch", "The checkpoint's bytes aren't the ones it names.")
  const verify = () => git.run({ cwd: checkout, args: ["bundle", "verify", "--quiet", file], codes: [0, 1], timeoutMs: TIMEOUT_MS })
  let verified = await verify()
  if (verified.code !== 0 && options.replace) {
    // The cloud's clone may stand on newer commits of the remote than this checkout has seen.
    await run(git, { cwd: checkout, args: ["fetch", "--quiet", "--no-tags", "origin"] })
    verified = await verify()
  }
  if (verified.code !== 0) throw new MoveCheckpointError("missing-base", `This clone lacks a commit the checkpoint builds on: ${verified.stderr.trim().split("\n").at(-1) ?? "Git refused the bundle"}`)
  await run(git, { cwd: checkout, args: ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", file, `refs/mako/*:${ARRIVED}/*`] })
  try {
    const force = options.replace ? ["--force"] : []
    await run(git, { cwd: checkout, args: checkpoint.branch ? ["checkout", "--quiet", ...force, "-B", checkpoint.branch, checkpoint.head] : ["checkout", "--quiet", ...force, "--detach", checkpoint.head] })
    if (options.replace) await run(git, { cwd: checkout, args: ["clean", "--quiet", "-d", "--force"] })
    // The files, then the index: what's staged stays staged, what isn't stays a change, untracked files stay untracked.
    await run(git, { cwd: checkout, args: ["read-tree", "-u", "--reset", checkpoint.work] })
    // `--reset`, which reads as `-m` without refusing: each entry whose file is the index's keeps the stat the line above
    // just took, so the checks after it and this checkout's next `git status` look at a file only where it differs,
    // rather than hashing every file again.
    await run(git, { cwd: checkout, args: ["read-tree", "--reset", checkpoint.index] })
    if (checkpoint.branch) await trackPushed(git, checkout, checkpoint.branch)
  } finally {
    for (const ref of Object.keys(REFS)) await run(git, { cwd: checkout, args: ["update-ref", "-d", `${ARRIVED}/${ref}`] }).catch(() => undefined)
  }
  await verifyMoveCheckpoint(git, checkout, checkpoint)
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

/** Whether `checkout` reads as the checkpoint: HEAD, the index's tree and the files' tree. Throws `mismatch` if not. */
export async function verifyMoveCheckpoint(git: Git, checkout: string, checkpoint: MoveCheckpoint): Promise<void> {
  const head = await run(git, { cwd: checkout, args: ["rev-parse", "HEAD"] })
  const [indexTree, workTree] = (await run(git, { cwd: checkout, args: ["rev-parse", `${checkpoint.index}^{tree}`, `${checkpoint.work}^{tree}`] })).split("\n")
  const index = await run(git, { cwd: checkout, args: ["write-tree"] })
  const scratch = await mkdtemp(join(tmpdir(), "mako-verify-"))
  let files: string
  try {
    const at = { GIT_INDEX_FILE: join(scratch, "index") }
    // From a copy of the checkout's index, which knows each file's stat: an index read fresh from HEAD knows none, and
    // `add` then hashes every file of the checkout (seconds in a large one, on the hand-over's path both ways).
    const own = (await run(git, { cwd: checkout, args: ["rev-parse", "--path-format=absolute", "--git-path", "index"] }))
    if (existsSync(own)) await copyGitIndex(own, at.GIT_INDEX_FILE)
    await run(git, { cwd: checkout, args: ["read-tree", ...existsSync(own) ? ["--reset"] : [], "HEAD"], env: at })
    await run(git, { cwd: checkout, args: ["add", "--all", "--", "."], env: at })
    // What the checkpoint carries that this checkout ignores is still the checkpoint's: read as it lies.
    await addIgnoredOf(git, checkout, checkpoint, at)
    files = await run(git, { cwd: checkout, args: ["write-tree"], env: at })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  const branch = await run(git, { cwd: checkout, args: ["symbolic-ref", "--short", "--quiet", "HEAD"], codes: [0, 1] })
  const off = [
    head !== checkpoint.head && "HEAD",
    (branch || undefined) !== checkpoint.branch && "the branch",
    index !== indexTree && "the index",
    files !== workTree && "the files",
  ].filter(Boolean)
  if (off.length) throw new MoveCheckpointError("mismatch", `The checkout doesn't read as the checkpoint: ${off.join(", ")} differ.`)
}
