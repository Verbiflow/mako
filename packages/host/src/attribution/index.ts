import type { CataloguedSession } from "./writer-paths.js"
export { harnessStores, harnessScratch, sessionFolders, sessionIds, outsideFolders, rootId, type CataloguedSession } from "./writer-paths.js"
import { locate, type Git } from "@mako/git"
import type { ContentRef, ExactBounds, MakoWrite, MakoWriting, PathMap, ThreadFileHistory } from "@mako/protocol"
import type { ChildSource } from "@mako/sessions"
import type { ToolEffects } from "@mako/sessions/tool-effects"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { homedir, hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { folderOf, kept } from "../base/path-style.js"
import type { HostJobs } from "../base/host-jobs.js"
import { onMac } from "../base/platform.js"
import type { MethodTable } from "../base/methods.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { workspaceWrites, type WorkspaceWrite } from "../base/workspace-writes.js"
import type { LiveBatch } from "../contracts/live-conversations.js"
import type { FileWriters } from "../contracts/workspace-snapshots.js"
import { writersSince } from "./writers-since.js"
import { HISTORY_SCRATCH } from "../contracts/watcher-child.js"
import type { ChangeUsage, LostVersion, ThreadChangeSummary } from "../contracts/thread-changes.js"
import type { TurnChangedFile, TurnChanges } from "../contracts/turn-changes.js"
import { JournalReader } from "./journal-reader.js"
import { AttributionWriter } from "./writer-client.js"
import { WriterPathsSchema, WriterCollectionSchema, type WriterMemory } from "./writer-protocol.js"
import { JournalStore, type MoveRecord } from "./journal-store.js"
import { PlacedSessionSchema, SharedJournal, sharedJournalFolder, type SharingStatus } from "./shared-journal.js"
import type { ChosenFile, FileReferenceSource, FileResolution, FileSpelling, FileSpellings, MovedPaths } from "../contracts/file-references.js"
import { spellingPath } from "../files/index.js"
import { MAX_SPELLINGS, type ReferenceSource } from "./thread-files.js"
import { threadHistory, type CarryResult } from "./thread-history.js"
import { projectRepositories } from "../git/index.js"
import type { BackfillResult } from "./backfill.js"
import { LiveActivity, reportedEffect } from "./live-activity.js"
import { within } from "./paths.js"
import type { SystemHistory, TreeWatcher } from "./ports.js"
import { changes, hunks, outsideCounts, partition, restorable, RETENTION_DAYS, shares, storedView, type CheckoutHunk, type CheckoutShares, type JournalView, type Partition, type PartitionOptions, type Restorable, type ThreadChanges } from "./queries.js"
import { threadTrees, type ThreadTree } from "./thread-tree.js"
import { runningIn, type ShownPair, type UndoPlan } from "./turn-lines.js"
import type { TurnUndoScope, WriterRun } from "../contracts/turn-review.js"
import type { RescanFootprint } from "../contracts/mako-footprint.js"
import { SETTLE_MS } from "./tracker.js"
import { TRAIL_MS } from "./evidence.js"

export { threadFingerprint } from "./checkpoint-fingerprints.js"
export { JournalStore } from "./journal-store.js"
export { readOnlyCommand } from "./read-only.js"
export { LaptopTracker, type TrackerOptions, type TrackerRepository } from "./tracker.js"
export { changes, changeUsage, classOf, hunks, partition, restorable, shares, side, storedView, threadTotals, turnChanges, unattributed, writerOf, type ChangeClass, type CheckoutHunk, type CheckoutShares, type FileVersion, type JournalView, type Partition, type PartitionFile, type PartitionOptions, type Restorable, type Share, type ThreadChanges, type UncertainChange, type WholeHunk } from "./queries.js"
export { threadTrees, type ThreadTree } from "./thread-tree.js"
export { runningIn, turnOnlyPair, turnWriters, undoPlan, type Hand, type ShownPair, type UndoPlan, type UndoWrite } from "./turn-lines.js"
export { LOST_LISTED, lostVersions, restoreVersion } from "./recovery.js"
export { contentRef, decodeText, isText, STORE_LIMIT } from "./content.js"
export { diffLines, splitLines } from "./line-diff.js"
export { LiveActivity, reportedEffect } from "./live-activity.js"
export { writtenPaths } from "./written-paths.js"
export { gitRepository, nodeFileSystem, watcherEvents, type SystemHistory, type TreeWatcher } from "./ports.js"
export { attributionStatus, type AttributionStatus } from "./status.js"
export { carryHistory, threadHistory, type CarryResult } from "./thread-history.js"
import { attributionStatus, type AttributionStatus } from "./status.js"

/** How long after a change the journal may still give it another author: a turn is counted for good once this has passed since it ended. */
export const ATTRIBUTION_SETTLE_MS = SETTLE_MS

/** A day of retention, the unit Settings will offer. */
const DAY_MS = 86_400_000
/** `changes` as counts, for the debugging script; the weak footprint is a count, never a list. */
export function changeSummary(found: ThreadChanges): ThreadChangeSummary {
  return {
    files: { created: found.files.created.length, changed: found.files.modified.length, deleted: found.files.deleted.length, renamed: found.files.renamed.length },
    lines: found.lines,
    commands: found.commands.length,
    outside: outsideCounts(found),
    maybe: found.maybe,
  }
}

/** What windows ask the journal: a Thread's changes made, every Thread's, versions lost from disk, and putting one back. */
export function declareAttributionMethods(methods: MethodTable, attribution: () => Attribution | undefined): void {
  // These reads come from opening the window's changes/usage view, not background journal polling.
  const forWindowView = () => {
    const journal = attribution()
    journal?.retryFromPerson()
    return journal
  }
  methods.handle("mako:thread-changes", async (thread: string): Promise<ThreadChangeSummary | null> => (await forWindowView()?.threadChanges(thread)) ?? null)
  methods.handle("mako:change-usage", async (): Promise<ChangeUsage | null> => (await forWindowView()?.changeUsage()) ?? null)
  // Null while the journal isn't open: the window links as it did before, unchecked.
  methods.handle("mako:resolve-file-references", async (source: FileReferenceSource, spellings: FileSpellings): Promise<FileResolution[] | null> =>
    (await attribution()?.resolveFiles(source, spellings)) ?? null)
  methods.handle("mako:choose-file-reference", (source: FileReferenceSource, spelling: FileSpelling, path: ChosenFile): void => attribution()?.chooseFile(source, spelling, path))
  methods.handle("mako:lost-versions", async (target: { thread: string } | { path: string }): Promise<LostVersion[]> => (await attribution()?.lost(target)) ?? [])
  methods.handle("mako:restore-version", (root: string, entry: number): Promise<{ path: string }> => {
    const journal = attribution()
    if (!journal) throw new Error("Mako's record of changes isn't open yet. Try again in a moment.")
    return journal.restore(root, entry)
  })
}

export interface AttributionDeps {
  dataRoot: string
  /** What every host of this user shares (`HostEnvironment.userRoot`): the device's one journal is kept there. */
  userRoot: string
  /** The installed app's data root, whose own journal from before sharing a first shared journal can start from. */
  defaultDataRoot?: string
  /** This host as the others on the device name it: the app and its profile. */
  label: string
  git: Git
  /** The host's tree watch, on its one watcher child. */
  watch: TreeWatcher
  /** The system's history, where it keeps one (FSEvents). */
  history?: SystemHistory
  /** How late the tree watch delivers now (`TrackerOptions.deliveryLagMs`). */
  deliveryLagMs?(): number
  /** HEAD moving in a Git folder outside the checkout (a linked worktree's). */
  watchGitDir?(folder: string, moved: () => void): { close(): void }
  jobs: HostJobs
  /** Folders whose churn is never a Thread's work: the harnesses' stores. Asked again as sessions appear. */
  stores(): readonly string[]
  /** The Thread a live conversation belongs to. */
  placement(conversationId: string): { thread: string; session: string } | undefined
  /** What the live conversations know of one: its folder, harness and the harness's own record. */
  session(conversationId: string): { cwd?: string; harness?: string; record?: string } | undefined
  /** The harnesses' records of a session's child agents, and opening one. */
  children?: ChildSource
  /**
   * Every catalogued session on this device, with this host's Thread for it:
   * whose records backfill reads, whose churn a turn's footprint leaves out.
   */
  catalogued?(): readonly CataloguedSession[]
  /** Sessions another app is running now, by record path (the catalog's activity). */
  running?(): Readonly<Record<string, { status: string }>>
}

/** A call's exact bounds, as a hook its harness ran around the tool reported them (the harnesses' `liveCallBounds`). */
export interface ReportedBounds {
  /** The live conversation's id. */
  conversation: string
  /** The tool call's id, as the conversation's tool updates name it. */
  call: string
  status: "completed" | "failed"
  exact: ExactBounds
}

/** Who changed what in every checkout Threads work in: the journal, what feeds it, and what it answers. */
export interface Attribution {
  /** A person opened a view of the journal; bounded independently of background reads and writes. */
  retryFromPerson(): void
  /** A batch the live conversations sent: turns, tool calls and background work starting and ending. */
  live(batch: LiveBatch): void
  /** A finished call's reported effects, from the live engine. */
  effects(conversation: string, call: ToolEffects): void
  /** A call's exact bounds, from a hook its harness ran around the tool (`liveCallBounds`). */
  bounds(bounds: ReportedBounds): void
  /** Who changed each of these files (absolute) since `since`, for a rewind's preview. */
  rewindWriters(paths: readonly string[], since: number): FileWriters
  mako(write: MakoWrite): MakoWriting
  hunks(checkout: string): CheckoutHunk[]
  changes(thread: string): ThreadChanges
  /**
   * The paths outside its checkouts the journal ties to the Thread (`ThreadChanges.outside`), read alone: `changes`
   * reads every entry and call the Thread ever made, which a move's reading asked for every half minute.
   */
  outside(thread: string): ThreadChanges["outside"]
  partition(checkout: string, thread: string, options?: PartitionOptions): Partition
  /**
   * `partition` without `options`, read on a worker from what the journal committed, never on the host's thread: what
   * work that runs on its own (a Thread's checkpoint as it writes) asks, and a move. Rejects if the worker can't answer.
   */
  partitionOffLoop(checkout: string, thread: string, options?: PartitionOptions): Promise<Partition>
  /** Constant-size identity, partitioning and hashing only on the journal reader. */
  checkpointFingerprint(checkout: string, thread: string): Promise<string>
  /** How the checkout's changes divide by whose they are, for one Thread. */
  shares(checkout: string, thread: string): CheckoutShares
  /** `shares`, read on the worker as `partitionOffLoop` is: a move reads both, of every changed file in the checkout. */
  sharesOffLoop(checkout: string, thread: string): Promise<CheckoutShares>
  /** Every change heard so far journaled. */
  settled(checkouts?: readonly string[]): Promise<void>
  /** Only these checkouts, without lost-event rescans; false while incomplete, never a rejected readiness or move. */
  heard(checkouts: readonly string[]): Promise<boolean>
  /**
   * Track each repository of `checkout` if nothing has yet, so a move can
   * divide it; what it holds uncommitted then is journaled as before tracking.
   */
  track(checkout: string): Promise<void>
  /** The commit the journal measures a repository from; undefined when it isn't tracked. */
  head(repository: string): string | null | undefined
  /** A version the journal keeps. */
  blob(ref: ContentRef): Uint8Array | undefined
  /** The Thread's side of each repository of `checkout` as a Git tree, without touching the checkout. */
  threadTrees(checkout: string, thread: string): Promise<ThreadTree[]>
  restorable(target: { root: string; path: string } | { thread: string }): Restorable[]
  /**
   * Read back from the records of sessions that worked in `checkout` which
   * of its unsure uncommitted lines they wrote, within `budgetMs`; a move
   * asks first, so it takes what's the Thread's without asking the person.
   */
  readBack(checkout: string, budgetMs?: number): Promise<BackfillResult | undefined>
  /** "Changes made" by a Thread, in counts: the sum of its turns' summaries, read on the journal's reader. */
  threadChanges(thread: string): Promise<ThreadChangeSummary>
  /**
   * Count what a Thread's turn changed, from the journal as it stands
   * (`countingTurn`, a slice at a time); `settling` while its entries may
   * still be given another author. Undefined while the journal isn't open.
   */
  countTurn(thread: string, turn: string, state: TurnChanges["state"]): Promise<TurnChanges | undefined>
  /** Whether every change by `at` has its author for good, so a turn that ended then can be counted once and for all. */
  settledThrough(at: number): boolean
  /**
   * Resolves once every change by `at` has its author for good, as the journal's writer says it (`settledThrough`
   * of the tracker), or after `withinMs`; on a host that only follows the journal, after a quarter of the settle time.
   */
  settledAfter(at: number, withinMs: number): Promise<void>
  /** Keep a turn's summary beside the entries, for "changes made" to sum. */
  counted(summary: TurnChanges, session: string): void
  /** The Thread's turns with entries after `after`, each with its newest: a summary counted through less is behind. */
  turnsChangedAfter(thread: string, after: number): Map<string, number>
  /**
   * Who wrote each changed line of a turn's diff of one of its record's
   * files (`turn-lines.ts`), on the journal's sides or on `shown`'s; undefined
   * when a version isn't kept or the file isn't text. This and the two after are read on the journal's reader: each
   * decompresses and walks every version of the files it reads.
   */
  turnWriters(thread: string, turn: string, file: TurnChangedFile, shown?: ShownPair): Promise<WriterRun[] | undefined>
  /** The turn's diff of one file with only its own lines changed. */
  turnOnly(thread: string, turn: string, file: TurnChangedFile): Promise<{ before: string | null; after: string | null } | undefined>
  /** How to take a turn's or the Thread's own lines back out of the files in `checkout`, as they are now. */
  undoPlan(thread: string, scope: TurnUndoScope, checkout: string): Promise<UndoPlan>
  /** A turn or background work running in `checkout` on any host of this journal; undefined when none is. */
  running(checkout: string): { thread: string; kind: "turn" | "background" } | undefined
  /** "Changes made" by every Thread on this device over the journal's window, for Settings › Usage; read on the journal's reader. */
  changeUsage(): Promise<ChangeUsage>
  /** Which file each spelling in a message means, from its Thread's touches, folders, places and renames. */
  resolveFiles(source: FileReferenceSource, spellings: readonly string[]): Promise<FileResolution[]>
  /** The person picked `path` for `spelling` in the source's Thread: its answers link there from now on, on every host of this journal. */
  chooseFile(source: FileReferenceSource, spelling: string, path: string): void
  /**
   * The Thread's file history as this journal knows it, its own part and the
   * parts carried here, for a move to carry to the machine the Thread lands
   * on: that machine then resolves its answers' file names the same.
   */
  threadHistory(thread: string): ThreadFileHistory
  /** Take a Thread's file history carried from another journal, through the journal's owner. `map`: where its paths are here, where they differ. */
  carryThreadHistory(history: ThreadFileHistory, map?: PathMap): Promise<CarryResult>
  /** What a Thread's agent should hear when its checkout moves from the folder `from` to `to`: files it used that were renamed since or stayed behind. */
  movedPaths(thread: string, from: string, to: string): Promise<MovedPaths | undefined>
  /** A move, a "Put back" or a "Bring these", counted for `changeUsage`. */
  moved(move: Omit<MoveRecord, "at">): void
  /** Versions the journal keeps that the disk no longer has: the last of each file a Thread wrote, or one file's. */
  lost(target: { thread: string } | { path: string }): Promise<LostVersion[]>
  /** Write a kept version back, keeping what the file holds now as a version too. The person asked, so it's theirs. */
  restore(root: string, entry: number): Promise<{ path: string }>
  failure(): string | undefined
  status(): AttributionStatus & { sharing: SharingStatus }
  /** The rescans for lost events this host's tracker made lately; null where another host owns the journal. */
  rescans(): RescanFootprint | null
  /** What this host's journal writer holds in memory, as its last snapshot said; undefined where it runs none. */
  writerMemory(): WriterMemory | undefined
  close(): Promise<void>
}

/** The machine's temporary folders, as the watcher reports their paths: the user's `$TMPDIR` and the shared one. */
function temporaryFolders(): string[] {
  const own = (() => {
    try {
      return realpathSync(tmpdir())
    } catch {
      return tmpdir()
    }
  })()
  return [...new Set([own, onMac() ? "/private/tmp" : "/tmp"])]
}

/** `folders` less any inside another of them. */
function outermost(folders: readonly string[]): string[] {
  const unique = [...new Set(folders)]
  return unique.filter((folder) => !unique.some((other) => other !== folder && within(other, folder)))
}

/** A turn re-asks the owner to track its checkout at most this often: the owner may have let it go as idle. */
const RETRACK_MS = 10 * 60_000

/** The shared journal once it's open; what it calls while it opens reads it through this. */
interface Sharing {
  journal?: SharedJournal
}

export async function openAttribution(deps: AttributionDeps): Promise<Attribution> {
  const home = homedir()
  const temporary = temporaryFolders()
  /** Mako's own folders: never a Thread's footprint, and its busiest writers, so history reads leave them to fseventsd. */
  const own = outermost([deps.dataRoot, deps.userRoot, join(home, ".mako"), join(temporary[0]!, HISTORY_SCRATCH)])
  const folder = sharedJournalFolder(deps.userRoot)
  const journalFile = join(folder, "journal.sqlite")
  const sharing: Sharing = {}
  let activeFile = journalFile
  const writer = new AttributionWriter(deps, {
    dataRoot: deps.dataRoot, userRoot: deps.userRoot, defaultDataRoot: deps.defaultDataRoot, label: deps.label, hostPid: process.pid,
    home, temporary, own, history: Boolean(deps.history), children: Boolean(deps.children), catalogued: Boolean(deps.catalogued), running: Boolean(deps.running),
  }, {
    applied: () => sharing.journal?.applied() ?? Promise.resolve(),
    readBack: (result) => {
      if (result?.partial) hostLog("attribution", "a read-back pass ran out of its budget; the next reads on", { sessions: result.sessions, ms: result.ms })
    },
    settled: (through) => {
      for (const waiter of settledWaiters) if (through >= waiter.at) waiter.done()
    },
  })
  /** Turns waiting for the journal's writer to say their changes are settled (`settledAfter`). */
  const settledWaiters = new Set<{ at: number; done(): void }>()
  /** The journal another host owns, read from the file, and its view as of the last commit read. */
  let reader: { store: JournalStore; version: number; view?: JournalView } | undefined

  // This device's sessions as the journal reads them: the catalog, with the Threads followers run their sessions in.
  const catalogued = (): readonly CataloguedSession[] => {
    const own = deps.catalogued?.() ?? []
    const placed = new Map((writer.snapshot()?.followers ?? []).flatMap((follower) => [...follower.placed]))
    if (!placed.size) return own
    return own.map((session) => {
      const thread = session.threadId ? undefined : placed.get(session.path)
      return thread ? { ...session, threadId: thread.thread, sessionId: thread.session } : session
    })
  }
  /** A message's Thread and folders: a live conversation's from the live engine, a record's from the catalog. */
  const referenceSource = (source: FileReferenceSource): ReferenceSource | undefined => {
    if (source.liveId) {
      const live = deps.session(source.liveId)
      // A missing route must never turn an absolute spelling into a match on the viewing device.
      if (!live) return undefined
      return { thread: deps.placement(source.liveId)?.thread, cwd: live.cwd, current: live.cwd ? [live.cwd] : [], asOf: source.asOf }
    }
    const session = source.threadPath ? catalogued().find((one) => one.path === source.threadPath) : undefined
    const current = [session?.currentCwd ?? session?.cwd, ...(session?.worktrees ?? []).map((worktree) => worktree.path)].filter((folder) => folder !== undefined)
    return { thread: session?.threadId, cwd: session?.cwd, current, asOf: source.asOf }
  }
  /** The read worker belongs to this followed connection, not merely its path (a new owner may reopen that path). */
  let offLoop: { source: NonNullable<typeof reader>; reader: JournalReader } | undefined
  const releasingReaders = new Set<Promise<void>>()
  let readerReleaseFailure: { error: unknown } | undefined
  let closing = false
  let closePromise: Promise<void> | undefined
  const retireReader = () => {
    const prior = offLoop
    offLoop = undefined
    if (!prior) return
    const released = (async () => {
      try { await prior.reader.close() }
      catch (error) { readerReleaseFailure ??= { error } }
    })()
    releasingReaders.add(released)
    void released.then(() => releasingReaders.delete(released))
  }
  const offLoopReader = (): JournalReader => {
    if (closing || !reader || reader.store.closed) throw new Error("The record of changes closed.")
    if (offLoop?.source !== reader) {
      retireReader()
      offLoop = { source: reader, reader: new JournalReader(activeFile, deps.git) }
    }
    return offLoop.reader
  }
  /**
   * A read a window or a move asks, made on the journal's reader from what it committed: one that grows with a Thread's
   * history or a checkout's changes never runs on the host's thread. Rejects if the reader can't answer.
   */
  const offLoopRead = async <T>(read: (reader: JournalReader) => Promise<T>): Promise<T> => {
    if (!reader) throw new Error("Mako's record of changes isn't open yet. Try again in a moment.")
    if (releasingReaders.size) await Promise.all(releasingReaders)
    if (readerReleaseFailure) throw readerReleaseFailure.error
    return read(offLoopReader())
  }

  /**
   * Every file event this host sent its writer taken before `settled` asks: the events go on the writer's port, and
   * `settled` on the journal's socket, so without this the answer could come before a change heard just before it (a
   * rename right as a turn ended, missing from a move's notice). A host with no writer of its own sends none.
   */
  const heardAll = (): Promise<void> => writer.command({ kind: "heard" }).then(() => undefined, () => undefined)
  const heard = (checkouts: readonly string[]): Promise<boolean> => heardAll()
    .then(() => journal.writes.settled({ rescans: false, checkouts }))
    .then((complete) => complete !== false)
    .catch((error: Error) => {
      hostWarn("attribution", "a scoped journal read is not settled; continuing on existing evidence", { checkouts: checkouts.join(", "), error: error.message })
      return false
    })

  const view = (): JournalView => {
    if (!reader) throw new Error("Mako's record of changes isn't open yet. Try again in a moment.")
    const version = reader.store.dataVersion()
    if (!reader.view || version !== reader.version) {
      reader.view = storedView(reader.store)
      reader.version = version
    }
    return reader.view
  }

  try {
    sharing.journal = await SharedJournal.open({
    folder,
    host: { pid: process.pid, dataRoot: deps.dataRoot, label: deps.label },
    startOwner: async (privateReason) => {
      const state = await writer.ensure(privateReason)
      activeFile = state.path
      return state.address
    },
    own: async () => { throw new Error("A host never opens the attribution writing owner on its own thread.") },
    follow: () => {
      retireReader()
      reader?.store.close()
      reader = { store: JournalStore.open(activeFile, { device: hostname(), readOnly: true }), version: -1 }
    },
    alone: async () => { throw new Error("A private attribution writer runs off-thread too.") },
    log: (message, facts) => hostLog("attribution", message, facts),
    })
  } catch (error) {
    const [cleanup] = await Promise.allSettled([writer.close()])
    if (cleanup.status === "rejected") throw new AggregateError([error, cleanup.reason], "Attribution could not open or close its writer", { cause: error })
    throw error
  }
  const journal = sharing.journal

  // A follower tells the owner which of the device's sessions are its Threads', so their work is read as theirs.
  let toldSessions = ""
  const tellSessions = () => {
    if (journal.role().kind !== "follower") return
    const since = Date.now() - RETENTION_DAYS * DAY_MS
    const sessions = (deps.catalogued?.() ?? []).flatMap((session) => {
      const placed = session.threadId && session.sessionId && (!session.updatedAt || Date.parse(session.updatedAt) >= since)
        ? PlacedSessionSchema.safeParse({ path: session.path, thread: session.threadId, session: session.sessionId })
        : undefined
      return placed?.success ? [placed.data] : []
    })
    const told = JSON.stringify(sessions)
    if (told === toldSessions) return
    toldSessions = told
    journal.writes.sessions(sessions)
  }
  journal.onRole((role) => {
    if (role.kind === "follower") {
      toldSessions = ""
      tellSessions()
    }
  })
  tellSessions()

  /** Each folder a turn ran in, the checkout it's in once known, and its repositories. */
  const checkouts = new Map<string, string | null>()
  const repositories = new Map<string, readonly string[]>()
  const resolving = new Map<string, Promise<void>>()
  /** When each repository was last asked to be tracked. */
  const asked = new Map<string, number>()
  const ensure = (root: string) => {
    const now = Date.now()
    if (now - (asked.get(root) ?? 0) < RETRACK_MS) return
    asked.set(root, now)
    journal.writes.track(root).catch((error: Error) => {
      asked.delete(root)
      hostWarn("attribution", "a checkout could not be tracked", { root, error: error.message })
    })
  }
  const working = (cwd: string) => {
    if (cwd === home || folderOf(cwd) === cwd) return
    const known = repositories.get(cwd)
    if (known) return known.forEach(ensure)
    if (resolving.has(cwd)) return
    const done = (async () => {
      const found = await locate(deps.git, cwd).catch(() => null)
      const roots = found ? [found.root] : await projectRepositories(deps.git, cwd).then((result) => ("roots" in result ? result.roots : []), () => [])
      checkouts.set(cwd, found ? found.root : roots.length ? cwd : null)
      repositories.set(cwd, roots)
      roots.forEach(ensure)
    })().catch((error: Error) => {
      hostWarn("attribution", "a checkout could not be tracked", { cwd, error: error.message })
    }).finally(() => resolving.delete(cwd))
    resolving.set(cwd, done)
  }
  const activity = new LiveActivity({
    tracker: { activity: (mark) => journal.writes.activity(mark), reported: (call) => journal.writes.reported(call) },
    placement: deps.placement,
    session: deps.session,
    checkout: (cwd) => checkouts.get(cwd) ?? undefined,
    working,
    now: () => Date.now(),
  })
  // Mako's own writes: Git commands it ran, files the person saved through it.
  const unwatch = workspaceWrites.subscribe((write: WorkspaceWrite) => {
    if (!write.paths.length) return
    journal.writes.makoWrote({ kind: write.kind, operation: write.operation.slice(0, 200), paths: write.paths.slice(0, 4096) }, write.startedAt, write.endedAt)
  })
  // Sessions imported since, moved since, or lines that turned unsure: a pass opens only those. The writer answers as
  // the pass starts and says when it ends (`readBack` above): a pass can take longer than any ask waits.
  deps.jobs.every("read back unsure lines", 10 * 60_000, async () => {
    await writer.command({ kind: "read-back" })
  }, { firstAfterMs: 60_000 })
  deps.jobs.every("tell the owner this Mako's sessions", 10 * 60_000, tellSessions, { firstAfterMs: 10 * 60_000 })
  // On a worker with a connection of its own: on the host's thread it held the loop 2.4 to 3.9 s an hour.
  deps.jobs.every("collect attribution content", 60 * 60_000, async () => {
    const collected = WriterCollectionSchema.parse(await writer.command({ kind: "collect" }).catch((error: Error) => {
      hostWarn("attribution", "kept content could not be collected; trying again next hour", { error: error.message })
      return undefined
    }))
    if (collected?.dropped) hostLog("attribution", "content collected", { ...collected })
  })
  /**
   * Wake the roots of `checkout` that sleep (`LaptopTracker.sleepIdle`), as a turn there would: its status, a move's
   * division or a tree read of it asks, so what changed there while it slept is read before the next answer. The
   * answer under way reads what the journal holds now.
   */
  const wakeFor = (checkout: string): Promise<void>[] => [writer.command({ kind: "wake", checkout }).then(() => undefined).catch((error: Error) => {
    hostWarn("attribution", "a checkout could not be woken", { checkout, error: error.message })
  })]
  // Roots nobody changed or worked around for hours let go of their stat caches; a turn there wakes them.
  deps.jobs.every("let quiet attribution roots sleep", 60 * 60_000, async () => {
    for (const root of WriterPathsSchema.parse(await writer.command({ kind: "sleep" }) ?? [])) asked.delete(root)
  }, { firstAfterMs: 15 * 60_000 })
  deps.jobs.every("let go of idle attribution roots", 6 * 60 * 60_000, async () => {
    // A repository let go is tracked again on the next turn there.
    for (const root of WriterPathsSchema.parse(await writer.command({ kind: "let-go" }) ?? [])) asked.delete(root)
  }, { firstAfterMs: 10 * 60_000 })
  deps.jobs.every("remove journals nothing writes", 24 * 60 * 60_000, async () => {
    const removed = WriterPathsSchema.parse(await writer.command({ kind: "sweep" }) ?? [])
    if (removed?.length) hostLog("attribution", "removed journals nothing wrote for two weeks", { removed: removed.join(", ") })
  }, { firstAfterMs: 30 * 60_000 })
  return {
    live: (batch) => activity.observe(batch),
    effects(conversation, call) {
      const placed = deps.placement(conversation)
      if (!placed || !call.effects.length) return
      journal.writes.reported({
        thread: placed.thread,
        session: placed.session,
        call: call.callId,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        status: call.status,
        effects: call.effects.map(reportedEffect),
      })
    },
    bounds: ({ conversation, call, status, exact }) => activity.bounds(conversation, call, status, exact),
    mako(write) {
      const id = randomUUID()
      journal.writes.makoStart(id, write, Date.now())
      return { end: () => journal.writes.makoEnd(id, Date.now()) }
    },
    rewindWriters: (paths, since) => writersSince(view(), paths, since),
    hunks: (checkout) => {
      wakeFor(checkout)
      return hunks(view(), checkout)
    },
    changes: (thread) => changes(view(), thread),
    outside: (thread) => view().store.footprint("thread", thread),
    partition: (checkout, thread, options) => {
      wakeFor(checkout)
      return partition(view(), checkout, thread, options)
    },
    partitionOffLoop: async (checkout, thread, options) => {
      wakeFor(checkout)
      if (releasingReaders.size) await Promise.all(releasingReaders)
      if (readerReleaseFailure) throw readerReleaseFailure.error
      return offLoopReader().partition(checkout, thread, options)
    },
    checkpointFingerprint: async (checkout, thread) => {
      wakeFor(checkout)
      if (releasingReaders.size) await Promise.all(releasingReaders)
      if (readerReleaseFailure) throw readerReleaseFailure.error
      return offLoopReader().checkpointFingerprint(checkout, thread)
    },
    shares: (checkout, thread) => {
      wakeFor(checkout)
      return shares(view(), checkout, thread)
    },
    sharesOffLoop: (checkout, thread) => {
      wakeFor(checkout)
      return offLoopRead((reader) => reader.shares(checkout, thread))
    },
    settled: (checkouts) => (checkouts ? heard(checkouts) : heardAll().then(() => journal.writes.settled())).then(() => undefined),
    heard,
    async track(checkout) {
      const found = await locate(deps.git, checkout).catch(() => null)
      const roots = found ? [found.root] : await projectRepositories(deps.git, checkout).then((result) => ("roots" in result ? result.roots : []), () => [])
      for (const root of roots) {
        await journal.writes.track(root)
        asked.set(root, Date.now())
      }
    },
    readBack: (checkout, budgetMs) => journal.writes.readBack(checkout, budgetMs),
    head: (repository) => [...view().roots()].find((state) => state.root.path === kept(repository))?.root.head,
    blob: (ref) => view().store.blob(ref),
    threadTrees: async (checkout, thread) => {
      await Promise.all(wakeFor(checkout))
      await journal.writes.settled()
      return threadTrees(deps.git, view(), partition(view(), checkout, thread))
    },
    restorable: (target) => restorable(view(), target),
    threadChanges: (thread) => offLoopRead((reader) => reader.threadChanges(thread)),
    countTurn: async (thread, turn, state) => {
      const source = reader
      if (closing || !source || source.store.closed) return undefined
      try {
        if (releasingReaders.size) await Promise.all(releasingReaders)
        if (closing || reader !== source || source.store.closed) return undefined
        if (readerReleaseFailure) throw readerReleaseFailure.error
        const counted = await offLoopReader().countTurn(thread, turn, state)
        return closing || reader !== source || source.store.closed ? undefined : counted
      } catch (error) {
        if (closing || reader !== source || source.store.closed) return undefined
        throw error
      }
    },
    settledThrough: (at) => !view().store.unsettledThrough(at + TRAIL_MS),
    settledAfter: (at, withinMs) => new Promise((resolve) => {
      if (!view().store.unsettledThrough(at + TRAIL_MS)) return resolve()
      // Only the host whose writer owns the journal hears it say so; any other looks again as it did.
      const hears = writer.snapshot()?.role.kind === "owner" || writer.snapshot()?.role.kind === "private"
      const waiter = {
        at: at + TRAIL_MS,
        done: () => {
          clearTimeout(timer)
          settledWaiters.delete(waiter)
          resolve()
        },
      }
      const timer = setTimeout(waiter.done, hears ? withinMs : Math.min(withinMs, ATTRIBUTION_SETTLE_MS / 4))
      timer.unref?.()
      settledWaiters.add(waiter)
    }),
    counted: (summary, session) => journal.writes.counted(summary, session),
    turnsChangedAfter: (thread, after) => view().store.turnsChangedAfter(thread, after),
    turnWriters: (thread, turn, file, shown) => offLoopRead((reader) => reader.turnWriters(thread, turn, file, shown)),
    turnOnly: (thread, turn, file) => offLoopRead((reader) => reader.turnOnly(thread, turn, file)),
    undoPlan: (thread, scope, checkout) => offLoopRead((reader) => reader.undoPlan(thread, scope, checkout)),
    running: (checkout) => runningIn(view(), checkout),
    changeUsage: () => offLoopRead((reader) => reader.changeUsage(Date.now() - RETENTION_DAYS * DAY_MS)),
    async resolveFiles(source, spellings) {
      const from = referenceSource(source)
      const batch = spellings.slice(0, MAX_SPELLINGS)
      return from ? offLoopRead((reader) => reader.resolveFiles(from, batch)) : batch.map(() => ({ kind: "none" }))
    },
    chooseFile(source, spelling, path) {
      const thread = referenceSource(source)?.thread
      if (thread) journal.writes.chose({ thread, spelling: spellingPath(spelling), path, at: Date.now() })
    },
    threadHistory: (thread) => threadHistory(view().store, thread, Date.now()),
    carryThreadHistory: (history, map = []) => journal.writes.carry(history, map),
    movedPaths: (thread, from, to) => offLoopRead((reader) => reader.movedPaths(thread, from, to)),
    moved: (move) => journal.writes.moved({ ...move, at: Date.now() }),
    lost: (target) => journal.writes.lost(target),
    restore: (root, entry) => journal.writes.restore(root, entry),
    retryFromPerson: () => journal.retryFromPerson(),
    failure: () => journal.status().failure,
    status: () => ({
      ...attributionStatus(view(), { recent: writer.snapshot()?.recent, live: writer.snapshot()?.role.kind === "owner" || writer.snapshot()?.role.kind === "private" }),
      sharing: { ...(journal.role().kind === "failed" ? journal.status() : writer.snapshot()?.sharing ?? journal.status()), unsent: journal.status().unsent },
    }),
    rescans: () => { void writer.command({ kind: "snapshot" }).catch(() => {}); return writer.snapshot()?.rescans ?? null },
    writerMemory: () => writer.snapshot()?.memory,
    close: () => closePromise ??= (async () => {
      closing = true
      unwatch()
      retireReader()
      const acknowledged = await Promise.allSettled([journal.applied()])
      const closed = await Promise.allSettled([journal.close()])
      await Promise.all(releasingReaders)
      const stopped = await Promise.allSettled([writer.close()])
      reader?.store.close()
      reader = undefined
      const failed = [...acknowledged, ...closed, ...stopped].flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (readerReleaseFailure) failed.push(readerReleaseFailure.error)
      if (failed.length) throw new AggregateError(failed, "Attribution did not close cleanly", { cause: failed[0] })
    })(),
  }
}

/** The device's shared journal under a user root (`HostEnvironment.userRoot`), for the debugging script. */
export function journalPath(userRoot: string): string {
  return join(sharedJournalFolder(userRoot), "journal.sqlite")
}

export { within }
export { SHARED_FORMAT, SharedJournal, sharedJournalFolder, type JournalRole, type SharingStatus } from "./shared-journal.js"
