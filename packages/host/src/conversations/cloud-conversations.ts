import { displayBinding } from "./copy-binding.js"
import { SelectedCopies } from "./selected-copies.js"
import type { MethodTable } from "../base/methods.js"
import { absolutePath, insideOf } from "../base/path-style.js"
import { pathInside, plainPath } from "../contracts/worktree-paths.js"
import { LINKED_EVIDENCE, NO_TRANSCRIPT_COPY, OFFLINE_FILE, withheldFile } from "../contracts/git-workspace-search.js"
import { assetDigest, PEER_IMAGE } from "../contracts/retained-image.js"
import { askDirectTail } from "../contracts/direct-routes.js"
import { placedView, journalId, VIEW_PREFIX } from "../contracts/placed-view.js"
import { PlacedViews, viewAddress } from "./placed-views.js"
import { peerGrant, type PeerHistoryAccess } from "./peer-history-access.js"
import type { CarriedAuth } from "@mako/protocol/device-trust"
import { peerWorkspaceRead, workspaceChanged, workspaceDigest, workspaceFilePath } from "./peer-workspace.js"
import type { Git } from "@mako/git"
import { SYNC_WINDOW_MS, worktreeActivity } from "../contracts/sync-window.js"
import { snapshotReply } from "./worktree-snapshot.js"
import { WorktreeCopies, type WorktreeProjects, type WorktreeTarget } from "./worktree-copies.js"
import type { PeerWorkspaceRead, ProjectRequest, SavedWorktreeReply, SavedWorktreeRequest } from "../contracts/synced-project.js"
import type { RecentProjects } from "./recent-projects.js"
import type { LiveListing } from "../contracts/host-events-boot.js"
import { HostCallInputs } from "../contracts/host-call-inputs.js"
import { prepareFiles, type UploadCall } from "./prompt-files.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { remotePromptArgs } from "./remote-prompt.js"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { LinkClosedError, NothingArrivedError, PROBE_ANSWER_MS, RouteMovedError, SILENT_WHILE_WORKING_MS, StreamCursor, followAgainInMs, sessionStream, streamConversation, threadStream, type Actor, type ClientSessionOverSockets, type EventFrame, type Subscription } from "@mako/protocol"
import { DIRECT_LIVE_FORM, DIRECT_SEQ_BASE, routeOf, type DirectRouteState } from "@mako/protocol/direct-routes"
import { MACHINE_NOTICE_PREFIX, ThreadMachineNoticeSchema } from "@mako/protocol/saves"
import { cloudStartRefusal, nearestCloudHarness, runsInCloud, type CloudPlacement } from "../contracts/cloud-placement.js"
import type { ThreadDesktop, ThreadMachine } from "@mako/protocol/machine-time"
import type { CloudMachineTimeView, CloudThreadMachineView } from "../contracts/cloud-machines.js"
import { ControlActivitySchema } from "@mako/control-runtime/preview-contracts"
import { z } from "zod"
import { LISTED_FINS, LISTED_PER_OWNER, type ArchivedThread, type ListedSession, type ReportedSession } from "@mako/protocol/thread-listing"
import { attentionFact } from "@mako/protocol/attention"
import { CLOUD_FOLDER_WHERE, listedContinueChoice, listedOwner, listedPromptedAt, listedSummary, listedApexOf } from "../contracts/listed-conversations.js"
import { laterPrompt, promptedAfter } from "../contracts/worked-at.js"
import type { FollowRecorder, SyncRecorder } from "../contracts/sync-readings.js"
import { listedArchiveInputs, type ArchiveInputs } from "../contracts/cloud-archive.js"
import { ThreadMarkChangeSchema, markOwner, marksNothing, type ThreadMarkEntry } from "../contracts/thread-marks.js"
import { GATEWAY_CLIENT, hostClient, hostSocketCall, hostCorrelation, hostHistoryPaging, withCorrelation, withHostClient } from "../base/host-client.js"
import { hostLog, hostWarn, logOutcome } from "../base/host-log.js"
import { bootFolder, CloudRepositorySchema, githubRepositoryUrl, type CloudPrepareLaunch, type CloudPrepareOutcome, type CloudProjectsOffer, type CloudRepository, type CloudStartStep } from "../contracts/cloud-threads.js"
import { deferredWhenAsleep, hostCallReplay } from "../contracts/host-call-policy.js"
import { AdmissionRefusedError, CloudRecoveryError, FIN_SESSION_UNAVAILABLE, HostCallTimeoutError, OwnerUnavailableError, PEER_FILES_DENIED, PEER_REFUSALS, peerReadRefusal, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { ForkInputSchema } from "../contracts/conversation-control.js"
import { heardForm, isCompactBatch, sameListedFolder, sessionAfter, UNREPAIRED_READ, type CompactLiveBatch, type HeardLiveBatch, type LiveRequest, type LiveStartOptions, type LiveSummary } from "../contracts/live-conversations.js"
import { sameWaiting, type WaitingMessage } from "@mako/protocol/waiting"
import { IntakeFull, WaitingIntake, type PendingIntake } from "./waiting-intake.js"
import type { ListedContinue } from "@mako/protocol/continues"
import { decodeRuntimeValue, encodeRuntimeEvent, encodeRuntimeValue, readEventLine, type EncodedValue, type RuntimeEvent } from "../contracts/runtime-value.js"
import { COMPACT_LIVE_FORM } from "@mako/protocol/live-form"
import { DeviceIdSchema, type ExecutionOwner, type SessionExecution } from "../contracts/thread-execution.js"
import type { CloudMachineState, ThreadAppView } from "../contracts/thread-app.js"
import { SessionIdSchema, ThreadIdSchema, type ThreadId, type Actor as StoreActor, type SessionId, type ThreadPlacement } from "../contracts/thread-identity.js"
import { OperationLog, gatewayHostCalls, type GatewayHostCallsOptions } from "../transport/index.js"
import { safeCorrelation, sampledTrace } from "../contracts/correlation.js"
import { hostOperationName, hostOperations } from "../contracts/host-operations.js"
import { sendWithRepeats } from "../contracts/gateway-host-calls.js"
import { HeldWrites, type HeldOnLossChannel, isHeldOnLoss, type SendAgain } from "./held-writes.js"
import { LiveResentSchema, resentOnLoss } from "../contracts/live-resend.js"
import { runtimeArgs } from "../contracts/runtime.js"
import type { HeldWrite, WriteOf } from "../contracts/held-writes.js"
import { answerKey, KeptAnswers, type KeptAnswer } from "./kept-answers.js"
import type { HeldWriteEnd } from "../contracts/held-writes.js"
import { answeredFailure, cloudFailure, failureRetryAfterMs, type CloudAccount, type CloudFailure, type CloudThreadMaking } from "../usage/index.js"
import { carryError, ownerFileRead, type ElsewhereFolder, type FileOwner } from "../workspaces/index.js"
import { CloudControlPreviews } from "./cloud-control-previews.js"
import { cloudRuntimeOf, namedUuid } from "./cloud-moves.js"
import { AccountSessions, type AccountListHeard } from "@mako/protocol/account-sessions"
import { OwnerCheck } from "./owner-check.js"
import { CloudPreviews } from "./cloud-previews.js"
import { DevicePreviews } from "./device-previews.js"
import { conversationCallId } from "../contracts/conversation-calls.js"
import type { ConversationRoutingResult } from "./shared-conversations.js"
import { olderLiveVersion, SNAPSHOT_CHUNK_CHARS, type LiveHistorySnapshot, LiveHistoryChunkSchema, LiveHistoryReadSchema, readHistoryParts } from "../contracts/live-history.js"
import { CHILDREN_BINDING } from "../contracts/native-agents.js"
import { DesktopPeerReading } from "./desktop-peer-reading.js"
import { PeerFinIndex, SavedFinRoutes, nestedFin, readingOwner, sameReading, type FinWindow, type ReadingKey } from "./peer-fin-index.js"
import { finLocation, FinLocationSchema, LegacyFinPage } from "./fin-location.js"
import { COPY_PAGE, CopyHistory, copyRefusals, queueOnly, copySnapshot, copyThreadPage, type CopyCall, type CopyCapture, type CopyConversation, type CopySource } from "../contracts/copy-history.js"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { localWords } from "@mako/protocol/computer-words"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import type { CloudStartPlan } from "../contracts/cloud-start.js"
import { errorMessage } from "../base/error-message.js"
import { cloneableMembers, PlaceCheckoutSchema, unclonableLine, type FolderSource, type PlaceCheckoutInput } from "../contracts/place-checkout.js"

/** A move's first argument: the conversation it moves. */
const IdentifierArgSchema = z.string()
/** The newest this many are kept, and followed while they're open. */
const KEPT = 50
/** How many of a device's conversation's ended preview sources are remembered: a source's repeats arrive soon after it. */
const ENDED_SOURCES_KEPT = 8

/**
 * What was relayed of a device's conversation's control activity: `at`, the newest time its device's clock stamped one;
 * `source`, the preview source of the last that wasn't an end; `ended`, the last few sources that ended.
 */
type ShownActivity = { at: number; source?: string; ended: string[] }
/** A device found off is read from the account's copy for this long before it's asked again. */
const ASLEEP_MS = 15_000
/** A message for this Mac's own Session that couldn't be taken yet (the host still starting) is tried again after this. */
const TAKE_AGAIN_MS = 30_000
/** For this long after a wake, a follow tries again this often: the network comes back within a second or two. */
const WOKEN_MS = 15_000
const SAVE_MS = 1_000
/**
 * How long a Thread this Mac started on another device stays listed here before the account's list names it: the
 * device lists it within seconds of its start; past this, the list's word stands.
 */
const STARTED_ON_LIST_MS = 5 * 60_000
/** A Thread made ahead is taken up only this soon after this Mac last asked: the cloud ends one unused 30 minutes on. */
const PREPARED_KEPT_MS = 25 * 60_000
/**
 * Asked this recently and ready then, its machine still runs: the composer asks at most every 30 s while the person
 * writes, and the cloud keeps an idle machine at least two minutes from the last ask.
 */
const READY_AFTER_ASK_MS = 60_000
/** After this many made ahead in a row went unused for one repository, the next waits for this much writing. */
const UNUSED_BEFORE_WARY = 3
const WARY_COMPOSING_MS = 10_000
/**
 * While a Thread made ahead's machine comes up (about 12 s with a clone), it's asked again this often, for at most this
 * long, so its harness starts once the machine is ready rather than at the composer's next ask, half a minute on.
 */
const READY_ASK_MS = 2_000
const WorkspaceSelection = z.lazy(() => z.object({ cwd: z.string(), root: z.string().optional(), repositories: z.array(z.object({ root: z.string() })).optional() }))
const WorkspaceArgs = z.lazy(() => z.array(z.json()))
const READY_ASK_FOR_MS = 90_000
/** Onboarding offers this many of the Mac's most recent projects for project bases. */
const PROJECTS_OFFERED = 5
/**
 * The accounts this Mac offered its recent projects to, and, from builds that keep it, which projects (a folder and its
 * repository, the newest first), which turning the cloud on follows the bases of. An older build rewrites the file only
 * on offering another account, and keeps `accounts`.
 */
const OfferedSchema = z.lazy(() => z.object({
  accounts: z.array(z.string()),
  projects: z.record(z.string(), z.array(z.object({ folder: z.string(), repository: CloudRepositorySchema }))).optional(),
}))
type Offered = z.infer<typeof OfferedSchema>

const SummaryIdentitySchema = z.lazy(() => z.object({ session: z.object({ id: z.string(), status: z.string() }).loose(), revision: z.number(), createdAt: z.number() }).loose())
/** A cloud host's own `LiveSummary`, checked for the identity and revision this router reads. */
const LiveSummarySchema = z.custom<LiveSummary>((value) => SummaryIdentitySchema.safeParse(value).success)
/** A cloud host's own `LiveBatch`, whole or compact, checked for the revision a summary follows. */
const RevisionSchema = z.lazy(() => z.object({ revision: z.number() }).loose())
const LiveBatchSchema = z.custom<HeardLiveBatch>((value) => RevisionSchema.safeParse(value).success)
const LooseObjectSchema = z.lazy(() => z.object({}).loose())
/**
 * A live line's payload, made once: a zod schema built per batch compiles anew each time, and every batch a cloud
 * Thread or another device streams is read here, on the host's loop.
 */
const LiveBatchLineSchema = z.lazy(() => z.object({ batch: LiveBatchSchema }))

const AppProcessSchema = z.lazy(() => z.object({
  name: z.string(),
  state: z.enum(["starting", "running", "exited", "stopped"]),
  port: z.number().int().optional(),
  exit: z.object({ code: z.number(), afterMs: z.number(), at: z.number() }).optional(),
}))

/**
 * A cloud app as a window's look last found it, kept only as far as a sleeping machine's app is shown: its project,
 * and when it was set up, its phase, its processes (their memory isn't, which a pause holds still) and the port on the
 * machine its address was at. Written when that changes, never for a look that found the same.
 */
const KeptReadySchema = z.lazy(() => z.object({
  phase: z.enum(["stopped", "preparing", "starting", "running", "crashed", "waiting"]),
  processes: z.array(AppProcessSchema),
  startedAt: z.number().optional(),
  port: z.number().int().optional(),
}))
const KeptAppSchema = z.lazy(() => z.object({ project: z.string(), ready: KeptReadySchema.optional() }))
type KeptApp = z.infer<typeof KeptAppSchema>

const EntrySchema = z.lazy(() => z.object({
  conversationId: z.string(),
  threadId: z.string(),
  harness: z.string(),
  /** The repository its cloud Thread clones; none for a conversation another device runs in its own folder. */
  repository: CloudRepositorySchema.optional(),
  createdAt: z.number(),
  /** The cloud has the Thread: made once, so a start repeated after a crash makes it again under the same ID only until then. */
  created: z.boolean(),
  /** The last of the Thread's events this host relayed; it follows on from there. */
  seq: z.number().int().nonnegative(),
  /** The window's own ID for a conversation that took one started ahead (`conversationId`), so a repeated start finds it. */
  startedAs: z.string().optional(),
  /** Its machine was asked for a desktop as its Thread was made (`CloudPlacement.desktop`), asked again by a repeated start. */
  desktop: z.literal(true).optional(),
  summary: LiveSummarySchema.optional(),
  /**
   * Listed by the account, not started or moved here: another device's, or one this Mac forgot. Known from the
   * account's list alone until a window opens it, and never remembered: the list says it again.
   */
  listed: z.literal(true).optional(),
  /**
   * Another device's runtime that runs it (`d-<device>`), for a listed conversation that isn't in the cloud: its calls
   * go there, and `threadId` holds its session stream (`sessionStream`), which carries its live updates while watched.
   */
  runtime: z.string().optional(),
  /**
   * A listed session Mako hasn't opened on its device (a terminal's): the path its device reads it at, which the first
   * call opening it captures there as this conversation (`mako:live-capture`). Gone once the list says it's open.
   */
  capture: z.string().optional(),
  /** Its native session, which its device's copy in the account is kept by: read while that device is off. */
  nativeId: z.string().optional(),
  /** Its folder's app as this Mac last saw its machine awake: what a window is shown while the machine sleeps. */
  app: KeptAppSchema.optional(),
  /**
   * A start that brought its folder's changes: the checkpoint laid on its machine's clone, by hash, once it was. A
   * start repeated after that never lays it again over what its agent did since.
   */
  brought: z.string().optional(),
}))

// A Fin resolved from its parent's roster lives only as long as that owner. Never persist it as a cloud Thread.
type Entry = z.infer<typeof EntrySchema> & { finOf?: Entry; readerClosed?: true }
type RosterStamp = { epoch?: string; revision: number; read?: number }

/** What a look's answer says of the app, read leniently: a view of any kind names its project. */
const LookedAppSchema = z.lazy(() => z.object({
  kind: z.string(),
  project: z.string(),
  phase: z.string().optional(),
  processes: z.array(z.object({ name: z.string(), state: z.string(), port: z.number().optional(), exit: z.unknown().optional() }).loose()).optional(),
  startedAt: z.number().optional(),
  address: z.object({ port: z.number().int() }).loose().optional(),
}).loose())
type LookedApp = z.infer<typeof LookedAppSchema>

/** The part of a look's view a sleeping machine's app is shown from. */
function keptApp({ kind, project, phase, processes, startedAt, address }: LookedApp): KeptApp {
  if (kind !== "ready") return { project }
  const ready = KeptReadySchema.safeParse({
    phase,
    processes: processes?.map(({ name, state, port, exit }) => ({ name, state, ...port !== undefined && { port }, ...exit !== undefined && { exit } })) ?? [],
    ...startedAt !== undefined && { startedAt },
    ...address && { port: address.port },
  })
  return ready.success ? { project, ready: ready.data } : { project }
}

type Follow = { subscription?: Subscription; ready?: boolean }

function localPage(page: LiveHistorySnapshot): ConversationRoutingResult | undefined {
  const data = JSON.stringify(page)
  if (data.length > SNAPSHOT_CHUNK_CHARS) return
  return { handled: true, value: encodeRuntimeValue({ record: randomUUID(), offset: 0, total: data.length, data, next: null }) }
}

/**
 * A cloud Thread made ahead of a new conversation's first message, while the person writes it with Cloud chosen.
 * Only in memory: one this Mac forgets is the cloud's to end.
 */
type Prepared = {
  revision: string | void
  owner: string
  /** A Send arriving during boot takes the folder read over before a message-free start goes out. */
  boot?: Promise<string>
  threadId: string
  repository: CloudRepository
  since: number
  /** When this Mac last asked (`Date.now()`), and whether its machine was ready then. */
  askedAt: number
  ready: boolean
  /** Concurrent asks share one creation. Only the first answer gates Send. */
  asking?: Promise<void>
  made: boolean
  /** The conversation started on its machine once it was ready, its harness running before the first message. */
  started?: StartedAhead
  /** The composer's latest choice of harness, and the next ask while its machine comes up. */
  launch?: CloudPrepareLaunch | undefined
  watching?: ReturnType<typeof setTimeout>
}

/**
 * A conversation started ahead on a Thread made ahead: the harness and settings the composer had (`key`), and its
 * start, which resolves to whether it went.
 */
type StartedAhead = { conversationId: string; key: string; starting: Promise<boolean> }

/**
 * `finRoutes` is what a build before `fin-routes.json` kept here. `finRoutesApart` says that file holds them: without
 * it, an older build wrote this one since, and whatever that file still says is out of date.
 */
const StoredSchema = z.lazy(() => z.object({
  conversations: z.array(EntrySchema),
  collisions: z.array(z.string().length(64)).optional().catch(undefined),
  finRoutes: SavedFinRoutes.optional().catch(undefined),
  finRoutesApart: z.literal(true).optional().catch(undefined),
}))
/** The Fin routes, beside the conversations: they change every few seconds while Fins work, and the rest seldom does. */
const FIN_ROUTES = "fin-routes.json"
/** The answers on their way to another device or cloud Thread (`KeptAnswers`). */
const KEPT_ANSWERS = "kept-answers.json"


const ControlActivityEventSchema = z.lazy(() => z.object({ type: z.literal("control-activity"), activity: ControlActivitySchema }))

export type CloudConversationsOptions = {
  savedWorktreeChanged?(): void
  /**
   * A cloud Thread's machine was heard awake: a call answered there, or its events came (`Agents.cloudThreadAwake`).
   * Required, so a host can't leave its Fins found asleep there unasked by leaving it out.
   */
  heardAwake(threadId: string): void
  holdsWorktreeValue?(bytes: Buffer): boolean
  workspaceKnown?(account: string, local: string): boolean
  workspaceGrant?(source: ProjectRequest["source"], local: string): { id: string; expires: number } | undefined
  signWorkspace?(device: string, call: { thread: string; action: string; digest: string }): Promise<CarriedAuth | undefined>
  /** The Mako account, once its domain is loaded. */
  account(): CloudAccount | undefined
  /**
   * Whether a cloud machine runs a harness (`HarnessDefinition.cloud`), its name, and the person's harnesses in their
   * order: a cloud start, a new tab or a switch on a cloud Thread takes only one that runs there, refused with why and
   * the nearest that does. Absent (a test's world), nothing is held back.
   */
  harnessCloud?: { of(harness: string): CloudPlacement; label(harness: string): string; order(): readonly string[] }
  /** Where how this Mac's following of other devices' work goes is kept, for Diagnostics' Sync. */
  readings?: SyncRecorder
  /** A traced update from another device heard here, for the cloud's telemetry (`sync.live-lag`). */
  liveLag?(heard: { heardMs: number; prompt: boolean; compact: boolean }): void
  /** Where the cloud conversations this Mac started are remembered. */
  file: string
  /** Only this host’s staging folder can supply bytes for a local composer. */
  staged?: string
  /** Sends an event to this host's windows, as its own conversations' events go. */
  emit(event: RuntimeEvent): void
  /** The GitHub repository a folder of this Mac's works in, for a start that names none. */
  repositoryOf(cwd: string): Promise<CloudRepository>
  /** What another device clones to start a Thread of a folder there (`LiveStartOptions.device`, `FolderSource`). */
  folderSource?(folder: string): Promise<FolderSource>
  /** A folder's project identity as the account records it: another device finds its own folder of the project by it. */
  projectIdentity?(folder: string): Promise<string | undefined>
  /** What a cloud start of a folder starts from and leaves here (`CloudStartPlans`), as Cloud is chosen. */
  startPlan?(folder: string): Promise<CloudStartPlan>
  /**
   * The folder's checkout as a cloud checkpoint takes it (`CloudStartPlans.capture`): its commits the remote lacks, its
   * index and its files, with what never leaves this Mac left here, written to a file the caller removes with `done`.
   * What a start that brings them lays on its machine's clone.
   */
  capture?(folder: string): Promise<{ checkpoint: MoveCheckpoint; file: string; done(): Promise<void> }>
  /**
   * Brings the account's copy of the folder's project's carried files (its recipe's `carry`) up to date, if the person
   * allowed it, before a cloud Thread of it is made: its machine places them as it starts (`CloudCarriedFiles.sync`).
   */
  carried?(folder: string, why: string, repository: string): Promise<void | string>
  /** A conversation's folder on its machine may have changed: its agent worked. At most once a `CHANGED_FLOOR_MS`. */
  changed?(conversationId: string): void
  /** A turn of a conversation on cloud Thread `threadId` ended there: what follows the Thread here reads it (`CloudFollow`). */
  turnEnded?(conversationId: string, threadId: string): void
  /**
   * Work started there in a conversation of Thread `threadId`, the cloud's or another device's, as this Mac hears it:
   * once a turn, carried by `carrier` (the message its turn carries; undefined for a turn its harness began by itself),
   * and at each message or steer of the person's (`promptedAt`), whose `carrier` names no actor (`doneEndsAtWork`).
   */
  workStarted?(conversationId: string, threadId: string, carrier: Pick<LiveRequest, "actor"> | undefined): void
  /**
   * This Mac's Thread store, where a conversation begun in a Thread that moved to the cloud (a `+` tab, a fork) is
   * recorded: its Session runs where the Thread does, and the way back brings it here with the rest.
   */
  threads?(): AwayThreads | undefined
  peerHistory?(): PeerHistoryAccess | undefined
  /** A recovered journal can precede registration or be held by a read-only store. */
  hasJournal?(id: string): boolean
  /**
   * The return bringing a cloud Thread back to this Mac now, which settles once it's over, however it went; undefined
   * when none is. It begins no conversation meanwhile, and a call for one of its conversations waits for it, then goes
   * where the Thread runs after: nothing takes work while a Thread is in transit.
   */
  returning?(cloudThread: string): Promise<void> | undefined
  /** The copies other devices keep of their Sessions in the account, read while a device is off. */
  copies?: CloudCopies
  peerWindow?: FinWindow
  peerFolder?: string
  /** How long a device found off is read from its copy before it's asked again (`ASLEEP_MS`); a test's is short. */
  asleepMs?: number
  /**
   * Takes a message that waited in the account for one of this Mac's own Sessions: once the host could run it now, it
   * claims it (`claim`, the account's word, by the message's ID), and only if that's granted admits it here, under its
   * own ID, as a message the person sent (`mako:live-prompt`). `not-mine` when this Mac doesn't own the Session (it
   * moved; its owner takes it), `later` when the host can't take one yet, `refused` when the account gave it to no one
   * here: none of those runs it.
   */
  takeWaiting?(message: WaitingMessage, claim: () => Promise<boolean>, guard: { recovering: boolean; current(): boolean; thread: string; generation: number }): Promise<"taken" | "recorded" | "not-mine" | "later" | "refused">
  /**
   * One of this Mac's Sessions that the account continued in the cloud while this Mac was off, still run here: this
   * Mac holds it (at `generation`, its own) and joins the continue as a move (`AwayNotes.continued`), so it never runs
   * here again until it's brought back.
   */
  continued?(session: string, generation: number, listed: ListedContinue): void
  /**
   * This Mac heard its account after it was away, or gave up waiting (`OwnerCheck`): what its own Sessions held for
   * it runs now, here or, for one the list said continued, where `continued` takes it.
   */
  ownerChecked?(outcome: "heard" | "gave-up"): void
  /** How long a check waits after it asks (`OWNER_CHECK_MS`), and at most (`OWNER_CHECK_MOST_MS`); a test's are short. */
  ownerCheckMs?: { check: number; most: number }
  /**
   * Whether this Mac's own harness stores keep this native session, in this folder: the one this Mac lists itself. A
   * second Mako on this Mac (another profile, a build being tried) reads the same stores and lists the same sessions
   * as its own, under Sessions of its own; listed here too, each would show twice.
   */
  keepsNative?(harness: string, nativeId: string, folder: string | undefined): boolean | undefined
  /**
   * The account's archived cloud Threads changed (`ArchivedThread`), as its list and stream say them: what each device
   * shows as archived, from the account's word alone. Said only from a list read of `account`: a list not read yet,
   * or forgotten at a sign-out, says nothing of what's archived.
   */
  archivedChanged?(account: string, archived: ReadonlyMap<string, ArchivedThread>): void
  /**
   * What turning the cloud on reads of these changed: the projects offered, a cloud Thread made ahead or its machine
   * ready, a cloud Thread made (`offeredProjects`, `preparedMachine`, `firstCloudThread`).
   */
  turnOnChanged?(): void
  /** How long changes to the sessions this Mac keeps are gathered before they're looked at (`NATIVE_CHANGED_MS`). */
  nativeChangedMs?: number
}

/** Copies another device keeps of its Sessions in the account (`ReadingCopies`), by that device, read here (`HostCatalog.copyPage`). */
export type CloudCopies = {
  page(device: string, harness: string, nativeId: string, before: number | undefined, limit: number, demand?: { scope: string; minimum?: number }): Promise<CopyPage | null>
}

/** What a conversation begun in a moved Thread reads and records of this Mac's Thread store. */
type AwayThreads = {
  markEntry(id: ThreadId): ThreadMarkEntry | undefined
  execution(session: SessionId): SessionExecution | undefined
  /** `execution` for many Sessions in one read (`ThreadStore.executionsOf`). */
  executionsOf(sessions: Iterable<SessionId>): ReadonlyMap<SessionId, SessionExecution>
  sessionPlacement(session: SessionId): ThreadPlacement | undefined
  journalPlacement(conversationId: string): ThreadPlacement | undefined
  journalPlacements(ids: Iterable<string>): ReadonlyMap<string, ThreadPlacement>
  adoptElsewhere(input: { operationId: string; conversationId: string; actor: StoreActor } & ({ session: SessionId } | { forkOf: string; forkSession: SessionId })): ThreadPlacement
  /** Sessions it knows as elsewhere on `from` recorded on `to` (`ThreadStore.movedOn`): a cloud Thread another device took. */
  movedOn?(input: { from: ExecutionOwner; to: ExecutionOwner; sessions: ReadonlyArray<{ id: SessionId; generation: number }>; actor: StoreActor }): number
  person(): StoreActor
}

/** What a fork's answer names: the conversation it made, and the Session its host put it in. */
const ForkAnswerSchema = z.lazy(() => z.object({ session: z.object({ id: z.string(), harness: z.string() }).loose(), sessionId: z.string().optional() }).loose())

/** One receiving session's evidence for a runtime. A route change alone never proves the owner can serve a read. */
type Peer = {
  direct?: Extract<DirectRouteState, { via: "direct" }> | "removed"
  path: number
  heard: number
  /** A passive answer on this route overtook this particular quiet notice. */
  answeredQuiet?: { since: string; readers: Map<Entry, "reading" | "live"> }
  off?: { until: number; readers: Set<Entry>; checking?: AbortController; checkedPath?: number; checkedActivity?: true }
}

function snapshotRead(channel: string, args: readonly unknown[]): boolean {
  return channel === "mako:live-snapshot" || (channel === "mako:live-read" && LiveHistoryReadSchema.parse(args[1]).kind === "snapshot")
}

type Connection = { deviceId: string; session: ClientSessionOverSockets; forwardedReads: Set<string> }

function desktopLookup(channel: string, runtime?: string): boolean {
  return (channel === "mako:live-prompt-versions" || channel === "mako:live-read" ||
    channel === "mako:live-snapshot" || channel === "mako:live-state" || channel === "mako:thread-watched") &&
    !!runtime?.startsWith("d-") && hostClient().startsWith("gateway:desktop:")
}

/**
 * Whether a call to a Thread is Mako's own sending, never the person's: a continuation of a cut turn
 * (`mako:live-continue-turn`), or a message whose options name a service as its sender (a turn wait firing, Fix failing
 * checks telling the Thread). The person's message names none.
 */
function makosOwnSend(channel: string, args: readonly unknown[]): boolean {
  if (channel === "mako:live-continue-turn") return true
  return channel === "mako:live-prompt" && SentBySchema.safeParse(args[5]).data?.actor.kind === "service"
}
/** A message's options, as far as they name who sent it. */
const SentBySchema = z.lazy(() => z.object({ actor: z.object({ kind: z.string() }).loose() }).loose())

/**
 * What a window asks of a cloud Thread by itself as it shows the Thread, with nobody acting: the files its transcript
 * names, the place a limit moved it from, the machine's last setup. Each goes passive, so the gateway answers at once
 * while the machine can't take it. Asked as a person's call, each waited in the Thread's queue for its machine, up to
 * half an hour for one that couldn't start, and the Thread couldn't be archived meanwhile ("A message is on its way").
 */
const WINDOW_LOOKS: ReadonlySet<string> = new Set(["mako:resolve-file-references", "mako:agents-back-place", "mako:checkout-refresh"])

// Only reads of the same immutable answer can share it. Watches renew a lease, and calls that change work never join.
/** A message's or steer's own id: a held one made again under it (another window, a reload) joins the first. */
const ResentIdSchema = z.lazy(() => z.union([z.string(), z.looseObject({ id: z.string() }).transform((action) => action.id)]))
const SHARED_LOOKUPS = new Set(["mako:git-status", "mako:pull-request", "mako:live-read", "mako:live-state", "mako:live-prompt-versions"])

const liveIndexes = new Map([
  ["mako:live-files-folders", "mako:files-folders"],
  ["mako:live-files-find", "mako:files-find"],
  ["mako:live-files-grep", "mako:files-grep"],
])

function peerRead(channel: string): boolean {
  return channel === "mako:live-read" || channel === "mako:live-snapshot" || channel === "mako:read-live-file"
}

/** The calls whose answer is a file its owner read, with the URLs it signed. */
const FILE_READS: ReadonlySet<string> = new Set(["mako:read-live-file", "mako:read-file"])

/** An app's view with servers agents left running there (`KeptServerView`). */
const KeptServersSchema = z.lazy(() => z.object({ servers: z.array(z.object({ ports: z.tuple([z.number().int()], z.number().int()) }).loose()) }).loose())
/** An app's view with the ports its agents' processes listen on (`AgentPortView`). */
const ListeningSchema = z.lazy(() => z.object({ listening: z.array(z.object({ port: z.number().int() }).loose()) }).loose())
/** An app's view with an address, as `mako:thread-app` answers for a running one. */
const ReadyAddressSchema = z.lazy(() => z.object({ kind: z.literal("ready"), address: z.object({ host: z.string(), port: z.number().int() }) }).loose())

/** The host log's line as a cloud Thread's machine changes, as this Mac knows it. */
const MACHINE_WORDS = {
  asleep: "a cloud Thread's machine is asleep",
  waking: localWords("a call of this Mac's is waking a cloud Thread's machine"),
  awake: "a cloud Thread's machine is awake",
} as const satisfies Record<CloudMachineState, string>
/** A window following another computer's conversation reads its Git again this long after its agent's first batch. */
const CHANGED_MS = 1_000
/**
 * And while that agent keeps working, at most once in this long. Every streamed batch says it worked, and a busy
 * Thread streams without pause, while each read is a Git status of the whole checkout on its owner.
 */
const CHANGED_FLOOR_MS = 10_000

/**
 * The floor for a folder whose last status read took `costMs`: ten times that, between three and ten seconds. A
 * desktop that keeps the folder's repositories watched (`KeptGit`) answers in tens of milliseconds, so its Changes
 * follow its agent within about four seconds rather than eleven; an older owner, which rescans every repository for each
 * read, still answers in half a second or more and keeps the ten-second floor. A folder never read keeps it too.
 */
export function changedFloor(costMs: number | undefined): number {
  return costMs === undefined ? CHANGED_FLOOR_MS : Math.min(CHANGED_FLOOR_MS, Math.max(3_000, Math.round(costMs * 10)))
}
/** The sessions this Mac's stores keep changed: what changed in this long is looked at together, one look at a time. */
const NATIVE_CHANGED_MS = 250

/** A sign-in or device change ends the old preparation, even for the same repository. */
async function preparationOwner(account: CloudAccount | undefined): Promise<string | undefined> {
  if (!account) return undefined
  const [id, device] = await Promise.all([account.id(), account.deviceId()]).catch(() => [])
  return id && device ? JSON.stringify([id, device]) : undefined
}

/** A harness with its settings, as two starts that would begin the same compare. */
function launchKey(harness: string, modeId: string | undefined, tuning: LiveStartOptions["tuning"]): string {
  const options = tuning?.options ? Object.fromEntries(Object.entries(tuning.options).sort(([a], [b]) => a.localeCompare(b))) : undefined
  return JSON.stringify([harness, modeId ?? null, tuning?.model ?? null, options ?? null])
}

function newThreadId(): string {
  return `t-${randomBytes(8).toString("hex")}`
}

function repositoryKey(repository: CloudRepository): string {
  return `${repository.url}#${repository.branch ?? ""}`
}

/** A repository as a person names their project: its name on GitHub. */
function projectName(repository: CloudRepository): string {
  return repository.url.slice(repository.url.lastIndexOf("/") + 1)
}

/** The folder's `origin`, when it's on GitHub, and its upstream branch there. */
export async function folderRepository(git: { output(cwd: string, args: readonly string[]): Promise<string> }, cwd: string): Promise<CloudRepository> {
  const url = githubRepositoryUrl(await git.output(cwd, ["remote", "get-url", "origin"]).catch(() => ""))
  if (!url) throw new Error("A cloud Thread works in a GitHub repository, and this folder's origin isn't one.")
  const upstream = await git.output(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).catch(() => "")
  const branch = upstream.trim().startsWith("origin/") ? upstream.trim().slice("origin/".length) : ""
  return CloudRepositorySchema.parse(branch ? { url, branch } : { url })
}

/**
 * The conversations this Mac started on cloud machines. Each is a live conversation on its own cloud Thread: the
 * start makes the Thread for its repository and starts the conversation on the machine's host, every call naming
 * the conversation goes there through the cloud, and its events come back from the Thread's stream to this host's
 * windows as its own conversations' do. The Thread keeps every event, so a Mac that slept catches up from the last
 * one it relayed; nothing here wakes a machine except a call to it.
 */
/**
 * A sign that a list read that failed may go now (`CloudConversations.#cure`): `after` is the time a busy cloud said to
 * ask again (its Retry-After) coming.
 */
type ListCure = "pong" | "answer" | "word" | "after"

/**
 * Which signs may cure each way a list read fails. The link's heartbeat answering says only that the cloud answers, so
 * it's a cure only for no answer or a busy cloud; the cloud answering another call, or relaying a change, says its
 * service works, which may be what a refusal or an answer this build couldn't read lacked too (a cloud that changed).
 * A busy cloud's own time to ask again is one more, as spent as the others once its read fails.
 */
function listCures(kind: CloudFailure): readonly ListCure[] {
  return kind === "busy" ? ["pong", "answer", "word", "after"] : kind === "unreachable" ? ["pong", "answer", "word"] : ["answer", "word"]
}

/**
 * The longest wait for a busy cloud's own time to ask again (Retry-After) the list holds to, and so the line for what its
 * row offers. Within it the row says Mako reads the list then and offers nothing: it fixes itself soon, and a read now
 * would ask a busy cloud inside the wait it asked for. Past it the time is taken as none, so the row is a busy list's
 * like any other and offers Read the list again once no other sign is left: no one sits watching a row for an hour.
 * Ten minutes is past a busy server's usual Retry-After (seconds to a few minutes) and about as long as someone looking
 * at Diagnostics waits before reaching for a button.
 */
const LONGEST_LIST_WAIT_MS = 10 * 60_000

/** How the list's reads fail in a row (`CloudConversations.#listFailure`). */
interface ListFailure {
  kind: CloudFailure
  since: number
  reads: number
  tried: Set<ListCure>
  at: number
  downWith: boolean
  /** The read the cloud's time promised, and that time: kept by each failure of the run until it comes. */
  wait?: { timer: NodeJS.Timeout; ms: number }
}

/** The calls a read of the list makes beside the list's own: their answers are that read's, and say nothing after it. */
const LIST_READ_ROUTES: ReadonlySet<string> = new Set(["sessions.list", "devices.list", "devices.token"])

export class CloudConversations {
  readonly #inputs = new HostCallInputs()
  readonly #routes = new OperationLog("cloud-conversations")
  readonly #options: CloudConversationsOptions
  #lookups = new WeakMap<Entry, Map<string, Promise<EncodedValue>>>()
  readonly #entries = new Map<string, Entry>()
  /** The row each listed conversation was last listed from: what its next row's change is read against (`attentionFact`). */
  readonly #heardRows = new Map<string, ListedSession>()
  readonly #following = new Map<string, Follow>()
  #loading: Promise<void> | undefined
  #session: Connection | undefined
  #saving: NodeJS.Timeout | undefined
  /** What this process last wrote to each file, by digest: a save that changes nothing writes nothing. */
  readonly #saved = new Map<string, string>()
  #writing: Promise<void> = Promise.resolve()
  #closed = false
  /** Counts wakes, so a follow that was waiting out its backoff, or lost its stream to one, follows again at once. */
  #wakes = 0
  #wokeAt = Number.NEGATIVE_INFINITY
  readonly #pauses = new Set<() => void>()
  /**
   * Writes to another device's or cloud Thread's conversation kept while the link to it is down: answers to its approvals
   * and questions, and messages and steers whose answer was lost on their way.
   */
  readonly #writes = new HeldWrites<EncodedValue>((message, fields) => hostLog("cloud-conversations", message, fields),
    (_held, ended) => this.#tellWrites(ended))
  /** The answers on their way, on disk, so a host that stops sends them again as it starts (`KeptAnswers`). */
  readonly #kept: KeptAnswers
  /**
   * What a host that stopped was sending, by its `HeldWrites` key, until it goes again here or is let go: listed to
   * every window as waiting meanwhile, so no card asks again for an answer that's on its way (`#sendKept`).
   */
  readonly #left = new Map<string, KeptAnswer>()
  /**
   * What a host that stopped was sending that's on its way to being held here again (`#resendKept`), by the correlation
   * id it goes under: it's held only if it's still in `#left` as it gets there, so one taken back or let go meanwhile
   * never goes. Its fate has one owner: `#left` until it's held, `HeldWrites` after.
   */
  readonly #resending = new Map<string, { key: string; answer: KeptAnswer }>()
  /** The account what a host that stopped was sending was sent again, or let go, for. */
  /** The account and device this host sent again what it kept for, once its list was read for them (`#sendKept`). */
  #keptFor?: { account: string; device: string }
  /** By repository: one made ahead at a time for each. */
  readonly #prepared = new Map<string, Prepared>()
  /** A Send that finishes checking the folder first cancels a preparation still checking it. */
  readonly #preparing = new Map<string, symbol>()
  readonly #fileAttempts = new Map<string, AbortController>()
  /** By repository: how many made ahead in a row went unused. */
  readonly #unused = new Map<string, number>()
  #offering: Promise<CloudProjectsOffer> | undefined
  /** What each conversation's agent shows on its machine, as live video through its Thread. */
  readonly controlPreviews: CloudControlPreviews
  /** By conversation: when a change was last told, and the next one waiting to be (`CHANGED_MS`, `CHANGED_FLOOR_MS`). */
  readonly #changes = new Map<string, { told: number; timer?: NodeJS.Timeout; costMs?: number }>()
  /**
   * By conversation, the requests whose end was heard, the newest few: a request's later changes (what its turn
   * changed, counted after it) restate its end, which says nothing new.
   */
  readonly #ended = new Map<string, Set<string>>()
  /** Conversations whose turn end was heard from a request since their session last ran: its stopping says it again. */
  readonly #endHeard = new Set<string>()
  /** By conversation, its requests still to end as its batches said them, by ID: which one a turn that begins carries. */
  readonly #open = new Map<string, Map<string, Pick<LiveRequest, "status" | "actor">>>()
  /**
   * By conversation, the last batch relayed: a stream resumed on another route from its place there sends again what
   * came meanwhile on the first (`StreamCursor.places`), which is relayed once.
   */
  readonly #relayed = new Map<string, { epoch: string | undefined; revision: number }>()
  /**
   * The control activity relayed of a device's conversation (`ShownActivity`): a direct tail's repeat of an older one
   * goes no further, so its preview never steps back (an activity has no revision). Held by the conversation's entry,
   * which is listed anew when it moves to another device, whose clock says nothing of the last one's, and goes when
   * it's forgotten. A cloud Thread's isn't held: its one log has nothing to repeat.
   */
  readonly #activityAt = new WeakMap<Entry, ShownActivity>()
  /** Each cloud Thread's ports, served on this Mac. */
  readonly #previews: CloudPreviews
  /** Another device's Threads' apps, served here through its port tunnel or the gateway. */
  readonly #devicePreviews: DevicePreviews
  /**
   * Cloud Threads whose machine this Mac found asleep, by Thread: from a window's look the cloud didn't apply, until
   * the machine is heard awake (a call answered, or its events came). `calls` counts this Mac's calls to it on their
   * way meanwhile, each of which wakes it: while there are any, it's waking.
   */
  readonly #sleeping = new Map<string, { calls: number }>()
  /**
   * Cloud Threads whose move to a new machine failed: the Thread's object said so in its stream (a `failed` machine
   * notice), or refused a call as needing recovery. None of Mako's own sends (`makosOwnSend`) goes to one until it's
   * heard at work again (`#heardAwake`); the person's message still goes, as it's what tries the move again. Mako's
   * sends once went every 8 minutes for days to a Thread whose move kept failing (2026-12-13 to 12-17), each a new call.
   */
  readonly #moveFailed = new Set<string>()
  /** The account's Threads as every device lists them: what puts another device's cloud conversations here. */
  readonly #list = new AccountSessions()
  /** This Mac's device, whose own Sessions are its own, and the names of the account's devices, for where a Session runs. */
  #device: string | undefined
  readonly #deviceNames = new Map<string, string>()
  /** Each device's kind as the account lists it, so a row on a machine of the person's own is marked apart from a Mac's. */
  readonly #deviceKinds = new Map<string, string>()
  /** Devices the list named that this Mac hadn't heard of, each asked the account about once (`#nameDevice`). */
  readonly #askedNames = new Set<string>()
  #unlisten: (() => void) | undefined
  #listing: Promise<void> | undefined
  /**
   * The list's reads have failed since it was last read whole: how (`CloudFailure`), since when, how many reads, and
   * which of what can cure that kind has already been given its one read since it began failing so (`#cure`).
   * `downWith`: the last read failed while the cloud failed other calls the same way, so their recovery is the list's
   * too. `retry`: the read the cloud's own Retry-After asked for.
   */
  #listFailure: ListFailure | undefined
  /** How the cloud's last answer to a call other than the list's own failed (no answer, busy, its server failing), if it did. */
  #cloudDown: CloudFailure | undefined
  /** When the list's read under way began (`performance.now()`): a sign heard during it is news only if it began later. */
  #readBegan = 0
  /** Signs heard while a read was under way: that read began before them, so each is tried after it, if it fails. */
  readonly #heldCures = new Set<ListCure>()
  #unanswered: (() => void) | undefined
  #unrequested: (() => void) | undefined
  #unstalled: (() => void) | undefined
  /** Reads waiting out a repair (`#afterRepair`), each for the first pass of `#readList` begun at or after its generation. */
  readonly #passWaiters = new Map<number, Array<() => void>>()
  /**
   * Conversations a read of was refused because the listing couldn't be repaired yet (`UNREPAIRED_READ`): once a repair
   * completes, their windows are told to read again (`#resumeReaders`), once, and the set is emptied. A conversation
   * leaves it when its window closes it or it's forgotten here, and all leave when the account or this device changes.
   */
  readonly #unrepaired = new Set<string>()
  /** The last read of the list ended with the listing still unrepaired, and none is under way (`live-repair`). */
  #stalled = false
  #repairThrough = 0
  #completeListing = false
  readonly #retirementDevices = new Set<string>()
  #recent?: RecentProjects
  #awaitingRoster = true
  // A stream can overtake the roster read. Remember only the last uninterrupted
  // range, so a missing change can never count as a complete project listing.
  #projectEvents?: { after: number; seq: number }
  /** The archived cloud Threads last told of (`archivedChanged`), by their account and IDs. */
  #archivedKey: string | undefined
  /** The account whose list was read last: its archived Threads are the ones told of. */
  #accountId: string | undefined
  /** The native sessions whose keeping changed since the last look (`nativeChanged`), by `nativeKey`; "all" for every one. */
  #nativeChanges: Set<string> | "all" | undefined
  #nativeLook: ReturnType<typeof setTimeout> | undefined
  /**
   * Threads followed from the stream's head rather than from an event relayed: a listed conversation a window opened,
   * whose history its snapshot reads on the machine. Replaying the Thread from its first event would carry all of it.
   */
  readonly #fromHead = new Set<string>()
  /** A listed session's capture on its device, in flight or done, by conversation (`#captureListed`). */
  readonly #capturing = new Map<string, Promise<void>>()
  readonly #reading?: DesktopPeerReading
  readonly #copies?: WorktreeCopies
  #projects?: WorktreeProjects
  readonly #finIndex: PeerFinIndex
  readonly #expanded = new Map<string, { until: number; timer: NodeJS.Timeout }>()
  readonly #rosters = new WeakMap<Entry, RosterStamp & { generation: number }>()
  readonly #opening = new WeakMap<Entry, Map<string, symbol>>()
  readonly #views = new PlacedViews(() => this.#saveSoon())
  readonly #listedConversations = new Map<string, ListedSession | undefined>()
  /** An ambiguous ID and the Session a window may already have opened on it. */
  readonly #conflicts = new Map<string, string | undefined>()
  /** An older peer can still forward its own, unrelated journal to this device. */
  readonly #otherJournals = new Map<string, Set<string>>()
  readonly #pendingCatalog = new Map<string, ReadingKey>()
  #markOwners = new Map<string, ListedSession | null>()
  replayDone?: () => void
  #listedMarks = new Map<string, ThreadMarkEntry>()
  /** Local marks visible before the initial listing or between a withdrawal and its replacement. */
  #unplacedMarks = new Set<string>()
  readonly #finOwners = new Map<string, string | null>()
  readonly #peers = new Map<string, Peer>()
  /** The next look at whether a device found off is back, while a window has one of its conversations open. */
  #waking: ReturnType<typeof setTimeout> | undefined
  // A successful HTTP change can arrive before the account event. The stream wins if it moved meanwhile.
  readonly #waitingReplies = new WeakMap<Entry, { revision: number; messages: readonly WaitingMessage[] }>()
  /**
   * How many times each Session's waiting messages changed here: a copy's revision moves with them, so a window, and
   * the history reader's views, take its snapshot anew rather than one from before.
   */
  readonly #waitingChanges = new Map<string, number>()
  /** Waiting messages being taken here now, by ID: a list heard twice meanwhile takes each once. */
  readonly #taking = new Map<string, { relisted: boolean }>()
  readonly #intake: WaitingIntake
  readonly #unsettled = new Map<string, string>()
  #reloadIntake = false
  readonly #deferred = new Map<string, { session: string; thread: string; generation: number }>()
  #available = 0
  #resume?: ReturnType<typeof setImmediate>
  #takeAgain: ReturnType<typeof setTimeout> | undefined
  /**
   * Conversations this Mac started on another device (`#startOn`), by when, until the account's list names them: a
   * list read before the device's row reaches it leaves them, rather than unlisting what a window just opened.
   */
  readonly #startedOn = new Map<string, number>()
  /** The windows' reads of copies, answered as every client answers them (`CopyHistory`). */
  readonly #selected = new SelectedCopies()
  readonly #copyHistory = new CopyHistory()
  /** Never broadcast passive access changes for rows no window has opened. */
  readonly #openedHistory = new WeakSet<Entry>()
  /**
   * Followed conversations whose stream lost updates it couldn't replay (`#reread`). Their last batch can say a turn
   * still runs that ended meanwhile, so the account's row says where they stand until the owner's next batch does.
   */
  readonly #listLeads = new WeakSet<Entry>()
  /** A window that saw a stored refusal needs the matching recovery even if it never opened the row. */
  readonly #shownRefusals = new WeakSet<Entry>()
  // Opening Files can precede the first history request, including after a viewer restart.
  readonly #workspaceReads = new WeakMap<Entry, { refusal?: string }>()
  /** Whether this Mac heard its account since it was last away; it was, until it reads the list at its start. */
  readonly #ownerCheck: OwnerCheck
  /** The account has the cloud, as the last read found: only then can it continue a Session of this Mac's. */
  #continuable = false

  constructor(options: CloudConversationsOptions) {
    this.#options = options
    this.#kept = new KeptAnswers(join(dirname(options.file), KEPT_ANSWERS), (message, fields) => hostWarn("cloud-conversations", message, fields))
    void this.#kept.left().then((left) => {
      const ids = new Set<string>()
      for (const answer of left) {
        const key = answerKey(answer.owner, answer.channel, answer.args)
        // Sent again as the call it was, so read as one, to the conversation it names (its first argument picks where
        // it goes, and is what's checked as it goes) and under its own id (what a take-back meanwhile is found by). A
        // file that says otherwise was damaged or isn't this host's: it's let go, not sent.
        const { correlationId } = answer
        if (this.#inputs.of(answer.channel).safeParse(answer.args).success && answer.args[0] === answer.conversationId &&
            safeCorrelation(correlationId) === correlationId && !ids.has(correlationId)) {
          ids.add(correlationId)
          this.#left.set(key, answer)
        } else {
          hostWarn("cloud-conversations", "an answer kept on disk isn't a call this host makes, so it isn't sent again", { stage: "restore", outcome: "dropped" })
          void this.#kept.forget(key)
        }
      }
      if (this.#left.size) this.#tellWrites()
    })
    this.#intake = new WaitingIntake(join(dirname(options.file), "waiting-intake.sqlite"), count => {
      this.#unsettled.clear()
      this.#reloadIntake = true
      this.#room(count)
    })
    if (options.peerFolder) this.#reading = DesktopPeerReading.open({
      folder: options.peerFolder,
      account: options.account,
      connected: () => this.#connected(),
      authorized: key => {
        if (key.parent) return this.finAuthorized(key)
        const row = this.#finParent(key.conversation)
        const owner = row && this.#accountId && readingOwner(this.#accountId, row)
        return !this.#closed && !!owner && sameReading(owner, key)
      },
      roster: (key, locations, stamp) => this.finRoster(key, locations, stamp),
      accessChanged: (id, readRefusal) => {
        if (this.#recent) {
          const session = this.#reading?.current(id)?.session
          const row = session && this.#list.sessions().get(session)
          if (row) {
            const siblings = this.#views.active
              ? [...this.#list.sessions().values()].filter(candidate => candidate.conversation === row.conversation)
              : [row]
            this.#recentRows(readRefusal ? siblings.filter(candidate => candidate !== row) : siblings, new Set([row.conversation]))
          }
        }
        if (readRefusal) {
          // A denied hop may be any ancestor. Drop the affected chain without
          // interpreting the refusal as evidence about unrelated direct Fins.
          const path = this.#reading?.current(id)?.finPath
          if (path && path.length > 2) this.#finIndex.forget(path[0].conversation, path[1].thread)
          else this.#finIndex.descendants(id)
        }
        if (readRefusal) this.refreshWorktrees()
        const entry = this.#entries.get(id)
        if (!entry) return
        if (readRefusal) this.#selected.release(entry)
        const workspace = this.#workspaceReads.has(entry)
        if (workspace) this.#workspaceReads.set(entry, { refusal: readRefusal ? PEER_REFUSALS[readRefusal] : undefined })
        const restored = !readRefusal && this.#shownRefusals.delete(entry)
        if (entry.summary && (this.#openedHistory.has(entry) || workspace || restored))
          options.emit(encodeRuntimeEvent({ type: "live-listed", summaries: [{ ...this.#overview(entry.summary), readRefusal }] }))
      },
      released: (id, resumed) => {
        this.#copyHistory.released(id)
        const entry = this.#entries.get(id)
        if (entry) {
          this.#lookups.delete(entry)
          const peer = entry.runtime ? this.#peers.get(entry.runtime) : undefined
          peer?.off?.readers.delete(entry)
          if (!resumed) peer?.answeredQuiet?.readers.delete(entry)
        }
      },
    })
    this.#finIndex = new PeerFinIndex(() => this.#saveSoon(), keys => {
      const ids: string[] = []
      for (const key of keys) {
        const entry = this.#entries.get(key.conversation)
        if (!entry?.finOf || entry.finOf.conversationId !== key.parent?.conversation) continue
        this.#forget(entry)
        ids.push(key.conversation)
      }
      if (ids.length) this.#unlisted(ids)
    }, this.#reading ?? options.peerWindow)
    this.#ownerCheck = new OwnerCheck({
      ended: (outcome) => { options.account()?.checkAccountWaiting?.(); options.ownerChecked?.(outcome) },
      ...options.ownerCheckMs && { checkMs: options.ownerCheckMs.check, mostMs: options.ownerCheckMs.most },
    })
    this.#ownerCheck.away("start")
    options.readings?.ownerChecksFrom(() => this.#ownerCheck.readings())
    this.#previews = new CloudPreviews({
      gateway: () => options.account()?.gateway(),
      token: async () => options.account()?.token(),
      // A preview's request wakes a sleeping machine as a call does, and its answer is the machine up.
      request: (threadId) => {
        const ended = this.#calling(threadId)
        return (answered) => {
          if (answered) this.#heardAwake(threadId)
          ended()
        }
      },
    })
    this.#devicePreviews = new DevicePreviews({
      tunnel: async (runtimeId) => options.account()?.portTunnel?.(runtimeId),
      token: async () => options.account()?.token(),
      grant: async (deviceId, port) => {
        const grant = options.account()?.devicePreview
        if (!grant) throw new Error("This build reaches no other device's ports through the gateway")
        return grant(deviceId, port)
      },
    })
    if (this.#reading && options.peerFolder && options.workspaceGrant) this.#copies = new WorktreeCopies({
      folder: options.peerFolder,
      allowed: target => {
        const row = this.#list.sessions().get(target.source.session)
        const current = row && this.#worktreeTarget(row)
        return !!current && current.local === target.local && current.grant === target.grant && current.expires === target.expires &&
          current.cwd === target.cwd && current.folder === target.folder && current.activity === target.activity &&
          current.branch === target.branch && current.source.account === target.source.account &&
          current.source.thread === target.source.thread && current.source.conversation === target.source.conversation &&
          current.source.generation === target.source.generation && current.source.device === target.source.device
      },
      changed: options.savedWorktreeChanged,
      holds: options.holdsWorktreeValue,
      fetch: request => this.#fetchWorktree(request),
    })
    this.controlPreviews = new CloudControlPreviews({ session: async () => (await this.#connected()).session })
    options.readings?.listFrom(() => this.#list.sessions().values())
  }

  /** An owner enforces its own settings even if it cannot cache a peer's worktree. */
  registerWorktreeProjects(git: Git, links: WorktreeProjects) {
    this.#projects = links
    if (!this.#copies) return
    links.signal().addEventListener("abort", this.#projectChanged, { once: true })
    this.#copies.register(git, links)
    this.refreshWorktrees()
  }

  readonly #projectChanged = () => {
    if (this.#closed) return
    this.#projects?.signal().addEventListener("abort", this.#projectChanged, { once: true })
    this.#copies?.invalidate()
    this.refreshWorktrees()
  }

  async worktreePermission({ source, folder }: ProjectRequest) {
    const links = this.#projects
    if (!links) return () => false
    const signal = links.signal()
    const enabled = await links.enabled(source.account, source.device, source.device, folder)
    return () => enabled && !signal.aborted
  }

  #workspaceSkip(stage: "listing" | "grant" | "sign" | "reply", reason: string): undefined {
    this.#routes.info("workspace read skipped", { op: "host.peer-workspace", stage, outcome: "skipped", reason })
  }

  #worktreeTarget(row: ListedSession): WorktreeTarget | undefined {
    const local = this.#device, account = this.#accountId, folder = row.project?.folder
    if (!local || !account || !folder || !row.worktree || !row.folder || row.move || row.capture ||
        row.state === "moving" || this.#closed || this.#repairThrough || row.runsOn.kind !== "device" || !this.#reading) return this.#workspaceSkip("listing", "ineligible")
    const device = row.runsOn.deviceId, id = this.#views.id(row)
    const reading = this.#reading.current(id)
    if (!reading || !this.#reading.authorized(reading) || reading.parent || reading.device !== device ||
        reading.session !== row.session || reading.generation !== row.generation || reading.thread !== row.thread) return this.#workspaceSkip("listing", "owner-mismatch")
    try { this.#reading.checkRefusal(id) } catch { return this.#workspaceSkip("listing", "refused") }
    const source = { account, device, thread: row.thread, session: row.session, conversation: row.conversation, generation: row.generation }
    const grant = this.#options.workspaceGrant?.(source, local)
    if (!grant) return this.#workspaceSkip("grant", "missing-grant")
    return { source, local, folder, cwd: row.folder, activity: worktreeActivity(row), branch: row.worktree.branch, grant: grant.id, expires: grant.expires }
  }

  /** Listing and grant changes are the only scheduling edges. Quiet peers are never asked to wake. */
  refreshWorktrees(): void {
    if (!this.#copies || this.#closed) return
    if (!this.#list.known || this.#repairThrough) return this.#workspaceSkip("listing", "not-ready")
    if (!this.#accountId || !this.#device || this.#options.workspaceKnown?.(this.#accountId, this.#device) === false)
      return this.#workspaceSkip("grant", "not-ready")
    const targets = new Map<string, WorktreeTarget>()
    const counts = new Map<string, number>()
    for (const row of this.#list.sessions().values()) {
      if (row.runsOn.kind !== "device" || row.runsOn.deviceId === this.#device) continue
      const device = row.runsOn.deviceId
      counts.set(device, (counts.get(device) ?? 0) + 1)
      const target = this.#worktreeTarget(row)
      if (!target) continue
      const key = JSON.stringify([device, row.thread, target.folder, target.cwd, target.branch, target.grant])
      const old = targets.get(key)
      if (!old || old.activity < target.activity || old.activity === target.activity && old.source.session > row.session)
        targets.set(key, target)
    }
    const complete = this.#completeListing && !this.#pendingCatalog.size && ![...counts.values()].some(n => n >= LISTED_PER_OWNER)
    this.#routes.info("workspace listing checked", { op: "host.peer-workspace", stage: "listing",
      outcome: complete ? "complete" : "partial", targets: targets.size, owners: counts.size })
    const deferred = () => this.#routes.warn("could not prepare recent worktrees", { op: "host.peer-workspace", stage: "listing", outcome: "failed" })
    try {
      void this.#copies.listed([...targets.values()], complete, device => !this.#list.quietSince(device) && !this.#peers.get("d-" + device)?.off)?.catch(deferred)
    } catch { deferred() }
  }

  async #signWorkspace(request: PeerWorkspaceRead) {
    const { source } = request
    try {
      return await this.#options.signWorkspace?.(source.device, { thread: source.thread, action: "mako:peer-workspace", digest: await workspaceDigest(request) })
    } catch (error) {
      this.#routes.warn("workspace signing failed", { op: "host.peer-workspace", stage: "sign", outcome: "failed" })
      throw error
    }
  }

  async #fetchWorktree(request: PeerWorkspaceRead) {
    const { source } = request
    const local = await this.projectDevice(request)
    const action = "mako:peer-workspace"
    const proof = await this.#signWorkspace(request)
    const row = this.#list.sessions().get(source.session)
    const entry = row && this.#entries.get(this.#views.id(row))
    if (!entry || entry.runtime !== "d-" + source.device || !proof || (proof.hybrid ?? proof.auth)?.grant?.id !== request.args[0] ||
        await this.projectDevice(request) !== local) {
      this.#workspaceSkip("sign", !entry || entry.runtime !== "d-" + source.device ? "listing-changed" : !proof ? "unsigned" : "grant-changed")
      throw new Error(workspaceChanged)
    }
    const session = await this.#connected()
    const value = await this.#call(entry, action, [request, proof], true)
    if (session !== this.#session || this.#entries.get(entry.conversationId) !== entry || await this.projectDevice(request) !== local) {
      this.#workspaceSkip("reply", "listing-changed")
      throw new Error(workspaceChanged)
    }
    return snapshotReply.parse(decodeRuntimeValue(value))
  }

  /** Local, read-only access to an exact published revision. No live read, checkout or implicit move. */
  savedWorktree(session: string) {
    const row = this.#list.sessions().get(session)
    const target = row && this.#worktreeTarget(row)
    return target && this.#copies?.open(target)
  }

  /** A local transcript copy can show saved text only while its original owner is unavailable. */
  async readSavedWorktree({ id, source, folder, branch, file }: SavedWorktreeRequest): Promise<SavedWorktreeReply | null> {
    const row = this.#list.sessions().get(source.session)
    const entry = this.#entries.get(id)
    const runtime = "d-" + source.device
    const offline = () => {
      const peer = this.#peers.get(runtime)
      return entry && this.#entries.get(id) === entry && entry.runtime === runtime && !this.#workspaceReads.get(entry)?.refusal &&
        !peer?.direct && this.#list.quietWhy(source.device) !== "sign-out" &&
        (peer?.off || (peer ? this.#quietForRead(runtime, peer) : this.#list.quietSince(source.device)))
    }
    if (!row || this.#views.id(row) !== id || !offline()) return null
    const target = this.#worktreeTarget(row)
    if (!target || target.folder !== folder || target.branch !== branch ||
        target.source.account !== source.account || target.source.device !== source.device ||
        target.source.thread !== source.thread || target.source.generation !== source.generation ||
        target.source.conversation !== source.conversation || target.source.session !== source.session) return null
    const view = this.#copies?.open(target, !file)
    if (!view) return null
    try {
      if (!file) return {
        kind: "catalog", revision: view.revision, members: view.catalog(),
        expires: Math.min(target.expires, target.activity + SYNC_WINDOW_MS + 1),
      }
      if (file.revision !== view.revision) return null
      const value = await view.readFile(file.slot, file.path, file.layer)
      if (!offline() || this.#list.sessions().get(source.session) !== row) return null
      const saved = view.members.find(member => member.slot === file.slot)?.paths.includes(file.path)
      return { kind: "file", from: saved ? "snapshot" : "base", text: value?.bytes.toString("utf8") ?? null, mode: value?.mode }
    } catch {
      return null
    } finally {
      view.close()
    }
  }

  revoked(device: string): void {
    this.#retirementDevices.delete(device)
    if (this.#closed) return
    this.#routeChanged("d-" + device, { via: "gateway", why: "removed", failures: 0 })
  }

  disconnected(client: string): void {
    this.#selected.blur(client)
    this.#reading?.disconnected(client)
  }

  /** Reads what this Mac remembers and follows each open conversation's Thread. */
  start(): Promise<void> {
    this.#loading ??= this.#load().then(() => this.#watchList())
    return this.#loading
  }

  /** A socket send can succeed without reaching the account. Only an older copy of this exact
   * placement is evidence for a repair. A gap, another owner or a withdrawal grants nothing. */
  listingBehind(row: ReportedSession): boolean | undefined {
    const device = this.#listedFor()
    if (!device) return undefined
    const held = this.#list.sessions().get(row.session)
    if (!held || held.runsOn.kind !== "device" || held.runsOn.deviceId !== device ||
        held.generation !== row.generation || held.thread !== row.thread || held.conversation !== row.conversation ||
        held.move || held.state === "moving" || held.continued || held.capture || held.harness !== row.harness ||
        held.nativeId !== row.nativeId) return false
    return row.displayRevision !== undefined && held.activityAt <= row.activityAt &&
      (held.displayRevision === undefined || held.displayRevision < row.displayRevision)
  }

  /** The rows the account lists as this device's; undefined while the list held isn't surely this device's own now. */
  listedHere(): ListedSession[] | undefined {
    const device = this.#listedFor()
    return device ? [...this.#list.sessions().values()].filter(row => row.runsOn.kind === "device" && row.runsOn.deviceId === device) : undefined
  }

  /** This device, while the list held is its account's as it stands: known, no repair under way, signed in as it was read. */
  #listedFor(): string | undefined {
    const current = this.#options.account()?.currentDevice?.()
    if (this.#closed || !current || current.device !== this.#device || current.account !== this.#accountId ||
        !this.#list.known || this.#repairThrough) return undefined
    return current.device
  }

  /** Since when the account has held another device quiet (its `device-quiet`), or undefined while it hasn't. */
  deviceQuietSince(deviceId: string): string | undefined {
    return this.#list.quietSince(deviceId)
  }

  /** At boot only a resolved route with a summary can stand in for a journal left behind by a move. */
  summaries(local?: LiveSummary[]): LiveListing[] {
    const remote = this.#withRefusals([...this.#entries.values()].flatMap(entry => entry.summary ? [this.#overview(entry.summary)] : []))
    if (!local?.length) return remote
    const served = new Set(remote.map(summary => summary.session.id))
    return [...local.filter(summary => !served.has(summary.session.id)).map(summary =>
      this.#views.split(summary.session.id, false) ? { ...summary, separateDraft: true } : summary), ...remote]
  }

  #withRefusals(listed: LiveListing[]): LiveListing[] {
    const refusals = this.#reading?.listedRefusals(listed.map(summary => summary.session.id))
    if (!refusals?.size) return listed
    return listed.map(summary => {
      const id = summary.session.id
      const listedRefusal = refusals.get(id)
      if (!listedRefusal) return summary
      const entry = this.#entries.get(id)
      if (entry) this.#shownRefusals.add(entry)
      return { ...summary, listedRefusal }
    })
  }

  /** Only the local, quiet desktop view can exceed the compact account limit. */
  #overview(summary: LiveSummary, publish = false): LiveSummary {
    const id = summary.session.id
    const entry = summary.quietSince && this.#entries.get(id)
    const answer = entry && entry.runtime && this.#peers.get(entry.runtime)?.answeredQuiet
    if (entry && answer && Date.parse(answer.since) === summary.quietSince && answer.readers.get(entry) === "live")
      return { ...summary, quietSince: undefined, quietWhy: undefined, cloudContinue: undefined }
    const row = summary.quietSince && summary.fins?.length === LISTED_FINS && this.#finParent(id)
    const reading = this.#reading
    const extra = row && reading && this.#accountId && this.#finIndex.overview(this.#accountId, row, key => reading.authorized(key))
    if (publish) {
      const held = this.#expanded.get(id)
      if (held && (!extra || held.until !== extra.until)) {
        clearTimeout(held.timer)
        this.#expanded.delete(id)
      }
      if (extra && !this.#expanded.has(id)) {
        const { until } = extra
        const timer = setTimeout(() => {
          this.#reconcileFins()
          this.#publishListings()
        }, until - Date.now()).unref()
        this.#expanded.set(id, { timer, until })
      }
    }
    return extra ? { ...summary, fins: extra.fins, children: extra.children } : summary
  }

  /** A grant, a gap or expiry can change what the window may show without changing the compact list. */
  #publishListings(listed: LiveSummary[] = [], restore = false): void {
    const changes = listed.map(summary => this.#overview(summary, true))
    const check = restore ? this.#finIndex.overviewParents() : new Set<string>()
    for (const id of this.#expanded.keys()) check.add(id)
    for (const summary of changes) check.delete(summary.session.id)
    for (const id of check) {
      const summary = this.#entries.get(id)?.summary
      if (!summary) {
        clearTimeout(this.#expanded.get(id)?.timer)
        this.#expanded.delete(id)
        continue
      }
      const wasExpanded = this.#expanded.has(id)
      const next = this.#overview(summary, true)
      if (wasExpanded !== this.#expanded.has(id)) changes.push(next)
    }
    if (changes.length) this.#options.emit(encodeRuntimeEvent({ type: "live-listed", summaries: this.#withRefusals(changes) }))
  }

  /** The addressed device must itself own and publish this exact journal. Only replace
   * the selector on the dispatcher's freshly parsed local arguments. Never forward it. */
  #localView(channel: string, id: string, args: unknown[]): ConversationRoutingResult {
    const view = placedView(id)
    const row = view && this.#list.sessions().get(view.session)
    const account = this.#accountId
    const caller = hostClient()
    const current = this.#options.account()?.currentDevice?.()
    if (!view || !row || !account || this.#closed || this.#repairThrough || !this.#list.known ||
        current?.account !== account || current.device !== this.#device ||
        !this.#reading?.sameProfile(account, current.device) || !caller.startsWith("gateway:desktop:") ||
        this.#device !== (row.runsOn.kind === "device" && row.runsOn.deviceId) ||
        row.conversation !== view.conversation || row.move || row.capture || row.state === "moving" ||
        this.#entries.has(row.conversation) || viewAddress(account, row) !== id ||
        !this.#reading.member(caller.slice("gateway:desktop:".length)))
      throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    const grant = peerGrant(row.conversation, this.#options.peerHistory?.())
    if (!grant) throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
    if (grant.thread !== row.thread || grant.session !== row.session || grant.harness !== row.harness ||
        (row.nativeId !== undefined && row.nativeId !== grant.nativeId) ||
        (grant.generation ?? 1) !== row.generation)
      throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    const target = args[0]
    if (target === id) args[0] = row.conversation
    else {
      const input = LooseObjectSchema.parse(target)
      const key = channel === "mako:resolve-file-references" ? "liveId"
        : channel === "mako:thread-controls" || channel === "mako:thread-stop" || channel === "mako:transcript-document" ? "id" : "conversation"
      if (input[key] !== id) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
      args[0] = { ...input, [key]: row.conversation }
    }
    // A local socket remembered under the same bare ID cannot take over this dispatch.
    return { handled: false, local: true }
  }

  /**
   * A call this router answers: a cloud start, or a call naming one of its conversations, answered where it runs. With
   * `here`, the call is one this host answers itself or not at all (`invokeHere`): one naming such a conversation is
   * said `elsewhere`, unsent.
   */
  async route(channel: string, args: unknown[], here?: true): Promise<ConversationRoutingResult> {
    // A window can mark an unopened Thread. An incoming call already reached its owner and must never bounce.
    if (channel === "mako:thread-mark" && !here && !hostClient().startsWith(GATEWAY_CLIENT) && !hostSocketCall()?.sessionProof) {
      const thread = IdentifierArgSchema.parse(args[1])
      const selected = this.#markOwners.get(thread)
      const account = this.#options.account()?.currentDevice?.()
      if (this.#closed || this.#repairThrough || selected === null ||
          (account && (!this.#list.known || account.account !== this.#accountId || account.device !== this.#device)))
        throw new Error("Waiting for this Thread’s current computer. Try again after the list updates.")
      // The local method verifies every Session still executes here, even when this listing has no row.
      if (!selected || (selected.runsOn.kind === "device" && selected.runsOn.deviceId === this.#device)) return { handled: false }
      const review = ThreadMarkChangeSchema.parse(args[2]).review
      if (review) {
        if (selected.runsOn.kind !== "device") throw new Error("Review this Thread on its own device.")
        if (this.#list.quietSince(selected.runsOn.deviceId)) throw new Error("Review this Thread once its device is online.")
        if (review.action !== "undo" && selected.tidy?.id !== review.id) throw new Error("Review this Thread’s latest suggestion.")
      }
      const entry = await this.#current(this.#views.id(selected))
      const owner = listedOwner(selected)
      if (!entry?.summary || entry.finOf || entry.summary.threadId !== thread || entry.summary.sessionId !== selected.session ||
          this.#markOwners.get(thread) !== selected || this.#list.sessions().get(selected.session) !== selected ||
          (owner.kind === "device" ? entry.runtime !== owner.runtimeId : entry.runtime || entry.threadId !== owner.threadId))
        throw new Error("This Thread changed computers. Open it again to change its status.")
      return { handled: true, value: await this.#call(entry, channel, args) }
    }
    if (channel === "mako:remote-fin") {
      // SAFETY: the dispatcher checked both IDs against the remote-fin argument schema.
      const [parent, thread] = args as [string, string]
      await this.start()
      return { handled: true, value: encodeRuntimeValue(await this.#remoteFin(parent, thread)) }
    }
    if (channel === "mako:cloud-prepare") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-prepare`'s schema before routing it.
      const [folder, composingMs, launch] = args as [string, number, CloudPrepareLaunch | undefined]
      return { handled: true, value: encodeRuntimeValue(await this.prepare(folder, composingMs, launch)) }
    }
    if (channel === "mako:cloud-start-plan") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-start-plan`'s schema before routing it.
      const [folder] = args as [string]
      if (!this.#options.startPlan) return { handled: false }
      return { handled: true, value: encodeRuntimeValue(await this.#options.startPlan(folder)) }
    }
    if (channel === "mako:cloud-offer-projects") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-offer-projects`'s schema before routing it.
      const [folders] = args as [string[]]
      return { handled: true, value: encodeRuntimeValue(await this.offerProjects(folders)) }
    }
    if (channel === "mako:live-start") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:live-start`'s schema before routing it.
      const [harness, cwd, options] = args as [string, string, LiveStartOptions]
      if (options.listedProject && (!options.device || options.cloud || options.session || options.resume || options.threadPath))
        throw new Error("Open the project again to start a new Thread on its device.")
      if (options.cloud) return { handled: true, value: await this.#start(harness, cwd, options) }
      if (options.device !== undefined) return { handled: true, value: await this.#startOn(options.device, harness, cwd, options) }
      const away = options.session === undefined ? undefined : await this.#awayThread(SessionIdSchema.parse(options.session))
      if (!away) return { handled: false }
      return { handled: true, value: await this.#startAway(away, harness, cwd, options) }
    }
    if (channel === "mako:control-preview") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:control-preview`'s schema before routing it.
      const [id] = args as [string]
      await this.start()
      if (!await this.#current(id)) return { handled: false }
      return { handled: true, value: encodeRuntimeValue(this.controlPreviews.preview(id)) }
    }
    if (channel === "mako:thread-move" || channel === "mako:thread-move-check") return this.#ownerMove(channel, args)
    // Only this sender may open its staged paths. Neither preparation nor cancellation crosses the gateway.
    if (channel === "mako:cancel-prompt-files") {
      const [attempt] = this.#inputs.of(channel).parse(args)
      this.#fileAttempts.get(JSON.stringify([hostClient(), attempt]))?.abort()
      return { handled: true, value: undefined }
    }
    if (channel === "mako:prepare-prompt-files") {
      const [id, , attempt] = this.#inputs.of(channel).parse(args)
      const key = JSON.stringify([hostClient(), attempt])
      const controller = new AbortController()
      this.#fileAttempts.get(key)?.abort()
      this.#fileAttempts.set(key, controller)
      try {
        await this.start()
        const entry = await this.#current(id)
        if (!entry) return { handled: false }
        if (entry.finOf?.finOf && entry.runtime) throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
        if (entry.runtime && (this.#peers.get(entry.runtime)?.off?.until ?? 0) > Date.now()) throw new OwnerUnavailableError(false, id)
        const how = { conversationId: id, runtime: entry.runtime, signal: controller.signal, entry }
        return { handled: true, value: await this.#callThread(entry.threadId, channel, args, how) }
      } finally {
        if (this.#fileAttempts.get(key) === controller) this.#fileAttempts.delete(key)
      }
    }
    const request = channel === "mako:live-read" && args[1] !== undefined ? LiveHistoryReadSchema.parse(args[1]) : undefined
    const selection = request?.kind === "snapshot" && request.opening ? request : undefined
    if (selection) {
      delete selection.opening
      args = [args[0], selection]
    }
    const id = conversationCallId(channel, args)
    if (!id) return { handled: false }
    await this.start()
    if (id.startsWith(VIEW_PREFIX) && hostClient().startsWith(GATEWAY_CLIENT)) return this.#localView(channel, id, args)
    if (channel === "mako:live-close" || channel === "mako:thread-watched" && !args[1]) this.#selected.blur(hostClient(), id)
    const entry = await this.#current(id)
    if (!entry) return { handled: false }
    if (here) return { handled: false, elsewhere: true }
    // A focus lease or a probe can loop just like a read. None can resolve ownership by asking its sender.
    if (desktopLookup(channel, entry.runtime) && hostClient() === `gateway:desktop:${entry.runtime?.slice("d-".length)}`)
      throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    // A focus heartbeat is a lease renewal, never a reason to capture a Session, open a stream or wake a machine.
    if (channel === "mako:live-close" || (channel === "mako:thread-watched" && !args[1])) this.#reading?.release(id, hostClient())
    // Descendants discovered through a verified chain are local display copies only.
    // Never subscribe to their runtime or turn this route into a send, queue or file grant.
    if (entry.runtime && entry.finOf?.finOf) {
      if (channel === "mako:thread-watched" || channel === "mako:live-close") return { handled: true, value: undefined }
      if (hostClient().startsWith(GATEWAY_CLIENT) || channel !== "mako:live-read" && channel !== "mako:live-snapshot")
        throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    }
    if (channel === "mako:thread-watched") {
      if (args[1] && entry.runtime && !entry.finOf && !hostClient().startsWith(GATEWAY_CLIENT)) this.#selected.focus(hostClient(), entry)
      if (!entry.capture && !(entry.runtime && (this.#peers.get(entry.runtime)?.off?.until ?? 0) > Date.now()))
        await this.#call(entry, channel, args, true)
      return { handled: true, value: undefined }
    }
    const peer = entry.runtime ? this.#peer(entry.runtime) : undefined
    // A refusal for the former owner never authorizes a queue write to a new destination.
    const writing = peer && (channel === "mako:live-prompt" || channel === "mako:live-edit-queued")
    const destination = writing && this.#waitingSession(entry)
    const generation = destination && this.#list.sessions().get(destination)?.generation
    const sameDestination = () => !writing || (destination && this.#waitingSession(entry) === destination &&
      this.#list.sessions().get(destination)?.generation === generation)
    // Closing a window can race a refusal or a copy still being read. A relist must not reopen that conversation.
    if (peer && channel === "mako:live-close") {
      entry.readerClosed = true
      this.#unrepaired.delete(entry.conversationId)
      peer.off?.readers.delete(entry)
      peer.answeredQuiet?.readers.delete(entry)
    } else if (entry.readerClosed && snapshotRead(channel, args)) delete entry.readerClosed
    const reading = peerRead(channel)
    if (this.#reading && entry.runtime && (writing || reading)) {
      const member = this.#reading.member(entry.runtime.slice(2))
      if (peer?.direct === "removed" || member === false)
        throw new Error("This device has left the account. Open the Thread on its current device.")
      if (!member) throw new Error("Waiting for the account’s device list. Reopen this Thread once connected.")
    }
    const viewer = !hostClient().startsWith(GATEWAY_CLIENT)
    if (viewer && peer) {
      // Rendering a transcript must never ask for access to the owner's journal or workspace.
      if (channel === "mako:resolve-file-references") return { handled: true, value: encodeRuntimeValue(null) }
      const index = liveIndexes.get(channel)
      if (index) return this.#liveWorkspace(entry, index, args.slice(1))
    }
    const row = viewer && peer && (reading || writing) ? this.#reading?.current(id) : undefined
    // A local reading copy can outlive a reconnect. Its opaque image references never leave this desktop.
    if (channel === "mako:read-live-file" && this.#inputs.of(channel).parse(args)[1].startsWith(PEER_IMAGE)) {
      if (!row) throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    }
    const newest = row && (channel === "mako:live-snapshot" || request?.kind === "snapshot")
    if (newest) this.#openedHistory.add(entry)
    const answers = row && this.#reading?.answers(row)
    const previous = answers?.count
    if (writing && this.#reading?.recovering(id, hostClient()))
      throw new AdmissionRefusedError("Refresh this Thread before sending or changing messages.")
    if (writing) this.#reading?.checkRefusal(id)
    if (row && request && !newest && this.#copyHistory.holds(id, request))
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    // A different window may have already refreshed. A message composed for the
    // account queue must never reach an owner as a live prompt.
    if (queueOnly(channel, args)) {
      if (!viewer || !destination || !peer || (!peer.off && (!entry.runtime || !this.#list.quietSince(entry.runtime.slice(2)))))
        throw new AdmissionRefusedError(copyRefusals.returned)
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    }
    // The account can still say quiet after the owner answers. A probe allows reads for the
    // device. Only a current foreground page restores live delivery for its own Session.
    const runtime = entry.runtime
    if (peer && runtime && this.#reading?.current(id) && !peer.direct && this.#list.quietSince(runtime.slice(2)) && (writing || reading)) {
      if (!peer.off && this.#quietForRead(runtime, peer)) {
        await this.#connected()
        if (this.#peers.get(runtime) !== peer || this.#entries.get(id) !== entry || entry.runtime !== runtime || !sameDestination())
          throw new Error("This Session has changed. Open it again from its Thread.")
        if (!peer.direct && this.#quietForRead(runtime, peer)) this.#deviceOff(entry, peer, peer.path)
      }
      if (peer.off || (writing && !peer.direct && peer.answeredQuiet?.readers.get(entry) !== "live"))
        return { handled: true, value: await this.#offCall(entry, channel, args) }
    }
    // A failed Fin lookup can be the only reason an unopened parent is waiting. Its first foreground
    // read can establish a connection just as a direct route can while the passive check is still out.
    const firstParent = peer?.off?.readers.has(entry) && !entry.finOf && !entry.capture &&
      !this.#following.has(entry.threadId) && entry.summary?.quietSince === undefined && snapshotRead(channel, args)
    // An answer has no copy to go to: it goes to the gateway, the one that knows whether its device is there now, and
    // waits for it to wake if it isn't (`HeldWrites`).
    if (peer?.off && peer.off.until > Date.now() && !firstParent && !isHeldOnLoss(channel) &&
        !(peer.direct && peer.direct !== "removed" && peer.off.checking && !entry.capture && snapshotRead(channel, args)))
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    let heard = peer?.heard
    let path = peer?.path
    try {
      // A session its device's harness keeps that Mako there hasn't opened: opened there first, as this conversation.
      if (entry.capture) await this.#captureListed(entry, entry.capture)
      // Opening a rail menu asks the device for controls. Keep taking status and attention from the list until a reader opens it.
      const peerMenu = entry.runtime && channel === "mako:thread-controls"
      if (entry.listed && !peerMenu && !this.#following.has(entry.threadId)) {
        this.#fromHead.add(entry.threadId)
        this.#follow(entry)
      }
      if (selection && row && peer && !peer.off && entry.summary && !selection.outputs &&
          !this.#reading?.recovering(id, hostClient())) {
        if (selection.ifCurrent) {
          const proof = this.#reading?.confirmed(id)
          if (proof && proof.epoch === selection.epoch && proof.token === selection.ifCurrent.token &&
              proof.revision === selection.ifCurrent.revision)
            return localPage({ kind: "unchanged", token: proof.token, epoch: proof.epoch, revision: proof.revision })!
        } else if (!selection.from && !selection.epoch) {
          const preview = await this.#reading?.preview(row, {
            conversationId: id, harness: entry.harness, createdAt: entry.createdAt,
            listed: this.#overview(entry.summary), waiting: [], waitingChanges: 0,
          })
          if (this.#entries.get(id) !== entry || !this.#reading?.authorized(row))
            throw new Error("This Session has changed. Open it again from its Thread.")
          const page = preview && localPage(preview)
          if (page && this.#reading.current(id) === row && !peer.off && peer.path === path) {
            this.#reading.previewing(id, hostClient())
            return page
          }
        }
      }
      if (channel === "mako:live-fork") return { handled: true, value: await this.#fork(entry, args) }
      // A cloud Thread's conversation goes on on another harness only where its machine runs that one.
      if (channel === "mako:live-transfer" && !entry.runtime) {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:live-transfer`'s schema before routing it.
        const [, input] = args as [string, { provider: string }]
        this.#cloudTakes(input.provider)
      }
      let value: EncodedValue
      // The pending account view belongs only to this desktop. An owner gets the ordinary read.
      if (request?.kind === "snapshot" && request.confirmCopy) {
        delete request.confirmCopy
        args = [id, request]
      }
      const asked = performance.now()
      try {
        value = await this.#call(entry, channel, args)
      } catch (error) {
        // A newer owner answer overtook a confirmed refusal. Ask once for the current snapshot. Never repeat a write.
        if (!(error instanceof OwnerUnavailableError) || error.unconfirmed || !peer || peer.heard === heard || peer.off ||
            peer.direct === "removed" || this.#entries.get(id) !== entry || !snapshotRead(channel, args)) throw error
        heard = peer.heard
        path = peer.path
        value = await this.#call(entry, channel, args)
      }
      if (viewer && peer && channel === "mako:read-live-file") {
        const withheld = LooseObjectSchema.safeParse(decodeRuntimeValue(value)).data?.withheld
        // Older owners returned Settings advice on every transcript miss. Actual refusals throw.
        if (withheld === NO_TRANSCRIPT_COPY || withheld === PEER_FILES_DENIED || withheld === LINKED_EVIDENCE) {
          const [, path, purpose] = this.#inputs.of(channel).parse(args)
          const source = entry.summary?.rail?.source
          const cwd = source && this.#list.sessions().get(source.session)?.folder
          if (!purpose && cwd && !assetDigest(path)) {
            if (withheld === LINKED_EVIDENCE && absolutePath(path))
              return this.#liveWorkspace(entry, "mako:read-file", [path])
            const absolute = absolutePath(path)
            const relative = absolute ? pathInside(cwd, path) && insideOf(plainPath(cwd), plainPath(path)) : path
            if (relative && workspaceFilePath(relative)) {
              // A missing absolute link must not fall back to a basename elsewhere in the project.
              return this.#liveWorkspace(entry, "mako:read-file", [absolute ? "./" + relative : relative])
            }
            return { handled: true, value: encodeRuntimeValue(withheldFile(path,
              "This file is outside this Thread’s folders and wasn’t shown in it, so only the computer running the Thread opens it.")) }
          }
          return { handled: true, value: encodeRuntimeValue(withheldFile(path, NO_TRANSCRIPT_COPY)) }
        }
      }
      if (newest) this.#reading?.resumed(id, hostClient(), channel, value)
      // Each time a window reads another device's newest page, and why, so the reads that cost most can be found.
      if (viewer && request?.kind === "snapshot" && !request.passive)
        logOutcome({ area: "live-read", op: "read newest page", outcome: "ok", reason: request.why ?? "unnamed", ids: { conversation: id },
          durationMs: performance.now() - asked, fields: { chars: value?.length ?? 0, ...request.ifCurrent && { conditional: true } } })
      return { handled: true, value }
    } catch (error) {
      // A transport failure says nothing about sleep or delivery. Read a permitted local head
      // only for this window. A refusal or a changed placement must never reveal a prior copy.
      if (!writing && answers?.count !== previous && error instanceof Error && peerReadRefusal(error.message))
        throw new RuntimeDisconnectedError(false, id)
      if (row && runtime && peer && answers?.count === previous && this.#entries.get(id) === entry && this.#peers.get(runtime) === peer &&
          peer.path === path && peer.direct !== "removed" && this.#reading?.refusable(row)) {
        const current = this.#reading.current(id)
        const refusal = error instanceof Error && peerReadRefusal(error.message)
        // Kept during a repair too (`refusable`): a refusal only hides its copy, and dropped, the copy is served once the owner is off.
        if ((writing || channel === "mako:live-read" || channel === "mako:live-snapshot") && refusal && current && this.#reading.answers(current) === answers)
          this.#reading.refused(current, hostClient(), refusal)
        else if (current === row && newest && !entry.readerClosed && !peer.off && this.#reading.authorized(row) &&
            (error instanceof HostCallTimeoutError || (error instanceof RuntimeDisconnectedError && !(error instanceof OwnerUnavailableError))))
          return { handled: true, value: await this.#offCall(entry, channel, args, error) }
      }
      // Its device is off (the cloud refused the call unapplied): read from its copy for a while, and say so.
      if (!(error instanceof OwnerUnavailableError) || error.unconfirmed || !entry.runtime || !peer ||
          this.#peers.get(entry.runtime) !== peer || this.#entries.get(id) !== entry) throw error
      if (!sameDestination()) throw error
      if (peer.heard === heard) this.#deviceOff(entry, peer, path)
      return { handled: true, value: await this.#offCall(entry, channel, args) }
    }
  }

  // A row for another Session on this same device can coexist with the Session the parent selected.
  // An independently listed Session or conversation always keeps its own route.
  #independent(child: { thread: string; session?: string; conversation?: string }, runtime?: string): boolean {
    const owner = this.#finOwners.get(child.thread)
    return (owner !== undefined && owner !== runtime) || !child.session || !child.conversation ||
      this.#list.sessions().has(child.session) || this.#listedConversations.has(child.conversation) || this.#conflicts.has(child.conversation)
  }

  /** A copy may only use the exact route confirmed by the parent in this account and generation. */
  finAuthorized(key: ReadingKey): boolean {
    if (!key.parent || this.#closed || key.account !== this.#accountId || this.#independent(key, `d-${key.device}`)) return false
    const row = this.#finRoot(key)
    const saved = row && this.#finIndex.get(key.account, row, key.thread)
    return !!saved && sameReading(saved, key)
  }

  finKey(id: string): ReadingKey | undefined {
    const entry = this.#entries.get(id)
    const thread = entry?.summary?.threadId
    if (!entry?.finOf || !thread || !this.#accountId) return
    const route = this.#reading?.current(id)
    const row = route?.parent ? this.#finRoot(route) : this.#finParent(entry.finOf.conversationId)
    const key = row && this.#finIndex.get(this.#accountId, row, thread)
    if (key && key.parent?.conversation === entry.finOf.conversationId && key.conversation === id && key.session === entry.summary?.sessionId &&
        key.nativeId === entry.nativeId && key.harness === entry.harness && !this.#independent(key, entry.runtime)) return key
    return undefined
  }

  #finRoot(key: ReadingKey) {
    if (!key.parent) return
    if (!nestedFin(key)) return this.#finParent(key.parent.conversation)
    const via = key.finPath!
    for (const [index, hop] of via.entries()) {
      if (index && (this.#independent(hop, "d-" + key.device) || this.#options.threads?.()?.journalPlacement(hop.conversation))) return
      if (index < via.length - 1 && this.#reading?.denied(hop.conversation)) return
    }
    return this.#finParent(via[0].conversation)
  }

  #finParent(id: string): ListedSession | undefined {
    const entry = this.#entries.get(id)
    const row = entry?.summary?.sessionId && this.#list.sessions().get(entry.summary.sessionId)
    if (!row || this.#views.id(row) !== id || row.thread !== entry?.summary?.threadId || row.runsOn.kind !== "device" ||
        entry.runtime !== `d-${row.runsOn.deviceId}`) return
    return this.#sharedParent(this.#views.project(row))
  }

  #sharedParent(row: ListedSession): ListedSession | undefined {
    if (row.runsOn.kind !== "device" || row.state === "moving" || row.capture || row.move ||
        this.#list.archived().has(row.thread)) return
    const device = row.runsOn.deviceId
    if ((!this.#reading || this.#reading.member(device)) && this.#list.quietWhy(device) !== "sign-out" &&
        this.#peers.get("d-" + device)?.direct !== "removed") return row
  }

  /** An authenticated, complete parent snapshot. Register no conversations and follow no streams here. */
  finRoster(key: ReadingKey, locations: readonly z.infer<typeof FinLocationSchema>[], stamp: RosterStamp): void {
    if (this.#closed || key.account !== this.#accountId) return
    if (key.parent) {
      if (!key.branch || !key.finPath || !this.#reading?.authorized(key) || this.#reading.denied(key.conversation)) return
      const root = this.#finRoot(key)
      const through = root && this.#finIndex.get(key.account, root, key.thread)
      if (!root || !through || !sameReading(through, key)) return
      this.#finIndex.record(key.account, root, locations.filter(({ agent }) =>
        agent.child && !this.#independent(agent.child, "d-" + key.device) &&
        !this.#options.threads?.()?.journalPlacement(agent.child.conversation!)), !this.#list.quietSince(key.device), undefined, through)
      return
    }
    const row = this.#finParent(key.conversation)
    const scope = row && readingOwner(key.account, row)
    const entry = this.#entries.get(key.conversation)
    if (!entry || !row || !scope || !sameReading(scope, key)) return
    const held = entry.summary
    const previous = this.#rosters.get(entry)
    if (held?.epoch && (!stamp.epoch || olderLiveVersion(stamp, held) !== false)) return
    if (previous?.generation === key.generation) {
      const later = stamp.read !== undefined && previous.read !== undefined && stamp.read > previous.read
      // Child work can change while the parent's transcript stands still. Compare when the reads began.
      if (stamp.epoch === previous.epoch) {
        if (stamp.revision < previous.revision || (stamp.revision === previous.revision && !later)) return
      } else if (olderLiveVersion(stamp, previous) || (!held?.epoch && !later)) return
    }
    this.#rosters.set(entry, { generation: key.generation, ...stamp })
    this.#finIndex.record(key.account, row, locations.filter(({ agent }) =>
      agent.child && !this.#independent(agent.child, entry.runtime)), !this.#list.quietSince(key.device))
  }

  #reconcileFins(): void {
    if (this.#accountId && this.#reading && !this.#reading.known) return
    this.#finIndex.reconcile(this.#accountId, key => {
      if (!key.parent || this.#independent(key, "d-" + key.device)) return
      if (nestedFin(key) || !this.#pendingCatalog.has(key.parent.conversation)) return this.#finRoot(key)
      const row = this.#list.sessions().get(key.parent.session)
      return row && this.#sharedParent(row)
    }, device => !this.#list.quietSince(device), this.#pendingCatalog)
  }

  /** A compact roster names a Thread but cannot choose a Session. Recheck it on an explicit open while online. */
  async #remoteFin(id: string, thread: string): Promise<LiveSummary | null> {
    const parent = await this.#current(id)
    if (!parent || parent.capture || this.#list.archived().has(parent.threadId)) return null
    const account = this.#accountId
    if (!account) return null
    const runtime = parent.runtime
    const peer = runtime ? this.#peer(runtime) : undefined
    if (runtime && parent.finOf) {
      if (hostClient().startsWith(GATEWAY_CLIENT) || !parent.summary) return null
      const through = this.finKey(id)
      const root = through && this.#finRoot(through)
      const child = root && this.#finIndex.get(account, root, thread)
      if (!through?.branch || !child?.parent || !nestedFin(child) || child.parent.conversation !== id ||
          child.parent.thread !== through.thread || child.parent.session !== through.session ||
          !this.#reading?.authorized(child) || this.#reading.denied(child.conversation)) return null
      return this.#registerFin(parent, parent.summary, thread, {
        parent: { thread: through.thread, session: through.session },
        agent: { bindingId: CHILDREN_BINDING, provider: child.harness, title: "Fin",
          child: { thread, conversation: child.conversation, session: child.session, nativeId: child.nativeId } },
      })?.summary ?? null
    }
    const row = runtime ? this.#finParent(id) : undefined
    if (runtime && (!row || row.move)) return null
    const heard = peer?.heard
    const path = peer?.path
    const source = parent.summary
    if (!source?.threadId || !source.sessionId || thread === source.threadId) return null
    const routes = this.#opening.get(parent) ?? new Map<string, symbol>()
    this.#opening.set(parent, routes)
    const opening = Symbol()
    routes.set(thread, opening)
    const roster = this.#rosters.get(parent)
    const listed = row?.fins?.find((fin) => fin.thread === thread)
    const stillListed = () => {
      const latest = this.#finParent(id)
      if (!latest || latest.generation !== row?.generation || latest.move || latest.capture ||
          latest.harness !== row.harness || latest.nativeId !== row.nativeId) return false
      const fin = latest.fins?.find((item) => item.thread === thread)
      if (!listed) return latest.listedAt === row.listedAt || !!fin
      return fin?.harness === listed.harness && fin.startedAt === listed.startedAt && fin.state.kind !== "queued"
    }
    const current = () => !this.#closed && this.#entries.get(id) === parent && this.#accountId === account &&
      parent.summary?.threadId === source.threadId && parent.summary?.sessionId === source.sessionId &&
      routes.get(thread) === opening && !this.#list.archived().has(parent.threadId) &&
      (!runtime || stillListed())
    const offline = () => {
      if (!runtime || !peer || !current()) return null
      const latest = this.#finParent(id)
      const key = latest && this.#finIndex.get(account, latest, thread)
      if (!key?.parent || key.parent.conversation !== id || this.#independent(key, runtime)) {
        // The parent is the only known conversation. The existing device recovery check can relist it.
        if (!peer.off) this.#deviceOff(parent, peer, path)
        peer.off?.readers.add(parent)
        throw new Error(`${source.elsewhere ?? "Its computer"} is off. ${FIN_SESSION_UNAVAILABLE}`)
      }
      const fin = latest?.fins?.find((item) => item.thread === thread)
      const entry = this.#registerFin(parent, source, thread, {
        parent: { thread: key.parent.thread, session: key.parent.session },
        agent: { bindingId: CHILDREN_BINDING, provider: key.harness, title: fin?.title ?? fin?.name ?? "Fin",
          child: { thread, conversation: key.conversation, session: key.session, nativeId: key.nativeId } },
      })
      if (!entry) return null
      if (!peer.off || peer.off.until <= Date.now()) this.#deviceOff(entry, peer, path)
      return entry.summary ? { ...entry.summary, quietSince: parent.summary?.quietSince } : null
    }
    try {
      if (runtime && peer && (peer.off && peer.off.until > Date.now() || this.#quietForRead(runtime, peer))) {
        await this.#connected()
        return offline()
      }
      const key = runtime && row && this.#finIndex.get(account, row, thread)
      if (key && current() && this.#reading?.confirmed(key.conversation)) {
        const held = this.#entries.get(key.conversation)
        if (held?.finOf === parent && held.summary?.threadId === thread && this.finKey(key.conversation)) return held.summary
      }
      const location = await this.#finLocation(parent, thread, current)
      if (!current()) return null
      const latest = this.#finParent(id)
      // A newer complete parent page can retire this selection before its narrow lookup returns.
      // Unrelated sibling updates must still allow the matching answer through.
      if (roster !== this.#rosters.get(parent)) {
        const proof = latest && this.#finIndex.get(account, latest, thread)
        const child = location?.agent.child
        if (!proof || !child || child.conversation !== proof.conversation || child.session !== proof.session ||
            child.nativeId !== proof.nativeId || location?.agent.provider !== proof.harness) return null
      }
      if (!location || location.parent.thread !== source.threadId || location.parent.session !== source.sessionId ||
          !location.agent.child?.session || location.agent.child.thread !== thread) {
        this.#finIndex.forget(id, thread)
        return null
      }
      if (latest && !this.#independent(location.agent.child, runtime)) this.#finIndex.record(account, latest, [location], true, thread)
      const entry = this.#registerFin(parent, source, thread, location)
      if (!entry) {
        this.#finIndex.forget(id, thread)
        return null
      }
      if (runtime && peer && peer.direct !== "removed" && peer.path === path && peer.heard === heard)
        this.#deviceBack(runtime, peer)
      return entry.summary ?? null
    } catch (error) {
      // Losing the parent while its lookup was in flight also invalidates a refused answer.
      if (!current()) return null
      if (!runtime || !peer) throw error
      if (error instanceof OwnerUnavailableError && !error.unconfirmed && peer.heard === heard) return offline()
      if (roster === this.#rosters.get(parent) && row && this.#finIndex.get(account, row, thread)) this.#finIndex.forget(id, thread)
      throw error
    } finally {
      if (routes.get(thread) === opening) routes.delete(thread)
    }
  }

  #registerFin(parent: Entry, source: LiveSummary, thread: string, location: z.infer<typeof FinLocationSchema>): Entry | null {
    const { agent } = location
    const child = agent.child
    if (agent.bindingId !== CHILDREN_BINDING || child?.thread !== thread || !child.conversation || child.place !== undefined) return null
    const conversationId = child.conversation
    const known = this.#entries.get(conversationId)
    if (known) {
      const held = known.summary
      if (known.runtime !== parent.runtime || (!parent.runtime && known.threadId !== parent.threadId) ||
          known.capture || held?.threadId !== thread || held.sessionId !== child.session ||
          known.harness !== agent.provider || (known.nativeId && child.nativeId && known.nativeId !== child.nativeId)) return null
      if (known.finOf) {
        if (known.finOf !== parent) return null
        known.nativeId = child.nativeId
        return known
      }
      // The Fin may already have its own account row. Never demote it to a route through the parent.
      return held.accountListed && held.parent?.thread === source.threadId && held.parent?.session === source.sessionId ? known : null
    }
    if (this.#independent(child, parent.runtime) || this.#options.threads?.()?.journalPlacement(conversationId)) return null
    const summary: LiveSummary = {
      session: { id: conversationId, harness: agent.provider, title: agent.title, cwd: "", status: "ready",
        connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: 0, createdAt: agent.startedAt ?? parent.createdAt,
      threadId: thread, sessionId: child.session, parent: location.parent,
      elsewhere: source.elsewhere, elsewhereKind: source.elsewhereKind, placedOn: source.placedOn,
    }
    const runtime = parent.runtime
    const entry: Entry = {
      conversationId, threadId: runtime ? sessionStream(runtime, conversationId) : parent.threadId,
      runtime, finOf: parent, listed: true, created: true, seq: 0, harness: agent.provider,
      nativeId: child.nativeId, createdAt: summary.createdAt, summary,
    }
    this.#entries.set(conversationId, entry)
    // What a host that stopped was sending to this Fin goes now that it's known here again.
    for (const [key, answer] of this.#left) if (answer.conversationId === conversationId) void this.#resendKept(key, answer)
    return entry
  }

  /** An explicit open can wake a sleeping machine. A lookup on an awake owner never extends its lease. */
  async #finLocation(parent: Entry, thread: string, current: () => boolean) {
    const id = parent.conversationId
    const ask = async (passive: boolean) => {
      try {
        return FinLocationSchema.nullable().parse(decodeRuntimeValue(await this.#call(parent, "mako:live-fin", [id, thread], passive)))
      } catch (error) {
        // Only an older host's explicit unknown-operation refusal permits the more expensive compatibility read.
        if (!(error instanceof Error) || error.message !== "This host has no such call: host.live-fin") throw error
        const page = await readHistoryParts<unknown>({ kind: "snapshot" }, async (part) => {
          if (!current()) throw new Error("The Thread moved. Open it again.")
          return LiveHistoryChunkSchema.parse(decodeRuntimeValue(await this.#call(parent, "mako:live-read", [id, part], passive)))
        })
        const owner = LegacyFinPage.safeParse(page).data
        return owner?.session.id === id ? finLocation({ thread: owner.threadId, session: owner.sessionId }, owner.nativeAgents.agents, thread) : null
      }
    }
    try { return await ask(true) }
    catch (error) {
      if (parent.runtime || !(error instanceof OwnerUnavailableError) || error.unconfirmed || !current()) throw error
      return ask(false)
    }
  }

  /**
   * A move of a conversation another of the account's devices runs, asked from here (the place picker of a Thread on
   * build-box, on this Mac's desk): asked of that device, whose own `CloudMoves` moves it, wherever to, this device
   * included. A cloud Thread's, or this device's own, is answered here.
   */
  async #ownerMove(channel: string, args: unknown[]): Promise<ConversationRoutingResult> {
    const id = IdentifierArgSchema.safeParse(args[0]).data
    if (id === undefined) return { handled: false }
    await this.start()
    if (id.startsWith(VIEW_PREFIX) && hostClient().startsWith(GATEWAY_CLIENT)) return this.#localView(channel, id, args)
    const entry = await this.#current(id)
    if (!entry?.runtime) return { handled: false }
    return { handled: true, value: await this.#call(entry, channel, args) }
  }

  #peer(runtime: string): Peer {
    let peer = this.#peers.get(runtime)
    if (!peer) {
      peer = { path: 0, heard: 0 }
      this.#peers.set(runtime, peer)
    }
    return peer
  }

  #quietForRead(runtime: string, peer: Peer): boolean {
    const device = runtime.slice(2)
    const since = this.#list.quietSince(device)
    return !!since && (since !== peer.answeredQuiet?.since || this.#list.quietWhy(device) === "sign-out")
  }

  /**
   * Resume only windows that took a local page during an interrupted read, and, once the listing is repaired, those
   * refused a read because it wasn't yet: once each, so a link that keeps dropping never has them read in a loop. No
   * probes or follows per listing.
   */
  #resumeReaders(device?: string): void {
    const summaries: LiveSummary[] = []
    const ids = new Set(this.#reading?.interrupted(device))
    // Refusals are named by a completed pass over the account's list, never by a device's route coming back. Outside a
    // repair they're only held between an account change and the new account's first pass, so this defers naming
    // them to that pass rather than guarding anything a read could get wrong.
    if (!device && !this.#reading?.repairing) {
      for (const id of this.#unrepaired) ids.add(id)
      this.#unrepaired.clear()
    }
    for (const id of ids) {
      const entry = this.#entries.get(id)
      if (entry?.summary && !entry.readerClosed) summaries.push(this.#overview(entry.summary))
    }
    if (summaries.length) this.#options.emit(encodeRuntimeEvent({ type: "live-listed", summaries, ownerBack: true }))
  }

  #routeChanged(runtime: string, route: DirectRouteState): void {
    const peer = this.#peer(runtime)
    const direct = route.via === "direct" ? route : route.why === "removed" ? "removed" : undefined
    if (peer.direct === direct || peer.direct === "removed") return
    peer.direct = direct
    // A held answer goes again on the route there is now: a direct one opened, or the gateway's in place of one that dropped.
    this.#writes.back(runtime)
    if (direct === "removed") {
      this.#reading?.revoke(runtime.slice(2))
      this.refreshWorktrees()
      this.#recentRows()
      peer.off?.readers.clear()
      const displaced = new Set<string>()
      for (const entry of this.#entries.values()) {
        const address = placedView(entry.conversationId)
        if (address && entry.runtime === runtime) displaced.add(address.conversation)
      }
      if (displaced.size) this.#reconcile(displaced)
      else if (this.#list.known) this.#reconcileFins()
      this.#publishListings()
    } else if (direct) this.#reading?.reconnect(runtime.slice(2))
    delete peer.answeredQuiet
    peer.path++
    peer.off?.checking?.abort()
    if (route.via === "direct" && peer.off) void this.#checkOwner(runtime, peer)
    else if (route.via === "direct") this.#resumeReaders(runtime.slice(2))
  }

  #deviceOff(entry: Entry, peer: Peer, path: number | undefined): void {
    const runtime = entry.runtime
    if (!runtime) return
    if (!peer.off) {
      peer.off = { until: 0, readers: new Set() }
      hostLog("cloud-conversations", "another device is off; its conversation is read from its copy", { stage: "route", route: "copy", outcome: "offline" })
    }
    for (const reader of peer.answeredQuiet?.readers.keys() ?? []) if (!reader.readerClosed) peer.off.readers.add(reader)
    delete peer.answeredQuiet
    peer.off.until = Date.now() + (this.#options.asleepMs ?? ASLEEP_MS)
    if (!entry.readerClosed && this.#following.has(entry.threadId)) peer.off.readers.add(entry)
    this.#watchForWaking()
    // The direct socket may have won while the gateway's refusal was on the wire.
    if (peer.path !== path && peer.direct && peer.off.checkedPath !== peer.path) void this.#checkOwner(runtime, peer)
  }

  /** An owner can rejoin while our gateway link stays up. Only a fresh answer can bring it back. */
  #gatewayActivity(runtime: string, entry: Entry, previous: LiveSummary, batch: HeardLiveBatch, at: string): void {
    const peer = this.#peers.get(runtime)
    const off = peer?.off
    if (!peer || !off || peer.direct || off.checkedActivity || !off.readers.has(entry)) return
    if (entry.capture || previous.session.status === "closed" || batch.id !== entry.conversationId) return
    if (batch.revision <= previous.revision || (previous.epoch && batch.epoch !== previous.epoch)) return
    // Discard known old traffic. Clock skew can defer this hint to the regular check.
    const refused = off.until - (this.#options.asleepMs ?? ASLEEP_MS)
    if (!(Date.parse(at) > refused) || (batch.emittedAt !== undefined && batch.emittedAt <= refused)) return
    off.checkedActivity = true
    void this.#checkOwner(runtime, peer, entry)
  }

  /** Only conversations that needed a copy should be read again, including one opened during the outage. */
  #deviceBack(runtime: string, peer: Peer): void {
    peer.heard++
    // Heard again: a write held for it goes now, whether or not this Mac had found it off.
    this.#writes.back(runtime)
    const off = peer.off
    if (!off) return
    peer.off = undefined
    this.#selected.reconcile()
    this.#reading?.reconnect(runtime.slice(2))
    off.checking?.abort()
    const summaries: LiveSummary[] = []
    for (const entry of off.readers) {
      if (this.#entries.get(entry.conversationId) !== entry || !entry.summary || entry.summary.session.status === "closed") continue
      this.#lookups.delete(entry)
      this.#reading?.release(entry.conversationId)
      this.#copyHistory.released(entry.conversationId)
      peer.answeredQuiet?.readers.set(entry, "reading")
      // While the listing is repaired no read of theirs is answered (`#afterRepair`): they're told once it completes.
      if (this.#reading?.repairing) this.#unrepaired.add(entry.conversationId)
      else summaries.push({ ...entry.summary, quietSince: undefined, quietWhy: undefined, cloudContinue: undefined })
    }
    hostLog("cloud-conversations", "another device is back; its conversations are read there again", { stage: "route", outcome: "recovered", open: summaries.length })
    if (summaries.length) this.#options.emit(encodeRuntimeEvent({ type: "live-listed", summaries, ownerBack: true }))
  }

  /** A reconnect can leave the list unchanged. Check once on the new link after reconciling its owners. */
  #gatewayBack(why: "linked" | "wake"): void {
    this.#retirementDevices.clear()
    this.#writes.back()
    this.#suspendProjects()
    for (const peer of this.#peers.values()) if (!peer.direct) {
      const reader = peer.answeredQuiet?.readers.keys().next().value
      if (reader) this.#deviceOff(reader, peer, peer.path)
      else delete peer.answeredQuiet
      peer.off?.checking?.abort()
    }
    this.#ownerCheck.away(why)
    void this.#readList()
  }

  /** Keep the periodic fallback for a device that comes back without a direct route. */
  #watchForWaking(): void {
    if (this.#waking || this.#closed) return
    this.#waking = setTimeout(() => {
      this.#waking = undefined
      void this.#lookForWaking().finally(() => {
        if ([...this.#peers.values()].some((peer) => peer.off && peer.direct !== "removed")) this.#watchForWaking()
      })
    }, this.#options.asleepMs ?? ASLEEP_MS)
    this.#waking.unref?.()
  }

  async #lookForWaking(): Promise<void> {
    for (const [runtime, peer] of this.#peers) {
      if (peer.off) await this.#checkOwner(runtime, peer)
    }
  }

  async #checkOwner(runtime: string, peer: Peer, active?: Entry): Promise<void> {
    const off = peer.off
    const connection = this.#session
    if (!off || !connection || (off.checking && !off.checking.signal.aborted)) return
    const device = runtime.slice(2)
    const quiet = this.#list.quietSince(device)
    if (peer.direct === "removed" || this.#list.quietWhy(device) === "sign-out") return
    const check = new AbortController()
    off.checking = check
    off.checkedPath = peer.path
    try {
      // Check only the active reader for a stream hint. On a route change or timer, try one
      // sibling if a Session is missing and move it to the back. A runtime refusal ends the round.
      let first: Entry | undefined
      for (const entry of active ? [active] : off.readers) {
        if (entry === first) break
        const id = entry.conversationId
        if (this.#entries.get(id) !== entry || entry.capture || entry.summary?.session.status === "closed") continue
        const row = this.#reading?.current(id)
        if (row && !this.#reading?.authorized(row)) return
        const state = await this.#callThread(entry.threadId, "mako:live-state", [id], { runtime, conversationId: id, passive: true, signal: check.signal }, connection)
        if (check.signal.aborted || this.#session !== connection || peer.off !== off ||
            this.#list.quietSince(device) !== quiet || this.#list.quietWhy(device) === "sign-out") return
        if (this.#entries.get(id) === entry && off.readers.has(entry) &&
            (!row || (this.#reading?.current(id) === row && this.#reading.authorized(row)))) {
          const answer = decodeRuntimeValue(state)
          if (LooseObjectSchema.safeParse(answer).data?.id === journalId(id)) {
            // A stale account listing must not route the resulting refresh straight back to the copy.
            peer.answeredQuiet = quiet ? { since: quiet, readers: new Map() } : undefined
            return this.#deviceBack(runtime, peer)
          }
          off.readers.delete(entry)
          off.readers.add(entry)
          if (answer !== null) return
        }
        if (first) return
        first = entry
      }
      if (!first && !active) peer.off = undefined
    } catch (error) {
      if (check.signal.aborted || peer.off !== off) return
      if (error instanceof OwnerUnavailableError && !error.unconfirmed) off.until = Date.now() + (this.#options.asleepMs ?? ASLEEP_MS)
      else hostWarn("cloud-conversations", "couldn't ask whether another device is back", { stage: "probe", outcome: "failed" })
    } finally {
      if (off.checking === check) off.checking = undefined
    }
  }

  /**
   * A read of another device's conversation while the listing is read again after it missed something (a repair).
   * The repair is the listing catching up, not the Session changing, so the read waits for the list read under way and
   * is judged by what it left: a Session the repaired listing no longer has is refused as changed, and one it couldn't
   * repair (the list read failed, or answered from before what it missed) is refused saying so. Whatever placement the
   * repaired listing names is the one a read asked during it goes to; an answer already given is checked against the
   * reading it was asked of by its caller.
   *
   * It waits for one pass: the one under way, or, when the last ended with the repair still incomplete (it stalled),
   * one it begins, as nothing else reads the list again until the account or the network changes. A link or wake
   * during that pass begins another, which this read doesn't join: a link that keeps dropping would hold it pass after
   * pass, so it's judged by the pass it waited for.
   */
  async #afterRepair(reading: DesktopPeerReading, id: string): Promise<void> {
    if (!reading.repairing) return
    const held = reading.current(id)
    void this.#readList()
    const generation = this.#ownerCheck.generation()
    // Once for the reads that wait on a pass, however many (a transcript's every picture); `#passEnded` says how many.
    let waiting = this.#passWaiters.get(generation)
    if (!waiting) {
      hostLog("cloud-conversations", "reads wait for the account's Threads to be read again", { stage: "repair", outcome: "waiting" })
      this.#passWaiters.set(generation, waiting = [])
    }
    const wait = waiting
    await new Promise<void>(ended => wait.push(ended))
    if (!held) return
    if (reading.repairing) {
      this.#unrepaired.add(id)
      throw new Error(UNREPAIRED_READ)
    }
    if (!reading.current(id)) throw new Error("This Session has changed. Open it again from its Thread.")
  }

  /** A call for a conversation whose device is off: answered from its copy in the account, as every client answers it (`CopyHistory`). */
  async #offCall(entry: Entry, channel: string, args: unknown[], interrupted?: Error): Promise<EncodedValue> {
    if (entry.runtime && !entry.readerClosed && (channel === "mako:live-read" || channel === "mako:live-snapshot")) this.#peers.get(entry.runtime)?.off?.readers.add(entry)
    const key = entry.finOf ? this.finKey(entry.conversationId) : undefined
    if (entry.finOf && !key) throw new Error("This Fin’s Session has changed. Open it again from its Thread.")
    if (peerRead(channel) && this.#reading) await this.#afterRepair(this.#reading, entry.conversationId)
    const row = this.#reading?.current(entry.conversationId)
    const valid = () => !this.#closed && this.#entries.get(entry.conversationId) === entry && (!key || this.finAuthorized(key)) &&
      (!this.#reading || !!entry.runtime && this.#reading.member(entry.runtime.slice(2))) &&
      (!row || !!this.#reading?.authorized(row))
    if (!valid()) throw new Error("This Session has changed. Open it again from its Thread.")
    this.#reading?.checkRefusal(entry.conversationId)
    if (channel === "mako:read-live-file" && row && !hostClient().startsWith(GATEWAY_CLIENT)) {
      const [, path, purpose] = this.#inputs.of(channel).parse(args)
      const file = this.#reading?.output(row, path, undefined, !!purpose)
      if (file) return encodeRuntimeValue(file)
      throw new Error(OFFLINE_FILE)
    }
    const op = hostOperationName(channel)
    if (channel === "mako:live-prompt" && args[5] === "project")
      throw new AdmissionRefusedError("Reconnect the project’s device and reopen the project before sending.")
    const fallback = { op: hostOperations.has(op) ? op : "unknown", stage: "fallback", route: "copy", reason: interrupted ? "interrupted" : "offline" }
    const began = performance.now()
    let answer
    try {
      answer = await this.#copyHistory.call(channel, args, this.#copyCall(entry, interrupted))
    } catch (error) {
      this.#routes.info("saved copy unavailable", { ...fallback, outcome: "failed", elapsedMs: Math.round(performance.now() - began) })
      throw error
    }
    // A repair begun while the copy was read is waited out as before it, then the answer judged by the repaired listing.
    if (row && this.#reading) {
      try {
        await this.#afterRepair(this.#reading, entry.conversationId)
      } catch (error) {
        this.#copyHistory.released(entry.conversationId)
        throw error
      }
    }
    this.#reading?.checkRefusal(entry.conversationId)
    if (!valid()) {
      this.#copyHistory.released(entry.conversationId)
      throw new Error("This Session has changed. Open it again from its Thread.")
    }
    this.#routes.info("saved copy answered", { ...fallback, outcome: "ok", elapsedMs: Math.round(performance.now() - began) })
    return encodeRuntimeValue(answer)
  }

  /**
   * How a conversation of a device that's off is read here: its copy by this Mac's catalog (`HostCatalog.copyPage`),
   * and a message to it kept by the account until that device takes it, under the request's own ID.
   */
  #copyCall(entry: Entry, interrupted?: Error): CopyCall {
    const session = this.#waitingSession(entry)
    const account = this.#account()
    const { waitMessage, editWaiting, unwaitMessage } = account
    const revision = session ? this.#waitingChanges.get(session) : undefined
    const generation = session && this.#list.sessions().get(session)?.generation
    let answer: readonly WaitingMessage[] | undefined
    return {
      conversationId: entry.conversationId,
      where: entry.summary?.elsewhere ?? "Its computer",
      capture: () => this.#copyCapture(entry, interrupted),
      ...!interrupted && session && waitMessage && editWaiting && unwaitMessage && {
        waiting: {
          wait: async (requestId, text) => {
            answer = await waitMessage.call(account, session, requestId, { conversation: journalId(entry.conversationId), text })
            hostLog("cloud-conversations", "a message waits in the account for another device that's off", { op: "host.live-prompt", stage: "receipt", outcome: "waiting" })
          },
          edit: async (requestId, expectedText, text) => {
            answer = await editWaiting.call(account, session, requestId, expectedText, text)
          },
          remove: async (requestId) => {
            answer = await unwaitMessage.call(account, session, requestId)
          },
        },
      },
      retold: () => {
        if (!answer || !session || this.#waitingSession(entry) !== session ||
            this.#list.sessions().get(session)?.generation !== generation || this.#waitingChanges.get(session) !== revision) return
        this.#waitingReplies.set(entry, { revision: (revision ?? 0) + 1, messages: answer })
        this.#retold(entry)
      },
    }
  }

  /** A compact roster or a reading copy alone never authorizes a write. */
  #waitingSession(entry: Entry): string | undefined {
    const runtime = entry.runtime
    const session = entry.summary?.sessionId
    if (!runtime || !session || entry.finOf || !this.#accountId || this.#closed ||
        (this.#reading && !this.#reading.member(runtime.slice(2))) ||
        this.#entries.get(entry.conversationId) !== entry || this.#peers.get(runtime)?.direct === "removed") return
    const row = this.#list.sessions().get(session)
    if (row?.runsOn.kind === "device" && `d-${row.runsOn.deviceId}` === runtime && this.#views.id(row) === entry.conversationId &&
        row.thread === entry.summary?.threadId && !row.move && row.state !== "moving" &&
        (!row.continued || row.continued.phase === "failed") && !this.#list.archived().has(row.thread)) return session
  }

  /** A listed queue is usable even before its device has saved the first page of history. */
  async #copyCapture(entry: Entry, interrupted?: Error): Promise<CopyCapture | null> {
    if (!entry.runtime) return null
    const session = this.#waitingSession(entry)
    const account = this.#account()
    const revision = session ? this.#waitingChanges.get(session) ?? 0 : 0
    const reply = this.#waitingReplies.get(entry)
    const conversation: CopyConversation = {
      conversationId: entry.conversationId, harness: entry.harness, createdAt: entry.createdAt,
      waiting: session ? (reply?.revision === revision ? reply.messages : this.#list.waiting(session))
        .filter(message => message.session === session && message.conversation === journalId(entry.conversationId))
        .map(message => ({ ...message, conversation: entry.conversationId })) : [],
      waitingChanges: revision,
      ...entry.summary && { listed: this.#overview(entry.summary) },
    }
    const reading = this.#reading
    const row = reading?.current(entry.conversationId)
    if (reading && row) {
      const changed = () => new Error("This Session has changed. Open it again from its Thread.")
      // A repair begun since the call waited one out is waited out too, and the row judged by what it left.
      await this.#afterRepair(reading, entry.conversationId)
      if (!reading.authorized(row)) throw changed()
      if (row.branch && conversation.listed) {
        const roster = this.#finIndex.children(row, child => reading.authorized(child) && !reading.denied(child.conversation))
        conversation.listed = { ...conversation.listed, ...roster }
      }
      const repairs = reading.repairs
      let captured = await reading.capture(row, conversation, hostClient(), !!interrupted)
      // No copy is read while the listing is repaired (the window holds every reading until it is). One that began
      // during this read is waited out, and the copy read for the reading the repaired listing has, as a read asked now
      // would be.
      const repaired = !captured && reading.repairs !== repairs
      await this.#afterRepair(reading, entry.conversationId)
      // The same reading, relisted or repaired meanwhile, still answers with its copy; another placement doesn't.
      if (!reading.authorized(row)) throw changed()
      if (repaired) {
        captured = await reading.capture(reading.current(entry.conversationId)!, conversation, hostClient(), !!interrupted)
        await this.#afterRepair(reading, entry.conversationId)
        if (!reading.authorized(row)) throw changed()
      }
      if (captured) {
        this.#selected.release(entry)
        return captured
      }
    }
    if (interrupted) throw interrupted
    if (entry.finOf?.finOf && !row?.rosterOnly) throw new Error(copyRefusals.none(entry.summary?.elsewhere ?? "Its computer"))
    const { nativeId, harness, runtime } = entry
    const device = runtime.slice("d-".length)
    const off = this.#peers.get(runtime)?.off
    const enrollment = account.sessionEnrollment?.()
    const owner = this.#accountId
    const listed = session && this.#list.sessions().get(session)
    const binding = owner && enrollment && listed && listed.nativeId === nativeId && listed.harness === harness && nativeId
      ? displayBinding(owner, device, listed) : undefined
    const client = hostClient()
    // A relist may replace the row in place. Compare placement, enrollment and the
    // actual outage across a network read.
    const current = () => {
      const now = session && this.#list.sessions().get(session)
      return !!(owner && binding && now && this.#accountId === owner && account.sessionEnrollment?.() === enrollment &&
        this.#waitingSession(entry) === session && this.#peers.get(runtime)?.off === off &&
        (!reading || this.#continuable && (!row || reading.refusable(row) && !reading.denied(entry.conversationId))) &&
        displayBinding(owner, device, now).tag === binding.tag)
    }
    const minimum = binding && this.#selected.minimum(entry, client, binding)
    const scope = binding && enrollment && createHash("sha256").update(enrollment).update(binding.tag).digest("hex")
    const source: CopySource = { page: async (before, limit) => {
      const copies = this.#options.copies
      if (row?.rosterOnly || !copies || !nativeId || (this.#reading && !this.#continuable)) return null
      if (binding && !current()) throw new Error("This Session has changed. Open it again from its Thread.")
      const demand = scope ? { scope, minimum: before === undefined ? minimum : undefined } : undefined
      const page = await copies.page(device, harness, nativeId, before, limit, demand)
      const drawn = page?.header.display
      if (binding && (!current() || (drawn ? drawn.tag !== binding.tag || drawn.session !== binding.session :
          demand?.minimum && page && (page.through ?? 0) >= demand.minimum)))
        throw new Error("This Session has changed. Open it again from its Thread.")
      return page?.header.harness === harness && page.header.nativeId === nativeId ? page : null
    } }
    const page = await source.page(undefined, COPY_PAGE)
    if (binding && off && account.watchDisplay && current() && !client.startsWith(GATEWAY_CLIENT) && !row?.rosterOnly && this.#options.copies) {
      this.#selected.read(entry, {
        binding, current, watch: account.watchDisplay, through: page?.through ?? 0,
        changed: () => this.#options.emit(encodeRuntimeEvent({ type: "live-listed", summaries: [], copyChanged: entry.conversationId })),
      }, minimum)
    }
    if (this.#entries.get(entry.conversationId) !== entry || session !== this.#waitingSession(entry))
      throw new Error("This Session has changed. Open it again from its Thread.")
    if (!page && !entry.finOf && !(session && account.waitMessage && account.editWaiting && account.unwaitMessage)) {
      if (this.#reading) throw new Error(copyRefusals.none(entry.summary?.elsewhere ?? "Its computer"))
      return null
    }
    const snapshot = copySnapshot(conversation, page ? copyThreadPage(page, `copy:${entry.conversationId}`) : null)
    // Waiting messages and entries can change under the same timestamp. Bind the whole head
    // to this display version and recheck the original outage on a subsequent capture.
    const proof: CopyCapture["proof"] = scope && off && !interrupted && !client.startsWith(GATEWAY_CLIENT) && page?.header.display && page.through !== undefined
      ? {
          client, current, version: `${scope}:${page.through}`,
          sameHead: other => isDeepStrictEqual(snapshot, other),
          digest: () => createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
        }
      : undefined
    return { snapshot, source, proof }
  }

  /** Another device changed a Session's waiting messages: a window reading one of its conversations from its copy reads it again. */
  #retoldWaiting(session: string): void {
    const row = this.#list.sessions().get(session)
    const entry = row && this.#entries.get(this.#views.id(row))
    if (!entry || entry.summary?.sessionId !== session) return
    this.#waitingReplies.delete(entry)
    if (entry.runtime && (this.#peers.get(entry.runtime)?.off?.until ?? 0) > Date.now()) this.#retold(entry)
    else this.#waitingChanges.set(session, (this.#waitingChanges.get(session) ?? 0) + 1)
  }

  /** Windows read a conversation of a device that's off again: its waiting messages changed. */
  #retold(entry: Entry): void {
    const session = entry.summary?.sessionId
    if (session) this.#waitingChanges.set(session, (this.#waitingChanges.get(session) ?? 0) + 1)
    if (entry.summary) this.#publishListings([entry.summary])
  }

  /** A fresh listing also restores claims removed from the account before this host stopped. */
  #takeWaiting(changed?: ReadonlySet<string>): void {
    if (!this.#options.takeWaiting || !this.#options.account()?.claimWaiting || !this.#device || !this.#accountId || this.#closed) return
    const here = (session: string) => (!changed || changed.has(session)) && this.#takesHere(session)
    // Keep only IDs and Sessions in memory. A long-lived desk must not keep expired input alive.
    if (!changed || this.#reloadIntake || [...this.#unsettled].some(([id, session]) => changed.has(session) && !this.#taking.has(id))) {
      const pending = this.#intake.pending({ account: this.#accountId, device: this.#device })
      this.#reloadIntake = false
      this.#unsettled.clear()
      for (const record of pending) {
        this.#unsettled.set(record.message.id, record.message.session)
        if (here(record.message.session)) this.#claimAndTake(record.message, record)
      }
    }
    for (const [id, item] of this.#deferred) {
      if ((!changed || changed.has(item.session)) && !this.#list.waiting(item.session).some(message => message.id === id)) this.#deferred.delete(id)
    }
    for (const [session, messages] of this.#list.allWaiting()) {
      if (here(session)) for (const message of messages) {
        if (!this.#unsettled.has(message.id) && !this.#deferred.has(message.id)) this.#claimAndTake(message)
      }
    }
  }

  #resetDeferred(): void {
    clearImmediate(this.#resume)
    this.#resume = undefined
    this.#available = 0
    this.#deferred.clear()
  }

  /** Coalesce settlements in one turn. Only requests refused locally before a claim can use a released slot. */
  #room(count: number): void {
    if (this.#closed || !this.#deferred.size) return
    this.#available += count
    this.#resume ??= setImmediate(() => {
      this.#resume = undefined
      let slots = this.#available
      this.#available = 0
      // A large message may still exceed the byte limit and put itself at the back of the queue.
      let remaining = this.#deferred.size
      for (const [id, item] of this.#deferred) {
        if (!remaining--) break
        this.#deferred.delete(id)
        const row = this.#list.sessions().get(item.session)
        if (!this.#list.known || !this.#takesHere(item.session) || row?.thread !== item.thread || row.generation !== item.generation) continue
        const message = this.#list.waiting(item.session).find(queued => queued.id === id)
        if (!message || this.#unsettled.has(id)) continue
        this.#claimAndTake(message)
        if (--slots === 0) break
      }
    })
  }

  #takesHere(session: string): boolean {
    const row = this.#list.sessions().get(session)
    return row?.runsOn.kind === "device" && row.runsOn.deviceId === this.#device && !row.move && row.state !== "moving" &&
      !this.#list.archived().has(row.thread) && (!row.continued || row.continued.phase === "failed")
  }

  /** An outstanding claim authorizes a receipt check alone, even if an older list still shows it waiting. */
  #claimAndTake(message: WaitingMessage, recovery?: PendingIntake): void {
    const take = this.#options.takeWaiting
    const account = this.#options.account()
    if (!take || !account?.claimWaiting || !this.#device || !this.#accountId || this.#taking.has(message.id)) return
    const listed = this.#list.sessions().get(message.session)
    if (!listed || listed.conversation !== message.conversation ||
        (recovery && (recovery.thread !== listed.thread || recovery.generation !== listed.generation))) return
    const source = { account: this.#accountId, device: this.#device }
    const attempt = { relisted: false }
    this.#taking.set(message.id, attempt)
    const current = () => !this.#closed && this.#taking.get(message.id) === attempt &&
      this.#device === source.device && this.#accountId === source.account
    const owns = () => {
      const row = this.#list.sessions().get(message.session)
      return current() && this.#takesHere(message.session) && row?.conversation === message.conversation &&
        row.thread === listed.thread && row.generation === listed.generation
    }
    const fields = { op: "host.live-prompt", stage: "receipt", outcome: "unconfirmed" }
    let held = recovery
    const settle = () => {
      if (!held) return
      if (this.#intake.settle(source, held)) this.#room(1)
      this.#unsettled.delete(message.id)
      held = undefined
    }
    const claim = async () => {
      if (held || !owns()) return false
      const queued = this.#list.waiting(message.session).find(item => item.id === message.id)
      if (!queued || queued.from !== message.from || queued.at !== message.at || !sameWaiting(queued, message)) return false
      try {
        held = this.#intake.begin(source, listed.thread, listed.generation, message)
      } catch (error) {
        if (!(error instanceof IntakeFull)) throw error
        this.#deferred.set(message.id, { session: message.session, thread: listed.thread, generation: listed.generation })
        return false
      }
      this.#unsettled.set(message.id, message.session)
      const claimed = await account.claimWaiting!(message.session, message.id)
      if (!current()) return false
      if (!claimed.granted) {
        settle()
        return false
      }
      const latest = this.#list.waiting(message.session).find(item => item.id === message.id)
      if (!owns() || (latest && (latest.from !== message.from || latest.at !== message.at || !sameWaiting(latest, message))))
        throw new Error("The waiting message or its owner changed during the claim.")
      return true
    }
    void take(message, claim, { recovering: !!recovery, current: owns, thread: listed.thread, generation: listed.generation })
      .then(outcome => {
        if (!current()) return
        if (outcome === "taken" || outcome === "recorded") settle()
        else if (outcome === "later") this.#takeLater()
      })
      .catch(() => {
        if (!current()) return
        hostWarn("cloud-conversations", "a waiting message needs a receipt before it can be settled", fields)
        if (held && !recovery) attempt.relisted = true
      })
      .finally(() => {
        if (!current()) return
        this.#taking.delete(message.id)
        if (attempt.relisted && held && !recovery && this.#takesHere(message.session)) this.#claimAndTake(message, held)
      })
  }

  #takeLater(): void {
    if (this.#takeAgain || this.#closed) return
    this.#takeAgain = setTimeout(() => {
      this.#takeAgain = undefined
      this.#takeWaiting()
    }, TAKE_AGAIN_MS)
    this.#takeAgain.unref?.()
  }

  /**
   * Has another device open a session its harness keeps, one a terminal or another app runs, as the conversation the
   * list named: its capture there is kept by path and ID, so two devices opening it at once open one conversation, and
   * one opened since answers as it stands. Once open it's listed as a conversation and called like one.
   */
  #captureListed(entry: Entry, path: string): Promise<void> {
    const id = entry.conversationId
    const known = this.#capturing.get(id)
    if (known) return known
    const capturing = this.#capture(entry, path)
    this.#capturing.set(id, capturing)
    // One that failed (its device asleep, say) is asked again by the next open.
    capturing.catch(() => {
      if (this.#capturing.get(id) === capturing) this.#capturing.delete(id)
    })
    return capturing
  }

  async #capture(entry: Entry, path: string): Promise<void> {
    await this.#call(entry, "mako:live-capture", [entry.conversationId, path])
    if (entry.capture === path) delete entry.capture
    hostLog("cloud-conversations", "a session another device's harness keeps was opened there", { op: "host.live-start", target: "device", stage: "start", outcome: "ok" })
  }

  /**
   * The cloud Thread a Session of this Mac's store runs on, when it runs on one this Mac follows: a `+` tab made in a
   * Thread that moved there. Undefined for a Session that runs here, or in transit (refused where it would start). On
   * its way back, asked again once the return settles, as any call for the Thread waits for it (`#current`).
   */
  async #awayThread(session: SessionId): Promise<{ threads: AwayThreads; sibling: Entry; session: SessionId } | undefined> {
    for (;;) {
      const threads = this.#options.threads?.()
      const execution = threads?.execution(session)
      if (!threads || execution?.state !== "elsewhere" || execution.owner.kind !== "cloud") return undefined
      await this.start()
      const runtime = execution.owner.runtime
      const sibling = [...this.#entries.values()].find((entry) => cloudRuntimeOf(entry.threadId) === runtime)
      if (!sibling) throw new Error(localWords("This Thread runs in the cloud, but this Mac no longer follows it there, so it can't start a conversation in it."))
      const returning = this.#options.returning?.(sibling.threadId)
      if (!returning) return { threads, sibling, session }
      await returning
    }
  }

  /**
   * A `+` tab's first send in a Thread that moved to the cloud: the conversation starts on the Thread's machine, in
   * the Session the tab made here, which the machine's store takes under the same ID, so the two stores name it alike
   * and the way back brings it here. Each step is kept by its ID, so a start repeated after a lost answer or a host
   * that stopped finds what the first did: followed here first, then the Session made there, the conversation
   * started there, and recorded in this Mac's store last.
   */
  async #startAway(away: { threads: AwayThreads; sibling: Entry; session: SessionId }, harness: string, cwd: string, options: LiveStartOptions): Promise<EncodedValue> {
    const { threads, sibling, session } = away
    // A tab of a Thread in the cloud runs on its machine; one of another device's Thread runs on that device.
    if (!sibling.runtime) this.#cloudTakes(harness)
    const placed = threads.sessionPlacement(session)
    if (!placed) throw new Error("That tab's Session isn't in a Thread any more.")
    let entry = this.#entries.get(options.conversationId)
    if (!entry) {
      if (this.#options.returning?.(sibling.threadId)) throw new Error(localWords("This Thread is on its way back to this Mac; open a new tab once it's here."))
      entry = { conversationId: options.conversationId, threadId: sibling.threadId, harness, repository: sibling.repository, createdAt: Date.now(), created: true, seq: sibling.seq }
      this.#entries.set(entry.conversationId, entry)
      await this.#save()
    }
    this.#follow(entry)
    await this.#call(entry, "mako:thread-create-session", [namedUuid(`mako cloud tab\0${session}`), placed.thread, session])
    // In the Thread's checkout there, where its other conversations work.
    const folder = sibling.summary?.session.cwd || cwd
    const start: LiveStartOptions = { ...options, session }
    for (const key of ["cloud", "worktree", "worktreeStart", "threadPath"] as const) delete start[key]
    const value = await this.#call(entry, "mako:live-start", [harness, folder, start])
    const started = LiveSummarySchema.parse(decodeRuntimeValue(value))
    entry.summary = summaryOf(started)
    this.#saveSoon()
    threads.adoptElsewhere({ operationId: namedUuid(`mako cloud tab\0${session}\0${entry.conversationId}`), conversationId: entry.conversationId, session, actor: threads.person() })
    hostLog("cloud-conversations", "a new tab of a Thread in the cloud started on its machine", { op: "host.live-start", target: "cloud", stage: "start", outcome: "ok" })
    return encodeRuntimeValue({ ...started, elsewhere: CLOUD_FOLDER_WHERE })
  }

  /**
   * A new Thread the person started here to run on another of the account's devices (`LiveStartOptions.device`): that
   * device finds its checkout of the folder's Git remote or clones it (`mako:place-checkout`), then starts it there
   * as its own windows' starts go, in a worktree of it when the composer asked for one. From then on it's that device's
   * conversation, followed here as one the account's list names is (`runtime`), so its batches arrive as it starts.
   * Nothing of it is remembered here: the device lists it to the account, and the list says it again from there.
   * Each step is the device's own and settled by the conversation's ID, so a start repeated after a lost answer finds
   * the checkout and the conversation the first made.
   */
  async #startOn(device: string, harness: string, folder: string, options: LiveStartOptions): Promise<EncodedValue> {
    await this.start()
    if (device === this.#device) throw new Error(localWords("That's this Mac: start it here."))
    // A device that runs nothing the list names yet (a machine just joined) is named from the account's devices.
    if (!this.#deviceNames.has(device)) for (const known of (await this.#options.account()?.devices?.().catch(() => undefined))?.devices ?? []) this.#heardDevice(known)
    const name = this.#deviceNames.get(device) ?? "That device"
    const kind = this.#deviceKinds.get(device)
    const runtime = `d-${device}`
    const id = options.conversationId
    const how = { conversationId: id, runtime, correlationId: safeCorrelation(hostCorrelation()) ?? randomUUID() }
    const stream = sessionStream(runtime, id)
    const began = performance.now()
    let checkout
    try {
      if (options.listedProject) {
        // Already there. Its project root can be a folder of repositories, or have no Git remote at all.
        await this.projectDevice({ source: options.listedProject, folder }, device)
        checkout = { folder }
      } else {
        // Its checkout of the folder's repository, or its own folder of the project of several, either found there or
        // cloned there whole; never into a folder that's there.
        const source: FolderSource = await this.#options.folderSource?.(folder) ?? { kind: "none", why: "not-git" }
        const members = cloneableMembers(source)
        const identity = members && await this.#options.projectIdentity?.(folder).catch(() => undefined)
        const input: PlaceCheckoutInput | undefined = source.kind === "repository" ? unclonableLine(name, source) ? undefined : { remote: source.remote }
          : source.kind === "project" && members ? { project: { name: source.name, members, ...identity && { identity } } } : undefined
        if (!input) throw new Error(unclonableLine(name, source) ?? `${name} can't clone this folder.`)
        try {
          checkout = PlaceCheckoutSchema.parse(decodeRuntimeValue(await this.#callThread(stream, "mako:place-checkout", [input], how)))
        } catch (error) {
          // A device on a build before projects of several repositories could be set up refuses the input itself.
          if ("project" in input && !(error instanceof OwnerUnavailableError) && /invalid|expected|input/i.test(errorMessage({ error })))
            throw new Error(`${name} needs Mako's update before it can set up a project of several repositories. Update Mako there, then start it again.`, { cause: error })
          throw error
        }
      }
    } catch (error) {
      if (error instanceof OwnerUnavailableError) throw new Error(`${name} is asleep or off, so the Thread didn't start there. Start it here or on another place.`, { cause: error })
      throw error
    }
    if ("refused" in checkout) {
      this.#routes.warn("checkout refused", { op: "host.place-checkout", stage: "start", target: "device", outcome: "refused", correlationId: how.correlationId })
      throw new Error(checkout.refused)
    }
    // Followed from before its start, so the batches it sends as it starts come here; a list read meanwhile that
    // doesn't name it yet leaves it (`#startedOn`).
    const entry: Entry = { conversationId: id, threadId: stream, harness, createdAt: Date.now(), created: true, seq: 0, listed: true, runtime }
    this.#entries.set(id, entry)
    this.#startedOn.set(id, Date.now())
    this.#follow(entry)
    // The device's own start, in its folder: nothing of this Mac's Thread store, worktree choice or cloud goes with it.
    const start: LiveStartOptions = { ...options }
    for (const key of ["cloud", "device", "listedProject", "session", "threadPath", "worktreeStart"] as const) delete start[key]
    let value: EncodedValue
    try {
      value = await this.#callThread(stream, "mako:live-start", [harness, checkout.folder, start], how)
    } catch (error) {
      if (this.#entries.get(id) === entry) this.#forgetStarted(entry)
      throw error
    }
    const started = LiveSummarySchema.parse(decodeRuntimeValue(value))
    const answer = { ...started, elsewhere: name, ...(kind && { elsewhereKind: kind }) }
    // The listing and then a newer batch can both beat the start reply. Keep the account's
    // title and project on the receipt, and never roll the followed Session back to that receipt.
    const held = this.#entries.get(id) === entry ? entry.summary : undefined
    const listed = held?.accountListed && held.threadId === started.threadId && held.sessionId === started.sessionId &&
      held.session.id === started.session.id ? held : undefined
    if (listed) {
      answer.accountListed = true
      answer.rail = listed.rail
      if (listed.threadTitle) answer.threadTitle = listed.threadTitle
    }
    if (!listed || !olderLiveVersion(started, listed)) entry.summary = summaryOf(answer)
    hostLog("cloud-conversations", "a new Thread started on another device", { op: "host.live-start", target: "device", stage: "start", outcome: "ok", correlationId: how.correlationId, elapsedMs: Math.round(performance.now() - began) })
    return encodeRuntimeValue(answer)
  }

  /** Start with the verified list already here. Saved rail rows and a partial restore never authorize Git. */
  watchRecentProjects(scheduler: RecentProjects): () => void {
    this.#recent?.clear()
    this.#recent = scheduler
    this.#recentRows()
    return () => {
      if (this.#recent !== scheduler) return
      this.#recent = undefined
      scheduler.clear()
    }
  }

  #suspendProjects(): void {
    this.#awaitingRoster = true
    this.#projectEvents = undefined
    this.#recent?.clear()
  }

  #recentRows(rows?: Iterable<ListedSession>, only?: ReadonlySet<string>): void {
    if (!this.#recent) return
    const account = this.#accountId
    const device = this.#device
    const reading = this.#reading
    if (this.#closed || this.#awaitingRoster || !account || !device ||
        !reading?.sameProfile(account, device)) return this.#recent.clear()
    const eligible: ListedSession[] = []
    for (const row of rows ?? this.#list.sessions().values()) {
      if (!row.project || row.runsOn.kind !== "device" || row.runsOn.deviceId === device ||
          this.#list.sessions().get(row.session) !== row || this.#list.quietSince(row.runsOn.deviceId)) continue
      const id = this.#views.id(row)
      const owner = reading.current(id)
      const source = this.#entries.get(id)?.summary?.rail?.source
      if (owner?.online && owner.session === row.session && source?.session === row.session &&
          source.thread === row.thread && source.generation === row.generation && source.account === account &&
          source.device === row.runsOn.deviceId && source.conversation === row.conversation) eligible.push(row)
    }
    // The refusal store lives on disk. Consult it only for the chosen source, never for every row on a relist.
    this.#recent.update(eligible, account, device, only, ({ source }) => {
      const row = this.#list.sessions().get(source.session)
      if (!row) return false
      const id = this.#views.id(row)
      const owner = reading.current(id)
      return !!owner && owner.session === source.session && owner.generation === source.generation && owner.online &&
        owner.device === source.device && owner.thread === source.thread && owner.account === source.account &&
        reading.authorized(owner) && !reading.denied(id)
    })
  }

  /** The local device, while the account still lists this project on the chosen owner. */
  async projectDevice({ source, folder }: ProjectRequest, device = source.device): Promise<string> {
    const account = this.#options.account()
    const current = await account?.id()
    const row = this.#list.sessions().get(source.session)
    if (hostClient().startsWith("gateway:") || this.#closed || !this.#device || device === this.#device || !current || current !== source.account || current !== this.#accountId || this.#options.account() !== account ||
        source.device !== device || row?.runsOn.kind !== "device" || row.runsOn.deviceId !== device ||
        row.thread !== source.thread || row.conversation !== source.conversation || row.generation !== source.generation ||
        row.project?.folder !== folder || row.state === "moving" || row.move || this.#list.quietSince(device) ||
        !this.#entries.get(this.#views.id(row))?.summary?.rail?.source || (this.#reading && !this.#reading.member(device))) {
      this.#workspaceSkip("listing", "project-changed")
      throw new Error("The project or its device changed. Reopen the project and choose where to start.")
    }
    this.#reading?.checkRefusal(this.#views.id(row))
    return this.#device
  }

  /** A start on another device that failed: no longer followed, and gone from the windows that heard its batches. */
  #forgetStarted(entry: Entry): void {
    this.#entries.delete(entry.conversationId)
    this.#startedOn.delete(entry.conversationId)
    this.#following.get(entry.threadId)?.subscription?.close()
  }

  /**
   * A fork of a cloud conversation, made on its machine. In a Thread that moved there from this Mac, it goes into a
   * new Session beside its parent's, under the ID the machine's store gave it, recorded here too, so the way back
   * brings it home; a fork that would leave the Thread or its checkout waits until the Thread is back.
   */
  async #fork(entry: Entry, args: unknown[]): Promise<EncodedValue> {
    const input = ForkInputSchema.parse(args[1])
    const threads = this.#options.threads?.()
    const placed = threads?.journalPlacement(entry.conversationId)
    if (placed) {
      if (input.thread === "new") throw new Error(localWords("A conversation in the cloud forks within its Thread there. Fork it into a new Thread once it's back on this Mac."))
      if (input.worktree || input.move) throw new Error(localWords("A conversation in the cloud works in its machine's checkout. Fork it into a worktree once it's back on this Mac."))
      if (!this.#entries.has(input.id) && this.#options.returning?.(entry.threadId)) throw new Error(localWords("This Thread is on its way back to this Mac; fork it once it's here."))
    }
    // A fork of a Thread from this Mac goes into a Session named here, from the fork's own ID: a repeat names the same,
    // and no machine's randomness decides it (copies of one snapshot once drew the same IDs).
    const named = placed ? SessionIdSchema.parse(input.session ?? namedUuid(`mako cloud fork session\0${input.id}`)) : undefined
    const value = await this.#call(entry, "mako:live-fork", named ? [args[0], { ...input, session: named }] : args)
    const decoded = decodeRuntimeValue(value)
    const fork = ForkAnswerSchema.parse(decoded)
    if (fork.session.id !== input.id || fork.session.harness !== input.provider) throw new Error("The cloud machine returned a different fork")
    // Filed here first, as the machine filed it, and only then followed as one of the Thread's: a fork this Mac
    // follows but whose Session it doesn't have would be left in the cloud when the Thread comes back.
    if (placed && threads) {
      if (!fork.sessionId) throw new Error("The cloud machine didn't say which Session the fork went into")
      const session = SessionIdSchema.parse(fork.sessionId)
      const known = session === named ? undefined : threads.sessionPlacement(session)
      if (known && known.thread === placed.thread) {
        // A machine on an older image names the fork's Session itself, and once named one of the Thread's own (its
        // parent's, 2026-10-23): filed the same here, so both stores agree and it comes back with the Thread, and said.
        hostWarn("cloud-conversations", "a fork in the cloud went into a Session its Thread already had; filed the same here", { stage: "fork", outcome: "existing", sameAsParent: session === placed.session })
        threads.adoptElsewhere({ operationId: namedUuid(`mako cloud fork\0${input.id}`), conversationId: input.id, session, actor: threads.person() })
      } else {
        if (session !== named) hostWarn("cloud-conversations", "the cloud machine named a fork's Session itself, as an older host does", { stage: "fork", outcome: "legacy" })
        threads.adoptElsewhere({ operationId: namedUuid(`mako cloud fork\0${input.id}`), conversationId: input.id, forkOf: entry.conversationId, forkSession: session, actor: threads.person() })
        hostLog("cloud-conversations", "a conversation in the cloud forked on its machine", { stage: "fork", outcome: "ok" })
      }
    }
    if (!this.#entries.has(input.id)) {
      const forked: Entry = { conversationId: input.id, threadId: entry.threadId, harness: input.provider, repository: entry.repository, createdAt: Date.now(), created: true, seq: entry.seq }
      const summary = LiveSummarySchema.safeParse(decoded)
      if (summary.success) forked.summary = summaryOf(summary.data)
      this.#entries.set(forked.conversationId, forked)
      await this.#save()
    }
    return encodeRuntimeValue({ ...LooseObjectSchema.parse(decoded), elsewhere: CLOUD_FOLDER_WHERE })
  }

  /**
   * After a sleep or a network change: a connection that went quiet ends now, and each Thread is followed again at
   * once from the last event relayed, so what the machine did meanwhile arrives as soon as the network is back.
   */
  wake(): void {
    this.#wakes += 1
    this.#wokeAt = performance.now()
    this.#lookups = new WeakMap()
    this.#session?.session.wake()
    for (const resume of this.#pauses) resume()
    this.#gatewayBack("wake")
  }

  /**
   * Since when this Mac waits to hear its account before it runs a turn of a Session of its own begun before then
   * (`OwnerCheck`); undefined when it needn't. A turn about to run (`turn`) while the account's link is down begins a
   * check, and the link is tried at once: a network that came back without this Mac sleeping ends no away it can see,
   * and the link's backoff may not try again for half a minute, while the account may have continued the Session in
   * the cloud meanwhile. The link opening is heard as any (`linked`); one that can't open gives the check up, as an
   * offline Mac works on.
   */
  ownerCheck(turn = false): number | undefined {
    const account = this.#options.account()
    if (turn && this.#ownerCheck.waiting() === undefined && this.#list.known && account?.reachAccount && account.accountHeard?.() === false) {
      this.#ownerCheck.away("unheard")
      this.#ownerCheck.asking()
      void account.reachAccount().then((reached) => {
        hostLog("owner-check", reached ? "the account's link opened when tried for a turn" : "the account's link couldn't open when tried for a turn", { reached })
        if (!reached) this.#ownerCheck.unreached()
      })
    }
    const waiting = this.#ownerCheck.waiting()
    if (turn && waiting !== undefined) account?.checkAccountWaiting?.()
    return waiting
  }

  /** A side-effect-free reading for the account link's adaptive probe. */
  waitingForAccount(): boolean {
    return this.#ownerCheck.waiting() !== undefined
  }

  /**
   * Stops following, and writes what a save waiting out `SAVE_MS` held: dropped, a host that stopped within a second
   * of relaying a batch followed it from an older event on its restart, and listed a conversation it hadn't saved yet
   * as none (test-cloud-conversations, on loaded CI runners). Resolves once the file is written.
   */
  dispose(): Promise<void> {
    this.#closed = true
    this.#selected.close()
    this.#writes.close()
    clearTimeout(this.#listFailure?.wait?.timer)
    this.#suspendProjects()
    this.#recent = undefined
    this.#intake.dispose()
    this.#resetDeferred()
    for (const { timer } of this.#expanded.values()) clearTimeout(timer)
    this.#expanded.clear()
    this.#projects?.signal().removeEventListener("abort", this.#projectChanged)
    this.#copies?.close()
    this.#reading?.close()
    this.#ownerCheck.close()
    this.#options.account()?.checkAccountWaiting?.()
    this.#forgetPeers()
    clearTimeout(this.#takeAgain)
    clearTimeout(this.#nativeLook)
    this.#unlisten?.()
    this.#unanswered?.()
    this.#unrequested?.()
    this.#unstalled?.()
    for (const resume of this.#pauses) resume()
    const held = this.#saving !== undefined
    clearTimeout(this.#saving)
    this.#saving = undefined
    for (const prepared of this.#prepared.values()) clearTimeout(prepared.watching)
    this.#prepared.clear()
    this.#preparing.clear()
    for (const follow of this.#following.values()) follow.subscription?.close()
    for (const { timer } of this.#changes.values()) clearTimeout(timer)
    this.#changes.clear()
    void this.#previews.close()
    void this.#devicePreviews.close()
    this.#following.clear()
    this.controlPreviews.close()
    this.#session?.session.close()
    this.#session = undefined
    const written = held ? this.#save() : this.#writing
    // The answers on their way are on disk before it's stopped, so a start right after sends them again.
    return Promise.all([written.catch(() => hostWarn("cloud-conversations", "couldn't remember the cloud conversations", { stage: "save", outcome: "failed" })), this.#kept.written()]).then(() => undefined)
  }

  /**
   * The person is writing a new cloud conversation's first message in `folder`, for `composingMs` so far: its Thread
   * is made ahead, one per repository, and its machine starts and clones while they write. Asked again as they go
   * on, which keeps the machine running. The first message takes the Thread up (`#start`); one left too long is the
   * cloud's to end, and the next ask makes another. After a few in a row went unused, it waits for more writing.
   * With `launch`, once the machine is ready, the conversation is started there too, its harness running before the
   * message comes (`#startAhead`).
   */
  async prepare(folder: string, composingMs: number, composed?: CloudPrepareLaunch): Promise<CloudPrepareOutcome> {
    if (this.#closed) return "none"
    const checking = Symbol()
    this.#preparing.set(folder, checking)
    try {
      return await this.#prepare(folder, composingMs, composed, checking)
    } finally {
      if (this.#preparing.get(folder) === checking) this.#preparing.delete(folder)
    }
  }

  async #prepare(folder: string, composingMs: number, composed: CloudPrepareLaunch | undefined, checking: symbol): Promise<CloudPrepareOutcome> {
    // A harness a machine doesn't run isn't started ahead: the send refuses it (`#cloudTakes`).
    const placement = composed && this.#options.harnessCloud?.of(composed.harness)
    const launch = placement && !runsInCloud(placement) ? undefined : composed
    await this.start()
    const account = this.#options.account()
    const owner = await preparationOwner(account)
    if (!account || !owner) return "none"
    const repository = await this.#options.repositoryOf(folder).catch(() => undefined)
    if (!repository || this.#preparing.get(folder) !== checking) return "none"
    const key = repositoryKey(repository)
    if (!this.#fresh(key) && (this.#unused.get(key) ?? 0) >= UNUSED_BEFORE_WARY && composingMs < WARY_COMPOSING_MS) return "later"
    let revision: string | void
    try {
      revision = await this.#carried(folder, "a cloud Thread made ahead", repository)
    } catch {
      return "none"
    }
    if (owner !== await preparationOwner(this.#options.account()) || this.#preparing.get(folder) !== checking) return "none"
    let prepared = this.#fresh(key)
    if (prepared && (prepared.revision !== revision || prepared.owner !== owner)) {
      this.#discard(key)
      prepared = undefined
    }
    if (!prepared) {
      prepared = { revision, owner, threadId: newThreadId(), repository, since: Date.now(), askedAt: Date.now(), ready: false, made: false }
      this.#prepared.set(key, prepared)
      hostLog("cloud-conversations", "making a cloud Thread ahead of its first message", { stage: "prepare", outcome: "pending" })
      this.#options.turnOnChanged?.()
    }
    prepared.launch = launch
    try {
      await this.#askPrepared(account, prepared, launch)
    } catch {
      // Never made: the next ask starts afresh. Made already, it stays for its next ask or its first message.
      if (!prepared.made && this.#prepared.get(key) === prepared) this.#discard(key)
      hostWarn("cloud-conversations", "a cloud Thread wasn't made ahead", { stage: "prepare", outcome: "failed" })
      return "none"
    }
    if (this.#prepared.get(key) !== prepared) return "none"
    if (prepared.ready && prepared.launch) void this.#startAhead(prepared, prepared.launch)
    else if (prepared.launch) this.#watchReady(prepared)
    return prepared.ready ? "ready" : "preparing"
  }

  #askPrepared(account: CloudAccount, prepared: Prepared, launch?: CloudPrepareLaunch): Promise<void> {
    if (prepared.asking) return prepared.asking
    prepared.askedAt = Date.now()
    const making: CloudThreadMaking = { prepare: true }
    if (launch) making.harness = launch.harness
    prepared.asking = account.createThread(prepared.threadId, prepared.repository, making).then(({ ready, ended }) => {
      prepared.made = !ended
      const changed = prepared.ready !== ready
      prepared.ready = ready
      const key = repositoryKey(prepared.repository)
      if (this.#prepared.get(key) !== prepared) return
      if (ended) this.#discard(key)
      else if (changed) this.#options.turnOnChanged?.()
    }).finally(() => { delete prepared.asking })
    return prepared.asking
  }

  async #stillPreparing(prepared: Prepared): Promise<boolean> {
    const owner = await preparationOwner(this.#options.account())
    return owner === prepared.owner && this.#prepared.get(repositoryKey(prepared.repository)) === prepared
  }

  /** Asks again every `READY_ASK_MS` while its machine comes up, and starts its harness once the machine is ready. */
  #watchReady(prepared: Prepared): void {
    if (prepared.watching) return
    const key = repositoryKey(prepared.repository)
    const until = Date.now() + READY_ASK_FOR_MS
    const ask = async () => {
      prepared.watching = undefined
      const account = this.#options.account()
      try {
        if (!account || !(await this.#stillPreparing(prepared)) || prepared.ready || !prepared.launch || Date.now() > until) return
        await this.#askPrepared(account, prepared)
      } catch {
        return hostWarn("cloud-conversations", "a cloud Thread made ahead wasn't asked again", { stage: "prepare", outcome: "failed" })
      }
      if (this.#prepared.get(key) !== prepared) return
      if (prepared.ready && prepared.launch) void this.#startAhead(prepared, prepared.launch)
      else if (prepared.launch && !prepared.watching) prepared.watching = setTimeout(() => void ask(), READY_ASK_MS)
    }
    prepared.watching = setTimeout(() => void ask(), READY_ASK_MS)
  }

  /**
   * Starts the conversation on a Thread made ahead whose machine is ready, with the composer's harness and settings and
   * no message, so its harness is up when the message comes. Its calls are made ahead (`OperationEnvelope.ahead`): the
   * Thread stays made ahead. A different choice since replaces it; one that didn't start is left for the send to do.
   * A harness's start uses no model, so this costs nothing beyond the machine already running.
   */
  async #startAhead(prepared: Prepared, launch: CloudPrepareLaunch): Promise<void> {
    const key = launchKey(launch.harness, launch.modeId, launch.tuning)
    if (prepared.started?.key === key) return
    const { threadId } = prepared
    const ahead = { ahead: true }
    try {
      if (!(await this.#stillPreparing(prepared)) || prepared.launch !== launch) return
      const previous = prepared.started
      if (previous) {
        delete prepared.started
        await this.#closeAhead(prepared, previous)
      }
      prepared.boot ??= this.#callThread(threadId, "mako:boot", [], ahead).then(bootFolder)
      const cwd = await prepared.boot
      // Send or a newer choice may have taken over while boot was reading the folder.
      if (!(await this.#stillPreparing(prepared)) || prepared.launch !== launch || prepared.started) return
      const conversationId = randomUUID()
      const options: LiveStartOptions = { conversationId }
      if (launch.modeId) options.modeId = launch.modeId
      if (launch.tuning) options.tuning = launch.tuning
      const starting = this.#callThread(threadId, "mako:live-start", [launch.harness, cwd, options], ahead).then(() => {
        hostLog("cloud-conversations", "started a harness ahead of its first message", { stage: "start-ahead", outcome: "ok" })
        return true
      }, () => {
        if (prepared.started?.conversationId === conversationId) delete prepared.started
        hostWarn("cloud-conversations", "a harness wasn't started ahead; the send starts it", { stage: "start-ahead", outcome: "failed" })
        return false
      })
      prepared.started = { conversationId, key, starting }
    } catch {
      delete prepared.boot
      hostWarn("cloud-conversations", "the folder wasn't ready for a start ahead", { stage: "start-ahead", outcome: "failed", reason: "folder" })
    }
  }

  async #closeAhead(prepared: Prepared, started: StartedAhead): Promise<void> {
    if (!(await started.starting) || this.#closed) return
    if (await preparationOwner(this.#options.account()) !== prepared.owner) return
    await this.#callThread(prepared.threadId, "mako:live-close", [started.conversationId], { ahead: true }).catch(() => undefined)
  }

  /**
   * Onboarding: the first time this Mac's account has the cloud, the repositories of its most recent projects (by
   * `folders`, newest first) are offered for project bases, so each one's first cloud Thread starts from a clone made
   * ahead. Once per account on this Mac, remembered beside its cloud conversations; nothing is shown either way.
   */
  offerProjects(folders: string[]): Promise<CloudProjectsOffer> {
    this.#offering ??= this.#offerProjects(folders).finally(() => (this.#offering = undefined))
    return this.#offering
  }

  async #offerProjects(folders: string[]): Promise<CloudProjectsOffer> {
    const account = this.#options.account()
    const accountId = await account?.id()
    if (!account || !accountId) return "none"
    const offered = await this.#readOffered()
    const before = offered.accounts.includes(accountId)
    // Offered by a build that didn't keep which projects: they're noted now, for turning the cloud on, not asked again.
    if (before && offered.projects?.[accountId]) return "already"
    const found = await Promise.all(folders.slice(0, PROJECTS_OFFERED).map(async (folder) => {
      const repository = await this.#options.repositoryOf(folder).catch(() => undefined)
      return repository && { folder, repository }
    }))
    // Each repository once, as its newest folder.
    const byRepository = new Map<string, { folder: string; repository: CloudRepository }>()
    for (const project of found) if (project && !byRepository.has(repositoryKey(project.repository))) byRepository.set(repositoryKey(project.repository), project)
    const projects = [...byRepository.values()]
    if (projects.length && !before) await account.askBases(projects.map((project) => project.repository))
    const file = this.#offeredFile()
    await mkdir(dirname(file), { recursive: true })
    const accounts = before ? offered.accounts : [...offered.accounts, accountId]
    await writeFile(file, `${JSON.stringify({ accounts, projects: { ...offered.projects, [accountId]: projects } } satisfies Offered)}\n`)
    this.#options.turnOnChanged?.()
    if (before) return "already"
    hostLog("cloud-conversations", "offered this Mac's recent projects for project bases", { repositories: projects.length })
    return projects.length ? "asked" : "none"
  }

  #offeredFile(): string {
    return join(dirname(this.#options.file), "projects-offered.json")
  }

  async #readOffered(): Promise<Offered> {
    const text = await readFile(this.#offeredFile(), "utf8").catch(() => "{}")
    return OfferedSchema.safeParse(JSON.parse(text)).data ?? { accounts: [] }
  }

  /**
   * The recent projects offered to this account for bases, the newest first, for turning the cloud on to follow:
   * undefined until known, empty when none was on GitHub.
   */
  async offeredProjects(accountId: string): Promise<Array<{ folder: string; repository: CloudRepository }> | undefined> {
    const offered = await this.#readOffered()
    // Offered by an older build, which didn't keep which: unknown until this window offers again, never "none".
    return offered.accounts.includes(accountId) ? offered.projects?.[accountId] : undefined
  }

  /** Asks the cloud again for these repositories' bases: a person's "Try again" after one failed. */
  async askBasesAgain(repositories: CloudRepository[]): Promise<void> {
    const account = this.#options.account()
    if (account && repositories.length) await account.askBases(repositories)
  }

  /** The first cloud Thread this Mac knows of, started here or listed by the account: when it was made. */
  firstCloudThread(): number | undefined {
    let first: number | undefined
    for (const entry of this.#entries.values()) if (entry.repository && entry.created && (first === undefined || entry.createdAt < first)) first = entry.createdAt
    return first
  }

  /** A cloud Thread made ahead for this repository, its machine still coming up or ready for a first message. */
  preparedMachine(repository: CloudRepository): "warming" | "ready" | undefined {
    const prepared = this.#prepared.get(repositoryKey(repository))
    if (!prepared || Date.now() - prepared.askedAt >= PREPARED_KEPT_MS) return undefined
    return prepared.ready ? "ready" : "warming"
  }

  #discard(key: string) {
    const prepared = this.#prepared.get(key)
    if (!prepared) return
    this.#prepared.delete(key)
    clearTimeout(prepared.watching)
    this.#options.turnOnChanged?.()
  }

  /** The Thread made ahead for a repository, unless this Mac last asked for it too long ago: that one went unused. */
  #fresh(key: string): Prepared | undefined {
    const prepared = this.#prepared.get(key)
    if (!prepared || Date.now() - prepared.askedAt < PREPARED_KEPT_MS) return prepared
    this.#discard(key)
    const unused = (this.#unused.get(key) ?? 0) + 1
    this.#unused.set(key, unused)
    hostLog("cloud-conversations", "a cloud Thread made ahead went unused", { stage: "prepare", outcome: "unused", unused })
    return undefined
  }

  /** The Thread made ahead for a repository, for a new conversation to start in once it's made; none to take, undefined. */
  async #take(repository: CloudRepository, revision: string | void): Promise<Prepared | undefined> {
    const key = repositoryKey(repository)
    const prepared = this.#fresh(key)
    if (!prepared) return undefined
    this.#discard(key)
    if (prepared.revision !== revision) return undefined
    if (!prepared.made) await prepared.asking?.catch(() => undefined)
    if (!prepared.made || prepared.owner !== await preparationOwner(this.#options.account())) return undefined
    this.#unused.delete(key)
    hostLog("cloud-conversations", "a new conversation takes up the cloud Thread made ahead", { stage: "prepare", outcome: "used", aheadMs: Date.now() - prepared.since, sinceAskedMs: Date.now() - prepared.askedAt, ready: prepared.ready })
    return prepared
  }

  /**
   * The conversation started ahead on a Thread taken up, when the send's harness and settings are the ones it started
   * with and its start went; one that differs is closed, and the send starts its own.
   */
  async #aheadFor(prepared: Prepared, harness: string, options: LiveStartOptions): Promise<StartedAhead | undefined> {
    const started = prepared.started
    if (!started) return undefined
    // A one-time account, a separate launch mode and bringing changes all require a fresh launch.
    const fresh = options.account !== undefined || options.launchModeId !== undefined || options.cloud?.bring
    if (!fresh && started.key === launchKey(harness, options.modeId, options.tuning)) {
      return await started.starting ? started : undefined
    }
    const closing = this.#closeAhead(prepared, started)
    if (options.cloud?.bring) await closing
    hostLog("cloud-conversations", "the send's harness or settings changed since one was started ahead; it starts its own", { stage: "prepare", outcome: "changed" })
    return undefined
  }

  async #carried(folder: string, why: string, repository: CloudRepository) {
    try {
      return await this.#options.carried?.(folder, why, repository.url)
    } catch (error) {
      this.#discard(repositoryKey(repository))
      throw carryError(error instanceof Error ? error : undefined)
    }
  }

  /** Where a new cloud conversation's start is, for its window: in words about its project and its harness, never the machine. */
  #step(conversationId: string, step: CloudStartStep, repository: CloudRepository): void {
    this.#options.emit(encodeRuntimeEvent({ type: "cloud-start-step", conversationId, step, project: projectName(repository) }))
  }

  /** Whether a cloud machine runs a harness, by its declaration; every harness, where nothing declares (a test's world). */
  readonly #runsInCloud = (harness: string): boolean => {
    const placement = this.#options.harnessCloud?.of(harness)
    return !placement || runsInCloud(placement)
  }

  /** Refuses `harness` for a cloud Thread, in the person's words, when a cloud machine doesn't run it. */
  #cloudTakes(harness: string): void {
    const cloud = this.#options.harnessCloud
    const placement = cloud?.of(harness)
    if (!cloud || placement?.kind !== "unavailable") return
    const nearest = nearestCloudHarness(cloud.order(), cloud.of, harness)
    hostLog("cloud-conversations", "a harness a cloud machine doesn't run was refused for the cloud", { stage: "start", outcome: "refused", reason: "unavailable" })
    throw new Error(cloudStartRefusal(cloud.label(harness), placement, nearest && cloud.label(nearest)))
  }

  async #start(harness: string, folder: string, options: LiveStartOptions): Promise<EncodedValue> {
    this.#cloudTakes(harness)
    await this.start()
    let entry = this.#entries.get(options.conversationId) ?? [...this.#entries.values()].find((known) => known.startedAs === options.conversationId)
    let step: CloudStartStep = "preparing"
    let prepared: Prepared | undefined
    if (!entry) {
      const named = options.cloud?.repository
      const desktop = options.cloud?.desktop === true
      const repository = named ? CloudRepositorySchema.parse(named) : await this.#options.repositoryOf(folder)
      // A Thread made ahead has no desktop: one asked for makes its own.
      const revision = await this.#carried(folder, "a cloud Thread started", repository)
      if (!desktop) {
        this.#preparing.delete(folder)
        prepared = await this.#take(repository, revision)
      }
      const ahead = prepared && (await this.#aheadFor(prepared, harness, options))
      // Ready a moment ago, it's ready now: the window goes straight to the harness starting.
      if (ahead || (prepared?.ready && Date.now() - prepared.askedAt < READY_AFTER_ASK_MS)) step = "starting"
      this.#step(options.conversationId, step, repository)
      entry = {
        // A conversation started ahead goes on under its own ID; the window takes it up from the start's answer.
        conversationId: ahead?.conversationId ?? options.conversationId,
        threadId: prepared?.threadId ?? newThreadId(),
        harness,
        repository,
        createdAt: Date.now(),
        created: prepared !== undefined,
        seq: 0,
        ...(desktop && { desktop: true as const }),
      }
      if (ahead) entry.startedAs = options.conversationId
      this.#entries.set(entry.conversationId, entry)
      // Remembered before the cloud is asked, so a start repeated after a crash makes the same Thread.
      await this.#save()
    } else if (!entry.created && entry.repository) {
      await this.#carried(folder, "a cloud Thread started", entry.repository)
    }
    const account = this.#account()
    const repository = entry.repository
    // A start this Mac made names its repository; only a conversation listed from another device has none, and isn't started here.
    if (!repository) throw new Error(localWords("That conversation runs on another device; it isn't started from this Mac."))
    if (!entry.created) {
      await account.createThread(entry.threadId, repository, { harness, ...(entry.desktop && { desktop: true as const }) })
      entry.created = true
      await this.#save()
      hostLog("cloud-conversations", "made a cloud Thread", { op: "host.live-start", stage: "create", target: "cloud", outcome: "ok" })
    }
    // Made now, or taken up from one made ahead: this Mac's first cloud Thread may be this one.
    this.#options.turnOnChanged?.()
    this.#follow(entry)
    const cwd = (await prepared?.boot?.catch(() => undefined)) ?? bootFolder(await this.#call(entry, "mako:boot", []))
    if (options.cloud?.bring && !entry.brought) await this.#bring(entry, folder, cwd, options.conversationId, repository)
    if (step !== "starting") this.#step(options.conversationId, "starting", repository)
    // The machine's own start: in its clone, with nothing of this Mac's folders or Thread store. Repeated for a
    // conversation started ahead, it brings the first message (`LiveConversations.firstMessage` on the machine).
    const start: LiveStartOptions = { ...options, conversationId: entry.conversationId }
    for (const key of ["cloud", "worktree", "worktreeStart", "session", "threadPath"] as const) delete start[key]
    const value = await this.#call(entry, "mako:live-start", [harness, cwd, start])
    const started = LiveSummarySchema.parse(decodeRuntimeValue(value))
    entry.summary = summaryOf(started)
    this.#saveSoon()
    // The machine's answer, saying its folder is elsewhere: the window reads its files and Git there from the start.
    return encodeRuntimeValue({ ...started, elsewhere: CLOUD_FOLDER_WHERE })
  }

  /**
   * A start that brings its folder's changes: the folder's checkout, as a cloud checkpoint takes it, sent to the cloud
   * Thread and laid over its machine's clone before the harness runs there (`mako:move-stage` with no sessions), so the
   * clone reads as this folder does: its branch, its unpushed commits, what's staged, its files but those that never
   * leave this Mac (secrets, dependency and build folders, large files). The folder keeps its own; nothing here changes. Remembered by its hash, so a start repeated after it never lays it again.
   */
  async #bring(entry: Entry, folder: string, cwd: string, conversationId: string, repository: CloudRepository): Promise<void> {
    const capture = this.#options.capture
    if (!capture) throw new Error(localWords("This Mac can't bring a folder's changes to the cloud."))
    this.#step(conversationId, "bringing", repository)
    const captured = await capture(folder)
    try {
      await this.#account().sendCheckpoint(entry.threadId, captured.checkpoint, captured.file)
    } finally {
      await captured.done()
    }
    await this.#call(entry, "mako:move-stage", [{ move: randomUUID(), folder: cwd, checkpoint: captured.checkpoint, sessions: [] }])
    entry.brought = captured.checkpoint.sha256
    await this.#save()
    hostLog("cloud-conversations", "brought a folder's changes to its cloud Thread", { stage: "checkpoint", bytes: captured.checkpoint.bytes })
  }

  /**
   * A conversation of this Mac's that moved to a cloud Thread: answered there from now on, under its own id, and
   * followed with the Thread's other conversations. Remembered before anything starts on the machine, so a host
   * that stops between finds it and starts it again (`started`).
   */
  async adopt(conversation: { conversationId: string; threadId: string; harness: string; repository: CloudRepository }): Promise<void> {
    await this.start()
    const known = this.#entries.get(conversation.conversationId)
    if (known && !known.listed && known.threadId === conversation.threadId) return
    // The move's answer is where it runs now. The account's list hears of a move a moment after it, so what it put here
    // first is taken over: on this Thread, as it stands, still followed; on another (the one that gave it back), gone.
    let entry: Entry
    if (known?.listed && known.threadId === conversation.threadId) {
      entry = known
      Object.assign(entry, { harness: conversation.harness, repository: conversation.repository, created: true })
      for (const key of ["listed", "runtime", "capture"] as const) delete entry[key]
    } else {
      if (known) this.#forget(known)
      entry = { ...conversation, createdAt: Date.now(), created: true, seq: 0 }
      this.#entries.set(entry.conversationId, entry)
    }
    await this.#save()
    this.#follow(entry)
    hostLog("cloud-conversations", "a conversation of this Mac's moved to a cloud Thread", { stage: "move", target: "cloud", outcome: "adopted" })
  }

  /**
   * A conversation of this Mac's that moved to another of the account's devices (docs/device-network.md): its calls go
   * to that device's host from now, as for any conversation its list says another device runs, before the list says
   * so. Listed, so the list's next word on it fills in the rest, and never remembered: the list says it again.
   */
  async adoptAway(conversation: { conversationId: string; device: string; harness: string }): Promise<void> {
    await this.start()
    const runtime = `d-${conversation.device}`
    const known = this.#entries.get(conversation.conversationId)
    if (known?.listed && known.runtime === runtime) return
    if (known) this.#forget(known)
    this.#entries.set(conversation.conversationId, { conversationId: conversation.conversationId, threadId: sessionStream(runtime, conversation.conversationId), harness: conversation.harness, createdAt: Date.now(), created: true, seq: 0, listed: true, runtime })
    await this.#save()
    hostLog("cloud-conversations", "a conversation of this Mac's moved to another device", { stage: "move", target: "device", outcome: "adopted" })
  }

  /**
   * Conversations that moved here from another device (`DeviceArrivals`): answered here from now. Listed as that
   * device's until the account's list heard of the move, they're forgotten before anything starts here, so no call of
   * theirs goes back to the device that gave them up.
   */
  async arrived(conversationIds: readonly string[]): Promise<void> {
    await this.start()
    const gone = conversationIds.flatMap((id) => {
      const entry = this.#entries.get(id)
      if (!entry?.listed) return []
      this.#forget(entry)
      return [id]
    })
    if (!gone.length) return
    await this.#save()
    hostLog("cloud-conversations", "conversations that moved here from another device are answered here", { conversations: gone.length })
  }

  /**
   * A conversation that came back to this Mac from its cloud Thread: answered here again from now, its own journal
   * standing, and its Thread no longer followed once none of its conversations is. Forgotten before anything starts
   * here, so a host that stops between never sends its calls to a machine that gave it up.
   */
  async release(conversationId: string): Promise<void> {
    await this.start()
    const entry = this.#entries.get(conversationId)
    if (!entry) return
    this.#forget(entry)
    await this.#save()
    hostLog("cloud-conversations", "a conversation came back from its cloud Thread", { stage: "move", outcome: "returned" })
  }

  /** Conversations the account no longer lists here: gone from every window, and nothing held for them is sent. */
  #unlisted(ids: string[]): void {
    this.#writes.drop(new Set(ids), "unlisted")
    // One a stopped host left for a Fin not opened yet goes with its parent.
    for (const [key, answer] of this.#left)
      if (answer.fin && ids.includes(answer.fin.parent)) this.#letGo(key, answer, { outcome: "dropped", reason: "This Thread is no longer listed here, so your answer wasn't sent again." })
    this.#options.emit(encodeRuntimeEvent({ type: "live-unlisted", ids }))
  }

  /**
   * The writes on their way to devices and cloud Threads that windows show; taking one back (`cancel`) first. Read once
   * what a host that stopped was sending is known, so a window that starts with the host never misses one.
   */
  async heldWrites(cancel?: WriteOf): Promise<HeldWrite[]> {
    await this.#kept.left()
    if (cancel) {
      const ended = this.#writes.cancel(cancel)
      const left = cancel.kind === "answer" && [...this.#left].find(([, answer]) => answer.conversationId === cancel.conversationId && String(answer.args[1]) === cancel.requestId)
      if (left) this.#letGo(...left, { outcome: "cancelled", reason: "You took your answer back before it was sent again." })
      // Off the disk before the window hears it's taken back, so a host that crashes now doesn't send it as it starts.
      await ended
      await this.#kept.written()
    }
    return this.#heldWrites()
  }

  /** Every write on its way: what's sent or held now, and the answers a host that stopped was sending, until each goes again. */
  #heldWrites(): HeldWrite[] {
    const held = this.#writes.held()
    const listed = new Set(held.map((write) => JSON.stringify([write.kind, write.conversationId, write.requestId])))
    for (const { conversationId, args } of this.#left.values()) {
      const requestId = String(args[1])
      if (!listed.has(JSON.stringify(["answer", conversationId, requestId]))) held.push({ kind: "answer", conversationId, requestId, waiting: true })
    }
    return held
  }

  #tellWrites(ended?: HeldWriteEnd): void {
    this.#options.emit(encodeRuntimeEvent({ type: "held-writes", held: this.#heldWrites(), ...ended && { ended } }))
  }

  /**
   * One answer a host that stopped was sending, sent again as its window sent it while its Thread is listed here as it
   * was; let go, as it would have been had the host not stopped, when it isn't. A Fin's conversation is known here only
   * once something opens it through its parent (`#registerFin`), so it's opened here as a window would; one that can't
   * be yet waits for that, while its parent is listed. Refused before it's held here (`#deliverAnswer`), it's said as
   * that; once held, it ends as any answer does.
   */
  async #resendKept(key: string, answer: KeptAnswer): Promise<void> {
    const kept = this.#keptFor
    if (!kept || this.#resending.has(answer.correlationId) || this.#left.get(key) !== answer) return
    const { account, device } = kept
    const still = () => !this.#closed && this.#keptFor === kept && this.#accountId === account && this.#left.get(key) === answer
    const ours = answer.account === account && answer.device === device
    this.#resending.set(answer.correlationId, { key, answer })
    try {
      if (ours && answer.fin && !this.#entries.has(answer.conversationId)) await this.#remoteFin(answer.fin.parent, answer.fin.thread).catch(() => null)
      const entry = this.#entries.get(answer.conversationId)
      if (!still()) return
      if (ours && !entry && answer.fin && this.#entries.has(answer.fin.parent)) {
        hostLog("cloud-conversations", "an answer a stopped host was sending waits for its Fin to open", { stage: "restore", outcome: "held" })
        return
      }
      if (!ours || !entry || (entry.runtime ?? entry.threadId) !== answer.owner) {
        hostLog("cloud-conversations", "an answer a stopped host was sending isn't sent again: its Thread isn't listed here as it was", { stage: "restore", outcome: "dropped" })
        return this.#letGo(key, answer, { outcome: "dropped", reason: answer.account === account
          ? "This Thread is no longer listed here as it was, so your answer wasn't sent again."
          : localWords("This Mac is signed in to another account now, so your answer wasn't sent again.") })
      }
      hostLog("cloud-conversations", "an answer a stopped host was sending goes again", { stage: "restore", outcome: "resent" })
      const routed = await withCorrelation(answer.correlationId, () => this.route(answer.channel, answer.args))
      if (!routed.handled) this.#letGo(key, answer, { outcome: "dropped", reason: "This Thread is no longer listed here, so your answer wasn't sent again." })
    } catch (error) {
      this.#letGo(key, answer, { outcome: "refused", reason: error instanceof Error ? error.message : String(error) })
    } finally {
      this.#resending.delete(answer.correlationId)
    }
  }

  /**
   * What a host that stopped was sending isn't sent again: forgotten, and every window told how it ended, as perhaps
   * taken, since the host that stopped tried it. One stopping keeps it.
   */
  #letGo(key: string, answer: KeptAnswer, ended: { outcome: "cancelled" | "dropped" | "refused"; reason: string }): void {
    if (this.#closed || this.#left.get(key) !== answer) return
    this.#left.delete(key)
    void this.#kept.forget(key)
    const of = { kind: "answer" as const, conversationId: answer.conversationId, requestId: String(answer.args[1]) }
    this.#tellWrites(ended.outcome === "refused" ? { ...of, outcome: "unconfirmed", reason: ended.reason } : { ...of, outcome: ended.outcome, reason: ended.reason, perhapsTaken: true })
  }

  /** Whether this Mac has a direct route to `runtime`, another device, now. */
  #overDirect(runtime: string | undefined): boolean {
    const route = runtime ? this.#peers.get(runtime)?.direct : undefined
    return !!route && route !== "removed"
  }

  /**
   * An answer to another device's or cloud Thread's approval or question, held while that owner can't be reached, and
   * kept on disk from when it's first held here until it ends here. A host that stops keeps it there: it goes again as
   * the host starts (`#sendKept`). What a host that stopped was sending goes on only while it's still left to send, and
   * is held from then on as perhaps taken already.
   */
  #deliverAnswer(owner: string, args: readonly unknown[], how: { channel: HeldOnLossChannel; key: string; operationId: string; conversationId: string; correlationId: string; deviceId: string; fin?: KeptAnswer["fin"] }, send: () => Promise<EncodedValue>): Promise<EncodedValue> {
    const { channel, key, operationId, conversationId, correlationId } = how
    const resent = this.#resending.get(correlationId)
    if (resent && this.#left.get(resent.key) !== resent.answer) return Promise.reject(new Error("This answer was taken back or let go before it was sent again."))
    const leftKey = resent?.key ?? key
    const left = this.#left.get(leftKey)
    if (left) {
      this.#left.delete(leftKey)
      // Kept under where its Thread ran; held now under where it runs.
      if (leftKey !== key) void this.#kept.forget(leftKey)
    }
    const account = this.#accountId
    return this.#writes.deliver(key, { kind: "answer", owner, conversationId, requestId: String(args[1]) }, send, {
      // Refused as its device is off, it waits for the device: an answer has nowhere else to wait.
      waitWhileOff: true,
      ...left && { lost: new RuntimeDisconnectedError(true, conversationId, "The host that was sending this answer stopped before its device said it took it.") },
      began: () => {
        if (account) void this.#kept.keep({ owner, account, device: how.deviceId, conversationId, channel, args: [...args], correlationId, operationId, ...how.fin && { fin: how.fin } })
      },
      ended: () => void this.#kept.forget(key),
    })
  }

  /**
   * Sends again, once per account a list is read for, what this host was sending when it last stopped: each answer as
   * its window sent it, under its operation id, so its owner takes it once (`#resendKept`).
   */
  #sendKept(account: string, device: string): void {
    if (this.#keptFor?.account === account) return
    const kept = this.#keptFor = { account, device }
    void this.#kept.left().then(() => {
      if (this.#keptFor === kept) for (const [key, answer] of this.#left) void this.#resendKept(key, answer)
    })
  }

  /** No longer answered here, and its Thread no longer followed once none of its conversations is. */
  #forget(entry: Entry): void {
    const row = this.#reading?.current(entry.conversationId)
    if (row) this.#reading?.remove(row)
    this.#entries.delete(entry.conversationId)
    this.#selected.release(entry)
    for (const child of this.#entries.values()) if (child.finOf === entry) this.#forget(child)
    this.#copyHistory.released(entry.conversationId)
    this.#ended.delete(entry.conversationId)
    this.#endHeard.delete(entry.conversationId)
    this.#open.delete(entry.conversationId)
    this.#unrepaired.delete(entry.conversationId)
    this.#relayed.delete(entry.conversationId)
    if (![...this.#entries.values()].some((other) => other.threadId === entry.threadId)) this.#following.get(entry.threadId)?.subscription?.close()
  }

  /**
   * Every conversation of a cloud Thread that came back to this Mac: those it began there too, and any start the
   * return cut short. Each is answered here from now; forgotten before anything starts here, as `release`.
   */
  async releaseThread(threadId: string): Promise<string[]> {
    await this.start()
    const released = [...this.#entries.values()].filter((entry) => entry.threadId === threadId).map((entry) => entry.conversationId)
    for (const conversationId of released) await this.release(conversationId)
    return released
  }

  /**
   * The cloud Thread a conversation or a Session runs in, or ran in before it was archived: by this Mac's own cloud
   * conversations, the account's list, and its archived Threads. Undefined for one another device or this Mac runs.
   */
  async cloudThreadOf(where: { conversationId?: string; sessionId?: string }): Promise<string | undefined> {
    // What's known now: this Mac's own, and the list as last read. Never waits on the cloud, so a local archive doesn't.
    await this.start()
    const { conversationId, sessionId } = where
    const entry = conversationId ? this.#routeEntry(conversationId) : undefined
    if (conversationId && sessionId) {
      const selected = entry?.summary?.sessionId ?? this.#listedConversations.get(conversationId)?.session ??
        this.#options.threads?.()?.journalPlacement(conversationId)?.session
      if (selected && selected !== sessionId) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    }
    if (entry) return entry.runtime ? undefined : entry.threadId
    const named = (row: ListedSession) => conversationId === undefined ? row.session === sessionId :
      this.#listedConversations.get(conversationId)?.session === row.session && (!sessionId || row.session === sessionId)
    for (const row of this.#list.sessions().values()) if (named(row)) return row.runsOn.kind === "cloud" ? row.runsOn.threadId : undefined
    for (const archived of this.#list.archived().values()) if (archived.sessions.some(named)) return archived.thread
    if (sessionId) for (const each of this.#entries.values()) if (!each.runtime && each.summary?.sessionId === sessionId) return each.threadId
    return undefined
  }

  /**
   * Archives a conversation another device runs, by asking that device: its archive is its owner's word, and every
   * device's list drops it once its owner does. False for one no other device runs; throws, saying so, while it's off.
   */
  async archiveOnOwner(conversationId: string, command: { id: string; archived: boolean }): Promise<boolean> {
    await this.start()
    const entry = await this.#current(conversationId)
    if (!entry?.runtime) return false
    await this.#call(entry, "mako:thread-archive", [{ id: command.id, target: { kind: "live", id: conversationId }, archived: command.archived }])
    return true
  }

  /** The cloud Thread's archive, as the account says it; undefined while it isn't archived. */
  archiveOf(threadId: string): ArchivedThread | undefined {
    return this.#list.archived().get(threadId)
  }

  /**
   * What archiving a cloud Thread asks its machine to pack: each of its conversations whose harness started there (one
   * that never started has nothing to keep), by the account's list and this Mac's own, and the folder they work in there.
   */
  archiveInputs(threadId: string): ArchiveInputs {
    const listed = listedArchiveInputs(this.#list.sessions().values(), threadId)
    const conversations = new Set(listed.conversations)
    let folder = listed.folder
    // This Mac's own, moved or started there: each runs on the machine from its start, though what the machine said of
    // it may not have reached here yet (an archive asked as its move lands).
    for (const entry of this.#entries.values()) {
      if (entry.runtime || entry.listed || entry.threadId !== threadId) continue
      folder ??= entry.summary?.session.cwd || undefined
      conversations.add(entry.conversationId)
    }
    return { conversations: [...conversations], folder }
  }

  /**
   * The cloud conversations of a cloud Thread: their harness and native session, as their machine last said.
   * `mode`: the access mode it runs in there, as its last update said.
   */
  threadConversations(threadId: string): Array<{ conversationId: string; harness: string; nativeId: string | undefined; mode?: string }> {
    return [...this.#entries.values()].filter((entry) => entry.threadId === threadId && !entry.finOf)
      .map((entry) => {
        const mode = entry.summary?.session.currentMode
        return { conversationId: entry.conversationId, harness: entry.harness, nativeId: entry.summary?.session.nativeId || undefined, ...mode && { mode } }
      })
  }

  /** A release needs the owner's own published Session, before it leaves the account list. */
  projectListing(session: string): ListedSession | undefined {
    const device = this.#listedFor()
    const row = this.#list.sessions().get(session)
    return device && row?.runsOn.kind === "device" && row.runsOn.deviceId === device ? row : undefined
  }

  /** Use the same unambiguous address as the desktop. A quiet owner or a stale listing cannot take a project reply. */
  projectRecipient(conversation: string): ListedSession | undefined {
    if (!this.#listedFor()) return
    const row = this.listedRow(conversation)
    if (row?.runsOn.kind !== "device" || this.#list.quietSince(row.runsOn.deviceId) || row.move || row.continued ||
        row.capture || row.state === "moving" || !row.apex) return
    return row
  }

  /** The account's row for a conversation, as its list says it now: another device's, which a continue is pressed for. */
  listedRow(conversationId: string): ListedSession | undefined {
    const row = this.#listedConversations.get(conversationId)
    return row && this.#list.sessions().get(row.session)
  }

  #useLocalMarks(owner: ListedSession | null | undefined): boolean {
    return owner === undefined || (owner?.runsOn.kind === "device" && owner.runsOn.deviceId === this.#device)
  }

  /** A listing can veto a request. Only the local store can confirm one synchronously. */
  retirementMark(thread: string, local?: ThreadMarkEntry, sessions?: readonly SessionId[], held?: (mark: ThreadMarkEntry, reason: string) => void): ThreadMarkEntry | undefined {
    return local?.by === "person" ? this.checkoutOwner(thread, local, sessions, held) : undefined
  }

  /** Ownership alone never grants consent. A closed Fin can have no workflow status. */
  checkoutOwner(thread: string, local?: ThreadMarkEntry, sessions?: readonly SessionId[], held?: (mark: ThreadMarkEntry, reason: string) => void): ThreadMarkEntry | undefined {
    if (!local) return
    const hold = (reason: string) => {
      held?.(local, reason)
      return undefined
    }
    const unavailable = "Owner information is unavailable. Reconnect the owning device and refresh."
    const incomplete = "The owner listing is incomplete. Refresh after sync finishes."
    const account = this.#options.account()
    const device = account?.currentDevice?.()
    const owner = this.#markOwners.get(thread)
    if (this.#closed || this.#repairThrough || owner === null) return hold(unavailable)
    const store = this.#options.threads?.()
    if (!sessions?.length || !store) return hold(unavailable)
    const localOnly = () => sessions.every(session => {
      const execution = store.execution(session)
      return execution?.state === "here" && execution.generation === 1 && !this.#list.sessions().has(session)
    }) ? local : hold(incomplete)
    if (!device) return owner === undefined && !this.#accountId ? localOnly() : hold(unavailable)
    if (account?.accountHeard?.() !== true) {
      this.#retirementDevices.clear()
      return hold(unavailable)
    }
    if (!this.#list.known || device.account !== this.#accountId || device.device !== this.#device ||
        !this.#completeListing || this.#ownerCheck.waiting() !== undefined || !this.#retirementDevices.has(device.device)) return hold(incomplete)
    const source = device.device
    if (owner && (owner.runsOn.kind !== "device" || owner.runsOn.deviceId !== source)) return hold("Another device or the cloud owns this Thread. Check files there.")
    if (this.#list.quietSince(source)) return hold(unavailable)
    // A newly listed Session or a capped owner could hide work even on the computer that received the click.
    let count = 0
    const known = new Set<string>(sessions)
    for (const row of this.#list.sessions().values()) {
      if (row.runsOn.kind === "device" && row.runsOn.deviceId === source && ++count >= LISTED_PER_OWNER)
        return hold(`The owner listing reached its limit of ${LISTED_PER_OWNER} Sessions. Review the worktree on the owning device.`)
      if (row.thread === thread && !known.has(row.session)) return hold("The owner lists another Session. Check the Thread and refresh after sync.")
    }
    if (!owner) return localOnly()
    for (const session of sessions) {
      const execution = store.execution(session)
      const row = this.#list.sessions().get(session)
      if (!row || row.thread !== thread || row.runsOn.kind !== "device" ||
          row.runsOn.deviceId !== source || execution?.generation !== row.generation || execution.state !== "here")
        return hold(incomplete)
      if (row.fins?.length) {
        if (row.fins.length >= LISTED_FINS)
          return hold(`The Fin list reached its limit of ${LISTED_FINS}. Review all related Fins on the owning device.`)
        return hold(row.fins.every(fin => fin.state.kind === "ended")
          ? "The owner still lists ended Fins. Review the related Threads on the owning device."
          : "The owner lists unfinished Fins. Check their work before closing them.")
      }
      if (row.state !== "idle" || row.move || row.waitingFor || row.waitingOn || row.background)
        return hold("A Session isn’t idle or has pending work. Check the Thread and refresh when it settles.")
    }
    return local
  }

  /** A new window needs the same marks as one that heard the list arrive. */
  listedMarks(local: readonly ThreadMarkEntry[] = []): readonly ThreadMarkEntry[] {
    return [...local.filter(mark => {
      const owner = this.#markOwners.get(mark.thread)
      if (owner === undefined) this.#unplacedMarks.add(mark.thread)
      return this.#useLocalMarks(owner)
    }), ...this.#listedMarks.values()]
  }

  /** Every Session the account lists now. */
  listedRows(): Iterable<ListedSession> {
    return this.#list.sessions().values()
  }

  /** Reads the account's list whole again, as after a gap; a read under way is joined (`#readList`). */
  relist(): Promise<void> {
    return this.#readList()
  }

  /** How many messages wait in the account for a Session, as its list says. */
  listedWaiting(session: string): number {
    return this.#list.waiting(session).length
  }

  /** An adopted conversation's start on its machine, as the machine answered it: what windows list from now on. */
  started(conversationId: string, value: EncodedValue): LiveSummary {
    const entry = this.#entries.get(conversationId)
    if (!entry) throw new Error("That conversation isn't one of the cloud's here")
    entry.summary = summaryOf(LiveSummarySchema.parse(decodeRuntimeValue(value)))
    this.#saveSoon()
    return entry.summary
  }

  /** Whether a conversation is answered by its cloud Thread: the Mac's own journal of it, if any, stands aside. */
  has(conversationId: string): boolean {
    return this.#entries.has(conversationId)
  }

  /**
   * One call to a cloud Thread's machine, for a conversation when it has one: `#callThread`, for a move's steps.
   * `refuseUnstarted`: answered at once if the machine can't start, never queued until it can.
   */
  callThread(threadId: string, channel: string, args: readonly unknown[], conversationId?: string, options: { refuseUnstarted?: boolean } = {}): Promise<EncodedValue> {
    return this.#callThread(threadId, channel, args, { ...conversationId && { conversationId }, ...options })
  }

  async #liveWorkspace(entry: Entry, channel: string, args: unknown[]): Promise<ConversationRoutingResult> {
    const folder = await this.folder(entry.conversationId)
    if (!folder || this.#entries.get(entry.conversationId) !== entry || !entry.runtime) throw new Error(workspaceChanged)
    const result = await folder.call(channel, args)
    if (result === "here") throw new Error(workspaceChanged)
    return { handled: true, value: result.value }
  }

  /** A window can keep the folder across a move. Each call resolves the current owner again. */
  async folder(conversationId: string, cwd?: string): Promise<ElsewhereFolder | undefined> {
    await this.start()
    const owner = await this.#current(conversationId)
    if (!owner) return undefined
    const peer = owner.runtime
    const source = peer ? owner.summary?.rail?.source : undefined
    const listed = source && this.#list.sessions().get(source.session)
    const folder = listed?.project?.folder
    const checkout = cwd ?? listed?.folder
    let root: string | undefined
    let selection = 0
    // Only this opening can share its initial status. It also chooses the first member,
    // so competing requests would invalidate each other as soon as the first answered.
    const pending = new Set<{
      version: number
      access: object
      session: Connection | undefined
      client: string
      passive: boolean | undefined
      result: Promise<{ value: EncodedValue }>
    }>()
    return {
      conversation: conversationId,
      gitPending: () => {
        for (const read of pending) {
          if (read.version === selection && read.access === this.#workspaceReads.get(owner) && read.session === this.#session)
            return read.result
        }
      },
      where: owner.runtime ? owner.summary?.elsewhere ?? "another computer" : CLOUD_FOLDER_WHERE,
      gitRefused: () => !!this.#workspaceReads.get(owner)?.refusal,
      call: async (channel, args, how) => {
        const entry = await this.#current(conversationId)
        if ((entry?.runtime || peer) && !channel.startsWith("mako:thread-app") && !channel.startsWith("mako:checkout-refresh")) {
          if (!entry?.runtime || !source || !folder || !checkout || entry.runtime !== "d-" + source.device)
            throw new Error(workspaceChanged)
          if (!peerWorkspaceRead(channel)) throw new Error("Make changes on the computer running this Thread.")
          const project = { source, folder }
          const git = channel.startsWith("mako:git-")
          const selecting = channel === "mako:git-select-repository"
          const checking = channel === "mako:git-status"
          const initial = root
          if (selecting) ++selection
          const version = selection
          const moved = () => git && (version !== selection || (!checking && !selecting && root !== initial))
          const access = this.#workspaceReads.get(entry) ?? { refusal: undefined }
          this.#workspaceReads.set(entry, access)
          const refused = (cause: unknown): never => {
            if (cause instanceof Error && this.#workspaceReads.get(entry) === access) {
              const reason = peerReadRefusal(cause.message)
              // Retire every read begun under the previous grant, including a Git status still in flight.
              if (reason || cause.message.endsWith(PEER_FILES_DENIED))
                this.#workspaceReads.set(entry, { refusal: reason ? PEER_REFUSALS[reason] : PEER_FILES_DENIED })
            }
            throw cause
          }
          const bound = this.#reading?.current(conversationId)
          const current = async () => {
            await this.projectDevice(project).catch(refused)
            if ((bound && !this.#reading?.authorized(bound)) ||
                this.#entries.get(conversationId) !== entry || this.#list.sessions().get(source.session)?.folder !== checkout ||
                entry.runtime !== "d-" + source.device || moved()) throw new Error(workspaceChanged)
            const latest = this.#workspaceReads.get(entry)
            if (latest !== access) throw new Error(latest?.refusal ?? workspaceChanged)
          }
          await current()
          const target = selecting ? this.#inputs.of(channel).parse(args)[1] : initial
          const request = { ...project, cwd: checkout, channel, args: WorkspaceArgs.parse(args.filter(arg => arg !== undefined)),
            ...(target && git && { root: target }) }
          const read = async () => {
            const action = "mako:peer-workspace"
            const proof = await this.#signWorkspace(request)
            if (!proof) this.#routes.info("workspace call has no signature", { op: "host.peer-workspace", stage: "sign", outcome: "unsigned" })
            await current()
            const session = await this.#connected()
            let value: EncodedValue
            try {
              value = await this.#call(entry, action, proof ? [request, proof] : [request], how?.passive)
            } catch (error) {
              await current()
              if (error instanceof Error && error.message === "This host has no such call: host.peer-workspace")
                throw new Error("Update Mako on the computer running this Thread to browse its workspace.", { cause: error })
              return refused(error)
            }
            await current()
            if (session !== this.#session || moved()) throw new Error(workspaceChanged)
            if (selecting || checking) {
              // The first status also selects a member. Its diffs must stay on that member.
              const status = WorkspaceSelection.parse(decodeRuntimeValue(value))
              if (status.cwd !== checkout || (target && status.root !== target)) throw new Error(workspaceChanged)
              const member = status.repositories?.some(row => row.root === status.root) ? status.root : undefined
              // An independent caller can discover the same first member. Only
              // an explicit selection or a different answer invalidates a status.
              if (checking && initial !== root && member !== root) throw new Error(workspaceChanged)
              access.refusal = undefined
              if (selecting) ++selection
              root = member
            }
            return { value: channel === "mako:read-file" ? ownerFileRead({ kind: "device", deviceId: source.device }, value) : value }
          }
          if (!checking) return read()
          const client = hostClient()
          const session = this.#session
          const passive = how?.passive
          for (const active of pending) {
            if (active.version === version && active.access === access && active.session === session &&
                active.client === client && active.passive === passive) return active.result
          }
          const began = performance.now()
          const timed = read().then(answer => {
            // How long the owner took paces how often its agent's work asks again (`changedFloor`).
            const held = this.#changes.get(conversationId)
            this.#changes.set(conversationId, { told: held?.told ?? -Infinity, ...held, costMs: performance.now() - began })
            return answer
          })
          const active = { version, access, session, client, passive, result: timed.finally(() => { pending.delete(active) }) }
          pending.add(active)
          return active.result
        }
        if (!entry) {
          // Back on this Mac, in the folder it moved from: the window opens the one here, and this host answers it.
          if (this.#options.threads?.()?.journalPlacement(conversationId)) return "here"
          throw new Error("This conversation's folder isn't in the cloud any more.")
        }
        return { value: await (channel === "mako:thread-app" ? this.#appView(entry, args) : this.#call(entry, channel, args, how?.passive)) }
      },
    }
  }

  #routeEntry(conversationId: string): Entry | undefined {
    if (this.#conflicts.has(conversationId) || this.#otherJournals.get(conversationId)?.has(hostClient()) ||
        (conversationId.startsWith(VIEW_PREFIX) && !this.#entries.has(conversationId)))
      throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    return this.#entries.get(conversationId)
  }

  /**
   * Where a conversation's calls go now: its entry, or none when it runs on this Mac. While its Thread is on its way
   * back, nothing runs it (the cloud refuses the call, and this Mac doesn't have it yet), so a call waits for the
   * return to settle and goes where the Thread runs after: here once it's back, still the cloud if it stayed.
   */
  async #current(conversationId: string): Promise<Entry | undefined> {
    for (;;) {
      const entry = this.#routeEntry(conversationId)
      const returning = entry && this.#options.returning?.(entry.threadId)
      if (!returning) return entry
      await returning
    }
  }

  /**
   * A window's look at the app in a cloud conversation's folder, which it keeps asking for: asked passively, so a window
   * left open neither wakes a sleeping machine nor keeps it running. While the machine sleeps the look says so, with the
   * app as this Mac last saw it awake, kept with the conversation, so a host that restarted meanwhile says the same. The
   * app's address is this Mac's preview of its port, which a click wakes.
   */
  async #appView(entry: Entry, args: readonly unknown[]): Promise<EncodedValue> {
    let view: unknown
    try {
      view = decodeRuntimeValue(await this.#call(entry, "mako:thread-app", args, true))
    } catch (error) {
      // Asleep is a look the cloud didn't apply; any other failure is the machine's, said as it is. Another device that's
      // off is said as away, from what this Mac last saw there: no call wakes it.
      if (!(error instanceof OwnerUnavailableError) || error.unconfirmed) throw error
      if (entry.runtime) return encodeRuntimeValue(await this.#asleepView(entry, entry.summary?.elsewhere ?? "another computer"))
      this.#fellAsleep(entry.threadId)
      return encodeRuntimeValue(await this.#asleepView(entry))
    }
    const ready = ReadyAddressSchema.safeParse(view)
    const looked = LookedAppSchema.safeParse(view)
    const kept = looked.success ? keptApp(looked.data) : undefined
    if (kept && JSON.stringify(kept) !== JSON.stringify(entry.app)) {
      entry.app = kept
      this.#saveSoon()
    }
    // A device's loopback address points at the wrong computer here: its port is served here, as a cloud machine's is.
    const runtime = entry.runtime
    const reached = async (port: number) => (runtime ? this.#devicePreviews.address(runtime, entry.threadId, port) : this.#previews.address(entry.threadId, port))
    const servers = KeptServersSchema.safeParse(view)
    const listening = ListeningSchema.safeParse(view)
    const beside = {
      ...servers.success && { servers: await Promise.all(servers.data.servers.map(async (server) => ({ ...server, address: await reached(server.ports[0]) }))) },
      ...listening.success && { listening: await Promise.all(listening.data.listening.map(async (each) => ({ ...each, address: await reached(each.port) }))) },
    }
    if (ready.success) return encodeRuntimeValue({ ...ready.data, ...beside, address: await reached(ready.data.address.port) })
    // Each schema is loose: either parse holds the whole view.
    const whole = servers.success ? servers.data : listening.success ? listening.data : undefined
    return encodeRuntimeValue(whole ? { ...whole, ...beside } : view)
  }

  /**
   * The app of a conversation whose machine sleeps, from what this Mac kept of it, and waking while a call of its is;
   * or, `away` on another device (named), as this Mac last saw it there, with no address: its port is that device's.
   */
  async #asleepView(entry: Entry, away?: string): Promise<ThreadAppView> {
    const view: Extract<ThreadAppView, { kind: "asleep" }> = { kind: "asleep", project: entry.app?.project ?? (entry.repository ? projectName(entry.repository) : ""), where: away ?? CLOUD_FOLDER_WHERE }
    if (away) view.away = true
    else if (this.#sleeping.get(entry.threadId)?.calls) view.waking = true
    const ready = entry.app?.ready
    if (ready) {
      const { port, ...last } = ready
      view.last = port === undefined || away ? last : { ...last, address: await this.#previews.address(entry.threadId, port) }
    }
    return view
  }

  /**
   * A cloud Thread's machine as the cloud knows it now, read as a window opens its controls, and its person keeping it
   * awake for a while, or no longer (`until` null). Each answer is what windows hear of it too. Undefined for a
   * conversation that isn't a cloud Thread's, or a cloud that doesn't say.
   */
  async threadMachine(conversationId: string): Promise<CloudThreadMachineView | undefined> {
    const threadId = await this.cloudThreadOf({ conversationId })
    if (!threadId) return undefined
    const account = this.#account()
    const [machine, time] = await Promise.all([account.threadMachine?.(threadId), account.machineTime?.().catch(() => null)])
    if (!this.#heardMachine(threadId, machine ?? undefined)) return undefined
    const mine = time?.threads.find((each) => each.thread === threadId)
    return { ...machine!, ...time && { week: { ms: mine?.ms ?? 0, since: time.since }, size: time.size } }
  }

  /** The account's machine time by Thread, each named as the account's list names it, and opened here when it can be. */
  async machineTime(): Promise<CloudMachineTimeView | null> {
    const time = await this.#options.account()?.machineTime?.()
    if (!time) return null
    const rows = new Map<string, ListedSession>()
    for (const row of this.#list.sessions().values()) if (row.runsOn.kind === "cloud" && !rows.has(row.runsOn.threadId)) rows.set(row.runsOn.threadId, row)
    return {
      ...time,
      threads: time.threads.map((each) => {
        const row = rows.get(each.thread)
        const title = row?.threadTitle ?? row?.title
        return { ...each, ...title && { title }, ...row && { conversationId: row.conversation } }
      }),
    }
  }

  async keepAwake(conversationId: string, until: number | null): Promise<CloudThreadMachineView | undefined> {
    const threadId = await this.cloudThreadOf({ conversationId })
    if (!threadId) return undefined
    const account = this.#account()
    if (!account.keepAwake) throw new Error("This Mako's cloud doesn't keep machines awake.")
    return this.#heardMachine(threadId, await account.keepAwake(threadId, until))
  }

  /**
   * Whether a cloud Thread's agents may have a desktop for computer use, read (`on` undefined) or set: its Desktop
   * switch. Undefined for a conversation not in the cloud, or a cloud without the switch.
   */
  async desktop(conversationId: string, on?: boolean): Promise<ThreadDesktop | undefined> {
    const threadId = await this.cloudThreadOf({ conversationId })
    if (!threadId) return undefined
    const said = await this.#account().threadDesktop?.(threadId, on)
    if (on !== undefined && said) hostLog("cloud-conversations", "a cloud Thread's Desktop switch set", { on: said.on })
    return said ?? undefined
  }

  /** The cloud's word on a Thread's machine, which this Mac's own reading follows: awake or asleep (waking passes). */
  #heardMachine(threadId: string, machine: ThreadMachine | undefined): ThreadMachine | undefined {
    if (machine?.state === "awake") this.#heardAwake(threadId)
    else if (machine?.state === "asleep") this.#fellAsleep(threadId)
    return machine
  }

  /** A look the cloud didn't apply: the Thread's machine sleeps. Windows hear so once, as it falls asleep. */
  #fellAsleep(threadId: string): void {
    if (this.#sleeping.has(threadId)) return
    this.#sleeping.set(threadId, { calls: 0 })
    this.#tellMachine(threadId, "asleep")
  }

  /**
   * A call of this Mac's on its way to a Thread, which wakes its machine if it sleeps: windows hear it's waking, and
   * when the last such call ended unanswered there, that it may still sleep (their next look says). Answers its end.
   */
  #calling(threadId: string): () => void {
    const sleeping = this.#sleeping.get(threadId)
    if (!sleeping) return () => {}
    if (sleeping.calls++ === 0) this.#tellMachine(threadId, "waking")
    return () => {
      if (this.#sleeping.get(threadId) === sleeping && --sleeping.calls === 0) this.#tellMachine(threadId, "asleep")
    }
  }

  /** The Thread's machine was heard awake: a call answered there, or its events came. */
  #heardAwake(threadId: string): void {
    // A cloud Thread's machine answered, or the account said it's awake: a write held for it goes now.
    this.#writes.back(threadId)
    if (this.#sleeping.delete(threadId)) this.#tellMachine(threadId, "awake")
    this.#options.heardAwake(threadId)
    if (this.#moveFailed.delete(threadId)) hostLog("cloud-conversations", "a cloud Thread whose move failed is at work again; Mako's own sends go to it", { stage: "send", outcome: "released" })
  }

  /** The Thread's move to a new machine failed (`#moveFailed`): its notice said so, or a call was refused as needing recovery. */
  #heldForRecovery(threadId: string, why: "notice" | "refused"): void {
    if (this.#moveFailed.has(threadId)) return
    this.#moveFailed.add(threadId)
    hostLog("cloud-conversations", "a cloud Thread's move failed; Mako's own sends wait for its person", { stage: "send", outcome: "held", reason: why })
  }

  #tellMachine(threadId: string, machine: CloudMachineState): void {
    const conversations = [...this.#entries.values()].filter((entry) => entry.threadId === threadId).map((entry) => entry.conversationId)
    hostLog("cloud-conversations", MACHINE_WORDS[machine], { stage: "machine", outcome: machine, conversations: conversations.length })
    this.#options.emit(encodeRuntimeEvent({ type: "cloud-machine", conversations, machine }))
  }

  /**
   * One call to the Thread's machine, repeated by `sendWithRepeats` while the gateway lost it or holds it as the
   * machine wakes: so a send after the machine slept arrives, without the window hearing of the wake. Past that, or for
   * a call only the person may repeat, the window hears it as a reconnect, in a cloud Thread's words.
   */
  async #call(entry: Entry, channel: string, args: readonly unknown[], passive?: boolean): Promise<EncodedValue> {
    if (entry.runtime && entry.finOf && (channel === "mako:live-read" || channel === "mako:live-snapshot")) passive = true
    if (!entry.runtime && WINDOW_LOOKS.has(channel)) passive = true
    // Opening a cloud Thread still wakes its machine for its transcript and changes, but a read never waits out a machine
    // that can't start: the gateway answers it once the wake fails, so it can't hold the Thread's queue (and its archive).
    const refuseUnstarted = !entry.runtime && !passive && hostCallReplay(channel) === "read"
    const connection = await this.#connected()
    const peer = entry.runtime ? this.#peer(entry.runtime) : undefined
    const correlationId = hostCorrelation()
    const ask = async (pending?: Map<string, Promise<EncodedValue>>) => {
      const { conversationId, runtime, threadId } = entry
      const reading = runtime && peerRead(channel) ? this.#reading : undefined
      if (reading) await this.#afterRepair(reading, conversationId)
      const file = channel === "mako:read-live-file"
      const path = peer?.path
      const off = peer?.off
      const row = reading?.current(conversationId)
      if (row && !reading?.authorized(row)) throw new Error("This Session has changed. Open it again from its Thread.")
      // The same fences that retire joined requests also retire answers. A new subscription
      // must first deliver its opening cursor. A bare reconnect cannot certify an old page.
      const follow = this.#following.get(threadId)
      const subscription = follow?.subscription
      const parent = entry.finOf && reading?.current(entry.finOf.conversationId)
      // An identical roster can arrive after the Fin opens. The index keeps the
      // verified route object for unchanged evidence and replaces it on withdrawal.
      const route = entry.finOf && this.finKey(conversationId)
      const watched = row && pending && follow && subscription && !hostClient().startsWith(GATEWAY_CLIENT)
        ? () => !this.#closed && this.#entries.get(conversationId) === entry && this.#session === connection &&
          this.#lookups.get(entry) === pending && peer?.path === path && !peer?.off &&
          this.#following.get(threadId) === follow && follow.subscription === subscription && !!follow.ready &&
          (!entry.finOf || (!!parent && parent === reading?.current(entry.finOf.conversationId) && !!route && route === this.finKey(conversationId)))
        : undefined
      const notice = row && !passive && !hostClient().startsWith(GATEWAY_CLIENT) ? peer?.answeredQuiet : undefined
      const restored = notice ? () => {
        if (peer?.answeredQuiet !== notice || entry.readerClosed || this.#entries.get(conversationId) !== entry ||
            this.#session !== connection || !runtime || this.#quietForRead(runtime, peer)) return false
        notice.readers.set(entry, "live")
        return true
      } : undefined
      const head = reading?.foreground(conversationId, channel, args, watched, restored)
      const accepts = file && row && reading?.beginOutput(row)
      const value = await this.#callThread(threadId, channel, args, { entry, conversationId, runtime, correlationId, ...passive && { passive }, ...refuseUnstarted && { refuseUnstarted } }, connection)
        .finally(head?.resume)
      // One answered as a repair began is the owner's answer for the reading it was asked of: only the same reading, in
      // the repaired listing, takes it.
      if (row && reading) await this.#afterRepair(reading, conversationId)
      if (row && (this.#session !== connection || this.#entries.get(conversationId) !== entry || !reading?.authorized(row) || accepts && !accepts(value)))
        throw new Error("This Session has changed. Open it again from its Thread.")
      // A batch can retire the joined reads even when the listing still has the same revision.
      // Never let an older reply restore a file refused or replaced in the meantime.
      if (channel === "mako:read-live-file" && row && pending && this.#lookups.get(entry) === pending && peer?.path === path && value) {
        const [, path, purpose] = this.#inputs.of(channel).parse(args)
        if (!purpose || assetDigest(path)) reading?.output(row, path, value, !!purpose)
      }
      head?.observe(value)
      if (row && reading && snapshotRead(channel, args)) reading.answers(row).count++
      // A move could have changed owners. A deferred close can be answered by the gateway itself.
      if (runtime && peer && peer.direct !== "removed" && peer.path === path && peer.off === off &&
          this.#session === connection && this.#entries.get(conversationId) === entry &&
          !deferredWhenAsleep.has(channel) && channel !== "mako:thread-move" && channel !== "mako:live-fin" && channel !== "mako:thread-watched" &&
          (channel !== "mako:live-state" || LooseObjectSchema.safeParse(decodeRuntimeValue(value)).data?.id === journalId(conversationId)))
        this.#deviceBack(runtime, peer)
      if (conversationId.startsWith(VIEW_PREFIX) && value && channel.startsWith("mako:live-") && channel !== "mako:live-read" && !FILE_READS.has(channel)) {
        const state = LooseObjectSchema.safeParse(decodeRuntimeValue(value)).data
        const view = placedView(conversationId)
        if (view && state && channel === "mako:live-state") {
          if (state.id !== view.conversation || state.harness !== entry.harness) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
          return encodeRuntimeValue({ ...state, id: conversationId })
        }
        if (view && state && "session" in state) {
          const snapshot = LiveSummarySchema.safeParse(state).data
          if (snapshot && (snapshot.session.id === view.conversation || channel === "mako:live-snapshot")) {
            if (snapshot.session.id !== view.conversation || snapshot.session.harness !== entry.harness ||
                snapshot.sessionId !== view.session || snapshot.threadId !== entry.summary?.threadId)
              throw new AdmissionRefusedError(PEER_REFUSALS.placement)
            return encodeRuntimeValue({ ...snapshot, session: { ...snapshot.session, id: conversationId } })
          }
        }
      }
      if (!FILE_READS.has(channel)) return value
      // The receiving window loads a URL signed here for that owner.
      const owner: FileOwner = runtime ? { kind: "device", deviceId: runtime.slice("d-".length) } : { kind: "thread", threadId }
      return ownerFileRead(owner, value)
    }
    if (correlationId && desktopLookup(channel, entry.runtime)) {
      // A previous owner can forward a read after a move. Joining another request here can make
      // simultaneous readers wait on each other. Refuse only a return along the same incoming edge.
      const key = JSON.stringify([hostClient(), entry.runtime, correlationId, channel, hostHistoryPaging(), args])
      if (connection.forwardedReads.has(key)) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
      connection.forwardedReads.add(key)
      try { return await ask() }
      finally { connection.forwardedReads.delete(key) }
    }
    const opening = channel === "mako:read-live-file" && entry.runtime && !hostClient().startsWith(GATEWAY_CLIENT)
    if (opening || SHARED_LOOKUPS.has(channel)) {
      // A move replaces the entry. A batch, a write (on either side of it), a wake or a new session ends sharing.
      const key = JSON.stringify([channel, !!passive, hostHistoryPaging(), args, peer?.path])
      const pending = this.#lookups.get(entry) ?? new Map<string, Promise<EncodedValue>>()
      const earlier = pending.get(key)
      if (earlier) return earlier
      this.#lookups.set(entry, pending)
      const answer = ask(pending).finally(() => pending.delete(key))
      pending.set(key, answer)
      return answer
    }
    const changes = hostCallReplay(channel) !== "read"
    if (changes) this.#lookups.delete(entry)
    try { return await ask() }
    finally { if (changes) this.#lookups.delete(entry) }
  }

  /** `#call` to a Thread by its ID, for its conversation when it has one, or made ahead of a person's message. */
  async #callThread(threadId: string, channel: string, args: readonly unknown[], how: { entry?: Entry; conversationId?: string; runtime?: string | undefined; correlationId?: string | undefined; ahead?: boolean; passive?: boolean; refuseUnstarted?: boolean; signal?: AbortSignal }, connection?: Connection): Promise<EncodedValue> {
    const { session, deviceId } = connection ?? await this.#connected()
    const actor: Actor = { kind: "client", client: "desktop", deviceId }
    // Another device's conversation is answered by that device's runtime, through the cloud.
    const calls: GatewayHostCallsOptions = how.runtime ? { runtimeId: how.runtime, actor, history: hostHistoryPaging() } : { threadId, actor, history: hostHistoryPaging() }
    if (how.ahead) calls.ahead = true
    if (how.passive) calls.passive = true
    if (how.refuseUnstarted) calls.refuseUnstarted = true
    const gateway = gatewayHostCalls(session, calls)
    const correlationId = safeCorrelation(how.correlationId ?? hostCorrelation()) ?? randomUUID()
    // An upload or reconnect can outlast the listing that admitted the call.
    const current = () => {
      if (how.entry?.listed && this.#entries.get(how.entry.conversationId) !== how.entry)
        throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    }
    const upload: UploadCall = (op, parts) => {
      const send = gateway.call(op, parts, correlationId)
      return sendWithRepeats(op, attempt => {
        how.signal?.throwIfAborted()
        current()
        return send(attempt, how.signal)
      }, { ...how, threadId, correlationId, log: this.#routes })
    }
    upload.destination = { session, key: JSON.stringify([deviceId, how.runtime, how.runtime ? undefined : threadId]) }
    if (channel === "mako:prepare-prompt-files") {
      const [, staged] = this.#inputs.of(channel).parse(args)
      if (staged.length > 100 || staged.some(file => !file.path || file.upload || file.data !== undefined))
        throw new AdmissionRefusedError("Attach up to 100 files from this device.")
      const files: PromptAttachment[] = []
      await prepareFiles(files, staged, 0, { staged: this.#options.staged, upload, signal: how.signal })
      // Keep the sender's path just until remotePromptArgs replaces its chip.
      return encodeRuntimeValue(files.map((file, index) => ({ ...file, path: staged[index]?.path })))
    }
    if (!how.runtime && this.#moveFailed.has(threadId) && makosOwnSend(channel, args)) {
      hostLog("cloud-conversations", "a cloud Thread whose move failed takes none of Mako's own sends until its person writes", { op: hostOperationName(channel), stage: "send", outcome: "held" })
      throw new CloudRecoveryError(false, how.conversationId)
    }
    const outgoing = await remotePromptArgs(this.#inputs, channel, args, this.#options.staged, upload)
    // An answer goes as one operation from its first try, and after a restart as that same one (`#sendKept`).
    const key = isHeldOnLoss(channel) ? answerKey(how.runtime ?? threadId, channel, args) : undefined
    const answer = key === undefined || !isHeldOnLoss(channel) ? undefined : { channel, key, operationId: this.#left.get(key)?.operationId ?? randomUUID() }
    let send = gateway.call(channel, outgoing, correlationId, answer?.operationId)
    // Whether an answer's tries go over a direct route to its device; each operation keeps to the path it first took.
    let direct = answer && this.#overDirect(how.runtime)
    // A call kept for the machine's next wake (a close) neither wakes it nor, answered by the cloud, says it's awake.
    const wakes = !deferredWhenAsleep.has(channel)
    const ended = wakes && !how.passive ? this.#calling(threadId) : undefined
    try {
      const signal = how.signal
      // A held write goes again as the same operation: its tries are numbered on from its first, up to the 8 an
      // operation's envelope counts (the gateway knows a repeat by its id; the number is for the logs).
      let tries = 0
      const repeat = () => {
        // A direct route to its device opened since an answer first went: its next try goes over it, as an operation of
        // its own, since one keeps to the path it first took (`directRoutedSession`). Its owner takes it once whichever
        // path gets there: an approval keeps one answer by its digest, a question's goes as its request. It refuses the
        // second when it took the first, which `HeldWrites` says as perhaps taken after a try that may have landed.
        if (answer && !direct && this.#overDirect(how.runtime)) {
          direct = true
          tries = 0
          send = gateway.call(channel, outgoing, correlationId)
        }
        return sendWithRepeats(channel, (_attempt, deadline) => {
          current()
          return send(Math.min(++tries, 8), signal && deadline ? AbortSignal.any([signal, deadline]) : signal ?? deadline)
        }, { ...how, threadId, correlationId, log: this.#routes })
      }
      const owner = how.runtime ?? threadId
      const again = this.#sendAgain(threadId, channel, outgoing, how, current, correlationId, gateway)
      // A Fin's, kept with where it's opened from: after a restart, it's known here only once it's opened again.
      const fin = how.entry?.finOf && how.entry.summary?.threadId ? { parent: how.entry.finOf.conversationId, thread: how.entry.summary.threadId } : undefined
      const value = answer
        ? await this.#deliverAnswer(owner, args, { ...answer, conversationId: how.conversationId ?? String(args[0]), correlationId, deviceId, ...fin && { fin } }, repeat)
        : again ? await this.#writes.deliver(JSON.stringify([owner, channel, args[0], ResentIdSchema.parse(args[1])]), { kind: "message", owner, conversationId: String(args[0]), requestId: ResentIdSchema.parse(args[1]) }, repeat, { again })
        : await repeat()
      if (hostCallReplay(channel) === "read") current()
      if (wakes) this.#heardAwake(threadId)
      return value
    } catch (error) {
      if (!how.runtime && error instanceof CloudRecoveryError) this.#heldForRecovery(threadId, "refused")
      throw error
    } finally {
      ended?.()
    }
  }




  /**
   * The account said device `deviceId` linked again: what waits for it goes, and its readers and checks follow. Its
   * reads start again only if this Mac had it away (`away`: the list held it quiet; found off here; or its reads paused
   * as its link dropped), as `#deviceBack` does: the account says it again after each refusal
   * as off, and a read still on its way on a device that's up would only be cut off and run there twice. One of those
   * that then fails as the link before dropped is read again at once (`linked`), as no other word may come.
   */
  #deviceLinked(deviceId: string, away: boolean): void {
    const runtime = "d-" + deviceId
    this.#writes.back(runtime)
    const peer = this.#peers.get(runtime)
    this.#reading?.linked(deviceId)
    if (away || peer?.off || this.#reading?.paused(deviceId)) this.#reading?.reconnect(deviceId)
    if (peer?.off) void this.#checkOwner(runtime, peer)
  }

  /**
   * How a message or steer whose answer was lost goes again once the link is back: to the host process the owner was
   * running before it first went (`epoch`, as its events last said), which takes it by its id or says it can't
   * (`live-resend.ts`). None where this Mac hasn't heard the owner's epoch: such a write is followed by its receipt.
   */
  #sendAgain(threadId: string, channel: string, outgoing: readonly unknown[], how: { entry?: Entry; signal?: AbortSignal; runtime?: string | undefined; conversationId?: string }, current: () => void, correlationId: string, gateway: ReturnType<typeof gatewayHostCalls>): SendAgain<EncodedValue> | undefined {
    const epoch = resentOnLoss.has(channel) ? how.entry?.summary?.epoch : undefined
    if (!epoch) return undefined
    let resend: ReturnType<typeof gateway.call> | undefined
    let tries = 0
    return async () => {
      // One operation for all of them: the owner settles each by the message's id, and the gateway answers a repeat of
      // one it answered as it did.
      resend ??= gateway.call("mako:live-resend", [outgoing[0], epoch, channel, runtimeArgs(outgoing)], correlationId)
      const send = resend
      let encoded: EncodedValue
      try {
        encoded = await sendWithRepeats("mako:live-resend", (_attempt, deadline) => {
          current()
          return send(Math.min(++tries, 8), how.signal && deadline ? AbortSignal.any([how.signal, deadline]) : how.signal ?? deadline)
        }, { ...how, threadId, correlationId, log: this.#routes })
      } catch (error) {
        // Lost on its way, it's held again. Any other failure, an owner too old to know the call among them, can't say.
        if (error instanceof RuntimeDisconnectedError) throw error
        return undefined
      }
      const answer = LiveResentSchema.safeParse(decodeRuntimeValue(encoded)).data
      if (!answer || answer.kind === "unproven") return undefined
      if (answer.kind === "refused") throw new AdmissionRefusedError(answer.reason)
      return { value: encodeRuntimeValue(answer.value) }
    }
  }

  #account(): CloudAccount {
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This Mac isn't signed in to Mako."))
    return account
  }

  #forgetPeers(): void {
    clearTimeout(this.#waking)
    this.#waking = undefined
    for (const peer of this.#peers.values()) peer.off?.checking?.abort()
    this.#peers.clear()
    this.#selected.reconcile()
    this.#lookups = new WeakMap()
  }

  /** One session as this Mac's device, opened again when the device changed with a sign-in. */
  async #connected(): Promise<Connection> {
    const account = this.#account()
    const deviceId = await account.deviceId()
    if (!deviceId) throw new Error(localWords("This Mac isn't signed in to Mako."))
    if (this.#session?.deviceId !== deviceId) {
      if (this.#session) this.#forgetPeers()
      this.#session?.session.close()
      const session = account.session((runtime, route) => {
        if (this.#session?.session === session) this.#routeChanged(runtime, route)
      })
      this.#session = { deviceId, session, forwardedReads: new Set() }
    }
    return this.#session
  }

  /**
   * Relays the Thread's events from the last one relayed. A stream that ends is followed again at once, then with a
   * backoff while it keeps failing (`followAgainInMs`). A Thread's stream is its log, gap-free from its first event;
   * another device's conversation streams only while watched, numbered once its gateway says so (`StreamCursor`), which
   * keeps the last few: a number skipped is asked for again from there, and one too old to have is read again whole
   * (`#reread`). While the conversation is at work, a stream silent for `SILENT_WHILE_WORKING_MS` has its connection
   * asked whether it's alive, so a stalled link is replaced in seconds.
   */
  #follow(entry: Entry): void {
    if (this.#closed || this.#following.has(entry.threadId)) return
    const follow: Follow = {}
    this.#following.set(entry.threadId, follow)
    const current = () => this.#following.get(entry.threadId) === follow && this.#entries.get(entry.conversationId) === entry
    const run = async () => {
      let failures = 0
      let gapsInRow = 0
      let failing = false
      let wakes = this.#wakes
      const cursor = new StreamCursor(entry.runtime ? "live" : "log", entry.runtime || this.#fromHead.has(entry.threadId) ? undefined : entry.seq)
      let readings: FollowRecorder | undefined
      let probedAt: number | undefined
      // An archived Thread takes nothing and says nothing: it isn't followed.
      while (!this.#closed && current() && !this.#list.archived().has(entry.threadId)) {
        let moved = false
        try {
          const connection = await this.#connected()
          const { session } = connection
          if (!current()) return
          const stream = entry.runtime ? entry.threadId : threadStream(entry.threadId)
          const after = entry.runtime ? cursor.resumeAfter() : (cursor.last ?? (this.#fromHead.has(entry.threadId) ? Number.MAX_SAFE_INTEGER : entry.seq))
          readings = this.#options.readings?.follow(stream, entry.summary?.session.title)
          // A runtime's stream resumes on the route it's taken from its place there (`StreamCursor.places`).
          const subscription = session.subscribe({ stream, after }, entry.runtime ? cursor.places() : undefined)
          follow.ready = false
          follow.subscription = subscription
          let openingHead = Infinity
          let gap = false
          // Opened, its link is sound once anything more comes on it while it's still open: its backoff starts over then.
          // Opening alone says only that the route is up, not that it stays up; a frame applied says it too.
          let hearing: (() => void) | undefined
          try {
            while (!gap) {
              let frame: EventFrame
              try {
                frame = await subscription.next(this.#working(entry) ? SILENT_WHILE_WORKING_MS : undefined)
              } catch (error) {
                if (!(error instanceof NothingArrivedError)) throw error
                // At work and silent: the link may have stalled. A ping it doesn't answer ends it, and this follows again.
                session.probe(stream, PROBE_ANSWER_MS)
                readings?.probe()
                probedAt = performance.now()
                continue
              }
              if (!current()) return
              const verdict = cursor.heard({ seq: frame.seq, text: frame.event.text, ...(frame.n !== undefined && { n: frame.n }) })
              // A numbered stream replays everything through its opening head before relaying new activity.
              if (verdict.kind === "notice" || verdict.kind === "reread") {
                openingHead = frame.seq
                follow.ready = true
                hearing ??= session.heardOn?.(stream, () => {
                  failures = 0
                  failing = false
                })
              }
              if (verdict.kind === "notice" || verdict.kind === "duplicate") continue
              if (verdict.kind === "reread") {
                // Its frames after this wait in the subscription: what the device's direct route sent goes to the windows first.
                if (await this.#caughtUpFromDirect(entry, cursor, frame.seq, connection)) continue
                // No longer followed by the time the device answered: nothing here to read again.
                if (!current()) return
                readings?.reread()
                this.#reread(entry)
                continue
              }
              if (verdict.kind === "gap") {
                follow.ready = false
                readings?.gap()
                readings?.followedAgain("gap")
                gap = true
                continue
              }
              // A gateway that doesn't number the stream numbers it by the clock: what came before the last is a repeat.
              if (!cursor.numbered && frame.seq <= entry.seq) continue
              this.#fromHead.delete(entry.threadId)
              entry.seq = frame.seq
              const fresh = entry.runtime && frame.seq > openingHead && frame.seq < DIRECT_SEQ_BASE && frame.stream === stream &&
                this.#session?.session === session && follow.subscription === subscription
              this.#relay(entry, frame.event.text, fresh ? frame.at : undefined)
              this.#saveSoon()
              failures = 0
              gapsInRow = 0
              failing = false
            }
          } finally {
            hearing?.()
          }
          // A number skipped: asked for again at once from the last one held, which the gateway serves from what it
          // kept. One gap after another is a stream that keeps failing.
          if (++gapsInRow <= 3) continue
        } catch (error) {
          if (this.#closed || !current()) return
          follow.ready = false
          // Its route moved (a device's direct route came up, went down or changed): followed again on the new one at
          // once, which is no failure.
          if (error instanceof RouteMovedError) {
            readings?.followedAgain("moved")
            moved = true
          } else {
            // Ended by its probe going unanswered, the link had gone silent; otherwise it closed, or couldn't be followed.
            readings?.followedAgain(!(error instanceof LinkClosedError) ? "failed" : probedAt !== undefined && performance.now() - probedAt < PROBE_ANSWER_MS * 2 ? "silent" : "closed")
            probedAt = undefined
            if (!failing) hostWarn("cloud-conversations", "a cloud Thread's events stopped; following again", { stage: "follow", outcome: "retry", reason: error instanceof LinkClosedError ? "closed" : "failed" })
            failing = true
          }
        }
        const woken = performance.now() - this.#wokeAt < WOKEN_MS
        if (this.#wakes === wakes) await this.#pause(woken || moved ? followAgainInMs(0) : followAgainInMs(failures++))
        if (this.#wakes !== wakes) {
          // Woken: the stream that ended went with the sleep, and the network may be back; no backoff carried over.
          wakes = this.#wakes
          failures = 0
        }
      }
    }
    // Followed for as long as the Thread lives, not for the call that began it (a move, a start): its lines name no caller.
    void withHostClient(hostClient(), run, hostHistoryPaging()).finally(() => {
      if (this.#following.get(entry.threadId) !== follow) return
      this.#following.delete(entry.threadId)
      this.#fromHead.delete(entry.threadId)
    })
  }

  /** Whether a followed conversation is at work, so silence on its stream may be a stalled link. */
  #working(entry: Entry): boolean {
    return entry.summary?.session.status === "running"
  }

  /**
   * A runtime's stream opened on the gateway from a place on the device's direct route, which the gateway can't resume
   * from, as it numbers the stream its own way: what the device's direct watchers were sent since, asked of it through
   * the gateway (`askDirectTail`), goes to the windows rather than a whole read. The gateway watched the conversation
   * before it said so, and the ask follows on its link to the device, so the two together miss nothing; a batch both
   * carry goes once (`#relay`). False when there's nothing to ask from, or the device has no tail that reaches so far
   * back, or is a build from before the call: the caller reads it again. A device that numbers its direct route by its
   * own numbers (`n`) is asked from the last one had, whichever route brought it, and answers from what it keeps for
   * both routes, however long ago the follower left its direct route.
   */
  async #caughtUpFromDirect(entry: Entry, cursor: StreamCursor, head: number, connection: Connection): Promise<boolean> {
    const place = cursor.places().direct
    const owned = streamConversation(entry.threadId)
    if (!entry.runtime || place === undefined || routeOf(head) !== "gateway" || owned?.runtimeId !== entry.runtime) return false
    const actor: Actor = { kind: "client", client: "desktop", deviceId: connection.deviceId }
    const tail = await askDirectTail(connection.session, entry.runtime, actor, owned.conversation, place, DIRECT_LIVE_FORM).catch((error: Error) => {
      hostLog("cloud-conversations", "a device didn't say what its direct route sent", { stage: "follow", outcome: "refused", error: errorMessage({ error }) })
      return undefined
    })
    // A conversation no longer followed here by now takes none of it (`#relay`).
    if (!tail) return false
    for (const line of tail.lines) this.#relay(entry, line)
    cursor.caughtUp(tail.head)
    hostLog("cloud-conversations", "a watched conversation's stream was picked up on the gateway where the direct route left it", { stage: "follow", outcome: "resumed", updates: tail.lines.length })
    return true
  }

  /** The relay's summary may trail the window or already be current. Neither tells us the next owner revision. */
  #reread(entry: Entry): void {
    this.#reading?.gap(entry.conversationId)
    this.#lookups.delete(entry)
    hostLog("cloud-conversations", "a watched conversation's stream can't be picked up where it was; its windows read it again", { stage: "follow", outcome: "reread" })
    this.#options.emit(encodeRuntimeEvent({ type: "live-stream-gap", id: entry.conversationId }))
    // A turn that ended in the gap sends no batch to say so. Until one comes, the rail takes its state from the list.
    if (!entry.listed) return
    this.#listLeads.add(entry)
    if (this.#list.known) this.#reconcile(new Set([journalId(entry.conversationId)]))
  }

  /** Waits `ms`, or less when the Mac wakes or this closes. */
  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const resume = () => {
        clearTimeout(timer)
        this.#pauses.delete(resume)
        resolve()
      }
      const timer = setTimeout(resume, ms)
      timer.unref()
      this.#pauses.add(resume)
    })
  }

  #relay(entry: Entry, line: string, gatewayAt?: string): void {
    // The Thread's object's own word on its machine, written into the stream as JSON: every conversation of the Thread
    // here shows it. Read only when the line says so, so a runtime's batches are never parsed for it.
    if (line.startsWith(MACHINE_NOTICE_PREFIX)) return this.#machineNotice(entry, line)
    const head = readEventLine(line)
    if (!head || head.channel !== "event") return
    // Only its host's events are a runtime's lines: the machine is up (woken by another device, or by its own work).
    // Its owner's events say it's there, on whichever route they came: a write held for that owner goes now. A cloud
    // Thread's owner is the Thread, which `#heardAwake` wakes. Another owner's events say nothing of it.
    if (entry.runtime && entry.runtime !== entry.threadId) this.#writes.back(entry.runtime)
    this.#heardAwake(entry.threadId)
    const address = placedView(entry.conversationId)
    if (head.type === "control-activity") {
      // The machine's host emits every conversation's; only this one's is this Thread's to show.
      const event = ControlActivityEventSchema.safeParse(JSON.parse(head.payload))
      if (!event.success) return
      const { activity } = event.data
      if (address && address.conversation === activity.conversationId) activity.conversationId = entry.conversationId
      const shown = this.#entries.get(activity.conversationId)
      if (shown?.threadId !== entry.threadId) return
      // A device's conversation comes on two routes, and the direct route's tail can arrive after the gateway already
      // brought a newer activity. An activity has no revision, so it's ordered by when it happened on the device: one
      // older than the last shown isn't shown. A cloud Thread's conversation comes on one route, as one log. A new
      // machine whose clock is behind the old one's can take it over, so its activity is shown as it comes.
      // The end of the source shown goes through even stamped before what it ended, as after the device's clock stepped
      // back; it never lowers the last time shown. A source that ended never comes back (the next preview gets a new
      // id), so what's heard of one after its end, its end again among it, is a repeat and goes no further. An older
      // source's end, and one of a device build from before sources had ids, is ordered by its time like any activity:
      // a source without an id is never taken for another.
      if (shown.runtime) {
        let seen = this.#activityAt.get(shown)
        if (!seen) this.#activityAt.set(shown, (seen = { at: -Infinity, ended: [] }))
        const source = activity.sourceId
        if (source !== undefined && seen.ended.includes(source)) return
        const endsShown = activity.sourceEnded === true && source !== undefined && source === seen.source
        if (activity.updatedAt < seen.at && !endsShown) return
        seen.at = Math.max(seen.at, activity.updatedAt)
        if (!activity.sourceEnded) seen.source = source
        else if (source !== undefined && seen.ended.push(source) > ENDED_SOURCES_KEPT) seen.ended.shift()
      }
      this.controlPreviews.activity(entry.threadId, activity)
      this.#options.emit({ type: "control-activity", payload: address ? JSON.stringify(event.data) : head.payload })
      return
    }
    // One subscription follows a Thread; a Thread moved from this Mac can carry several of its conversations.
    const target = head.type === "live-batch" && head.conversation
      ? address && address.conversation === head.conversation ? entry : this.#entries.get(head.conversation)
      : undefined
    if (!target || target.threadId !== entry.threadId || this.#entries.get(target.conversationId) !== target) return
    this.#lookups.delete(target)
    this.#listLeads.delete(target)
    // In the compact live form, read only by the windows, which hold what it was written against; this reads the fields
    // it carries as they are.
    const { batch } = LiveBatchLineSchema.parse(JSON.parse(head.payload))
    if (address) {
      if (target !== entry || batch.id !== address.conversation || (batch.session && batch.session.id !== batch.id)) return
      batch.id = entry.conversationId
      if (batch.session) batch.session.id = entry.conversationId
    }
    const relayed = this.#relayed.get(target.conversationId)
    if (relayed && relayed.epoch === batch.epoch && batch.revision <= relayed.revision) return
    this.#relayed.set(target.conversationId, { epoch: batch.epoch, revision: batch.revision })
    const compact = head.form === COMPACT_LIVE_FORM
    this.#options.readings?.follow(entry.runtime ? entry.threadId : threadStream(entry.threadId)).heard(batch.emittedAt, compact)
    const trace = sampledTrace(batch.trace)
    if (trace) hostLog("sync", "traced update heard", { trace, ...(batch.emittedAt !== undefined && { lagMs: Date.now() - batch.emittedAt }) })
    if (batch.trace && batch.emittedAt !== undefined) this.#options.liveLag?.({ heardMs: Math.max(0, Date.now() - batch.emittedAt), prompt: (batch.requests?.length ?? 0) > 0, compact })
    const previous = target.summary
    const before = previous?.session.status
    const promptedBefore = previous?.promptedAt
    const open = this.#heardRequests(target.conversationId, batch)
    if (target.summary) {
      const summary: LiveSummary = { ...target.summary, session: sessionAfter(target.summary.session, batch), revision: batch.revision }
      if (batch.epoch) summary.epoch = batch.epoch
      const promptedAt = promptedAfter(summary.promptedAt, batch)
      if (promptedAt !== undefined) summary.promptedAt = promptedAt
      target.summary = summaryOf(summary)
      this.#reading?.live(target.conversationId, batch.epoch, batch.revision)
    }
    // A turn ended there: a request of its reached its end in this batch, or the session stopped running with no
    // request's end heard since it began (a turn the harness began itself). The first holds however the batches fell (a
    // turn begun and ended in one, or a summary this Mac never had), and the stream replays from where this Mac left it,
    // so a turn that ended while it slept or lost the link is heard as it catches up. Each end is said once.
    const after = target.summary?.session.status
    if (gatewayAt && target === entry && entry.runtime && previous && after !== "closed") this.#gatewayActivity(entry.runtime, entry, previous, batch, gatewayAt)
    if (before !== "running" && after === "running") this.#endHeard.delete(target.conversationId)
    // Work began there: a turn, once as its session goes to running, carried by the request it's sending; and the
    // person's message or steer, which may come into a turn already running.
    if (before !== "running" && after === "running") this.#options.workStarted?.(target.conversationId, entry.threadId, [...open.values()].find((request) => request.status === "dispatching"))
    const promptedAt = target.summary?.promptedAt
    if (promptedAt !== undefined && promptedBefore !== undefined && promptedAt > promptedBefore) this.#options.workStarted?.(target.conversationId, entry.threadId, {})
    if (this.#endsRequest(target.conversationId, batch)) {
      this.#endHeard.add(target.conversationId)
      this.#options.turnEnded?.(target.conversationId, entry.threadId)
    } else if (before === "running" && after !== "running" && !this.#endHeard.delete(target.conversationId)) this.#options.turnEnded?.(target.conversationId, entry.threadId)
    // A roster or a page as what changed came over a direct route, and goes on so to the windows that read it (`DIRECT_LIVE_FORM`).
    const form = compact && isCompactBatch(batch) ? heardForm(batch) : undefined
    this.#options.emit({ type: "live-batch", conversation: target.conversationId, payload: address ? JSON.stringify({ type: "live-batch", batch }) : head.payload, ...(form && { form }) })
    this.#noteChange(target.conversationId)
  }

  /** A conversation's requests still to end, after a relayed batch: a whole list replaces them, changes and patches update them. */
  #heardRequests(conversationId: string, batch: Pick<HeardLiveBatch, "requests" | "requestChanges"> & Pick<CompactLiveBatch, "requestPatches">): Map<string, Pick<LiveRequest, "status" | "actor">> {
    const open = batch.requests ? new Map<string, Pick<LiveRequest, "status" | "actor">>() : this.#open.get(conversationId) ?? new Map<string, Pick<LiveRequest, "status" | "actor">>()
    for (const request of [...batch.requests ?? [], ...batch.requestChanges ?? []]) open.set(request.id, { status: request.status, ...(request.actor && { actor: request.actor }) })
    for (const patch of batch.requestPatches ?? []) {
      const held = open.get(patch.id)
      if (held && patch.set?.status) open.set(patch.id, { ...held, status: patch.set.status })
    }
    for (const [id, request] of open) if (ENDED_REQUEST.has(request.status)) open.delete(id)
    this.#open.set(conversationId, open)
    return open
  }

  /**
   * Whether a relayed batch carries a request of the conversation reaching its end for the first time: a turn ended. A
   * whole list (one went away, or they reordered) restates requests that ended long ago, which are noted, never said.
   */
  #endsRequest(conversationId: string, batch: Pick<HeardLiveBatch, "requests" | "requestChanges"> & Pick<CompactLiveBatch, "requestPatches">): boolean {
    const ended = this.#ended.get(conversationId) ?? new Set<string>()
    this.#ended.set(conversationId, ended)
    const note = (id: string) => {
      ended.add(id)
      for (const oldest of ended) {
        if (ended.size <= ENDED_KEPT) break
        ended.delete(oldest)
      }
    }
    for (const request of batch.requests ?? []) if (ENDED_REQUEST.has(request.status)) note(request.id)
    const changed = [...(batch.requestChanges ?? []), ...(batch.requestPatches ?? []).flatMap((patch) => (patch.set?.status ? [{ id: patch.id, status: patch.set.status }] : []))]
    const fresh = changed.filter((request) => ENDED_REQUEST.has(request.status) && !ended.has(request.id))
    for (const request of fresh) note(request.id)
    return fresh.length > 0
  }

  #machineNotice(entry: Entry, line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    const notice = ThreadMachineNoticeSchema.safeParse(parsed)
    if (!notice.success) return
    const conversationIds = [...this.#entries.values()].filter((each) => each.threadId === entry.threadId).map((each) => each.conversationId)
    if (!conversationIds.length) return
    hostLog("cloud-conversations", "the cloud's word on a cloud Thread's work", { stage: "machine", state: notice.data.state, savedAt: notice.data.savedAt ?? -1 })
    if (notice.data.state === "failed") this.#heldForRecovery(entry.threadId, "notice")
    this.#options.emit(encodeRuntimeEvent({ type: "cloud-machine-notice", conversationIds, notice: notice.data }))
  }

  /**
   * Its agent worked: a window on its folder reads it again `CHANGED_MS` after the first batch of a burst, and no
   * sooner than `CHANGED_FLOOR_MS` after the last time it was told. Later batches of the burst ride on the one waiting.
   */
  #noteChange(conversationId: string): void {
    const changed = this.#options.changed
    const held = this.#changes.get(conversationId)
    if (!changed || held?.timer) return
    const told = held?.told ?? -Infinity
    const costMs = held?.costMs
    const timer = setTimeout(() => {
      this.#changes.set(conversationId, { told: Date.now(), costMs: this.#changes.get(conversationId)?.costMs })
      changed(conversationId)
    }, Math.max(CHANGED_MS, told + changedFloor(costMs) - Date.now()))
    timer.unref()
    this.#changes.set(conversationId, { told, timer, costMs })
  }

  /** Hears the account's list of Threads change, and reads it whole once. */
  #watchList(): void {
    const account = this.#options.account()
    if (this.#closed || this.#unlisten) return
    if (!account?.onThreadListings) return this.#ownerCheck.none()
    this.#unlisten = account.onThreadListings((heard) => {
      if (heard === "account-changed") {
        const current = account.currentDevice?.()
        // An entitlement change refreshes the hosted choices but leaves personal device access intact.
        if (current && this.#reading?.sameProfile(current.account, current.device)) {
          this.#continuable = false
          return this.#gatewayBack("linked")
        }
        this.#session?.session.close()
        this.#session = undefined
        this.#forgetPeers()
        this.#writes.drop("all", "account")
        this.#accountId = undefined
        this.#repairThrough = 0
        this.#completeListing = false
        this.#suspendProjects()
        this.#waitingChanges.clear()
        this.#reading?.account(current?.account, current?.device)
        this.#askedNames.clear()
        this.#deviceNames.clear()
        this.#deviceKinds.clear()
        this.#taking.clear()
        this.#resetDeferred()
        this.#unsettled.clear()
        clearTimeout(this.#takeAgain)
        this.#takeAgain = undefined
        this.#conflicts.clear()
        this.#list.clear()
        // Another account's list is another list: what the old one's failures spent says nothing of it.
        this.#clearListFailure()
        this.#reconcile()
        this.#ownerCheck.away("account")
        void this.#readList()
        return
      }
      // The link opened again: what the account said while it was down may be a continue of this Mac's.
      if (heard === "linked") return this.#gatewayBack("linked")
      // The stream skipped a number: the list is read whole again, replacing what's held in one step.
      if ("gap" in heard) {
        this.#options.readings?.listGap(heard.gap)
        if (this.#reading) this.#repairThrough = Math.max(this.#repairThrough, heard.gap.seq)
        this.#completeListing = false
        this.#suspendProjects()
        this.#reading?.gap()
        this.#publishListings()
        this.#ownerCheck.away("gap")
        return void this.#readList()
      }
      const tail = this.#projectEvents
      if (tail && heard.seq === tail.seq + 1) tail.seq = heard.seq
      else this.#projectEvents = { after: heard.seq - 1, seq: heard.seq }
      this.#options.readings?.listHeard(heard.seq)
      if (heard.event.type === "sessions-listed") for (const row of heard.event.sessions) if (row.changedAt) this.#options.readings?.listChanged(row.changedAt)
      const named = this.#named(heard)
      const event = heard.event
      const returning = event.type === "sessions-listed" ? new Set(event.sessions.filter(row => !this.#takesHere(row.session)).map(row => row.session)) : undefined
      // The account says a device linked again (`device-quiet` with no `since`) after it went quiet, and after any call
      // to it the gateway refused as off, whether or not it called it quiet: so a word for a device the list never held
      // quiet changes nothing listed, yet sends what waits for that device.
      const seq = this.#list.seq
      // One heard before the list is read (as this host starts, or after another account signed in, which lets every
      // held write go) has nothing to send: nothing is held for a device until the list is read, and a call the gateway
      // refuses as off after that gets its own word at the device's next link.
      const linked = event.type === "device-quiet" && event.since === null && seq !== undefined && heard.seq > seq ? event.deviceId : undefined
      const away = !!linked && this.#list.quiet().some((quiet) => quiet.deviceId === linked)
      if (away && linked) this.#retirementDevices.delete(linked)
      if (this.#list.heard(heard)) {
        if (event.type === "device-quiet") {
          const peer = this.#peers.get("d-" + event.deviceId)
          if (peer) {
            delete peer.answeredQuiet
            peer.off?.checking?.abort()
          }
        }
        // Only the rows the change names are looked at again: one Session's state, while hundreds are listed.
        this.#reconcile(named)
        if (event.type === "messages-waiting") {
          this.#takeWaiting(new Set([event.session]))
          this.#retoldWaiting(event.session)
        } else if (returning?.size) {
          for (const [id, session] of this.#unsettled) {
            const taking = this.#taking.get(id)
            if (taking && returning.has(session) && this.#takesHere(session)) taking.relisted = true
          }
          this.#takeWaiting(returning)
        }
        if (heard.event.type === "device-quiet" && heard.event.deviceId === this.#device) this.#ownerCheck.quiet(this.#heldQuiet())
      }
      // A list read once stays in step from the stream. One whose read failed waits for what can cure it (`#cure`):
      // the account relaying a change shows its service answering.
      else if (!this.#list.known && !this.#listFailure) void this.#readList()
      if (this.#listFailure) this.#cure("word")
      if (linked) {
        this.#deviceLinked(linked, away)
      }
    })
    // A read that failed after a gap or a new link left what it was for undone (the gap repaired, the owner check
    // answered), and the stream may say nothing more for hours. The link's heartbeat answering and the cloud answering
    // another call are each a sign it may go now (`#cure`).
    this.#unanswered = account.onAccountAnswered?.(() => this.#cure("pong"))
    this.#unrequested = account.onCloudRequest?.((call) => {
      // The list read's own calls fail and answer with it, so they say nothing of the rest of the cloud: not that it's
      // down, not that it's back, and no sign the list may go now.
      if (LIST_READ_ROUTES.has(call.route)) return
      const down = call.outcome === "unreachable" ? "unreachable" : call.status !== undefined && call.outcome !== "ok" ? answeredFailure(call.status) : undefined
      // A refusal of another call says nothing of the cloud's service, or of the list.
      if (down === "refused") return
      if (down) return void (this.#cloudDown = down)
      if (call.outcome !== "ok") return
      const failed = this.#listFailure
      // Only a call begun after the read it's heard against began is news of the list.
      const begun = performance.now() - call.ms
      const news = failed !== undefined && (this.#listing ? begun > this.#readBegan : begun >= failed.at)
      // The cloud answering again after the list's last read failed while it failed other calls the same way: what the
      // list lacked may be back, so each cure has its read again. A list that failed while the rest answered, or failed
      // another way, says nothing of it, so a route that keeps failing and answering never reads it again.
      if (news && failed.downWith && this.#cloudDown) {
        failed.tried.clear()
        failed.downWith = false
      }
      this.#cloudDown = undefined
      if (news) this.#cure("answer")
    })
    // A call heard answering as its answer began whose body then stalled or broke off: the cloud went quiet under it, as
    // unreachable as no answer, so the call that answers after it is the cloud back. The list's own say nothing of the rest.
    this.#unstalled = account.onCloudAnswer?.((body) => {
      if (!LIST_READ_ROUTES.has(body.route)) this.#cloudDown = "unreachable"
    })
    void this.#readList()
  }

  /**
   * Reads the list again on a sign that what made its last read fail may be gone, once per sign for each way it fails in
   * a row (`listCures`): a pong of the account's link, the cloud answering another call, the account relaying a change.
   * A change reads it too, whatever the kind (a new link, a wake, a gap, another account, a relist). A read a sign gave
   * that fails the same way says that sign isn't what it lacked, so a cloud that keeps failing the list while it answers
   * the rest is read a few times at most, not on every answer: there's no timer and no loop. Only the cloud answering
   * again after another call of its own went unanswered or failed gives each sign its read back.
   */
  #cure(sign: ListCure): void {
    const failed = this.#listFailure
    if (!failed || !listCures(failed.kind).includes(sign) || failed.tried.has(sign)) return
    if (this.#listing) return void this.#heldCures.add(sign)
    failed.tried.add(sign)
    void this.#readList()
  }

  /**
   * The conversations a change to the list is about, as the list holds them before it and as the change says them (a
   * Session that moved may be another conversation now); undefined when it may change any row: a device going quiet
   * or coming back, a Thread archived or taken back.
   */
  #named(heard: AccountListHeard): ReadonlySet<string> | undefined {
    const { event } = heard
    const named = new Set<string>()
    const held = (session: string) => {
      const conversation = this.#list.sessions().get(session)?.conversation
      if (conversation !== undefined) named.add(conversation)
    }
    if (event.type === "sessions-listed") for (const row of event.sessions) {
      named.add(row.conversation)
      held(row.session)
    }
    else if (event.type === "sessions-unlisted") for (const session of event.sessions) held(session)
    else if (event.type === "messages-waiting") held(event.session)
    else return undefined
    return named
  }

  /**
   * The account's list, read whole: at start, after a wake, a sign-in, a gap, and each time the account's link opens.
   * A read asked for while one is under way joins it, and it's read once more if an away ended after it began: only a
   * read begun after that is the account's word on this Mac's own Sessions (`OwnerCheck`).
   */
  #readList(): Promise<void> {
    this.#listing ??= (async () => {
      for (;;) {
        const generation = this.#ownerCheck.asking()
        this.#repairStalls(false)
        try {
          const account = this.#options.account()
          const accountId = account?.sessionListings ? await account.id() : undefined
          if (this.#closed) return
          if (this.#ownerCheck.behind(generation)) continue
          if (!account?.sessionListings || !accountId) {
            this.#suspendProjects()
            if (account && !accountId) this.#reading?.account(undefined)
            // Signed out, the list has no account to be read for, nor to fail for: it waits on a sign-in, which reads it.
            if (!account || account.sessionListings) {
              this.#clearListFailure()
              this.#options.readings?.listRead({ signedOut: true })
            }
            return this.#ownerCheck.none()
          }
          account.checkAccountWaiting?.()
          try {
            const deviceId = await account.deviceId()
            this.#readBegan = performance.now()
            const [listings, devices, blocked] = await Promise.all([account.sessionListings(), account.devices?.().catch(() => undefined), account.cloudBlocked?.()])
            // A sign-in can change while the old account's response is in flight. Never restore its routes.
            if (this.#ownerCheck.behind(generation)) continue
            if (this.#closed) return
            if (this.#device !== deviceId || this.#accountId !== accountId) {
              this.#resetDeferred()
              // What another account or device was refused is never named: the first pass for this one forgets it, a
              // sign-out leaving it unnamed until then (`#accountId` goes with the account).
              this.#unrepaired.clear()
            }
            // A stale full snapshot cannot account for missing per-key events. Keep the affected
            // views paused until a later link supplies the missing range. It isn't the list read whole, so the area
            // stands as it did.
            if (listings.seq < this.#repairThrough) return
            const failed = this.#listFailure
            this.#clearListFailure()
            this.#options.readings?.listRead(failed ? { ok: true, failedReads: failed.reads, failingMs: Date.now() - failed.since } : { ok: true })
            this.#repairThrough = 0
            this.#device = deviceId
            this.#reading?.account(accountId, deviceId)
            if (devices) {
              for (const removed of this.#reading?.devices(devices) ?? []) this.revoked(removed)
            }
            for (const device of devices?.devices ?? []) this.#heardDevice(device)
            this.#accountId = accountId
            this.#continuable = blocked === undefined
            const previous = new Set(this.#list.allWaiting().keys())
            const firstList = !this.#list.known
            const changed = this.#list.listed(listings)
            const membership = !!devices && devices.current === deviceId && devices.devices.every(device => !!device.kind)
            this.#completeListing = membership && this.#list.seq === listings.seq
            // AccountSessions merges later events into the snapshot. Project setup
            // can use that exact result without changing history's deletion rules.
            const tail = this.#projectEvents
            const roster = this.#completeListing || (membership && !!tail && tail.after <= listings.seq && tail.seq === this.#list.seq)
            if (!roster) this.#suspendProjects()
            if (this.#recent && this.#awaitingRoster) hostLog("project-sync", "Project roster", {
              state: !membership ? "membership-unconfirmed" : !roster ? "incomplete" : this.#completeListing ? "current" : "caught-up",
            })
            if (changed || firstList || this.#reading) this.#reconcile()
            else this.#archivedNow()
            for (const peer of this.#peers.values()) for (const entry of peer.off?.readers ?? []) {
              const session = entry.summary?.sessionId
              if (session && (previous.has(session) || this.#list.allWaiting().has(session) || this.#waitingReplies.has(entry))) {
                this.#waitingReplies.delete(entry)
                this.#retold(entry)
              }
            }
            this.#takeWaiting()
            if (deviceId) this.#sendKept(accountId, deviceId)
            this.#ownerCheck.read(generation, this.#heldQuiet())
            this.#retirementDevices.clear()
            if (this.#completeListing && devices && !this.#ownerCheck.behind(generation)) {
              for (const device of devices.devices) this.#retirementDevices.add(device.id)
              this.replayDone?.()
            }
            if (devices && devices.current === deviceId) {
              this.#reading?.reconnect()
              if (this.#awaitingRoster && roster) {
                this.#awaitingRoster = false
                this.#recentRows()
              }
              this.#publishListings([], true)
              this.#resumeReaders()
            }
            // No changed row to prompt an open window. Ask once per unreachable owner, never per listing.
            for (const [runtime, peer] of this.#peers) {
              if (peer.off && !peer.direct) void this.#checkOwner(runtime, peer)
            }
          } catch (error) {
            this.#retirementDevices.clear()
            // Its reads already went again where a kept connection closed under them. What can cure how it failed
            // decides when it's read again (`#cure`), never a timer. The sync area says it's failing meanwhile, a line
            // each time how it fails changes. A sign-out or switch under it is no failure: the account's change reads
            // the list again.
            const kind = cloudFailure({ error })
            if (kind !== undefined) this.#listFailed(kind, errorMessage({ error }), failureRetryAfterMs({ error }))
          }
          // A newer link or wake joined this read. Its own request is still due even when the old link failed.
          if (!this.#ownerCheck.behind(generation)) return
        } finally {
          // Ended with the repair incomplete and no read of the list after it: windows say so. The event and the
          // refusals of the reads that waited travel apart (the event stream, each read's reply), so a window may hear
          // either first, and its components follow whichever comes.
          if (!this.#ownerCheck.behind(generation)) this.#repairStalls(!!this.#reading?.repairing)
          this.#passEnded(generation)
        }
      }
    })().finally(() => {
      this.#listing = undefined
      this.#passEnded(Infinity)
      const held = [...this.#heldCures]
      this.#heldCures.clear()
      // One at a time: the first starts a read, and the rest are held again until it ends.
      for (const sign of held) this.#cure(sign)
    })
    return this.#listing
  }

  /**
   * A read of the list failed, `kind` and in `words`. Failing another way is a new run: each cure has its read again. A
   * busy cloud that said when to ask again (`retryMs`) is read again then: its own time, not a guess.
   */
  #listFailed(kind: CloudFailure, words: string, retryMs?: number): void {
    const last = this.#listFailure
    const run = last?.kind === kind ? last : undefined
    const tried = run?.tried ?? new Set<ListCure>()
    const failed: ListFailure = { kind, since: last?.since ?? Date.now(), reads: (last?.reads ?? 0) + 1, tried, at: performance.now(),
      downWith: this.#cloudDown === kind }
    // Its time is a sign like the others: a read it gave that fails busy again, saying a time again, doesn't wait on that
    // one, so a cloud that keeps saying "now" is read once more, not back to back. A time past the list's longest wait is
    // none (`LONGEST_LIST_WAIT_MS`).
    const time = retryMs !== undefined && retryMs <= LONGEST_LIST_WAIT_MS && listCures(kind).includes("after") && !tried.has("after") && !this.#closed
      ? retryMs : undefined
    // The cloud's newest time moves the read it promised, and an older time that came while this read was out is
    // replaced, not read now. A failure that names none, as a read the person asked for that was busy again, leaves the
    // promise standing. Only another run, or the list read, takes it back. A timer not carried is cleared, so none is
    // left to read a later run.
    if (time !== undefined || !run) this.#heldCures.delete("after")
    if (time !== undefined) {
      failed.wait = { timer: setTimeout(() => this.#cure("after"), time), ms: time }
      failed.wait.timer.unref()
    } else if (run?.wait && !tried.has("after")) failed.wait = run.wait
    if (failed.wait !== last?.wait) clearTimeout(last?.wait?.timer)
    this.#listFailure = failed
    const signsLeft = listCures(kind).some((sign) => !tried.has(sign) && (sign !== "after" || failed.wait !== undefined))
    this.#options.readings?.listRead({ failed: kind, error: words, reads: failed.reads, failingMs: Date.now() - failed.since, signsLeft,
      ...failed.wait && { retryMs: failed.wait.ms } })
  }

  /** The list stands read, or for no account: no failure, no sign held, and no read the cloud's time asked for. */
  #clearListFailure(): void {
    clearTimeout(this.#listFailure?.wait?.timer)
    this.#listFailure = undefined
    this.#heldCures.clear()
    this.#cloudDown = undefined
  }

  /** Tells windows whether the listing's repair stalled (`live-repair`), as that changes. */
  #repairStalls(stalled: boolean): void {
    if (this.#stalled === stalled) return
    this.#stalled = stalled
    hostLog("cloud-conversations", stalled ? "the account's Threads couldn't be read again whole; read again when a Thread of another device's is read" : "the account's Threads are read again", { stage: "repair", outcome: stalled ? "stalled" : "reading" })
    this.#options.emit(encodeRuntimeEvent({ type: "live-repair", stalled }))
  }

  /** A pass of `#readList` begun at `generation` ended, however: the reads that waited for it are judged now. */
  #passEnded(generation: number): void {
    let reads = 0
    for (const [waited, ended] of this.#passWaiters) {
      if (waited > generation) continue
      this.#passWaiters.delete(waited)
      for (const end of ended) end()
      reads += ended.length
    }
    if (reads) hostLog("cloud-conversations", "reads waited for the account's Threads to be read again", {
      stage: "repair", outcome: this.#reading?.repairing ? "unrepaired" : "repaired", reads })
  }

  /** The list holds this Mac quiet in a way the account continues its Sessions from: a continue may begin any moment. */
  #heldQuiet(): boolean {
    return this.#continuable && this.#list.quiet().some((quiet) => quiet.deviceId === this.#device && quiet.continues === true)
  }

  /**
   * A device reports by Session. Windows call by conversation ID, which two independent journals
   * can share. Resolve that discrepancy before choosing a route, including for passive reads.
   */
  #selectRows(rows: ListedSession[], only?: ReadonlySet<string>): ListedSession[] {
    const candidates = new Map<string, ListedSession[]>()
    for (const row of rows) {
      if (row.conversation.startsWith(VIEW_PREFIX)) continue
      const group = candidates.get(row.conversation)
      if (group) group.push(row)
      else candidates.set(row.conversation, [row])
    }
    const journals = this.#options.threads?.()?.journalPlacements(candidates.keys())
    this.#views.clear(this.#listedConversations, only)
    if (only) {
      for (const id of only) {
        this.#listedConversations.delete(id)
        this.#otherJournals.delete(id)
      }
    } else {
      this.#listedConversations.clear()
      this.#otherJournals.clear()
    }
    const selected: ListedSession[] = []
    for (const [id, group] of candidates) {
      const local = journals?.get(id)
      const here = !!local || this.#options.hasJournal?.(id)
      const matches = here ? group.filter(row => row.session === local?.session && row.thread === local.thread) : group
      const held = this.#entries.get(id)
      const previous = this.#conflicts.get(id) ?? (held?.listed ? held.summary?.sessionId : undefined)
      const account = this.#accountId
      const split = account && this.#views.split(id, group.length > 1 || (!!here && !matches.length) ||
        (!!previous && previous !== group[0]?.session))
      const row = matches.length === 1 && (here || !split) ? matches[0] : undefined
      if (split && account) {
        // Two Sessions at the same runtime and ID have no distinct stream. Never guess.
        const owners = new Set<string>()
        const ambiguous = new Set<string>()
        for (const item of group) if (item.runsOn.kind === "device") {
          if (owners.has(item.runsOn.deviceId)) ambiguous.add(item.runsOn.deviceId)
          owners.add(item.runsOn.deviceId)
        }
        for (const item of group) {
          if (item === row || item.runsOn.kind !== "device" || item.runsOn.deviceId === this.#device ||
              item.capture || item.move || item.state === "moving" || ambiguous.has(item.runsOn.deviceId) ||
              this.#peers.get("d-" + item.runsOn.deviceId)?.direct === "removed" ||
              !this.#list.sessions().has(item.session)) continue
          const address = this.#views.add(account, item)
          this.#listedConversations.set(address, item)
          selected.push(item)
        }
      }
      if (here && group.length > matches.length) {
        const callers = group.flatMap(other => other !== row && other.runsOn.kind === "device"
          ? [`gateway:desktop:${other.runsOn.deviceId}`] : [])
        this.#otherJournals.set(id, new Set(callers))
      }
      // With no journal here there is no tie breaker. A stale tab must never silently
      // follow the survivor if the Session it opened was the one withdrawn.
      if ((!here && !row) || (previous && previous !== (local?.session ?? row?.session))) {
        this.#conflicts.set(id, previous)
        this.#listedConversations.set(id, undefined)
        continue
      }
      this.#conflicts.delete(id)
      this.#listedConversations.set(id, row)
      if (row && this.#list.sessions().has(row.session)) selected.push(row)
    }
    return selected
  }

  /**
   * Holds the conversations known from the account's list to it: a Session another device has (in the cloud or on
   * itself) is listed here, changed as the list changes, and gone when it leaves it. This Mac's own Sessions, and the
   * cloud conversations this Mac started or moved, are never touched, and one a window opened goes on from its own
   * batches, which say more and sooner, but for whether its device is quiet (a quiet device sends no batches) and its
   * Thread's name (no batch carries it): those are the list's to say of every conversation, followed or not. Windows hear what changed and list it as they list a
   * conversation at boot. Personal desktops can refresh display pages passively. This never wakes a machine.
   *
   * `only` limits it to those conversations, as when the sessions this Mac keeps changed (`nativeChanged`). A row whose
   * keeping this Mac can't say yet (its catalog isn't read, or is being read again) is left as it is, listed or not:
   * a list replaces only what it's the word on.
   */
  #reconcile(only?: ReadonlySet<string>): void {
    this.#archivedNow()
    const picked = (conversation: string) => !only || only.has(journalId(conversation))
    const wanted = new Map<string, { row: ListedSession; threadId: string; runtime?: string; where: string; quietSince: string | undefined; archived?: true }>()
    const undecided = new Set<string>()
    // An archived cloud Thread can also have an active row until the list catches up.
    const archivedRows = new Map<string, ListedSession>()
    for (const archived of this.#list.archived().values())
      for (const row of archived.sessions) if (picked(row.conversation)) archivedRows.set(row.session, row)
    const active = [...this.#list.sessions().values()].filter(row => picked(row.conversation))
    for (const row of active) archivedRows.delete(row.session)
    const rows = this.#selectRows([...active, ...archivedRows.values()], only)
    for (const row of archivedRows.values()) {
      if (this.#listedConversations.get(row.conversation) !== row || row.runsOn.kind !== "cloud") continue
      wanted.set(row.conversation, { row: { ...row, state: "idle" }, threadId: row.runsOn.threadId, where: CLOUD_FOLDER_WHERE, quietSince: undefined, archived: true })
    }
    const executions = this.#tookElsewhere(rows, this.#executions(rows))
    for (const row of rows) {
      const continued = row.continued
      const own = executions.get(row.session)
      // A row from before this Mac took the Session back names a continue that's over.
      if (continued && continued.from === this.#device && continued.phase !== "failed" && own?.state === "here" && own.generation <= row.generation) this.#options.continued?.(row.session, own.generation, continued)
      if (!this.#listable(row, executions)) continue
      if (row.runsOn.kind === "device") {
        if (row.runsOn.deviceId === this.#device) continue
        // A Session that moved from here to that device: its native session stays in this Mac's harness store, and
        // isn't this Mac's to run.
        const kept = this.#views.id(row) !== row.conversation || this.#movedAway(row, executions) ? false : this.#keptHere(row)
        if (kept === undefined) {
          undecided.add(row.conversation)
          continue
        }
        if (kept) continue
        const owner = listedOwner(row)
        if (owner.kind !== "device") continue
        const name = this.#deviceNames.get(owner.deviceId)
        if (name === undefined && (!this.#reading || this.#reading.known)) this.#nameDevice(owner.deviceId)
        wanted.set(this.#views.id(row), { row, threadId: owner.stream, runtime: owner.runtimeId, where: name ?? "another computer", quietSince: this.#list.quietSince(owner.deviceId) })
      } else if (!this.#options.returning?.(row.runsOn.threadId)) wanted.set(row.conversation, { row, threadId: row.runsOn.threadId, where: CLOUD_FOLDER_WHERE, quietSince: undefined })
    }
    // How many conversations each Thread has here: one that leaves the last of its Thread's stops its following.
    const perThread = new Map<string, number>()
    for (const entry of this.#entries.values()) perThread.set(entry.threadId, (perThread.get(entry.threadId) ?? 0) + 1)
    const unlisted: string[] = []
    // Deleting from a Map as it's walked is safe: the walk goes on past what went.
    for (const entry of this.#entries.values()) {
      if (entry.finOf && !wanted.has(entry.conversationId)) {
        if (!this.#conflicts.has(entry.conversationId) && this.#entries.get(entry.finOf.conversationId) === entry.finOf &&
            this.#accountId && !this.#list.archived().has(entry.threadId)) continue
      } else if (!entry.listed || !picked(entry.conversationId) || undecided.has(entry.conversationId) || wanted.get(entry.conversationId)?.threadId === entry.threadId) continue
      if (!this.#conflicts.has(entry.conversationId) && this.#awaitsList(entry.conversationId)) continue
      // Removal and replacement may arrive in separate deltas. Remember only an open
      // viewer's identity until that Session returns or the account changes.
      if (!entry.finOf && !placedView(entry.conversationId) && this.#accountId && this.#openedHistory.has(entry) && !entry.readerClosed && entry.summary?.sessionId &&
          !this.#listedConversations.has(entry.conversationId) && !wanted.has(entry.conversationId))
        this.#conflicts.set(entry.conversationId, entry.summary.sessionId)
      this.#entries.delete(entry.conversationId)
      this.#copyHistory.released(entry.conversationId)
      this.#heardRows.delete(entry.conversationId)
      this.controlPreviews.forget(entry.conversationId)
      this.#capturing.delete(entry.conversationId)
      unlisted.push(entry.conversationId)
      const left = (perThread.get(entry.threadId) ?? 1) - 1
      perThread.set(entry.threadId, left)
      if (left <= 0) {
        this.#following.get(entry.threadId)?.subscription?.close()
        this.#following.delete(entry.threadId)
        this.#fromHead.delete(entry.threadId)
      }
    }
    for (const id of wanted.keys()) this.#startedOn.delete(id)
    const listed: LiveListing[] = []
    const everyRow = [...this.#list.sessions().values()]
    const quiet = this.#list.quiet()
    for (const [id, { row, threadId, runtime, where, quietSince, archived }] of wanted) {
      const known = this.#entries.get(id)
      if (known?.finOf) delete known.finOf
      if (known && !known.listed) {
        // A cloud conversation this Mac started or moved: its machine's row says when the person last wrote to it, from
        // any device, which every rail ranks its project by. Its windows hear that in its batches while it's followed.
        const promptedAt = laterPrompt(known.summary?.promptedAt, listedPromptedAt(row))
        // And where its machine runs: one of the person's own machines, by its name, which its place shows.
        const placedOn = this.#placedName(row)
        if (known.summary && placedOn !== known.summary.placedOn) {
          const next: LiveSummary = { ...known.summary }
          if (placedOn) next.placedOn = placedOn
          else delete next.placedOn
          known.summary = next
          if (!this.#following.has(known.threadId)) listed.push(known.summary)
          this.#saveSoon()
        }
        if (known.summary && promptedAt !== undefined && promptedAt !== known.summary.promptedAt) {
          known.summary = { ...known.summary, promptedAt }
          if (!this.#following.has(known.threadId)) listed.push(known.summary)
          this.#saveSoon()
        }
        continue
      }
      const summary = listedSummary(row, where, quietSince, row.runsOn.kind === "device" ? this.#deviceKinds.get(row.runsOn.deviceId) : undefined, listedApexOf(row, everyRow), this.#placedName(row))
      if (id !== row.conversation) summary.session.id = id
      if (this.#accountId && row.runsOn.kind === "device" && row.project && summary.rail && !archived && !row.move && row.state !== "moving") {
        summary.rail.source = { account: this.#accountId, device: row.runsOn.deviceId, session: row.session, generation: row.generation, conversation: row.conversation, thread: row.thread }
      }
      if (quietSince !== undefined) summary.cloudContinue = listedContinueChoice(row, everyRow, quiet, this.#runsInCloud)
      const quietWhy = quietSince !== undefined && row.runsOn.kind === "device" ? this.#list.quietWhy(row.runsOn.deviceId) : undefined
      if (quietWhy) summary.quietWhy = quietWhy
      // What its change says, by the rule the account's notices use: only of a row heard here before (the first
      // listing is where things stand, which a window marks without announcing), never of an archive's rows (listed
      // at rest, not finished) nor of a quiet device's (nothing there runs).
      const heard = this.#heardRows.get(id)
      if (!archived) this.#heardRows.set(id, row)
      const fact = heard && !archived && quietSince === undefined ? attentionFact(heard, row) : undefined
      // The parent may never have been opened. A Fin alone can be waiting for the device to return.
      if (runtime && runtime === known?.runtime && known.summary?.quietSince !== undefined && summary.quietSince === undefined) {
        const peer = this.#peer(runtime)
        peer.off?.readers.delete(known)
        this.#reading?.release(id)
        this.#deviceBack(runtime, peer)
      }
      if (known && this.#following.has(known.threadId)) {
        // A window follows it: its batches say the rest, but nothing comes from a device gone quiet, nor says it's back.
        const held = known.summary
        if (!held || held.threadId !== row.thread || held.sessionId !== row.session || known.harness !== row.harness ||
            heard?.generation !== row.generation || heard?.nativeId !== row.nativeId ||
            held.accountListed !== summary.accountListed || held.quietSince !== summary.quietSince || JSON.stringify(held.cloudContinue) !== JSON.stringify(summary.cloudContinue)) {
          known.harness = row.harness
          known.nativeId = row.nativeId
          known.summary = summary
          listed.push(summary)
          continue
        }
        // Its stream lost updates it couldn't replay: whether its turn still runs, and what it waits on, are the list's.
        if (this.#listLeads.has(known) && !sameListedState(held, summary)) {
          const led: LiveSummary = { ...held, session: { ...held.session, status: summary.session.status }, rail: summary.rail, children: summary.children, fins: summary.fins }
          delete led.waitingOn
          delete led.waitingFor
          delete led.threadTitle
          if (summary.waitingOn !== undefined) led.waitingOn = summary.waitingOn
          if (summary.waitingFor !== undefined) led.waitingFor = summary.waitingFor
          if (summary.threadTitle !== undefined) led.threadTitle = summary.threadTitle
          if (summary.order !== undefined) led.order = summary.order
          known.summary = led
          listed.push(led)
          continue
        }
        // A new window may have only the compact roster. It follows the account even when a different
        // window follows the live stream. A roster change must keep that stream's status and revision.
        if (held.threadTitle === summary.threadTitle && sameListedFolder(held.rail, summary.rail) &&
            (summary.order === undefined || summary.order === held.order) &&
            (held.fins === summary.fins || JSON.stringify(held.fins) === JSON.stringify(summary.fins))) continue
        const named: LiveSummary = { ...held, rail: summary.rail, children: summary.children, fins: summary.fins }
        if (summary.order !== undefined) named.order = summary.order
        if (summary.threadTitle === undefined) delete named.threadTitle
        else named.threadTitle = summary.threadTitle
        known.summary = named
        // This is a hint for this event only. A later window still boots from the full row.
        listed.push({ ...named, railOnly: true })
        continue
      }
      if (known?.summary && known.nativeId === row.nativeId && JSON.stringify(known.summary) === JSON.stringify(summary)) continue
      const entry: Entry = known ?? { conversationId: id, threadId, harness: row.harness, createdAt: summary.createdAt, created: true, seq: 0, listed: true }
      if (runtime) entry.runtime = runtime
      if (row.capture && runtime) entry.capture = row.capture.path
      else delete entry.capture
      entry.harness = row.harness
      entry.nativeId = row.nativeId
      entry.summary = summary
      this.#entries.set(id, entry)
      // Said on this listing alone: a later one (a rename) carries no fact, so a window reloaded since never hears it again.
      listed.push(fact ? { ...summary, attention: { kind: fact.kind, key: fact.key } } : summary)
    }
    this.#finOwners.clear()
    const owners = new Map<string, ListedSession | null>()
    for (const row of everyRow) {
      owners.set(row.thread, markOwner(owners.get(row.thread), row))
      const owner = row.runsOn.kind === "device" && !row.capture && !row.move ? `d-${row.runsOn.deviceId}` : null
      const previous = this.#finOwners.get(row.thread)
      this.#finOwners.set(row.thread, previous === undefined || previous === owner ? owner : null)
    }
    // A status can change without a live update, including on the Thread a window is already following.
    const listedMarks = new Map<string, ThreadMarkEntry>()
    const reconsider = new Set(this.#listedMarks.keys())
    for (const thread of this.#markOwners.keys()) if (!owners.has(thread)) reconsider.add(thread)
    for (const [thread, row] of owners) {
      const previous = this.#markOwners.get(thread)
      if (this.#unplacedMarks.delete(thread) ||
          (previous !== undefined && this.#useLocalMarks(previous) !== this.#useLocalMarks(row))) reconsider.add(thread)
      if (this.#useLocalMarks(row)) continue
      if (!row || (!row.workStatus && !row.markedUnread && !row.tidy) ||
          this.#entries.get(this.#views.id(row))?.summary?.sessionId !== row.session) continue
      listedMarks.set(thread, {
        ...(row.tidy?.thread === thread && row.runsOn.kind === "device" && { tidy: row.tidy }),
        ...(row.workStatus === "done" && row.doneRequest && { doneRequest: row.doneRequest }),
        thread, by: null, status: row.workStatus ?? null, statusAt: row.workStatusAt ?? null, unreadAt: row.markedUnread ? 0 : null,
      })
    }
    const marks: ThreadMarkEntry[] = []
    for (const [thread, mark] of listedMarks) {
      const old = this.#listedMarks.get(thread)
      if (old?.tidy?.id !== mark.tidy?.id || old?.status !== mark.status || old.doneRequest !== mark.doneRequest || old.statusAt !== mark.statusAt || old.unreadAt !== mark.unreadAt) marks.push(mark)
    }
    // On withdrawal or return the store may already have a new mark, or a cancelled move may
    // have restored the old one. Resolve it just as a fresh window would, only for changed owners.
    for (const thread of reconsider) {
      if (listedMarks.has(thread)) continue
      const owner = owners.get(thread)
      const id = this.#useLocalMarks(owner) && ThreadIdSchema.safeParse(thread)
      const local = id && id.success ? this.#options.threads?.()?.markEntry(id.data) : undefined
      if (owner === undefined && (this.#markOwners.get(thread) === null || (local && !marksNothing(local)))) this.#unplacedMarks.add(thread)
      marks.push(local ?? { thread, status: null, statusAt: null, by: null, unreadAt: null })
    }
    this.#markOwners = owners
    this.#listedMarks = listedMarks
    if (marks.length) this.#options.emit(encodeRuntimeEvent({ type: "thread-marks", marks }))
    // A cold catalog can still recognize a Session kept here. Until it answers there is no
    // entry to open. Keep the prior placement only while all its other evidence agrees.
    if (this.#reading && this.#accountId) {
      for (const [id, old] of this.#pendingCatalog) {
        if (!picked(id)) continue
        const row = this.#list.sessions().get(old.session)
        const owner = row && this.#sharedParent(row) && readingOwner(this.#accountId, row)
        if (!owner || !sameReading(old, owner) || !(undecided.has(id) || wanted.has(id))) this.#reading.remove(old)
        this.#pendingCatalog.delete(id)
      }
      for (const row of rows) if (undecided.has(row.conversation) && !this.#entries.has(row.conversation)) {
        const owner = this.#sharedParent(row) && readingOwner(this.#accountId, row)
        if (owner) this.#pendingCatalog.set(row.conversation, owner)
      }
    } else this.#pendingCatalog.clear()
    this.#reading?.listed(everyRow, only, device => !!this.#list.quietSince(device), this.#views.active ? row => this.#views.project(row) : undefined)
    this.#reconcileFins()
    if (this.#list.known) this.#reading?.restored(everyRow, this.#completeListing && !this.#pendingCatalog.size && !undecided.size, this.#finIndex.suspended())
    this.#selected.reconcile()
    if (this.#recent && !this.#awaitingRoster) this.#recentRows(rows, only)
    // A Session that moved (another device's to the cloud, or back) is listed where it runs now, never unlisted on the way.
    const relisted = new Set(listed.map((summary) => summary.session.id))
    const gone = unlisted.filter((id) => !relisted.has(id))
    // Its owner is another now: what was held for the one it left isn't sent there, nor anywhere else.
    const moved = unlisted.filter((id) => relisted.has(id))
    if (moved.length) this.#writes.drop(new Set(moved), "moved")
    this.#publishListings(listed)
    this.refreshWorktrees()
    if (gone.length) this.#unlisted(gone)
    if (listed.length || gone.length) hostLog("cloud-conversations", "the account's list changed what's listed here", { listed: listed.length, unlisted: gone.length, moved: unlisted.length - gone.length })
  }

  /** Whether a conversation started on another device here is still within the time its row takes to reach the list. */
  #awaitsList(conversationId: string): boolean {
    const at = this.#startedOn.get(conversationId)
    if (at === undefined) return false
    if (Date.now() - at < STARTED_ON_LIST_MS) return true
    this.#startedOn.delete(conversationId)
    return false
  }

  /**
   * The sessions this Mac's harness stores keep changed: another device's rows that are this Mac's own go, or come back.
   * `changed` names the native sessions a write touched; none means any may have (the catalog was read anew, or lost a
   * row). Changes are gathered for `NATIVE_CHANGED_MS` and looked at together, only the rows they name, one look at a
   * time: a catalog writes on every turn of every session, and each used to list the account's rows here anew.
   */
  nativeChanged(changed?: readonly { harness: string; nativeId: string }[]): void {
    if (!this.#options.keepsNative || this.#closed) return
    const held = this.#nativeChanges
    if (!changed) this.#nativeChanges = "all"
    else if (held !== "all") {
      const keys = held ?? new Set<string>()
      for (const each of changed) keys.add(nativeKey(each.harness, each.nativeId))
      this.#nativeChanges = keys
    }
    if (this.#nativeLook) return
    this.#nativeLook = setTimeout(() => {
      this.#nativeLook = undefined
      const changes = this.#nativeChanges
      this.#nativeChanges = undefined
      // A list not read yet has nothing of this Mac's to hide; reading it reconciles it whole.
      if (!changes || !this.#list.known || this.#closed) return
      if (changes === "all") return this.#reconcile()
      const only = new Set<string>()
      for (const row of this.#list.sessions().values()) if (row.nativeId !== undefined && changes.has(nativeKey(row.harness, row.nativeId))) only.add(row.conversation)
      if (only.size) this.#reconcile(only)
    }, this.#options.nativeChangedMs ?? NATIVE_CHANGED_MS)
    this.#nativeLook.unref?.()
  }

  /**
   * Another device's row for a session this Mac's own harness stores keep in the same folder: a second Mako on this Mac
   * reading the same stores, listing what this Mac lists already. One session, one row: this Mac's, read from its own
   * disk. A cloud machine's row is never one: a Session that moved there runs there, whatever copy is left here.
   * Undefined while this Mac's catalog can't say.
   */
  #keptHere(row: ListedSession): boolean | undefined {
    if (row.nativeId === undefined || !this.#options.keepsNative) return false
    return this.#options.keepsNative(row.harness, row.nativeId, row.folder)
  }

  /** The name of the person's machine a cloud row's machine runs on (`placedOn`), where the account's devices say it. */
  #placedName(row: ListedSession): string | undefined {
    return row.runsOn.kind === "cloud" && row.placedOn ? (this.#deviceNames.get(row.placedOn) ?? "your machine") : undefined
  }

  /** One of the account's devices as its list says it: its name, and its kind where the list says one. */
  #heardDevice(device: { id: string; name: string; kind?: string }): void {
    this.#deviceNames.set(device.id, device.name)
    if (device.kind) this.#deviceKinds.set(device.id, device.kind)
  }

  /**
   * A device enrolled since the list was first read (another profile signed in, a new Mac) runs Sessions the list names:
   * the account's devices are read again, once for each such device, and its rows say its name.
   */
  #nameDevice(device: string): void {
    const account = this.#options.account()
    const enrollment = account?.sessionEnrollment?.()
    const revision = account?.currentDevice?.()?.revision
    if (this.#askedNames.has(device) || !account?.devices) return
    this.#askedNames.add(device)
    void account.devices().then((devices) => {
      if (this.#closed || account.sessionEnrollment?.() !== enrollment || revision !== account.currentDevice?.()?.revision) return
      for (const removed of this.#reading?.devices(devices) ?? []) this.revoked(removed)
      const unheard = devices.devices.filter((known) => this.#deviceNames.get(known.id) !== known.name)
      for (const known of devices.devices) this.#heardDevice(known)
      if (unheard.length) this.#reconcile()
    }, () => {})
  }

  /**
   * Tells the host of the archived cloud Threads when they changed, and stops following each: it says nothing now. Only
   * a list read says: before one is, or after a sign-out forgot it, the host keeps what it was told last.
   */
  #archivedNow(): void {
    const account = this.#accountId
    if (!this.#list.known || !account) return
    const archived = this.#list.archived()
    const key = `${account}\n${[...archived.keys()].sort().join(",")}`
    if (key === this.#archivedKey) return
    this.#archivedKey = key
    for (const thread of archived.keys()) this.#following.get(thread)?.subscription?.close()
    this.#options.archivedChanged?.(account, archived)
  }

  /**
   * Whether the list may say where a Session runs. One of this Mac's own runs where its Thread store says, and only its
   * moves and returns route it (`adopt`, `release`): the list hears of each a moment later, and a row from before a
   * return would send this Mac's calls to the cloud Thread that gave it back. Listed only where the store has it too.
   */
  #listable(row: ListedSession, executions: ReadonlyMap<string, SessionExecution>): boolean {
    const execution = executions.get(row.session)
    if (!execution) return true
    if (execution.state !== "elsewhere") return false
    // Moved to another device: its store names an owner of its own, and the device that lists it is where it runs.
    if (execution.owner.kind === "device") return row.runsOn.kind === "device" && row.runsOn.deviceId !== this.#device
    return row.runsOn.kind === "cloud" && execution.owner.runtime === cloudRuntimeOf(row.runsOn.threadId)
  }

  /**
   * A cloud Thread this Mac moved there that another of the account's devices took from the cloud
   * (docs/device-network.md): the list names that device for its Sessions, past the generation this Mac's store knows
   * them at in the cloud. Recorded in the store as that device's (`ThreadStore.movedOn`), and its conversations this
   * Mac followed in the cloud are listed as that device's from now, as a move of this Mac's own to it would leave them.
   * Answers the executions as they stand after.
   */
  #tookElsewhere(rows: readonly ListedSession[], executions: ReadonlyMap<string, SessionExecution>): ReadonlyMap<string, SessionExecution> {
    const store = this.#options.threads?.()
    if (!store?.movedOn) return executions
    const taken = new Map<string, { from: ExecutionOwner; to: ExecutionOwner; sessions: Array<{ id: SessionId; generation: number }>; conversations: string[] }>()
    for (const row of rows) {
      if (row.runsOn.kind !== "device" || row.runsOn.deviceId === this.#device) continue
      const execution = executions.get(row.session)
      if (execution?.state !== "elsewhere" || execution.owner.kind !== "cloud" || row.generation <= execution.generation) continue
      const device = DeviceIdSchema.safeParse(row.runsOn.deviceId)
      const session = SessionIdSchema.safeParse(row.session)
      if (!device.success || !session.success) continue
      const key = `${execution.owner.runtime}\n${device.data}`
      const group = taken.get(key) ?? { from: execution.owner, to: { kind: "device" as const, device: device.data }, sessions: [], conversations: [] }
      group.sessions.push({ id: session.data, generation: row.generation })
      group.conversations.push(row.conversation)
      taken.set(key, group)
    }
    if (!taken.size) return executions
    for (const { from, to, sessions, conversations } of taken.values()) {
      const moved = store.movedOn({ from, to, sessions, actor: store.person() })
      if (!moved) continue
      for (const conversation of conversations) {
        const entry = this.#entries.get(conversation)
        if (entry && !entry.listed) this.#forget(entry)
      }
      this.#saveSoon()
      hostLog("cloud-conversations", "a cloud Thread of this Mac's was taken by another device; it's followed as that device's", { stage: "move", outcome: "transferred", sessions: moved })
    }
    return this.#executions(rows)
  }

  /** This Mac's store says the row's Session moved to another device: listed as that device's, whatever this Mac keeps of it. */
  #movedAway(row: ListedSession, executions: ReadonlyMap<string, SessionExecution>): boolean {
    const execution = executions.get(row.session)
    return execution?.state === "elsewhere" && execution.owner.kind === "device"
  }

  /** What this Mac's Thread store says of the rows' Sessions, read once for all of them (`#listable`). */
  #executions(rows: readonly ListedSession[]): ReadonlyMap<string, SessionExecution> {
    const store = this.#options.threads?.()
    if (!store || !rows.length) return new Map()
    return store.executionsOf(rows.flatMap((row) => {
      const session = SessionIdSchema.safeParse(row.session)
      return session.success ? [session.data] : []
    }))
  }

  async #load(): Promise<void> {
    const text = await readFile(this.#options.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (text !== undefined) {
      const stored = StoredSchema.safeParse(JSON.parse(text))
      if (!stored.success) hostWarn("cloud-conversations", "the remembered cloud conversations couldn't be read; starting from none", { stage: "restore", outcome: "failed" })
      this.#views.restore(stored.data?.collisions)
      this.#finIndex.restore(stored.data?.finRoutesApart ? await this.#savedRoutes() : stored.data?.finRoutes)
      for (const entry of stored.data?.conversations ?? []) this.#entries.set(entry.conversationId, entry)
    }
    for (const entry of this.#entries.values()) if (entry.created && entry.summary?.session.status !== "closed") this.#follow(entry)
    this.#options.turnOnChanged?.()
  }

  /** The routes `fin-routes.json` holds; none where it can't be read, which only means the account is asked again. */
  async #savedRoutes() {
    const text = await readFile(join(dirname(this.#options.file), FIN_ROUTES), "utf8").catch(() => undefined)
    try {
      return text === undefined ? undefined : SavedFinRoutes.parse(JSON.parse(text))
    } catch {
      hostWarn("cloud-conversations", "the remembered Fin routes couldn't be read; starting from none", { stage: "restore", outcome: "failed" })
      return undefined
    }
  }

  #saveSoon(): void {
    if (this.#saving) return
    this.#saving = setTimeout(() => {
      this.#saving = undefined
      void this.#save().catch(() => hostWarn("cloud-conversations", "couldn't remember the cloud conversations", { stage: "save", outcome: "failed" }))
    }, SAVE_MS)
    this.#saving.unref()
  }

  #save(): Promise<void> {
    const kept = [...this.#entries.values()].filter((entry) => !entry.listed).sort((left, right) => right.createdAt - left.createdAt).slice(0, KEPT)
    for (const entry of this.#entries.values())
      if (!entry.listed && !kept.includes(entry)) {
        this.#entries.delete(entry.conversationId)
        this.controlPreviews.forget(entry.conversationId)
      }
    const file = this.#options.file
    // The routes first: a conversations file that says they're apart must find them there.
    const texts = [
      [join(dirname(file), FIN_ROUTES), JSON.stringify(this.#finIndex.stored() ?? { version: 1, routes: [] })],
      [file, JSON.stringify({ conversations: kept, collisions: this.#views.stored(), finRoutesApart: true })],
    ] as const
    const write = this.#writing.then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      for (const [path, text] of texts) {
        const digest = createHash("sha256").update(text).digest("hex")
        if (this.#saved.get(path) === digest) continue
        await writeFileAtomically(path, text, { mode: 0o600 })
        this.#saved.set(path, digest)
      }
    })
    this.#writing = write.catch(() => {})
    return write
  }
}

/** Whether a followed conversation's summary shows where it stands as its account row says it. */
function sameListedState(held: LiveSummary, listed: LiveSummary): boolean {
  return held.session.status === listed.session.status && held.waitingOn === listed.waitingOn &&
    held.waitingFor === listed.waitingFor && held.rail?.background === listed.rail?.background
}

/** The ends a request reaches: its turn is over, whatever it did. */
const ENDED_REQUEST = new Set<LiveRequest["status"]>(["completed", "failed", "interrupted", "canceled", "uncertain"])
/** How many of a conversation's ended requests are remembered: far more than a batch restates. */
const ENDED_KEPT = 64

/** A native session of a harness, as `nativeChanged` names it. */
const nativeKey = (harness: string, nativeId: string) => `${harness}\n${nativeId}`

/**
 * A snapshot's summary fields, which are all a window needs to list the conversation before it opens it. Where it runs
 * stays what the summary said: a device's name and kind for one the account's list put on a device, so a batch of its
 * never turns a machine's or a Mac's conversation into a cloud machine's for a window that lists after it. A machine's
 * own answer names no place, and is the cloud's.
 */
function summaryOf(snapshot: LiveSummary): LiveSummary {
  const summary: LiveSummary = { session: snapshot.session, revision: snapshot.revision, createdAt: snapshot.createdAt, elsewhere: snapshot.elsewhere ?? CLOUD_FOLDER_WHERE }
  if (snapshot.accountListed) summary.accountListed = true
  if (snapshot.order !== undefined) summary.order = snapshot.order
  if (snapshot.elsewhereKind) summary.elsewhereKind = snapshot.elsewhereKind
  // A Thread moved from this Mac has the same IDs in both stores: a window places its tabs by them.
  if (snapshot.parent) summary.parent = snapshot.parent
  if (snapshot.fins) summary.fins = snapshot.fins
  if (snapshot.children) summary.children = snapshot.children
  if (snapshot.threadId) summary.threadId = snapshot.threadId
  if (snapshot.sessionId) summary.sessionId = snapshot.sessionId
  if (snapshot.threadTitle) summary.threadTitle = snapshot.threadTitle
  if (snapshot.rail) summary.rail = snapshot.rail
  if (snapshot.epoch) summary.epoch = snapshot.epoch
  if (snapshot.threadPath) summary.threadPath = snapshot.threadPath
  if (snapshot.nativePaths) summary.nativePaths = snapshot.nativePaths
  if (snapshot.nativeIds) summary.nativeIds = snapshot.nativeIds
  if (snapshot.hasSessionQuestions) summary.hasSessionQuestions = snapshot.hasSessionQuestions
  if (snapshot.promptedAt !== undefined) summary.promptedAt = snapshot.promptedAt
  return summary
}

/**
 * Settings › Diagnostics reads the account's list again when nothing else will (`SyncAreaFix` "read-again"): every
 * sign that may cure how it fails had its read. Resolves once that read ends, its outcome said in the area.
 */
export function declareThreadListMethods(methods: MethodTable, conversations: CloudConversations | undefined): void {
  methods.handle("mako:thread-list-read-again", () => conversations?.relist())
}
