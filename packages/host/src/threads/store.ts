import { canSuggest, checkReview, proposed, readTidy, saveTidy } from "./tidy-store.js"
import type { TidyProposal, TidyReview } from "../contracts/tidy.js"
import type { AgentsAnswered } from "../contracts/agent-tools.js"
import { TurnWaitSchema, type TurnWait, type TurnWaitCancel, type TurnWaitMet } from "../contracts/turn-waits.js"
import { ApiRunBoundSchema, type ApiRunBound } from "@mako/protocol/device-runs"
import { PullObservationSchema, type PullObservation } from "../contracts/fin-delivery.js"
import { ReportActionSchema, ReportActionTargetSchema, ReportDispositionSchema, pendingReportAction, type Landing, type ReportAction, type ReportActionTarget, type ReportActionsPage, type ReportDisposition } from "../contracts/report-actions.js"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, renameSync } from "node:fs"
import { FileLockBusyError, withFileLock, withFileLockSync } from "../base/file-lock.js"
import { realPath } from "../base/real-folders.js"
import { dirname, join } from "node:path"
import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite"
import { z } from "zod"
import type { ThreadRef } from "@mako/sessions"
import { ReadOnlyConnection, ReadOnlyStoreError } from "@mako/sessions/read-only-sqlite"
import {
  declareStoreFormat,
  guardRefused,
  NewerStoreError,
  NewerStoreReadOnlyError,
  readStoreFormat,
  storeAccess,
  writeStoreFormat,
  type StoreFormat,
  type StoreStanding,
} from "@mako/sessions/store-format"
import {
  ActorSchema,
  PrincipalIdSchema,
  SessionIdSchema,
  ThreadIdSchema,
  type Actor,
  type PrincipalId,
  type SessionId,
  type ThreadId,
  type ThreadPlacement,
} from "../contracts/thread-identity.js"
import {
  ClaimReceiptSchema,
  DeviceIdSchema,
  ExecutionOwnerSchema,
  HandoffSchema,
  MoveIdSchema,
  RefusalSchema,
  SessionOriginSchema,
  executionRefusal,
  sameOwner,
  type ClaimReceipt,
  type ExecutionOwner,
  type Handoff,
  type MoveId,
  type Refusal,
  type RuntimeId,
  type SessionExecution,
} from "../contracts/thread-execution.js"
import { ThreadGroupSchema, type ThreadGroup } from "../contracts/thread-groups.js"
import type { ThreadOrigin } from "../contracts/thread-origins.js"
import type { RetiredWorktree, ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ThreadPurpose, ThreadPurposeKind } from "../contracts/thread-purposes.js"
import type { ThreadTitleEntry } from "../contracts/thread-titles.js"
import { WorkStatusSchema, type ThreadMarkChange, type ThreadMarkEntry } from "../contracts/thread-marks.js"
import type { IssueLinkHow, IssueReading, IssueThread, ThreadIssueLink } from "../contracts/thread-issues.js"
import { ApexProfileSchema, RetiredFinsSchema, type ApexProfile, type RetiredFins } from "../contracts/apexes.js"
import type { AppKey, ThreadEnvironmentValues } from "../contracts/thread-environments.js"
import { AskAsideSchema, FinTurnSchema, INTERNAL_RUN_CLOSE, LimitNoticeSchema, ReportSchema, ThreadParentSchema, internalDiscoveredRun, type AskAside, type FinDeparture, type FinBack, type FinRerouted, type FinTurn, type FollowedRun, type LimitNotice, type Placed, type Report, type ThreadParent } from "../contracts/agents.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { enableSharedWal } from "../base/sqlite-wal.js"
import { handTree, isApex, keepPlaceSources, keepPreSplitCopy, liveSession, placeBesideFin, placeBesideFins, retireStaleCheckIns, SPLIT_TABLES, splitApex, splitThreadId, splitThreads, type Statements } from "./thread-split.js"
import { newPeerSends } from "./peer-sends.js"
import { reviewForks, type ForkPair } from "./review-forks.js"
import { JOURNAL_OWNERS_KEY, JOURNAL_OWNERS_VERSION, planOwners, type OwnerProof, type OwnersPlan } from "./journal-owners.js"
import { ThreadHandles, type HandleFound } from "./thread-handles.js"
import { ADD_SOURCE, API_RUN_TABLE, APEX_TABLES, changesChildNatives, CLAIM_NATIVE, EDGE_TABLES, ENVIRONMENT_TABLE, EXECUTION_TABLES, heldBy, ISSUE_TABLE, MARK_TABLE, PLACEMENT_LOG, PLACEMENT_LOG_KEEP, PURPOSE_TABLE, RETIRED_WORKTREE_TABLE, SCHEMA, TITLE_COLUMNS, TITLE_TABLES, WORKTREE_REPOSITORY_TABLE, WORKTREE_TABLE, writesAnswersOrAsides, writesExecutions, writesPublication } from "./store-tables.js"
import { MetaRowSchema, SessionRowSchema, LocatorRowSchema, LocatorPathRowSchema, AnsweredAskRowSchema, ReportStampRowSchema, AsksStampRowSchema, DeliveredAtRowSchema, RefusedNoticeRowSchema, PendingActionRowSchema, SessionDetailSchema, MembershipRowSchema, JournalHomeRowSchema, ThreadRowSchema, ThreadPlaceRowSchema, OperationRowSchema, PlacementSchema, CountSchema, ReminderCounts, ReportPositionSchema, FirstJournalSchema, VersionSchema, TotalChangesSchema, PlacementChangeRowSchema, ExecutionRowSchema, SessionExecutionRowSchema, ForkRowSchema, SeqRowSchema, JournalThreadRowSchema, SeqRecordRowSchema, ThreadConversationRowSchema, ThreadTitleRowSchema, GroupMemberRowSchema, groupMember, MovePhaseSchema, MoveRowSchema, MoveBeganSchema, MovedSchema, JournalRowSchema, NativeRowSchema, ChildNativeRowSchema, RetiredWorktreeSchema, WorktreeRowSchema, WorktreeRepositoryRowSchema, IssueRowSchema, linkHow, LooseRecordSchema, SplitOriginRowSchema, DerivedRowSchema, PlaceOriginRowSchema, PeerSendRowSchema, MarkRowSchema, PurposeRowSchema, TitleRowSchema, NAMED_THREADS, TITLE_ROW, UNNAMED, TITLE_SETTLED, TITLE_LEASE_MS, GeneratedTitleRowSchema, TitleChangeRowSchema, ColumnRowSchema, PurposeKindSchema, LegacyBackgroundAgentSchema, RecordRowSchema, LimitNoticeRowSchema, FinMoveRowSchema, ReportRowSchema, KeptAnswerSchema, keptAnswer, KeptPullWakeSchema, keptPullWake, FinPullSchema, ApexMessageSchema, ApexSentRowSchema, MailSentRowSchema, MAIL_SENT_KEPT_MS, MailOutRowSchema, apexMessage, keptTurnWait, QueuedSpawnRowSchema, EnvironmentRowSchema, EnvironmentTaken, environmentValues, type ExecutionRow, type KeptMark, type KeptSince, type MoveRow, type MovePhase, type ReleasedMove, type WorktreeRepository, type IssueRow, type TitleRow, type KeptAnswer, type KeptPullWake, type FinPull, type ApexMessage, type WaitingReport } from "./store-rows.js"

/**
 * The per-user Thread store: which Session every journal and native session
 * belongs to, and which Thread every Session belongs to. One file for every
 * Mako host on this Mac, beside `session-memory.sqlite`, so the installed app
 * and a development host name a conversation with the same IDs.
 *
 * Nothing here is derived from a directory, title or native ID. A native
 * session is found by its provider's catalog identity (`identity ?? nativeId`)
 * and a journal by the exact paths and native IDs its bindings recorded; the
 * Session and Thread they resolve to are random IDs minted when first needed.
 * The mapping rules and why each exists are in
 * `docs/audits/2026-09-26/track-a1-threads-store/README.md`.
 *
 * Every write runs under `BEGIN IMMEDIATE`, so two hosts resolving the same
 * row serialize and the second reads the first one's answer.
 *
 * Format 2: migration 6 moved background agents into `thread_parents` and
 * dropped their table, which a format-1 build would make again and write to,
 * so such a build reads the store and changes nothing in it.
 */
export const THREAD_STORE_SCHEMA = 2
/**
 * The oldest format whose builds can still read a store this build writes
 * (`reads` in `store_meta`, `@mako/sessions/store-format`). It rises only
 * for a change an older build would misread, never with `THREAD_STORE_SCHEMA`
 * alone.
 */
export const THREAD_STORE_READS = 1
/**
 * Additive changes on top of `THREAD_STORE_SCHEMA`, which older builds can
 * ignore. The schema number rises only for a change an older writer would
 * break; an older host then reads the store and changes nothing in it, and
 * only one older than `THREAD_STORE_READS` leaves it.
 *
 * Migration 7 adds `thread_places` and `thread_splits` (`thread-split.ts`), which older builds ignore.
 *
 * Later additions take no number, since a reader from an older build looks for its own: `retired_worktrees`, a table
 * such a build never reads, and the closing of internal reviewer runs' edges (`closeInternalRuns`), which it reads as
 * any closed edge. Both are done again, harmlessly, at every open.
 */
export const THREAD_STORE_MIGRATION = 7

// NULL is replayable, including on older hosts. A lost acknowledgement must leave the outbox
// without supplying a delivery time to question handling. Reports use Unix milliseconds.
const UNCONFIRMED_STEER = -1

/** The fields of a profile this build knows: a row keeps the rest a newer build added. */
const APEX_FIELDS: ReadonlySet<string> = new Set(ApexProfileSchema.keyof().options)
/** Fields an earlier build kept that this one migrated away: a row written again drops them. */
const RETIRED_APEX_FIELDS: ReadonlySet<string> = new Set(["fins"])

/**
 * The store is synchronous on the host's main thread. Opening waits as long
 * as another host's migration could take; after that no host holds the write
 * lock for more than one batch of `PLACE_BATCH` rows (about 25 ms), so a
 * longer wait means a host is stuck, and freezing this one helps nobody.
 */
const OPEN_WAIT_MS = 5000
const WRITE_WAIT_MS = 1000
const PLACE_BATCH = 500

/**
 * How long `placeAll` places rows before the loop turns, and the rows it starts with: each slice's size follows how long
 * the last one took. A fixed 200 rows was 10 ms here and 100 ms on a person's busy Mac, whose rows cost 0.5 ms each
 * (a realpath and eight reads); 5,513 rows placed at once held their host 2.7 s as it started (2026-12-02).
 */
const PLACE_SLICE_MS = 8
const PLACE_FIRST_SLICE = 25

/** What an operation acts on; its digest tells a replay from a conflict. */
interface OperationContent {
  handoff?: { to?: string; name?: string; text: string }
  thread?: ThreadId
  sessions?: SessionId[]
  undoing?: string
  title?: string
  move?: MoveId
  target?: ExecutionOwner
  /** A conversation adopted where its Thread runs elsewhere (`adoptElsewhere`), and its Session or the one it forks. */
  conversation?: string
  session?: SessionId
  forkOf?: string
  /** A Thread's marks as changed (`markThread`), in words: `status:done`, `unread:true`. */
  marks?: string
}

function operationDigest(kind: string, content: OperationContent, actor: Actor): string {
  return createHash("sha256").update(JSON.stringify({ kind, content, actor })).digest("hex")
}

export type PendingActionThreads = ReadonlyMap<string, { reported: ReadonlyMap<string, number>; custody: number }>

/** A store whose `reads` is newer than this build: it's left as it is, and the error names the Mako that reads it. */
export class ThreadStoreVersionError extends NewerStoreError {
  constructor(format: StoreFormat, build = THREAD_STORE_SCHEMA) {
    super("the Thread store", format, build)
    this.name = "ThreadStoreVersionError"
  }
}

const DecisionRow = z.lazy(() => z.object({ fingerprint: z.string(), receipt: z.string().nullable() }))
const DecisionReceipt = z.lazy(() => z.object({
  child: z.string(), name: z.string(), ask: z.string().optional(),
  answered: z.enum(["approval", "question", "report", "person"]),
  delivery: z.enum(["turn", "steer", "queued", "interrupt"]).optional(),
}))

/** What a host that only reads a newer Mako's store says when asked to change it. */
function declinedThreads(format: StoreFormat): NewerStoreReadOnlyError {
  return new NewerStoreReadOnlyError("your Threads", format, "can show them but not change them. Update Mako to edit")
}

export class ThreadOperationConflictError extends Error {
  constructor(id: string) {
    super(`Operation ${id} was already recorded with different content`)
    this.name = "ThreadOperationConflictError"
  }
}

/** A follow-up's disposition that doesn't match the action as it stands, saying how, so the caller can send the right one. */
class ReportActionMismatchError extends ThreadOperationConflictError {
  constructor(id: string, why: string) {
    super(id)
    this.message = why
  }
}

export class ThreadMoveConflictError extends Error {
  readonly move: MoveId
  constructor(move: MoveId) {
    super(`This Thread is already moving (move ${move})`)
    this.name = "ThreadMoveConflictError"
    this.move = move
  }
}

/**
 * The store in a user root (`HostEnvironment.userRoot`): the one the
 * installed app, `dev` and a fixture desk share, unless the host is isolated
 * (a test's, a proof's, a sandbox desk's), whose data root keeps its own copy
 * so such a run never adds Sessions to the user's store.
 */
export function threadStorePath(userRoot: string): string {
  return join(userRoot, "threads.sqlite")
}

/** SQLite's codes for a file that is damaged or isn't a database at all. */
const DAMAGED_CODES = new Set([11, 26])
const SqliteErrorSchema = z.lazy(() => z.object({ errcode: z.number() }))

/** The store, or why Threads are off; a store started over after damage has both. */
interface OpenedThreadStore {
  store: ThreadStore | null
  problem?: string
}

/**
 * Open the store, or say why Threads are off. A damaged file is kept beside
 * the store under a dated name and a new store starts: Sessions come back
 * from their journals and the catalog, and only the groupings made before
 * are lost, still readable in the kept file.
 */
export function openThreadStore(path: string, options: ThreadStoreOptions = {}): OpenedThreadStore {
  try {
    return { store: new ThreadStore(path, options) }
  } catch (error) {
    const sqlite = SqliteErrorSchema.safeParse(error)
    if (options.readOnly || error instanceof ThreadStoreVersionError || !sqlite.success || !DAMAGED_CODES.has(sqlite.data.errcode))
      return { store: null, problem: `Threads are off: ${error instanceof Error ? error.message : String(error)}` }
    const kept = `${path}.damaged-${new Date(options.now?.() ?? Date.now()).toISOString().replaceAll(":", "-")}`
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(path + suffix)) renameSync(path + suffix, kept + suffix)
    hostWarn("threads", "the Thread store was damaged; a new one was started", { kept })
    try {
      return { store: new ThreadStore(path, options), problem: `Mako's Thread store was damaged, so it started a new one. Sessions keep their history, but Threads grouped before are separate again. The old store is kept at ${kept}.` }
    } catch (retry) {
      return { store: null, problem: `Threads are off: ${retry instanceof Error ? retry.message : String(retry)}` }
    }
  }
}

type SessionOrigin = "imported" | "started" | "captured" | "fork" | "new"

/** What a journal's metadata says about where it came from. */
export interface JournalFacts {
  conversationId: string
  createdAt: number
  harness: string
  threadPath?: string
  bindings: ReadonlyArray<{ provider: string; nativeId?: string; path?: string }>
  /** The conversation this one forked from. `parent-thread` puts its new Session in the parent's Thread; without it the fork has its own Thread. */
  ancestry?: { parentId: string; placement?: "parent-thread"; move?: true; session?: SessionId }
  /** A journal started inside a Session that already exists (a `+` tab). */
  session?: SessionId
}

export type SourceRef = Pick<ThreadRef, "harness" | "nativeId" | "path" | "identity" | "parentNativeId">

/** Local evidence for the uploader. An incomplete view may add rows, but cannot replace an inventory. */
export interface SessionPublication {
  conversations: ReadonlySet<string>
  sessions: ReadonlySet<string>
  threads: ReadonlySet<string>
  natives: ReadonlyMap<string, string>
  /**
   * The Fins this account's Sessions here placed on its other devices (`ThreadParent.placed`), each placed for this
   * account (`Placed.owner`): each is named among its Apex's Fins, so every device shows it there, while its own row is
   * the device's that runs it. Never a row here.
   */
  placed?: ReadonlySet<string>
  /** Something here isn't vouched for (a Session, `unvouched`, or a native record), or nothing can be: this host only reads the store. */
  review: boolean
  /**
   * The Sessions here this owner can't vouch for: without an owner, another account's, a Fin still pending, or in a
   * Thread one of those shares. A full list leaves the account's rows for them as they are. Absent when nothing here
   * can be vouched for.
   */
  unvouched?: ReadonlySet<string>
}

// An older host must neither publish a pending launch nor offer it for reassignment.
// Real account keys are pairs of service origin and account ID.
const PENDING_FIN = "pending-fin"
/** The account a journal was written for: none, an account, or a Fin's still being vouched for (`PENDING_FIN`). */
const JournalOwnerRowSchema = z.lazy(() => z.object({ owner: z.string().nullable() }))
const FinDeliveryRowSchema = z.lazy(() => z.object({ child: z.string(), record: z.string() }))
const HandoffRowSchema = z.lazy(() => z.object({ handoff: z.string() }))
/** An arrival this store recorded (`recordArrival`): where it sits in `moves`, and the handoff it took. */
const ArrivalRowSchema = z.lazy(() => z.object({ at: z.number().int(), id: z.string(), handoff: z.string().nullable() }))
/** A row of `moves`, by where it sits. */
const LastMoveRowSchema = z.lazy(() => z.object({ at: z.number().int(), id: z.string() }).optional())
/**
 * How far `followArrivedOwners` has read this store's moves for an account, kept under this key and the account: the
 * row it read last, by where it sits and its ID (which says a copy of the store that numbered its rows again isn't the
 * one read). Each account has its own, so a pass for one never moves another's.
 */
const ARRIVED_OWNERS_KEY = "arrived-owners"
/** Arrivals `followArrivedOwners` reads in one write transaction: a few milliseconds of the event loop at most. */
const ARRIVALS_PER_TURN = 250
/** One batch of `followArrivedOwners`: the rows it wrote, and whether arrivals past it are still to be read. */
interface ArrivalsFollowed {
  wrote: number
  more: boolean
}
/** The one pass of `followArrivedOwners` a store runs at a time: for which account, whether to stop, and its end. */
interface ArrivalsPass {
  owner: string
  stopping: boolean
  done: Promise<number>
}
/** The next turn of the event loop, after what's waiting in it. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
/** Text a row keeps as JSON; text that isn't JSON is taken by nothing it's piped to. */
const JsonText = z.string().transform((text, context) => {
  try {
    return JSON.parse(text)
  } catch {
    context.addIssue({ code: "custom", message: "not JSON" })
    return z.NEVER
  }
})
const WaitStartSchema = z.lazy(() => z.object({
  digest: z.string(),
  dispatched: z.union([z.literal(0), z.literal(1)]),
  jobs: JsonText.pipe(z.array(z.object({ job: z.string(), device: z.string().optional() }))),
  answer: JsonText.pipe(z.object({ outcome: z.literal("already-done"), met: z.array(z.string()), next: z.string() })).nullable(),
}))
const DoneRequestSchema = z.uuidv4()
const HandoffReceipt = z.lazy(() => z.union([
  z.literal(true), // Earlier reservations carried no evidence of submission.
  z.object({ stage: z.literal("reserved") }),
  z.object({ stage: z.literal("sending"), conversation: z.string() }),
  z.object({ stage: z.literal("accepted"), conversation: z.string(), request: z.string().uuid() }),
]))

const MarkReceipt = z.lazy(() => z.object({ thread: ThreadIdSchema }))
const ArrivedOwnersSchema = z.lazy(() => JsonText.pipe(z.tuple([z.number().int(), z.string()])))
const ArrivedHandoffSchema = z.lazy(() => JsonText.pipe(HandoffSchema))
/**
 * A placement's mark: the device whose Apex placed it, the account this device was signed in to as it admitted it, and
 * the account whose it is, when its Apex's device said its Apex is that same account's.
 */
const PlacedStartRowSchema = z.lazy(() => z.object({ device: z.string(), admitted: z.string().nullable(), owner: z.string().nullable() }))
/** A mark whose start never launched or was refused (its host stopped between): gone at the next open. */
const PLACED_MARK_KEEP_MS = 24 * 60 * 60_000
/** Why a placed start whose device changed accounts while it was being placed doesn't run here. */
export const PLACED_ACCOUNT_CHANGED = "This device was signed in to another account when it took this start, so it doesn't run here: start it again."

function freshBindings(facts: JournalFacts): boolean {
  return !facts.threadPath && !facts.bindings.some(binding => binding.nativeId || binding.path)
}

function localFinLaunch(edge: ThreadParent): boolean {
  return edge.origin === "started" && !edge.remote && !edge.placed && !edge.run &&
    edge.startedBy.kind === "agent" && edge.startedBy.session === edge.parentSession &&
    edge.op.startsWith(`start:${edge.parentSession}:`)
}

/**
 * Whether `edge` has the shape of a start this device made for an Apex on another device of its account
 * (`mako:agents-place`). The shape proves nothing by itself: a caller of `mako:live-start` can write such an edge. A
 * start is owned as placed only by its mark (`placed_admissions`, `markPlacedStart`), which `place` writes with the
 * account its Apex's device said owns its Apex. Nothing else owns one: the owner pass never does, so a Fin an older
 * build placed stays nobody's, as it always was.
 */
function placedFinLaunch(edge: ThreadParent): boolean {
  return edge.origin === "started" && !!edge.remote && !edge.remote.source && !edge.placed && !edge.run &&
    edge.op.startsWith(`start:${edge.parentSession}:`)
}

// Only the original account can ignore a draft when publishing siblings or use it for a first send.
// Read the small reservation table once per inventory, so imported Sessions need no individual lookups.
const EMPTY_RESERVATIONS = `SELECT r.session
  FROM session_reservations r JOIN memberships m ON m.session_id=r.session AND m.thread_id=r.thread
  JOIN sessions s ON s.id=r.session JOIN executions e ON e.session_id=r.session
  WHERE r.owner=? AND e.owner_kind=? AND e.owner_id=? AND e.generation=1 AND e.move_id IS NULL
    AND s.origin='new' AND s.merged_into IS NULL
    AND NOT EXISTS (SELECT 1 FROM journals WHERE session_id=r.session)
    AND NOT EXISTS (SELECT 1 FROM locators WHERE session_id=r.session)
    AND NOT EXISTS (SELECT 1 FROM native_claims WHERE session_id=r.session)
    AND NOT EXISTS (SELECT 1 FROM sources WHERE session_id=r.session)`

const ReviewCandidateSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema, session: SessionIdSchema, conversation: z.string(),
  origin: z.enum(["started", "new", "fork"]), revision: z.number(), title: z.string().nullable(),
}))
const ReviewRecordSchema = z.lazy(() => z.object({
  harness: z.string().min(1), native: z.string().min(1), path: z.string().min(1), located: z.enum(["journal", "catalog"]),
}))
type ReviewCandidate = z.infer<typeof ReviewCandidateSchema> & {
  pairing?: ForkPair
  forkSource?: ReviewCandidate
  source?: ThreadId
  records: (z.infer<typeof ReviewRecordSchema> & { alternate?: { path: string; origin: "journal" | "catalog" } })[]
  split?: { source: ThreadId; sibling: SessionId; siblingJournal?: string; operation: string; at: number; position: number; splitAt: number }
  parent?: { thread: ThreadId; session: SessionId }
  relations: string[]
}

export interface ThreadRecord {
  id: ThreadId
  owner: PrincipalId
  title?: string
  titleSource?: "user" | "frozen" | "auto"
  revision: number
  sessions: SessionId[]
}

/**
 * The parent edges a store knows (`ThreadStore.edges`): every child Thread's, a parent's children, the edge a spawn's
 * operation made, and the one whose followed run is a harness Session.
 */
export interface ThreadEdges {
  all: readonly ThreadParent[]
  /** Historical discoveries reclassified as internal native reviews; only reconciliation reads these. */
  internalRuns: readonly ThreadParent[]
  of(child: string): ThreadParent | undefined
  children(parent: string): readonly ThreadParent[]
  byOp(op: string): ThreadParent | undefined
  byRun(harness: string, nativeId: string): ThreadParent | undefined
  /** The child Threads' harness Sessions, so a catalog row is known for a child's before it's placed. */
  childNative(harness: string, nativeId: string): boolean
}

function runKey(harness: string, nativeId: string): string {
  return `${harness}\n${nativeId}`
}

/** A spawn that waits for room in its place, or for the Fins it starts after (`ThreadStore.queuedSpawns`). */
export interface QueuedSpawn {
  op: string
  /** The root of the tree whose budget it waits on. */
  tree: string
  record: string
  at: number
  /**
   * It starts on another device (`agent_placings`): kept apart from the spawns that start here, in a table a build
   * from before placement never reads, so such a build sharing this store neither starts it here nor drops it.
   */
  away?: true
}

/** A Thread's name and where it came from, as a list of many Threads reads it (`titlesOf`). */
export type ThreadTitle = Pick<ThreadRecord, "title" | "titleSource">

interface StoreConflict {
  sessions: [SessionId, SessionId]
  reason: string
}

export interface ThreadStoreOptions {
  now?: () => number
  /** How a native path is compared; defaults to `realNativePath`. */
  realPath?: (path: string) => string
  /**
   * The environment this store executes for. A Mac's store is its own
   * device; a cloud runtime passes its runtime ID. Fixed when the store is
   * created.
   */
  self?: ExecutionOwner
  /**
   * Only read the store another host keeps: nothing is created or migrated,
   * every write throws `ReadOnlyStoreError`, and a row no writing host has
   * placed is served without a Thread. A fixture desk opens the user's store
   * this way.
   */
  readOnly?: boolean
  /** How this build stamps a format it raises (`storeWriter`), so an older build can name it. */
  writer?: string
  /** The format this build writes; the constants unless a test plays a newer build. */
  format?: { writableBy: number; readableBy: number }
  /**
   * A Thread is one conversation (`docs/one-conversation.md`): each open splits every Thread holding several Sessions
   * (`splitThreads`), having kept a copy of the store first, and a fork or a `+` makes a Thread of its own in its
   * source's place. Off until the windows draw one conversation per Thread.
   */
  oneConversation?: boolean
  /** A test's hook after each Thread the split finishes, inside its transaction. */
  afterSplitThread?: (done: number) => void
  /**
   * Looks for other processes' commits once in each turn of the event loop instead of at every read (`syncVersion`):
   * the host's store, whose reads come by the hundred in one turn. A store without it, a test's or a script's, sees a
   * commit another connection made in the same turn.
   */
  versionPerTurn?: boolean
}

interface MoveStatus {
  phase: MovePhase
  thread: ThreadId
  target: ExecutionOwner
}

interface MovingSession {
  session: SessionId
  journals: string[]
  natives: { harness: string; nativeId: string }[]
}

export interface MoveBegan {
  move: MoveId
  thread: ThreadId
  sessions: SessionId[]
}

/**
 * The file a native path names. A provider root can be reached through a
 * symlink (a Claude account home whose `projects` links to
 * `~/.claude/projects`): the catalog lists the resolved path while a journal
 * kept the one its session was opened by. A `#` suffix (one session inside a
 * Devin or OpenCode database) is kept as it is. A file not made yet, or
 * deleted, resolves through the deepest folder above it that exists
 * (`realPath`): a Fin's first journal can name a harness's session file whose
 * dated folder doesn't exist yet, and the catalog lists it once it does, so
 * both must name it alike or the catalog files the Fin's session as a Thread
 * of its own.
 */
export function realNativePath(path: string): string {
  const at = path.indexOf("#")
  const file = at < 0 ? path : path.slice(0, at)
  const suffix = at < 0 ? "" : path.slice(at)
  return realPath(file) + suffix
}



export class ThreadStore {
  readonly path: string
  readonly deviceId: string
  readonly localPrincipal: PrincipalId
  /** The environment whose ownership this store's host enforces. */
  readonly self: ExecutionOwner
  private db: DatabaseSync
  private reader: ReadOnlyConnection | undefined
  /** How many times `reader` opened on a newer file. */
  private reopened = 0
  /**
   * The store's own numbers. In a newer Mako's format this build reads
   * Threads and Sessions and changes nothing (`write` declines), whether the
   * store was newer when it opened or another host raised it since.
   */
  private format: StoreFormat | undefined
  /** The format this build writes (`THREAD_STORE_SCHEMA`, `THREAD_STORE_READS`). */
  private readonly build: { writableBy: number; readableBy: number }
  private readonly now: () => number
  private readonly realPath: (path: string) => string
  private depth = 0
  private readonly placements = new Map<string, ThreadPlacement>()
  /** The statements of `sql` that write a table the edges are read from (`heldBy`). */
  private readonly edgeWrites = new Set<string>()
  /** The statements that write what a Thread's record and conversations are read from (`heldBy`), and whether one ran since they were last dropped. */
  private readonly threadWrites = new Set<string>()
  private threadsTouched = false
  /** The statements that write what a Session's execution is read from (`writesExecutions`), and whether one ran since. */
  private readonly publicationWrites = new Set<string>()
  private readonly executionWrites = new Set<string>()
  private executionsTouched = false
  /** Moves whenever a placement this store holds is new, changed or forgotten (`placementVersion`). */
  private placementEpoch = 0
  /** The cache keys holding each Session, so a logged change forgets only those. */
  private readonly keysBySession = new Map<string, Set<string>>()
  private readonly executions = new Map<string, SessionExecution>()
  private dataVersion = -1
  private readonly versionPerTurn: boolean
  /** Whether this turn of the loop has looked for other processes' commits already (`versionPerTurn`). */
  private versionRead = false
  private published?: { owner: string; value: SessionPublication }
  /** The pass of `followArrivedOwners` under way, if one is. */
  private following?: ArrivalsPass
  /**
   * Counts the commits this store has seen, this host's and every other's. What's read of many Sessions or Threads at
   * once (`executionsOf`, `titlesOf`, `groups`) is answered from memory until it moves; never inside a write.
   */
  private revision = 0
  private readonly executionsSeen = new Map<string, SessionExecution | null>()
  private readonly listingSeen = new Map<string, { sessions: SessionId[]; apex: boolean }>()
  private readonly titlesSeen = new Map<string, ThreadTitle | null>()
  /** Each Thread's conversations by Session (`threadConversations`), until any commit. */
  private readonly conversationsSeen = new Map<string, string[][]>()
  /** Read again only once the store moves, as a roster reads each Fin's on every look: */
  private readonly threadsSeen = new Map<string, ThreadRecord | null>()
  /** Every Thread by its handle's code, and how far into the table it has read (`handles`). */
  private readonly handlesKept = new ThreadHandles()
  private handlesPlace = 0
  private handlesRevision = -1
  private readonly answerWrites = new Set<string>()
  private answersTouched = false
  private readonly reportAsksSeen = new Map<string, readonly Report[]>()
  /** Each tree's notice as `limitNotice` last read it, until a commit: asked of every row of the tree, each a read of the file. */
  private readonly limitNoticesSeen = new Map<string, LimitNotice | null>()
  /**
   * By child, what `openReportAsks` took from its reports: the ones that ask, what they supersede and the newest. Kept
   * while its reports are the same rows (`stamp`), across commits, so a commit of anything else parses none of them again.
   */
  private readonly reportAsksKept = new Map<string, { stamp: string; asking: readonly Report[]; superseded: ReadonlySet<string>; latest: string | undefined }>()
  private readonly answersSeen = new Map<string, KeptAnswer | null>()
  private readonly asidesSeen = new Map<string, AskAside | null>()
  private readonly childAsidesSeen = new Map<string, readonly AskAside[]>()
  private asidesTable = false
  private readonly forksSeen = new Map<string, SessionId | null>()
  private groupsSeen: { revision: number; groups: ThreadGroup[] } | undefined
  private edgesSeen: { epoch: number; edges: ThreadEdges } | undefined
  /**
   * Moves when the edges may have changed: a statement of this store's that writes a table they are read from
   * (`heldBy`), another process's commit, a write rolled back. A commit of anything else leaves it, and `edges`
   * answers what it holds without reading: read again at every commit, 30 Fins ending their turns at once re-read
   * every edge of 356 for each of their commits, 445 ms of the loop in one stretch.
   */
  private edgesEpoch = 0
  /**
   * Moves only with what the edges' harness Sessions are read from (`childNative`): a claim, a membership, a source, an
   * edge made or gone. An edge's record rewritten (a Fin's run moving, at every turn) leaves it, so an edges read after
   * one reads the records alone, not the Sessions of every child Thread again.
   */
  private nativeEpoch = 0
  private nativeKept: { epoch: number; native: Set<string> } | undefined
  /**
   * Native sessions this device claimed or found since the child Sessions were read (`CLAIM_NATIVE`, `ADD_SOURCE`), each
   * with its Session: whichever is a child Thread's joins them at the next read. Each Codex turn of a Fin claims one,
   * and read again whole for each, the join took 1.0 s of a person-scale bench's thread (2026-12-04).
   */
  private nativeAdded: { harness: string; nativeId: string; session: string }[] = []
  private asksSeen: { revision: number; stamp: string } | undefined
  private queuedSeen: { revision: number; spawns: QueuedSpawn[] } | undefined
  private childSessionsSeen: { epoch: number; children: ReadonlyMap<string, { harness: string; nativeId: string }[]> } | undefined
  /** The rows the last edges were read from, kept through commits: a read that finds the same keeps the same object. */
  private edgesKept: { records: string[]; native: Set<string>; edges: ThreadEdges } | undefined
  /**
   * Each edge as its row's text was last read into one, undefined for a row that isn't an edge: a start or an end
   * rewrites one row of a few hundred, and reading every row into an edge again at each was 16 to 50 ms of every one
   * of thirty Fins' starts.
   */
  private edgeOfRecord = new Map<string, ThreadParent | undefined>()
  /** Worktree inputs survive unrelated local commits; worktree/alias changes and foreign commits invalidate. */
  private worktreesSeen: ThreadWorktree[] | undefined
  /**
   * Each worktree row's folder as the file system names it (`realPath`), resolved once until this store writes a
   * worktree: a move's check resolved every row again for each asked path, 75 to 254 ms a check of 300 rows, with holds
   * of 2.85 s, for every Thread at work every 30 s (2026-12-20).
   */
  private readonly worktreeFolders = new Map<string, string>()
  /** Counts each time this device's worktrees may have changed (`worktreesRevision`). */
  private worktreesSeq = 0
  /** Who hears this device's worktrees change here (`onWorktrees`). */
  private readonly worktreeListeners = new Set<() => void>()
  private readonly edgeListeners = new Set<() => void>()
  /** The write under way added an edge or changed where its Fin runs: its listeners hear of it once it commits (`onEdges`). */
  private edgesMoved = false
  private changeSeq = 0
  private titleSeq = 0
  /** Threads whose name another host changed since `takeExternalTitles` last ran. */
  private readonly externalTitles = new Set<string>()
  /** Sessions whose Thread another host changed since `takeExternalChanges` last ran. */
  private readonly external = new Set<string>()
  private externalAll = false
  private readonly reported = new Set<string>()
  private readonly statements = new Map<string, StatementSync>()
  readonly conflicts: StoreConflict[] = []
  /** Whether a Thread is one conversation here (`ThreadStoreOptions.oneConversation`). */
  readonly oneConversation: boolean
  private readonly afterSplitThread: ((done: number) => void) | undefined

  constructor(path: string, options: ThreadStoreOptions = {}) {
    this.path = path
    this.now = options.now ?? Date.now
    this.versionPerTurn = options.versionPerTurn ?? false
    this.realPath = options.realPath ?? realNativePath
    this.oneConversation = options.oneConversation === true
    this.afterSplitThread = options.afterSplitThread
    this.build = options.format ?? { writableBy: THREAD_STORE_SCHEMA, readableBy: THREAD_STORE_READS }
    if (options.readOnly) {
      this.reader = new ReadOnlyConnection(path, { timeout: WRITE_WAIT_MS })
      this.db = this.reader.database
    } else {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      this.db = new DatabaseSync(path)
    }
    try {
      if (this.reader) this.checkReadable()
      else if (!this.create(options.self, options.writer)) {
        // A newer Mako's format this build may read: it reads as a fixture desk does, through a connection that can't write.
        this.db.close()
        this.reader = new ReadOnlyConnection(path, { timeout: WRITE_WAIT_MS })
        this.db = this.reader.database
        this.checkReadable()
      }
      this.deviceId = z.string().uuid().parse(this.meta("device"))
      this.changeSeq = CountSchema.parse(this.db.prepare("SELECT coalesce(max(seq), 0) AS count FROM placement_changes").get()).count
      this.titleSeq = CountSchema.parse(this.db.prepare("SELECT coalesce(max(seq), 0) AS count FROM title_changes").get()).count
      this.localPrincipal = PrincipalIdSchema.parse(this.meta("principal"))
      this.self = ExecutionOwnerSchema.parse(JSON.parse(z.string().parse(this.meta("self"))))
      if (!this.reader) {
        this.db.exec(`PRAGMA busy_timeout=${WRITE_WAIT_MS}`)
        this.write(() => this.migrateBackgroundAgents())
      }
    } catch (error) {
      this.close()
      throw error
    }
    // Opening writes on the connection itself (the schema, migrations, `splitThreads`), which `sql` never sees: what
    // was read while it did is dropped, and from here every write is a statement of `sql`.
    this.dropHeld()
  }

  /** Everything held of the edges and of each Thread: read again as it's next asked for. */
  private dropHeld(): void {
    this.edgesEpoch += 1
    this.nativeEpoch += 1
    this.conversationsSeen.clear()
    this.threadsSeen.clear()
    this.threadsTouched = false
  }

  /** Create or migrate the store; false, with nothing written, for one in a newer Mako's format this build may read. */
  private create(self: ExecutionOwner | undefined, writer: string | undefined): boolean {
    declareStoreFormat(this.db, this.build.writableBy)
    this.db.exec(`PRAGMA busy_timeout=${OPEN_WAIT_MS}`)
    enableSharedWal(this.db, OPEN_WAIT_MS)
    this.db.exec(`PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    if (this.oneConversation && storeAccess(readStoreFormat(this.db, "store_meta"), this.build.writableBy) === "write") {
      const kept = keepPreSplitCopy(this.db, this.path)
      if (kept) hostLog("threads", "kept a copy of the Thread store before splitting its Threads", { kept })
    }
    // Lock before reading the version so two hosts creating the store at
    // once cannot both mint a device and a principal.
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const found = readStoreFormat(this.db, "store_meta")
      const access = storeAccess(found, this.build.writableBy)
      if (found && access === "refused") throw new ThreadStoreVersionError(found, this.build.writableBy)
      if (access === "read") {
        this.db.exec("ROLLBACK")
        return false
      }
      if (found === undefined) {
        this.db.exec(SCHEMA)
        const principal = randomUUID()
        this.db.prepare("INSERT INTO principals (id, kind, label, created_at) VALUES (?, 'person', NULL, ?)").run(principal, this.now())
        const insert = this.db.prepare("INSERT INTO store_meta (key, value) VALUES (?, ?)")
        insert.run("device", randomUUID())
        insert.run("principal", principal)
      }
      writeStoreFormat(this.db, "store_meta", this.build, writer)
      this.format = readStoreFormat(this.db, "store_meta")
      this.migrate(self)
      this.db.exec("COMMIT")
      return true
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  /** A reader cannot create or migrate, so it needs a store a host of this schema, or a newer one, has migrated. */
  private checkReadable(): void {
    const found = readStoreFormat(this.db, "store_meta")
    if (found === undefined) throw new Error("No Mako host has created the Thread store yet")
    if (storeAccess(found, this.build.writableBy) === "refused") throw new ThreadStoreVersionError(found, this.build.writableBy)
    this.format = found
    if (!this.db.prepare("SELECT 1 AS found FROM store_migrations WHERE version = ?").get(THREAD_STORE_MIGRATION))
      throw new Error("The Thread store predates this build; it is read once a current host has opened it")
  }

  close(): void {
    if (this.reader) this.reader.close()
    else this.db.close()
  }

  /** Whether this host may change the store: not a fixture desk's reader, and not a newer Mako's format. */
  get writable(): boolean {
    return !this.reader && !this.newer
  }

  /** The store's format for this build, as Settings › Maintenance shows it. */
  standing(): StoreStanding {
    const standing: StoreStanding = { access: storeAccess(this.format, this.build.writableBy), build: this.build.writableBy }
    if (this.format) standing.format = this.format
    return standing
  }

  /** The format of a newer Mako, when this build only reads the store because of it. */
  private get newer(): StoreFormat | undefined {
    return this.format && storeAccess(this.format, this.build.writableBy) !== "write" ? this.format : undefined
  }

  /** The actor for anything the person at this Mac does. */
  person(): Actor {
    return { kind: "person", principal: this.localPrincipal }
  }

  /**
   * Register journals in creation order, in one transaction. A fork is
   * created after its parent, so the parent's Session exists when the fork
   * links to it. Registering a known journal again only adds what its
   * bindings learned since.
   */
  registerJournals(journals: readonly JournalFacts[], actor: Actor): Map<string, ThreadPlacement> {
    const ordered = [...journals].sort((left, right) =>
      left.createdAt - right.createdAt || left.conversationId.localeCompare(right.conversationId))
    return this.write(() => {
      const placed = new Map<string, ThreadPlacement>()
      for (const facts of ordered) placed.set(facts.conversationId, this.placeSession(this.registerOne(facts, actor)))
      return placed
    })
  }

  registerJournal(facts: JournalFacts, actor: Actor, creator?: string): ThreadPlacement {
    return this.write(() => {
      // Only a new launch can attest to its creator. Discovery, reopening and migration cannot.
      const fresh = creator && freshBindings(facts) &&
        (!facts.session || this.sql(`${EMPTY_RESERVATIONS} AND r.session=?`).get(creator, ...ownerColumns(this.self), facts.session)) &&
        !this.sql("SELECT 1 FROM journals WHERE conversation_id = ?").get(facts.conversationId) ? creator : undefined
      const placed = this.placeSession(this.registerOne(facts, actor))
      if (fresh) {
        this.sql("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(facts.conversationId, placed.session, placed.thread, fresh)
        if (facts.session) this.sql("DELETE FROM session_reservations WHERE session=?").run(facts.session)
      }
      return placed
    })
  }

  /** Keep the journal, its first edge and its creation evidence together. A failed commit releases all three. */
  startFin(facts: JournalFacts, actor: Actor, parent: Omit<ThreadParent, "child" | "createdAt">, creator: string | undefined, commit: () => void): ThreadParent {
    return this.write(() => {
      if (this.sql("SELECT 1 FROM journals WHERE conversation_id=?").get(facts.conversationId))
        throw new Error("That conversation already has a journal.")
      // A placement admitted under one account never starts under another: its brief and transcript are that account's.
      const marked = parent.remote && !parent.remote.source ? this.placedStart(parent.op) : undefined
      const placedHere = marked?.device === parent.remote?.device ? marked : undefined
      if (placedHere && (placedHere.admitted ?? undefined) !== creator) throw new Error(PLACED_ACCOUNT_CHANGED)
      const placed = this.registerJournal(facts, actor)
      const edge = this.keepEdge({ ...parent, child: placed.thread, createdAt: this.now() })
      if (edge.child !== placed.thread || edge.op !== parent.op) throw new Error("That start already belongs to another Thread.")
      if (creator && this.self.kind === "device" && !facts.session && !facts.ancestry && freshBindings(facts) &&
        localFinLaunch(edge) && actor.kind === "agent" && actor.session === edge.parentSession &&
        this.sessionPlacement(edge.parentSession)?.thread === edge.parent && this.executionState(edge.parentSession).state === "here") {
        // A nested Fin cannot outlive a condition on its own parent's publication.
        const pending = !this.publication(creator).sessions.has(edge.parentSession) ||
          this.sql("SELECT 1 FROM fin_launches WHERE session=?").get(edge.parentSession)
        this.sql("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(facts.conversationId, placed.session, placed.thread, pending ? PENDING_FIN : creator)
        if (pending) this.sql("INSERT INTO fin_launches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(facts.conversationId, placed.session, placed.thread, creator, this.deviceId, edge.parent, edge.parentSession, edge.op, edge.createdAt, facts.createdAt)
      } else if (creator && placedHere?.owner === creator && this.self.kind === "device" && !facts.session && !facts.ancestry && freshBindings(facts) && placedFinLaunch(edge)) {
        // A Fin placed here is its Apex's account's from its start, as a Thread the person starts here is: without an
        // owner its row never reached the account's list, so no other device could open it, its Apex's least of all.
        // Only its mark says it was placed, and whose: an edge of the same shape is anyone's, and an Apex its own
        // device doesn't hold to this account (another's, or one not yet assigned) places a Fin that stays nobody's.
        this.sql("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(facts.conversationId, placed.session, placed.thread, creator)
      }
      commit()
      return edge
    })
  }

  /**
   * `mako:agents-place` admitted `op` for an Apex on `device`, under `admitted`, the account this device was signed in
   * to as it did (`FinsHere.place`), for `owner`, the Apex's account as its device said it: the one proof that the start
   * it launches was placed here, and whose it is (`startFin`), only when the two are the same account. Written again by
   * each admission of the op, so a start that waited out an account switch is held to the account now.
   */
  markPlacedStart(op: string, device: string, admitted: string | undefined, owner: string | undefined): void {
    this.write(() => void this.sql("INSERT OR REPLACE INTO placed_admissions (op, device, admitted, owner, at) VALUES (?, ?, ?, ?, ?)")
      .run(op, device, admitted ?? null, owner ?? null, this.now()))
  }

  /** A placement's mark, once its start has launched or been refused: only its start reads it (`startFin`). */
  forgetPlacedStart(op: string): void {
    this.write(() => void this.sql("DELETE FROM placed_admissions WHERE op = ?").run(op))
  }

  private placedStart(op: string): z.infer<typeof PlacedStartRowSchema> | undefined {
    const row = this.sql("SELECT device, admitted, owner FROM placed_admissions WHERE op = ?").get(op)
    return row ? PlacedStartRowSchema.parse(row) : undefined
  }

  /** A legacy tab was allocated before it had a Thread of its own. Its receipt names the old
   * container, not a right to read the original Session that stayed there. A worktree can
   * legitimately replace thread_places. Only the migration and original operation prove lineage. */
  private reviewSplits(owner: string) {
    const rows = this.sql(`SELECT x.thread_id AS thread, x.session_id AS session, x.from_thread AS source, sibling.id AS sibling, o.id AS operation,
        CASE WHEN sibling.origin='started' THEN (SELECT conversation_id FROM journals WHERE session_id=sibling.id) END AS siblingJournal,
        o.at, x.position, x.split_at AS splitAt, o.digest
      FROM thread_splits x JOIN threads t ON t.id=x.thread_id JOIN threads old ON old.id=x.from_thread
      JOIN memberships m ON m.thread_id=x.thread_id AND m.session_id=x.session_id
      JOIN sessions s ON s.id=x.session_id JOIN journals j ON j.session_id=s.id
      JOIN memberships kept ON kept.thread_id=x.from_thread JOIN sessions sibling ON sibling.id=kept.session_id
      JOIN (SELECT id, actor, at, result, digest, json_extract(result,'$.session') AS allocated
        FROM operations WHERE kind='create-session' GROUP BY allocated HAVING count(*)=1) o ON o.allocated=s.id
      WHERE x.position>0 AND m.position=0
        AND old.owner_id=t.owner_id AND old.merged_into IS NULL AND t.created_at=s.created_at
        AND (sibling.origin='imported' OR (sibling.origin='started' AND
          (SELECT count(*) FROM journals WHERE session_id=sibling.id)=1))
        AND sibling.merged_into IS NULL AND sibling.parent_session IS NULL
        AND kept.position=0 AND (SELECT count(*) FROM memberships WHERE thread_id=old.id)=1
        AND t.created_by=? AND o.actor=? AND s.created_by=o.actor AND m.added_by=o.actor
        AND s.created_at<=o.at AND m.added_at<=o.at AND o.at<=j.created_at AND j.registered_at<=x.split_at
        AND json_extract(o.result,'$.thread')=old.id
        AND s.id NOT IN (SELECT session_id FROM thread_splits GROUP BY session_id HAVING count(*)>1)
        AND NOT EXISTS (SELECT 1 FROM thread_splits WHERE thread_id=old.id OR (from_thread=old.id AND position=x.position AND thread_id<>t.id))
        AND NOT EXISTS (SELECT 1 FROM thread_places WHERE thread_id=t.id AND
          (why<>'split' OR place_thread<>old.id OR (from_thread IS NOT NULL AND from_thread<>old.id)))
        AND old.id NOT IN (SELECT merged_into FROM threads WHERE merged_into IS NOT NULL)
        AND sibling.id NOT IN (SELECT merged_into FROM sessions WHERE merged_into IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM thread_parents WHERE child_thread IN (t.id,old.id))
        AND NOT EXISTS (SELECT 1 FROM apexes WHERE thread_id IN (t.id,old.id))
        AND NOT EXISTS (SELECT 1 FROM moves WHERE thread_id IN (t.id,old.id))
        AND t.id NOT IN (SELECT thread FROM session_reservations)
        AND old.id NOT IN (SELECT thread FROM session_reservations)
        AND sibling.id NOT IN (SELECT session FROM session_reservations)
        AND old.id NOT IN (SELECT thread FROM journal_accounts WHERE owner<>?)
        AND sibling.id NOT IN (SELECT session FROM journal_accounts WHERE owner<>?)`)
      .all(JSON.stringify({ kind: "service", name: "migration" }), JSON.stringify(this.person()), owner, owner)
    const splits = new Map<SessionId, NonNullable<ReviewCandidate["split"]>>()
    for (const found of rows) {
      const source = ThreadIdSchema.parse(found.source)
      const sibling = SessionIdSchema.parse(found.sibling)
      const session = SessionIdSchema.parse(found.session)
      if (splitThreadId(source, session) !== found.thread ||
        found.digest !== operationDigest("create-session", { thread: source }, this.person())) continue
      splits.set(session, { source, sibling, siblingJournal: found.siblingJournal === null ? undefined : String(found.siblingJournal),
        operation: String(found.operation), at: Number(found.at), position: Number(found.position), splitAt: Number(found.splitAt) })
    }
    return splits
  }

  /** A tab needs its own allocation. Read the operations once for all tabs, never once per Session. */
  private reviewTabs() {
    const rows = this.sql(`SELECT m.session_id, p.from_thread, o.digest FROM operations o
      CROSS JOIN memberships m ON m.session_id=json_extract(o.result,'$.session')
      JOIN thread_places p ON p.thread_id=m.thread_id AND p.thread_id=json_extract(o.result,'$.thread')
      WHERE o.kind='create-session' AND p.why='new' AND p.from_thread IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM thread_splits WHERE thread_id=p.thread_id)
        AND NOT EXISTS (SELECT 1 FROM moves WHERE thread_id IN (p.thread_id,p.from_thread))
      GROUP BY m.session_id HAVING count(*)=1`).all()
    return new Map(rows.map(row => [String(row.session_id), row]))
  }

  /** A finished shell discovery can be independent of its parent. Require the local
   * catalog identity AgentRuns adopted and no journal, delegation or owner of its own. */
  private separateDiscoveries(edges: ThreadEdges) {
    const separate = new Set<string>()
    if (this.self.kind !== "device" || !edges.all.some(edge => edge.origin === "discovered")) return separate
    // Each discovery already needs exactly one locator and source of its own. A second
    // occurrence anywhere is a conflict. Build those keys once, including other devices.
    const rows = this.sql(`SELECT p.child_thread, p.op, p.created_at, p.closed_at, p.run_harness, p.run_native_id FROM thread_parents p
      CROSS JOIN threads t ON t.id=p.child_thread
      CROSS JOIN memberships m ON m.thread_id=t.id AND m.position=0 CROSS JOIN sessions s ON s.id=m.session_id
      CROSS JOIN executions e ON e.session_id=s.id
      CROSS JOIN locators l INDEXED BY locators_session ON l.session_id=s.id AND l.harness=p.run_harness AND l.native_id=p.run_native_id
      CROSS JOIN sources src ON src.session_id=s.id AND src.device_id=l.device_id AND src.harness=l.harness AND src.key=l.native_id
      LEFT JOIN (
        SELECT harness,native_id FROM native_claims
        UNION SELECT harness,native FROM journal_natives
        UNION SELECT harness,native_id FROM locators WHERE native_id IS NOT NULL GROUP BY harness,native_id HAVING count(*)>1
        UNION SELECT harness,key FROM sources GROUP BY harness,key HAVING count(*)>1
      ) conflict ON conflict.harness=l.harness AND conflict.native_id=l.native_id
      WHERE p.run_native_id IS NOT NULL AND p.closed_at IS NOT NULL AND conflict.native_id IS NULL
        AND t.owner_id=? AND t.merged_into IS NULL AND s.origin='imported' AND s.merged_into IS NULL AND s.parent_session IS NULL
        AND l.origin='catalog' AND l.device_id=? AND e.owner_kind='device' AND e.owner_id=? AND e.generation=1 AND e.move_id IS NULL
        AND (SELECT count(*) FROM memberships WHERE thread_id=t.id)=1
        AND (SELECT count(*) FROM locators WHERE session_id=s.id)=1
        AND (SELECT count(*) FROM sources WHERE session_id=s.id)=1
        AND s.id NOT IN (SELECT session_id FROM native_claims)
        AND NOT EXISTS (SELECT 1 FROM journals WHERE session_id=s.id)
        AND t.id NOT IN (SELECT thread FROM journal_accounts) AND s.id NOT IN (SELECT session FROM journal_accounts)
        AND t.id NOT IN (SELECT thread FROM session_reservations) AND s.id NOT IN (SELECT session FROM session_reservations)
        AND NOT EXISTS (SELECT 1 FROM moves WHERE thread_id=t.id)
        AND NOT EXISTS (SELECT 1 FROM thread_parents WHERE parent_thread=t.id)
        AND s.id NOT IN (SELECT merged_into FROM sessions WHERE merged_into IS NOT NULL)
        AND s.id NOT IN (SELECT parent_session FROM sessions WHERE parent_session IS NOT NULL)
        AND t.id NOT IN (SELECT merged_into FROM threads WHERE merged_into IS NOT NULL)`)
      .all(this.localPrincipal, this.deviceId, this.self.device)
    for (const row of rows) {
      const edge = edges.of(String(row.child_thread))
      const run = edge?.run
      if (edge?.origin !== "discovered" || edge.remote || edge.placed || edge.closedAt !== row.closed_at ||
        edge.createdAt !== row.created_at || !run?.nativeId || !run.ended || run.ended.kind === "unknown" ||
        run.stopping || run.device !== this.deviceId || run.harness !== row.run_harness || run.nativeId !== row.run_native_id ||
        edge.startedBy.kind !== "agent" || edge.startedBy.session !== edge.parentSession ||
        edge.op !== row.op || edge.op !== `discovered:${run.harness}:${run.nativeId}`) continue
      separate.add(edge.child)
    }
    return separate
  }

  // The store retains earlier paths when a record moves. Keep both names in the
  // choice. Only the reader can prove that the second still means the same file.
  private reviewRecords(entries: Record<string, SQLOutputValue>[], paired: boolean) {
    const first = entries[0]!
    if (entries.length !== first.locatorCount) return
    const records: ReviewCandidate["records"] = []
    for (const entry of entries) {
      const record = ReviewRecordSchema.parse(entry)
      const previous = records.at(-1)
      if (previous && previous.harness === record.harness && previous.native === record.native) {
        if (first.origin !== "started" || paired || this.self.kind !== "device" || previous.alternate) return
        previous.alternate = { path: record.path, origin: record.located }
      } else {
        // Journal locators sort first. A catalog alone cannot prove a launch.
        if (first.origin === "started" && record.located !== "journal") return
        records.push(record)
      }
    }
    return records.length === first.identities ? records : undefined
  }

  /** On request only. Review one local launch at a time, even when it started Fins. */
  reviewCandidates(owner: string): ReviewCandidate[] {
    if (!this.writable || !owner) return []
    const pairs = this.self.kind === "device" ? reviewForks(this.prepared, this.person(), owner) : []
    const originals = JSON.stringify(pairs.map(pair => pair.original))
    // Start with a binding and seek its locator by Session. A device-first plan
    // compared each locator against every undisputed identity in the catalog.
    const rows = this.sql(`SELECT j.conversation_id AS conversation, s.id AS session, t.id AS thread, s.origin, t.revision, t.title,
        n.harness, n.native, l.path, l.origin AS located, b.identities, x.thread_id AS split,
        (SELECT count(*) FROM locators WHERE session_id=s.id) AS locatorCount
      FROM journals j JOIN sessions s ON j.session_id=s.id JOIN memberships m ON m.session_id=s.id
      JOIN threads t ON t.id=m.thread_id JOIN journal_natives n ON n.conversation=j.conversation_id
      JOIN (
        SELECT *, count(*) OVER (PARTITION BY session_id) AS identities,
          count(*) OVER (PARTITION BY harness, native_id) AS claims FROM (
            SELECT session_id, harness, native_id FROM locators
            UNION SELECT session_id, harness, native_id FROM native_claims
            UNION SELECT session_id, harness, key FROM sources
          )
      ) b ON b.session_id=s.id AND b.harness=n.harness AND b.native_id=n.native
      CROSS JOIN locators l INDEXED BY locators_session ON l.session_id=b.session_id AND l.harness=b.harness AND l.native_id=b.native_id
      LEFT JOIN thread_splits x ON x.thread_id=t.id
      WHERE b.claims=1 AND (s.parent_session IS NULL OR s.id IN (SELECT value FROM json_each(?))) AND l.device_id=?
        AND ((x.thread_id IS NULL AND b.identities=1 AND s.origin='new'
            AND t.id IN (SELECT thread_id FROM thread_places WHERE why='new'))
          OR (((x.thread_id IS NULL AND s.origin='started') OR (x.session_id=s.id AND s.origin IN ('new','fork') AND l.origin='journal'))
            AND EXISTS (SELECT 1 FROM sources WHERE session_id=s.id AND device_id=l.device_id AND harness=n.harness AND key=n.native)
            AND NOT EXISTS (SELECT 1 FROM sources WHERE session_id=s.id AND device_id<>l.device_id)
            AND NOT EXISTS (SELECT 1 FROM native_claims WHERE session_id=s.id AND device_id<>l.device_id)))
        AND NOT EXISTS (SELECT 1 FROM moves WHERE thread_id=t.id)
        AND s.merged_into IS NULL AND t.merged_into IS NULL AND t.owner_id=?
        AND s.id NOT IN (SELECT merged_into FROM sessions WHERE merged_into IS NOT NULL)
        AND (s.id NOT IN (SELECT parent_session FROM sessions WHERE parent_session IS NOT NULL) OR s.id IN (SELECT value FROM json_each(?)))
        AND t.id NOT IN (SELECT merged_into FROM threads WHERE merged_into IS NOT NULL)
        AND s.id NOT IN (SELECT session FROM session_reservations)
        AND t.id NOT IN (SELECT thread_id FROM memberships GROUP BY thread_id HAVING count(*)>1)
        AND s.id NOT IN (SELECT session_id FROM journals GROUP BY session_id HAVING count(*)>1)
        AND (SELECT count(*) FROM journal_natives WHERE conversation=j.conversation_id)=b.identities
        AND (n.harness,n.native) NOT IN (SELECT harness,native FROM journal_natives GROUP BY harness,native HAVING count(*)>1)
        AND (s.id IN (SELECT value FROM json_each(?)) OR (n.conversation NOT IN (SELECT conversation FROM journal_accounts)
          AND s.id NOT IN (SELECT session FROM journal_accounts) AND t.id NOT IN (SELECT thread FROM journal_accounts)))
      ORDER BY s.id,n.harness,n.native,l.origin DESC,l.path`).all(JSON.stringify(pairs.map(pair => pair.session)), this.deviceId, this.localPrincipal, originals, originals)
    if (!rows.length) return []
    const grouped = new Map<SessionId, typeof rows>()
    for (const row of rows) {
      const key = SessionIdSchema.parse(row.session)
      const group = grouped.get(key)
      if (group) group.push(row)
      else grouped.set(key, [row])
    }
    // An edge is never consent. Only a local start can be reviewed, after the exact parent belongs to this account.
    const edges = this.edges()
    const allowed = this.publication(owner)
    const blocked = new Set(this.sql(`SELECT a.thread FROM journal_accounts a
      LEFT JOIN fin_launches f ON a.owner=? AND f.conversation=a.conversation AND f.session=a.session AND f.thread=a.thread
      WHERE coalesce(f.owner,a.owner)<>? UNION SELECT thread FROM session_reservations WHERE owner<>?`)
      .all(PENDING_FIN, owner, owner).map(row => String(row.thread)))
    const relations = new Map<string, string[]>()
    // A differently owned descendant remains a conflict. A descendant's unrelated history
    // (a linked grandchild, for example) cannot vouch for or disqualify an independent split launch.
    for (const thread of blocked) {
      const edge = edges.of(thread)
      if (edge) blocked.add(edge.parent)
    }
    const splitBlocked = new Set(blocked)
    const discoveries = this.separateDiscoveries(edges)
    const shadows = new Set(this.sql(`SELECT child_thread FROM thread_parents p
      WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE thread_id=p.child_thread)
        AND p.child_thread NOT IN (SELECT thread FROM journal_accounts)
        AND p.child_thread NOT IN (SELECT thread FROM session_reservations)`).all().map(row => String(row.child_thread)))
    for (const row of this.sql(`SELECT child_thread, parent_thread, p.run_harness, p.run_native_id, x.session_id AS splitSession,
        (SELECT session_id FROM memberships WHERE thread_id=p.parent_thread AND position=0) AS originalSession
      FROM thread_parents p LEFT JOIN thread_splits x ON x.thread_id=p.parent_thread ORDER BY child_thread`).all()) {
      const child = String(row.child_thread)
      const parent = String(row.parent_thread)
      const edge = edges.of(child)
      const discovery = edge && !row.splitSession && edge.parentSession === row.originalSession && discoveries.has(child)
      const start = edge?.origin === "started" && !edge.remote && !edge.run && row.run_harness === null && row.run_native_id === null
      if (!edge || edge.parent !== parent || (!discovery && !start) ||
        (row.splitSession && edge.parentSession !== row.splitSession) || (edge.placed && !shadows.has(child))) {
        blocked.add(child)
        blocked.add(parent)
        splitBlocked.add(child)
        // An attachment to the original Session stays with that Session. It cannot
        // affect a separate tab's review. Keep all account conflicts collected above.
        const siblingAttachment = !row.splitSession && edge?.origin === "attached" && edge.parent === parent &&
          edge.parentSession === row.originalSession && !edge.remote && !edge.run && !edge.placed
        if (!siblingAttachment) splitBlocked.add(parent)
        continue
      }
      // A placed child has no Session here. Its edge and questions are not part of a split parent's claim.
      if (edge.placed) {
        blocked.add(child)
        blocked.add(parent)
      }
      for (const thread of [child, parent]) {
        const keys = relations.get(thread) ?? []
        keys.push(JSON.stringify([edge.child, edge.parent, edge.parentSession, edge.op, edge.placed?.target,
          discovery && [edge.createdAt, edge.closedAt, edge.run?.ended?.at, edge.run?.ended?.kind]]))
        relations.set(thread, keys)
      }
    }
    // A conflicting descendant also disqualifies its unowned ancestors.
    for (const thread of blocked) {
      const edge = edges.of(thread)
      if (edge) blocked.add(edge.parent)
    }
    const splits = rows.some(row => row.split) ? this.reviewSplits(owner) : undefined
    const tabs = rows.some(row => !row.split && row.origin === "new") ? this.reviewTabs() : undefined
    // Only an exact, independently published parent can qualify a Fin. Rebuild this
    // evidence inside confirmSessions, where executionsOf also bypasses its cache.
    const parents = new Set(edges.all.map(edge => edge.parentSession).filter(session => allowed.sessions.has(session)))
    const ownedParents = new Map(this.sql(`SELECT m.session_id, m.thread_id FROM memberships m JOIN sessions s ON s.id=m.session_id
      WHERE s.merged_into IS NULL AND m.session_id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...parents])).map(row => [String(row.session_id), row.thread_id]))
    const needed = new Set(grouped.keys())
    for (const parent of parents) needed.add(parent)
    if (splits) for (const split of splits.values()) needed.add(split.sibling)
    const executions = this.executionsOf(needed)
    const paired = new Set<string>(pairs.flatMap(pair => [pair.original, pair.session]))
    const launches = new Map<string, ReviewCandidate>()
    const candidates: ReviewCandidate[] = []
    for (const entries of grouped.values()) {
      const first = entries[0]!
      const row = ReviewCandidateSchema.parse(first)
      if ((first.split ? splitBlocked : blocked).has(row.thread)) continue
      const records = this.reviewRecords(entries, paired.has(row.session))
      if (!records) continue
      const execution = executions.get(row.session)
      if (execution?.state !== "here" || execution.generation !== 1) continue
      const edge = edges.of(row.thread)
      if (edge && (ownedParents.get(edge.parentSession) !== edge.parent || executions.get(edge.parentSession)?.state !== "here")) continue
      if (paired.has(row.session)) {
        if (!edge && !blocked.has(row.thread))
          launches.set(row.session, { ...row, records, relations: relations.get(row.thread) ?? [] })
        continue
      }
      if (row.origin === "fork") continue
      let source: ThreadId | undefined
      const split = first.split ? splits?.get(row.session) : undefined
      if (first.split) {
        if (!split || edge || splitBlocked.has(split.source)) continue
        const sibling = executions.get(split.sibling)
        if (sibling?.state !== "here" || sibling.generation !== 1) continue
        source = split.source
      } else if (row.origin === "new") {
        const place = tabs?.get(row.session)
        if (!place) continue
        source = ThreadIdSchema.parse(place.from_thread)
        if (!allowed.threads.has(source) || blocked.has(source) ||
          place.digest !== operationDigest("create-session", { thread: source }, this.person())) continue
      }
      candidates.push({ ...row, records, source, split, relations: relations.get(row.thread) ?? [],
        ...edge && { parent: { thread: edge.parent, session: edge.parentSession } } })
    }
    for (const pairing of pairs) {
      const original = launches.get(pairing.original)
      const fork = launches.get(pairing.session)
      if (!original || !fork || original.conversation !== pairing.sourceJournal || fork.conversation !== pairing.conversation) continue
      if (!pairing.owned) candidates.push({ ...original, pairing })
      else if (allowed.conversations.has(original.conversation) && allowed.sessions.has(original.session))
        candidates.push({ ...fork, pairing, source: pairing.source, forkSource: { ...original, pairing } })
    }
    return candidates
  }

  /** Recheck under the write lock. A stale choice invalidates the entire selection. */
  confirmSessions(owner: string, choices: string[], choiceOf: (candidate: ReviewCandidate) => string | undefined): boolean {
    const selected = new Set(choices)
    if (!selected.size || selected.size !== choices.length || !owner || !this.writable) return false
    return this.write(() => {
      const rows = this.reviewCandidates(owner).filter(row => {
        const choice = choiceOf(row)
        return choice && selected.delete(choice)
      })
      if (selected.size) return false
      for (const row of rows)
        this.sql("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(row.conversation, row.session, row.thread, owner)
      return true
    })
  }

  /**
   * Record the current account as the owner of each journal it can be proven to have started before launches recorded
   * their owner (`planOwners`): once per proof version, owner and enrollment, and never one another account could claim.
   * Undefined when this store was already looked at for them. `again` looks again (the person confirmed a Session, so
   * its Fins and forks may now be proven); `dryRun` works it out without writing or remembering.
   */
  ownLaunches(proof: OwnerProof, options: { dryRun?: boolean; again?: boolean } = {}): OwnersPlan | undefined {
    const done = JSON.stringify([JOURNAL_OWNERS_VERSION, proof.owner, proof.enrolledAt])
    const plan = () => {
      const edges = this.edges()
      return planOwners(this.prepared, proof, {
        device: this.deviceId, executionOwner: ownerColumns(this.self)[1], principal: this.localPrincipal,
        edgeOf: thread => edges.of(thread), localLaunch: localFinLaunch,
      })
    }
    if (options.dryRun) return plan()
    const looked = () => !options.again && this.meta(JOURNAL_OWNERS_KEY) === done
    if (!this.writable || this.self.kind !== "device" || !proof.owner || looked()) return
    return this.write(() => {
      if (looked()) return
      const found = plan()
      for (const { conversation, session, thread } of found.owned)
        this.sql("INSERT OR IGNORE INTO journal_accounts VALUES (?, ?, ?, ?)").run(conversation, session, thread, proof.owner)
      this.sql("INSERT OR REPLACE INTO store_meta (key, value) VALUES (?, ?)").run(JOURNAL_OWNERS_KEY, done)
      return found
    })
  }

  /** Only the original singleton launch on this device can follow its exact local parent. */
  private pendingFins(owner: string) {
    const pending = new Map<string, { thread: string; session: string; parentSession: string; keys: string[] }>()
    if (this.self.kind !== "device") return pending
    for (const row of this.sql(`SELECT f.*, p.record FROM fin_launches f
      JOIN journal_accounts a ON a.conversation=f.conversation AND a.session=f.session AND a.thread=f.thread
      JOIN journals j ON j.conversation_id=f.conversation AND j.session_id=f.session AND j.created_at=f.started_at
      JOIN memberships m ON m.session_id=f.session AND m.thread_id=f.thread
      JOIN memberships parent ON parent.session_id=f.parent_session AND parent.thread_id=f.parent
      JOIN thread_parents p ON p.child_thread=f.thread AND p.parent_thread=f.parent AND p.op=f.op AND p.created_at=f.edge_at
      JOIN sessions s ON s.id=f.session JOIN threads t ON t.id=f.thread
      JOIN executions child ON child.session_id=f.session JOIN executions lead ON lead.session_id=f.parent_session
      WHERE a.owner=? AND f.owner=? AND f.device=? AND t.owner_id=? AND t.merged_into IS NULL
        AND child.owner_kind='device' AND child.owner_id=? AND child.generation=1 AND child.move_id IS NULL
        AND lead.owner_kind='device' AND lead.owner_id=child.owner_id AND lead.generation=1 AND lead.move_id IS NULL
        AND s.origin='started' AND s.parent_session IS NULL AND s.merged_into IS NULL
        AND f.session NOT IN (SELECT merged_into FROM sessions WHERE merged_into IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM memberships WHERE thread_id=f.thread AND session_id<>f.session)
        AND NOT EXISTS (SELECT 1 FROM journals WHERE session_id=f.session AND conversation_id<>f.conversation)`)
      .all(PENDING_FIN, owner, this.deviceId, this.localPrincipal, this.self.device)) {
      const edge = ThreadParentSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record)).data
      if (!edge || edge.child !== row.thread || edge.parent !== row.parent || edge.parentSession !== row.parent_session ||
        edge.op !== row.op || edge.createdAt !== row.edge_at || !localFinLaunch(edge)) continue
      pending.set(String(row.conversation), { thread: edge.child, session: String(row.session), parentSession: edge.parentSession, keys: [] })
    }
    return pending
  }

  /** Every journal in a Session must agree. Neither a merged Session nor a reused native ID carries ownership across. */
  publication(owner: string): SessionPublication {
    this.syncVersion()
    if (this.published?.owner === owner) return this.published.value
    const conversations = new Set<string>()
    const sessions = new Set<string>()
    const threads = new Set<string>()
    const natives = new Map<string, string>()
    const placed = new Set<string>()
    let review = !this.writable
    let unvouched: Set<string> | undefined
    if (this.writable) {
      const pending = this.pendingFins(owner)
      const withheld = new Set<string>()
      const rows = this.sql(`SELECT m.thread_id AS thread, m.session_id AS session, j.conversation_id AS conversation, a.owner
        FROM memberships m LEFT JOIN journals j ON j.session_id=m.session_id
        LEFT JOIN journal_accounts a ON a.conversation=j.conversation_id AND a.session=m.session_id AND a.thread=m.thread_id
        WHERE m.session_id NOT IN (${EMPTY_RESERVATIONS})`).all(owner, ...ownerColumns(this.self))
      for (const row of rows) {
        if (!row.owner || (row.owner === PENDING_FIN && !pending.has(String(row.conversation)))) review = true
        if (row.owner === PENDING_FIN || row.owner !== owner) withheld.add(String(row.thread))
      }
      for (const row of rows) {
        if (withheld.has(String(row.thread))) {
          if (row.owner === owner) review = true
          continue
        }
        threads.add(String(row.thread))
        sessions.add(String(row.session))
        conversations.add(String(row.conversation))
      }
      const disputed = new Set<string>()
      for (const row of this.sql(`SELECT n.harness, n.native, n.conversation, a.session
        FROM journal_natives n LEFT JOIN journal_accounts a ON n.conversation=a.conversation`).all()) {
        const key = `${row.harness}\n${row.native}`
        const fin = pending.get(String(row.conversation))
        fin?.keys.push(key)
        if ((!fin && !conversations.has(String(row.conversation))) || (natives.has(key) && natives.get(key) !== row.session)) disputed.add(key)
        else natives.set(key, String(row.session))
      }
      for (const key of disputed) if (natives.delete(key)) review = true
      for (const row of this.sql(`SELECT harness, native_id, session_id FROM locators WHERE native_id IS NOT NULL
        UNION ALL SELECT harness, native_id, session_id FROM native_claims
        UNION ALL SELECT harness, key AS native_id, session_id FROM sources`).all()) {
        const key = `${row.harness}\n${row.native_id}`
        if (natives.get(key) !== row.session_id && natives.delete(key)) review = true
      }
      // Walk outwards from independently owned Sessions. A missing link or a cycle grants nothing.
      const children = new Map<string, string[]>()
      for (const [conversation, fin] of pending) {
        const group = children.get(fin.parentSession) ?? []
        group.push(conversation)
        children.set(fin.parentSession, group)
      }
      for (const parent of sessions) {
        for (const conversation of children.get(parent) ?? []) {
          const fin = pending.get(conversation)!
          if (fin.keys.some(key => natives.get(key) !== fin.session)) continue
          conversations.add(conversation)
          sessions.add(fin.session)
          threads.add(fin.thread)
        }
      }
      for (const [conversation, fin] of pending) {
        if (conversations.has(conversation)) continue
        review = true
        for (const key of fin.keys) natives.delete(key)
      }
      unvouched = new Set<string>()
      for (const row of rows) if (!sessions.has(String(row.session))) unvouched.add(String(row.session))
      // Placed for this account, as its record says (`Placed.owner`), by an Apex this account still owns: a Session the
      // person assigns to an account later brings none of the Fins it placed before, and one placed by an older build,
      // which says no account, is named for none.
      for (const edge of this.edges().all) if (edge.placed?.owner === owner && sessions.has(edge.parentSession)) placed.add(edge.child)
    }
    const value = { conversations, sessions, threads, natives, placed, review, ...unvouched && { unvouched } }
    this.published = { owner, value }
    return value
  }

  /** Match account rows against this store's journals in one read, including closed journals. */
  journalPlacements(ids: Iterable<string>): Map<string, ThreadPlacement> {
    this.syncVersion()
    const found = new Map<string, ThreadPlacement>()
    const keys = [...ids]
    if (!keys.length) return found
    const rows = this.sql(`SELECT j.conversation_id, j.session_id, m.thread_id, s.merged_into
      FROM journals j JOIN sessions s ON s.id=j.session_id LEFT JOIN memberships m ON m.session_id=j.session_id
      WHERE j.conversation_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(keys))
    for (const row of rows) {
      const session = SessionIdSchema.parse(row.session_id)
      found.set(String(row.conversation_id), row.merged_into ? this.placeSession(session) : { session, thread: ThreadIdSchema.parse(row.thread_id) })
    }
    return found
  }

  /** Where a journal's Session is, answered from memory until any commit moves a Session. */
  journalPlacement(conversationId: string): ThreadPlacement | undefined {
    this.syncVersion()
    const key = journalPlacementKey(conversationId)
    const cached = this.placements.get(key)
    if (cached) return cached
    const row = this.sql("SELECT session_id FROM journals WHERE conversation_id = ?").get(conversationId)
    if (!row) return undefined
    const placed = this.placeSession(SessionRowSchema.parse(row).session_id)
    this.remember(key, placed)
    return placed
  }

  /**
   * Every Thread with more than one Session, each with its Sessions in tab order: read in one query, then answered from
   * memory until any commit (`revision`). A Thread merged into another reads as that one, as `group` says it.
   */
  groups(): ThreadGroup[] {
    this.syncVersion()
    const held = this.groupsSeen
    if (held && held.revision === this.revision && this.depth === 0) return held.groups
    // Grouped by the index alone; the order (each Thread's first Session added, then its ID) is worked out here, which
    // spares reading every membership's row.
    const rows = this.sql(`WITH grouped AS (SELECT thread_id FROM memberships GROUP BY thread_id HAVING count(*) > 1)
      SELECT g.thread_id, t.merged_into, m.session_id, m.added_at, s.origin, s.parent_session,
        EXISTS (SELECT 1 FROM journals WHERE session_id = m.session_id) OR EXISTS (SELECT 1 FROM sources WHERE session_id = m.session_id) AS started
      FROM grouped g JOIN threads t ON t.id = g.thread_id JOIN memberships m ON m.thread_id = g.thread_id JOIN sessions s ON s.id = m.session_id
      ORDER BY g.thread_id, m.position, m.session_id`).all().map((row) => GroupMemberRowSchema.parse(row))
    const found: { first: number; id: string; group: ThreadGroup }[] = []
    for (let start = 0; start < rows.length;) {
      const head = rows[start]!
      let end = start
      while (end < rows.length && rows[end]!.thread_id === head.thread_id) end += 1
      const members = rows.slice(start, end)
      start = end
      const group = head.merged_into
        ? this.group(ThreadIdSchema.parse(head.thread_id))
        : ThreadGroupSchema.parse({
          id: head.thread_id,
          sessions: members.map((member) => groupMember(member.session_id, member.origin, member.started !== 0, member.parent_session)),
          // An Apex's newest conversation leads it; the others are history (`liveSession`).
          ...(this.oneConversation && isApex(this.prepared, head.thread_id) && { live: liveSession(this.prepared, head.thread_id) }),
        })
      if (group) found.push({ first: Math.min(...members.map((member) => member.added_at)), id: head.thread_id, group })
    }
    const groups = found.sort((left, right) => left.first - right.first || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)).map(({ group }) => group)
    if (this.depth === 0) this.groupsSeen = { revision: this.revision, groups }
    return groups
  }

  /** Of native sessions claimed or found since the child Sessions were read, those of a child Thread's, by `runKey`. */
  private childNativesOf(added: readonly { harness: string; nativeId: string; session: string }[]): string[] {
    if (!added.length) return []
    const child = this.sql("SELECT 1 AS found FROM memberships WHERE session_id = ? AND thread_id IN (SELECT child_thread FROM thread_parents)")
    return added.flatMap(({ harness, nativeId, session }) => child.get(session) ? [runKey(harness, nativeId)] : [])
  }

  /** The harness Sessions of every child Thread's, by `runKey`, as this device claimed or found them. */
  private childNatives(any: boolean): Set<string> {
    const nativeRows = any ? this.sql(`SELECT c.harness, c.native_id FROM native_claims c JOIN memberships m ON m.session_id = c.session_id
        WHERE c.device_id = ? AND m.thread_id IN (SELECT child_thread FROM thread_parents)
        UNION SELECT s.harness, s.key AS native_id FROM sources s JOIN memberships m ON m.session_id = s.session_id
        WHERE s.device_id = ? AND m.thread_id IN (SELECT child_thread FROM thread_parents)`).all(this.deviceId, this.deviceId).map((row) => NativeRowSchema.parse(row)) : []
    return new Set(nativeRows.map((found) => runKey(found.harness, found.native_id)))
  }

  /**
   * Every parent edge this store knows (`contracts/agents.ts`): read in one query, then answered from memory until any
   * commit (`revision`), so the catalog asks it of every row it serves. A commit that changed no edge (a title, a
   * report, another Mako's write to any table) answers the same object it did, read again but not parsed again, so
   * what's built on it (`FinIndex.sync`) is kept: rebuilt on every commit, every Fin's roster entry was, all day.
   */
  edges(): ThreadEdges {
    this.syncVersion()
    const held = this.edgesSeen
    if (held && held.epoch === this.edgesEpoch && this.depth === 0) return held.edges
    const epoch = this.edgesEpoch
    const records = this.sql("SELECT record FROM thread_parents ORDER BY created_at, child_thread").all().map((row) => RecordRowSchema.parse(row).record)
    const kept = this.nativeKept
    let native: Set<string>
    if (kept && kept.epoch === this.nativeEpoch && this.depth === 0) {
      const added = this.childNativesOf(this.nativeAdded)
      native = added.length ? new Set([...kept.native, ...added]) : kept.native
    } else native = this.childNatives(records.length > 0)
    if (this.depth === 0) {
      this.nativeKept = { epoch: this.nativeEpoch, native }
      this.nativeAdded = []
    }
    const same = this.edgesKept && this.edgesKept.records.length === records.length && this.edgesKept.records.every((record, index) => record === records[index]) &&
      this.edgesKept.native.size === native.size && [...native].every((key) => this.edgesKept!.native.has(key))
    if (same) {
      if (this.depth === 0) this.edgesSeen = { epoch, edges: this.edgesKept!.edges }
      return this.edgesKept!.edges
    }
    const all: ThreadParent[] = []
    const internalRuns: ThreadParent[] = []
    const byChild = new Map<string, ThreadParent>()
    const byParent = new Map<string, ThreadParent[]>()
    const byOp = new Map<string, ThreadParent>()
    const byRun = new Map<string, ThreadParent>()
    const read = new Map<string, ThreadParent | undefined>()
    for (const record of records) {
      const edge = this.edgeOfRecord.has(record) ? this.edgeOfRecord.get(record) : ThreadParentSchema.safeParse(JSON.parse(record)).data
      read.set(record, edge)
      if (!edge) continue
      // Keep the original edge and reports as history. A confirmed internal native reviewer was never delegated work.
      if (internalDiscoveredRun(edge)) { internalRuns.push(edge); continue }
      all.push(edge)
      byChild.set(edge.child, edge)
      byOp.set(edge.op, edge)
      const siblings = byParent.get(edge.parent)
      if (siblings) siblings.push(edge)
      else byParent.set(edge.parent, [edge])
      if (edge.run?.nativeId) byRun.set(runKey(edge.run.harness, edge.run.nativeId), edge)
    }
    const edges: ThreadEdges = {
      all,
      internalRuns,
      of: (child) => byChild.get(child),
      children: (parent) => byParent.get(parent) ?? [],
      byOp: (op) => byOp.get(op),
      byRun: (harness, nativeId) => byRun.get(runKey(harness, nativeId)),
      childNative: (harness, nativeId) => native.has(runKey(harness, nativeId)) || byRun.has(runKey(harness, nativeId)),
    }
    if (this.depth === 0) {
      this.edgesSeen = { epoch, edges }
      this.edgesKept = { records, native, edges }
    }
    // Only the rows there now: an edge rewritten leaves its old text behind.
    this.edgeOfRecord = read
    return edges
  }

  /**
   * Keeps a child's edge, or what may change of one already kept: its followed run (its Session once known, its
   * process, its end) and when the delegation closed. A child has one parent: an edge for a Thread that already has
   * one keeps the first, and a spawn's operation names one edge. An end, and a close, are said once.
   */
  keepEdge(input: ThreadParent): ThreadParent {
    const edge = ThreadParentSchema.parse(input)
    return this.write(() => {
      const byOp = this.sql("SELECT record FROM thread_parents WHERE op = ?").get(edge.op)
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(edge.child)
      const previous = kept ? ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record)) : undefined
      if (byOp && !previous) return ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(byOp).record))
      if (previous && (previous.parent !== edge.parent || previous.op !== edge.op)) return previous
      // Reclassified discoveries are immutable history. Stale catalog/adoption or run callbacks cannot make them workers again.
      if (previous && internalDiscoveredRun(previous)) return this.closedInternalRun(previous)
      // The end of an edge that lives on another device has a row here only so the edge and its reports can name it:
      // a Thread with no Session, which nothing lists.
      if (edge.remote) this.keepAwayThread(edge.parent, edge.startedBy)
      if (edge.placed) this.keepAwayThread(edge.child, edge.startedBy)
      if (!this.sql("SELECT id FROM threads WHERE id = ?").get(edge.parent) || !this.sql("SELECT id FROM threads WHERE id = ?").get(edge.child))
        throw new Error("A parent edge names a Thread that isn't in the Thread store")
      const run: FollowedRun | undefined = edge.run && previous?.run?.ended ? { ...edge.run, ended: previous.run.ended } : edge.run
      const closedAt = previous?.closedAt ?? edge.closedAt
      const closedReason = previous?.closedAt !== undefined ? previous.closedReason : edge.closedReason
      const written: ThreadParent = previous
        ? { ...previous, ...(run && { run }), ...(closedAt !== undefined && { closedAt, ...(closedReason && { closedReason }) }) }
        : { ...edge, ...(run && { run }) }
      // Known now for its harness's own reviewer run: it closes in the write that says so, and is no open delegation after.
      const next: ThreadParent = internalDiscoveredRun(written) && written.closedAt === undefined ? { ...written, closedAt: this.now(), closedReason: INTERNAL_RUN_CLOSE } : written
      this.sql(`INSERT INTO thread_parents (child_thread, parent_thread, name, op, run_harness, run_native_id, record, created_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (child_thread) DO UPDATE SET run_harness = excluded.run_harness, run_native_id = excluded.run_native_id,
          record = excluded.record, closed_at = excluded.closed_at`)
        .run(next.child, next.parent, next.name, next.op, next.run?.harness ?? null, next.run?.nativeId ?? null, JSON.stringify(next), next.createdAt, next.closedAt ?? null)
      if (!previous) this.edgesMoved = true
      return next
    })
  }

  /** An internal reviewer run's edge, closed if a build from before that rule left it open; inside a write. */
  private closedInternalRun(edge: ThreadParent): ThreadParent {
    if (edge.closedAt !== undefined) return edge
    const closed: ThreadParent = { ...edge, closedAt: this.now(), closedReason: INTERNAL_RUN_CLOSE }
    this.sql("UPDATE thread_parents SET record = ?, closed_at = ? WHERE child_thread = ?").run(JSON.stringify(closed), closed.closedAt ?? null, closed.child)
    return closed
  }

  /** Replace a followed run only while its persisted generation and delegation still match the caller's snapshot. */
  keepRun(expected: ThreadParent, run: FollowedRun): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(expected.child)
      const current = kept ? ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record)) : undefined
      if (!current?.run || internalDiscoveredRun(current) || current.op !== expected.op || current.parent !== expected.parent || current.parentSession !== expected.parentSession || current.closedAt !== expected.closedAt || JSON.stringify(current.run) !== JSON.stringify(expected.run)) return undefined
      return this.keepEdge({ ...current, run })
    })
  }

  /** A row for a Thread another device owns (an edge's other end), made once; one this device has is left as it is. */
  private keepAwayThread(thread: string, actor: Actor): void {
    this.sql("INSERT OR IGNORE INTO threads (id, owner_id, created_at, created_by) VALUES (?, ?, ?, ?)").run(thread, this.localPrincipal, this.now(), JSON.stringify(actor))
  }

  /** A Fin's logical turn as its fallback left it (`FinTurn`); undefined between turns, or for one this build can't read. */
  finTurn(child: string): FinTurn | undefined {
    const kept = this.sql("SELECT record FROM fin_moves WHERE child_thread = ?").get(child)
    if (!kept) return undefined
    const parsed = FinTurnSchema.safeParse(JSON.parse(RecordRowSchema.parse(kept).record))
    return parsed.success ? parsed.data : undefined
  }

  /** The notice of a limit a tree waits on the person's seeing: the newest not seen. */
  limitNotice(root: string): LimitNotice | undefined {
    this.syncVersion()
    const known = this.depth === 0 ? this.limitNoticesSeen.get(root) : undefined
    if (known !== undefined) return known ?? undefined
    const notice = this.limitNoticesOf(root).filter((notice) => !notice.seen && !notice.gathering).sort((a, b) => b.at - a.at)[0]
    if (this.depth === 0) this.limitNoticesSeen.set(root, notice ?? null)
    return notice
  }

  /** Tree `root`'s notices, said or gathering. */
  limitNoticesOf(root: string): LimitNotice[] {
    return this.sql("SELECT record FROM limit_notices WHERE root_thread = ?").all(root).flatMap((row) => {
      const parsed = LimitNoticeSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      return parsed.success ? [parsed.data] : []
    })
  }

  /** Every tree's notices, said or gathering: what a host picks up from the last. */
  limitNotices(): { root: string; notice: LimitNotice }[] {
    return this.sql("SELECT root_thread, record FROM limit_notices").all().flatMap((row) => {
      const { root_thread: root, record } = LimitNoticeRowSchema.parse(row)
      const parsed = LimitNoticeSchema.safeParse(JSON.parse(record))
      return parsed.success ? [{ root, notice: parsed.data }] : []
    })
  }

  private keptLimitNotice(root: string, id: string): LimitNotice | undefined {
    const kept = this.sql("SELECT record FROM limit_notices WHERE root_thread = ? AND id = ?").get(root, id)
    return kept ? LimitNoticeSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record)) : undefined
  }

  /**
   * A limit touched a Fin of tree `root`, gone on to `to` or nowhere, or with `apex` the Apex itself, which stays where
   * it is without one: kept now, gathering what else it touches until `sayLimitNotice`. False when this episode was said
   * already, seen or not.
   */
  gatherLimitNotice(root: string, first: LimitNotice & { gathering: NonNullable<LimitNotice["gathering"]> }, to?: string, apex = false, held = false): boolean {
    return this.write(() => {
      const kept = this.keptLimitNotice(root, first.id)
      if (kept && !kept.gathering) return false
      const notice = kept ?? first
      const { moved, stopped, window: named, ...others } = notice.gathering!
      // The window the first reading that named one gave: a Fin read before the account's reading knew it names none.
      const window = named ?? first.gathering.window
      const rest = { ...others, ...(window && { window }) }
      // `held`: a Fin waiting for the reset because the person chose ask, not one with nowhere to go.
      const gathering = held ? { ...rest, moved, stopped, paused: (rest.paused ?? 0) + 1 }
        : apex ? { ...rest, moved, stopped, ...(to && { apex: to }) } : to ? { ...rest, moved: [...moved, to], stopped } : { ...rest, moved, stopped: stopped + 1 }
      this.sql("INSERT INTO limit_notices (root_thread, id, record) VALUES (?, ?, ?) ON CONFLICT (root_thread, id) DO UPDATE SET record = excluded.record").run(root, first.id, JSON.stringify({ ...notice, gathering }))
      return true
    })
  }

  /** A gathered notice is said, once: false when it was already. */
  sayLimitNotice(root: string, id: string, line: string): boolean {
    return this.write(() => {
      const kept = this.keptLimitNotice(root, id)
      if (!kept?.gathering) return false
      this.sql("UPDATE limit_notices SET record = ? WHERE root_thread = ? AND id = ?").run(JSON.stringify({ ...kept, gathering: undefined, line }), root, id)
      return true
    })
  }

  /** The person has seen it, wherever they were: it stays said. False when it's not theirs to see. */
  seeLimitNotice(root: string, id: string): boolean {
    return this.write(() => {
      const notice = this.keptLimitNotice(root, id)
      if (!notice) return false
      this.sql("UPDATE limit_notices SET record = ? WHERE root_thread = ? AND id = ?").run(JSON.stringify({ ...notice, seen: true }), root, id)
      return true
    })
  }

  /** A said notice put away comes back: something waits on it again. False when it isn't said, or stands already. */
  standLimitNotice(root: string, id: string): boolean {
    return this.write(() => {
      const notice = this.keptLimitNotice(root, id)
      if (!notice || notice.gathering || !notice.seen) return false
      this.sql("UPDATE limit_notices SET record = ? WHERE root_thread = ? AND id = ?").run(JSON.stringify({ ...notice, seen: undefined }), root, id)
      return true
    })
  }

  /**
   * Claims the move for `wait` for host generation `owner`: refused (undefined) when the turn moved for it already or
   * a newer host holds a move; an older host's claim, left by an exit, gives way. The turn as claimed.
   */
  claimFinMove(child: string, wait: string, owner: number, at: number, reserve?: readonly string[]): FinTurn | undefined {
    return this.write(() => {
      const turn = this.finTurn(child) ?? { visited: [], handled: [] }
      if (turn.handled.includes(wait) || (turn.moving && turn.moving.owner > owner)) return undefined
      // Reserve automatic visits before switching. Even a crash between landing and recording the
      // transcript must not send this turn back. A failed reservation still leaves manual moves open.
      if (reserve && (turn.moving || turn.visited.length + reserve.length > 64)) return undefined
      const next: FinTurn = { ...turn, ...(reserve && { visited: [...new Set([...turn.visited, ...reserve])] }), moving: { owner, wait, at } }
      this.sql("INSERT INTO fin_moves (child_thread, record) VALUES (?, ?) ON CONFLICT (child_thread) DO UPDATE SET record = excluded.record").run(child, JSON.stringify(next))
      return next
    })
  }

  /**
   * Ends `owner`'s move for its wait: with `visited` added and the wait handled when it moved; `retired`, the wait
   * handled with nothing visited, when what the move was decided on stopped holding, so no move is made for it again;
   * released when it found nothing to do. False when another host's claim took it meanwhile, which then has the move.
   */
  finishFinMove(child: string, owner: number, moved?: { visited: readonly string[] } | "retired"): boolean {
    return this.write(() => {
      const turn = this.finTurn(child)
      if (!turn?.moving || turn.moving.owner !== owner) return false
      const { moving, ...rest } = turn
      const next: FinTurn = moved === "retired"
        ? { ...rest, handled: [...rest.handled, moving.wait].slice(-64) }
        : moved
          ? { ...rest, visited: [...new Set([...rest.visited, ...moved.visited])].slice(-64), handled: [...rest.handled, moving.wait].slice(-64) }
          : rest
      this.sql("UPDATE fin_moves SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      return true
    })
  }

  /** The Fin's turn ended without a limit: its next one goes from the person's first choice again. Its way back stays. */
  clearFinTurn(child: string): void {
    this.write(() => {
      const back = this.finTurn(child)?.back
      if (!back) return void this.sql("DELETE FROM fin_moves WHERE child_thread = ?").run(child)
      this.sql("UPDATE fin_moves SET record = ? WHERE child_thread = ?").run(JSON.stringify({ visited: [], handled: [], back } satisfies FinTurn), child)
    })
  }

  /** Where a Thread goes back to at its reset (`FinBack`), or with undefined, nowhere: it's back, or has no reason to go. */
  setFinBack(child: string, back: FinBack | undefined): void {
    this.write(() => {
      const turn = this.finTurn(child)
      if (!turn && !back) return
      const next: FinTurn = { ...(turn ?? { visited: [], handled: [] }) }
      delete next.back
      if (back) next.back = back
      if (!back && !next.visited.length && !next.handled.length && !next.moving) return void this.sql("DELETE FROM fin_moves WHERE child_thread = ?").run(child)
      this.sql("INSERT INTO fin_moves (child_thread, record) VALUES (?, ?) ON CONFLICT (child_thread) DO UPDATE SET record = excluded.record").run(child, JSON.stringify(next))
    })
  }

  /** Every Thread with a way back at its reset: what a host arms its timers from as it opens. */
  finBacks(): { thread: string; back: FinBack }[] {
    return this.sql("SELECT child_thread, record FROM fin_moves").all().flatMap((row) => {
      const { child_thread: thread, record } = FinMoveRowSchema.parse(row)
      const parsed = FinTurnSchema.safeParse(JSON.parse(record))
      return parsed.success && parsed.data.back ? [{ thread, back: parsed.data.back }] : []
    })
  }

  /**
   * Where a child went on when its harness's account ran out (`FinRerouted`): the move replaces the last one, its
   * model's source kept. The edge as it stands after, undefined when there's none.
   */
  rerouteEdge(child: string, rerouted: FinRerouted | undefined): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      const tuned: NonNullable<ThreadParent["tuned"]> = { ...(previous.tuned ?? { source: "harness" }) }
      delete tuned.rerouted
      const next: ThreadParent = { ...previous, tuned: { ...tuned, ...(rerouted && { rerouted }) } }
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      return next
    })
  }

  /**
   * Opens a stopped child's delegation again, as a message to it does: the
   * close and its reason go into `resumed`, and a later stop closes it anew.
   * The edge unchanged when it isn't closed, undefined when there's none.
   */
  reopenEdge(child: string, at: number): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      if (previous.closedAt === undefined) return previous
      const { closedAt, closedReason, ...open } = previous
      const next: ThreadParent = { ...open, resumed: { at, closedAt, ...(closedReason && { reason: closedReason }) } }
      this.sql("UPDATE thread_parents SET record = ?, closed_at = NULL WHERE child_thread = ?").run(JSON.stringify(next), child)
      return next
    })
  }

  /**
   * A Fin placed elsewhere, as its Apex's device keeps how it stands: whether it's at work, how many times this
   * device set it to work, a stop its device hasn't confirmed and whether the account has its record (`Placed`); a
   * member given as undefined is dropped. The edge as it stands after; undefined when there's none, or it isn't placed.
   */
  keepPlaced(child: string, standing: Partial<Pick<Placed, "moving" | "target" | "working" | "epoch" | "unconfirmedAt" | "machine" | "stop" | "said" | "recorded" | "heardAt">>): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      if (!previous.placed) return undefined
      const next: ThreadParent = { ...previous, placed: { ...previous.placed, ...standing } }
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      if (standing.target) this.edgesMoved = true
      return next
    })
  }

  /** The newest of its Apex's messages a Fin here heard, its Apex on another device (`RemoteParent.heard`): it only rises. */
  keepHeard(child: string, heard: number): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      if (!previous.remote || (previous.remote.heard ?? 1) >= heard) return previous
      const next: ThreadParent = { ...previous, remote: { ...previous.remote, heard } }
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      return next
    })
  }

  /**
   * A Fin here whose Apex on another device moved here (`Agents.adoptTree`): its edge is this device's own from now,
   * as one started here, with no device of its Apex's to name (`remote` dropped). Undefined when it has no such edge.
   */
  keepReunited(child: string, op: string, parent: string): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      if (!previous.remote || previous.op !== op || previous.parent !== parent) return undefined
      const next: ThreadParent = { ...previous, remote: undefined }
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      return ThreadParentSchema.parse(next)
    })
  }

  /**
   * A start for an Apex on another device that its Apex stopped (`mako:agents-cancel`), kept by its op in a table of
   * its own: the start is refused here whenever it arrives, after a restart too.
   */
  cancelStart(op: string, at: number): void {
    this.write(() => this.sql("INSERT OR IGNORE INTO agent_cancels (op, at) VALUES (?, ?)").run(op, at))
  }

  startCancelled(op: string): boolean {
    this.syncVersion()
    return this.sql("SELECT op FROM agent_cancels WHERE op = ?").get(op) !== undefined
  }

  /**
   * A report whose notice the account refused for good (`AgentPlaces`), kept by the report's ID in a table of its own:
   * it's posted no more, after a restart too, and is never marked heard, since nobody heard it.
   */
  refuseNotice(report: string, reason: string, at: number): void {
    this.write(() => this.sql("INSERT OR IGNORE INTO agent_notice_refusals (report, reason, at) VALUES (?, ?, ?)").run(report, reason, at))
  }

  /** The reports whose notices were refused for good (`refuseNotice`), by ID. */
  refusedNotices(): ReadonlySet<string> {
    this.syncVersion()
    return new Set(this.sql("SELECT report FROM agent_notice_refusals").all().map((row) => RefusedNoticeRowSchema.parse(row).report))
  }

  /** A Fin moved to another harness: its edge says what it runs on now (`Agents.move`), nothing else of it changes. */
  moveEdge(child: string, asked: Pick<ThreadParent["asked"], "harness" | "model" | "reasoning" | "fast" | "access">, tuned: Omit<NonNullable<ThreadParent["tuned"]>, "rule" | "rerouted"> | undefined): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      if (!kept) return undefined
      const previous = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
      const { asked: was, ...edge } = previous
      const held = { ...was }
      delete held.harness
      delete held.model
      delete held.reasoning
      delete held.fast
      delete held.access
      delete edge.tuned
      const next: ThreadParent = { ...edge, asked: { ...held, ...asked }, ...(tuned && { tuned }) }
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), child)
      return next
    })
  }

  /** The Threads `thread` descends from, its parent first: one chain, since each Thread has one parent. */
  ancestors(thread: string): string[] {
    const edges = this.edges()
    const chain: string[] = []
    for (let edge = edges.of(thread); edge && chain.length < 10_000 && !chain.includes(edge.parent); edge = edges.of(edge.parent)) chain.push(edge.parent)
    return chain
  }

  /**
   * Keeps a child's report, once by its id: a repeat answers the first (`deduped`), and the same id with other words
   * is a conflict. A report from an owner older than one already heard from is refused (`stale`).
   */
  keepReport(input: Report): { report: Report; deduped: boolean } | { stale: true } {
    const report = ReportSchema.parse(input)
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_reports WHERE id = ?").get(report.id)
      if (kept) {
        const first = ReportSchema.parse(JSON.parse(RecordRowSchema.parse(kept).record))
        if (first.status !== report.status || first.summary !== report.summary || first.child !== report.child ||
          (report.id.startsWith("discussion:") && first.action !== report.action)) throw new ThreadOperationConflictError(report.id)
        return { report: first, deduped: true }
      }
      const newest = this.sql("SELECT record FROM thread_reports WHERE child_thread = ? ORDER BY rowid DESC LIMIT 1").get(report.child)
      if (newest && ReportSchema.parse(JSON.parse(RecordRowSchema.parse(newest).record)).ownerGeneration > report.ownerGeneration) return { stale: true }
      this.sql("INSERT INTO thread_reports (id, child_thread, record, at, delivered_at) VALUES (?, ?, ?, ?, ?)")
        .run(report.id, report.child, JSON.stringify(report), report.at, null)
      // Only this child can have new or superseded questions. Delivery marks never change what it asked.
      this.reportAsksSeen.delete(report.child)
      if (report.supersedes?.length) this.childAsidesSeen.delete(report.child)
      if (report.followUp) {
        const edge = this.edges().of(report.child)
        if (!edge || edge.closedAt !== undefined || edge.placed || edge.remote || !report.action?.trim() || report.question?.trim() || (report.status !== "done" && report.status !== "failed") || report.implicit)
          throw new ThreadOperationConflictError(report.id)
        const action: ReportAction = ReportActionSchema.parse({ report: report.id, child: report.child, parent: edge.parent,
          owner: edge.parent, target: report.followUp, action: report.action, version: 1, at: report.at, updatedAt: report.at, disposition: { kind: "pending" } })
        this.sql("INSERT INTO agent_report_actions (report, parent_thread, child_thread, pending, record) VALUES (?, ?, ?, 1, ?)")
          .run(report.id, edge.parent, edge.child, JSON.stringify(action))
      }
      return { report, deduped: false }
    })
  }

  /**
   * A child's reports in the order the store took them, oldest first; `after` leaves out those at or before it. A
   * report's `rowid` is that order: `at` can tie or run backward with the clock, and an id is its client's to choose.
   */
  reportsOf(child: string, after = 0): Report[] {
    this.syncVersion()
    return this.sql("SELECT record FROM thread_reports WHERE child_thread = ? AND at > ? ORDER BY rowid").all(child, after)
      .flatMap((row) => {
        const parsed = ReportSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
        return parsed.success ? [parsed.data] : []
      })
  }

  /**
   * Says whether any report or answer was kept or taken back since it last read the same, by this host or another:
   * the newest row and the count of each, read once a commit. Reports are only ever added, and an answer is added,
   * marked delivered or taken back before delivery, so what a Fin asks and whether it was answered can't change under
   * the same stamp. What walks every Fin of a tree for its open asks (`Agents.personAsk`) keeps its walk by it.
   */
  asksStamp(): string {
    this.syncVersion()
    const held = this.depth === 0 ? this.asksSeen : undefined
    if (held && held.revision === this.revision) return held.stamp
    const rows = AsksStampRowSchema.parse(this.sql(`SELECT (SELECT coalesce(max(rowid), 0) FROM thread_reports) AS reports, (SELECT count(*) FROM thread_reports) AS reportCount,
      (SELECT coalesce(max(rowid), 0) FROM agent_answers) AS answers, (SELECT count(*) FROM agent_answers) AS answerCount,
      ${this.hasAsides() ? "(SELECT count(*) FROM agent_asks_aside)" : "0"} AS asides`).get())
    const stamp = `${rows.reports}:${rows.reportCount}:${rows.answers}:${rows.answerCount}:${rows.asides}`
    if (this.depth === 0) this.asksSeen = { revision: this.revision, stamp }
    return stamp
  }

  /** Report questions still owned by someone: notice delivery and later narration do not answer them. */
  openReportAsks(child: string): readonly Report[] {
    this.syncVersion()
    const known = this.depth === 0 ? this.reportAsksSeen.get(child) : undefined
    if (known) return known
    const kept = this.reportQuestions(child)
    const { asking, superseded, latest } = kept
    // Answered, or set aside unanswered (`setAsksAside`): either way nothing waits on it.
    const answered = new Set((this.hasAsides()
      ? this.sql("SELECT ask FROM agent_answers WHERE child_thread = ? UNION SELECT ask FROM agent_asks_aside WHERE child_thread = ?").all(child, child)
      : this.sql("SELECT ask FROM agent_answers WHERE child_thread = ?").all(child)).map((row) => AnsweredAskRowSchema.parse(row).ask))
    const open = asking.filter((report) => (report.retainsQuestion || report.id === latest) && !answered.has(report.id) && !superseded.has(report.id))
    if (this.depth === 0) this.reportAsksSeen.set(child, open)
    return open
  }

  /** An answered question can still be superseded before a dependent gets a place. */
  questionSuperseded(child: string, ask: string): boolean {
    this.syncVersion()
    return this.reportQuestions(child).superseded.has(ask)
  }

  private reportQuestions(child: string) {
    // Reports are only ever added, so the newest row and how many there are say whether any is new. Every commit asked
    // this of every open Fin again: one Apex's Fins' 6,520 reports were parsed for each prompt it was sent.
    const rows = ReportStampRowSchema.parse(this.sql("SELECT coalesce(max(rowid), 0) AS seq, count(*) AS count FROM thread_reports WHERE child_thread = ?").get(child))
    const stamp = `${rows.seq}:${rows.count}`
    let kept = this.depth === 0 ? this.reportAsksKept.get(child) : undefined
    if (kept?.stamp !== stamp) {
      const reports = this.reportsOf(child)
      kept = {
        stamp,
        asking: reports.filter((report) => !report.implicit && (report.status === "done" || report.status === "blocked" || report.status === "needs-input") && report.question?.trim()),
        superseded: new Set(reports.flatMap((report) => report.supersedes ?? [])),
        latest: reports.at(-1)?.id,
      }
      if (this.depth === 0) this.reportAsksKept.set(child, kept)
    }
    return kept
  }

  /** Exact reads use the report index without decoding the rest of a Fin's history. */
  reportOf(child: string, id: string): Report | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record FROM thread_reports WHERE child_thread = ? AND id = ?").get(child, id)
    if (!row) return undefined
    const report = ReportSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record)).data
    return report?.child === child && report.id === id ? report : undefined
  }

  /** Whether a report of this id is kept. */
  hasReport(id: string): boolean {
    this.syncVersion()
    return this.sql("SELECT 1 AS found FROM thread_reports WHERE id = ?").get(id) !== undefined
  }

  /** When a report was marked heard (`markReportsDelivered`); undefined for one nobody has heard, or that isn't kept. */
  reportDeliveredAt(id: string): number | undefined {
    this.syncVersion()
    const row = this.sql("SELECT delivered_at FROM thread_reports WHERE id = ?").get(id)
    const at = row && DeliveredAtRowSchema.parse(row).delivered_at
    return at === UNCONFIRMED_STEER ? undefined : at ?? undefined
  }

  /**
   * One read for the whole roster. A handoff still counts against the original parent and child. Its new
   * owner also has custody, while a parent holding its own action only needs to know it has work open.
   */
  pendingActionThreads(reportedTo?: ThreadId): PendingActionThreads {
    this.syncVersion()
    const threads = new Map<string, { reported: Map<string, number>; custody: number }>()
    const counts = (thread: string) => {
      let entry = threads.get(thread)
      if (!entry) {
        entry = { reported: new Map(), custody: 0 }
        threads.set(thread, entry)
      }
      return entry
    }
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_report_actions'").get()) return threads
    // A prompt needs only the reports to its own Thread. The parent and pending columns lead the roster index.
    const query = "SELECT parent_thread, child_thread, json_extract(record, '$.owner') AS owner FROM agent_report_actions WHERE pending = 1"
    const rows = reportedTo === undefined ? this.sql(query).all() : this.sql(query + " AND parent_thread = ?").all(reportedTo)
    for (const row of rows) {
      const { parent_thread: parent, child_thread: child, owner } = PendingActionRowSchema.parse(row)
      const { reported } = counts(child)
      reported.set(parent, (reported.get(parent) ?? 0) + 1)
      if (owner) {
        const held = counts(owner)
        if (owner !== parent) held.custody++
      }
    }
    return threads
  }

  /** Read the roster together on first use. A later change reads only its Fin. */
  finDeliveryOf(parent: string, child?: string) {
    this.syncVersion()
    const byChild = new Map<string, { actions: ReportAction[]; pulls: PullObservation[] }>()
    const group = (id: string) => {
      const found = byChild.get(id)
      if (found) return found
      const made = { actions: new Array<ReportAction>(), pulls: new Array<PullObservation>() }
      byChild.set(id, made)
      return made
    }
    const args = child ? [parent, child] : [parent]
    if (!this.reader || this.sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_report_actions'").get()) {
      const rows = this.sql(`SELECT record FROM agent_report_actions WHERE parent_thread = ?${child ? " AND pending IN (0,1) AND child_thread = ?" : ""} ORDER BY rowid DESC`).all(...args)
      for (const row of rows) {
        const action = ReportActionSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
        group(action.child).actions.push(action)
      }
    }
    if (!this.reader || this.sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fin_delivery_pulls'").get()) {
      const rows = this.sql(`SELECT child, record FROM fin_delivery_pulls WHERE parent = ?${child ? " AND child = ?" : ""} ORDER BY rowid DESC`).all(...args)
      for (const row of rows) {
        const { child: id, record } = FinDeliveryRowSchema.parse(row)
        group(id).pulls.push(PullObservationSchema.parse(JSON.parse(record)))
      }
    }
    return byChild
  }

  observeFinPull(parent: string, child: string, input: PullObservation): boolean {
    const pull = PullObservationSchema.parse(input)
    const key = `${pull.repository}#${pull.number}`
    return this.write(() => {
      const row = this.sql("SELECT record FROM fin_delivery_pulls WHERE child = ? AND parent = ? AND pull = ?").get(child, parent, key)
      if (row) {
        const last = PullObservationSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
        if (!pull.queueKnown && last.head === pull.head && (last.stage === "queued" || last.stage === "requested") &&
          (pull.stage === "open" || pull.stage === "checks" || pull.stage === "review")) return false
        if (last.at > pull.at || last.stage === "merged") return false
        pull.own ||= last.own
        if (last.head === pull.head && last.stage === pull.stage && last.own === pull.own &&
          last.at === pull.at && last.queueKnown === pull.queueKnown) return false
      }
      this.sql("INSERT INTO fin_delivery_pulls(child,parent,pull,record) VALUES (?,?,?,?) ON CONFLICT(child,parent,pull) DO UPDATE SET record=excluded.record")
        .run(child, parent, key, JSON.stringify(pull))
      return true
    })
  }

  /** A follow-up's immutable report/target plus its current exact disposition. Never a delivery receipt. */
  reportAction(report: string): ReportAction | undefined {
    this.syncVersion()
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_report_actions'").get()) return undefined
    const row = this.sql("SELECT record FROM agent_report_actions WHERE report = ?").get(report)
    return row ? ReportActionSchema.parse(JSON.parse(RecordRowSchema.parse(row).record)) : undefined
  }

  /** Bounded indexed projection. Resolved cursor rows remain addressable; clocks never determine page order. */
  reportActions(parent: string, child: string, after?: string): ReportActionsPage {
    return this.reportActionPage("parent_thread = ? AND child_thread = ?", [parent, child], after)
  }

  /** Source Apex retains custody decisions even when source/receiver native work stops or is archived. */
  reportActionInbox(thread: string): ReportActionsPage {
    return this.reportActionPage("parent_thread = ? OR json_extract(record, '$.owner') = ?", [thread, thread])
  }

  /** A prompt highlights recent changes. Only the public pages use insertion order and durable cursors. */
  reportActionReminders(thread: string) {
    this.syncVersion()
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_report_actions'").get())
      return { total: 0, delegated: 0, deferred: 0, landing: 0, items: [] }
    const mine = "(parent_thread = ? OR json_extract(record, '$.owner') = ?) AND pending = 1"
    // What Mako is landing asks nothing of anyone until it's handed back (`LandingSchema`).
    const landing = "coalesce(json_extract(record, '$.landing.phase'), 'returned') <> 'returned'"
    const scope = `${mine} AND NOT (${landing})`
    const counts = ReminderCounts.parse(this.sql(`SELECT count(*) FILTER (WHERE NOT (${landing})) AS total,
      count(*) FILTER (WHERE parent_thread <> ? AND NOT (${landing})) AS delegated,
      count(*) FILTER (WHERE json_extract(record, '$.disposition.kind') = 'defer') AS deferred,
      count(*) FILTER (WHERE ${landing}) AS landing
      FROM agent_report_actions WHERE ${mine}`).get(thread, thread, thread))
    const rows = counts.total ? this.sql(`SELECT record FROM agent_report_actions WHERE ${scope}
      ORDER BY json_extract(record, '$.updatedAt') DESC, rowid DESC LIMIT 8`).all(thread, thread) : []
    return { ...counts, items: rows.map(row => ReportActionSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))) }
  }

  /** A custodian can inspect only the explicit work assigned to itself, not sibling conversations. */
  reportCustody(owner: string, after?: string): ReportActionsPage {
    return this.reportActionPage("json_extract(record, '$.owner') = ? AND parent_thread <> ?", [owner, owner], after)
  }

  private reportActionPage(scope: string, args: string[], after?: string): ReportActionsPage {
    this.syncVersion()
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_report_actions'").get()) return { items: [], total: 0 }
    const total = CountSchema.parse(this.sql(`SELECT count(*) AS count FROM agent_report_actions WHERE (${scope}) AND pending = 1`).get(...args)).count
    const cursor = after === undefined ? undefined : this.sql(`SELECT rowid AS position FROM agent_report_actions WHERE report = ? AND (${scope})`).get(after, ...args)
    const position = cursor ? ReportPositionSchema.parse(cursor).position : undefined
    if (after !== undefined && position === undefined) throw new ThreadOperationConflictError(after)
    const rows = this.sql(`SELECT record FROM agent_report_actions WHERE (${scope}) AND pending = 1 AND rowid > ? ORDER BY rowid LIMIT 9`).all(...args, position ?? 0)
    const items = rows.slice(0, 8).map(row => ReportActionSchema.parse(JSON.parse(RecordRowSchema.parse(row).record)))
    return { items, total, ...(rows.length > 8 && { next: items.at(-1)!.report }) }
  }

  hasReportActionOperation(op: string): boolean {
    this.syncVersion()
    return this.sql("SELECT 1 FROM agent_report_action_ops WHERE op = ?").get(op) !== undefined
  }

  /** One transaction owns the expected version and durable receipt; retries cannot settle siblings or successors. */
  resolveReportAction(input: { parent: string; child: string; report: string; version: number; target: ReportActionTarget;
    disposition: ReportDisposition; op: string; at: number }): { action: ReportAction; deduped?: true } {
    const target = ReportActionTargetSchema.parse(input.target)
    const disposition = ReportDispositionSchema.parse(input.disposition)
    const fingerprint = JSON.stringify({ parent: input.parent, child: input.child, report: input.report, version: input.version, target, disposition })
    return this.write(() => {
      const prior = this.sql("SELECT fingerprint, record FROM agent_report_action_ops WHERE op = ?").get(input.op)
      if (prior) {
        const kept = z.object({ fingerprint: z.string(), record: z.string() }).parse(prior)
        if (kept.fingerprint !== fingerprint)
          throw new ReportActionMismatchError(input.op, "this clientKey already settled a different disposition: use a new clientKey for this one.")
        return { action: ReportActionSchema.parse(JSON.parse(kept.record)), deduped: true as const }
      }
      // Each way it doesn't match is said, with what to send: one message for all read as a clash of clientKeys.
      const current = this.reportAction(input.report)
      const edge = this.edges().of(input.child)
      const mismatch = (why: string) => new ReportActionMismatchError(input.op, why)
      if (!current || current.parent !== input.parent || current.child !== input.child || edge?.parent !== input.parent)
        throw mismatch(`${input.report} isn't a follow-up this Fin left this Thread. Check agents_read ${JSON.stringify({ child: input.child })} for pending actions.`)
      if (!pendingReportAction(current)) throw mismatch(`${input.report} is settled already (${current.disposition.kind}); nothing is left to do with it.`)
      const review = () => `Review the current action with agents_read ${JSON.stringify({ child: input.child, report: input.report })} before deciding.`
      if (current.version !== input.version) throw mismatch(`${input.report} is at version ${current.version}, not ${input.version}. ${review()}`)
      if (current.target.ref !== target.ref || current.target.version !== target.version)
        throw mismatch(`${input.report}'s target is ref ${JSON.stringify(current.target.ref)} at version ${JSON.stringify(current.target.version)}. ${review()}`)
      if (current.delivery && ["sending", "uncertain"].includes(current.delivery.state) && disposition.kind !== "resolve" && disposition.kind !== "dismiss")
        throw mismatch("Delivery may have been sent. Verify the remote result and settle with evidence. Never repeat the write.")
      if (disposition.kind === "land" && current.delivery) throw mismatch("This delivery requires verification. Do not substitute another route.")
      if (disposition.kind === "land" && current.landing) throw mismatch("This action is already landing. Read its status instead of submitting again.")
      if (current.landing?.phase === "merging") throw mismatch(`Mako is merging ${current.target.ref} now: what comes of it settles this, or brings it back to you.`)
      if (disposition.kind === "supersede") {
        const next = this.reportAction(disposition.report)
        const position = this.sql("SELECT 1 AS newer FROM agent_report_actions a, agent_report_actions b WHERE a.report = ? AND b.report = ? AND b.rowid > a.rowid").get(input.report, disposition.report)
        if (!next || next.parent !== current.parent || next.child !== current.child || !pendingReportAction(next) || !position)
          throw mismatch(`supersede names a newer follow-up of the same Fin that's still pending; ${disposition.report} isn't one. To close this one without a successor, use resolve or dismiss.`)
      }
      // What lands stays pending, under the lead that asked, with the landing beside it; any other disposition ends one.
      const landing = disposition.kind === "land" ? { phase: "waiting" as const, ...(disposition.method && { method: disposition.method }), since: input.at, at: input.at } : undefined
      const action = ReportActionSchema.parse({ ...current, version: current.version + 1, returned: undefined, updatedAt: input.at, disposition: landing ? { kind: "pending" } : disposition, landing,
        ...(landing && { owner: current.parent, custody: undefined }),
        ...((disposition.kind === "dispatch" || disposition.kind === "handoff") && { owner: disposition.to, custody: disposition }),
        ...(disposition.kind === "reclaim" && { owner: current.parent, custody: undefined }) })
      const record = JSON.stringify(action)
      this.sql("UPDATE agent_report_actions SET pending = ?, record = ? WHERE report = ?").run(pendingReportAction(action) ? 1 : 0, record, input.report)
      this.sql("INSERT INTO agent_report_action_ops (op, fingerprint, record) VALUES (?, ?, ?)").run(input.op, fingerprint, record)
      return { action }
    })
  }

  /** The actions Mako is landing, or has yet to hand back to their leads, oldest first. */
  landings(): (ReportAction & { landing: Landing })[] {
    this.syncVersion()
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_report_actions'").get()) return []
    return this.sql("SELECT record FROM agent_report_actions WHERE pending = 1 AND json_extract(record, '$.landing.phase') IS NOT NULL ORDER BY rowid").all().flatMap((row) => {
      const action = ReportActionSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
      return action.landing ? [{ ...action, landing: action.landing }] : []
    })
  }

  /**
   * Moves a landing on from `from`, unless something else moved it first: to another phase, back to its lead's plain
   * pending action (`next` null), or settled by the merge it made (`landed`, its evidence). Undefined when it had moved.
   */
  moveLanding(from: ReportAction & { landing: Landing }, next: Landing | null | { landed: string }, at: number): ReportAction | undefined {
    return this.write(() => {
      const current = this.reportAction(from.report)
      if (!current?.landing || current.version !== from.version || current.landing.phase !== from.landing.phase || current.landing.at !== from.landing.at) return undefined
      const landed = next && "landed" in next ? next.landed : undefined
      const action = ReportActionSchema.parse({ ...current, updatedAt: at, returned: next === null && current.landing.phase === "returned" ? true : undefined, landing: next && !("landed" in next) ? next : undefined,
        ...(landed !== undefined && { version: current.version + 1, disposition: { kind: "resolve", evidence: landed } }) })
      this.sql("UPDATE agent_report_actions SET pending = ?, record = ? WHERE report = ?").run(pendingReportAction(action) ? 1 : 0, JSON.stringify(action), from.report)
      return action
    })
  }

  /**
   * Where the store's placements stand: moves when a row's Thread or Session is new, changes or is forgotten here, or
   * another host commits, never on this host's other writes (`version` moves on every one). For a reader that holds
   * rows placed by it, such as attribution's catalog, which `version` threw away at every Thread's write.
   */
  placementVersion(): string {
    this.syncVersion()
    return `${this.reopened}:${this.dataVersion}:${this.placementEpoch}`
  }

  /** Moves with every write to this store, this host's or another's, without reading a table. */
  version(fresh = false): string {
    this.syncVersion(fresh)
    // Connection's own counters: a snapshot reopened on a newer file starts them again, so the reopening has to count.
    return `${this.reopened}:${this.dataVersion}:${TotalChangesSchema.parse(this.sql("SELECT total_changes() AS count").get()).count}`
  }

  /**
   * The harness Sessions of every Thread's children, by the parent's Thread, oldest child first: one read, for whatever
   * walks many Sessions. One Apex's 54 children read once per child and per Session of its Thread held the host 175 ms.
   */
  childSessions(): ReadonlyMap<string, { harness: string; nativeId: string }[]> {
    this.syncVersion()
    // Read from the tables the edges are (`heldBy`), so held as they are: read again at every commit, it was a join
    // over every child's Sessions for each report of the uploads' scope, and once waited 1.09 s on the disk as 30
    // turns ended.
    const seen = this.depth === 0 ? this.childSessionsSeen : undefined
    if (seen && seen.epoch === this.edgesEpoch) return seen.children
    const epoch = this.edgesEpoch
    const native = new Map<string, { harness: string; nativeId: string }[]>()
    const rows = this.sql(`SELECT m.thread_id, c.harness, c.native_id FROM native_claims c JOIN memberships m ON m.session_id = c.session_id
      WHERE c.device_id = ? AND m.thread_id IN (SELECT child_thread FROM thread_parents)
      UNION SELECT m.thread_id, s.harness, s.key AS native_id FROM sources s JOIN memberships m ON m.session_id = s.session_id
      WHERE s.device_id = ? AND m.thread_id IN (SELECT child_thread FROM thread_parents)`).all(this.deviceId, this.deviceId)
    for (const row of rows) {
      const { thread_id: thread, harness, native_id: nativeId } = ChildNativeRowSchema.parse(row)
      const held = native.get(thread)
      if (held) held.push({ harness, nativeId })
      else native.set(thread, [{ harness, nativeId }])
    }
    const children = new Map<string, { harness: string; nativeId: string }[]>()
    for (const edge of this.edges().all) {
      const claimed = native.get(edge.child) ?? (edge.run?.nativeId ? [{ harness: edge.run.harness, nativeId: edge.run.nativeId }] : [])
      if (!claimed.length) continue
      const held = children.get(edge.parent)
      if (held) held.push(...claimed)
      else children.set(edge.parent, [...claimed])
    }
    if (this.depth === 0) this.childSessionsSeen = { epoch, children }
    return children
  }

  /** Each child's newest report, by its Thread. */
  latestReports(): Map<string, Report> {
    this.syncVersion()
    const latest = new Map<string, Report>()
    for (const row of this.sql(`SELECT record FROM thread_reports r WHERE rowid = (SELECT max(rowid) FROM thread_reports WHERE child_thread = r.child_thread)`).all()) {
      const parsed = ReportSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      if (parsed.success) latest.set(parsed.data.child, parsed.data)
    }
    return latest
  }

  /**
   * Reports and answers kept after `after` (the store's order of taking them, `rowid`), oldest first, with where they
   * leave off: what `latestReports` and `latestAnswers` would say differently since, read without reading them all.
   */
  keptSince(after: KeptMark): KeptSince {
    this.syncVersion()
    const mark = { ...after }
    const reports = this.sql("SELECT rowid AS seq, record FROM thread_reports WHERE rowid > ? ORDER BY rowid").all(after.reports).flatMap((row) => {
      const found = SeqRecordRowSchema.parse(row)
      mark.reports = Math.max(mark.reports, found.seq)
      const parsed = ReportSchema.safeParse(JSON.parse(found.record))
      return parsed.success ? [parsed.data] : []
    })
    const answers = this.sql("SELECT rowid AS seq, record, delivered_at FROM agent_answers WHERE rowid > ? ORDER BY rowid").all(after.answers).map((row) => {
      mark.answers = Math.max(mark.answers, SeqRecordRowSchema.parse(row).seq)
      return keptAnswer(row)
    })
    const titles = this.sql("SELECT seq, thread_id FROM title_changes WHERE seq > ? ORDER BY seq").all(after.titles).map((row) => TitleChangeRowSchema.parse(row))
    const lost = titles.length > 0 && titles[0]!.seq !== after.titles + 1 && after.titles > 0
    mark.titles = titles.at(-1)?.seq ?? mark.titles
    const journals = this.sql("SELECT j.rowid AS seq, m.thread_id FROM journals j JOIN memberships m ON m.session_id = j.session_id WHERE j.rowid > ? ORDER BY j.rowid").all(after.journals)
      .map((row) => JournalThreadRowSchema.parse(row))
    mark.journals = Math.max(mark.journals, ...journals.map((row) => row.seq))
    const threads = [...new Set([...titles.map((row) => row.thread_id), ...journals.map((row) => row.thread_id)])]
    return { reports, answers, threads, lost, mark }
  }

  /** A number that moves with every commit to the store, this host's or another's: what a reader's cache is good for. */
  moved(): number {
    this.syncVersion()
    return this.revision
  }

  /** Where `keptSince` begins for a reader that read every latest report and answer now. */
  keptMark(): KeptMark {
    this.syncVersion()
    const reports = SeqRowSchema.parse(this.sql("SELECT coalesce(max(rowid), 0) AS seq FROM thread_reports").get()).seq
    const answers = SeqRowSchema.parse(this.sql("SELECT coalesce(max(rowid), 0) AS seq FROM agent_answers").get()).seq
    const titles = SeqRowSchema.parse(this.sql("SELECT coalesce(max(seq), 0) AS seq FROM title_changes").get()).seq
    const journals = SeqRowSchema.parse(this.sql("SELECT coalesce(max(rowid), 0) AS seq FROM journals").get()).seq
    return { reports, answers, titles, journals }
  }

  /** Reports no parent has heard yet, oldest first: the outbox a starting host sends again under their ids. */
  undeliveredReports(): WaitingReport[] {
    this.syncVersion()
    return this.sql("SELECT record, wake_request FROM thread_reports WHERE delivered_at IS NULL ORDER BY rowid").all().flatMap((row) => {
      const found = ReportRowSchema.parse(row)
      const parsed = ReportSchema.safeParse(JSON.parse(found.record))
      return parsed.success ? [{ report: parsed.data, ...(found.wake_request && { wake: found.wake_request }) }] : []
    })
  }

  /** Names the request that will carry these reports, before it's sent; one already named keeps its own. */
  assignWake(ids: readonly string[], request: string): void {
    if (!ids.length) return
    this.write(() => {
      const assign = this.sql("UPDATE thread_reports SET wake_request = ? WHERE id = ? AND wake_request IS NULL AND delivered_at IS NULL")
      for (const id of ids) assign.run(request, id)
    })
  }

  /** Never repeat a steer with a missing acknowledgement or overwrite a confirmed receipt. */
  markReportUnconfirmed(id: string): void {
    this.write(() => this.sql("UPDATE thread_reports SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL").run(UNCONFIRMED_STEER, id))
  }

  /** The parent heard these reports, in the turn or step that carried them. */
  markReportsDelivered(ids: readonly string[], at: number): void {
    if (!ids.length) return
    this.write(() => {
      const mark = this.sql("UPDATE thread_reports SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL")
      for (const id of ids) mark.run(at, id)
    })
  }

  /**
   * Claims a question in a Fin's report for one answer, in one write: the answer kept, or the one that claimed it
   * first (`claimed: false`), whoever's it was. A repeat of the same operation is that first answer.
   */
  claimAnswer(input: KeptAnswer): { answer: KeptAnswer; claimed: boolean } {
    const answer = KeptAnswerSchema.parse(input)
    return this.write(() => {
      const held = this.sql("SELECT record, delivered_at FROM agent_answers WHERE ask = ?").get(answer.ask)
      if (held) return { answer: keptAnswer(held), claimed: false }
      this.sql("INSERT INTO agent_answers (ask, child_thread, op, record, at, delivered_at) VALUES (?, ?, ?, ?, ?, NULL)")
        .run(answer.ask, answer.child, answer.op, JSON.stringify(answer), answer.at)
      return { answer, claimed: true }
    })
  }

  /** Native decisions, handoffs and placed calls have no local report claim. A crash during dispatch leaves the key uncertain. */
  reserveDecision(op: string, fingerprint: string): boolean {
    return this.write(() => this.sql("INSERT OR IGNORE INTO agent_answer_ops (op, fingerprint) VALUES (?, ?)").run(op, fingerprint).changes === 1)
  }

  finishDecision(op: string, receipt?: AgentsAnswered): void {
    this.write(() => {
      if (receipt) this.sql("UPDATE agent_answer_ops SET receipt = ? WHERE op = ?").run(JSON.stringify(DecisionReceipt.parse(receipt)), op)
      else this.sql("DELETE FROM agent_answer_ops WHERE op = ? AND receipt IS NULL").run(op)
    })
  }

  decisionByOp(op: string): { fingerprint: string; receipt?: AgentsAnswered } | undefined {
    this.syncVersion()
    const row = this.sql("SELECT fingerprint, receipt FROM agent_answer_ops WHERE op = ?").get(op)
    if (!row) return undefined
    const { fingerprint, receipt } = DecisionRow.parse(row)
    return { fingerprint, ...(receipt && { receipt: DecisionReceipt.parse(JSON.parse(receipt)) }) }
  }

  /** The answer an operation claimed with, delivered or not. */
  answerByOp(op: string): KeptAnswer | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record, delivered_at FROM agent_answers WHERE op = ?").get(op)
    return row ? keptAnswer(row) : undefined
  }

  /** The requests this Fin's answers went as (`KeptAnswer.request`): its Apex's answers to its questions, which owe no reply. */
  answerRequests(child: string): Set<string> {
    this.syncVersion()
    return new Set(this.sql("SELECT record, delivered_at FROM agent_answers WHERE child_thread = ?").all(child).map((row) => keptAnswer(row).request))
  }

  /** The answer that took an ask, if one did. */
  answerOf(ask: string): KeptAnswer | undefined {
    this.syncVersion()
    const known = this.depth === 0 ? this.answersSeen.get(ask) : undefined
    if (known !== undefined) return known ?? undefined
    const row = this.sql("SELECT record, delivered_at FROM agent_answers WHERE ask = ?").get(ask)
    const answer = row ? keptAnswer(row) : undefined
    if (this.depth === 0) this.answersSeen.set(ask, answer ?? null)
    return answer
  }

  /** Each Fin's newest answer, by its Thread: the last one kept, whatever the clocks said. */
  latestAnswers(): Map<string, KeptAnswer> {
    this.syncVersion()
    const latest = new Map<string, KeptAnswer>()
    for (const row of this.sql("SELECT record, delivered_at FROM agent_answers a WHERE rowid = (SELECT max(rowid) FROM agent_answers WHERE child_thread = a.child_thread) ORDER BY at, ask").all()) {
      const answer = keptAnswer(row)
      latest.set(answer.child, answer)
    }
    return latest
  }

  /** Answers claimed and not yet delivered to their Fin, oldest first: what a starting host sends once. */
  undeliveredAnswers(): KeptAnswer[] {
    this.syncVersion()
    return this.sql("SELECT record, delivered_at FROM agent_answers WHERE delivered_at IS NULL ORDER BY at, ask").all().map(keptAnswer)
  }

  /** The answer reached its Fin's conversation. */
  markAnswerDelivered(ask: string, delivered: NonNullable<KeptAnswer["delivered"]>): void {
    this.write(() => {
      const held = this.sql("SELECT record, delivered_at FROM agent_answers WHERE ask = ? AND delivered_at IS NULL").get(ask)
      if (!held) return
      const answer = { ...keptAnswer(held), delivered }
      this.sql("UPDATE agent_answers SET record = ?, delivered_at = ? WHERE ask = ?").run(JSON.stringify(answer), delivered.at, ask)
    })
  }

  /**
   * Sets questions aside unanswered, in one write: the Fin went on past them (`AskAside`). One already answered or
   * set aside keeps what it has, so a repeat, or a race with an answer, changes nothing. Returns those it set aside.
   */
  setAsksAside(asides: readonly AskAside[]): AskAside[] {
    if (!asides.length) return []
    return this.write(() => {
      const set: AskAside[] = []
      for (const input of asides) {
        const aside = AskAsideSchema.parse(input)
        if (this.sql("SELECT 1 AS found FROM agent_answers WHERE ask = ? UNION SELECT 1 AS found FROM agent_asks_aside WHERE ask = ?").get(aside.ask, aside.ask)) continue
        this.sql("INSERT INTO agent_asks_aside (ask, child_thread, record, at) VALUES (?, ?, ?, ?)").run(aside.ask, aside.child, JSON.stringify(aside), aside.at)
        set.push(aside)
      }
      return set
    })
  }

  /**
   * Whether the store has the table of set-aside questions: a reader of a store an older host migrated may not. Once
   * found it stays, since a table is never dropped.
   */
  private hasAsides(): boolean {
    this.asidesTable ||= this.sql("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'agent_asks_aside'").get() !== undefined
    return this.asidesTable
  }

  /** Why a question was set aside unanswered, if it was. */
  asideOf(ask: string): AskAside | undefined {
    this.syncVersion()
    if (!this.hasAsides()) return undefined
    const known = this.depth === 0 ? this.asidesSeen.get(ask) : undefined
    if (known !== undefined) return known ?? undefined
    const row = this.sql("SELECT record FROM agent_asks_aside WHERE ask = ?").get(ask)
    const aside = row ? AskAsideSchema.parse(JSON.parse(RecordRowSchema.parse(row).record)) : undefined
    if (this.depth === 0) this.asidesSeen.set(ask, aside ?? null)
    return aside
  }

  /** A Fin's questions set aside and still unanswered, oldest first: what its history offers to answer still. */
  asidesOf(child: string): readonly AskAside[] {
    this.syncVersion()
    if (!this.hasAsides()) return []
    const known = this.depth === 0 ? this.childAsidesSeen.get(child) : undefined
    if (known) return known
    const rows = this.sql("SELECT record FROM agent_asks_aside s WHERE child_thread = ? AND NOT EXISTS (SELECT 1 FROM agent_answers a WHERE a.ask = s.ask) ORDER BY at, rowid").all(child)
      .map((row) => AskAsideSchema.parse(JSON.parse(RecordRowSchema.parse(row).record)))
    // Keep withdrawn questions for the audit trail, but never offer them for a late reply.
    const superseded = rows.length ? this.reportQuestions(child).superseded : undefined
    const found = superseded?.size ? rows.filter(aside => !superseded.has(aside.ask)) : rows
    if (this.depth === 0) this.childAsidesSeen.set(child, found)
    return found
  }

  /** Lets go of a claim whose delivery failed, so another answer can take the ask; one delivered stays. */
  releaseAnswer(ask: string, op: string): void {
    this.write(() => this.sql("DELETE FROM agent_answers WHERE ask = ? AND op = ? AND delivered_at IS NULL").run(ask, op))
  }

  /** Claims a wait's one wake, in one write: the wake kept, or the one that claimed it first (`claimed: false`). */
  claimPullWake(input: KeptPullWake): { wake: KeptPullWake; claimed: boolean } {
    const wake = KeptPullWakeSchema.parse(input)
    return this.write(() => {
      const held = this.sql("SELECT record FROM agent_pull_wakes WHERE wait = ?").get(wake.wait)
      if (held) return { wake: keptPullWake(held), claimed: false }
      this.sql("INSERT INTO agent_pull_wakes (wait, child_thread, record, at, delivered_at) VALUES (?, ?, ?, ?, NULL)")
        .run(wake.wait, wake.child, JSON.stringify(wake), wake.at)
      return { wake, claimed: true }
    })
  }

  /** The waits of these Fins that woke them already. */
  pullWakesOf(children: readonly string[]): Set<string> {
    this.syncVersion()
    if (!children.length) return new Set()
    const rows = this.sql(`SELECT wait FROM agent_pull_wakes WHERE child_thread IN (${children.map(() => "?").join(", ")})`).all(...children)
    return new Set(rows.map((row) => z.object({ wait: z.string() }).parse(row).wait))
  }

  /** A Fin's durable outcome claims, including retired ones, for legacy-wait reconciliation. */
  pullWakesFor(child: string): KeptPullWake[] {
    this.syncVersion()
    return this.sql("SELECT record FROM agent_pull_wakes WHERE child_thread = ? ORDER BY at, wait").all(child).map(keptPullWake)
  }

  /** Wakes claimed and not yet delivered to their Fin, oldest first: what a starting host sends once. */
  undeliveredPullWakes(): KeptPullWake[] {
    this.syncVersion()
    return this.sql("SELECT record FROM agent_pull_wakes WHERE delivered_at IS NULL ORDER BY at, wait").all().map(keptPullWake)
  }

  /** The wake reached its Fin's conversation. */
  markPullWakeDelivered(wait: string, delivered: NonNullable<KeptPullWake["delivered"]>): void {
    this.write(() => {
      const held = this.sql("SELECT record FROM agent_pull_wakes WHERE wait = ? AND delivered_at IS NULL").get(wait)
      if (!held || keptPullWake(held).obsolete !== undefined) return
      this.sql("UPDATE agent_pull_wakes SET record = ?, delivered_at = ? WHERE wait = ?").run(JSON.stringify({ ...keptPullWake(held), delivered }), delivered.at, wait)
    })
  }

  /** A Fin's wake that its note goes as `request`. */
  pullWakeOfRequest(child: string, request: string): KeptPullWake | undefined {
    this.syncVersion()
    return this.sql("SELECT record FROM agent_pull_wakes WHERE child_thread = ?").all(child).map(keptPullWake).find((wake) => wake.request === request)
  }

  /** Retires a wake whose wait no longer holds: marked obsolete and as settled, so no start sends it again. */
  retirePullWake(wait: string, at: number): void {
    this.write(() => {
      const held = this.sql("SELECT record FROM agent_pull_wakes WHERE wait = ?").get(wait)
      if (!held) return
      const wake = keptPullWake(held)
      if (wake.obsolete !== undefined) return
      this.sql("UPDATE agent_pull_wakes SET record = ?, delivered_at = coalesce(delivered_at, ?) WHERE wait = ?").run(JSON.stringify({ ...wake, obsolete: at }), at, wait)
    })
  }

  /** The open pull requests of Fins that Mako keeps current with their bases. */
  finPulls(): FinPull[] {
    this.syncVersion()
    return this.sql("SELECT record FROM fin_pulls ORDER BY rowid").all().map((row) => FinPullSchema.parse(JSON.parse(RecordRowSchema.parse(row).record)))
  }

  /** Keeps how one of them stands now, in place of what was kept. */
  keepFinPull(input: FinPull): void {
    const pull = FinPullSchema.parse(input)
    this.write(() => this.sql("INSERT INTO fin_pulls (pull, child_thread, record) VALUES (?, ?, ?) ON CONFLICT (pull) DO UPDATE SET child_thread = excluded.child_thread, record = excluded.record").run(pull.pull, pull.child, JSON.stringify(pull)))
  }

  /** It merged, closed or isn't a Fin's any more. */
  forgetFinPull(pull: string): void {
    this.write(() => this.sql("DELETE FROM fin_pulls WHERE pull = ?").run(pull))
  }

  /** Keeps a message to another Apex, in one write: the same request again finds the one kept first (`existed`). */
  keepApexMessage(input: ApexMessage): { message: ApexMessage; existed: boolean } {
    const message = ApexMessageSchema.parse(input)
    return this.write(() => {
      const held = this.sql("SELECT record FROM apex_messages WHERE request = ?").get(message.request)
      if (held) return { message: apexMessage(held), existed: true }
      this.sql("INSERT INTO apex_messages (request, sender_thread, thread, steered, record, at, heard_at) VALUES (?, ?, ?, NULL, ?, ?, NULL)")
        .run(message.request, message.sender.thread, message.thread, JSON.stringify(message), message.at)
      return { message, existed: false }
    })
  }

  /** The fyis kept for `conversation` that it hasn't read yet, oldest first: what its next turn's note carries. */
  unreadFyis(conversation: string): ApexMessage[] {
    this.syncVersion()
    return this.sql("SELECT record FROM apex_messages WHERE heard_at IS NULL ORDER BY at, request").all().map(apexMessage)
      .filter((message) => message.conversation === conversation && message.mail?.kind === "fyi")
  }

  /**
   * Mail from one of this host's Apexes to another host's, kept before it's posted, under its message ID: the account's
   * answer settles it, and one unsettled is posted again from `next_at`. The same ID again finds the one kept first.
   */
  keepMailOut(id: string, to: string, record: string, at: number): { existed: boolean } {
    return this.write(() => {
      if (this.sql("SELECT id FROM apex_mail_out WHERE id = ?").get(id)) return { existed: true }
      this.sql("INSERT INTO apex_mail_out (id, to_session, record, at, next_at, tries, settled_at) VALUES (?, ?, ?, ?, ?, 0, NULL)").run(id, to, record, at, at)
      return { existed: false }
    })
  }

  /** Mail not yet admitted by the account, by when it's due, oldest first. */
  mailOut(): Array<{ id: string; to: string; record: string; at: number; nextAt: number; tries: number }> {
    this.syncVersion()
    return this.sql("SELECT id, to_session, record, at, next_at, tries FROM apex_mail_out WHERE settled_at IS NULL ORDER BY next_at, at, id").all()
      .map((row) => MailOutRowSchema.parse(row)).map((row) => ({ id: row.id, to: row.to_session, record: row.record, at: row.at, nextAt: row.next_at, tries: row.tries }))
  }

  /** Mail posted and not admitted yet: tried once more, next due at `nextAt`. */
  mailOutTried(id: string, nextAt: number): void {
    this.write(() => this.sql("UPDATE apex_mail_out SET tries = tries + 1, next_at = ? WHERE id = ? AND settled_at IS NULL").run(nextAt, id))
  }

  /**
   * The account admitted it (`admitted`: how its recipient stood then), or refused it for good: it's posted no more. It
   * stays a week, as long as its sender's Between Apexes lists it, then goes.
   */
  settleMailOut(id: string, at: number, admitted?: { owner?: { online: boolean; since?: number; place: "device" | "cloud" } }): void {
    this.write(() => {
      const held = admitted && this.sql("SELECT record FROM apex_mail_out WHERE id = ? AND settled_at IS NULL").get(id)
      if (held) this.sql("UPDATE apex_mail_out SET record = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(RecordRowSchema.parse(held).record), admitted: { at, ...admitted } }), id)
      this.sql("UPDATE apex_mail_out SET settled_at = ? WHERE id = ? AND settled_at IS NULL").run(at, id)
      this.sql("DELETE FROM apex_mail_out WHERE settled_at IS NOT NULL AND settled_at <= ?").run(at - MAIL_SENT_KEPT_MS)
    })
  }

  /** Mail the account admitted since `since`, newest first: what its senders' Between Apexes lists read. */
  mailSent(since: number): Array<{ id: string; record: string; at: number }> {
    this.syncVersion()
    return this.sql("SELECT id, record, at FROM apex_mail_out WHERE settled_at IS NOT NULL AND at > ? ORDER BY at DESC LIMIT 60").all(since)
      .map((row) => MailSentRowSchema.parse(row))
  }

  /** The messages a Thread sent another or was sent, since `since`, newest first: its Between Apexes list. */
  apexMessagesOf(thread: string, since: number): ApexMessage[] {
    return this.sql("SELECT record FROM apex_messages WHERE (thread = ? OR sender_thread = ?) AND at > ? ORDER BY at DESC LIMIT 60").all(thread, thread, since).map(apexMessage)
  }

  /** A message to another Apex by its request, while it's kept. */
  apexMessage(request: string): ApexMessage | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record FROM apex_messages WHERE request = ?").get(request)
    return row ? apexMessage(row) : undefined
  }

  /** When one Apex messaged another since `since`, oldest first: what the hour's limit counts. */
  apexSends(sender: string, thread: string, since: number): number[] {
    this.syncVersion()
    return this.sql("SELECT at FROM apex_messages WHERE sender_thread = ? AND thread = ? AND at > ? ORDER BY at").all(sender, thread, since)
      .map((row) => ApexSentRowSchema.parse(row).at)
  }

  /** The message joined the running turn `into`, whose end answers it. */
  steerApexMessage(request: string, into: string): void {
    this.write(() => {
      const held = this.sql("SELECT record FROM apex_messages WHERE request = ? AND heard_at IS NULL").get(request)
      if (!held) return
      this.sql("UPDATE apex_messages SET steered = ?, record = ? WHERE request = ?").run(into, JSON.stringify({ ...apexMessage(held), steered: into }), request)
    })
  }

  /** The messages still owed a reply that the turn of `request` answers: the one sent as it, and those steered into it. */
  apexMessagesAnsweredBy(request: string): ApexMessage[] {
    this.syncVersion()
    return this.sql("SELECT record FROM apex_messages WHERE (request = ? OR steered = ?) AND heard_at IS NULL ORDER BY at, request").all(request, request).map(apexMessage)
  }

  /** Keeps what the answering turn said, in one write: the message with its reply, the first one kept; undefined once it's settled. */
  keepApexReply(request: string, reply: NonNullable<ApexMessage["reply"]>): ApexMessage | undefined {
    return this.write(() => {
      const held = this.sql("SELECT record FROM apex_messages WHERE request = ? AND heard_at IS NULL").get(request)
      if (!held) return undefined
      const message = apexMessage(held)
      if (message.reply) return message
      const replied = ApexMessageSchema.parse({ ...message, reply })
      this.sql("UPDATE apex_messages SET record = ? WHERE request = ?").run(JSON.stringify(replied), request)
      return replied
    })
  }

  /** Messages to another Apex still owed a reply, or whose reply hasn't reached its sender's queue, oldest first: what a starting host takes up. */
  owedApexMessages(): ApexMessage[] {
    this.syncVersion()
    return this.sql("SELECT record FROM apex_messages WHERE heard_at IS NULL ORDER BY at, request").all().map(apexMessage)
  }

  /** Its reply reached its sender's queue, or it's owed none: it stays only as one the hour's limit counts. */
  settleApexMessage(request: string, at: number): void {
    this.write(() => this.sql("UPDATE apex_messages SET heard_at = ? WHERE request = ? AND heard_at IS NULL").run(at, request))
  }

  /** The person sent a handoff back (`ApexMessage.sentBack`), in one write: it's owed no reply now. The first one stays. */
  markApexSentBack(request: string, sentBack: NonNullable<ApexMessage["sentBack"]>): ApexMessage | undefined {
    return this.write(() => {
      const held = this.sql("SELECT record FROM apex_messages WHERE request = ?").get(request)
      if (!held) return undefined
      const message = apexMessage(held)
      if (message.sentBack) return message
      const marked = ApexMessageSchema.parse({ ...message, sentBack })
      this.sql("UPDATE apex_messages SET record = ?, heard_at = coalesce(heard_at, ?) WHERE request = ?").run(JSON.stringify(marked), sentBack.at, request)
      return marked
    })
  }

  /** A message that was never sent: it's owed nothing and counts for nothing. */
  dropApexMessage(request: string): void {
    this.write(() => this.sql("DELETE FROM apex_messages WHERE request = ?").run(request))
  }

  /** The person archived a Thread: no message it sent or was sent is owed a reply or counted. */
  dropApexMessagesOf(thread: string): void {
    this.write(() => this.sql("DELETE FROM apex_messages WHERE sender_thread = ? OR thread = ?").run(thread, thread))
  }

  /** Drops the settled messages sent by `counted`, which no limit counts any more, and those still owed a reply sent by `owed`. */
  pruneApexMessages(counted: number, owed: number): void {
    this.write(() => this.sql("DELETE FROM apex_messages WHERE at <= ? AND (heard_at IS NOT NULL OR at <= ?)").run(counted, owed))
  }

  /** A start can finish inline without ever creating a turn_waits row. Keep its identity independently. */
  waitStart(id: string) {
    this.syncVersion()
    const row = this.sql("SELECT digest, dispatched, jobs, answer FROM wait_starts WHERE id = ?").get(id)
    return row ? WaitStartSchema.parse(row) : undefined
  }

  /** Approval binds the intent but only dispatch consumes it. Two hosts cannot both win this write. */
  reserveWaitStart(id: string, digest: string, dispatch: boolean): boolean {
    return this.write(() => {
      this.sql("INSERT OR IGNORE INTO wait_starts (id, digest, dispatched) VALUES (?, ?, 0)").run(id, digest)
      if (!dispatch) return this.sql("SELECT 1 FROM wait_starts WHERE id = ? AND digest = ? AND dispatched = 0").get(id, digest) !== undefined
      return this.sql("UPDATE wait_starts SET dispatched = 1 WHERE id = ? AND digest = ? AND dispatched = 0").run(id, digest).changes === 1
    })
  }

  recordWaitJob(id: string, job: { job: string; device?: string }): void {
    this.write(() => this.sql("UPDATE wait_starts SET jobs = json_insert(jobs, '$[#]', json(?)) WHERE id = ?").run(JSON.stringify({ job: job.job, device: job.device }), id))
  }

  finishWaitStart(id: string, answer: { outcome: "already-done"; met: string[]; next: string }): void {
    this.write(() => this.sql("UPDATE wait_starts SET answer = ? WHERE id = ?").run(JSON.stringify(answer), id))
  }

  /**
   * Arms a turn's wait (`contracts/turn-waits.ts`), in one write: the same id again finds the one armed first
   * (`existed`), and a Thread's conversation holds one armed wait, so a newer one ends the one before it (`replaced`).
   */
  armTurnWait(input: TurnWait): { wait: TurnWait; replaced: TurnWait[]; existed: boolean } {
    const wait = TurnWaitSchema.parse(input)
    return this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(wait.id)
      if (held) return { wait: keptTurnWait(held), replaced: [], existed: true }
      const replaced = this.sql("SELECT record FROM turn_waits WHERE conversation = ? AND state = 'armed' ORDER BY at, id").all(wait.conversation)
        .map(keptTurnWait).map((before) => this.putTurnWait({ ...before, state: "cancelled", cancelled: { at: wait.createdAt, by: "replaced" } }))
      this.sql("INSERT INTO turn_waits (id, conversation, state, record, at, request, delivered_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)")
        .run(wait.id, wait.conversation, wait.state, JSON.stringify(wait), wait.createdAt)
      return { wait, replaced, existed: false }
    })
  }

  /** A turn's wait by its id, in whatever state. */
  turnWait(id: string): TurnWait | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
    return row ? keptTurnWait(row) : undefined
  }

  /** Every armed wait, oldest first: what a starting host watches again. */
  armedTurnWaits(): TurnWait[] {
    this.syncVersion()
    return this.sql("SELECT record FROM turn_waits WHERE state = 'armed' ORDER BY at, id").all().map(keptTurnWait)
  }

  /** A conversation's waits in every state, oldest first: what a move reads to tell the agent which of them it ended. */
  turnWaitsOf(conversation: string): TurnWait[] {
    this.syncVersion()
    return this.sql("SELECT record FROM turn_waits WHERE conversation = ? ORDER BY at, id").all(conversation).map(keptTurnWait)
  }

  /** The wait a conversation has armed, if it has one. */
  armedTurnWaitOf(conversation: string): TurnWait | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record FROM turn_waits WHERE conversation = ? AND state = 'armed' ORDER BY at DESC, id DESC").get(conversation)
    return row ? keptTurnWait(row) : undefined
  }

  /** Only the last wait the turn armed matters when recovering its end after Stop waiting. */
  stoppedWaitingFrom(conversation: string, request: string): boolean {
    this.syncVersion()
    const row = this.sql(`SELECT record FROM turn_waits
      WHERE conversation = ? AND json_extract(record, '$.originRequest') = ?
      ORDER BY rowid DESC LIMIT 1`).get(conversation, request)
    return Boolean(row && keptTurnWait(row).cancelled?.by === "person")
  }

  /** A wait can fire while its originating turn is still running. Its queued note still carries the work on. */
  turnWaitFrom(conversation: string, request: string): TurnWait | undefined {
    this.syncVersion()
    const row = this.sql(`SELECT record FROM turn_waits
      WHERE conversation = ? AND json_extract(record, '$.originRequest') = ?
      AND state IN ('armed', 'fired') AND json_extract(record, '$.cancelled') IS NULL
      ORDER BY rowid DESC LIMIT 1`).get(conversation, request)
    return row ? keptTurnWait(row) : undefined
  }

  /**
   * Keeps that one of an armed wait's items is met, the first time it is, so an `all` wait's progress survives a
   * restart; and when `fire` answers a firing for the wait as it now stands (the item completed it), claims it in the
   * same write, so no host stops between the two with a wait met and still armed.
   */
  noteTurnWaitMet(id: string, key: string, met: TurnWaitMet, fire?: (wait: TurnWait) => NonNullable<TurnWait["fired"]> | undefined): { wait: TurnWait | undefined; claimed: boolean } {
    return this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
      if (!held) return { wait: undefined, claimed: false }
      const before = keptTurnWait(held)
      if (before.state !== "armed") return { wait: before, claimed: false }
      const wait = before.met[key] === undefined ? { ...before, met: { ...before.met, [key]: met } } : before
      const fired = fire?.(wait)
      if (fired) return { wait: this.putTurnWait({ ...wait, state: "fired", fired }), claimed: true }
      return { wait: wait === before ? before : this.putTurnWait(wait), claimed: false }
    })
  }

  /** Claims a wait's one firing, in one write: only an armed wait fires, and only once (`claimed: false` after). */
  claimTurnWait(id: string, fired: NonNullable<TurnWait["fired"]>): { wait: TurnWait | undefined; claimed: boolean } {
    return this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
      if (!held) return { wait: undefined, claimed: false }
      const wait = keptTurnWait(held)
      if (wait.state !== "armed") return { wait, claimed: false }
      return { wait: this.putTurnWait({ ...wait, state: "fired", fired }), claimed: true }
    })
  }

  /** A fired wait's note reached its conversation's queue. */
  markTurnWaitDelivered(id: string, at: number): void {
    this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
      if (!held) return
      const wait = keptTurnWait(held)
      if (wait.state !== "fired" || wait.delivered || wait.cancelled) return
      this.putTurnWait({ ...wait, delivered: { at } })
    })
  }

  /**
   * Ends a wait that hasn't woken anyone: an armed one is cancelled; a fired one whose note hasn't gone is retired,
   * never sent (`ended: "retired"`); one delivered already, or ended before, is left as it is (`ended: undefined`).
   */
  cancelTurnWait(id: string, at: number, by: TurnWaitCancel): { wait: TurnWait | undefined; ended?: "cancelled" | "retired" } {
    return this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
      if (!held) return { wait: undefined }
      const wait = keptTurnWait(held)
      if (wait.cancelled || wait.delivered) return { wait }
      if (wait.state === "armed") return { wait: this.putTurnWait({ ...wait, state: "cancelled", cancelled: { at, by } }), ended: "cancelled" }
      return { wait: this.putTurnWait({ ...wait, cancelled: { at, by } }), ended: "retired" }
    })
  }

  /**
   * Arms again a wait a move ended (`cancelled.by: move`) that never fired, when the move didn't happen: the Thread
   * stayed, so what it waited on still matters here. Any other wait is left as it is (`rearmed: false`).
   */
  rearmTurnWait(id: string): { wait: TurnWait | undefined; rearmed: boolean } {
    return this.write(() => {
      const held = this.sql("SELECT record FROM turn_waits WHERE id = ?").get(id)
      if (!held) return { wait: undefined, rearmed: false }
      const wait = keptTurnWait(held)
      if (wait.state !== "cancelled" || wait.cancelled?.by !== "move" || wait.fired) return { wait, rearmed: false }
      const rearmed: TurnWait = { ...wait, state: "armed" }
      delete rearmed.cancelled
      return { wait: this.putTurnWait(rearmed), rearmed: true }
    })
  }

  /** Archive cancels both an armed wait and a fired note still owed to its conversation. */
  hasPendingTurnWait(conversation: string): boolean {
    this.syncVersion()
    return Boolean(this.sql(`SELECT 1 FROM turn_waits WHERE conversation = ? AND
      (state = 'armed' OR (state = 'fired' AND delivered_at IS NULL AND json_extract(record, '$.cancelled') IS NULL)) LIMIT 1`).get(conversation))
  }

  /** Waits fired and not yet delivered, oldest first: what a starting host sends once, under the request each kept. */
  undeliveredTurnWaits(): TurnWait[] {
    this.syncVersion()
    return this.sql("SELECT record FROM turn_waits WHERE state = 'fired' AND delivered_at IS NULL ORDER BY at, id").all()
      .map(keptTurnWait).filter((wait) => !wait.cancelled)
  }

  /** The wait whose note goes as `request`, for its handoff to read it again. */
  turnWaitOfRequest(request: string): TurnWait | undefined {
    this.syncVersion()
    const row = this.sql("SELECT record FROM turn_waits WHERE request = ?").get(request)
    return row ? keptTurnWait(row) : undefined
  }

  private putTurnWait(wait: TurnWait): TurnWait {
    const kept = TurnWaitSchema.parse(wait)
    // A cancelled fired wait counts as delivered for the unsent index: nothing will send it.
    const delivered = kept.delivered?.at ?? (kept.state === "fired" && kept.cancelled ? kept.cancelled.at : null)
    this.sql("UPDATE turn_waits SET state = ?, record = ?, request = ?, delivered_at = ? WHERE id = ?")
      .run(kept.state, JSON.stringify(kept), kept.fired?.request ?? null, delivered, kept.id)
    return kept
  }

  /** Spawns waiting for room in their places, oldest first. */
  queuedSpawns(): QueuedSpawn[] {
    this.syncVersion()
    // Read once a commit: every roster asked for reads them, and a Fin's every batch asks for its Apex's.
    const held = this.depth === 0 ? this.queuedSeen : undefined
    if (held && held.revision === this.revision) return [...held.spawns]
    // In the order they came: two spawns of one millisecond keep it.
    const spawns = this.sql(`SELECT op, tree, record, at, 0 AS away, rowid AS place FROM agent_spawns
      UNION ALL SELECT op, tree, record, at, 1 AS away, rowid AS place FROM agent_placings ORDER BY at, away, place`).all().map((row): QueuedSpawn => {
      const { op, tree, record, at, away } = QueuedSpawnRowSchema.parse(row)
      return { op, tree, record, at, ...(away === 1 && { away: true as const }) }
    })
    if (this.depth === 0) this.queuedSeen = { revision: this.revision, spawns }
    return [...spawns]
  }

  /** Holds a spawn for its tree's budget; a repeat of one held keeps its place. */
  queueSpawn(spawn: QueuedSpawn): void {
    this.write(() => this.sql(`INSERT OR IGNORE INTO ${spawn.away ? "agent_placings" : "agent_spawns"} (op, tree, record, at) VALUES (?, ?, ?, ?)`).run(spawn.op, spawn.tree, spawn.record, spawn.at))
  }

  /** Rewrites a held spawn's record in its place in line: one that couldn't start, kept until its Apex has heard why. */
  keepQueuedSpawn(op: string, record: string): void {
    this.write(() => {
      this.sql("UPDATE agent_spawns SET record = ? WHERE op = ?").run(record, op)
      this.sql("UPDATE agent_placings SET record = ? WHERE op = ?").run(record, op)
    })
  }

  unqueueSpawn(op: string): void {
    this.write(() => {
      this.sql("DELETE FROM agent_spawns WHERE op = ?").run(op)
      this.sql("DELETE FROM agent_placings WHERE op = ?").run(op)
    })
  }

  /**
   * Migration 6 from migration 5: each background agent becomes its Session's Thread's edge under the Thread of the
   * Session it worked for. Its Session is the one the catalog placed for its harness Session, placed here if it never
   * was. An ended one's end becomes its last report, already heard, so no parent wakes for history; a stopped one
   * closes its edge; one still running keeps being followed, by its pid and the exit file its run folder holds. One
   * #286 never matched to a Session can't be shown as a Thread and goes. Then the table goes. Once the store knows its
   * device, in one transaction keyed by each row's ID, so a second open finds nothing to move.
   */
  private migrateBackgroundAgents(): void {
    if (!this.sql("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'background_agents'").get()) return
    const counts = { edges: 0, ended: 0, running: 0, dropped: 0 }
    const actor: Actor = { kind: "service", name: "migration" }
    const now = this.now()
    const taken = new Map<string, Set<string>>()
    for (const row of this.sql("SELECT record FROM background_agents ORDER BY started_at, id").all()) {
      const parsed = LegacyBackgroundAgentSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      const agent = parsed.success ? parsed.data : undefined
      const parentSession = agent && this.canonical(agent.parent)
      if (!agent?.nativeId || !parentSession) {
        counts.dropped += 1
        continue
      }
      let session = this.nativeSession(agent.harness, agent.nativeId)
      if (!session) {
        session = this.mintSingleton("imported", null, actor)
        this.sql("INSERT OR IGNORE INTO sources (device_id, harness, key, session_id, first_seen_at) VALUES (?, ?, ?, ?, ?)").run(agent.device, agent.harness, agent.nativeId, session, now)
      }
      const child = this.placeSession(session).thread
      const parent = this.placeSession(parentSession).thread
      if (child === parent) {
        counts.dropped += 1
        continue
      }
      const names = taken.get(parent) ?? new Set(this.sql("SELECT name FROM thread_parents WHERE parent_thread = ?").all(parent).map((found) => z.object({ name: z.string() }).parse(found).name))
      taken.set(parent, names)
      const name = uniqueName(agent.title, names)
      names.add(name)
      const ended = agent.ended
      const edge: ThreadParent = {
        child,
        parent,
        parentSession: SessionIdSchema.parse(parentSession),
        name,
        role: "worker",
        origin: agent.origin,
        asked: { brief: { objective: agent.detail || agent.title || agent.harness }, harness: agent.harness, ...(agent.model && { model: agent.model }) },
        op: `migrated:${agent.id}`,
        startedBy: { kind: "agent", session: SessionIdSchema.parse(parentSession) },
        createdAt: agent.startedAt,
        ...(ended?.kind === "stopped" && { closedAt: ended.at }),
        run: {
          harness: agent.harness,
          nativeId: agent.nativeId,
          device: agent.device,
          ...(agent.process && { process: agent.process }),
          ...(agent.runDir && { runDir: agent.runDir }),
          startedAt: agent.startedAt,
          ...(ended && { ended }),
        },
      }
      const inserted = this.sql(`INSERT OR IGNORE INTO thread_parents (child_thread, parent_thread, name, op, run_harness, run_native_id, record, created_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(child, parent, name, edge.op, agent.harness, agent.nativeId, JSON.stringify(ThreadParentSchema.parse(edge)), edge.createdAt, edge.closedAt ?? null)
      if (!inserted.changes) {
        counts.dropped += 1
        continue
      }
      counts.edges += 1
      if (!ended) {
        counts.running += 1
        continue
      }
      counts.ended += 1
      if (ended.kind === "stopped") continue
      const report: Report = {
        id: `report:${child}:migrated`,
        child,
        status: ended.kind === "done" ? "done" : "failed",
        summary: ended.detail ?? (ended.kind === "unknown" ? "It ended without saying how it went (unknown)." : ended.kind === "done" ? "It finished." : "It failed."),
        implicit: true,
        ownerGeneration: 1,
        at: ended.at,
      }
      this.sql("INSERT OR IGNORE INTO thread_reports (id, child_thread, record, at, delivered_at) VALUES (?, ?, ?, ?, ?)").run(report.id, child, JSON.stringify(ReportSchema.parse(report)), report.at, now)
    }
    this.db.exec("DROP TABLE background_agents")
    hostLog("agents", "migrated background agents", counts)
  }

  /** The conversations that are `session`, following merges. */
  conversationsOf(session: string): string[] {
    this.syncVersion()
    return this.journalsOf(this.canonical(session) ?? session)
  }

  /** One Thread's group, following merges; undefined while it has one Session. */
  group(id: ThreadId): ThreadGroup | undefined {
    const thread = this.thread(id)
    if (!thread || thread.sessions.length < 2) return undefined
    return ThreadGroupSchema.parse({
      id: thread.id,
      sessions: thread.sessions.map((session) => {
        const row = this.sessionRow(session)
        const started = Boolean(this.sql("SELECT 1 AS found FROM journals WHERE session_id = ? UNION ALL SELECT 1 FROM sources WHERE session_id = ? LIMIT 1").get(session, session))
        return groupMember(session, row.origin, started, row.parent_session)
      }),
      ...(this.oneConversation && isApex(this.prepared, thread.id) && { live: liveSession(this.prepared, thread.id) }),
    })
  }

  /**
   * Record the checkout a Thread was started in; the first one recorded for
   * the Thread on this device stays. A checkout of a project folder holding
   * several repositories names each one's worktree in `repositories`.
   */
  attachWorktree(input: Omit<ThreadWorktree, "createdAt">, repositories: readonly WorktreeRepository[] = []): void {
    const thread = this.thread(input.thread)
    if (!thread) throw new Error("This Thread no longer exists")
    let added = false
    this.write(() => {
      added = this.sql("INSERT OR IGNORE INTO thread_worktrees (path, thread_id, device_id, repo_root, project, branch, base, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(input.path, thread.id, this.deviceId, input.repoRoot, input.project, input.branch, input.base, this.now()).changes > 0
      if (!added) return
      for (const repository of repositories)
        this.sql("INSERT OR IGNORE INTO thread_worktree_repositories (path, checkout, repo_root, base) VALUES (?, ?, ?, ?)").run(repository.path, input.path, repository.repoRoot, repository.base)
      // A Thread with a worktree of its own has left the place it shared, and whoever shared that place with it stays
      // where it was: neither resolves to the other's checkout from now on.
      this.sql("DELETE FROM thread_places WHERE thread_id = ? OR place_thread = ?").run(thread.id, thread.id)
    })
    if (added) this.worktreesMoved()
  }

  /**
   * A Thread's worktree moved onto a new branch where it is (`ThreadWorktreeService.switchBranch`): its branch, and the
   * commit each repository's new branch started at, keyed by the repository's worktree path (the checkout's own, alone).
   */
  rebranchWorktree(checkout: string, branch: string, bases: ReadonlyMap<string, string>): void {
    let changed = false
    this.write(() => {
      changed = this.sql("UPDATE thread_worktrees SET branch = ?, base = COALESCE(?, base) WHERE path = ? AND device_id = ?")
        .run(branch, bases.get(checkout) ?? null, checkout, this.deviceId).changes > 0
      if (!changed) return
      for (const [path, base] of bases) if (path !== checkout) this.sql("UPDATE thread_worktree_repositories SET base = ? WHERE path = ? AND checkout = ?").run(base, path, checkout)
    })
    if (changed) this.worktreesMoved()
  }

  /**
   * Points a worktree whose source checkout is gone at a live checkout of the same repository (`reanchorStranded`):
   * the checkout's own row names `repoRoot` and `project`, and each repository of a project checkout its new source.
   */
  reanchorWorktree(checkout: string, repoRoot: string, project: string, repositories: ReadonlyMap<string, string> = new Map()): void {
    let changed = false
    this.write(() => {
      changed = this.sql("UPDATE thread_worktrees SET repo_root = ?, project = ? WHERE path = ? AND device_id = ?").run(repoRoot, project, checkout, this.deviceId).changes > 0
      if (!changed) return
      for (const [path, source] of repositories)
        this.sql("UPDATE thread_worktree_repositories SET repo_root = ? WHERE path = ? AND checkout = ?").run(source, path, checkout)
    })
    if (changed) this.worktreesMoved()
  }

  /** Hears this device's worktrees change here (one added, moved home, forgotten); returns how to stop hearing. */
  onWorktrees(listener: () => void): () => void {
    this.worktreeListeners.add(listener)
    return () => this.worktreeListeners.delete(listener)
  }

  /**
   * Hears an edge committed here that changes what the Thread index reads of it: a new one (a Fin started here, or
   * placed here or elsewhere), one released, or one whose Fin moved to another place. The index reads the store again
   * for it, so a new Fin's row names its Apex, and one placed on another device that device and its conversation there,
   * as soon as it's written rather than at the index's next full reading. A Fin's steps, which change none of that,
   * say nothing.
   */
  onEdges(listener: () => void): () => void {
    this.edgeListeners.add(listener)
    return () => this.edgeListeners.delete(listener)
  }

  private worktreesMoved(): void {
    this.forgetWorktrees()
    this.worktreeFolders.clear()
    for (const listener of this.worktreeListeners) listener()
  }

  /**
   * A number that changes whenever this device's worktrees may have: one added, moved or forgotten here, or another
   * process's commit. What's worked out from `worktrees()` and kept is worked out again once it moves.
   */
  worktreesRevision(): number {
    this.syncVersion()
    return this.worktreesSeq
  }

  /**
   * This device's worktrees, each with the Thread it belongs to now. A
   * checkout of several repositories lists each one's worktree, with the
   * project folder as `project`.
   */
  worktrees(): ThreadWorktree[] {
    // Summaries ask repeatedly: only worktree/alias changes need these rows again, not report/title commits.
    this.syncVersion()
    const held = this.depth === 0 ? this.worktreesSeen : undefined
    const worktrees = held ?? this.readWorktrees()
    if (this.depth === 0) this.worktreesSeen = worktrees
    // Cache row inputs, not resolved aliases: a local merge can change the winner without changing these rows.
    return worktrees.map((worktree) => {
      const thread = this.thread(worktree.thread)?.id ?? worktree.thread
      return thread === worktree.thread ? worktree : { ...worktree, thread }
    })
  }

  private readWorktrees(): ThreadWorktree[] {
    const repositories = new Map<string, WorktreeRepository[]>()
    for (const found of this.sql("SELECT path, checkout, repo_root, base FROM thread_worktree_repositories ORDER BY path").all()) {
      const row = WorktreeRepositoryRowSchema.parse(found)
      repositories.set(row.checkout, [...repositories.get(row.checkout) ?? [], { path: row.path, repoRoot: row.repo_root, base: row.base }])
    }
    return this.sql("SELECT path, thread_id, repo_root, project, branch, base, created_at FROM thread_worktrees WHERE device_id = ? ORDER BY created_at")
      .all(this.deviceId)
      .flatMap((found) => {
        const row = WorktreeRowSchema.parse(found)
        const worktree: ThreadWorktree = {
          path: row.path,
          thread: ThreadIdSchema.parse(row.thread_id),
          repoRoot: row.repo_root,
          project: row.project,
          branch: row.branch,
          base: row.base,
          createdAt: row.created_at,
        }
        const inside = repositories.get(row.path)
        return inside ? inside.map((repository) => ({ ...worktree, ...repository })) : [worktree]
      })
  }

  /**
   * The Thread whose place `thread` works in: the owner of the worktree it shares (`thread_places`), following
   * merges, or itself. A worktree's row stays with its owner; every Thread in the place finds it here.
   */
  placeOf(thread: ThreadId): ThreadId {
    let current = this.thread(thread)?.id ?? thread
    for (let hops = 0; hops < 16; hops += 1) {
      const found = this.sql("SELECT place_thread FROM thread_places WHERE thread_id = ?").get(current)
      if (!found) return current
      const next = this.thread(ThreadIdSchema.parse(z.object({ place_thread: z.string() }).parse(found).place_thread))?.id
      if (!next || next === current) return current
      current = next
    }
    return current
  }

  /** A move transfers one Thread. Its checkout cannot also belong to another Thread, in either direction. */
  assertMovePlace(id: string, paths: readonly string[] = []): void {
    const thread = ThreadIdSchema.parse(id)
    const owner = this.placeOf(thread)
    // The stored owner may have since merged into this Thread. Follow its old ids too.
    const shared = this.sql(`WITH RECURSIVE owners(id) AS (
      SELECT ? UNION SELECT t.id FROM threads t JOIN owners o ON t.merged_into = o.id
    ) SELECT 1 FROM thread_places WHERE place_thread IN owners OR thread_id IN owners LIMIT 1`).get(owner)
    if (owner !== thread || shared) throw new SharedMovePlaceError()
    if (!paths.length) return
    // The asked folders are resolved once and each row's comes from `worktreeFolders`, so no row touches the disk.
    const asked = new Set(paths.map(path => realPath(path)))
    let own = 0
    let changed = false
    for (const row of this.worktrees()) {
      const named = asked.has(this.worktreeFolder(row.path))
      if (row.thread !== owner) changed ||= named
      else {
        own += 1
        changed ||= !named
      }
    }
    if (changed || (own > 0 && own !== paths.length))
      throw new Error("The Thread’s worktree changed. Continue on its current device and check its project before moving it.")
  }

  /** Serialize only the checkout write with making a sibling. An earlier sibling transaction must commit
   * before the check, and a later one checks this lock inside its own transaction. A crash drops the lock. */
  async writeMovePlace<T>(id: string, paths: readonly string[], write: () => Promise<T>): Promise<T> {
    const thread = ThreadIdSchema.parse(id)
    return withFileLock(this.placeLock(thread), async () => {
      this.write(() => this.assertMovePlace(thread, paths))
      return write()
    })
  }

  private placeLock(thread: ThreadId): string {
    return join(this.path + ".places", thread)
  }

  private checkPlaceChange(thread: string): void {
    const path = this.placeLock(this.placeOf(ThreadIdSchema.parse(thread)))
    if (!existsSync(path)) return
    try {
      withFileLockSync(path, () => {}, { waitMs: 0 })
    } catch (error) {
      if (error instanceof FileLockBusyError) throw new Error("This worktree is being updated. Try again when the update finishes.", { cause: error })
      throw error
    }
  }

  /** The Threads a split made, each with the Thread and Session it came from, for a window carrying what it kept by Thread. */
  threadSplits(): { thread: ThreadId; from: ThreadId; session: SessionId; fromTitle?: string }[] {
    return this.sql("SELECT thread_id, from_thread, session_id, from_title FROM thread_splits ORDER BY from_thread, position").all().map((row) => {
      const found = z.object({ thread_id: z.string(), from_thread: z.string(), session_id: z.string(), from_title: z.string().nullable() }).parse(row)
      return { thread: ThreadIdSchema.parse(found.thread_id), from: ThreadIdSchema.parse(found.from_thread), session: SessionIdSchema.parse(found.session_id), ...(found.from_title !== null && { fromTitle: found.from_title }) }
    })
  }

  /** A Thread of its own for a fork or a second conversation, in `source`'s place. */
  private mintBeside(source: string, why: "fork" | "new", origin: SessionOrigin, parent: string | null, actor: Actor, owner: ExecutionOwner = this.self, id?: SessionId): string {
    this.checkPlaceChange(source)
    const session = this.mintSession(origin, parent, actor, owner, id)
    const thread = randomUUID()
    this.sql("INSERT INTO threads (id, owner_id, created_at, created_by) VALUES (?, ?, ?, ?)").run(thread, this.localPrincipal, this.now(), JSON.stringify(actor))
    this.addMember(ThreadIdSchema.parse(thread), session, actor)
    // The place is its owner's; the Thread it was made from is kept apart, for its header to name.
    const from = this.thread(ThreadIdSchema.parse(source))?.id ?? source
    this.sql(`INSERT INTO thread_places (thread_id, place_thread, why, created_at, from_thread) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (thread_id) DO UPDATE SET place_thread = excluded.place_thread, why = excluded.why, created_at = excluded.created_at, from_thread = excluded.from_thread`)
      .run(thread, this.placeOf(ThreadIdSchema.parse(source)), why, this.now(), from)
    // Sharing a place changes whether its owner can move (`assertMovePlace`), as a worktree's change does.
    this.worktreesSeq += 1
    // Beside a Fin, it's a sibling under the same parent, never a Thread at the top of the rail.
    placeBesideFin(this.prepared, thread, source, actor, this.now())
    return session
  }

  /**
   * Binds a Thread's tree to a public API run's key (`thread_api_runs`): the run's own Thread, or a placed Fin's Apex's
   * on another device. The first binding stands; a later one changes nothing.
   */
  keepApiRun(thread: string, bound: ApiRunBound): void {
    const parsed = ApiRunBoundSchema.parse(bound)
    this.write(() => {
      this.sql("INSERT OR IGNORE INTO thread_api_runs (thread_id, record, created_at) VALUES (?, ?, ?)").run(thread, JSON.stringify(parsed), this.now())
    })
  }

  /** What binds this Thread itself, if it's an API run's or a placed Fin's Apex's; undefined for any other. */
  apiRun(thread: string): ApiRunBound | undefined {
    const row = this.sql("SELECT record FROM thread_api_runs WHERE thread_id = ?").get(thread)
    if (!row) return undefined
    // One this build can't read binds to nothing beyond here, never to nothing at all.
    let record: unknown
    try {
      record = JSON.parse(RecordRowSchema.parse(row).record)
    } catch {
      record = undefined
    }
    return ApiRunBoundSchema.safeParse(record).data ?? { key: "unread", name: "an API key", places: [] }
  }

  /** Record what Mako started a Thread for; the first purpose recorded for it stays. */
  markPurpose(thread: ThreadId, kind: ThreadPurposeKind, project: string): void {
    const current = this.thread(thread)
    if (!current) throw new Error("This Thread no longer exists")
    this.write(() => {
      this.sql("INSERT OR IGNORE INTO thread_purposes (thread_id, purpose, project, created_at) VALUES (?, ?, ?, ?)").run(current.id, kind, project, this.now())
    })
  }

  /**
   * Every Thread Mako started for a purpose this build knows, under the
   * Thread it belongs to now. Two that were merged keep the earlier purpose.
   */
  purposes(): ThreadPurpose[] {
    const found = new Map<string, ThreadPurpose>()
    for (const row of this.sql("SELECT thread_id, purpose, project, created_at FROM thread_purposes ORDER BY created_at").all()) {
      const parsed = PurposeRowSchema.parse(row)
      const kind = PurposeKindSchema.safeParse(parsed.purpose)
      const thread = this.thread(ThreadIdSchema.parse(parsed.thread_id))
      if (!kind.success || !thread || found.has(thread.id)) continue
      found.set(thread.id, { thread: thread.id, kind: kind.data, project: parsed.project, createdAt: parsed.created_at })
    }
    return [...found.values()]
  }

  /** An older host may have made the store opened by a read-only desk. */
  private markRows(): string {
    return this.writable || this.sql("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_tidy'").get()
      ? "SELECT m.*, t.record AS proposal FROM thread_marks m LEFT JOIN thread_tidy t ON t.thread_id = m.thread_id AND t.pending = 1"
      : "SELECT m.* FROM thread_marks m"
  }

  /** Every Thread the person marked, following merges into the Thread that stands. */
  marks(): ThreadMarkEntry[] {
    const found = new Map<string, ThreadMarkEntry>()
    for (const row of this.sql(this.markRows() + " ORDER BY updated_at").all()) {
      const parsed = MarkRowSchema.parse(row)
      const thread = this.thread(ThreadIdSchema.parse(parsed.thread_id))
      if (!thread || !thread.sessions.every(session => this.executionState(session).state === "here")) continue
      const entry = markEntry(thread.id, parsed)
      const tidy = proposed(row.proposal)
      if (tidy?.thread === thread.id && !entry.status && !entry.unreadAt) entry.tidy = tidy
      if (entry.tidy || entry.status !== null || entry.unreadAt !== null) found.set(thread.id, entry)
    }
    return [...found.values()]
  }

  /** Startup takes only explicit outstanding requests, never a sweep over workflow statuses. */
  doneRequests(): ThreadMarkEntry[] {
    const requests: ThreadMarkEntry[] = []
    for (const row of this.sql("SELECT thread_id, status, status_at, status_by, unread_at FROM thread_marks WHERE status = 'done' AND status_by GLOB 'person:*'").all()) {
      const mark = MarkRowSchema.parse(row)
      requests.push(markEntry(mark.thread_id, mark))
    }
    return requests
  }

  /** One Thread's marks, following merges; an entry of nulls when it has none. */
  markEntry(id: ThreadId): ThreadMarkEntry | undefined {
    const thread = this.thread(id)
    if (!thread || !thread.sessions.every(session => this.executionState(session).state === "here")) return undefined
    const row = this.sql(this.markRows() + " WHERE m.thread_id = ?").get(thread.id)
    const entry = row ? markEntry(thread.id, MarkRowSchema.parse(row)) : { thread: thread.id, status: null, statusAt: null, by: null, unreadAt: null }
    const tidy = proposed(row?.proposal)
    return tidy && !entry.status && !entry.unreadAt ? { ...entry, tidy } : entry
  }

  canSuggest(thread: ThreadId, stamp: string): boolean {
    return canSuggest(readTidy(text => this.sql(text), thread), stamp, this.now())
  }

  propose(thread: ThreadId, stamp: string, activity: number, reason: TidyProposal["reason"], notificationDelivery?: TidyProposal["notificationDelivery"]): ThreadMarkEntry | undefined {
    return this.write(() => {
      const mark = this.markEntry(thread)
      if (this.self.kind !== "device" || mark?.thread !== thread || mark.status || mark.unreadAt !== null ||
          !this.canSuggest(thread, stamp)) return
      const at = this.now()
      this.sql("INSERT OR IGNORE INTO thread_marks (thread_id, updated_at) VALUES (?, ?)").run(thread, at)
      const proposal = { id: randomUUID(), thread, activity, reason, createdAt: at, ...(notificationDelivery && { notificationDelivery }) }
      saveTidy(text => this.sql(text), { proposal, stamp, decision: "pending", doneAt: null, at })
      return { ...mark, tidy: proposal }
    })
  }

  reviewTidy(thread: ThreadId, review: TidyReview, operationId: string, current: () => string | undefined): ThreadMarkEntry {
    return this.write(() => {
      const actor = this.person()
      const sql = (text: string) => this.sql(text)
      this.receipt(operationId, "review-tidy", { thread, marks: review.action + ":" + review.id }, actor, () => {
        const before = this.markEntry(thread)
        if (this.self.kind !== "device" || before?.thread !== thread || before.unreadAt !== null ||
            (review.action === "undo" ? before.status !== "done" || before.by !== "person" : before.status !== null))
          throw new Error("This Thread changed. Review its status again.")
        const row = checkReview(readTidy(sql, thread), review, current(), before.statusAt)
        let doneAt = null
        if (review.action === "approve" || review.action === "undo") {
          const approve = review.action === "approve"
          const change: ThreadMarkChange = { status: approve ? "done" : null }
          const input = { thread, actor, operationId: randomUUID(), change, humanDone: approve }
          doneAt = this.markThread(input).statusAt
        }
        saveTidy(sql, { ...row, decision: review.action, at: this.now(), doneAt })
        return { thread, id: review.id, action: review.action, reason: row.proposal.reason }
      }, MarkReceipt)
      const entry = this.markEntry(thread)
      if (!entry) throw new Error("That Thread no longer exists")
      return entry
    })
  }

  private closeSuggestion(thread: ThreadId, reopen: boolean): void {
    const sql = (text: string) => this.sql(text)
    if (reopen) return saveTidy(sql, { thread, decision: "reopen", at: this.now() })
    const row = readTidy(sql, thread)
    if (row?.decision === "pending" || row?.decision === "approve")
      saveTidy(sql, { ...row, decision: row.decision === "approve" ? "reopen" : "dismiss", at: this.now() })
  }

  /** The person's change to a Thread's marks; a repeat of `operationId` changes nothing again. */
  markThread(input: { operationId: string; thread: ThreadId; change: ThreadMarkChange; humanDone?: boolean; actor: Actor }): ThreadMarkEntry {
    return this.write(() => {
      const explicit = input.humanDone && input.change.status === "done" && input.actor.kind === "person"
      const marked = this.receipt(input.operationId, "mark-thread", { thread: input.thread, ...(explicit && { humanDone: true }), marks: [input.change.status === undefined ? "" : `status:${input.change.status}`, input.change.unread === undefined ? "" : `unread:${input.change.unread}`].filter(Boolean).join(" ") }, input.actor, () => {
        const thread = this.thread(input.thread)
        if (!thread) throw new Error("That Thread no longer exists")
        // An old journal can survive a transfer or withdrawal. Its existence cannot authorize cleanup here.
        if (!thread.sessions.every(session => this.executionState(session).state === "here"))
          throw new Error("This Thread moved. Open it on its current computer to change its status.")
        const now = this.now()
        this.sql("INSERT OR IGNORE INTO thread_marks (thread_id, updated_at) VALUES (?, ?)").run(thread.id, now)
        if (input.change.status !== undefined || input.change.unread)
          this.closeSuggestion(thread.id, input.change.status !== undefined && input.change.status !== "done" && this.markEntry(thread.id)?.status === "done")
        if (input.change.status !== undefined)
          this.sql("UPDATE thread_marks SET status = ?, status_at = ?, status_by = ?, updated_at = ? WHERE thread_id = ?")
            .run(input.change.status, input.change.status === null ? null : now, input.change.status === null ? null : explicit ? `person:${randomUUID()}` : "person", now, thread.id)
        if (input.change.unread !== undefined)
          this.sql("UPDATE thread_marks SET unread_at = ?, updated_at = ? WHERE thread_id = ?").run(input.change.unread ? now : null, now, thread.id)
        return { thread: thread.id }
      }, MarkReceipt)
      const entry = this.markEntry(marked.thread)
      if (!entry) throw new Error("That Thread no longer exists")
      return entry
    })
  }

  /**
   * A Thread's pull request merged: it's Done, once per pull request (`pull`, its URL), so a person who moves it back
   * keeps their status through every later reading of the same merge. Undefined when nothing changed.
   */
  markPullMerged(id: ThreadId, pull: string): ThreadMarkEntry | undefined {
    return this.write(() => {
      const thread = this.thread(id)
      if (!thread) return undefined
      const now = this.now()
      this.sql("INSERT OR IGNORE INTO thread_marks (thread_id, updated_at) VALUES (?, ?)").run(thread.id, now)
      const changed = this.sql(`UPDATE thread_marks SET status = 'done', status_at = ?, status_by = 'pull', merged_pull = ?, updated_at = ?
        WHERE thread_id = ? AND merged_pull IS NOT ? AND status IS NOT 'done'`).run(now, pull, now, thread.id, pull)
      if (!changed.changes) {
        // Already Done (by the person, or an earlier merge): this pull request is counted all the same.
        this.sql("UPDATE thread_marks SET merged_pull = ? WHERE thread_id = ? AND merged_pull IS NOT ?").run(pull, thread.id, pull)
        return undefined
      }
      return this.markEntry(thread.id)
    })
  }

  /**
   * Work started in a Thread (`doneEndsAtWork`): a Done one isn't Done anymore, whoever marked it. Its status clears
   * rather than going back to the one before Done, which spoke of the work that finished (In review, mostly, for the
   * pull request that merged). The merge or the closings that marked it stay counted (`merged_pull`, `done_for`), so
   * reading them again marks nothing, and a new pull request merging marks it Done again. Undefined when it wasn't Done.
   */
  workStarted(id: ThreadId): ThreadMarkEntry | undefined {
    return this.write(() => {
      const thread = this.thread(id)
      if (!thread) return undefined
      const changed = this.sql("UPDATE thread_marks SET status = NULL, status_at = NULL, status_by = NULL, updated_at = ? WHERE thread_id = ? AND status = 'done'")
        .run(this.now(), thread.id)
      if (changed.changes) this.closeSuggestion(thread.id, true)
      else if (this.markEntry(thread.id)?.tidy) this.closeSuggestion(thread.id, false)
      else return
      return this.markEntry(thread.id)
    })
  }

  /**
   * Links a Thread to a GitHub issue; true when it wasn't linked before. A link kept from before keeps how it came to
   * be, and takes the issue's newer title.
   */
  linkIssue(id: ThreadId, link: { repository: string; number: number; title: string; url: string; how: IssueLinkHow; state?: "open" | "closed" }): boolean {
    return this.write(() => {
      const thread = this.thread(id)
      if (!thread) return false
      const made = this.sql(`INSERT OR IGNORE INTO thread_issues (thread_id, repository, number, name, title, url, how, state, linked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(thread.id, link.repository.toLowerCase(), link.number, link.repository, link.title, link.url, link.how, link.state ?? null, this.now())
      if (!made.changes) this.sql("UPDATE thread_issues SET title = ? WHERE thread_id = ? AND repository = ? AND number = ?").run(link.title, thread.id, link.repository.toLowerCase(), link.number)
      return made.changes > 0
    })
  }

  /** A Thread's link to an issue taken away; true when there was one. The issue itself is not changed. */
  unlinkIssue(id: ThreadId, repository: string, number: number): boolean {
    return this.write(() => {
      const thread = this.thread(id)
      return thread ? this.sql("DELETE FROM thread_issues WHERE thread_id = ? AND repository = ? AND number = ?").run(thread.id, repository.toLowerCase(), number).changes > 0 : false
    })
  }

  /** Every issue link, following merges into the Thread that stands, oldest first; a link to a Thread that's gone is passed over. */
  issueLinks(): ThreadIssueLink[] {
    return this.issueRows().flatMap(({ thread, row }) => [{
      thread,
      repository: row.name,
      number: row.number,
      title: row.title,
      url: row.url,
      how: linkHow(row.how),
      state: row.state === "open" || row.state === "closed" ? row.state : null,
      linkedAt: row.linked_at,
    } satisfies ThreadIssueLink])
  }

  /** The Threads linked to an issue, each once, the newest link first: what the issue's view lists. */
  issueThreads(repository: string, number: number): IssueThread[] {
    const found = new Map<ThreadId, IssueThread>()
    for (const { thread, row } of this.issueRows("WHERE repository = ? AND number = ?", repository.toLowerCase(), number).reverse()) {
      if (found.has(thread)) continue
      const title = this.thread(thread)?.title
      found.set(thread, {
        thread,
        ...(title && { title }),
        how: linkHow(row.how),
        linkedAt: row.linked_at,
        status: this.markEntry(thread)?.status ?? null,
      })
    }
    return [...found.values()]
  }

  private issueRows(where = "", ...args: (string | number)[]): { thread: ThreadId; row: IssueRow }[] {
    return this.sql(`SELECT * FROM thread_issues ${where} ORDER BY linked_at`).all(...args).flatMap((raw) => {
      const row = IssueRowSchema.parse(raw)
      const thread = this.thread(ThreadIdSchema.parse(row.thread_id))
      return thread ? [{ thread: thread.id, row }] : []
    })
  }

  /**
   * What GitHub said of an issue, for every Thread linked to it. A Thread whose linked issues are now all closed is
   * Done, once per closing (`done_for`): a person who moves it back keeps their status through every later reading of
   * the same closings, and an issue reopened and closed again marks it again. A Thread started from an issue already
   * closed isn't marked by that closing. The marks that changed.
   */
  issueRead(repository: string, number: number, reading: IssueReading): ThreadMarkEntry[] {
    return this.write(() => {
      const key = repository.toLowerCase()
      // A link first read closed, never seen open, was made to a closed issue: that closing marks nothing, a later one does.
      if (reading.state === "closed") this.sql("UPDATE thread_issues SET done_for = ? WHERE repository = ? AND number = ? AND (state IS NULL OR (state = 'closed' AND closed_at IS NULL))")
        .run(reading.closedAt ?? null, key, number)
      this.sql("UPDATE thread_issues SET state = ?, closed_at = ?, title = ?, url = ? WHERE repository = ? AND number = ?")
        .run(reading.state, reading.closedAt ?? null, reading.title, reading.url, key, number)
      if (reading.state !== "closed") return []
      const linked = new Set(this.issueRows("WHERE repository = ? AND number = ?", key, number).map(({ thread }) => thread))
      const byThread = new Map<ThreadId, IssueRow[]>()
      for (const { thread, row } of this.issueRows()) if (linked.has(thread)) byThread.set(thread, [...(byThread.get(thread) ?? []), row])
      const marks: ThreadMarkEntry[] = []
      const now = this.now()
      for (const [thread, rows] of byThread) {
        if (!rows.every((row) => row.state === "closed") || rows.every((row) => row.done_for === row.closed_at)) continue
        for (const row of rows) this.sql("UPDATE thread_issues SET done_for = closed_at WHERE thread_id = ? AND repository = ? AND number = ?").run(row.thread_id, row.repository, row.number)
        this.sql("INSERT OR IGNORE INTO thread_marks (thread_id, updated_at) VALUES (?, ?)").run(thread, now)
        const changed = this.sql("UPDATE thread_marks SET status = 'done', status_at = ?, status_by = 'issue', updated_at = ? WHERE thread_id = ? AND status IS NOT 'done'").run(now, now, thread)
        const entry = changed.changes ? this.markEntry(thread) : undefined
        if (entry) marks.push(entry)
      }
      return marks
    })
  }

  /** Every deliberate Apex's profile; a row a newer build wrote that this one can't read is passed over. */
  apexes(): ApexProfile[] {
    return this.sql("SELECT record FROM apexes ORDER BY updated_at").all().flatMap((row) => {
      const parsed = ApexProfileSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      return parsed.success ? [parsed.data] : []
    })
  }

  apex(thread: string): ApexProfile | undefined {
    const row = this.sql("SELECT record FROM apexes WHERE thread_id = ?").get(thread)
    return row ? ApexProfileSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record)).data : undefined
  }

  /**
   * The Fins' defaults an earlier build kept on an Apex's row, which a migration reads once: undefined when it has
   * none, an empty set when it has some this build can't read (they're dropped all the same).
   */
  retiredFins(thread: string): RetiredFins | undefined {
    const row = this.sql("SELECT record FROM apexes WHERE thread_id = ?").get(thread)
    const fins = row ? LooseRecordSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record)).data?.fins : undefined
    return fins === undefined ? undefined : RetiredFinsSchema.safeParse(fins).data ?? {}
  }

  /** Keeps an Apex's profile, over the fields a newer build added to the row it replaces. */
  keepApex(profile: ApexProfile): ApexProfile {
    const parsed = ApexProfileSchema.parse(profile)
    return this.write(() => {
      if (!this.sql("SELECT id FROM threads WHERE id = ?").get(parsed.thread)) throw new Error("That Thread isn't in the Thread store")
      const kept = this.sql("SELECT record FROM apexes WHERE thread_id = ?").get(parsed.thread)
      const before = kept ? LooseRecordSchema.safeParse(JSON.parse(RecordRowSchema.parse(kept).record)).data : undefined
      // Only what this build doesn't know stays from the row before: a field it knows and left out is cleared.
      const added = before ? Object.fromEntries(Object.entries(before).filter(([key]) => !APEX_FIELDS.has(key) && !RETIRED_APEX_FIELDS.has(key))) : undefined
      const record = JSON.stringify({ ...added, ...parsed })
      this.sql(`INSERT INTO apexes (thread_id, record, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (thread_id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`).run(parsed.thread, record, this.now())
      return parsed
    })
  }

  /**
   * Back to a Thread: its profile goes; its history, its Fins and its files stay. A plain Thread is one conversation
   * (`oneConversation`), so an Apex that held several gives each earlier one a Thread of its own beside it, and its
   * newest keeps the Thread and every Fin (`splitApex`).
   */
  dropApex(thread: string): boolean {
    return this.write(() => {
      const dropped = this.sql("DELETE FROM apexes WHERE thread_id = ?").run(thread).changes > 0
      if (dropped && this.oneConversation) {
        this.checkPlaceChange(thread)
        const made = splitApex(this.prepared, thread, this.now())
        if (made.length) hostLog("threads", "an Apex made a Thread again keeps its newest conversation; its earlier ones are Threads beside it", { thread, made: made.length })
      }
      return dropped
    })
  }

  /** The conversation that speaks for a Thread and leads its Fins: its newest Session (`liveSession`). */
  liveSession(thread: string): SessionId | undefined {
    this.syncVersion()
    const id = this.thread(ThreadIdSchema.parse(thread))?.id
    const live = id ? liveSession(this.prepared, id) : undefined
    return live ? SessionIdSchema.parse(live) : undefined
  }

  /**
   * Where a Thread came from, for its header: the Thread it was forked from (its Session's parent's Thread), the one it
   * was split from, or the one beside which it was opened. Undefined for a Thread that started on its own.
   */
  threadOrigin(thread: ThreadId): ThreadOrigin | undefined {
    const record = this.thread(thread)
    if (!record) return undefined
    const placed = this.sql("SELECT why, place_thread, from_thread FROM thread_places WHERE thread_id = ?").get(record.id)
    const split = this.sql("SELECT from_thread, from_title FROM thread_splits WHERE thread_id = ?").get(record.id)
    const session = record.sessions[0]
    const parent = session ? this.sessionRow(session).parent_session : null
    const forked = parent ? this.placeSession(parent).thread : undefined
    if (forked && forked !== record.id) {
      const origin: ThreadOrigin = { thread: record.id, why: "fork", from: forked }
      if (!this.thread(forked)) origin.gone = true
      return origin
    }
    if (split) {
      const row = SplitOriginRowSchema.parse(split)
      const named = ThreadIdSchema.parse(row.from_thread)
      const origin: ThreadOrigin = { thread: record.id, why: "split", from: this.thread(named)?.id ?? named }
      if (row.from_title !== null) origin.fromTitle = row.from_title
      return origin
    }
    if (!placed) return undefined
    const row = PlaceOriginRowSchema.parse(placed)
    // The Thread `+` was pressed on, which may be one beside the owner; a row from before that was kept, or one whose
    // source is gone, names the place's owner.
    const source = row.from_thread ? this.thread(ThreadIdSchema.parse(row.from_thread))?.id : undefined
    return { thread: record.id, why: row.why === "fork" ? "fork" : "new", from: source ?? this.placeOf(ThreadIdSchema.parse(row.place_thread)) }
  }

  /**
   * A Thread the person moved into an Apex goes back to being a Thread of its own (`origin: attached`, or a terminal's
   * session they filed there, `linked` by the person), or a Fin of other origins `also` names lets go: one handed to
   * another Apex (`started`), or one the person takes out of its Apex (`started`, `linked`). Its edge goes, its reports
   * stay. A `discovered` run is its Apex's own process and never goes. Nothing else removes an edge.
   */
  releaseEdge(child: string, also: readonly Exclude<ThreadParent["origin"], "discovered">[] = []): ThreadParent | undefined {
    return this.write(() => {
      const kept = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(child)
      const edge = kept ? ThreadParentSchema.safeParse(JSON.parse(RecordRowSchema.parse(kept).record)).data : undefined
      const filed = edge?.origin === "linked" && edge.startedBy.kind === "person"
      if (!edge || (edge.origin !== "attached" && !filed && !also.some((origin) => origin === edge.origin))) return undefined
      this.sql("DELETE FROM thread_parents WHERE child_thread = ?").run(child)
      this.edgesMoved = true
      return edge
    })
  }

  /** Whether this message was counted already, and what its sender sent that sibling in the window but answers (`newPeerSends`). */
  finSendsSince(input: { request: string; sender: string; thread: string; at: number; since: number }): { existed: boolean; recent: number[]; answers: boolean } {
    return this.write(() => {
      this.sql("DELETE FROM fin_messages WHERE at < ?").run(input.since - 24 * 60 * 60_000)
      const existed = Boolean(this.sql("SELECT request FROM fin_messages WHERE request = ?").get(input.request))
      const messages = this.sql("SELECT sender_thread = ? AS mine, at FROM fin_messages WHERE (sender_thread = ? AND thread = ?) OR (sender_thread = ? AND thread = ?) ORDER BY at, rowid").all(input.sender, input.sender, input.thread, input.thread, input.sender)
        .map((row) => PeerSendRowSchema.parse(row))
      return { existed, ...newPeerSends(messages.map(({ mine, at }) => ({ mine: mine === 1, at })), input.since) }
    })
  }

  addFinMessage(input: { request: string; sender: string; thread: string; at: number }): void {
    this.write(() => {
      this.sql("INSERT INTO fin_messages (request, sender_thread, thread, at) VALUES (?, ?, ?, ?) ON CONFLICT (request) DO NOTHING").run(input.request, input.sender, input.thread, input.at)
    })
  }

  /**
   * Each of these Threads' marks, as a report of many reads them (`marksOf`): one read of the marks table, which holds
   * only the Threads the person marked, never a lookup per Thread.
   */
  marksOf(ids: Iterable<ThreadId>): Map<ThreadId, ThreadMarkEntry> {
    const wanted = new Set(ids)
    const marks = new Map<ThreadId, ThreadMarkEntry>()
    if (!wanted.size) return marks
    for (const entry of this.marks()) {
      const id = ThreadIdSchema.parse(entry.thread)
      if (wanted.has(id)) marks.set(id, entry)
    }
    return marks
  }

  /** An app's values on this device, marked as used now. */
  useEnvironment(app: AppKey): ThreadEnvironmentValues | undefined {
    return this.write(() => {
      this.sql("UPDATE app_environments SET used_at = ? WHERE app = ? AND device_id = ?").run(this.now(), app, this.deviceId)
      return this.environmentRow(app)
    })
  }

  /** An app's values on this device, without marking them used, for a view. */
  environment(app: AppKey): ThreadEnvironmentValues | undefined {
    return this.environmentRow(app)
  }

  /** Every value held on this device, least recently used first. */
  heldEnvironments(): ThreadEnvironmentValues[] {
    return this.sql("SELECT app, host, port, used_at FROM app_environments WHERE device_id = ? ORDER BY used_at, app")
      .all(this.deviceId)
      .map((found) => environmentValues(EnvironmentRowSchema.parse(found)))
  }

  /**
   * Hold `host` and `port` for an app, first giving up `reclaim`'s values if
   * named. An app that already has values keeps them. Undefined when another
   * host took the name or the port first; choose again.
   */
  claimEnvironment(input: { app: AppKey; host: string; port: number; reclaim?: AppKey }): ThreadEnvironmentValues | undefined {
    try {
      return this.write(() => {
        const held = this.environmentRow(input.app)
        if (held) return held
        if (input.reclaim) this.sql("DELETE FROM app_environments WHERE app = ? AND device_id = ?").run(input.reclaim, this.deviceId)
        const inserted = this.sql("INSERT OR IGNORE INTO app_environments (app, device_id, host, port, created_at, used_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(input.app, this.deviceId, input.host, input.port, this.now(), this.now())
        // Rolls back the reclaim too: its app keeps its values when this claim fails.
        if (!inserted.changes) throw new EnvironmentTaken()
        return this.environmentRow(input.app)
      })
    } catch (error) {
      if (error instanceof EnvironmentTaken) return undefined
      throw error
    }
  }

  private environmentRow(app: AppKey): ThreadEnvironmentValues | undefined {
    const found = this.sql("SELECT app, host, port, used_at FROM app_environments WHERE app = ? AND device_id = ?").get(app, this.deviceId)
    return found ? environmentValues(EnvironmentRowSchema.parse(found)) : undefined
  }

  /** Keeps what a worktree was as it's retired from under a finished Fin, so it can be made again; one kept for its path stands. */
  retireWorktree(input: RetiredWorktree): void {
    const retired = RetiredWorktreeSchema.parse(input)
    this.write(() => {
      this.sql("INSERT OR IGNORE INTO retired_worktrees (path, thread_id, device_id, record, at) VALUES (?, ?, ?, ?, ?)")
        .run(retired.path, retired.thread, this.deviceId, JSON.stringify(retired), retired.at)
    })
  }

  /** This device's retired worktrees, oldest first; a build from before the table has none. */
  retiredWorktrees(): RetiredWorktree[] {
    this.syncVersion()
    if (!this.sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'retired_worktrees'").get()) return []
    return this.sql("SELECT record FROM retired_worktrees WHERE device_id = ? ORDER BY at, path").all(this.deviceId).flatMap((row) => {
      const parsed = RetiredWorktreeSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      return parsed.success ? [parsed.data] : []
    })
  }

  /** A retired worktree was made again, or never will be: its record goes. */
  forgetRetiredWorktree(path: string): void {
    this.write(() => {
      this.sql("DELETE FROM retired_worktrees WHERE path = ? AND device_id = ?").run(path, this.deviceId)
    })
  }

  /** Forget a worktree; a checkout of several repositories goes with the last of its worktrees, or at once by its own folder. */
  detachWorktree(path: string): void {
    this.write(() => {
      const found = this.sql("SELECT checkout FROM thread_worktree_repositories WHERE path = ?").get(path)
      const checkout = found ? z.object({ checkout: z.string() }).parse(found).checkout : path
      const owner = this.sql("SELECT thread_id FROM thread_worktrees WHERE path = ? AND device_id = ?").get(checkout, this.deviceId)
      if (owner) this.checkPlaceChange(MembershipRowSchema.parse(owner).thread_id)
      this.sql("DELETE FROM thread_worktree_repositories WHERE path = ?").run(path)
      if (checkout !== path && this.sql("SELECT 1 AS found FROM thread_worktree_repositories WHERE checkout = ? LIMIT 1").get(checkout)) return
      this.sql("DELETE FROM thread_worktree_repositories WHERE checkout = ?").run(checkout)
      this.sql("DELETE FROM thread_worktrees WHERE path = ? AND device_id = ?").run(checkout, this.deviceId)
      // The place is gone: a Thread that shared it doesn't inherit the owner's next worktree.
      if (owner && !this.sql("SELECT 1 AS found FROM thread_worktrees WHERE thread_id = ?").get(MembershipRowSchema.parse(owner).thread_id))
        this.sql("DELETE FROM thread_places WHERE place_thread = ?").run(MembershipRowSchema.parse(owner).thread_id)
    })
    this.worktreesMoved()
  }

  /**
   * Resolve catalog rows, minting a Session and a singleton Thread for any
   * native session seen for the first time. Rows whose path a journal or
   * earlier row recorded go first, so an alias in the same batch finds the
   * identity its sibling registered.
   */
  resolveRefs(refs: readonly SourceRef[], actor: Actor): Map<string, ThreadPlacement> {
    this.syncVersion()
    const located = refs.map((ref) => ({ ref, path: this.realPath(ref.path) }))
    if (!this.writable) return this.readBack(refs, this.recordedPlacements(located), false)
    // A row placed before, whose records all name one Session, is read and not written (`settledSession`): as a host
    // starts, every row of the catalog is one, and a write for each batch of them threw away every cache the store
    // keeps (the Threads' groups read again after each, 60 to 200 ms apiece).
    const placed = new Map<string, ThreadPlacement>()
    const unsettled = located.filter((entry) => {
      const session = this.settledSession({ ...entry.ref, path: entry.path })
      if (session) placed.set(entry.ref.path, this.placeSession(session))
      return !session
    })
    if (unsettled.length) {
      const written = this.write(() => {
        const known = unsettled.filter((entry) => this.locator(entry.path))
        const unknown = parentsFirst(unsettled.filter((entry) => !this.locator(entry.path)))
        const result = new Map<string, ThreadPlacement>()
        for (const entry of [...known, ...unknown])
          result.set(entry.ref.path, this.placeSession(this.resolveOne({ ...entry.ref, path: entry.path }, actor)))
        return result
      })
      for (const [path, found] of written) placed.set(path, found)
    }
    return this.readBack(refs, placed, unsettled.length > 0)
  }

  /**
   * The Session a catalog row's records all name, when resolving it would write nothing (`resolveOne`): its path and
   * its identity recorded, no other Session claiming it, and no harness fork to join its parent's Thread. Undefined for
   * a row that would be written.
   */
  private settledSession(ref: SourceRef): string | undefined {
    if (ref.parentNativeId) return undefined
    const { located, byPath, bySource, claimed } = this.recorded(ref)
    if (!located || !bySource) return undefined
    if ((byPath && byPath !== bySource) || (claimed && claimed !== bySource)) return undefined
    return bySource
  }

  /** `placed` as each row's Session stands after the last write (`written`), each remembered. */
  private readBack(refs: readonly SourceRef[], placed: Map<string, ThreadPlacement>, written = true): Map<string, ThreadPlacement> {
    // A later row in the batch can merge an earlier row's Session, so every
    // row is read back after the last write.
    for (const ref of refs) {
      const session = placed.get(ref.path)?.session
      const current = session && (written ? this.sessionPlacement(session) : placed.get(ref.path))
      if (!current) continue
      placed.set(ref.path, current)
      this.remember(placementKey(ref), current)
    }
    return placed
  }

  /** A startup preview may show known rows but must never create a Session or merge two on stale evidence. */
  savedPlacements(refs: readonly SourceRef[]): Map<string, ThreadPlacement> {
    this.syncVersion()
    return this.recordedPlacements(refs.map((ref) => ({ ref, path: this.realPath(ref.path) })))
  }

  /** The Thread a catalog row's session is in, read without placing it: undefined for a row never placed. */
  placedThread(ref: SourceRef): ThreadId | undefined {
    try {
      return this.savedPlacements([ref]).get(ref.path)?.thread
    } catch {
      return undefined
    }
  }

  /** Rows another host placed, without placing the rest. */
  private recordedPlacements(located: readonly { ref: SourceRef; path: string }[]): Map<string, ThreadPlacement> {
    const placed = new Map<string, ThreadPlacement>()
    for (const entry of located) {
      const { bySource, byPath, claimed } = this.recorded({ ...entry.ref, path: entry.path })
      const session = bySource ?? byPath ?? claimed
      if (session) placed.set(entry.ref.path, this.placeSession(session))
    }
    return placed
  }

  /**
   * A served row's placement, answered from memory after the first time.
   * A commit that changes a Session's Thread, from any host, forgets that
   * Session's rows only.
   */
  place(ref: SourceRef, actor: Actor): ThreadPlacement {
    const placed = this.placeMany([ref], actor).get(ref.path)
    if (!placed) throw new Error("The Thread store did not place a catalog row")
    return placed
  }

  /**
   * Rows served together, checked against other hosts' commits once. Only
   * rows never placed, or whose Session changed Thread, touch the database,
   * in transactions of `PLACE_BATCH` rows, parents before their forks. When
   * a batch fails, the rows placed so far are still returned; the rest are
   * placed the next time they're served.
   */
  placeMany(refs: readonly SourceRef[], actor: Actor): Map<string, ThreadPlacement> {
    this.syncVersion()
    const placed = new Map<string, ThreadPlacement>()
    const missing: SourceRef[] = []
    for (const ref of refs) {
      const cached = this.placements.get(placementKey(ref))
      if (cached) placed.set(ref.path, cached)
      else missing.push(ref)
    }
    const ordered = parentsFirst(missing.map((ref) => ({ ref }))).map(({ ref }) => ref)
    for (let start = 0; start < ordered.length; start += PLACE_BATCH) {
      try {
        for (const [path, found] of this.resolveRefs(ordered.slice(start, start + PLACE_BATCH), actor)) placed.set(path, found)
      } catch (error) {
        if (!placed.size) throw error
        hostWarn("threads", "some rows were served without their Thread", { unplaced: ordered.length - start, error: error instanceof Error ? error.message : String(error) })
        break
      }
    }
    return placed
  }

  /**
   * `placeMany` for a whole catalog at once, whose placements nobody waits on: the same batches, parents before their
   * forks, with the loop turning between them. Placed in one go, a catalog of 5,336 rows held the loop 460 ms as the
   * host started. A row served meanwhile is placed as it's served; one already placed by then is skipped here.
   */
  async placeAll(refs: readonly SourceRef[], actor: Actor): Promise<number> {
    this.syncVersion()
    const ordered = parentsFirst(refs.filter((ref) => !this.placements.has(placementKey(ref))).map((ref) => ({ ref }))).map(({ ref }) => ref)
    let placed = 0
    let size = PLACE_FIRST_SLICE
    for (let start = 0; start < ordered.length;) {
      const batch = ordered.slice(start, start + size).filter((ref) => !this.placements.has(placementKey(ref)))
      start += size
      if (batch.length) {
        const began = performance.now()
        placed += this.resolveRefs(batch, actor).size
        const took = performance.now() - began
        size = Math.max(5, Math.min(500, Math.round(batch.length * PLACE_SLICE_MS / Math.max(took, 0.5))))
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    return placed
  }

  /** The placements of `refs` this store holds in memory already, by path; reads and writes nothing. */
  placedAlready(refs: readonly SourceRef[]): Map<string, ThreadPlacement> {
    this.syncVersion()
    const placed = new Map<string, ThreadPlacement>()
    for (const ref of refs) {
      const cached = this.placements.get(placementKey(ref))
      if (cached) placed.set(ref.path, cached)
    }
    return placed
  }

  /**
   * Sessions whose Thread another host changed since the last call, or
   * `"all"` when this host fell further behind than the change log keeps.
   * Reads `PRAGMA data_version`, which costs a look at shared memory.
   */
  takeExternalChanges(): SessionId[] | "all" | undefined {
    this.syncVersion()
    if (this.externalAll) {
      this.externalAll = false
      this.external.clear()
      return "all"
    }
    if (!this.external.size) return undefined
    const sessions = [...this.external].map((session) => SessionIdSchema.parse(session))
    this.external.clear()
    return sessions
  }

  /** Where a Session belongs now, following merges. */
  sessionPlacement(session: SessionId): ThreadPlacement | undefined {
    const current = this.canonical(session)
    return current ? this.placeSession(current) : undefined
  }

  thread(id: ThreadId): ThreadRecord | undefined {
    if (this.depth > 0) return this.readThread(id)
    this.syncVersion()
    const known = this.threadsSeen.get(id)
    if (known !== undefined) return known ?? undefined
    const read = this.readThread(id)
    this.threadsSeen.set(id, read ?? null)
    return read
  }

  /**
   * The person's Threads by handle (`ThreadHandles`), up to date: the Threads made since it last looked are read by
   * their place in the table and added, once per commit this store sees, so a lookup between commits reads nothing.
   * The first look hashes every Thread, 5,300 of them in 25 ms; none is hashed again.
   */
  private handles(): ThreadHandles {
    this.syncVersion()
    if (this.handlesRevision === this.revision && this.depth === 0) return this.handlesKept
    const rows = this.sql("SELECT rowid AS place, id FROM threads WHERE rowid > ? ORDER BY rowid").all(this.handlesPlace).map((row) => ThreadPlaceRowSchema.parse(row))
    this.handlesKept.add(rows.map((row) => row.id))
    // Inside a write its place stays: a row rolled back gives its place to the next Thread, which is then read.
    if (this.depth > 0) return this.handlesKept
    this.handlesPlace = rows.at(-1)?.place ?? this.handlesPlace
    this.handlesRevision = this.revision
    return this.handlesKept
  }

  /** The Thread an ID names now, following merges, for the handles' index. */
  private readonly currentThread = (id: string): string | undefined => {
    const parsed = ThreadIdSchema.safeParse(id)
    return parsed.success ? this.thread(parsed.data)?.id : undefined
  }

  /**
   * The Thread a typed handle names (`handleCode`: with or without its word, in any case, three characters of its code
   * or more), several when they share what was typed, or undefined when `typed` isn't a handle.
   */
  threadByHandle(typed: string): HandleFound | undefined {
    return this.handles().find(typed, this.currentThread)
  }

  /** The fewest characters of a Thread's code that name it alone among the person's Threads (`ThreadHandles.length`). */
  handleLength(thread: string): number {
    return this.handles().length(thread, this.currentThread)
  }

  private readThread(id: ThreadId): ThreadRecord | undefined {
    let current: string | null = id
    for (let hops = 0; current && hops < 64; hops += 1) {
      const found = this.sql(`SELECT id, owner_id, title, title_source, revision, merged_into FROM (${NAMED_THREADS}) WHERE id = ?`).get(current)
      if (!found) return undefined
      const row = ThreadRowSchema.parse(found)
      if (row.merged_into) { current = row.merged_into; continue }
      const sessions = this.sql("SELECT session_id FROM memberships WHERE thread_id = ? ORDER BY position, session_id").all(row.id)
        .map((member) => SessionIdSchema.parse(SessionRowSchema.parse(member).session_id))
      return {
        id: ThreadIdSchema.parse(row.id),
        owner: PrincipalIdSchema.parse(row.owner_id),
        title: row.title ?? undefined,
        titleSource: row.title_source ?? undefined,
        revision: row.revision,
        sessions,
      }
    }
    return undefined
  }

  /**
   * What a Session holds: its journals, oldest first, and the native
   * sessions this device's catalog placed in it, by path. A Session with a
   * journal is that conversation; one without is a native session alone.
   */
  sessionContents(session: SessionId) {
    const natives = this.sql("SELECT path, harness FROM locators WHERE device_id = ? AND session_id = ? AND origin = 'catalog' ORDER BY path")
      .all(this.deviceId, session)
      .map((row) => LocatorPathRowSchema.parse(row))
    return { conversations: this.journalsOf(session), natives }
  }

  /** Keep a sibling's shared place and an Apex's Fin handover provisional until the first journal is written. */
  startBeside(source: { thread: string; session: string; generation: number }, facts: JournalFacts, creator: string | undefined, commit: () => void): ThreadId {
    return this.write(() => {
      const session = SessionIdSchema.parse(source.session)
      const placed = this.sessionPlacement(session)
      const execution = this.execution(session)
      if (placed?.session !== session || placed.thread !== source.thread || execution?.state !== "here" || execution.generation !== source.generation)
        throw new Error("The Thread moved. Reopen it before starting another conversation.")
      if (creator && !this.publication(creator).sessions.has(session)) throw new Error("Reopen this Thread on its account.")
      if (!facts.session || this.sessionPlacement(facts.session) || this.journalPlacement(facts.conversationId))
        throw new Error("This conversation already exists. Open it again.")
      const actor = this.person()
      const tab = this.createSession({ operationId: facts.conversationId, thread: placed.thread, session: facts.session, actor, creator })
      const registered = this.registerJournal(facts, actor, creator)
      if (registered.session !== facts.session || registered.thread !== tab.thread) throw new Error("Reopen the Thread before starting another conversation.")
      commit()
      return registered.thread
    })
  }

  /**
   * A new, empty Session in an existing Thread: the `+` tab. It exists before
   * anything is sent so its draft and chips have an identity; its first
   * journal registers into it by ID.
   */
  createSession(input: { operationId: string; thread: ThreadId; actor: Actor; session?: SessionId; creator?: string }): ThreadPlacement {
    const content: OperationContent = input.session ? { thread: input.thread, session: input.session } : { thread: input.thread }
    return this.write(() => this.receipt(input.operationId, "create-session", content, input.actor, () => {
      const thread = this.thread(input.thread)
      if (!thread) throw new Error("That Thread no longer exists")
      // A Thread that runs elsewhere (moved to the cloud) gains its new Session there, under the same owner; one that is
      // moving gains none until the move ends.
      const away = this.awayOwner(thread.sessions)
      // A Thread that runs elsewhere stays whole: the machine running it is told of its new Session in that same Thread,
      // and a Thread minted beside it here would be one it never heard of.
      const apex = isApex(this.prepared, thread.id)
      // Check before adding an empty member, which withholds the group until its first journal arrives.
      const local = sameOwner(away, this.self)
      const creator = local && input.creator && this.publication(input.creator).threads.has(thread.id) ? input.creator : undefined
      const beside = this.oneConversation && local && !apex
      const session = beside
        ? this.mintBeside(thread.id, "new", "new", null, input.actor, away, input.session)
        : this.mintSession("new", null, input.actor, away, input.session)
      if (!beside) {
        this.addMember(thread.id, session, input.actor)
        // An Apex started afresh: its new conversation leads every Fin, and its earlier ones are history.
        if (this.oneConversation && apex) handTree(this.prepared, thread.id, session)
        this.sql("UPDATE threads SET revision = revision + 1 WHERE id = ?").run(thread.id)
      }
      const placed = this.placeSession(session)
      if (creator) this.sql("INSERT INTO session_reservations VALUES (?, ?, ?)").run(session, placed.thread, creator)
      return placed
    }, PlacementSchema))
  }

  private bumpRevisions(threads: readonly ThreadId[]): void {
    this.sql(`UPDATE threads SET revision = revision + 1 WHERE id IN (${threads.map(() => "?").join(", ")})`).run(...threads)
  }

  /**
   * The person's name for the Thread as a whole: the rail shows it, and
   * each Session keeps its own title on its tab. `original` is the name the
   * row showed, kept if the Thread had none recorded. It replaces a title
   * Mako generated, and no model is asked for this Thread's title again,
   * whatever one is being asked now and even once the name is dropped.
   */
  renameThread(input: { operationId: string; thread: ThreadId; title: string; actor: Actor; original?: string }): ThreadRecord {
    const title = input.title.trim()
    if (!title) throw new Error("A Thread title cannot be empty")
    return this.write(() => {
      this.receipt(input.operationId, "rename-thread", { thread: input.thread, title }, input.actor, () => {
        const thread = this.thread(input.thread)
        if (!thread) throw new Error("That Thread no longer exists")
        this.sql(`UPDATE threads SET title = ?, title_source = 'user', original_title = coalesce(original_title, ?),
          title_revision = title_revision + 1, revision = revision + 1, ${TITLE_SETTLED} WHERE id = ?`)
          .run(title, input.original?.trim() || null, thread.id)
        return { thread: thread.id }
      }, MarkReceipt)
      const renamed = this.thread(input.thread)
      if (!renamed) throw new Error("That Thread no longer exists")
      return renamed
    })
  }

  /** Drop the Thread's name, its own or a generated one; its row shows its first Session's title again, and stays that way. */
  clearThreadTitle(input: { operationId: string; thread: ThreadId; actor: Actor }): ThreadTitleEntry {
    return this.write(() => {
      const cleared = this.receipt(input.operationId, "clear-thread-title", { thread: input.thread }, input.actor, () => {
        const thread = this.thread(input.thread)
        if (!thread) throw new Error("That Thread no longer exists")
        this.sql(`UPDATE threads SET title = NULL, title_source = NULL, title_revision = title_revision + 1,
          revision = revision + 1, ${TITLE_SETTLED} WHERE id = ?`).run(thread.id)
        return { thread: thread.id }
      }, MarkReceipt)
      return this.titleEntry(cleared.thread) ?? { thread: cleared.thread, title: null }
    })
  }

  /**
   * A name Mako chose for a Thread it started (a setup Thread's), which its
   * agent's titles don't replace. A Thread that already has a name of its
   * own keeps it.
   */
  keepThreadTitle(thread: ThreadId, title: string): ThreadTitleEntry | undefined {
    const name = title.trim()
    if (!name) return undefined
    return this.write(() => {
      const current = this.thread(thread)
      if (!current) return undefined
      this.sql(`UPDATE threads SET title = ?, title_source = 'frozen', title_revision = title_revision + 1
        WHERE id = ? AND ${UNNAMED}`).run(name, current.id)
      return this.titleEntry(current.id)
    })
  }

  /**
   * Names people gave Threads before the store kept them (a window's own
   * renames). Each is the person's, and only a Thread with no name of its
   * own takes one, so importing twice, or after a rename, changes nothing.
   */
  importThreadTitles(entries: ReadonlyArray<{ thread: ThreadId; title: string }>): ThreadTitleEntry[] {
    if (!entries.length) return []
    return this.write(() => {
      const changed: ThreadTitleEntry[] = []
      for (const entry of entries) {
        const current = this.thread(entry.thread)
        const title = entry.title.trim()
        if (!current || !title) continue
        const updated = this.sql(`UPDATE threads SET title = ?, title_source = 'user', title_revision = title_revision + 1
          WHERE id = ? AND ${UNNAMED}`).run(title, current.id)
        const found = updated.changes ? this.titleEntry(current.id) : undefined
        if (found) changed.push(found)
      }
      return changed
    })
  }

  /** Every Thread with a name: its own, or the one Mako generated. */
  titles(): ThreadTitleEntry[] {
    return this.sql(`${TITLE_ROW} WHERE merged_into IS NULL AND title IS NOT NULL`).all()
      .map((row) => titleEntry(TitleRowSchema.parse(row)))
  }

  /**
   * Whether a model may still be asked for this Thread's title: it has no
   * name, generated or its own, fewer than two requests were made for one,
   * the person never decided its name, and no host is asking now. A read;
   * `claimGeneratedTitle` decides.
   */
  generatedTitleOpen(id: ThreadId): boolean {
    const thread = this.thread(id)
    const found = thread && this.sql("SELECT title, auto_context, title_pending_at FROM threads WHERE id = ?").get(thread.id)
    return found ? titleOpen(GeneratedTitleRowSchema.parse(found), this.now()) : false
  }

  /**
   * Take the Thread for `holder` to ask a model its title once, about
   * `conversation`. False when it isn't open (`generatedTitleOpen`). The
   * request is counted here, before it is made, so a host that stops while
   * asking has still asked: a Thread is asked about twice at most, by every
   * host and across restarts.
   */
  claimGeneratedTitle(input: { thread: ThreadId; conversation: string; holder: string }): boolean {
    return this.write(() => {
      const thread = this.thread(input.thread)
      if (!thread || thread.id !== input.thread) return false
      const now = this.now()
      return this.sql(`UPDATE threads SET auto_context = CASE WHEN auto_context IS NULL THEN 'asked' ELSE 'settled' END,
        title_pending = ?, title_pending_at = ?, title_pending_by = ?
        WHERE id = ? AND title IS NULL AND (auto_context IS NULL OR auto_context = 'asked')
          AND (title_pending_at IS NULL OR title_pending_at <= ?)`)
        .run(input.conversation, now, input.holder, thread.id, now - TITLE_LEASE_MS).changes > 0
    })
  }

  /**
   * The title a model gave for `holder`'s claim, written as the Thread's
   * `auto` title, over an earlier generated one when the person asked again.
   * Undefined, and nothing written, when the claim is no longer `holder`'s or
   * the Thread took a name meanwhile: a rename and a frozen name win over a
   * late answer.
   */
  writeGeneratedTitle(input: { thread: ThreadId; holder: string; title: string }): ThreadTitleEntry | undefined {
    const title = input.title.trim()
    if (!title) return undefined
    return this.write(() => {
      const written = this.sql(`UPDATE threads SET title = ?, title_source = 'auto', auto_at = ?, auto_context = 'settled',
        title_revision = title_revision + 1, title_pending = NULL, title_pending_at = NULL, title_pending_by = NULL
        WHERE id = ? AND merged_into IS NULL AND (title IS NULL OR title_source = 'auto') AND title_pending_by = ?`)
        .run(title, this.now(), input.thread, input.holder).changes > 0
      return written ? this.titleEntry(input.thread) : undefined
    })
  }

  /**
   * Take the Thread for `holder` to ask its title again because the person asked (`ThreadTitler.regenerate`): only
   * while it has no name or a generated one, never a name somebody chose, and not while another request is out. Not
   * counted against the two a Thread is asked by itself.
   */
  claimRegeneratedTitle(input: { thread: ThreadId; conversation: string; holder: string }): boolean {
    return this.write(() => {
      const now = this.now()
      return this.sql(`UPDATE threads SET title_pending = ?, title_pending_at = ?, title_pending_by = ?
        WHERE id = ? AND merged_into IS NULL AND (title IS NULL OR title_source = 'auto')
          AND (title_pending_at IS NULL OR title_pending_at <= ?)`)
        .run(input.conversation, now, input.holder, input.thread, now - TITLE_LEASE_MS).changes > 0
    })
  }

  /** Give `holder`'s claim back without a title: the request failed, or its answer wasn't one. */
  releaseGeneratedTitle(input: { thread: ThreadId; holder: string }): void {
    this.write(() => {
      this.sql("UPDATE threads SET title_pending = NULL, title_pending_at = NULL, title_pending_by = NULL WHERE id = ? AND title_pending_by = ?")
        .run(input.thread, input.holder)
    })
  }

  /**
   * Threads a split, a fork or a `+` made that have no name of their own and may still be given one (`titleOpen`),
   * each with its one conversation: the ones whose row may read like the Thread they came from, for the titler's
   * pass (`ThreadTitler.retitleDerived`). A Thread the person named, or whose name they cleared, isn't one.
   */
  derivedUntitled(): { thread: ThreadId; conversation: string }[] {
    return this.sql(`SELECT t.id AS thread, (SELECT j.conversation_id FROM memberships m JOIN journals j ON j.session_id = m.session_id
        WHERE m.thread_id = t.id ORDER BY m.position, j.created_at LIMIT 1) AS conversation
      FROM threads t
      WHERE t.merged_into IS NULL AND t.title IS NULL AND (t.auto_context IS NULL OR t.auto_context = 'asked')
        AND (EXISTS (SELECT 1 FROM thread_splits s WHERE s.thread_id = t.id)
          OR EXISTS (SELECT 1 FROM thread_places p WHERE p.thread_id = t.id AND p.why IN ('fork', 'new')))
      ORDER BY t.created_at, t.id`).all().flatMap((row) => {
      const found = DerivedRowSchema.parse(row)
      return found.conversation ? [{ thread: ThreadIdSchema.parse(found.thread), conversation: found.conversation }] : []
    })
  }

  /** One Thread's name, following merges; `title: null` when it has none. */
  titleEntry(id: ThreadId): ThreadTitleEntry | undefined {
    const thread = this.thread(id)
    const row = thread && this.titleRow(thread.id)
    return row ? titleEntry(row) : undefined
  }

  /**
   * Threads whose name another host changed since the last call, as they
   * read now. Costs a look at shared memory when nothing changed.
   */
  takeExternalTitles(): ThreadTitleEntry[] {
    this.syncVersion()
    if (!this.externalTitles.size) return []
    const threads = [...this.externalTitles]
    this.externalTitles.clear()
    return threads.flatMap((id) => {
      const row = this.titleRow(id)
      return row ? [titleEntry(row)] : []
    })
  }

  /** The name a Thread showed before Mako or a person first named it, when one was recorded. */
  originalTitle(id: ThreadId): string | undefined {
    const thread = this.thread(id)
    const found = thread && this.sql("SELECT original_title FROM threads WHERE id = ?").get(thread.id)
    return found ? z.object({ original_title: z.string().nullable() }).parse(found).original_title ?? undefined : undefined
  }

  private titleRow(id: string): TitleRow | undefined {
    const found = this.sql(`${TITLE_ROW} WHERE id = ?`).get(id)
    return found ? TitleRowSchema.parse(found) : undefined
  }

  /**
   * Placement evidence for a transcript note. Each host sees only some moves.
   * A Session added later must never inherit its siblings' earlier handoffs.
   * The local owner is the preparing host, which can itself be a cloud runtime.
   */
  transcriptSource(sessionId: string | undefined) {
    const session = SessionIdSchema.safeParse(sessionId).data
    if (!session) return undefined
    const placement = this.sessionPlacement(session)
    if (!placement || placement.session !== session) return undefined
    const sessions = this.thread(placement.thread)?.sessions
    if (!sessions?.includes(session)) return undefined
    const execution = this.execution(session)
    const owner = execution?.state === "elsewhere" ? execution.owner.kind
      : execution?.state === "here" ? "preparing host"
      : execution?.state === "leaving" ? "preparing host (leaving)"
      : execution?.state === "in-transit" ? "none (in transit)" : undefined
    const moves = this.sql(`SELECT m.source_kind, m.target_kind FROM moves m, json_each(m.handoff, '$.sessions') s
      WHERE m.thread_id = ? AND m.phase = 'arrived' AND json_extract(s.value, '$.id') = ?
      ORDER BY json_extract(s.value, '$.generation') DESC LIMIT 3`).all(placement.thread, session)
    const worktree = this.sql("SELECT 1 FROM thread_worktrees WHERE thread_id = ? AND device_id = ?").get(placement.thread, this.deviceId)
    return {
      number: sessions.indexOf(session) + 1,
      total: sessions.length,
      fork: this.forksOf([session]).has(session),
      owner,
      worktree: Boolean(worktree),
      moves: moves.reverse().map(({ source_kind, target_kind }) => `${source_kind}→${target_kind}`),
    }
  }

  /** Who may execute a Session now, following merges; undefined for a Session this store never saw. */
  execution(session: SessionId): SessionExecution | undefined {
    return this.executionsOf([session]).get(session)
  }

  /**
   * Who may execute each of `sessions` now, as `execution` says it, the ones this store never saw left out: read in one
   * query, then answered from memory until any commit, this host's or another's (`revision`). A report of every Session
   * in the sync window asks this once, not once a row.
   */
  executionsOf(sessions: Iterable<SessionId>): Map<SessionId, SessionExecution> {
    this.syncVersion()
    const remember = this.depth === 0
    const found = new Map<SessionId, SessionExecution>()
    const unread = new Set<SessionId>()
    for (const session of sessions) {
      if (!remember || !this.executionsSeen.has(session)) unread.add(session)
      else {
        const known = this.executionsSeen.get(session)
        if (known) found.set(session, known)
      }
    }
    if (!unread.size) return found
    const read = new Map<string, SessionExecution>()
    const rows = this.sql(`SELECT s.id, s.merged_into, e.session_id AS held, e.owner_kind, e.owner_id, e.generation, e.move_id
      FROM sessions s LEFT JOIN executions e ON e.session_id = s.id WHERE s.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...unread]))
    for (const row of rows) {
      const parsed = SessionExecutionRowSchema.parse(row)
      if (parsed.merged_into) {
        const current = this.canonical(parsed.id)
        if (current) read.set(parsed.id, this.executionState(current))
      } else read.set(parsed.id, this.executionFrom(parsed.held === null || parsed.generation === null ? undefined : { ...parsed, generation: parsed.generation }))
    }
    for (const session of unread) {
      const execution = read.get(session)
      if (remember) this.executionsSeen.set(session, execution ?? null)
      if (execution) found.set(session, execution)
    }
    return found
  }

  /**
   * The Session each of `sessions` that is a fork was forked from, the rest left out: read in one query, then answered
   * from memory until any commit (`revision`), as `executionsOf` is.
   */
  forksOf(sessions: Iterable<SessionId>): Map<SessionId, SessionId> {
    this.syncVersion()
    const remember = this.depth === 0
    const found = new Map<SessionId, SessionId>()
    const unread = new Set<SessionId>()
    for (const session of sessions) {
      if (!remember || !this.forksSeen.has(session)) unread.add(session)
      else {
        const known = this.forksSeen.get(session)
        if (known) found.set(session, known)
      }
    }
    if (!unread.size) return found
    const read = new Map<string, SessionId>()
    const rows = this.sql("SELECT id, parent_session FROM sessions WHERE origin = 'fork' AND parent_session IS NOT NULL AND id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...unread]))
    for (const row of rows) {
      const parsed = ForkRowSchema.parse(row)
      read.set(parsed.id, SessionIdSchema.parse(parsed.parent_session))
    }
    for (const session of unread) {
      const parent = read.get(session)
      if (remember) this.forksSeen.set(session, parent ?? null)
      if (parent) found.set(session, parent)
    }
    return found
  }

  /** A report needs the whole tab order, including unstarted Sessions, but only for Threads it lists.
   * Read the Apex marker alongside it so only actual Apexes need a profile lookup. */
  listingMemberships(threads: Iterable<ThreadId>): ReadonlyMap<ThreadId, { sessions: readonly SessionId[]; apex: boolean }> {
    this.syncVersion()
    const found = new Map<ThreadId, { sessions: SessionId[]; apex: boolean }>()
    const unread = new Set<ThreadId>()
    for (const thread of threads) {
      const known = this.depth === 0 && this.listingSeen.get(thread)
      if (known) found.set(thread, known)
      else unread.add(thread)
    }
    if (!unread.size) return found
    for (const row of this.sql(`SELECT m.thread_id, m.session_id, a.thread_id IS NOT NULL AS apex
      FROM memberships m LEFT JOIN apexes a ON a.thread_id = m.thread_id
      WHERE m.thread_id IN (SELECT value FROM json_each(?))
      ORDER BY m.thread_id, m.position, m.session_id`).all(JSON.stringify([...unread]))) {
      const thread = ThreadIdSchema.parse(row.thread_id)
      let entry = found.get(thread)
      if (!entry) {
        entry = { sessions: [], apex: row.apex === 1 }
        found.set(thread, entry)
      }
      entry.sessions.push(SessionIdSchema.parse(row.session_id))
    }
    if (!this.depth) for (const [thread, entry] of found) this.listingSeen.set(thread, entry)
    return found
  }

  /**
   * Each of `threads`' name and where it came from, following merges, the ones this store never saw left out: read in
   * one query, then answered from memory until any commit (`revision`), as `executionsOf` is.
   */
  titlesOf(threads: Iterable<ThreadId>): Map<ThreadId, ThreadTitle> {
    this.syncVersion()
    const remember = this.depth === 0
    const found = new Map<ThreadId, ThreadTitle>()
    const unread = new Set<ThreadId>()
    for (const thread of threads) {
      if (!remember || !this.titlesSeen.has(thread)) unread.add(thread)
      else {
        const known = this.titlesSeen.get(thread)
        if (known) found.set(thread, known)
      }
    }
    if (!unread.size) return found
    const read = new Map<string, ThreadTitle>()
    const rows = this.sql("SELECT id, title, title_source, merged_into FROM threads WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...unread]))
    for (const row of rows) {
      const parsed = ThreadTitleRowSchema.parse(row)
      const record = parsed.merged_into ? this.thread(ThreadIdSchema.parse(parsed.id)) : undefined
      if (parsed.merged_into && !record) continue
      const title = record ? record.title : (parsed.title ?? undefined)
      const titleSource = record ? record.titleSource : (parsed.title_source ?? undefined)
      read.set(parsed.id, { ...title !== undefined && { title }, ...titleSource !== undefined && { titleSource } })
    }
    for (const thread of unread) {
      const title = read.get(thread)
      if (remember) this.titlesSeen.set(thread, title ?? null)
      if (title) found.set(thread, title)
    }
    return found
  }

  /**
   * Each Thread's conversations, Session by Session in the Thread's order, each Session's journals oldest first: what
   * `thread(id).sessions` and `conversationsOf` say, read for all of `threads` in two queries and answered from memory
   * until any commit. A roster reads every Fin's this way on each look, and read one Fin at a time it was four queries a
   * Fin a look: on a day of 226 Fins and a store other Makos commit to all day, seconds of the host's loop. A Thread
   * merged into another, or holding a merged Session, is read as `thread` and `conversationsOf` read it. `alongside`:
   * Threads read with them when any must be read, so the next look at one of those reads nothing.
   */
  threadConversations(threads: Iterable<string>, alongside?: () => Iterable<string>): Map<string, string[][]> {
    this.syncVersion()
    const remember = this.depth === 0
    const found = new Map<string, string[][]>()
    const unread = new Set<string>()
    for (const thread of threads) {
      const known = remember ? this.conversationsSeen.get(thread) : undefined
      if (known) found.set(thread, known)
      else unread.add(thread)
    }
    if (!unread.size) return found
    const asked = new Set(unread)
    if (remember && alongside) for (const thread of alongside()) if (!this.conversationsSeen.has(thread)) unread.add(thread)
    const ids = JSON.stringify([...unread])
    const merged = new Set<string>()
    const rows = new Map<string, z.infer<typeof ThreadRowSchema>>()
    for (const row of this.sql("SELECT id, owner_id, title, title_source, revision, merged_into FROM threads WHERE id IN (SELECT value FROM json_each(?))").all(ids)) {
      const parsed = ThreadRowSchema.parse(row)
      rows.set(parsed.id, parsed)
      if (parsed.merged_into) merged.add(parsed.id)
    }
    const read = new Map<string, { session: string; conversations: string[] }[]>()
    for (const row of this.sql(`SELECT m.thread_id AS thread, m.session_id AS session, s.merged_into AS merged, j.conversation_id AS conversation
      FROM memberships m LEFT JOIN sessions s ON s.id = m.session_id LEFT JOIN journals j ON j.session_id = m.session_id
      WHERE m.thread_id IN (SELECT value FROM json_each(?))
      ORDER BY m.thread_id, m.position, m.session_id, j.created_at, j.conversation_id`).all(ids)) {
      const parsed = ThreadConversationRowSchema.parse(row)
      if (parsed.merged) merged.add(parsed.thread)
      const sessions = read.get(parsed.thread) ?? []
      read.set(parsed.thread, sessions)
      const last = sessions.at(-1)
      const session = last?.session === parsed.session ? last : { session: parsed.session, conversations: [] }
      if (session !== last) sessions.push(session)
      if (parsed.conversation) session.conversations.push(parsed.conversation)
    }
    for (const thread of unread) {
      const row = rows.get(thread)
      if (!row) continue
      // The same read is the Thread's record, as `thread` reads it, so a roster's next look at it reads nothing.
      if (remember && !merged.has(thread) && !this.threadsSeen.has(thread))
        this.threadsSeen.set(thread, {
          id: ThreadIdSchema.parse(row.id), owner: PrincipalIdSchema.parse(row.owner_id),
          title: row.title ?? undefined, titleSource: row.title_source ?? undefined,
          revision: row.revision, sessions: (read.get(thread) ?? []).map((session) => SessionIdSchema.parse(session.session)),
        })
      const conversations = merged.has(thread)
        ? (this.thread(ThreadIdSchema.parse(thread))?.sessions ?? []).map((session) => this.conversationsOf(session))
        : (read.get(thread) ?? []).map((session) => session.conversations)
      if (remember) this.conversationsSeen.set(thread, conversations)
      if (asked.has(thread)) found.set(thread, conversations)
    }
    return found
  }

  /**
   * Who may execute a journal's Session, answered from memory until any
   * commit. A journal the store has not registered yet is new work here,
   * unless its bindings name a Session this store knows.
   */
  journalExecution(facts: JournalFacts): SessionExecution {
    this.syncVersion()
    const cached = this.executions.get(facts.conversationId)
    if (cached) return cached
    const known = this.sql("SELECT session_id FROM journals WHERE conversation_id = ?").get(facts.conversationId)
    if (known) {
      const session = SessionRowSchema.parse(known).session_id
      const found = this.executionState(this.canonical(session) ?? session)
      this.executions.set(facts.conversationId, found)
      return found
    }
    // A new journal that names a native session this device recorded, by
    // path or by ID alone, answers to that Session's owner.
    const candidates = facts.session
      ? [facts.session]
      : facts.ancestry
        ? []
        : [this.findJournalSession(facts), ...facts.bindings.flatMap((binding) =>
          binding.nativeId ? this.nativeSessions(binding.provider, binding.nativeId) : [])]
    const executions = [...new Set(candidates.flatMap((session) => {
      const current = session && this.canonical(session)
      return current ? [current] : []
    }))].map((session) => this.executionState(session))
    return executions.find((execution) => execution.state !== "here")
      ?? executions[0]
      ?? { state: "here", owner: this.self, generation: 1 }
  }

  /**
   * Start moving a Thread to another environment. Every Session in it must
   * run here with no move open. Nothing changes owner yet: running turns
   * finish and new work waits until the move is released or cancelled.
   */
  beginMove(input: { move: MoveId; thread: ThreadId; target: ExecutionOwner; actor: Actor }): MoveBegan {
    const target = ExecutionOwnerSchema.parse(input.target)
    if (sameOwner(target, this.self)) throw new Error("This Thread already runs here")
    return this.write(() => this.receipt(input.move, "begin-move", { thread: input.thread, move: input.move, target }, input.actor, () => {
      const thread = this.thread(input.thread)
      if (!thread) throw new Error("That Thread no longer exists")
      const open = this.sql("SELECT id FROM moves WHERE thread_id = ? AND phase IN ('leaving', 'released')").get(thread.id)
      if (open) throw new ThreadMoveConflictError(MoveIdSchema.parse(z.object({ id: z.string() }).parse(open).id))
      for (const session of thread.sessions) {
        const execution = this.executionState(session)
        if (execution.state !== "here")
          throw new Error(executionRefusal(execution) ?? "A Session in this Thread is already moving")
      }
      this.insertMove({ move: input.move, thread: thread.id, source: this.self, target, phase: "leaving", handoff: null, outcome: null, actor: input.actor })
      for (const session of thread.sessions) {
        const execution = this.executionState(session)
        this.setExecution(session, this.self, execution.generation, input.move, input.actor)
      }
      return { move: input.move, thread: thread.id, sessions: thread.sessions }
    }, MoveBeganSchema))
  }

  /** The last checkout this store sent away. A return can arrive before the claim receipt does. */
  lastDeparture(thread: string): MoveId | undefined {
    const row = this.sql(`SELECT id AS move FROM moves WHERE thread_id = ? AND source_kind = ? AND source_id = ?
      AND phase IN ('released', 'arrived') ORDER BY rowid DESC LIMIT 1`).get(thread, ...ownerColumns(this.self))
    return row ? MovedSchema.parse(row).move : undefined
  }

  moveStatus(move: MoveId): MoveStatus | undefined {
    const row = this.moveRow(MoveIdSchema.parse(move))
    return row && { phase: row.phase, thread: ThreadIdSchema.parse(row.thread_id), target: ownerFrom(row.target_kind, row.target_id) }
  }

  /**
   * The move's Sessions with their journals and the native sessions this
   * device recorded for them, for the host to prove quiet before release.
   */
  moveJournals(move: MoveId): MovingSession[] {
    return this.sql("SELECT session_id FROM executions WHERE move_id = ? ORDER BY session_id").all(move)
      .map((row) => this.movingSession(SessionRowSchema.parse(row).session_id))
  }

  /** A Thread's Sessions as a move would carry them, in tab order, before any move begins. */
  threadSessions(thread: ThreadId): MovingSession[] {
    return (this.thread(thread)?.sessions ?? []).map((session) => this.movingSession(session))
  }

  private movingSession(session: string): MovingSession {
    const natives = this.sql(`SELECT harness, native_id FROM locators WHERE device_id = ? AND session_id = ? AND native_id IS NOT NULL
      UNION SELECT harness, native_id FROM native_claims WHERE device_id = ? AND session_id = ?`).all(this.deviceId, session, this.deviceId, session)
      .map((native) => NativeRowSchema.parse(native))
      .map((native) => ({ harness: native.harness, nativeId: native.native_id }))
    return { session: SessionIdSchema.parse(session), journals: this.journalsOf(session), natives }
  }

  /**
   * A Thread and its Sessions as a handoff names them, each at the generation it has here: what a Thread coming back
   * from elsewhere is claimed as, with every Session it has now, those it gained there included.
   */
  threadHandoff(id: ThreadId): Pick<Handoff, "thread" | "sessions"> {
    const thread = this.thread(id)
    if (!thread) throw new Error("That Thread no longer exists")
    return {
      thread: this.handoffThread(thread),
      sessions: thread.sessions.map((session) => this.handoffSession(session, this.executionState(session).generation)),
    }
  }

  private handoffThread(thread: ThreadRecord): Handoff["thread"] {
    const original = this.originalTitle(thread.id)
    const named: Handoff["thread"] = { id: thread.id, owner: thread.owner, title: thread.title, titleSource: thread.titleSource }
    if (original) named.originalTitle = original
    return named
  }

  private handoffSession(session: string, generation: number): Handoff["sessions"][number] {
    const row = this.sessionRow(session)
    const position = z.object({ position: z.number() })
      .parse(this.sql("SELECT position FROM memberships WHERE session_id = ?").get(session)).position
    const entry: Handoff["sessions"][number] = {
      id: SessionIdSchema.parse(session),
      origin: SessionOriginSchema.parse(row.origin),
      position,
      generation,
      journals: this.journalsOf(session),
    }
    if (row.parent_session) entry.parent = SessionIdSchema.parse(row.parent_session)
    return entry
  }

  /** Keep the Thread here: a move that was never released changes nothing. */
  cancelMove(input: { operationId: string; move: MoveId; actor: Actor }): void {
    this.write(() => this.receipt(input.operationId, "cancel-move", { move: input.move }, input.actor, () => {
      const move = this.leavingMove(input.move)
      for (const { session } of this.moveJournals(move.id)) {
        const execution = this.executionState(session)
        this.setExecution(session, this.self, execution.generation, null, input.actor)
      }
      this.setMovePhase(move.id, "cancelled", {})
      return { move: move.id }
    }, MovedSchema))
  }

  /**
   * Give up the Thread: from this commit nothing here may run its Sessions,
   * whatever happens to the handoff. The host calls this only once every
   * journal is quiet and its provider is closed. Replaying the operation
   * returns the same handoff.
   */
  release(input: { operationId: string; move: MoveId; actor: Actor; fins?: FinDeparture }): Handoff {
    return this.write(() => this.receipt(input.operationId, "release-move", { move: input.move }, input.actor, () => {
      const move = this.leavingMove(input.move)
      const thread = this.thread(ThreadIdSchema.parse(move.thread_id))
      if (!thread) throw new Error("That Thread no longer exists")
      for (const route of input.fins?.() ?? []) {
        const row = this.sql("SELECT record FROM thread_parents WHERE child_thread = ?").get(route.child)
        const edge = row && ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
        if (!edge || edge.parent !== thread.id || edge.op !== route.op || edge.closedAt !== undefined || edge.remote || edge.placed)
          throw new Error("The Thread’s Fins changed during the move. Try moving it again.")
        const next = ThreadParentSchema.parse({ ...edge, remote: route.remote })
        this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), edge.child)
      }
      const moving = new Set(this.moveJournals(move.id).map((entry) => entry.session))
      if (thread.sessions.length !== moving.size || thread.sessions.some((session) => !moving.has(session)))
        throw new Error("This Thread's Sessions changed while it was moving; cancel the move and start again")
      const sessions = thread.sessions.map((session) => {
        const generation = this.executionState(session).generation + 1
        this.setExecution(session, null, generation, move.id, input.actor)
        return this.handoffSession(session, generation)
      })
      const moved = this.handoffThread(thread)
      const account = this.journalsAccount(sessions.flatMap((session) => session.journals))
      const handoff = HandoffSchema.parse({
        move: move.id,
        source: this.self,
        target: ownerFrom(move.target_kind, move.target_id),
        releasedAt: this.now(),
        thread: moved,
        sessions,
        ...(account && { account }),
      })
      this.setMovePhase(move.id, "released", { handoff: JSON.stringify(handoff) })
      return handoff
    }, HandoffSchema))
  }

  /**
   * Take ownership of a released Thread under the same identities. A move is
   * claimed at most once: claiming it again returns the first receipt, and a
   * move this store refused is never claimed.
   */
  claim(input: { following?: { parent: string; op: string; from: string; groupMove: string }; operationId: string; handoff: Handoff; actor: Actor; adopt?: () => void; owner?: string | undefined }): ClaimReceipt {
    const handoff = HandoffSchema.parse(input.handoff)
    if (!sameOwner(handoff.target, this.self)) throw new Error("This handoff is addressed to another environment")
    return this.takeHandoff(input.operationId, handoff, input.actor, () => {
      if (input.following) this.acceptFin(handoff.thread.id, input.following)
      input.adopt?.()
    }, input.owner)
  }

  /**
   * A cloud machine's store taking the Thread that moved to it, under the handoff's identities: the Thread, its
   * Sessions in their places and their journals, each Session run here one generation on, so a conversation opened
   * as the move arrives is filed in its own Session, and a tab or fork begun here later sits beside it in the same
   * Thread, under the same IDs the device's store has. The handoff names the cloud runtime the gateway made this
   * machine for (only the Thread's device reaches the machine, through the gateway); the store, made before the
   * machine knew its Thread, runs as itself. Taken once per move: asked again, the first answer.
   */
  takeArrival(input: { operationId: string; handoff: Handoff; actor: Actor; adopt?: () => void }): ClaimReceipt {
    const handoff = HandoffSchema.parse(input.handoff)
    if (handoff.target.kind !== "cloud") throw new Error("This handoff is addressed to a device, not a cloud machine")
    return this.takeHandoff(input.operationId, handoff, input.actor, input.adopt)
  }

  /** Join the child only under the exact routed start that arrived with its parent. */
  private acceptFin(child: string, following: { parent: string; op: string; from: string; groupMove: string }): void {
    const edge = this.edges().of(child)
    const target = edge?.placed?.target
    const parent = this.arrivalAnswer(MoveIdSchema.parse(following.groupMove))
    const owner = edge && this.execution(edge.parentSession)
    if (!edge?.placed?.routed || edge.parent !== following.parent || edge.op !== following.op ||
        edge.closedAt !== undefined || edge.placed.stop || target?.kind !== "device" || target.device !== following.from ||
        parent?.kind !== "claimed" || owner?.state !== "here" ||
        !parent.receipt.sessions.some(({ id, generation }) => id === edge.parentSession && generation === owner.generation) ||
        this.openReportAsks(child).length || this.pendingActionThreads().has(child))
      throw new Error("The parent or its Fin changed during the move. The Fin stays on its device.")
    const local = ThreadParentSchema.parse({ ...edge, placed: undefined, asked: { ...edge.asked, place: undefined } })
    this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(local), child)
    this.edgesMoved = true
  }

  /** `owner`: the account this device is signed in to as it claims, which owns what the handoff says was its (`claim`). */
  private takeHandoff(operationId: string, handoff: Handoff, actor: Actor, adopt?: () => void, owner?: string): ClaimReceipt {
    return this.write(() => {
      const known = this.moveRow(handoff.move)
      if (known?.phase === "arrived" && known.outcome) return ClaimReceiptSchema.parse(JSON.parse(known.outcome))
      if (known) throw new Error(`This move was already ${known.phase} here`)
      return this.receipt(operationId, "claim-move", { move: handoff.move, thread: handoff.thread.id }, actor, () => {
        for (const session of handoff.sessions) {
          const found = this.sql("SELECT id, origin, parent_session, created_at, merged_into FROM sessions WHERE id = ?").get(session.id)
          if (!found) continue
          if (SessionDetailSchema.parse(found).merged_into) throw new Error("A Session in this handoff was merged here")
          const execution = this.executionState(session.id)
          if (execution.state === "here" || execution.state === "leaving")
            throw new Error("A Session in this handoff already runs here")
          if (execution.generation >= session.generation)
            throw new Error("This handoff is older than what this store knows about its Sessions")
        }
        this.acceptThread(handoff, actor)
        // A handoff carries no status. A mark from our previous ownership could otherwise authorize cleanup
        // after a reopen elsewhere. Keep the merged pull receipt so the same merge cannot mark it again.
        this.sql("UPDATE thread_marks SET status = NULL, status_at = NULL, status_by = NULL, unread_at = NULL, updated_at = ? WHERE thread_id = ?")
          .run(this.now(), handoff.thread.id)
        this.rejoinFins(handoff.thread.id)
        const receipt = ClaimReceiptSchema.parse({
          move: handoff.move,
          owner: this.self,
          sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })),
        })
        for (const session of receipt.sessions) this.setExecution(session.id, this.self, session.generation, null, actor)
        if (owner) this.ownArrived(handoff, owner, this.carriedAccount(handoff) === owner)
        adopt?.()
        this.recordArrival(handoff, "arrived", JSON.stringify(receipt), actor)
        return receipt
      }, ClaimReceiptSchema)
    })
  }

  /**
   * The journals a claim laid in, as `owner`'s, the account this device is signed in to: each journal the handoff names
   * that sits now under the Session it names it under, in the Thread it claims. One this store holds for no account is
   * that account's when the Thread left as its (`carried`), as it was there. A row of that account's own that still names
   * where the journal was before its Session moved is pointed at where it is now, so the Thread it came back in is
   * listed; publication reads a row only where it names the journal's Session and Thread (`publication`). A journal
   * whose Session a split has taken into a Thread of its own since is followed there. A row of
   * another account's, or of a Fin still being vouched for, stays as it is, and so does a journal this store files under
   * a Session the handoff doesn't name it under. Answers how many rows it wrote.
   */
  private ownArrived(handoff: Handoff, owner: string, carried: boolean): number {
    let wrote = 0
    for (const session of handoff.sessions) {
      for (const journal of session.journals) {
        const home = JournalHomeRowSchema.safeParse(this.sql(`SELECT journals.session_id, memberships.thread_id FROM journals
          JOIN memberships ON memberships.session_id = journals.session_id WHERE journals.conversation_id = ?`).get(journal)).data
        // In the Thread it claims, or the one a split made of it for that Session since (`splitThreads`, at each open).
        if (home?.session_id !== session.id || (home.thread_id !== handoff.thread.id &&
          !this.sql("SELECT 1 FROM thread_splits WHERE thread_id = ? AND from_thread = ? AND session_id = ?").get(home.thread_id, handoff.thread.id, session.id))) continue
        if (carried)
          wrote += Number(this.sql("INSERT OR IGNORE INTO journal_accounts VALUES (?, ?, ?, ?)").run(journal, home.session_id, home.thread_id, owner).changes)
        wrote += Number(this.sql("UPDATE journal_accounts SET session = ?, thread = ? WHERE conversation = ? AND owner = ? AND (session <> ? OR thread <> ?)")
          .run(home.session_id, home.thread_id, journal, owner, home.session_id, home.thread_id).changes)
      }
    }
    return wrote
  }

  /**
   * Rows of `owner`'s that a claim from before left naming where its journals were (`ownArrived`), pointed at where the
   * claim laid them: every move this store took records its handoff, so each is read again, once per account. Where
   * the last pass for `owner` stopped is kept (`ARRIVED_OWNERS_KEY`), so a pass with nothing new since reads two rows and
   * writes nothing. The arrivals are read `batch` at a time, each batch in a write transaction of its own that moves the
   * mark past it, with a turn of the event loop between (`turn`): a store with many arrivals doesn't hold the host, and
   * a pass that stops part way (the host quits) goes on from the mark at the next. Each batch reads the store as it is
   * then, and a row is pointed only at where its journal is now, so a claim between batches stands. A handoff that
   * can't be read is left as it is, said once, and the rest still followed. Answers how many rows it wrote. Nothing new
   * is owned here: only a row the account already had follows its journal.
   *
   * One pass at a time. A call for the account a pass is under way for waits for that pass and answers 0, its rows
   * counted there. A call for another account (the person signed in to it) stops that pass at its next batch and waits
   * for it to end before it begins, and so does a call for the account of a pass already stopped that way: it follows
   * what that pass left, from the mark.
   */
  async followArrivedOwners(owner: string, options: { batch?: number; turn?: () => Promise<void> } = {}): Promise<number> {
    const batch = options.batch ?? ARRIVALS_PER_TURN
    if (!Number.isInteger(batch) || batch < 1) throw new RangeError(`A batch of arrivals is a whole number from 1, not ${batch}`)
    for (let running = this.following; running; running = this.following) {
      if (running.owner === owner && !running.stopping) return running.done.then(() => 0, () => 0)
      running.stopping = true
      await running.done.catch(() => 0)
    }
    const pass: ArrivalsPass = { owner, stopping: false, done: Promise.resolve(0) }
    this.following = pass
    // The next pass begins only once this one's end has settled, after this.
    pass.done = this.followInTurns(pass, batch, options.turn ?? nextTurn).finally(() => { this.following = undefined })
    return pass.done
  }

  /** `pass`'s batches, a turn of the event loop between, until none is left or it's stopped. */
  private async followInTurns(pass: ArrivalsPass, batch: number, turn: () => Promise<void>): Promise<number> {
    let wrote = 0
    while (!pass.stopping) {
      const read = this.followArrivals(pass.owner, batch)
      wrote += read.wrote
      if (!read.more) break
      await turn()
    }
    return wrote
  }

  /** Up to `batch` of the arrivals past `owner`'s mark followed (`followArrivedOwners`), and whether there are more. */
  private followArrivals(owner: string, batch: number): ArrivalsFollowed {
    const none: ArrivalsFollowed = { wrote: 0, more: false }
    if (!this.writable || this.self.kind !== "device" || !owner) return none
    // Rows sit in `moves` in the order they were written: none is ever deleted, and an arrival is written arrived.
    const last = () => LastMoveRowSchema.parse(this.sql("SELECT rowid AS at, id FROM moves ORDER BY rowid DESC LIMIT 1").get())
    const markKey = `${ARRIVED_OWNERS_KEY} ${owner}`
    const readTo = () => {
      const mark = ArrivedOwnersSchema.safeParse(this.meta(markKey)).data
      if (!mark) return 0
      return LastMoveRowSchema.parse(this.sql("SELECT rowid AS at, id FROM moves WHERE rowid = ?").get(mark[0]))?.id === mark[1] ? mark[0] : 0
    }
    const newest = last()
    if (!newest || readTo() === newest.at) return none
    return this.write(() => {
      const from = readTo()
      const to = last()
      if (!to || from === to.at) return none
      const rows = this.sql(`SELECT rowid AS at, id, handoff FROM moves
        WHERE rowid > ? AND rowid <= ? AND phase = 'arrived' AND target_kind = ? AND target_id = ? ORDER BY rowid LIMIT ?`)
        .all(from, to.at, ...ownerColumns(this.self), batch).map((row) => ArrivalRowSchema.parse(row))
      let wrote = 0
      let unread = 0
      for (const row of rows) {
        // The store's own record of the handoff it took (`recordArrival`).
        const handoff = ArrivedHandoffSchema.safeParse(row.handoff).data
        if (handoff) wrote += this.ownArrived(handoff, owner, false)
        else unread++
      }
      const more = rows.length === batch
      const mark = more ? rows[rows.length - 1]! : to
      this.sql("INSERT OR REPLACE INTO store_meta (key, value) VALUES (?, ?)").run(markKey, JSON.stringify([mark.at, mark.id]))
      if (unread) hostWarn("threads", "arrivals whose recorded handoff couldn't be read keep their owner rows as they are", { unread })
      return { wrote, more }
    })
  }

  /**
   * What this store answered a move addressed to it, as its keeper (a device taking a Thread from another device,
   * docs/device-network.md): its claim, or its refusal; undefined while it has answered neither.
   */
  arrivalAnswer(move: MoveId): { kind: "claimed"; receipt: ClaimReceipt } | { kind: "refused"; refusal: Refusal } | undefined {
    const row = this.moveRow(MoveIdSchema.parse(move))
    if (!row?.outcome || !sameOwner(ownerFrom(row.target_kind, row.target_id), this.self)) return undefined
    if (row.phase === "arrived") return { kind: "claimed", receipt: ClaimReceiptSchema.parse(JSON.parse(row.outcome)) }
    if (row.phase === "refused") return { kind: "refused", refusal: RefusalSchema.parse(JSON.parse(row.outcome)) }
    return undefined
  }

  /**
   * Decline a released Thread for good, so its source may take it back. A
   * move already claimed here cannot be refused.
   */
  refuse(input: { operationId: string; handoff: Handoff; reason: string; actor: Actor }): Refusal {
    const handoff = HandoffSchema.parse(input.handoff)
    if (!sameOwner(handoff.target, this.self)) throw new Error("This handoff is addressed to another environment")
    return this.write(() => {
      const known = this.moveRow(handoff.move)
      if (known?.phase === "refused" && known.outcome) return RefusalSchema.parse(JSON.parse(known.outcome))
      if (known) throw new Error(`This move was already ${known.phase} here`)
      return this.receipt(input.operationId, "refuse-move", { move: handoff.move }, input.actor, () => {
        const refusal = RefusalSchema.parse({ move: handoff.move, by: this.self, reason: input.reason })
        this.recordArrival(handoff, "refused", JSON.stringify(refusal), input.actor)
        return refusal
      }, RefusalSchema)
    })
  }

  /** The source learns the destination claimed the Thread; its Sessions run there now. */
  confirm(input: { operationId: string; receipt: ClaimReceipt; actor: Actor }): void {
    const receipt = ClaimReceiptSchema.parse(input.receipt)
    this.write(() => this.receipt(input.operationId, "confirm-move", { move: receipt.move }, input.actor, () => {
      const { move, handoff } = this.releasedMove(receipt.move)
      // Already arrived when the Thread came back before this receipt did.
      if (move.phase === "arrived") return { move: move.id }
      if (move.phase === "reclaimed") throw new Error("This Thread was taken back after its destination refused it")
      if (!sameOwner(receipt.owner, handoff.target)) throw new Error("This receipt is from an environment the Thread was not sent to")
      for (const session of handoff.sessions) {
        const claimed = receipt.sessions.find((entry) => entry.id === session.id)
        if (claimed?.generation !== session.generation + 1) throw new Error("This receipt does not match the handoff")
        this.setExecution(session.id, receipt.owner, claimed.generation, null, input.actor)
      }
      this.setMovePhase(move.id, "arrived", { outcome: JSON.stringify(receipt) })
      return { move: move.id }
    }, MovedSchema))
  }

  /** Refusal and return restore the same local edges, including reports made during transit. */
  private rejoinFins(parent: string): void {
    for (const row of this.sql("SELECT record FROM thread_parents WHERE parent_thread = ?").all(parent)) {
      const edge = ThreadParentSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
      if (!edge.remote?.source || !this.thread(edge.child)?.sessions.every((session) => this.executionState(session).state === "here")) continue
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify({ ...edge, remote: undefined }), edge.child)
    }
  }

  /** A returning parent can bring a new, acknowledged route to a Fin that followed it away. */
  keepReturningFin(edge: ThreadParent, runtimeOf?: (thread: string) => RuntimeId): ThreadParent {
    return this.write(() => {
      const cloud = edge.placed?.target.kind === "cloud" ? edge.placed.target.thread : edge.placed?.moving?.thread
      const runtime = cloud && runtimeOf?.(cloud)
      const previous = this.edges().of(edge.child)
      if (!previous?.remote?.source || previous.closedAt !== undefined || previous.op !== edge.op ||
          previous.parent !== edge.parent || previous.parentSession !== edge.parentSession ||
          !edge.placed?.recorded || !edge.placed.routed ||
          this.executionState(edge.parentSession).state !== "here" ||
          !this.thread(edge.child)?.sessions.every((session) => {
            const owner = this.executionState(session)
            return owner.state === "elsewhere" && (!cloud || (owner.owner.kind === "cloud" && owner.owner.runtime === runtime))
          }))
        throw new Error("The returning Thread could not confirm its Fin’s location.")
      const owner = this.launchedFor(edge.child)
      const placed = { ...edge.placed, ...(cloud && { target: { kind: "cloud", thread: cloud }, moving: undefined }), owner }
      const next = ThreadParentSchema.parse({ ...previous, placed, remote: undefined, asked: edge.asked })
      this.sql("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(next), edge.child)
      this.edgesMoved = true
      return next
    })
  }

  /**
   * The account a Fin that followed its Apex away was launched for here, which it keeps as the account it's placed for
   * once it stays where it went as its Apex comes back (`Placed.owner`): no placement admitted it, so its own launch
   * record says whose it is. It was its Apex's local Fin, and its journals here keep the account they were written for
   * (a launch under an Apex that account owned, the owner pass's proof of one, or the person's review). Only when every
   * one of them is that account's, none still being vouched for: as it would be listed had it stayed. Inside a write.
   */
  private launchedFor(child: string): string | undefined {
    const owners = new Set(this.sql(`SELECT a.owner FROM memberships m JOIN journals j ON j.session_id = m.session_id
      LEFT JOIN journal_accounts a ON a.conversation = j.conversation_id WHERE m.thread_id = ?`).all(child).map((row) => JournalOwnerRowSchema.parse(row).owner))
    const [owner] = owners
    return owners.size === 1 && owner && owner !== PENDING_FIN ? owner : undefined
  }

  /** The destination refused the Thread for good; it runs here again. */
  reclaim(input: { operationId: string; refusal: Refusal; actor: Actor }): void {
    const refusal = RefusalSchema.parse(input.refusal)
    this.write(() => this.receipt(input.operationId, "reclaim-move", { move: refusal.move }, input.actor, () => {
      const { move, handoff } = this.releasedMove(refusal.move)
      if (move.phase === "reclaimed") return { move: move.id }
      if (move.phase === "arrived") throw new Error("This Thread's destination already claimed it")
      if (!sameOwner(refusal.by, handoff.target)) throw new Error("This refusal is from an environment the Thread was not sent to")
      for (const session of handoff.sessions) this.setExecution(session.id, this.self, session.generation + 1, null, input.actor)
      this.rejoinFins(handoff.thread.id)
      this.setMovePhase(move.id, "reclaimed", { outcome: JSON.stringify(refusal) })
      return { move: move.id }
    }, MovedSchema))
  }

  /**
   * The account says Sessions this store knows as elsewhere on `from` run on `to` now, at `generation`: a cloud Thread
   * another of the person's devices took from the cloud, which never went through this store (docs/device-network.md).
   * Recorded only for a Session still elsewhere on `from` at an older generation, so nothing this store did itself since
   * is undone, and the word heard again changes nothing. Answers how many it recorded.
   */
  movedOn(input: { from: ExecutionOwner; to: ExecutionOwner; sessions: ReadonlyArray<{ id: SessionId; generation: number }>; actor: Actor }): number {
    if (sameOwner(input.to, this.self)) throw new Error("A Thread that comes here comes by its own move")
    return this.write(() => {
      let moved = 0
      for (const session of input.sessions) {
        if (!this.sql("SELECT id FROM sessions WHERE id = ?").get(session.id)) continue
        const execution = this.executionState(session.id)
        if (execution.state !== "elsewhere" || !sameOwner(execution.owner, input.from) || execution.generation >= session.generation) continue
        this.setExecution(session.id, input.to, session.generation, null, input.actor)
        moved += 1
      }
      if (moved) this.forgetPlacements()
      return moved
    })
  }

  private registerOne(facts: JournalFacts, actor: Actor): string {
    for (const binding of facts.bindings)
      if (binding.nativeId) this.sql("INSERT OR IGNORE INTO journal_natives VALUES (?, ?, ?)").run(facts.conversationId, binding.provider, binding.nativeId)
    const known = this.sql("SELECT session_id FROM journals WHERE conversation_id = ?").get(facts.conversationId)
    if (known) {
      const session = SessionRowSchema.parse(known).session_id
      return this.attach(facts, session, actor)
    }
    const session = this.startedIn(facts) ?? (facts.ancestry
      ? this.mintDescendant(facts.ancestry, actor)
      : this.findJournalSession(facts) ?? this.mintSingleton(facts.threadPath ? "captured" : "started", null, actor))
    this.sql("INSERT INTO journals (conversation_id, session_id, created_at, registered_at) VALUES (?, ?, ?, ?)").run(facts.conversationId, session, facts.createdAt, this.now())
    return this.attach(facts, session, actor)
  }

  /**
   * A path identifies one native session wherever it was recorded. A bare
   * native ID is trusted only against another binding that had no path: two
   * stores can share an ID (a Cursor agent and its `chats/` copy) and differ
   * in path and catalog identity.
   */
  private findJournalSession(facts: JournalFacts): string | undefined {
    for (const path of this.journalPaths(facts)) {
      const found = this.locator(path.path)
      if (found && compatible(found, path)) return found.session_id
    }
    for (const binding of facts.bindings) {
      if (binding.path || !binding.nativeId) continue
      const found = this.nativeClaim(binding.provider, binding.nativeId) ?? this.source(binding.provider, binding.nativeId)
      if (found) return found
    }
    return undefined
  }

  /** Record what the journal's bindings name; a different owner is reconciled. */
  private attach(facts: JournalFacts, session: string, actor: Actor): string {
    let current = session
    for (const path of this.journalPaths(facts)) {
      const found = this.locator(path.path)
      if (!found) {
        this.sql("INSERT INTO locators (device_id, path, harness, native_id, session_id, origin) VALUES (?, ?, ?, ?, ?, 'journal')")
          .run(this.deviceId, path.path, path.harness, path.nativeId ?? null, current)
        continue
      }
      if (found.session_id === current || !compatible(found, path)) continue
      current = this.reconcile(current, found.session_id, `journal ${facts.conversationId} and another record share ${path.harness} path`, actor)
    }
    for (const binding of facts.bindings) {
      if (binding.path || !binding.nativeId) continue
      const found = this.nativeClaim(binding.provider, binding.nativeId)
      if (!found) {
        this.sql(CLAIM_NATIVE).run(this.deviceId, binding.provider, binding.nativeId, current)
        this.nativeAdded.push({ harness: binding.provider, nativeId: binding.nativeId, session: current })
        continue
      }
      if (found !== current)
        current = this.reconcile(current, found, `journal ${facts.conversationId} and another record share a ${binding.provider} native session`, actor)
    }
    return current
  }

  private journalPaths(facts: JournalFacts): JournalPath[] {
    const paths: JournalPath[] = facts.bindings.flatMap((binding) =>
      binding.path ? [{ path: this.realPath(binding.path), harness: binding.provider, nativeId: binding.nativeId }] : [])
    // A fork's thread path is its parent's; it identifies nothing of its own.
    const threadPath = facts.threadPath && !facts.ancestry ? this.realPath(facts.threadPath) : undefined
    if (threadPath && !paths.some((entry) => entry.path === threadPath))
      paths.push({ path: threadPath, harness: facts.harness })
    return paths
  }

  /** What this device recorded for a catalog row, by its identity, its path and its native claim. */
  private recorded(ref: SourceRef) {
    const key = ref.identity ?? ref.nativeId
    const located = this.locator(ref.path)
    const byPath = located && compatible(located, ref) ? located.session_id : undefined
    const bySource = this.source(ref.harness, key)
    // A pathless binding's claim speaks only for rows without a distinct
    // identity; a Cursor `chats/` copy never answers to its agent's claim.
    const claimed = key === ref.nativeId ? this.nativeClaim(ref.harness, ref.nativeId) : undefined
    return { key, located, byPath, bySource, claimed }
  }

  private resolveOne(ref: SourceRef, actor: Actor): string {
    const { key, located, byPath, bySource, claimed } = this.recorded(ref)
    let session = bySource ?? byPath ?? claimed
    for (const other of [byPath, claimed])
      if (session && other && other !== session)
        session = this.reconcile(session, other, `${ref.harness} catalog row's path, identity and native claims name different Sessions`, actor)
    if (session) this.adoptFork(session, ref, actor)
    session ??= this.mintImported(ref, actor)
    if (!bySource) {
      this.sql(ADD_SOURCE).run(this.deviceId, ref.harness, key, session, this.now())
      this.nativeAdded.push({ harness: ref.harness, nativeId: key, session })
    }
    if (!located)
      this.sql("INSERT INTO locators (device_id, path, harness, native_id, session_id, origin) VALUES (?, ?, ?, ?, ?, 'catalog')")
        .run(this.deviceId, ref.path, ref.harness, ref.nativeId, session)
    return session
  }

  /**
   * A native session seen for the first time. A fork its harness made joins
   * its parent's Thread as the last tab, the way a fork made in Mako does,
   * unless that Thread is moving or runs elsewhere.
   */
  private mintImported(ref: SourceRef, actor: Actor): string {
    const parent = ref.parentNativeId ? this.nativeSession(ref.harness, ref.parentNativeId) : undefined
    if (!parent) return this.mintSingleton("imported", null, actor)
    const home = this.placeSession(parent).thread
    if (this.oneConversation) return this.mintBeside(home, "fork", "imported", parent, actor)
    const here = this.thread(home)?.sessions.every((member) => this.executionState(member).state === "here")
    if (!here) return this.mintSingleton("imported", parent, actor)
    const session = this.mintSession("imported", parent, actor)
    this.addMember(home, session, actor)
    this.bumpRevisions([home])
    return session
  }

  /**
   * A harness fork imported before its row named a parent stands alone.
   * It joins its parent's Thread once, if nothing depends on it standing
   * alone: never adopted or split before (no parent recorded), alone in an
   * untitled Thread, and no Mako conversation of its own.
   */
  private adoptFork(session: string, ref: SourceRef, actor: Actor): void {
    if (!ref.parentNativeId || this.oneConversation) return
    const current = this.canonical(session)
    if (!current) return
    const row = this.sessionRow(current)
    if (row.origin !== "imported" || row.parent_session || !this.mergeable(current) || this.hasJournals(current)) return
    const parent = this.nativeSession(ref.harness, ref.parentNativeId)
    if (!parent || parent === current || this.descends(parent, current)) return
    const own = this.placeSession(current).thread
    const home = this.placeSession(parent).thread
    if (home === own || !this.thread(home)?.sessions.every((member) => this.executionState(member).state === "here")) return
    this.sql("UPDATE sessions SET parent_session = ? WHERE id = ?").run(parent, current)
    const next = CountSchema.parse(this.sql("SELECT coalesce(max(position) + 1, 0) AS count FROM memberships WHERE thread_id = ?").get(home)).count
    this.sql("UPDATE memberships SET thread_id = ?, position = ?, added_at = ?, added_by = ? WHERE session_id = ?").run(home, next, this.now(), JSON.stringify(actor), current)
    this.sql("UPDATE threads SET merged_into = ? WHERE id = ?").run(home, own)
    this.keepOneWorktreePerThread()
    this.bumpRevisions([home])
  }

  /** The Session behind a native id of this device, however it was first recorded. */
  private nativeSession(harness: string, nativeId: string): string | undefined {
    const found = this.source(harness, nativeId) ?? this.nativeClaim(harness, nativeId) ?? this.locatedNative(harness, nativeId)
    return found ? this.canonical(found) : undefined
  }

  private hasJournals(session: string): boolean {
    return CountSchema.parse(this.sql("SELECT count(*) AS count FROM journals WHERE session_id = ?").get(session)).count > 0
  }

  private locatedNative(harness: string, nativeId: string): string | undefined {
    const found = this.sql("SELECT session_id FROM locators WHERE device_id = ? AND harness = ? AND native_id = ? LIMIT 1").get(this.deviceId, harness, nativeId)
    return found ? SessionRowSchema.parse(found).session_id : undefined
  }

  /**
   * Two Sessions claim one native session. The one that nothing structural
   * depends on joins the other: a Session alone in an untitled Thread, not a
   * fork, child or `+` Session, and not an ancestor of the other. Anything
   * else stays as it is and is reported, never merged by guesswork.
   */
  private reconcile(first: string, second: string, reason: string, actor: Actor): string {
    const a = this.canonical(first)
    const b = this.canonical(second)
    if (!a || !b) throw new Error("A Session in the Thread store has no record")
    if (a === b) return a
    const loser = this.mergeLoser(a, b)
    if (!loser) {
      this.conflict(a, b, reason)
      return a
    }
    const winner = loser === a ? b : a
    this.merge(loser, winner, reason, actor)
    return winner
  }

  private mergeLoser(a: string, b: string): string | undefined {
    if (this.descends(a, b) || this.descends(b, a)) return undefined
    const candidates = [a, b].filter((session) => this.mergeable(session))
    if (candidates.length < 2) return candidates[0]
    // Keep the Session with journals, then the one whose record is oldest:
    // Sessions minted in one migration share a creation time, their journals
    // do not.
    const [left, right] = candidates.map((session) => {
      const journals = FirstJournalSchema.parse(this.sql("SELECT count(*) AS count, min(created_at) AS first FROM journals WHERE session_id = ?").get(session))
      return { session, journals: journals.count, first: journals.first ?? this.sessionRow(session).created_at }
    })
    if (!left || !right) return undefined
    if ((left.journals > 0) !== (right.journals > 0)) return left.journals > 0 ? right.session : left.session
    if (left.first !== right.first) return left.first > right.first ? left.session : right.session
    return left.session > right.session ? left.session : right.session
  }

  private mergeable(session: string): boolean {
    const row = this.sessionRow(session)
    if (row.merged_into || row.origin === "fork" || row.origin === "new") return false
    // A Session that ever moved, or is moving, keeps its identity: another
    // environment may hold records of it.
    const execution = this.executionState(session)
    if (execution.state !== "here" || execution.generation !== 1) return false
    // A harness-made fork the catalog found before Mako's own record of it:
    // only its tab depends on it.
    if (row.origin === "imported" && row.parent_session && !this.hasJournals(session)) return true
    const membership = this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(session)
    if (!membership) return false
    const threadId = MembershipRowSchema.parse(membership).thread_id
    const thread = ThreadRowSchema.parse(this.sql("SELECT id, owner_id, title, title_source, revision, merged_into FROM threads WHERE id = ?").get(threadId))
    // A title Mako generated is no name of the Thread's own, so it holds nothing here.
    if ((thread.title !== null && thread.title_source !== "auto") || thread.merged_into) return false
    return CountSchema.parse(this.sql("SELECT count(*) AS count FROM memberships WHERE thread_id = ?").get(threadId)).count === 1
  }

  private descends(session: string, ancestor: string): boolean {
    let current = this.sessionRow(session).parent_session
    for (let hops = 0; current && hops < 64; hops += 1) {
      if (current === ancestor) return true
      current = this.sessionRow(current).parent_session
    }
    return false
  }

  private merge(loser: string, winner: string, reason: string, actor: Actor): void {
    const membership = MembershipRowSchema.parse(this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(loser))
    const winnerThread = this.placeSession(winner).thread
    this.checkPlaceChange(membership.thread_id)
    this.checkPlaceChange(winnerThread)
    for (const table of ["journals", "sources", "locators", "native_claims"])
      this.sql(`UPDATE ${table} SET session_id = ? WHERE session_id = ?`).run(winner, loser)
    this.sql("UPDATE sessions SET parent_session = ? WHERE parent_session = ?").run(winner, loser)
    this.sql("DELETE FROM memberships WHERE session_id = ?").run(loser)
    this.sql("UPDATE sessions SET merged_into = ? WHERE id = ?").run(winner, loser)
    // A loser that shared its Thread leaves only its tab; the Thread stays.
    const left = CountSchema.parse(this.sql("SELECT count(*) AS count FROM memberships WHERE thread_id = ?").get(membership.thread_id)).count
    if (!left && membership.thread_id !== winnerThread) {
      this.sql("UPDATE threads SET merged_into = ? WHERE id = ?").run(winnerThread, membership.thread_id)
      this.keepOneWorktreePerThread()
    }
    this.sql("INSERT INTO operations (id, kind, digest, actor, result, at) VALUES (?, 'merge', ?, ?, ?, ?)")
      .run(randomUUID(), JSON.stringify({ loser, winner, reason }), JSON.stringify(actor), JSON.stringify({ session: winner }), this.now())
    this.forgetPlacements()
    this.executions.clear()
  }

  private conflict(a: string, b: string, reason: string): void {
    const pair = [a, b].sort().join("\n")
    if (this.reported.has(pair)) return
    this.reported.add(pair)
    this.conflicts.push({ sessions: [SessionIdSchema.parse(a), SessionIdSchema.parse(b)], reason })
    hostWarn("threads", "two Sessions claim one native session; neither was merged", { sessions: `${a} ${b}`, reason })
  }

  /**
   * The Session a `+` tab's first send started in. A journal naming a Session
   * this store never held (the store was recreated) is placed as if it named
   * none: throwing would fail every journal registered in the same batch.
   */
  private startedIn(facts: JournalFacts): string | undefined {
    if (!facts.session) return undefined
    const session = this.canonical(facts.session)
    if (!session)
      hostWarn("threads", "a journal names a Session this store doesn't have; placing it by its records", { conversation: facts.conversationId })
    return session
  }

  /**
   * A fork. Its inherited history names its parent's native session, so only
   * the link to the parent counts, never a match through it. A fork made to
   * join its parent's Thread does so when it can.
   */
  private mintDescendant(ancestry: NonNullable<JournalFacts["ancestry"]>, actor: Actor): string {
    const found = this.sql("SELECT session_id FROM journals WHERE conversation_id = ?").get(ancestry.parentId)
    const parent = found ? this.canonical(SessionRowSchema.parse(found).session_id) ?? null : null
    // A move's fork goes on as its parent's conversation, so it stays in the Thread rather than becoming one beside it.
    if (this.oneConversation && parent && !ancestry.move) return this.mintBeside(this.placeSession(parent).thread, "fork", "fork", parent, actor, this.self, ancestry.session)
    const home = parent && ancestry.placement === "parent-thread" ? this.forkHome(parent) : undefined
    if (!home) return this.mintSingleton("fork", parent, actor, ancestry.session)
    const session = this.mintSession("fork", parent, actor, this.self, ancestry.session)
    this.addMember(home, session, actor)
    // It goes on as the Thread, and its archived source splits off at the next open: the Session first in order keeps
    // the Thread, with its name, purpose and Fins.
    if (this.oneConversation && ancestry.move) {
      // An Apex is never split: its conversation that went on is its newest, last in order, as every reader of an Apex
      // takes its live one. A plain Thread's goes first, so it keeps the Thread when the archived source splits off.
      if (isApex(this.prepared, home)) this.sql("UPDATE memberships SET position = (SELECT max(position) + 1 FROM memberships WHERE thread_id = ?) WHERE session_id = ?").run(home, session)
      else this.sql("UPDATE memberships SET position = (SELECT min(position) - 1 FROM memberships WHERE thread_id = ?) WHERE session_id = ?").run(home, session)
      // The Fins its parent started go on with it, so they don't leave with the archived source at the next split.
      if (parent) handTree(this.prepared, home, session, parent)
    }
    this.sql("UPDATE threads SET revision = revision + 1 WHERE id = ?").run(home)
    return session
  }

  /**
   * The Thread a new fork of `parent` joins: the parent's, unless any Session
   * there runs elsewhere or is moving. A release checks that the moving set
   * is unchanged, so a Thread in transit takes no new member.
   */
  private forkHome(parent: string): ThreadId | undefined {
    const thread = this.thread(this.placeSession(parent).thread)
    if (!thread) return undefined
    return thread.sessions.every((member) => this.executionState(member).state === "here") ? thread.id : undefined
  }

  private mintSingleton(origin: SessionOrigin, parent: string | null, actor: Actor, id?: SessionId): string {
    const session = this.mintSession(origin, parent, actor, this.self, id)
    const thread = randomUUID()
    this.sql("INSERT INTO threads (id, owner_id, created_at, created_by) VALUES (?, ?, ?, ?)")
      .run(thread, this.localPrincipal, this.now(), JSON.stringify(actor))
    this.addMember(ThreadIdSchema.parse(thread), session, actor)
    return session
  }

  /**
   * `owner`: where it runs when that isn't here (a Session its Thread gains in the cloud).
   * `id`: the one the Thread's other place gave it, so the two stores name it alike; else a new one.
   */
  private mintSession(origin: SessionOrigin, parent: string | null, actor: Actor, owner: ExecutionOwner = this.self, id?: SessionId): string {
    const session = id ?? randomUUID()
    if (id && this.sql("SELECT id FROM sessions WHERE id = ?").get(id)) {
      // Said with where it is, so a collision between two stores' IDs names both ends.
      const row = z.object({ origin: z.string(), parent_session: z.string().nullable(), merged_into: z.string().nullable() }).partial().safeParse(this.sql("SELECT origin, parent_session, merged_into FROM sessions WHERE id = ?").get(id)).data
      const member = this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(id)
      throw new Error(`A Session with that ID exists here already: ${id} (${row?.origin ?? "?"}${row?.parent_session ? `, a fork of ${row.parent_session}` : ""}${row?.merged_into ? `, merged into ${row.merged_into}` : ""}, ${member ? `in Thread ${MembershipRowSchema.parse(member).thread_id}` : "in no Thread"})`)
    }
    this.sql("INSERT INTO sessions (id, origin, parent_session, created_at, created_by) VALUES (?, ?, ?, ?, ?)")
      .run(session, origin, parent, this.now(), JSON.stringify(actor))
    this.setExecution(session, owner, 1, null, actor)
    return session
  }

  /**
   * Where a Thread's Sessions run, for a Session it gains: here, or the one owner they all have elsewhere. Refuses a
   * Thread that's moving, or split between owners, naming why.
   */
  private awayOwner(sessions: readonly string[]): ExecutionOwner {
    const executions = sessions.map((member) => this.executionState(member))
    const moving = executions.find((execution) => execution.state !== "here" && execution.state !== "elsewhere")
    if (moving) throw new Error(executionRefusal(moving) ?? "This Thread is moving; open a new tab once the move ends")
    const away = executions.filter((execution) => execution.state === "elsewhere")
    if (!away.length) return this.self
    const [first] = away
    if (!first || first.state !== "elsewhere" || away.length !== executions.length || away.some((execution) => execution.state !== "elsewhere" || !sameOwner(execution.owner, first.owner)))
      throw new Error("This Thread's Sessions run in more than one place; open a new tab once they're together again")
    return first.owner
  }

  /**
   * A conversation that runs where its Thread does, elsewhere (on its cloud machine), recorded here: a `+` tab's into
   * the Session the tab made, or a fork of one of the Thread's conversations into a new Session beside its parent's,
   * under the ID the machine gave it (`forkSession`), so both stores name it alike. Its journal lives there until the
   * Thread comes back; this store knows its Session, so the way back carries it.
   */
  adoptElsewhere(input: { operationId: string; conversationId: string; actor: Actor } & ({ session: SessionId } | { forkOf: string; forkSession: SessionId })): ThreadPlacement {
    const content: OperationContent = "session" in input ? { conversation: input.conversationId, session: input.session } : { conversation: input.conversationId, forkOf: input.forkOf, session: input.forkSession }
    return this.write(() => this.receipt(input.operationId, "adopt-elsewhere", content, input.actor, () => {
      let placement: ThreadPlacement
      if ("session" in input) {
        const membership = this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(input.session)
        if (!membership) throw new Error("That Session isn't in a Thread")
        placement = { thread: ThreadIdSchema.parse(MembershipRowSchema.parse(membership).thread_id), session: input.session }
      } else {
        const parent = this.journalPlacement(input.forkOf)
        if (!parent) throw new Error("The conversation it forks isn't in a Thread")
        const members = this.thread(parent.thread)?.sessions ?? []
        const session = this.mintSession("fork", parent.session, input.actor, this.awayOwner(members), input.forkSession)
        this.addMember(parent.thread, session, input.actor)
        placement = { thread: parent.thread, session: SessionIdSchema.parse(session) }
      }
      const now = this.now()
      this.sql("INSERT OR IGNORE INTO journals (conversation_id, session_id, created_at, registered_at) VALUES (?, ?, ?, ?)").run(input.conversationId, placement.session, now, now)
      this.sql("UPDATE threads SET revision = revision + 1 WHERE id = ?").run(placement.thread)
      this.forgetPlacements()
      return placement
    }, PlacementSchema))
  }

  private addMember(thread: ThreadId, session: string, actor: Actor): void {
    const next = CountSchema.parse(this.sql("SELECT coalesce(max(position) + 1, 0) AS count FROM memberships WHERE thread_id = ?").get(thread)).count
    this.sql("INSERT INTO memberships (session_id, thread_id, position, added_at, added_by) VALUES (?, ?, ?, ?, ?)").run(session, thread, next, this.now(), JSON.stringify(actor))
  }

  /**
   * A caller-minted operation ID is accepted once. Repeating it returns the
   * first result; reusing it for different content is refused.
   */
  private receipt<T>(id: string, kind: string, content: OperationContent, actor: Actor, work: () => T, schema: z.ZodType<T>): T {
    z.string().uuid().parse(id)
    ActorSchema.parse(actor)
    const digest = operationDigest(kind, content, actor)
    const found = this.sql("SELECT kind, digest, result FROM operations WHERE id = ?").get(id)
    if (found) {
      const row = OperationRowSchema.parse(found)
      if (row.kind !== kind || row.digest !== digest) throw new ThreadOperationConflictError(id)
      return schema.parse(JSON.parse(row.result))
    }
    const result = work()
    this.sql("INSERT INTO operations (id, kind, digest, actor, result, at) VALUES (?, ?, ?, ?, ?, ?)").run(id, kind, digest, JSON.stringify(actor), JSON.stringify(result), this.now())
    return result
  }

  /**
   * A Thread has one worktree per device. Where a merge leaves one with two,
   * the first stays its own; the later one's folder and branch stay on disk
   * as a worktree Mako didn't make.
   */
  private keepOneWorktreePerThread(): void {
    this.forgetWorktrees()
    this.worktreeFolders.clear()
    const seen = new Set<string>()
    for (const found of this.db.prepare("SELECT path, thread_id, device_id FROM thread_worktrees ORDER BY created_at").all()) {
      const row = z.object({ path: z.string(), thread_id: z.string(), device_id: z.string() }).parse(found)
      const key = `${this.thread(ThreadIdSchema.parse(row.thread_id))?.id ?? row.thread_id}\0${row.device_id}`
      if (seen.has(key)) {
        this.db.prepare("DELETE FROM thread_worktrees WHERE path = ?").run(row.path)
        this.db.prepare("DELETE FROM thread_worktree_repositories WHERE checkout = ?").run(row.path)
      } else seen.add(key)
    }
  }

  /**
   * Closes every internal reviewer run's edge an earlier build left open: one Apex held 130 of them, each read as an
   * open delegation by whatever walks the open ones. Looked for at every open, since a build from before the rule may
   * share the store and leave more; it finds none once they're closed. An older build reads each as a closed edge.
   */
  private closeInternalRuns(): void {
    const open = this.db.prepare(`SELECT record FROM thread_parents WHERE closed_at IS NULL
      AND json_extract(record, '$.origin') = 'discovered' AND json_extract(record, '$.run.nativeAgent.kind') = 'internal-review'`).all()
    const close = this.db.prepare("UPDATE thread_parents SET record = ?, closed_at = ? WHERE child_thread = ?")
    const at = this.now()
    for (const row of open) {
      const parsed = ThreadParentSchema.safeParse(JSON.parse(RecordRowSchema.parse(row).record))
      if (!parsed.success || !internalDiscoveredRun(parsed.data) || parsed.data.closedAt !== undefined) continue
      close.run(JSON.stringify({ ...parsed.data, closedAt: at, closedReason: INTERNAL_RUN_CLOSE }), at, parsed.data.child)
    }
  }

  private migrate(self: ExecutionOwner | undefined): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS journal_accounts (
      conversation TEXT PRIMARY KEY, session TEXT NOT NULL, thread TEXT NOT NULL, owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS fin_launches (
        conversation TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, thread TEXT NOT NULL, owner TEXT NOT NULL, device TEXT NOT NULL,
        parent TEXT NOT NULL, parent_session TEXT NOT NULL, op TEXT UNIQUE NOT NULL, edge_at INTEGER NOT NULL, started_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS session_reservations (
        session TEXT PRIMARY KEY, thread TEXT NOT NULL, owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS journal_natives (
        conversation TEXT NOT NULL, harness TEXT NOT NULL, native TEXT NOT NULL,
        PRIMARY KEY (conversation, harness, native));
      CREATE TABLE IF NOT EXISTS placed_admissions (op TEXT PRIMARY KEY, device TEXT NOT NULL, admitted TEXT, owner TEXT, at INTEGER NOT NULL)`)
    this.db.exec(EXECUTION_TABLES)
    this.db.exec(PLACEMENT_LOG)
    this.db.prepare("DELETE FROM placement_changes WHERE seq <= (SELECT max(seq) FROM placement_changes) - ?").run(PLACEMENT_LOG_KEEP)
    this.db.exec("DROP TABLE IF EXISTS regroups")
    this.db.exec(WORKTREE_TABLE)
    this.db.exec(WORKTREE_REPOSITORY_TABLE)
    this.db.exec(RETIRED_WORKTREE_TABLE)
    this.keepOneWorktreePerThread()
    this.db.exec(ENVIRONMENT_TABLE)
    this.db.exec(PURPOSE_TABLE)
    this.db.exec(MARK_TABLE)
    this.db.exec(ISSUE_TABLE)
    this.db.exec(EDGE_TABLES)
    // A placement's mark lasts until its start launches: one a stopped host left goes once its start has an edge, or
    // is a day old.
    this.db.prepare("DELETE FROM placed_admissions WHERE at < ? OR op IN (SELECT op FROM thread_parents)").run(this.now() - PLACED_MARK_KEEP_MS)
    this.db.exec(APEX_TABLES)
    this.db.exec(API_RUN_TABLE)
    this.closeInternalRuns()
    // Delegate, retired, made forks with a task; their Sessions are forks.
    this.db.exec("UPDATE sessions SET origin = 'fork' WHERE origin = 'delegation'")
    const columns = new Set(this.db.prepare("PRAGMA table_info(threads)").all().map((row) => ColumnRowSchema.parse(row).name))
    for (const column of TITLE_COLUMNS)
      if (!columns.has(column.slice(0, column.indexOf(" ")))) this.db.exec(`ALTER TABLE threads ADD COLUMN ${column}`)
    this.db.exec(TITLE_TABLES)
    this.db.prepare("DELETE FROM title_changes WHERE seq <= (SELECT max(seq) FROM title_changes) - ?").run(PLACEMENT_LOG_KEEP)
    const stored = this.meta("self")
    if (stored === undefined) {
      const owner = self ?? { kind: "device", device: DeviceIdSchema.parse(this.meta("device")) }
      this.db.prepare("INSERT INTO store_meta (key, value) VALUES ('self', ?)").run(JSON.stringify(ExecutionOwnerSchema.parse(owner)))
    } else if (self && !sameOwner(ExecutionOwnerSchema.parse(JSON.parse(stored)), self)) {
      throw new Error("This Thread store executes for another environment")
    }
    const [kind, id] = ownerColumns(ExecutionOwnerSchema.parse(JSON.parse(z.string().parse(this.meta("self")))))
    const actor: Actor = { kind: "service", name: "migration" }
    // Sessions from before migration 2, or minted since by an older build.
    this.db.prepare(`INSERT INTO executions (session_id, owner_kind, owner_id, generation, move_id, updated_at, updated_by)
      SELECT id, ?, ?, 1, NULL, ?, ? FROM sessions
      WHERE merged_into IS NULL AND NOT EXISTS (SELECT 1 FROM executions WHERE session_id = sessions.id)`)
      .run(kind, id, this.now(), JSON.stringify(actor))
    this.db.exec(SPLIT_TABLES)
    keepPlaceSources(this.db)
    if (this.oneConversation) {
      const self = ExecutionOwnerSchema.parse(JSON.parse(z.string().parse(this.meta("self"))))
      const counts = splitThreads(this.db, { self, now: this.now(), actor, ...(this.afterSplitThread && { afterThread: this.afterSplitThread }) })
      const { unplaced, ...counted } = counts
      if (counts.threads || counts.deferred) hostLog("threads", "split Threads into one conversation each", { ...counted, unplaced: unplaced.length, ...(unplaced.length && { unplacedFins: unplaced.join(" ") }) })
      // Repairs for stores an earlier build split: Threads beside a Fin take their sibling edge, and Mako's check-in
      // leaves conversations that no longer lead Fins. Both find nothing to do the second time.
      const beside = placeBesideFins(this.db, actor, this.now())
      const retired = retireStaleCheckIns(this.db, this.now())
      if (beside || retired.length) hostLog("threads", "repaired Threads after the split", { beside, retired: retired.length })
    }
    this.db.prepare("INSERT OR IGNORE INTO store_migrations (version, applied_at) VALUES (?, ?)").run(THREAD_STORE_MIGRATION, this.now())
  }

  /** A Session without a row was minted here by a build that predates ownership. */
  private executionState(session: string): SessionExecution {
    const found = this.sql("SELECT owner_kind, owner_id, generation, move_id FROM executions WHERE session_id = ?").get(session)
    return this.executionFrom(found ? ExecutionRowSchema.parse(found) : undefined)
  }

  /** A Session's execution from its row; one with none runs here, as every Session did before executions were kept. */
  private executionFrom(row: ExecutionRow | undefined): SessionExecution {
    if (!row) return { state: "here", owner: this.self, generation: 1 }
    const move = row.move_id ? this.moveRow(MoveIdSchema.parse(row.move_id)) : undefined
    if (row.owner_kind === null || row.owner_id === null) {
      if (!move) throw new Error("A Session in transit has no move in the Thread store")
      return { state: "in-transit", generation: row.generation, move: move.id, target: ownerFrom(move.target_kind, move.target_id) }
    }
    const owner = ownerFrom(row.owner_kind, row.owner_id)
    if (!sameOwner(owner, this.self)) return { state: "elsewhere", owner, generation: row.generation }
    if (move?.phase === "leaving")
      return { state: "leaving", owner, generation: row.generation, move: move.id, target: ownerFrom(move.target_kind, move.target_id) }
    return { state: "here", owner, generation: row.generation }
  }

  private setExecution(session: string, owner: ExecutionOwner | null, generation: number, move: MoveId | null, actor: Actor): void {
    const [kind, id] = owner ? ownerColumns(owner) : [null, null]
    this.sql(`INSERT INTO executions (session_id, owner_kind, owner_id, generation, move_id, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET
      owner_kind = excluded.owner_kind, owner_id = excluded.owner_id, generation = excluded.generation,
      move_id = excluded.move_id, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(session, kind, id, generation, move, this.now(), JSON.stringify(actor))
    this.executions.clear()
  }

  private insertMove(input: {
    move: MoveId
    thread: ThreadId
    source: ExecutionOwner
    target: ExecutionOwner
    phase: z.infer<typeof MovePhaseSchema>
    handoff: string | null
    outcome: string | null
    actor: Actor
  }): void {
    const [sourceKind, sourceId] = ownerColumns(input.source)
    const [targetKind, targetId] = ownerColumns(input.target)
    const now = this.now()
    this.sql(`INSERT INTO moves (id, thread_id, source_kind, source_id, target_kind, target_id, phase, handoff, outcome, created_at, created_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.move, input.thread, sourceKind, sourceId, targetKind, targetId, input.phase, input.handoff, input.outcome, now, JSON.stringify(input.actor), now)
  }

  private setMovePhase(move: MoveId, phase: z.infer<typeof MovePhaseSchema>, columns: { handoff?: string; outcome?: string }): void {
    this.sql("UPDATE moves SET phase = ?, handoff = coalesce(?, handoff), outcome = coalesce(?, outcome), updated_at = ? WHERE id = ?")
      .run(phase, columns.handoff ?? null, columns.outcome ?? null, this.now(), move)
    this.executions.clear()
  }

  private moveRow(move: MoveId): MoveRow | undefined {
    const found = this.sql(`SELECT id, thread_id, source_kind, source_id, target_kind, target_id, phase, handoff, outcome
      FROM moves WHERE id = ?`).get(move)
    return found ? MoveRowSchema.parse(found) : undefined
  }

  private leavingMove(id: MoveId): MoveRow {
    const move = this.moveRow(MoveIdSchema.parse(id))
    if (!move || !sameOwner(ownerFrom(move.source_kind, move.source_id), this.self)) throw new Error("This store never started that move")
    if (move.phase !== "leaving") throw new Error(`This move was already ${move.phase}`)
    return move
  }

  /** Reserve before starting or messaging. Only the digest sees the brief. A lost reply cannot authorize another send. */
  reserveProjectHandoff(id: string, session: string, handoff: NonNullable<OperationContent["handoff"]>) {
    let first = false
    const result = this.write(() => this.receipt<z.infer<typeof HandoffReceipt>>(id, "project-handoff", { handoff }, { kind: "agent", session: SessionIdSchema.parse(session) }, () => {
      first = true
      return { stage: "reserved" }
    }, HandoffReceipt))
    return { first, result }
  }

  /** Only the reserving call advances the receipt. Keep the original actor and digest for every inspection. */
  recordProjectHandoff(id: string, conversation: string, request?: string): void {
    const result = HandoffReceipt.parse(request ? { stage: "accepted", conversation, request } : { stage: "sending", conversation })
    this.write(() => {
      this.sql("UPDATE operations SET result = ? WHERE id = ? AND kind = 'project-handoff'").run(JSON.stringify(result), id)
    })
  }

  /** Check one coordinator without reading the entire account inventory. An unclaimed journal stays local. */
  journalBelongsTo(conversation: string, owner: string | undefined): boolean {
    const row = this.sql("SELECT owner FROM journal_accounts WHERE conversation = ?").get(conversation)
    return row ? JournalOwnerRowSchema.parse(row).owner === owner : owner === undefined
  }

  /** The one account every journal of `journals` was launched for here, none still being vouched for; else none. */
  private journalsAccount(journals: readonly string[]): string | undefined {
    const owners = new Set<string>()
    for (const journal of journals) {
      const row = this.sql("SELECT owner FROM journal_accounts WHERE conversation = ?").get(journal)
      const owner = row ? JournalOwnerRowSchema.parse(row).owner : null
      if (!owner || owner === PENDING_FIN) return undefined
      owners.add(owner)
    }
    const [account] = owners
    return owners.size === 1 ? account : undefined
  }

  /**
   * The account a handoff carries for its journals. From a cloud machine, which no account signs in to and whose
   * handoff this device writes itself (`CloudReturns`), it's this store's own word: the account its release of the
   * Thread to that machine carried. From another device, that device's.
   */
  private carriedAccount(handoff: Handoff): string | undefined {
    if (handoff.source.kind !== "cloud") return handoff.account
    const [kind, id] = ownerColumns(handoff.source)
    const [selfKind, selfId] = ownerColumns(this.self)
    const row = this.sql(`SELECT handoff FROM moves WHERE thread_id = ? AND source_kind = ? AND source_id = ? AND target_kind = ? AND target_id = ?
      AND handoff IS NOT NULL ORDER BY created_at DESC LIMIT 1`).get(handoff.thread.id, selfKind, selfId, kind, id)
    return row ? HandoffSchema.parse(JSON.parse(HandoffRowSchema.parse(row).handoff)).account : undefined
  }

  private releasedMove(id: MoveId): ReleasedMove {
    const move = this.moveRow(MoveIdSchema.parse(id))
    if (!move?.handoff || !sameOwner(ownerFrom(move.source_kind, move.source_id), this.self))
      throw new Error("This store never released that move")
    return { move, handoff: HandoffSchema.parse(JSON.parse(move.handoff)) }
  }

  /** The destination's record of a handoff it answered, so a repeat gets the same answer. */
  private recordArrival(handoff: Handoff, phase: "arrived" | "refused", outcome: string, actor: Actor): void {
    this.insertMove({
      move: handoff.move,
      thread: handoff.thread.id,
      source: handoff.source,
      target: handoff.target,
      phase,
      handoff: JSON.stringify(handoff),
      outcome,
      actor,
    })
  }

  /**
   * Write a handed-off Thread under its own identities. Its native sessions,
   * paths and claims are the source's and stay there; journals arrive by ID
   * and carry their bindings through the journal transfer.
   */
  private acceptThread(handoff: Handoff, actor: Actor): void {
    const { thread } = handoff
    const now = this.now()
    this.sql("INSERT OR IGNORE INTO principals (id, kind, label, created_at) VALUES (?, 'person', NULL, ?)").run(thread.owner, now)
    const existing = this.sql("SELECT id, owner_id, title, title_source, revision, merged_into FROM threads WHERE id = ?").get(thread.id)
    if (!existing) {
      this.sql("INSERT INTO threads (id, owner_id, title, title_source, original_title, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(thread.id, thread.owner, thread.title ?? null, thread.titleSource ?? null, thread.originalTitle ?? null, handoff.releasedAt, JSON.stringify(actor))
    } else {
      if (ThreadRowSchema.parse(existing).merged_into) throw new Error("The Thread in this handoff was merged here")
      this.sql(`UPDATE threads SET title = ?, title_source = ?, original_title = coalesce(original_title, ?),
        title_revision = title_revision + 1, revision = revision + 1 WHERE id = ?`)
        .run(thread.title ?? null, thread.titleSource ?? null, thread.originalTitle ?? null, thread.id)
    }
    for (const session of [...handoff.sessions].sort((left, right) => left.position - right.position)) {
      if (!this.sql("SELECT id FROM sessions WHERE id = ?").get(session.id)) {
        // A parent in a Thread that stayed behind is named in the handoff only.
        const parent = session.parent && this.sql("SELECT id FROM sessions WHERE id = ?").get(session.parent) ? session.parent : null
        this.sql("INSERT INTO sessions (id, origin, parent_session, created_at, created_by) VALUES (?, ?, ?, ?, ?)")
          .run(session.id, session.origin, parent, handoff.releasedAt, JSON.stringify(actor))
      }
      if (this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(session.id))
        this.sql("UPDATE memberships SET thread_id = ?, position = ? WHERE session_id = ?").run(thread.id, session.position, session.id)
      else
        this.sql("INSERT INTO memberships (session_id, thread_id, position, added_at, added_by) VALUES (?, ?, ?, ?, ?)").run(session.id, thread.id, session.position, now, JSON.stringify(actor))
      for (const journal of session.journals)
        this.sql("INSERT OR IGNORE INTO journals (conversation_id, session_id, created_at, registered_at) VALUES (?, ?, ?, ?)").run(journal, session.id, handoff.releasedAt, now)
    }
    // The Thread coming back proves the destination claimed what this store
    // released, even if its receipt never arrived.
    this.sql("UPDATE moves SET phase = 'arrived', updated_at = ? WHERE thread_id = ? AND phase = 'released' AND source_kind = ? AND source_id = ?")
      .run(now, thread.id, ...ownerColumns(this.self))
    this.forgetPlacements()
  }

  private nativeSessions(harness: string, nativeId: string): string[] {
    return this.sql(`SELECT session_id FROM locators WHERE device_id = ? AND harness = ? AND native_id = ?
      UNION SELECT session_id FROM native_claims WHERE device_id = ? AND harness = ? AND native_id = ?
      UNION SELECT session_id FROM sources WHERE device_id = ? AND harness = ? AND key = ?`)
      .all(this.deviceId, harness, nativeId, this.deviceId, harness, nativeId, this.deviceId, harness, nativeId)
      .map((row) => SessionRowSchema.parse(row).session_id)
  }

  private journalsOf(session: string): string[] {
    return this.sql("SELECT conversation_id FROM journals WHERE session_id = ? ORDER BY created_at, conversation_id").all(session)
      .map((row) => JournalRowSchema.parse(row).conversation_id)
  }

  private placeSession(session: string): ThreadPlacement {
    const current = this.canonical(session)
    const membership = current && this.sql("SELECT thread_id FROM memberships WHERE session_id = ?").get(current)
    if (!current || !membership) throw new Error("A Session in the Thread store has no Thread")
    return { thread: ThreadIdSchema.parse(MembershipRowSchema.parse(membership).thread_id), session: SessionIdSchema.parse(current) }
  }

  private canonical(session: string): string | undefined {
    let current = session
    for (let hops = 0; hops < 64; hops += 1) {
      const found = this.sql("SELECT id, origin, parent_session, created_at, merged_into FROM sessions WHERE id = ?").get(current)
      if (!found) return undefined
      const row = SessionDetailSchema.parse(found)
      if (!row.merged_into) return row.id
      current = row.merged_into
    }
    throw new Error("A Session merge chain in the Thread store does not end")
  }

  private sessionRow(session: string): z.infer<typeof SessionDetailSchema> {
    const found = this.sql("SELECT id, origin, parent_session, created_at, merged_into FROM sessions WHERE id = ?").get(session)
    if (!found) throw new Error("A Session in the Thread store has no record")
    return SessionDetailSchema.parse(found)
  }

  private locator(path: string): z.infer<typeof LocatorRowSchema> | undefined {
    const found = this.sql("SELECT session_id, harness, native_id FROM locators WHERE device_id = ? AND path = ?").get(this.deviceId, path)
    return found ? LocatorRowSchema.parse(found) : undefined
  }

  private source(harness: string, key: string): string | undefined {
    const found = this.sql("SELECT session_id FROM sources WHERE device_id = ? AND harness = ? AND key = ?").get(this.deviceId, harness, key)
    return found ? SessionRowSchema.parse(found).session_id : undefined
  }

  private nativeClaim(harness: string, nativeId: string): string | undefined {
    const found = this.sql("SELECT session_id FROM native_claims WHERE device_id = ? AND harness = ? AND native_id = ?").get(this.deviceId, harness, nativeId)
    return found ? SessionRowSchema.parse(found).session_id : undefined
  }

  /** The store's statements for the split's helpers (`thread-split.ts`), through `sql` so what's held forgets their writes. */
  private readonly prepared: Statements = { prepare: (text) => this.sql(text) }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (!statement) {
      statement = this.db.prepare(text)
      this.statements.set(text, statement)
      const held = heldBy(text)
      if (held === "edges" || held === "both") this.edgeWrites.add(text)
      if (held === "threads" || held === "both") this.threadWrites.add(text)
      if (writesAnswersOrAsides(text)) this.answerWrites.add(text)
      if (writesExecutions(text)) this.executionWrites.add(text)
      if (writesPublication(text)) this.publicationWrites.add(text)
    }
    // Asked for to be run: what the edges are read from is about to change.
    if (this.publicationWrites.has(text)) this.published = undefined
    if (this.edgeWrites.has(text)) {
      this.edgesEpoch += 1
      // A claim or a source of this device's is added where it's written (`nativeAdded`); anything else reads them again.
      if (text !== CLAIM_NATIVE && text !== ADD_SOURCE && changesChildNatives(text)) this.nativeEpoch += 1
    }
    if (this.threadWrites.has(text)) this.threadsTouched = true
    if (this.answerWrites.has(text)) this.answersTouched = true
    if (this.executionWrites.has(text)) this.executionsTouched = true
    return statement
  }

  private meta(key: string): string | undefined {
    const found = this.db.prepare("SELECT value FROM store_meta WHERE key = ?").get(key)
    return found ? MetaRowSchema.parse(found).value : undefined
  }

  /**
   * `data_version` moves only for other connections' commits; this host's own are consumed in `write`.
   *
   * With `versionPerTurn` a read looks once in a turn of the event loop: what this store holds in memory of another
   * process's commit (its placements, executions, edges, titles, its format) is dropped by the first read of the turn
   * after it landed, and by every write at once (`now`), inside its transaction, so a write never goes on a format a
   * newer Mako raised or over a change it hasn't consumed. A read that goes to SQLite sees the commit as ever. Asked at every read, the pragma was 36%
   * of the host's thread with 30 Fins at work: a batch's listeners read the store hundreds of times in one turn, in
   * which no answer they act on can have changed (nothing here waits on another process within a turn).
   */
  private syncVersion(now = false): void {
    if (this.versionRead && !now) return
    if (this.versionPerTurn && !this.versionRead) {
      this.versionRead = true
      // The check phase ends the turn: whatever runs after it, a timer or a socket's read, looks again.
      setImmediate(() => { this.versionRead = false }).unref()
    }
    if (this.reader?.refresh()) {
      this.db = this.reader.database
      this.statements.clear()
      this.dataVersion = -1
      this.reopened += 1
    }
    const version = VersionSchema.parse(this.sql("PRAGMA data_version").get()).data_version
    if (version === this.dataVersion) return
    this.dataVersion = version
    // Another host committed: a newer Mako may have raised the format since this one opened.
    if (!this.reader) this.format = readStoreFormat(this.db, "store_meta") ?? this.format
    this.executions.clear()
    this.edgesEpoch += 1
    this.nativeEpoch += 1
    this.committed(true)
    this.consumeChanges(true)
  }

  private consumeChanges(external: boolean): void {
    const titles = this.sql("SELECT seq, thread_id FROM title_changes WHERE seq > ? ORDER BY seq").all(this.titleSeq)
      .map((row) => TitleChangeRowSchema.parse(row))
    for (const row of titles) if (external) this.externalTitles.add(row.thread_id)
    this.titleSeq = titles.at(-1)?.seq ?? this.titleSeq
    const rows = this.sql("SELECT seq, session_id FROM placement_changes WHERE seq > ? ORDER BY seq").all(this.changeSeq)
      .map((row) => PlacementChangeRowSchema.parse(row))
    const first = rows[0]
    if (!first) return
    // Rows are consecutive unless an open pruned past this host's position.
    if (first.seq !== this.changeSeq + 1) {
      this.forgetPlacements()
      if (external) this.externalAll = true
    } else {
      for (const row of rows) {
        this.forgetSession(row.session_id)
        if (external) this.external.add(row.session_id)
      }
    }
    this.changeSeq = rows.at(-1)?.seq ?? this.changeSeq
  }

  /** Invalidate shared views after a commit or rollback; worktree inputs have their own local boundaries. */
  private committed(external = false): void {
    this.revision += 1
    // What each Session's execution is read from (`executionsOf`): it stands through a commit that wrote none of it, as
    // the Thread records do. Dropped at every commit, the account's report read every row's execution again at each
    // of 30 Fins' turns (2026-12-04).
    if (external || this.executionsTouched) this.executionsSeen.clear()
    this.executionsTouched = false
    this.titlesSeen.clear()
    this.listingSeen.clear()
    // Each Thread's record and conversations stand through a commit that wrote none of what they're read from: read
    // again at every commit, 30 Fins ending their turns at once re-read every Fin's of 356 for each of their commits.
    if (external) {
      this.published = undefined
      this.dropHeld()
    } else if (this.threadsTouched) {
      this.conversationsSeen.clear()
      this.threadsSeen.clear()
      this.threadsTouched = false
    }
    // A roster looks up even reports with no answer. Keep those misses through unrelated commits,
    // but cap how many old report IDs a long run with no questions can leave behind.
    if (external || this.answersTouched || this.answersSeen.size + this.asidesSeen.size > 8192) {
      this.reportAsksSeen.clear()
      this.answersSeen.clear()
      this.asidesSeen.clear()
      this.childAsidesSeen.clear()
    }
    this.answersTouched = false
    this.limitNoticesSeen.clear()
    this.forksSeen.clear()
    this.groupsSeen = undefined
    if (external) this.forgetWorktrees()
  }

  /**
   * This device's worktrees may have changed: read again at the next ask. Their resolved folders stay through another
   * process's commit, which changes no folder on disk: only this store's own worktree writes let them go.
   */
  private forgetWorktrees(): void {
    this.worktreesSeq += 1
    this.worktreesSeen = undefined
  }

  private worktreeFolder(path: string): string {
    let folder = this.worktreeFolders.get(path)
    if (folder === undefined) this.worktreeFolders.set(path, folder = realPath(path))
    return folder
  }

  private remember(key: string, placed: ThreadPlacement): void {
    const before = this.placements.get(key)
    if (before?.thread !== placed.thread || before.session !== placed.session) this.placementEpoch += 1
    this.placements.set(key, placed)
    const keys = this.keysBySession.get(placed.session)
    if (keys) keys.add(key)
    else this.keysBySession.set(placed.session, new Set([key]))
  }

  private forgetSession(session: string): void {
    this.placementEpoch += 1
    for (const key of this.keysBySession.get(session) ?? []) this.placements.delete(key)
    this.keysBySession.delete(session)
  }

  private forgetPlacements(): void {
    this.placementEpoch += 1
    this.placements.clear()
    this.keysBySession.clear()
  }

  private write<T>(work: () => T): T {
    const newer = this.newer
    if (newer) throw declinedThreads(newer)
    if (this.reader) throw new ReadOnlyStoreError("The Thread store")
    if (this.depth > 0) return work()
    this.db.exec("BEGIN IMMEDIATE")
    this.depth += 1
    let result: T
    let moved: boolean
    try {
      // Other hosts' commits before this one are theirs; the rest are this write's.
      this.syncVersion(true)
      const raised = this.newer
      if (raised) throw declinedThreads(raised)
      result = work()
      this.db.exec("COMMIT")
      this.committed()
      this.consumeChanges(false)
      moved = this.edgesMoved
      this.edgesMoved = false
    } catch (error) {
      this.db.exec("ROLLBACK")
      this.edgesMoved = false
      this.published = undefined
      this.forgetPlacements()
      this.executions.clear()
      this.edgesEpoch += 1
      this.nativeEpoch += 1
      this.committed()
      // A newer Mako's guard stopped the write inside SQLite: it raised the format after this check.
      if (error instanceof Error && guardRefused(error)) {
        this.format = readStoreFormat(this.db, "store_meta") ?? this.format
        const guarded = this.newer
        if (guarded) throw declinedThreads(guarded)
      }
      throw error
    } finally {
      this.depth -= 1
    }
    // After the transaction has closed: a listener sees the committed store, may write in a transaction of its own,
    // and its failure is its own, never the write's that has already committed.
    if (moved) this.edgesHeard()
    return result
  }

  private edgesHeard(): void {
    for (const listener of this.edgeListeners) {
      try {
        listener()
      } catch (error) {
        hostLog("threads", "an edge listener failed", { error: error instanceof Error ? error.message : String(error) })
      }
    }
  }
}

export class SharedMovePlaceError extends Error {
  constructor() {
    super("Another Thread shares this worktree. Keep working on the current device or start a separate Thread in its own worktree.")
  }
}

interface JournalPath { path: string; harness: string; nativeId?: string }

/** The Thread's name as a row shows it: an unsourced title is the user's, and one Mako generated says so (`auto`). */
function titleEntry(row: TitleRow): ThreadTitleEntry {
  const thread = ThreadIdSchema.parse(row.id)
  if (row.title === null) return { thread, title: null }
  return { thread, title: row.title, source: row.title_source ?? "user" }
}

/** `ThreadStore.generatedTitleOpen`, of the Thread's row at `now`. */
function titleOpen(row: z.infer<typeof GeneratedTitleRowSchema>, now: number): boolean {
  if (row.title !== null || (row.auto_context !== null && row.auto_context !== "asked")) return false
  return row.title_pending_at === null || row.title_pending_at <= now - TITLE_LEASE_MS
}

function ownerColumns(owner: ExecutionOwner): ["device" | "cloud", string] {
  return owner.kind === "device" ? ["device", owner.device] : ["cloud", owner.runtime]
}

function ownerFrom(kind: "device" | "cloud", id: string): ExecutionOwner {
  return ExecutionOwnerSchema.parse(kind === "device" ? { kind, device: id } : { kind, runtime: id })
}

/** A NUL can't start a harness name, so a journal's key never meets a catalog row's. */
function journalPlacementKey(conversationId: string): string {
  return `\0journal\n${conversationId}`
}

/** A batch's forks after the parents they name, so a fork finds its parent's Thread. */
function parentsFirst<T extends { ref: SourceRef }>(entries: readonly T[]): T[] {
  const byNative = new Map(entries.map((entry) => [`${entry.ref.harness}\n${entry.ref.nativeId}`, entry]))
  const depth = new Map<T, number>()
  const measure = (entry: T, seen: number): number => {
    const known = depth.get(entry)
    if (known !== undefined) return known
    const parent = entry.ref.parentNativeId ? byNative.get(`${entry.ref.harness}\n${entry.ref.parentNativeId}`) : undefined
    const found = parent && parent !== entry && seen < 64 ? measure(parent, seen + 1) + 1 : 0
    depth.set(entry, found)
    return found
  }
  return entries.map((entry, index) => ({ entry, index, depth: measure(entry, 0) }))
    .sort((left, right) => left.depth - right.depth || left.index - right.index)
    .map(({ entry }) => entry)
}

function placementKey(ref: SourceRef): string {
  return `${ref.harness}\n${ref.path}\n${ref.identity ?? ""}\n${ref.nativeId}`
}

/** A recorded path matches only the same harness and, when both name one, the same native session. */
function compatible(
  found: { harness: string; native_id: string | null },
  entry: { harness: string; nativeId?: string }
): boolean {
  return found.harness === entry.harness && (!found.native_id || !entry.nativeId || found.native_id === entry.nativeId)
}

/** A child's name among its parent's children: a few words of `title`, with a number when that's taken. */
export function uniqueName(title: string, taken: ReadonlySet<string>): string {
  const words = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).slice(0, 4).join("-") || "agent"
  const base = words.slice(0, 60)
  if (!taken.has(base)) return base
  for (let index = 2; ; index += 1) if (!taken.has(`${base}-${index}`)) return `${base}-${index}`
}

function markEntry(thread: string, row: z.infer<typeof MarkRowSchema>): ThreadMarkEntry {
  const status = WorkStatusSchema.safeParse(row.status)
  return {
    thread,
    status: status.success ? status.data : null,
    statusAt: status.success ? row.status_at : null,
    // Older hosts read an unfamiliar author as the person. Replacing the status always clears the request too.
    ...(row.status === "done" && row.status_by?.startsWith("person:") && { doneRequest: DoneRequestSchema.parse(row.status_by.slice(7)) }),
    by: status.success ? (row.status_by === "pull" || row.status_by === "issue" ? row.status_by : "person") : null,
    unreadAt: row.unread_at,
  }
}
