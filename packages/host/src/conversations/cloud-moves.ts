import type { ThreadStore } from "../threads/index.js"
import { callDigest, type CarriedAuth } from "@mako/protocol/device-trust"
import { captureLeaving, checkoutWork, SecretScan, unpushedSecret } from "./cloud-checkpoints.js"
import { mapThere, placedInCloud, sessionFoldersThere, sessionThere, thereOf } from "./cloud-place.js"
import { cloudHolds, cloudRootOf } from "../contracts/cloud-folder.js"
import { historyFor } from "../attribution/index.js"
import { askingOf, bundled, ContinuedGaveSchema, ContinuedHomeSchema, ContinuedMemberSchema, continuedPlace, finishHome, HeldAnswerSchema, makeHome, putPlace, settleContinued, type ContinuedGave } from "./continued-checkout.js"
import { memberPath, projectMembers } from "./placed-checkouts.js"
import { checkProjectSlots } from "./device-project.js"
import { MoveBases, moveHistory, moveAccount, moveProject, temporaryMove, TransferScope } from "./move-bytes.js"
import { isDeepStrictEqual } from "node:util"
import { cloudFinThread, CloudFinMoveSchema, CloudFinStartSchema, finMoveDigest, finMoveOp, type CloudFinStatus } from "@mako/protocol/cloud-fins"
import { selectionOf } from "../contracts/accounts.js"
import { ThreadParentSchema, type ThreadParent, type FinDeparture } from "../contracts/agents.js"
import { createHash, randomUUID } from "node:crypto"
import { windowsPath } from "@mako/protocol/attribution"
import { sameFolder, withinFolder } from "../base/real-folders.js"
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import { z } from "zod"
import type { GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { mapLimit } from "@mako/protocol/map-limit"
import { encodeOperation, type ThreadFileHistory } from "@mako/protocol"
import { autoContinueOp, QUIET_OTHERS_MAX, QuietProjectFromSchema, type QuietNote } from "@mako/protocol/handoff"
import type { ContinueState, ListedContinue } from "@mako/protocol/continues"
import { MOVE_HANDOFF_BYTES, MOVE_CHECKPOINT_MAX_BYTES, DEVICE_MOVES_TRANSFER, DEVICE_MOVES_PROJECTS, MOVE_ANSWER_WAIT_MS, MoveAnswerSchema, MoveCarryRefSchema, MoveCarrySchema, MoveCheckpointSchema, MoveLeftSchema, treeCut, treeCutWords, type MoveAnswer, type MoveCarryRepository, type MoveCheckpoint, type MoveHandOverRequest, type MoveLeft, type MoveTree, type TreeCut, type TreePlace } from "@mako/protocol/moves"
import { RecordHoldingsSchema, withFreshLink, type RecordsLink, type SentRecords } from "@mako/sessions/record-sync"
import { SessionSettingsSchema, type SessionSettings } from "@mako/sessions/settings"
import { errorMessage } from "../base/error-message.js"
import { hostCorrelation } from "../base/host-client.js"
import { safeCorrelation } from "../contracts/correlation.js"
import { OperationLog } from "../transport/index.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { CloudRepositorySchema, goesOff, type CloudRepository, type MoveCarried, type MovedDevice, type MoveSent, type MoveTarget, type ThreadMoveTarget, type MoveWhileAway, type ThreadHandOff, type ThreadMoveOutcome, type ThreadMoveStep } from "../contracts/cloud-threads.js"
import { AdmissionRefusedError, CloudRecoveryError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { hostCallInput, toHostOperation } from "../contracts/host-operations.js"
import { cloudUnavailableLine, nearestCloudHarness, type CloudPlacement } from "../contracts/cloud-placement.js"
import { decodeRuntimeValue, encodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { JsonValue } from "../contracts/json.js"
import type { LiveSnapshot, LiveStartOptions } from "../contracts/live-conversations.js"
import { MOVE_INPUT_BYTES, MOVE_SIZE_WORDS, hasMoveReceipt, operationBytes, promptArgs, promptDetails, waitingOperations, type Waiting, type WaitingPrompt } from "./move-messages.js"
import { executionRefusal, ExecutionOwnerSchema, HandoffSchema, MoveIdSchema, RuntimeIdSchema, sameOwner, type ClaimReceipt, type ExecutionOwner, type Handoff, type MoveId, type Refusal, type RuntimeId, type SessionExecution } from "../contracts/thread-execution.js"
import { SessionIdSchema, ThreadIdSchema, type Actor, type SessionId, type ThreadId } from "../contracts/thread-identity.js"
import type { CloudAccount } from "../usage/index.js"
import { carryError, captureCarry, captureMoveCheckpoint, readOutside, readProjectFiles, type CarriedNotes, type OutsideCandidate, type PlannedCheckout } from "../workspaces/index.js"
import { worktreeCheckout, type ThreadWorktree } from "../contracts/thread-worktrees.js"
import type { ReadyPlan, ReadyProject, TakenReady } from "./cloud-readiness.js"
import type { ThreadHarnessCheck } from "../contracts/cloud-harnesses.js"
import { PlaceReachSchema, type DeviceMoveCheck } from "../contracts/device-move-check.js"
import { placeHarnessBlock, PlaceHarnessesSchema, type PlaceHarnessBlock } from "../contracts/place-harnesses.js"
import type { MoveHaste } from "../contracts/workspace-moves.js"
import { MoveNotQuietError, type MoveScope, type MoveWait } from "./live-moves.js"
import { logMoveDiagnostic, moveDiagnosticReason } from "./move-diagnostics.js"
import { checkMoveAccess, MoveAccessError, publicOnGitHub } from "./move-access.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A Thread of this Mac's moving to the cloud or to another of the account's devices (docs/device-network.md). To the
 * cloud, natively: its checkout carried to a machine that clones the repository
 * at this Mac's own path, each Session's native records written into its harness's store there, and each Session
 * resumed as the same native session. The Thread has one owner throughout:
 *
 * 1. Everything that can go ahead does, while the Thread still runs here: the cloud Thread is made, the checkout's
 *    checkpoint and every Session's records are sent, and its machine boots and clones the folder: the release waits
 *    for it, so a cloud that can't start the machine never leaves the Thread in transit.
 * 2. This Mac releases the Thread (`LiveMoves.release`): only once nothing in it is working, refusing rather than
 *    waiting. From then nothing runs it anywhere.
 * 3. What changed since is sent, a few files and lines at most, and the machine applies it all (`mako:move-arrive`).
 *    Each Session is opened there as it arrives, its harness ready before the machine answers, so one that can't
 *    start there (not signed in, say) refuses the move here, never after the cloud took it.
 * 4. The cloud claims the move: the gateway keeps one answer per move, a claim or a refusal, whichever came first.
 *    Claimed, this Mac confirms and takes the Sessions' summaries from the machine; refused, this Mac takes the
 *    Thread back, and the cloud ends the machine.
 *
 * A failure before the release changes nothing here. One after it, before the claim, asks the cloud to refuse; if
 * the cloud claimed first, the move goes on. An answer lost on the way is asked for again by the move's id, and
 * never guessed: until it's known, the Thread runs nowhere (`unsettled`). Each move's plan is written before each
 * step (`<data root>/cloud/moves/<move>.json`), so a host that stops mid-move settles it when it starts again.
 *
 * A Thread the account continued in the cloud while this Mac was off (`@mako/protocol/continues`) is one more move,
 * that this Mac joins when it's back (`joinContinue`): it releases the Thread at the generation the account's handoff
 * named, so nothing runs it here, then takes the cloud's answer as for any move it handed over.
 *
 * A Thread in a tree of agents moves only when that wouldn't cut the tree (`treeCut`, the one rule): an Apex with Fins
 * can leave its Fins running if the account can deliver their reports. A Fin itself stays where it runs.
 *
 * To another device (`MoveTarget`) every step is the same, through `Destination`: that device's host gets ready
 * (`mako:move-ready` with `from`: it finds or clones the repository and makes the Thread's worktree), the bytes go
 * directly to that runtime (older devices read this device’s originals), and this Mac hands it the move to carry through
 * itself (`mako:move-hand-over`, the cloud's request). Its Thread store keeps the one answer (`mako:move-answer`,
 * `mako:move-refuse`), and the Thread is followed here as that device's. No account carries it meanwhile, so this Mac
 * stays needed until the answer (`settled`).
 */

/** The quiet note and the joining device check the same continuation ID, whichever owner answers. */
export function parkedContinuation(move: string, request: string): string {
  return namedUuid(`mako move\0${move}\0${request}\0continue`)
}

export function namedUuid(name: string): string {
  const hex = createHash("sha256").update(name).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** The cloud runtime a cloud Thread is, as a Thread store names an owner: a fixed UUID of its ID. */
export function cloudRuntimeOf(cloudThread: string): RuntimeId {
  return RuntimeIdSchema.parse(namedUuid(`mako cloud thread\0${cloudThread}`))
}

/** Runs one step of a move, its failure saying which step, which a bare one ("file closed") doesn't. */
function named<Value>(what: string, work: Promise<Value>): Promise<Value> {
  return work.catch((error: Error) => {
    if (error instanceof CloudRecoveryError) throw error
    throw new Error(`${what}: ${errorMessage({ error })}`, { cause: error })
  })
}

/** What a device says of itself (`mako:agents-capabilities`), read for the moves it takes alone. */
const MovesSpokenSchema = z.lazy(() => z.object({ moves: z.number().optional() }).loose())

/** How a device that took a move's hand-over says it stands (`mako:move-hand-over`), read for its phase alone. */
const DeviceHandOverStateSchema = z.lazy(() => z.object({ phase: z.string() }).loose())

const CarriedFinSchema = z.json()
/**
 * What a machine answers when it's ready for a move: `carry`, that it takes one (`MoveCarry`). `runtimes`: the build of
 * each harness an older machine chose for the Thread, accepted from an older machine, read by nothing.
 * `owner`: a device's answer, the owner its Thread store is, which the release names as its target.
 * `foreignFolder`: the harnesses that go on there with a session recorded in a folder of another path, or a Windows one.
 */
const ReadyAnswerSchema = z.lazy(() => z.object({ bases: MoveBases.optional(), folder: z.string(), carry: z.boolean().optional(), tree: z.boolean().optional(), following: z.boolean().optional(), nativeGroup: z.record(z.string(), z.string()).optional(), foreignFolder: z.array(z.string()).optional(), promptActor: z.boolean().optional(), promptHold: z.boolean().optional(), account: z.boolean().optional(), missingSignIns: z.array(z.string()).optional(), runtimes: z.record(z.string(), z.unknown()).optional(), owner: ExecutionOwnerSchema.optional() }).loose())

/** A carry's inputs by hash: its manifest's parts, its file history and tree, and each outside file's bytes. */
function carryKey(input: { folder: string; repositories: readonly MoveCarryRepository[]; outside: ReadonlyArray<{ entry: unknown; bytes: Buffer | string }>; left: readonly unknown[]; history?: unknown; tree?: unknown; notes?: unknown; project?: unknown; home?: unknown }): string {
  const hash = createHash("sha256")
  hash.update(JSON.stringify({ folder: input.folder, repositories: input.repositories, outside: input.outside.map((each) => each.entry), left: input.left, history: input.history ?? null, tree: input.tree ?? null, notes: input.notes ?? null, project: input.project ?? null, home: input.home ?? null }))
  for (const each of input.outside) hash.update("\0").update(each.bytes)
  return hash.digest("hex")
}

/** The most files left behind a move's plan names, as its carry does (`MoveCarrySchema`). */
const LEFT_MAX = 10_000

/** What a sleeping Mac's handoff must leave for the release and the hand-over after the pause. */
const RELEASE_TAKES_MS = 4_000
/** How long a handoff with a deadline waits for the attribution journal as its Thread goes onto its own branch. */
const HASTE_SETTLE_MS = 1_500
/** Why a Mac going off kept a Thread it couldn't release in time. */
const TOO_LATE = localWords("There wasn't time to hand it off before this Mac went off. It waits, paused: Continue in the cloud from another device takes it, or it goes on here when this Mac is back.")
/**
 * How long this host waits for the cloud's answer to a move it carries through: its arrival refuses the move within
 * two minutes if its machine can't take the Thread, and a claim follows a machine's arrival at once.
 */
const ANSWER_WAIT_MS = 5 * 60_000

/** What a caller of `move` may wait for short of the whole move: this Mac let go (`released`), or the cloud has it (`handed`). */
type Milestone = "released" | "handed"

/** A milestone a move reaches once, with the cloud Thread it reached it for. */
type Reached = { promise: Promise<string>; resolve(cloudThread: string): void }

function deferred(): Reached {
  let resolve: (cloudThread: string) => void = () => undefined
  const promise = new Promise<string>((settle) => { resolve = settle })
  return { promise, resolve }
}
/** How long a handoff gives the provider to stop. The workspace can still be saving afterwards. */
const PAUSE_SETTLES_MS = 15_000
/** A move's step as the Thread store takes it, once: the same UUID each time the step is asked. */
function stepOperation(move: MoveId, step: "release" | "cancel" | "confirm" | "reclaim"): string {
  return namedUuid(`mako move\0${move}\0${step}`)
}

const PlanSessionSchema = z.lazy(() => z.object({
  session: z.string(),
  /** The journal its window shows, which keeps its id in the cloud. */
  conversationId: z.string(),
  harness: z.string(),
  nativeId: z.string(),
  /** Its native session's path here, which its records are read by. */
  path: z.string(),
  /** The folder it works in, when it isn't the move's `folder`: a project of several repositories, or a folder inside one. */
  cwd: z.string().optional(),
  /** Where `cwd` is on the machine, when the Thread's folder has another path there (`cloudRoot`). */
  cwdThere: z.string().optional(),
  modeId: z.string().optional(),
  /** Null means the harness reported no mode. Older plans didn't record the observation. */
  currentMode: z.string().nullable().optional(),
  tuning: SessionSettingsSchema.optional(),
  /**
   * Its title here, which its start there names: a harness whose own session keeps none (Codex's) would otherwise go
   * on untitled there, and the account's list would call the Thread "Codex session".
   */
  title: z.string().optional(),
  /**
   * The account its binding is pinned to (`work`), which it runs on in the cloud too: its start there names it, so the
   * machine asks for that account's sign-in and Mako Cloud keeps the pin the person's device sent.
   */
  account: z.string().optional(),
  /** What the last send pushed of its records, each unit at its head: what the machine must hold before it writes them. */
  holdings: RecordHoldingsSchema.optional(),
}))
type PlanSession = z.infer<typeof PlanSessionSchema>
type PreparedMessages = { waiting: Waiting; deviceId: string; operations: string[]; bytes: number }

/** The receiver sees this same stable correlation even after a restart. A window can also
 * find the handover from the request that initiated the move. */
export function moveCorrelation(move: string): string {
  return namedUuid(`mako move\0${move}\0correlation`)
}

function moveFields(plan: Plan, stage: string, outcome: string) {
  const correlationId = moveCorrelation(plan.move)
  const parent = safeCorrelation(hostCorrelation())
  return { op: "host.thread-move", stage, outcome, target: plan.to ? "device" : "cloud", correlationId,
    ...(parent && parent !== correlationId && { parentCorrelationId: parent }), elapsedMs: Date.now() - plan.began }
}

/** Timings come back from an open record on disk. Only publish known milestones. */
function moveTimings({ timings }: Plan) {
  return {
    madeMs: timings.made, readyMs: timings.ready, stagedMs: timings.staged, pausedMs: timings.paused,
    releasedMs: timings.released, sentMs: timings.sent, handedMs: timings.handed, claimedMs: timings.claimed,
  }
}

function moveOperation(plan: Plan, deviceId: string, target: Destination["target"], channel: string, args: unknown[], key: string): string {
  const id = namedUuid(`mako move\0${plan.move}\0${key}`)
  const actor = { kind: "client" as const, client: "desktop" as const, deviceId }
  const correlationId = moveCorrelation(plan.move)
  return encodeOperation(toHostOperation(channel, hostCallInput(args, false), { id, target, actor, correlationId, attempt: 1 }))
}

/**
 * Where a move stands: `preparing` (nothing changed here), `released` (nothing runs the Thread here; this Mac sends
 * what only it has), `handed` (the cloud carries it through: arrives it, claims it, starts it), `claimed` (the cloud's,
 * as this Mac now records), `started` (followed here as the cloud's), or `kept-here`.
 */
const PhaseSchema = z.enum(["preparing", "released", "handed", "claimed", "started", "kept-here"])

/** A move's plan as it's kept on disk: the way back reads a moved Thread's from it. */
export const MovePlanSchema = z.lazy(() => z.object({
  move: MoveIdSchema,
  thread: ThreadIdSchema,
  /** Each Fin has its own journal. An absent child plan after a restart means it was never paused. */
  groupAccount: z.string().optional(),
  centsPerHour: z.number().optional(),
  groupDevice: z.uuid().optional(),
  /** A stopped source cannot tell which of its recorded reservations or starts reached the account. */
  admittingFins: z.literal(true).optional(),
  binding: CloudFinMoveSchema.optional(),
  group: z.array(z.object({
    child: ThreadIdSchema, name: z.string(), op: z.string(), conversation: z.string(), move: MoveIdSchema,
    reservation: CloudFinStartSchema.optional(),
    at: z.enum(["source", "destination", "unconfirmed"]), reason: z.string().optional(),
  })).optional(),
  following: z.object({ parent: ThreadIdSchema, op: z.string(), groupMove: MoveIdSchema }).optional(),
  /** The conversation the move was asked from, whose window hears its steps. */
  asked: z.string(),
  /** The conversation the person asked from, when its harness forked onto its own branch and `asked` is the fork. */
  from: z.string().optional(),
  cloudThread: z.string(),
  /** The Thread's worktree here, or the first repository's in a project of several: its machine clones `repository` for it, at this path or where `cloudRoot` puts it. */
  folder: z.string(),
  repository: CloudRepositorySchema,
  /** The Thread's own folder, when it isn't `folder`: a project of several repositories, one worktree each. */
  project: z.string().optional(),
  /**
   * Where the cloud's machine holds the Thread's folder (`project`, or `folder` without one), when it can't make it at
   * this device's own path (`cloudRootOf`). Everything here names this device's folders; what's sent names the
   * machine's (`thereOf`), and what comes back is read into these.
   */
  cloudRoot: z.string().optional(),
  /**
   * A joined continue whose folder here couldn't be named yet, its disk not connected say: `folder` is the machine's until
   * it's asked for (`CloudMoves.placed`). The Thread is the cloud's all the same.
   */
  unplaced: z.literal(true).optional(),
  /** The name of the project folder `project` mirrors, which another device clones the whole project under. */
  projectName: z.string().optional(),
  /** The Thread's other repositories: each cloned beside the first by the machine, and carried by its own checkpoint. */
  others: z.array(z.object({ path: z.string(), url: z.string(), branch: z.string().optional(), checkpoint: MoveCheckpointSchema.optional(), trees: z.object({ index: z.string(), work: z.string() }).optional() })).default([]),
  sessions: z.array(PlanSessionSchema).min(1),
  phase: PhaseSchema,
  /** The gateway stopped this move for recovery. Only an answer to this same move can settle it. */
  recovery: z.enum(["unknown", "not-applied"]).optional(),
  checkpoint: MoveCheckpointSchema.optional(),
  /** `checkpoint`'s trees: the capture after the release finds the same and sends nothing again (`CapturedBefore`). */
  trees: z.object({ index: z.string(), work: z.string() }).optional(),
  /**
   * The checkpoint the cloud keeps already, by its hash: the one sent while the Thread was kept ready, then each this
   * move sent. One the same isn't asked about again.
   */
  held: z.string().optional(),
  /** What else the move carries (`MoveCarry`, without its bytes), as last sent: the way back reads from it what left here. */
  carry: z.object({ ref: MoveCarryRefSchema, manifest: MoveCarrySchema }).optional(),
  /** What `carry` was made from, by hash (`carryKey`): the same again makes none. */
  carryKey: z.string().optional(),
  /** A move a build before device moves sent to a machine's slots, made there as a cloud Thread: gone on as it was. */
  placeOn: z.uuid().optional(),
  /**
   * A move to another of the account's devices (`MoveTarget`): its ID and name, and once it got ready, the owner its
   * Thread store is (the release's target, which its claim answers for) and the Thread's folder there.
   */
  transfer: TransferScope.optional(),
  bases: MoveBases.optional(),
  desktopRead: z.literal(true).optional(),
  to: z.object({ device: z.uuid(), name: z.string().optional(), owner: ExecutionOwnerSchema.optional(), folder: z.string().optional() }).optional(),
  /** Whether the machine takes a carry, as its `mako:move-ready` answered: one before carries is sent the checkout alone. */
  takesCarry: z.boolean().optional(),
  takesTree: z.boolean().optional(),
  /** Whether the machine's `mako:live-prompt` takes Mako's actor, as its `mako:move-ready` answered: Mako's own note goes only to one that does. */
  takesPromptActor: z.boolean().optional(),
  takesPromptHold: z.boolean().optional(),
  /** Messages queued immediately before this handoff paused them. Older pauses must survive the move. */
  queued: z.array(z.string()).optional(),
  /** Messages entrusted to a regular hand-over. Retire them only after the destination claims the Thread. */
  carrying: z.array(z.object({ conversationId: z.string(), ids: z.array(z.string()) })).optional(),
  /** Whether a session's open on the machine takes the account it's pinned to, as its `mako:move-ready` answered. */
  takesAccount: z.boolean().optional(),
  handoff: HandoffSchema.optional(),
  /** A move that pauses running turns to take them along (`ThreadHandOff`), and what it paused. */
  handingOff: z.object({
    why: z.enum(["asked", "quit", "sleep", "shutdown"]),
    releaseBy: z.number().optional(),
    /** Each turn to continue where the Thread lands, with the background work its agent had left running, stopped. */
    paused: z.array(z.object({ conversationId: z.string(), requestId: z.string(), stopped: z.array(z.string()).default([]) })).default([]),
  }).optional(),
  reason: z.string().optional(),
  /** This host kept ownership. Only the unused destination needs to be retired. */
  cleanupPending: z.literal(true).optional(),
  /**
   * A continue this Mac joined (`joinContinue`): the device it was pressed on, whether the cloud continued from
   * before this Mac's last turns (`behind`), which stay in its records here, and how many Fins it led that hadn't
   * ended as this Mac let go of it (`finsLeft`), which stayed here.
   */
  continued: z.object({
    by: z.string(), at: z.string(), behind: z.boolean().default(false), finsLeft: z.number().int().positive().optional(),
    /** Keep receipts across a restart even if a restored local journal predates its carried marks. */
    waiting: z.array(z.string()).default([]),
    /** The Thread's repositories here, by folder, and the worktree one in the main checkout comes back to (`continuedPlace`). */
    members: z.array(ContinuedMemberSchema).optional(),
    home: ContinuedHomeSchema.optional(),
    /** What the note it came from carried, by this Mac's own record of it. */
    gave: ContinuedGaveSchema.optional(),
    /** The members the cloud never had, which stay as they are here; and whether the account said so (`settleContinued`). */
    apart: z.array(z.string()).optional(),
    whole: z.literal(true).optional(),
    sent: z.array(z.object({ conversationId: z.string(), id: z.string() })).default([]),
    pending: z.object({ conversationId: z.string(), id: z.string(), outcome: z.enum(["unknown", "not-applied"]) }).optional(),
  }).optional(),
  /**
   * The branch this Mac's worktree was on when it joined a continue: the machine cloned the branch pushed, by the
   * remote's name (`checkpoint`'s), which the worktree here may name otherwise (`onBranchHere`). Absent for a move this
   * Mac sent its own checkout with, which names the branch.
   */
  branch: z.string().optional(),
  began: z.number(),
  timings: z.record(z.string(), z.number()).default({}),
}))
const PlanSchema = MovePlanSchema
type Plan = z.infer<typeof PlanSchema>

/** A failed group move can reclaim a Thread or cancel its reservation. Finish every transfer first. */
async function finishTransfers(plan: Plan, work: (Promise<unknown> | false)[]): Promise<void> {
  if (!plan.groupDevice) {
    await Promise.all(work)
    return
  }
  const failures = (await Promise.allSettled(work)).filter(result => result.status === "rejected")
  // A second failure must never turn an unconfirmed operation into a refusal.
  const failure = failures.find(result => result.reason instanceof CloudRecoveryError && result.reason.unconfirmed)
    ?? failures.find(result => result.reason instanceof CloudRecoveryError) ?? failures[0]
  if (failure) throw failure.reason
}

const CLOUD_FIN_CONCURRENCY = 3

/** mapLimit stops at the first failure. A sibling can still lose its answer while the pool drains. */
async function prepareCloudFins<T>(items: readonly T[], prepare: (item: T) => Promise<void>): Promise<void> {
  let recovery: CloudRecoveryError | undefined
  try {
    await mapLimit(items, CLOUD_FIN_CONCURRENCY, item => prepare(item).catch(error => {
      if (error instanceof CloudRecoveryError && !recovery?.unconfirmed) recovery = error
      throw error
    }))
  } catch (error) {
    throw recovery ?? error
  }
}

function groupQuote(limits: CloudFinStatus | null | undefined) {
  if (!limits?.moves || limits.unavailable || limits.sandboxCentsPerHour === undefined || limits.planSandboxes === undefined) return undefined
  return { centsPerHour: limits.sandboxCentsPerHour, available: Math.max(0, limits.planSandboxes - limits.runningSandboxes) }
}

/** A Thread weighed for a move before its checkout is: what a Thread in the main checkout has before its own branch. */
type Weighed = Pick<Plan, "thread" | "sessions" | "folder"> & {
  repository?: CloudRepository
  /** Where its own branch would put a Thread in the main checkout. */
  onto?: PlannedCheckout
}
/** A turn a handoff paused: what to continue where the Thread lands, with the background work it stopped. */
type Paused = NonNullable<Plan["handingOff"]>["paused"][number]

/**
 * Turns a handoff paused as this Mac went off, for a Thread that didn't move (`goesOff`): none goes on here until this
 * Mac hears its account again, so the Thread reads idle for Continue in the cloud from another device meanwhile.
 */
const ParkedSchema = z.lazy(() => z.object({
  version: z.literal(1),
  turns: z.array(z.object({ move: z.string(), entrusted: z.string().optional(), thread: z.string(), conversationId: z.string(), requestId: z.string(), stopped: z.array(z.string()).default([]), at: z.number() })),
}))
type Parked = z.infer<typeof ParkedSchema>["turns"][number]
/** A parked turn nothing took up for this long is forgotten. */
const PARKED_KEPT_MS = 7 * 24 * 60 * 60_000

/**
 * A checkpoint of the machine's checkout, as this Mac lays it in the Thread's worktree: on this Mac's own branch while
 * the machine stays on the branch it began on under the remote's name (`branch`), which another worktree here may
 * have checked out (a project's folder on `main`); a branch the machine went onto is laid as it's named.
 */
export function onBranchHere(checkpoint: MoveCheckpoint, plan: Pick<Plan, "branch" | "checkpoint" | "repository" | "continued">, other?: Pick<Plan["others"][number], "checkpoint">): MoveCheckpoint {
  const from = other ? other.checkpoint : plan.checkpoint
  // One the account can't say the beginning of was on this Mac's branch there, or on the one the machine cloned.
  const cloned = !from?.branch || !bundled(from) ? plan.repository.branch : undefined
  // A project's others are on their own branches, but for one whose worktrees Mako makes: all on the Thread's.
  const here = other && !plan.continued?.home ? undefined : plan.branch
  if (!here || !checkpoint.branch || ![from?.branch, cloned].includes(checkpoint.branch) || checkpoint.branch === here) return checkpoint
  return { ...checkpoint, branch: here }
}

/** A move's repositories here in the plan's order, those of a joined continue the cloud never had (`apart`) last. */
export const repositoriesHere = (plan: Pick<Plan, "folder" | "others" | "continued">): string[] => [plan.folder, ...plan.others.map(({ path }) => path), ...plan.continued?.apart ?? []]

/** A joined continue whose folder or beginning isn't known here yet, which `CloudMoves.placed` finds out. */
export const unplaced = (plan: Pick<Plan, "unplaced" | "continued">): boolean => plan.unplaced === true || (plan.continued !== undefined && !plan.continued.whole)

/** What a move needs of the host. */
export type CloudMovesOptions = {
  /** Where moves' plans are kept: `<data root>/cloud/moves`. */
  folder: string
  git: Git
  account(): CloudAccount | undefined
  /** A continue this Mac joined took the Session's Thread to the cloud: what it left in the main checkout may leave it (`CheckoutLeave`). */
  joinedAway?(session: string, op: string): void
  /** Since when a Session waits for the account's word after a going-away the account took (`AwayNotes.holds`): its parked turns don't go on here meanwhile. */
  awayHeld?(session: string): number | undefined
  threads(): Pick<ThreadStore, "assertMovePlace" | "worktrees" | "attachWorktree"> & {
    journalPlacement(conversationId: string): { thread: ThreadId; session: SessionId } | undefined
    threadSessions(thread: ThreadId): Array<{ session: SessionId; journals: string[]; natives: Array<{ harness: string; nativeId: string }> }>
    execution(session: SessionId): SessionExecution | undefined
    moveStatus(move: MoveId): { phase: string } | undefined
    person(): Actor
  } | undefined
  moves: {
    /** What keeps the Thread from leaving, once a turn's own bookkeeping has passed (`LiveMoves.settledBlockers`); empty when it could go. */
    settledBlockers(thread: ThreadId, wait?: MoveWait, scope?: MoveScope): Promise<string[]>
    begin(input: { move: MoveId; thread: ThreadId; target: ExecutionOwner; actor: Actor }): void
    cancel(input: { operationId: string; move: MoveId; actor: Actor }): void
    release(input: { operationId: string; move: MoveId; actor: Actor; fins?: FinDeparture }, scope?: MoveScope): Promise<Handoff>
    confirm(input: { operationId: string; receipt: ClaimReceipt; actor: Actor }): void
    reclaim(input: { operationId: string; refusal: Refusal; actor: Actor }): void
  }
  /**
   * Where the Thread stands in a tree of agents (`Agents.treePlace`): the Fins it leads and the Apex that leads it,
   * which the one rule for moving it reads (`treeCut`). Absent on a host with no trees.
   */
  tree?(thread: ThreadId, planning?: boolean): TreePlace
  finEdge?(child: ThreadId): ThreadParent | undefined
  nativeVersion?(harness: string): string | null
  movableFins?(thread: ThreadId): Array<{ child: ThreadId; name: string; op: string; conversation: string }>
  checkMovingFins?(parent: ThreadId, selected: readonly { child: ThreadId; op: string }[], device: string, following: boolean): void
  /** Register local reporters only for a real move to a host that accepts them. */
  prepareTree?(thread: ThreadId, destination: string): Promise<FinDeparture>
  resumeTree?(thread: ThreadId): void
  /**
   * Resolves once the account answered for the Fins the Thread just started elsewhere (`Agents.treeSettled`), or after
   * a short wait, so a move weighs `tree` as it will stand rather than a moment after a start.
   */
  treeSettled?(thread: ThreadId): Promise<void>
  /**
   * Whether a move to the cloud carries an Apex's tree (`APEX_TREE_MOVE_LINK_VERSION`): the cloud's machines read it
   * and the account delivers its Fins' notices there. Without it every open Fin keeps its Apex here.
   */
  carriesTree?(): boolean
  /**
   * The harnesses the cloud's machines go on with from a session recorded in a folder of another path, as the image they're
   * made from says (`CloudHarnesses.foreignFolder`). Absent, none: a Thread whose folder has another path there stays.
   */
  foreignFolder?(): Promise<readonly string[]>
  /** The records of the open Fins the Thread leads that report through the account, which its move carries (`Agents.carriedTree`). */
  carriedTree?(thread: ThreadId): MoveTree | undefined
  /** Resident or listed session metadata only: planning never loads or flushes a conversation journal. */
  session(conversationId: string): Pick<LiveSnapshot["session"], "harness" | "nativeId" | "nativePath" | "cwd" | "currentMode" | "title" | "settings"> | undefined
  /** The Thread's own checkout here, its worktree (a folder of them, one a repository, in a project of several); undefined for a Thread in the main checkout. */
  checkout(conversationId: string): { path: string; worktrees: Array<{ path: string; repoRoot?: string }>; project?: string } | undefined
  /**
   * Moves the Thread of a conversation in the main checkout onto its own branch, as "Move to its own branch" does,
   * taking only its own changes; answers the conversation that goes on there (itself, or its fork). `asItself`: the
   * same session or nothing, never a fork, as a handoff's paused turn needs.
   */
  ownBranch?(conversationId: string, options?: { asItself?: boolean; haste?: MoveHaste }): Promise<string>
  /**
   * The worktree `ownBranch` would put the Thread of a conversation in the main checkout in now, with nothing made
   * (`ThreadWorktreeMoves.planned`): its folder, and the repository there it's a worktree of.
   */
  planned?(conversationId: string, project?: string): Promise<PlannedCheckout | undefined>
  /** What the going-away note a continue (`op`) of the Thread came from carried, as this Mac recorded it (`CloudReadiness.gave`). */
  gave?(thread: string, op: string): Promise<ContinuedGave | undefined>
  /** The folder every worktree made here goes in (`ThreadWorktreeService.root`), for one `planned` can't name. */
  worktreesIn?(): string | undefined
  /** Where a cloud machine holds a Thread's folder: `cloudRootOf`, which a test whose checkouts are temporary ones replaces. */
  cloudRoot?: typeof cloudRootOf
  /** The Thread's paths outside its folder that its journal ties to it (`Attribution.changes`' footprint, with evidence). */
  outside?(thread: ThreadId): OutsideCandidate[]
  /** The Thread's file history (`Attribution.threadHistory`), carried so the side it lands on resolves its files alike. */
  history?(thread: ThreadId): Promise<ThreadFileHistory> | undefined
  /** The Thread's notes files and the profile of the Apex it is (`Apexes.carriedNotes`), which its carry takes. */
  notes?(thread: ThreadId): CarriedNotes | undefined
  /** The person's own instruction files, once they said they go to cloud machines (`CloudGlobalInstructions.carried`). */
  globalInstructions?(): Promise<readonly GlobalInstructionFile[] | undefined>
  /**
   * Whether a conversation of the Thread is archived here: no tab shows it, so it starts nowhere and stays as it is, such
   * as the one a fork onto the Thread's own branch left behind in the main checkout.
   */
  archived?(conversationId: string): boolean
  repositoryOf(folder: string): Promise<CloudRepository>
  /** Whether anyone can clone a GitHub repository (`publicOnGitHub` by default): a public one needs no access. */
  repositoryIsPublic?(url: string): Promise<boolean>
  /** Sends Sessions' records to the cloud Thread now (`SessionCatalog.sendRecords`). */
  sendRecords(link: RecordsLink, paths: string[]): Promise<SentRecords[]>
  cloud: {
    adopt(conversation: { conversationId: string; threadId: string; harness: string; repository: CloudRepository }): Promise<void>
    callThread(threadId: string, channel: string, args: readonly unknown[], conversationId?: string, options?: { refuseUnstarted?: boolean }): Promise<EncodedValue>
  }
  /**
   * The account's other devices, for a move to one (`MoveTarget`): a call of its host through the account
   * (`placeLink`), and a conversation followed here as that device's once it claimed the move
   * (`CloudConversations.adoptAway`). Absent, a move goes only to the cloud.
   */
  devices?: {
    recordsRoot?: string
    sign?(device: string, call: { thread: string; action: string; digest: string }): Promise<CarriedAuth | undefined>
    /** Its value decoded, as `PlaceLink.call` answers. */
    call(device: MovedDevice, channel: string, args: readonly unknown[]): Promise<JsonValue | undefined>
    adopt(conversation: { conversationId: string; device: string; harness: string }): Promise<void>
  }
  /** The conversations' own work here: a handoff pauses running turns, and a move takes waiting messages along. */
  live: {
    /**
     * Pauses the running turn (`handed-off`), its waiting messages held, and stops the background work its agent left;
     * answers the turn to continue and the work it stopped, or undefined when nothing was at work.
     */
    handOff(conversationId: string): Promise<{ requestId: string; stopped: string[] } | undefined>
    /** `stayed`: the move didn't happen, so the turn goes on here, saying so (`continueTurnPrompt`). */
    continueTurn(conversationId: string, input: { requestId: string; reason: "handed-off"; continues: string; stopped?: readonly string[]; stayed?: true; actor: Actor }): void
    waitingPrompts(conversationId: string): WaitingPrompt[]
    carried(conversationId: string, requestIds: readonly string[], to: "cloud"): void
    /** Mako's own continuations of a turn in it go no further: the cloud took the Thread (`LiveConversations.leaveContinuations`). */
    leaveContinuations?(conversationId: string): number
    /**
     * The conversation leaves with this move: its turn waits end here, and each one's note for its agent there is
     * answered, the same for a handover asked again (`since`, the move's start). Absent on a host that keeps none.
     */
    waitsDeparting?(conversationId: string, since: number): string[]
    /** The move didn't go: the waits it ended (`waitsDeparting`, since `since`) are armed again here. */
    waitsStayed?(conversationId: string, since: number): void
    /** The account the conversation's binding on `harness` is pinned to, if it is (`LiveConversations.pinnedAccount`). */
    pinnedAccount?(conversationId: string, harness: string): string | undefined
  }
  /** The settings and access a native session last ran with, as this Mac remembers them. */
  remembered(harness: string, nativeId: string): { modeId?: string; settings?: SessionSettings } | null | undefined
  step(conversationId: string, move: string, step: ThreadMoveStep): void
  /** A move stopped running in this host, however it ended: with its last step, or a throw that sent none. */
  ended?(move: string): void
  newCloudThread(): string
  /**
   * Brings the account's copy of the project's carried files (its recipe's `carry`) up to date, if the person allowed
   * it (`CloudCarriedFiles.sync`): the machine places them as it starts and again as the move arrives.
   */
  carried?(folder: string, why: string, repository: string): Promise<void>
  /** Publish changed MCP definitions before the destination reads its account. */
  syncMcp?(): Promise<void>
  /** A cloud Thread kept ready for this Thread (`CloudReadiness.take`), which the move takes in place of a new one. */
  ready?: { take(thread: string, folder: string, repository: CloudRepository, cloudFolder: string): Promise<TakenReady | undefined> }
  /**
   * Told the harnesses of each Thread that begins a move to the cloud, for the log to name any whose build here isn't
   * the image's (`HarnessSkewLog`). Never waited on: a version difference keeps nothing here, since a Session the cloud's
   * build can't read goes on there from Mako's transcript.
   */
  skew?(harnesses: readonly string[]): void
  /**
   * Whether a cloud machine runs a harness (`HarnessDefinition.cloud`), its name, and Mako's order: a Thread with a
   * Session on one that doesn't stays here, refused before anything is made. Absent (a test's world), nothing is.
   */
  harnessCloud?: { of(harness: string): CloudPlacement; label(harness: string): string; order(): readonly string[] }
  /**
   * The span of `harness`'s versions this Mako proved read each other's sessions (`HarnessVersions.interchangeable`),
   * sent with each session it moves: a place on an older Mako takes it (`RuntimeUpdates.learnSpan`), so what this
   * build wrote opens there natively when this Mako measured that it does. Absent, none is sent.
   */
  interchangeable?(harness: string): { from: string; through: string } | undefined
}

/** A harness's span as an arrival takes it, `from` and `through` alone. */
function spanOf(span: { from: string; through: string } | undefined): { interchangeable?: { from: string; through: string } } {
  return span ? { interchangeable: { from: span.from, through: span.through } } : {}
}

/**
 * What a move took besides its checkout, for the person: from its carry, or, to a machine that takes none, what stayed.
 * Nothing when it was only its checkout.
 */
function carriedOf(plan: Plan): MoveCarried | undefined {
  const manifest = plan.carry?.manifest
  if (!manifest) return undefined
  const carried = plan.takesCarry
    ? { repositories: manifest.repositories.length, outside: manifest.outside.length, left: manifest.left }
    : { repositories: 1, outside: 0, left: [...manifest.outside.map(({ path }): MoveLeft => ({ path, why: "older-cloud" })), ...manifest.left] }
  return carried.repositories > 1 || carried.outside || carried.left.length ? carried : undefined
}

/**
 * A move refused because it would cut a tree of agents (`treeCut`), in the words that say so: apart from every other
 * refusal, since asking again changes nothing until the tree does, and whoever shows it offers no retry.
 */
class TreeKeepsError extends Error {
  readonly cut: TreeCut
  constructor(cut: TreeCut) {
    super(treeCutWords(cut))
    this.name = "TreeKeepsError"
    this.cut = cut
  }
}

/**
 * A move refused because a Session of the Thread is on a harness a cloud machine doesn't run (`HarnessDefinition.cloud`):
 * asking again changes nothing until it's on another harness, which `instead` names.
 */
class HarnessKeepsError extends Error {
  readonly harness: string
  readonly instead: string | undefined
  constructor(harness: string, words: string, instead: string | undefined) {
    super(words)
    this.name = "HarnessKeepsError"
    this.harness = harness
    this.instead = instead
  }
}

/** A joined continue as its steps say it (`MoveWhileAway`). */
function whileAway(continued: NonNullable<Plan["continued"]>): MoveWhileAway {
  return { behind: continued.behind, ...continued.finsLeft && { finsLeft: continued.finsLeft } }
}

/** Said at most this often while a move's checkout goes ahead: often enough for a bar to move, rarely enough for a link. */
export const SENT_EVERY_MS = 250

/**
 * How much of a move's checkout has gone, told to `say` as it goes: each file to send adds its bytes to what has to go
 * (`adding`), and what a file's upload says it sent counts towards it. Said at most every `SENT_EVERY_MS`, and once
 * more when everything has gone, so the last word is the whole.
 */
export class SentProgress {
  readonly #say: (sent: MoveSent) => void
  readonly #now: () => number
  #of = 0
  #bytes = 0
  #saidAt = Number.NEGATIVE_INFINITY

  constructor(say: (sent: MoveSent) => void, now: () => number = Date.now) {
    this.#say = say
    this.#now = now
  }

  /** A file of `bytes` to send: what its upload should be told of its bytes as they go. */
  adding(bytes: number): (sent: number) => void {
    const before = this.#bytes
    this.#of += bytes
    return (sent) => {
      this.#bytes = before + Math.min(sent, bytes)
      if (this.#now() - this.#saidAt < SENT_EVERY_MS) return
      this.#saidAt = this.#now()
      this.#say({ bytes: this.#bytes, of: this.#of })
    }
  }

  /** Everything went: said once more, whole, if any upload said it sent anything (one the cloud had says nothing). */
  done(): void {
    if (!this.#bytes) return
    this.#say({ bytes: this.#of, of: this.#of })
  }
}

/**
 * Where a move's steps go: the cloud Thread made for it, or another of the account's devices. Every step of a move is
 * one of these, the same in order whichever it is; only who keeps the answer and where the bytes wait differ.
 */
type Destination = {
  /** The owner the release names as its target, which the claim answers for. */
  owner(): ExecutionOwner
  /** For a device: this device, as the move's ready names where it comes from. */
  from?: { device: string }
  /** A host call of the destination's, before the release (`mako:move-ready`, `mako:move-stage`). */
  call(channel: string, args: readonly unknown[], options?: { refuseUnstarted?: boolean }): Promise<EncodedValue>
  sendCheckpoint(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void): Promise<void>
  /** Where the Sessions' records go for the destination to read. */
  records(): Promise<RecordsLink>
  /** Where the hand-over's operations are addressed. */
  target: { kind: "thread"; threadId: string } | { kind: "runtime"; runtimeId: string }
  /** The move handed over, to carry through: answers its phase, as said in the log. */
  handOver(request: MoveHandOverRequest): Promise<string>
  /** The keeper's answer, held open `waitMs` at most; undefined while there's none. */
  answer(waitMs?: number): Promise<MoveAnswer | undefined>
  /** The keeper's refusal, or its claim if that came first. */
  refuse(reason: string): Promise<MoveAnswer>
}

/**
 * Why a device that says `moves` (`DEVICE_MOVES_VERSION`) can't take this Thread, with its fix, or undefined when it
 * can: one that says none takes no Thread from another device, and one before projects takes a Thread of one
 * repository only (`DEVICE_MOVES_PROJECTS`).
 */
export function devicesMovesRefusal(moves: number | undefined, several: boolean, device: string, folder?: string): string | undefined {
  if (!moves) return `${device} runs a Mako that takes no Thread from another device yet. Update Mako there, then move it again.`
  if (folder && windowsPath(folder) && moves < DEVICE_MOVES_TRANSFER) return `Update Mako on ${device} to receive Windows checkout paths.`
  if (several && moves < DEVICE_MOVES_PROJECTS) return `${device} runs a Mako that takes a Thread of one repository only. Update Mako there, then move it again.`
  return undefined
}

/**
 * A harness installed and signed in on the device that can't go on there in another folder (`PlaceHarness.elsewhere`
 * false): the Thread's worktree there isn't at its folder here, so it goes on on the nearest harness ready there.
 */
function elsewhereBlock(catalog: z.infer<typeof PlaceHarnessesSchema>, harness: string, order: readonly string[], label: (harness: string) => string, device: string): PlaceHarnessBlock | undefined {
  const there = catalog.harnesses.find((each) => each.harness === harness)
  if (there?.elsewhere !== false) return undefined
  const line = `${label(harness)} can't go on in another folder on ${device}`
  const ready = new Set(catalog.harnesses.filter((each) => each.ready && each.elsewhere !== false).map((each) => each.harness))
  const instead = [...order, ...catalog.harnesses.map((each) => each.harness)].find((each) => each !== harness && ready.has(each))
  return instead ? { kind: "switch", harness, line, instead } : { kind: "here", harness, line }
}

/**
 * A move's harness block in a sentence with its fix, as an agent's `thread_move` is refused with it and a row says it:
 * "Codex isn't installed on build-box. Install it there, then move the Thread."
 */
function harnessMoveWords(block: PlaceHarnessBlock, label: (harness: string) => string, device: string): string {
  if (block.kind === "install") return `${block.line}. Install it there, then move the Thread.`
  if (block.kind === "sign-in") return `${block.line}. Sign in to it there (its sign-in runs there, from wherever you are), then move the Thread.`
  if (block.kind === "switch") return `${block.line}. Its next message here can go on on ${label(block.instead)}, which is ready on ${device}; then it moves.`
  return `${block.line}, and no harness is ready there. Install or sign in to one on ${device} first.`
}

export function defaultSignIn(label: string, device: string): string {
  return `Sign in to the default ${label} account on ${device}, then move the Thread again.`
}

/** Where a move goes, as its words say it: "the cloud", or the device by its name. */
function whereTo(plan: Pick<Plan, "to">): string {
  return plan.to ? (plan.to.name ?? "your other device") : "the cloud"
}

/** `whereTo` beginning a sentence: a device's name as the person named it, "The cloud" otherwise. */
function capitalized(words: string): string {
  return words === "the cloud" ? "The cloud" : words
}

/** A move that went, as `mako:thread-move` answers it: the cloud Thread, or the device it runs on now. */
function finLocations(plan: Plan) {
  return plan.group ? { fins: plan.group.map(({ name, at, reason }) => ({ name, at, ...reason && { reason } })) } : {}
}

function movedOutcome(plan: Plan): ThreadMoveOutcome {
  const device = plan.to && { id: plan.to.device, ...plan.to.name && { name: plan.to.name } }
  return { kind: "moved", ...finLocations(plan), cloudThread: plan.cloudThread, ...plan.from && { conversation: plan.asked }, ...device && { device } }
}

const RECOVERY_STEP = { kind: "unsettled", reason: "Contact Mako support to recover this move." } as const

/** A project must fit the existing note whole, with each repository in the same slot on both sides. */
function checkCheckpointProject(project: string, source: string, members: { path: string; repoRoot: string; url: string }[]) {
  const slots = projectMembers(project, members).map(member => member.path)
  checkProjectSlots(slots)
  if (members.length < 2 || members.length > QUIET_OTHERS_MAX + 1 ||
      members.some((member, at) => memberPath(source, member.repoRoot) !== slots[at]) ||
      ![project, source].every((folder) => QuietProjectFromSchema.safeParse(folder).success))
    throw new Error("This project layout cannot be restored from a cloud checkpoint.")
}

/** Follow only registered project checkouts. A marker alone never chooses a repository or an opt-out scope. */
function checkpointParents(project: ReadyProject, rows: ThreadWorktree[]): ReadyProject[] {
  const parents: ReadyProject[] = []
  const seen = new Set<string>()
  let current = project
  for (;;) {
    const here = current.root
    const found = rows.filter(row => worktreeCheckout(row) === here)
    const first = found[0]
    if (!first) return parents
    const changed = "Restore the Thread’s original parent worktrees before continuing."
    if (seen.has(here) || parents.length >= 16 || found.length !== current.members.length ||
        found.some(row => row.project !== first.project || row.thread !== first.thread)) throw new Error(changed)
    seen.add(here)
    const members = current.members.map(({ repoRoot: path, url }) => {
      const match = found.find(row => row.path === path)
      if (!match) throw new Error(changed)
      return { path, url, repoRoot: match.repoRoot }
    })
    checkCheckpointProject(here, first.project, members)
    const parent = { root: first.project, members, owner: first.thread }
    parents.push(parent)
    current = parent
  }
}

export class CloudMoves {
  readonly #waitingLog = new OperationLog("moves")
  readonly #options: CloudMovesOptions
  /** Moves running in this host, by id: a repeat of one joins it. */
  readonly #running = new Map<string, Promise<ThreadMoveOutcome>>()
  /** By move running in this host: the Thread it moves, which nothing keeps ready meanwhile (`leaving`). */
  readonly #leaving = new Map<string, string>()
  readonly #scan = new SecretScan()
  /** A held move remains in transit after the call ends. Remember only its address for windows opening later. */
  readonly #cleaning = new Set<string>()
  readonly #heldMoves = new Map<string, { conversationId: string; step: { kind: "unsettled"; reason: string } }>()
  /** Moves running in this host that the cloud carries through now. */
  readonly #handed = new Set<string>()
  /**
   * By move running in this host, what a caller may wait for short of the whole move (`answer`): `released`, once this
   * Mac let go of the Thread; `handed`, once the cloud carries it through, so this Mac is no longer needed for it.
   */
  readonly #milestones = new Map<string, Record<Milestone, Reached>>()
  /** Continues this host joined and settled (moved, or kept here), and how: heard of again, nothing is read. */
  readonly #joinedContinues = new Map<string, ThreadMoveOutcome>()
  /** By move, the last change of a joined plan asked (`placed`, `home`), settled however it went. */
  readonly #placings = new Map<string, Promise<void>>()
  /** By continue this host is joining now, the Sessions the account said it carries: none of them runs here meanwhile. */
  readonly #joining = new Map<string, Set<string>>()
  /** Writes of the parked turns, one at a time. */
  #parking: Promise<void> = Promise.resolve()

  constructor(options: CloudMovesOptions) {
    this.#options = options
  }

  /**
   * Moves the Thread of `conversationId` to the cloud under `move`, or answers how that move went. `handOff`: its
   * running turns are paused and go along, continuing in the cloud (`ThreadHandOff`); without it, a Thread at work
   * stays here.
   */
  move(conversationId: string, move: string, handOff?: ThreadHandOff, options: { answer?: Milestone; to?: ThreadMoveTarget; desktopRead?: boolean } = {}): Promise<ThreadMoveOutcome> {
    let work = this.#running.get(move)
    if (!work) {
      this.#milestones.set(move, { released: deferred(), handed: deferred() })
      work = this.#move(conversationId, MoveIdSchema.parse(move), handOff, options.to, options.desktopRead).finally(() => this.#ended(move))
      this.#running.set(move, work)
    }
    // Answered short of the whole move: what's left goes on in this host, which outlives a window, and the cloud,
    // which outlives a sleep; the move's steps report it as it goes.
    const reached = options.answer ? this.#milestones.get(move)?.[options.answer].promise : undefined
    if (!reached || options.to?.withFins) return work
    const device = options.to && "device" in options.to && { id: options.to.device, ...options.to.name && { name: options.to.name } }
    return Promise.race([work, reached.then((cloudThread): ThreadMoveOutcome => ({ kind: "released", cloudThread, ...device && { device } }))])
  }

  /**
   * Waits, until `deadline` at most, for every move running in this host to need this Mac no more: handed to the
   * cloud, which carries it through, or settled. What a Mac about to sleep waits for, so no Thread it let go of waits
   * on this Mac between here and the cloud. Answers how many still need it.
   */
  async settled(deadline: number): Promise<number> {
    const needing = () => [...this.#running.keys()].filter((move) => !this.#handed.has(move))
    const waits = needing().map((move) => Promise.race([this.#running.get(move), this.#milestones.get(move)?.handed.promise]))
    if (waits.length) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(waits),
        new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())) }),
      ])
      clearTimeout(timer)
    }
    return needing().length
  }

  /** Whether this host joins a continue now (`joinContinue`): only then can `joining` hold a Session. */
  joinsAny(): boolean {
    return this.#joining.size > 0
  }

  /**
   * Whether a continue this host joins now carries `session`: from the account's word until the join ends, nothing of
   * it runs here, so a message typed as this Mac came back goes with the Thread rather than run before its release.
   */
  joining(session: string): boolean {
    for (const sessions of this.#joining.values()) if (sessions.has(session)) return true
    return false
  }

  /** Whether a move of `thread` runs in this host now: from its plan until it moved or stayed. */
  leaving(thread: string): boolean {
    return [...this.#leaving.values()].includes(thread)
  }

  /**
   * Why the Thread of `conversationId` couldn't be handed to the cloud (or to the device `to`) now, or undefined when it
   * could: what a move's plan would refuse, read without making or changing anything, its agents' work aside (a handoff
   * pauses it).
   */
  async refusal(conversationId: string, to?: MoveTarget): Promise<string | undefined> {
    try {
      await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" }, "now", to)
      return undefined
    } catch (error) {
      return errorMessage({ error })
    }
  }

  /**
   * Why the tree the Thread of `conversationId` is part of keeps it here (`treeCut`), in the words a move of it is
   * refused with; undefined when it's in none a move would cut. Read from memory, so whoever asks hears it at once: a
   * going-away before it pauses anything.
   */
  treeKeeps(conversationId: string): string | undefined {
    const thread = this.#options.threads()?.journalPlacement(conversationId)?.thread
    const cut = thread && this.#cut(thread)
    return cut ? treeCutWords(cut) : undefined
  }

  /**
   * As `treeKeeps`, once the records of Fins the Thread just started elsewhere are settled (`#settledCut`): what an
   * agent's `thread_move` and a device's check say, before anything is asked of the person.
   */
  async treeKeepsSettled(conversationId: string): Promise<string | undefined> {
    const thread = this.#options.threads()?.journalPlacement(conversationId)?.thread
    const cut = thread && await this.#settledCut(thread)
    return cut ? treeCutWords(cut) : undefined
  }

  #cut(thread: ThreadId, planning = false) {
    return treeCut(this.#options.tree?.(thread, planning && !!this.#options.prepareTree) ?? {}, this.#options.carriesTree?.() === true)
  }

  /**
   * The tree's cut once the account answered for Fins the Thread just started elsewhere (`treeSettled`): such a Fin
   * reports through the account a round trip after its start answered, so an Apex moved at once isn't held here for it.
   */
  async #settledCut(thread: ThreadId) {
    await this.#options.treeSettled?.(thread)
    return this.#cut(thread, true)
  }

  /**
   * What keeps the Thread of `conversationId` here before it moves to the cloud, read without making or changing
   * anything: `kept` when its tree of agents keeps it; `harness` when a Session is on a harness the cloud doesn't run;
   * `moves` otherwise, whatever its harnesses' versions; throws, saying why, when it couldn't move for any other reason.
   */
  async harnessCheck(conversationId: string): Promise<ThreadHarnessCheck> {
    // Its tree's word first, as the plan would say it: the popover that asks this says it in place of its offer.
    const thread = this.#options.threads()?.journalPlacement(conversationId)?.thread
    const cut = thread && await this.#settledCut(thread)
    if (cut) return { kind: "kept", tree: cut, refusal: treeCutWords(cut) }
    try {
      await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" })
    } catch (error) {
      if (error instanceof HarnessKeepsError) return { kind: "harness", harness: error.harness, refusal: error.message, ...(error.instead && { instead: error.instead }) }
      throw error
    }
    const fins = thread && this.#options.tree?.(thread)?.fins?.filter((fin) => fin.state.kind !== "ended").length
    const local = thread && fins && this.#options.checkout(conversationId)
      ? this.#options.movableFins?.(thread).map(({ child, name }) => ({ child, name })) : undefined
    const limits = local?.length ? await this.#options.account()?.cloudFinLimits?.().catch(() => undefined) : undefined
    const cloudFins = groupQuote(limits)
    return { kind: "moves", ...(fins && { fins }), ...local?.length && { local }, ...cloudFins && { cloudFins } }
  }

  /**
   * What moving the Thread of `conversationId` to another of the person's devices would meet there, weighed before
   * anything is made or released (`DeviceMoveCheck`, docs/device-network.md section 4): the Thread's own word first,
   * as its move's plan would say it; then the device's, read from it at once: the moves it takes, each Session's
   * harness there (installed, signed in, resuming in another folder), and whether it reaches each of the Thread's
   * remotes. The move weighs it all again as it goes; this says it before the person or an agent presses anything.
   */
  async check(conversationId: string, to: MoveTarget): Promise<DeviceMoveCheck> {
    const name = to.name ?? "your other device"
    const kept = await this.treeKeepsSettled(conversationId)
    if (kept) return { kind: "kept", reason: kept }
    const devices = this.#options.devices
    if (!devices) return { kind: "kept", reason: "This Mako moves Threads to the cloud, not to another device." }
    // A Thread in the project folder goes onto its own branch as it moves: weighed as that move's plan is, before it.
    const own = this.#options.checkout(conversationId) !== undefined
    const later = !own && this.#options.ownBranch !== undefined
    let sessions: readonly PlanSession[]
    let remotes: string[]
    let folder: string | undefined
    try {
      if (later) {
        sessions = (await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" }, "later", to)).sessions
        const planned = await this.#options.planned?.(conversationId)
        folder = planned?.repositories[0]?.root
        remotes = planned ? await Promise.all(planned.repositories.map(async ({ root }) => (await this.#options.repositoryOf(root)).url)) : []
      } else {
        const plan = await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" }, "now", to)
        sessions = plan.sessions
        folder = plan.folder
        remotes = [plan.repository.url, ...plan.others.map((other) => other.url)]
      }
    } catch (error) {
      return { kind: "kept", reason: errorMessage({ error }) }
    }
    const device: MovedDevice = { id: to.device, ...to.name && { name: to.name } }
    const ask = (channel: string, args: readonly unknown[]) => devices.call(device, channel, args)
    const [said, catalog] = await Promise.allSettled([
      ask("mako:agents-capabilities", []),
      ask("mako:place-harnesses", []),
    ])
    if (said.status === "rejected") return { kind: "unreachable", reason: `${name} didn't answer: ${errorMessage({ error: said.reason })}` }
    const moves = MovesSpokenSchema.safeParse(said.value).data?.moves
    const refusal = devicesMovesRefusal(moves, remotes.length > 1, name, folder)
    if (refusal) return { kind: "update", reason: refusal }
    const there = catalog.status === "fulfilled" ? PlaceHarnessesSchema.safeParse(catalog.value).data : undefined
    if (there) {
      const label = (harness: string) => this.#options.harnessCloud?.label(harness) ?? harness
      const order = this.#options.harnessCloud?.order() ?? []
      for (const harness of new Set(sessions.map((session) => session.harness))) {
        const block = placeHarnessBlock(there, harness, order, label, name) ?? elsewhereBlock(there, harness, order, label, name)
        if (block) return { kind: "harness", reason: harnessMoveWords(block, label, name), block }
        const accounts = there.harnesses.find((each) => each.harness === harness)?.accounts
        if (accounts?.length && !accounts.some((each) => each.name === "default" && !each.signedOut) &&
            sessions.some((each) => each.harness === harness && each.account === "default"))
          return { kind: "kept", reason: defaultSignIn(label(harness), name) }
      }
    }
    if ((moves ?? 0) >= DEVICE_MOVES_TRANSFER) return { kind: "ready" }
    const reached = await Promise.allSettled(remotes.map(remote => ask("mako:place-reach", [{ remote }])))
    for (const [at, answer] of reached.entries()) {
      const reach = answer.status === "fulfilled" ? PlaceReachSchema.safeParse(answer.value).data : undefined
      // A device that answers none (an older Mako) is weighed by its capabilities alone: its ready clones or refuses.
      if (reach && "refused" in reach) return { kind: "checkout", reason: `${name} can't reach ${(remotes[at] ?? "").replace(/^https:\/\//, "")}: ${reach.refused}` }
    }
    return { kind: "ready" }
  }

  /** What a move of the Thread of `conversationId` would carry, for keeping it ready; throws, saying why, when it couldn't move. */
  async readyPlan(conversationId: string): Promise<ReadyPlan> {
    // A Thread in the main checkout is kept ready where its move would put it: the worktree it goes onto first, as named
    // now, which its move makes unless something takes the name meanwhile. Nothing is there yet, so no checkout goes
    // ahead; the move sends its own. That worktree's branch is new, with no upstream, so the cloud clones the default.
    const selected = this.#options.checkout(conversationId)
    if (this.#options.ownBranch && this.#options.planned && !selected) {
      const weighed = await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" }, "later")
      const planned = weighed.onto
      if (!planned) throw new Error("The worktree its own branch would have can't be named now, so it isn't kept ready.")
      // Each repository with where its worktree would be and its GitHub repository: a going-away names the others so.
      const repositories = await Promise.all(planned.repositories.map(async ({ root, folder }) => ({ root, folder, branch: planned.branch, url: (await this.#options.repositoryOf(root)).url })))
      const first = repositories[0]
      if (!first || first.root !== planned.repository || first.folder !== planned.folder)
        throw new Error("The project’s first repository changed before capture.")
      if (planned.project || repositories.length > 1) {
        if (!planned.project || !planned.projectFrom) throw new Error("The checkpoint needs the original project folder.")
        checkCheckpointProject(planned.project, planned.projectFrom, repositories.map(row => ({ path: row.folder, repoRoot: row.root, url: row.url })))
      }
      const ready: ReadyPlan = { thread: weighed.thread, folder: planned.folder, repository: { url: first.url }, paths: weighed.sessions.map((session) => session.path), harness: weighed.sessions[0]?.harness ?? "", planned: true, repositories, ...planned.project && { project: planned.project, ...planned.projectFrom && { projectFrom: planned.projectFrom } }, ...this.#cloudRoot(planned.folder, planned.project, first.url) }
      return this.#withSessionFolders(ready, weighed)
    }
    const plan = await this.#plan(conversationId, MoveIdSchema.parse(randomUUID()), { why: "asked" })
    const ready: ReadyPlan = { checkPlace: () => this.#checkPlace(plan), thread: plan.thread, folder: plan.folder, repository: plan.repository, paths: plan.sessions.map((session) => session.path), harness: plan.sessions[0]?.harness ?? "", ...plan.cloudRoot !== undefined && { cloudRoot: plan.cloudRoot } }
    const changed = "Restore the Thread’s original project worktrees before continuing."
    if (!selected) throw new Error(changed)
    if (!plan.project) {
      if (selected.path !== plan.folder || selected.worktrees.some(row => row.path !== plan.folder)) throw new Error(changed)
      return this.#withSessionFolders(ready, plan)
    }
    const project = plan.project
    const members = [{ path: plan.folder, ...plan.repository }, ...plan.others]
    if (!selected.project || selected.path !== project || selected.worktrees.length !== members.length) throw new Error(changed)
    const worktrees = members.map(({ path, url, branch }) => {
      const repoRoot = selected.worktrees.find(row => row.path === path)?.repoRoot
      if (!repoRoot) throw new Error(changed)
      return { path, repoRoot, url, branch }
    })
    checkCheckpointProject(project, selected.project, worktrees)
    const linked = { root: selected.project, members: worktrees }
    const parentsOf = () => {
      const store = this.#options.threads()
      if (!store) throw new Error(changed)
      return checkpointParents(linked, store.worktrees())
    }
    const parents = parentsOf()
    const checkPlace = () => {
      this.#checkPlace(plan)
      const current = this.#options.checkout(conversationId)
      if (current?.path !== project || current.project !== selected.project || current.worktrees.length !== worktrees.length ||
          !isDeepStrictEqual(parentsOf(), parents) ||
          worktrees.some(member => !current.worktrees.some(row => row.path === member.path && row.repoRoot === member.repoRoot))) throw new Error(changed)
    }
    checkPlace()
    return this.#withSessionFolders({ ...ready, checkPlace, project, projectFrom: project, worktrees: { ...linked, parents } }, plan)
  }

  /** `ready` with where the machine opens each Session, when the Thread's folder has another path there. */
  #withSessionFolders(ready: ReadyPlan, { folder, sessions }: { folder: string; sessions: readonly PlanSession[] }): ReadyPlan {
    if (ready.cloudRoot === undefined) return ready
    const works = sessions.map(({ session, conversationId }) => ({ session, cwd: this.#options.session(conversationId)?.cwd ?? folder }))
    return { ...ready, sessionFolders: sessionFoldersThere({ ...ready, ...ready.worktrees && { others: ready.worktrees.members.map((member) => member.path) } }, works) }
  }

  /**
   * The Thread of `conversationId` as this Mac goes away (a sleep, a shutdown; `goingAway` names it): every running
   * turn of its Sessions paused and parked (`#stayed`), so it reads idle, and nothing of it moves: no branch, no
   * worktree, no release. It stays this Mac's; the account may continue it from its last acknowledged checkpoint while
   * the Mac is quiet, and it goes on here once the Mac is back otherwise (`unpark`). Answers the Thread and its
   * Sessions at their generations, as the going-away's note names them.
   */
  async goAway(conversationId: string, goingAway: string, handOff: ThreadHandOff): Promise<{ thread: ThreadId; sessions: Array<{ session: SessionId; generation: number }>; parked: Array<{ conversation: string; request: string; continuation: string; stopped: string[] }> }> {
    const threads = this.#options.threads()
    const thread = threads?.journalPlacement(conversationId)?.thread
    if (!threads || !thread) throw new Error(localWords("It isn't in this Mac's Threads, so nothing could continue it elsewhere."))
    // Never park a project on a standby that can restore just its first checkout.
    const own = this.#options.checkout(conversationId)
    if (own?.worktrees.some(row => row.path !== own.path)) throw new Error("Move this project explicitly to take all its worktrees.")
    const move = namedUuid(`mako going away\0${goingAway}\0${thread}`)
    const conversations = this.#conversationsOf(thread, conversationId)
    const paused: Paused[] = []
    await this.#pauseTurns(conversations, thread, handOff, paused).catch(() => hostWarn("moves", "a Thread's agents didn't all pause as this Mac went away", { stage: "pause", outcome: "failed" }))
    await this.#stayed(move, thread, handOff, paused, conversations)
    const sessions = threads.threadSessions(thread).flatMap(({ session }) => {
      const execution = threads.execution(session)
      return execution?.state === "here" ? [{ session, generation: execution.generation }] : []
    })
    // Each named with the request it goes on under, as this Mac's own join would send it (`parkedContinuation`).
    const parked = paused.map((turn) => ({ conversation: turn.conversationId, request: turn.requestId, continuation: parkedContinuation(move, turn.requestId), stopped: turn.stopped }))
    return { thread, sessions, parked }
  }

  /** A quiet note delegates exactly the listed turns to its automatic continue, before the account can receive it. */
  async noteParked(note: QuietNote): Promise<void> {
    const entrusted = new Map<string, string>()
    for (const thread of note.threads) {
      if (!thread.parked?.length) continue
      const op = await autoContinueOp(thread.thread, thread.sessions, note.note)
      for (const turn of thread.parked) entrusted.set(turn.continuation, op)
    }
    if (!entrusted.size) return
    await this.#changeParked(turns => turns.map(turn => {
      const op = entrusted.get(parkedContinuation(turn.move, turn.requestId))
      return op ? { ...turn, entrusted: op } : turn
    }))
  }

  /** Restore a window's notices without running the moves or reporting another change to the account. */
  *heldMoves() {
    for (const [move, notice] of this.#heldMoves) yield { move, ...notice }
  }

  /** Settles every move a stopped host left unsettled: before the release, kept here; after, as the cloud answered. */
  async settle(): Promise<void> {
    const names = await readdir(this.#options.folder).catch(() => [])
    const groups: Plan[] = []
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const plan = await this.#read(MoveIdSchema.parse(name.slice(0, -".json".length))).catch(() => undefined)
      if (!plan || this.#running.has(plan.move) || this.#heldMoves.has(plan.move) || (plan.following && this.#running.has(plan.following.groupMove))) continue
      if (plan.group?.some((fin) => fin.at === "unconfirmed")) groups.push(plan)
      if (plan.phase === "started" || plan.phase === "kept-here") {
        if (plan.continued?.home?.making) await this.#finishHome(plan.move)
        await this.#cancelUnused(plan)
        if (plan.cleanupPending) await this.#cleanupPending(plan)
        else await this.#clearTemporary(plan)
        continue
      }
      this.#leaving.set(plan.move, plan.thread)
      this.#milestones.set(plan.move, { released: deferred(), handed: deferred() })
      const work = (plan.binding && plan.recovery ? this.#checkRecovery(plan) : this.#resume(plan)).finally(() => this.#ended(plan.move))
      this.#running.set(plan.move, work)
      await work.catch(() => hostWarn("moves", "a move a stopped host left couldn't be settled yet", moveFields(plan, "recover", "unconfirmed")))
    }
    // A child's receipt may have settled after its parent. Refresh the summary without starting more moves.
    for (const group of groups) {
      if (group.phase !== "started") continue
      const before = JSON.stringify(group.group)
      await this.#locations(group)
      await this.#cancelUnused(group)
      if (before === JSON.stringify(group.group)) continue
      await this.#write(group)
      this.#options.step(group.asked, group.move, { kind: "moved", conversations: group.sessions.map((session) => session.conversationId), deviceName: group.to?.name, ...finLocations(group) })
    }
  }

  /**
   * A continue of this Mac's Thread that the account carried while this Mac was off (`listed`, as its Session's row
   * says it), joined as a move this Mac handed over: the account is asked to carry it on (a press whose client went
   * away is finished here), this Mac releases the Thread at the generation the account released it at, and the
   * cloud's claim is confirmed (or its refusal takes the Thread back), as for any move. Once per continue; a Thread at
   * work here waits for its turn to end (its row changes then, which joins it again). The Fins it leads don't hold it:
   * a continue of an Apex cut its tree already, so they stay here as they are, and the move's steps say how many
   * (`MoveWhileAway.finsLeft`), for the person to bring it back to them. A continue that failed changes nothing here. While it's joined, nothing of its Sessions runs here (`joining`); a message typed here meanwhile
   * goes to the cloud Thread once it's claimed. Answers how the join went, the one under way when there is: the Session is
   * settled here or there unless that's `unsettled`.
   */
  joinContinue(session: string, listed: ListedContinue): Promise<ThreadMoveOutcome> {
    if (listed.phase === "failed") return Promise.resolve({ kind: "kept-here", reason: "It didn't continue in the cloud." })
    const settled = this.#joinedContinues.get(listed.op)
    if (settled) return Promise.resolve(settled)
    if (this.#heldMoves.has(listed.op)) return Promise.resolve({ kind: "unsettled", reason: "Its move waits to be checked." })
    this.#joining.get(listed.op)?.add(session)
    const running = this.#running.get(listed.op)
    if (running) return running
    const move = MoveIdSchema.parse(listed.op)
    this.#joining.set(move, new Set([session]))
    this.#milestones.set(move, { released: deferred(), handed: deferred() })
    const work = this.#joined(session, move).then((outcome) => {
      if (outcome.kind === "moved" || outcome.kind === "kept-here") this.#joinedContinues.set(move, outcome)
      if (outcome.kind === "moved") this.#options.joinedAway?.(session, listed.op)
      return outcome
    }, (error: Error): ThreadMoveOutcome => {
      hostWarn("continues", "a continue in the cloud couldn't be joined here yet", { correlationId: moveCorrelation(move), stage: "join", outcome: "failed" })
      return { kind: "unsettled", reason: errorMessage({ error }) }
    }).finally(() => this.#ended(move))
    this.#running.set(move, work)
    return work
  }

  async #joined(session: string, move: MoveId): Promise<ThreadMoveOutcome> {
    const known = await this.#read(move).catch(() => undefined)
    if (known) {
      this.#leaving.set(move, known.thread)
      return known.phase === "started" ? { kind: "moved", cloudThread: known.cloudThread } : known.phase === "kept-here" ? { kind: "kept-here", reason: known.reason ?? "It stayed here." } : this.#resume(known)
    }
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store isn't open.")
    const id = SessionIdSchema.parse(session)
    const execution = threads.execution(id)
    if (execution && execution.state !== "here") return { kind: "unsettled", reason: localWords("It isn't this Mac's to give up.") }
    // Carried on first: a continue whose press went away before its hand-over goes on from here.
    const state = await this.#account().continueState?.(session, move, { carryOn: true })
    if (!state) throw new Error("The account has no record of this continue.")
    if (state.phase === "failed") {
      hostLog("continues", "a continue in the cloud failed while this Mac was off; the Thread stays here", { correlationId: moveCorrelation(move), stage: "continue", outcome: "failed" })
      // Nothing took it elsewhere: what it paused as this Mac went off goes on here now, not at the next owner check.
      await this.#goOnHere((turn) => turn.thread === state.thread)
      return { kind: "kept-here", reason: state.reason ?? "It didn't continue in the cloud." }
    }
    const thread = ThreadIdSchema.parse(state.thread)
    const mine = threads.threadSessions(thread)
    // The account released each at its listed generation plus one: this Mac's store must stand there too, or the
    // cloud's claim would never match its release.
    for (const carried of state.sessions) {
      const here = threads.execution(SessionIdSchema.parse(carried.session))
      if (here && here.generation !== carried.generation) throw new Error(`Its Session ${carried.session} is at generation ${here.generation} here, and the continue released it from ${carried.generation}.`)
    }
    if (mine.length !== state.sessions.length || mine.some((each) => !state.sessions.some((carried) => carried.session === each.session)))
      throw new Error("Its Sessions here aren't the ones the account continued.")
    // The account took it at a newer generation while this Mac couldn't hear: a turn this host still runs for it goes
    // on in the cloud already (its checkpoint named it running, and the cloud continues it, uncertain). Here it stops at
    // once, as a handoff pauses it; what it wrote since the checkpoint stays in the worktree, which the way back weighs
    // as it does a crashed Mac's. Its waiting messages are held, and go to the cloud with the Thread.
    let stopped = 0
    const queued: string[] = []
    for (const each of mine)
      for (const conversation of each.journals) {
        queued.push(...this.#queued(conversation))
        const paused = await this.#options.live.handOff(conversation).catch(() => {
          hostWarn("continues", "a turn of a Thread continued in the cloud couldn't be stopped here", { correlationId: moveCorrelation(move), stage: "stop", outcome: "failed" })
          return undefined
        })
        if (paused) stopped += 1
      }
    if (stopped) hostLog("continues", "a Thread continued in the cloud while this Mac was away had a turn running here: stopped, it goes on there", { correlationId: moveCorrelation(move), stage: "stop", stopped })
    // The cloud has its turns: a continuation this host scheduled of one (a crash's, held for the account's word, or the
    // turn just stopped) would run it twice, and holds the Thread here as switching providers. They go no further.
    for (const each of mine) for (const conversation of each.journals) this.#options.live.leaveContinuations?.(conversation)
    // Its own work alone holds it (`MoveScope`): the account's continue already cut its tree, so the Fins it leads stay
    // here whatever they do. A stopped turn's own bookkeeping passes in a moment and is waited for; anything else isn't:
    // one that sits idle would hold the join for ever, the Thread claimed in the cloud and never given up here.
    const busy = await this.#options.moves.settledBlockers(thread, stopped ? undefined : { waitMs: 0 }, "provider")
    if (busy.length) {
      hostWarn("continues", "a Thread continued in the cloud is at work here; it's given up once its turn ends", { correlationId: moveCorrelation(move), stage: "continue", outcome: "waiting", busy: busy.length })
      return { kind: "unsettled", reason: `It's at work here: ${busy.join("; ")}.` }
    }
    const left = this.#cut(thread)
    const finsLeft = left?.kind === "open-fins" ? left.open : undefined
    // The cloud has the Thread by now, so it's given up here whatever this device can say of its folder: only the way
    // back and the follow need that, and ask for it then (`placed`).
    const gave = await this.#options.gave?.(thread, move).catch(() => undefined)
    const found = await continuedPlace(this.#options, { conversationId: state.sessions[0].conversation, there: state.folder, url: state.repository.url, gave }).catch((error: Error) => {
      hostWarn("continues", "a Thread continued in the cloud is given up here before its folder here can be named", { correlationId: moveCorrelation(move), stage: "continue", outcome: "unplaced", reason: error.message })
      return undefined
    })
    const { members, home, ...place } = found ?? { folder: state.folder, unplaced: true as const }
    const apart = !found || found.cloudRoot !== undefined
    const branch = home?.branch ?? await this.#branchOf(place.folder)
    const plan: Plan = {
      move, thread, asked: state.sessions[0].conversation, cloudThread: state.cloudThread, ...place,
      repository: CloudRepositorySchema.parse(state.repository), others: [], phase: "released", began: Date.now(), timings: {},
      sessions: state.sessions.map((carried) => {
        const session = this.#options.session(carried.conversation)
        return { session: carried.session, conversationId: carried.conversation, harness: carried.harness, nativeId: carried.nativeId, path: session?.nativePath ?? "", ...carried.folder !== state.folder && (apart ? { ...session?.cwd && { cwd: session.cwd }, cwdThere: carried.folder } : { cwd: carried.folder }), ...carried.holdings && { holdings: carried.holdings } }
      }),
      queued,
      continued: { waiting: state.waiting, sent: [], by: state.by, at: state.at, behind: state.sessions.some((carried) => carried.freshness?.behind === true), ...finsLeft && { finsLeft }, ...members && { members }, ...home && { home }, ...gave && { gave } },
      ...state.start && { checkpoint: state.start },
      ...branch && { branch },
    }
    this.#leaving.set(move, thread)
    const actor = threads.person()
    this.#options.moves.begin({ move, thread, target: { kind: "cloud", runtime: cloudRuntimeOf(plan.cloudThread) }, actor })
    try {
      plan.handoff = await this.#options.moves.release({ operationId: stepOperation(move, "release"), move, actor }, "provider")
    } catch (error) {
      if (threads.moveStatus(move)?.phase === "leaving") this.#options.moves.cancel({ operationId: stepOperation(move, "cancel"), move, actor })
      throw error
    }
    plan.phase = "handed"
    await this.#write(plan)
    hostLog("continues", "a Thread continued in the cloud while this Mac was off was given up here", {
      ...moveFields(plan, "continue", "released"), sessions: plan.sessions.length, behind: plan.continued?.behind ?? false,
      ...finsLeft && { finsLeft },
    })
    this.#reach(plan, "released")
    return this.#resume(plan, state)
  }

  /**
   * The plan of a continue joined here as the way back and the follow need it: its folder here named, if it couldn't be
   * then (`unplaced`), and what the cloud began each of its repositories from (`settleContinued`). Throws while the folder
   * still can't be. `project`: the folder the person says its project is in now.
   */
  placed(move: string, project?: string): Promise<Plan> {
    return this.#placing(move, async (plan) => {
      if (!unplaced(plan)) return plan
      const threads = this.#options.threads()
      if (threads) await finishHome(plan, { ...this.#options, threads, write: (next) => this.#write(next) })
      // Worked out afresh until it's known whole: a repository added, taken away or put back since it was joined counts.
      const place = await continuedPlace(this.#options, askingOf(plan, project))
      putPlace(plan, place)
      delete plan.unplaced
      const branch = place.home?.branch ?? await this.#branchOf(plan.folder)
      if (branch) plan.branch = branch
      this.#placeSessions(plan)
      await this.#write(plan)
      const state = await this.#account().continueState?.(plan.sessions[0].session, plan.move)
      await settleContinued(plan, state, this.#reading(plan), project)
      await this.#write(plan)
      return plan
    })
  }

  /**
   * Makes the worktree a joined continue comes back to, for a Thread that was in the main checkout (`makeHome`); its plan
   * then. `project`: the folder the person says its project is in now.
   */
  home(move: string, project?: string): Promise<Plan> {
    return this.#placing(move, async (plan) => {
      const threads = this.#options.threads()
      if (!threads) throw new Error("The Thread store isn't open.")
      const holds = async (at: Plan) =>
        HeldAnswerSchema.parse(decodeRuntimeValue(await this.#options.cloud.callThread(at.cloudThread, "mako:move-follow", [{ folder: thereOf(at, at.folder) }]))).repositories.map(({ path }) => path)
      return await makeHome(plan, { ...this.#reading(plan), threads, write: (next) => this.#write(next), holds }, project) ?? plan
    })
  }

  /** A worktree a stopped host was making for a Thread to come back to, kept as the Thread's if it's whole, or taken away. */
  async #finishHome(move: string): Promise<void> {
    const threads = this.#options.threads()
    if (!threads) return
    await this.#placing(move, async (plan) => {
      await finishHome(plan, { ...this.#options, threads, write: (next) => this.#write(next) })
      return plan
    }).catch((error: Error) => hostWarn("returns", "a worktree a stopped host was making couldn't be settled yet; the way back tries again", { move, error: error.message }))
  }

  /** One change of a joined plan at a time, each on the plan as the last one left it. */
  #placing(move: string, change: (plan: Plan) => Promise<Plan>): Promise<Plan> {
    const run = (this.#placings.get(move) ?? Promise.resolve()).then(async () => change(await this.#read(MoveIdSchema.parse(move))))
    const settled = run.then(() => undefined, () => undefined)
    this.#placings.set(move, settled)
    void settled.then(() => {
      if (this.#placings.get(move) === settled) this.#placings.delete(move)
    })
    return run
  }

  #reading(plan: Plan) {
    const account = this.#account()
    return { ...this.#options, scratch: this.#options.folder, read: (sha256: string, file: string) => account.readCheckpoint(plan.cloudThread, sha256, file) }
  }

  /** The branch `folder` is on; undefined for one that's on none, or isn't a checkout yet. */
  #branchOf(folder: string): Promise<string | undefined> {
    return this.#options.git.run({ cwd: folder, args: ["symbolic-ref", "--short", "--quiet", "HEAD"], codes: [0, 1, 128] })
      .then((read) => (read.code === 0 ? read.stdout.toString("utf8").trim() : undefined), () => undefined)
  }

  /** A move stopped running here: nothing of it is held, and whoever lists it hears so, however it ended. */
  #ended(move: string): void {
    this.#running.delete(move)
    this.#leaving.delete(move)
    this.#joining.delete(move)
    this.#milestones.delete(move)
    this.#handed.delete(move)
    this.#options.ended?.(move)
  }

  async #carried(folder: string, repository: CloudRepository) {
    try {
      await this.#options.carried?.(folder, "a move", repository.url)
    } catch (error) {
      throw carryError(error instanceof Error ? error : undefined)
    }
  }

  async #move(conversationId: string, move: MoveId, handOff: ThreadHandOff | undefined, target?: ThreadMoveTarget, desktopRead = false): Promise<ThreadMoveOutcome> {
    const to = target && "device" in target ? target : undefined
    const known = await this.#read(move).catch(() => undefined)
    if (known) this.#leaving.set(move, known.thread)
    if (known?.continued?.pending) return this.#checkDelivery(known)
    if (known?.recovery) return this.#checkRecovery(known)
    if (known?.phase === "started" && known.group) await this.#locations(known)
    if (known) return known.phase === "started" ? movedOutcome(known) : known.phase === "kept-here" ? { kind: "kept-here", reason: known.reason ?? "It stayed here." } : this.#resume(known)
    let plan: Plan
    const from = conversationId
    const groupAccount = target?.withFins && this.#options.account()?.accountId?.()
    let stage = "plan"
    /** Turns paused before the Thread went onto its own branch: they go along, or on here if it stays. */
    const paused: Paused[] = []
    let queued: string[] | undefined
    try {
      // A Thread in the main checkout goes onto its own branch first, taking only its own changes: the rest of the move
      // goes from there, and the main checkout is never the cloud's. Asked by the person, once nothing else would keep
      // it here. Handed off (a sleep, a shutdown, a quit), its turns are paused first and it goes as itself, never as a
      // fork: a handoff waits for no turn to end, and a fork would leave the paused turn behind.
      if (target?.withFins && (!this.#options.checkout(conversationId) || (handOff && handOff.why !== "asked")))
        throw new Error("Move a Thread with its Fins explicitly from its own worktree.")
      if (this.#options.ownBranch && !this.#options.checkout(conversationId)) {
        const weighed = await this.#plan(conversationId, move, handOff, "later", to)
        const thread = this.#options.threads()?.journalPlacement(conversationId)?.thread
        if (handOff && thread) {
          // This path pauses before making the worktree. Check here too, while the turn can still run.
          if (!to && this.#options.carried) {
            const folder = weighed.repository ? weighed.folder : weighed.onto?.repository
            if (folder) await this.#carried(folder, weighed.repository ?? await this.#options.repositoryOf(folder))
          }
          if (this.#cut(thread)) throw new Error("Move this Thread onto its own branch before handing it off with running Fins.")
          stage = "pause"
          this.#options.step(conversationId, move, { kind: "pausing" })
          const conversations = this.#conversationsOf(thread, conversationId)
          queued = conversations.flatMap(id => this.#queued(id))
          await this.#pauseTurns(conversations, thread, handOff, paused)
        }
        this.#options.step(conversationId, move, { kind: "own-branch" })
        stage = "own-branch"
        // A Mac going off moves in haste: the journal is waited for briefly, and the moved Sessions aren't resumed here.
        const haste = handOff?.releaseBy !== undefined ? { by: Math.min(Date.now() + HASTE_SETTLE_MS, handOff.releaseBy - RELEASE_TAKES_MS) } : undefined
        const going = await this.#options.ownBranch(conversationId, { asItself: handOff !== undefined, ...haste && { haste } })
        if (going !== conversationId) this.#options.step(conversationId, move, { kind: "own-branch", to: going })
        conversationId = going
        // A fork has no session of its harness's until its first turn, so there's nothing of it to carry yet.
        if (conversationId !== from && !this.#options.session(conversationId)?.nativeId)
          throw new Error("It's on its own branch now, as a conversation forked from this one, which starts with its next message. Send it one, then move it to the cloud.")
      }
      stage = conversationId === from ? "plan" : "plan-on-branch"
      plan = await this.#plan(conversationId, move, handOff, "now", to)
      if (to) {
        // Another of the account's devices: it clones the Thread's repositories, as a placed Fin's start does, a
        // project of several into a folder of its own that holds each at its place inside.
        if (desktopRead && !target?.withFins && (!handOff || handOff.why === "asked")) plan.desktopRead = true
        plan.to = { device: to.device, ...to.name && { name: to.name } }
        plan.cloudThread = ""
      }
      if (target?.withFins) {
        const ids = new Set(target.withFins)
        const selected = (this.#options.movableFins?.(plan.thread) ?? []).filter((fin) => ids.has(fin.child))
        if (!selected.length || ids.size !== target.withFins.length || selected.length !== ids.size || !this.#options.checkMovingFins || !this.#cut(plan.thread))
          throw new Error("The selection of local Fins changed. Choose which Fins to move again.")
        if (!groupAccount || groupAccount !== this.#options.account()?.accountId?.()) throw new Error("Reconnect the account that started the move.")
        plan.groupAccount = groupAccount
        if ("cloud" in target) plan.centsPerHour = target.centsPerHour
        plan.group = selected.map((fin) => ({ ...fin, move: MoveIdSchema.parse(namedUuid(`mako fin move\0${move}\0${fin.child}`)), at: "source" }))
      }
      if (queued) plan.queued = queued
      if (conversationId !== from) plan.from = from
      if (plan.handingOff) plan.handingOff.paused.push(...paused)
      if (!to) this.#options.skew?.(plan.sessions.map((session) => session.harness))
      this.#leaving.set(move, plan.thread)
      // Kept ready while it worked: its records and checkout are there already, and only the last seconds go.
      stage = "standby"
      // Another device keeps no cloud Thread ready: it gets ready with the move.
      const ready = plan.to ? undefined : await this.#options.ready?.take(plan.thread, plan.folder, plan.repository, thereOf(plan, plan.folder)).catch(() => undefined)
      if (ready) {
        plan.cloudThread = ready.cloudThread
        if (ready.checkpoint) plan.held = ready.checkpoint
        plan.timings.standby = 0
      }
    } catch (error) {
      const reason = errorMessage({ error })
      const tree = error instanceof TreeKeepsError ? error.cut.kind : undefined
      const access = error instanceof MoveAccessError ? { repository: error.repository, ...error.install && { install: error.install } } : undefined
      logMoveDiagnostic(() => hostWarn("moves", "a move stayed here before its plan was saved", { op: "host.thread-move", outcome: "kept-here", correlationId: moveCorrelation(move), forked: conversationId !== from, stage, ...moveDiagnosticReason({ error }) }))
      const placed = this.#options.threads()?.journalPlacement(conversationId)
      await this.#stayed(move, placed?.thread, handOff, paused, [conversationId])
      this.#options.step(conversationId, move, { kind: "kept-here", reason, ...paused.length && { continued: true }, ...tree && { tree }, ...access && { access } })
      return { kind: "kept-here", reason, ...tree && { tree }, ...access && { access } }
    }
    await this.#write(plan)
    return this.#resume(plan, undefined, plan.group ? "selected" : undefined)
  }

  /** The plan's `cloudRoot`, when a cloud machine holds the Thread's folder at another path than this device does. */
  #cloudRoot(folder: string, project: string | undefined, repository: string): { cloudRoot?: string } {
    const cloudRoot = (this.#options.cloudRoot ?? cloudRootOf)({ folder, ...project !== undefined && { project }, repository })
    return cloudRoot === (project ?? folder) ? {} : { cloudRoot }
  }

  /** Says where the machine holds each Session's own folder, for a Thread whose folder has another path there. */
  #placeSessions(plan: Plan): void {
    if (plan.cloudRoot === undefined) return
    const members = [plan.folder, ...plan.others.map((other) => other.path)]
    for (const session of plan.sessions) if (session.cwd !== undefined) session.cwdThere ??= sessionThere(plan, members, session.cwd)
  }

  /**
   * Refuses a Thread whose sessions the cloud can't go on with, its folder having another path there: read from what the
   * cloud makes machines from, before the Thread goes onto its own branch and before a machine starts.
   */
  async #opensThere(sessions: readonly PlanSession[]): Promise<void> {
    const opens = await this.#options.foreignFolder?.() ?? []
    const harness = sessions.find((session) => !opens.includes(session.harness))?.harness
    if (harness === undefined) return
    const cloud = this.#options.harnessCloud
    const instead = cloud && nearestCloudHarness(cloud.order().filter((each) => opens.includes(each)), cloud.of, harness)
    const label = (each: string) => cloud?.label(each) ?? each
    throw new HarnessKeepsError(harness, localWords(`Mako Cloud can’t open ${label(harness)} from this Thread’s folder yet, so it stays on this Mac. ${instead ? `Switch it to ${label(instead)} to move it.` : "It can move once Mako Cloud updates itself."}`), instead)
  }

  /**
   * What a move carries, read before anything changes: refused, with the reason, when the Thread can't move. `checkout:
   * "later"`: weighed for a Thread in the main checkout before it goes onto its own branch: everything but its folder,
   * and nothing is planned.
   */
  async #plan(conversationId: string, move: MoveId, handOff: ThreadHandOff | undefined, checkout?: "now", to?: MoveTarget, following?: Plan["following"]): Promise<Plan>
  async #plan(conversationId: string, move: MoveId, handOff: ThreadHandOff | undefined, checkout: "later", to?: MoveTarget): Promise<Weighed>
  async #plan(conversationId: string, move: MoveId, handOff: ThreadHandOff | undefined, checkout: "now" | "later" = "now", to?: MoveTarget, following?: Plan["following"]): Promise<Plan | Weighed> {
    const account = this.#options.account()
    if (!account || !(await account.id())) throw new Error(to ? localWords("Moving to another device needs this Mac signed in to Mako.") : localWords("Moving to the cloud needs this Mac signed in to Mako Cloud."))
    if (to && !this.#options.devices) throw new Error("This Mako moves Threads to the cloud, not to another device.")
    const threads = this.#options.threads()
    if (!threads) throw new Error("Moves need the Thread store, which didn't open.")
    const placed = threads.journalPlacement(conversationId)
    if (!placed) throw new Error("This conversation isn't in a Thread yet.")
    // A Thread that runs elsewhere, or is on its way, has nothing here to move: said as it is, before anything else.
    for (const { session } of threads.threadSessions(placed.thread)) {
      const execution = threads.execution(session)
      if (execution && execution.state !== "here") throw new Error(execution.state === "elsewhere" && execution.owner.kind === "cloud"
        ? localWords("This Thread runs in the cloud already. Bring it back to this Mac first to move it again.")
        : executionRefusal(execution) ?? "This Thread is moving already.")
    }
    // The tree stays whole (`treeCut`), handed off or not: a handoff pauses a turn, never a Fin that sits open, so it
    // would make a machine, wait out its pause and stay all the same. A Mac going away weighs it as it stands, with no
    // wait on the account.
    const cut = handOff && handOff.why !== "asked" ? this.#cut(placed.thread) : await this.#settledCut(placed.thread)
    if (cut && !(following && cut.kind === "fin")) throw new TreeKeepsError(cut)
    // Asked before anything is made: a busy Thread starts no machine. The release asks again, with no wait before it
    // commits. A handoff pauses what works instead, once everything ahead is done.
    if (!handOff) {
      const busy = await this.#options.moves.settledBlockers(placed.thread, undefined, this.#cut(placed.thread) ? "provider" : "thread")
      if (busy.length) throw new Error(`Moves happen between turns: ${busy.join("; ")}.`)
    }
    const own = this.#options.checkout(conversationId)
    if (checkout === "now" && !own)
      throw new Error(handOff && this.#options.ownBranch
        ? "A Thread in the project folder goes onto its own branch before it moves, once its turn has ended. Move it then."
        : "A Thread moves to the cloud from its own worktree. Move it into one first; the main checkout stays here.")
    // A project of several repositories: the cloud Thread is made at the first's worktree, which its machine clones,
    // and the machine clones the others beside it; each goes by its own checkpoint.
    const worktrees = [...own?.worktrees ?? []].sort((left, right) => left.path.localeCompare(right.path))
    if (own) threads.assertMovePlace(placed.thread, worktrees.length ? worktrees.map(member => member.path) : [own.path])
    const project = own && worktrees.length > 1 ? own.path : undefined
    const folder = project ? worktrees[0]?.path ?? "" : own?.path ?? this.#options.session(conversationId)?.cwd ?? ""
    const sessions: PlanSession[] = []
    for (const moving of threads.threadSessions(placed.thread)) {
      const conversation = moving.journals.includes(conversationId) ? conversationId : moving.journals.at(-1)
      if (conversation !== conversationId && conversation && this.#options.archived?.(conversation)) continue
      const session = conversation ? this.#options.session(conversation) : undefined
      const { nativeId, nativePath, harness, cwd } = session ?? {}
      const account = conversation && harness && nativeId ? this.#options.live.pinnedAccount?.(conversation, harness) : undefined
      if (!conversation || !session || !nativeId || !nativePath || !harness) throw new Error("Every tab in the Thread needs to have started before it moves: send a first message or close the empty tab.")
      const root = project ?? folder
      if (own && !withinFolder(cwd, root)) throw new Error(`A tab in this Thread works in ${cwd ?? "another folder"}, outside its worktree, so the Thread can't move.`)
      const { modeId, tuning } = this.#settings(session, nativeId)
      const planned: PlanSession = { session: moving.session, conversationId: conversation, harness, nativeId, path: nativePath, currentMode: session.currentMode }
      if (own && cwd && !sameFolder(cwd, folder)) planned.cwd = cwd
      if (modeId) planned.modeId = modeId
      if (tuning) planned.tuning = structuredClone(tuning)
      if (session.title) planned.title = session.title
      // Account names belong to one device. Only the cloud has a provisioned sign-in for a named pin.
      if (to && selectionOf(account) !== null)
        throw new Error("This Thread uses a named account here. Switch it to the harness’s default account before moving it to another device.")
      if (account) planned.account = account
      sessions.push(planned)
    }
    if (!sessions.length) throw new Error("This Thread has no sessions to move.")
    // Every Session goes on on its machine, so each one's harness must run there, said before anything is made. A device
    // says what it runs as it gets ready (`mako:move-ready`), before anything is released.
    const cloud = to ? undefined : this.#options.harnessCloud
    for (const { harness } of sessions) {
      const placement = cloud?.of(harness)
      if (!cloud || placement?.kind !== "unavailable") continue
      const instead = nearestCloudHarness(cloud.order(), cloud.of, harness)
      throw new HarnessKeepsError(harness, localWords(`${cloudUnavailableLine(cloud.label(harness))}, so this Thread stays on this Mac: ${placement.reason}${instead ? ` Switch it to ${cloud.label(instead)} to move it.` : ""}`), instead)
    }
    // Weighed before a Thread in the main checkout goes onto its own branch too: its repository must be one the cloud
    // clones. A project folder of several is weighed repository by repository once its worktree is made.
    const inRepository = await this.#options.git.succeeds(folder, ["rev-parse", "--show-toplevel"])
    if (to && !inRepository && (own || !await this.#options.planned?.(conversationId)))
      throw new Error("This folder is not a Git checkout. Keep the Thread here or choose a Git worktree before moving.")
    const repository = own || inRepository ? await this.#options.repositoryOf(folder) : undefined
    const others = []
    for (const worktree of project ? worktrees.slice(1) : []) {
      const other = await this.#options.repositoryOf(worktree.path)
      others.push({ path: worktree.path, url: other.url, ...other.branch && { branch: other.branch } })
    }
    // A private repository the cloud's machine couldn't clone is said now, with what fixes it, before anything boots. A
    // device clones on its own credentials, and says so as it gets ready.
    if (repository && !to) await checkMoveAccess({ isPublic: this.#options.repositoryIsPublic ?? ((url) => publicOnGitHub(url)), ...account.githubAccess && { access: (url) => account.githubAccess!(url) } }, [repository.url, ...others.map((other) => other.url)])
    const onto = own || to ? undefined : await this.#options.planned?.(conversationId)
    const first = onto?.repositories[0]
    // Another path there is its worktree's, or the one its own branch would get: when no name can be told for that one
    // yet (every plain one is taken), the folder it goes in says enough.
    const madeIn = own || to ? undefined : this.#options.worktreesIn?.()
    const apart = onto && first ? this.#cloudRoot(first.folder, onto.project, (await this.#options.repositoryOf(first.root)).url).cloudRoot !== undefined
      : own ? !to && repository !== undefined && this.#cloudRoot(folder, project, repository.url).cloudRoot !== undefined
      : madeIn !== undefined && !cloudHolds(madeIn)
    if (apart) await this.#opensThere(sessions)
    if (checkout === "later") return { thread: placed.thread, sessions, folder, ...repository && { repository }, ...onto && { onto } }
    if (!repository) throw new Error(`A Thread moves to ${to ? "another device" : "the cloud"} from its own worktree. Move it into one first; the main checkout stays here.`)
    const plan: Plan = { move, thread: placed.thread, asked: conversationId, cloudThread: this.#options.newCloudThread(), folder, repository, others, sessions, phase: "preparing", began: Date.now(), timings: {} }
    if (following) plan.following = following
    if (project) {
      plan.project = project
      plan.projectName = basename(own?.project ?? project)
    }
    if (!to) {
      Object.assign(plan, this.#cloudRoot(folder, project, repository.url))
      this.#placeSessions(plan)
    }
    if (handOff) plan.handingOff = { why: handOff.why, ...handOff.releaseBy !== undefined && { releaseBy: handOff.releaseBy }, paused: [] }
    return plan
  }

  /** Check every selected worktree while its turns can still run. */
  async #stageGroup(parent: Plan): Promise<Plan[]> {
    const to = parent.to
    if (!parent.group || (to && (!parent.takesTree || !parent.takesAccount || !parent.takesPromptActor))) throw new Error("The device cannot take this Thread’s Fins. Update Mako there.")
    const children = await mapLimit(parent.group, 3, async (fin) => {
      const plan = await this.#plan(fin.conversation, fin.move, { why: "asked" }, "now", to, { parent: parent.thread, op: fin.op, groupMove: parent.move })
      if (fin.child !== plan.thread || this.leaving(plan.thread)) throw new Error(`${fin.name} is moving already.`)
      plan.groupAccount = parent.groupAccount
      if (to) {
        plan.to = { device: to.device, name: to.name }
        plan.cloudThread = ""
      }
      return plan
    })
    const plans = [parent, ...children]
    const folders = plans.map((plan) => plan.project ?? plan.folder)
    if (to && new Set(folders.map((folder) => basename(folder).toLowerCase())).size !== plans.length)
      throw new Error("Choose worktrees with distinct folder names so each arrives in its own folder.")
    if (folders.some((folder, i) => folders.some((other, j) => i !== j && withinFolder(folder, other))))
      throw new Error("Each selected Fin needs a separate worktree outside the others.")
    this.#checkGroup(parent, children)
    if (!to) {
      await this.#stageCloud(parent, children)
      return children
    }
    // Sibling worktrees share the repository's temporary checkpoint refs. Transfer in parallel,
    // but let each fetch and clear those refs before the next application starts.
    let staged = Promise.resolve()
    const stage = (apply: () => Promise<void>) => {
      staged = staged.then(apply)
      return staged
    }
    await mapLimit(children, 3, (child) => this.#ahead(child, stage))
    const owner = to.owner
    if (owner?.kind !== "device" || children.some((child) => !child.to?.owner || !sameOwner(child.to.owner, owner)))
      throw new Error("The destination changed while preparing the worktrees. Choose the device again.")
    const destinations = plans.map((plan) => plan.to?.folder)
    if (destinations.some((folder) => !folder) || new Set(destinations).size !== plans.length)
      throw new Error("The destination needs a different worktree for each Thread.")
    this.#checkGroup(parent, children)
    return children
  }

  /** Each intent is durable before admission. Only reserved machines receive a checkout. */
  async #stageCloud(parent: Plan, children: Plan[]): Promise<void> {
    const account = this.#account()
    const threads = this.#options.threads()
    const group = parent.group
    if (!threads || !group || !account.reserveCloudFin || !account.cancelCloudFin || !account.startCloudFin) throw new Error("Update Mako to move these Fins.")
    const members = [parent, ...children]
    const needsAccounts = members.some(member => member.sessions.some(session => selectionOf(session.account) !== null))
    const [device, limits, accounts] = await Promise.all([
      account.deviceId(), account.cloudFinLimits?.(), needsAccounts ? account.moveAccounts?.() : [],
    ])
    const quote = groupQuote(limits)
    if (!device || !quote || quote.available < children.length + 1 || quote.centsPerHour !== parent.centsPerHour)
      throw new Error("Cloud capacity or cost changed. Check the selection and try again.")
    parent.groupDevice = device
    for (const member of members) {
      member.groupDevice = device
      if (threads.threadSessions(member.thread).length !== member.sessions.length) throw new Error("Every Session must move with its Thread.")
      for (const session of member.sessions) {
        const selected = selectionOf(session.account)
        if (selected !== null && !accounts?.some(row => row.harness === session.harness && row.account === selected && (!row.expiresAt || Date.parse(row.expiresAt) > Date.now())))
          throw new Error(`Reconnect the selected ${session.harness} account before moving these Fins.`)
      }
    }
    const generation = (id: string) => {
      const owner = threads.execution(SessionIdSchema.parse(id))
      if (owner?.state !== "here" || owner.owner.kind !== "device") throw new Error("The owner of a selected Session changed.")
      return owner.generation
    }
    const placements = await mapLimit(children.map((child, i) => ({ child, fin: group[i] })), CLOUD_FIN_CONCURRENCY, async ({ child, fin }) => {
      const edge = this.#options.finEdge?.(child.thread)
      if (!edge || edge.op !== child.following?.op || edge.parent !== parent.thread || !parent.sessions.some(session => session.session === edge.parentSession))
        throw new Error("The Fin selection changed. Choose the Fins again.")
      const moving = CloudFinMoveSchema.parse({
        op: edge.op, parent: parent.thread, session: edge.parentSession, generation: generation(edge.parentSession), cloud: parent.cloudThread,
        group: parent.move, child: child.thread, move: child.move, sessions: child.sessions.map(({ session }) => ({ id: session, generation: generation(session) })),
      })
      child.binding = moving
      const where = { moving, harness: child.sessions[0].harness, folder: thereOf(child, child.folder), repository: child.repository }
      const op = finMoveOp(moving)
      child.cloudThread = await cloudFinThread(op)
      const start = { thread: child.cloudThread, op, inputSha256: await finMoveDigest(where) }
      return { child, start, where, fin }
    })
    this.#checkGroup(parent, children)
    const owns = (request: typeof placements[number]["start"], held: typeof placements[number]["start"] & { by: string; cancel: boolean }) =>
      held.by === device && !held.cancel && request.op === held.op && request.thread === held.thread && request.inputSha256 === held.inputSha256
    parent.admittingFins = true
    for (let first = 0; first < placements.length; first += CLOUD_FIN_CONCURRENCY) {
      const batch = placements.slice(first, first + CLOUD_FIN_CONCURRENCY)
      for (const { start, fin } of batch) fin.reservation = start
      await this.#write(parent)
      await prepareCloudFins(batch, async ({ start, fin }) => {
        this.#checkAccount(parent)
        const answer = await account.reserveCloudFin!(start)
        if (!answer.ok || !owns(start, answer.reservation) || answer.reservation.phase !== "reserved") {
          delete fin.reservation
          throw new Error("Mako Cloud couldn’t reserve the selected Fins. Check your limits or choose fewer Fins.")
        }
        if (groupQuote(answer.limits)?.centsPerHour !== parent.centsPerHour)
          throw new Error("The Fin price changed. Check the selection again.")
      })
    }
    parent.timings.reserved = Date.now() - parent.began
    await this.#ahead(parent, async stageParent => {
      // The parent passed readiness and sent its files. Save the cleanup receipt before starting Fins.
      // Its machine can apply that checkpoint while up to three Fins prepare on separate machines.
      await this.#write(parent)
      this.#checkGroup(parent, children)
      let failed = false
      const staged = stageParent().catch(error => {
        failed = true
        throw error
      })
      const prepare = async ({ child, start, where }: typeof placements[number]) => {
        this.#checkAccount(parent)
        const placed = await account.startCloudFin!({ ...start, ...where })
        if (!placed.ok || !owns(start, placed.reservation) || placed.reservation.phase !== "running" || placed.thread !== child.cloudThread || placed.folder !== where.folder)
          throw new Error("Mako Cloud couldn’t prepare a selected Fin. Check the worktrees and try again.")
        if (!failed) await this.#ahead(child, apply => apply())
      }
      // Start the short batch first. Four Fins still take two rounds, but only one machine starts
      // before the parent confirms its checkout. A slow parent can never launch a second batch.
      const first = placements.length % CLOUD_FIN_CONCURRENCY || CLOUD_FIN_CONCURRENCY
      await finishTransfers(parent, [staged, prepareCloudFins(placements.slice(0, first), prepare)])
      if (placements.length > first) {
        this.#checkGroup(parent, children)
        await prepareCloudFins(placements.slice(first), prepare)
      }
    })
    delete parent.admittingFins
    await this.#write(parent)
    this.#checkGroup(parent, children)
  }

  #checkAccount(plan: Plan): void {
    if (!plan.groupAccount || plan.groupAccount !== this.#options.account()?.accountId?.()) throw new Error("The account changed while preparing the move.")
  }

  /** A child that never started or was definitely refused owes no machine. Keep unknown reservations intact. */
  async #cancelUnused(parent: Plan): Promise<void> {
    const unused = parent.group?.filter(fin => fin.reservation && fin.at === "source")
    if (!unused?.length || parent.groupAccount !== this.#options.account()?.accountId?.()) return
    const account = this.#account()
    await mapLimit(unused, 3, async fin => {
      const answer = await account.cancelCloudFin?.(fin.reservation!).catch(() => undefined)
      if (answer && (answer.ok ? answer.reservation.cancel : ["conflict", "missing", "cancelled"].includes(answer.reason))) delete fin.reservation
    })
    await this.#write(parent)
  }

  #checkGroup(plan: Plan, children: Plan[]): void {
    const check = this.#options.checkMovingFins
    this.#checkAccount(plan)
    if (!check) throw new Error("This host cannot move the selected Fins.")
    const selected = plan.following ? [plan] : children
    const members = selected.map(child => {
      if (!child.following) throw new Error("A selected Fin has no parent.")
      const binding = child.binding
      if (binding) {
        const threads = this.#options.threads()
        const owner = threads?.execution(SessionIdSchema.parse(binding.session))
        const arrived = !!plan.following
        if (!owner || owner.generation !== binding.generation + (arrived ? 2 : 0) ||
            (arrived && (owner.state !== "elsewhere" || owner.owner.kind !== "cloud" || owner.owner.runtime !== cloudRuntimeOf(binding.cloud))) ||
            (!arrived && owner.state !== "here" && !(owner.state === "leaving" && owner.move === plan.move)) ||
            binding.sessions.some(({ id, generation }) => {
              const current = threads?.execution(SessionIdSchema.parse(id))
              return current?.generation !== generation || (current.state !== "here" && !(current.state === "leaving" && current.move === child.move))
            })) throw new Error("A Session changed owners during the move.")
      }
      return { child: child.thread, op: child.following.op }
    })
    check(plan.following?.parent ?? plan.thread, members, plan.to?.device ?? plan.binding?.cloud ?? plan.cloudThread, !!plan.following)
    for (const member of [plan, ...children]) this.#checkSessions(member)
  }

  #settings(session: Pick<LiveSnapshot["session"], "harness" | "currentMode" | "settings">, nativeId: string) {
    const remembered = this.#options.remembered(session.harness, nativeId)
    // A failed write can leave the ledger behind. An offline edit can put it ahead. Neither grants
    // permission to override the other. A harness reporting null has no mode to compare.
    const modeId = session.currentMode === null ? remembered?.modeId : session.currentMode
    if (modeId === "" || (remembered?.modeId !== undefined && modeId !== remembered.modeId))
      throw new Error("A tab’s permissions changed. Open the tab here, choose its access level again and retry the move.")
    const reported = session.settings
    // A harness can report effort without repeating the model. Keep that choice over an older saved one.
    const tuning = reported?.model ? reported : reported?.options ? { ...remembered?.settings, options: reported.options } : remembered?.settings
    return { modeId, tuning }
  }

  #checkSessions(plan: Plan): void {
    for (const session of plan.sessions) {
      const live = this.#options.session(session.conversationId)
      if (!live || live.nativeId !== session.nativeId || live.harness !== session.harness)
        throw new Error("A tab changed during the move. Check the Thread and try again.")
      const { modeId, tuning } = this.#settings(live, session.nativeId)
      // Before plans kept the live mode, only agreement with the saved grant can confirm it.
      const observed = session.currentMode === undefined ? session.modeId ?? null : session.currentMode
      if (live.currentMode !== observed || modeId !== session.modeId ||
          !isDeepStrictEqual(tuning, session.tuning) || this.#options.live.pinnedAccount?.(session.conversationId, session.harness) !== session.account)
        throw new Error("A tab’s account, model, tuning or permissions changed. Check the Thread and try moving it again.")
    }
  }

  /** Read the last durable owner for each independently released Fin. Never repeat a handoff to learn its result. */
  async #locations(parent: Plan): Promise<void> {
    for (const fin of parent.group ?? []) {
      const saved = await this.#read(fin.move).catch(() => undefined)
      if (!saved || saved.following?.groupMove !== parent.move || saved.thread !== fin.child) continue
      fin.at = saved.phase === "started" || saved.phase === "claimed" ? "destination" : saved.phase === "kept-here" ? "source" : "unconfirmed"
      fin.reason = saved.reason
    }
  }

  async #follow(parent: Plan, children: Plan[]): Promise<void> {
    const staged = new Map(children.map(child => [child.move, child]))
    for (const fin of parent.group ?? []) {
      const child = staged.get(fin.move)
      if (!child) continue
      // The parent already owns its mirrored edge there. A Fin refused here continues to use that route.
      // Replace the cleanup obligation with a runnable plan before any pause.
      await this.#write(child)
      fin.at = "unconfirmed"
      await this.#write(parent)
      this.#leaving.set(child.move, child.thread)
      this.#milestones.set(child.move, { released: deferred(), handed: deferred() })
      const work = this.#resume(child, undefined, "staged").finally(() => this.#ended(child.move))
      this.#running.set(child.move, work)
      const result = await work.catch((error: Error) => ({ kind: "unsettled" as const, reason: error.message }))
      fin.at = result.kind === "moved" ? "destination" : result.kind === "kept-here" ? "source" : "unconfirmed"
      if ("reason" in result) fin.reason = result.reason
      await this.#write(parent)
      if (fin.at === "unconfirmed") break
    }
    await this.#locations(parent)
    await this.#cancelUnused(parent)
  }

  #held(plan: Plan): ThreadMoveOutcome {
    const pending = plan.continued?.pending
    const step = pending ? { kind: "unsettled" as const, reason: pending.outcome === "unknown"
      ? "The Thread moved. Check whether its waiting message arrived before sending it again."
      : "The Thread moved, but a waiting message stayed here. Contact Mako support to recover it." } : RECOVERY_STEP
    this.#heldMoves.set(plan.move, { conversationId: plan.asked, step })
    this.#options.step(plan.asked, plan.move, step)
    return step
  }

  /** Check status reads once. Neither an absent answer nor a failed read authorizes a new hand-over or refusal. */
  async #checkRecovery(plan: Plan): Promise<ThreadMoveOutcome> {
    let answer: MoveAnswer | undefined
    try {
      answer = await this.#answered(plan)
    } catch {
      hostWarn("moves", "a held move still needs recovery", moveFields(plan, "recovery", "unconfirmed"))
    }
    if (answer?.move !== plan.move) return this.#held(plan)
    delete plan.recovery
    return this.#advance(plan, undefined, answer)
  }

  /** A restart or a join restores a recovery notice without sending anything to the destination. */
  async #resume(plan: Plan, continued?: ContinueState, selection?: "selected" | "staged"): Promise<ThreadMoveOutcome> {
    if (plan.recovery || plan.continued?.pending) return this.#held(plan)
    try {
      return await this.#advance(plan, continued, undefined, selection)
    } catch (error) {
      if (!(error instanceof CloudRecoveryError) || (plan.phase !== "released" && plan.phase !== "handed")) throw error
      plan.recovery = error.unconfirmed ? "unknown" : "not-applied"
      await this.#write(plan)
      return this.#held(plan)
    } finally {
      // Staging drains its workers before returning. Only untouched probes can still owe cleanup.
      if (selection === "selected" && plan.group && plan.to) {
        await mapLimit(plan.group, 3, async fin => {
          if (fin.at !== "source") return
          const child = await this.#read(fin.move).catch(() => undefined)
          if (child?.transfer && child.following?.groupMove === plan.move && child.thread === fin.child &&
              child.phase === "kept-here" && child.cleanupPending) await this.#cleanup(child)
        })
      }
    }
  }

  /** Carries a move on from wherever its plan stands. */
  async #advance(plan: Plan, continued?: ContinueState, answer?: MoveAnswer, selection?: "selected" | "staged"): Promise<ThreadMoveOutcome> {
    let children: Plan[] = []
    const step = (next: ThreadMoveStep) => this.#options.step(plan.asked, plan.move, next)
    let prepared: PreparedMessages | undefined
    const previous = plan.phase === "preparing" ? this.#options.threads()?.moveStatus(plan.move)?.phase : plan.phase
    if (plan.phase === "preparing") {
      let fins: FinDeparture | undefined
      try {
        // The store commits before the plan is renamed. A restart in between needs only the release receipt.
        if (previous !== "released") {
          if (plan.admittingFins) throw new CloudRecoveryError(true)
          if (previous === "cancelled") throw new Error("The move was cancelled before release.")
          step({ kind: "packing" })
          if (plan.group && selection !== "selected") throw new Error("The group move was interrupted before release. Choose the Fins again.")
          if (plan.following) {
            if (selection !== "staged") throw new Error("The move stopped before release. The Fin stays on its original device.")
            this.#checkGroup(plan, [])
          } else {
            if (plan.to || !plan.group) await this.#inTime(plan, () => this.#ahead(plan))
            else fins = await this.#options.prepareTree?.(plan.thread, plan.cloudThread)
            if (plan.group) children = await this.#stageGroup(plan)
          }
          const cut = plan.following ? undefined : this.#cut(plan.thread)
          if (cut) {
            if (cut.kind !== "open-fins" || this.#cut(plan.thread, true) || !this.#options.prepareTree || (plan.handingOff && plan.handingOff.why !== "asked")) throw new TreeKeepsError(cut)
            if (!plan.takesTree) throw new Error("The destination can’t take this Thread’s Fin reports. Update Mako there or choose another device.")
            fins ??= await this.#options.prepareTree(plan.thread, plan.to?.device ?? plan.cloudThread)
          }
          // Check the destination while the current turn can still run uninterrupted.
          const waiting = this.#waiting(plan)
          if (waiting.some(group => group.prompts.some(prompt => prompt.attachments.length))) {
            const deviceId = await this.#account().deviceId()
            if (!deviceId) throw new Error(localWords("This Mac isn't signed in to Mako."))
            prepared = await this.#prepareMessages(plan, waiting, deviceId, await this.#destination(plan))
            this.#checkPrepared(plan, prepared)
          }
          if (plan.group) {
            if (!fins) throw new Error("The selected Fins no longer belong to this Thread.")
            const checked = fins
            fins = () => { this.#checkGroup(plan, children); return checked() }
            fins()
          }
          if (plan.handingOff) {
            if (plan.groupDevice) plan.timings.pausing = Date.now() - plan.began
            step({ kind: "pausing" })
            await this.#pause(plan, fins)
          }
        }
        await this.#release(plan, fins, prepared)
      } catch (error) {
        if (previous === "released" || plan.handoff || this.#options.threads()?.moveStatus(plan.move)?.phase === "released") {
          const reason = "The Thread was released. Mako needs to confirm the handoff before it can continue."
          hostWarn("moves", "the release receipt couldn't be saved", moveFields(plan, "release", "unconfirmed"))
          step({ kind: "unsettled", reason })
          return { kind: "unsettled", reason }
        }
        if (error instanceof CloudRecoveryError) return this.#keep(plan, RECOVERY_STEP.reason, "held")
        return this.#keep(plan, errorMessage({ error }), "local", error instanceof TreeKeepsError ? error.cut.kind : undefined)
      }
    }
    // Let go of here: a caller that waits only for that hears it now, whether this host released it or a stopped one did.
    if (plan.phase !== "preparing") this.#reach(plan, "released")
    let uncertainDispatch = previous === "handed"
    if (plan.phase === "released" && !answer) {
      step({ kind: "handing-over" })
      try {
        // A move a stopped host already handed over, or the cloud answered, goes on from there.
        answer = await this.#answered(plan)
        if (!answer) {
          // A release recovered from disk skips the store guard. An older host could have saved a
          // conflicting grant. Respect an existing answer, but never send an unchecked handoff.
          if (previous === "released") this.#checkSessions(plan)
          this.#checkPlace(plan)
          // What only this Mac has goes first, a few files and lines at most: nothing runs the Thread now, so the
          // machine arrives with that and never with what went before the release. Then the cloud carries the rest.
          await this.#sendRequired(plan)
          plan.timings.sent = Date.now() - plan.began
          const phase = await named(`${capitalized(whereTo(plan))} couldn't be handed the move`, this.#handOver(plan, prepared))
          uncertainDispatch = phase === "unknown"
          plan.phase = "handed"
          plan.timings.handed = Date.now() - plan.began
          await this.#write(plan)
        }
      } catch (error) {
        if (error instanceof CloudRecoveryError) throw error
        hostWarn("moves", "a released move couldn't be handed over", moveFields(plan, "handover", "unconfirmed"))
        answer = await this.#refuse(plan, errorMessage({ error }))
        if (!answer) {
          const reason = localWords(`This Mac couldn't hand the Thread to ${whereTo(plan)}: ${errorMessage({ error })}. Keep this Mac awake while it checks again.`)
          step({ kind: "unsettled", reason })
          return { kind: "unsettled", reason }
        }
      }
    }
    if (plan.phase === "handed" && !answer) {
      // The cloud carries a move it was handed whatever becomes of this Mac; a device needs this Mac's answer heard.
      if (!plan.to) this.#reach(plan, "handed")
      step({ kind: "resuming", ...plan.continued && { whileAway: whileAway(plan.continued) } })
      // The journal precedes dispatch. Only the receiver can distinguish an interrupted send
      // from an accepted handover. It serializes refusal with acceptance and keeps either decision.
      if (uncertainDispatch && plan.transfer && plan.to && plan.handoff)
        answer = await this.#refuse(plan, "The move was interrupted before this device received the Thread. Try moving it again.")
      answer ??= await this.#awaitAnswer(plan)
      if (!answer) {
        hostWarn("moves", "the move has no receipt yet", moveFields(plan, "receipt", "unconfirmed"))
        const reason = localWords(`${capitalized(whereTo(plan))} carries this Thread through, and this Mac hasn't heard how it went yet. Keep this Mac awake while it checks again.`)
        step({ kind: "unsettled", reason })
        return { kind: "unsettled", reason }
      }
    }
    if (answer) {
      // A crossed reply says nothing about this release. Keep it in transit until its own answer arrives.
      if (answer.move !== plan.move) throw new CloudRecoveryError(true)
      if (answer.kind === "refused") return this.#keep(plan, answer.reason, "refused")
      await this.#confirm(plan, answer)
      // A continue's start, the checkout the cloud began from, is known once its machine arrived.
      if (plan.continued && !plan.checkpoint) {
        const state = continued?.start ? continued : await this.#account().continueState?.(plan.sessions[0].session, plan.move).catch(() => undefined)
        if (state?.start) plan.checkpoint = state.start
      }
      plan.phase = "claimed"
      plan.timings.claimed = Date.now() - plan.began
      await this.#write(plan)
    }
    if (plan.phase === "claimed") {
      // The destination starts each conversation and carries each paused turn on; this Mac follows them there.
      const to = plan.to
      const devices = this.#options.devices
      for (const session of plan.sessions) {
        if (to && devices) await devices.adopt({ conversationId: session.conversationId, device: to.device, harness: session.harness })
        else await this.#options.cloud.adopt({ conversationId: session.conversationId, threadId: plan.cloudThread, harness: session.harness, repository: plan.repository })
      }
      for (const { conversationId, ids } of plan.carrying ?? [])
        this.#options.live.carried(conversationId, ids, "cloud")
      if (plan.group) await this.#follow(plan, children)
      this.#reach(plan, "handed")
      // A continue was handed over by the account, before anything waited here: the turns this Mac paused as it went
      // off go on there, then what waits here now goes after them.
      if (plan.continued) {
        if (!await this.#sendJoined(plan, plan.continued)) return this.#held(plan)
      }
      plan.phase = "started"
      plan.timings.started = Date.now() - plan.began
      await this.#write(plan)
      // What the cloud began each repository from, while the account surely still has it: the way back asks again if this can't.
      if (plan.continued) void this.placed(plan.move).catch((error: Error) => hostWarn("continues", "what a continue in the cloud began from isn't known here yet", { correlationId: moveCorrelation(plan.move), stage: "continue", outcome: "unread", reason: error.message }))
      hostLog("moves", plan.to ? "a Thread moved to another device" : "a Thread moved to the cloud", { ...moveFields(plan, "start", "confirmed"), ...moveTimings(plan), sessions: plan.sessions.length })
    }
    const carried = carriedOf(plan)
    step({ kind: "moved", ...plan.groupAccount && plan.to?.name && { deviceName: plan.to.name }, ...finLocations(plan), conversations: plan.sessions.map((session) => session.conversationId), ...plan.handingOff?.paused.length && { continued: true }, ...carried && { carried }, ...plan.continued && { whileAway: whileAway(plan.continued) } })
    return movedOutcome(plan)
  }

  /**
   * Everything that can go before the release: the cloud Thread made, the checkout and each Session's records sent,
   * and its machine up with the folder cloned (`mako:move-ready`). A machine that can't start (the cloud is full) or
   * can't clone keeps the Thread here, never released, rather than in transit until it can.
   */
  async #ahead(plan: Plan, stageFin?: (apply: () => Promise<void>) => Promise<void>): Promise<void> {
    this.#checkPlace(plan)
    const account = this.#account()
    const destination = await this.#destination(plan)
    let proof: CarriedAuth | undefined
    // A device says first whether it takes a Thread from another at all: one from before says nothing, and is updated;
    // one that takes a project folder of one repository only is updated for a project of several.
    if (plan.to) {
      const said = MovesSpokenSchema.safeParse(decodeRuntimeValue(await named(`It can't move to ${whereTo(plan)}`, destination.call("mako:agents-capabilities", [])))).data
      const refusal = devicesMovesRefusal(said?.moves, plan.others.length > 0, whereTo(plan), plan.folder)
      if (refusal) throw new Error(refusal)
      if ((said?.moves ?? 0) >= DEVICE_MOVES_TRANSFER || plan.transfer) {
        const threads = this.#options.threads()
        const devices = this.#options.devices
        if (!destination.from || !threads || !devices?.recordsRoot || (said?.moves ?? 0) < DEVICE_MOVES_TRANSFER)
          throw new Error("Update both devices before moving this Thread.")
        const generations = threads.threadSessions(plan.thread).map(({ session }) => {
          const here = threads.execution(session)
          if (!here || (here.state !== "here" && !(here.state === "leaving" && here.move === plan.move))) throw new Error("This device no longer owns the Thread.")
          return { id: session, generation: here.generation, owner: here.owner }
        })
        const history = plan.transfer?.history ?? await mapLimit([plan.folder, ...plan.others.map(member => member.path)], 2, path => moveHistory(this.#options.git, path))
        const transfer = TransferScope.parse({
          history, ...plan.desktopRead && { desktopRead: true },
          account: moveAccount(account), sender: destination.from.device, receiver: plan.to.device,
          project: moveProject(plan.folder, plan.repository.url, plan.others.length ? plan.project : undefined, plan.others),
          source: generations[0]?.owner, generations: generations.map(({ id, generation }) => ({ id, generation })),
          sessions: plan.sessions.map(({ harness, nativeId, conversationId }) => ({ harness, nativeId, conversationId })),
        })
        if (plan.transfer && !isDeepStrictEqual(transfer, plan.transfer)) throw new Error("The move's owner or account changed.")
        plan.transfer = transfer
        const local = temporaryMove(devices.recordsRoot, plan.move, plan.thread, transfer)
        proof = await devices.sign?.(plan.to.device, { thread: plan.thread, action: "mako:move-bytes", digest: await callDigest(local.link.id) })
        plan.timings.made = Date.now() - plan.began
        // A stopped host can discard an unstarted Fin, but must never start it on recovery.
        await this.#write(stageFin ? { ...plan, phase: "kept-here", cleanupPending: true } : plan)
      }
    }
    // The machine's own names for the Thread's folders: this device's, unless it can't make them (`cloudRoot`).
    const folder = thereOf(plan, plan.folder)
    // A prewarmed destination may have read the account before a local change reached it.
    await Promise.all([
      !plan.binding && this.#options.syncMcp?.().catch(() => { throw new Error("This device couldn’t bring the account’s MCP servers up to date, so this Thread stays here.") }),
      !plan.to && this.#carried(plan.folder, plan.repository),
    ])
    if (!plan.to) {
      plan.timings.carried = Date.now() - plan.began
      if (!plan.binding) await account.createThread(plan.cloudThread, plan.repository, { folder, harness: plan.sessions[0]?.harness ?? "", ...plan.placeOn && { placeOn: plan.placeOn } })
      plan.timings.made = Date.now() - plan.began
    }
    // A project of several repositories: the machine clones the others beside the first as it gets ready, so one it
    // can't clone keeps the Thread here. A machine from before carries takes none of these, and says so by refusing.
    const repositories = plan.others.map(({ path, url, branch }) => ({ path: thereOf(plan, path), url, ...branch && { branch } }))
    const moving = [...new Set(plan.sessions.map((session) => session.harness))]
    await finishTransfers(plan, [
      !plan.transfer && this.#sendRequired(plan),
      // Never queued: a cloud that can't start the machine now says so now, and the Thread stays here. A device gets
      // ready from this device's word on where it's from: the Thread, its repository to find or clone there.
      named(plan.to ? `It can't move to ${whereTo(plan)}` : "Its cloud machine didn't get ready", destination.call("mako:move-ready", [{ folder, harnesses: moving, launches: plan.sessions.map(({ harness, tuning }) => ({ harness, ...tuning && { tuning } })), ...repositories.length && { repositories }, ...destination.from && { from: { ...destination.from, ...plan.transfer && { transfer: plan.transfer, proof }, move: plan.move, thread: plan.thread, repository: plan.repository, ...plan.following && { following: plan.following }, ...repositories.length && plan.project && { project: { folder: plan.project, name: plan.projectName ?? basename(plan.project) } } } } }], { refuseUnstarted: true }).then((answer) => {
        const ready = ReadyAnswerSchema.safeParse(decodeRuntimeValue(answer)).data
        plan.takesCarry = ready?.carry === true
        plan.takesTree = plan.takesCarry && ready?.tree === true
        plan.takesPromptActor = ready?.promptActor === true
        plan.takesPromptHold = ready?.promptHold === true
        plan.takesAccount = ready?.account === true
        if (!plan.takesAccount && plan.sessions.some((session) => session.account))
          throw new Error(`Update Mako on ${whereTo(plan)} before moving. This version can’t keep the selected account.`)
        const missing = plan.sessions.find((session) => (plan.to ? session.account === "default" : selectionOf(session.account) === null) && ready?.missingSignIns?.includes(session.harness))
        if (missing) {
          const label = this.#options.harnessCloud?.label(missing.harness) ?? missing.harness
          if (plan.to) throw new Error(defaultSignIn(label, whereTo(plan)))
          throw new Error(`Mako Cloud has no sign-in for ${label}. Check Devices & sync in Settings before moving.`)
        }
        // A session's records name the folder it was made in. A machine that can't go on with them elsewhere is told now,
        // while the Thread still runs here.
        if (plan.cloudRoot !== undefined && !moving.every((harness) => ready?.foreignFolder?.includes(harness)))
          throw new Error("It’s from before Mako Cloud’s last update, so this Thread stays here. Move it again for a new one.")
        if (!plan.to && plan.groupAccount) {
          if (!ready?.nativeGroup || ready.folder !== folder || !plan.takesTree || !plan.takesAccount || !plan.takesPromptActor || !plan.takesPromptHold)
            throw new Error("It’s from before Mako Cloud’s last update, so this Thread and its Fins stay here. Move them again for a new one.")
          for (const harness of moving) {
            const version = this.#options.nativeVersion?.(harness)
            if (!version || ready.nativeGroup[harness] !== version) throw new Error(`Update ${harness} to match Mako Cloud before moving these Fins.`)
          }
        }
        if (plan.to && plan.following && (!ready?.following || !plan.takesTree || !plan.takesAccount || !plan.takesPromptActor))
          throw new Error("Update Mako on the selected device before moving Fin worktrees there.")
        if (plan.to) {
          if (plan.transfer && (!plan.takesCarry || ready?.owner?.kind !== "device")) throw new Error("Update the destination to receive the complete checkout.")
          if (!ready?.owner) throw new Error(`${whereTo(plan)} runs a Mako that takes no Thread from another device yet. Update Mako there, then move it again.`)
          if (plan.transfer) {
            const history = plan.transfer.history
            if (ready.bases?.length !== history.length || ready.bases.some((base, i) => base && !history[i]?.commits.includes(base)))
              throw new Error("The device could not verify this project's history. Update Mako on both devices.")
            plan.bases = ready.bases
          }
          plan.to.owner = ready.owner
          plan.to.folder = ready.folder
        }
        plan.timings.ready = Date.now() - plan.began
      })),
    ])
    if (plan.transfer) await this.#sendRequired(plan)
    // What the hand-over would do with what went ahead, done now on the machine while the Thread still runs here.
    // Only time is at stake: one that fails leaves the hand-over to do it whole.
    const checkpoint = plan.checkpoint
    const stage = async () => {
      if (!checkpoint) return
      try {
        await destination.call("mako:move-stage", [{ move: plan.move, folder, checkpoint, ...plan.transfer && { carry: plan.carry?.ref }, sessions: plan.sessions.map(({ harness, nativeId, holdings }) => ({ harness, nativeId, ...plan.transfer && { holdings } })) }], { refuseUnstarted: true })
        plan.timings.staged = Date.now() - plan.began
      } catch (error) {
        if (plan.transfer || stageFin || plan.group || error instanceof CloudRecoveryError) throw error
        hostWarn("moves", "a move couldn't be staged ahead; its hand-over does it whole", moveFields(plan, "stage", "failed"))
      }
    }
    // Staging reads the immutable checkpoint already sent. The local refresh can overlap that round trip.
    await Promise.all([
      stageFin ? stageFin(stage) : stage(),
      !plan.transfer && !plan.groupDevice && plan.checkpoint && this.#sendCheckout(plan).catch(() => hostWarn("moves", "a move's checkout wasn't brought up to date before the release", moveFields(plan, "checkout", "failed"))),
    ])
    plan.timings.ahead = Date.now() - plan.began
    if (!stageFin) await this.#write(plan)
  }

  /**
   * A handoff's pause (rule 2): once everything ahead is done, each running turn is paused, its waiting messages held,
   * and the Thread waits to be quiet. On a sleeping Mac's deadline, nothing is paused unless the release can still
   * follow in time; one paused that can't be released continues here (`#keep`).
   */
  async #pause(plan: Plan, fins?: FinDeparture): Promise<void> {
    const handingOff = plan.handingOff
    if (!handingOff) return
    const late = () => handingOff.releaseBy !== undefined && Date.now() > handingOff.releaseBy - RELEASE_TAKES_MS
    // Late, a Mac going off still pauses its turns, so nothing runs on it as it goes; the Thread stays (`#keep`).
    if (late() && !goesOff(handingOff)) throw new Error(TOO_LATE)
    plan.queued ??= plan.sessions.flatMap(({ conversationId }) => this.#queued(conversationId))
    await this.#pauseTurns(plan.sessions.map((session) => session.conversationId), plan.thread, handingOff, handingOff.paused, () => this.#write(plan), fins)
    // Released only with time left for the hand-over; otherwise it stays, as `#keep` says.
    if (late()) throw new Error(TOO_LATE)
    plan.timings.paused = Date.now() - plan.began
  }

  /**
   * Each running turn of `conversations` paused, its waiting messages held, into `paused`; then the Thread waits to be
   * quiet. A checkpoint may take up to the normal move budget, subject to the handoff deadline.
   */
  async #pauseTurns(conversations: readonly string[], thread: ThreadId, handOff: ThreadHandOff, paused: Paused[], saved?: () => Promise<void>, fins?: FinDeparture): Promise<void> {
    for (const conversationId of conversations) {
      const each = await this.#options.live.handOff(conversationId)
      if (each && !paused.some((known) => known.requestId === each.requestId)) {
        paused.push({ conversationId, ...each })
        await saved?.()
      }
    }
    const by = Math.min(Date.now() + ANSWER_WAIT_MS, handOff.releaseBy ?? Number.POSITIVE_INFINITY)
    const busy = await this.#options.moves.settledBlockers(thread, { waitMs: PAUSE_SETTLES_MS, pauseBy: by }, fins ? "provider" : "thread")
    if (busy.length) throw new Error(`Its agents didn't pause in time: ${busy.join("; ")}.`)
  }

  /** The Thread's conversations a move takes: `asked` for its own Session, each other Session's newest, archived ones left. */
  #conversationsOf(thread: ThreadId, asked: string): string[] {
    return (this.#options.threads()?.threadSessions(thread) ?? []).flatMap((moving) => {
      const conversation = moving.journals.includes(asked) ? asked : moving.journals.at(-1)
      return conversation && (conversation === asked || !this.#options.archived?.(conversation)) ? [conversation] : []
    })
  }

  /**
   * `start`'s work, unless a Mac going off reaches its deadline first: then the move stays, and nothing starts once
   * it's past. What went ahead goes on by itself, and a cloud Thread it makes, this move's alone, is refused once it's
   * there, so the cloud ends its machine.
   */
  async #inTime(plan: Plan, start: () => Promise<void>): Promise<void> {
    const releaseBy = plan.handingOff?.releaseBy
    if (!goesOff(plan.handingOff) || releaseBy === undefined) return start()
    if (Date.now() >= releaseBy - RELEASE_TAKES_MS) throw new Error(TOO_LATE)
    const work = start()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), Math.max(0, releaseBy - RELEASE_TAKES_MS - Date.now())) })
    try {
      if ((await Promise.race([work.then(() => "done" as const), late])) === "done") return
    } finally {
      clearTimeout(timer)
    }
    void work.then(() => this.#refuse(plan, TOO_LATE)).catch(() => undefined)
    throw new Error(TOO_LATE)
  }

  #waiting(plan: Plan): Waiting {
    return plan.sessions.flatMap(({ conversationId }) => {
      const prompts = this.#options.live.waitingPrompts(conversationId).map(prompt => ({
        ...prompt, hold: prompt.hold === "mako" && plan.queued?.includes(prompt.id) ? undefined : prompt.hold,
      }))
      if (!plan.takesPromptHold && prompts.some(prompt => promptDetails(prompt)))
        throw new Error("Update Mako at the destination before moving waiting messages with a schedule, pause or display text.")
      return prompts.length ? [{ conversationId, prompts }] : []
    })
  }

  #checkPrepared(plan: Plan, prepared?: PreparedMessages): void {
    const waiting = this.#waiting(plan)
    if (waiting.some(group => group.prompts.some(prompt => prompt.attachments.length)) && !isDeepStrictEqual(prepared?.waiting, waiting))
      throw new Error("The waiting messages changed. Check the queue and move the Thread again.")
  }

  async #prepareMessages(plan: Plan, waiting: Waiting, deviceId: string, destination: Destination): Promise<PreparedMessages> {
    // The handoff arrives with both the claim and the arrival. It only exists after release.
    const messages = await waitingOperations(waiting, (id, args) =>
      moveOperation(plan, deviceId, destination.target, "mako:live-prompt", args, `prompt\0${id}`), MOVE_INPUT_BYTES - 2 * MOVE_HANDOFF_BYTES, Boolean(plan.to), destination.call)
    return { waiting, deviceId, ...messages }
  }

  /**
   * Hands the move to the cloud to carry through (`MoveHandOverRequest`): the claim, and every operation this Mac
   * would otherwise send itself, encoded as it would send them under ids of the move's, so a repeat reaches the same
   * end. In order: the machine's arrival (the checkout applied, each Session written and opened there before the
   * claim, so a harness that can't start on the machine refuses the move); each conversation started; each turn the
   * handoff paused continued as Mako's; and every message that waited here, sent under its own id and marked here as
   * gone with the Thread.
   */
  async #handOver(plan: Plan, prepared?: PreparedMessages): Promise<string> {
    const checkpoint: MoveCheckpoint | undefined = plan.checkpoint
    if (!checkpoint) throw new Error("The move has no checkpoint to carry.")
    const account = this.#account()
    const deviceId = await account.deviceId()
    if (!deviceId) throw new Error(localWords("This Mac isn't signed in to Mako."))
    if (plan.groupDevice && deviceId !== plan.groupDevice) throw new Error("Reconnect the device that started this move.")
    const calls: Array<{ channel: string; args: unknown[]; key: string }> = []
    // A session pinned to an account opens on it there, so its first launch asks for that account's sign-in by name.
    const folder = thereOf(plan, plan.folder)
    const sessions = plan.sessions.map(({ harness, nativeId, holdings, conversationId, cwd: cwdHere, cwdThere: cwd = cwdHere, modeId, tuning, account }) => ({
      harness, nativeId, ...holdings && { holdings },
      ...spanOf(this.#options.interchangeable?.(harness)),
      open: { conversationId, ...cwd !== undefined && { cwd }, ...modeId !== undefined && { modeId }, ...tuning !== undefined && { tuning }, ...account !== undefined && plan.takesAccount && { account } },
    }))
    // With the handoff: the machine's store files the Thread under the same IDs as this Mac's. With the carry, to a
    // machine that takes one: the Thread's other repositories, its files outside its folder and its file history.
    const carry = plan.takesCarry ? plan.carry?.ref : undefined
    let fin: string | undefined
    if (plan.binding) {
      const edge = this.#options.finEdge?.(plan.thread)
      if (!edge?.remote?.source || edge.remote.device !== plan.binding.cloud || edge.op !== plan.binding.op || edge.parentSession !== plan.binding.session)
        throw new Error("The Fin’s parent changed during the move.")
      fin = JSON.stringify(ThreadParentSchema.parse({ ...edge, remote: { ...edge.remote, source: undefined } }))
    }
    calls.push({ channel: "mako:move-arrive", args: [{ ...plan.groupDevice && { nativeGroup: true }, ...fin && { fin }, move: plan.move, folder, checkpoint, sessions, ...plan.handoff && { handoff: plan.handoff }, ...carry && { carry } }], key: "arrive" })
    for (const session of plan.sessions) {
      const options: LiveStartOptions = { conversationId: session.conversationId, resume: session.nativeId }
      if (session.modeId) options.modeId = session.modeId
      if (session.tuning) options.tuning = session.tuning
      if (session.account) options.account = session.account
      if (session.title) options.title = session.title
      calls.push({ channel: "mako:live-start", args: [session.harness, session.cwdThere ?? session.cwd ?? folder, options], key: `start\0${session.conversationId}` })
    }
    // A wait the Thread's agent armed ends here; its agent hears so there, to arm it again: named among what the
    // handoff stopped when a turn goes on there, else as a message of its own that starts its first turn there.
    const waitNotes = new Map(plan.sessions.map(({ conversationId }) => [conversationId, this.#options.live.waitsDeparting?.(conversationId, plan.began) ?? []]))
    for (const { conversationId, requestId, stopped } of plan.handingOff?.paused ?? []) {
      const told = [...stopped, ...waitNotes.get(conversationId) ?? []]
      waitNotes.delete(conversationId)
      calls.push({ channel: "mako:live-continue-turn", args: [conversationId, namedUuid(`mako move\0${plan.move}\0${requestId}\0continue`), { reason: "handed-off", continues: requestId, ...told.length && { stopped: told } }], key: `continue\0${requestId}` })
    }
    // As Mako's words only: a machine whose `mako:live-prompt` takes no actor would draw it as the person's, and its
    // agent would read it as their instruction, so there it's dropped; the wait still ended, and the person's line with it.
    for (const [conversationId, notes] of waitNotes) {
      if (!notes.length) continue
      if (!plan.takesPromptActor) {
        hostLog("moves", "a wait's note wasn't sent: the machine takes no actor on a prompt", { ...moveFields(plan, "wait", "skipped"), waits: notes.length })
        continue
      }
      calls.push({ channel: "mako:live-prompt", args: [conversationId, namedUuid(`mako move\0${plan.move}\0${conversationId}\0turn-waits`), notes.join("\n\n"), [], undefined, { actor: { kind: "service", name: "turn-wait" } }], key: `turn-waits\0${conversationId}` })
    }
    const destination = await this.#destination(plan)
    const waiting = this.#waiting(plan)
    const operations = calls.map(({ channel, args, key }) => moveOperation(plan, deviceId, destination.target, channel, args, key))
    const claim = this.#claimRequest(plan)
    const carrying = waiting.map(({ conversationId, prompts }) => ({ conversationId, ids: prompts.map(prompt => prompt.id) }))
    if (waiting.length) {
      // On restart or a queued edit, build only from the journal that still owns these IDs.
      const messages = prepared?.deviceId === deviceId && isDeepStrictEqual(prepared.waiting, waiting)
        ? prepared : await this.#prepareMessages(plan, waiting, deviceId, destination)
      const size = Buffer.byteLength(JSON.stringify({ claim, operations: [] })) + operations.reduce((sum, operation) => sum + operationBytes(operation), messages.bytes) - 1
      if (size > MOVE_INPUT_BYTES) throw new Error(MOVE_SIZE_WORDS)
      operations.push(...messages.operations)
    }
    if (carrying.length) {
      plan.carrying = carrying
      await this.#write(plan)
    }
    this.#checkPlace(plan)
    // Save the intent first. A restart must resolve this move on the receiver without sending it again.
    if (plan.transfer) {
      plan.phase = "handed"
      await this.#write(plan)
    }
    const phase = await destination.handOver({ claim, operations }).catch((error: Error) => {
      if (plan.transfer && error instanceof RuntimeDisconnectedError && error.unconfirmed) return "unknown"
      throw error
    })
    hostLog("moves", "a move was handed over to carry through", { ...moveFields(plan, "handover", phase === "unknown" ? "unconfirmed" : "answered"), operations: operations.length })
    return phase
  }

  #queued(conversationId: string): string[] {
    return this.#options.live.waitingPrompts(conversationId).filter(prompt => !prompt.hold).map(prompt => prompt.id)
  }

  /** After a claim the move answer proves ownership alone. Check the exact message on its new owner. */
  async #checkDelivery(plan: Plan): Promise<ThreadMoveOutcome> {
    const joined = plan.continued
    const pending = joined?.pending
    if (!joined || !pending) return this.#held(plan)
    const { conversationId, id } = pending
    if (!await this.#received(plan, conversationId, id)) return this.#held(plan)
    joined.sent.push({ conversationId, id })
    delete joined.pending
    await this.#write(plan)
    return this.#resume(plan)
  }

  async #received(plan: Plan, conversationId: string, id: string): Promise<boolean> {
    try {
      const value = await this.#options.cloud.callThread(plan.cloudThread, "mako:live-snapshot", [conversationId], conversationId, { refuseUnstarted: true })
      return hasMoveReceipt(value, conversationId, id)
    } catch {
      return false
    }
  }

  /** Commit each receipt before retiring its source. An interrupted write leaves either the receipt or a pending ID. */
  async #sendJoined(plan: Plan, joined: NonNullable<Plan["continued"]>): Promise<boolean> {
    const key = (conversationId: string, id: string) => JSON.stringify([conversationId, id])
    const sent = new Set(joined.sent.map(receipt => key(receipt.conversationId, receipt.id)))
    const waiting = new Set(joined.waiting)
    const deliver = async (conversationId: string, id: string, channel: "mako:live-continue-turn" | "mako:live-prompt", args: unknown[]) => {
      joined.pending = { conversationId, id, outcome: "unknown" }
      await this.#write(plan)
      try {
        await this.#options.cloud.callThread(plan.cloudThread, channel, args, conversationId)
      } catch (error) {
        if (error instanceof RuntimeDisconnectedError && !error.unconfirmed) {
          // A temporary outage known to precede admission is safe for the next settle.
          delete joined.pending
          await this.#write(plan)
          throw error
        }
        if (error instanceof AdmissionRefusedError || (error instanceof CloudRecoveryError && !error.unconfirmed)) {
          joined.pending.outcome = "not-applied"
          await this.#write(plan)
        }
        hostWarn("continues", "a joined message needs recovery", moveFields(plan, "join", joined.pending.outcome))
        return false
      }
      joined.sent.push({ conversationId, id })
      sent.add(key(conversationId, id))
      delete joined.pending
      await this.#write(plan)
      return true
    }
    for (const turn of await this.#parkedTurns()) {
      if (turn.thread !== plan.thread) continue
      const { move, conversationId, requestId, stopped, at } = turn
      const id = parkedContinuation(move, requestId)
      const input = { reason: "handed-off", continues: requestId, ...stopped.length && { stopped } }
      if (!sent.has(key(conversationId, id))) {
        if (turn.entrusted === plan.move) {
          // The account can have sent this even when the current machine has no receipt.
          if (!await this.#received(plan, conversationId, id)) {
            joined.pending = { conversationId, id, outcome: "unknown" }
            await this.#write(plan)
            return false
          }
        } else if (!await deliver(conversationId, id, "mako:live-continue-turn", [conversationId, id, input])) return false
      }
      await this.#changeParked(turns => turns.filter(other => other.thread !== plan.thread || other.move !== move ||
        other.conversationId !== conversationId || other.requestId !== requestId || other.at !== at))
    }
    for (const { conversationId } of plan.sessions) {
      for (const prompt of this.#options.live.waitingPrompts(conversationId)) {
        if (!waiting.has(prompt.id) && !sent.has(key(conversationId, prompt.id))) {
          const args = await promptArgs(conversationId, prompt, { pausedHere: plan.queued, upload: (channel, args) => this.#options.cloud.callThread(plan.cloudThread, channel, args) }).catch(() => undefined)
          if (!args) {
            joined.pending = { conversationId, id: prompt.id, outcome: "not-applied" }
            await this.#write(plan)
            return false
          }
          if (!await deliver(conversationId, prompt.id, "mako:live-prompt", args)) return false
        }
        this.#options.live.carried(conversationId, [prompt.id], "cloud")
      }
    }
    return true
  }

  /**
   * The cloud's answer to a move it carries through, waited for at the cloud a few seconds at a time: a claim once its
   * machine took the Thread, or a refusal. Undefined if none came while this host waited (it asks again when it
   * settles its moves); a Mac that sleeps meanwhile asks again as it wakes.
   */
  async #awaitAnswer(plan: Plan): Promise<MoveAnswer | undefined> {
    const until = Date.now() + ANSWER_WAIT_MS
    for (let attempt = 0; Date.now() < until; attempt++) {
      try {
        const answer = await (await this.#destination(plan)).answer(MOVE_ANSWER_WAIT_MS)
        if (answer) return answer
      } catch (error) {
        if (error instanceof CloudRecoveryError) throw error
        this.#waitingLog.info("waiting for a move receipt", { ...moveFields(plan, "receipt", "waiting"), attempt: attempt + 1 })
        await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 500 * 2 ** attempt)))
      }
    }
    return undefined
  }

  /** A move reached a milestone: whoever waits only for that hears it now. */
  #reach(plan: Plan, milestone: Milestone): void {
    if (milestone === "handed") this.#handed.add(plan.move)
    this.#milestones.get(plan.move)?.[milestone].resolve(plan.cloudThread)
  }

  async #release(plan: Plan, fins?: FinDeparture, prepared?: PreparedMessages): Promise<void> {
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store closed.")
    const actor = threads.person()
    if (threads.moveStatus(plan.move)?.phase !== "released") {
      const target: ExecutionOwner = (await this.#destination(plan)).owner()
      this.#checkPrepared(plan, prepared)
      this.#options.moves.begin({ move: plan.move, thread: plan.thread, target, actor })
    }
    try {
      // Recheck inside the store after provider shutdown. Even an unloaded parent can have a start in flight.
      const guard = () => {
        this.#checkPlace(plan)
        if (plan.following) {
          this.#checkGroup(plan, [])
          return []
        }
        if (!plan.group) this.#checkSessions(plan)
        const cut = this.#cut(plan.thread, !!fins)
        if (cut) throw new TreeKeepsError(cut)
        return fins?.() ?? []
      }
      plan.handoff = await this.#options.moves.release({ operationId: stepOperation(plan.move, "release"), move: plan.move, actor, fins: guard }, fins ? "provider" : "thread")
    } catch (error) {
      if (threads.moveStatus(plan.move)?.phase === "leaving") this.#options.moves.cancel({ operationId: stepOperation(plan.move, "cancel"), move: plan.move, actor })
      if (!(error instanceof MoveNotQuietError)) throw error
      // A Fin started since the plan asked holds the release: said as the plan would have, with what clears it.
      const cut = this.#cut(plan.thread)
      throw cut ? new TreeKeepsError(cut) : new Error(`Moves happen between turns: ${error.reasons.join("; ")}.`)
    }
    plan.phase = "released"
    plan.timings.released = Date.now() - plan.began
    await this.#write(plan)
  }

  #checkPlace(plan: Plan): void {
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store closed.")
    threads.assertMovePlace(plan.thread, [plan.folder, ...plan.others.map(other => other.path)])
  }

  /**
   * The Thread's checkout as it stands: each repository's checkpoint, sent unless the cloud has it, then the carry
   * naming them all with the files outside its folder and its file history. Sent ahead and again after the release; a
   * part that hasn't changed is the same bytes, which the cloud has already.
   */
  async #sendCheckout(plan: Plan): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true })
    const scratch = await mkdtemp(join(this.#options.folder, `${plan.move}-`))
    // While it goes ahead, how much of it has gone is said with the packing step; after the release, nothing is.
    const progress = plan.phase === "preparing" ? new SentProgress((sent) => this.#options.step(plan.asked, plan.move, { kind: "packing", sent })) : undefined
    try {
      const destination = await this.#destination(plan)
      const send = (checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string) => {
        this.#checkPlace(plan)
        return destination.sendCheckpoint(checkpoint, file, progress?.adding(checkpoint.bytes))
      }
      const repositories: MoveCarryRepository[] = []
      const skipped: MoveLeft[] = []
      for (const [at, path] of [plan.folder, ...plan.others.map((other) => other.path)].entries()) {
        const other = at === 0 ? undefined : plan.others[at - 1]
        // What went ahead, if nothing changed since: the capture then only reads the index and the files' stat.
        const before = other ? (other.checkpoint && other.trees && { checkpoint: other.checkpoint, trees: other.trees }) : (plan.checkpoint && plan.trees && { checkpoint: plan.checkpoint, trees: plan.trees })
        const capture = async () => {
          const folder = await mkdtemp(join(scratch, "checkout-"))
          const git = this.#options.git
          if (!plan.transfer) return captureMoveCheckpoint(git, path, folder, undefined, undefined, before || undefined)
          const root = await git.output(path, ["rev-parse", "--show-toplevel"])
          const origin = await this.#options.repositoryOf(path)
          if (!sameFolder(path, root) || origin.url !== (other?.url ?? plan.repository.url))
            throw new Error("A project repository changed. Check the Thread's worktrees before moving again.")
          const work = await checkoutWork(git, path, true)
          const base = plan.bases?.[at]
          if (base === undefined) throw new Error("The receiver did not confirm every repository.")
          const head = await git.output(path, ["rev-parse", "--verify", "HEAD"])
          if (await unpushedSecret(git, path, this.#scan, { head, base }))
            throw new Error("An unpushed commit may contain a secret. Remove it from the commit before moving.")
          const captured = await captureLeaving(git, path, folder, work, this.#scan, MOVE_CHECKPOINT_MAX_BYTES, before || undefined, base)
          if (captured.checkpoint.head !== head) throw new Error("The branch changed while checking its history. Move the Thread again.")
          skipped.push(...captured.left)
          return captured
        }
        const { checkpoint, file, trees, reused } = await capture()
        if (plan.phase !== "preparing") hostLog("moves", "a move's checkout after the release", moveFields(plan, "checkout", reused ? "unchanged" : "changed"))
        if (other) {
          if (!reused && checkpoint.sha256 !== other.checkpoint?.sha256) await send(checkpoint, file)
          other.checkpoint = checkpoint
          other.trees = trees
        } else {
          if (!reused && checkpoint.sha256 !== plan.held) await send(checkpoint, file)
          plan.held = checkpoint.sha256
          plan.checkpoint = checkpoint
          plan.trees = trees
        }
        repositories.push({ path: thereOf(plan, path), ...other && { url: other.url }, ...other?.branch && { branch: other.branch }, checkpoint })
      }
      const root = plan.project ?? plan.folder
      const folder = thereOf(plan, root)
      const { read, left: stayed } = await readOutside(this.#options.outside?.(plan.thread) ?? [], root, !!plan.transfer, folder)
      stayed.push(...skipped)
      // A Windows path names nothing on a cloud machine, so only the person here hears what stayed on this PC.
      const left = plan.to ? stayed : stayed.filter(({ path }) => !windowsPath(path))
      const known = await this.#options.history?.(plan.thread)
      const history = known && plan.cloudRoot !== undefined ? historyFor(known, mapThere(plan)) : known
      const tree = plan.takesTree || this.#options.carriesTree?.() ? this.#options.carriedTree?.(plan.thread) : undefined
      if (plan.groupDevice && plan.group && plan.handoff && !tree) throw new Error("The selected Fin report routes are missing.")
      if (tree && plan.groupDevice && plan.group && plan.handoff) {
        const selected = new Map(plan.group.map(fin => [fin.child, fin]))
        tree.fins = tree.fins.map(raw => {
          const edge = ThreadParentSchema.parse(raw)
          const fin = selected.get(edge.child)
          if (!fin?.reservation || !edge.placed?.routed || fin.op !== edge.op) return raw
          selected.delete(edge.child)
          return CarriedFinSchema.parse({ ...edge, placed: { ...edge.placed, moving: { thread: fin.reservation.thread, move: fin.move } } })
        })
        if (selected.size) throw new Error("A selected Fin has no confirmed report route.")
      }
      const notes = this.#options.notes?.(plan.thread)
      // A project folder of several repositories: the instruction files it keeps beside them, which no checkpoint holds.
      const project = plan.project ? await readProjectFiles(plan.project, [plan.folder, ...plan.others.map((other) => other.path)]) : undefined
      if (plan.transfer && project) for (const [path, text] of Object.entries(project)) {
        if (this.#scan.holds(Buffer.from(text))) {
          delete project[path]
          left.push({ path: join(plan.project!, path), why: "secret" })
        }
      }
      const home = plan.transfer ? undefined : await this.#options.globalInstructions?.()
      // What the carry would hold, by hash: the same as the one that went ahead stands, with no bundle made again.
      const key = carryKey({ folder, repositories, outside: read, left, history, tree, notes, project, home })
      if (plan.carry && plan.carryKey === key) {
        progress?.done()
      } else {
        const carry = await captureCarry(this.#options.git, { folder, repositories, outside: read, left, ...history && { history }, ...tree && { tree }, ...notes && { notes }, ...project && { project }, ...home && { home } }, scratch)
        if (carry.ref.sha256 !== plan.carry?.ref.sha256) await send(carry.ref, carry.file)
        progress?.done()
        plan.carry = { ref: carry.ref, manifest: carry.carry }
        plan.carryKey = key
      }
      if (left !== stayed) plan.carry.manifest.left = stayed.filter((each) => MoveLeftSchema.safeParse(each).success).slice(0, LEFT_MAX)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  #temporary(plan: Plan) {
    if (!plan.transfer) return
    const root = this.#options.devices?.recordsRoot
    if (!root) throw new Error("The local move store is not open.")
    return temporaryMove(root, plan.move, plan.thread, plan.transfer)
  }

  async #sendRequired(plan: Plan) {
    const local = this.#temporary(plan)
    const when = plan.phase === "preparing" ? "ahead" : "after the release"
    if (!local || !plan.transfer || !plan.to) {
      await finishTransfers(plan, [
        named(`Its worktree couldn't be sent ${when}`, this.#sendCheckout(plan)),
        named(`Its sessions' records couldn't be sent ${when}`, this.#sendRecords(plan)),
      ])
      return
    }
    const scope = plan.transfer
    const check = async () => {
      this.#checkPlace(plan)
      const account = this.#account()
      if (await account.deviceId() !== scope.sender || moveAccount(account) !== scope.account) throw new Error("The sending account changed.")
      for (const { id, generation } of scope.generations) {
        const owner = this.#options.threads()?.execution(id)
        if (!owner || (plan.handoff
          ? owner.state !== "in-transit" || owner.move !== plan.move || owner.generation !== generation + 1
          : owner.state !== "here" || owner.generation !== generation || !sameOwner(owner.owner, scope.source)))
          throw new Error("The Thread's owner changed. Check where it runs before moving again.")
      }
    }
    await check()
    await this.#sendCheckout(plan)
    await this.#sendRecords(plan)
    const destination = await this.#destination(plan)
    const { sendMoveFiles } = await import("../control/index.js")
    const send = () => sendMoveFiles(local.folder, async command => decodeRuntimeValue(await destination.call("mako:move-bytes", [{ move: plan.move, scope: local.link.id, command }])) ?? null, check)
    const result = await send().catch((error: Error) => {
      if (!(error instanceof RuntimeDisconnectedError)) throw error
      // Reopen only the immutable file plan. Verification skips any chunk that landed before the disconnect.
      return send()
    })
    hostLog("moves", "required files reached the device", { ...moveFields(plan, "files", "sent"), bytes: result.bytes, sent: result.sent, reused: result.reused, transferMs: result.ms })
  }

  /** Each Session's records to the cloud Thread, noting what went so the machine can tell it took all of it. */
  async #sendRecords(plan: Plan): Promise<void> {
    // Under a fresh link if the last one's token lapsed on the way: what went stays gone, and the rest follows.
    const destination = await this.#destination(plan)
    const sent = await withFreshLink(() => destination.records(), (link) => this.#options.sendRecords(link, plan.sessions.map((session) => session.path)))
    hostLog("moves", "a move's records were sent", {
      ...moveFields(plan, "records", "sent"), sessions: sent.length, chunks: sent.reduce((count, each) => count + each.chunks, 0),
    })
    for (const session of plan.sessions) {
      const went = sent.find((each) => each.harness === session.harness && each.nativeId === session.nativeId)
      if (plan.transfer && (!went || !Object.keys(went.holdings).length)) throw new Error("A required Session has no confirmed records. Keep the Thread here.")
      if (plan.groupDevice && !went?.holdings) throw new Error("A selected Session has no confirmed records. Check it before moving again.")
      if (went) session.holdings = went.holdings
    }
  }

  #claimRequest(plan: Plan) {
    const handoff = plan.handoff
    if (!handoff) throw new Error("The move has no handoff to claim.")
    return { thread: handoff.thread.id, sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation })), handoff }
  }

  /** What the cloud answered this move before, if it did: a claim this Mac never heard goes on. */
  async #answered(plan: Plan): Promise<MoveAnswer | undefined> {
    return (await this.#destination(plan)).answer()
  }

  /** The cloud's refusal of a move that couldn't arrive, or its claim if that came first; undefined if it can't be told. */
  async #refuse(plan: Plan, reason: string): Promise<MoveAnswer | undefined> {
    try {
      return await (await this.#destination(plan)).refuse(reason)
    } catch (error) {
      if (error instanceof CloudRecoveryError && plan.phase !== "preparing") throw error
      hostWarn("moves", "the destination couldn't be asked to refuse a move", moveFields(plan, "refusal", "unconfirmed"))
      return undefined
    }
  }

  async #confirm(plan: Plan, answer: Extract<MoveAnswer, { kind: "claimed" }>): Promise<void> {
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store closed.")
    const receipt: ClaimReceipt = {
      move: plan.move,
      owner: (await this.#destination(plan)).owner(),
      sessions: answer.sessions.map((session) => ({ id: SessionIdSchema.parse(session.id), generation: session.generation })),
    }
    this.#options.moves.confirm({ operationId: stepOperation(plan.move, "confirm"), receipt, actor: threads.person() })
    this.#options.resumeTree?.(plan.thread)
  }

  #cleanupPending(plan: Plan) {
    // A retry on this device can need the same disk space immediately. Hosted cleanup runs in the background.
    if (plan.transfer) return this.#cleanup(plan)
    void this.#cleanup(plan)
    return undefined
  }

  /** A refusal by move ID is idempotent. A lost reply leaves the obligation on disk for the next host. */
  async #cleanup(plan: Plan): Promise<void> {
    if (this.#cleaning.has(plan.move)) return
    this.#cleaning.add(plan.move)
    try {
      await this.#clearTemporary(plan)
      try {
        const answer = await this.#refuse(plan, plan.reason ?? "It stayed here.")
        if (answer?.kind !== "refused" || answer.move !== plan.move) return
      } catch (error) {
        // A held hosted destination needs no further cleanup. A device still owes its refusal.
        if (plan.transfer || !(error instanceof CloudRecoveryError)) throw error
      }
      delete plan.cleanupPending
      await this.#write(plan)
    } catch {
      hostWarn("moves", "couldn't record a destination's cleanup", moveFields(plan, "cleanup", "failed"))
    } finally {
      this.#cleaning.delete(plan.move)
    }
  }

  /** The Thread stays here: before the release, nothing changed; after a refusal, this Mac takes it back. */
  async #keep(plan: Plan, reason: string, source: "local" | "held" | "refused", tree?: TreeCut["kind"]): Promise<ThreadMoveOutcome> {
    const released = source === "refused"
    if (released) {
      const threads = this.#options.threads()
      if (threads) {
        const refusal: Refusal = { move: plan.move, by: (await this.#destination(plan)).owner(), reason }
        this.#options.moves.reclaim({ operationId: stepOperation(plan.move, "reclaim"), refusal, actor: threads.person() })
        this.#options.resumeTree?.(plan.thread)
      }
    } else {
      const threads = this.#options.threads()
      if (threads?.moveStatus(plan.move)?.phase === "leaving") this.#options.moves.cancel({ operationId: stepOperation(plan.move, "cancel"), move: plan.move, actor: threads.person() })
      if ((source === "local" || plan.transfer) && plan.timings.made !== undefined) plan.cleanupPending = true
    }
    const paused = plan.handingOff?.paused ?? []
    await this.#stayed(plan.move, plan.thread, plan.handingOff, paused, plan.sessions.map((session) => session.conversationId))
    // The waits the hand-over ended go back to armed: nothing else would ever wake the agent that armed them.
    for (const { conversationId } of plan.sessions) this.#options.live.waitsStayed?.(conversationId, plan.began)
    // A continue the cloud refused leaves the Thread here: what it paused as this Mac went off goes on here now.
    if (plan.continued) await this.#goOnHere((turn) => turn.thread === plan.thread)
    plan.phase = "kept-here"
    delete plan.admittingFins
    plan.reason = reason
    await this.#write(plan)
    await this.#cancelUnused(plan)
    if (plan.cleanupPending) await this.#cleanupPending(plan)
    hostLog("moves", "a Thread stayed here", { ...moveFields(plan, "settle", "kept-here"), ...moveTimings(plan), reason: source, released, continued: paused.length })
    this.#options.step(plan.asked, plan.move, { kind: "kept-here", reason, ...paused.length && { continued: true }, ...tree && { tree } })
    return { kind: "kept-here", reason, ...tree && { tree } }
  }

  /**
   * A move that may have paused turns stayed here. A Mac going off parks them, pausing any turn of the Thread still
   * running too, so the Thread reads idle while the Mac is off and Continue in the cloud from another device can take
   * it; they go on here once this Mac hears its account again (`unpark`). Otherwise each goes on here now.
   */
  async #stayed(move: string, thread: string | undefined, handOff: ThreadHandOff | undefined, paused: Paused[], conversations: readonly string[]): Promise<void> {
    if (goesOff(handOff) && thread) {
      for (const conversationId of conversations) {
        const each = await this.#options.live.handOff(conversationId).catch(() => {
          hostWarn("moves", "a turn couldn't be paused as this Mac went off", { correlationId: moveCorrelation(move), stage: "pause", outcome: "failed" })
          return undefined
        })
        if (each && !paused.some((known) => known.requestId === each.requestId)) paused.push({ conversationId, ...each })
      }
      if (!paused.length) return
      const at = Date.now()
      await this.#changeParked((parked) => [...parked.filter((known) => !paused.some((turn) => turn.requestId === known.requestId)), ...paused.map((turn) => ({ move, thread, ...turn, at }))])
        .catch(() => hostWarn("moves", "the turns paused as this Mac went off couldn't be kept; they wait for Continue turn", { correlationId: moveCorrelation(move), stage: "pause", outcome: "failed" }))
      hostLog("moves", "turns paused as this Mac went off wait for it to be back, or for Continue in the cloud", { correlationId: moveCorrelation(move), stage: "pause", outcome: "waiting", turns: paused.length })
      return
    }
    for (const turn of paused) this.#continueHere(move, turn)
  }

  /** A turn a handoff paused goes on here, as Mako's: nothing of it was lost, and nothing waits for the person. */
  #continueHere(move: string, { conversationId, requestId, stopped }: Paused): void {
    try {
      this.#options.live.continueTurn(conversationId, { requestId: namedUuid(`mako move\0${move}\0${requestId}\0continue-here`), reason: "handed-off", continues: requestId, stopped, stayed: true, actor: { kind: "service", name: "handoff" } })
    } catch {
      hostWarn("moves", "a turn the handoff paused couldn't continue here", { correlationId: moveCorrelation(move), stage: "resume", outcome: "failed" })
    }
  }

  /**
   * This Mac heard its account again (`OwnerCheck`): each turn parked as it went off goes on here, if its Thread is
   * still here and not on its way. One the account continued in the cloud meanwhile goes there with the continue this
   * Mac joins (`#sendJoined`).
   */
  async unpark(): Promise<void> {
    const threads = this.#options.threads()
    if (!threads) return
    const here = (thread: string) => {
      const id = ThreadIdSchema.safeParse(thread)
      return id.success && !this.leaving(thread) &&
        threads.threadSessions(id.data).every(({ session }) => (threads.execution(session)?.state ?? "here") === "here" && !this.joining(session) && this.#options.awayHeld?.(session) === undefined)
    }
    await this.#goOnHere((turn) => here(turn.thread))
  }

  /** Each parked turn `taken` names goes on here, as Mako's, and is parked no more. */
  async #goOnHere(taken: (turn: Parked) => boolean): Promise<void> {
    const going: Parked[] = []
    await this.#changeParked((parked) => parked.filter((turn) => {
      if (!taken(turn)) return true
      going.push(turn)
      return false
    }))
    for (const turn of going) this.#continueHere(turn.move, turn)
    if (going.length) hostLog("moves", "turns paused as this Mac went off go on here", { turns: going.length })
  }

  async #parkedTurns(): Promise<Parked[]> {
    const read = ParkedSchema.safeParse(JSON.parse(await readFile(join(this.#options.folder, "parked-turns"), "utf8").catch(() => "null")))
    return read.success ? read.data.turns : []
  }

  /** Changes the parked turns, one change at a time, each written whole: `<moves folder>/parked-turns`. */
  #changeParked(change: (turns: Parked[]) => Parked[]): Promise<void> {
    const write = this.#parking.then(async () => {
      const turns = change(await this.#parkedTurns()).filter((turn) => Date.now() - turn.at < PARKED_KEPT_MS)
      await mkdir(this.#options.folder, { recursive: true })
      await writeFileAtomically(join(this.#options.folder, "parked-turns"), JSON.stringify(ParkedSchema.parse({ version: 1, turns })))
    })
    this.#parking = write.catch(() => undefined)
    return write
  }

  /** Where `plan` goes (`Destination`): its cloud Thread, or another of the account's devices through its host. */
  async #destination(plan: Plan): Promise<Destination> {
    const to = plan.to
    if (plan.groupAccount && plan.groupAccount !== this.#account().accountId?.()) throw new Error("Reconnect the account that started the move.")
    if (!to) {
      const threadId = plan.cloudThread
      return {
        owner: () => ({ kind: "cloud", runtime: cloudRuntimeOf(threadId) }),
        call: (channel, args, options) => this.#options.cloud.callThread(threadId, channel, args, undefined, options),
        sendCheckpoint: async (checkpoint, file, sent) => void await this.#account().sendCheckpoint(threadId, checkpoint, file, sent),
        records: () => this.#account().threadRecords(threadId),
        target: { kind: "thread", threadId },
        handOver: async (request) => (await this.#account().handOverMove(threadId, plan.move, request)).phase,
        answer: (waitMs) => this.#account().moveAnswer(threadId, plan.move, waitMs),
        refuse: (reason) => this.#account().refuseMove(threadId, plan.move, reason),
      }
    }
    const devices = this.#options.devices
    if (!devices) throw new Error("This Mako moves Threads to the cloud, not to another device.")
    const account = this.#account()
    const self = await account.deviceId()
    if (plan.groupAccount && plan.groupAccount !== account.accountId?.()) throw new Error("Reconnect the account that started the move.")
    if (!self) throw new Error(localWords("This Mac isn't signed in to Mako."))
    const local = this.#temporary(plan)
    const sendDeviceCheckpoint = account.sendDeviceCheckpoint?.bind(account)
    const device: MovedDevice = { id: to.device, ...to.name && { name: to.name } }
    const ask = async (channel: string, args: readonly unknown[]) => {
      if (plan.transfer && (self !== plan.transfer.sender || to.device !== plan.transfer.receiver || moveAccount(this.#account()) !== plan.transfer.account))
        throw new Error("Reconnect the account and devices that started this move.")
      return devices.call(device, channel, args)
    }
    return {
      owner: () => {
        if (!to.owner) throw new Error(`${capitalized(whereTo(plan))} hasn't said it's ready for this Thread.`)
        return to.owner
      },
      from: { device: self },
      call: async (channel, args) => encodeRuntimeValue(await ask(channel, args)),
      sendCheckpoint: async (checkpoint, file, sent) => {
        if (local) {
          await local.save(checkpoint.sha256, file)
          sent?.(checkpoint.bytes)
          return
        }
        if (!sendDeviceCheckpoint) throw new Error(localWords("This Mac's account keeps no checkpoints for other devices to read."))
        await sendDeviceCheckpoint(checkpoint, file, sent)
      },
      // This device's own originals, which only it writes and every device of the account reads.
      records: async () => local?.link ?? account.deviceOriginals(self),
      target: { kind: "runtime", runtimeId: `d-${to.device}` },
      handOver: async (request) => DeviceHandOverStateSchema.parse(await ask("mako:move-hand-over", [{ from: self, move: plan.move, request }])).phase,
      answer: async (waitMs) => MoveAnswerSchema.nullable().parse(await ask("mako:move-answer", [{ move: plan.move, ...waitMs !== undefined && { waitMs } }])) ?? undefined,
      refuse: async (reason) => MoveAnswerSchema.parse(await ask("mako:move-refuse", [{ move: plan.move, from: self, reason: reason.slice(0, 2_000), ...plan.handoff && { handoff: plan.handoff } }])),
    }
  }

  #account(): CloudAccount {
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This Mac signed out of Mako Cloud."))
    return account
  }

  async #read(move: MoveId): Promise<Plan> {
    const plan = placedInCloud(PlanSchema.parse(JSON.parse(await readFile(join(this.#options.folder, `${move}.json`), "utf8"))), this.#options.cloudRoot)
    this.#placeSessions(plan)
    return plan
  }

  /** The plan, written whole before the step it says is next: a rename, so a stop leaves the last one or this one. */
  async #write(plan: Plan): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true })
    await writeFileAtomically(join(this.#options.folder, `${plan.move}.json`), JSON.stringify(PlanSchema.parse(plan)))
    if (plan.phase === "claimed" || plan.phase === "kept-here") {
      this.#heldMoves.delete(plan.move)
      if (!plan.cleanupPending) await this.#clearTemporary(plan)
    }
  }

  async #clearTemporary(plan: Plan) {
    if (!plan.transfer || !this.#options.devices?.recordsRoot) return
    await this.#temporary(plan)?.clear().catch(() => hostWarn("moves", "temporary move cleanup failed", moveFields(plan, "cleanup", "failed")))
  }
}
