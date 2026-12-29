import { mapLimit } from "@mako/protocol/map-limit"
import { hostWarn } from "../base/host-log.js"
import { SnapshotBudget } from "./snapshot-budget.js"
import { SnapshotCatalog, type SnapshotGroup as GroupRecord } from "./snapshot-catalog.js"
import { SnapshotCatalogWriter } from "./snapshot-catalog-writer.js"
import type { SnapshotSettlement } from "../contracts/snapshot-budget.js"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { diskFiles, removeTree } from "../base/physical-files.js"
import { present } from "../base/present.js"
import { cloneFile } from "@mako/lazy/clone-file"
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { fileStamp, GitError, TreeComparison, type Git } from "@mako/git"
import { projectRepositories } from "../git/index.js"
import {
  REWIND_POINT_GONE,
  RewindPlanSchema,
  WorkspaceSnapshotSchema,
  type RewindPlan,
  type RewindPreview,
  type RewindResult,
  type WorkspaceSnapshot,
} from "../contracts/workspace-snapshots.js"

import {
  SnapshotRetentionPolicySchema,
  pruneSnapshotRecords,
  retainedSnapshotBytes,
  type SnapshotRecord,
  type SnapshotRetentionPolicy,
} from "./snapshot-retention.js"

import {
  snapshotGit,
  STREAMED_BLOBS,
  privateSnapshotObjects,
  sealSnapshotObjects,
  snapshotPayloadBytes,
  importSnapshotObjects,
  reclaimSnapshotOrphans,
  writeOwner,
  checkoutFactsStamp,
  headFromFiles,
  readCheckoutFacts,
  type CheckoutFacts,
  type SnapshotObjects,
} from "./snapshot-git.js"
import { copyGitIndex } from "./index-copy.js"
import type { FileHistory, HistoryMark, HistoryRead } from "./live-history.js"
import { gitRoot } from "../tools/index.js"

// What a checkpoint reads of the checkout, the disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs`
// opens an untracked `.asar` it meets as a folder, and keeps it open. Its own records keep `node:fs`.
const { lstat, readdir, realpath } = diskFiles

const OperationSchema = z.lazy(() => z.object({
  plan: RewindPlanSchema,
  backupId: z.string().uuid(),
  state: z.enum(["applying", "completed"]),
}))
type RestoreOperation = z.infer<typeof OperationSchema>
const RowSchema = z.lazy(() => z.object({ value: z.string() }))
const SnapshotIdSchema = z.string().uuid()
/** Files a checkpoint takes at most: Git reads again only the ones whose stat changed, so this is the listing's cost, not hashing's. */
const MAX_FILES = 250_000
/**
 * Git's words for a file it couldn't read whole as it took it: rewritten while it read ("short read while indexing",
 * "read error while indexing"), which a writer that truncates and writes again does.
 */
const UNINDEXED = /^error: unable to index file '(.+)'$/m
/** The most files one checkpoint leaves out for being rewritten as it read them; past that it fails, as before. */
const MAX_UNREADABLE = 32
/** Bound listing buffers across this host's captures, without queuing behind private packing. */
const PRIVATE_READS = 8
/** History only avoids a fresh capture. A slow answer must leave time for that capture before the turn goes. */
const CHECKPOINT_HISTORY_MS = 500
/** Past this many changed paths a checkpoint reads the whole workspace again rather than only them. */
const MAX_INCREMENT = 2_000
/** Files whose change changes what every other path is: a capture reads the whole workspace again. */
const RULE_FILES = new Set([".gitignore", ".gitattributes", ".gitmodules"])

/**
 * A capture from the last checkpoint: its record and the paths the watcher says changed since,
 * relative to the workspace.
 */
type Increment = { prev: SnapshotRecord; there: string[]; gone: string[]; bytes: number }

/** Each changed file and each distinct parent marker is read once, in bounded groups. Uncertain
 * paths require the full Git walk, including directory events that can stand for many files. */
async function incrementalFiles(scope: string, paths: Set<string>, prev: SnapshotRecord): Promise<Increment | undefined> {
  const markers = new Set<string>()
  for (const path of paths) {
    if (!path || RULE_FILES.has(path.split("/").at(-1)!)) return undefined
    let parent = dirname(path)
    while (parent !== ".") {
      const marker = join(parent, ".git")
      if (markers.has(marker)) break
      markers.add(marker)
      if (markers.size > MAX_INCREMENT) return undefined
      parent = dirname(parent)
    }
  }
  const change: Increment = { prev, there: [], gone: [], bytes: 0 }
  const files = [...paths, ...markers]
  for (let offset = 0; offset < files.length; offset += 64) {
    const batch = files.slice(offset, offset + 64)
    const stats = await Promise.all(batch.map((path) => lstat(join(scope, path)).catch((error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" || error.code === "ENOTDIR" ? null : undefined)))
    for (const [i, info] of stats.entries()) {
      if (info === undefined || info?.isDirectory()) return undefined
      if (offset + i >= paths.size) {
        if (info) return undefined
      } else if (info) {
        change.there.push(batch[i]!)
        change.bytes += info.size
      } else change.gone.push(batch[i]!)
    }
  }
  return change
}
/** A staging index kept with each checkpoint, at most. */
const MAX_INDEX_BYTES = 64 * 1024 ** 2
/** Checkouts and folders whose unchanging answers are kept (`facts`, `toplevel`); the one asked about longest ago goes first. */
const MAX_KNOWN_CHECKOUTS = 256

/**
 * What a capture reads of its checkout first, once, and everything after it reads from: where HEAD is, a copy of the
 * index in the capture's own folder, what that copy lists and stages, and the stamp of the ignore rules outside the
 * working tree. Each was asked of Git two or three times a capture before, by a process or two a time.
 */
interface Taken {
  id: string
  directory: string
  hasIndex: boolean
  head: string
  facts: CheckoutFacts
  /**
   * `ls-files --stage -v -z` of the copy, once something asks (`listing`): each entry's tag, mode, object, stage and
   * path. Let go once a whole capture has read it.
   */
  listed?: Promise<string>
  /** What the copy stages (`stagedDigest`), once the listing is read. */
  staged?: string
  excludes: string
  /** The copy no longer reads the checkout's shared index: it was written whole while the real index was reserved. */
  whole: boolean
}

/**
 * What an index stages, by mode, object and path, from its `ls-files --stage -v -z` listing: the same listing without
 * each entry's tag (`ls-files --stage -z`), so its stat cache and its flags are left out.
 */
function stagedDigest(listing: string): string {
  return createHash("sha256").update(listing.replace(/(?<=^|\0)[^\0] /g, "")).digest("hex")
}
interface SnapshotLease {
  checkpoints: Set<string>
  released?: boolean
}
interface ActiveRun extends SnapshotLease {
  scope: string
  snapshotId?: string
  /** Other runs in the same workspace that overlapped this one, by id. */
  shared: Set<string>
  /** The turn is over and its closing checkpoint is being written. */
  ending?: boolean
}
/** Workspace-wide Git checkpoints, with a separate index and a durable restore intent.
 * Restoring never moves HEAD. A retry completes the same fork, or refuses any edits
 * made since the interrupted operation. Native provider history is never rolled back.
 */
/**
 * Two checkpoints' trees in their workspace, and the object stores that hold
 * them; for a workspace of several repositories, each repository's, by its
 * folder in the workspace (`.` for the workspace's own).
 */
export type CheckpointTrees =
  /** `unreadable`: what each side couldn't read (`SnapshotRecord.unreadable`), compared as the other side holds it. */
  | { scope: string; from: string; to: string; stores: string[]; unreadable?: { from: string[]; to: string[] } }
  | { scope: string; parts: { path: string; trees: CheckpointTrees }[] }

/** What changed between two checkpoints, file by file, as `TreeComparison` reads one repository's. */
export type CheckpointComparison = Pick<TreeComparison, "root" | "files" | "preview" | "close">

/**
 * Whether one folder holds the other, or is it. `relative` answers in the system's own separator, and on Windows with
 * another drive's absolute path, so `..\x` and `D:\x` are outside too: read as `/`, they made every two folders overlap.
 */
export const foldersOverlap = (left: string, right: string) => {
  const holds = (folder: string, path: string) => {
    const child = relative(folder, path)
    return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child))
  }
  return holds(left, right) || holds(right, left)
}

/** A stable id for one repository's share of a rewind across several. */
function partId(forkId: string, part: string): string {
  const hex = createHash("sha256").update(`${forkId}\0${part}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[Number.parseInt(hex[16]!, 16) % 4]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** What rewinds under way hold: their target, the state they expect, and their backup; across several repositories, the whole's. */
function restoreHolds(db: DatabaseSync): string[] {
  const held: string[] = []
  for (const row of db.prepare("SELECT value FROM restores").iterate()) {
    const operation = OperationSchema.parse(JSON.parse(RowSchema.parse(row).value))
    if (operation.state === "applying") {
      const { targetId, expectedId, whole } = operation.plan
      held.push(targetId, expectedId, operation.backupId, ...whole ? [whole.targetId, whole.expectedId] : [])
    }
  }
  return held
}

/** Before the conversations are followed, nothing is known of what they name. */
const NO_SETTLEMENT: SnapshotSettlement = { valid: false, named: new Map(), held: new Set(), unread: [], read: new Map(), complete: false }

/** Submodules nested this deep are taken; deeper ones are left to their own repository. */
const SUBMODULE_DEPTH = 3

export class WorkspaceSnapshots {
  private readonly db: DatabaseSync
  /** The catalog's records and groups, parsed once: every write below goes through it. */
  private readonly catalog: SnapshotCatalog
  private readonly writer: SnapshotCatalogWriter
  /** Live-file reads and rewinds, in scope order; private sealing is independent. */
  private readonly queues = new Map<string, Promise<unknown>>()
  /** Captures that have released the live index but still own their private payloads. */
  private readonly captures = new Map<string, Set<Promise<unknown>>>()
  /** Read-only captures overlap, but a later provider waits until earlier reads are fixed. */
  private readonly readers = new Map<string, Promise<void>>()
  /** Catalog admission and pruning remain one writer per scope. */
  private readonly publications = new Map<string, Promise<unknown>>()
  /** Borrowed packs and results not yet handed to their run cannot be pruned. */
  private readonly pins = new Map<string, number>()
  private privateReads = 0
  private readonly waitingReads: (() => void)[] = []
  private readonly urgentReads: (() => void)[] = []
  /** Repositories a turn waits on, by how many of their captures haven't yet held the workspace: their reads go first. */
  private readonly waiting = new Map<string, number>()
  /** Workspaces whose files a rewind is rewriting. */
  private readonly restoring = new Set<string>()
  private readonly runs = new Map<string, ActiveRun>()
  private readonly orphanBytes = new Map<string, number>()
  private readonly git: Git
  private readonly root: string
  readonly budget: SnapshotBudget
  private settlement: () => SnapshotSettlement | Promise<SnapshotSettlement> = () => NO_SETTLEMENT
  /** The conversations whose turns named a checkpoint here (`witnesses`), once read. */
  private witnesses: Set<string> | undefined
  private readonly retention: SnapshotRetentionPolicy
  /** Runs whose workspace is still being resolved, by id (`open`). */
  private readonly opening = new Map<string, Promise<ActiveRun | undefined>>()
  /** What a machine's live watches heard, where it keeps that (`LiveHistory`): what lets a turn's checkpoint be the last one. */
  private history: FileHistory | undefined
  /**
   * The last checkpoint taken of each repository, with what it was taken of: where the watcher's history stood as it
   * began, HEAD, and a digest of what the index stages. A turn starting there with all of them as they were is that
   * checkpoint again (`sinceLast`), and goes to its agent without a capture.
   */
  private readonly lastTaken = new Map<string, { id: string; mark: HistoryMark; head: string; staged: string; excludes: string }>()
  /** The checkpoints this host took. */
  private readonly taken = new Set<string>()
  /** Checkpoints another turn took again (`sinceLast`), with when: named by more than the turn each was taken for. */
  private readonly reused = new Map<string, number>()
  /** Captures with nothing a later one from them can't follow: no sparse checkout, no flagged entries, no repository inside. */
  private readonly plain = new Set<string>()
  /** Each checkout's `CheckoutFacts`, by its working tree, with the stamp of the configuration they were read under. */
  private readonly checkouts = new Map<string, { stamp: string; facts: Promise<CheckoutFacts> }>()
  /** The top of the working tree each folder asked about is in (`toplevel`). */
  private readonly tops = new Map<string, string>()

  constructor(git: Git, root: string, retention: Partial<SnapshotRetentionPolicy> = {}) {
    this.git = git
    this.retention = SnapshotRetentionPolicySchema.parse(retention)
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(root, "snapshots.sqlite"))
    // The wait first: another host's or the catalog writer's transaction may hold the lock as this one opens.
    this.db
      .exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS snapshots_scope_created
        ON snapshots (json_extract(value, '$.scope'), json_extract(value, '$.createdAt') DESC, id DESC);
      CREATE TABLE IF NOT EXISTS restores (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS witnesses (id TEXT PRIMARY KEY);`)
    // Its writes go to a writer of their own, off the host's thread, as durable (`SnapshotCatalogWriter`).
    this.writer = new SnapshotCatalogWriter(join(root, "snapshots.sqlite"))
    this.catalog = new SnapshotCatalog(this.db, this.writer)
    this.budget = new SnapshotBudget({
      root,
      records: () => this.catalog.records(),
      record: id => this.catalog.record(id),
      groups: () => this.catalog.groups(),
      forgetGroup: id => this.catalog.deleteGroup(id),
      sweepGroups: () => this.catalog.sweepGroups(),
      needed: () => this.needed(),
      neededNow: (id, at) => this.neededNow(id, at),
      settlement: () => this.evidence(),
      takenHere: id => this.taken.has(id),
      remove: (record, allowed) => this.publishing(record.scope, () => this.retire(record, allowed)),
    })
  }

  close(): void {
    this.budget.close()
    void this.writer.close()
    this.db.close()
  }

  followSettlement(reader: () => SnapshotSettlement | Promise<SnapshotSettlement>): void { this.settlement = reader }

  /**
   * What the conversations say of their checkpoints. A conversation that named one here and has no journal now is one
   * nobody asked: its journal may be back tomorrow, so until then no checkpoint counts as one that no turn names.
   */
  private async evidence(): Promise<SnapshotSettlement> {
    const settlement = await this.settlement()
    this.witnesses ??= new Set(this.db.prepare("SELECT id FROM witnesses").all().map((row) => String(row["id"])))
    const unseen = [...settlement.read].flatMap(([id, names]) => (names && !this.witnesses!.has(id) ? [id] : []))
    if (unseen.length) {
      await this.catalog.other("INSERT OR IGNORE INTO witnesses SELECT value FROM json_each(?)", JSON.stringify(unseen))
      for (const id of unseen) this.witnesses.add(id)
    }
    const missing = [...this.witnesses].some((id) => !settlement.read.has(id))
    return missing ? { ...settlement, complete: false } : settlement
  }

  /**
   * What this host is using, by checkpoint: what its running turns and captures hold (`pins`), what a rewind or its
   * preview needs, and the last checkpoint of a workspace that only the next capture will read. Everything else of a
   * workspace a turn runs in is as free to go as any other: each checkpoint holds its own objects once it's sealed.
   */
  private needed(): Set<string> {
    const runs = [...this.runs.values()].flatMap((run) => run.snapshotId ?? [])
    return this.catalog.held([...this.pins.keys(), ...runs, ...restoreHolds(this.db), ...this.followed()])
  }
  private neededNow(id: string, at: number): boolean {
    const record = this.catalog.record(id)
    return !record || Boolean(record.retiring) || (record.retainUntil ?? 0) > Date.now() || this.pins.has(id) || (this.reused.get(id) ?? Number.NEGATIVE_INFINITY) >= at ||
      this.catalog.expand([...restoreHolds(this.db), ...this.followed()]).has(id)
  }
  /** Unnamed checkpoints the next capture of their workspace goes on from (`lastTaken`): they go once it has. */
  private followed(): string[] {
    return [...this.lastTaken.values()].flatMap(({ id }) => (this.catalog.record(id)?.unnamed ? [id] : []))
  }

  /**
   * Removes one checkpoint's own folder and its record: neither its workspace nor a rewind to it needs to be possible,
   * and no lock of the repository's is taken, which an agent's own Git may want. It runs in its workspace's order of
   * publications, as pruning does; once it's marked, `get` refuses it, and whatever took it before that has it pinned.
   */
  private async retire(expected: SnapshotRecord, allowed: () => boolean): Promise<boolean> {
    const record = this.get(expected.id)
    if (JSON.stringify(record) !== JSON.stringify(expected) || !record.storage) return false
    const path = join(this.root, record.id), info = await lstat(path, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== join(await realpath(this.root), record.id)) throw new Error("Checkpoint ownership changed; eviction was refused.")
    // No await between the current settings, record and holds and durable retirement admission.
    if (!allowed() || JSON.stringify(this.get(record.id)) !== JSON.stringify(record)) return false
    // In the copy at once, so nothing here admits it again meanwhile; on the disk before its folder moves.
    await this.catalog.update({ ...record, retiring: true })
    const retired = join(this.root, `.budget-retiring-${record.id}`)
    await rename(path, retired)
    const current = await lstat(retired, { bigint: true })
    if (current.dev !== info.dev || current.ino !== info.ino || !current.isDirectory() || current.isSymbolicLink()) throw new Error("Checkpoint retirement is unconfirmed; it is retained for review.")
    await removeTree(retired)
    await this.catalog.delete(record.id)
    this.reused.delete(record.id)
    this.taken.delete(record.id)
    for (const [scope, last] of this.lastTaken) if (last.id === record.id) this.lastTaken.delete(scope)
    return true
  }

  /** `work` with the points it reads kept whole, from now: nothing it has yet to reach goes meanwhile. */
  private async holding<T>(ids: readonly string[], work: () => Promise<T>): Promise<T> {
    const pins = new Set<string>()
    for (const id of this.catalog.expand(ids)) this.pin(pins, id)
    try {
      return await work()
    } finally {
      this.unpin(pins)
    }
  }

  /** Follows the watcher's history, so a turn whose workspace nothing changed in since the last checkpoint takes that one. */
  followHistory(history: FileHistory): void {
    this.history = history
  }

  /** Rewinds a crash left unfinished; one across several repositories as the whole rewind, which `restore` finishes. */
  pending(): RewindPlan[] {
    const plans = new Map<string, RewindPlan>()
    for (const row of this.db.prepare("SELECT value FROM restores").all()) {
      const operation = OperationSchema.parse(JSON.parse(RowSchema.parse(row).value))
      if (operation.state !== "applying") continue
      const { whole, ...plan } = operation.plan
      if (whole) plans.set(whole.forkId, { ...plan, fork: { ...plan.fork, id: whole.forkId }, targetId: whole.targetId, expectedId: whole.expectedId })
      else plans.set(plan.fork.id, plan)
    }
    return [...plans.values()]
  }

  async assertAvailable(cwd: string): Promise<void> {
    const path = await realpath(cwd)
    const scopes = [
      ...this.restoring,
      ...this.pending().map((plan) => this.scopeOf(plan.targetId)),
    ]
    if (scopes.some((scope) => foldersOverlap(scope, path)))
      throw new Error(
        "A rewind of this workspace is unfinished. Wait for it to finish before starting another turn."
      )
  }

  /**
   * The checkpoint before a turn. Another turn already running in the same
   * workspace (Threads in one main checkout) doesn't stop it: both are
   * captured, and each records the other, so a rewind to either says whose
   * each changed file is. Restoring still waits until none runs.
   */
  async beginRun(id: string, cwd: string, frozen?: () => void): Promise<WorkspaceSnapshot> {
    const run = await this.open(id, cwd)
    if (!run) throw new Error("The turn ended before its checkpoint began")
    // What the turn's held writes wait for: the last checkpoint again when nothing changed since (`sinceLast`).
    // Called once: at the moment the checkpoint holds the workspace, or else as it ends.
    let told = false
    const tell = () => {
      if (told) return
      told = true
      frozen?.()
    }
    const snapshot = await this.captureWorkspace(run.scope, run.shared, true, tell, run).finally(tell)
    run.snapshotId = snapshot.id
    return snapshot
  }

  /**
   * A turn's run in the workspace with no checkpoint before it (one whose folder's captures keep running out of time):
   * it shares the workspace as `beginRun`'s does, and `endRun` still takes the checkpoint after it.
   */
  async openRun(id: string, cwd: string): Promise<void> {
    await this.open(id, cwd)
  }

  /**
   * Registers the turn's run once its workspace is known. A turn's message goes as its run opens, so it can end first:
   * its `endRun` waits for the opening (`opening`), and one abandoned meanwhile never registers, so no run is left behind
   * to hold rewinds of the workspace.
   */
  private open(id: string, cwd: string): Promise<ActiveRun | undefined> {
    const opening: Promise<ActiveRun | undefined> = this.workspace(cwd).then(({ scope }) => {
      if (this.opening.get(id) !== opening) return undefined
      const run: ActiveRun = { scope, shared: new Set(), checkpoints: new Set() }
      for (const [otherId, other] of this.runs) {
        if (!foldersOverlap(other.scope, scope) || other.ending) continue
        other.shared.add(id)
        run.shared.add(otherId)
      }
      this.runs.set(id, run)
      return run
    })
    this.opening.set(id, opening)
    void opening.finally(() => {
      if (this.opening.get(id) === opening) this.opening.delete(id)
    }).catch(() => undefined)
    return opening
  }

  /** The checkpoint after a turn, naming every run that shared the workspace with it. */
  async endRun(id: string, frozen?: () => void): Promise<WorkspaceSnapshot> {
    const run = this.runs.get(id) ?? await this.opening.get(id)?.catch(() => undefined)
    if (!run)
      throw new Error("No workspace checkpoint was captured before this turn")
    run.ending = true
    try {
      return await this.captureWorkspace(run.scope, run.shared, false, frozen, run)
    } finally {
      this.abandonRun(id)
    }
  }

  /** The turn's run is over with nothing captured after it; the checkpoint taken before it, when one was. */
  abandonRun(id: string): string | undefined {
    this.opening.delete(id)
    const run = this.runs.get(id)
    if (run) {
      run.released = true
      this.unpin(run.checkpoints)
    }
    this.runs.delete(id)
    return run?.snapshotId
  }

  /**
   * The turn a checkpoint was taken for won't name it: its agent wrote first, the next turn's may have, or its message
   * went back to wait. Said here, as it's known, since nothing can tell later from its record; the budget's next look
   * removes it. One another turn took again, or another group holds, may be named still and is left as it is.
   */
  async unname(id: string): Promise<void> {
    const parts = this.group(id)?.parts.map((part) => part.id) ?? [id]
    await this.catalog.unname(id, parts.filter((part) => !this.reused.has(part) && this.catalog.groupsOf(part).every((group) => group.id === id)))
  }

  private assertIdle(scope: string): void {
    if ([...this.runs.values()].some((run) => foldersOverlap(run.scope, scope)))
      throw new Error(
        "Wait for every agent using this workspace to finish before rewinding"
      )
  }

  /**
   * A checkpoint of the workspace `cwd` is in: its repository, or each
   * repository of a project folder and each submodule, one after another.
   */
  /**
   * `reuse`, for a turn's start: the last checkpoint again, or one from it, when nothing else can have changed
   * (`sinceLast`). `frozen` is called once every repository's checkpoint holds the workspace as it is now.
   */
  async capture(cwd: string, shared?: ReadonlySet<string>, reuse = false, frozen?: () => void): Promise<WorkspaceSnapshot> {
    return this.captureWorkspace(cwd, shared, reuse, frozen)
  }

  private async captureWorkspace(cwd: string, shared?: ReadonlySet<string>, reuse = false, frozen?: () => void, owned?: SnapshotLease): Promise<WorkspaceSnapshot> {
    // An ending run may release its baseline before all repository parts finish publishing.
    // Keep this capture's own lease through group assembly, then hand its parts to a live run.
    const lease: SnapshotLease = { checkpoints: new Set(), released: false }
    try {
      const workspace = await this.workspace(cwd)
      // Only a workspace no other run shares: a checkpoint names the runs that shared it, and reusing one would name others.
      const unshared = reuse && !shared?.size
      // A turn's own checkpoint, before or after it, may follow on from the last one, another run sharing the workspace
      // or not: it reads only what changed since, and names its own runs (`shared`), never the last one's.
      const follows = Boolean(owned)
      if (workspace.repositories.length === 1 && workspace.repositories[0] === workspace.scope) return await this.captureRepository(workspace.scope, shared, unshared, frozen, lease, follows)
      // Each repository is its own lock: they're taken side by side, and the workspace is held once all of them are.
      let held = 0
      const saved: string[] = []
      try {
        // mapLimit waits for all started parts on failure, so no sibling still reads or publishes
        // when the workspace hold and the group's leases are released.
        const captured = await mapLimit(workspace.repositories, workspace.repositories.length, async (repository) => {
          let once = false
          const part = await this.captureRepository(repository, undefined, unshared, () => {
            if (once) return
            once = true
            if (++held === workspace.repositories.length) frozen?.()
          }, lease, follows)
          saved.push(part.id)
          return part
        })
        const parts: GroupRecord["parts"] = []
        let files = 0
        for (const [index, repository] of workspace.repositories.entries()) {
          const part = captured[index]!
          parts.push({ path: relative(workspace.scope, repository) || ".", id: part.id })
          files += part.files
        }
        return await this.saveGroup({ id: randomUUID(), scope: workspace.scope, createdAt: Math.min(...captured.map((part) => part.createdAt)), files, parts, ...(shared?.size && { shared: [...shared].slice(0, 64) }) })
      } catch (error) {
        // One repository couldn't be taken, so the project has no checkpoint: those the others saved are of no turn.
        for (const id of saved) await this.unname(id).catch((failure: Error) => hostWarn("checkpoints", "a project's unfinished checkpoint couldn't be marked", { error: failure.message }))
        throw error
      }
    } finally {
      if (owned && !owned.released)
        for (const id of lease.checkpoints) this.pin(owned.checkpoints, id)
      lease.released = true
      this.unpin(lease.checkpoints)
    }
  }

  /**
   * `frozen`, when given, is called once the checkpoint holds the workspace as the turn starts, which may be before it's
   * saved (`Increment`), and always by its end: the turn may go to its agent then.
   */
  /**
   * `follows`: a turn's own checkpoint may be read from the last one, taking only what the watcher says changed since
   * (`sinceLast`); one at a turn's end is its own checkpoint even when nothing changed, so it isn't reused.
   */
  private async captureRepository(cwd: string, shared?: ReadonlySet<string>, reuse = false, frozen?: () => void, owned?: SnapshotLease, follows = reuse): Promise<WorkspaceSnapshot> {
    const scope = await this.scope(cwd)
    const pins = new Set<string>()
    const history = this.history
    history?.follow([scope])
    let told = false
    if (frozen) this.waiting.set(scope, (this.waiting.get(scope) ?? 0) + 1)
    const tell = () => {
      if (told) return
      told = true
      if (frozen) {
        const left = (this.waiting.get(scope) ?? 1) - 1
        if (left) this.waiting.set(scope, left)
        else this.waiting.delete(scope)
      }
      frozen?.()
    }
    // A live run already protects its workspace. Start the same reservation, but never make a
    // turn or a handoff wait for unrelated journals and their evictions. Standalone captures
    // still make room first. Publication checks both budgets against the current catalog.
    const maintenance = this.budget.prepareCapture(this.retention.maxSnapshotBytes)
    if (!follows) await maintenance
    try {
      return await this.capturing(scope, async (gitDir, copied, fixed, finished) => {
        this.assertNoPending(scope)
        // Marked before anything is read: a change while it's taken is after the mark, so the next turn reads it again.
        const mark = history?.mark()
        const taken = await this.take(scope, gitDir, true)
        const last = reuse || follows
          ? await this.sinceLast(scope, pins, taken).catch(async (error: Error) => {
            await rm(taken.directory, { recursive: true, force: true })
            throw error
          })
          : undefined
        // Reused whole only when it names no other run: one that does is followed on from with nothing to add, so the
        // new checkpoint names this turn's runs alone. Nor one its own turn gave up meanwhile (`unname`).
        if (last && !last.there.length && !last.gone.length && reuse && !last.prev.shared?.length && !this.catalog.record(last.prev.id)?.unnamed) {
          this.reused.set(last.prev.id, Date.now())
          if (owned && !owned.released) this.pin(owned.checkpoints, last.prev.id)
          await rm(taken.directory, { recursive: true, force: true })
          return this.summary(last.prev)
        }
        const increment = frozen ? last : undefined
        const record = await this.captureLocked(scope, gitDir, pins, "retained", shared, increment, {
          copied,
          fixed,
          finished,
        }, true, taken)
        if (owned && !owned.released) this.pin(owned.checkpoints, record.id)
        // One that left a file out holds no reading of it for the next turn to follow on from.
        if (!record.unreadable?.length && mark !== undefined && taken.staged !== undefined && (increment || this.plain.has(record.id)))
          this.lastTaken.set(scope, { id: record.id, mark, head: record.head, staged: taken.staged, excludes: taken.excludes })
        else this.lastTaken.delete(scope)
        this.plain.delete(record.id)
        await this.publishing(scope, () => this.maintainLocked(record))
        return this.summary(record)
      }, tell)
    } finally {
      this.unpin(pins)
      tell()
    }
  }

  /** What changed in `scope` since `mark`; undefined when the history is slow or failed, and the capture reads it all. */
  private async changedSince(history: FileHistory, mark: HistoryMark, scope: string): Promise<HistoryRead | undefined> {
    const read = history.since(mark, [scope], { exclude: [join(scope, ".git")] }).catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        read,
        new Promise<undefined>((resolve) => {
          // A timer runs before the replies that arrived while the host's loop was busy are read. Those get their turn
          // first: a reply already here is the answer, however late this timer was.
          timer = setTimeout(() => setImmediate(() => resolve(undefined)), CHECKPOINT_HISTORY_MS)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Where the repository stands against its last checkpoint: the same, when nothing it holds can have changed since
   * (the watcher's history names no path in the working tree, Git's own folder aside, HEAD is where it was, the index
   * stages the same and the ignore rules outside the tree are as they were); changed, with the paths, when only the
   * working tree did; undefined, for a whole capture, when anything is unread or uncertain. A refresh of the index's
   * stat cache (any `git status`) changes none of these.
   */
  private async sinceLast(scope: string, pins: Set<string>, now: Taken): Promise<Increment | undefined> {
    const last = this.lastTaken.get(scope), history = this.history
    if (!last || !history) return undefined
    this.lastTaken.delete(scope)
    let record: SnapshotRecord
    try {
      record = await this.publishing(scope, async () => {
        const record = this.get(last.id)
        this.pin(pins, record.id)
        return record
      })
    } catch {
      return undefined
    }
    const [read, staged] = await Promise.all([
      this.changedSince(history, last.mark, scope),
      // A listing that fails here is forgotten: the whole capture this falls through to lists the index itself, and
      // only its own failure fails the capture.
      this.listing(scope, now).then(() => now.staged, () => {
        now.listed = undefined
        return undefined
      }),
    ])
    if (!read || read.lost.length || now.head !== last.head || staged !== last.staged || now.excludes !== last.excludes) return undefined
    if (!read.paths.length) {
      this.lastTaken.set(scope, last)
      return { prev: record, there: [], gone: [], bytes: 0 }
    }
    // Only paths that are the working tree's own: a repository inside it, a rule that changes what every other path
    // is, more than a capture would read anyway, or a store this one can't read is a whole capture.
    if (record.storage?.kind !== "private") return undefined
    const paths = new Set<string>()
    for (const absolute of read.paths) {
      const path = relative(scope, absolute)
      if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) return undefined
      paths.add(path.split(sep).join("/"))
      if (paths.size > MAX_INCREMENT) return undefined
    }
    return incrementalFiles(scope, paths, record)
  }

  /**
   * The paths the watcher says changed, read into a working index holding the last checkpoint's tree as a whole
   * capture's `add -A` would take them: one there now is added unless an ignore rule leaves it out and it isn't
   * tracked; one gone is dropped, with whatever was under it.
   */
  private async takeChanged(scope: string, { there, gone }: Increment, index: string, objects: SnapshotObjects, unreadable?: string[]): Promise<void> {
    if (gone.length)
      await this.snapshotGit(scope, ["--literal-pathspecs", "rm", "--cached", "-r", "-q", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"], index, `${gone.join("\0")}\0`, objects)
    if (!there.length) return
    // Exit 1 is none ignored.
    const ignored = new Set((await this.snapshotGit(scope, ["check-ignore", "-z", "--stdin"], index, `${there.join("\0")}\0`, objects).catch(() => "")).split("\0").filter(Boolean))
    const taken = there.filter((path) => !ignored.has(path))
    if (taken.length)
      await this.adding(unreadable, async (skip) => {
        const listed = taken.filter((path) => !skip.has(path))
        if (listed.length) await this.snapshotGit(scope, [...STREAMED_BLOBS, "--literal-pathspecs", "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], index, `${listed.join("\0")}\0`, objects)
      })
  }

  /**
   * A checkpoint's `git add`, run again once for a file a writer rewrote as Git read it; one that can't be read whole
   * the second time either is left out, its path kept in `unreadable`, and the add runs without it. Without
   * `unreadable` (a rewind's reading of the workspace, which must be whole), the first such failure fails the capture.
   */
  private async adding(unreadable: string[] | undefined, add: (skip: ReadonlySet<string>) => Promise<void>): Promise<void> {
    const tried = new Set<string>()
    const skip = new Set(unreadable)
    for (;;) {
      try {
        await add(skip)
        return
      } catch (error) {
        const path = error instanceof GitError ? UNINDEXED.exec(error.stderr)?.[1] : undefined
        if (!unreadable || path === undefined || skip.has(path)) throw error
        if (!tried.has(path)) {
          tried.add(path)
          continue
        }
        if (unreadable.length >= MAX_UNREADABLE) throw error
        unreadable.push(path)
        skip.add(path)
      }
    }
  }

  /**
   * The ignore rules outside the working tree, which the history doesn't see: the repository's `info/exclude` and the
   * global excludes file, each by its path, size and modification time (none when it isn't there).
   */
  private async excludesStamp(facts: CheckoutFacts): Promise<string> {
    const global = facts.excludesFile || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git", "ignore")
    return (await Promise.all([facts.exclude, global].map(fileStamp))).join("\0")
  }

  /**
   * What Git says of a checkout that only its configuration changes (`CheckoutFacts`), asked once and again when a
   * configuration file's stamp differs (`checkoutFactsStamp`): three processes then, none for every other capture.
   */
  private async facts(scope: string): Promise<CheckoutFacts> {
    const repository = await this.git.openRepository(scope)
    if (!repository) throw new Error("Workspace checkpoints currently require a Git repository.")
    // Stamped before the read, so a change made while Git answers is read again next time.
    const stamp = await checkoutFactsStamp(repository.gitDir, repository.commonDir)
    const known = this.checkouts.get(scope)
    if (known?.stamp === stamp) return known.facts
    const entry = { stamp, facts: readCheckoutFacts(this.git, scope) }
    this.checkouts.delete(scope)
    this.checkouts.set(scope, entry)
    if (this.checkouts.size > MAX_KNOWN_CHECKOUTS) this.checkouts.delete(this.checkouts.keys().next().value!)
    try {
      return await entry.facts
    } catch (error) {
      if (this.checkouts.get(scope) === entry) this.checkouts.delete(scope)
      throw error
    }
  }

  /**
   * The top of the working tree holding `cwd`, as its real path (`rev-parse --show-toplevel`). Git is asked once for a
   * folder; the answer stands while the nearest `.git` at or above the folder is still that tree's, so a repository
   * made inside it, or one that is gone, is asked about again.
   */
  private async toplevel(cwd: string): Promise<string> {
    const known = this.tops.get(cwd)
    if (known && await gitRoot(await realpath(cwd).catch(() => cwd)) === known) return known
    const top = await realpath((await this.snapshotGit(cwd, ["rev-parse", "--show-toplevel"])).trim())
    this.tops.delete(cwd)
    this.tops.set(cwd, top)
    if (this.tops.size > MAX_KNOWN_CHECKOUTS) this.tops.delete(this.tops.keys().next().value!)
    return top
  }

  async prune(cwd: string): Promise<number> {
    const scope = await this.scope(cwd)
    const repository = await this.git.openRepository(scope)
    if (!repository) throw new Error("Workspace checkpoints currently require a Git repository.")
    return this.publishing(scope, async () => {
      await this.reclaimOrphans(scope)
      return this.pruneLocked(scope, repository.gitDir)
    })
  }

  private async maintainLocked(record: SnapshotRecord): Promise<void> {
    try {
      await this.pruneLocked(record.scope, record.gitDir, record.id)
    } catch (error) {
      console.warn("Workspace checkpoint retention deferred:", error)
    }
  }

  private pruneLocked(
    scope: string,
    gitDir: string,
    currentId?: string,
    additionalBytes = 0
  ): Promise<number> {
    // A rewind across several repositories holds every one of them, not only the part it has reached.
    const protectedIds = this.catalog.expand([
      ...this.pins.keys(),
      ...currentId ? [currentId] : [],
      ...[...this.runs.values()].flatMap((run) => run.snapshotId ?? []),
      ...restoreHolds(this.db),
    ])
    return pruneSnapshotRecords({
      catalog: this.catalog,
      root: this.root,
      scope,
      gitDir,
      protectedIds,
      policy: this.retention,
      additionalBytes: additionalBytes + (this.orphanBytes.get(scope) ?? 0),
      removeRefs: async (expired) => {
        const records = expired.filter((record) => !record.storage)
        if (!records.length) return
        const output = await this.snapshotGit(scope, [
          "for-each-ref",
          "--format=%(refname)%00%(objectname)%00%(tree)%00%(symref)%00%(contents)%00",
          ...records.map((record) => `refs/mako/checkpoints/${record.id}`),
        ])
        const refs = new Map(
          output
            .split("\0\n")
            .filter(Boolean)
            .map((entry) => {
              const [ref, ...fields] = entry.split("\0")
              return [ref, fields]
            })
        )
        const commands: string[] = []
        for (const record of records) {
          const ref = `refs/mako/checkpoints/${record.id}`
          const fields = refs.get(ref)
          if (!fields) continue
          const [commit, tree, symref, message] = fields
          if (
            fields.length !== 4 ||
            symref ||
            tree !== record.tree ||
            message.trim() !== `Mako checkpoint ${record.id}` ||
            (record.commit && record.commit !== commit)
          )
            throw new Error("The checkpoint ref changed. Cleanup was refused.")
          commands.push(`delete ${ref} ${commit}`)
        }
        if (commands.length)
          await this.snapshotGit(
            scope,
            ["update-ref", "--no-deref", "--stdin"],
            undefined,
            ["start", ...commands, "prepare", "commit", ""].join("\n")
          )
      },
    })
  }

  async preview(targetId: string): Promise<RewindPreview> {
    await this.budget.settings()
    if (!this.whole(targetId)) throw new Error(REWIND_POINT_GONE)
    return this.holding([targetId], () => this.previewed(targetId))
  }

  private async previewed(targetId: string): Promise<RewindPreview> {
    const group = this.group(targetId)
    if (group) return this.previewGroup(group)
    const target = this.get(targetId)
    this.assertIdle(target.scope)
    return this.locked(target.scope, async (gitDir) => {
      const pins = new Set<string>()
      try {
        this.assertNoPending(target.scope)
        await this.validateRepository(target)
        const current = await this.captureLocked(target.scope, gitDir, pins)
        const scratch = await mkdtemp(join(this.root, "preview-"))
        const paths = await this.restorable(current, target, scratch)
          .then(({ record, stores }) => this.changedPaths(current, record, stores))
          .finally(() => rm(scratch, { recursive: true, force: true }))
        // Held from when the person sees the preview, not from when it began: the call pins the target until then, and
        // a preview slower than the hold would otherwise hand them a target already free to go.
        this.retain(this.get(target.id))
        // For this preview and the rewind that may follow it, which holds it; no turn is ever rewound to it.
        this.retain({ ...current, unnamed: true })
        await this.maintainLocked(current)
        return {
          target: this.summary(target),
          current: this.summary(current),
          changedFiles: paths.slice(0, 100),
          changedFileCount: paths.length,
          stagingChanged: target.indexDigest !== current.indexDigest,
          ...target.unreadable?.length && { keptAsIs: [...target.unreadable] },
        }
      } finally {
        this.unpin(pins)
      }
    })
  }

  /**
   * Two checkpoints of one workspace, to compare: their trees and the object
   * stores that hold them. Both are kept past the next prune while read.
   */
  trees(fromId: string, toId: string): CheckpointTrees {
    const groups = [this.group(fromId), this.group(toId)]
    if (groups[0] || groups[1]) {
      const [from, to] = groups
      if (!from || !to || from.scope !== to.scope || from.parts.map((part) => part.path).join("\0") !== to.parts.map((part) => part.path).join("\0"))
        throw new Error("These checkpoints belong to different workspaces")
      return { scope: from.scope, parts: from.parts.map((part, index) => ({ path: part.path, trees: this.trees(part.id, to.parts[index]!.id) })) }
    }
    const from = this.get(fromId)
    const to = this.get(toId)
    if (from.scope !== to.scope) throw new Error("These checkpoints belong to different workspaces")
    this.retain(from)
    this.retain(to)
    return {
      scope: from.scope, from: from.tree, to: to.tree, stores: this.objects(from, to).read,
      ...(from.unreadable?.length || to.unreadable?.length) && { unreadable: { from: from.unreadable ?? [], to: to.unreadable ?? [] } },
    }
  }

  /** The two trees `trees` gave, compared through one object reader that sees their stores; each repository's, for several. */
  compare(trees: CheckpointTrees): CheckpointComparison {
    if ("parts" in trees) return new GroupComparison(trees.scope, trees.parts.map((part) => ({ path: part.path, comparison: this.compare(part.trees) })))
    if (!trees.unreadable) return new TreeComparison(this.git, { root: trees.scope, from: trees.from, to: trees.to, stores: trees.stores })
    const { unreadable } = trees
    // A file one side couldn't read is compared as the other holds it: neither a change nor its absence is claimed.
    return new SubstitutedComparison(trees.scope, async (scratch) => {
      const from = unreadable.from.length ? await this.substituted(trees.scope, trees.from, trees.to, unreadable.from, trees.stores, scratch) : { tree: trees.from, stores: [] }
      const to = unreadable.to.length ? await this.substituted(trees.scope, trees.to, from.tree, unreadable.to, [...trees.stores, ...from.stores], scratch) : { tree: trees.to, stores: [] }
      return new TreeComparison(this.git, { root: trees.scope, from: from.tree, to: to.tree, stores: [...trees.stores, ...from.stores, ...to.stores] })
    }, () => mkdtemp(join(this.root, "compare-")))
  }

  /**
   * A Git command for a checkpoint: its own index and object stores, and Mako as author. Ahead of the host's other reads
   * while a turn's checkpoint in the repository is still to hold the workspace (`waiting`).
   */
  private snapshotGit(cwd: string, args: string[], index?: string, input?: string, objects?: SnapshotObjects): Promise<string> {
    return snapshotGit(this.git, cwd, args, index, input, objects, this.waiting.has(cwd))
  }

  /** A rewind to a checkpoint; its result names the files it left as they were (`keptAsIs`). */
  async restore(input: RewindPlan, complete: () => void): Promise<RewindResult> {
    const plan = RewindPlanSchema.parse(input)
    await this.restoreRun(plan, complete)
    return { keptAsIs: this.keptAsIs(plan.targetId) }
  }

  /**
   * The files a rewind to `id` leaves as it finds them: those its checkpoint couldn't read whole (`unreadable`), by
   * their path in the workspace (a repository's, under its folder, for several).
   */
  private keptAsIs(id: string): string[] {
    const group = this.group(id)
    if (group) return group.parts.flatMap((part) => this.keptAsIs(part.id).map((file) => (part.path === "." ? file : `${part.path}/${file}`)))
    try {
      return [...(this.get(id).unreadable ?? [])]
    } catch {
      return []
    }
  }

  /** Whether the point can still be gone back to: its checkpoint, or every one of a project's, is there. */
  private whole(id: string): boolean {
    return (this.group(id)?.parts ?? [{ id }]).every((part) => {
      const record = this.catalog.record(part.id)
      return record && !record.retiring
    })
  }

  private async restoreRun(plan: RewindPlan, complete: () => void): Promise<void> {
    await this.budget.settings()
    // Before any repository is touched. One already begun is finished from what it holds (`restoreHolds`).
    if (!this.operation(plan)) {
      if (!this.whole(plan.targetId)) throw new Error(REWIND_POINT_GONE)
      if (!this.whole(plan.expectedId)) throw new Error("The workspace changed after the preview. Review a new preview before rewinding.")
    }
    return this.holding([plan.targetId, plan.expectedId], () => this.restoreHeld(plan, complete))
  }

  private async restoreHeld(plan: RewindPlan, complete: () => void): Promise<void> {
    const group = this.group(plan.targetId)
    if (group) return this.restoreGroup(plan, group, complete)
    if (this.operation(plan)?.state === "completed") {
      complete()
      return
    }
    const target = this.get(plan.targetId)
    this.assertIdle(target.scope)
    if (this.restoring.has(target.scope))
      throw new Error("Another rewind of this workspace is running")
    this.restoring.add(target.scope)
    try {
      await this.restoreLocked(plan, target, complete)
    } finally {
      this.restoring.delete(target.scope)
    }
  }

  private restoreLocked(plan: RewindPlan, target: SnapshotRecord, complete: () => void): Promise<void> {
    return this.locked(target.scope, async (gitDir) => {
      let operation = this.operation(plan)
      if (operation?.state === "completed") {
        complete()
        return
      }
      this.assertNoPending(target.scope, plan.fork.id)
      await this.validateRepository(target)
      this.retain(target)
      this.retain(this.get(plan.expectedId))
      await this.withCurrentState(target.scope, gitDir, async (current) => {
        if (!operation) {
          const expected = this.get(plan.expectedId)
          if (!this.sameState(current, expected))
            throw new Error(
              "The workspace changed after the preview. Review a new preview before rewinding."
            )
          operation = { plan, backupId: expected.id, state: "applying" }
          await this.saveOperation(operation)
        }
        const backup = this.get(operation.backupId)
        await this.assertRecoverable(current, backup, target)
        // The intent is durable before the first file changes. If the process dies,
        // recovery validates each path against the two recorded states before proceeding.
        try {
          await this.restoreFiles(current, target)
          complete()
        } catch (error) {
          try {
            await this.withCurrentState(
              target.scope,
              gitDir,
              async (partial) => {
                await this.assertRecoverable(partial, backup, target)
                await this.restoreFiles(partial, backup)
              }
            )
            await this.catalog.other("DELETE FROM restores WHERE id=?", plan.fork.id)
          } catch (recoveryError) {
            throw new AggregateError(
              [error, recoveryError],
              "Rewind failed and recovery is still required. The saved workspace backup has been retained.",
              { cause: recoveryError }
            )
          }
          throw error
        }
        // A journal commit followed by a receipt-write failure remains pending;
        // recovery repeats the idempotent completion, never undoes a committed fork.
        await this.saveOperation({ ...operation, state: "completed" })
        await this.maintainLocked(target)
      })
    })
  }

  /**
   * A rewind across several repositories: each restored in turn, each its
   * own durable operation that names the whole, so recovery after a crash
   * finishes the whole. When one fails, those already restored are put back
   * before the error surfaces, and the fork is never made.
   */
  private async restoreGroup(plan: RewindPlan, group: GroupRecord, complete: () => void): Promise<void> {
    const expected = this.group(plan.expectedId)
    if (!expected || expected.scope !== group.scope || expected.parts.map((part) => part.path).join("\0") !== group.parts.map((part) => part.path).join("\0"))
      throw new Error("The workspace changed after the preview. Review a new preview before rewinding.")
    this.assertIdle(group.scope)
    const whole = { targetId: plan.targetId, expectedId: plan.expectedId, forkId: plan.fork.id }
    const parts = group.parts.map((part, index): RewindPlan => ({
      ...plan,
      fork: { ...plan.fork, id: partId(plan.fork.id, part.path) },
      targetId: part.id,
      expectedId: expected.parts[index]!.id,
      whole,
    }))
    const done: RewindPlan[] = []
    try {
      for (const part of parts) {
        await this.restore(part, () => {})
        done.push(part)
      }
    } catch (error) {
      const failures: Error[] = []
      for (const part of done.reverse()) {
        const back = { sourceId: part.sourceId, fork: { ...part.fork, id: partId(part.fork.id, "put back") }, targetId: part.expectedId, expectedId: part.targetId }
        await this.restore(back, () => {}).catch((failure: Error) => failures.push(failure))
      }
      if (failures.length)
        throw new AggregateError([error, ...failures], "Rewind failed part way and some repositories could not be put back. Their saved checkpoints have been retained.", { cause: error })
      throw error
    }
    complete()
  }

  private async previewGroup(group: GroupRecord): Promise<RewindPreview> {
    this.assertIdle(group.scope)
    const previews: RewindPreview[] = []
    for (const part of group.parts) previews.push(await this.preview(part.id))
    const prefix = (path: string, file: string) => (path === "." ? file : `${path}/${file}`)
    const current = await this.saveGroup({
      id: randomUUID(),
      scope: group.scope,
      createdAt: Date.now(),
      files: previews.reduce((sum, preview) => sum + preview.current.files, 0),
      parts: group.parts.map((part, index) => ({ path: part.path, id: previews[index]!.current.id })),
    })
    return {
      target: this.groupSummary(group),
      current,
      changedFiles: group.parts.flatMap((part, index) => previews[index]!.changedFiles.map((file) => prefix(part.path, file))).slice(0, 100),
      changedFileCount: previews.reduce((sum, preview) => sum + preview.changedFileCount, 0),
      stagingChanged: previews.some((preview) => preview.stagingChanged),
      ...previews.some((preview) => preview.keptAsIs?.length) && { keptAsIs: group.parts.flatMap((part, index) => (previews[index]!.keptAsIs ?? []).map((file) => prefix(part.path, file))) },
    }
  }

  private group(id: string): GroupRecord | undefined {
    return this.catalog.group(id)
  }

  private async saveGroup(group: GroupRecord): Promise<WorkspaceSnapshot> {
    await this.catalog.saveGroup(group)
    return this.groupSummary(group)
  }

  /** What a group shows as a checkpoint: its parts stay in the catalog (the schema strips them). */
  private groupSummary(group: GroupRecord): WorkspaceSnapshot {
    return WorkspaceSnapshotSchema.parse(group)
  }

  /** The workspace a checkpoint is of: one repository's, or a group's folder. */
  private scopeOf(id: string): string {
    return this.group(id)?.scope ?? this.get(id).scope
  }

  /**
   * The workspace `cwd` is in and its repositories: the repository holding
   * it and its checked-out submodules; or, for a project folder, each
   * repository it holds and theirs.
   */
  private async workspace(cwd: string): Promise<{ scope: string; repositories: string[] }> {
    const inside = await this.toplevel(cwd).catch(() => undefined)
    if (inside) return { scope: inside, repositories: await this.withSubmodules(inside, 0) }
    const folder = await realpath(cwd)
    const found = await projectRepositories(this.git, folder)
    if (!("roots" in found)) throw new Error("Rewind needs Git: this folder isn't a repository and holds none, or holds more than Mako looks through.")
    const repositories: string[] = []
    for (const root of found.roots) repositories.push(...(await this.withSubmodules(await realpath(root), 0)))
    return { scope: folder, repositories }
  }

  /** A repository and the submodules checked out in it, each its own repository. */
  private async withSubmodules(repository: string, depth: number): Promise<string[]> {
    if (depth >= SUBMODULE_DEPTH || !(await present(join(repository, ".gitmodules")))) return [repository]
    const listed = await this.snapshotGit(repository, ["config", "--file", ".gitmodules", "-z", "--get-regexp", "^submodule\\..*\\.path$"]).catch(() => "")
    const out = [repository]
    for (const entry of listed.split("\0")) {
      const path = entry.slice(entry.indexOf("\n") + 1)
      const folder = resolve(repository, path)
      if (!entry || !foldersOverlap(repository, folder) || folder === repository || !(await present(join(folder, ".git")))) continue
      out.push(...(await this.withSubmodules(await realpath(folder), depth + 1)))
    }
    return out
  }

  private operation(plan: RewindPlan): RestoreOperation | null {
    const row = this.db
      .prepare("SELECT value FROM restores WHERE id=?")
      .get(plan.fork.id)
    if (!row) return null
    const operation = OperationSchema.parse(
      JSON.parse(RowSchema.parse(row).value)
    )
    if (JSON.stringify(operation.plan) !== JSON.stringify(plan))
      throw new Error("This rewind ID belongs to another operation")
    return operation
  }

  private saveOperation(operation: RestoreOperation): Promise<void> {
    return this.catalog.other("INSERT OR REPLACE INTO restores VALUES (?, ?)", operation.plan.fork.id, JSON.stringify(operation))
  }
  private assertNoPending(scope: string, except?: string): void {
    if (
      this.pending().some(
        (plan) =>
          plan.fork.id !== except && this.get(plan.targetId).scope === scope
      )
    )
      throw new Error(
        "This workspace has an unfinished rewind. Recover it before continuing."
      )
  }
  private get(id: string): SnapshotRecord {
    SnapshotIdSchema.parse(id)
    const record = this.catalog.record(id)
    if (!record)
      throw new Error(REWIND_POINT_GONE)
    if (record.retiring) throw new Error("This checkpoint retirement is unconfirmed; it is retained for review.")
    return record
  }
  private summary(record: SnapshotRecord): WorkspaceSnapshot {
    return WorkspaceSnapshotSchema.parse(record)
  }
  /** Kept from the budget a while (`previewTtlMs`): in the copy at once, on the disk once its write settles. */
  private retain(record: SnapshotRecord): void {
    void this.catalog.update({
      ...record,
      retainUntil: Math.max(record.retainUntil ?? 0, Date.now() + this.retention.previewTtlMs),
    }).catch((error: Error) => hostWarn("checkpoints", "a checkpoint's preview hold couldn't be written", { error: error.message }))
  }
  private objects(...records: SnapshotRecord[]) {
    return {
      read: records
        .filter((record) => record.storage)
        .map((record) => join(this.root, record.id, "git/objects")),
    }
  }
  private async scope(cwd: string): Promise<string> {
    try {
      return await this.toplevel(cwd)
    } catch (error) {
      throw new Error(
        "Workspace checkpoints currently require a Git repository.",
        { cause: error }
      )
    }
  }
  /** Only live-file reads and exclusive rewind work use this queue. */
  private queued<T>(scope: string, work: () => Promise<T>): Promise<T> {
    return this.enqueue(this.queues, scope, work)
  }

  private publishing<T>(scope: string, work: () => Promise<T>): Promise<T> {
    return this.enqueue(this.publications, scope, work)
  }

  private enqueue<T>(queues: Map<string, Promise<unknown>>, scope: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(scope) ?? Promise.resolve()).then(work)
    const settled = run.catch(() => undefined)
    queues.set(scope, settled)
    void settled.then(() => {
      if (queues.get(scope) === settled) queues.delete(scope)
    })
    return run
  }

  /** Rewinds wait for every earlier private payload as well as live-file reads. */
  private locked<T>(scope: string, work: (gitDir: string) => Promise<T>): Promise<T> {
    return this.queued(scope, async () => {
      await Promise.allSettled(this.captures.get(scope) ?? [])
      return this.lockedNow(scope, work)
    })
  }

  /**
   * A turn's capture in its workspace's order, until its own index is written (`copied`); reading through independent
   * saved indexes after that overlaps the next. The real index is reserved only while it is copied (`take`): held
   * through the capture's Git commands, each waiting its turn for a read slot (15.5 s once), it failed the agent's own
   * `git commit` or `git add` in the checkout at once with "index.lock: File exists".
   */
  private async capturing<T>(scope: string, work: (gitDir: string, copied: () => void, fixed: () => void, finished: () => void) => Promise<T>, frozen: () => void): Promise<T> {
    const { pending, ordered } = await this.queued(scope, async () => {
      // Fingerprints also list files; take a slot before those reads and before the live index is copied.
      const finished = await this.reading(this.waiting.has(scope))
      try {
        const repository = await this.git.openRepository(scope)
        if (!repository) throw new Error("Workspace checkpoints currently require a Git repository.")
        if (!this.orphanBytes.has(scope)) await this.publishing(scope, () => this.reclaimOrphans(scope))
        const gitDir = repository.gitDir
        return await new Promise<{ pending: Promise<T>; ordered: Promise<void> }>((copied) => {
          // Promise's executor runs synchronously, so fixed is assigned before work can use it.
          let fixed!: () => void
          const read = new Promise<void>((resolve) => { fixed = resolve })
          const previous = this.readers.get(scope) ?? Promise.resolve()
          const ordered = Promise.all([previous, read]).then(() => undefined)
          this.readers.set(scope, ordered)
          void ordered.then(() => {
            if (this.readers.get(scope) === ordered) this.readers.delete(scope)
          })
          const active = this.captures.get(scope) ?? new Set<Promise<unknown>>()
          this.captures.set(scope, active)
          const pending = work(gitDir, () => copied({ pending, ordered }), fixed, finished)
          active.add(pending)
          // Failure also releases both barriers; it cannot strand the next capture or provider.
          const ended = () => {
            finished()
            fixed()
            copied({ pending, ordered })
            active.delete(pending)
            if (!active.size) this.captures.delete(scope)
          }
          void pending.then(ended, ended)
        })
      } catch (error) {
        finished()
        throw error
      }
    })
    await ordered
    // This capture's index is its own and every earlier read is fixed before this provider can change files.
    frozen()
    return pending
  }

  private pin(held: Set<string>, id: string): void {
    if (held.has(id)) return
    held.add(id)
    this.pins.set(id, (this.pins.get(id) ?? 0) + 1)
  }

  private unpin(held: Set<string>): void {
    for (const id of held) {
      const remaining = (this.pins.get(id) ?? 1) - 1
      if (remaining) this.pins.set(id, remaining)
      else this.pins.delete(id)
    }
    held.clear()
  }

  /** A read slot (`PRIVATE_READS`); `urgent`, for a capture a turn waits on, before those waiting that no turn does. */
  private async reading(urgent = false): Promise<() => void> {
    if (this.privateReads < PRIVATE_READS) this.privateReads++
    else await new Promise<void>((resolve) => (urgent ? this.urgentReads : this.waitingReads).push(resolve))
    let held = true
    return () => {
      if (!held) return
      held = false
      const next = this.urgentReads.shift() ?? this.waitingReads.shift()
      if (next) next()
      else this.privateReads--
    }
  }

  private async lockedNow<T>(
    scope: string,
    work: (gitDir: string) => Promise<T>
  ): Promise<T> {
    const repository = await this.git.openRepository(scope)
    if (!repository) throw new Error("Workspace checkpoints currently require a Git repository.")
    return repository.withLockedIndex(async () => {
      if (!this.orphanBytes.has(scope)) await this.publishing(scope, () => this.reclaimOrphans(scope))
      return work(repository.gitDir)
    })
  }

  private async reclaimOrphans(scope: string): Promise<void> {
    if (this.orphanBytes.has(scope)) return
    const known = new Set<string>()
    for (const record of this.catalog.scope(scope)) known.add(record.id)
    this.orphanBytes.set(scope, await reclaimSnapshotOrphans(this.root, scope, known))
  }

  /**
   * Where HEAD is: its branch's ref (or `detached`) and its commit (or `unborn`). Read from Git's files, with no
   * process (`headFromFiles`); Git itself is asked only where the files can't say.
   */
  private async head(scope: string): Promise<string> {
    const repository = await this.git.openRepository(scope).catch(() => null)
    const read = repository ? await headFromFiles(repository.gitDir, repository.commonDir) : undefined
    if (read !== undefined) return read
    const branch = (
      await this.snapshotGit(scope, ["symbolic-ref", "-q", "HEAD"]).catch(() => "detached")
    ).trim()
    const revision = (
      await this.snapshotGit(scope, ["rev-parse", "--verify", "HEAD"]).catch(() => "unborn")
    ).trim()
    return `${branch}:${revision}`
  }
  private async validateRepository(record: SnapshotRecord): Promise<void> {
    if (
      (await this.scope(record.scope)) !== record.scope ||
      (await this.snapshotGit(record.scope, ["rev-parse", "--absolute-git-dir"])).trim() !==
        record.gitDir ||
      (await this.head(record.scope)) !== record.head
    )
      throw new Error(
        "The Git branch or HEAD changed since this checkpoint. Rewinding files across that change is not supported."
      )
    await this.snapshotGit(
      record.scope,
      ["cat-file", "-e", `${record.tree}^{tree}`],
      undefined,
      undefined,
      this.objects(record)
    )
    if (record.indexDigest !== "absent") {
      const bytes = await readFile(join(this.root, record.id, "index"))
      if (
        createHash("sha256").update(bytes).digest("hex") !== record.indexDigest
      )
        throw new Error(
          "The saved staging checkpoint is damaged. No files were restored."
        )
      // HEAD's own objects are there while HEAD is (checked above): only what staging adds to it needs looking for.
      const base = /:([a-f0-9]{40,64})$/.exec(record.head)?.[1]
      const savedIndex = join(this.root, record.id, "index")
      const objects = base
        ? this.stagedObjects(await this.snapshotGit(record.scope, ["diff-index", "--cached", "--no-renames", "--raw", "-z", base], savedIndex))
        : (await this.snapshotGit(record.scope, ["ls-files", "--stage", "-z"], savedIndex))
            .split("\0")
            .filter(Boolean)
            .flatMap((entry) => {
              const match = /^(\d+) ([a-f0-9]{40,64}) 0\t/.exec(entry)
              if (!match)
                throw new Error("The saved staging checkpoint is damaged.")
              // A submodule's commit is in its own repository, which its own checkpoint covers.
              return match[1] === "160000" ? [] : [match[2]!]
            })
      if (objects.length) {
        const available = await this.snapshotGit(
          record.scope,
          ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
          undefined,
          `${objects.join("\n")}\n`,
          this.objects(record)
        )
        if (
          available !==
          `${objects.map((object) => `${object} blob`).join("\n")}\n`
        )
          throw new Error(
            "The saved staging checkpoint has missing Git objects. No files were restored."
          )
      }
    }
  }
  /** The blobs a saved index adds to HEAD, from `diff-index --raw -z`: an unmerged entry means it's damaged. */
  private stagedObjects(raw: string): string[] {
    const fields = raw.split("\0")
    const out: string[] = []
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const match = /^:\d+ (\d+) [a-f0-9]+ ([a-f0-9]{40,64}) ([A-Z])/.exec(fields[at]!)
      if (!match || match[3] === "U") throw new Error("The saved staging checkpoint is damaged.")
      if (match[3] !== "D" && match[1] !== "160000") out.push(match[2]!)
    }
    return out
  }
  private sameState(left: SnapshotRecord, right: SnapshotRecord): boolean {
    return (
      left.scope === right.scope &&
      left.gitDir === right.gitDir &&
      left.head === right.head &&
      left.tree === right.tree &&
      left.indexDigest === right.indexDigest
    )
  }
  private async withCurrentState<T>(
    scope: string,
    gitDir: string,
    work: (current: SnapshotRecord) => Promise<T>
  ): Promise<T> {
    const pins = new Set<string>()
    let current: SnapshotRecord | undefined
    try {
      current = await this.captureLocked(scope, gitDir, pins, "temporary")
      return await work(current)
    } finally {
      this.unpin(pins)
      if (current) await rm(join(this.root, current.id), { recursive: true, force: true })
    }
  }
  /**
   * Begins a capture: its folder, and in it what the capture reads of the checkout once (`Taken`). HEAD comes from
   * Git's files and the index is one file copied: no process, once the checkout's facts are known.
   *
   * `reserve` holds the real index (`Repository.withLockedIndex`) for that copy and nothing else; every Git command
   * of the capture then reads the copy, with the real index free for the agent's own Git. A rewind passes false: it
   * holds the index already, for as long as it rewrites the workspace. Only a checkout with a split index still has
   * its copy written whole under the reservation, since the copy reads a shared index Git may replace once it's free.
   */
  private async take(scope: string, gitDir: string, reserve: boolean): Promise<Taken> {
    const id = randomUUID()
    const directory = join(this.root, id)
    // Its folder, new (a folder already there fails the capture), and its owner, awaited: on the host's thread they
    // waited 45 to 60 ms on a busy disk at each capture. A folder with no owner yet is no orphan's (`reclaimSnapshotOrphans`).
    await mkdir(directory, { mode: 0o700 })
    await writeOwner(directory, { owner: "mako-checkpoint", scope, pid: process.pid, state: "preparing" })
    try {
      const index = join(directory, "index")
      const userIndex = join(gitDir, "index")
      const facts = await this.facts(scope)
      const head = await this.head(scope)
      const split = reserve && (await readdir(gitDir)).some((name) => name.startsWith("sharedindex."))
      const copy = async () => {
        if (!(await present(userIndex))) return false
        if ((await lstat(userIndex)).size > Math.min(MAX_INDEX_BYTES, this.retention.maxSnapshotBytes))
          throw new Error("The checkpoint exceeds its object storage limit. No workspace files were changed.")
        await copyGitIndex(userIndex, index)
        if (split) await this.wholeIndex(scope, index)
        return true
      }
      let hasIndex: boolean
      if (reserve) {
        const repository = await this.git.openRepository(scope)
        if (!repository) throw new Error("Workspace checkpoints currently require a Git repository.")
        hasIndex = await repository.withLockedIndex(copy)
      } else hasIndex = await copy()
      return { id, directory, hasIndex, head, facts, excludes: await this.excludesStamp(facts), whole: split && hasIndex }
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }

  /**
   * One listing of a capture's copied index, asked for once however many read it: what a whole capture counts and
   * what the index stages (`Taken.staged`) both come from it. An index that isn't there lists nothing.
   */
  private listing(scope: string, taken: Taken): Promise<string> {
    taken.listed ??= (taken.hasIndex ? this.snapshotGit(scope, ["ls-files", "--stage", "-v", "-z"], join(taken.directory, "index")) : Promise.resolve("")).then((listing) => {
      taken.staged = stagedDigest(listing)
      return listing
    })
    return taken.listed
  }

  /** Writes a copied index whole, so it no longer reads a shared index of the checkout's. Never expires the person's shared indexes. */
  private async wholeIndex(scope: string, index: string): Promise<void> {
    await this.snapshotGit(scope, ["-c", "core.splitIndex=false", "-c", "splitIndex.sharedIndexExpire=never", "update-index", "--no-split-index"], index)
  }

  private async captureLocked(
    scope: string,
    gitDir: string,
    pins: Set<string>,
    lifetime: "retained" | "temporary" = "retained",
    shared?: ReadonlySet<string>,
    since?: Increment,
    read?: { copied: () => void; fixed: () => void; finished: () => void },
    /** A turn's own checkpoint: a file rewritten as it's read is left out (`adding`), not the checkpoint. */
    tolerant = false,
    /** What the caller took of the checkout already; without it the capture takes its own, under the caller's lock. */
    given?: Taken
  ): Promise<SnapshotRecord> {
    // Writer queries must include edits made during a multi-file read, not start after delayed publication.
    const createdAt = Date.now()
    const taken = given ?? await this.take(scope, gitDir, false)
    const { id, directory, hasIndex, head, facts } = taken
    const index = join(directory, "index")
    const workingIndex = join(directory, "working-index")
    const unreadable: string[] | undefined = tolerant ? [] : undefined
    let record: SnapshotRecord
    let releaseRead = read?.finished
    try {
      if (hasIndex) {
        if (!taken.whole) await this.wholeIndex(scope, index)
        if ((await lstat(index)).size > Math.min(MAX_INDEX_BYTES, this.retention.maxSnapshotBytes))
          throw new Error("The checkpoint exceeds its object storage limit. No workspace files were changed.")
      } else {
        await this.snapshotGit(scope, ["read-tree", "--empty"], workingIndex)
      }
      read?.copied()
      // Preview and restore call directly under their exclusive rewind lock.
      releaseRead ??= await this.reading()
      const savedIndex = hasIndex ? index : workingIndex
      const sparse = !since && facts.sparse
      // One listing of the index: each entry's tag (lower case when assumed unchanged, S when skipped), mode and stage.
      let entries = 0
      const flagged: string[] = []
      let untracked: string[] = []
      let embedded: string[] = []
      let bytes = 0
      // From the last checkpoint, only the paths that changed since are read: what the full listing finds, the last one did.
      if (since) bytes = since.bytes
      else {
      const listed = (await this.listing(scope, taken)).split("\0")
      taken.listed = undefined
      for (const line of listed) {
        if (!line) continue
        const tab = line.indexOf("\t")
        const [tag = "", , , stage] = line.slice(0, tab).split(" ")
        if (stage !== "0") throw new Error("Resolve this workspace's merge conflicts before a checkpoint can be taken")
        entries++
        // A sparse checkout's skipped entries aren't on disk, and Git itself clears the flag of one that is.
        if (/[a-z]/.test(tag) || (tag === "S" && !sparse)) flagged.push(line.slice(tab + 1))
      }
      untracked = (await this.snapshotGit(scope, ["ls-files", "--others", "--exclude-standard", "-z"], savedIndex)).split("\0").filter(Boolean)
      // A repository inside this one, untracked, lists as its folder: it is its own workspace, never this one's files.
      embedded = untracked.filter((path) => path.endsWith("/"))
      if (entries + untracked.length > MAX_FILES)
        throw new Error(`This workspace has more than ${MAX_FILES.toLocaleString("en-US")} files, past what a checkpoint holds`)
      // Only what Git must read again costs a checkpoint anything: untracked files, tracked ones whose stat changed, and those it was told not to look at.
      const modified = (await this.snapshotGit(scope, ["diff-files", "--name-only", "-z"], savedIndex)).split("\0").filter(Boolean)
      const reread = [...new Set([...untracked.filter((path) => !path.endsWith("/")), ...modified, ...flagged])]
      for (let offset = 0; offset < reread.length; offset += 64) {
        const sizes = await Promise.all(
          reread.slice(offset, offset + 64).map(async (path) => {
            try {
              return (await lstat(join(scope, path))).size
            } catch (error) {
              if (
                error instanceof Error &&
                "code" in error &&
                (error.code === "ENOENT" || error.code === "ENOTDIR")
              )
                return 0
              throw error
            }
          })
        )
        bytes += sizes.reduce((sum, size) => sum + size, 0)
        if (bytes > 256 * 1024 * 1024)
          throw new Error("This turn's new and changed files exceed the 256 MB a checkpoint holds")
      }
      }
      if (bytes > 256 * 1024 * 1024)
        throw new Error("This turn's new and changed files exceed the 256 MB a checkpoint holds")

      if (bytes > this.retention.maxSnapshotBytes)
        throw new Error(
          "The checkpoint exceeds its object storage limit. No workspace files were changed."
        )
      const objects = await privateSnapshotObjects(this.git, scope, directory, facts, this.waiting.has(scope))
      if (!since && !head.endsWith(":unborn")) {
        const previous = await this.publishing(scope, async () => {
          const previous = this.catalog.scope(scope).find((record) => !record.retiring)
          if (previous) this.pin(pins, previous.id)
          return previous
        })
        if (previous?.storage && previous.gitDir === gitDir && previous.head === head) {
          const borrowed = join(this.root, previous.id, "git/objects")
          // The capture's lease keeps this store through sealing. Git still checks the working tree, but needn't write a
          // blob already packed here. sealSnapshotObjects packs it into this checkpoint before either is pruned.
          if ((await lstat(borrowed).catch(() => null))?.isDirectory())
            objects.read = [...(objects.read ?? []), borrowed]
        }
      }
      const captureGit = (args: string[], index?: string) =>
        this.snapshotGit(scope, args, index, undefined, objects)
      if (since) {
        // The last checkpoint's working tree, with what changed since read from disk now: the turn's files as it starts.
        objects.read = [...(objects.read ?? []), join(this.root, since.prev.id, "git", "objects")]
        await captureGit(["read-tree", since.prev.tree], workingIndex)
        await this.takeChanged(scope, since, workingIndex, objects, unreadable)
        // Fixed: the agent may write from here on, and nothing the checkpoint still does reads the working tree.
        read?.fixed()
      }
      // The live index can move on immediately. Keep its saved tree reachable
      // from our checkpoint ref so Git GC cannot discard staged-only blobs.
      const stagedTree = hasIndex
        ? (await captureGit(["write-tree"], index)).trim()
        : undefined
      if (hasIndex && !since) await copyGitIndex(index, workingIndex)
      // The working copy looks at every file that is there: a flag that tells Git not to would leave a change out.
      const present = (
        await Promise.all(flagged.map(async (path) => ((await lstat(join(scope, path)).catch(() => null)) ? path : undefined)))
      ).filter((path): path is string => path !== undefined)
      // Git applies one such option a run.
      if (present.length)
        for (const option of ["--no-assume-unchanged", "--no-skip-worktree"])
          await this.snapshotGit(scope, ["update-index", option, "-z", "--stdin"], workingIndex, `${present.join("\0")}\0`, objects)
      const indexDigest = hasIndex
        ? createHash("sha256")
            .update(await readFile(index))
            .digest("hex")
        : "absent"
      if (!since)
        await this.adding(unreadable, async (skip) => {
          await captureGit(
            [...STREAMED_BLOBS, "add", "-A", ...(sparse ? ["--sparse"] : []), "--", ".", ...embedded.map((path) => `:(exclude,literal)${path.slice(0, -1)}`), ...[...skip].map((path) => `:(exclude,literal)${path}`)],
            workingIndex
          )
        })
      const tree = (await captureGit(["write-tree"], workingIndex)).trim()
      // From the last checkpoint the turn has begun, and may commit: HEAD was read before it was told.
      if (!since && (await this.head(scope)) !== head)
        throw new Error("Git HEAD changed while capturing the workspace")
      // Everything after this uses the saved indexes, trees and leased object stores, never live files.
      read?.fixed()
      if (since) entries = (await captureGit(["ls-files", "-z"], workingIndex)).split("\0").filter(Boolean).length
      const files = entries + untracked.length
      if (files > MAX_FILES) throw new Error(`This workspace has more than ${MAX_FILES.toLocaleString("en-US")} files, past what a checkpoint holds`)
      const plain = !sparse && !flagged.length && !embedded.length
      flagged.length = 0
      untracked = []
      embedded = []
      present.length = 0
      releaseRead()
      const parents = stagedTree
        ? [
            "-p",
            (
              await captureGit([
                "commit-tree",
                stagedTree,
                "-m",
                `Mako staging checkpoint ${id}`,
              ])
            ).trim(),
          ]
        : []
      const commit = (
        await captureGit([
          "commit-tree",
          tree,
          ...parents,
          "-m",
          `Mako checkpoint ${id}`,
        ])
      ).trim()
      await captureGit([
        `--git-dir=${join(directory, "git")}`,
        "update-ref",
        `refs/mako/checkpoints/${id}`,
        commit,
      ])
      await sealSnapshotObjects(
        this.git,
        scope,
        directory,
        commit,
        objects,
        this.retention.maxSnapshotBytes,
        /:([a-f0-9]{40,64})$/.exec(head)?.[1]
      )
      // A temporary state's working index is what a restore from it starts with (`restoreFiles`).
      if (lifetime !== "temporary") await rm(workingIndex, { force: true })
      const payloadBytes = await snapshotPayloadBytes(directory)
      if (payloadBytes > this.retention.maxSnapshotBytes)
        throw new Error(
          "The checkpoint exceeds its object storage limit. No workspace files were changed."
        )
      record = {
        id,
        scope,
        createdAt,
        files,
        gitDir,
        head,
        tree,
        commit,
        storage: { kind: "private", bytes: payloadBytes },
        indexDigest,
      }
      if (shared?.size) record.shared = [...shared].slice(0, 64)
      // Its tree holds what the index held for each, not the file: a rewind to it leaves the file as it finds it.
      if (unreadable?.length) {
        record.unreadable = unreadable
        hostWarn("checkpoints", "a checkpoint left out files rewritten as it read them", { files: unreadable.length })
      }
      if (plain && !unreadable?.length) this.plain.add(id)
      if (lifetime === "temporary") return record
      await this.publishing(scope, async () => {
        // Sealing copied every borrowed object this checkpoint adds to HEAD; admission may now expire its source.
        this.unpin(pins)
        this.pin(pins, id)
        // A pass removes at most 64 checkpoints; this one's room may take more.
        try {
          while (await this.pruneLocked(scope, gitDir, undefined, payloadBytes));
          if (
            (await retainedSnapshotBytes(this.catalog, this.root, scope)) +
              (this.orphanBytes.get(scope) ?? 0) +
              payloadBytes >
            this.retention.maxStorageBytes
          ) hostWarn("checkpoints", "Workspace rewind storage is over budget; retaining the new checkpoint.")
        } catch {
          hostWarn("checkpoints", "Workspace rewind eviction failed; retaining the new checkpoint over budget.")
        }
        this.budget.saving(payloadBytes, id)
        this.taken.add(id)
        await this.catalog.insert(record)
      })
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    } finally {
      releaseRead?.()
    }
    await writeOwner(directory, { owner: "mako-checkpoint", scope, pid: process.pid, state: "committed" })
    return record
  }
  private async changedPaths(
    from: SnapshotRecord,
    to: SnapshotRecord,
    stores: readonly string[] = []
  ): Promise<string[]> {
    return (
      await this.snapshotGit(
        from.scope,
        [
          "diff-tree",
          "--no-commit-id",
          "--name-only",
          "-r",
          "-z",
          from.tree,
          to.tree,
        ],
        undefined,
        undefined,
        { read: [...this.objects(from, to).read, ...stores] }
      )
    )
      .split("\0")
      .filter(Boolean)
  }
  private async treeFiles(
    record: SnapshotRecord,
    stores: readonly string[] = []
  ): Promise<Map<string, string>> {
    const lines = (
      await this.snapshotGit(
        record.scope,
        ["ls-tree", "-rz", record.tree],
        undefined,
        undefined,
        { read: [...this.objects(record).read, ...stores] }
      )
    )
      .split("\0")
      .filter(Boolean)
    return new Map(
      lines.map((line) => {
        const separator = line.indexOf("\t")
        return [line.slice(separator + 1), line.slice(0, separator)]
      })
    )
  }
  private async assertRecoverable(
    current: SnapshotRecord,
    backup: SnapshotRecord,
    target: SnapshotRecord
  ): Promise<void> {
    if (
      current.head !== target.head ||
      current.scope !== target.scope ||
      current.gitDir !== target.gitDir
    )
      throw new Error("The workspace identity changed during rewind")
    if (
      current.indexDigest !== backup.indexDigest &&
      current.indexDigest !== target.indexDigest
    )
      throw new Error(
        "Staged changes were modified after rewind began. Recovery has stopped to preserve them."
      )
    const [now, before, after] = await Promise.all(
      [current, backup, target].map((record) => this.treeFiles(record))
    )
    const paths = new Set([...now.keys(), ...before.keys(), ...after.keys()])
    for (const path of paths)
      if (
        now.get(path) !== before.get(path) &&
        now.get(path) !== after.get(path)
      )
        throw new Error(
          `File changed after rewind began: ${path}. Recovery has stopped to preserve it.`
        )
  }
  private async ownedDirectory(
    scope: string,
    path: string,
    files: Map<string, string>
  ): Promise<boolean> {
    const info = await lstat(join(scope, path))
    if (!info.isDirectory()) return false
    const pending = [path]
    let seen = 0
    while (pending.length) {
      const directory = pending.pop()
      if (directory === undefined) break
      for (const entry of await readdir(join(scope, directory), {
        withFileTypes: true,
      })) {
        if (++seen > 20_000) return false
        const child = `${directory}/${entry.name}`
        if (entry.isDirectory()) pending.push(child)
        else if (!files.has(child)) return false
      }
    }
    return true
  }

  /**
   * `tree` with each of `paths` as `other` holds it, or not there when `other` hasn't it: what a checkpoint that
   * couldn't read those files (`unreadable`) is taken as beside another. The new tree goes into `scratch`'s store.
   */
  private async substituted(scope: string, tree: string, other: string, paths: readonly string[], stores: readonly string[], scratch: string): Promise<{ tree: string; stores: string[] }> {
    const repository = (await this.snapshotGit(scope, ["rev-parse", "--path-format=absolute", "--git-path", "objects"])).trim()
    const written = join(scratch, "objects")
    await mkdir(written, { recursive: true, mode: 0o700 })
    const objects = { write: written, read: [repository, ...stores] }
    const index = join(scratch, `substituted-${randomUUID()}`)
    await this.snapshotGit(scope, ["read-tree", tree], index, undefined, objects)
    const held = new Map<string, string>()
    for (const line of (await this.snapshotGit(scope, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", other, "--", ...paths], undefined, undefined, objects)).split("\0")) {
      const tab = line.indexOf("\t")
      if (tab > 0) held.set(line.slice(tab + 1), line.slice(0, tab).split(" ").filter((_, index) => index !== 1).join(" "))
    }
    const none = `0 ${"0".repeat(tree.length)}`
    await this.snapshotGit(scope, ["update-index", "-z", "--index-info"], index, paths.map((path) => `${held.get(path) ?? none}\t${path}\0`).join(""), objects)
    return { tree: (await this.snapshotGit(scope, ["write-tree"], index, undefined, objects)).trim(), stores: [written] }
  }

  /**
   * What a rewind to `target` writes: its tree, but each file it couldn't read whole (`unreadable`) as `current` holds
   * it, so the rewind leaves that file as it finds it rather than writing what the index held (`keptAsIs`).
   */
  private async restorable(current: SnapshotRecord, target: SnapshotRecord, scratch: string): Promise<{ record: SnapshotRecord; stores: string[] }> {
    if (!target.unreadable?.length) return { record: target, stores: [] }
    const { tree, stores } = await this.substituted(target.scope, target.tree, current.tree, target.unreadable, this.objects(current, target).read, scratch)
    return { record: { ...target, tree }, stores }
  }

  private async restoreFiles(
    current: SnapshotRecord,
    saved: SnapshotRecord
  ): Promise<void> {
    await this.validateRepository(saved)
    const temporary = await mkdtemp(join(this.root, "restore-"))
    try {
      const { record: target, stores } = await this.restorable(current, saved, temporary)
      const currentFiles = await this.treeFiles(current)
      const targetFiles = await this.treeFiles(target, stores)
      // read-tree --reset may overwrite ignored files. Refuse such collisions before
      // it runs, and never traverse a directory replaced with an outside symlink.
      for (const path of await this.changedPaths(current, target, stores)) {
        let parent = dirname(join(target.scope, path))
        while (parent !== target.scope) {
          const stat = await lstat(parent).catch(() => null)
          if (stat?.isSymbolicLink())
            throw new Error(
              `Cannot rewind through a symbolic-link directory: ${path}`
            )
          parent = dirname(parent)
        }
        if (
          targetFiles.has(path) &&
          !currentFiles.has(path) &&
          await present(join(target.scope, path)) &&
          !(await this.ownedDirectory(target.scope, path, currentFiles))
        )
          throw new Error(
            `Rewind would overwrite an ignored or unrecorded path: ${path}`
          )
      }
      const index = join(temporary, "index")
      if (target.storage)
        await importSnapshotObjects(this.git, target.scope, join(this.root, target.id))
      // The current state's own working index knows each file's stat, so Git rewrites only the files that differ;
      // an index read from its tree knows none, and Git would read every file again.
      const working = join(this.root, current.id, "working-index")
      if (await present(working)) await copyGitIndex(working, index)
      else
        await this.snapshotGit(
          target.scope,
          ["read-tree", current.tree],
          index,
          undefined,
          this.objects(current, target)
        )
      await this.snapshotGit(
        target.scope,
        ["read-tree", "--reset", "-u", target.tree],
        index,
        undefined,
        { read: [...this.objects(current, target).read, ...stores] }
      )
      const destination = join(target.gitDir, "index")
      if (target.indexDigest !== "absent") {
        // The actual index.lock is held by locked(). Rename on the same filesystem.
        const staged = join(target.gitDir, `mako-index-${randomUUID()}`)
        try {
          await cloneFile(join(this.root, target.id, "index"), staged)
          const { rename } = await import("node:fs/promises")
          await rename(staged, destination)
        } finally {
          await rm(staged, { force: true })
        }
      } else await rm(destination, { force: true })
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
}

/** A workspace of several repositories compared repository by repository, their files under each one's folder. */
/** A comparison of trees made on first read (`CheckpointTrees.unreadable`); its scratch store goes when it closes. */
class SubstitutedComparison implements CheckpointComparison {
  readonly root: string
  private readonly made: () => Promise<{ scratch: string; comparison: TreeComparison }>
  private pending: Promise<{ scratch: string; comparison: TreeComparison }> | undefined

  constructor(root: string, make: (scratch: string) => Promise<TreeComparison>, scratch: () => Promise<string>) {
    this.root = root
    this.made = async () => {
      const folder = await scratch()
      try {
        return { scratch: folder, comparison: await make(folder) }
      } catch (error) {
        await rm(folder, { recursive: true, force: true })
        throw error
      }
    }
  }

  private comparison() {
    this.pending ??= this.made()
    return this.pending
  }

  async files(): ReturnType<TreeComparison["files"]> {
    return (await this.comparison()).comparison.files()
  }

  async preview(path: string): ReturnType<TreeComparison["preview"]> {
    return (await this.comparison()).comparison.preview(path)
  }

  close(): void {
    const pending = this.pending
    this.pending = undefined
    void pending?.then(({ scratch, comparison }) => {
      comparison.close()
      return rm(scratch, { recursive: true, force: true })
    }, () => undefined)
  }
}

class GroupComparison implements CheckpointComparison {
  readonly root: string
  private readonly parts: { path: string; comparison: CheckpointComparison }[]

  constructor(root: string, parts: { path: string; comparison: CheckpointComparison }[]) {
    this.root = root
    // The deepest folder first, so a submodule's file is its own, not its parent's.
    this.parts = [...parts].sort((left, right) => right.path.length - left.path.length)
  }

  async files(): ReturnType<TreeComparison["files"]> {
    const listed = await Promise.all(this.parts.map(async (part) => (await part.comparison.files()).map((file) => ({ ...file, path: part.path === "." ? file.path : `${part.path}/${file.path}` }))))
    return listed.flat().sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  }

  preview(path: string): ReturnType<TreeComparison["preview"]> {
    const part = this.parts.find((candidate) => candidate.path === "." || path.startsWith(`${candidate.path}/`))
    if (!part) return Promise.resolve({ kind: "unavailable", reason: "This file isn't in any of the workspace's repositories." })
    return part.comparison.preview(part.path === "." ? path : path.slice(part.path.length + 1))
  }

  close(): void {
    for (const part of this.parts) part.comparison.close()
  }
}
