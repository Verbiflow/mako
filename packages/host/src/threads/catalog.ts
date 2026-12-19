/**
 * The machine's sessions, whoever wrote them.
 *
 * This is the host's face of `@mako/sessions`: one catalog over every
 * provider's native store, scanned once, watched continuously, and pushed to
 * the renderer whenever anything anywhere writes a session. Open a conversation
 * in another provider's terminal and it appears in the rail mid-turn; that is
 * not an import feature, it is a file watcher.
 *
 * Continuation renders a provider-neutral transcript into a fresh session in
 * the same working directory. No provider can inherit another's private state;
 * it can inherit the conversation, and that is what this hands over.
 */
import { makoRuntimeReadings } from "@mako/sessions/record-observed"
import { contextFreeTitle, makoViews, threadIdentity, VIEWER_PAGE, type KeptRestore } from "@mako/sessions"
import { makoRecords } from "@mako/sessions/record-streams"
import { recordWritersAt } from "@mako/sessions/record-store"
import { throughLinks } from "@mako/sessions/linked-paths"
import type { ForeignWrites, InstalledReading, SessionWriters } from "@mako/sessions/record-writers"
import type { LinkForm, ReceivedRecords, ReceivingSession, RecordsLink, SentRecords, StagedRecords } from "@mako/sessions/record-sync"
import type { CopyPage } from "@mako/sessions/reading-copies"
import { HELD_QUERY_MOST, type CatalogSyncStatus, type ColdOutcome, type HeldQuery, type HeldVerdict, type SyncScope } from "@mako/sessions/scoped-uploads"
import { isReplyEntry } from "@mako/sessions/entries"
import { nativeSessionPath, type NativeSourceIdentity } from "./native-source.js"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { MessageChannel } from "node:worker_threads"
import { connectOnDemandCatalog } from "./catalog-connection.js"
import { ReaderHistory } from "./reader-history.js"
import type { SessionReaderHistory } from "../contracts/session-reader.js"
import { syncdLogPath } from "@mako/sessions/process-log"
import {
  savedNativeRows,
  connectDaemon,
  connectDaemonPort,
  daemonMemoryUnsafe,
  MAX_DAEMON_RSS,
  ChildSidecars,
  defaultCatalog,
  buildTranscript,
  toolIdsOf,
  transcriptNote,
  writeTranscript,
  type BundledChildren,
  type ChildSource,
  type DaemonClient,
  type DaemonEvent,
  type DaemonStats,
  type ChildTranscripts,
  type EntryOriginal,
  type Entry,
  type SessionCatalog,
  type Thread,
  type ThreadPage,
  type ThreadPageOptions,
  type ThreadRef,
} from "@mako/sessions"
import type {
  CatalogWorkerData,
  CatalogWorkerMessage,
} from "./catalog-worker.js"
import { daemonIsForeign, retireForeignDaemon } from "./daemon-vintage.js"
import { headlessNodeExecutable } from "../base/headless-node.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { StoppableWorker } from "../base/worker-stop.js"
import { onProviderChildChange } from "../base/provider-children.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { threadFileWorkspace } from "../contracts/thread-file-workspace.js"
import type { WorktreeOrigins } from "./worktree-origins.js"
import type { Lineage } from "./lineage.js"
import { sessionMemoryPath, type SessionMemory } from "./session-memory.js"
import type { ThreadEdges, ThreadStore } from "./store.js"
import type { Actor, ThreadId } from "../contracts/thread-identity.js"
import {
  resolveAnchor,
  type MessageAnchor,
} from "../contracts/message-anchor.js"
import { tmpdir } from "node:os"
import { NeededActivity, ProviderActivityEngine } from "./activity-engine.js"
import type { ProviderActivitySession, ThreadHarnesses } from "./harnesses.js"
import {
  type ActivityIndex,
  WRITE_ACTIVE_MS,
  deriveActivity,
  indexActivityRefs,
  sameActivity,
} from "./activity.js"
import {
  daemonLoginEnabled,
  daemonLoginOwner,
  daemonLoginProcess,
  daemonScript,
  refreshDaemonLoginJob,
  type DaemonApp,
  setDaemonLogin,
} from "./daemon-login.js"
import type { ExternalThreadActivity, HostEvent } from "../contracts/host-events-boot.js"
import type { FileContents, FileReadPurpose } from "../contracts/git-workspace-search.js"
import type { ThreadFileContext } from "../contracts/conversation-session.js"
import { coldHistoryRow, internalReviewSession, listedAsThread, THREAD_LIST_CAP, threadList, unlistedThreadSessions } from "../contracts/thread-list.js"
import { listedUnderApex } from "../contracts/agents.js"

const TEMPORARY_ROOTS = [
  tmpdir(),
  "/tmp",
  "/private/tmp",
  "/var/folders",
  "/private/var/folders",
]
const WORKSPACE_PRESENCE_TTL_MS = 60_000
/** How soon catalog events' activity is reconciled, all of them at once (`reconcileSoon`). */
const RECONCILE_MS = 250
/** How long after the sync daemon's last event its memory is still watched. */
const DAEMON_QUIET_MS = 60_000
const CATALOG_ACTOR: Actor = { kind: "service", name: "catalog" }

/** Refs other host callers look through; the rail's own list is `threadList`. */
const LIST_CAP = THREAD_LIST_CAP

/** Stop settles waiting reads even if a native scan has not returned yet. */
function catalogTask(
  signal: AbortSignal,
  work: () => Promise<void>
): Promise<void> {
  let abort = () => {}
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
  })
  const task = Promise.race([
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return work()
    }),
    stopped,
  ]).finally(() => signal.removeEventListener("abort", abort))
  // Startup is also observed by readers, but may fail before any reader exists.
  void task.catch(() => {})
  return task
}

/**
 * A worker that ran this long is replaced again when it dies. The in-process
 * catalog parses every session write on the host's own thread, which stalls
 * each RPC behind it, so it is only for a worker that keeps dying young.
 */
const CATALOG_WORKER_STEADY_MS = 10 * 60_000

export type TranscriptArtifact = ThreadFileContext
const MAX_TRANSCRIPT_ARTIFACTS = 32

/** Content a page of a whole read carries, so the sync daemon, in its 128 MB heap, holds one page of a session at a time and never the session. */
const WHOLE_READ_PAGE = { maxChars: 4 * 1024 * 1024 } as const satisfies ThreadPageOptions
/** A session read a page at a time that moves this often while it's read is opened whole instead. */
const WHOLE_READ_ATTEMPTS = 3

/** What a page was read from: two pages with the same stamp are of one decode. */
function pageStamp(page: ThreadPage): string {
  return JSON.stringify([page.total, page.ref.bytes, page.ref.updatedAt, page.ref.revision, page.checkpoint, page.translator])
}

/**
 * The whole session from a reader in another process, a page at a time,
 * newest first. Every page must be of the decode the newest was; a session
 * that moves while it's read is read again.
 */
export async function pagedThread(reader: Pick<DaemonClient, "page" | "open">, path: string): Promise<Thread | null> {
  for (let attempt = 0; attempt < WHOLE_READ_ATTEMPTS; attempt++) {
    const newest = await reader.page(path, undefined, Number.MAX_SAFE_INTEGER, WHOLE_READ_PAGE)
    if (!newest) return null
    const stamp = pageStamp(newest)
    const pages = [newest.entries]
    let start = newest.start
    while (start > 0) {
      const page = await reader.page(path, start, Number.MAX_SAFE_INTEGER, WHOLE_READ_PAGE)
      if (!page || page.start >= start || pageStamp(page) !== stamp) break
      pages.push(page.entries)
      start = page.start
    }
    if (start > 0) continue
    const thread: Thread = { ref: newest.ref, entries: pages.reverse().flat() }
    if (newest.checkpoint !== undefined) thread.checkpoint = newest.checkpoint
    if (newest.unread) thread.unread = newest.unread
    return thread
  }
  return reader.open(path)
}

/** Where transcripts are written in a user root (`HostEnvironment.userRoot`), each in a folder named for its digest. */
function transcriptsRoot(userRoot: string): string {
  return join(userRoot, "transcripts")
}
/** Beside the transcripts; one links a child as `../children/…`. */
const CHILDREN_FOLDER = "children"

/**
 * The row a harness's session names among `rows`: the newest by `updatedAt`, as the catalog's list orders them, when
 * one native id names two stores (two rows of one session that may differ, archived in one and not the other).
 */
export function newestSessionRow(rows: Iterable<ThreadRef>, session: { harness: string; nativeId: string }): ThreadRef | undefined {
  let newest: ThreadRef | undefined
  for (const ref of rows)
    if (ref.harness === session.harness && ref.nativeId === session.nativeId && (!newest || (ref.updatedAt ?? "").localeCompare(newest.updatedAt ?? "") > 0))
      newest = ref
  return newest
}

/** Where each Thread's environment keeps the files its conversations link to; Workspaces has them. */
export interface ThreadFileHomes {
  fileDataDir(owner: { cwd?: string; thread?: ThreadId }): Promise<string | string[] | undefined>
}

export interface ThreadCatalogDeps {
  /** Where this host keeps its catalog cache. */
  dataRoot: string
  /** What every host of the user shares (`HostEnvironment.userRoot`): the record store, views, archive and transcripts. */
  userRoot: string
  /**
   * A host isolated in a data root of its own (`HostEnvironment.isolated`):
   * it reads the catalog in its own worker, never the person's sync daemon
   * or a shared reader, which keep the person's stores, and takes into its
   * record store only the sessions written while it runs, never the
   * person's whole rail.
   */
  isolated: boolean
  /**
   * Where every profile's data root sits (`appData`) and what the app's
   * are named: the worker's backfill reads every reader's stores before it
   * sweeps Mako's attachment files (`attachmentReaders`).
   */
  profiles?: { appData: string; app: string }
  /** The app whose sync daemon serves the catalog, which only an installed one registers at login. */
  app: DaemonApp
  /** The per-user ledger every served ref is read through. */
  sessionMemory: SessionMemory | null
  /** The per-user Thread store every served ref is placed through. */
  threadStore: ThreadStore | null
  /** Where each worktree came from, so a ref names the worktrees it ran in. */
  worktreeOrigins: Pick<WorktreeOrigins, "of">
  /** Where continuations Mako wrote came from, loaded before the first catalog. */
  lineage: Pick<Lineage, "load" | "annotate">
  harnesses: ThreadHarnesses
  /** A file in a workspace, as the conversation that linked it sees it; Workspaces reads it. */
  readFile(cwd: string, path: string, dataDir?: () => Promise<string | string[] | undefined>, purpose?: FileReadPurpose): Promise<FileContents>
  /** Which catalog readers this host can share: the reader code it loaded as it opened, and the archive they write. */
  catalogIdentity(): Promise<string>
  jobs: HostJobs
  /** A fixture desk's catalog writes neither the archive nor any harness's store. */
  readOnly: boolean
  /** How this build stamps a store format it sets (`storeWriter`), handed to the catalog's worker or reader. */
  writer?: string
  /**
   * Who reads what the harnesses' processes do (`ThreadCatalog.activity`): a window, agents at work. With every one off
   * the harnesses aren't looked at, until a session is written or one of them comes on. Given none, they always are.
   */
  activityNeeds?: readonly JobDemand[]
  emit(event: HostEvent): void
}

/** The catalog's service: built at composition, reading from `start` until `stop`. */
export interface ThreadCatalog {
  /**
   * Prefer the daemon; run locally only when it cannot exist.
   *
   * The daemon owns the watchers and the always-warm cache, so the app's
   * "scan" becomes one socket round-trip — and sync keeps happening while no
   * window is open, which is the entire point of having one. On macOS the
   * LaunchAgent owns startup; other platforms use one detached fallback.
   */
  start(): void
  stop(): void
  /** Whether the serving reader has a complete initial catalog for the rail. */
  ready(): boolean
  /** Sessions another app is running now, by path, as last looked. */
  activity(): Record<string, ExternalThreadActivity>
  /**
   * The same, looked at now when nobody was looking (`ThreadCatalogDeps.activityNeeds`), and after the first look when
   * looking has just started again: what decides whether a session is another app's to answer asks this, a window or
   * not. `listing` waits only for a look made for it: a window that has just subscribed is told what the first look
   * finds as events, and its list doesn't wait for them.
   */
  activityNow(listing?: "listing"): Promise<Record<string, ExternalThreadActivity>>
  /** One more reader of the harnesses' processes: they're looked at while it's on (`ThreadCatalogDeps.activityNeeds`). */
  needActivityWhile(demand: JobDemand): void
  /** For the settings surface: is the daemon doing the work, and since when. */
  daemonStatus(): Promise<DaemonStats | null>
  /** For Settings › Maintenance: each time the reader serving this host was adopted or lost, and why. */
  readerHistory(): SessionReaderHistory
  list(filter?: { cwd?: string; harness?: string }): ThreadRef[]
  /** Account review sees duplicates beyond the rail cap, without placing anything on disk. */
  reviewRows(paths?: ReadonlySet<string>): ThreadRef[]
  /** Already placed native Sessions, without the sidebar limit or any new placements. */
  retentionRows(): ThreadRef[]
  /** A reference needs every exact match, even a conflicting row past the rail's cap. */
  referenceRows(harness: string, id: string): ThreadRef[]
  /**
   * The window's rail list, by the same rule the window applies to every push.
   * The cap is cut before rows are placed, so the rows past it that share a
   * Thread with a listed row are found here: placements are cached, and only
   * the rows found are annotated.
   */
  rail(filter?: { cwd?: string; harness?: string }): ThreadRef[]
  /** A catalogued row by path, past the list's cap. */
  ref(path: string): ThreadRef | undefined
  /** Every catalogued row as the reader holds it, unannotated and unsorted: what the Thread index compares. */
  indexRows(): Iterable<ThreadRef>
  /**
   * The one row a path or a harness's session names, placed as `list` places every row, past the list's cap: what a
   * look at one Thread reads, without annotating the whole catalog as `list` does.
   */
  thread(target: { path: string } | { harness: string; nativeId: string }): ThreadRef | undefined
  /** The session's ref as reading it now gives it, without moving its entries here. */
  readRef(path: string): Promise<ThreadRef | null>
  /** Recovery must not depend on the sidebar's ordering or visible result cap. */
  nativePath(identity: NativeSourceIdentity): string | undefined
  /**
   * Whether this Mac's harness stores keep the native session `nativeId` of `harness`, run in `folder`, past the rail's
   * cap too: another Mako reading the same stores lists it as well (`CloudConversations`' `keepsNative`). Undefined
   * until the serving reader's discovery is in (`ready`), and while a lost reader is replaced: a catalog not yet read
   * says nothing about what the stores keep, never that they keep nothing.
   */
  keepsNative(harness: string, nativeId: string, folder: string | undefined): boolean | undefined
  /**
   * Read a file for a catalogued thread's viewer. Relative paths resolve
   * against the thread's workspace; absolute ones open as they are, so a file
   * the agent wrote outside the project and linked from its answer opens too.
   */
  readFile(threadPath: string, filePath: string, homes?: ThreadFileHomes, purpose?: FileReadPurpose): Promise<FileContents>
  page(path: string, before?: number, limit?: number, options?: ThreadPageOptions): Promise<ThreadPage | null>
  /**
   * Takes the session at `path` into the record store now. True once the
   * store holds its records, so its history can be read back from them
   * whatever its harness does with its own.
   */
  hold(path: string): Promise<boolean>
  /**
   * Puts a session its harness deleted back into the harness's own store
   * from Mako's records (`SessionCatalog.restoreKept`), so the harness can
   * resume it as the same session, unless the harness `installed` here is
   * older than the newest version that wrote them (`restoreGate`).
   */
  restoreKept(path: string, installed?: InstalledReading | null): Promise<KeptRestore>
  /**
   * Writes to the session at `path` that no launch of Mako's made, with what its harness leaves of who made them
   * (`SessionCatalog.foreignWrites`), or null when there are none: what Mako's own build weighs before it resumes the
   * session in place (`ownResumeGate`).
   */
  foreignWrites(path: string): Promise<ForeignWrites | null>
  /**
   * On a cloud machine: the record store kept in step with its Thread's records at the gateway, each capture pushed
   * as it lands (`SessionCatalog.syncRecords`); null stops. Kept across a restart of the catalog's reader.
   */
  syncRecords(link: RecordsLink | null): Promise<void>
  /**
   * On a device: the Sessions its account lists, kept in step in the account, the most wanted first (`scopeSync`):
   * each as Mako draws it, at its reading copies (`SessionCatalog.syncCopies`), and as its harness wrote it, at its
   * originals (`SessionCatalog.syncOriginals`). Kept across a restart of the catalog's reader.
   */
  syncCopies(link: RecordsLink | null): Promise<void>
  syncOriginals(link: RecordsLink | null): Promise<void>
  scopeSync(scope: SyncScope): Promise<void>
  /** The catalog's reader says a link's token is due or was refused (`LinkCredential`): its owner sends it renewed. */
  onLinkDue(listener: (form: LinkForm) => void): () => void
  /** How that stands, as the catalog's stores know the account holds them (`SessionCatalog.syncStatus`). */
  syncStatus(): Promise<CatalogSyncStatus>
  /**
   * Whether the account holds each Session whole, verified by hash, at this device's originals: `held`, `behind` or
   * `unknown` (`HeldVerdict`, `SessionCatalog.verifyHeld`). What cold storage asks for a Thread's Sessions before their
   * records leave the Mac; anything but `held` keeps them. Asked `HELD_QUERY_MOST` at a time.
   */
  verifyHeld(sessions: readonly HeldQuery[]): Promise<HeldVerdict[]>
  /**
   * Cold records (`SessionCatalog.evictCold`): which Sessions' records may go from this Mac, the account holding them
   * whole and their harness's files still here, and with `evict`, they go, each verified again by hash first.
   */
  evictCold(sessions: readonly HeldQuery[], evict: boolean): Promise<ColdOutcome[]>
  /**
   * Candidates for the owner list, including older siblings and local Fins. A journal can also need an older
   * singleton's path even though its native row doesn't qualify. Index those paths in the same pass.
   */
  recent(since: string, paths?: Map<string, string>, kept?: Map<string, string>): ThreadRef[]
  /** A page of the copy another device keeps of a Session, at its records in the account (`SessionCatalog.copyPage`). */
  copyPage(link: RecordsLink, harness: string, nativeId: string, before: number | undefined, limit: number): Promise<CopyPage | null>
  /** Sends the sessions at `paths` to a remote store now and through to their newest, as a move hands them on (`SessionCatalog.sendRecords`). */
  sendRecords(link: RecordsLink, paths: string[]): Promise<SentRecords[]>
  /** Takes sessions from a remote store into their harnesses' own stores here, as a move's destination does (`SessionCatalog.receiveRecords`). */
  receiveRecords(link: RecordsLink, sessions: ReceivingSession[], installed: Record<string, InstalledReading | null>, options?: { keepOutdated?: boolean }): Promise<ReceivedRecords[]>
  /** Pulls sessions' records into the record store ahead of a move, writing nothing into the harnesses' stores (`SessionCatalog.stageRecords`). */
  stageRecords(link: RecordsLink, sessions: ReceivingSession[]): Promise<StagedRecords[]>
  /** Every harness version that wrote the session at `path`, as the record store keeps them, read without writing; null when it holds none. */
  recordWriters(path: string): SessionWriters | null
  /** A page for the viewer; a tool row fetches its whole output (`block`) when it opens. */
  viewPage(path: string, before?: number, limit?: number): Promise<ThreadPage | null>
  /**
   * The newest exchanges of a large record read from its tail, shaped like a
   * viewer page; the full page replaces it. Null when there is nothing to gain
   * over the full page.
   */
  viewPreview(path: string): Promise<ThreadPage | null>
  /** One entry of the session, whole, by its id: what a page left out of it. */
  entry(path: string, id: string): Promise<Entry | null>
  /** The bytes one entry of the session was read from, by its id: the harness's record, or the record store's copy. */
  original(path: string, id: string): Promise<EntryOriginal | null>
  /**
   * The child agents a session started, each with its link to the call that
   * started it, where its transcript is and how much of it is on this Mac.
   * No child's transcript is read: one opens through `viewPage` by its path.
   */
  children(path: string): Promise<ChildTranscripts | null>
  /**
   * Sessions' children and their transcripts for a bundle to carry: listed as
   * `children` lists them, opened without taking the viewer's follow.
   */
  childSource: ChildSource
  /**
   * Live entries for one child agent's transcript, beside the viewer's own
   * follow: they go out as `thread-entries` under the child's path. One at a
   * time; another call replaces it.
   */
  followChild(path: string, fromByte: number): void
  unfollowChild(): void
  open(path: string): Promise<Thread | null>
  /**
   * Live entries for the thread open in the viewer.
   *
   * One follow at a time: the viewer shows one conversation, and a second
   * follow request supersedes the first. Entries appended to the native file —
   * by whatever app is writing it — stream to the renderer as they land.
   */
  follow(path: string, fromByte: number): void
  unfollow(): void
  /**
   * A thread, or the part of it up to one answer, written down as a
   * transcript (`buildTranscript`) under `~/.mako/transcripts/<digest>/`,
   * with the note that hands it over. `upto` names the answer by the
   * provider's own message identity (`MessageAnchor`), so a store that moved
   * since the transcript was read still forks at that answer rather than at
   * whatever now sits at its old index; an anchor carrying only an index is
   * that position, accepted while an answer still sits there.
   */
  transcriptArtifact(path: string, upto?: MessageAnchor): Promise<TranscriptArtifact | null>
  /** Every harness whose store we can write, behind one door. */
  /**
   * The access mode the next session of a catalogued thread should start in.
   * A choice made while viewing a thread that is not live belongs to the
   * thread, not only to the provider, and to every host that serves it; the
   * refreshed ref is announced so the composer reads it back at once.
   */
  rememberMode(path: string, modeId: string): ThreadRef | null
  /** Sends the row at `path` again as it now reads, once the store says something new of it (a background agent's link). */
  announce(path: string): void
  /** Every event the catalog sends, for a service that follows it. */
  subscribe(subscriber: (event: HostEvent) => void): () => void
  /** Settles once the rail's rows of the catalog read last are placed in Threads (`placeCatalog`); at once when none are being placed. */
  railPlaced(): Promise<void>
}

export function threadCatalog(deps: ThreadCatalogDeps): ThreadCatalog {
  const { app, sessionMemory, threadStore, worktreeOrigins, lineage, harnesses, catalogIdentity, jobs, readOnly: catalogReadOnly } = deps
  const workspacePresence = new Map<string, { at: number; missing: boolean }>()

  /**
   * A session that ran in a temporary directory which is gone (a test fixture,
   * a scratch run) is marked so the desk can keep it out of Recent. Only
   * temporary paths are stat-ed, and each answer is held for a minute.
   */
  function withWorkspacePresence(ref: ThreadRef): ThreadRef {
    const cwd = ref.cwd
    if (!cwd || !TEMPORARY_ROOTS.some((root) => cwd.startsWith(`${root}/`))) return ref
    const now = Date.now()
    let held = workspacePresence.get(cwd)
    if (!held || now - held.at > WORKSPACE_PRESENCE_TTL_MS) {
      held = { at: now, missing: !existsSync(cwd) }
      workspacePresence.set(cwd, held)
    }
    return held.missing ? { ...ref, workspaceMissing: true } : ref
  }

  function withWorktrees(ref: ThreadRef): ThreadRef {
    const folders = new Set([ref.cwd, ref.workspace, ref.currentCwd].filter((folder): folder is string => Boolean(folder)))
    if (!folders.size) return ref
    const found = new Map<string, { path: string; repoRoot: string }>()
    for (const folder of folders) {
      const linked = worktreeOrigins.of(folder)
      if (linked) found.set(linked.path, linked)
    }
    return found.size ? { ...ref, worktrees: [...found.values()] } : ref
  }
  let placementFailed = false

  /** Places refs in one pass: cached rows cost a map lookup, and misses share one transaction. */
  function withThreadPlacements(refs: readonly ThreadRef[]): ThreadRef[] {
    if (!threadStore || !refs.length) return [...refs]
    try {
      const placed = threadStore.placeMany(refs, CATALOG_ACTOR)
      return refs.map((ref) => {
        const found = placed.get(ref.path)
        return found ? { ...ref, threadId: found.thread, sessionId: found.session } : ref
      })
    } catch (error) {
      if (!placementFailed)
        hostWarn("threads", "Thread store placement failed; refs are served without Thread IDs", {
          error: error instanceof Error ? error.message : String(error),
        })
      placementFailed = true
      return [...refs]
    }
  }

  /** The rail's rows being placed (`placeCatalog`): a list asked meanwhile waits for them rather than place them on the loop. */
  let railPlacing: Promise<void> = Promise.resolve()

  /**
   * Every catalogued native session gets its Session and Thread when a full catalog is in, not only the rows the rail
   * shows, a slice at a time with the loop turning between (`ThreadStore.placeAll`): the rail's rows first, then the
   * rail is pushed, then the rest, and the rail again with any Thread's other Sessions beside its row. Placed on the
   * loop as the rail was drawn, 5,513 rows held a person's host 2.7 s as it started (2026-12-02).
   */
  function placeCatalog(refs: readonly ThreadRef[]): void {
    const store = threadStore
    if (!store) return push()
    const started = performance.now()
    const rail = new Set(threadList(refs).map((ref) => ref.path))
    const railPlaced = store.placeAll(refs.filter((ref) => rail.has(ref.path)), CATALOG_ACTOR).finally(push)
    railPlacing = railPlaced.then(() => undefined, () => undefined)
    void railPlaced.then(() => store.placeAll(refs.filter((ref) => !rail.has(ref.path)), CATALOG_ACTOR)).then(
      () => hostLog("threads", "catalog placed in Threads", { rows: refs.length, ms: Math.round(performance.now() - started) }),
      (error: Error) => hostWarn("threads", "catalog placement failed", { error: error.message }),
    ).finally(push)
  }

  /** Rows that may join a listed Thread's row, placed now only when this few are unplaced: more wait for `placeAll`. */
  const COMPANIONS_PLACED_NOW = 100
  /** Rows the rail had placed for its companions a slice at a time: once, so a row that can't be placed asks no more. */
  const companionsAsked = new Set<string>()

  /**
   * `refs` with the Threads of those placed already; the rest placed now when few, else a slice at a time, the rail
   * pushed again once they are. Finding a listed Thread's other Sessions placed every row of the catalog on the loop.
   */
  function withPlacedThreads(refs: readonly ThreadRef[]): ThreadRef[] {
    const store = threadStore
    if (!store || !refs.length) return [...refs]
    const placed = store.placedAlready(refs)
    const unplaced = refs.filter((ref) => !placed.has(ref.path))
    if (unplaced.length <= COMPANIONS_PLACED_NOW) return withThreadPlacements(refs)
    const asking = unplaced.filter((ref) => !companionsAsked.has(ref.path))
    if (asking.length) {
      for (const ref of asking) companionsAsked.add(ref.path)
      void store.placeAll(asking, CATALOG_ACTOR).then(push, (error: Error) => hostWarn("threads", "catalog placement failed", { error: error.message }))
    }
    return refs.map((ref) => {
      const found = placed.get(ref.path)
      return found ? { ...ref, threadId: found.thread, sessionId: found.session } : ref
    })
  }

  function annotated(ref: ThreadRef): ThreadRef {
    const known = sessionMemory ? sessionMemory.annotate(ref) : ref
    // A title a harness took from the first prompt carries Mako's context
    // markers; every surface reads the person's words instead.
    const title = contextFreeTitle(known.title)
    const titled = title === known.title ? known : withTitle(known, title)
    return withWorktrees(withWorkspacePresence(lineage.annotate(titled)))
  }

  /** The store's parent edges, read once for a batch of rows; none while the store can't be read. */
  function threadEdges(): ThreadEdges | undefined {
    try {
      return threadStore?.edges()
    } catch {
      return undefined
    }
  }

  /** A child's row names its parent's Thread, so it shows inside it and never as a row (`listedAsThread`); one whose Apex is on another device is a row of its own (`listedUnderApex`). */
  function withParent(ref: ThreadRef, edges: ThreadEdges | undefined): ThreadRef {
    // A retained discovered identity stays internal even while an older
    // catalog ref lacks origin metadata. Keep the native record readable.
    const internal = edges?.internalRuns.find((edge) => edge.run?.harness === ref.harness && edge.run.nativeId === ref.nativeId)?.run?.nativeAgent
    if (internal) return { ...ref, nativeAgent: internal }
    const edge = ref.threadId ? edges?.of(ref.threadId) : undefined
    return listedUnderApex(edge) ? { ...ref, parent: { thread: edge.parent, session: edge.parentSession } } : ref
  }

  function annotate(ref: ThreadRef): ThreadRef {
    const placed = withThreadPlacements([annotated(ref)])[0] ?? ref
    return withParent(placed, threadEdges())
  }

  function annotateAll(refs: readonly ThreadRef[]): ThreadRef[] {
    const edges = threadEdges()
    const placed = withThreadPlacements(refs.map(annotated))
    return edges && (edges.all.length || edges.internalRuns.length) ? placed.map((ref) => withParent(ref, edges)) : placed
  }

  /**
   * The row listed at `path`, or at the path it names through a link: a session running under one of a harness's
   * accounts names its file through that account's folder, whose store links the harness's own, where it's listed.
   */
  function catalogued(path: string): ThreadRef | undefined {
    const at = (each: string) => (daemon ? mirror.get(each) : catalog?.list().find((candidate) => candidate.path === each))
    const listed = at(path)
    if (listed) return listed
    const linked = throughLinks(path)
    return linked === path ? undefined : at(linked)
  }

  function rememberThreadMode(path: string, modeId: string): ThreadRef | null {
    const ref = catalogued(path)
    if (!ref) return null
    sessionMemory?.remember(ref.harness, ref.nativeId, { modeId })
    const refreshed = annotate(ref)
    emit({ type: "thread-ref", ref: refreshed })
    return refreshed
  }

  let catalog: SessionCatalog | null = null
  let daemon: DaemonClient | null = null
  /** The serving reader whose initial discovery has also completed. */
  let discoveredSource: SessionCatalog | DaemonClient | null = null
  /** Who serves `daemon`: the user's detached daemon or this host's own worker thread. */
  let daemonKind: "process" | "shared" | "worker" | null = null
  /** Each reader this host adopted and lost, and why (Settings › Maintenance). */
  const readers = new ReaderHistory()
  /** Why this host closed a reader it served from, when it did: the loss is recorded with that, not `closed here`. */
  const closingFor = new WeakMap<DaemonClient, string>()
  let catalogWorker: StoppableWorker | null = null
  let stopMonitoring: (() => void) | null = null
  /** On within `DAEMON_QUIET_MS` of the sync daemon's last event: its memory is watched only then. */
  const daemonBusy = jobs.demand("the sync daemon works")
  let daemonWorkedAt = 0
  let activityEngine: ProviderActivityEngine | null = null
  /** The engine, looking only while `activityNeeded`. */
  let activityNeed: NeededActivity | null = null
  const activityNeeds = new Set<JobDemand>()
  for (const demand of deps.activityNeeds ?? []) needActivityWhile(demand)
  let stopNudges: (() => void) | undefined
  const providerActivity = new Map<string, ProviderActivitySession[]>()
  let emittedActivity = new Map<string, ExternalThreadActivity>()
  // Only the rail sees this preview. Lookups, launches and sync wait for the serving reader's rows.
  let preview: ThreadRef[] = []
  /** Daemon mode's synchronous view: filled once, patched by events. */
  const mirror = new Map<string, ThreadRef>()
  let activityIndex: ActivityIndex | null = null

  /** Every catalogued native session's folders, by harness and ID: built when first asked, kept in step with each row. */
  let nativeFolders: Map<string, Set<string | undefined>> | null = null
  const nativeKey = (harness: string, nativeId: string) => `${harness}\n${nativeId}`
  function noteNativeFolder(folders: Map<string, Set<string | undefined>>, ref: ThreadRef): void {
    const key = nativeKey(ref.harness, ref.nativeId)
    const known = folders.get(key)
    if (known) known.add(ref.cwd)
    else folders.set(key, new Set([ref.cwd]))
  }

  function keepsNative(harness: string, nativeId: string, folder: string | undefined): boolean | undefined {
    if (!threadsReady()) return undefined
    if (!nativeFolders) {
      const folders = new Map<string, Set<string | undefined>>()
      for (const ref of daemon ? mirror.values() : (catalog?.list() ?? [])) noteNativeFolder(folders, ref)
      nativeFolders = folders
    }
    return nativeFolders.get(nativeKey(harness, nativeId))?.has(folder) === true
  }

  function invalidateActivityRef(ref: ThreadRef): void {
    const old = activityIndex?.byPath.get(ref.path)
    if (!old || threadIdentity(old) !== threadIdentity(ref)) activityIndex = null
  }
  const threadEventSubscribers = new Set<(event: HostEvent) => void>()
  const linkDueListeners = new Set<(form: LinkForm) => void>()
  const linkDue = (form: LinkForm) => {
    for (const listener of linkDueListeners) listener(form)
  }
  let recoveringDaemon: Promise<void> | null = null
  let catalogStartup: Promise<void> | null = null
  let catalogLifetime: AbortController | null = null
  /** Where records are kept in step, given again to whichever reader serves next. */
  let recordsLink: RecordsLink | null = null
  let copiesLink: RecordsLink | null = null
  let originalsLink: RecordsLink | null = null
  let syncScope: SyncScope | null = null

  async function awaitCatalogReady(): Promise<{
    source: Pick<SessionCatalog, "page" | "open" | "entry" | "original" | "children" | "hold" | "restoreKept" | "foreignWrites" | "syncRecords" | "syncCopies" | "syncOriginals" | "scopeSync" | "syncStatus" | "verifyHeld" | "evictCold" | "copyPage" | "sendRecords" | "receiveRecords" | "stageRecords">
    signal: AbortSignal
  }> {
    const signal = catalogLifetime?.signal
    if (!signal) throw new Error("The session history reader has not started")
    signal.throwIfAborted()
    while (!daemon && !catalog) {
      const pending = recoveringDaemon ?? catalogStartup
      if (!pending) throw new Error("The session history reader is unavailable")
      await pending
      signal.throwIfAborted()
      if (
        !daemon &&
        !catalog &&
        pending === (recoveringDaemon ?? catalogStartup)
      ) {
        throw new Error("The session history reader is unavailable")
      }
    }
    const source = daemon ?? catalog
    if (!source) throw new Error("The session history reader is unavailable")
    return { source, signal }
  }

  function emit(event: HostEvent): void {
    if (event.type === "thread-ref") {
      invalidateActivityRef(event.ref)
      if (nativeFolders) noteNativeFolder(nativeFolders, event.ref)
    }
    if (event.type === "threads" || event.type === "thread-removed") {
      activityIndex = null
      nativeFolders = null
    }
    deps.emit(event)
    for (const subscriber of threadEventSubscribers) subscriber(event)
  }

  function subscribeThreadEvents(
    subscriber: (event: HostEvent) => void
  ): () => void {
    threadEventSubscribers.add(subscriber)
    return () => threadEventSubscribers.delete(subscriber)
  }
  let stopping = false

  function stopDaemonMonitor(): void {
    stopMonitoring?.()
    stopMonitoring = null
  }

  /** When each catalogued store last visibly moved (bytes or activity time). */
  const storeWrites = new Map<string, number>()
  let writeSettleTimer: ReturnType<typeof setTimeout> | null = null
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null

  /** Each store's last seen size and activity time, so a title refinement is not a write. */
  const storeMarks = new Map<string, string>()

  function noteStoreWrite(ref: ThreadRef, previous: ThreadRef | undefined): void {
    const mark = `${ref.bytes ?? ""}:${ref.updatedAt ?? ""}`
    const before = previous ? `${previous.bytes ?? ""}:${previous.updatedAt ?? ""}` : storeMarks.get(ref.path)
    storeMarks.set(ref.path, mark)
    if (before === undefined) {
      // First sight (a host that just started, a store just discovered): the
      // provider's own activity stamp says whether it was written moments ago,
      // so a turn already streaming is not "open" until its next write.
      const stamped = ref.updatedAt ? Date.parse(ref.updatedAt) : Number.NaN
      if (Number.isFinite(stamped) && Date.now() - stamped < WRITE_ACTIVE_MS) storeWrites.set(ref.path, stamped)
      return
    }
    if (before !== mark) storeWrites.set(ref.path, Date.now())
  }

  function forgetStore(path: string): void {
    storeMarks.delete(path)
    storeWrites.delete(path)
  }

  /** Re-reconcile once the earliest write-derived activity can have settled. */
  function scheduleWriteSettle(earliestWriteAt: number): void {
    if (writeSettleTimer) return
    const delay = Math.max(50, earliestWriteAt + WRITE_ACTIVE_MS - Date.now() + 50)
    writeSettleTimer = setTimeout(() => {
      writeSettleTimer = null
      reconcileProviderActivity()
    }, delay)
  }

  /** Drops writes too old to matter and says when the earliest live one was. */
  function pruneWrites(now: number): number | null {
    let earliest: number | null = null
    for (const [path, at] of storeWrites) {
      if (now - at >= WRITE_ACTIVE_MS) storeWrites.delete(path)
      else if (earliest === null || at < earliest) earliest = at
    }
    return earliest
  }

  /**
   * A reconcile asks the ledger about every store written in the last
   * `WRITE_ACTIVE_MS`, and a catalog event arrives for every write: with
   * thirty Fins writing, a reconcile per event held the host's thread most of
   * the time. Events ask for one within `RECONCILE_MS`, which answers for all.
   */
  function reconcileSoon(): void {
    if (reconcileTimer) return
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null
      reconcileProviderActivity()
    }, RECONCILE_MS)
    reconcileTimer.unref?.()
  }

  function reconcileProviderActivity(): void {
    if (!activityIndex)
      activityIndex = indexActivityRefs(daemon ? mirror.values() : (catalog?.list() ?? []))
    const now = Date.now()
    const earliestWrite = pruneWrites(now)
    const next = deriveActivity({
      index: activityIndex,
      probes: providerActivity,
      writes: storeWrites,
      heldElsewhere: (ref) => Boolean(sessionMemory?.heldBy(ref.harness, ref.nativeId)),
      heldHere: (ref) => sessionMemory?.heldHere(ref.harness, ref.nativeId) ?? false,
      previous: emittedActivity,
      now,
    })
    if (earliestWrite !== null) scheduleWriteSettle(earliestWrite)
    for (const path of new Set([...emittedActivity.keys(), ...next.keys()])) {
      const previous = emittedActivity.get(path)
      const activity = next.get(path)
      if (!sameActivity(previous, activity))
        emit({ type: "thread-activity", path, activity: activity ?? null })
    }
    emittedActivity = next
    followActivityNeed()
  }

  /**
   * Whether anyone needs the harnesses' processes looked at: a reader that's on (a window, agents at work), a session
   * some other app runs or holds open (other devices list it so), or a store written this last while, which is how a
   * harness started in a terminal is first heard of with no window open (`NeededActivity`).
   */
  function activityNeeded(): boolean {
    if (!activityNeeds.size || storeWrites.size || emittedActivity.size) return true
    for (const demand of activityNeeds) if (demand.on) return true
    return false
  }

  function followActivityNeed(): void {
    activityNeed?.follow()
  }

  function needActivityWhile(demand: JobDemand): void {
    if (activityNeeds.has(demand)) return
    activityNeeds.add(demand)
    demand.onChange(followActivityNeed)
    followActivityNeed()
  }

  function monitorProviderProcesses(): void {
    if (activityEngine) return
    activityEngine = new ProviderActivityEngine(harnesses.processProbes())
    activityEngine.onChange((snapshot) => {
      providerActivity.set(snapshot.provider, snapshot.sessions)
      reconcileSoon()
    })
    activityNeed = new NeededActivity(activityEngine, activityNeeded)
    followActivityNeed()
    // A harness Mako starts or sees end: looked at now, not at its idle half minute.
    stopNudges = onProviderChildChange(() => activityEngine?.nudge())
  }

  function stopProcessMonitor(): void {
    stopNudges?.()
    stopNudges = undefined
    activityEngine?.stop()
    activityEngine = null
    activityNeed = null
    providerActivity.clear()
    emittedActivity = new Map()
    storeWrites.clear()
    storeMarks.clear()
    if (writeSettleTimer) clearTimeout(writeSettleTimer)
    writeSettleTimer = null
    if (reconcileTimer) clearTimeout(reconcileTimer)
    reconcileTimer = null
  }

  function start(): void {
    if (catalogLifetime) stop()
    catalogLifetime = new AbortController()
    const signal = catalogLifetime.signal
    stopping = false
    monitorProviderProcesses()
    catalogStartup = catalogTask(signal, async () => {
      await lineage.load()
      signal.throwIfAborted()
      if (deps.isolated) {
        await runLocalCatalog(signal)
        return
      }
      // The installed app enables login capture by default; explicit opt-outs use only an on-demand reader.
      await refreshDaemonLoginJob(app)
      signal.throwIfAborted()
      if (!(await daemonLoginEnabled())) {
        await runLocalCatalog(signal)
        return
      }
      if (await connectViaDaemon(signal)) return
      if (!(await startDaemon(signal))) {
        await runLocalCatalog(signal)
        return
      }
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (await connectViaDaemon(signal)) return
      }
      await runLocalCatalog(signal)
    })
    void catalogStartup.catch((error) => {
      if (signal.aborted) return
      // A catalog that failed to build must say so: an empty rail with no explanation reads as "the feature is
      // broken", which it would be. Its words are the log's; the person gets what fixes it.
      hostWarn("threads", "the thread catalog failed to start", { error: error instanceof Error ? error.message : String(error) })
      emit({ type: "notice", level: "error", message: "Your Threads couldn't be read.", action: { label: "Restart Mako", does: "restart" } })
    })
  }

  function applyDaemonEvent(event: DaemonEvent, announce: boolean): void {
    daemonWorked()
    if (event.event === "added" || event.event === "updated") {
      invalidateActivityRef(event.ref)
      if (nativeFolders) noteNativeFolder(nativeFolders, event.ref)
      noteStoreWrite(event.ref, mirror.get(event.ref.path))
      mirror.set(event.ref.path, event.ref)
      if (announce) emit({ type: "thread-ref", ref: annotate(event.ref) })
      reconcileSoon()
    } else if (event.event === "removed") {
      activityIndex = null
      nativeFolders = null
      mirror.delete(event.path)
      forgetStore(event.path)
      if (announce) emit({ type: "thread-removed", path: event.path })
      reconcileSoon()
    } else if (event.event === "entries" && announce) {
      emit({
        type: "thread-entries",
        path: event.path,
        entries: event.entries,
        replace: event.replace,
        replaceFrom: event.replaceFrom,
      })
    } else if (event.event === "reload" && announce) {
      emit({ type: "thread-reader-reset", path: event.path })
    }
  }

  /**
   * The sync daemon's memory grows only while it works, which it says in events: its memory is watched for a minute
   * after its last one, so a daemon with nothing to do isn't asked every five seconds.
   */
  function daemonWorked(): void {
    daemonWorkedAt = Date.now()
    daemonBusy.set(true)
  }

  function monitorDaemon(client: DaemonClient): void {
    stopDaemonMonitor()
    let highMemorySamples = 0
    daemonWorked()
    stopMonitoring = jobs.every("watch the sync daemon's memory", 5_000, async () => {
      if (Date.now() - daemonWorkedAt > DAEMON_QUIET_MS && highMemorySamples === 0) return daemonBusy.set(false)
      if (daemon !== client || stopping) return
      const stats = await client.refresh().catch(() => undefined)
      if (!stats || daemon !== client) return
      highMemorySamples = daemonMemoryUnsafe(stats.rss ?? 0) ? highMemorySamples + 1 : 0
      if (highMemorySamples < 3) return
      // Restarted by Mako: the log's, not the person's.
      hostWarn("threads", "session sync was restarted for its memory", { limitMb: MAX_DAEMON_RSS / 1024 / 1024, rssMb: Math.round((stats.rss ?? 0) / 1024 / 1024) })
      stopDaemonMonitor()
      closingFor.set(client, `memory over ${MAX_DAEMON_RSS / 1024 / 1024} MB (${Math.round((stats.rss ?? 0) / 1024 / 1024)} MB)`)
      void client.retire().catch(() => {})
      client.close()
    }, { needs: [daemonBusy] })
  }

  async function connectViaDaemon(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    let client: DaemonClient | null = null
    try {
      client = await connectDaemon()
      signal.throwIfAborted()
      const identity = await catalogIdentity()
      signal.throwIfAborted()
      if (daemonIsForeign(client.stats, daemonScript(app), identity)) {
        // A checkout never evicts the daemon the user relies on; it watches
        // locally instead. The installed app replaces any vintage but its own.
        if (!daemonLoginOwner(app)) {
          client.close()
          return false
        }
        signal.throwIfAborted()
        readers.note("retired", "process", { reason: "another build's", pid: client.stats.pid })
        await retireForeignDaemon(client, signal)
        return false
      }
      const loginPid = await daemonLoginProcess()
      if (loginPid && loginPid !== client.stats.pid) {
        client.close()
        return false
      }
      const adopted = await adoptClient(client, "process", signal)
      if (!adopted) return false
      monitorDaemon(client)
      client.onClose(() => {
        // The daemon died underneath us; restart it before falling back locally.
        if (daemon !== client) return
        stopDaemonMonitor()
        daemon = null
        daemonKind = null
        if (!stopping) void recoverDaemon(signal)
      })
      return true
    } catch {
      client?.close()
      if (daemon === client) {
        daemon = null
        daemonKind = null
      }
      return false
    }
  }

  /**
   * Take a connected catalog server as the source of truth: mirror its list,
   * then patch the mirror from later events. The client publishes that snapshot
   * in wire order: earlier events are already included, later ones must win.
   */
  async function adoptClient(
    client: DaemonClient,
    kind: "process" | "shared" | "worker",
    signal: AbortSignal
  ): Promise<boolean> {
    if (signal.aborted || stopping) {
      client.close()
      return false
    }
    daemon = client
    daemonKind = kind
    // The worker's pid is this host's own, and its loss is recorded once by `runCatalogWorker`, with its exit code.
    const pid = kind === "worker" ? undefined : client.stats.pid
    readers.note("adopted", kind, { pid })
    if (kind !== "worker") client.onClose((reason) => {
      if (daemon === client && !stopping) readers.note("lost", kind, { reason: closingFor.get(client) ?? reason, pid })
    })
    refreshFollowForReader(client)
    if (syncScope) void client.scopeSync(syncScope).catch((error: Error) => hostWarn("threads", "the sync scope not given to the catalog", { error: error.message }))
    if (copiesLink) void client.syncCopies(copiesLink).catch((error: Error) => hostWarn("threads", "copies' link not given to the catalog", { error: error.message }))
    if (originalsLink) void client.syncOriginals(originalsLink).catch((error: Error) => hostWarn("threads", "originals' link not given to the catalog", { error: error.message }))
    if (recordsLink) void client.syncRecords(recordsLink).catch((error: Error) => hostWarn("threads", "records link not given to the catalog", { error: error.message }))
    const started = performance.now()
    let hydrated = false
    const stopEvents = client.onEvent((event) => {
      if (signal.aborted || daemon !== client) return
      if (event.event === "link-due") return linkDue(event.form)
      // A known-path follow may already be live while the catalog list loads.
      if (event.event === "entries" || event.event === "reload") {
        applyDaemonEvent(event, true)
        return
      }
      if (!hydrated) return
      applyDaemonEvent(event, true)
    })
    client.onClose(stopEvents)
    // The rail as the last run left it, while this reader's discovery reads every store again (29 s for 5,336 sessions,
    // and the rail stood empty for it): drawn, and no more. `list` below replaces it whole and is what's adopted, so
    // nothing takes a saved row for discovered. A mirror that already holds a list (another reader's) keeps it.
    void client.saved().then((refs) => {
      if (signal.aborted || daemon !== client || hydrated || mirror.size) return
      activityIndex = null
      nativeFolders = null
      preview = []
      for (const ref of refs) mirror.set(ref.path, ref)
      placeCatalog(refs)
      hostLog("threads", "catalog drawn from the last run's list", { sessions: mirror.size, ms: Math.round(performance.now() - started), kind })
    }, () => undefined)
    void catalogTask(signal, async () => {
      await client.list({}, (refs) => {
        signal.throwIfAborted()
        if (daemon !== client) return
        preview = []
        mirror.clear()
        activityIndex = null
        nativeFolders = null
        for (const ref of refs) {
          noteStoreWrite(ref, undefined)
          mirror.set(ref.path, ref)
        }
        hydrated = true
        discoveredSource = client
        placeCatalog(refs)
        reconcileProviderActivity()
      })
      if (signal.aborted || daemon !== client) return
      hostLog("threads", "catalog discovery adopted", {
        sessions: mirror.size,
        discoveryMs: Math.round(performance.now() - started),
        kind,
      })
    }).catch((error) => {
      stopEvents()
      if (!signal.aborted && daemon === client)
        hostWarn("threads", "catalog discovery failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      client.close()
    })
    return true
  }

  /**
   * Run the catalog on a worker thread of this host and adopt it like a
   * daemon. The renderer's RPCs keep answering while a store is being read;
   * the worker's heap is bounded on its own, and if it dies the catalog is
   * started once more before this host falls back to reading in-process.
   * The two threads speak over a `MessageChannel`, whose port delivers each
   * frame whole; a Unix socket handed the host a 7 MB thread as some nine
   * hundred 8 KiB reads, and each read woke the Chromium-integrated loop.
   */
  async function runCatalogWorker(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    if (catalog || daemon) return true
    const channel = new MessageChannel()
    const data: CatalogWorkerData = {
      port: channel.port2,
      cachePath: join(deps.dataRoot, "threads-catalog.json"),
      // Same archive the daemon reads: Mako's copies of sessions nothing else
      // holds, which this worker's backfill migrates onto the record store.
      archivePath: join(deps.userRoot, "archive"),
      recordsPath: makoRecords(deps.userRoot),
      viewsPath: makoViews(deps.userRoot),
      runtimeReadings: makoRuntimeReadings(deps.userRoot),
      readOnly: catalogReadOnly,
      backfill: !catalogReadOnly && !deps.isolated,
      userRoot: deps.userRoot,
      decodeExecutable: headlessNodeExecutable(),
      ...deps.writer && { writer: deps.writer },
      ...deps.profiles && { profiles: { ...deps.profiles, dataRoot: deps.dataRoot, sessionMemory: sessionMemoryPath(deps.userRoot), home: homedir() } },
    }
    const compiled = new URL("./catalog-worker.js", import.meta.url)
    const worker = new StoppableWorker(compiled, {
      workerData: data,
      transferList: [channel.port2],
      // Its young generation held to 32 MB: grown to 76 MB reading the catalog in, it stayed that size at rest with 6 MB in use.
      resourceLimits: { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 32 },
    })
    catalogWorker = worker
    // The worker's own log lines (the record store's backfill), kept with the host's.
    worker.on("message", (message: CatalogWorkerMessage) => {
      if (message.type === "log") hostLog("records", message.message, message.fields)
    })
    const listening = await new Promise<Exclude<CatalogWorkerMessage, { type: "log" }>>((resolve) => {
      const settle = (message: CatalogWorkerMessage) => {
        if (message.type === "log") return
        worker.off("message", settle)
        worker.off("error", failed)
        worker.off("exit", exited)
        resolve(message)
      }
      const failed = (error: Error) => settle({ type: "failed", message: error.message })
      const exited = (code: number) =>
        settle({
          type: "failed",
          message: `The catalog worker exited with code ${code}`,
        })
      worker.on("message", settle)
      worker.once("error", failed)
      worker.once("exit", exited)
    })
    if (signal.aborted) {
      await stopCatalogWorker(worker)
      channel.port1.close()
      signal.throwIfAborted()
    }
    if (listening.type === "failed") {
      hostWarn("threads", "catalog worker failed to start", {
        error: listening.message,
      })
      await stopCatalogWorker(worker)
      return false
    }
    hostLog("threads", "catalog worker listening", {
      sessions: listening.sessions,
      prepareMs: listening.prepareMs,
    })
    let client: DaemonClient
    try {
      client = await connectDaemonPort(channel.port1, 10_000)
    } catch (error) {
      hostWarn("threads", "catalog worker did not answer", {
        error: error instanceof Error ? error.message : String(error),
      })
      await stopCatalogWorker(worker)
      return false
    }
    if (!(await adoptClient(client, "worker", signal))) {
      await stopCatalogWorker(worker)
      return false
    }
    const startedAt = performance.now()
    const lost = (reason: string) => {
      if (daemon !== client && catalogWorker !== worker) return
      if (daemon === client) {
        if (!stopping) readers.note("lost", "worker", { reason })
        daemon = null
        daemonKind = null
      }
      client.close()
      void stopCatalogWorker(worker)
      if (stopping) return
      const livedMs = Math.round(performance.now() - startedAt)
      hostWarn("threads", "catalog worker lost", { reason, livedMs })
      void recoverCatalogWorker(signal, livedMs)
    }
    // The port usually closes first, so these are the only record of why it died.
    worker.once("error", (error) => {
      if (!stopping) hostWarn("threads", "catalog worker error", { error: error.message })
      lost(error.message)
    })
    worker.once("exit", (code) => {
      if (!stopping) hostLog("threads", "catalog worker exited", { code })
      lost(`exit ${code}`)
    })
    client.onClose(() => lost("port closed"))
    return true
  }
  let catalogWorkerRestarts = 0

  function recoverCatalogWorker(signal: AbortSignal, livedMs: number): Promise<void> {
    if (livedMs >= CATALOG_WORKER_STEADY_MS) catalogWorkerRestarts = 0
    return recoverCatalog(signal, async () => {
      if (catalogWorkerRestarts < 1) {
        catalogWorkerRestarts += 1
        if (await runCatalogWorker(signal)) return
      }
      await runInProcessCatalog(signal)
    })
  }

  function recoverCatalog(
    signal: AbortSignal,
    work: () => Promise<void>
  ): Promise<void> {
    if (recoveringDaemon) return recoveringDaemon
    const task = catalogTask(signal, work).finally(() => {
      if (recoveringDaemon === task) recoveringDaemon = null
    })
    recoveringDaemon = task
    void task.catch((error) => {
      if (signal.aborted) return
      hostWarn("threads", "catalog recovery failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    return task
  }

  async function stopCatalogWorker(
    worker: StoppableWorker | null = catalogWorker
  ): Promise<void> {
    if (!worker) return
    if (catalogWorker === worker) catalogWorker = null
    await worker.stop().catch(() => {})
  }

  function recoverDaemon(signal: AbortSignal): Promise<void> {
    return recoverCatalog(signal, async () => {
      if (!(await daemonLoginEnabled()) || !(await startDaemon(signal))) {
        await runLocalCatalog(signal)
        return
      }
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
        if (stopping) return
        if (await connectViaDaemon(signal)) {
          hostLog("threads", "session sync recovered", { attempt: attempt + 1 })
          return
        }
      }
      await runLocalCatalog(signal)
      // Mako watches locally instead; nothing the person sees changes.
      hostWarn("threads", "session sync could not restart; watching locally until the next launch")
    })
  }

  /** Installs the login job and returns whether this build is allowed to. */
  async function startDaemon(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    if (!daemonLoginOwner(app)) return false
    await setDaemonLogin(app, true)
    return true
  }

  async function previewRail(identity: string, signal: AbortSignal): Promise<void> {
    const started = performance.now()
    const rows = await savedNativeRows(identity)
    if (signal.aborted || daemon || catalog || mirror.size || !rows.length) return
    const edges = threadEdges()
    const recent = threadList(rows.filter((ref) => !edges?.childNative(ref.harness, ref.nativeId) && !internalReviewSession(withParent(ref, edges))))
    const placed = threadStore?.savedPlacements(recent)
    preview = recent.flatMap((ref) => {
      const found = placed?.get(ref.path)
      if (placed && !found) return []
      const row = annotated(ref)
      return [withParent(found ? { ...row, threadId: found.thread, sessionId: found.session } : row, edges)]
    }).filter(listedAsThread)
    if (preview.length) {
      push()
      hostLog("threads", "showing recent Threads while the reader starts", { rows: preview.length, ms: Math.round(performance.now() - started) })
    }
  }

  /**
   * Watch from this host: on a worker thread, or in-process when the worker
   * cannot start. Either way the renderer sees one catalog.
   */
  async function runLocalCatalog(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (catalog || daemon) return
    if (!deps.isolated) try {
      // A reader this host started would capture into the archive on its behalf.
      const identity = await catalogIdentity()
      signal.throwIfAborted()
      const client = await connectOnDemandCatalog(signal, {
        script: daemonScript(app),
        identity,
        start: !catalogReadOnly,
        onStart: () => {
          if (!mirror.size && !preview.length) void previewRail(identity, signal).catch(() => undefined)
        },
        writer: deps.writer,
        onExit: (exit) => readers.note("exited", "shared", { pid: exit.pid, reason: exit.signal ? `signal ${exit.signal}` : `code ${exit.code}` }),
      })
      if (client && await adoptClient(client, "shared", signal)) {
        hostLog("threads", "shared catalog connected", { pid: client.stats.pid })
        client.onClose(() => {
          if (daemon !== client) return
          daemon = null
          daemonKind = null
          if (!stopping) void recoverCatalog(signal, () => runLocalCatalog(signal))
        })
        return
      }
    } catch (error) {
      signal.throwIfAborted()
      readers.note("unavailable", "shared", { reason: error instanceof Error ? error.message : String(error) })
    }
    if (await runCatalogWorker(signal)) return
    await runInProcessCatalog(signal)
  }

  async function runInProcessCatalog(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (catalog || daemon) return
    hostWarn("threads", "catalog running on the host thread")
    const source = defaultCatalog({
      cachePath: join(deps.dataRoot, "threads-catalog.json"),
      archivePath: join(deps.userRoot, "archive"),
      recordsPath: makoRecords(deps.userRoot),
      viewsPath: makoViews(deps.userRoot),
      runtimeReadings: makoRuntimeReadings(deps.userRoot),
      readOnly: catalogReadOnly,
      decodeExecutable: headlessNodeExecutable(),
      userRoot: deps.userRoot,
      ...deps.writer && { writer: deps.writer },
    })
    const stop = () => void source.stop()
    signal.addEventListener("abort", stop, { once: true })
    try {
      await source.prepare()
      signal.throwIfAborted()
      preview = []
      catalog = source
      refreshFollowForReader(source)
      if (recordsLink) source.syncRecords(recordsLink)
      if (syncScope) source.scopeSync(syncScope)
      if (copiesLink) source.syncCopies(copiesLink)
      if (originalsLink) source.syncOriginals(originalsLink)
      source.onEvent((event) => {
        if (signal.aborted || catalog !== source) return
        if (event.type === "link-due") return linkDue(event.form)
        if (event.type === "removed") {
          forgetStore(event.path)
          emit({ type: "thread-removed", path: event.path })
        } else {
          noteStoreWrite(event.ref, undefined)
          emit({ type: "thread-ref", ref: annotate(event.ref) })
        }
        reconcileSoon()
      })
      void catalogTask(signal, async () => {
        await source.scan()
        signal.throwIfAborted()
        if (catalog !== source) return
        discoveredSource = source
        // What another reader's rows said of the stores is this one's to say now.
        nativeFolders = null
        for (const ref of source.list()) noteStoreWrite(ref, undefined)
        placeCatalog(source.list())
        reconcileProviderActivity()
        source.startWatching()
      }).catch((error) => {
        if (signal.aborted || catalog !== source) return
        hostWarn("threads", "session discovery failed", { error: error instanceof Error ? error.message : String(error) })
        emit({ type: "notice", level: "error", message: "Your Threads couldn't be read.", action: { label: "Restart Mako", does: "restart" } })
      })
    } catch (error) {
      if (catalog === source) catalog = null
      await source.stop()
      throw error
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }

  function threadsReady(): boolean {
    return discoveredSource !== null && discoveredSource === (daemon ?? catalog)
  }

  function threadActivitySnapshot(): Record<
    string,
    ExternalThreadActivity
  > {
    return Object.fromEntries(emittedActivity)
  }

  async function threadActivityNow(listing?: "listing"): Promise<Record<string, ExternalThreadActivity>> {
    const need = activityNeed
    // What a look made for this ask read is said now, not at the next reconcile.
    if (need && (!listing || need.resting) && await need.settled() && need === activityNeed) reconcileProviderActivity()
    return threadActivitySnapshot()
  }

  async function daemonStatus(): Promise<DaemonStats | null> {
    // The worker is this host watching for itself, not the daemon that keeps
    // syncing while Mako is closed; Settings reports only the latter.
    const current = daemonKind === "process" ? daemon : null
    return current ? current.refresh().catch(() => current.stats) : null
  }

  function readerHistory(): SessionReaderHistory {
    // The shared reader logs under the home it was spawned with, which is this host's.
    const logPath = syncdLogPath()
    return readers.snapshot(existsSync(logPath) ? logPath : "")
  }

  function stop(): void {
    stopping = true
    catalogLifetime?.abort(new Error("The session history reader stopped"))
    catalogStartup = null
    recoveringDaemon = null
    discoveredSource = null
    catalogWorkerRestarts = 0
    unfollowThread()
    stopDaemonMonitor()
    stopProcessMonitor()
    catalog?.stop()
    catalog = null
    daemon?.close()
    daemon = null
    daemonKind = null
    void stopCatalogWorker()
    preview = []
    mirror.clear()
    activityIndex = null
    nativeFolders = null
    transcriptArtifacts.clear()
  }

  function catalogRefs(filter: { cwd?: string; harness?: string }): ThreadRef[] {
    return daemon
      ? [...mirror.values()]
          .filter(
            (ref) =>
              (!filter.cwd || ref.cwd === filter.cwd) &&
              (!filter.harness || ref.harness === filter.harness)
          )
          .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      : (catalog?.list(filter) ?? [])
  }

  function listThreads(
    filter: { cwd?: string; harness?: string } = {}
  ): ThreadRef[] {
    return annotateAll(catalogRefs(filter).slice(0, LIST_CAP))
  }

  function railThreads(
    filter: { cwd?: string; harness?: string } = {}
  ): ThreadRef[] {
    if (preview.length) return preview.filter((ref) =>
      (!filter.cwd || ref.cwd === filter.cwd) && (!filter.harness || ref.harness === filter.harness))
    const edges = threadEdges()
    const refs = catalogRefs(filter).filter((ref) => !edges?.childNative(ref.harness, ref.nativeId) && !internalReviewSession(withParent(ref, edges)))
    const listed = annotateAll(threadList(refs)).filter(listedAsThread)
    if (!threadStore || refs.length <= listed.length) return listed
    const missing = unlistedThreadSessions(listed, threadStore.groups())
    if (!missing.size) return listed
    const paths = new Set(listed.map((ref) => ref.path))
    const companions = withPlacedThreads(refs.filter((ref) => !paths.has(ref.path)))
      .filter((ref) => ref.sessionId !== undefined && missing.has(ref.sessionId))
    return [...listed, ...annotateAll(companions).filter((ref) => !internalReviewSession(ref))]
  }

  function catalogThread(target: { path: string } | { harness: string; nativeId: string }): ThreadRef | undefined {
    const found = "path" in target ? catalogued(target.path) : newestSessionRow(daemon ? mirror.values() : (catalog?.list() ?? []), target)
    return found && annotate(found)
  }

  function catalogRef(path: string): ThreadRef | undefined {
    return catalogued(path)
  }

  function nativePathForSession(
    identity: NativeSourceIdentity
  ): string | undefined {
    return nativeSessionPath(
      identity,
      daemon ? [...mirror.values()] : (catalog?.list() ?? [])
    )
  }

  async function readThreadFile(
    threadPath: string,
    filePath: string,
    homes?: ThreadFileHomes,
    purpose?: FileReadPurpose
  ): Promise<FileContents> {
    const ref = daemon
      ? mirror.get(threadPath)
      : catalog?.list().find((candidate) => candidate.path === threadPath)
    const cwd = ref ? threadFileWorkspace(ref) : undefined
    if (!cwd && !isAbsolute(filePath) && !filePath.startsWith("~/"))
      throw new Error("This conversation has no recorded working folder. Open the file by its full path.")
    const dataDir = ref && homes ? () => homes.fileDataDir({
      cwd: ref.cwd ?? ref.workspace ?? cwd,
      thread: threadStore?.place(ref, CATALOG_ACTOR).thread,
    }) : undefined
    return deps.readFile(cwd ?? "/", filePath, dataDir, purpose)
  }

  async function pageThread(
    path: string,
    before?: number,
    limit?: number,
    options?: ThreadPageOptions
  ): Promise<ThreadPage | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    const page = await source.page(path, before, limit, options)
    if (!page) return null
    // Unread records are counted where views are written (`@mako/sessions/unread-index`), not as a page is shown.
    const shown = { ...page, ref: annotate(page.ref) }
    delete shown.unread
    return shown
  }

  async function readThreadRef(path: string): Promise<ThreadRef | null> {
    return (await pageThread(path, undefined, 1))?.ref ?? null
  }

  function viewThreadPage(
    path: string,
    before?: number,
    limit?: number
  ): Promise<ThreadPage | null> {
    return pageThread(path, before, limit, VIEWER_PAGE)
  }

  function viewThreadPreview(path: string): Promise<ThreadPage | null> {
    return pageThread(path, undefined, undefined, { ...VIEWER_PAGE, preview: true })
  }

  async function threadEntry(path: string, id: string): Promise<Entry | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.entry(path, id)
  }

  async function threadOriginal(path: string, id: string): Promise<EntryOriginal | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.original(path, id)
  }

  async function syncRecords(link: RecordsLink | null): Promise<void> {
    recordsLink = link
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    await source.syncRecords(link)
  }

  async function syncCopies(link: RecordsLink | null): Promise<void> {
    copiesLink = link
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    await source.syncCopies(link)
  }

  async function copyPage(link: RecordsLink, harness: string, nativeId: string, before: number | undefined, limit: number): Promise<CopyPage | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.copyPage(link, harness, nativeId, before, limit)
  }

  async function syncOriginals(link: RecordsLink | null): Promise<void> {
    originalsLink = link
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    await source.syncOriginals(link)
  }

  async function scopeSync(scope: SyncScope): Promise<void> {
    syncScope = scope
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    await source.scopeSync(scope)
  }

  async function syncStatus(): Promise<CatalogSyncStatus> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.syncStatus()
  }

  async function verifyHeld(sessions: readonly HeldQuery[]): Promise<HeldVerdict[]> {
    const verdicts: HeldVerdict[] = []
    // The daemon takes `HELD_QUERY_MOST` a request; a larger ask goes in turn.
    for (let at = 0; at < sessions.length; at += HELD_QUERY_MOST) {
      const { source, signal } = await awaitCatalogReady()
      signal.throwIfAborted()
      verdicts.push(...(await source.verifyHeld(sessions.slice(at, at + HELD_QUERY_MOST))))
    }
    return verdicts
  }

  async function evictCold(sessions: readonly HeldQuery[], evict: boolean): Promise<ColdOutcome[]> {
    const outcomes: ColdOutcome[] = []
    for (let at = 0; at < sessions.length; at += HELD_QUERY_MOST) {
      const { source, signal } = await awaitCatalogReady()
      signal.throwIfAborted()
      outcomes.push(...(await source.evictCold(sessions.slice(at, at + HELD_QUERY_MOST), evict)))
    }
    return outcomes
  }

  function recentThreads(since: string, paths?: Map<string, string>, kept?: Map<string, string>): ThreadRef[] {
    const cutoff = Date.parse(since)
    const recent: ThreadRef[] = []
    const older: ThreadRef[] = []
    for (const ref of catalogRefs({})) {
      const status = emittedActivity.get(ref.path)?.status
      if (Date.parse(ref.updatedAt ?? "") >= cutoff || status === "active" || status === "needs-input") recent.push(ref)
      else older.push(ref)
    }
    const listed = annotateAll(recent)
    if (!threadStore || !older.length) return listed
    // Keep the index usable when only a journal moves. Placing a large cold catalog waits for the rail's slices.
    const groups = new Set<string>(threadStore.groups().map(group => group.id))
    const edges = threadEdges()
    const companions: ThreadRef[] = []
    for (const ref of withPlacedThreads(older)) {
      if (ref.threadId && (groups.has(ref.threadId) || edges?.of(ref.threadId))) companions.push(ref)
      else if (kept && coldHistoryRow(ref) && listedAsThread(ref)) kept.set(`${ref.harness}\n${ref.nativeId}`, ref.path)
      else if (paths && !ref.archived && !ref.copyOnly && !ref.nativeArchived && !internalReviewSession(ref)) {
        const key = `${ref.harness}\n${ref.nativeId}`
        if (!paths.has(key)) paths.set(key, ref.path)
      }
    }
    return [...listed, ...annotateAll(companions)]
  }

  async function sendRecords(link: RecordsLink, paths: string[]): Promise<SentRecords[]> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.sendRecords(link, paths)
  }

  async function receiveRecords(link: RecordsLink, sessions: ReceivingSession[], installed: Record<string, InstalledReading | null>, options?: { keepOutdated?: boolean }): Promise<ReceivedRecords[]> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.receiveRecords(link, sessions, installed, options)
  }

  async function stageRecords(link: RecordsLink, sessions: ReceivingSession[]): Promise<StagedRecords[]> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.stageRecords(link, sessions)
  }

  async function restoreKept(path: string, installed?: InstalledReading | null): Promise<KeptRestore> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.restoreKept(path, installed)
  }

  async function foreignWrites(path: string): Promise<ForeignWrites | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.foreignWrites(path)
  }

  function recordWriters(path: string): SessionWriters | null {
    try {
      const records = makoRecords(deps.userRoot)
      const linked = throughLinks(path)
      return (recordWritersAt(records, path) ?? (linked === path ? undefined : recordWritersAt(records, linked)))?.writers ?? null
    } catch (error) {
      // A store being made or replaced, or a newer Mako's: nothing is known of its writers.
      hostWarn("records", "a session's writers could not be read", { path, error: error instanceof Error ? error.message : String(error) })
      return null
    }
  }

  async function holdThread(path: string): Promise<boolean> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.hold(path)
  }

  async function threadChildren(path: string): Promise<ChildTranscripts | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source.children(path)
  }

  /** A child's transcript for a bundle: the viewer's follow stays on what it opened. */
  async function openChild(path: string): Promise<Thread | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    return source === daemon ? pagedThread(source, path) : source.open(path, false)
  }

  const childSource: ChildSource = { children: threadChildren, open: openChild }
  const sidecars = new ChildSidecars(join(transcriptsRoot(deps.userRoot), CHILDREN_FOLDER), (harness) => harnesses.label(harness))

  /**
   * The child agents `thread` carries, each rendered beside the bundles.
   * `whole` when `thread` is the session from its start to its end; a thread
   * cut at an answer carries only the children its calls started.
   */
  function bundledChildren(path: string, thread: Thread, whole: boolean, listed?: ChildTranscripts | null): Promise<BundledChildren> {
    const source = listed === undefined ? childSource : { ...childSource, children: (at: string) => (at === path ? Promise.resolve(listed) : threadChildren(at)) }
    return sidecars.bundle(source, [{ path, toolIds: toolIdsOf(thread.entries), whole }])
  }

  async function openThread(path: string): Promise<Thread | null> {
    const { source, signal } = await awaitCatalogReady()
    signal.throwIfAborted()
    const thread =
      source === daemon
        ? await openThreadViaDaemon(path)
        : await source.open(path)
    if (!thread) return null
    const shown = { ...thread, ref: annotate(thread.ref) }
    delete shown.unread
    return shown
  }

  async function openThreadViaDaemon(path: string): Promise<Thread | null> {
    const client = daemon
    if (!client) return openThreadDirect(path)
    // The worker is this host's own reader: racing it with a read on the host
    // thread would put the slow store back on the thread the worker exists
    // to protect.
    if (daemonKind === "worker") return pagedThread(client, path)
    let timer: ReturnType<typeof setTimeout> | undefined
    // A daemon that still answers is decoding a large session in its child:
    // reading it here too would decode it twice. One that doesn't is stuck.
    const fallback = new Promise<Thread | null>((resolve) => {
      timer = setTimeout(() => {
        const answered = client.refresh().then(() => true, () => false)
        const silent = new Promise<false>((settle) => {
          timer = setTimeout(() => settle(false), 500)
        })
        void Promise.race([answered, silent]).then((alive) => {
          if (!alive) void openThreadDirect(path).then(resolve, () => resolve(null))
        })
      }, 500)
    })
    try {
      return await Promise.race([
        pagedThread(client, path).catch(() => openThreadDirect(path)),
        fallback,
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function openThreadDirect(path: string): Promise<Thread | null> {
    const direct = defaultCatalog({
      archivePath: join(deps.userRoot, "archive"),
      viewsPath: makoViews(deps.userRoot),
      readOnly: catalogReadOnly,
      decodeExecutable: headlessNodeExecutable(),
      userRoot: deps.userRoot,
    })
    try {
      return await direct.open(path, false)
    } finally {
      direct.stop()
    }
  }

  let unfollow: (() => void) | null = null
  /** The child transcript the Agents panel follows, on whichever reader serves it. */
  let childFollow: { path: string; reader: SessionCatalog | DaemonClient; stop: () => void } | null = null
  let followedReader: SessionCatalog | DaemonClient | null = null
  let followedPath: string | null = null

  function refreshFollowForReader(source: SessionCatalog | DaemonClient): void {
    if (childFollow && childFollow.reader !== source) {
      emit({ type: "thread-reader-reset", path: childFollow.path })
      childFollow = null
    }
    if (followedPath && followedReader && followedReader !== source)
      emit({ type: "thread-reader-reset", path: followedPath })
  }

  function followThread(path: string, fromByte: number): void {
    unfollow?.()
    followedPath = path
    followedReader = daemon ?? catalog
    if (!daemon && !catalog) {
      let cancelled = false
      unfollow = () => {
        cancelled = true
      }
      void awaitCatalogReady()
        .then(({ signal }) => {
          if (!cancelled && !signal.aborted) followThread(path, fromByte)
        })
        .catch((error) => {
          if (!cancelled)
            hostWarn("threads", "history follow unavailable", {
              error: error instanceof Error ? error.message : String(error),
            })
        })
      return
    }
    if (daemon) {
      const client = daemon
      void client.follow(path, fromByte).catch(() => {})
      unfollow = () => void client.unfollow(path).catch(() => {})
      return
    }
    unfollow =
      catalog?.follow(
        path,
        fromByte,
        (entries: Entry[], replaced: boolean, replaceFrom?: number) => {
          emit({
            type: "thread-entries",
            path,
            entries,
            replace: replaced,
            replaceFrom,
          })
        },
        () => emit({ type: "thread-reader-reset", path })
      ) ?? null
  }

  function followChild(path: string, fromByte: number): void {
    unfollowChild()
    const client = daemon
    if (client) {
      void client.follow(path, fromByte).catch(() => {})
      childFollow = { path, reader: client, stop: () => void client.unfollow(path).catch(() => {}) }
      return
    }
    if (!catalog) throw new Error("The session history reader has not started")
    const stop = catalog.follow(
      path,
      fromByte,
      (entries: Entry[], replace: boolean, replaceFrom?: number) => emit({ type: "thread-entries", path, entries, replace, replaceFrom }),
      () => emit({ type: "thread-reader-reset", path })
    )
    childFollow = { path, reader: catalog, stop }
  }

  function unfollowChild(): void {
    childFollow?.stop()
    childFollow = null
  }

  function unfollowThread(): void {
    unfollow?.()
    unfollow = null
    followedPath = null
    followedReader = null
  }

  // The content can stay the same while the Session moves. Rebuild its note on every read.
  type CachedTranscript = { version: string; artifact: Omit<TranscriptArtifact, "note"> }
  const transcriptArtifacts = new Map<string, CachedTranscript>()

  function rememberTranscriptArtifact(
    key: string,
    value: CachedTranscript
  ) {
    transcriptArtifacts.delete(key)
    transcriptArtifacts.set(key, value)
    while (transcriptArtifacts.size > MAX_TRANSCRIPT_ARTIFACTS) {
      const oldest = transcriptArtifacts.keys().next().value
      if (!oldest) break
      transcriptArtifacts.delete(oldest)
    }
  }

  async function transcriptArtifactFor(
    path: string,
    upto?: MessageAnchor
  ): Promise<TranscriptArtifact | null> {
    const point =
      upto === undefined ? "all" : (upto.id ?? upto.at ?? String(upto.index))
    const cacheKey = `${path}:${point}`
    // A child agent can go on writing after its session last did, so its stamp is part of the transcript's.
    const listed = await threadChildren(path).catch(() => null)
    const children = listed?.children.map((child) => `${child.nativeId}:${child.state.kind}:${child.updatedAt ?? ""}`).join("|") ?? ""
    const row = catalogued(path)
    const known = row && annotate(row)
    const version = JSON.stringify([known?.harness, known?.nativeId, known?.identity, known?.sessionId, known?.revision, known?.bytes, known?.updatedAt, known?.title, children])
    // A path the list doesn't name (a child agent's transcript) has no stamp to tell a stale copy by.
    const cached = known ? transcriptArtifacts.get(cacheKey) : undefined
    const withNote = (artifact: CachedTranscript["artifact"], ref: ThreadRef): TranscriptArtifact => {
      // A saved ref may still name a Session that this store did not place.
      const placement = threadStore?.placedAlready([ref]).get(ref.path)
      const source = placement && threadStore?.transcriptSource(placement.session)
      return { ...artifact, note: transcriptNote(artifact.file, artifact, harnesses.label(ref.harness), source) }
    }
    if (known && cached?.version === version && existsSync(cached.artifact.file))
      return withNote(cached.artifact, known)

    const opened = await openThread(path)
    if (!opened || (known && (threadIdentity(known) !== threadIdentity(opened.ref) || known.nativeId !== opened.ref.nativeId))) return null
    let index: number | undefined
    if (upto) {
      index = resolveAnchor(opened.entries, 0, upto, isReplyEntry)
      if (index === undefined)
        throw new Error("The chosen answer is no longer in this conversation's history. Reload the thread and choose again.")
    }
    const thread =
      index !== undefined && index < opened.entries.length
        ? { ref: opened.ref, entries: opened.entries.slice(0, index + 1) }
        : opened
    const carried = await bundledChildren(path, thread, thread === opened, listed)
    const harness = harnesses.label(thread.ref.harness)
    const built = await buildTranscript({
      entries: thread.entries,
      harness,
      label: (id) => harnesses.label(id),
      ...thread.ref.title !== undefined && { title: thread.ref.title },
      children: carried.children,
    })
    const file = await writeTranscript(transcriptsRoot(deps.userRoot), built)
    const artifact: CachedTranscript["artifact"] = {
      kind: "file",
      file,
      harness: thread.ref.harness,
      turns: built.turns,
      digest: built.digest,
      losses: built.losses,
      ...thread.ref.title !== undefined && { title: thread.ref.title },
    }
    rememberTranscriptArtifact(cacheKey, { version, artifact })
    return withNote(artifact, thread.ref)
  }

  function push(): void {
    emit({ type: "threads", threads: railThreads() })
  }

  return {
    start,
    stop,
    ready: threadsReady,
    railPlaced: () => railPlacing,
    activity: threadActivitySnapshot,
    activityNow: threadActivityNow,
    needActivityWhile,
    daemonStatus,
    readerHistory,
    list: listThreads,
    retentionRows() {
      if (!threadsReady() || !threadStore) return []
      const refs = daemon ? [...mirror.values()] : catalog?.list() ?? []
      const placed = threadStore.placedAlready(refs)
      const rows: ThreadRef[] = []
      for (const ref of refs) {
        const found = placed.get(ref.path)
        if (found) rows.push({ ...ref, threadId: found.thread, sessionId: found.session })
      }
      return rows
    },
    reviewRows(paths) {
      // Discovery already indexed the older paths. Resolving a few archive entries must
      // not sort the entire catalog and annotate every workspace on each report.
      const refs = !paths ? catalogRefs({}) : daemon
        ? [...paths].flatMap(path => mirror.get(path) ?? [])
        : (catalog?.list() ?? []).filter(row => paths.has(row.path))
      const placed = threadStore?.placedAlready(refs)
      const edges = threadEdges()
      return refs.map(ref => {
        const found = placed?.get(ref.path)
        if (!found) return { ...ref, threadId: undefined, sessionId: undefined }
        return withParent({ ...annotated(ref), threadId: found.thread, sessionId: found.session }, edges)
      })
    },
    referenceRows(harness, id) {
      const rows = daemon ? mirror.values() : (catalog?.list({ harness }) ?? [])
      const matches: ThreadRef[] = []
      for (const row of rows)
        if (row.harness === harness && (row.identity === id || row.nativeId === id)) matches.push(row)
      return annotateAll(matches)
    },
    rail: railThreads,
    ref: catalogRef,
    indexRows: () => daemon ? mirror.values() : (catalog?.list() ?? []),
    thread: catalogThread,
    readRef: readThreadRef,
    nativePath: nativePathForSession,
    keepsNative,
    readFile: readThreadFile,
    page: pageThread,
    hold: holdThread,
    restoreKept,
    foreignWrites,
    syncRecords,
    syncCopies,
    syncOriginals,
    onLinkDue: (listener) => {
      linkDueListeners.add(listener)
      return () => linkDueListeners.delete(listener)
    },
    scopeSync,
    syncStatus,
    verifyHeld,
    evictCold,
    recent: recentThreads,
    copyPage,
    sendRecords,
    receiveRecords,
    stageRecords,
    recordWriters,
    viewPage: viewThreadPage,
    viewPreview: viewThreadPreview,
    entry: threadEntry,
    original: threadOriginal,
    children: threadChildren,
    childSource,
    followChild,
    unfollowChild,
    open: openThread,
    follow: followThread,
    unfollow: unfollowThread,
    transcriptArtifact: transcriptArtifactFor,
    rememberMode: rememberThreadMode,
    announce(path) {
      const ref = catalogued(path)
      if (ref) emit({ type: "thread-ref", ref: annotate(ref) })
    },
    subscribe: subscribeThreadEvents,
  }
}

function withTitle(ref: ThreadRef, title: string | undefined): ThreadRef {
  const next = { ...ref }
  if (title === undefined) delete next.title
  else next.title = title
  return next
}
