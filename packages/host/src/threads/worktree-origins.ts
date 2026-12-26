import { existsSync, readFileSync, statSync } from "node:fs"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import type { LinkedCheckout } from "../contracts/checkout-heads.js"
import { PROJECT_CHECKOUT_FILE } from "../contracts/thread-worktrees.js"
import { drivePath } from "@mako/protocol/local-folder"
import { checkoutKey, checkoutSuffix, nearestCheckout, projectEnd, spelledLike } from "../contracts/worktree-paths.js"
import { gitDirPointer, pointedCheckout } from "../base/checkout-location.js"
import { JsonObjectSchema, JsonValueSchema, jsonStoreAccess, unknownFields, type JsonObject } from "@mako/sessions/store-format"
import { writeFileAtomically } from "@mako/lazy/atomic-file"

/** Worktrees remembered after they're gone, at most; the ones seen longest ago go first. */
const REMEMBERED = 2_000
/** A folder that isn't there is looked for again after this long. */
const MISSING_RECHECK_MS = 60_000
const SAVE_DELAY_MS = 1_000
/** A save holds its lock for one small read and write; a lock this old was left by a host that died mid-save. */
const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 3_000
const LOCK_POLL_MS = 20
/** A worktree still in use has its sighting written again this often, so trimming keeps it. */
const RESIGHT_MS = 24 * 60 * 60_000

/** Claude Code keeps its worktrees inside the repository, so the path names whose they are. */
const CLAUDE_WORKTREE = /^(.+)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/

interface Remembered {
  repoRoot: string
  seenAt: number
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim()
  } catch {
    return null
  }
}

/** The project folder a Thread's checkout of several repositories at `dir` mirrors, from its `PROJECT_CHECKOUT_FILE`. */
function mirroredProject(dir: string): string | undefined {
  const text = readText(join(dir, PROJECT_CHECKOUT_FILE))
  if (text === null) return undefined
  try {
    return z.object({ project: z.string().min(1) }).parse(JSON.parse(text)).project
  } catch {
    return undefined
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const RememberedFileSchema = z.lazy(() => z.object({ worktrees: z.record(z.string(), z.unknown()) }))
const RememberedSchema = z.lazy(() => z.object({ repoRoot: z.string(), seenAt: z.number() }))

/**
 * The file as it was, for writing back what this build doesn't name;
 * `newer` for one in a newer Mako's format (`jsonStoreAccess`), which this
 * build doesn't rewrite.
 */
function rawFile(text: string | null): { worktrees: JsonObject; rest: JsonObject } | "newer" {
  if (!text) return { worktrees: {}, rest: {} }
  let parsed: z.infer<typeof JsonValueSchema>
  try {
    parsed = JsonValueSchema.parse(JSON.parse(text))
  } catch {
    // A torn file starts the memory over, as it always has.
    return { worktrees: {}, rest: {} }
  }
  if (jsonStoreAccess(parsed, 1) !== "write") return "newer"
  const file = z.object({ worktrees: JsonObjectSchema }).safeParse(parsed)
  // A shape no build names starts over, as a torn file does.
  if (!file.success) return { worktrees: {}, rest: {} }
  return { worktrees: file.data.worktrees, rest: unknownFields(parsed, ["worktrees"]) }
}

function parseRemembered(text: string | null): Map<string, Remembered> {
  const found = new Map<string, Remembered>()
  if (!text) return found
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A torn file starts the memory over; worktrees on disk are found again.
    return found
  }
  const file = RememberedFileSchema.safeParse(parsed)
  if (!file.success) return found
  for (const [spelled, value] of Object.entries(file.data.worktrees)) {
    const entry = RememberedSchema.safeParse(value)
    if (!entry.success) continue
    // A file from before kept a Windows folder under both spellings: one entry, its newest sighting.
    const path = drivePath(spelled)
    if ((found.get(path)?.seenAt ?? -1) < entry.data.seenAt) found.set(path, { repoRoot: drivePath(entry.data.repoRoot), seenAt: entry.data.seenAt })
  }
  return found
}

/**
 * Which linked Git worktree a session's folder is in, and whose repository
 * that is, whichever tool made it: an agent's `git worktree add`, a
 * harness's worktree mode, the user's, Mako's own. The host puts the answer
 * on every session it serves, so the window files a worktree's sessions
 * under their project from the first list, in every view, without asking
 * about each folder.
 *
 * A folder is read once: a stat of `.git` per directory up the tree until
 * one answers, and two small reads for a worktree. Worktrees are remembered
 * in `file`, shared by every host of this user, so the sessions of a
 * worktree that was since removed still file under its project. A Thread's
 * checkout of a project folder holding several repositories is answered the
 * same way, marked `mirrors`, though Git has no worktree there. One made
 * from another Thread's checkout names that checkout, on disk and in `file`;
 * the answer names the project that one is of (`projectEnd`), read from
 * `file` where the checkout between them is gone.
 */
export class WorktreeOrigins {
  private readonly file: string
  private readonly directories = new Map<string, LinkedCheckout | null>()
  private readonly missing = new Map<string, { at: number; found: LinkedCheckout | null }>()
  private readonly remembered: Map<string, Remembered>
  private readonly roots = new Map<string, string>()
  private saving: ReturnType<typeof setTimeout> | null = null

  constructor(file: string) {
    this.file = file
    this.remembered = parseRemembered(readText(file))
    for (const path of this.remembered.keys()) this.indexRoot(path)
  }

  private indexRoot(path: string): void {
    const key = checkoutKey(path)
    const prior = this.roots.get(key)
    if (!prior || this.remembered.get(prior)!.seenAt < this.remembered.get(path)!.seenAt) this.roots.set(key, path)
  }

  /**
   * The worktree holding `folder`, or undefined for a main checkout, no repository, or a folder never known as a
   * worktree. A Windows folder in its extended spelling (`\\?\C:\…`) is read, kept and answered in its plain one
   * (`drivePath`), so one folder is never remembered twice.
   */
  of(spelled: string): LinkedCheckout | undefined {
    const folder = drivePath(spelled)
    const linked = this.madeFrom(folder)
    if (!linked) return undefined
    let mirrors = linked.mirrors
    const repoRoot = projectEnd(linked.path, linked.repoRoot, (root) => {
      const up = this.madeFrom(root)
      if (!up) return undefined
      // A checkout between them that's gone can't be read for what it mirrored; the one it was made from can.
      mirrors ??= up.mirrors
      return `${up.repoRoot}${checkoutSuffix(up.path, root)}`
    })
    if (repoRoot === linked.repoRoot) return linked
    return mirrors ? { path: linked.path, repoRoot, mirrors } : { path: linked.path, repoRoot }
  }

  /** The same folder in the project, when `folder` is in a worktree or was in one that's since gone. */
  projectFolder(spelled: string): string | undefined {
    const folder = drivePath(spelled)
    const linked = this.of(folder)
    return linked && `${linked.repoRoot}${checkoutSuffix(linked.path, folder)}`
  }

  /** `of`, one worktree back: the folder this one was made from, which is another worktree when its Thread was started in one. */
  private madeFrom(folder: string): LinkedCheckout | undefined {
    const known = this.directories.get(folder)
    if (known !== undefined) return known ?? undefined
    const gone = this.missing.get(folder)
    if (gone && Date.now() - gone.at < MISSING_RECHECK_MS) return gone.found ?? undefined
    if (!isDirectory(folder)) {
      const found = this.recalled(folder)
      this.missing.set(folder, { at: Date.now(), found })
      return found ?? undefined
    }
    this.missing.delete(folder)
    return this.located(folder) ?? undefined
  }

  /** The same folder in the project a since-removed worktree was made from, when `folder` was in one and that folder is there. */
  projectFolderOfRemoved(spelled: string): string | undefined {
    const folder = drivePath(spelled)
    if (isDirectory(folder)) return undefined
    const linked = this.of(folder)
    if (!linked) return undefined
    const there = `${linked.repoRoot}${checkoutSuffix(linked.path, folder)}`
    return isDirectory(there) ? there : undefined
  }

  /** Writes what's pending now; for a host that is quitting. */
  async flush(): Promise<void> {
    if (!this.saving) return
    clearTimeout(this.saving)
    this.saving = null
    await this.save()
  }

  private located(folder: string): LinkedCheckout | null {
    const walked: string[] = []
    let found: LinkedCheckout | null = null
    for (let dir = resolve(folder); ; dir = dirname(dir)) {
      const known = this.directories.get(dir)
      if (known !== undefined) {
        found = known
        break
      }
      walked.push(dir)
      const dotGit = join(dir, ".git")
      let isFile = false
      try {
        const info = statSync(dotGit)
        if (info.isDirectory()) break
        isFile = info.isFile()
      } catch {
        // No .git here; its parent may have one.
      }
      if (isFile) {
        const gitDir = gitDirPointer(dir, readText(dotGit))
        found = gitDir ? (pointedCheckout(dir, gitDir, readText(join(gitDir, "commondir"))).linked ?? null) : null
        if (found) this.remember(found)
        break
      }
      const project = mirroredProject(dir)
      if (project) {
        found = { path: dir, repoRoot: project, mirrors: true }
        this.remember(found)
        break
      }
      if (dirname(dir) === dir) break
    }
    for (const dir of walked) this.directories.set(dir, found)
    return found
  }

  /** A folder that's gone: the worktree it was in when some host last saw it, spelled as the folder is, or Claude's layout. */
  private recalled(folder: string): LinkedCheckout | null {
    // Walk from the leaf so a repository still wins over its project after both are removed.
    const path = nearestCheckout(this.roots, folder)
    if (path) {
      const { repoRoot } = this.remembered.get(path)!
      const recalled: LinkedCheckout = { path: spelledLike(path, folder), repoRoot: spelledLike(repoRoot, folder) }
      // Not stored, since older builds rewrite the file: a project folder is there and in no repository.
      if (isDirectory(repoRoot) && !existsSync(join(repoRoot, ".git"))) recalled.mirrors = true
      return recalled
    }
    const claude = CLAUDE_WORKTREE.exec(folder)
    return claude ? { path: claude[0], repoRoot: claude[1] } : null
  }

  private remember(found: LinkedCheckout): void {
    const linked = { path: drivePath(found.path), repoRoot: drivePath(found.repoRoot) }
    const before = this.remembered.get(linked.path)
    const now = Date.now()
    if (before?.repoRoot === linked.repoRoot && now - before.seenAt < RESIGHT_MS) return
    this.remembered.set(linked.path, { repoRoot: linked.repoRoot, seenAt: now })
    this.indexRoot(linked.path)
    this.scheduleSave()
  }

  private scheduleSave(): void {
    this.saving ??= setTimeout(() => {
      this.saving = null
      void this.save()
    }, SAVE_DELAY_MS)
    this.saving.unref?.()
  }

  /**
   * Merged with what other hosts wrote since, newest sighting winning, then
   * trimmed. Hosts take turns, or the later write drops what the earlier one
   * added; a host that can't get its turn tries again later.
   */
  private async save(): Promise<void> {
    const lock = `${this.file}.lock`
    let locked = false
    try {
      await mkdir(dirname(this.file), { recursive: true })
      locked = await takeTurn(lock)
      if (!locked) {
        this.scheduleSave()
        return
      }
      const text = await readFile(this.file, "utf8").catch(() => null)
      const raw = rawFile(text)
      // A shape a newer Mako wrote is its to rewrite; this host keeps what it saw in memory.
      if (raw === "newer") return
      const onDisk = parseRemembered(text)
      for (const [path, entry] of onDisk) {
        const mine = this.remembered.get(path)
        if (!mine || mine.seenAt < entry.seenAt) {
          this.remembered.set(path, entry)
          this.indexRoot(path)
        }
      }
      const kept = [...this.remembered].sort((a, b) => b[1].seenAt - a[1].seenAt).slice(0, REMEMBERED)
      // What a newer Mako added, to a sighting or beside them, is written back as it was.
      const worktrees: JsonObject = {}
      for (const [path, value] of Object.entries(raw.worktrees))
        if (!RememberedSchema.safeParse(value).success) worktrees[path] = value
      for (const [path, entry] of kept) worktrees[path] = { ...unknownFields(raw.worktrees[path], ["repoRoot", "seenAt"]), ...entry }
      await writeFileAtomically(this.file, JSON.stringify({ ...raw.rest, worktrees }), { mode: 0o600 })
    } catch {
      // Unsaved, the worktrees are still known in memory and found again on disk.
    } finally {
      if (locked) await rm(lock, { force: true })
    }
  }
}

const EXISTS = z.lazy(() => z.object({ code: z.literal("EEXIST") }))

/** Creates `lock`, waiting out another host's save; false when that takes too long. */
async function takeTurn(lock: string): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      await writeFile(lock, "", { flag: "wx", mode: 0o600 })
      return true
    } catch (error) {
      if (!EXISTS.safeParse(error).success) return false
    }
    const age = await stat(lock).then((info) => Date.now() - info.mtimeMs, () => undefined)
    if (age === undefined) continue
    if (age > LOCK_STALE_MS) {
      await rm(lock, { force: true })
      continue
    }
    if (Date.now() >= deadline) return false
    await new Promise((done) => setTimeout(done, LOCK_POLL_MS))
  }
}
