import { createReadStream } from "node:fs"
import { lstat, readFile, readdir, rm } from "node:fs/promises"
import { delimiter, join } from "node:path"
import { z } from "zod"
import { fileStamp, gitFileText, personalGitConfigFiles, storedRef, type Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"

export interface SnapshotObjects {
  write?: string
  read?: string[]
}
const CaptureOwnerSchema = z.lazy(() => z.object({
  owner: z.literal("mako-checkpoint"),
  scope: z.string(),
  pid: z.number().int().positive(),
  state: z.enum(["preparing", "committed"]).default("preparing"),
}))

/**
 * A checkpoint folder's owner (`capture-owner.json`), awaited and whole: written beside it and renamed over it, so an
 * orphan sweep reading it meanwhile finds the one before or this one, never part of one.
 */
export async function writeOwner(directory: string, owner: z.input<typeof CaptureOwnerSchema>): Promise<void> {
  await writeFileAtomically(join(directory, "capture-owner.json"), JSON.stringify(owner), { mode: 0o600 })
}
export async function reclaimSnapshotOrphans(
  root: string,
  scope: string,
  known: ReadonlySet<string>
): Promise<number> {
  let retainedBytes = 0
  for (const id of await readdir(root)) {
    if (known.has(id) || !z.string().uuid().safeParse(id).success) continue
    const directory = join(root, id)
    const marker = join(directory, "capture-owner.json")
    let owner: z.infer<typeof CaptureOwnerSchema>
    try {
      const info = await lstat(marker)
      if (!info.isFile() || info.size > 8192)
        throw new Error("Invalid checkpoint ownership record")
      owner = CaptureOwnerSchema.parse(
        JSON.parse(await readFile(marker, "utf8"))
      )
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        continue
      throw error
    }
    if (owner.scope !== scope) continue
    if (owner.state === "committed") {
      retainedBytes += await snapshotPayloadBytes(directory)
      continue
    }
    try {
      process.kill(owner.pid, 0)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") {
        await rm(directory, { recursive: true, force: true })
        continue
      }
      throw error
    }
    retainedBytes += await snapshotPayloadBytes(directory)
  }
  return retainedBytes
}
/** Snapshot commits are Mako's; a private index and object store keep them out of the repository's own. */
type SnapshotEnvironment = {
  GIT_AUTHOR_NAME: string
  GIT_AUTHOR_EMAIL: string
  GIT_COMMITTER_NAME: string
  GIT_COMMITTER_EMAIL: string
  GIT_INDEX_FILE?: string
  GIT_OBJECT_DIRECTORY?: string
  GIT_ALTERNATE_OBJECT_DIRECTORIES?: string
}

function environment(
  index?: string,
  objects?: SnapshotObjects
): SnapshotEnvironment {
  return {
    GIT_AUTHOR_NAME: "Mako",
    GIT_AUTHOR_EMAIL: "mako@localhost",
    GIT_COMMITTER_NAME: "Mako",
    GIT_COMMITTER_EMAIL: "mako@localhost",
    GIT_INDEX_FILE: index || undefined,
    GIT_OBJECT_DIRECTORY: objects?.write || undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects?.read?.length
      ? objects.read.map((path) => JSON.stringify(path)).join(delimiter)
      : undefined,
  }
}
/**
 * For a checkpoint's `git add`: every blob it writes streams into one pack (Git's bulk check-in, for any file past
 * `core.bigFileThreshold`) instead of a loose file each. Loose writes were most of a capture: 1,300 changed files took
 * 630 to 1,580 ms to add loose and 150 to 300 ms into a pack, on the same loaded Mac. A file Git converts on its way in
 * (line endings, a clean filter) still goes the ordinary way; `sealSnapshotObjects` repacks either into one pack.
 */
export const STREAMED_BLOBS = ["-c", "core.bigFileThreshold=1"] as const
/** What one Git command of a checkpoint may print: a listing of every file of a large repository fits. */
const SNAPSHOT_OUTPUT_BYTES = 64 * 1024 * 1024

export async function snapshotGit(
  git: Git,
  cwd: string,
  args: string[],
  index?: string,
  input?: string,
  objects?: SnapshotObjects,
  /** A turn waits on this read (`RunOptions.urgent`). */
  urgent = false
): Promise<string> {
  const result = await git.run({
    cwd,
    args: ["-c", "core.fsmonitor=false", ...args],
    read: true,
    urgent,
    env: environment(index, objects),
    input,
    maxBytes: SNAPSHOT_OUTPUT_BYTES,
    timeoutMs: 30_000,
  })
  if (result.truncated) throw new Error(`git ${args[0] ?? ""} wrote more than 64 MB for a checkpoint`)
  return result.stdout.toString("utf8")
}
/**
 * What Git says of a checkout that only its configuration changes: asked once and kept (`WorkspaceSnapshots.facts`),
 * since a capture asked each of them again, a process apiece, and got the same answers.
 */
export interface CheckoutFacts {
  /** The repository's hash (`rev-parse --show-object-format`). */
  format: string
  /** Its object store (`--git-path objects`). */
  objects: string
  /** Its own ignore rules outside the working tree (`--git-path info/exclude`). */
  exclude: string
  /** `core.excludesFile`, empty when none is set. */
  excludesFile: string
  /** `core.sparseCheckout`. */
  sparse: boolean
}

export async function readCheckoutFacts(git: Git, cwd: string): Promise<CheckoutFacts> {
  const [located, excludesFile, sparse] = await Promise.all([
    snapshotGit(git, cwd, ["rev-parse", "--show-object-format", "--path-format=absolute", "--git-path", "objects", "--git-path", "info/exclude"]),
    snapshotGit(git, cwd, ["config", "--path", "--get", "core.excludesFile"]).then((path) => path.trim(), () => ""),
    snapshotGit(git, cwd, ["config", "--bool", "core.sparseCheckout"]).then((value) => value.trim() === "true", () => false),
  ])
  const [format, objects, exclude] = located.split("\n")
  if (!format || !objects || !exclude) throw new Error("Git didn't say where this checkout keeps its objects")
  return { format, objects, exclude, excludesFile, sparse }
}

/**
 * The configuration files `CheckoutFacts` are read from, each by its path, size and modification time: the
 * repository's, the checkout's own (`extensions.worktreeConfig`) and the person's. A file one of them includes isn't
 * followed.
 */
export async function checkoutFactsStamp(gitDir: string, commonDir: string): Promise<string> {
  return (await Promise.all([join(commonDir, "config"), join(gitDir, "config.worktree"), ...personalGitConfigFiles()].map(fileStamp))).join("\0")
}

const OBJECT_ID = /^[a-f0-9]{40,64}$/
/** Refs each checkout keeps for itself, in its own Git folder; every other ref is in the one they share. */
const OWN_REFS = /^refs\/(bisect|worktree|rewritten)\//

/**
 * HEAD as `symbolic-ref -q HEAD` and `rev-parse --verify HEAD` say it together (`<branch's ref, or "detached">:<commit,
 * or "unborn">`), read from the files Git keeps instead of by two processes: HEAD in the checkout's Git folder, then
 * the branch's commit where the repository stores it (`storedRef`). Undefined when the files can't say, and Git is
 * asked: a reftable repository, a branch that names another ref, a file that can't be read.
 */
export async function headFromFiles(gitDir: string, commonDir: string): Promise<string | undefined> {
  const head = await gitFileText(join(gitDir, "HEAD"))
  if (!head) return undefined
  if (OBJECT_ID.test(head)) return `detached:${head}`
  const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1]
  if (!ref || OWN_REFS.test(ref)) return undefined
  const commit = await storedRef(commonDir, ref)
  return commit === undefined ? undefined : `${ref}:${commit ?? "unborn"}`
}

export async function privateSnapshotObjects(
  git: Git,
  cwd: string,
  directory: string,
  facts: Pick<CheckoutFacts, "format" | "objects">,
  urgent = false
): Promise<SnapshotObjects> {
  await snapshotGit(git,cwd, [
    "init",
    "--bare",
    "--quiet",
    "--template=",
    `--object-format=${facts.format}`,
    join(directory, "git"),
  ], undefined, undefined, undefined, urgent)
  return { write: join(directory, "git", "objects"), read: [facts.objects] }
}
/**
 * Pack what a checkpoint commit reaches into its private store, leaving out
 * what `base` (the commit checked out, which the repository keeps while it is
 * HEAD) holds already, by its tree, since no checkpoint descends from it: a checkpoint of a large repository keeps only what
 * the turn's files and staging add. A rewind is refused once HEAD moves, so
 * no restore needs what the base held.
 */
export async function sealSnapshotObjects(
  git: Git,
  cwd: string,
  directory: string,
  commit: string,
  objects: SnapshotObjects,
  limit: number,
  base?: string
): Promise<void> {
  const ids = await snapshotGit(git,
    cwd,
    ["rev-list", "--objects", "--no-object-names", commit, ...(base ? ["--not", `${base}^{tree}`] : [])],
    undefined,
    undefined,
    objects
  )
  const sizes = await snapshotGit(git,
    cwd,
    ["cat-file", "--batch-check=%(objectsize)"],
    undefined,
    ids,
    objects
  )
  let bytes = 0
  for (const size of sizes.trim().split("\n")) {
    if (!/^\d+$/.test(size))
      throw new Error("A checkpoint object is unavailable")
    bytes += Number(size)
    if (bytes > limit)
      throw new Error(
        "The checkpoint exceeds its object storage limit. No workspace files were changed."
      )
  }
  const sealed = (await snapshotGit(git,
    cwd,
    [
      "pack-objects",
      "--revs",
      "--window=0",
      "--compression=3",
      join(directory, "git/objects/pack/pack"),
    ],
    undefined,
    base ? `${commit}\n^${base}^{tree}\n` : `${commit}\n`,
    objects
  )).trim()
  // The checkpoint keeps one pack: the one just written. Any other here is what `STREAMED_BLOBS` streamed as it was
  // taken, every object of which the sealed pack holds now if the commit reaches it.
  if (!/^[a-f0-9]{40,64}$/.test(sealed)) throw new Error("A checkpoint's pack wasn't written")
  for (const entry of await readdir(join(directory, "git/objects/pack"))) {
    if (entry.startsWith(`pack-${sealed}.`)) continue
    await rm(join(directory, "git/objects/pack", entry), { force: true })
  }
  for (const entry of await readdir(join(directory, "git/objects"))) {
    if (/^[a-f0-9]{2}$/.test(entry))
      await rm(join(directory, "git/objects", entry), {
        recursive: true,
        force: true,
      })
  }
  await snapshotGit(git,
    cwd,
    ["cat-file", "-e", `${commit}^{commit}`],
    undefined,
    undefined,
    { write: objects.write }
  )
}
/**
 * What a checkpoint holds: the bytes of the files it wrote (its pack, the
 * pack's index, the staging index, its ref and ownership record), in the same
 * unit as every other limit a checkpoint is held to (the changed files' sizes
 * and Git's object sizes). Not the blocks the file system gave them: a block
 * per folder and per small file is the file system's grain, not the
 * checkpoint's, and it made one checkpoint of 27 KB of files 98 KB on ext4 and 59 KB on APFS.
 */
export async function snapshotPayloadBytes(directory: string, moving = false): Promise<number> {
  // `moving`: a capture may be writing it, so a file or folder gone since it was listed counts nothing.
  const gone = (error: NodeJS.ErrnoException) => {
    if (moving && error.code === "ENOENT") return undefined
    throw error
  }
  let bytes = 0
  const pending = [directory]
  let visited = 0
  while (pending.length) {
    const path = pending.pop()
    if (!path) break
    if (++visited > 100_000)
      throw new Error("Checkpoint storage contains too many files")
    const info = await lstat(path).catch(gone)
    if (info?.isDirectory())
      pending.push(...(await readdir(path).catch(gone) ?? []).map((name) => join(path, name)))
    else bytes += info?.size ?? 0
  }
  return bytes
}
export async function importSnapshotObjects(
  git: Git,
  cwd: string,
  directory: string
): Promise<void> {
  const packs = (await readdir(join(directory, "git/objects/pack"))).filter(
    (name) => name.endsWith(".pack")
  )
  if (packs.length !== 1)
    throw new Error("The private checkpoint pack is missing or damaged")
  await git.run({
    cwd,
    args: ["unpack-objects", "-r"],
    env: environment(),
    input: createReadStream(join(directory, "git/objects/pack", packs[0]!)),
    maxBytes: 4096,
    timeoutMs: 30_000,
  })
}
