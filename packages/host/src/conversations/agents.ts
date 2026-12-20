import { ReportActionTargetSchema, ReportDispositionSchema, type ReportAction } from "../contracts/report-actions.js"
import { GlobalInstructionFilesSchema, type GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import { harnessCloudRefusal, cloudUnavailableLine, nearestCloudHarness, runsInCloud, type CloudPlacement } from "../contracts/cloud-placement.js"
import { mapLimit } from "@mako/protocol/map-limit"
import type { ThreadRef } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { SessionSettingsSchema, type SessionModel, type SessionSettings } from "@mako/sessions/settings"
import { writeMessage } from "@mako/sessions/context-wire"
import { findThreadReference, parseThreadToken, referenceItems, threadReferenceId, threadToken } from "@mako/sessions/thread-references"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { baseStanding, branchSince, checkoutSince } from "../base/checkout-since.js"
import { cutAccount } from "./cut-account.js"
import { personWaiting } from "./session-report.js"
import { noteLineMark } from "../base/control-launch.js"
import type { ReminderCadence } from "./control-cadence.js"
import { agentMessageOrder } from "./agent-message-order.js"
import type { AgentToolRole, WaitSubscription } from "../contracts/agent-tools.js"
import type { Waiting } from "../contracts/notifications.js"
import { finMovedText, finResumedText, worktreeRemadeText, worktreeRemadeWords } from "../contracts/resume-account.js"
import type { WorktreeRestored } from "../contracts/thread-worktrees.js"
import { CONTINUED_ON, episodeId, isLimitAsk, limitNoticeLine, limitNoticeWords, movedWords, placeKey, sameReset, stepKey, type AccountContinuation, type FallbackAccount, type FallbackConnection, type FallbackStep, type FinMove, type MovedWords } from "../contracts/fin-fallback.js"
import { errorMessage } from "../base/error-message.js"
import { insideOf, under, within } from "../base/path-style.js"
import { meetings, overlapWhy, touchesRefusal, touchPath, type OverlapMate } from "../contracts/fin-overlap.js"
import { inServiceOrder, NOW_MS, personWroteAt, priorityOf, type PriorityClass } from "../contracts/leases.js"
import { z } from "zod"
import { FinRequirementsSchema, type FinRequirement } from "../contracts/fin-requirements.js"
import { bindGates, evidence, GateSchema, MergeChecks, sameRequirements, type Gate } from "./fin-requirements.js"
import type { MoveTree, TreePlace } from "@mako/protocol/moves"
import { homedir } from "node:os"
import { ACCESS_TIER_NAMES, accessModeId, sessionAccessTier, type AccessTier } from "../contracts/access.js"
import {
  asideWords,
  type AskAside,
  type AsideReason,
  childAccess,
  childEntry,
  sameChildEntry,
  reportAsk,
  reportSubject,
  unwrapReviewed,
  unwrapReviewedNote,
  ruleWords,
  childMode,
  childState,
  childSince,
  decisionOn,
  decisionWords,
  finPullRequests,
  pullKey,
  pullRef,
  idleFor,
  modeWithin,
  waitingStateWords,
  waitingWords,
  WAITING_ON_LIMIT,
  type FinPullRequest,
  type Brief,
  type ChildRole,
  type WaitingOn,
  PlaceSchema,
  ORCHESTRATION_VERSION,
  ReportSchema,
  type AgentsCancelInput,
  type AgentsCancelled,
  type AgentsCapabilities,
  type AgentsNoticed,
  type AgentsNoticeCall,
  type ApexMailAcked,
  type ApexMailCall,
  type AgentsNoticeFrom,
  type AgentsNoticeInput,
  type AgentsPlaced,
  type AgentsPlaceInput,
  PlacedRulesSchema,
  type PlacedRules,
  type ApexCaller,
  type ApexFinRelayed,
  type ApexCloudFinRelayed,
  type Placed,
  type PlaceTarget,
  PlaceTargetSchema,
  reportPhase,
  reportWord,
  reportRoute,
  LEAD_ROLE,
  APEX_WORD,
  SHIVER_WORD,
  STARTED_IT,
  FIN_WORD,
  TREE_BUDGET,
  startRateWords,
  type AgentCaller,
  type AgentRefused,
  type AgentsDiagnostics,
  type AgentsDirected,
  type AgentsDirectInput,
  type AgentsRedirected,
  type AgentsRedirectInput,
  type ApexSentBack,
  type AgentsRespondInput,
  type ChildJournal,
  type ChildStart,
  type FinDeliver,
  type FinDelivery,
  type ChildState,
  type ChildThread,
  type QueueReason,
  FinReroutedSchema,
  type FinRerouted,
  type FinBack,
  type LimitNotice,
  type LimitNoticeChoice,
  type LimitWaitChoice,
  type LimitWaitUntil,
  type LimitPlaces,
  type AccountRoom,
  queuedWords,
  quietProgress,
  awaitedAnew,
  othersOnly,
  type Report,
  type FinDeparture,
  RemoteParentSchema,
  type ThreadParent,
  ThreadParentSchema,
  type TreeBudget,
  turnFailedAt,
  closedFinished,
  edgeStopped,
  FINISHED_CLOSE,
  listedUnderApex,
} from "../contracts/agents.js"
import type { LiveAction } from "../contracts/live-actions.js"
import {
  afterStart,
  APEX_DIGEST_FINS,
  WAIT_LIMIT_MS,
  LIST_ENDED_FOR_MS,
  type AgentOperations,
  type AgentsApexes,
  type AgentsShiver,
  type OtherApex,
  type AgentStrip,
  type ShiverMate,
  type AgentsLinkInput,
  type AgentsLinkResult,
  type AgentsListInput,
  type AgentsListed,
  type AgentsListResult,
  type AgentsStatusInput,
  type AgentsStatusResult,
  type AgentsReadInput,
  type AgentsReadResult,
  type AgentsReportInput,
  type AgentsSettleInput,
  type AgentsSettleResult,
  type AgentsReportResult,
  type AgentsAnswered,
  type AgentsAnswerInput,
  type AgentsAnswerResult,
  type AgentContextInput,
  type AgentMoved,
  type AgentNotMoved,
  type AgentsMoved,
  type AgentsMoveInput,
  type AgentsMoveResult,
  type AgentsThreads,
  type AgentsSendInput,
  type AgentsSendResult,
  type AgentsSent,
  type AgentsStarted,
  type AgentsStartInput,
  type AgentsStartResult,
  type AgentsStopInput,
  type AgentsStopResult,
  type AgentsWaitInput,
  type AgentsWaitResult,
  type StartWaited,
  type ThreadSpend,
  type WaitedReport,
  type FrontDoorChild,
  frontDoorNote,
  LEGACY_SHIVER_SCOPE,
} from "../contracts/agent-tools.js"
import { variablesCause } from "../contracts/ask-causes.js"
import { agentWords, answerText, capitalized, COLLIDE_FILES, collisionLine, mergeDecisionPacket, scopeDriftLine, sharingWords, FOCUS_MS, isBrief, apexAsk, apexNote, briefText, askWords, CHILD_GROUPS, childGroup, childLine, childStateOf, finName, FIN_REPORT_ASK, FIN_STOP_ASK, fromApex, HANDED_OVER_NOTE, membershipLine, openAsk, type OpenAsk, PASSED_ON_NOTE, passedOn, personsApproval, personsOwn, QUIET_MS, quietLine, rollup, stoodFor, YOUR_LEAD, type InstructionEdits } from "../contracts/children.js"
import { KeyedAdmission } from "../base/keyed-admission.js"
import { FinRestarts } from "./fin-restarts.js"
import type { FinAtWork } from "./fin-cost-sampler.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { resetWords, type BillingRoute, type HarnessLimit, type HarnessStanding } from "../contracts/account-usage.js"
import { conversationBuckets, harnessRow, spendByRole, spendOf, statusAnswer, threadSpendOf, type Price, type SpendBucket, type StatusFinFacts, type TreeThreadSpend } from "./agent-status.js"
import { signInPause, signInResuming } from "../contracts/sign-in-hold.js"
import { deviceRoomWhy, FIN_LIMIT, finPolicyNote, placeFull, roleRule, roleRuleLines, type RoleRuleLines, type CloudFinLimits, type DeviceParts, type DeviceRoom, type FinPlaceLimit, FinTuningSourceSchema, finTuningLine, finTuningWords, resolveFinTuning, type FinTuningWords, type FinPolicy, type FinRule, type FinTarget, type FinTuningSource, type RunOut } from "../contracts/fin-tuning.js"
import { cloneableMembers, cloneableRemote, PlaceProjectSchema, unclonableLine, type FolderSource, type PlaceProject } from "../contracts/place-checkout.js"
import { AFTER_LIMIT, ASK_OPTIONS, ChildStateSchema, SET_ASIDE_LIMIT, type FinAsk, type NativeAgent, type SetAsideAsk } from "../contracts/native-agents.js"
import { backgroundWorkText, HELD_WORK_CEILING_MS, pendingWake, providerHolds, staleWork, WAKE_GRACE_MS } from "../contracts/background-work.js"
import type { PendingAsk } from "../contracts/live-questions.js"
import { RESTART_RETIRED_MOVE, type ContextTransfer } from "../contracts/conversation-control.js"
import type { LiveRequest, LiveSnapshot, LiveStartOptions } from "../contracts/live-conversations.js"
import type { LivePermissionResponse, LiveSessionMode, PromptAttachment } from "../contracts/providers-acp.js"
import { isMakoNote, SessionIdSchema, ThreadIdSchema, type Actor, type SessionId, type ThreadId } from "../contracts/thread-identity.js"
import { threadHandle } from "../contracts/thread-handles.js"
import { projectFolder } from "../contracts/worktree-paths.js"
import { answersAnotherThread } from "./thread-replies.js"
import { continuationsSpent, continueTurnPrompt, crashedChildTurn, CUT_BY, RESTART_CHAIN, STRANDED_AFTER_MS, strandedTurn } from "../contracts/turn-continuation.js"
import { uniqueName, type ApexMessage, type KeptAnswer, type KeptMark, type KeptPullWake, type QueuedSpawn, type ThreadCatalog, type ThreadStore } from "../threads/index.js"
import { AgentRuns, lastStep, type ProcessReads, type RunEnd } from "./agent-runs.js"
import { holdOf, keepsLine, nextInLine } from "../contracts/request-hold.js"
import { foldList, foldShiver } from "./agent-list-fold.js"
import { FinChanges, type ChangeFacts } from "./fin-changes.js"
import type { ThreadHistoryTools } from "./thread-history.js"
import { readWithArtifacts, reportedArtifacts } from "./report-artifacts.js"
import { AgentWakes, DIGEST_WAITS, firstParagraph, FROM_AGENTS, fromAgent, type Notice, type ParentReady, type ResultNeed } from "./agent-wakes.js"
import { ThreadViewers } from "./thread-viewers.js"
import { cloudRuntimeOf, namedUuid } from "./cloud-moves.js"
import { carriedDigest } from "../contracts/delivery-retry.js"
import { settledWithin, type ContinueOn, type ThreadTarget } from "./continue-on.js"
import { unsettled } from "./live-transfers.js"
import type { LiveConversations } from "./live-conversations.js"
import { heldReferences, treeEdges } from "./thread-tree.js"
import type { ConversationChildren } from "./live-runtime.js"
import { macLoad, type MacLoad, type MacReading } from "./mac-capacity.js"
import { FinMoves, type FinPlace } from "./fin-moves.js"
import type { TurnReply } from "./live-goals.js"
import { PULL_WATCH_EVERY_MS, PullWatch, type PullWait } from "./pull-watch.js"
import { QuietWatch } from "./fin-quiet.js"
import { UnwaitedWork, type LeftWork } from "./unwaited-work.js"
import { statedWrites } from "@mako/sessions/tool-effects"
import { FinCollisions, type Mate } from "./fin-collisions.js"
import type { ToolEffects } from "@mako/sessions/tool-effects"
import { TurnWaits } from "./turn-waits.js"
import { SHIVER_STEPS_MAX, SHIVER_WAIT, shiverWaitNote, shiverWaitSeconds, turnWaitItemKey, turnWaitItemWords, turnWaitDescription, turnWaitLine, turnWaitMet, turnWaitMovedNote, type ShiverFin, type TurnWait, type TurnWaitItem, type TurnWaitLine } from "../contracts/turn-waits.js"
import { AFTER_WAIT, type TurnWaitInput, type TurnWaitResult } from "../contracts/thread-tools.js"
import { AgentPlaces, placeName, type AwayRefused, type NoticePost, type OutboxNotice, type PlacedAsk, type PlaceLink, type ResolvedPlace, type TreeAccount } from "./agent-places.js"
import { baseBranch, checkedFinSource, type FinSourceStart } from "./fin-source.js"
import { CommittedFinSourceSchema, type CommittedFinSource } from "../contracts/fin-source.js"
import { CloudFinFolderSchema, CloudFinStartSchema, cloudFinInputSha256, cloudFinThread, type CloudFinAnswer, type CloudFinPlace, type CloudFinPlaced, type CloudFinStart } from "@mako/protocol/cloud-fins"
import { ContinueRepositorySchema } from "@mako/protocol/continues"
import { createHash, randomUUID } from "node:crypto"
import { TreeEvidenceAskSchema, sameTreeEdge, noticeIdOf, treeNoticeIdentity, TreeEdgeSchema, TreeNoticeDeliverySchema, treeEdgeRefusalText, type TreeEdgeAsk } from "@mako/protocol/tree-notices"
import { ApexCloudFinCallSchema, ApexFinCallSchema, type ApexFinCall } from "@mako/protocol/apex-cloud"
import { apiRunUnreachable, ApiRunBoundSchema, type ApiRunBound } from "@mako/protocol/device-runs"
import { boundTreeOf, turnKey } from "./api-runs.js"
import { APEX_ASK_BY_MAX_MS, APEX_MAIL_HOPS, ApexMailDeliverySchema, apexMailAddressee, apexMailRefusalText, apexMailChainAfter, apexMailIdOf, type ApexMail, type ApexMailAnswer, type ApexMailChain, type ApexMailKind, type ApexMailRefusal } from "@mako/protocol/apex-mail"
import { agoWords, ApexMailOutbox, fyiLines, heldWords, mailHeader, mailRefusedWords, placeWords, sentBackMail, type AccountApex, type MailAccount } from "./apex-mail.js"
import { mailWords } from "../contracts/apex-mail-words.js"
import { handleCode, threadCode } from "../contracts/thread-handles.js"
import { pullStandingOutcome, pullWakeNote, type PullOutcome, type PullReading, type PullWaitUntil } from "../contracts/pull-waits.js"
import type { PullTarget as ReadTarget } from "../git/index.js"
import { localWords } from "@mako/protocol/computer-words"
import { PollAnswers, turnOf } from "../base/poll-answers.js"
import { AFTER_LIST, AFTER_READ, AFTER_WAIT_TIMEOUT, FINS_WAKE, unchangedNext } from "../contracts/poll-words.js"
import type { Apexes } from "./apexes.js"
import { apexDescription, BETWEEN_APEXES_MS, descriptionParts, type ApexStandingLines, type ApexStart } from "../contracts/apexes.js"

/** The most files kept as one Fin's stated writes for its `outsideTouches` audit, and the most Fins kept. */
const FIN_WRITES_PATHS = 1_024
const FIN_WRITES_KEPT = 256

/** The standing line of the person's rules for where each Fin runs (`finPolicyNote`), among Mako's note's. */
export const FIN_ROUTING_LINE = "fin-routing"
const NO_FIN_ROUTING = "The person has no rules now for where each Fin runs: any you read before no longer apply."

const NONE: readonly NativeAgent[] = []
/** Why a device takes no Fin of an API run's tree when its switch is off, and the one action that changes it. */
const NOT_ACCEPTING_HERE = "this device doesn't accept API runs"
/** Where a start placed here keeps the API run binding it carried until its Fin is launched (`ThreadStore.keepApiRun`). */
const placingKey = (op: string) => `placing:${op}`
const ACCEPT_HINT = " The person turns Accept API runs on for it in Settings › Devices."
/** How long `agents_move` holds its answer for the switch to settle: within the door's window, and a failure later reports. */
const MOVE_WAIT_MS = 20_000
/** The Shiver check-in's wait ID seed (`turn_waits.id`), as stored since before the Shiver was named: kept for its stored IDs. */
const SHIVER_WAIT_KEY = "crew"
/** At most this long `personAsk` answers from its kept walk of a tree, should a change reach it no other way. */
const ASKS_KEPT_MS = 1_000
/** Conversations `agents_list` with `scope: threads` answers with. */
const THREADS_LISTED = 20
/** How long a start waits to read whether a harness's account is at its limit before taking it as having room. */
const LIMIT_READ_MS = 3_000
/** A Fin's own Fins in these states are work it still waits on. */
const WAITED_ON: ReadonlySet<ChildState["kind"]> = new Set(["queued", "starting", "working", "blocked"])
/**
 * A Fin's turn that ended on progress, with nothing it waits on that will wake it, in the words of its report
 * (`Report.unfinished`), which every surface heads "ended without a result": its last words lead, the whole reply follows.
 */
function holding(names: readonly string[]): { holds?: string[] } {
  return names.length ? { holds: [...names] } : {}
}

function unfinishedSummary(words: string): string {
  const last = firstLine(words).slice(0, 240)
  const head = `Nothing it waits on will wake it.${last ? ` Its last words: "${last}"` : ""}`
  return (words.trim() && words.trim() !== last ? `${head}\n\n${words.trim()}` : head).slice(0, 16_000)
}
/** How long a message waits for a Fin's session to finish reopening before it's refused: half a door's wait. */
const SWITCH_WAIT_MS = WAIT_LIMIT_MS / 2
/** Who a pull request's outcome reaches its Fin as: Mako, never the person. */
const PULL_WATCH_ACTOR: Actor = { kind: "service", name: "pull-watch" }
/** Who tells a stacked Fin its base branch moved (`Agents.baseMoved`): Mako, as it tells an Apex of its Shiver, drawn as its line. */
const BASE_WATCH_ACTOR: Actor = { kind: "service", name: "apex" }
/** Whether a message is Mako's note of a pull request's outcome. */
/** What a turn took: the request that began it and those steered into it, unless they were refused. */
function inputsOf(request: string, actions: readonly LiveAction[] | undefined): string[] {
  const steered = (actions ?? []).flatMap(({ input, state }) => {
    if (input.kind === "compact" || input.requestId !== request || state.kind === "failed" || state.kind === "not-accepted") return []
    return [input.kind === "steer-queued" ? input.queuedRequestId : input.id]
  })
  return [request, ...steered]
}

const TURN_WAIT_ACTOR: Actor = { kind: "service", name: "turn-wait" }
/** A pull request's key in PullWatch for a turn wait's item, so its outcome goes to the wait (`pullOutcome`). */
const TURN_WAIT_PULL = "turn-wait:"
/** The client key of the wait Mako arms after a wait on checks fired on a failure mid-run (`armSettles`). */
const SETTLES_KEY = "mako settles"
/** What a wait's note adds when Mako waits on for the rest of the run: GitHub reruns a failed job only once it's over. */
const SETTLES_WORDS = "Mako wakes you again once they finish; a wait of your own replaces that."
/** The longest an item's words are kept (`TurnWaitSchema.met`). */
const MET_WORDS_MAX = 400

/** `text` cut to `max` characters, an ellipsis saying so. */
function clipped(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function firstLine(text: string): string {
  const line = text.trim().split("\n", 1)[0] ?? ""
  return line.length > 300 ? `${line.slice(0, 299)}…` : line
}

/** The ID of Mako's ask to report after the turn `request` began (`askToReport`): one per turn, the same after a restart. */
function reportAskId(request: string): string {
  return namedUuid(`report-ask\n${request}`)
}

function isTurnWaitNote(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service" && request.actor.name === "turn-wait"
}

function isPullNote(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service" && request.actor.name === "pull-watch"
}
/** How often what waits looks again, for a limit the person raised or a Fin that ended unseen. */
const ROOM_EVERY_MS = 10_000
/** How soon an ask of the account's records that wasn't done is made again when its Fin is next heard of (`Agents.recordPlaced`). */
const RECORD_RETRY_MS = 60_000
/** How long a move waits at most for the account's word on the records of Fins its Thread just started (`Agents.treeSettled`). */
const RECORD_SETTLE_MS = 10_000
/**
 * How soon a Fin on record that's heard from its own device again has its record asked for again (`Agents.recordLost`):
 * a day. The account lets a record lapse only once its Apex's device was away for `TREE_EDGE_LEASE_MS` (30 days), so
 * the first day back finds it, and a Fin's device whose every notice comes itself (a build from before the account
 * held them) costs one ask a day.
 */
const RECORD_REASK_MS = 24 * 60 * 60_000
/** The job that looks every `ROOM_EVERY_MS`. */
export const ROOM_WATCH_JOB = "read this device's capacity"
/** How long an ask its Apex may answer waits on the Apex alone before the person is asked too. */
export const APEX_ANSWER_MS = 60_000
/**
 * How long after a Fin reports a decision its Apex may go without hearing it before the person is asked anyway: the
 * stretch Mako lets a working Apex go before it steers in what waits (`FOCUS_MS`), and the minute an Apex has to answer
 * (`APEX_ANSWER_MS`). Three minutes. A decision's minute starts when its Apex hears it (`decisionHeardAt`), and this
 * bounds how long that can take, so none waits behind a turn that runs for an hour.
 */
export const DECISION_HEARD_BY_MS = FOCUS_MS + APEX_ANSWER_MS
/**
 * How long a Fin stays open after it finished with nothing left open, before Mako closes its edge (`closeFinished`).
 * Six hours is the person's decision of 2026-11-17: long enough that an Apex still at the same piece of work finds its
 * Fins where it left them, short enough that a day's finished Fins don't ride every prompt, list and start after it. It
 * is also `HELD_WORK_CEILING_MS`, past which Mako no longer counts on work a harness left running.
 */
export const FINISHED_CLOSE_MS = 6 * 60 * 60_000
/** How often finished Fins are looked at again while one is open (`FINISHED_SWEEP_JOB`): a close may come this late. */
export const FINISHED_SWEEP_MS = 15 * 60_000
/** The job that closes finished Fins once their time has come. */
export const FINISHED_SWEEP_JOB = "close finished Fins"

/**
 * The rows of a harness each exact id can mean: a Fin's reach looks up every row it lists, so a walk of all of them for
 * each would be a walk of their square. An id with no row of its own may be a short one, which only that walk can tell.
 */
function referenceIndex(rows: readonly ThreadRef[]): Map<string, ThreadRef[]> {
  const byId = new Map<string, ThreadRef[]>()
  for (const row of rows)
    for (const id of new Set([row.nativeId, threadReferenceId(row)])) {
      const held = byId.get(id)
      if (held) held.push(row)
      else byId.set(id, [row])
    }
  return byId
}

const ExchangeGroup = z.lazy(() => z.string().uuid())

/** What a message into a Fin's Thread attaches: what `reachOf` passed, or with `passedOn` what the person's own message granted. */
interface Attaching {
  closes?: readonly string[]
  refs?: readonly string[]
  passedOn?: string[]
  notification?: true
  preserveQuestions?: true
  directFrom?: { session: SessionId; generation: number }
  expects?: "answer"
}

/** A steer the harness took, as `inputDelivered` reads it. */
type SteerDelivered = Pick<LiveRequest, "id" | "text" | "actor"> & Partial<Pick<LiveRequest, "digest" | "continues" | "goal" | "preserveQuestions">>

/** What a message into a child's Thread became, and when the child hears it. */
interface Delivered extends Pick<AgentsSent, "continuity"> {
  delivery: FinDelivery
  hears: string
  deduped?: true
}

/** How long a steer waits for its child's turn to start, and then for its harness's answer, before the call answers without it. */
const STEER_WAIT_MS = 3_000
const STEER_ANSWER_MS = 2_000
/**
 * How `agents_send` names another of the person's top-level Threads: an Apex as `apex:<name, handle or Thread ID>`, any
 * other by `thread:<handle>`, which only the person or a message names to an agent. `apex:` takes any top-level Thread
 * too, as transcripts from before Apexes were only the made ones say it.
 */
const APEX_PREFIX = "apex:"
const THREAD_PREFIX = "thread:"
/** Messages one Thread sends another in an hour; past them it's refused, so two can't talk in a loop. */
const APEX_SENDS_PER_HOUR = 3
const HOUR_MS = 3_600_000
/** How long a message to another Apex is owed its reply: past it, a turn that never answered it (its message removed, its Thread gone) is forgotten. */
const APEX_REPLY_KEPT_MS = 7 * 24 * HOUR_MS

/** A top-level Thread of the person's another may message (`topThreads`), with the conversation that speaks for it. */
interface OtherApexRef {
  thread: string
  conversation: string
  title?: string
}

/** A message Mako's exit or a crash paused, which the next host resumes for a Fin: never a Stop's, which waits for a deliberate resume. */
function madePaused(request: LiveRequest): boolean {
  const hold = holdOf(request)
  return hold?.kind === "paused" && hold.by === "mako"
}

function pausedForFin(request: LiveRequest): boolean {
  return madePaused(request) && (request.actor?.kind === "agent" || request.continues?.auto === true || makoSent(request))
}

/**
 * A message Mako itself sent (a service's: a wait that fired, an ask to report, a pull request's outcome, a moved base,
 * a goal's next step), which nobody but Mako would send on. Paused by an exit and left so, it held every message behind
 * it, the person's too, for good: a turn-wait note the host quit while handing over (2026-12-10).
 */
function makoSent(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service"
}

/** Entries `agents_read` shows of a transcript, and the characters it returns at most. */
const READ_ENTRIES = 40
const READ_CHARS = 8_000

/**
 * The brief/digest identity a cut turn still reconciles against its native transcript (`LiveDispatch`). Task briefs
 * remain retained context for a new continuation; digests keep their report payload, since an admitted but unheard
 * notification otherwise has no delivery left. Neither a Stop nor a native receipt is bypassed.
 */
function cutBrief(op: string | undefined, cut: LiveRequest): string | undefined {
  const root = cut.continues?.brief ?? (cut.digest || (op !== undefined && cut.id === namedUuid(`${op}\nbrief`)) ? cut.id : undefined)
  return cut.nativeDelivery?.evidence.kind !== "accepted" ? root : undefined
}

/** A message on its way to a Fin, and whether a Stop came meanwhile; `worktree`, what became of a worktree Mako had retired from under it, for its sender's receipt. */
interface Crossing {
  stopped: boolean
  worktree?: string
}

type Live = Pick<
  LiveConversations,
  "session" | "held" | "nativeIds" | "atWork" | "resumeHeld" | "stopHolds" | "rewriteWaiting" | "rewordWaiting" | "retimeLimitWait" | "adoptPin" | "wakeDue" | "snapshot" | "editQueued" | "switchSettled" | "stopMark" | "pinnedAccount" | "submit" | "act" | "cancel" | "continueTurn" | "leftUnsettled" | "leftSignInHold" | "turnCut" | "strandedRequest" | "waitingOn" | "workOf" | "pendingAsk" | "permission" | "steersAtStep" | "steering" | "interrupt" | "turnReply" | "childrenChanged" | "connectedSession" | "recordDirect" | "recordNote" | "switching" | "readIn" | "listed"
> & Partial<Pick<LiveConversations, "waitChanged" | "expect" | "idleChanged">>

/** What a start placed elsewhere says beside its answer: the harness the cloud took in place of the one it inherited. */
interface StartNote {
  note?: string
}

/** What starting a Fin in the cloud asks of the account and this device (`AgentsDeps.cloudFins`). */
export interface CloudFins {
  /** The harnesses the cloud's machines run, as the cloud says. */
  harnesses(): Promise<readonly string[]>
  /**
   * The Fin's folder as a committed, pushed source (`captureFinSource`), or with `start`, the pushed tip of the
   * workspace branch it's asked to work on, or with none of its base, in each of the folder's repositories; throws,
   * saying why, when it isn't one.
   */
  capture(folder: string, start: FinSourceStart | undefined): Promise<CommittedFinSource>
  reserve(start: CloudFinStart): Promise<CloudFinAnswer>
  start(place: CloudFinPlace): Promise<CloudFinPlaced>
  cancel(start: CloudFinStart): Promise<CloudFinAnswer>
}

/**
 * A cloud start's own record, kept on its row before anything leaves: the start, what its machine clones, its source.
 * `at`: a project folder's, the folder its first repository has here, which its machine clones it at, the others
 * beside it (`CloudFinPlace.folder`); `folder`, where the account said the machine made it.
 */
export type CloudAway = { start: CloudFinStart; repository: { url: string; branch?: string }; source: CommittedFinSource; at?: string; folder?: string }

export interface AgentsDeps {
  /** Which reads of the agents tools repeat the caller's last answer (`PollAnswers`); one of its own when absent. */
  polls?: PollAnswers
  /** `thread_history`'s tools, for `agents_read`'s `search` of one Fin; absent until the host builds them. */
  history?: () => ThreadHistoryTools | undefined
  store(): ThreadStore | undefined
  catalog: Pick<ThreadCatalog, "nativePath" | "ref" | "page" | "activity" | "subscribe" | "announce"> & Partial<Pick<ThreadCatalog, "readRef">>
  jobs: HostJobs
  live: Live
  /** This Thread continues on that harness (`continueOn`): a Fin's move and its relaunch both. */
  continueOn: ContinueOn
  /** Every conversation on this device, as an `@` picker offers them, and each one's transcript: what `context` attaches. */
  references?: Pick<ThreadCatalog, "list" | "transcriptArtifact">
  /** Starts a conversation as `mako:live-start` does: its worktree, its profile and its mode. */
  startLive(harness: string, cwd: string, options: LiveStartOptions): Promise<void>
  /** The harnesses a Fin can run on: those with a live driver here (on a cloud machine, those that run in the cloud). */
  harnesses(): readonly string[]
  /**
   * Whether a cloud machine runs `harness` (`HarnessDefinition.cloud`): the one declaration every cloud placement here
   * reads. A harness without it is never chosen for the cloud; named for it, it's refused with why and the nearest that
   * runs there. Absent (a test's world), nothing is held back.
   */
  cloud?(harness: string): CloudPlacement
  /** Whether `harness` has a CLI a Thread's shell can run, so a Session of it can be one started there. */
  runs(harness: string): boolean
  harnessLabel(harness: string): string
  /** The modes `harness`'s live driver declares, each with its access tier; undefined for one that declares none. */
  modes(harness: string): readonly LiveSessionMode[] | undefined
  /** Whether a conversation's agent asked to move into its worktree and the move hasn't happened yet: it carries on there. */
  movePending?(conversation: string): boolean
  /**
   * Whether a Fin whose turn ends with no report is asked once to make one (`finStop`, `askToReport`): yes unless
   * false, which a test's world sets so a script written for one turn per Fin keeps its subject.
   */
  reportAsks?: boolean
  /** Whether the person archived a conversation's Thread: a Fin's work ends there for good, until they restore it. */
  archived?(conversation: string): boolean
  /** What a Fin of `harness` in `cwd` may run on: the harness's catalog, Mako's pick for it, and the person's own choices there. */
  finChoices?(harness: string, cwd: string): Promise<FinChoices>
  /** `harness`'s catalog as this host last read it, for a Fin's row; undefined before it's read. */
  catalogOf?(harness: string): readonly SessionModel[] | undefined
  /** `harness`'s account in use when it's at its limit (`HarnessAccounts.limited`); undefined while it has room. */
  limited?(harness: string): Promise<HarnessLimit | undefined>
  /**
   * `harness`'s account in use, or `account` (one a conversation is pinned to), as memory holds it (`HarnessAccounts.heldStanding`):
   * how it's billed and its last reading of limits. Never a read of its usage; `agents_status` says it has none without it.
   */
  standing?(harness: string, account?: string): Promise<HarnessStanding>
  /** What tokens of `model` cost at API prices where the harness said no cost (`priceEstimate`); undefined for a model with no price. */
  price?: Price
  /** The harnesses in the person's order (Settings › Models), most preferred first: where a Fin goes when its Apex's harness is at its limit. */
  harnessOrder?(): Promise<readonly string[]>
  /** The person's rules for which work goes to which harness and model (Settings › Models). */
  finPolicy?(): FinPolicy | undefined
  /**
   * A harness's accounts in the person's order as a Fin's fallback order reads them (`HarnessAccounts.standing`):
   * with it, a Fin whose account runs out starts on, or goes on at, the next step of its order (`FinMoves`).
   */
  accounts?(harness: string, on?: string, all?: boolean): Promise<readonly FallbackAccount[]>
  /** The limit `account` is out on, as every line names it ("5-hour limit", `HarnessAccounts.limitWindow`). */
  limitWindow?(harness: string, account: string, model?: string, until?: number): Promise<string | undefined>
  /** The person's model connections as `harness`'s declared routes take them. */
  connections?(harness: string): Promise<readonly FallbackConnection[]>
  /** Whether `harness`'s session goes on under another account (`ProviderLiveDriver.accountContinuation`). */
  accountContinuation?(harness: string): AccountContinuation | undefined
  /** When a plan runs out mid-work (`RunOut`, Settings › Models); absent, ask. */
  runOut?(): RunOut
  budget?: Partial<TreeBudget>
  /** How many of the person's Fins run at once on this device, every tree's: its capacity or their own number (`FinCapacity`); `FIN_LIMIT` without it. */
  finLimit?(): number
  /** While `finLimit` is below what this device's hardware gives, that number and why (`FinCapacity.lowered`), for a refused start's words. */
  finLowered?(): { normal: number; why: string } | undefined
  /** Operations this device runs for another place's Threads under borrowing's leases: each takes a Fin's place here. */
  lent?(): number
  /** Reads the machine for its capacity, with the Fins at work here and their harnesses, as what waits is looked at. */
  observeCapacity?(working: number, mix: Readonly<Record<string, number>>, fins?: readonly { conversation: string; harness: string }[]): Promise<void>
  /** The person's Fins at once across every place (Settings › Models): a safety net over the places' own. */
  finCeiling?(): number
  /** The places a start may name (`here`, `device:<name>`, `cloud`); only `here` until placement lands. */
  places?(): readonly string[]
  /** How this host reaches the person's other devices (`PlaceLink`); without it a Fin starts here only. */
  away?: PlaceLink
  /**
   * On a device: its own record in the account, read fresh, as a place an API run's tree may reach (`apiRunUnreachable`):
   * a Fin of such a tree is placed or moved here only if its key names this device and it accepts API runs. Undefined
   * where the record can't be read. A cloud machine has none: the cloud is a place a key names.
   */
  apiRunHere?(): Promise<{ id: string; name: string; apiRuns?: boolean } | undefined>
  /**
   * On a cloud machine: where the notices of a Fin here go, the account, in place of its Apex's device's runtime
   * (`NoticePost`). A device gives none, and sends each to that runtime itself.
   */
  post?: NoticePost
  /**
   * On a device: the account, for its trees (`TreeAccount`). With it this device keeps a record there of each Fin it
   * places elsewhere, and posts there the notices of a Fin here whose Apex's device does the same, so a Fin's report
   * reaches its Apex with the two devices never on at once. Without it every notice goes from device to device.
   */
  tree?: TreeAccount
  /**
   * Mail to the person's Apexes on other hosts, through the account (`MailAccount`): with it, `agents_send` reaches an
   * Apex on another device or in the cloud, and this host answers what they send its Apexes. Without it, `apex:`
   * reaches this host's Threads alone.
   */
  mail?: MailAccount
  /** The person's Apexes the account lists on other devices and in the cloud (`AccountApex`); none without it. */
  accountApexes?(): readonly AccountApex[]
  /**
   * The grant this device gave a cloud Apex for a relayed call on its Fin here (`DeviceTrustHost.check`), under the
   * person's protection mode; written down in Settings › Devices either way. Absent, nothing is checked.
   */
  relayedTrust?(call: ApexFinCall, label: string): Promise<{ run: true } | { run: false; refusal: string; why: string }>
  /** That list read again where it's read over the network (a cloud machine's), before a send or a list needs it. */
  readAccountApexes?(): Promise<void>
  /** The Git remote `cwd`'s repository is a checkout of (its `origin`), which a Fin placed elsewhere works in a checkout of; undefined for a folder with none. */
  remoteOf?(cwd: string): Promise<string | undefined>
  /** A checkout of `remote` on this device for a Fin placed here: one it has, or a clone it makes; refused with why. */
  checkoutOf?(remote: string): Promise<{ folder: string } | { refused: string }>
  /**
   * What another device clones for `cwd` (`FolderSource`): with no origin there, a project folder's members, so a Fin
   * placed elsewhere from a project folder works in that device's folder of the same project, as a new Thread's start does.
   */
  folderSource?(cwd: string): Promise<FolderSource>
  /** The project identity the account knows `cwd` by, sent with its members so the device finds its own folder of it. */
  projectIdentity?(cwd: string): Promise<string | undefined>
  /** This device's folder of a project folder for a Fin placed here (`PlacedCheckouts.findSameProject`): its own, or its repositories cloned. */
  projectCheckoutOf?(project: PlaceProject): Promise<{ folder: string } | { refused: string }>
  /** Verify an already prepared private checkout and return the source's confined cwd before its brief is started. */
  verifySource?(folder: string, source: CommittedFinSource): Promise<string>
  /** The version of moves between devices this host takes (`AgentsCapabilities.moves`); absent on a cloud machine. */
  deviceMoves?: number
  /** The instruction files `folder` has changed and not committed, which a Fin's worktree made from it lacks (`instructionEdits`). */
  instructionEdits?(folder: string): Promise<InstructionEdits | undefined>
  /**
   * The most access a Fin started here from another device may have: without it, `PLACED_CEILING` on a device, and its
   * lead's on a cloud machine, which the account made for that Fin alone.
   */
  placedCeiling?(): AccessTier
  /**
   * On a device: what the account's runs say binds the tree of a placed Fin's lead, by where the lead runs and its
   * Thread there (`@mako/protocol/device-runs`'s `ApiRunBoundAsk`); null where no run has it; undefined from a gateway
   * that can't say (the start's own binding then holds, at this device's ceiling). Throws where the account can't be
   * read. A start that brings an API run's binding is held to this answer, never to the binding it brought.
   */
  apiRunBound?(lead: { device: string; thread: string; handed?: { key: string; mail: string } }): Promise<{ bound: ApiRunBound; access: AccessTier } | null | undefined>
  /**
   * Tells the account that `sender`, of an API run's tree, sent `apex` work on this device in the message `mail`
   * (`API_RUN_HANDED_PATH`), so a Fin that message's answering turn places on another device is held to the run's key.
   * Its words where the account wouldn't take it; throws where it can't be reached.
   */
  apiRunHanded?(handed: { sender: string; apex: string; mail: string; key: string; via?: string }): Promise<string | undefined>
  /** What bounds the cloud's Fins (the person's plan and spend ceiling), once Fins start there; nothing without it. */
  cloudLimits?(): CloudFinLimits
  /**
   * Starting Fins in the cloud, once that's open: no shipping wiring gives it yet, so `place: cloud` is refused as it
   * always was. With it, a start is reserved by the account, made into its cloud Thread on a machine of its own, and
   * placed there with its committed source, all under its one op (`CloudFins`).
   */
  cloudFins?: CloudFins
  /** The person's own instruction files, once they said they go to cloud machines: a cloud Fin's start carries them. */
  globalInstructions?(): Promise<readonly GlobalInstructionFile[] | undefined>
  /** A cloud machine writes the instruction files a Fin's start carried under its home (`placeGlobalInstructions`); absent elsewhere. */
  carryHome?(files: readonly GlobalInstructionFile[]): Promise<void>
  /** This Mac's cores, memory and load (`MacCapacity`): a start's answer says when it's busy, and it starts anyway. */
  capacity?: { read(): Promise<MacReading> }
  processes?: ProcessReads
  /** `APEX_ANSWER_MS`, shorter in tests. */
  apexAnswerMs?: number
  /** `WAKE_GRACE_MS`: how long a Fin's ended held work has to start its harness's turn before nothing woke it; shorter in tests. */
  wakeGraceMs?: number
  /** `FOCUS_MS`: how long a working Apex's turn runs before what waits for its end is steered in once; shorter in tests. */
  focusMs?: number
  /** `HOLD_RESULTS_MS`: how long results that ask nothing wait for the Fins still at work; shorter in tests. */
  holdMs?: number
  /** How long a working Fin may show no activity before its Apex hears it (`QuietWatch`); `QUIET_MS` without it. */
  quietMs?: number
  /** How long a collision's notice waits for the rest of its burst (`FinCollisions`); `COLLIDE_BURST_MS` without it. */
  collideMs?: number
  /**
   * The pull requests whose head is `branch` in `repoRoot`, as this host last read them (the worktree summaries'),
   * without asking GitHub; none before any were read.
   */
  heldPulls?(repoRoot: string, branch: string): readonly { number: number; url: string; state: "open" | "draft" | "merged" | "closed" }[]
  /**
   * Makes again the worktree Mako retired from under a finished Fin, before a message reaches its conversation
   * (`ThreadWorktreeService.restoreRetired`), and says how it went; undefined when it had none retired.
   */
  restoreWorktree?(conversation: string): Promise<WorktreeRestored | undefined> | undefined
  /** Runs `run` once after `ms` on an unreferenced timer, and returns what cancels it: a test's fake clock instead. */
  later?(ms: number, run: () => void): () => void
  /** One pull request a Fin waits on, as GitHub says it stands now (`readPull`); without it nothing is watched. */
  readPull?(target: ReadTarget): Promise<PullReading | null>
  /** A conversation's app check under way, heard as it ends (`EnvironmentTools.watchCheck`); false when none is. */
  watchCheck?(conversation: string, tier: "quick" | "full", onEnd: (words: string) => void): Promise<boolean>
  /** Reads the person's answer to a call of the conversation's on a device until it comes (`RemoteControl.watchAsk`); false when no such ask waits. */
  watchDeviceAsk?(conversation: string, device: string, ask: string, onEnd: (words: string) => void): Promise<boolean>
  /** The conversation's app checks running or waiting for a build slot now, each with when it began (`EnvironmentTools.checksUnderWay`). */
  checksUnderWay?(conversation: string): Promise<readonly { tier: "quick" | "full"; since: number }[]>
  /** What the conversation's Thread left running on other devices: commands and transfers (`RemoteControl.left`). */
  deviceWork?(conversation: string): readonly LeftWork[]
  /**
   * Repo-relative files a Fin modified in its own worktree (e.g. `git status --porcelain`), catching shell writes
   * alongside `statedWrites` for the soft `outsideTouches` report audit.
   */
  changedFiles?(child: string, cwd: string): Promise<readonly string[] | undefined>
  now?(): number
}

/** What a Fin of one harness may run on (`AgentsDeps.finChoices`). */
export interface FinChoices {
  /** Its catalog; empty while it hasn't been read. */
  models: readonly SessionModel[]
  /** Mako's pick for the harness (`HarnessDefaults.work`). */
  recommended?: SessionSettings
  /** The person's Settings › Models choice for it. */
  chosen?: SessionSettings
  /** The model the person last started or sent with on it. */
  used?: SessionSettings
}

/** A spawn's model, decided as it's admitted: what it starts with, where that came from, and any choice passed over. */
interface Tuned {
  settings?: SessionSettings
  /** Its model in words, from the catalog of the folder it was decided in, which may list models no other folder does. */
  words?: FinTuningWords
  source: FinTuningSource
  note?: string
  rerouted?: FinRerouted
  rule?: { n?: number; when: string }
}

/** The person's rule a spawn follows, or their choice for work no rule fits: where it sends the Fin, and its words. */
interface Ruled {
  target: FinTarget
  who: string
  rule: { n?: number; when: string }
}

/** Whether a harness took a request: `prepared` and `uncertain` say it may not have, and a refusal that it didn't. */
function handedOver(request: LiveRequest): boolean {
  const evidence = request.nativeDelivery?.evidence.kind
  return request.status === "completed" || evidence === "submitted" || evidence === "accepted"
}

/** A request waiting out a limit, which a move can take over: a Stop's latch leaves it where it is. */
type RosterLimitNotice = NonNullable<NativeAgent["child"]>["limitNotice"]
function sameLimitNotice(left: RosterLimitNotice, right: RosterLimitNotice): boolean {
  return left?.id === right?.id && left?.waiting?.version === right?.waiting?.version && left?.waiting?.count === right?.waiting?.count && left?.waiting?.at === right?.waiting?.at && left?.waiting?.resets === right?.waiting?.resets
}

function waitsOnLimit(request: LiveRequest): boolean {
  return request.status === "held" && request.retry?.cause === "rate-limited" && request.pause !== "stop"
}

/** A notice gathers what one limit does across its tree for this long, so it says it all at once. */
const NOTICE_GATHER_MS = 3_000

/** A notice gathering what a limit does to its tree: kept in the store, this is only its time to go. */
interface LimitEpisode {
  id: string
  timer: NodeJS.Timeout
}

/** The longest a timer holds: a limit's reset can be further off. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/**
 * What an Apex changed itself counts against a Fin's `touches` from the earliest start of its Fins at work, or this
 * long before the start, whichever is earlier: older changes are its own base, most likely committed.
 */
const OWN_CHANGES_MS = 30 * 60_000
/** How long a start refused for overlap may come again under its key without asking the person again (`startRetries`). */
const OVERLAP_RETRY_MS = 15 * 60_000
/** Keys held for that per conversation: past it the oldest goes. */
const OVERLAP_RETRIES_KEPT = 32

/** An Apex resolved in the store: its Session, its Thread, and its conversation here. */
interface Apex {
  session: string
  thread: string
  conversation?: string
  source?: CommittedFinSource
  sourceRoot?: string
  /**
   * It runs on another device and calls for the Fins it placed here (`ApexCaller`): its device, its conversation there,
   * its access as this device bounds it, and the person's message its turn answers.
   */
  away?: { device: string; conversation?: string; access: AccessTier; forwards?: string; epoch?: number; records?: true; relayed?: true; rules?: PlacedRules; lead?: LeadTuning }
}

/**
 * The most access a Fin started from another device runs at on a device: the person's decision of 2026-11-06 (B2, "Auto
 * edits, Full by choice"). Full by choice comes with the per-device ceiling's Settings, a later slice, which replaces
 * this constant; until then no placed Fin of the person's own Threads runs on full on a device, so an Apex on another
 * device never grants a Fin's approvals there: the person does, in the Fin's own Thread. Two Fins are not held to it
 * (decided 2026-12-08): one on a cloud machine the account made for it alone, which nothing else of the person's shares,
 * runs at its lead's access; and an API run's, on a device that accepts API runs, at the run's own access as the
 * account says it (`AgentsDeps.apiRunBound`), at most its lead's.
 */
export const PLACED_CEILING: AccessTier = "auto"

/** What a Fin's or its Apex's reading says of the limit it hit, for its tree's notice (`noteLimit`). */
interface NotedLimit {
  harness: string
  /** The account at its limit, as the person reads it. */
  account?: string
  until?: number
  /** The limit it hit ("5-hour limit"), where a reading or cooldown names it (`FinMoves.window`). */
  window?: string
}

/** What a limit moves on: a Fin, by its edge, or the Apex at the top of a tree, which has none. */
interface Mover {
  thread: string
  edge?: ThreadParent
  /** Whose rules its target's model is chosen under. */
  apex: Apex
  tier: AccessTier
}

/** What a move goes on: the harness's own word for the limit, if it gave one, and where the turn has been. */
interface Spent {
  limit: TurnReply["limit"]
  /** Where this logical turn ran already (`FinTurn`): a move never goes back there. */
  visited: readonly string[]
}

/** An Apex's harness and model where it runs, as its placed start says them (`AgentsPlaceInput.lead`). */
type LeadTuning = NonNullable<AgentsPlaceInput["lead"]>

/** What a spawn the running budget holds keeps, so the host that drains it starts what was asked. */
interface QueuedStart {
  /** Its Apex, under the key queued spawns were stored with. */
  lead: Apex
  input: AgentsStartInput
  tier: AccessTier
  harness: string
  /** Absent from a build before models were decided at admission: decided at its start. */
  tuned?: Tuned
  /** What held it: the tree's running budget, or the person's limit of Fins at once (`place-full`). Absent: only `after`, or a record from before. */
  why?: Extract<QueueReason, "tree-running" | "place-full">
  /** The Apex's Fins it starts after, each once it has finished: a Fin by its Thread, or a spawn queued too by its op. */
  after?: AfterRef[]
  /** Why it couldn't start once released: it stays, saying so, until its Apex has heard (`tellHeld`). */
  refused?: string
  /** The request named to tell its Apex why it can't start, kept here since a notice has no report row (`heldIn`). */
  wake?: string
  /**
   * It starts in another place: where its start is sent, and the Git remote its checkout there is of. `sent` once its
   * start left for that place, written before the call: from then, whether a Fin runs there is that place's to say.
   * `stop` once its Apex stopped it with that unsaid, kept until that place answers (`cancelAway`).
   */
  away?: { target: PlaceTarget; remote?: string; project?: PlaceProject; sent?: number; stop?: { at: number; why: string }; cloud?: CloudAway }
}

interface AfterRef {
  /** A gate has no plain child or op. Older hosts treat it as unavailable, never as ordinary after. */
  gate?: Gate
  name: string
  child?: string
  op?: string
}

/** How a spawn's `after` stands: the names still to finish, and the first that won't, which holds it. */
interface AfterStand {
  evidence?: string
  refused?: string
  pending: string[]
  held?: { name: string; outcome: "failed" | "stopped"; reason?: string; session?: string }
}

const CarriedQuestionsSchema = z.lazy(() => z.object({ questions: z.array(ReportSchema) }))

/** Whose a queued start is: the Apex that asked, by Session, Thread and conversation. */
const QueuedByApexSchema = z.lazy(() => z.object({
  session: z.string(),
  thread: z.string(),
  conversation: z.string().optional(),
  source: CommittedFinSourceSchema.optional(),
  sourceRoot: z.string().optional(),
  away: z.object({ device: z.string(), conversation: z.string().optional(), access: z.enum(ACCESS_TIER_NAMES), forwards: z.string().optional(), records: z.literal(true).optional(), rules: PlacedRulesSchema.optional() }).optional(),
}))
const QueuedStartSchema = z.object({
  lead: QueuedByApexSchema,
  input: hostCallSchema("mako:agents-start").def.items[1],
  tier: z.enum(ACCESS_TIER_NAMES),
  harness: z.string(),
  tuned: z.object({
    settings: SessionSettingsSchema.optional(),
    source: FinTuningSourceSchema,
    note: z.string().optional(),
    rerouted: FinReroutedSchema.optional(),
    rule: z.object({ n: z.number().optional(), when: z.string() }).optional(),
  }).optional(),
  why: z.enum(["tree-running", "place-full"]).optional(),
  after: z.array(z.object({ name: z.string(), gate: GateSchema.optional(), child: z.string().optional(), op: z.string().optional() })).optional(),
  refused: z.string().optional(),
  wake: z.string().optional(),
  away: z.object({ target: PlaceTargetSchema, remote: z.string().optional(), project: PlaceProjectSchema.optional(), sent: z.number().optional(), stop: z.object({ at: z.number(), why: z.string() }).optional(), cloud: z.object({ start: CloudFinStartSchema, repository: ContinueRepositorySchema, source: CommittedFinSourceSchema, at: z.string().optional(), folder: z.string().optional() }).optional() }).optional(),
}) satisfies z.ZodType<QueuedStart>
/** A placement's rules as they arrived from another device: kept only when they read as `PlacedRules` and say something. */
function placedRules(input: AgentsPlaceInput["rules"]): PlacedRules | undefined {
  const rules = PlacedRulesSchema.safeParse(input).data
  return rules?.forFins?.trim() || rules?.apexFins?.trim() || rules?.roleRules?.length ? rules : undefined
}

/** How the account's refusal of a cloud start reads to its Apex: full for now, not open to it, or not this start. */
/** What lets a Fin from a project folder start in the cloud anyway: its cwd naming one of the folder's repositories. */
function oneRepository(source: CommittedFinSource): string {
  const paths = source.project ? [source.project.path, ...source.project.others.map((other) => other.path)] : []
  return `Pass cwd naming one of its repositories (${paths.join(", ")}) to start it in that one alone.`
}

function cloudRefusal(reason: string): AgentRefused["refused"] {
  return reason === "slots" || reason === "spend" ? "budget" : reason === "conflict" || reason === "cancelled" || reason === "missing" || reason === "generation" || reason === "thread" ? "conflict" : "place-unavailable"
}

function cloudWords(reason: string): string {
  const words = {
    slots: "The person's plan runs as many cloud machines at once as it allows; one frees when a cloud Fin ends.",
    spend: "Today's cloud spend and reservations reached the person's ceiling.",
    policy: "The account has no cloud plan this start can run under.",
    usage: "The account's cloud usage couldn't be confirmed, so nothing is started on it.",
    price: "The cloud's price couldn't be confirmed, so nothing is started on it.",
    unresolved: "The account has a cloud start it couldn't settle yet, so nothing more is started on it.",
    "no-cloud": "The person's plan doesn't include the cloud.",
    conflict: "The account holds this start's key for other work: start it again under another clientKey.",
    cancelled: "This start was cancelled.",
  }
  // SAFETY: `reason in words` was just checked, so it names one of the table's keys.
  return reason in words ? words[reason as keyof typeof words] : `The account refused the cloud start (${reason}).`
}

/** What a queued start's record still says when it no longer parses whole (an older Mako's): whose it is, and its name. */
const QueuedLeadSchema = z.lazy(() => z.object({
  lead: QueuedByApexSchema,
  input: z.object({ name: z.string().optional(), title: z.string().optional() }).optional().catch(undefined),
  harness: z.string().optional().catch(undefined),
  wake: z.string().optional().catch(undefined),
}))

/** Where a Fin runs, as its limit counts it: `here` (this device), `device:<name>` or `cloud`. */
const HERE = "here"
const placeOf = (place: string | undefined) => place ?? HERE
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A device lists its Fins together. Each cloud Thread has a separate owner, even under the same parent. */
function placedTargets(edges: readonly ThreadParent[]): ThreadParent[] {
  const targets = new Map<string, ThreadParent>()
  for (const edge of edges) {
    if (!edge.placed) continue
    const { target, moving } = edge.placed
    if ((moving || target.kind === "cloud") && edge.closedAt !== undefined) continue
    const key = moving?.thread ?? (target.kind === "device" ? target.device : target.thread)
    targets.set(`${edge.parentSession}\n${key}`, edge)
  }
  return [...targets.values()]
}

/** The starts queued for a place's room ahead of a refused one, as its words say them. */
const waitingAhead = (waiting: number) => (waiting ? ` ${waiting} queued ${waiting === 1 ? "start waits" : "starts wait"} for room ahead of it.` : "")


/**
 * A start under way (`Agents.starts`): one per Apex and client key, from its call's first step until it settles.
 * `name` is reserved once it launches, `launching` holds its place and its tree's, and `cancelled` is its stop.
 */
interface StartRecord {
  op: string
  thread: string
  /** The name it was asked for, which a stop by name finds it by before it has one of its own. */
  asked?: string
  name?: string
  /** What it said it would edit, and the branch it asked for: another start's overlap reads them before its edge is written. */
  touches?: readonly string[]
  branch?: string
  launching?: { where: string; tree: string }
  requires?: FinRequirement[]
  /** Where else it could have gone, as the facts read when no place was named and here had none (`placeByFacts`). */
  facts?: string
  cancelled: boolean
  answer: Promise<AgentsStartResult>
}

/** A device's word on a Fin's standing, as every device orders them: the host that said it, by its generation, and its count of sayings (`Placed.said`). */
type SaidMark = NonNullable<Placed["said"]>

/** Whether `next` is a newer word of a Fin's device than `said`, the mark kept on the edge: by the host's generation, then its count. */
function newerSaid(said: SaidMark | undefined, next: SaidMark): boolean {
  return !said || next.owner > said.owner || (next.owner === said.owner && next.seq > said.seq)
}

/** How a kept stop of a start or a Fin on another device went: stopped, as that device said, or why it still waits for it. */
type StopOutcome = { stopped: true } | { pending: string }

/** A queued start for another device found that device full as it started there, or got no answer from it: it stays queued (`drain`). */
const FILLED = "\0filled"

/** A queued spawn's notice that a Fin it was to start after didn't finish: `after:<op>`; once its Apex heard it, it's dropped. */
const HELD_PREFIX = "after:"
/** A quiet Fin's notice (`QuietWatch`): no report row holds it, and it goes once heard. */
const QUIET_PREFIX = "quiet:"
/** Another Thread's reply to a message (`apexReplied`): `reply:<conversation>:<request>`; once its sender heard it, its message is settled. */
const REPLY_PREFIX = "reply:"
/** A collision's notice (`FinCollisions`): `collide:<thread>:<thread>`, one a pair, which no report row holds. */
const COLLIDE_PREFIX = "collide:"
const stored = (id: string) => !id.startsWith(HELD_PREFIX) && !id.startsWith(QUIET_PREFIX) && !id.startsWith(REPLY_PREFIX) && !id.startsWith(COLLIDE_PREFIX)

/** How many of a tree's Threads work now and how many it started, as its budget counts them. */
/**
 * What the tree runs now, and what it started within its short window and within the hour: each `frees` is when enough
 * of those leave their window for one more start.
 */
type TreeCounts = { running: number; started: number; frees?: number; startedHour: number; freesHour?: number }

/** A `wait` start holding for its Fin: the Apex's conversation whose turn made the call, and how it hears the Fin move. */
interface Hold {
  child: string
  apex?: string
  check(): void
  end(): void
}

/** What answers whether a report settles a question its Apex asked (`answeredBy`): all of a report that asks. */
type ReportMark = Pick<Report, "at" | "status" | "handoff" | "awaits" | "answers">

/**
 * What the engine keeps of one Fin's reports, so nothing reads them again while none is new: the pull requests their
 * artifacts name, oldest report first, and each report's mark. `last` is the newest report it was read up to.
 */
interface ReportsHeld {
  last: string | undefined
  pulls: Pick<Report, "artifacts">[]
  marks: ReportMark[]
  /** Its open pull requests as last worked out, for the pull requests its branches held then (`held`, as one string). */
  open?: { held: string; found: FinPullRequest[] }
}

/** What a pass of `closeFinished` reads once: the store, its moment, and the Threads something is pending for. */
interface FinishedFacts {
  store: ThreadStore
  now: number
  /** Threads a pending follow-up action names, as its Fin or its owner. */
  actions: ReadonlySet<string>
  /** Fins with a report, an answer or a pull request's outcome kept and not delivered. */
  pending: ReadonlySet<string>
  /** Fins, and starts by their op, that a queued start or an armed wait names; an Apex with a start queued. */
  awaited: ReadonlySet<string>
  /** Trees with a queued start this build can't read. */
  unread: ReadonlySet<string>
}

/**
 * The one engine every Fin goes through (`contracts/agents.ts`): a Thread
 * another Thread's agent started (`agents_start`), or a harness CLI run its
 * shell started (`discovered`) or it named (`agents_link`). It starts a
 * Fin through `mako:live-start`, so a Fin is a conversation like any
 * other with its edge written with its Session (`LiveStartOptions.parent`);
 * follows it through its live conversation, or through `AgentRuns` while a
 * process Mako didn't start runs it; writes each end once, with at most one
 * implicit report; and tells the parent through `AgentWakes`. A tree's
 * budgets are held here, by the top Apex's host. Nothing here is saved twice:
 * the edge and the reports are the store's, the state is computed.
 */
export class Agents implements AgentOperations, ConversationChildren {
  readonly runs: AgentRuns
  readonly wakes: AgentWakes
  /** Who watches which Thread now, on any client (`threadWatched`): an Apex watched hears its Fins' results at once. */
  private readonly viewers: ThreadViewers
  private readonly deps: AgentsDeps
  private readonly budget: TreeBudget
  /** This host's generation as a writer of reports: a report from an older owner is refused (`keepReport`). */
  private readonly generation: number
  private readonly entries = new Map<string, NativeAgent>()
  /**
   * Each Fin's entry as its Apex's conversations last heard it (`childMoved`). Apart from `entries`, which whoever
   * reads a roster fills again: a report's notice wakes an idle Apex at once, that turn's start reads the roster, and
   * the entry held was then already the new one when `childMoved` compared it, so nothing had moved and nobody was
   * told. An Apex's snapshot kept its Fin idle, or at work, long after it had ended.
   */
  private readonly told = new Map<string, NativeAgent>()
  /**
   * Each Thread's roster as last built, with the entries that wear a limit's notice (`noticed`): those alone can go
   * stale with no commit (the notice's reset passes, a wait behind it moves), so a held roster is checked by them
   * and not by every entry it has.
   */
  private readonly rosters = new Map<string, { agents: readonly NativeAgent[]; noticed: readonly NativeAgent[] }>()
  /**
   * `personAsk`'s walk of a Thread's tree, kept while what it read stands: the edges, the reports and answers kept
   * (`ThreadStore.asksStamp`), and what each Fin beneath it asks, whose change drops the walks above that Fin alone
   * (`asksMoved`). `ASKS_KEPT_MS` bounds what none of those says (a Thread archived, an ask passed on by a timer).
   */
  private readonly asksKept = new Map<string, { edges: ReturnType<ThreadStore["edges"]>; reports: string; at: number; found: ReturnType<Agents["personAsk"]> }>()
  /** What each Fin asked when it last moved (`askKey`): a move that asks the same drops no walk. */
  private readonly askKeys = new Map<string, string>()
  private readonly conversations = new Map<string, string>()
  private readonly childOf = new Map<string, string>()
  private readonly starting = new Set<string>()
  /** When each Fin last changed for its Apex (`FinChanges`): `agents_list`'s marks and the front door's read it. */
  private readonly changes = new FinChanges()
  /** Which reads repeat what the caller already read, unchanged (`PollAnswers`). */
  private readonly polls: PollAnswers
  /** When each Apex conversation's front door last listed its Fins: one unchanged since is counted, not described again. */
  private readonly doorSaid = new Map<string, number>()
  private readonly waiters = new Set<() => void>()
  /** `wait` starts holding now: while one holds a Fin, its reports answer the start rather than wake its Apex. */
  private readonly holds = new Set<Hold>()
  /** Apexes whose turns a followed process ran, while their held reports start their next turn (`release`). */
  private readonly releasing = new Set<string>()
  /**
   * Fins whose turn ended while their own work went on, with that turn: its reply is their report once nothing is left.
   * `work` names what their harness held then (`pendingWake`), so a process that ends with it still pending is said;
   * `woke`, that its harness started a turn of its own since, on that work; `quiet`, when that work was first seen
   * ended with no such turn yet (`WAKE_GRACE_MS`).
   */
  private readonly awaiting = new Map<string, { conversation: string; request: string; work?: string; woke?: true; quiet?: number }>()
  /** By Fin, what cancels the timer that looks again once its held work's end has had `WAKE_GRACE_MS` to wake it. */
  private readonly graces = new Map<string, () => void>()
  /** The turns whose harness asked its Fin to report before they ended (`finStop`): their end is the report, never asked again. */
  private readonly stopAsked = new Set<string>()
  /** By Fin, what cancels the timer that looks at its held work's end again past `HELD_WORK_CEILING_MS`: one at a time. */
  private readonly ceilings = new Map<string, () => void>()
  /**
   * Fins' conversations whose cut turn is looked at once Mako's own continuation would have been scheduled (`watchCut`),
   * and whether that continuation was still on its way (being verified, or queued for its next try) when the look was set.
   */
  private readonly cutChecks = new Map<string, { timer: NodeJS.Timeout; continuing: boolean }>()
  /** Messages on their way to each Fin (`deliver`), which a Stop marks: one may open a session before it has a queue to wait in. */
  private readonly crossings = new Map<string, Set<Crossing>>()
  /** Followed runs' cut turns an answer is continuing now (`answerCut`). */
  private readonly cutsAnswering = new Set<string>()
  /** The decision a blocked Fin's Apex was told of, by Fin: told once per question. */
  private readonly asked = new Map<string, string>()
  /** By Fin, the ask its Apex didn't answer in time, now the person's too, and why in the person's words. */
  private readonly escalated = new Map<string, { line: string; why: string }>()
  /** By Fin, what cancels the timer that asks the person once its Apex has left its ask unanswered for `APEX_ANSWER_MS`. */
  private readonly unanswered = new Map<string, () => void>()
  /**
   * By Fin, the done report whose decision its Apex has `APEX_ANSWER_MS` to make once it has heard it, whether it has
   * (`heard`), and what cancels its timer.
   */
  private readonly undecided = new Map<string, { report: string; heard: boolean; cancel: () => void }>()
  /** By operation, an answer to a report's question on its way to its Fin: a repeat of it waits for it, and gets its result. */
  private readonly inflight = new Map<string, Promise<AgentsAnswered | AgentRefused>>()
  /** By Fin, the newest answer to a question in its report, as the store keeps it (`ChildJournal.answered`). */
  private answersHeld = new Map<string, KeptAnswer>()
  /** What each `agents_send` key delivered, so a retry answers the same. */
  private readonly sent = new Map<string, AgentsSent>()
  /**
   * The callers of the calls the account relayed for an Apex in the cloud (`relayed`), made here, never read from a
   * call: only these resolve their Fins by their Apex's Thread and Session alone, whatever device the Fin's edge names.
   */
  private readonly relayedCallers = new WeakSet<ApexCaller>()
  /**
   * A placed start's lead of an API run's tree, at the run's own access as the account says it (`checkedBound`): it
   * places its Fin at that access, in place of this device's ceiling for the person's own leads.
   */
  private readonly boundCallers = new WeakMap<ApexCaller, AccessTier>()
  /** A placed start's lead's harness and model where it runs (`AgentsPlaceInput.lead`), for its Fin's model here. */
  private readonly leadTunings = new WeakMap<ApexCaller, LeadTuning>()
  /** By child: records of a moved Apex's Fins that came with it, waiting for its Thread to be in this store (`adoptTree`). */
  private readonly treeArriving = new Map<string, { edge: ThreadParent; questions: Report[] }>()
  /** Mail this host's Apexes send other hosts' Apexes, kept until the account answers each (`ApexMailOutbox`). */
  private readonly mailbox: ApexMailOutbox | undefined
  /** The digests being steered into a running turn, by the steer's ID: Mako's own input, known by where it came from, never its words. */
  private readonly digestSteers = new Set<string>()
  /** Each move by its op: a repeat joins it, or answers what it became. */
  private readonly moveOps = new Map<string, Promise<AgentsMoveResult>>()
  /** What joined a running turn as a step, by its id: no request holds it for `redirect` to find. */
  private readonly steered = new Map<string, Pick<LiveRequest, "text" | "attachments">>()
  /** The person's direct messages by their request, delivering or delivered, so a repeat answers the first. */
  private readonly directed = new Map<string, Promise<AgentsDirected | AgentRefused>>()
  private readonly routes = { forwarded: 0, sent: 0, redirected: 0, direct: 0 }
  /** The questions each `agents_send` said it closes, by its request, until the Fin takes it (`asideByMessage`). */
  private readonly closesSent = new Map<string, readonly string[]>()
  /** What each `agents_answer` key did, so a retry answers the same. */
  private readonly answers = new Map<string, AgentsAnswered>()
  /** Mid-flight cross-Fin `touches` drift warnings already sent once (`fin:other`). */
  private readonly scopeDrifted = new Set<string>()
  /** The files each Fin that named its touches stated it wrote (`wrote`), whatever its folder: its `outsideTouches` audit. */
  private readonly finWrites = new Map<string, Set<string>>()
  private readonly answerCounts = { apex: 0, passed: 0, refused: 0, person: 0 }
  private latest = new Map<string, Report>()
  /**
   * By Fin, what its reports say that a row is built from (`ReportsHeld`): read once, added to as each report is kept
   * (`reportKept`), and read again only when its newest isn't the store's (`reportsOf`). Each prompt and each list read
   * every report of every Fin again: 11 MB parsed a call for an Apex whose Fins held 6,520.
   */
  private readonly reportsHeld = new Map<string, ReportsHeld>()
  /** Reports this host kept and took in as it did (`keepReport`), until `sync` reads them back from the store: each is taken in once. */
  private readonly keptHere = new Set<string>()
  private seen: unknown
  /** The store's `moved` when `sync` last took it in, and where its reports and answers were read to. */
  private syncedAt: number | undefined
  private keptMark: KeptMark = { reports: 0, answers: 0, titles: 0, journals: 0 }
  private draining = false
  private drainAgain = false
  /**
   * Every start under way, one record per Apex and client key from the call's first synchronous step until it
   * settles: a call with the same key joins it. The record alone holds its name, its place while it launches and its
   * stop, and only its own settle gives them back (`StartRecord`).
   */
  private readonly starts = new KeyedAdmission<StartRecord>((record) => record.op)
  /** What each Apex's conversations last heard of its waiting Fins (`queueRefresh`), by its Thread. */
  private readonly queueHeard = new Map<string, string>()
  /** Fins' conversations whose cut turn's time came with no room (`mayWake`). */
  private readonly wakingForRoom = new Set<string>()
  private readonly restarts = new FinRestarts()
  /** Fins holding a place now (`occupies`): one that lets go frees it for what waits, at once. */
  private readonly occupying = new Set<string>()
  private stopped = false
  /** The pass that closes finished Fins while it runs: one at a time, since it reads journals in between its looks. */
  private closing: Promise<string[]> | undefined
  /**
   * Finished Fins whose own conversation kept them open (`conversationHolds`), by when: not read in again for it until
   * that conversation is written (`moved`) or `FINISHED_CLOSE_MS` passed, or each pass would read the same journals.
   */
  private readonly finishedHeld = new Map<string, number>()
  /** On while an open Fin's last report says it finished: only then is there anything for the sweep to come back for. */
  private readonly finishedDemand: JobDemand
  private readonly stopFinishedSweep: () => void
  private readonly stopRoomWatch: () => void
  /** On while the room watch has something to read the room for (`roomNeeded`). */
  private readonly roomDemand: JobDemand
  /** The pull requests Fins' latest reports say they wait on, read until each outcome wakes its Fin. */
  private readonly merges = new MergeChecks()
  readonly pulls: PullWatch
  private readonly stopPullWatch: () => void
  /** Fins that read as working and do nothing, each tree on one deadline (`QuietWatch`). */
  readonly quiet: QuietWatch
  /** Fins the person said to do first (`first`), by Thread, or by queued start's op: Now until their work ends. */
  private readonly firsts = new Set<string>()
  /** What each conversation's last turn left running with no wait, said once at its next turn's start. */
  private readonly unwaited = new UnwaitedWork()
  /** What each quiet Fin's notice read of it: its last step then, and whether that ran. */
  private readonly quietSteps = new Map<string, { since: number; step?: string; running?: true }>()
  /** Threads of one Shiver that changed the same file in one folder, from the writes their calls state (`FinCollisions`). */
  readonly collisions: FinCollisions
  /** Per conversation, the keys of its starts refused for overlap, and when: a retry under one asks nobody (`startRetries`). */
  private readonly overlapRetries = new Map<string, Map<string, number>>()
  /** Conversations that aren't a Fin's, so activity in them costs a set lookup: emptied when the edges change. */
  private readonly notFins = new Set<string>()
  /** Turns' waits (`wait`): armed in the store, met by Fins' results and ends and pull requests' outcomes, fired once. */
  readonly turnWaits: TurnWaits
  /** This Mac's load as a start last read it, which every answer carries while it's busy. */
  private mac: MacLoad | undefined
  /** Where a Fin goes when its harness's account runs out; absent without the host's accounts. */
  private readonly moves: FinMoves | undefined
  /** By Apex, the moves of its Fins its next digest says, once. */
  private readonly movedNotes = new Map<string, string[]>()
  /** By root Thread, the limit its tree hit in the last moments, gathered into its one notice (`noteLimit`). */
  private readonly limits = new Map<string, LimitEpisode>()
  private readonly noticeEnds = new Map<string, NodeJS.Timeout>()
  /** Threads a limit moved, by Thread: the timer to their plan's reset, or "due" once it passed while a turn ran. */
  /** Each stacked Fin's base tip it was last told of (`baseMoved`): told once a tip. */
  private readonly baseTold = new Map<string, string>()
  /** Fins held for their reset this episode (`holdLimit`): on its notice once, however often their snapshot moves. */
  private readonly limitAsked = new Set<string>()
  /** The waits for a limit a move of this host is taking now (`limitMove`). */
  private readonly moving = new Set<string>()
  /** The person's Wait-menu presses this host answered, by id, with what each did (`waitUntil`): a repeat answers the same. */
  private readonly waitChoices = new Map<string, boolean>()
  /** The person's other places, as far as the wire goes; absent on a host that reaches none (`AgentsDeps.away`). */
  private readonly places: AgentPlaces | undefined
  /** Starts for another device whose call got no answer, so their record stays for the next ask (`launchAway`). */
  private readonly lostPlacings = new Set<string>()
  /** A failed check qualifies the cached reading until that Fin speaks again or a new turn supersedes it. */
  private readonly unconfirmedCloud = new Map<string, { epoch: number; why: string }>()
  /** Fins placed elsewhere with a message, an answer or a stop of their Apex's on its way to them: what their device says meanwhile may be from before it (`placedStands`). */
  private readonly placedSending = new Map<string, number>()
  /** Those whose device said how they stand while one was on its way: asked again once it has settled (`touchPlaced`). */
  private readonly placedMissed = new Set<string>()
  /** Asks of the account's records under way, by the Fin's start: one at a time each (`recordPlaced`). */
  private readonly recording = new Map<string, Promise<void>>()
  /** By start: when the account was last asked for a record it hasn't answered as done. */
  private readonly recordAsked = new Map<string, number>()
  /** By a Fin's start: when its record was last asked again for its notice coming from its device (`recordLost`). */
  private readonly recordReasked = new Map<string, number>()
  /** How each Fin here whose Apex is elsewhere stood when its device last said so, and this host's count of sayings (`standingOf`). */
  private readonly standingSaid = new Map<string, boolean>()
  private standingSeq = 0
  /** Stops being sent to other places now, by the start's op: one at a time each (`cancelAway`, `retryStops`). */
  private readonly stopping = new Map<string, Promise<StopOutcome>>()

  constructor(deps: AgentsDeps) {
    this.deps = deps
    this.mailbox = deps.mail && new ApexMailOutbox({
      store: () => this.store(),
      account: () => this.deps.mail,
      now: () => this.now(),
      later: (ms, run) => this.later(ms, run),
      settled: (mail, answer, request) => this.mailSettled(mail, answer, request),
    })
    this.polls = deps.polls ?? new PollAnswers()
    this.budget = { ...TREE_BUDGET, ...deps.budget }
    this.generation = Math.max(1, Math.floor(this.now()))
    const accounts = deps.accounts
    this.moves = accounts && new FinMoves({
      runOut: () => deps.runOut?.() ?? "ask",
      accounts,
      ...(deps.limitWindow && { window: deps.limitWindow }),
      ...(deps.connections && { connections: deps.connections }),
      continuation: (harness) => deps.accountContinuation?.(harness),
      harnessOrder: async () => (await deps.harnessOrder?.()) ?? deps.harnesses(),
      harnesses: () => deps.harnesses(),
      fits: (harness, tier) => childMode(deps.modes(harness), tier) !== undefined,
      signedIn: async (harness, cwd) => !cwd || ((await deps.finChoices?.(harness, cwd))?.models.length ?? 0) > 0,
      spent: async (harness) => (await this.limitOf(harness)) !== undefined,
    })
    this.runs = new AgentRuns({
      store: deps.store,
      catalog: deps.catalog,
      jobs: deps.jobs,
      runs: deps.runs,
      conversationOwns: (ref, marker) => this.conversationOwns(ref, marker),
      changed: (edge, progressOnly) => this.childMoved(edge, progressOnly),
      ended: (edge, ended) => this.runEnded(edge, ended),
      stuck: (edge) => this.runStuck(edge),
      ...(deps.processes && { processes: deps.processes }),
      now: deps.now,
    })
    this.viewers = new ThreadViewers((conversation) => {
      this.wakes.watched(conversation)
      // While someone watches it, an Apex hears its Fins' results at once: one asleep (its Fins don't hold its provider)
      // wakes now, so the next result, or the person's own message, finds it up.
      if (this.finsAtWork(conversation)) deps.live.expect?.(conversation)
    }, deps.now)
    this.wakes = new AgentWakes({
      ready: (conversation) => this.ready(conversation),
      moving: (conversation) => [...this.moving].some((key) => key.startsWith(`${conversation}:`)),
      awaited: (notice) => [...this.holds].some((hold) => notice.id === `notice:${hold.child}:${notice.report.id}`),
      working: (conversation, but) => this.finsAtWork(conversation, but),
      onNews: (conversation) => Boolean(deps.live.held(conversation)?.requests.find((request) => request.status === "dispatching")?.digest),
      needs: (conversation, notice) => this.resultNeed(conversation, notice),
      lastSent: (conversation) => ((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests ?? []).reduce<number | undefined>((last, request) =>
        request.digest?.sentAt !== undefined && (last === undefined || request.digest.sentAt > last) ? request.digest.sentAt : last, undefined),
      // Read in when it isn't loaded: after a restart the Apex's queue is the receipt a notice is checked against. A digest
      // sent again says what the one it repeats said, so later news goes on its own.
      // Memory first: a notice for an Apex in memory reads nothing in, and one that isn't is read in before (`noticeOf`).
      unsent: (conversation) => ((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests ?? []).flatMap((request) =>
        request.digest && !request.continues?.brief && (request.status === "queued" || request.status === "held")
          ? [{ id: request.id, ...carriedDigest(request.digest), ...(request.status === "held" && request.wake?.after === DIGEST_WAITS && request.wake.since !== undefined && { held: request.wake.since }) }] : []),
      // A digest folded into another turn (`joinedInto`) carries its notices there.
      carried: (conversation, notice) => Boolean((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests.some((request) =>
        (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((carried) => carried.id === notice))),
      admit: (conversation, request, text, notices, actor, hold, lines) => {
        // The conversation took this request already: a host that died before marking its reports heard sent it.
        if (deps.live.snapshot(conversation)?.requests.some((asked) => asked.id === request)) return
        deps.live.submit(conversation, request, text, [], undefined, undefined, undefined, actor, {
          digest: { notices: [...notices], ...(lines?.length && { lines: [...lines] }) },
          ...hold === "paused" ? { pause: "stop" as const } : hold && { wake: { at: hold.at, after: DIGEST_WAITS, ...(hold.since !== undefined && { since: hold.since }) } },
        })
        // An idle Apex's digest goes when its burst's window ends: a provider that sleeps wakes through the window, not
        // after it. One paused for a stopped Fin wakes nothing, and the conversation says no to what it wouldn't send.
        // Nor does one held for the Fins still at work, minutes from going.
        if (hold && hold !== "paused" && hold.since === undefined) deps.live.expect?.(conversation, request)
      },
      rewrite: (conversation, request, text, notices, lines, free) => deps.live.rewriteWaiting(conversation, request, text, { notices: [...notices], ...(lines?.length && { lines: [...lines] }) }, free),
      steer: (conversation, id, text) => this.steer(conversation, id, text),
      steerQueued: (conversation, id, request, text) => this.steerQueuedDigest(conversation, id, request, text),
      ...(deps.focusMs !== undefined && { focusMs: deps.focusMs }),
      ...(deps.holdMs !== undefined && { holdMs: deps.holdMs }),
      assign: (reports, request) => {
        this.store()?.assignWake(reports.filter(stored), request)
        for (const id of reports) if (id.startsWith(HELD_PREFIX)) this.heldIn(id.slice(HELD_PREFIX.length), request)
      },
      delivered: (reports, at) => {
        this.store()?.markReportsDelivered(reports.filter(stored), at)
        for (const id of reports) if (id.startsWith(HELD_PREFIX)) this.dropHeld(id.slice(HELD_PREFIX.length))
        for (const id of reports) if (id.startsWith(REPLY_PREFIX)) this.apexHeard(id.slice(id.lastIndexOf(":") + 1))
        // A steer its Apex's harness took carried one of them: that decision is heard, and its minute starts.
        this.decisionsHeard([...this.undecided].flatMap(([child, held]) => (reports.includes(held.report) ? [child] : [])))
      },
      counts: (conversation) => this.counts(conversation),
      takeLines: (conversation) => this.takeMoved(conversation),
      giveLines: (conversation, lines) => this.giveMoved(conversation, lines),
      current: (notice) => this.current(notice),
      now: deps.now,
    })
    // Reads the machine for its capacity; a place that gains room says so (`capacityChanged`), and what waits goes then.
    this.quiet = new QuietWatch({
      now: () => this.now(),
      // Its own timer, not `later`: those are the engine's waits on answers, which tests count and step through.
      later: (ms, run) => {
        const timer = setTimeout(run, ms)
        timer.unref()
        return () => clearTimeout(timer)
      },
      working: (child) => this.quietWorking(child),
      tree: (child) => this.rootOf(child),
      quiet: (child, since) => this.tellQuiet(child, since),
      heard: (child) => this.quietChanged(child),
      ...(deps.quietMs !== undefined && { quietMs: deps.quietMs }),
    })
    this.collisions = new FinCollisions({
      now: () => this.now(),
      // Its own timer, as the quiet watch's: a burst's window is no wait on an answer.
      later: (ms, run) => {
        const timer = setTimeout(run, ms)
        timer.unref()
        return () => clearTimeout(timer)
      },
      mates: (thread) => this.mates(thread),
      collided: (a, b, files, first) => this.tellCollision(a, b, files, first),
      ...(deps.collideMs !== undefined && { burstMs: deps.collideMs }),
    })
    // Only while there's something to read the room for: a Fin here holding a place, or a start waiting for one
    // (`roomNeeded`). With neither, the job holds no timer, and an idle host reads no load and no process table.
    this.roomDemand = deps.jobs.demand("Fins at work or starts waiting here")
    this.stopRoomWatch = deps.jobs.every(ROOM_WATCH_JOB, ROOM_EVERY_MS, () => this.observe(true), { needs: [this.roomDemand] })
    // Only while an open Fin has finished: with none, the job holds no timer (`closeFinished` turns it off again).
    this.finishedDemand = deps.jobs.demand("open Fins that finished")
    this.stopFinishedSweep = deps.jobs.every(FINISHED_SWEEP_JOB, FINISHED_SWEEP_MS, async () => { await this.closeFinished() }, { needs: [this.finishedDemand] })
    const read = deps.readPull
    const watching = deps.jobs.demand("pull requests Fins wait on")
    this.pulls = new PullWatch({
      waits: () => (read ? this.pullWaits() : []),
      read: (target) => read!(target),
      fire: (wait, outcome, note, head) => this.pullOutcome(wait, outcome, note, head),
      watching: (on) => watching.set(on),
      now: () => this.now(),
    })
    this.stopPullWatch = deps.jobs.every("read the pull requests Fins wait on", PULL_WATCH_EVERY_MS, () => this.pulls.tick(), { needs: [watching] })
    this.turnWaits = new TurnWaits({
      store: () => this.store(),
      now: () => this.now(),
      deliver: (wait) => this.deliverWait(wait),
      timer: (at, fire) => {
        const timer = setTimeout(fire, Math.max(0, at - this.now()))
        timer.unref()
        return () => clearTimeout(timer)
      },
      changed: (conversation) => {
        this.pulls.refresh()
        this.deps.live.waitChanged?.(conversation)
      },
    })
    this.places = deps.away && new AgentPlaces({
      link: deps.away,
      jobs: deps.jobs,
      waiting: () => this.outbox(),
      taken: (report, at) => this.store()?.markReportsDelivered([report.id], at),
      ...(deps.post && { post: deps.post }),
      ...(deps.tree && { account: deps.tree }),
      refused: (report, reason, at) => this.store()?.refuseNotice(report.id, reason, at),
      standing: (edge, report) => this.standingOf(edge, report),
      ...(deps.now && { now: deps.now }),
    })
  }

  /** A digest never says a Fin ended, or was cut short, while its Session shows it at work: the end the host inferred for its run is past. */
  private current(notice: Pick<Notice, "report" | "quiet" | "collision">): boolean {
    const { report } = notice
    // A quiet Fin that did something since, or stopped working, isn't quiet: its notice leaves any digest still unsent.
    if (notice.quiet) return this.quiet.stillQuiet(report.child, notice.quiet.since)
    // Nor do two collide once either was stopped or closed: there's nothing left to keep apart.
    if (notice.collision) return this.sharedApex(report.child, notice.collision.mate) !== undefined
    if (this.store()?.edges().internalRuns.some((edge) => edge.child === report.child)) return false
    if (report.retainsQuestion && !this.store()?.openReportAsks(report.child).some((open) => open.id === report.id)) return false
    // Nor a question a message answered before this digest went.
    if (this.answersHeld.get(report.child)?.ask === reportAsk(report).id) return false
    // What a Fin placed elsewhere reported is its device's word: nothing here reads its conversation to say otherwise.
    if (this.store()?.edges().of(report.child)?.placed) return true
    // Nor that a turn was cut that something picked up since, or a run its session shows at work again.
    const cut = cutOf(report.child, report.id)
    if (cut) {
      const edge = this.store()?.edges().of(report.child)
      if (!edge || edge.closedAt !== undefined) return false
      if (cut.startsWith("run:")) {
        const reading = this.childReading(edge)
        return !(reading.source === "followed" && reading.working)
      }
      const conversation = this.conversationOf(report.child)
      return conversation !== undefined && this.deps.live.strandedRequest(conversation) === cut
    }
    // Nor that it waits on an ask it no longer does: answered by the person, say, while its Apex's turn ran on.
    if (report.implicit && report.status === "blocked") {
      const conversation = this.conversationOf(report.child)
      const waiting = conversation ? this.deps.live.waitingOn(conversation) : undefined
      return waiting !== undefined && report.id.endsWith(namedUuid(waiting.line))
    }
    // Nor that its held work ended without waking it, once the work did wake it after all (a notification later than the
    // driver's grace): it's at work on it, or said where it stands since. Its Apex hears one outcome, not two.
    if (report.implicit && report.id.endsWith(":work-ended") && report.unfinished) {
      const conversation = this.conversationOf(report.child)
      if (conversation && this.deps.live.atWork(conversation)) return false
      return this.store()?.reportsOf(report.child).at(-1)?.id === report.id
    }
    if (!report.implicit || (report.status !== "done" && report.status !== "failed")) return true
    const edge = this.store()?.edges().of(report.child)
    if (!edge?.run || edge.closedAt !== undefined) return true
    const reading = this.childReading(edge)
    return !(reading.source === "followed" && reading.working)
  }

  /** A Fin no longer waits on what its turn ended on: its entry goes, and the timer that would look at it again. */
  private stopAwaiting(child: string): void {
    this.awaiting.delete(child)
    this.ceilings.get(child)?.()
    this.ceilings.delete(child)
    this.graces.get(child)?.()
    this.graces.delete(child)
  }

  /** `resume`, every conversation it reads read in first a slice at a time (`LiveConversations.readIn`): what a host starting calls. */
  async resumeInSlices(): Promise<void> {
    const store = this.store()
    if (!store) return
    await this.runs.reconciled()
    if (this.stopped) return
    // A host that stops meanwhile resumes nothing: the next one takes up what this one would have.
    if (!(await this.deps.live.readIn(this.resumeReads(store), "read in Fins to resume")) || this.stopped) return
    await this.observe()
    if (!this.stopped) this.resume()
  }

  /**
   * Every conversation `resume` may read, taken from what it goes through:
   * each open delegation (never one closed, stopped or finished, which resume
   * passes over) and each placed on another account, the report, the
   * answer and the pull request's outcome the last host left undelivered, a
   * limit's notice, a queued start, and the Apexes it left a message of
   * unsettled. Each names Threads, and every conversation of each goes, with
   * its Apex's and its tree's root's: whatever `resume` reads on the way (a
   * digest's receipt in the Apex's queue, say) is of a Thread it already
   * counts in. `test:resume-holds` fails on one it reads whole.
   */
  private resumeReads(store: ThreadStore): string[] {
    const edges = store.edges()
    const threads = new Set<string>()
    const reads = new Set<string>()
    const tree = (thread: string) => {
      threads.add(thread)
      const parent = edges.of(thread)?.parent
      if (parent) threads.add(parent)
      threads.add(this.rootOf(thread))
    }
    for (const edge of edges.all) if (edge.closedAt === undefined || edge.tuned?.rerouted) tree(edge.child)
    for (const { report } of store.undeliveredReports()) tree(report.child)
    for (const kept of store.undeliveredAnswers()) tree(kept.child)
    for (const kept of store.undeliveredPullWakes()) tree(kept.child)
    // A message to another Apex still owed its reply: the sender's queue takes a kept one, and the other's says whether its turn ended.
    for (const ask of store.owedApexMessages()) {
      if (ask.reply) tree(ask.sender.thread)
      else reads.add(ask.conversation)
    }
    for (const { root } of store.limitNotices()) tree(root)
    for (const spawn of store.queuedSpawns()) {
      tree(spawn.tree)
      const lead = parseQueued(spawn)?.lead
      if (lead) tree(lead.thread)
    }
    for (const thread of threads) for (const conversation of this.conversationsOfThread(thread)) reads.add(conversation)
    // An Apex is read for its own sake only when the last host left its queue unsettled: its Fins all closed, or the
    // harness's own reviewer runs it once held (`internalRuns`), are no reason to read it.
    for (const apex of new Set([...edges.all, ...edges.internalRuns].map((edge) => edge.parent)))
      for (const conversation of this.conversationsOfThread(apex)) if (this.deps.live.leftUnsettled(conversation)) reads.add(conversation)
    return [...reads]
  }

  /** What the last host left: reports no Apex heard, sent again under their ids, Fins' messages its exit paused, and spawns the budget held. */
  resume(): void {
    const store = this.store()
    if (!store) return
    this.sync()
    const edges = store.edges()
    // The room watch's demand starts off: a host that comes back to Fins at work, or to starts queued for a full place
    // (here or away), reads the room again from now, as the last host did.
    this.roomDemand.set(this.roomNeeded(edges.all.some((edge) => this.occupies(edge))))
    // A crash can leave a reclassified review's old notice in its Apex's queue. Narrow that digest before it resumes;
    // genuine sibling reports stay in it. Already handed-over input cannot be recalled.
    // Only a queue the last host left unsettled can hold one, and those were read in (`resumeReads`): an Apex with
    // nothing waiting isn't read for the runs it once held.
    for (const parent of new Set(edges.internalRuns.map((edge) => edge.parent)))
      for (const conversation of this.conversationsOfThread(parent))
        if (this.deps.live.held(conversation) || this.deps.live.leftUnsettled(conversation)) this.wakes.refresh(conversation)
    // Before anything launches: the account a Fin was placed on before its binding kept it.
    for (const edge of edges.all) {
      const to = edge.tuned?.rerouted?.to
      const conversation = to?.why === "account" ? this.conversationOf(edge.child) : undefined
      if (to?.why === "account" && conversation) this.deps.live.adoptPin(conversation, to.harness, to.account)
    }
    // Questions a Fin went past under a build that kept them open settle before anything reads what's asked.
    this.repairAsides()
    const unheard = store.undeliveredReports()
    this.wakes.leftOver(unheard.map(({ report }) => `notice:${report.child}:${report.id}`))
    for (const { report, wake } of unheard) {
      const edge = edges.of(report.child)
      if (edge && report.status !== "progress") this.noticeOf(edge, report, wake)
    }
    for (const edge of edges.all) {
      if (edge.closedAt !== undefined || (edge.run && !edge.run.ended)) continue
      // When its Apex heard a decision is in the Apex's own queue: read as resume reads any conversation it acts on.
      const asks = this.latest.get(edge.child)
      const apex = this.pendingReports(edge).length || (asks?.status === "done" && asks.question?.trim()) ? this.frontOf(edge.parent, edge.parentSession) : undefined
      if (apex && !this.deps.live.held(apex)) this.deps.live.snapshot(apex)
      this.watchDecision(edge)
      const last = store.reportsOf(edge.child, 0).at(-1)
      const conversation = this.conversationOf(edge.child)
      // A Fin that finished is read in only when the last host left a message of it waiting, paused or running.
      // So is one holding work for a sign-in: its row reads it from its conversation, as waiting for an execution place.
      if ((last?.status !== "done" && last?.status !== "failed") || (conversation && (this.deps.live.leftUnsettled(conversation) || this.deps.live.leftSignInHold(conversation)))) this.resumePaused(edge)
      // Whatever the last host left of it, a cut turn nothing picks up reaches its Apex.
      if (conversation && !this.restarts.has(conversation)) this.watchCut(conversation)
      // One at work as this host starts is watched from the last activity its journal kept: a turn hung across a
      // restart is named as one hung before it would be (`QuietWatch`).
      if (conversation && !edge.placed && this.deps.live.atWork(conversation))
        this.quiet.activity(edge.child, this.deps.live.snapshot(conversation)?.activityAt ?? this.now())
    }
    // A notice the last host was gathering goes on and is said, and one standing still ends at its reset.
    for (const { root, notice } of store.limitNotices()) {
      if (notice.gathering) this.gatherNotice(root, notice.id)
      else this.endNotice(root)
    }
    // An answer kept and not delivered when the last host stopped goes once, under the request it was kept with.
    for (const kept of store.undeliveredAnswers()) {
      const edge = edges.of(kept.child)
      // Kept for a stopped Fin, it waits for its resume; one closed as finished takes it, and opens again.
      if (!edge || edgeStopped(edge) || this.inflight.has(kept.op)) continue
      const settled = this.sendAnswer(edge, kept, false)
      this.inflight.set(kept.op, settled)
      this.untilSettled(kept.op, settled)
    }
    // So is a pull request's outcome, claimed once, under the request it was kept with, if its wait still holds.
    for (const kept of store.undeliveredPullWakes()) {
      const edge = edges.of(kept.child)
      if (edge) void this.sendPullWake(edge, kept)
    }
    // So is another Apex's reply to a message, kept and not yet in its sender's queue.
    this.resumeApexMessages(store)
    // A turn's wait the last host fired and didn't deliver goes once; one met or due while it was down fires now.
    this.turnWaits.start()
    // A check-in whose Shiver finished while no host ran has nothing left to check on (`checkInsPast`).
    for (const thread of new Set(store.armedTurnWaits().filter((wait) => wait.armedBy === "mako").map((wait) => wait.thread))) this.checkInsPast(thread)
    this.rewatchChecks()
    this.pulls.refresh()
    for (const apex of new Set(edges.all.map((edge) => edge.parent))) {
      // A stopped Fin's wait for it to resume (`resumeFin`).
      if (edgeStopped(edges.of(apex))) continue
      for (const conversation of this.conversationsOfThread(apex)) {
        if (!this.deps.live.leftUnsettled(conversation)) continue
        if (!this.restarts.has(conversation)) this.resumeWakes(conversation)
        // An Apex is a Fin of its own Fins' work: a crash's cut turn of one that isn't a Fin itself goes on as a Fin's does.
        if (!edges.of(apex)) this.continueCrashed(conversation, { apex })
      }
    }
    // The places Fins hold as this host takes over, the turns the last one cut short going on among them: each that lets
    // go of one later wakes what waits (`childMoved`).
    for (const edge of edges.all) if (this.occupies(edge)) this.occupying.add(edge.child)
    // What Fins here left for Apexes on other devices is sent again, and the places holding this device's Fins are told it's back.
    this.places?.resume()
    this.knock()
    // Counted: from here a start may take a place (`KeyedAdmission.recovered`).
    this.starts.recovered()
    void this.drain()
    // Fins that finished long ago, under a host that didn't close them or while none ran, close now.
    this.sweepFinished()
  }

  /**
   * Questions a Fin went past while a build that kept them open ran, set aside once as a host starts (`repaired`):
   * a stopped or archived Fin's; one its Apex sent it a message after hearing, or the person after it was asked, which
   * its harness took; one its own later turn reported past. Only a Fin with an open question is read, its
   * conversation from disk if it isn't in memory. Idempotent: what it sets aside is no longer open, and a question
   * nothing went past stays as it is.
   */
  private repairAsides(): void {
    const store = this.store()
    if (!store?.writable) return
    for (const edge of store.edges().all) {
      if (edge.placed) continue
      const open = store.openReportAsks(edge.child)
      if (!open.length) continue
      const conversation = this.conversationOf(edge.child)
      if (edgeStopped(edge) || (conversation && this.deps.archived?.(conversation))) {
        this.setAside(edge, open, "repaired")
        continue
      }
      const requests = conversation ? this.deps.live.held(conversation)?.requests ?? this.deps.live.snapshot(conversation)?.requests : undefined
      if (!requests?.length) continue
      const answers = store.answerRequests(edge.child)
      const reports = store.reportsOf(edge.child)
      const passed = open.filter((ask) => {
        const heard = store.reportDeliveredAt(ask.id)
        const message = requests.find((request) => {
          if (request.dispatchedAt === undefined || request.dispatchedAt <= ask.at || !handedOver(request) || answers.has(request.id)) return false
          if (request.digest || request.continues || request.goal || request.preserveQuestions) return false
          const written = request.createdAt ?? request.dispatchedAt
          if (request.actor?.kind === "person") return written >= ask.at
          return request.actor?.kind === "agent" && store.sessionPlacement(request.actor.session)?.thread === edge.parent && heard !== undefined && written >= heard
        })
        if (message) return true
        return reports.some((later) => later.id !== ask.id && later.at > ask.at && later.status !== "progress" && !later.implicit && (this.turnBegan(edge.child, later.at, requests, answers) ?? 0) > ask.at)
      })
      if (passed.length) hostLog("agents", "repaired asks a Fin went past", { op: edge.op, child: edge.child, asks: passed.length })
      this.setAside(edge, passed, "repaired")
    }
  }

  /**
   * A turn a host that died cut short, continued as Mako's exit's is, under the loop guard. It enters the queue here,
   * before anything is awaited: what moved since the cut and what the transcript shows are read as it's sent
   * (`LiveDispatch`), so a Stop or a newer message meets it in its place like any message.
   */
  private continueCrashed(conversation: string, who: { op?: string; apex?: string }): void {
    const snapshot = this.deps.live.snapshot(conversation)
    const crashed = snapshot && crashedChildTurn(snapshot.requests, this.now())
    if (!crashed) return
    if (snapshot?.control?.transfers.some((transfer) => transfer.continues?.requestId === crashed.id)) return
    const brief = cutBrief(who.op, crashed)
    try {
      this.deps.live.continueTurn(conversation, { requestId: namedUuid(`crashed:${crashed.id}`), reason: "host-crashed", continues: crashed.id, ...(brief ? { brief } : { since: crashed.interruption?.at ?? crashed.createdAt ?? this.now() }), actor: { kind: "service", name: "auto-continue" } })
      hostLog("agents", "resumed", { ...who, request: crashed.id, crashed: true, ...(brief && { brief: "tracked for reconciliation" }) })
    } catch (error) {
      hostWarn("agents", "a turn a crash cut short waits for Continue turn", { ...who, request: crashed.id, error: errorMessage({ error }) })
    }
  }

  /**
   * An exit pauses the messages waiting in each conversation for the person's
   * Resume, and a crash leaves the turn it cut for their Continue turn; a
   * Fin's are its Apex's, and nobody would press either. A quit's cut turn
   * the next host continues already (`LiveRestarts`).
   */
  private resumePaused(edge: ThreadParent, admitted = false): void {
    const conversation = this.conversationOf(edge.child)
    const snapshot = conversation && this.deps.live.snapshot(conversation)
    if (!snapshot) return
    if (!admitted && (this.restarts.has(conversation) || crashedChildTurn(snapshot.requests, this.now()) || snapshot.requests.some(pausedForFin))) {
      if (this.deferRestart(conversation, () => {
        const held = this.store()?.edges().of(edge.child)
        if (held?.op === edge.op && this.conversationOf(edge.child) === conversation) this.resumePaused(held, true)
        this.watchCut(conversation)
      }, "paused")) return
    }
    const unmoved = snapshot.control?.transfers.at(-1)
    if (unmoved?.state.kind === "failed" && unmoved.state.error === RESTART_RETIRED_MOVE)
      this.keepReport(edge, { id: `report:${edge.child}:move:${unmoved.input.id}`, child: ThreadIdSchema.parse(edge.child), status: "failed", summary: `${edge.name} didn't move to ${this.deps.harnessLabel(unmoved.input.provider)}: ${RESTART_RETIRED_MOVE}`, implicit: true, ownerGeneration: this.generation, at: this.now() })
    this.continueCrashed(conversation, { op: edge.op })
    this.resumeMade(edge, conversation)
  }

  /** A Fin's messages an exit or a crash paused go on: they're its Apex's, or Mako's own notes (`makoSent`). */
  private resumeMade(edge: ThreadParent, conversation: string): void {
    const snapshot = this.deps.live.snapshot(conversation)
    if (!snapshot) return
    const binding = snapshot.control?.bindings.find((candidate) => candidate.id === snapshot.control?.activeBindingId)
    const paused = snapshot.requests.filter(pausedForFin)
    const waiting = (id: string) => this.deps.live.snapshot(conversation)?.requests.find((request) => request.id === id && madePaused(request))
    const resume = (requests: readonly LiveRequest[]) => {
      for (const { id } of requests) {
        // Read as it stands: what a Stop paused since isn't Mako's to send on.
        const request = waiting(id)
        if (!request) continue
        try {
          this.deps.live.editQueued(conversation, { requestId: request.id, expectedText: request.text, change: { kind: "resume" } })
          hostLog("agents", "resumed", { op: edge.op, request: request.id, relaunched: false })
        } catch (error) {
          hostWarn("agents", "a Fin's paused message waits for Resume", { op: edge.op, request: request.id, error: errorMessage({ error }) })
        }
      }
    }
    // Mako's notes aren't a brief: a harness that never started starts on the first message that is.
    const first = paused.find((request) => !isMakoNote(request.actor))
    if (binding?.nativeId || !first) return resume(paused)
    // Its harness never started: the exit cut its launch. It starts now, the brief its first message, and the rest wait behind it.
    const input = { id: namedUuid(`relaunch:${first.id}`), provider: snapshot.session.harness, text: first.text, attachments: first.attachments, ...(first.tuning && { tuning: first.tuning }), ...(binding?.modeId && { modeId: binding.modeId }) }
    const taken = () => {
      const row = waiting(first.id)
      if (!row) return false
      this.deps.live.editQueued(conversation, { requestId: row.id, expectedText: row.text, change: { kind: "remove" } })
      return true
    }
    void this.deps.continueOn(conversation, { kind: "words", input, ...(first.continues && { continues: first.continues }) }, first.actor, taken).then((relaunched) => {
      if (!relaunched) return
      hostLog("agents", "resumed", { op: edge.op, request: first.id, relaunched: true })
      resume(paused.filter((request) => request !== first))
    }, (error) => hostWarn("agents", "a Fin's paused message waits for Resume", { op: edge.op, request: first.id, error: errorMessage({ error }) }))
  }

  /** An exit or a crash pauses the digests and Mako's notes (`isMakoNote`) waiting for an Apex with the person's messages; they're Mako's, so they go on. */
  private resumeWakes(conversation: string): void {
    for (const request of this.deps.live.snapshot(conversation)?.requests ?? []) {
      if (!madePaused(request) || ((request.actor?.kind !== "agent" || !request.text.startsWith(FROM_AGENTS)) && !request.continues?.auto && !isMakoNote(request.actor))) continue
      try {
        this.deps.live.editQueued(conversation, { requestId: request.id, expectedText: request.text, change: { kind: "resume" } })
        hostLog("agents", "resumed", { conversation, request: request.id, wake: true })
      } catch (error) {
        hostWarn("agents", "a digest an exit paused waits for Resume", { conversation, request: request.id, error: errorMessage({ error }) })
      }
    }
  }

  // ── ConversationChildren ──

  /** The conversation's armed wait as the person's waiting line reads it: what it waits on, each item met or not. */
  turnWaitLine(conversation: string): TurnWaitLine | undefined {
    const armed = this.store()?.armedTurnWaitOf(conversation)
    return armed && turnWaitLine(armed)
  }

  /**
   * What a Thread whose turn ended still waits on, in words, as a Fin's is read (`waitsOn`): a wait it armed, its own
   * Fins at work, their reports on their way to it, or work its harness left running. An automation's run in it isn't
   * over while any holds: its turn's end was a pause, and the next turn carries the run on.
   */
  waitingOn(conversation: string): string | undefined {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return undefined
    const armed = store.armedTurnWaitOf(conversation)
    if (armed) return `its wait (${turnWaitDescription(armed)})`
    this.sync()
    return this.waitsOn(thread, conversation)
  }

  /**
   * The person's Stop waiting on the line they saw: that wait ends, waking no one. A wait that already ended, or a newer
   * one armed since, is left as it is, so a repeat stops nothing more. Answers whether it ended now or by them before.
   */
  stopWaiting(conversation: string, wait: string): boolean {
    const armed = this.store()?.armedTurnWaitOf(conversation)
    if (armed?.id !== wait) return this.store()?.turnWaitsOf(conversation).find((held) => held.id === wait)?.cancelled?.by === "person"
    return this.turnWaits.cancel(armed.id, "person")?.cancelled?.by === "person"
  }

  roster(conversation: string): readonly NativeAgent[] {
    const store = this.store()
    if (!store) return NONE
    this.sync()
    const thread = store.journalPlacement(conversation)?.thread
    if (!thread) return NONE
    const held = this.rosters.get(thread)
    if (held && !held.noticed.some(agent => {
      if (!agent.child?.limitNotice) return false
      const edge = this.store()?.edges().of(agent.child.thread)
      return !edge || !sameLimitNotice(agent.child.limitNotice, this.noticeOn(edge))
    })) return held.agents
    const children = store.edges().children(thread)
    const queued = this.queuedOf(thread)
    if (!children.length && !queued.length) return NONE
    const agents = [...children.map((edge) => this.entryOf(edge)), ...queued]
    this.rosters.set(thread, { agents, noticed: agents.filter((agent) => agent.child?.limitNotice) })
    return agents
  }

  /** Uses the same current-state reading as the Shiver, never just its last done report. */
  finishedThreadAt(thread: ThreadId): number | undefined {
    this.sync()
    const edge = this.store()?.edges().of(thread)
    if (!edge) return undefined
    const reading = this.childReading(edge)
    const journal = this.journalOf(thread)
    const state = childState(edge, reading, journal)
    return state.kind === "ended" ? childSince(edge, reading, journal, state) : undefined
  }

  /**
   * Whether a conversation's Thread leads Fins: any in its roster, ended ones and a held start included, or it was
   * started as a lead. That's mechanics any Thread has (starting, reports, digests, waits); being an Apex isn't
   * (`isMadeApex`).
   */
  leadsFins(conversation: string): boolean {
    if (this.roster(conversation).length) return true
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread !== undefined && this.store()?.edges().of(thread)?.role === LEAD_ROLE
  }

  /** Whether a Thread is an Apex: one the person made, with its profile (`ApexProfile`). Leading Fins never makes one. */
  isMadeApex(thread: string): boolean {
    return this.store()?.apex(thread) !== undefined
  }

  /** Deliberate Apexes (`Apexes`), set once both are built: their rules, plans and digests ride this engine's note. */
  apexes?: Pick<Apexes, "standing" | "turnLines" | "made" | "healthMoved" | "tell" | "finRulesOf">

  /** A start made its Thread a deliberate Apex (`LiveStartOptions.apex`). */
  apexMade(thread: string, apex: ApexStart): void {
    this.apexes?.made(thread, apex)
  }

  /** The conversation that speaks for a Thread here: its newest Session's. */
  conversationFor(thread: string): string | undefined {
    return this.conversationOf(thread)
  }

  /** A Thread came under an Apex or left one by a move (`Apexes.gather`): each Apex's roster reads its Fins again, at once. */
  membersChanged(...parents: string[]): void {
    this.sync()
    for (const parent of new Set(parents)) {
      this.forget(parent)
      for (const conversation of this.conversationsOfThread(parent)) this.deps.live.childrenChanged(conversation, false)
    }
  }

  /**
   * Where a Thread stands in its tree, for the one rule every move of it asks (`treeCut`). A Fin by its edge, open or
   * closed: a stop or a finished close only pauses its delegation, the next message to it opens the edge again
   * (`reopen`), and nothing ever removes one, so its Apex still lists it, reads it and sends to it. Not one whose
   * Apex's Thread is archived here, every Session of it: nothing leads it any more, and it's the person's to drive as
   * any Thread. An Apex by the Fins its roster says, each as it stands, a start still held among them.
   */
  treePlace(thread: string, planning = false): TreePlace {
    const store = this.store()
    if (!store) return {}
    const edge = store.edges().of(thread)
    if (edge?.remote) return { apex: { away: true } }
    const led = edge ? this.conversationsOfThread(edge.parent).filter((conversation) => !this.deps.archived?.(conversation)) : []
    if (edge && led.length) {
      const front = this.frontOf(edge.parent, edge.parentSession)
      const title = (front ? this.deps.live.session(front)?.title : undefined) ?? store.thread(ThreadIdSchema.parse(edge.parent))?.title
      return { apex: { ...(title && { title }) } }
    }
    // A Fin elsewhere that the account keeps a record of, or one in the cloud, reports wherever its Apex runs.
    // A preview may omit candidates. It never says they already report through the account.
    const children = store.edges().children(thread)
    const starting = [...this.starts.values()].some((start) => start.thread === thread && !children.some((child) => child.op === start.op))
    return { fins: [
      ...(starting ? [{ state: { kind: "starting" } }] : []),
      ...children.filter((child) => !planning || !this.canRoute(child)).map((child) => ({
        state: this.stateOf(child), ...(reportsThroughAccount(child) && { reports: "account" as const }),
      })),
      ...this.queuedOf(thread).map(() => ({ state: { kind: "queued" } })),
    ] }
  }

  /**
   * Waits, at most `RECORD_SETTLE_MS`, for the account's word on each open Fin `thread` leads elsewhere that isn't on
   * record yet (`recordPlaced`), so a move weighs its tree (`treePlace`) as it will stand and not as it stood a moment
   * after a start. A Fin placed on another device is on record only once the account answered, which takes a round
   * trip after its start answered: an Apex moved in between was refused as if its Fin's reports reached it only here.
   * An ask already under way is waited for; one that wasn't done is made again now, whenever the last was. A Fin the
   * account refuses, or can't be asked about, stays off record, and keeps its Apex here as before.
   */
  async treeSettled(thread: string): Promise<void> {
    const store = this.store()
    if (!store || !this.deps.tree?.open()) return
    if (this.localFins(thread).length) await this.deps.tree.loadConsent?.()
    const pending = store.edges().children(thread).flatMap((edge) => {
      if (!edge.placed || edge.placed.recorded || edge.closedAt !== undefined) return []
      this.recordPlaced(edge.child, "now")
      const asked = this.recording.get(edge.op)
      return asked ? [asked] : []
    })
    if (!pending.length) return
    const began = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((done) => { timer = setTimeout(() => done("late"), RECORD_SETTLE_MS) })
    try {
      const settled = await Promise.race([Promise.all(pending).then(() => "settled" as const), late])
      hostLog("agents", "a move waited for its Fins' records", { thread, fins: pending.length, settled, ms: Math.round(performance.now() - began) })
    } finally {
      clearTimeout(timer)
    }
  }

  /** Only the starts on this device are selectable. Recheck every ID before moving any work. */
  movableFins(thread: string) {
    return this.localFins(thread).flatMap((edge) => {
      const conversation = this.conversationOf(edge.child)
      if (!conversation || !this.canRoute(edge)) return []
      return [{ child: edge.child, conversation, name: edge.name, op: edge.op }]
    })
  }

  /** A child may follow only the parent whose exact start is already at the selected destination. */
  checkMovingFins(parent: string, selected: readonly { child: string; op: string }[], device: string, following: boolean): void {
    const store = this.store()
    const source = this.deps.tree?.source?.()
    const changed = "The selection or device access changed. Check the Thread and its Fins before moving them again."
    if (!store || !source || this.stopped) throw new Error(changed)
    const edges = store.edges()
    const pending = store.pendingActionThreads()
    const waits = new Set(store.armedTurnWaits().map(wait => wait.thread))
    const starts = new Set([...this.starts.values()].map(start => start.thread))
    const reports = new Set<string>(store.undeliveredReports().filter(({ report }) => !quietProgress(report)).map(({ report }) => report.child))
    const work = new Map<string, string>()
    for (const { child, op } of selected) {
      const edge = edges.of(child)
      if (!edge || edge.parent !== parent || edge.op !== op || edge.closedAt !== undefined || edge.placed || edge.run || edge.origin !== "started") throw new Error(changed)
      if (device.startsWith("t-")) {
        const ceiling = following ? edge.remote?.access : this.tierOf(this.apexOfEdge(edge))
        const allowed = ceiling && childAccess(ceiling, edge.asked.access)
        for (const id of this.conversationsOfThread(child)) {
          const tier = this.tierOfConversation(id)
          if (!allowed || !tier || !childAccess(allowed, tier) || !childAccess(this.placedCeiling(), tier))
            throw new Error("Check the access granted to " + edge.name + " before moving it.")
        }
      }
      if (following) {
        if (edge.remote?.source?.account !== source || edge.remote.device !== device || store.execution(edge.parentSession)?.state !== "elsewhere" ||
            !childAccess(this.placedCeiling(), edge.remote.access)) throw new Error(changed)
      } else if (!this.canRoute(edge)) throw new Error(changed)
      if (edges.children(child).some((entry) => entry.closedAt === undefined) || this.queuedOf(child).length || starts.has(child))
        throw new Error(`${edge.name} leads other Fins. Move only the parent while they work.`)
      if (store.openReportAsks(child).length || reports.has(child))
        throw new Error(`Finish the wait or answer the pending report for ${edge.name} before moving its work.`)
      if (!following) work.set(parent, edge.name)
      work.set(child, edge.name)
    }
    for (const [id, name] of work) {
      if (pending.has(id) || waits.has(id)) throw new Error(`Finish the wait or answer the pending report for ${name} before moving its work.`)
      for (const conversation of this.conversationsOfThread(id)) {
        const live = this.deps.live
        const held = live.held(conversation) ?? live.snapshot(conversation)
        if (!held || live.switching(conversation) || held.permissions.length || live.waitingOn(conversation) || live.pendingAsk(conversation) ||
            held.requests.some((request) => request.status === "queued" || request.status === "held") ||
            pendingWake({ ...held.session, status: "ready" }, held.nativeAgents, this.now()))
          throw new Error(`Finish approvals, queued messages and background work before moving ${name} with its parent.`)
      }
    }
  }

  /** Only starts whose running child and parent Session we own can acquire an account route. */
  private localFins(thread: string): ThreadParent[] {
    const store = this.store()
    if (!store) return []
    return store.edges().children(thread).filter((edge) => !edge.remote && !edge.placed && edge.closedAt === undefined)
  }

  private canRoute(edge: ThreadParent): boolean {
    const store = this.store()
    const tree = this.deps.tree
    if (edge.remote || edge.placed || edge.closedAt !== undefined) return false
    if (!store || !tree?.source?.() || !tree.open() || !tree.carries?.() || !this.deps.away || edge.origin !== "started" || edge.run) return false
    if (!edge.op.startsWith(`start:${edge.parentSession}:`) || store.sessionPlacement(edge.parentSession)?.thread !== edge.parent) return false
    const child = store.thread(edge.child)
    return !!child?.sessions.length && child.sessions.every((session) => store.execution(session)?.state === "here")
  }

  /**
   * Only an explicit departure, after the destination said it takes a tree. The account checks ownership of
   * every parent Session. Until all acknowledgements arrive, the children still report locally. The last check
   * and the switch of routes run in the transaction that gives up execution, including for a nonresident parent.
   */
  async prepareTree(thread: string, destination: string): Promise<FinDeparture> {
    const local = this.localFins(thread)
    const tree = this.deps.tree
    const account = tree?.source?.()
    const ceiling = this.placedCeiling()
    const tiers = new Map(local.map((edge) => [edge.op, this.tierOf(this.apexOfEdge(edge))]))
    const changed = "The Thread’s Fins changed during the move. Try moving it again."
    const valid = () => {
      if (this.stopped || this.queuedOf(thread).length || [...this.starts.values()].some((start) => start.thread === thread)) throw new Error(changed)
      const current = this.localFins(thread)
      if (current.length !== local.length || current.some((edge, index) => edge.op !== local[index]?.op || edge.child !== local[index]?.child || !this.canRoute(edge))) throw new Error(changed)
      if (current.length && (tree?.source?.() !== account || this.placedCeiling() !== ceiling ||
        current.some((edge) => tiers.get(edge.op) !== this.tierOf(this.apexOfEdge(edge))))) throw new Error(changed)
      const pending = current.length ? this.store()?.pendingActionThreads() : undefined
      if (pending && (pending.has(thread) || current.some((fin) => pending.has(fin.child)))) throw new Error("Resolve this Thread’s pending Fin actions before moving it.")
    }
    valid()
    if (!local.length) return () => { valid(); return [] }
    if (!account || !tree || !this.deps.away) throw new Error(changed)
    const [device, devices] = await Promise.all([this.deps.away.self(), this.deps.away.devices()])
    const name = devices.find((each) => each.id === device)?.name
    if (!device || !name || device === destination) throw new Error("Reconnect this device to Mako before moving the Thread with its Fins.")
    const source = { device, name: name.slice(0, 120), account }
    valid()
    const routes = await mapLimit(local, 8, async (edge) => {
      if (tree.source?.() !== account) throw new Error(changed)
      const record = TreeEdgeSchema.parse({ op: edge.op, apex: { thread, session: edge.parentSession }, child: edge.child, place: { kind: "device", device } })
      const answer = await tree.edge({ ask: "keep", edge: record }).catch(() => undefined)
      if (!answer || answer === "unserved" || !answer.ok)
        throw new Error("Mako couldn’t confirm delivery of the Fins’ reports. Reconnect this device and try moving the Thread again.")
      return { child: edge.child, op: edge.op, remote: RemoteParentSchema.parse({ device: destination, access: childAccess(ceiling, tiers.get(edge.op)) ?? ceiling, account: true, source }) }
    })
    valid()
    return () => { valid(); return routes }
  }

  /** Flush only this parent's unanswered notices once its release has a definite outcome. */
  resumeTree(thread: string): void {
    const store = this.store()
    if (!store?.edges().children(thread).length) return
    for (const { report, wake } of store.undeliveredReports()) {
      const edge = store.edges().of(report.child)
      if (edge?.parent === thread && !quietProgress(report)) this.noticeOf(edge, report, wake, "off-the-call")
    }
  }

  /**
   * The records of the open Fins `thread` leads that report through the account, which a move of it carries
   * (`MoveTree`): kept where it arrives, so their reports, which the account brings to wherever it runs, are taken.
   */
  carriedTree(thread: string): MoveTree | undefined {
    const store = this.store()
    if (!store) return undefined
    const fins = store.edges().children(thread).flatMap((edge) => {
      if (edge.closedAt !== undefined) return []
      const { remote, ...child } = edge
      const source = remote?.source
      if (!source && !reportsThroughAccount(edge)) return []
      // The parent carries the route back to the Fin. Only the Fin keeps the route to its parent.
      const session = source && store.thread(edge.child)?.sessions.at(-1)
      const conversation = source && this.conversationOf(edge.child)
      const record = ThreadParentSchema.parse(source ? {
        ...child, asked: { ...edge.asked, place: `device:${source.name}` },
        placed: {
          target: { kind: "device", device: source.device, name: source.name }, recorded: true, routed: true,
          ...(session && { session }), ...(conversation && { conversation }), working: this.occupies(edge),
        },
      } : edge)
      // A question heard before release travels as history. A later one waits in the source outbox.
      const questions = store.openReportAsks(edge.child).filter((report) => store.reportDeliveredAt(report.id) !== undefined)
      return [{ ...record, ...(questions.length && { questions }) }]
    })
    return fins.length ? { fins } : undefined
  }

  /**
   * Whether a move of the Apex that leads `child` takes its record with it (`carriedTree`): an open Fin that reports
   * through the account, once the account carries trees. Such a Fin goes with its Apex whether or not it's at work; its
   * reports reach the Apex wherever it runs.
   */
  carried(child: string): boolean {
    const edge = this.store()?.edges().of(child)
    return edge !== undefined && !edge.closedAt && reportsThroughAccount(edge) && this.deps.tree?.carries?.() === true
  }

  /**
   * A moving Apex's Fins' records, carried in (`MoveTree`): each read again as an edge, and kept once its Apex's Thread
   * is in this store, which it may not be yet as its checkout arrives; until then they wait here and are kept as the
   * Thread comes, at the latest as a notice of one of them is taken. How many were kept now.
   */
  adoptTree(tree: MoveTree, parent?: string): number {
    for (const raw of tree.fins) {
      const edge = ThreadParentSchema.safeParse(raw).data
      if (!edge?.placed || edge.remote || edge.closedAt !== undefined || (parent && edge.parent !== parent)) {
        if (parent) throw new Error("A carried Fin does not belong to this Thread.")
        continue
      }
      const questions = CarriedQuestionsSchema.safeParse(raw).data?.questions ?? []
      this.treeArriving.set(edge.child, { edge, questions })
    }
    return this.adoptArriving(parent)
  }

  private adoptArriving(claiming?: string): number {
    const store = this.store()
    if (!store?.writable || !this.treeArriving.size) return 0
    let kept = 0
    for (const [child, { edge, questions }] of this.treeArriving) {
      if (!store.thread(ThreadIdSchema.parse(edge.parent))) continue
      this.treeArriving.delete(child)
      try {
        // A Fin that runs here, its Apex come to it: the tree is whole on this device, and its Fin reports as one
        // started here. What it reported that no device took yet goes to the Apex here now.
        const previous = store.edges().of(child)
        // A returning parent rejoins its own children only in the transaction that claims execution.
        if (previous?.remote?.source && !claiming) continue
        const reunited = previous?.remote && !previous.remote.source ? store.keepReunited(child, edge.op, edge.parent) : undefined
        if (reunited) {
          hostLog("agents", "a moved Apex's Fin here is its own again", { child, parent: edge.parent })
          for (const { report, wake } of store.undeliveredReports())
            if (report.child === child && report.status !== "progress") this.noticeOf(reunited, report, wake, "off-the-call")
        } else {
          const placed = previous?.remote?.source ? store.keepReturningFin(edge, cloudRuntimeOf) : store.keepEdge(edge)
          if (placed.op !== edge.op || placed.parent !== edge.parent || placed.child !== child)
            throw new Error("The carried Fin conflicts with one already here.")
          if (placed.placed) {
            for (const report of questions) {
              if (report.child !== child || !report.question || report.followUp) continue
              // Already heard. Restoring history must not wake the parent or meet a wait again.
              if ("stale" in store.keepReport(report)) throw new Error("The carried question belongs to an older owner.")
              store.markReportsDelivered([report.id], this.now())
            }
          }
        }
        kept += 1
      } catch (error) {
        if (claiming === edge.parent) throw error
        hostWarn("agents", "a carried Fin's record wasn't kept", { child, parent: edge.parent, error: errorMessage({ error }) })
      }
    }
    if (kept) hostLog("agents", "a moved Apex's Fins were kept", { kept, waiting: this.treeArriving.size })
    return kept
  }

  /**
   * What the conversation's Thread is in its tree, for the `agents_*` tools its `mako` server lists (`ROLE_HIDES`): a
   * Fin by its edge, a lead by `leadsFins`. Undefined without the Thread store, which lists every tool.
   */
  toolRole(conversation: string): AgentToolRole | undefined {
    if (!this.store()) return undefined
    const fin = this.childOfConversation(conversation) !== undefined
    const leads = this.leadsFins(conversation)
    return fin ? (leads ? "fin-lead" : "fin") : leads ? "lead" : "thread"
  }

  /**
   * The person's standing rules a conversation reads, as standing lines of Mako's note (`roleRuleLines`): a Fin the Fin
   * rules; the rules for Threads that start Fins any top-level Thread, and a Fin that leads; an Apex the person made the
   * Apex rules too. Its process hears them whole once and then as they change, whoever's message starts its turn
   * (`standingLines`).
   */
  ruleLines(conversation: string): RoleRuleLines & ApexStandingLines & { [FIN_ROUTING_LINE]?: string } {
    const own = this.deps.finPolicy?.()
    // A Fin placed here reads the Fin rules its Apex's device sent where this device keeps none (a cloud machine).
    const placed = own?.forFins ? undefined : this.placedRulesOf(conversation)?.forFins
    const policy = placed ? { rules: [], ...own, forFins: placed } : own
    const requests = (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []
    const read = new Set(requests.flatMap((request) => request.ruleLines ?? []))
    // The layers (`Apexes.standing`): each said once and again when it changes; nothing at all for one with none.
    // The person's rules for where each Fin runs go the same way: the journal keeps what a transcript heard, so a
    // restart doesn't say them again and a compaction or rewind does.
    const routing = this.policyLines().join("\n")
    // The turn about to start: past the budget, its words choose which lessons it reads (`RuleReading.words`).
    const words = (requests.find((request) => request.status === "dispatching") ?? requests.at(-1))?.text
    const layered = { ...this.apexes?.standing(conversation, read, words), ...(routing || read.has(FIN_ROUTING_LINE)) && { [FIN_ROUTING_LINE]: routing || NO_FIN_ROUTING } }
    if (!policy?.forFins && !policy?.forLeads && !policy?.forApexes && !read.size) return layered
    const fin = this.childOfConversation(conversation) !== undefined
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const takes = { forFins: fin, forLeads: !fin || this.leadsFins(conversation), forApexes: thread !== undefined && this.isMadeApex(thread) }
    return { ...roleRuleLines(policy, { takes, read }), ...layered }
  }

  /** The person's instruction files a cloud Fin's start carries (`AgentsPlaceInput.home`), when they said they go. */
  private async homeToPlace(): Promise<Pick<AgentsPlaceInput, "home">> {
    const files = await this.deps.globalInstructions?.().catch(() => undefined)
    return files?.length ? { home: files.map(({ path, text }) => ({ path, text })) } : {}
  }

  /** The rules a placed Fin's Apex's device sent with its start (`RemoteParent.rules`); none for any other conversation. */
  private placedRulesOf(conversation: string): PlacedRules | undefined {
    const child = this.childOfConversation(conversation)
    return child ? this.store()?.edges().of(child)?.remote?.rules : undefined
  }

  /**
   * What a Fin this Apex places elsewhere reads there (`AgentsPlaceInput.rules`): the person's rules for every Fin and
   * for roles, and the Apex's own FIN-RULES.md, as this device reads them now, else as they reached this Apex when it
   * was placed here. Nothing when it has none.
   */
  private rulesToPlace(apexThread: string): Pick<AgentsPlaceInput, "rules"> {
    const policy = this.deps.finPolicy?.()
    const inherited = this.store()?.edges().of(apexThread)?.remote?.rules
    const forFins = policy?.forFins ?? inherited?.forFins
    const apexFins = this.apexes?.finRulesOf(apexThread) ?? inherited?.apexFins
    const own = policy?.rules.filter((rule) => rule.role)
    const roleRules = own?.length ? own : inherited?.roleRules
    return forFins || apexFins || roleRules?.length
      ? { rules: { ...(forFins && { forFins }), ...(apexFins && { apexFins }), ...(roleRules?.length && { roleRules }) } }
      : {}
  }

  /**
   * The person's rule for a Fin's role (`roleRule`), with its number: this device's rules, else the ones that reached
   * this Apex when it was placed here (a cloud machine keeps none), which have no number here.
   */
  private roleRuleOf(apex: Apex, role: ChildRole | undefined, policy: FinPolicy | undefined): { rule: FinRule; n?: number } | undefined {
    const own = roleRule(policy, role)
    if (own) return own
    const placed = this.store()?.edges().of(apex.thread)?.remote?.rules?.roleRules
    const rule = role ? placed?.find((each) => each.role === role) : undefined
    return rule && { rule }
  }


  /**
   * `whole`: its process hasn't heard a note before (new, compacted, a send failed), so every Fin is described. `forgot`:
   * its harness compacted or rewound since the note last went, so the roster rides this prompt whoever's it is.
   */
  frontDoor(conversation: string, request: Pick<LiveRequest, "actor"> & Partial<Pick<LiveRequest, "id">>, includeGuidance = true, whole = false, forgot = false, reminders?: ReminderCadence): string[] {
    const order = request.actor && request.actor.kind !== "person" ? agentMessageOrder(this.deps.live.snapshot(conversation), request.id, (session) => this.store()?.sessionPlacement(session)?.thread ?? session) : []
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return order
    const rules = request.actor && request.actor.kind !== "person" ? order : []
    const open = store.edges().children(thread).filter((edge) => !edge.closedAt)
    this.sync()
    const pending = this.reportReminders(thread, open, reminders)
    const person = !request.actor || request.actor.kind === "person"
    const now = this.now()
    // The roster goes before the person's words, and once before anything else after its harness compacted or rewound
    // its history: a digest after a compaction otherwise reaches an Apex that no longer holds its Fins' picture.
    const roster = person || (forgot && open.length > 0)
    const acting = roster ? store.pendingActionThreads() : undefined
    const door = roster ? frontDoorNote(open.map((edge) => this.frontDoorChild(edge, false, acting)), now, person && includeGuidance, whole ? undefined : this.doorSaid.get(conversation)) : []
    // On the marks' own clock: every change this note read came before it.
    if (roster && open.length) this.doorSaid.set(conversation, this.changes.tick(now))
    // A deliberate Apex reads its plan and what needs the person at every turn's start, whoever's message starts it.
    const apex = this.apexes?.turnLines(conversation, whole || forgot) ?? []
    const unwaited = this.unwaited.take(conversation)
    const lines = [...rules, ...apex, ...door, ...pending, ...this.owedReminder(conversation), ...this.fyiNote(conversation), ...(unwaited ? [unwaited] : [])]
    hostLog("agents", "front door", { conversation, children: open.length, chars: lines.reduce((sum, line) => sum + line.length + 1, 0) })
    return lines
  }

  /** The person's rules as an Apex reads them, each target in its catalog's words. */
  private policyLines(): string[] {
    const policy = this.deps.finPolicy?.()
    if (!policy) return []
    return finPolicyNote(policy, (target) => {
      const label = this.deps.harnessLabel(target.harness)
      const catalog = this.deps.catalogOf?.(target.harness)
      const words = catalog && target.settings ? finTuningWords(catalog, target.settings) : undefined
      return words ? `${label} · ${finTuningLine(words)}` : target.settings?.model ? `${label} · ${target.settings.model}` : `${label}, on the model the person uses there`
    })
  }

  /**
   * The person moved a message their Apex passed on to the wrong Fin: it
   * leaves that Fin if it hasn't started there, and goes to `to` as the
   * person's own. The Apex learns of it from its next front-door note, which
   * names the person's direct words to each Fin.
   */
  async redirect(conversation: string, input: AgentsRedirectInput): Promise<AgentsRedirected | AgentRefused> {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    const apex: Apex = { session: placed.session, thread: placed.thread, conversation }
    const from = this.resolve(apex, input.from, false)
    const to = this.resolve(apex, input.to, false)
    if (!from) return unknownFin(input.from)
    if (!to) return unknownFin(input.to)
    const was = this.conversationOf(from.child)
    const steeredIn = this.steered.get(input.request)
    const queued = was && !steeredIn ? this.deps.live.held(was)?.requests.find((request) => request.id === input.request) : undefined
    // One folded into a turn that went (`joinedInto`) was heard there: its words are what it said, not its carrier's.
    const passed = queued ?? steeredIn
    if (!was || !passed) return { refused: "unknown-child", why: `${from.name} has no such message.` }
    const words = agentWords(passed.text)
    const text = words?.passedOn ? words.body : passed.text
    if (queued && (queued.status === "queued" || queued.status === "held"))
      this.deps.live.editQueued(was, { requestId: queued.id, expectedText: queued.text, change: { kind: "remove" } })
    // One that already went folded into its sender's earlier message (`joinedInto`) was delivered, not withdrawn.
    const withdrawn = queued !== undefined && (queued.status === "queued" || queued.status === "held" || (queued.status === "canceled" && !queued.joinedInto))
    const sent = await this.deliver(to, namedUuid(`redirect:${input.request}:${to.child}`), text, passed.attachments, undefined, "steer")
    if ("refused" in sent) return sent
    if (!sent.deduped) this.routes.redirected += 1
    hostLog("agents", "redirect", { from: from.op, to: to.op, request: input.request, withdrawn, delivery: sent.delivery })
    return { to: to.name, withdrawn, delivery: sent.delivery }
  }

  /**
   * The person wrote to one of this Apex's Fins from the Apex's own
   * conversation: the message goes to the Fin as the person's own, as
   * `agents_send` delivers one, and the Apex's conversation keeps it as an
   * event its harness never sees, so the Apex takes no turn. It learns of it
   * from its next front-door note. A repeat of the request answers the first;
   * a refusal is asked again.
   */
  direct(conversation: string, input: AgentsDirectInput): Promise<AgentsDirected | AgentRefused> {
    const going = this.directed.get(input.request)
    if (going) return going
    const answer = this.directOnce(conversation, unwrapReviewedNote(input))
    this.directed.set(input.request, answer)
    void answer.then((settled) => {
      if ("refused" in settled) this.directed.delete(input.request)
    })
    return answer
  }

  private async directOnce(conversation: string, input: AgentsDirectInput): Promise<AgentsDirected | AgentRefused> {
    const began = performance.now()
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    const owner = store.execution(placed.session)
    if (owner?.state !== "here") return { refused: "conflict", why: "Write where this Thread now runs." }
    const edge = this.resolve({ session: placed.session, thread: placed.thread, conversation }, input.to, false)
    if (!edge) return unknownFin(input.to)
    if (!input.text.trim() && !input.attachments?.length) return { refused: "conflict", why: "A message needs words or an attachment." }
    // A reviewed note names a direct child by ID. Never fall back to a reused name or another level.
    if (input.exchange && (edge.child !== input.to || edge.parent !== placed.thread || edge.placed ||
      !ExchangeGroup.safeParse(input.exchange.group).success || (input.exchange.replyTo?.length ?? 0) > 900))
      return { refused: "conflict", why: "Choose a current Fin in this Thread." }
    const received = namedUuid(`direct:${input.request}`)
    const attachments = input.attachments ?? []
    const directFrom = { session: placed.session, generation: owner.generation }
    const sent = await this.deliver(edge, received, input.text, attachments, undefined, "steer", false, { preserveQuestions: true, directFrom })
    if ("refused" in sent) return sent
    if (sent.delivery === "steer") this.steered.set(received, { text: input.text, attachments })
    const kept = this.deps.live.recordDirect(conversation, { to: edge.name, fin: edge.child, request: input.request, received, delivery: sent.delivery, at: Date.now(), ...(input.exchange && { exchange: input.exchange }) }, input.text)
    if (!sent.deduped) this.routes.direct += 1
    hostLog("agents", "direct", { to: edge.op, request: input.request, delivery: sent.delivery, kept, ms: Math.round(performance.now() - began), ...(sent.deduped && { deduped: true }) })
    return { to: edge.name, fin: edge.child, delivery: sent.delivery }
  }

  /**
   * A conversation was archived. Once that leaves its Thread with no Session
   * the person hasn't archived, the person archived the Thread: a Fin's work
   * ends there, once. One at work is stopped as a stop would, in those words;
   * one stopped already keeps its stop. A message to it is refused until it's
   * restored. A Session archived while another of the Thread goes on (the one
   * a move into its worktree forked from, or one the person archived alone)
   * ends nothing: on 2026-11-18 four Fins' own `worktree_move` forks ended
   * them "the person archived it".
   */
  async archived(conversation: string): Promise<boolean> {
    // Its own wait ends with it, a Fin's or not.
    this.turnWaits.cancelOf(conversation, "archive")
    this.unwaited.forget(conversation)
    this.apexArchived(conversation)
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return false
    const goesOn = this.conversationsOfThread(edge.child).find((other) => other !== conversation && !this.deps.archived?.(other))
    if (goesOn) {
      hostLog("agents", "a Session of a Fin's Thread was archived; another goes on", { op: edge.op, child: edge.child, archived: conversation, goesOn })
      return false
    }
    return this.end(edge, "the person archived it")
  }

  /** The person archived a Thread, every Session of it: what it sent other Apexes and what they sent it is owed no reply. */
  private apexArchived(conversation: string): void {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store?.writable || !thread || this.conversationsOfThread(thread).some((other) => other !== conversation && !this.deps.archived?.(other))) return
    store.dropApexMessagesOf(thread)
  }

  async stopChild(conversation: string, child: string, stopId?: string): Promise<boolean> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    const edge = store?.edges().of(child)
    if (!edge && thread && stopId) {
      const queued = this.heldFor(thread).find(item => item.placeholder.child === child)
      if (!queued || this.attemptOf(queued.placeholder) !== stopId) return false
      return await this.stopUnstarted(queued.op, this.starts.get(queued.op), "the person stopped it") === true
    }
    if (!edge || edge.parent !== thread || (stopId !== undefined && this.attemptOf(edge) !== stopId)) return false
    const open = !edgeStopped(edge)
    const ended = await this.end(edge, "the person stopped it")
    // Said where the person stopped it, in its Apex's conversation: the Apex's own stops are its tool rows.
    if (ended && open) {
      const line = membershipLine({ kind: "stopped", fin: store?.thread(edge.child)?.title ?? edge.name })
      this.deps.live.recordNote(conversation, line.label, line.detail, true)
    }
    return ended
  }

  settled(conversation: string, request: string): void {
    // A turn that ended mid-wait left no one to answer: the Fin's result wakes it instead.
    for (const hold of this.holds) if (hold.apex === conversation) hold.end()
    this.apexReplied(conversation, request)
    // A turn its Fins' news alone started isn't one of its own: what's held for the Fins still at work stays held through it.
    const ended = this.deps.live.held(conversation)?.requests.find((asked) => asked.id === request)
    this.wakes.settled(conversation, !ended?.digest)
    // It can take input again: a turn wait's note it couldn't take goes now.
    this.turnWaits.retry(conversation)
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (child && !this.deps.live.atWork(conversation)) this.quiet.forget(child)
    // A Fin the person put first is Now until its work ends.
    if (child && !this.deps.live.atWork(conversation)) this.firsts.delete(child)
    // A stopped Fin's cut turn reports nothing; one closed as finished whose turn ran reports, and opens again (`keepReport`).
    if (edge && !edgeStopped(edge)) {
      this.turnEnded(edge, conversation, request)
      this.owedAfterTurn(edge, conversation)
    }
    if (edge) void this.baseMoved(edge)
    if (!edge) this.apexLimit(conversation, request)
    // Read before Mako's own check-in is armed, which is no wait of the agent's.
    void this.leftUnwaited(conversation)
    // A handoff continues this turn. A new check-in here would block the move that paused it.
    if (ended?.interruption?.reason !== "handed-off") this.shiverCheckIn(conversation, request)
    // What an Apex holds, owes and queues moves at a turn's end: its rail row counts it.
    this.apexes?.healthMoved()
    void this.drain()
    // Where the engine settles anyway: a Fin whose time came since the last pass closes without waiting for the job.
    if (this.finishedDemand.on) this.sweepFinished()
  }

  /**
   * A turn that ended with an app check, a device's command or transfer, or a Fin that never wakes it still running,
   * and no wait of its agent's armed: what it left is said once at its next turn's start (`UnwaitedWork`). A Fin under
   * the default `wake` isn't counted: its result wakes its Apex anyway. Nothing is read that the turn's end doesn't
   * already hold, but the conversation's check runs.
   */
  private async leftUnwaited(conversation: string): Promise<void> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread || this.deps.archived?.(conversation)) return
    const agentWaits = () => {
      const armed = store.armedTurnWaitOf(conversation)
      return armed !== undefined && armed.armedBy !== "mako"
    }
    if (agentWaits()) return
    const fins = store.edges().children(thread).flatMap((edge): LeftWork[] => {
      if (edge.closedAt !== undefined || edge.asked.wake !== "never" || edge.asked.mode === "wait") return []
      const group = childGroup(this.stateOf(edge))
      if (group !== "working" && group !== "queued") return []
      return [{ key: `fin:${edge.child}:${this.latest.get(edge.child)?.id ?? "start"}`, words: `fin:${edge.name}, started with wake: never (wait on {fin: "${edge.name}"})` }]
    })
    // What's held already is kept at once, so a next turn dispatched straight after hears it; the checks follow.
    const held = [...this.deps.deviceWork?.(conversation) ?? [], ...fins]
    if (held.length) this.unwaited.left(conversation, held)
    const checks = await this.deps.checksUnderWay?.(conversation).catch(() => []) ?? []
    // A wait armed while the check was read covers what the turn left.
    if (checks.length && !agentWaits())
      this.unwaited.left(conversation, checks.map((check) => ({ key: `check:${check.tier}:${check.since}`, words: `the ${check.tier} app check (wait on {check: "${check.tier}"})` })))
  }

  /**
   * An Apex whose turn ended with its Fins at work, and no wait of its own armed, waits for the Shiver: a check-in on its
   * Fins, made automatic. Each turn's end arms it again, replacing the last; a wait the agent arms replaces it. Their
   * reports still wake it as ever; at its time it hears how each one stands. It backs off: a turn its own note started,
   * with no report since, doubles the next (`shiverWaitSeconds`); any report, or a turn anyone else started, resets it.
   */
  private shiverCheckIn(conversation: string, request: string): void {
    const store = this.store()
    if (!store || !this.leadsFins(conversation) || this.deps.live.atWork(conversation) || this.deps.archived?.(conversation)) return
    const armed = store.armedTurnWaitOf(conversation)
    if (armed && armed.armedBy !== "mako") return
    if (!this.shiverAtWork(conversation).length) return
    const woke = store.turnWaitOfRequest(request)
    const step = woke?.armedBy === "mako" && !this.shiverReportedSince(conversation, woke.createdAt) ? Math.min((woke.crewStep ?? 0) + 1, SHIVER_STEPS_MAX) : 0
    this.armShiver(conversation, `${SHIVER_WAIT_KEY}\0${request}`, step)
  }

  private armShiver(conversation: string, clientKey: string, step: number): void {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (!thread) return
    this.turnWaits.arm({ conversation, thread, clientKey, description: SHIVER_WAIT, seconds: shiverWaitSeconds(step), armedBy: "mako", crewStep: step })
  }

  /**
   * Mako's check-in waits on a Shiver at work. Once none of the Thread's Fins is at work, queued or waiting on the
   * person, it has nothing left to check on: it fires now, as met, and passes quietly (`deliverWait`), so "Waiting for
   * the Shiver" leaves the transcript with the work it waited for rather than an hour or more later. Each Fin's result
   * woke its Apex already; a Fin set going again arms a new one at its Apex's next turn's end.
   */
  private checkInsPast(thread: string): void {
    const store = this.store()
    if (!store) return
    for (const conversation of this.conversationsOfThread(thread)) {
      const armed = store.armedTurnWaitOf(conversation)
      if (armed?.armedBy !== "mako" || this.shiverAtWork(conversation).length) continue
      if (this.roster(conversation).some((agent) => agent.child && childGroup(childStateOf(agent)) === "needs")) continue
      hostLog("waits", "Shiver check-in past: no Fin at work", { wait: armed.id, conversation })
      this.turnWaits.fireNow(armed.id)
    }
  }

  /** Whether any of the conversation's Fins reported since `at`: what resets the check-in's backoff. */
  private shiverReportedSince(conversation: string, at: number): boolean {
    return this.roster(conversation).some((agent) => {
      const report = agent.child && this.latest.get(agent.child.thread)
      return report !== undefined && report.at >= at
    })
  }

  /** The conversation's Fins at work or about to start, as its Shiver check-in names them. */
  private shiverAtWork(conversation: string): ShiverFin[] {
    if (!this.showsFins(conversation)) return []
    const now = this.now()
    return this.roster(conversation).flatMap((agent): ShiverFin[] => {
      if (!agent.child) return []
      const state = childStateOf(agent)
      const group = childGroup(state)
      if (group !== "working" && group !== "queued") return []
      const last = this.quiet.lastActivity(agent.child.thread) ?? (group === "working" ? agent.since : undefined)
      return [{ name: agent.child.name ?? agent.title ?? FIN_WORD, line: childLine(state, now) ?? "At work", ...(last !== undefined && { quietMs: now - last }) }]
    })
  }

  /** A conversation's snapshot moved: a Fin's entry follows it, and a decision it now waits on goes to its Apex. */
  moved(conversation: string): void {
    const child = this.childOf.get(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return this.apexLimit(conversation)
    // Written since the sweep last looked: what kept it open may be gone.
    this.finishedHeld.delete(edge.child)
    // The person writing in a stopped Fin's own Thread resumes it, as a message from its Apex does.
    const closedAt = edge.closedAt
    const since = closedAt === undefined || this.deps.archived?.(conversation) ? []
      : (this.deps.live.held(conversation)?.requests ?? []).filter((request) => (request.createdAt ?? 0) > closedAt)
    const persons = since.find((request) => !request.actor || request.actor.kind === "person")
    if (persons) {
      this.reopen(edge, "the person")
      return this.resumeFin(conversation, persons.id)
    }
    // One closed as finished is open again for whatever reaches its queue, Mako's own notes too: nothing waits in a
    // closed Fin's queue for someone to open it.
    const reached = closedFinished(edge) ? since.find((request) => request.status !== "canceled") : undefined
    if (reached) return void this.reopen(edge, "a message in its queue")
    this.childMoved(edge, true)
    // A Fin whose turn ended on its harness's background work: that work settling, or the process holding it ending,
    // moves its snapshot, and its end is looked at again.
    const awaiting = this.awaiting.get(edge.child)
    if (awaiting?.work) {
      if (this.deps.live.held(conversation)?.session.status === "running") awaiting.woke = true
      this.checkAwaiting(edge)
    }
    // A message its harness refused at its limit waits to go again: a Fin moves on instead. A continuation scheduled
    // for its cut turn that was dropped leaves it cut: looked at again.
    if (edge.closedAt === undefined) {
      this.limitMove(edge, conversation)
      this.watchCut(conversation)
    }
  }

  // ── AgentOperations ──

  start(caller: AgentCaller, given: AgentsStartInput): Promise<AgentsStartResult> {
    // Why Mako placed a Fin is Mako's own word, never a caller's.
    const input = withoutPlacedBecause(given)
    return input.mode === "wait" ? this.startWaiting(caller, input) : this.admitOnce(caller, input)
  }

  /**
   * One admission per Apex and client key: the record is made before anything is awaited, so a second call with the
   * same key, while the first is still deciding or launching, joins its answer rather than starting again.
   */
  private admitOnce(caller: AgentCaller, input: AgentsStartInput, prepared?: { source: CommittedFinSource; root: string }, rules?: PlacedRules): Promise<AgentsStartResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return Promise.resolve(apex)
    if (prepared) { apex.source = prepared.source; apex.sourceRoot = prepared.root }
    if (rules && apex.away) apex.away.rules = rules
    const op = `start:${apex.session}:${input.clientKey}`
    // A handoff can remove the original edge while the launch journal still belongs to its Thread.
    // The key must never launch a second copy, or reveal the new supervisor's work.
    const store = this.store()!
    const existing = store.edges().byOp(op)
    if (existing ? existing.parent !== apex.thread : !this.starts.has(op) && store.journalPlacement(namedUuid(op)))
      return Promise.resolve({ refused: "conflict", why: "That start already made a Thread. It is no longer yours to start again." })
    const { record, joined } = this.starts.open(op, () => startRecord(op, apex.thread, input.name ?? input.title))
    if (joined && !sameRequirements(record.requires, input.requires))
      return Promise.resolve({ refused: "conflict", why: "This clientKey already names a different start. Use a fresh key for changed evidence." })
    if (joined) return record.answer.then((answer) => ("refused" in answer ? answer : { ...answer, deduped: true as const }))
    record.requires = input.requires
    if (input.touches?.length) record.touches = input.touches
    if (input.workspace?.branch) record.branch = input.workspace.branch
    record.answer = this.admit(apex, input, record).finally(() => this.retire(record))
    return record.answer
  }

  /** A start's record, in place before its first await (`starts`). */
  private record(op: string, thread: string, name?: string): StartRecord {
    return this.starts.open(op, () => startRecord(op, thread, name)).record
  }

  /**
   * Its own settle gives back what it held: its name, its place and its stop. A place given back goes to what waits in
   * the same tick, whichever way the start ended; a record its replacement already took over gives back nothing.
   */
  private retire(record: StartRecord): void {
    if (!this.starts.retire(record)) return
    if (record.launching) void this.drain()
  }

  /** Its Apex stopped it: no edge is written for it from now (`startWanted`), and one written already ends. */
  private cancelRecord(record: StartRecord): void {
    record.cancelled = true
    const edge = this.store()?.edges().byOp(record.op)
    if (edge) void this.end(edge, `${STARTED_IT} stopped it`)
  }

  /**
   * A Thread's Sessions changed: an Apex's `+` made its newest conversation the one that leads, so Mako's check-in
   * ("Waiting for the Shiver") armed on an earlier one ends rather than wake history. The store's open does the same
   * for a check-in a split or an earlier build left (`retireStaleCheckIns`).
   */
  sessionsChanged(thread: string): void {
    const store = this.store()
    if (!store) return
    for (const conversation of this.conversationsOfThread(thread)) {
      const armed = store.armedTurnWaitOf(conversation)
      if (armed?.armedBy === "mako" && !this.showsFins(conversation)) this.turnWaits.cancel(armed.id, "replaced")
    }
  }

  /** Its edge is its entry now, written as its start goes on: the row it was is out of the line, and every Apex behind it hears its place move at once. */
  edgeWritten(): void {
    this.queueRefresh()
  }

  /** How many starts are under way, each holding its name, place and stop until it settles: none once all have. */
  startsUnderWay(): number {
    return this.starts.size
  }

  /**
   * The keys of this conversation's starts refused for overlap lately: the person approved the call that was refused,
   * so its retry under the same key, with `proceed` or `after`, goes without asking them again (`CallThread.startRetries`).
   */
  startRetries(conversation: string): readonly string[] {
    const kept = this.overlapRetries.get(conversation)
    if (!kept) return []
    const since = this.now() - OVERLAP_RETRY_MS
    for (const [key, at] of kept) if (at < since) kept.delete(key)
    if (!kept.size) this.overlapRetries.delete(conversation)
    return [...kept.keys()]
  }

  private keepRetry(apex: Apex, clientKey: string): void {
    if (!apex.conversation) return
    const kept = this.overlapRetries.get(apex.conversation) ?? new Map<string, number>()
    kept.delete(clientKey)
    kept.set(clientKey, this.now())
    while (kept.size > OVERLAP_RETRIES_KEPT) kept.delete(kept.keys().next().value!)
    this.overlapRetries.set(apex.conversation, kept)
  }

  /**
   * Whether an agent's start would edit what another of its Threads edits (`AgentsStartInput.touches`): what its Fins
   * at work or waiting to start said they'd touch, what they changed since they started, and what the caller changed
   * itself (`FinCollisions.writtenBy`). A Fin it starts after, or one whose branch it starts on, doesn't count, nor
   * does any start without `touches` or the person's own. Paths meet repo-relative, in the caller's folder; a path in
   * a Thread's worktree is read as the same path in its main checkout, so Fins in worktrees of their own meet too.
   */
  private startOverlap(apex: Apex, input: AgentsStartInput, op: string): { why: string; files: string[]; with: string[] } | undefined {
    const store = this.store()
    if (!store || apex.away || !input.touches?.length) return undefined
    const folder = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    if (!folder) return undefined
    const worktrees = store.worktrees()
    const inMain = (path: string): string => {
      const tree = worktrees.find((worktree) => within(worktree.path, path))
      return !tree ? path : path === tree.path ? tree.repoRoot : under(tree.repoRoot, insideOf(tree.path, path))
    }
    const root = inMain(folder)
    const relative = (path: string): string | undefined => {
      const main = inMain(path)
      return main === root ? "" : within(root, main) ? insideOf(root, main) : undefined
    }
    const declared = (touches: readonly string[] | undefined): string[] => (touches ?? []).flatMap((touch) => {
      const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
      return path === undefined ? [] : [path]
    })
    const mine = declared(input.touches)
    if (!mine.length) return undefined
    const after = this.afterOf(apex, input.after ?? [], input.requires)
    const sequenced = new Set("refused" in after ? [] : after.flatMap((ref) => [ref.gate?.child ?? ref.child, ref.op].filter((id): id is string => id !== undefined)))
    const named = new Set((input.after ?? []).map(finName))
    const onBranch = new Set([input.workspace?.base, input.workspace?.branch].filter((branch): branch is string => branch !== undefined))
    const mates: OverlapMate[] = []
    const meet = (mate: Omit<OverlapMate, "files">, theirs: readonly string[]) => {
      const files = meetings(mine, theirs)
      if (files.length) mates.push({ ...mate, files })
    }
    const now = this.now()
    let earliest = now - OWN_CHANGES_MS
    for (const edge of store.edges().children(apex.thread)) {
      if (edge.closedAt !== undefined || edge.op === op || sequenced.has(edge.child) || named.has(edge.name)) continue
      const state = this.stateOf(edge)
      if (state.kind !== "starting" && state.kind !== "working" && state.kind !== "blocked" && state.kind !== "queued") continue
      const branch = edge.asked.workspace?.branch ?? worktrees.find((worktree) => worktree.thread === edge.child)?.branch
      if (branch !== undefined && onBranch.has(branch)) continue
      earliest = Math.min(earliest, edge.createdAt)
      const changed = edge.placed ? [] : this.collisions.writtenBy(edge.child, edge.createdAt).flatMap((file) => relative(file) ?? [])
      const said = declared(edge.asked.touches)
      const how = meetings(mine, said).length || !changed.length ? "editing" : "changed"
      meet({ name: edge.name, how, ...(branch !== undefined && { branch }) }, [...said, ...changed])
    }
    const queued = new Set<string>()
    for (const { spawn, queued: waiting } of this.queuedOfApex(apex)) {
      queued.add(spawn.op)
      if (spawn.op === op || store.edges().byOp(spawn.op) || sequenced.has(spawn.op)) continue
      const name = waiting.input.name ?? waiting.input.title
      const branch = waiting.input.workspace?.branch
      if ((name !== undefined && named.has(name)) || (branch !== undefined && onBranch.has(branch))) continue
      meet({ name: name ?? "queued", how: "will edit", ...(branch !== undefined && { branch }) }, declared(waiting.input.touches))
    }
    // Starts deciding or launching beside this one, as an Apex starts its pieces in one turn: no edge or row says them yet.
    for (const other of this.starts.values()) {
      if (other.op === op || other.thread !== apex.thread || !other.touches || queued.has(other.op) || store.edges().byOp(other.op)) continue
      const name = other.name ?? other.asked
      if ((name !== undefined && named.has(name)) || (other.branch !== undefined && onBranch.has(other.branch))) continue
      meet({ name: name ?? "unnamed", how: "will edit", ...(other.branch !== undefined && { branch: other.branch }) }, declared(other.touches))
    }
    const own = this.collisions.writtenBy(apex.thread, earliest).flatMap((file) => relative(file) ?? [])
    meet({ how: "changed" }, own)
    // Another Apex's Fins at work on this device in the same repository: what they said they'd touch, read in their own
    // folder, and what they changed since they started. Their trees don't share a plan with this one, so the refusal
    // names that Apex to ask rather than a Fin to send it to.
    const ownRoot = this.rootOf(apex.thread)
    for (const edge of store.edges().all) {
      if (edge.closedAt !== undefined || this.rootOf(edge.parent) === ownRoot) continue
      const state = this.stateOf(edge)
      if (state.kind !== "starting" && state.kind !== "working" && state.kind !== "blocked" && state.kind !== "queued") continue
      // For a placed/cloud Fin, its parent's local conversation folder identifies which repo checkout it was placed from.
      const theirFolder = edge.placed
        ? (this.conversationOf(edge.parent) ? this.deps.live.session(this.conversationOf(edge.parent)!)?.cwd : undefined)
        : (this.conversationOf(edge.child) ? this.deps.live.session(this.conversationOf(edge.child)!)?.cwd : undefined)
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = (edge.asked.touches ?? []).flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const changed = edge.placed ? [] : this.collisions.writtenBy(edge.child, edge.createdAt).flatMap((file) => relative(file) ?? [])
      const root = this.rootOf(edge.parent)
      const branch = edge.asked.workspace?.branch ?? worktrees.find((worktree) => worktree.thread === edge.child)?.branch
      const how = meetings(mine, said).length || !changed.length ? "editing" : "changed"
      meet({ name: edge.name, how, apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.conversationOf(root) && this.deps.live.session(this.conversationOf(root)!)?.title) ?? "another Thread", handle: this.handleOf(root) }, ...(branch !== undefined && { branch }) }, [...said, ...changed])
    }
    // Cross-Apex queued and in-flight starts in the same repository, so simultaneous fan-outs across Apexes also meet.
    const otherQueued = new Set<string>()
    for (const spawn of store.queuedSpawns()) {
      otherQueued.add(spawn.op)
      if (spawn.op === op || store.edges().byOp(spawn.op) || spawn.tree === ownRoot) continue
      const parsed = parseQueued(spawn)
      if (!parsed || !parsed.input.touches?.length) continue
      const theirFolder = parsed.input.cwd ?? (parsed.lead.conversation ? this.deps.live.session(parsed.lead.conversation)?.cwd : undefined)
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = parsed.input.touches.flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const root = spawn.tree
      const name = parsed.input.name ?? parsed.input.title ?? "queued"
      const branch = parsed.input.workspace?.branch
      meet({ name, how: "will edit", apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.conversationOf(root) && this.deps.live.session(this.conversationOf(root)!)?.title) ?? "another Thread", handle: this.handleOf(root) }, ...(branch !== undefined && { branch }) }, said)
    }
    for (const other of this.starts.values()) {
      if (other.op === op || !other.touches?.length || otherQueued.has(other.op) || store.edges().byOp(other.op)) continue
      const root = this.rootOf(other.thread)
      if (root === ownRoot) continue
      const theirConv = this.conversationOf(other.thread)
      const theirFolder = theirConv ? this.deps.live.session(theirConv)?.cwd : undefined
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = other.touches.flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const name = other.name ?? other.asked ?? "unnamed"
      meet({ name, how: "will edit", apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.conversationOf(root) && this.deps.live.session(this.conversationOf(root)!)?.title) ?? "another Thread", handle: this.handleOf(root) }, ...(other.branch !== undefined && { branch: other.branch }) }, said)
    }
    if (!mates.length) return undefined
    return { why: overlapWhy(mates, input.workspace !== undefined), files: [...new Set(mates.flatMap((mate) => mate.files))], with: mates.map((mate) => (mate.apex ? `apex:${mate.apex.handle}/fin:${mate.name}` : mate.name ? `fin:${mate.name}` : "self")) }
  }

  /** Whether the start `op` is under way: deciding, launching, or taken from its queue row and coming up. */
  startUnderWay(op: string): boolean {
    return this.starts.has(op)
  }

  /** Whether a start under way is still wanted: one its Apex stopped isn't (`mako:live-start` asks before writing its edge). */
  startWanted(op: string): boolean {
    return this.starts.get(op)?.cancelled !== true
  }

  private async startWaiting(caller: AgentCaller, input: AgentsStartInput): Promise<AgentsStartResult> {
    const began = this.now()
    const answer = await this.admitOnce(caller, input)
    if ("refused" in answer) return answer
    const window = Math.max(0, Math.min(input.timeoutMs ?? WAIT_LIMIT_MS, WAIT_LIMIT_MS) - (this.now() - began))
    const waited = answer.child ? await this.hold(answer.child, window) : { outcome: "pending" as const }
    hostLog("agents", "start waited", { child: answer.child ?? answer.name, outcome: waited.outcome, ms: this.now() - began, ...(answer.deduped && { deduped: true }) })
    return { ...answer, waited, next: afterStart(input.wake ?? "decisions", waited) }
  }

  /**
   * A Fin's brief with the Decision Packet of the Fin starting it merged in (goal, decisions, rejected alternatives,
   * patterns, sourceRef), so a sub-Fin keeps what its lead was told; the caller's own conversation is the sourceRef.
   */
  private inheritedBrief(apex: Apex, brief: Brief): Brief {
    const parentEdge = this.store()?.edges().of(apex.thread)
    const session = apex.conversation ? this.deps.live.session(apex.conversation) : undefined
    const defaultSourceRef = session?.harness && session.nativeId
      ? `thread:${session.harness}:${session.nativeId}`
      : apex.thread
    const packet = mergeDecisionPacket(parentEdge?.asked.brief.packet, brief.packet, defaultSourceRef)
    return packet ? { ...brief, packet } : brief
  }

  private async admit(apex: Apex, rawInput: AgentsStartInput, start: StartRecord): Promise<AgentsStartResult> {
    const input: AgentsStartInput = { ...rawInput, brief: this.inheritedBrief(apex, rawInput.brief) }
    const store = this.store()!
    const place = input.place === undefined ? HERE : PlaceSchema.safeParse(input.place).data
    if (input.requires !== undefined) {
      const needs = FinRequirementsSchema.safeParse(input.requires)
      if (!needs.success || needs.data.length + (input.after?.length ?? 0) > AFTER_LIMIT)
        return this.refuse(input.clientKey, "conflict", "Use 1–8 requirements, at most 20 including after. Use full lowercase commit IDs and canonical https://github.com/owner/repo/pull/123 URLs.")
      if (apex.away || place !== HERE) return this.refuse(input.clientKey, "unsupported", "Evidence requires the local host. Start this Fin here with local prerequisites.")
      input.requires = needs.data
    }
    if (!place) return this.refuse(input.clientKey, "place-unavailable", "place is here, device:<name> or cloud.")
    const op = `start:${apex.session}:${input.clientKey}`
    // Asked by a turn answering an API run's message: the start keeps that binding, so it launches bound even after the
    // turn ends.
    const turnBound = this.apiRunOf(apex.thread) ? undefined : this.bindingOf(apex)
    if (turnBound) store.keepApiRun(placingKey(op), turnBound)
    const bounds = touchesRefusal(input)
    if (bounds) return this.refuse(op, "conflict", bounds)
    // A repeat of a start that went ahead answers its Fin, whatever has started since; a refusal is never its key's answer.
    if (!store.edges().byOp(op) && !store.queuedSpawns().some((spawn) => spawn.op === op)) {
      const overlap = this.startOverlap(apex, input, op)
      if (overlap && input.proceed === undefined) {
        this.keepRetry(apex, input.clientKey)
        return this.refuse(op, "overlap", overlap.why)
      }
      if (overlap) hostLog("agents", "start overlap proceed", { op, proceed: input.proceed, files: overlap.files.join(" "), with: overlap.with.join(" ") })
    }
    // No place named and no room here: the first other place the facts say fits takes it (`placeByFacts`), and its
    // answer says where and why. A start that queues, waits on others, or repeats one that went ahead is never moved.
    const fresh = !store.edges().byOp(op) && !store.queuedSpawns().some((spawn) => spawn.op === op)
    const chosen = input.place === undefined && input.queue !== true && !input.after?.length && !input.requires && fresh ? await this.placeByFacts(apex, input) : undefined
    let away = chosen
    if (chosen && "place" in chosen) {
      const placed = await this.admitAway(apex, { ...input, place: chosen.place, placedBecause: chosen.because.slice(0, 300) }, start, chosen.place)
      if (!("refused" in placed)) return { ...placed, placedBecause: chosen.because }
      // A place Mako chose that can't take this project is a fact for the answer, never the answer: the caller named no
      // place, so a refusal that says "leave place out" would send it round in a circle.
      if (placed.refused !== "place-unavailable") return placed
      away = { facts: `${chosen.place === "cloud" ? "cloud" : chosen.place.slice("device:".length)}: ${placed.why}` }
    }
    if (away && "facts" in away) start.facts = away.facts
    if (place !== HERE) return this.admitAway(apex, input, start, place)
    const kept = store.edges().byOp(op)
    if (kept) return this.started(kept, apex, true)
    const waitingStart = store.queuedSpawns().find(spawn => spawn.op === op)
    if (waitingStart) {
      if (!sameRequirements(parseQueued(waitingStart)?.input.requires, input.requires))
        return this.refuse(op, "conflict", "This clientKey already names a different start. Stop the queued Fin and use a fresh key to change its requirements.")
      return this.queuedAnswer(op, apex, true)
    }
    const policy = this.deps.finPolicy?.()
    const followed = input.rule === undefined ? undefined : policy?.rules[input.rule - 1]
    if (input.rule !== undefined && !followed)
      return this.refuse(op, "unknown-rule", policy?.rules.length
        ? `The person has ${policy.rules.length} rule${policy.rules.length === 1 ? "" : "s"}, so there's no rule ${input.rule}: ${policy.rules.map((rule, index) => `${index + 1}. ${rule.when}`).join(" ")}`
        : "The person has no rules for Fins: leave rule out.")
    const byRole = followed || input.harness !== undefined || input.model !== undefined ? undefined : this.roleRuleOf(apex, input.role, policy)
    const otherwise = !followed && !byRole && input.harness === undefined && input.model === undefined ? policy?.otherwise : undefined
    const ruled: Ruled | undefined = followed
      ? { target: followed.target, who: `Your rule ${input.rule}`, rule: { n: input.rule!, when: followed.when } }
      : byRole
        ? { target: byRole.rule.target, who: byRole.n ? `Your rule ${byRole.n}` : `Your rule for ${input.role} Fins`, rule: { ...(byRole.n && { n: byRole.n }), when: byRole.rule.when } }
        : otherwise ? { target: otherwise, who: "Your choice for work no rule fits", rule: { when: "No rule fit" } } : undefined
    let asked = input.harness ?? ruled?.target.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    // On a cloud machine only a harness that runs in the cloud is here (`harnesses`): one named is refused with why, and
    // one only inherited (its Apex's own) goes to the nearest that runs here.
    const keeps = asked && !this.deps.harnesses().includes(asked) ? this.cloudKept(asked) : undefined
    let cloudNote: string | undefined
    if (keeps && asked) {
      const nearest = await this.nearestCloud(asked)
      if (input.harness !== undefined || followed || byRole || !nearest) return this.refuse(op, "unknown-harness", this.cloudWords(asked, keeps, nearest, `${this.deps.harnessLabel(asked)} on one of their devices (place: device:<name>)`))
      cloudNote = `${cloudUnavailableLine(this.deps.harnessLabel(asked))}, so it runs on ${this.deps.harnessLabel(nearest)}, the person's next harness that does.`
      asked = nearest
    }
    if (!asked || !this.deps.harnesses().includes(asked))
      return this.refuse(op, "unknown-harness", `No harness named ${asked ?? "(none)"} runs here: ${this.deps.harnesses().join(", ")}.`)
    const own = this.tierOf(apex)
    const allowed = childAccess(own, input.access)
    if (!allowed) return this.refuse(op, "access", `A ${FIN_WORD} runs at most at its lead's access: this Thread is on ${own}, so ${input.access} is refused.`)
    const fit = await this.fitAccess(apex, asked, allowed, own, input, ruled)
    if ("refused" in fit) return this.refuse(op, "access", fit.refused)
    // A Fin starts where it was asked, its account at its limit or not: Mako never moves work by itself. One on an
    // account that's out waits for the reset in its tree's notice, where the person's click takes it elsewhere.
    const harness = fit.harness
    const fitted = fit
    const held = await this.heldStart(harness)
    const mode = childMode(this.deps.modes(harness), fitted.tier)
    if (!mode) return this.refuse(op, "access", `${this.deps.harnessLabel(harness)} runs on ${offered(this.deps.modes(harness))}, each above ${fitted.tier}, the most this ${FIN_WORD} may have. Start it on another harness.`)
    const tier = mode.tier
    const decided: Tuned | { refused: string } = await this.tuningOf(apex, harness, input, ruled)
    if ("refused" in decided) return this.refuse(op, "unknown-model", decided.refused)
    const note = [cloudNote, fitted.note, held, decided.note].filter(Boolean).join(" ")
    const tuned: Tuned = {
      ...decided,
      ...(note && { note }),
      ...(ruled && { rule: ruled.rule }),
    }
    const attached = this.threadRefs(apex, input.context)
    if ("refused" in attached) return this.refuse(op, attached.refused, attached.why)
    const tree = this.rootOf(apex.thread)
    if ((input.after?.length ?? 0) > AFTER_LIMIT)
      return this.refuse(op, "conflict", `A start waits on at most ${AFTER_LIMIT} ${FIN_WORD}s; it names ${input.after!.length}. Name the last of a chain instead of each one.`)
    // What it starts after is read as the call made it; one of those that ends meanwhile is the queue's to tell (`tellHeld`).
    const after = this.afterOf(apex, input.after ?? [], input.requires)
    if ("refused" in after) return this.refuse(op, after.refused, after.why)
    await Promise.all([this.readMac(), this.observe(), this.reconcilePlaced(this.placedUnder(tree)), this.starts.recovery])
    // From here to its place or its queue row nothing is awaited: every budget is checked and taken in one step, so two
    // starts deciding together never both take the last of one.
    if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    // A queued spawn is one the tree has started (`treeCounts`): once the budget would refuse it, it never waits.
    const counts = this.treeCounts(tree)
    const rate = this.rateRefusal(counts)
    if (rate) {
      const queued = store.queuedSpawns().filter((spawn) => spawn.tree === tree && !store.edges().byOp(spawn.op)).length
      return this.refuse(op, "budget", `${rate}${queued ? ` ${queued} of those still wait to start.` : ""}`)
    }
    // It waits only as its Apex asked: for the Fins it starts after, or with `queue` for a place, behind every spawn that waits for one already.
    const where = placeOf(input.place)
    const working = this.working(where)
    const full = this.full(where, 0, tree)
    const waiting = this.waitingForRoom(where)
    const why = after.length ? undefined : counts.running >= this.budget.running ? "tree-running" : full || waiting > 0 ? "place-full" : undefined
    if (why && !input.queue)
      return this.refuse(op, "budget", why === "tree-running"
        ? `This tree runs ${counts.running} ${FIN_WORD}s at once, its running limit of ${this.budget.running}; it frees when one ends. Pass queue: true to start it then.`
        : `${capitalized(full ?? `${working} ${FIN_WORD}s are at work here`)}.${waitingAhead(waiting)}${start.facts ? ` No other place fits it now: ${start.facts}.` : this.elsewhere(where)} Pass queue: true to start it when one ends, or after: to start it after one of yours.`)
    if (why || after.length) {
      const record: QueuedStart = { lead: apex, input, tier, harness, tuned, ...(why && { why }), ...(after.length && { after }) }
      if (input.requires) {
        const stand = this.afterStand(record)
        if (stand.refused || stand.held) return this.refuse(op, "conflict", stand.refused ?? "The prerequisite stopped or failed. Review its result and start again.")
      }
      this.changeQueue((held) => held.queueSpawn({ op, tree, record: JSON.stringify(record), at: this.now() }))
      hostLog("agents", "start queued", { op, ...(why && { why }), ...(after.length && { after: after.map((ref) => ref.name).join(" ") }), running: counts.running, budget: this.budget.running, working, place: where })
      if (input.requires?.some(need => need.kind === "merge")) this.pulls.refresh()
      const answer = this.queuedAnswer(op, apex, false)
      // Its queue row stands for it now: the drain that takes the row makes it a record of its own.
      this.retire(start)
      void this.drain()
      return answer
    }
    // Its place, and its share of the tree's budgets, are its record's from the step that found them free.
    start.launching = { where, tree }
    return this.launch(op, { lead: apex, input, tier, harness, tuned }, start)
  }

  /**
   * A start for another place (`place: device:<name>`): the name resolved among the account's devices and that device
   * asked what it offers, then admitted against that place's room and this tree's budgets as any start is, and
   * placed there (`launchAway`). What the Fin runs on is its device's to decide, from its own catalog and accounts:
   * only what its Apex asked, and the most it may have, go with it.
   */
  private async admitAway(apex: Apex, input: AgentsStartInput, start: StartRecord, place: string): Promise<AgentsStartResult> {
    const noted: StartNote = {}
    const answer = await this.admitAwayNoted(apex, input, start, place, noted)
    return noted.note && !("refused" in answer) ? { ...answer, note: [answer.note, noted.note].filter(Boolean).join(" ") } : answer
  }

  private async admitAwayNoted(apex: Apex, input: AgentsStartInput, start: StartRecord, place: string, noted: StartNote): Promise<AgentsStartResult> {
    const store = this.store()!
    const op = `start:${apex.session}:${input.clientKey}`
    const kept = store.edges().byOp(op)
    if (kept) return this.started(kept, apex, true)
    const held = this.queuedAway(op)
    if (held?.away?.stop)
      return this.refuse(op, "conflict", `It was stopped, and the stop waits for ${placeName(held.away.target)} to answer. Start it again under another clientKey if it should run.`)
    if (store.queuedSpawns().some((spawn) => spawn.op === op)) return this.queuedAnswer(op, apex, true)
    const places = this.places
    if (!places || apex.away)
      return this.refuse(op, "place-unavailable", `This device reaches no other place of the person's now (it isn't signed in to Mako), so a ${FIN_WORD} starts here only. Leave place out.`)
    // The cloud is a place only once its starts are open (`AgentsDeps.cloudFins`); until then it's refused as it always was.
    const cloud = place === "cloud" ? this.deps.cloudFins : undefined
    if (place === "cloud" && !cloud)
      return this.refuse(op, "place-unavailable", `A ${FIN_WORD} can't be placed in the cloud yet: name one of the person's devices with device:<name>, or leave place out to start it here.`)
    if (input.context?.length)
      return this.refuse(op, "conflict", `A Thread can't be attached to a ${FIN_WORD} on another device yet: its transcript is on this one. Put what it needs in the brief, or leave place out.`)
    // A cloud Fin's Thread is fixed by its op, so every repeat of the start reaches the one Thread.
    const resolved: ResolvedPlace = cloud ? { kind: "away", target: { kind: "cloud", thread: await cloudFinThread(op) }, where: "cloud" } : await places.resolve(place)
    if ("refused" in resolved) return this.refuse(op, resolved.refused, resolved.why)
    if (resolved.kind === "here") {
      const here = { ...input }
      delete here.place
      return this.admit(apex, here, start)
    }
    const { target, where } = resolved
    // An API run's tree goes only where its key allows, and to a device only while it accepts API runs.
    const unreachable = await this.apiRunRefusalFor(store.apiRun(placingKey(op)) ?? this.bindingOf(apex), target)
    if (unreachable) return this.refuse(op, "place-unavailable", `${unreachable} Leave place out to start it here.`)
    const name = placeName(target)
    const offers = cloud ? { harnesses: await cloud.harnesses() } : await places.capabilities(target, where)
    if ("refused" in offers) return this.refuse(op, offers.refused, offers.why)
    const policy = this.deps.finPolicy?.()
    const followed = input.rule === undefined ? undefined : policy?.rules[input.rule - 1]
    if (input.rule !== undefined && !followed)
      return this.refuse(op, "unknown-rule", policy?.rules.length ? `The person has ${policy.rules.length} rule${policy.rules.length === 1 ? "" : "s"}, so there's no rule ${input.rule}.` : "The person has no rules for Fins: leave rule out.")
    const byRole = followed || input.harness !== undefined || input.model !== undefined ? undefined : this.roleRuleOf(apex, input.role, policy)
    const otherwise = !followed && !byRole && input.harness === undefined && input.model === undefined ? policy?.otherwise : undefined
    const ruled = followed?.target ?? byRole?.rule.target ?? otherwise
    const wanted = input.harness ?? ruled?.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    let harness = wanted
    // The cloud takes only a harness that runs there (`HarnessDefinition.cloud`): one named for it, by the Apex or the
    // person's rule, is refused with why and the nearest that runs there; one the start only inherited goes to that one.
    const keeps = target.kind === "cloud" && wanted ? this.cloudKept(wanted) : undefined
    if (keeps && wanted) {
      const nearest = await this.nearestCloud(wanted, offers.harnesses)
      if (input.harness !== undefined || followed || byRole || !nearest) return this.refuse(op, "place-unavailable", this.cloudWords(wanted, keeps, nearest))
      harness = nearest
      noted.note = `${cloudUnavailableLine(this.deps.harnessLabel(wanted))}, so it runs on ${this.deps.harnessLabel(nearest)}, the person's next harness that does.`
      hostLog("agents", "a cloud Fin's harness doesn't run in the cloud; it starts on the next that does", { op, from: wanted, to: nearest })
    }
    if (!harness || !offers.harnesses.includes(harness))
      return this.refuse(op, "unknown-harness", `${name} runs no harness named ${harness ?? "(none)"}: it has ${offers.harnesses.join(", ") || "none"}.`)
    const own = this.tierOf(apex)
    const tier = childAccess(own, input.access)
    if (!tier) return this.refuse(op, "access", `A ${FIN_WORD} runs at most at its lead's access: this Thread is on ${own}, so ${input.access} is refused.`)
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const remote = cwd ? await this.deps.remoteOf?.(cwd).catch(() => undefined) : undefined
    // A cloud start's checkout is its source's, read below. On a device, a project folder of several repositories has no
    // origin of its own: the device works in its own folder of the same project, or clones each repository into a new
    // one, as a new Thread started there from this folder does (`PlacedCheckouts.findSameProject`).
    const away = !remote && !cloud ? await this.awayCheckout(name, cwd, "projectCheckout" in offers && offers.projectCheckout === 1) : undefined
    if (away && "refused" in away) return this.refuse(op, "place-unavailable", away.refused)
    const tree = this.rootOf(apex.thread)
    if ((input.after?.length ?? 0) > AFTER_LIMIT)
      return this.refuse(op, "conflict", `A start waits on at most ${AFTER_LIMIT} ${FIN_WORD}s; it names ${input.after!.length}. Name the last of a chain instead of each one.`)
    const after = this.afterOf(apex, input.after ?? [])
    if ("refused" in after) return this.refuse(op, after.refused, after.why)
    // What this tree's Fins on other devices are doing is asked of them first, so work this device didn't send them counts.
    await Promise.all([this.reconcilePlaced(this.placedUnder(tree)), this.starts.recovery])
    // From here to its place or its queue row nothing is awaited, as for a start here.
    if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    const counts = this.treeCounts(tree)
    const rate = this.rateRefusal(counts)
    if (rate) return this.refuse(op, "budget", rate)
    const full = this.full(where)
    const waiting = this.waitingForRoom(where)
    const why = after.length ? undefined : counts.running >= this.budget.running ? "tree-running" : full || waiting > 0 ? "place-full" : undefined
    if (why && !input.queue)
      return this.refuse(op, "budget", why === "tree-running"
        ? `This tree runs ${counts.running} ${FIN_WORD}s at once, its running limit of ${this.budget.running}; it frees when one ends. Pass queue: true to start it then.`
        : `${capitalized(full ?? `${name} has ${FIN_WORD}s waiting for room`)}.${waitingAhead(waiting)}${this.elsewhere(where)} Pass queue: true to start it when ${name} has room, or leave place out to start it here.`)
    // Its place by the device's own name, so every start there is counted under one key.
    const ruledReasoning = ruled?.settings?.options?.effort ?? ruled?.settings?.options?.reasoning
    const reasoningWord = ruledReasoning !== undefined && ruledReasoning !== true && ruledReasoning !== false ? String(ruledReasoning) : undefined
    const ruledFast = ruled?.settings?.options?.fast
    const asked: AgentsStartInput = {
      ...input,
      place: where,
      harness,
      ...(input.model === undefined && ruled?.settings?.model && harness === ruled.harness && { model: ruled.settings.model }),
      ...(input.reasoning === undefined && reasoningWord && harness === ruled?.harness && { reasoning: reasoningWord }),
      ...(input.fast === undefined && (ruledFast === true || ruledFast === "true") && harness === ruled?.harness && { fast: true }),
    }
    // A harness switched for the cloud keeps no model of the one it left.
    if (harness !== wanted) delete asked.model
    // A cloud start launches its folder's committed, pushed source, under one launch digest its every repeat sends.
    let cloudAway: CloudAway | undefined
    if (cloud && target.kind === "cloud") {
      // Its source is its folder's: an Apex with none has nothing to start from, and is told so rather than of an "undefined".
      if (!cwd) return this.refuse(op, "place-unavailable", `A ${FIN_WORD} in the cloud starts from its project's committed, pushed source, and this Thread has no folder to take it from. Pass cwd, or leave place out to start it here.`)
      const folder = cwd
      const made = await this.cloudAway(op, apex, asked, tier, harness, target.thread, folder).catch((error) => ({ refused: errorMessage({ error }) }))
      const { branch, base } = asked.workspace ?? {}
      if ("refused" in made)
        return this.refuse(op, "place-unavailable", branch
          ? `A ${FIN_WORD} in the cloud on the branch ${branch} starts from that branch's pushed tip in each repository of ${folder}, and it has none: ${made.refused}. Push ${branch} in each, with anything uncommitted or unpushed on it here, or leave place out to start it here.`
          : base
            ? `A ${FIN_WORD} in the cloud from the base ${base} starts from the pushed tip of the branch ${baseBranch(base)} in each repository of ${folder}, and it has none: ${made.refused}. Its machine clones a branch, so a tag or a commit can't be its base: name a branch pushed in each repository, push what ${baseBranch(base)} has here, or leave place out to start it here.`
            : `A ${FIN_WORD} in the cloud starts from this project's committed, pushed source, and ${folder} isn't one: ${made.refused}. Commit and push it, pass workspace with a branch pushed in each repository, or leave place out to start it here.`)
      cloudAway = made
    }
    const origin = remote ?? cloudAway?.repository.url
    const project = away?.project
    if (!origin && !project) return this.refuse(op, "place-unavailable", `A ${FIN_WORD} on ${name} works in its own checkout of this Thread's project, and this Thread's folder has nothing ${name} can clone.`)
    const record: QueuedStart = { lead: apex, input: asked, tier, harness, away: { target, ...(origin ? { remote: origin } : { project }), ...(cloudAway && { cloud: cloudAway }) }, ...(why && { why }), ...(after.length && { after }) }
    // Recorded before anything goes to the other device: a host that dies with the call on its way finds the start
    // here and asks again under the same op, so a Fin started there is never left without its Apex's record of it.
    this.changeQueue((held) => held.queueSpawn({ op, tree, record: JSON.stringify(record), at: this.now(), away: true }))
    if (why || after.length) {
      hostLog("agents", "start queued", { op, ...(why && { why }), running: counts.running, budget: this.budget.running, place: where })
      const answer = this.queuedAnswer(op, apex, false)
      this.retire(start)
      void this.drain()
      return answer
    }
    start.launching = { where, tree }
    const answer = await this.launch(op, record, start)
    // Its Apex stopped it meanwhile: its record is the stop's now, settled once that device answers (`cancelAway`).
    if (start.cancelled || this.queuedAway(op)?.away?.stop) {
      this.lostPlacings.delete(op)
      return "refused" in answer ? answer : this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    // No answer came, so whether it started there isn't known: its record stays, and it's asked again once that device answers.
    if ("refused" in answer && this.lostPlacings.delete(op))
      return { ...this.queuedAnswer(op, apex, false), why: `${name} didn't answer, so whether it started there isn't known. It's asked again under the same key once ${name} answers, and never started twice; agents_list shows it.` }
    this.changeQueue((held) => held.unqueueSpawn(op))
    return answer
  }

  /**
   * What a Fin placed on device `name` from `cwd`, a folder with no origin, works in there: a project folder's members,
   * for that device's own folder of the project or one it clones; or why it has nothing to clone, in the words a new
   * Thread's picker says it (`unclonableLine`), never as though the device were away.
   */
  private async awayCheckout(name: string, cwd: string | undefined, takesProjects: boolean): Promise<{ project: PlaceProject } | { refused: string }> {
    const leave = "or leave place out to start it here."
    if (!cwd) return { refused: `A ${FIN_WORD} on ${name} works in its own folder of this Thread's project, and this Thread has no folder. Pass cwd, ${leave}` }
    const source: FolderSource = await this.deps.folderSource?.(cwd).catch(() => undefined) ?? { kind: "none", why: "no-remote" }
    const members = cloneableMembers(source)
    if (source.kind === "project" && members) {
      if (!takesProjects) return { refused: `${name} needs Mako's update before a ${FIN_WORD} there can work in a project folder of several repositories (${cwd}). Update Mako on ${name}, pass cwd naming one repository of it, ${leave}` }
      const identity = await this.deps.projectIdentity?.(cwd).catch(() => undefined)
      return { project: { name: source.name, members, ...(identity && { identity }) } }
    }
    const line = unclonableLine(name, source) ?? `${name} doesn't have this project yet, and ${cwd} has no remote ${name} can clone.`
    const fix = source.kind === "none" && source.why === "not-git" ? `Pass cwd naming a repository or a project folder, ${leave}`
      : source.kind === "none" && source.why === "too-many" ? `Pass cwd naming one repository of it, ${leave}`
      : `Give ${source.kind === "project" ? "each" : "it"} a remote ${name} can clone, ${leave}`
    return { refused: `${line} ${fix}` }
  }

  /**
   * Places a Fin on another device: one call there, settled by its op, carrying what its Apex asked, the most it may
   * have, the remote its checkout is of, and this Apex as its parent. That device starts it as it starts its own and
   * writes its edge; this one keeps where it put it (`ThreadParent.placed`), so its notices are taken and this Apex's
   * operations on it are routed there. A call whose answer was lost isn't sent again here: the same clientKey asks
   * again, and the device answers the Fin it started.
   */
  private async launchAway(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult> {
    const store = this.store()!
    const { lead: apex, input, tier, harness } = queued
    const { target, remote, project } = queued.away!
    const began = performance.now()
    // A cloud machine has no device of its own: the account relays its starts, and says where they came from itself.
    const self = this.places?.relays() ? "" : await this.places?.self()
    if (!this.places || self === undefined) return this.refuse(op, "place-unavailable", `This device isn't signed in to Mako now, so it can't reach ${placeName(target)}.`)
    const others = [...this.starts.values()].flatMap((other) => (other !== start && other.thread === apex.thread && other.name ? [other.name] : []))
    const name = uniqueName(input.name ?? input.title ?? input.brief.objective, new Set([...store.edges().children(apex.thread).map((edge) => edge.name), ...others]))
    start.name = name
    if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    // A cloud start is reserved, then made into its cloud Thread on its own machine, before it's placed there.
    const cloudAway = queued.away!.cloud
    let folder: string | undefined
    if (cloudAway) {
      // Sent from its first call to the account: from here a reservation may exist, so a stop must ask the account.
      this.keepAway(op, (away) => ({ ...away, sent: away.sent ?? this.now() }))
      // The account holds the Apex it's placed under to a Thread this device lists: a Fin's lead listed inside its own
      // lead's Thread has no row of its own there, so the Thread whose row it is stands for it.
      const made = await this.makeCloud(op, cloudAway, harness, this.listedThreadOf(apex.thread))
      if (!("folder" in made)) return made
      folder = made.folder
      if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    // Written before the call leaves: from here whether a Fin runs there is that device's to say, so a stop asks it.
    this.keepAway(op, (away) => ({ ...away, sent: away.sent ?? this.now() }))
    this.forget(apex.thread)
    const placed = await this.places.place(target, {
      version: ORCHESTRATION_VERSION,
      op,
      clientKey: input.clientKey,
      parent: { device: self, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.tierOf(apex), ...(this.deps.tree?.open() && { records: true as const }) },
      brief: input.brief,
      name,
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness,
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access: tier,
      // A cloud Fin works in its machine's clone, at its committed source, verified there before its brief.
      workspace: cloudAway && folder ? { folder, source: cloudAway.source } : { ...(remote ? { remote } : { project }), ...(input.workspace?.branch && { branch: input.workspace.branch }), ...(input.workspace?.base && { base: input.workspace.base }) },
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      ...this.rulesToPlace(apex.thread),
      // The person's own instruction files go only to a cloud Fin's machine, and only once they said so.
      ...cloudAway && await this.homeToPlace(),
      // An API run's tree stays bound wherever its Fins run: the place keeps it for this Fin and every Fin under it.
      ...this.boundToPlace(apex, op),
      // Its lead's model, which a Fin on its harness that names none runs on there as it would here.
      ...this.leadToPlace(apex),
    })
    if ("lost" in placed) {
      // Asked again only once that device answers what it offers: until then nothing is known of it.
      this.places.forget(input.place ?? "")
      this.lostPlacings.add(op)
      return this.refuse(op, "unavailable", `${placeName(target)} didn't answer the start: ${placed.lost}`)
    }
    if ("refused" in placed) {
      // Full by its own count, whatever it last said: nothing more goes there until it says it has room.
      if (placed.refused === "budget") this.places.filled(input.place ?? "")
      return this.refuse(op, placed.refused, placed.why)
    }
    // Stopped while its start was on its way: no edge is written for it here, and the stop kept with its record ends
    // the Fin there (`cancelAway`).
    if (start.cancelled || this.queuedAway(op)?.away?.stop) {
      void this.cancelAway(op)
      return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    const edge = this.keepPlacedEdge(op, queued, placed)
    this.places.took(input.place ?? "")
    hostLog("agents", "start placed", { op, child: edge.child, place: input.place ?? "", harness: placed.harness, access: placed.access, ms: Math.round(performance.now() - began), ...(placed.deduped && { deduped: true }) })
    this.childMoved(edge, false)
    return this.started(store.edges().of(edge.child) ?? edge, apex, false)
  }

  /**
   * A cloud start's account steps, each settled there by the start's op, so a repeat after a lost answer is the same
   * step, never a second reservation, Thread or machine: reserved, then made into its cloud Thread on its own machine,
   * whose folder its committed source is prepared in. A lost answer keeps the start's row, asked again under its op.
   */
  /** `apex`: the Apex's Thread, which the account keeps for the Fin's machine, so a grant for the Apex serves its Fin there. */
  private async makeCloud(op: string, away: CloudAway, harness: string, apex: string): Promise<AgentsStartResult | { folder: string }> {
    const cloud = this.deps.cloudFins
    if (!cloud) return this.refuse(op, "place-unavailable", `${upper(FIN_WORD)}s don't start in the cloud from this device now. Leave place out to start it here.`)
    const lost = (step: string, why: string) => {
      this.lostPlacings.add(op)
      return this.refuse(op, "unavailable", `The account didn't answer the cloud start's ${step}: ${why}`)
    }
    let reserved: CloudFinAnswer
    try {
      reserved = await cloud.reserve(away.start)
    } catch (error) {
      return lost("reservation", errorMessage({ error }))
    }
    if (!reserved.ok) return this.refuse(op, cloudRefusal(reserved.reason), cloudWords(reserved.reason))
    // A cloud from before project folders makes nothing for one: its reservation is given back, and the start refused.
    if (away.at && !reserved.limits.folders) {
      await cloud.cancel(away.start).catch((error) => hostWarn("agents", "a cloud start's reservation wasn't given back; it ends with its lease", { op, error: errorMessage({ error }) }))
      return this.refuse(op, "place-unavailable", `Mako's cloud doesn't start a ${FIN_WORD} from a folder of several repositories yet. ${oneRepository(away.source)}`)
    }
    let made: CloudFinPlaced
    try {
      made = await cloud.start({ ...away.start, repository: away.repository, harness, ...(reserved.limits.apexes && { apex }), ...(away.at && { folder: away.at }) })
    } catch (error) {
      return lost("start", errorMessage({ error }))
    }
    if (!made.ok) return this.refuse(op, cloudRefusal(made.reason), made.detail)
    if (away.at && made.folder !== away.at) return this.refuse(op, "unavailable", `The cloud made its machine's checkout at ${made.folder}, not at ${away.at}, so its project's repositories can't be placed beside it.`)
    const folder = made.folder
    this.keepAway(op, (kept) => (kept.cloud ? { ...kept, cloud: { ...kept.cloud, folder } } : kept))
    return { folder }
  }

  /**
   * This device's record of a Fin its Apex placed elsewhere, from that place's answer: at work from its brief until
   * its device says how it went. `closed` when its Apex stopped it before that answer came.
   */
  private keepPlacedEdge(op: string, queued: QueuedStart, placed: AgentsPlaced, closed?: { at: number; why: string }): ThreadParent {
    const { lead: apex, input } = queued
    const session = SessionIdSchema.parse(apex.session)
    return this.store()!.keepEdge({
      child: ThreadIdSchema.parse(placed.child),
      parent: ThreadIdSchema.parse(apex.thread),
      parentSession: session,
      name: placed.name,
      role: input.role ?? "worker",
      origin: "started",
      asked: {
        brief: input.brief,
        harness: placed.harness,
        ...(input.model && { model: input.model }),
        ...(input.reasoning && { reasoning: input.reasoning }),
        ...(input.fast !== undefined && { fast: input.fast }),
        ...(input.rule !== undefined && { rule: input.rule }),
        access: placed.access,
        ...(input.place && { place: input.place }),
        ...(input.workspace && { workspace: input.workspace }),
        ...(input.mode && { mode: input.mode }),
        ...(input.wake && { wake: input.wake }),
        ...(input.touches?.length && { touches: input.touches }),
        ...(input.proceed && { proceed: input.proceed }),
        ...(input.placedBecause && { placedBecause: input.placedBecause }),
      },
      op,
      startedBy: { kind: "agent", session },
      createdAt: this.now(),
      ...(placed.note && { tuned: { source: "asked" as const, note: placed.note.slice(0, 2_000) } }),
      placed: {
        target: queued.away!.target,
        ...(placed.session && { session: placed.session }),
        ...(placed.conversation && { conversation: placed.conversation }),
        working: !closed && placed.state !== "ended",
        epoch: 1,
        // What it runs on there, as its place said: its roster and an API run's Fin say it as one started here does.
        ...(placed.model && { model: placed.model }),
        ...(placed.words && { runsOn: placed.words }),
      },
      ...(closed && { closedAt: closed.at, closedReason: stopReason(closed.why) }),
    })
  }

  /**
   * A cloud start's own record: its folder's committed source (`CloudFins.capture`), the repository its machine clones,
   * and the start the account knows it by, its launch digest covering everything it launches.
   */
  private async cloudAway(op: string, apex: Apex, input: AgentsStartInput, tier: AccessTier, harness: string, thread: string, folder: string): Promise<CloudAway> {
    const workspace = input.workspace
    const source = await this.deps.cloudFins!.capture(folder, workspace?.branch ? { branch: workspace.branch } : workspace?.base ? { base: workspace.base } : undefined)
    // A project folder's: its machine makes this folder's own path, with each repository at its place in it.
    let base = folder
    while (base.length > 1 && base.endsWith("/")) base = base.slice(0, -1)
    const at = source.project ? `${base}/${source.project.path}` : undefined
    if (at && !CloudFinFolderSchema.safeParse(at).success)
      throw new Error(`a cloud machine makes a folder of several repositories at its own path, which must be under /Users or /home. ${oneRepository(source)}`)
    const inputSha256 = await cloudFinInputSha256({
      version: ORCHESTRATION_VERSION,
      op,
      parentThread: apex.thread,
      brief: input.brief,
      ...(input.name && { name: input.name }),
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness,
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access: tier,
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      source: source.sha256,
      ...(at && { folder: at }),
    })
    return { start: CloudFinStartSchema.parse({ op, inputSha256, thread }), repository: source.repository, source, ...(at && { at }) }
  }

  /** A start queued for another place, by its op, as its row stands now. */
  private queuedAway(op: string): QueuedStart | undefined {
    const spawn = this.store()?.queuedSpawns().find((each) => each.away && each.op === op)
    const queued = spawn && parseQueued(spawn)
    return queued?.away ? queued : undefined
  }

  /** Rewrites what a queued start for another place keeps of that place (`QueuedStart.away`), in its row as it stands now. */
  private keepAway(op: string, change: (away: NonNullable<QueuedStart["away"]>) => NonNullable<QueuedStart["away"]>): void {
    const queued = this.queuedAway(op)
    if (!queued?.away) return
    const away = change(queued.away)
    this.changeQueue((held) => held.keepQueuedSpawn(op, JSON.stringify({ ...queued, away } satisfies QueuedStart)))
  }

  /**
   * Stops a start that has no Fin on this device yet: one under way, or its queue row. A start for another place that
   * already left for it may have made a Fin there, whatever became of its answer, so its stop is kept with its row
   * and sent to that place (`cancelAway`). True once the start is known not to run; else why that isn't known yet.
   */
  private async stopUnstarted(op: string, under: StartRecord | undefined, why: string): Promise<true | string> {
    // One under way writes no edge, or ends at once if it wrote one: a stop is never undone by its start.
    if (under) this.cancelRecord(under)
    const away = this.queuedAway(op)?.away
    if (away && (away.sent !== undefined || away.stop)) {
      if (!away.stop) this.keepAway(op, (kept) => ({ ...kept, stop: { at: this.now(), why: why.slice(0, 2_000) } }))
      hostLog("agents", "stop kept", { op, place: placeName(away.target), ...(under && { underWay: true }) })
      const outcome = await this.cancelAway(op)
      return "pending" in outcome ? outcome.pending : true
    }
    // Its Apex's conversations hear it go, and every other Apex's held Fins move up the line.
    this.changeQueue((held) => held.unqueueSpawn(op))
    hostLog("agents", "end", { op, outcome: "stopped", queued: true, ...(under && { underWay: true }) })
    return true
  }

  /**
   * A kept stop, sent to its place: one call at a time for a start. Whoever asks while one is on its way asks again
   * if it ends without that place's answer, since the place may have come back since that call left.
   */
  private sendStop(op: string, send: () => Promise<StopOutcome>): Promise<StopOutcome> {
    const running = this.stopping.get(op)
    if (running) return running.then((outcome) => ("pending" in outcome && !this.stopped ? this.sendStop(op, send) : outcome))
    const run = send().finally(() => this.stopping.delete(op))
    this.stopping.set(op, run)
    return run
  }

  /** The stop of a placed start, sent to its place (`sendCancel`). */
  private cancelAway(op: string): Promise<StopOutcome> {
    return this.sendStop(op, () => this.sendCancel(op))
  }

  /**
   * A placed start its Apex stopped while how it went wasn't known (`mako:agents-cancel`). Its place ends the Fin if
   * the start made one, and keeps the stop if it didn't, so the start never runs there; only that answer retires the
   * start's record here. A place that can't be reached leaves the record and its stop, to be sent again
   * (`retryStops`).
   */
  private async sendCancel(op: string): Promise<StopOutcome> {
    const store = this.store()!
    const queued = this.queuedAway(op)
    const stop = queued?.away?.stop
    // Settled already: its record went with its place's answer.
    if (!queued?.away || !stop) return { stopped: true }
    const { lead: apex, away } = queued
    const name = placeName(away.target)
    const fin = queued.input.name ?? queued.input.title ?? "it"
    const kept = (why: string) => ({ pending: `${name} can't be reached now, so whether ${fin} started there isn't known and it isn't stopped yet. The stop is kept: it goes once ${name} answers, and a start that arrives after it won't run. ${why}` })
    // A cloud start is the account's first: a reservation it closes before any machine was made ran nothing, and its
    // stop is settled; one made into a machine is stopped there too, as a device's is.
    if (away.cloud) {
      const cancelled = await this.deps.cloudFins?.cancel(away.cloud.start).catch((error) => ({ error: errorMessage({ error }) }))
      if (!cancelled || "error" in cancelled) return kept(`The account didn't answer the stop${cancelled && "error" in cancelled ? `: ${cancelled.error}` : ""}.`)
      if (cancelled.ok && cancelled.reservation.phase === "cancelled") {
        this.changeQueue((held) => held.unqueueSpawn(op))
        this.lostPlacings.delete(op)
        hostLog("agents", "end", { op, outcome: "stopped", place: name, started: false })
        this.forget(apex.thread)
        void this.drain()
        return { stopped: true }
      }
    }
    const self = this.places?.relays() ? "" : await this.places?.self()
    if (!this.places || self === undefined) return kept("This device isn't signed in to Mako now.")
    const answer = await this.places.cancel(away.target, {
      version: ORCHESTRATION_VERSION,
      op,
      parent: { device: self, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.tierOf(apex) },
      reason: stop.why,
    })
    if ("refused" in answer) {
      hostLog("agents", "stop waits", { op, place: name, refused: answer.refused, why: answer.why })
      return kept(answer.why)
    }
    // That place had started it and has stopped it now: this device keeps the Fin as it keeps any it placed, stopped.
    const written = store.edges().byOp(op)
    const edge = written
      ? written.closedAt === undefined ? store.keepEdge({ ...written, closedAt: this.now(), closedReason: stopReason(stop.why) }) : written
      : answer.fin && this.keepPlacedEdge(op, queued, answer.fin, { at: this.now(), why: stop.why })
    if (written?.placed) store.keepPlaced(written.child, { working: false, stop: undefined })
    this.changeQueue((held) => held.unqueueSpawn(op))
    this.lostPlacings.delete(op)
    hostLog("agents", "end", { op, outcome: "stopped", place: name, ...(edge ? { child: edge.child } : { started: false }) })
    this.forget(apex.thread)
    if (edge) this.childMoved(store.edges().of(edge.child) ?? edge, false)
    void this.drain()
    return { stopped: true }
  }

  /** Stops kept for places that couldn't be reached, sent again: a placed start's (`cancelAway`), and a placed Fin's (`stopAway`). */
  private retryStops(): void {
    const store = this.store()
    if (!store || !this.places || this.stopped) return
    for (const spawn of store.queuedSpawns()) if (spawn.away && parseQueued(spawn)?.away?.stop) void this.cancelAway(spawn.op)
    for (const edge of store.edges().all) {
      const stop = edge.placed?.stop
      if (!stop) continue
      void this.sendStop(edge.op, async () => {
        const ended = await this.stopAway(this.apexOfEdge(edge), edge, stop.why)
        if ("pending" in ended) return ended
        // Its device answered that it won't: the stop has nothing left to wait for.
        if ("refused" in ended) store.keepPlaced(edge.child, { stop: undefined })
        return { stopped: true }
      })
    }
  }

  /** The Fins of a tree that run elsewhere, as far down as this device holds the tree. */
  private placedUnder(root: string): ThreadParent[] {
    const edges = this.store()?.edges()
    const found: ThreadParent[] = []
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of edges?.children(parent) ?? []) {
        if (edge.placed) found.push(edge)
        else visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    return found
  }

  /**
   * Fins placed elsewhere, asked of their places how they stand: one call for each Apex and place, which also tells
   * that place this device hears again. It runs before a start is admitted, so work this device didn't send a Fin
   * (the person writing to it there) counts against its tree. A place that can't be asked leaves what this device keeps.
   * All cloud checks are passive, including admission and reconciliation after a message.
   */
  private async reconcilePlaced(edges: readonly ThreadParent[], reconnect = false): Promise<void> {
    await Promise.all(placedTargets(edges).map(async edge => {
      const result = await this.listAway(this.apexOfEdge(edge), edge, {})
      if (reconnect && "unconfirmed" in result && edge.placed?.working && edge.placed.said)
        await this.savedEvidence(edge)
    }))
  }

  /**
   * A place's own word on the Fins one Apex placed there (`mako:agents-list`), kept: each Fin's work as that place
   * says it, unless this device set it to work meanwhile. A failed lookup says why the cached row stands.
   */
  private async listAway(apex: Apex, edge: ThreadParent, input: AgentsListInput): Promise<{ children: AgentStrip[] } | { unconfirmed: string }> {
    const target = edge.placed?.target
    const cloud = target?.kind === "cloud" || edge.placed?.moving !== undefined
    const before = new Map<string, number>()
    if (cloud) before.set(edge.child, edge.placed?.epoch ?? 1)
    else if (target?.kind === "device") {
      for (const { child, placed } of this.store()!.edges().children(apex.thread)) {
        if (placed?.target.kind === "device" && placed.target.device === target.device && !placed.moving) before.set(child, placed.epoch ?? 1)
      }
    }
    const listed = await this.askPlace<Extract<AgentsListResult, { children: AgentStrip[] }>>(apex, edge, "mako:agents-list", cloud ? { ...input, ended: true } : input, "list")
    if ("refused" in listed) {
      hostLog("agents", "a place holding Fins of this device's wasn't reached", { place: edge.asked.place ?? "", refused: listed.refused })
      return this.missedStanding(edge, listed.why)
    }
    if (!Array.isArray(listed.children) || listed.children.some(strip => !strip?.child))
      return this.missedStanding(edge, "The owner returned no usable list.")
    if (cloud) {
      const rows = listed.children.filter(strip => strip.child === edge.child)
      const row = rows[0]
      if (rows.length !== 1 || !row?.said || row.under !== undefined || row.unconfirmed !== undefined ||
          !Number.isSafeInteger(row.said.owner) || !Number.isSafeInteger(row.said.seq) ||
          !ChildStateSchema.safeParse(row.state).success || row.state.kind === "queued")
        return this.missedStanding(edge, `The cloud owner could not confirm this Fin under its parent. Use agents_read with child ${edge.child} and view saved for the parent’s records.`)
      const current = this.store()?.edges().of(edge.child)
      if (!current?.placed || current.op !== edge.op || current.closedAt !== undefined || current.placed.stop ||
          (current.placed.epoch ?? 1) !== before.get(edge.child) || this.placedSending.has(edge.child) ||
          !newerSaid(current.placed.said, row.said))
        return this.missedStanding(edge, "The Fin changed during the check. List it again for its current status.")
    }
    for (const strip of listed.children) {
      const epoch = before.get(strip.child)
      if (epoch !== undefined) this.placedStands(strip.child, strip.state.kind === "working" || strip.state.kind === "starting", epoch, strip.said)
    }
    return { children: listed.children.filter(strip => strip.under || before.has(strip.child)) }
  }

  private missedStanding(edge: ThreadParent, why: string) {
    // A late failure cannot qualify a newer notice or a turn sent while the check was in flight.
    if (edge.placed?.target.kind === "cloud") {
      const store = this.store()
      const kept = store?.edges().of(edge.child)
      const current = kept?.placed
      if (store && kept?.op === edge.op && current?.target.kind === "cloud" && current.target.thread === edge.placed.target.thread &&
          current.epoch === edge.placed.epoch && current.said?.owner === edge.placed.said?.owner && current.said?.seq === edge.placed.said?.seq) {
        const epoch = current.epoch ?? 1
        this.unconfirmedCloud.set(edge.child, { epoch, why })
        if (current.working && current.unconfirmedAt !== epoch) store.keepPlaced(edge.child, { unconfirmedAt: epoch })
      }
    }
    return { unconfirmed: why }
  }

  /**
   * A placed Fin's work as its device said it, kept on its edge, so its tree's budget counts it after a restart too.
   * `epoch` is this device's count for the Fin when that word was asked for: one it set to work since, or is sending
   * to now, keeps what this device knows, which is newer.
   */
  private placedStands(child: string, working: boolean, epoch: number, said?: SaidMark, machine?: Placed["machine"], passive = false): void {
    const store = this.store()!
    const edge = store.edges().of(child)
    if (!edge?.placed || (edge.placed.epoch ?? 1) !== epoch) return
    if (this.placedSending.get(child)) return void this.placedMissed.add(child)
    // Only the newest word of its device, by the mark kept with `working`: an older one, replayed or late, changes nothing.
    if (said && !newerSaid(edge.placed.said, said)) return
    this.unconfirmedCloud.delete(child)
    // At work there with its delegation closed here: someone on its device sent it on, so it's open here too.
    const reopened = working && edge.closedAt !== undefined ? store.reopenEdge(child, this.now()) : undefined
    const changed = (edge.placed.working ?? false) !== working || reopened !== undefined
    if (!changed && !said) return
    // The mark and the work are one write, so a restart never finds one without the other.
    const kept = store.keepPlaced(child, { ...(changed && { working }), ...(said && { said }), ...(machine && { machine }), unconfirmedAt: undefined }) ?? reopened ?? edge
    if (!changed) return
    hostLog("agents", "placed Fin stands", { child, working, place: edge.asked.place ?? "", ...(said && { owner: said.owner, seq: said.seq }) })
    this.forget(edge.parent)
    // Reading saved context must not launch queued work, send a brief or change a delegation.
    if (passive) return
    this.childMoved(kept, false)
    if (!working) void this.drain()
  }

  /**
   * How a placed Fin stood as its device sent a notice. It's taken when that device had heard everything this one sent
   * the Fin. One from before a message reached it says nothing of the turn that message started, so its device is
   * asked instead.
   */
  private standingHeard(child: string, standing: AgentsNoticeInput["standing"], place?: AgentsNoticeFrom["place"]): void {
    const edge = this.store()!.edges().of(child)
    if (!standing || !edge?.placed) return
    const epoch = edge.placed.epoch ?? 1
    // A queued cloud update can outlive a stop or a new message. It must describe this exact turn.
    if (edge.placed.target.kind === "cloud" && (standing.heard !== epoch || edge.placed.stop || edge.closedAt !== undefined)) return
    const machine = place?.kind === "cloud" ? { name: place.machine, generation: place.generation } : undefined
    const last = edge.placed.machine
    if (last && machine && (last.name !== machine.name || machine.generation < last.generation)) return
    if (standing.heard < epoch) {
      if (!this.placedSending.get(child)) void this.reconcilePlaced([edge])
      return
    }
    // Only the newest said, by the mark on the edge (`Placed.said`): a notice replayed, or on its way while the Fin's
    // standing changed, arrives after the word that says so and changes nothing, after a restart too.
    this.placedStands(child, standing.working, epoch, { owner: standing.owner, seq: standing.seq }, machine)
  }

  /**
   * One of an Apex's calls that changes what a Fin it placed does: a message, an answer or a stop. It goes with the
   * count this device will keep once it has reached the Fin (`Placed.epoch`), and while it's on its way what the
   * Fin's device says of it is set aside, since that may be from before the call arrived.
   */
  private async touchPlaced<Answer extends object>(apex: Apex, edge: ThreadParent, channel: string, input: PlacedAsk, what: string, forwards?: string): Promise<{ answer: Answer | AwayRefused; epoch: number }> {
    const epoch = (edge.placed?.epoch ?? 1) + 1
    this.placedSending.set(edge.child, (this.placedSending.get(edge.child) ?? 0) + 1)
    try {
      const answer = await this.askPlace<Answer>(apex, edge, channel, input, what, forwards, epoch)
      // The place answered that it doesn't hold this Fin by the ID this device sent: say so by its name and place,
      // not as "No Fin of this Thread is named <an ID the caller never wrote>".
      if ("refused" in answer && answer.refused === "unknown-child") {
        const cloud = edge.placed?.target.kind === "cloud"
        const place = cloud ? "the cloud" : placeOf(edge.asked.place).replace(/^device:/, "")
        return { answer: { ...answer, why: `${edge.name} runs ${cloud ? "in" : "on"} ${place}, and ${place} doesn't hold it for this Thread now: it may have ended or moved there. agents_list shows where each ${FIN_WORD} is.` }, epoch }
      }
      return { answer, epoch }
    } finally {
      const left = (this.placedSending.get(edge.child) ?? 1) - 1
      if (left > 0) this.placedSending.set(edge.child, left)
      else {
        this.placedSending.delete(edge.child)
        if (this.placedMissed.delete(edge.child)) void this.reconcilePlaced([edge])
      }
    }
  }

  /**
   * The Fins a start names in `after`, the Apex's own or its spawns queued: those not finished yet, each once. One
   * that ended without finishing refuses the start now, so its Apex decides while it can.
   */
  private afterOf(apex: Apex, refs: readonly string[], needs?: FinRequirement[]): AfterRef[] | AgentRefused {
    const found = new Map<string, AfterRef>()
    for (const ref of refs) {
      const edge = this.resolve(apex, ref, false)
      if (edge) {
        const state = this.stateOf(edge)
        if (state.kind === "ended" && state.outcome !== "done")
          return { refused: "conflict", why: `${FIN_WORD} ${edge.name} ${state.outcome === "stopped" ? "was stopped" : "failed"}, so nothing starts after it: leave it out of after, or start it again first.` }
        if (state.kind !== "ended") found.set(edge.child, { name: edge.name, child: edge.child })
        continue
      }
      const name = finName(ref)
      const spawn = this.queuedOfApex(apex).find(({ spawn, queued }) => namedUuid(spawn.op) === ref || (queued.input.name ?? queued.input.title) === name)
      if (!spawn) return unknownFin(ref)
      found.set(spawn.spawn.op, { name: spawn.queued.input.name ?? spawn.queued.input.title ?? name, op: spawn.spawn.op })
    }
    if (!needs) return [...found.values()]
    const gates = bindGates(needs, name => this.resolve(apex, name, false), this.store()!, Boolean(this.deps.readPull))
    if ("refused" in gates) return gates
    for (const ref of gates) found.delete(ref.gate.child)
    return [...gates, ...found.values()]
  }

  /** This Apex's spawns that wait, oldest first. */
  private queuedOfApex(apex: Pick<Apex, "thread">): { spawn: ReturnType<ThreadStore["queuedSpawns"]>[number]; queued: QueuedStart }[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => {
      const queued = parseQueued(spawn)
      return queued?.lead.thread === apex.thread ? [{ spawn, queued }] : []
    })
  }

  /**
   * How a spawn's `after` stands now: a Fin done is finished; one failed or stopped, or a spawn of them that was
   * dropped or refused before it started, holds it; the rest it waits for, one that ended without a result included.
   */
  private afterStand(queued: QueuedStart): AfterStand {
    const store = this.store()!
    const pending: string[] = []
    const missing: string[] = []
    for (const ref of queued.after ?? []) {
      const id = ref.gate?.child ?? ref.child
      const edge = id ? store.edges().of(id) : ref.op ? store.edges().byOp(ref.op) : undefined
      if (!edge) {
        if (ref.op && store.queuedSpawns().some((spawn) => spawn.op === ref.op)) pending.push(ref.name)
        else return { pending, held: { name: ref.name, outcome: "stopped", reason: "it never started" } }
        continue
      }
      const state = this.stateOf(edge)
      if (ref.gate) {
        if (edge.parent !== queued.lead.thread || edge.placed || edge.remote) return { pending, refused: "The prerequisite is no longer a local Fin of this Thread." }
        if (ref.gate.need.kind === "merge" && !this.deps.readPull) return { pending, refused: "The pull request reader is unavailable. Restore access first." }
        const check = evidence(ref.gate, store, this.latestOf(edge.child), state.kind === "ended" && state.outcome === "done", this.merges)
        if (check && "refused" in check) return { pending, refused: `${edge.name} · ${check.refused}` }
        if (check) {
          if (!pending.includes(edge.name)) pending.push(edge.name)
          missing.push(`${edge.name} · ${check.waiting}`)
        }
      }
      // One that ended without a result isn't finished, nor failed: what waits for it waits on, until its Apex sends it
      // on and it finishes, takes its reply as its result, or stops it.
      if (state.kind === "ended" && state.outcome === "failed" && state.unfinished) {
        if (!pending.includes(edge.name)) pending.push(edge.name)
        continue
      }
      if (state.kind === "ended" && state.outcome !== "done") {
        const session = store.thread(edge.child)?.sessions[0]
        return { pending, held: { name: edge.name, outcome: state.outcome, ...(state.reason && { reason: state.reason }), ...(session && { session }) } }
      }
      if (state.kind !== "ended" && !pending.includes(edge.name)) pending.push(edge.name)
    }
    return { pending, ...(missing.length && { evidence: missing.join(" · ") }) }
  }

  /**
   * A spawn a Fin it was to start after didn't finish for: its Apex is told, to decide, and the spawn is dropped once
   * it heard (`AgentWakes`'s `delivered`). Told again by each host until then, under one id.
   */
  private tellHeld(op: string, queued: QueuedStart, held: NonNullable<AfterStand["held"]> | { refused: string }): void {
    const summary = "refused" in held
      ? `It didn't start: ${held.refused.replace(/^It didn't start: /, "")} Start it again with agents_start if it should still run.`
      : `It didn't start: it was to start after ${held.name}, which ${held.outcome === "stopped" ? "was stopped" : "failed"}${held.reason ? ` (${held.reason})` : ""}. Start it again with agents_start, without after or after another ${FIN_WORD}, if it should still run.`
    this.tellUnstarted(op, { lead: queued.lead, name: queued.input.name ?? queued.input.title ?? "queued", harness: queued.harness, wake: queued.wake }, summary, ("session" in held && held.session) || queued.lead.session)
  }

  /**
   * A queued start whose record this Mako can't read whole, such as one an older Mako wrote: it can't start, so its
   * Apex is told as for one refused, and it's dropped once it heard. One that doesn't say whose it is has nobody to
   * tell, and goes with a warning.
   */
  private tellUnreadable(op: string, record: string): void {
    const read = queuedLead(record)
    if (!read) {
      hostWarn("agents", "a queued start's record can't be read, nor whose it is; it's dropped", { op })
      return this.unqueued(op)
    }
    const name = read.input?.name ?? read.input?.title ?? "queued"
    this.tellUnstarted(op, { lead: read.lead, name, harness: read.harness ?? "unknown", wake: read.wake }, `It didn't start: Mako couldn't read what was queued for it, as an older version of Mako may have written it. Start it again with agents_start if it should still run.`, read.lead.session)
  }

  /** Tells an Apex one of its queued starts won't start, under one id each host repeats until it heard (`dropHeld`). */
  private tellUnstarted(op: string, start: { lead: QueuedStart["lead"]; name: string; harness: string; wake: string | undefined }, summary: string, from: string): void {
    const conversation = this.frontOf(start.lead.thread, start.lead.session)
    if (!conversation) return
    const report: Report = {
      id: `${HELD_PREFIX}${op}`,
      child: ThreadIdSchema.parse(namedUuid(op)),
      status: "failed",
      summary,
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(conversation, this.rootOf(start.lead.thread), { id: `notice:${report.id}`, report, ...(start.wake && { wake: start.wake }), label: `"${start.name}" (${this.deps.harnessLabel(start.harness)})`, fin: { name: start.name, harness: start.harness }, from })
  }

  async link(caller: AgentCaller, input: AgentsLinkInput): Promise<AgentsLinkResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    let process: Awaited<ReturnType<AgentRuns["processOf"]>>
    if (input.pid !== undefined) {
      try {
        process = await this.runs.processOf(input.pid)
      } catch (error) {
        return { refused: "unavailable", why: `Process ${input.pid} is running, but Mako couldn't read when it started (${errorMessage({ error })}). Try again.` }
      }
      if (!process) return { refused: "unknown-child", why: `No process ${input.pid} runs on this device; leave pid out for a run that has ended.` }
    }
    const path = this.deps.catalog.nativePath({ harness: input.harness, nativeId: input.session })
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!ref) return { refused: "unknown-child", why: `No ${input.harness} session with that ID is on this device.` }
    if (this.conversationOwns(ref)) return { refused: "conflict", why: `That session is a conversation of its own; it can't be a ${FIN_WORD}.` }
    const before = this.store()!.edges().byRun(input.harness, input.session)
    const adopted = await this.runs.adopt({
      parentSession: apex.session,
      ref,
      origin: "linked",
      ...(process && { process }),
      ...(input.name && { name: input.name }),
      ...(input.role && { role: input.role }),
      startedBy: { kind: "agent", session: SessionIdSchema.parse(apex.session) },
    })
    if ("refused" in adopted) {
      hostLog("agents", "link refused", { refused: adopted.refused, harness: input.harness })
      return adopted
    }
    this.forget(apex.thread)
    return { child: adopted.child, name: adopted.name, origin: adopted.origin, ...(before && { deduped: true as const }) }
  }

  async list(caller: AgentCaller, input: AgentsListInput): Promise<AgentsListResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.scope === "threads") return this.threadsMatching(apex, input.query)
    if (input.scope === "shiver" || input.scope === LEGACY_SHIVER_SCOPE) return this.shiverOf(apex, input.ended === true)
    if (input.scope === "apexes") {
      await this.deps.readAccountApexes?.()
      return this.apexesOf(apex)
    }
    const store = this.store()!
    const strips: AgentStrip[] = []
    // Fins the fold drops whatever the budget (`unlisted`): counted from what's held, their rows never built.
    const dropped: { child: string; facts: ChangeFacts }[] = []
    const actions = store.pendingActionThreads()
    const began = this.now()
    const visit = (parent: string, under?: string) => {
      for (const edge of store.edges().children(parent)) {
        if (apex.away && !this.visibleToParent(apex, edge)) continue
        const facts = input.scope === "all" || input.ended ? undefined : this.unlisted(edge, began, actions)
        if (facts) dropped.push({ child: edge.child, facts })
        else strips.push(this.strip(edge, under, actions))
        if (input.scope === "tree") visit(edge.child, edge.name)
      }
      for (const { placeholder, queued } of this.heldFor(parent))
        strips.push({
          child: placeholder.child,
          name: placeholder.name,
          ...(under && { under }),
          harness: placeholder.asked.harness ?? this.harnessOf(placeholder),
          origin: placeholder.origin,
          state: { kind: "queued", ...queued },
          startedAt: placeholder.createdAt,
        })
    }
    visit(apex.thread)
    // For an Apex on another device, each strip is this host's newest word on its Fin: an older notice changes nothing after it.
    if (apex.away) {
      const said = this.saidNow()
      for (const strip of strips) if (!strip.under) strip.said = said
    }
    // Capture host-owned waits with their local rows, before the remote portion yields. A later wait cannot stamp
    // an older row: otherwise the next delta would hide the change whose row this response never carried.
    const awaitingByChild = new Map<string, string>()
    for (const strip of strips) {
      const edge = store.edges().of(strip.child)
      const awaiting = strip.state.kind === "working" && edge ? this.childReading(edge).awaiting : undefined
      if (awaiting) awaitingByChild.set(strip.child, awaiting)
    }
    await this.listPlaced(apex, input, strips)
    const counts = this.treeCounts(this.rootOf(apex.thread))
    const tree = this.treeAnswer(counts)
    // Each Fin's change mark, read at one tick of this host's clock: `mark` is this list's, so what changed after it
    // shows next time. A mark this host can't read (another host's, an earlier life's, one ahead) lists them all.
    const now = this.now()
    const tick = this.changes.tick(now)
    for (const strip of strips) {
      const awaiting = awaitingByChild.get(strip.child)
      strip.changedAt = this.changes.at(strip.child, { ...stripChange(strip), ...(awaiting && { awaiting }) }, tick)
    }
    const since = this.changes.since(input.since)
    // What needs its Apex is listed whatever changed: a question, an action, a decision, a block (`needsApex`).
    const changed = since === undefined ? strips : strips.filter((strip) => strip.changedAt! > since || needsApex(strip))
    // A dropped Fin keeps its mark as its row would have: unchanged since the mark, it's counted there, else as folded.
    const folded = dropped.filter(({ child, facts }) => {
      const at = this.changes.at(child, facts, tick)
      return since === undefined || at > since || (facts.owes ?? 0) > 0
    }).length
    const unchanged = strips.length - changed.length + dropped.length - folded
    const marked = { tree, mark: this.changes.mark(tick), ...(since !== undefined && { unchanged }) }
    const listed: AgentsListed = input.scope === "all" || input.ended ? { children: changed, ...marked } : { ...foldList(changed, now, undefined, folded), ...marked }
    return this.polled(apex, listed, input, strips, now)
  }

  /**
   * A list's `next` while its Fins are at work and none waits on the caller: their reports wake it. Read again with
   * nothing changed, it says so (`PollAnswers`); the time after, it's only that.
   */
  private polled(apex: Apex, listed: AgentsListed, input: AgentsListInput, strips: readonly AgentStrip[], now: number): AgentsListed {
    const working = strips.filter((strip) => !strip.under && (strip.state.kind === "working" || strip.state.kind === "starting" || strip.state.kind === "queued")).map((strip) => strip.name)
    if (!working.length || strips.some(strip => strip.unconfirmed || needsApex(strip))) return listed
    const facts = JSON.stringify([listed.tree, listed.folded ?? null, listed.unchanged ?? null, listed.children.map((strip) => [strip.child, strip.changedAt ?? null, strip.state.kind])])
    const reading = this.pollReading(apex, `agents_list ${input.scope ?? "children"} ${input.ended === true} ${input.since !== undefined}`, facts, now)
    if (reading.since === undefined) return { ...listed, next: AFTER_LIST }
    const next = unchangedNext("agents_list", reading.since, working, FINS_WAKE)
    hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "agents_list", repeats: reading.repeats, since: reading.since })
    // The time after, every Fin is counted unchanged and none listed again.
    return reading.repeats >= 2 ? { children: [], tree: listed.tree, ...(listed.mark && { mark: listed.mark }), unchanged: strips.length, unchangedSince: reading.since, next } : { ...listed, next }
  }

  /** How a read stands against the caller's last read of the same call, in the caller's current turn. */
  private pollReading(apex: Apex, call: string, facts: string, now: number) {
    const conversation = apex.away ? undefined : apex.conversation
    const requests = conversation ? (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests : undefined
    return this.polls.read(conversation, call, facts, turnOf(requests), now)
  }

  /**
   * The Apex's Fins placed elsewhere, as their devices say they stand: each place is asked once, its strips take the
   * place of what this device reads from their notices, and its Fins' own Fins join a `tree`. A place that can't be
   * asked leaves this device's reading, which says where the Fin is.
   */
  private async listPlaced(apex: Apex, input: AgentsListInput, strips: AgentStrip[]): Promise<void> {
    const targets = placedTargets(this.store()!.edges().children(apex.thread))
    await Promise.all(targets.map(async (edge) => {
      const where = placeOf(edge.asked.place)
      const listed = await this.listAway(apex, edge, { ...(input.scope === "tree" && { scope: "tree" as const }) })
      if ("unconfirmed" in listed) {
        const held = strips.find(strip => strip.child === edge.child)
        if (held && (edge.placed?.target.kind === "cloud" || edge.placed?.moving)) held.unconfirmed = listed.unconfirmed
        return
      }
      for (const strip of listed.children) {
        const at = strips.findIndex((mine) => mine.child === strip.child)
        if (at >= 0) strips[at] = { ...strip, place: where }
        else if (strip.under) strips.push({ ...strip, place: where })
      }
    }))
  }

  /**
   * `agents_status`: the Apex's work in one read (`AgentsStatus`), from what this host holds: each Fin's state and row as
   * the list reads them, the Shiver's spend from the conversations in memory (and a harness's own totals for one that
   * isn't), and each harness's account as its last reading left it (`AgentsDeps.standing`). No journal is read in, no
   * transcript read and no provider asked: a conversation memory doesn't hold is counted in `spend.unread`.
   */
  async status(caller: AgentCaller, input: AgentsStatusInput): Promise<AgentsStatusResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const now = this.now()
    const live = this.deps.live
    const fins: StatusFinFacts[] = []
    const cloud = this.deps.cloudFins ? this.deps.cloudLimits?.() : undefined
    for (const edge of store.edges().children(apex.thread)) {
      const state = this.stateOf(edge)
      const reading = this.childReading(edge)
      const latest = this.latestOf(edge.child)
      const pulls = this.openPRsOf(edge)
      const harness = reading.harness ?? this.harnessOf(edge)
      const limit = state.kind === "working" ? this.limitWaitOf(reading.conversation, harness, now) : undefined
      const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model ?? edge.asked.model
      // Two cached readings disagree. Neither identifies a turn that ended, so keep its budget slot.
      const missed = this.unconfirmedCloud.get(edge.child)
      const unconfirmed = edge.placed?.target.kind === "cloud" && state.kind === "working" && (
        missed?.epoch === (edge.placed.epoch ?? 1) ? missed.why :
        edge.placed.unconfirmedAt === (edge.placed.epoch ?? 1) ? "The last check could not confirm this Fin. List it again to check its owner without waking it." :
        !cloud?.unavailable && cloud?.running === 0 ? "The account last reported no running machines." : undefined
      )
      fins.push({
        ...(unconfirmed && { unconfirmed: `Last known working. ${unconfirmed}` }),
        name: edge.name,
        state,
        harness,
        ...(runsOn && { runsOn }),
        ...(edge.placed && edge.asked.place && { where: edge.asked.place }),
        startedAt: edge.createdAt,
        ...(state.kind === "working" && reading.quiet && { quietSince: reading.quiet.since }),
        ...(latest && { report: { status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: latest.unfinished ? latest.summary.split("\n", 1)[0]! : reportPhase(latest) ?? latest.summary.split("\n", 1)[0]!, at: latest.at } }),
        ...(pulls.length && { prs: pulls }),
        ...(limit && { limit }),
      })
    }
    for (const { placeholder, queued } of this.heldFor(apex.thread))
      fins.push({ name: placeholder.name, state: { kind: "queued", ...queued }, harness: placeholder.asked.harness ?? this.harnessOf(placeholder), ...(placeholder.asked.model && { runsOn: placeholder.asked.model }), startedAt: placeholder.createdAt })

    // What the Shiver spent: the Apex's Thread and every Thread under it, each by the conversations it ran here.
    const threads: { thread: string; role: ChildRole | "apex"; placed: boolean; name?: string }[] = [{ thread: apex.thread, role: "apex", placed: false }]
    const visit = (parent: string, depth: number) => {
      if (depth > 64) return
      for (const edge of store.edges().children(parent)) {
        threads.push({ thread: edge.child, role: edge.role, placed: Boolean(edge.placed), ...(parent === apex.thread && { name: edge.name }) })
        visit(edge.child, depth + 1)
      }
    }
    visit(apex.thread, 0)
    const standing = this.standings()
    const held = await this.heldSpend(threads, standing, now)
    const spent: SpendBucket[][] = []
    const roleBuckets: { role: ChildRole | "apex"; buckets: SpendBucket[] }[] = []
    let unread = 0
    let counted = 0
    for (const [index, each] of threads.entries()) {
      const { conversations: buckets, whole } = held[index]!
      if (whole) counted += 1
      else unread += 1
      spent.push(...buckets)
      const total = buckets.flat()
      if (total.length) roleBuckets.push({ role: each.role, buckets: total })
      if (each.name !== undefined) {
        const fin = fins.find((candidate) => candidate.name === each.name)
        if (fin && total.length) fin.spent = { usd: total.reduce((sum, bucket) => sum + bucket.usd, 0), tokens: total.reduce((sum, bucket) => sum + bucket.tokens, 0) }
      }
    }

    // Each harness the Apex and its Fins run on, with how much its account has left.
    const apexHarness = apex.conversation ? live.session(apex.conversation)?.harness : undefined
    const used = new Map<string, number>()
    if (apexHarness) used.set(apexHarness, 0)
    for (const fin of fins) {
      if (fin.where || fin.harness === "unknown") continue
      // At work: running here, not waiting out its limit's reset.
      const working = (fin.state.kind === "working" || fin.state.kind === "starting") && !fin.limit ? 1 : 0
      used.set(fin.harness, (used.get(fin.harness) ?? 0) + working)
    }
    const harnesses = await Promise.all([...used].map(async ([harness, working]) => harnessRow(harness, await standing(harness), working, now)))

    const root = this.rootOf(apex.thread)
    const tree = this.treeCounts(root)
    const waiting = this.treeWaiting(root)
    const machines = cloud && !cloud.unavailable && cloud.atOnce !== undefined && cloud.running !== undefined ? { running: cloud.running, of: cloud.atOnce } : undefined
    // Which of its harnesses a cloud Fin can run on, from their declarations: what it reads before naming place: cloud.
    const cloudStanding = this.cloudStanding()
    const atWork = fins.some((fin) => fin.state.kind === "working" || fin.state.kind === "starting" || fin.state.kind === "queued")
    // What its Apex must answer: reading on is then what it should do, not ending its turn.
    const asks = fins.some((fin) => (fin.state.kind === "blocked" && fin.state.on !== "person") || (fin.state.kind === "ended" && fin.state.decision?.on === "lead"))
    // Count each report once, even when its source and its custodian are both in the list. A custodian can
    // read only its own assignments, never the source conversation through this link.
    const actions = apex.away ? undefined : store.reportActionInbox(apex.thread)
    const oldest = actions?.items[0]
    return statusAnswer({
      fins,
      ...(actions && oldest && { actions: {
        total: actions.total,
        oldest: {
          report: oldest.report,
          owner: oldest.owner,
          version: oldest.version,
          agents_read: oldest.parent === apex.thread ? { child: oldest.child, report: oldest.report } : { child: apex.thread, view: "actions" },
        },
      } }),
      room: { tree: { running: tree.running, of: this.budget.running, ...(waiting && { waiting }) }, here: this.deviceRoom(root), ...(machines && { machines }), ...(cloudStanding && { cloud: cloudStanding }) },
      spend: { models: spendOf(spent), byRole: spendByRole(roleBuckets), threads: counted, unread },
      harnesses,
      ...(apex.conversation && !apex.away && { context: live.session(apex.conversation)?.usage }),
      ...(atWork && !asks && !oldest && !fins.some(fin => fin.unconfirmed) && { next: AFTER_LIST }),
    }, input.detail === true, now)
  }

  /**
   * What the Thread of `conversation` and every Fin under it spent, for the composer meter's popover: what `agents_status`
   * sums for a Shiver, from what memory holds. Null for a Thread with no Fins, whose popover says its own spend alone.
   */
  async threadSpend(conversation: string): Promise<ThreadSpend | null> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread || !store.edges().children(thread).length) return null
    const threads: (Pick<TreeThreadSpend, "fin" | "under"> & { thread: string; placed: boolean })[] = [{ thread, placed: false }]
    const seen = new Set<string>([thread])
    const visit = (parent: string, fin: TreeThreadSpend["fin"], depth: number) => {
      if (depth > 64) return
      for (const edge of store.edges().children(parent)) {
        if (seen.has(edge.child)) continue
        seen.add(edge.child)
        const own = fin ?? { thread: edge.child, name: edge.name }
        threads.push({ thread: edge.child, placed: Boolean(edge.placed), fin: own, ...(fin && { under: true }) })
        visit(edge.child, own, depth + 1)
      }
    }
    visit(thread, undefined, 0)
    const held = await this.heldSpend(threads, this.standings(), this.now())
    return threadSpendOf(threads.map((each, index) => ({ ...(each.fin && { fin: each.fin }), ...(each.under && { under: true }), buckets: held[index]!.conversations.flat(), whole: held[index]!.whole })))
  }

  /** Each harness's account as memory holds it (`AgentsDeps.standing`), read once for each account a caller asks of. */
  private standings(): (harness: string, account?: string) => Promise<HarnessStanding> {
    const standings = new Map<string, Promise<HarnessStanding>>()
    return (harness, account) => {
      const key = `${harness}\u0000${account ?? ""}`
      let found = standings.get(key)
      if (!found) {
        found = this.deps.standing?.(harness, account).catch((): HarnessStanding => ({ route: "unknown" })) ?? Promise.resolve({ route: "unknown" as const })
        standings.set(key, found)
      }
      return found
    }
  }

  /**
   * What each Thread spent here, by the conversations it ran, from what memory holds (`conversationBuckets`): never a
   * journal read in for it. `whole` is false for one placed on another device, with no conversation yet, or with one
   * memory holds no spend of.
   */
  private async heldSpend(threads: readonly { thread: string; placed: boolean }[], standing: (harness: string, account?: string) => Promise<HarnessStanding>, now: number): Promise<{ conversations: SpendBucket[][]; whole: boolean }[]> {
    const live = this.deps.live
    const conversations = threads.map((each) => (each.placed ? [] : this.conversationsOfThread(each.thread)))
    const routes = new Map<string, BillingRoute>()
    for (const owned of conversations)
      for (const conversation of owned) {
        const harness = live.session(conversation)?.harness
        if (!harness) continue
        const pinned = live.pinnedAccount(conversation, harness)
        routes.set(`${conversation}\u0000${harness}`, (await standing(harness, pinned)).route)
      }
    const routeIn = (conversation: string) => (harness: string) => routes.get(`${conversation}\u0000${harness}`) ?? "unknown"
    return threads.map((each, index) => {
      if (each.placed) return { conversations: [], whole: false }
      const buckets = conversations[index]!.map((conversation) => {
        const held = live.held(conversation)
        return conversationBuckets(held, live.session(conversation), routeIn(conversation), this.deps.price, now, held && settingsIn(held)?.model)
      })
      return { conversations: buckets.flatMap((bucket) => (bucket ? [bucket] : [])), whole: buckets.length > 0 && buckets.every((bucket) => bucket !== undefined) }
    })
  }

  /** What a working Fin waits on when its turn only waits out its harness's usage limit: nothing of it runs till the reset. */
  private limitWaitOf(conversation: string | undefined, harness: string, now: number): string | undefined {
    if (!conversation || this.deps.live.atWork(conversation)) return undefined
    const reset = this.deps.live.held(conversation)?.requests.find((request) => waitsOnLimit(request))
    const until = reset?.retry?.until ?? reset?.retry?.at
    return reset ? `${this.deps.harnessLabel(harness)}'s usage limit${until ? ` resets ${resetWords(until, now)}` : ""}` : undefined
  }

  /** A save proves identity only. An upgrade can also leave an idle update which neither side
   * alone can use. Compare the report already held here, the original turn and both marks. */
  private async savedEvidence(edge: ThreadParent): Promise<string | undefined> {
    const placed = edge.placed
    const tree = this.deps.tree
    const store = this.store()
    const execution = store?.execution(edge.parentSession)
    if (!store || !tree?.evidence || !tree.open() || !placed?.recorded || placed.target.kind !== "cloud" ||
        placed.moving || placed.stop || edge.closedAt !== undefined || !placed.session ||
        placed.conversation !== namedUuid(edge.op) || execution?.state !== "here" ||
        store.apiRun(edge.parent) || this.placedSending.has(edge.child)) return
    const apex = { thread: edge.parent, session: edge.parentSession }
    const report = store.reportsOf(edge.child).at(-1)
    const reportSha256 = report && createHash("sha256").update(treeNoticeIdentity({
      id: noticeIdOf(edge.child, report.id), parent: apex, child: edge.child, report,
    })).digest("hex")
    const ask = TreeEvidenceAskSchema.safeParse({
      edge: { op: edge.op, apex, child: edge.child, place: placed.target }, session: placed.session, reportSha256,
    }).data
    if (!ask) return
    const proof = await tree.evidence(ask).catch(() => null)
    if (!proof || !sameTreeEdge(ask.edge, proof.ask.edge) || proof.ask.session !== ask.session ||
        proof.ask.reportSha256 !== reportSha256 || this.stopped || this.store() !== store || !tree.open()) return
    const current = store.edges().of(edge.child)
    const now = current?.placed
    const owner = store.execution(edge.parentSession)
    if (!current || current.op !== edge.op || current.parent !== edge.parent || current.parentSession !== edge.parentSession ||
        current.closedAt !== undefined || !now?.recorded || now.moving || now.stop || now.target.kind !== "cloud" ||
        now.target.thread !== placed.target.thread || now.session !== placed.session || now.conversation !== placed.conversation ||
        now.epoch !== placed.epoch || owner?.state !== "here" || owner.generation !== execution.generation || store.apiRun(edge.parent) ||
        this.placedSending.has(edge.child) || store.reportsOf(edge.child).at(-1)?.id !== report?.id ||
        (now.machine && (now.machine.name !== proof.machine || now.machine.generation > proof.generation))) return
    const standing = proof.standing
    const epoch = now.epoch ?? 1
    // A passive list can advance this writer's mark after the report was taken.
    // Idle must still be newer than every mark the parent saw on this turn.
    if (standing && reportSha256 && !standing.working && now.working && standing.heard === epoch &&
        now.said?.owner === standing.before.owner && now.said.seq >= standing.before.seq &&
        standing.owner === standing.before.owner && newerSaid(now.said, standing) && (now.machine?.generation ?? 1) === proof.generation) {
      this.placedStands(edge.child, false, epoch, { owner: standing.owner, seq: standing.seq },
        { name: proof.machine, generation: proof.generation }, true)
    }
    if (proof.release) return `The account verified the original journal in Session ${ask.session} at release ${proof.release}, machine generation ${proof.generation}. This does not restore control.`
  }

  async read(caller: AgentCaller, input: AgentsReadInput): Promise<AgentsReadResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.child.startsWith("start:")) {
      if (apex.away || Object.keys(input).some(key => key !== "child"))
        return { refused: "conflict", why: "Look up a start from its original Session using only child start:<clientKey>." }
      const op = `start:${apex.session}:${input.child.slice(6)}`
      const edge = this.store()!.edges().byOp(op)
      if (edge && edge.parent === apex.thread && edge.parentSession === apex.session)
        return { child: edge.child, name: edge.name, state: this.stateOf(edge), text: "Start recorded. Read this Fin by its Thread ID for its current report." }
      const held = this.heldFor(apex.thread).find(item => item.op === op)
      if (held) return { child: held.placeholder.child, name: held.placeholder.name, state: { kind: "queued", ...held.queued }, text: "The start is queued. It has no result yet." }
      return { refused: "unavailable", why: "No receipt is available for that start in this Session. Its outcome is unknown. Check agents_list before starting more work." }
    }
    if (input.view === "actions") {
      // Agents read "actions of my Fin" here: say whose they are and where a Fin's own follow-ups are read instead.
      if (!apex.away && input.child !== apex.thread)
        return { refused: "conflict", why: `view actions pages the follow-ups handed to you, so child is your own Thread ID, ${apex.thread}, not ${input.child}. A ${FIN_WORD}'s report and the follow-ups it left you come with agents_read and its name, without view.` }
      const extra = (["report", "afterAsk", "snapshot", "offset", "limit"] as const).filter((field) => input[field] !== undefined)
      if (apex.away || extra.length)
        return { refused: "conflict", why: apex.away ? "view actions reads only the custody of a Thread on this device." : `view actions takes only child (your own Thread ID) and afterAction; leave out ${extra.join(", ")}.` }
      try {
        const actions = this.store()!.reportCustody(apex.thread, input.afterAction)
        const own = this.store()!.edges().of(apex.thread)
        return { child: apex.thread, name: own?.name ?? "self", state: own ? this.stateOf(own) : { kind: "idle" }, actions,
          text: actions.items.map(action => this.actionLine(action)).join("\n") }
      } catch { return { refused: "conflict", why: "afterAction must name a report in your exact custody view." } }
    }
    const saved = input.view === "saved"
    if (saved && (apex.away || input.search !== undefined || input.snapshot !== undefined || input.offset !== undefined || input.limit !== undefined))
      return { refused: "conflict", why: "Saved records require the original parent Session and exact cloud Fin ID." }
    const store = this.store()!
    let edge = saved ? store.edges().of(input.child) : this.resolve(apex, input.child, true)
    let evidence: string | undefined
    if (saved) {
      if (!edge || edge.parent !== apex.thread || edge.parentSession !== apex.session || edge.placed?.target.kind !== "cloud")
        return unknownFin(input.child)
      const owner = store.execution(edge.parentSession)
      evidence = await this.savedEvidence(edge)
      const current = store.edges().of(input.child)
      const after = store.execution(edge.parentSession)
      if (!current || current.parent !== apex.thread || current.parentSession !== apex.session || current.op !== edge.op ||
          current.placed?.target.kind !== "cloud" || current.placed.target.thread !== edge.placed.target.thread ||
          this.stopped || this.store() !== store || owner?.state !== "here" || after?.state !== "here" ||
          after.generation !== owner.generation) return unknownFin(input.child)
      edge = current
    }
    if (edge && input.search !== undefined) return this.searchFin(apex, edge, input)
    if (!edge) {
      const held = this.heldNamed(apex, input.child)
      if (!held) return unknownFin(input.child)
      const state: ChildState = { kind: "queued", ...held.queued }
      const requires = !apex.away && parseQueued(this.store()!.queuedSpawns().find(spawn => spawn.op === held.op))?.input.requires
      if (requires) return { child: held.placeholder.child, name: held.placeholder.name, state, requires: requires.map(need => ({ ...need })),
        text: queuedWords(state), next: "Read the named Fin for its exact report. To change a requirement, use agents_stop on the queued start, then agents_start with a fresh key." }
      return { child: held.placeholder.child, name: held.placeholder.name, state, text: `Queued, not started yet: ${queuedWords(state)}. It has nothing to read until it starts.` }
    }
    const limit = Math.max(200, Math.min(input.maxChars ?? READ_CHARS, 64_000))
    if (!saved && edge.placed && !edge.placed.routed && (input.report !== undefined || input.afterAsk !== undefined || input.afterAction !== undefined)) return { refused: "unsupported", why: "Exact report reads and question paging for placed Fins need verified receiver capability. Read the specific report on the Fin's owning device." }
    const reports = this.store()!.reportsOf(edge.child)
    const selected = input.report !== undefined ? reports.find((report) => report.id === input.report) : undefined
    if (input.report !== undefined && (!selected || input.view === "transcript")) return { refused: "conflict", why: "report must name this Fin's stored report and uses the report view." }
    const after = input.afterAsk === undefined ? -1 : reports.findIndex((report) => report.id === input.afterAsk)
    if (input.afterAsk !== undefined && after < 0) return { refused: "conflict", why: "afterAsk must name a report of this Fin." }
    const positions = new Map(reports.map((report, index) => [report.id, index]))
    const pending = this.pendingReports(edge).filter((report) => (positions.get(report.id) ?? -1) > after)
    const asks = pending.slice(0, 8).map((report) => ({ id: report.id, question: report.question!.slice(0, 400), on: decisionOn(edge.asked, report), ...(report.action && { action: report.action }) }))
    if (input.afterAction !== undefined) {
      const cursor = this.store()!.reportAction(input.afterAction)
      if (!cursor || cursor.parent !== edge.parent || cursor.child !== edge.child)
        return { refused: "conflict", why: "afterAction must name an action-only report of this Fin." }
    }
    const actions = this.pendingActions(edge.parent, edge.child, input.afterAction)
    const state = this.stateOf(edge)
    let away: string | undefined
    let unconfirmed: string | undefined
    if (saved) {
      unconfirmed = "Saved parent records only. Check outstanding decisions and any uncertain work with the person before starting anything new."
    } else if (edge.placed) {
      // Its device reads it: its transcript is there, and so is how it stands now.
      const read = await this.askPlace<Exclude<AgentsReadResult, AgentRefused>>(apex, edge, "mako:agents-read", { ...input, child: edge.child }, "read")
      if (!("refused" in read)) return read
      const missing = read.refused === "unknown-child" && edge.placed.target.kind === "cloud"
      if (read.refused !== "place-unavailable" && read.refused !== "unavailable" && !missing) return read
      if (edge.placed.target.kind === "cloud" || edge.placed.moving)
        unconfirmed = this.missedStanding(edge, missing ? `The cloud owner did not recognize this Fin under its parent. Use agents_read with child ${edge.child} and view saved for the parent’s records.` : read.why).unconfirmed
      if (missing && (apex.away || !reports.length || input.view === "transcript"))
        return apex.away ? read : { ...read, why: `The owner has no parent record. Use agents_read with child ${edge.child} and view saved for the parent's own records.` }
      away = `${unconfirmed ?? read.why}\nWhat it last reported to this device:`
    }
    // Its outcome: the latest result it reported, without the progress after it or a transcript.
    const outcome = input.view === "outcome" && !selected ? [...reports].reverse().find((report) => report.status !== "progress") : undefined
    const { text: local, artifacts } = input.view === "transcript" && !away ? { text: await this.transcript(edge) }
      : input.view === "outcome" && !selected && !outcome ? { text: unconfirmed ? "No result has reached this device." : `No result yet. It is ${state.kind}${state.kind === "working" && state.step ? `: ${state.step}` : ""}.` }
      : this.reportText(edge, state, selected ?? outcome)
    const text = saved ? [
      evidence ?? "The account could not verify the saved Session.",
      ...(selected ? [local] : []),
      `Original objective\n${edge.asked.brief.objective}`,
      ...(edge.asked.brief.boundaries ?? []).map(line => `Boundary · ${line}`),
      `Stored reports · ${reports.length}. Use view saved with report and the exact ID for one report.`,
      ...reports.slice(-8).map(item => item.id),
      ...(selected ? [] : [reports.length ? local : "No report has reached this device."]),
    ].join("\n") : unconfirmed && !reports.length ? "No report has reached this device." : away ? `${away}\n${local}` : local
    const bounded = readWithArtifacts(text, unconfirmed && !reports.length ? [] : artifacts ?? [], limit, saved)
    const atWork = state.kind === "working" || state.kind === "starting" || state.kind === "queued"
    let next: string | undefined
    if (!unconfirmed && atWork && !asks.length && !actions.items.length && input.report === undefined && input.view !== "pulls") {
      // Its step too: a read that shows a Fin further on isn't unchanged, though it still hears its report wakes it.
      const facts = JSON.stringify([state.kind, state.kind === "working" ? state.phase ?? state.step ?? null : null, reports.at(-1)?.id ?? null])
      const reading = this.pollReading(apex, `agents_read ${edge.child} ${input.view ?? "report"}`, facts, this.now())
      next = reading.since !== undefined ? unchangedNext(`agents_read of fin:${edge.name}`, reading.since, [edge.name], "Its report wakes you; end your turn.") : AFTER_READ
      if (reading.since !== undefined) {
        hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "agents_read", child: edge.child, repeats: reading.repeats, since: reading.since })
        if (reading.repeats >= 2) return { child: edge.child, name: edge.name, state, text: next, unchangedSince: reading.since, next }
      }
    }
    return {
      child: edge.child,
      name: edge.name,
      state,
      ...(unconfirmed && { unconfirmed }),
      ...((actions.items.length || input.afterAction !== undefined) && { actions }),
      ...(selected?.followUp && { followUp: this.store()!.reportAction(selected.id) }),
      ...(asks.length && { pending: { asks, ...(pending.length > asks.length && { more: pending.length - asks.length, next: asks.at(-1)!.id }) } }),
      text: bounded.text,
      ...(bounded.truncated && { truncated: true as const }),
      ...(next && { next }),
      ...(input.view === "transcript" && !unconfirmed && { whole: `That's the last ${READ_ENTRIES} entries of its newest session at most. thread_history with thread: "${edge.child}" reads every turn of every harness it ran on (turns, read, search, payload), and action export writes it to a file.` }),
    }
  }

  /**
   * `agents_read`'s `search`: words found in one Fin's whole history, every Session and harness it ran on, through
   * `thread_history`'s search of its Thread as its Apex would ask it, a page of hits at a time. A placed Fin's history is
   * on its own device, where `thread_history` reads it.
   */
  private async searchFin(apex: Apex, edge: ThreadParent, input: AgentsReadInput): Promise<AgentsReadResult> {
    const query = input.search?.trim()
    if (!query) return { refused: "conflict", why: "search needs words to find." }
    if (input.view !== undefined || input.report !== undefined || input.afterAsk !== undefined || input.afterAction !== undefined || input.snapshot !== undefined)
      return { refused: "conflict", why: "search reads only the Fin's history: leave out view, report, afterAsk, afterAction and snapshot; offset pages on." }
    if (edge.placed) return { refused: "unsupported", why: `${edge.name}'s history is on ${placeName(edge.placed.target)}: thread_history there searches it.` }
    const history = this.deps.history?.()
    if (!history || !apex.conversation) return { refused: "unavailable", why: "This host can't search a Fin's history: thread_history isn't open here." }
    let text: string
    try {
      text = await history.answer(apex.conversation, { action: "search", thread: edge.child, query: query.slice(0, 400), ...(input.offset !== undefined && { offset: input.offset }) })
    } catch (error) {
      return { refused: "unavailable", why: errorMessage({ error }) }
    }
    const limit = Math.max(200, Math.min(input.maxChars ?? READ_CHARS, 64_000))
    const truncated = text.length > limit
    return { child: edge.child, name: edge.name, state: this.stateOf(edge), text: truncated ? text.slice(0, limit) : text, ...(truncated && { truncated: true as const }) }
  }

  async report(caller: AgentCaller, input: AgentsReportInput): Promise<AgentsReportResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    const edge = this.store()!.edges().of(apex.thread)
    if (!edge) return { refused: "no-parent", why: `This Thread has no lead: agents_report is for a ${FIN_WORD}, a Thread another one started.` }
    if (input.followUp !== undefined && (!ReportActionTargetSchema.safeParse(input.followUp).success || !input.action?.trim() || input.question?.trim() || input.decides === "person" || (input.status !== "done" && input.status !== "failed"))) {
      // Which rule the report broke, with what to send instead: one sentence for all of them left callers guessing.
      const why = !ReportActionTargetSchema.safeParse(input.followUp).success ? "followUp is {ref, version}: the exact target, such as a PR, and its version, such as the head SHA"
        : input.status !== "done" && input.status !== "failed" ? `followUp goes on a done or failed result, and this report is ${input.status}: leave followUp out${input.status === "blocked" || input.status === "needs-input" ? " and say what you need in question" : ""}, or report done with action and followUp once the work is`
        : !input.action?.trim() ? "followUp needs action: the one next step your lead takes on that target"
        : "followUp is for an action your lead takes; a question, or a decision for the person, is asked with question and options instead: leave followUp out"
      return { refused: "conflict", why: `${why}.` }
    }
    if (input.followUp && (edge.placed || edge.remote))
      return { refused: "unsupported", why: "Action-only follow-up requires a local parent/Fin; remote ownership capability is not negotiated. Use the existing explicit question/answer contract." }
    const session = SessionIdSchema.parse(apex.session)
    const owner = this.store()!.execution(session)
    const attempt = this.attemptOf(edge)
    const own = new Set(this.store()!.reportsOf(edge.child).filter((report) => report.question?.trim()).map((report) => report.id))
    if (input.supersedes && (input.supersedes.length > 8 || input.supersedes.some((id) => !own.has(id)) || (input.supersedes.length > 0 && !input.summary.trim()))) return { refused: "conflict", why: "supersedes needs a reason in summary and at most eight exact question report IDs owned by this Fin." }
    // A done Fin that named its touches: the files it edited outside them, as a line of its digest, never a refusal.
    let outsideTouches: string[] | undefined
    if (input.status === "done" && !edge.placed && edge.asked.touches?.length) {
      const outside = this.outsideTouchesOf(edge, await this.editedFilesOf(edge))
      if (outside.length) outsideTouches = outside.slice(0, 64)
    }
    const id = `report:${edge.child}:${input.clientKey}`
    const store = this.stopped ? undefined : this.store()
    const current = store?.edges().of(edge.child)
    const execution = store?.execution(session)
    if (!store?.hasReport(id) && (!current || edgeStopped(current) ||
      execution?.state !== "here" || execution.generation !== owner?.generation || this.attemptOf(current) !== attempt ||
      (apex.conversation && this.conversationOf(edge.child) !== apex.conversation)))
      return { refused: "stale-owner", why: "This Fin stopped or changed attempts while reporting. Read its current state before continuing." }
    const report: Report = {
      id,
      child: ThreadIdSchema.parse(edge.child),
      status: input.status,
      summary: input.summary,
      ...(input.artifacts?.length && { artifacts: input.artifacts }),
      ...(input.question && { question: input.question }),
      ...(input.question?.trim() && (input.status === "done" || input.status === "blocked" || input.status === "needs-input") && { retainsQuestion: true as const }),
      ...(input.supersedes?.length && { supersedes: input.supersedes }),
      ...(input.answers?.length && { answers: input.answers.slice(0, 8).map((id) => id.slice(0, 200)) }),
      ...(input.options?.length && { options: input.options.slice(0, ASK_OPTIONS).map((option) => ({ label: option.label.slice(0, 200), ...(option.detail && { detail: option.detail.slice(0, 600) }) })) }),
      ...(input.recommended !== undefined && input.recommended < (input.options?.length ?? 0) && { recommended: input.recommended }),
      ...(input.action && { action: input.action.slice(0, 400) }),
      ...(input.followUp && { followUp: input.followUp }),
      ...(input.status === "done" && input.question && input.decides && { decides: input.decides }),
      ...(input.status !== "failed" && input.waitingOn?.length && { waitingOn: input.waitingOn.slice(0, WAITING_ON_LIMIT).map(waitingItem) }),
      ...(outsideTouches?.length && { outsideTouches }),
      ownerGeneration: this.generation,
      at: this.now(),
    }
    // Progress that hands work to another Fin of its Apex, said so (`handoff`, or `fin:<name>`), is a handoff: the Apex
    // has to act on it, so it wakes. A Fin merely mentioned ("waiting on loop-holds' PR") is progress.
    const handedTo = input.handoff ? this.siblingOf(edge, input.handoff.to) : undefined
    if (input.handoff && !handedTo) return { refused: "unknown-child", why: `No other ${FIN_WORD} of your lead is ${input.handoff.to}: handoff names one by its name or Thread. agents_list with scope shiver lists them.` }
    const handed = handedTo ?? (input.status === "progress" ? this.siblingNamed(edge, `${input.summary}\n${input.action ?? ""}`) : undefined)
    if (handed && input.status === "progress") report.handoff = { to: handed.name, child: ThreadIdSchema.parse(handed.child) }
    // Progress that first waits on a review or on the person waits on what its Apex arranges or passes on: it wakes
    // the Apex once. Every wait named since its last result or question counts as said, so narrating one again,
    // rewording it or flipping between two stays quiet.
    if (input.status === "progress" && !report.handoff) {
      const reports = this.store()!.reportsOf(edge.child)
      let from = reports.length
      while (from > 0 && reports[from - 1]!.status === "progress") from -= 1
      const said = reports.slice(from).flatMap((each) => each.waitingOn ?? [])
      if (awaitedAnew(said, report.waitingOn).length) report.awaits = true
    }
    const kept = this.keepReport(edge, report)
    if ("refused" in kept) return kept
    if (!kept.deduped && kept.report.status !== "progress") this.asideByReport(edge, kept.report)
    const waitEnded = kept.deduped ? undefined : this.resultEndsWait(edge.child, kept.report)
    return { id: kept.report.id, ...(kept.report.retainsQuestion && { questionRef: namedUuid(kept.report.id) }), ...(waitEnded && { waitEnded }), ...(kept.report.followUp && { followUp: this.store()!.reportAction(kept.report.id) }), ...(kept.deduped && { deduped: true as const }), delivered: quietProgress(kept.report) ? "none" : "notice", ...(kept.report.waitingOn?.length && { subscriptions: this.waitSubscriptions(edge, kept.report) }), ...(kept.report.supersedes?.length && { superseded: kept.report.supersedes }), ...(kept.report.outsideTouches?.length && { outsideTouches: kept.report.outsideTouches }) }
  }

  /** Silent disposition of ordinary follow-through; native questions/approvals remain in answer(). */
  async settle(caller: AgentCaller, input: AgentsSettleInput): Promise<AgentsSettleResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    const edge = this.resolve(apex, input.to, false)
    if (!edge) return unknownFin(input.to)
    if (apex.away || edge.placed || edge.remote) return { refused: "unsupported", why: "Exact action disposition across devices needs negotiated ownership; resolve on its local owning host." }
    const target = ReportActionTargetSchema.safeParse(input.target)
    const parsed = ReportDispositionSchema.safeParse(input.disposition)
    if (!target.success || !parsed.success || !Number.isSafeInteger(input.version) || input.version < 1 || !input.clientKey?.trim() || input.clientKey.length > 200)
      return { refused: "conflict", why: "Disposition needs an exact report, positive version, target and valid evidence/reason." }
    const store = this.store()!
    const op = `report-action:${apex.thread}:${input.clientKey}`
    let disposition = parsed.data
    if (disposition.kind === "dispatch" || disposition.kind === "handoff") {
      const next = this.resolve(apex, disposition.to, false)
      const there = next && this.conversationOf(next.child)
      const requestId = disposition.request
      const request = there ? sentAs(this.deps.live.snapshot(there)?.requests ?? [], requestId) : undefined
      const sender = request && request.actor?.kind === "agent" ? store.sessionPlacement(request.actor.session) : undefined
      // Which of its conditions failed, said with what to send instead: one sentence for all left callers guessing.
      const unlinked = !next ? `${disposition.to} isn't a ${FIN_WORD} of this Thread: name one of yours by its name or Thread ID`
        : next.placed || next.remote ? `${next.name} runs on another device; dispatch only to a ${FIN_WORD} on this one, or resolve this action yourself`
        : store.hasReportActionOperation(op) ? undefined
        : edgeStopped(next) || (there && this.deps.archived?.(there)) ? `${next.name} is stopped or archived, so it can't take the work`
        : !request ? `request ${JSON.stringify(clipped(requestId, 80))} isn't a message ${next.name} holds: send it the work with agents_send first, and pass the ID that call returned as request`
        : sender?.thread !== apex.thread ? `that message to ${next.name} wasn't sent from this Thread`
        : request.status !== "queued" && request.status !== "dispatching" && request.status !== "completed" ? `that message to ${next.name} is ${request.status}, not delivered: send it again`
        : undefined
      if (unlinked || !next) return { refused: "conflict", why: `Dispatch/handoff hands this action to a ${FIN_WORD} with a message you sent it: ${unlinked}.` }
      disposition = { ...disposition, to: next.child }
    }
    try {
      const resolved = store.resolveReportAction({ parent: apex.thread, child: edge.child, report: input.report, version: input.version,
        target: target.data, disposition, op, at: this.now() })
      // Custody handed to a Fin closed as finished is work it owns again: it's open while it holds any.
      const owner = disposition.kind === "dispatch" || disposition.kind === "handoff" ? store.edges().of(disposition.to) : undefined
      if (owner && closedFinished(owner)) this.reopen(owner, "custody of an action")
      return resolved
    } catch (error) {
      return { refused: "conflict", why: `Disposition changed nothing: ${errorMessage({ error })}` }
    }
  }

  /** What was actually registered, from the kept report, its current owner, configured reader and durable claims. */
  private waitSubscriptions(edge: ThreadParent, report: Report): WaitSubscription[] {
    this.pulls.refresh()
    const claimed = this.store()!.pullWakesFor(edge.child).filter((wake) => wake.obsolete === undefined)
    return (report.waitingOn ?? []).map((wait): WaitSubscription => {
      if (wait.kind !== "pull-request") return { wait, state: "unsupported", why: "Recorded only: no automatic wake. Actions runs and main-commit checks are not supported watch targets. Arrange a verified external notification or keep an explicit owner to verify the outcome; a merged PR cannot stand in for main CI." }
      const pull = waitedPull(wait)
      if (!pull) return { wait, state: "unsupported", why: "No valid PR target; use its URL or owner/repo#number. No automatic wake was registered." }
      if (!this.deps.readPull) return { wait, state: "unavailable", why: "This host has no PR reader; no automatic wake was registered. Keep an explicit outcome owner or arrange a verified external notification." }
      if (!this.pullWaitHolds(edge.child, report.id, pull.key)) return { wait, state: "inactive", why: "This is no longer the Fin's current open wait; no new wake was registered." }
      const retained = pullWaitReports(this.store()!.reportsOf(edge.child), pull.key)
      const prefix = `pull-wake:${edge.child}:${retained[0]!.id}:${pull.key}:observation:`
      if (claimed.some(({ wait: key }) => key.startsWith(prefix) || retained.some((entry) => key === `pull-wake:${edge.child}:${entry.id}:${pull.key}`))) return { wait, state: "claimed", why: "An observed outcome has a durable delivery claim; this does not prove the Fin has heard it. Equivalent narration retains the dependency. New observations have separate claims; legacy claims without a cursor require withdrawing and re-registering the wait to re-arm it." }
      return { wait, state: "registered" }
    })
  }

  async send(caller: AgentCaller, input: AgentsSendInput): Promise<AgentsSendResult> {
    const began = performance.now()
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.to.startsWith(APEX_PREFIX) || input.to.startsWith(THREAD_PREFIX)) return this.sendToApex(apex, input, began)
    const edge = this.resolve(apex, input.to, false)
    if (!edge) {
      const sibling = this.siblingIn(apex, input.to)
      return sibling ? this.sendToSibling(apex, sibling.own, sibling.edge, input, began) : unknownFin(input.to)
    }
    const op = `send:${apex.session}:${input.clientKey}`
    const request = namedUuid(op)
    const kept = this.sent.get(op)
    if (kept) return kept.child === edge.child ? { ...kept, deduped: true } : { refused: "conflict", why: "This send key already addressed another Fin." }
    if (edge.placed) return this.sendAway(apex, edge, input, op, began)
    const own = input.text?.trim()
    let text: string
    let attachments: PromptAttachment[] = []
    let passedOnGrants: string[] | undefined
    if (input.forward) {
      // An Apex on another device sends the person's words with its call: their message is in its conversation there.
      const asked = apex.away ? (apex.away.forwards === undefined ? undefined : { text: apex.away.forwards, attachments: [] }) : this.personsMessage(apex)
      if (!asked) return this.refuse(op, "unavailable", "No message from the person is in this Thread to pass on: send your own words as text instead.")
      text = `${passedOn(YOUR_LEAD)}\n${asked.text}${own ? `\n\n${PASSED_ON_NOTE}\n${own}` : ""}`
      attachments = asked.attachments
      passedOnGrants = "id" in asked ? heldReferences([asked]).map((reference) => reference.ref) : []
    } else {
      if (!own) return this.refuse(op, "conflict", "A message needs text, or forward: true to pass on the person's.")
      text = `${fromAgent(YOUR_LEAD)}\n${own}`
    }
    const deliver = input.deliver ?? "queue"
    const attached = this.threadRefs(apex, input.context)
    if ("refused" in attached) return this.refuse(op, attached.refused, attached.why)
    // What it asked that its Apex heard is closed by this message once it takes it (`asideByMessage`): the Fin is told
    // so with the message, so a question this doesn't settle is asked again rather than dropped.
    const open = this.pendingReports(edge).filter(report => this.reachedApex(edge, report))
    const closes = open.map(report => report.id)
    if (open.length) text = `${text}\n\n${closesNote(open)}`
    this.toldBy(apex, edge, true)
    const sent = await this.deliver(edge, request, text, attachments, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, deliver, false, { closes, ...(passedOnGrants ? { passedOn: passedOnGrants } : { refs: attached }), ...(input.reply === "none" && { notification: true }), ...(input.expects === "answer" && input.reply !== "none" && { expects: "answer" as const }) })
    if ("refused" in sent) return this.refuse(op, sent.refused, sent.why)
    this.heardFrom(apex, edge)
    const answer: AgentsSent = { child: edge.child, name: edge.name, request, ...sent, ...(closes.length && !sent.deduped && { closes }) }
    this.sent.set(op, answer)
    if (sent.delivery === "steer") this.steered.set(request, { text, attachments })
    if (input.forward) this.routes.forwarded += 1
    else this.routes.sent += 1
    hostLog("agents", "send", { op, child: edge.child, request, deliver, delivery: sent.delivery, forward: input.forward ?? false, ms: Math.round(performance.now() - began) })
    return answer
  }

  /**
   * A message to a Fin placed elsewhere: its device delivers it as it delivers its own Apexes' (`mako:agents-send`),
   * under the same key, so a repeat is the same message there too. The person's message a `forward` passes on goes
   * with the call, in words; a Thread can't be attached across devices yet.
   */
  private async sendAway(apex: Apex, edge: ThreadParent, input: AgentsSendInput, op: string, began: number): Promise<AgentsSendResult> {
    if (input.context?.length) return this.refuse(op, "conflict", `A Thread can't be attached to a message for a ${FIN_WORD} on another device yet: its transcript is on this one. Say what it needs in the text.`)
    const asked = input.forward ? this.personsMessage(apex) : undefined
    if (input.forward && !asked) return this.refuse(op, "unavailable", "No message from the person is in this Thread to pass on: send your own words as text instead.")
    if (!input.forward && !input.text?.trim()) return this.refuse(op, "conflict", "A message needs text, or forward: true to pass on the person's.")
    const { answer: sent, epoch } = await this.touchPlaced<AgentsSent>(apex, edge, "mako:agents-send", { ...input, to: edge.child }, "deliver a message", asked?.text)
    if ("refused" in sent) {
      // No answer came, so whether it reached its Fin isn't known: it counts as at work until its device says.
      if (sent.lost) {
        const kept = this.store()!.keepPlaced(edge.child, { working: true, epoch })
        this.forget(edge.parent)
        if (kept) this.childMoved(kept, false)
      }
      return this.refuse(op, sent.refused, sent.why)
    }
    this.sent.set(op, sent)
    if (input.forward) this.routes.forwarded += 1
    else this.routes.sent += 1
    // A message opens a stopped delegation there, so it's open here too; and its Fin is at work on it until it reports.
    const open = edge.closedAt === undefined ? edge : this.store()!.reopenEdge(edge.child, this.now()) ?? edge
    const kept = this.store()!.keepPlaced(edge.child, { working: true, epoch, stop: undefined }) ?? open
    this.forget(edge.parent)
    this.childMoved(kept, false)
    hostLog("agents", "send", { op, child: edge.child, request: sent.request, delivery: sent.delivery, forward: input.forward ?? false, place: edge.asked.place ?? "", ms: Math.round(performance.now() - began) })
    return sent
  }

  /**
   * A message to an Apex, or another top-level Thread named to the sender
   * (`topThreads`): Mako's words, never the person's, naming the Thread that
   * sent it, after the other's turn unless the sender steers it into a turn
   * whose work is wrong; one idle takes it as its next turn. The turn that
   * answers it sends its reply back once, as the sender's wake
   * (`apexReplied`), which sends nothing on. At most `APEX_SENDS_PER_HOUR` go
   * from one Thread to another; a repeat of the key answers the first. Only the
   * top of a tree sends one: a Fin, a lead with Fins of its own too, reports
   * what it needs to its Apex, whose call it is to ask. The other's
   * conversation is read in first, so one this host hasn't read since it
   * started takes it as one in memory does. The message is kept in the store
   * before it's sent (`ApexMessage`), so the hour's count and the reply it's
   * owed outlast this host.
   */
  private async sendToApex(sender: Apex, input: AgentsSendInput, began: number): Promise<AgentsSendResult> {
    const op = `send:${sender.session}:${input.clientKey}`
    const store = this.store()!
    const above = store.edges().of(sender.thread)
    if (above) return this.refuse(op, "access", `Only a Thread at the top of a tree messages another, and this Thread is a ${FIN_WORD} of ${above.parent}. Report what you need from ${input.to} to your lead with agents_report: whether to ask is its call. Nothing was sent.`)
    // An API run's tree messages another Thread as the person would, on a place its key allows; the turn that answers
    // carries the run's binding (`turnBound`), so whatever that turn starts lands only where the key allows too.
    const bound = this.bindingOf(sender)
    const kept = this.sent.get(op)
    if (kept) return { ...kept, deduped: true }
    const ref = input.to.slice(input.to.startsWith(APEX_PREFIX) ? APEX_PREFIX.length : THREAD_PREFIX.length)
    const own = input.text?.trim()
    if (input.forward) return this.refuse(op, "conflict", `forward passes the person's message on to a ${FIN_WORD}: to another Thread, write everything it needs as text.`)
    if (!own) return this.refuse(op, "conflict", "A message needs text: everything the other Thread needs, in one message.")
    if (input.deliver === "interrupt") return this.refuse(op, "conflict", `Another Thread's turn is its own to end: queue (the default), or steer with why when its current work will break yours.`)
    const now = this.now()
    const by = askBy(input.by, now)
    if (by === "invalid") return this.refuse(op, "conflict", `by is an ISO time or a span from now like 2h or 30m, at most 7 days. Nothing was sent.`)
    const cause = this.mailCause(sender, input.re)
    if (cause === "unknown") return this.refuse(op, "conflict", `re names no message this Thread was sent: copy the ID from the message's header, or leave re out. Nothing was sent.`)
    // `re` names what this follows: an answer to it unless a kind says otherwise, and never an answer to an answer.
    const kind: ApexMailKind = input.kind ?? (input.re !== undefined ? "answer" : "ask")
    if (cause?.mail?.kind === "answer" && kind === "answer") return this.refuse(op, "answered", `That was an answer, which is owed nothing. Send a new ask, without re, only if you need something new. Nothing was sent.`)
    const target = this.otherApexNamed(sender, ref)
    if ("refused" in target) {
      await this.deps.readAccountApexes?.()
      const remote = this.remoteApexNamed(sender, ref)
      if (remote && "refused" in remote) return remote
      if (remote) {
        const away = bound && (await this.apiRunRefusalFor(bound, remote.place.kind === "cloud" ? { kind: "cloud" } : { kind: "device", device: remote.place.device, name: remote.place.name ?? remote.name }))
        if (away) return this.refuse(op, "place-unavailable", `${APEX_PREFIX}${remote.name} runs on ${placeWords(remote)}: ${away} Nothing was sent.`)
        return this.sendRemote(sender, remote, input, { op, text: own, kind, cause, now, began, ...(by !== undefined && { by }), ...(bound && { bound }) })
      }
      return this.withRemoteNames(sender, target)
    }
    const name = `${store.apex(target.thread) ? APEX_PREFIX : THREAD_PREFIX}${target.title ?? target.thread}`
    const here = bound && (await this.apiRunHandRefusal(bound, name))
    if (here) return this.refuse(op, "place-unavailable", `${here} Nothing was sent.`)
    const targetSession = store.thread(ThreadIdSchema.parse(target.thread))?.sessions[0]
    const id = apexMailIdOf(sender.session, input.clientKey)
    const chain = apexMailChainAfter(id, kind, cause && causeOf(cause))
    const guarded = chainGuard(kind, chain, targetSession, name, (session) => this.apexNameOfSession(session))
    if (guarded) return this.refuse(op, guarded.refused, guarded.why)
    const request = namedUuid(op)
    // Work from an API run's tree, which the account never carries on this device: it's told, so the answering turn's
    // Fins placed on another device are held to the key there. Without its word they're refused there, never unbound.
    if (bound && this.deps.apiRunHanded && !store.apexMessage(request)) {
      const handed = { sender: sender.thread, apex: target.thread, mail: id, key: bound.key, ...(bound.handed !== undefined && { via: bound.handed }) }
      let why: string | undefined
      try {
        why = await this.deps.apiRunHanded(handed)
      } catch (error) {
        why = errorMessage({ error })
      }
      hostLog("agents", why ? "an API run's handoff wasn't registered with the account" : "an API run's handoff is registered with the account", { ...handed, ...(why && { why }) })
    }
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
    // One kept already was counted as it was sent: a repeat of it past the limit still answers the first.
    const recent = store.apexMessage(request) ? [] : store.apexSends(sender.thread, target.thread, now - HOUR_MS)
    if (kind !== "answer" && recent.length >= APEX_SENDS_PER_HOUR) {
      const minutes = Math.max(1, Math.ceil((recent[0]! + HOUR_MS - now) / 60_000))
      return this.refuse(op, "rate-limited", `${name} had ${APEX_SENDS_PER_HOUR} messages from you in the last hour; the next can go in ${minutes} min. Put everything into one message then, or decide it yourself. Nothing was sent.`)
    }
    const conversation = target.conversation
    // Read in, not only listed: a repeat of the key is found among its requests, and its harness is known.
    if (!this.deps.live.held(conversation) && !(await this.deps.live.readIn([conversation], "read in a Thread another messages"))) return this.refuse(op, "unavailable", "Mako is stopping on this device.")
    const ready = this.ready(conversation)
    if (ready === "gone") return this.refuse(op, "unavailable", `${name}'s conversation isn't on this device.`)
    const senderName = this.apexNameOf(sender)
    const mail = { id, kind, from: { session: SessionIdSchema.parse(sender.session), thread: ThreadIdSchema.parse(sender.thread), name: senderName, handle: this.handleOf(sender.thread) }, chain, ...(input.task && { task: input.task.slice(0, 200) }), ...(by !== undefined && { by }), ...(input.re !== undefined && { re: input.re }) }
    const harness = this.deps.live.session(conversation)?.harness
    const record = { request, sender: { thread: ThreadIdSchema.parse(sender.thread), session: SessionIdSchema.parse(sender.session) }, thread: ThreadIdSchema.parse(target.thread), conversation, label: `"${target.title ?? target.thread}" (${harness ? this.deps.harnessLabel(harness) : "Thread"})`, fin: { name: target.title ?? target.thread, ...(harness && { harness }) }, at: now, mail, ...(bound && { bound }) }
    let sent: Delivered
    if (kind === "fyi") {
      // An fyi wakes nobody: it's kept for its recipient's next turn to read, whoever starts that turn.
      const { existed } = store.keepApexMessage({ ...record, notification: true, mail: { ...mail, text: own.slice(0, 4_000) } })
      sent = { delivery: "queued", hears: `${name} reads it at the start of its next turn; nothing wakes it for this.`, ...(existed && { deduped: true as const }) }
    } else {
      const text = `${fromApex(senderTitleOf(store, this.deps.live, sender))}\n${apexNote(sender.thread)}${kindNote(kind, input.task, by, now)}\n\n${own}`
      if (this.deps.live.held(conversation)?.requests.some((asked) => asked.id === request)) sent = { delivery: "queued", hears: `${name} already has it.`, deduped: true }
      else {
        const session = SessionIdSchema.parse(sender.session)
        // Kept before it's sent: a host that stops between the two has counted it, and its repeat sends it.
        const { existed } = store.keepApexMessage({ ...record, ...(input.reply === "none" && { notification: true as const }) })
        queueMicrotask(() => this.apexes?.healthMoved())
        try {
          this.deps.live.submit(conversation, request, text, [], undefined, undefined, undefined, { kind: "agent", session }, input.reply === "none" ? { notification: true } : {})
        } catch (error) {
          if (!existed) store.dropApexMessage(request)
          throw error
        }
        const queued = this.queuedDelivery(conversation, name, ready)
        sent = queued
        if (ready !== "idle" && input.deliver === "steer") {
          const running = this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching")?.id
          const steered = await this.steerInto(conversation, name, request, text, [])
          if ("why" in steered) sent = { ...queued, hears: `${name} hears it when its current turn ends, as its next message: ${steered.why}` }
          else {
            sent = steered
            if (running) store.steerApexMessage(request, running)
          }
        }
      }
    }
    const answer: AgentsSent = { child: target.thread, name, request, ...sent }
    this.sent.set(op, answer)
    hostLog("agents", "send apex", { op, to: target.thread, request, kind, deliver: input.deliver ?? "queue", delivery: sent.delivery, hop: chain.hop, ms: Math.round(performance.now() - began) })
    return answer
  }

  /**
   * A message to an Apex on another host, through the account (`ApexMailOutbox`): kept here, posted, and answered with
   * where it waits. The account refuses what the guardrails do (a pair's hour, a task's hops, a handback) as this host
   * would, with when the limit frees; a post with no answer stays kept and goes on its own once the account answers.
   */
  private async sendRemote(sender: Apex, target: AccountApex, input: AgentsSendInput, sending: { op: string; text: string; kind: ApexMailKind; cause: ApexMessage | undefined; now: number; began: number; by?: number; bound?: ApiRunBound }): Promise<AgentsSendResult> {
    const { op, text, kind, cause, now, began, by, bound } = sending
    const name = `${APEX_PREFIX}${target.name}`
    const where = placeWords(target)
    if (!this.mailbox || !this.deps.mail?.open()) return this.refuse(op, "unavailable", `${target.name} runs on ${where}, and this host can't reach Mako's cloud to send it mail right now (signed out, or a cloud without Apex mail yet). Nothing was sent: decide it yourself, or put it under Waiting on you for the person.`)
    const id = apexMailIdOf(sender.session, input.clientKey)
    const chain = apexMailChainAfter(id, kind, cause && causeOf(cause))
    const guarded = chainGuard(kind, chain, target.session, name, (session) => this.apexNameOfSession(session))
    if (guarded) return this.refuse(op, guarded.refused, guarded.why)
    const steer = input.deliver === "steer"
    const mail: ApexMail = {
      id,
      from: { session: sender.session, thread: sender.thread, name: this.apexNameOf(sender), handle: this.handleOf(sender.thread) },
      to: { session: target.session, name: target.name.slice(0, 60) },
      kind,
      chain,
      text: text.slice(0, 4_000),
      ...(input.re !== undefined && { re: input.re }),
      ...(input.task && { task: input.task.slice(0, 200) }),
      ...(by !== undefined && { by }),
      ...(steer && { deliver: "steer" as const, why: (input.why?.trim() || "its current work must hear this now").slice(0, 400) }),
      // Its turn there is held to the API run's key, as one here would be.
      ...(bound && { bound }),
    }
    const sent = await this.mailbox.send(mail)
    let answer: AgentsSent
    if ("held" in sent) answer = { child: target.thread, name, request: id, delivery: "queued", hears: `Kept on this device (${sent.held}). It goes to ${target.name} through the account on its own as soon as it can; don't send it again.` }
    else if (!sent.answer.admitted && sent.answer.reason !== "full") return this.refuse(op, mailRefusal(sent.answer.reason), mailRefusedWords(sent.answer.reason, target.name, sent.answer.retryAt, this.chainNames(chain)))
    else answer = { child: target.thread, name, request: id, delivery: "queued", hears: sent.answer.admitted ? heldWords(target.name, sent.answer.owner, now) : mailRefusedWords("full", target.name, undefined, []) }
    this.sent.set(op, answer)
    hostLog("agents", "send apex away", { op, to: target.session, id, kind, place: target.place.kind, hop: chain.hop, posted: "held" in sent ? "kept" : sent.answer.admitted ? "admitted" : sent.answer.reason, ms: Math.round(performance.now() - began) })
    return answer
  }

  /**
   * The person sends a task another Apex handed this one back to it (`mako:apex-send-back`, design §33.3). It's their
   * decision, so the handback rule, which stops an Apex doing it, doesn't stop them. It goes as a handoff from this Apex
   * answering the one it came as (`re`), here or through the account, and its header says the person sent it back; it
   * owes no reply. Its chain keeps its root and hop, less the Apex it goes back to, so that Apex can't hand it here again
   * without the person. The handoff it came as is owed nothing now: it leaves this Apex's queue if it hasn't started,
   * and an Apex that took it is told once. Its key is the handoff's own, so a repeat is the same message.
   */
  async sendBack(conversation: string, request: string): Promise<ApexSentBack | AgentRefused> {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store?.writable || !placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    const handed = store.apexMessage(request)
    const mail = handed?.mail
    if (!handed || !mail || handed.thread !== placed.thread || mail.kind !== "handoff" || mail.back) return { refused: "conflict", why: "That isn't a task another Apex handed this one." }
    const to = mail.from
    if (handed.sentBack) return { to: to.name, at: handed.sentBack.at, deduped: true }
    const now = this.now()
    const sender: Apex = { session: placed.session, thread: placed.thread, conversation }
    const clientKey = `back-${namedUuid(request)}`
    const id = apexMailIdOf(placed.session, clientKey)
    const chain = { root: mail.chain.root, hop: mail.chain.hop, path: mail.chain.path.filter((session) => session !== to.session) }
    const asked = this.deps.live.held(handed.conversation)?.requests.find((each) => each.id === request)
    const text = ((asked && mailWords(asked.text)?.body) || mail.text || `The task${mail.task ? ` ${mail.task}` : ""} you handed ${this.apexNameOf(sender)}.`).slice(0, 4_000)
    const from = { session: SessionIdSchema.parse(placed.session), thread: ThreadIdSchema.parse(placed.thread), name: this.apexNameOf(sender), handle: this.handleOf(placed.thread) }
    if (mail.remote) {
      if (!this.mailbox) return { refused: "unavailable", why: `${to.name} runs on another device, and this host can't send it mail through Mako's cloud.` }
      const out: ApexMail = { id, from, to: { session: to.session, name: to.name.slice(0, 60) }, kind: "handoff", re: mail.id, chain, ...(mail.task && { task: mail.task }), text }
      // Kept under the handoff it answers, which settles it: one the account holds back for a while goes on its own.
      const sent = await this.mailbox.send(out, request)
      if ("answer" in sent && !sent.answer.admitted && sent.answer.reason !== "rate" && sent.answer.reason !== "full") return { refused: mailRefusal(sent.answer.reason), why: `It didn't go back to ${to.name}: ${apexMailRefusalText(sent.answer.reason)}` }
    } else {
      const there = this.conversationFor(to.thread)
      if (!there || this.deps.archived?.(there)) return { refused: "unavailable", why: `${to.name} isn't on this device any more.` }
      if (!this.deps.live.held(there) && !(await this.deps.live.readIn([there], "read in an Apex the person sent a task back to"))) return { refused: "unavailable", why: "Mako is stopping on this device." }
      if (this.ready(there) === "gone") return { refused: "unavailable", why: `${to.name}'s conversation isn't on this device.` }
      const back = namedUuid(`send:${placed.session}:${clientKey}`)
      if (!this.deps.live.held(there)?.requests.some((each) => each.id === back)) {
        const header = mailHeader({ id, kind: "handoff", from, chain, ...(mail.task && { task: mail.task }) }, now, true)
        const { existed } = store.keepApexMessage({ request: back, sender: { thread: from.thread, session: from.session }, thread: to.thread, conversation: there, label: `Apex "${from.name}"`, fin: { name: from.name }, at: now, notification: true, mail: { id, kind: "handoff", from, chain, re: mail.id, back: "person", text, ...(mail.task && { task: mail.task }) } })
        try {
          this.deps.live.submit(there, back, `${header}\n\n${text}`, [], undefined, undefined, undefined, { kind: "agent", session: from.session }, { notification: true })
        } catch (error) {
          if (!existed) store.dropApexMessage(back)
          throw error
        }
      }
    }
    // It's this Apex's no more: out of its queue if it hasn't started on it, else told once after its turn.
    if (asked && (asked.status === "queued" || asked.status === "held")) this.deps.live.editQueued(handed.conversation, { requestId: asked.id, expectedText: asked.text, change: { kind: "remove" } })
    else this.apexes?.tell(handed.conversation, `send-back:${request}`, `The person sent ${to.name}'s handoff${mail.task ? ` (${mail.task})` : ""} back to ${to.name}: it isn't yours any more. Stop work on it, and take it out of your plan.`)
    const marked = store.markApexSentBack(request, { at: now, id })
    // It's owed no more: the rail row's count drops.
    queueMicrotask(() => this.apexes?.healthMoved())
    hostLog("agents", "send back", { request, id, to: to.session, remote: mail.remote === true, withdrawn: asked?.status === "queued" || asked?.status === "held" })
    return { to: to.name, at: marked?.sentBack?.at ?? now }
  }

  /**
   * The message a send answers or follows: the one `re` names, or else the one this Thread's running turn answers (a
   * handoff or an ask it was sent), so what it sends because of it carries that message's chain. `unknown` when `re`
   * names none this Thread was sent.
   */
  private mailCause(sender: Apex, re: string | undefined): ApexMessage | "unknown" | undefined {
    const store = this.store()!
    if (re !== undefined) {
      const session = /^m:([^:]+):(.+)$/.exec(re)
      const found = store.apexMessage(namedUuid(`mail:${re}`)) ?? (session ? store.apexMessage(namedUuid(`send:${session[1]}:${session[2]}`)) : undefined)
      return found && found.thread === sender.thread ? found : "unknown"
    }
    const running = sender.conversation ? this.deps.live.held(sender.conversation)?.requests.find((asked) => asked.status === "dispatching")?.id : undefined
    return running ? store.apexMessagesAnsweredBy(running).find((message) => message.thread === sender.thread) : undefined
  }

  /** An Apex's own name as other Apexes read it: its profile's, else its Thread's title. */
  private apexNameOf(apex: Pick<Apex, "thread" | "session" | "conversation">): string {
    const store = this.store()
    const named = store?.apex(apex.thread)?.name ?? store?.thread(ThreadIdSchema.parse(apex.thread))?.title ?? (apex.conversation && this.deps.live.session(apex.conversation)?.title)
    return (named || `Thread ${this.handleOf(apex.thread)}`).slice(0, 60)
  }

  /** The name of the Apex a Session is, here or on the account's list; its Session's start otherwise. */
  private apexNameOfSession(session: string): string {
    const here = this.store()?.sessionPlacement(SessionIdSchema.parse(session))?.thread
    if (here) return this.apexNameOf({ thread: here, session })
    return this.deps.accountApexes?.().find((apex) => apex.session === session)?.name ?? `Session ${session.slice(0, 8)}`
  }

  private chainNames(chain: ApexMailChain): string[] {
    return chain.path.map((session) => this.apexNameOfSession(session))
  }

  /**
   * One of the person's Apexes on another host, by its name, its Thread or its handle, as the account lists it: never
   * this Thread's own. A name two share is refused with their handles.
   */
  private remoteApexNamed(caller: Apex, ref: string): AccountApex | AgentRefused | undefined {
    const listed = this.elsewhereApexes(caller)
    const words = ref.trim().toLowerCase()
    const byName = listed.filter((apex) => apex.thread === ref.trim() || apex.session === ref.trim() || apex.name.trim().toLowerCase() === words)
    if (byName.length === 1) return byName[0]!
    if (byName.length > 1) return { refused: "unknown-apex", why: `${byName.length} Apexes are named ${ref}: name one by its handle: ${byName.map((apex) => `${APEX_PREFIX}${threadHandle(apex.thread, apex.folder)}`).join(", ")}. Nothing was sent.` }
    const code = handleCode(ref)
    if (code === undefined) return undefined
    const coded = listed.filter((apex) => threadCode(apex.thread).startsWith(code))
    return coded.length === 1 ? coded[0] : undefined
  }

  /** The person's Apexes the account lists that run on other hosts: none of this host's own, nor the caller's. */
  private elsewhereApexes(caller: Pick<Apex, "thread" | "session">): AccountApex[] {
    const store = this.store()
    return (this.deps.accountApexes?.() ?? []).filter((apex) => apex.thread !== caller.thread && apex.session !== caller.session && !store?.conversationsOf(apex.session).length)
  }

  /** A refusal naming no Thread here, with the Apexes on the person's other devices added to what it lists. */
  private withRemoteNames(caller: Apex, refused: AgentRefused): AgentRefused {
    const listed = this.elsewhereApexes(caller).slice(0, 8)
    if (!listed.length || refused.refused !== "unknown-apex") return refused
    return { ...refused, why: `${refused.why} On the person's other devices and in the cloud: ${listed.map((apex) => `${APEX_PREFIX}${apex.name} (${placeWords(apex)})`).join(", ")}.` }
  }

  /**
   * `mako:apex-fin-call`: one of an Apex's operations on a Fin it placed here, relayed by the account for an Apex that
   * runs in the cloud now (`@mako/protocol/apex-cloud`), which has no device's sign-in to call this device with. Only
   * the account relays one (`account`, read from how the call came, `accountCall`), for that Apex's own Thread, having
   * held it to a Fin its tree has on record here; this host holds it again to its own edges: the Fin's edge names that
   * Apex's Thread and Session (`resolve`). The operation is then the one a device's Apex makes, answered the same way.
   */
  async relayed(call: ApexFinRelayed, account?: string): Promise<object> {
    const read = ApexFinCallSchema.safeParse(call)
    if (account === undefined || !read.success || account !== read.data.caller.thread)
      return { refused: "access", why: `Only the account relays a lead's call for a ${FIN_WORD} here, for that lead's own Thread.` } satisfies AgentRefused
    const { channel, child } = read.data
    // Its Fin is the one the account held the call to, whatever else the input says.
    const input = channel === "mako:agents-list" ? read.data.input : { ...read.data.input, [channel === "mako:agents-send" || channel === "mako:agents-answer" ? "to" : "child"]: child }
    if (channel === "mako:agents-list" && input.scope !== undefined && input.scope !== "children")
      return { refused: "access", why: `A relayed list reads the ${FIN_WORD}s a lead placed here, and nothing else of this device.` } satisfies AgentRefused
    // Read as this host reads the same call on its own socket, by the call's own schema.
    const args = hostCallSchema(channel).safeParse([read.data.caller, input])
    if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
    const [caller, asked] = args.data
    if (caller.kind !== "apex") return { refused: "access", why: "A relayed call is a lead's." } satisfies AgentRefused
    // The grant this device gave that Apex: held under the person's protection mode before anything here moves.
    const named = this.deps.accountApexes?.().find((apex) => apex.thread === read.data.caller.thread)?.name
    const trusted = await this.deps.relayedTrust?.(read.data, named ? `${APEX_PREFIX}${named}` : "a Thread in the cloud")
    if (trusted && !trusted.run) return { refused: "access", why: `This device refused it (${trusted.refusal}): ${trusted.why}` } satisfies AgentRefused
    return this.relayedOperation(channel, caller, asked)
  }

  /**
   * `mako:apex-cloud-fin-call`: a cloud Apex's call on a Fin it placed on this cloud machine, or the start or cancel of
   * one, relayed by the account (`@mako/protocol/apex-cloud`'s `ApexCloudFinCall`), which held it to a Fin the Apex's
   * machine reserved here and stamped where the Apex runs. Only a cloud machine takes one, from the account alone
   * (`account`, read from how the call came), for that Apex's own Thread: a cloud machine hears a runtime's call from
   * the account and nobody else. A start's or a cancel's `parent` must be the caller; a list, a read, a message, an
   * answer and a stop are then held to this host's own edges, as a device's relayed call is.
   */
  async relayedCloud(call: ApexCloudFinRelayed, account?: string): Promise<object> {
    const read = ApexCloudFinCallSchema.safeParse(call)
    if (!this.places?.relays() || account === undefined || !read.success)
      return { refused: "access", why: `Only the account relays a cloud lead's call for a ${FIN_WORD} on a cloud machine.` } satisfies AgentRefused
    const { channel, child, caller: called } = read.data
    if (channel === "mako:agents-capabilities") return this.capabilities()
    if (!called || account !== called.thread) return { refused: "access", why: `The account relays a cloud lead's call for that lead's own Thread alone.` } satisfies AgentRefused
    if (channel === "mako:agents-place" || channel === "mako:agents-cancel") {
      const lead = (parent: { device: string; thread: string; session: string }) => parent.thread === called.thread && parent.session === called.session && parent.device === called.device
      const misnamed = { refused: "access", why: "A relayed start names its caller as its lead." } satisfies AgentRefused
      if (channel === "mako:agents-place") {
        const args = hostCallSchema("mako:agents-place").safeParse([read.data.input])
        if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
        const [input] = args.data
        return lead(input.parent) ? this.place(input, true) : misnamed
      }
      const args = hostCallSchema("mako:agents-cancel").safeParse([read.data.input])
      if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
      const [input] = args.data
      return lead(input.parent) ? this.cancel(input, true) : misnamed
    }
    // Its Fin is the one the account held the call to, whatever else the input says.
    const input = channel === "mako:agents-list" ? read.data.input : { ...read.data.input, [channel === "mako:agents-send" || channel === "mako:agents-answer" ? "to" : "child"]: child }
    if (channel === "mako:agents-list" && input.scope !== undefined && input.scope !== "children")
      return { refused: "access", why: `A relayed list reads the ${FIN_WORD}s a lead placed here, and nothing else of this machine.` } satisfies AgentRefused
    const args = hostCallSchema(channel).safeParse([called, input])
    if (!args.success) return { refused: "conflict", why: `That ${channel} isn't one this host reads: ${z.prettifyError(args.error)}` } satisfies AgentRefused
    const [caller, asked] = args.data
    if (caller.kind !== "apex") return { refused: "access", why: "A relayed call is a lead's." } satisfies AgentRefused
    return this.relayedOperation(channel, caller, asked)
  }

  /** A relayed call's operation, read by its own schema, as its caller's on this host's own socket. */
  private relayedOperation(channel: ApexFinRelayed["channel"], caller: ApexCaller, asked: AgentsListInput | AgentsReadInput | AgentsSendInput | AgentsAnswerInput | AgentsStopInput): Promise<object> {
    this.relayedCallers.add(caller)
    switch (channel) {
      case "mako:agents-list":
        // SAFETY: read by `mako:agents-list`'s own schema just above.
        return this.list(caller, asked as AgentsListInput)
      case "mako:agents-read":
        // SAFETY: read by `mako:agents-read`'s own schema just above.
        return this.read(caller, asked as AgentsReadInput)
      case "mako:agents-send":
        // SAFETY: read by `mako:agents-send`'s own schema just above.
        return this.send(caller, asked as AgentsSendInput)
      case "mako:agents-answer":
        // SAFETY: read by `mako:agents-answer`'s own schema just above.
        return this.answer(caller, asked as AgentsAnswerInput)
      case "mako:agents-stop":
        // SAFETY: read by `mako:agents-stop`'s own schema just above.
        return this.stop(caller, asked as AgentsStopInput)
    }
  }

  /**
   * `mako:apex-mail`: a message the account delivers from another host's Apex to one of this host's, or one of this
   * host's own given back. Only the account delivers one (`account`, read from how the call came), and it's read
   * again as a delivery before anything is kept. Kept once by its ID before it's acknowledged, so a second delivery is
   * `deduped`. An ask or a handoff is its recipient's next message, owed one reply that goes back through the account
   * when its turn ends; an answer wakes the Apex that asked, once; an fyi wakes nobody and rides its next turn.
   */
  async mail(input: ApexMailCall, account?: string): Promise<ApexMailAcked> {
    if (account === undefined) return { refused: "unknown-recipient", why: "Mail between Apexes on different hosts comes from the account alone." }
    const parsed = ApexMailDeliverySchema.safeParse(input)
    if (!parsed.success) return { refused: "unknown-recipient", why: "That isn't a message between Apexes." }
    const delivery = parsed.data
    const { mail } = delivery
    const store = this.store()
    // No store: nothing could be kept, so nothing is acknowledged and the account tries again.
    if (!store?.writable) return { refused: "unknown-recipient", why: "This host's Thread store isn't open." }
    const addressee = apexMailAddressee(delivery)
    const conversation = this.conversationOfSession(addressee)
    const thread = conversation ? store.journalPlacement(conversation)?.thread : undefined
    if (!conversation || !thread) return { refused: "stale-owner", why: "That Session doesn't run on this host now." }
    if (this.deps.archived?.(conversation)) return { refused: "archived", why: "The person archived that Apex." }
    const request = namedUuid(`mail:${mail.id}${delivery.returned ? ":returned" : ""}`)
    if (store.apexMessage(request)) return { heard: true, deduped: true }
    const front = this.frontOf(thread, addressee) ?? conversation
    const now = this.now()
    const from = { session: SessionIdSchema.parse(mail.from.session), thread: ThreadIdSchema.parse(mail.from.thread), name: mail.from.name, ...(mail.from.handle && { handle: mail.from.handle }) }
    const meta = { id: mail.id, remote: true as const, from, chain: mail.chain, ...(mail.task && { task: mail.task }), ...(mail.by !== undefined && { by: mail.by }), ...(mail.re && { re: mail.re }) }
    const record = { request, sender: { thread: from.thread, session: from.session }, thread: ThreadIdSchema.parse(thread), conversation: front, label: `Apex "${mail.from.name}"`, fin: { name: mail.from.name }, at: now, ...(mail.bound && { bound: mail.bound }) }
    if (delivery.returned) {
      const to = mail.to.name ?? "the other Apex"
      const why = delivery.returned.why === "archived" ? `${to} was archived before it read it` : `${to}'s device hasn't been on since you sent it, 7 days ago`
      store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "fyi", text: `Not delivered: ${why}. Your ${mail.kind}: "${noteLine(mail.text, 200)}". Decide it yourself, or put it under Waiting on you.` } })
      hostLog("apex-mail", "returned", { id: mail.id, why: delivery.returned.why, conversation: front })
      return { heard: true }
    }
    if (mail.kind === "fyi") {
      store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "fyi", text: mail.text } })
      hostLog("apex-mail", "fyi kept", { id: mail.id, conversation: front, seq: delivery.seq })
      return { heard: true }
    }
    if (mail.kind === "answer") {
      const kept = store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "answer" }, reply: { status: "done", summary: mail.text, from: from.session, at: now } })
      this.wakes.notice(front, this.rootOf(thread), { id: `notice:${REPLY_PREFIX}mail:${mail.id}`, report: { id: `${REPLY_PREFIX}mail:${mail.id}`, child: from.thread, status: "done", summary: mail.text, ownerGeneration: this.generation, at: now }, label: kept.message.label, fin: { name: mail.from.name }, from: from.session, reply: true })
      store.settleApexMessage(request, now)
      hostLog("apex-mail", "answer heard", { id: mail.id, re: mail.re, conversation: front })
      return { heard: true }
    }
    if (!this.deps.live.held(front) && !(await this.deps.live.readIn([front], "read in an Apex another host's Apex wrote to"))) return { refused: "unknown-recipient", why: "Mako is stopping on this host." }
    const ready = this.ready(front)
    if (ready === "gone") return { refused: "stale-owner", why: "That Apex's conversation isn't on this host." }
    // A task the person sent back here: its header says so, and it owes its sender no reply.
    const back = sentBackMail(mail)
    const text = `${mailHeader(mail, now, back)}\n\n${mail.text}`
    const { existed } = store.keepApexMessage({ ...record, ...(back && { notification: true as const }), mail: { ...meta, kind: mail.kind, ...(back && { back: "person" as const }) } })
    queueMicrotask(() => this.apexes?.healthMoved())
    if (existed) return { heard: true, deduped: true }
    try {
      this.deps.live.submit(front, request, text, [], undefined, undefined, undefined, { kind: "agent", session: from.session }, back ? { notification: true } : {})
    } catch (error) {
      store.dropApexMessage(request)
      hostWarn("apex-mail", "couldn't queue", { id: mail.id, conversation: front, error: errorMessage({ error }) })
      return { refused: "unknown-recipient", why: "It couldn't be queued in that Apex's conversation; the account tries again." }
    }
    if (ready !== "idle" && mail.deliver === "steer") {
      const running = this.deps.live.held(front)?.requests.find((asked) => asked.status === "dispatching")?.id
      const steered = await this.steerInto(front, `Apex "${mail.from.name}"`, request, text, [])
      if (!("why" in steered) && running) store.steerApexMessage(request, running)
    }
    hostLog("apex-mail", "delivered", { id: mail.id, kind: mail.kind, conversation: front, seq: delivery.seq, hop: mail.chain.hop, ready })
    return { heard: true }
  }

  /**
   * The reply a turn gave mail from another host's Apex, sent back through the account: an ask's as its answer, a
   * handoff's as an fyi with what was done. Settled once the account admits it, so a host that stops first sends it
   * again from its outbox.
   */
  private async mailReply(ask: ApexMessage): Promise<void> {
    const { reply, mail } = ask
    if (!reply || !mail || !this.mailbox) return
    const kind: ApexMailKind = mail.kind === "ask" ? "answer" : "fyi"
    const id = apexMailIdOf(reply.from, `re-${namedUuid(mail.id)}`)
    const name = this.apexNameOf({ thread: ask.thread, session: reply.from })
    const said = kind === "answer" ? reply.summary : `What I did with the task you handed me${mail.task ? ` (${mail.task})` : ""}: ${reply.summary}`
    const out: ApexMail = {
      id,
      from: { session: reply.from, thread: ask.thread, name, handle: this.handleOf(ask.thread) },
      to: { session: mail.from.session, name: mail.from.name },
      kind,
      re: mail.id,
      chain: apexMailChainAfter(id, kind, { chain: mail.chain, from: mail.from }),
      ...(mail.task && { task: mail.task }),
      text: (reply.status === "failed" ? `(Its turn ended without finishing.) ${said}` : said).slice(0, 4_000),
    }
    const sent = await this.mailbox.send(out, ask.request)
    if ("answer" in sent) this.mailSettled(out, sent.answer, ask.request)
  }

  /**
   * The account admitted mail, or refused it for good. An answer this host owed is settled either way; a message an
   * Apex sent that was refused after its send had answered (it was kept, then posted later) is told to that Apex,
   * once, in its next turn, since it believed it went.
   */
  private mailSettled(mail: ApexMail, answer: ApexMailAnswer, request: string | undefined): void {
    if (request) this.apexHeard(request)
    if (answer.admitted || request) {
      if (!answer.admitted) hostWarn("apex-mail", "reply refused", { id: mail.id, reason: answer.reason })
      return
    }
    const store = this.store()
    const conversation = this.conversationOfSession(mail.from.session)
    if (!store?.writable || !conversation) return
    const now = this.now()
    store.keepApexMessage({ request: namedUuid(`mail:${mail.id}:refused`), sender: { thread: ThreadIdSchema.parse(mail.from.thread), session: SessionIdSchema.parse(mail.from.session) }, thread: ThreadIdSchema.parse(mail.from.thread), conversation, label: "Mako", fin: { name: "Mako" }, at: now, notification: true, mail: { id: mail.id, kind: "fyi", from: { session: SessionIdSchema.parse(mail.from.session), thread: ThreadIdSchema.parse(mail.from.thread), name: "Mako" }, chain: mail.chain, text: `Your ${mail.kind} to ${mail.to.name ?? "another Apex"} wasn't delivered after all: ${mailRefusedWords(answer.reason, mail.to.name ?? "it", answer.retryAt, this.chainNames(mail.chain))}` } })
  }

  /** Mako tells an Apex something once, in its next turn, waking nobody: an fyi of Mako's own, kept like any other. */
  tellApex(thread: string, text: string): void {
    const store = this.store()
    const conversation = this.conversationOf(thread)
    const session = conversation ? store?.journalPlacement(conversation)?.session : undefined
    if (!store?.writable || !conversation || !session) return
    const now = this.now()
    const id = `mako:${thread}:${now}`
    const own = { thread: ThreadIdSchema.parse(thread), session: SessionIdSchema.parse(session) }
    store.keepApexMessage({ request: namedUuid(id), sender: own, thread: own.thread, conversation, label: "Mako", fin: { name: "Mako" }, at: now, notification: true, mail: { id, kind: "fyi", from: { ...own, name: "Mako" }, chain: { root: id, hop: 0, path: [] }, text: text.slice(0, 4_000) } })
  }

  /** The fyis this conversation was sent since its last turn, read once by the turn that starts now. */
  private fyiNote(conversation: string): string[] {
    const store = this.store()
    if (!store?.writable) return []
    const fyis = store.unreadFyis(conversation)
    if (!fyis.length) return []
    const now = this.now()
    for (const fyi of fyis) store.settleApexMessage(fyi.request, now)
    return fyiLines(fyis.map((fyi) => ({ from: fyi.mail?.from.name ?? fyi.label, text: fyi.mail?.text ?? "", at: fyi.at, ...(fyi.mail?.task && { task: fyi.mail.task }) })))
  }

  /**
   * An Apex answers what one of its Fins waits on, within its own access: the
   * person's access mode is the grant, so an Apex on full access answers its
   * Fins' approvals as the person would, and one on any mode answers their
   * questions, which grant nothing. Or it leaves the ask to the person.
   */
  async answer(caller: AgentCaller, input: AgentsAnswerInput): Promise<AgentsAnswerResult> {
    const began = performance.now()
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    // A surviving supervisor may answer only the retained, public decision it inherited. It cannot
    // approve a tool, address a helper by a possibly repeated name, or redirect its work.
    const direct = this.resolve(apex, input.to, false)
    const edge = direct ?? this.store()!.edges().of(input.to)
    if (!edge) return unknownFin(input.to)
    const op = `answer:${apex.session}:${input.clientKey}`
    if (!direct) {
      const route = this.decisionRoute(edge)
      if (apex.away || !input.ask || input.allow !== undefined || input.person || route === edge ||
        route.parent !== apex.thread || !apex.conversation || this.frontOf(route.parent, route.parentSession) !== apex.conversation ||
        (!this.leadQuestions(edge).some(report => report.id === input.ask) && this.store()!.answerOf(input.ask)?.op !== op))
        return unknownFin(input.to)
    }
    const repeat = this.repeatOf(edge, op, input.ask)
    if (repeat) return repeat
    if (edge.placed && !edge.placed.routed && (input.ask !== undefined || this.pendingReports(edge).length > 1)) return { refused: "unsupported", why: "Exact report-ask selection for a placed Fin needs a verified receiver capability; this host does not negotiate it. Answer that specific ID on the Fin's owning device." }
    // A Fin placed elsewhere is answered by its device, which holds its question and the claim on it.
    const touched = edge.placed ? await this.touchPlaced<AgentsAnswered>(apex, edge, "mako:agents-answer", { ...input, to: edge.child }, "answer") : undefined
    if (direct && !touched && input.person !== true) this.toldBy(apex, edge, true)
    const answered = touched ? touched.answer : await this.answerOnce({ kind: "apex", apex }, edge, op, input)
    // Its answer is what its Fin goes on with. One whose outcome isn't known counts as at work until its device says.
    if (touched && ("refused" in answered ? "lost" in answered && answered.lost === true : answered.answered !== "person")) {
      const kept = this.store()!.keepPlaced(edge.child, { working: true, epoch: touched.epoch, stop: undefined })
      this.forget(edge.parent)
      if (kept) this.childMoved(kept, false)
    }
    if (direct && !touched && !("refused" in answered)) this.heardFrom(apex, edge)
    const ms = Math.round(performance.now() - began)
    if ("refused" in answered) {
      if (answered.refused === "access") this.answerCounts.refused += 1
      hostLog("agents", "answer refused", { op, child: edge.child, refused: answered.refused, ms })
      return { refused: answered.refused, why: answered.why }
    }
    if (edge.placed?.routed && answered.answered === "report" && answered.ask && answered.child === edge.child) {
      const report = this.pendingReports(edge).find((item) => item.id === answered.ask)
      if (report) this.setAside(edge, [report], "message", { by: "lead", after: op })
    }
    this.answers.set(op, answered)
    if (!answered.deduped) this.answerCounts[answered.answered === "person" ? "passed" : "apex"] += 1
    hostLog("agents", "answer", { op, child: edge.child, answered: answered.answered, ...(answered.delivery && { delivery: answered.delivery }), ms })
    return answered
  }

  /** The notice of a limit its tree hit, on the first Fin it touched, while it stands. */
  private noticeOn(edge: ThreadParent): NonNullable<NativeAgent["child"]>["limitNotice"] {
    const root = this.rootOf(edge.child)
    const notice = this.standingNotice(root)
    if (notice?.fin !== edge.child) return undefined
    const conversation = this.conversationOf(root)
    const held = conversation ? this.noticeWaits(conversation, notice.id) : []
    const first = held.map(({ wait }) => wait.retry!).sort((a, b) => (a.until ?? a.at) - (b.until ?? b.at))[0]
    // Shown only while work waits on it: what moved or stopped is the transcript's line, which asks nothing of anyone.
    if (!first) return undefined
    // Under wait it holds quietly: its tree's row offers the click, and nothing asks for the person in Needs you.
    return { id: notice.id, line: notice.line, harness: notice.harness, ...(this.moves?.runOut() === "wait" && { quiet: true as const }),
      waiting: { count: held.length, at: first.until ?? first.at, resets: first.until !== undefined,
        version: namedUuid(held.map(({ edge, wait }) => `${edge.parent}:${edge.child}:${edge.op}:${edge.asked.access}:${wait.id}`).sort().join("|")) } }
  }

  /** Only current, local, Mako-owned usage waits in this exact tree episode. Closed/Stop/external work never joins. */
  private noticeWaits(conversation: string, id: string) {
    const placed = this.store()?.journalPlacement(conversation)
    const root = placed && this.rootOf(placed.thread)
    const notice = root && this.standingNotice(root)
    return notice && notice.id === id ? this.episodeWaits(conversation, root, notice) : []
  }

  /** The waits of tree `root`, placed in `conversation`, on `notice`'s harness and reset: said or still gathering. */
  private episodeWaits(conversation: string, root: string, notice: Pick<LimitNotice, "harness" | "until">) {
    const store = this.store()
    if (!store || store.journalPlacement(conversation)?.thread !== root) return []
    return treeEdges(store.edges(), root).flatMap(edge => {
      const heldIn = this.conversationOf(edge.child)
      if (!heldIn || !edge.asked.access || edge.closedAt !== undefined || (edge.run && !edge.run.ended) || this.inTurn(heldIn)) return []
      if (this.deps.live.session(heldIn)?.harness !== notice.harness) return []
      // A wait whose words named no reset joins the episode its account's reading named one for.
      const wait = this.deps.live.held(heldIn)?.requests.find(request => waitsOnLimit(request) && (request.retry?.until === undefined || sameReset(request.retry.until, notice.until)))
      return wait ? [{ edge, conversation: heldIn, wait, mark: this.deps.live.stopMark(heldIn) }] : []
    })
  }

  /** A tree's notice until it's seen or its reset has passed: by then it's no news. */
  private standingNotice(root: string): LimitNotice | undefined {
    const notice = this.store()?.limitNotice(root)
    return notice && (notice.until === undefined || notice.until > this.now()) ? notice : undefined
  }

  /**
   * The person answering one of an Apex's Fins from the Apex's Thread, on any
   * device: theirs to answer whatever the Apex's access, as its own Thread's
   * ask would be, and as their own words.
   */
  async respond(conversation: string, wire: AgentsRespondInput): Promise<AgentsAnswerResult> {
    const input = unwrapReviewed(wire)
    const began = performance.now()
    const placed = this.store()?.journalPlacement(conversation)
    if (!placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    if (this.store()?.execution(placed.session)?.state !== "here")
      return { refused: "conflict", why: "Answer where this Thread now runs." }
    if (input.staged && (isLimitAsk(input.ask) || input.allow !== undefined))
      return { refused: "conflict", why: "Answer this request separately." }
    // A limit's notice answers nothing: it goes no further than the person having seen it.
    if (isLimitAsk(input.ask)) {
      const root = this.rootOf(placed.thread)
      if (!this.store()!.seeLimitNotice(root, input.ask)) return { refused: "conflict", why: "That notice has passed." }
      const edge = this.store()!.edges().of(input.fin)
      this.noticeChanged(edge)
      return { answered: "person", child: input.fin, name: edge?.name ?? "Usage" }
    }
    const edge = this.resolve({ session: placed.session, thread: placed.thread, conversation }, input.fin, true)
    if (!edge) return unknownFin(input.fin)
    const op = `respond:${input.request}`
    const repeat = this.repeatOf(edge, op, input.ask)
    if (repeat) return repeat
    if (edge.placed && this.store()!.reportsOf(edge.child).some((report) => report.retainsQuestion && report.id === input.ask)) return { refused: "unsupported", why: "Exact report-ask selection for a placed Fin needs a verified receiver capability. Answer that specific ID on the Fin's owning device." }
    // History allows late replies. A staged answer is different: the reviewed question must still be live.
    if (input.staged && (edge.child !== input.fin || edge.parent !== placed.thread ||
      !this.pendingReports(edge).some(report => report.id === input.ask && report.retainsQuestion &&
        (this.askOn(edge, report) === "person" || this.decisionRoute(edge).parent !== edge.parent))))
      return { refused: "conflict", why: "This question has changed or closed. Check the current questions before answering." }
    const ask = this.openQuestion(edge, input.ask)?.ask
    if (input.staged && ask?.kind !== "report") return { refused: "conflict", why: "Answer this request separately." }
    const picked = input.option === undefined ? undefined : ask?.options?.[input.option]?.label
    const answered: AgentsAnswerResult = !ask || ask.id !== input.ask
      ? { refused: "conflict", why: `${edge.name} no longer waits on that: it was answered.` }
      : input.option !== undefined && !picked
        ? { refused: "conflict", why: `That isn't one of ${edge.name}'s options.` }
        : await this.answerOnce({ kind: "person", selected: picked }, edge, op, { ask: input.ask, ...((picked ?? input.answer) && { answer: picked ?? input.answer }), ...(input.allow !== undefined && { allow: input.allow }) })
    const ms = Math.round(performance.now() - began)
    if ("refused" in answered) {
      hostLog("agents", "respond refused", { op, child: edge.child, refused: answered.refused, ms })
      return answered
    }
    this.answers.set(op, answered)
    if (!answered.deduped) this.answerCounts.person += 1
    hostLog("agents", "respond", { op, child: edge.child, answered: answered.answered, ...(answered.delivery && { delivery: answered.delivery }), ms })
    return answered
  }

  /**
   * What the person's row for `conversation` waits on of its Fins: the first
   * ask anywhere under its Thread that is theirs, a done Fin's decision too,
   * and how many more wait behind it. Only the Session they last wrote in
   * says it.
   */
  personAsk(conversation: string): { fin: ThreadId; name: string; line: string; ask: FinAsk; more: number } | undefined {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed || !store.edges().children(placed.thread).length) return undefined
    if (this.frontOf(placed.thread, placed.session) !== conversation) return undefined
    // A limit's notice asks nothing of the person: what moved is a line of the transcript, and what waits for the reset
    // goes on by itself, with the next place a press away. The same skip as the renderer's `personAsks`/`finAskLine`.
    return this.treeAsk(store, placed.thread)
  }

  /** The first of the person's asks under `thread`, a Fin's own, and how many more: `walkAsks`, kept while its tree stands. */
  private treeAsk(store: ThreadStore, thread: string): ReturnType<Agents["personAsk"]> {
    // Asked on every batch of the Apex's conversation and every report of its row: the walk of its tree is kept until
    // an edge, a report or an answer changes or a Fin beneath it asks something else. Worked out afresh each time, with
    // 57 Fins it held the loop 0.3-0.6 s a batch; dropped at every Fin's every batch, 17% of the thread with 30 at work.
    const edges = store.edges()
    const reports = store.asksStamp()
    const kept = this.asksKept.get(thread)
    if (kept && kept.edges === edges && kept.reports === reports && this.now() - kept.at < ASKS_KEPT_MS) return kept.found
    const found = this.walkAsks(store, thread)
    this.asksKept.set(thread, { edges, reports, at: this.now(), found })
    return found
  }

  /** What `edge`'s Fin asks now, as `walkAsks` reads it of its state and its conversation: the same words, the same walk. */
  private askKey(edge: ThreadParent, state = this.stateOf(edge)): string {
    const open = openAsk(state)
    if (!open) return ""
    const conversation = open.ask && open.ask.kind !== "report" ? this.askingConversation(edge.child) : undefined
    return JSON.stringify([open, conversation && this.personWaiting(conversation)?.line])
  }

  /** What `edge`'s Fin asks changed: the walks of every Thread above it are made again. With no edge, every walk is. */
  private asksMoved(edge: ThreadParent | undefined): void {
    if (!edge) return this.asksKept.clear()
    const edges = this.store()?.edges()
    for (let thread: string | undefined = edge.parent, depth = 0; thread !== undefined && depth < 64; depth += 1) {
      this.asksKept.delete(thread)
      thread = edges?.of(thread)?.parent
    }
  }

  private walkAsks(store: ThreadStore, top: string): ReturnType<Agents["personAsk"]> {
    const asks: { edge: ThreadParent; question: string; ask: FinAsk }[] = []
    const look = (thread: string, depth: number) => {
      for (const edge of store.edges().children(thread)) {
        // One closed as finished asks nothing (`closeFinished`), and has no open Fin beneath it (`reopen`): its state and
        // its reports aren't read for every look at its Apex's row.
        if (closedFinished(edge)) continue
        const open = openAsk(this.stateOf(edge))
        if (open && open.on !== "lead" && open.ask) asks.push({ edge, question: askWords(open), ask: open.ask })
        for (const question of this.otherPersonQuestions(edge, open)) asks.push({ edge, question: askWords(question), ask: question.ask })
        if (depth < 64) look(edge.child, depth + 1)
      }
    }
    look(top, 0)
    const first = asks[0]
    if (!first) return undefined
    // A harness's own ask in its words; the reason it's the person's is the Agents panel's to say.
    const finConversation = first.ask.kind === "report" ? undefined : this.askingConversation(first.edge.child)
    const line = (finConversation && this.personWaiting(finConversation)?.line) || first.question
    return { fin: first.edge.child, name: first.edge.name, line, ask: first.ask, more: asks.length - 1 }
  }

  /** Follow only local, finished supervisors. The source edge and the question never change owners in storage. */
  private decisionRoute(edge: ThreadParent): ThreadParent {
    if (edge.placed || edge.remote || edge.run) return edge
    let route = edge
    for (let depth = 0; depth < 64; depth++) {
      const supervisor = this.store()!.edges().of(route.parent)
      if (!supervisor || supervisor.remote || supervisor.placed || supervisor.run) break
      const result = this.latest.get(route.parent)
      if (supervisor.closedAt === undefined) {
        if (result?.status !== "done" && result?.status !== "failed") break
        // A previous turn's result cannot pass a new turn's decisions up the tree.
        const conversation = this.conversationOf(supervisor.child)
        const running = conversation && this.deps.live.held(conversation)?.requests.find(request => request.status === "dispatching")
        if (running && (running.dispatchedAt ?? running.createdAt ?? 0) > result.at) break
      }
      route = supervisor
    }
    return route
  }

  private leadQuestions(edge: ThreadParent): readonly Report[] {
    return this.pendingReports(edge).filter(report => report.retainsQuestion && this.askOn(edge, report) === "lead")
  }

  private reportReminders(thread: string, open: readonly ThreadParent[], reminders?: ReminderCadence): string[] {
    // Compare only the bounded rows of this prompt. A failed send, restart or new transcript loses these marks.
    const fresh = (line: string) => {
      if (!reminders) return true
      const mark = noteLineMark(line)
      reminders.next.add(mark)
      return !reminders.heard?.has(mark)
    }
    const pending = open.flatMap(edge => this.pendingReports(edge).map(report => ({ edge, report })))
    const visit = (parent: string, depth: number) => {
      if (depth > 64) return
      for (const edge of this.store()!.edges().children(parent)) {
        if (this.decisionRoute(edge).parent !== thread) continue
        for (const report of this.leadQuestions(edge)) pending.push({ edge, report })
        visit(edge.child, depth + 1)
      }
    }
    for (const child of this.store()!.edges().children(thread)) visit(child.child, 1)
    if (pending.length > 8) pending.reverse().sort((a, b) => b.report.at - a.report.at)
    const questions = pending.slice(0, 8).map(({ edge, report }) => {
      const who = this.askOn(edge, report) === "lead" ? "you" : "person"
      const target = edge.parent === thread ? `fin:${edge.name}` : `fin:${edge.name} · to ${edge.child}`
      const line = `${target} · ask ${report.id} · ${who}: ${report.question!.replace(/\s+/g, " ").slice(0, 240)}`
      return fresh(line) ? line : `fin:${edge.name} · ${who}: ${noteLine(report.question!, 64)}`
    })
    const note = questions.length ? [
      `${pending.length} open question${pending.length === 1 ? "" : "s"}${pending.length > questions.length ? " (latest shown, agents_list finds all Fins)" : ""}. Use agents_read with child for exact IDs, page with afterAsk, then agents_answer with to and ask.`,
      ...questions,
    ] : []
    const actions = this.store()!.reportActionReminders(thread)
    if (!actions.total) return note
    const custody = new Set<string>()
    const changed = actions.items.flatMap(action => {
      const state = this.custodyLine(action)
      if (fresh(JSON.stringify([action.report, action.version, action.owner, state]))) return [{ action, state }]
      if (state) custody.add(`fin:${this.store()!.edges().of(action.child)?.name ?? action.child} · owner ${action.owner}${state}`)
      return []
    })
    const first = changed[0]?.action
    const common = first && changed.length > 1 && changed.every(({ action }) =>
      action.parent === first.parent && action.owner === first.parent && !action.custody)
    const actionLines = changed.map(({ action, state }) => this.actionLine(action, common, state))
    if (common) actionLines.unshift(`For all ${changed.length} actions below · source lead ${first.parent} · owner ${first.owner}`)
    return [
      ...note,
      `${actions.total} pending action${actions.total === 1 ? "" : "s"}${actions.deferred ? ` (${actions.deferred} deferred)` : ""}. ${changed.length ? `Latest shown below. ` : ""}Only the source lead uses agents_settle.`,
      ...actionLines, ...custody,
      ...(actions.total > actions.delegated ? ["For the oldest, call agents_status and pass actions.oldest.agents_read to agents_read. agents_list shows pendingActions by Fin. Page agents_read with afterAction."] : []),
      ...(actions.delegated ? [`${actions.delegated} in your custody. agents_read ${JSON.stringify({ child: thread, view: "actions" })} pages with afterAction.`] : []),
    ]
  }

  private actionLine(action: ReportAction, common = false, custody = this.custodyLine(action)): string {
    const store = this.store()!
    const source = store.edges().of(action.child)
    const sourceLead = common ? "" : ` · source lead ${action.parent}`
    const owner = common ? "" : ` · owner ${action.owner}`
    return `fin:${source?.name ?? action.child}${sourceLead} · action ${JSON.stringify(action.report)} · v${action.version}${owner} · ${action.disposition.kind}${action.disposition.kind === "defer" ? ` until ${noteLine(action.disposition.resume, 120)}` : ""}${custody}: ${noteLine(action.action, 180)} · target ${actionReference(action.target.ref)} @ ${actionReference(action.target.version)}`
  }

  private custodyLine(action: ReportAction): string {
    if (!action.custody) return ""
    const store = this.store()!
    const receiver = this.conversationOf(action.owner)
    const receiverEdge = store.edges().of(action.owner)
    const request = receiver ? this.deps.live.snapshot(receiver)?.requests.find(item => item.id === action.custody!.request) : undefined
    const state = receiverEdge?.closedAt !== undefined ? "stopped" : receiver && this.deps.archived?.(receiver) ? "archived" : "present"
    return ` · custodian ${state} · request ${request?.status ?? "unavailable"}`
  }

  private pendingActions(parent: string, child?: string, after?: string) {
    // Action decisions are silent and outlive native work. Stop/archive never sends or cancels a disposition.
    const children = this.store()!.edges().children(parent).filter(edge => child === undefined || edge.child === child)
    return this.store()!.reportActions(parent, children.map(edge => edge.child), after)
  }

  /** An earlier question can still need the person while this Fin works or asks something else. */
  private otherPersonQuestions(edge: ThreadParent, current: OpenAsk | undefined) {
    return this.pendingReports(edge).flatMap((report) =>
      report.retainsQuestion && report.id !== current?.ask?.id &&
        (this.askOn(edge, report) === "person" || this.decisionRoute(edge) !== edge)
        ? [{ question: report.question!, ask: reportAsk(report), ...(report.status === "done" && { done: true as const }) }]
        : [])
  }

  /** A Fin that asks and works on is still asking. Its answer reaches it as a message. */
  private pendingReports(edge: ThreadParent): readonly Report[] {
    // A stop sets aside what its Fin asked (`end`); one stopped by a build before this hides it here all the same. One
    // closed as finished had nothing open as it closed, and anything asked of it since is as open as on any Fin: its
    // answer reaches it and opens it again.
    if (edgeStopped(edge)) return []
    const conversation = this.conversationOf(edge.child)
    if (conversation && this.deps.archived?.(conversation)) return []
    return this.store()!.openReportAsks(edge.child)
  }

  private openQuestion(edge: ThreadParent, id?: string): OpenAsk | undefined {
    // One set aside is still answered by its exact ID, from its Fin's history: the answer goes to the Fin as a message.
    const aside = id !== undefined ? this.store()!.asideOf(id) : undefined
    if (aside && aside.child === edge.child && !this.store()!.answerOf(id!)) {
      const report = aside.asked.kind === "report" ? this.store()!.reportsOf(edge.child).find((each) => each.id === id) : undefined
      return { question: aside.question, on: aside.person ? "person" : "lead", ask: aside.asked, ...(report?.status === "done" && { done: true as const }) }
    }
    const open = openAsk(this.stateOf(edge))
    if (open?.ask?.kind !== "report" && open && (id === undefined || open.ask?.id === id)) return open
    if (id !== undefined && open?.ask?.id === id && !this.store()!.answerOf(id)) return open
    const reports = this.pendingReports(edge)
    const selected = id !== undefined ? reports.find((report) => report.id === id) : reports.length === 1 ? reports[0] : undefined
    if (selected) return { question: selected.question!, on: decisionOn(edge.asked, selected), ask: reportAsk(selected), ...(selected.status === "done" && { done: true as const }) }
    if (id !== undefined || reports.length > 1) return undefined
    if (open && (!open.ask || !this.store()!.answerOf(open.ask.id))) return open
    const latest = this.latest.get(edge.child)
    if (!latest || (latest.status !== "blocked" && latest.status !== "needs-input") || edge.closedAt !== undefined) return undefined
    const ask = reportAsk(latest)
    if (this.answersHeld.get(edge.child)?.ask === ask.id) return undefined
    return { question: latest.question ?? "It asks for a decision.", on: "lead", ask }
  }

  /**
   * Input reached a Fin, from anyone, its harness having taken it: what it last asked is answered, and nobody hears it
   * as open again (`docs/delivery-queue.md`, rule 13). Not before: a message removed unheard leaves the question open.
   * What Mako sends by itself answers nothing. An answer still on its way that later fails doesn't open it again.
   */
  inputDelivered(conversation: string, input: LiveRequest | SteerDelivered, delivery: FinDelivery): void {
    const { id: request, actor, digest, continues, goal } = input
    // Its harness took input: a turn begins, or a steer reaches the one it runs. Either is the Fin at work again.
    this.active(conversation)
    const child = this.childOfConversation(conversation)
    const taken = child ? this.store()?.edges().of(child) : undefined
    // Whatever it is and whoever sent it, a Fin closed as finished that takes input is at work, so it's open again:
    // its turn reports and wakes its Apex, and nothing that asks of open Fins passes it over.
    const edge = taken && closedFinished(taken) ? this.reopen(taken, "input its harness took") : taken
    // What an Apex's harness takes may carry its Fins' decisions (a digest, a turn one was folded into, a steer): each
    // is heard from now, and its minute starts.
    if (this.undecided.size) {
      const thread = this.store()?.journalPlacement(conversation)?.thread
      if (thread) this.decisionsHeard([...this.undecided.keys()].filter((fin) => this.store()?.edges().of(fin)?.parent === thread))
    }
    // What Mako sends by itself answers nothing and sets nothing aside: a newer report of the turn it starts may (`report`).
    if (digest || continues || goal || actor?.kind === "service" || this.digestSteers.has(request)) return
    if (!edge || edge.closedAt !== undefined) return
    // A direct note leaves every decision open. A keyed answer already took its own question and no other.
    if (input.preserveQuestions || this.store()!.answerRequests(edge.child).has(input.id)) return
    this.answeredByMessage(edge, input, delivery)
    this.asideByMessage(edge, input)
  }

  /** A message that answers what a Fin's last report waits on: the person's reply, or its Apex's to a question from before retained ones. */
  private answeredByMessage(edge: ThreadParent, { id: request, text, actor }: LiveRequest | SteerDelivered, delivery: FinDelivery): void {
    const latest = this.latest.get(edge.child)
    if (!latest || (latest.status !== "blocked" && latest.status !== "needs-input")) return
    // An agent's unlinked message is not an answer to a retained question: it sets it aside (`asideByMessage`). The
    // person's direct-reply contract stays.
    if (latest.retainsQuestion && actor?.kind === "agent") return
    const store = this.store()!
    const ask = reportAsk(latest).id
    if (store.asideOf(ask)) return
    const delivered = { at: this.now(), delivery }
    const held = this.answersHeld.get(edge.child)
    if (held?.ask === ask) {
      // An unrelated message cannot acknowledge a selected option still being delivered.
      if (held.request === request || held.delivered || held.choice !== undefined) return
      store.markAnswerDelivered(ask, delivered)
      this.answersHeld.set(edge.child, { ...held, delivered })
      return this.childMoved(edge, false)
    }
    // An Apex's message answers only what reached it: one that crossed the question is just a message, and the question goes on.
    if (actor?.kind === "agent" && !this.reachedApex(edge, latest)) return hostLog("agents", "a message crossed a question its Apex hasn't heard", { op: edge.op, ask, request })
    const claim = store.claimAnswer({ ask, child: ThreadIdSchema.parse(edge.child), op: request, by: actor?.kind === "agent" ? "lead" : "person", answer: (agentWords(text)?.body ?? text).slice(0, 400), request, text, ...(actor?.kind === "agent" && { actor }), at: this.now() })
    if (!claim.claimed) return
    store.markAnswerDelivered(ask, delivered)
    this.answersHeld.set(edge.child, { ...claim.answer, delivered })
    this.childMoved(edge, false)
  }

  /**
   * A message from its Apex or the person that isn't an answer reached a Fin: it goes on from here, so each question
   * it had open that the sender could have seen is set aside, out of Needs you and the Inbox and into its history
   * (`AskAside`). Its Apex acting by message instead of `agents_answer` is the usual case. Its Apex's message sets
   * aside only what reached it, and a message written before a question was asked leaves that one open: neither
   * sender could have meant to go past it. Another agent's message (a sibling's) leaves them open, for the Fin's own
   * newer report to settle.
   */
  private asideByMessage(edge: ThreadParent, input: LiveRequest | SteerDelivered): void {
    const store = this.store()!
    const lead = input.actor?.kind === "agent" ? store.sessionPlacement(input.actor.session)?.thread === edge.parent : false
    if (input.actor?.kind === "agent" && !lead) return
    // An `agents_send` closes what its receipt and its note named, no more and no fewer, whatever its Apex heard since.
    const named = this.closesSent.get(input.id)
    this.closesSent.delete(input.id)
    const written = "createdAt" in input ? input.createdAt : undefined
    const open = store.openReportAsks(edge.child).filter((report) => named
      ? named.includes(report.id)
      : (written === undefined || report.at <= written) && (!lead || this.reachedApex(edge, report)))
    this.setAside(edge, open, "message", { by: lead ? "lead" : "person", after: input.id })
  }

  /**
   * Whether a Fin's report has reached its Apex. A digest carrying it reached it once it was handed over: being sent
   * isn't being heard. One no digest carries took another way, so the store's receipt says, unless a steer still has it.
   */
  private reachedApex(edge: ThreadParent, report: Report): boolean {
    const apex = this.frontOf(edge.parent, edge.parentSession)
    const id = `notice:${edge.child}:${report.id}`
    if (apex && this.wakes.steered(id)) return false
    const requests = apex ? this.deps.live.snapshot(apex)?.requests ?? [] : []
    const carriers = requests.filter((request) => (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((notice) => notice.id === id))
    // One folded into another turn reached it when that turn was handed over.
    const went = (request: LiveRequest): boolean => handedOver(request.joinedInto === undefined ? request : requests.find((each) => each.id === request.joinedInto) ?? request)
    return carriers.length ? carriers.some(went) : !this.store()!.undeliveredReports().some((waiting) => waiting.report.id === report.id)
  }

  private async answerOnce(by: Answerer, edge: ThreadParent, op: string, input: Pick<AgentsAnswerInput, "answer" | "allow" | "person" | "ask">): Promise<AgentsAnswered | AgentRefused> {
    const open = this.openQuestion(edge, input.ask)
    if (!input.ask && !open && this.pendingReports(edge).length > 1) return { refused: "conflict", why: `${edge.name} has several pending report questions. agents_read lists their exact IDs; pass ask to answer only one.` }
    if (!open?.ask)
      return { refused: "conflict", why: `${edge.name} isn't waiting on a question, an approval or a decision: agents_send gives it a message.` }
    const { ask } = open
    const done = (answered: AgentsAnswered["answered"], delivery?: FinDelivery): AgentsAnswered => ({ child: edge.child, name: edge.name, answered, ...(ask.kind === "report" && { ask: ask.id }), ...(delivery && { delivery }) })
    const source = ask.kind === "report" ? this.store()!.reportsOf(edge.child).find((report) => report.id === ask.id) : undefined
    if (by.kind === "apex" && open.done && source?.decides === "person")
      return { refused: "conflict", why: `${edge.name} left that decision to the person, who answers it from their Inbox: don't answer it.` }
    if (input.person) {
      this.passToPerson(edge, ask, open.question)
      return done("person")
    }
    if (ask.kind === "report") {
      const words = input.answer?.trim()
      if (!words) return { refused: "conflict", why: "Its question needs an answer: one of its options by its label, or your own words." }
      const cut = cutOf(edge.child, this.latest.get(edge.child)?.id === ask.id && source?.for === "person" ? this.cutPassed(edge) ?? ask.id : ask.id)
      if (cut) return this.answerCut(by, edge, op, cut, words)
      const picked = ask.options?.find((option) => sameWords(option.label, words))
      const actor = by.kind === "apex" ? { kind: "agent" as const, session: SessionIdSchema.parse(by.apex.session) } : undefined
      // Echo the receipt's opaque reference. A client key or an arbitrary artifact label can contain instructions.
      const subject = source && reportSubject(source)
      const sender = by.kind === "apex" && by.apex.thread !== edge.parent ? `Thread ${by.apex.thread}, answering the retained question` : YOUR_LEAD
      const text = answerText(open.question, picked?.label ?? words) + `\nQuestion reference: ${namedUuid(ask.id)}${subject ? ` · ${subject}` : ""}`
      // Kept before any await, so of two answers at once (its Apex's and the person's, or either twice) one takes the
      // question, and a host that stops before its delivery still holds it answered and sends it once on its start.
      const claim = this.store()!.claimAnswer({
        ask: ask.id, child: ThreadIdSchema.parse(edge.child), op, by: by.kind === "apex" ? "lead" : "person", answer: (picked?.label ?? words).slice(0, 400),
        // The desk sends an option index. The Apex selects by the exact label on a named question.
        ...(picked && (by.kind === "person" ? by.selected === picked.label : input.ask === ask.id && words === picked.label) && { choice: picked.label }),
        request: namedUuid(op), text: actor ? `${fromAgent(sender)}\n${text}` : text, ...(actor && { actor }), at: this.now(),
      })
      if (!claim.claimed) return claim.answer.op === op ? this.keptAnswered(edge, claim.answer) : { refused: "conflict", why: `${edge.name} no longer waits on that: it was answered.` }
      const settled = this.sendAnswer(edge, claim.answer, true)
      this.inflight.set(op, settled)
      this.untilSettled(op, settled)
      return settled
    }
    const tier = by.kind === "apex" ? this.tierOf(by.apex) : "full"
    if (ask.kind === "approval" && tier !== "full")
      return { refused: "access", why: `${edge.name}'s approval is the person's: this Thread is on ${tier}, and only a Thread on full access answers its ${FIN_WORD}s' approvals. Leave it to them with person: true.` }
    const conversation = this.answeringConversation(edge.child, ask.id)
    const pending = conversation ? this.deps.live.pendingAsk(conversation) : undefined
    if (!conversation || !pending || pending.request !== ask.id) return { refused: "conflict", why: `${edge.name} no longer waits on that: it was answered.` }
    if (by.kind === "apex" && pending.personOnly)
      return { refused: "access", why: `${edge.name} asked for what only the person gives (a change they approve where it's shown, or a value they type), from their Inbox. Leave it to them with person: true.` }
    if (pending.gone) return { refused: "unavailable", why: `${edge.name}'s harness exited while it waited, so no answer reaches it: agents_send gives it a message to go on.` }
    const response = permissionAnswer(pending, input)
    if ("refused" in response) return response
    try {
      await this.deps.live.permission(conversation, pending.request, response)
    } catch (error) {
      return { refused: "unavailable", why: `${edge.name}'s harness didn't take the answer: ${errorMessage({ error })}` }
    }
    return done(ask.kind)
  }

  /**
   * A repeat of an answer to a report's question, by its operation: the one still on its way waits for it, and one the
   * store kept, delivered or not, is that answer. Undefined for an operation that answered nothing yet.
   */
  private repeatOf(edge: ThreadParent, op: string, ask?: string): Promise<AgentsAnswerResult> | AgentsAnswerResult | undefined {
    const receipt = this.answers.get(op)
    const kept = receipt ?? this.store()?.answerByOp(op)
    if (!kept) return undefined
    if (kept.child !== edge.child || (ask && kept.ask && ask !== kept.ask))
      return { refused: "conflict", why: "This answer key already names another decision." }
    return "answered" in kept ? { ...kept, deduped: true } : this.keptAnswered(edge, kept)
  }

  /** Forgets an answer in flight once it settles, however it settles: its caller hears a failure, nothing else does. */
  private untilSettled(op: string, settled: Promise<AgentsAnswered | AgentRefused>): void {
    const forget = () => {
      if (this.inflight.get(op) === settled) this.inflight.delete(op)
    }
    settled.then(forget, (error: Error) => {
      forget()
      hostWarn("agents", "an answer didn't settle", { op, error: errorMessage({ error }) })
    })
  }

  private keptAnswered(edge: ThreadParent, kept: KeptAnswer): Promise<AgentsAnswered | AgentRefused> | AgentsAnswered {
    const flight = this.inflight.get(kept.op)
    if (flight) return flight.then((answered) => ("refused" in answered ? answered : { ...answered, deduped: true }))
    return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, ...(kept.delivered && { delivery: kept.delivered.delivery }), deduped: true }
  }

  /**
   * Carries an answer the store kept to its Fin under the request it was kept with, so a delivery already made is found
   * and not made again (`deliver`), and marks it delivered. One just given that doesn't reach it (`release`) lets go of
   * the question for another answer; one a starting host sends again stays kept for the next start.
   */
  private async sendAnswer(edge: ThreadParent, kept: KeptAnswer, release: boolean): Promise<AgentsAnswered | AgentRefused> {
    const store = this.store()!
    this.answersHeld.set(edge.child, kept)
    this.childMoved(edge, false)
    let sent: Delivered | AgentRefused
    try {
      sent = await this.deliver(edge, kept.request, kept.text, [], kept.actor, "steer", false, { preserveQuestions: true })
    } catch (error) {
      sent = { refused: "unavailable", why: `${edge.name} didn't get the answer: ${errorMessage({ error })}` }
    }
    if ("refused" in sent) {
      if (!release) {
        hostWarn("agents", "a kept answer didn't reach its Fin; the next start sends it", { op: edge.op, ask: kept.ask, refused: sent.refused })
        return sent
      }
      store.releaseAnswer(kept.ask, kept.op)
      const before = store.latestAnswers().get(edge.child)
      if (before) this.answersHeld.set(edge.child, before)
      else this.answersHeld.delete(edge.child)
      this.childMoved(edge, false)
      return sent
    }
    // The claim prevents a second answer. An unknown outcome cannot satisfy a dependency.
    if (sent.continuity === "uncertain") return { refused: "unavailable", why: sent.hears }
    const delivered = { at: this.now(), delivery: sent.delivery }
    try {
      store.markAnswerDelivered(kept.ask, delivered)
    } catch (error) {
      // It reached the Fin: the claim stays pending, and the next start finds that delivery under its request and stamps it.
      hostWarn("agents", "an answer's delivery couldn't be kept; the next start finds it and keeps it", { op: edge.op, ask: kept.ask, error: errorMessage({ error }) })
      return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, delivery: sent.delivery }
    }
    if (this.answersHeld.get(edge.child)?.ask === kept.ask) this.answersHeld.set(edge.child, { ...kept, delivered })
    this.recheckEvidence(edge.child)
    hostLog("agents", "answer delivered", { op: edge.op, ask: kept.ask, by: kept.by, delivery: sent.delivery, ...(!release && { resent: true }), ...(sent.deduped && { deduped: true }) })
    return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, delivery: sent.delivery }
  }

  /** Same-state updates (a second result, an exact answer, a supersession) need no slot change to release or reject a gate. */
  private recheckEvidence(child: string): void {
    if (this.gatedStarts().some(queued => queued.after?.some(ref => ref.gate?.child === child))) void this.drain()
  }

  private gatedStarts(): QueuedStart[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap(spawn => {
      const queued = parseQueued(spawn)
      return queued?.input.requires && !queued.refused ? [queued] : []
    })
  }

  /**
   * What the pull request watch reads: each open Fin's retained dependencies (`waitingOn`). Equivalent narration
   * keeps their first registration; claims deduplicate head/check observations. Failed, stopped and archived Fins wait on nothing.
   */
  private pullWaits(): PullWait[] {
    const entries = this.gatedStarts().flatMap(queued => {
      return (queued.after ?? []).flatMap(({ gate }) => {
        if (!gate || gate.need.kind !== "merge") return []
        const { url } = gate.need
        const latest = this.latestOf(gate.child)
        if (latest?.status !== "done" || latest.implicit || !latest.artifacts?.some(item => item.kind === "pull-request" && item.ref === url)) return []
        const conversation = this.conversationOf(gate.child)
        return [{ gate, latest, cwd: (conversation && this.deps.live.session(conversation)?.cwd) || homedir() }]
      })
    })
    return [...this.finPullWaits(), ...this.turnPullWaits(), ...this.merges.waits(entries, () => void this.drain())]
  }

  /**
   * The pull requests turns' armed waits name, keyed apart from Fins' (`TURN_WAIT_PULL`) so an outcome meets the wait,
   * never a Fin's report: read with the same cadence and the same outcomes (`pullOutcome`). A bare `#412` is read in the
   * waiting conversation's folder.
   */
  private turnPullWaits(): PullWait[] {
    const store = this.store()
    if (!store) return []
    return store.armedTurnWaits().flatMap((wait) => wait.items.flatMap((item): PullWait[] => {
      if (item.kind !== "pull" || wait.met[turnWaitItemKey(item)] !== undefined) return []
      const ref = pullRef(item.pull)
      if (!ref) return []
      const cwd = this.deps.live.session(wait.conversation)?.cwd || homedir()
      return [{
        key: `${TURN_WAIT_PULL}${wait.id}:${item.pull}:${item.until ?? ""}`,
        child: wait.thread,
        report: wait.id,
        pullKey: item.pull,
        since: wait.createdAt,
        pull: item.pull,
        target: { key: ref.repository ? item.pull : `${item.pull}@${cwd}`, ...(ref.repository && { repository: ref.repository }), number: ref.number, cwd },
        ...(item.until && { until: item.until }),
        ...(wait.failedOn !== undefined && { failedOn: wait.failedOn }),
      }]
    }))
  }

  private finPullWaits(): PullWait[] {
    const store = this.store()
    if (!store) return []
    this.sync()
    const edges = store.edges()
    const open = [...this.latest.values()].flatMap((report) => {
      if (report.status === "failed" || !report.waitingOn?.some((item) => item.kind === "pull-request")) return []
      const edge = edges.of(report.child)
      if (!edge || edgeStopped(edge)) return []
      const conversation = this.conversationOf(edge.child)
      if (conversation && this.deps.archived?.(conversation)) return []
      return [{ edge, report, conversation }]
    })
    if (!open.length) return []
    return open.flatMap(({ edge, report, conversation }) => {
      const reports = store.reportsOf(edge.child)
      const claimed = store.pullWakesFor(edge.child)
      const stopped = new Set((conversation ? this.deps.live.held(conversation)?.requests ?? [] : []).filter((request) => request.pause === "stop").map((request) => request.id))
      return report.waitingOn!.flatMap((item): PullWait[] => {
        const pull = waitedPull(item)
        if (!pull) return []
        const retained = pullWaitReports(reports, pull.key)
        const anchor = retained[0]
        if (!anchor) return []
        // A direct Stop can hold a journal note without closing the delegation. Its latch also pauses this watch.
        if (claimed.some((wake) => stopped.has(wake.request) && wake.pull === pull.key && retained.some((entry) => entry.id === wake.report))) return []
        // Older builds kept no observation cursor. Preserve their still-live claim rather than replaying an unknown outcome.
        if (claimed.some((wake) => wake.obsolete === undefined && retained.some((entry) => wake.wait === `pull-wake:${edge.child}:${entry.id}:${pull.key}`))) return []
        const key = `pull-wake:${edge.child}:${anchor.id}:${pull.key}`
        const cwd = (conversation && this.deps.live.session(conversation)?.cwd) || homedir()
        return [{
          key,
          child: edge.child,
          report: anchor.id,
          pullKey: pull.key,
          since: anchor.at,
          pull: pull.repository ? `${pull.repository}#${pull.number}` : `#${pull.number}`,
          target: { key: pull.repository ? pull.key : `${pull.key}@${cwd}`, ...(pull.repository && { repository: pull.repository }), number: pull.number, cwd },
          ...(pull.until && { until: pull.until }),
        }]
      })
    })
  }

  /**
   * Whether a Fin still waits on a pull request as one report named it: its delegation open, its Thread not archived
   * nor stopped, and every report since the original still names the same pull request and condition. Read before a claim, before
   * it's handed to delivery, and at its handoff (`admits`), since a report or a stop can come between any two.
   */
  private pullWaitHolds(child: string, report: string, pull: string): boolean {
    const store = this.store()
    const edge = store?.edges().of(child)
    // A Fin closed as finished still waits on what it named: only a stop, an archive or its own later word ends a wait.
    if (!store || !edge || edgeStopped(edge)) return false
    const conversation = this.conversationOf(child)
    if (conversation && this.deps.archived?.(conversation)) return false
    const state = this.stateOf(edge)
    if (state.kind === "ended" && state.outcome === "stopped") return false
    return pullWaitReports(store.reportsOf(child), pull).some((entry) => entry.id === report)
  }

  /** A pull request's outcome: claimed once per retained dependency and observation, then sent as Mako's note. */
  private async pullOutcome(wait: PullWait, outcome: PullOutcome, note: string, head?: string): Promise<void> {
    if (wait.key.startsWith(TURN_WAIT_PULL)) return this.turnPullMet(wait, outcome, note, head)
    const store = this.store()
    const edge = store?.edges().of(wait.child)
    if (!store || !edge || !this.pullWaitHolds(wait.child, wait.report, wait.pullKey)) return
    const key = wait.observation ? `${wait.key}:observation:${wait.observation}` : wait.key
    const { wake, claimed } = store.claimPullWake({
      wait: key,
      child: ThreadIdSchema.parse(wait.child),
      report: wait.report,
      pull: wait.pullKey,
      // Informational wakes keep the existing storage tag for older hosts; their notes and cursors say what happened. A
      // merge queue's removal, or its block, is kept as a failure: the land failed, and the note says why.
      outcome: outcome.kind === "no-checks" || outcome.kind === "incomplete" || outcome.kind === "unreadable" ? "settled" : outcome.kind === "dequeued" || outcome.kind === "blocked" ? "failed" : outcome.kind,
      request: namedUuid(`${key}:${outcome.kind}`),
      text: note,
      at: this.now(),
    })
    if (claimed) {
      hostLog("agents", "pull request outcome", { wait: wait.key, child: wait.child, outcome: outcome.kind })
      await this.sendPullWake(edge, wake)
    }
  }

  /**
   * A turn wait's pull request had an outcome: its item is met with what happened. A wait on checks that a failure
   * fires while others still run says which, and Mako waits on for the rest of that run (`armSettles`).
   */
  private turnPullMet(wait: PullWait, outcome: PullOutcome, note: string, head: string | undefined): void {
    const armed = this.store()?.turnWait(wait.report)
    const item = armed?.state === "armed" ? armed.items.find((each): each is Extract<TurnWaitItem, { kind: "pull" }> => each.kind === "pull" && each.pull === wait.pullKey && each.until === wait.until) : undefined
    if (!armed || !item) return
    // The note says "Mako: PR acme/app#371 checks settled: …"; the wait's line names the pull request already.
    const said = note.startsWith("Mako: PR ") ? note.slice("Mako: PR ".length) : note
    const words = said.startsWith(`${wait.pull} `) ? said.slice(wait.pull.length + 1) : said
    const key = turnWaitItemKey(item)
    const midRun = outcome.kind === "failed" && outcome.running > 0 && item.until === "checks"
    const settles = midRun && turnWaitMet({ ...armed, met: { ...armed.met, [key]: { at: this.now(), words } } })
    this.turnWaits.met(armed.id, item, clipped(settles ? `${words} ${SETTLES_WORDS}` : words, MET_WORDS_MAX))
    if (settles && this.store()?.turnWait(armed.id)?.state === "fired") this.armSettles(armed, item, head)
  }

  /**
   * After a wait on a pull request's checks fired on a failure while others still ran, Mako waits on for the rest of
   * that run: GitHub reruns a failed job only once the whole run has finished, and agents woken mid-run armed a timer,
   * or the same wait, which the same failure woke at once (37 of 49 such wakes in one person's waits, 2026-12-10). On the head
   * that failed only every check finishing meets it (`failedOn`); a push starts over. The agent's own next wait
   * replaces it, as any wait does.
   */
  private armSettles(fired: TurnWait, item: Extract<TurnWaitItem, { kind: "pull" }>, head: string | undefined): void {
    const armed = this.turnWaits.arm({
      conversation: fired.conversation,
      thread: fired.thread,
      clientKey: `${SETTLES_KEY}\0${fired.id}`,
      description: `Waiting for the rest of ${item.pull}'s checks`,
      items: [{ kind: "pull", pull: item.pull, until: "checks" }],
      failedOn: head ?? "",
    })
    if ("wait" in armed) hostLog("waits", "waiting on for the rest of a run", { wait: armed.wait.id, after: fired.id, pull: item.pull })
  }

  /**
   * Mako's note of a pull request's outcome into the Fin that waits on it, never its Apex: a finished Fin takes it as
   * its next turn, a working one after its turn. It never reopens, resumes or takes over a stopped Fin, and its handoff
   * reads the wait again (`admits`); one whose wait no longer holds is retired, never sent. One the Fin's
   * conversation couldn't take waits in the store for the next start (`undeliveredPullWakes`).
   */
  private async sendPullWake(edge: ThreadParent, kept: KeptPullWake): Promise<void> {
    const store = this.store()!
    if (!this.pullWaitHolds(kept.child, kept.report, kept.pull)) return this.retirePullWake(kept)
    let sent: Delivered | AgentRefused
    try {
      sent = await this.deliver(edge, kept.request, kept.text, [], PULL_WATCH_ACTOR, "queue", true)
    } catch (error) {
      sent = { refused: "unavailable", why: errorMessage({ error }) }
    }
    if ("refused" in sent) {
      hostWarn("agents", "a pull request's outcome didn't reach its Fin; the next start sends it", { op: edge.op, wait: kept.wait, refused: sent.refused })
      return
    }
    store.markPullWakeDelivered(kept.wait, { at: this.now(), delivery: sent.delivery })
    hostLog("agents", "pull request wake", { op: edge.op, wait: kept.wait, outcome: kept.outcome, delivery: sent.delivery, ...(sent.deduped && { deduped: true }) })
    this.pulls.refresh()
  }

  private retirePullWake(kept: KeptPullWake): void {
    this.store()?.retirePullWake(kept.wait, this.now())
    hostLog("agents", "pull request wake retired", { child: kept.child, wait: kept.wait, outcome: kept.outcome })
  }

  /**
   * A Fin's turn ended, and with it maybe its branch moved: each open Fin stacked on that branch (`workspace.base`) whose
   * branch no longer holds the branch's tip hears it once a tip, queued after its turn, with what moved and whether the
   * base was rewritten. Read from Git's refs alone: a worktree's branches are every checkout's, so nothing is fetched.
   */
  private async baseMoved(edge: ThreadParent): Promise<void> {
    const store = this.store()
    if (!store) return
    const worktrees = store.worktrees()
    const tree = worktrees.find((worktree) => worktree.thread === edge.child)
    const branch = tree?.branch ?? edge.asked.workspace?.branch
    if (!tree || !branch) return
    for (const other of store.edges().all) {
      if (other.child === edge.child || other.closedAt !== undefined || other.placed || other.asked.workspace?.base !== branch) continue
      const head = worktrees.find((worktree) => worktree.thread === other.child)?.branch ?? other.asked.workspace?.branch
      if (!head) continue
      const standing = await baseStanding(tree.path, branch, head)
      if (!standing || this.baseTold.get(other.child) === standing.tip) continue
      this.baseTold.set(other.child, standing.tip)
      const moved = standing.rewritten ? `was rewritten (rebased or force-pushed)${standing.ahead ? ` and has ${standing.ahead} commit${standing.ahead === 1 ? "" : "s"} yours doesn't` : ""}` : `has ${standing.ahead} new commit${standing.ahead === 1 ? "" : "s"}`
      const text = `[mako · your base moved] ${branch}, the branch fin:${edge.name} works on and you started from, ${moved}. Bring it into yours with worktree_update before you go on or report, and check your work still holds on it.`
      const sent = await this.deliver(other, namedUuid(`base:${other.child}:${standing.tip}`), text, [], BASE_WATCH_ACTOR, "queue", true).catch((error: Error) => ({ refused: "unavailable" as const, why: error.message }))
      hostLog("agents", "base moved", { op: other.op, base: branch, ahead: standing.ahead, rewritten: standing.rewritten, ...("refused" in sent ? { refused: sent.refused } : { delivery: sent.delivery }) })
    }
  }

  /** At a request's handoff: a pull request's note goes only while its wait holds, and is retired once it doesn't. */
  admits(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean {
    if (isTurnWaitNote(request)) return this.turnWaits.admits(request.id) && !this.reportAskAnswered(conversation, request)
    if (!isPullNote(request)) return true
    const child = this.childOfConversation(conversation)
    const kept = child ? this.store()?.pullWakeOfRequest(child, request.id) : undefined
    if (!kept || kept.obsolete !== undefined) return false
    if (this.pullWaitHolds(kept.child, kept.report, kept.pull)) return true
    this.retirePullWake(kept)
    return false
  }

  /**
   * The Apex leaves a Fin's ask to the person: a report on the Fin that no Apex hears, with the ask's options. A
   * finished Fin's decision stays a done report, its result and artifacts with it, so it still reads as done.
   */
  private passToPerson(edge: ThreadParent, ask: FinAsk, question: string): void {
    const from = ask.kind === "report" ? this.store()!.reportsOf(edge.child).find((report) => report.id === ask.id) : undefined
    const decision = from?.status === "done"
    this.keepReport(edge, {
      id: passedId(edge.child, ask.id),
      child: ThreadIdSchema.parse(edge.child),
      status: decision ? "done" : "needs-input",
      summary: from?.summary ?? `It waits: ${question}`,
      ...(decision && from.artifacts && { artifacts: from.artifacts }),
      ...(from?.waitingOn && { waitingOn: from.waitingOn }),
      question: from?.question ?? question,
      ...(ask.options && { options: ask.options }),
      ...(ask.recommended !== undefined && { recommended: ask.recommended }),
      ...(ask.action && { action: ask.action }),
      for: "person",
      ...(from?.retainsQuestion ? { retainsQuestion: true as const, supersedes: [from.id] } : { implicit: true as const }),
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  async stop(caller: AgentCaller, input: AgentsStopInput): Promise<AgentsStopResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const why = input.reason ?? `${STARTED_IT} stopped it`
    const one = input.child === "all" ? undefined : this.resolve(apex, input.child, false)
    if (input.child !== "all" && !one) {
      const name = finName(input.child)
      const under = [...this.starts.values()].find((start) => start.thread === apex.thread && (start.name === name || (!start.name && start.asked === name) || namedUuid(start.op) === input.child))
      const waiting = this.queuedOfApex(apex).find(({ spawn, queued }) => namedUuid(spawn.op) === input.child || (queued.input.name ?? queued.input.title) === name || spawn.op === under?.op)
      if (!waiting && !under) return unknownFin(input.child)
      const shown = under?.name ?? under?.asked ?? waiting?.queued.input.name ?? waiting?.queued.input.title ?? name
      const outcome = await this.stopUnstarted(waiting?.spawn.op ?? under!.op, under, why)
      // What was to start after it is its Apex's to decide now.
      void this.drain()
      return outcome === true ? { stopped: [shown] } : { stopped: [], pending: [{ name: shown, why: outcome }] }
    }
    if (one?.placed) {
      const ended = await this.stopAway(apex, one, why)
      if ("refused" in ended) return ended
      return "pending" in ended ? { stopped: [], pending: [{ name: one.name, why: ended.pending }] } : { stopped: ended.stopped ? [one.name] : [] }
    }
    const targets = one ? [one] : store.edges().children(apex.thread)
    const stopped = new Set<string>()
    const pending: { name: string; why: string }[] = []
    // What waits and what's under way go first, so an end below doesn't start it.
    if (input.child === "all") {
      const unstarted = new Map<string, { name: string; under?: StartRecord }>()
      const rows = new Map(this.queuedOfApex(apex).map(({ spawn, queued }) => [spawn.op, queued]))
      for (const start of this.starts.values()) if (start.thread === apex.thread) unstarted.set(start.op, { name: start.name ?? start.asked ?? start.op, under: start })
      for (const [op, queued] of rows) if (!unstarted.has(op)) unstarted.set(op, { name: queued.input.name ?? queued.input.title ?? op })
      // Each is stopped, or its stop kept, before anything is awaited: what a place answers comes after.
      const outcomes = [...unstarted].map(async ([op, { name, under }]) => ({ name, outcome: await this.stopUnstarted(op, under, why) }))
      for (const { name, outcome } of await Promise.all(outcomes)) {
        if (outcome === true) stopped.add(name)
        else pending.push({ name, why: outcome })
      }
    }
    for (const edge of targets) {
      if (edge.placed) {
        const ended = await this.stopAway(apex, edge, why)
        if ("pending" in ended) pending.push({ name: edge.name, why: ended.pending })
        else if ("refused" in ended) hostWarn("agents", "a Fin placed elsewhere wouldn't stop; it goes on there", { op: edge.op, refused: ended.refused, why: ended.why })
        else if (ended.stopped) stopped.add(edge.name)
        continue
      }
      this.toldBy(apex, edge, false)
      if (await this.end(edge, why)) stopped.add(edge.name)
      this.heardFrom(apex, edge)
    }
    this.forget(apex.thread)
    return { stopped: [...stopped], ...(pending.length && { pending }) }
  }

  /**
   * `wait`: a turn's wait (`contracts/turn-waits.ts`), started, cancelled or read. An agent waits in its own Thread on
   * its Fins, pull requests and a time; one that could never end is refused (a Fin stopped or finished, a pull request
   * closed, or merged when it waits for checks or a review). It's kept in the Thread store and wakes the Thread once.
   */
  async turnWait(caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: "Waits need the Thread store, which didn't open on this host." }
    const apex = caller.kind === "person" ? undefined : this.apexOf(caller)
    if (apex && "refused" in apex) return { refused: "no-thread", why: apex.why }
    if (apex?.conversation && input.conversation && input.conversation !== apex.conversation) return { refused: "not-yours", why: "An agent waits in its own Thread: leave conversation out." }
    const conversation = apex?.conversation ?? input.conversation
    if (!conversation) return { refused: "no-thread", why: "Name the conversation that waits (--conversation), or call it from a Thread's shell, where MAKO_SESSION_ID names it." }
    const thread = apex?.thread ?? store.journalPlacement(conversation)?.thread
    if (!thread) return { refused: "no-thread", why: "Mako doesn't know that conversation here." }
    const action = input.action ?? "start"
    if (action === "list") {
      const armed = store.armedTurnWaitOf(conversation)
      const line = armed ? turnWaitLine(armed) : undefined
      return { outcome: "listed", ...(line && { wait: { id: line.wait, description: line.description, waitsOn: line.items.map((item) => ({ what: item.words, met: item.met })), returnWhen: line.returnWhen, ...(line.endsBy !== undefined && { endsBy: new Date(line.endsBy).toISOString() }) } }) }
    }
    if (action === "cancel") {
      const armed = store.armedTurnWaitOf(conversation)
      if (armed) this.turnWaits.cancel(armed.id, caller.kind === "person" ? "person" : "agent")
      return { outcome: "cancelled", ...(armed && { wait: armed.id }) }
    }
    // A check or PR read can outlive the turn that made the call. Never lend its wait to a later turn.
    const originRequest = caller.kind === "agent" ? turnOf(this.deps.live.held(conversation)?.requests) : undefined
    // Pull requests are read first, the only await; the Fins are checked after, with nothing between their check and
    // the arm, so a Fin that ends while a read is pending can't leave a wait that never ends.
    const items: TurnWaitItem[] = []
    const met: Record<string, { at: number; words: string }> = {}
    const pulls = new Map<number, Extract<TurnWaitItem, { kind: "pull" }>>()
    const asked = input.on ?? []
    const checks = new Map<number, Extract<TurnWaitItem, { kind: "check" }>>()
    for (const [index, on] of asked.entries()) {
      if (!("check" in on)) continue
      const item: Extract<TurnWaitItem, { kind: "check" }> = { kind: "check", tier: on.check, ...(on.target && { target: on.target }) }
      if (!(await this.watchCheck(conversation, item)))
        return { refused: "never", why: `No ${on.check} check of this Thread's app is running or waiting for a build slot: run app_check with tier "${on.check}" first, then wait on it.` }
      checks.set(index, item)
    }
    const devices = new Map<number, Extract<TurnWaitItem, { kind: "device" }>>()
    for (const [index, on] of asked.entries()) {
      if (!("device" in on)) continue
      const item: Extract<TurnWaitItem, { kind: "device" }> = { kind: "device", device: on.device, ask: on.ask }
      if (!(await this.watchDeviceAsk(conversation, item)))
        return { refused: "never", why: `No ask ${on.ask} of this Thread's waits on ${on.device} now: make the call again, and wait on the ask it names.` }
      devices.set(index, item)
    }
    for (const [index, on] of asked.entries()) {
      if ("fin" in on || "check" in on || "device" in on) continue
      const ref = pullRef(on.pull)
      if (!ref) return { refused: "invalid", why: `${on.pull} isn't a pull request: name it as owner/name#412, #412 or its URL.` }
      const item: Extract<TurnWaitItem, { kind: "pull" }> = { kind: "pull", pull: pullKey(ref), ...(on.until && { until: on.until }) }
      const reading = await this.readPullOnce(item, conversation)
      if (reading?.state === "closed") return { refused: "never", why: `${item.pull} was closed without merging, so nothing more will happen on it.` }
      if (reading?.state === "merged") {
        if (item.until !== "merge") return { refused: "never", why: `${item.pull} is merged already: its checks and reviews won't change now.` }
        met[turnWaitItemKey(item)] = { at: this.now(), words: "merged" }
      }
      // Out of the merge queue with nothing to put it back: a wait for its merge would never end by itself, so the
      // agent hears so now, with the queue's reason, instead of waiting on it.
      const standing = reading ? pullStandingOutcome(reading, item.until) : undefined
      if (reading && standing) met[turnWaitItemKey(item)] = { at: this.now(), words: clipped(pullWakeNote(item.pull, reading.url, standing).slice(`Mako: PR ${item.pull} `.length), MET_WORDS_MAX) }
      pulls.set(index, item)
    }
    const idle: string[] = []
    for (const [index, on] of asked.entries()) {
      const pull = pulls.get(index) ?? checks.get(index) ?? devices.get(index)
      if (pull) {
        items.push(pull)
        continue
      }
      if (!("fin" in on)) continue
      if (!apex) return { refused: "invalid", why: `Wait on a ${FIN_WORD} from its lead's own Thread.` }
      const edge = this.resolve(apex, on.fin, false)
      if (!edge) return { refused: "unknown-fin", why: `${on.fin} isn't a ${FIN_WORD} of this Thread: agents_list names them.` }
      if (edge.closedAt !== undefined || this.stateOf(edge).kind === "ended") {
        idle.push(edge.name)
        continue
      }
      items.push({ kind: "fin", fin: edge.child, name: edge.name })
    }
    // A Fin with no result coming is left out of a wait on other things, which goes on without it; alone, it's refused.
    const idleWords = (names: readonly string[]) =>
      `${names.join(", ")} ${names.length === 1 ? "isn't" : "aren't"} at work, so no result is coming: read ${names.length === 1 ? "its report" : "their reports"} with agents_read, or send work with agents_send.`
    if (idle.length && !items.length) return { refused: "never", why: idleWords(idle) }
    let at: number | undefined
    if (input.at !== undefined) {
      at = Date.parse(input.at)
      if (!Number.isFinite(at)) return { refused: "invalid", why: `${input.at} isn't a time: give it as ISO 8601, such as 2026-11-16T09:00:00-08:00.` }
    }
    // A wait on the same checks Mako waits on for the rest of a run (`armSettles`) keeps its head: the failure it heard
    // already doesn't wake it again.
    const settling = this.store()?.armedTurnWaitOf(conversation)
    const failedOn = settling?.failedOn !== undefined && items.some((item) => item.kind === "pull" && item.until === "checks" && settling.items.some((each) => each.kind === "pull" && each.pull === item.pull)) ? settling.failedOn : undefined
    const armed = this.turnWaits.arm({
      conversation,
      thread,
      originRequest,
      // Without a key a start can't be told from its retry, so it's a wait of its own.
      clientKey: input.clientKey ?? randomUUID(),
      description: input.description ?? "",
      items,
      ...(input.returnWhen && { returnWhen: input.returnWhen }),
      ...(input.seconds !== undefined && { seconds: input.seconds }),
      ...(at !== undefined && { at }),
      ...(failedOn !== undefined && { failedOn }),
      met,
    })
    if ("refused" in armed) return { refused: armed.refused, why: armed.why }
    if ("alreadyDone" in armed) return { outcome: "already-done", met: Object.values(armed.met).map((each) => each.words), next: AFTER_WAIT.alreadyDone }
    hostLog("agents", "turn wait", { conversation, wait: armed.wait.id, items: items.length, existed: armed.existed })
    return {
      outcome: "armed",
      wait: armed.wait.id,
      waitsOn: armed.wait.items.map(turnWaitItemWords),
      ...(armed.wait.endsBy !== undefined && { endsBy: new Date(armed.wait.endsBy).toISOString() }),
      ...(armed.replaced.length && { replaced: armed.replaced.map(turnWaitDescription) }),
      ...(idle.length && { notWaitedOn: [idleWords(idle)] }),
      next: AFTER_WAIT.armed,
    }
  }

  /**
   * Hears a conversation's app check end, and meets that conversation's waits on it. False when none runs or waits for
   * a slot. A host that starts watches the armed waits' checks again (`resume`); one that ended while it was down meets
   * its waits at once, saying so.
   */
  private async watchCheck(conversation: string, item: Extract<TurnWaitItem, { kind: "check" }>): Promise<boolean> {
    if (!this.deps.watchCheck) return false
    return await this.deps.watchCheck(conversation, item.tier, (words) => {
      this.turnWaits.metWhere((each, wait) => wait.conversation === conversation && each.kind === "check" && each.tier === item.tier, words)
    }).catch(() => false)
  }

  /** Reads the person's answer on a device for this conversation's waits on it. False when no such ask waits there. */
  private async watchDeviceAsk(conversation: string, item: Extract<TurnWaitItem, { kind: "device" }>): Promise<boolean> {
    if (!this.deps.watchDeviceAsk) return false
    return await this.deps.watchDeviceAsk(conversation, item.device, item.ask, (words) => {
      this.turnWaits.metWhere((each, wait) => wait.conversation === conversation && each.kind === "device" && each.device === item.device && each.ask === item.ask, words)
    }).catch(() => false)
  }

  /** The armed waits' app checks, watched again by a host that starts: their runs' exits were the last host's to hear. */
  private rewatchChecks(): void {
    for (const wait of this.store()?.armedTurnWaits() ?? [])
      for (const item of wait.items) {
        if (wait.met[turnWaitItemKey(item)] !== undefined) continue
        // An ask on a device is read again where it stands; one gone while Mako was stopped ends its wait.
        if (item.kind === "device") {
          void this.watchDeviceAsk(wait.conversation, item).then((watching) => {
            if (!watching) this.turnWaits.met(wait.id, item, `the ask on ${item.device} ended while Mako was stopped: make the call again to ask once more`)
          })
          continue
        }
        if (item.kind !== "check") continue
        void this.watchCheck(wait.conversation, item).then((watching) => {
          if (!watching) this.turnWaits.met(wait.id, item, `the ${item.tier} check ended while Mako was stopped; app_check with tier "${item.tier}" reads how`)
        })
      }
  }

  /**
   * The conversation's Thread is leaving this host (a move's handover): its waits end, and the notes that tell its agent
   * on arrival are answered, the same however often the handover is asked (`since`, the move's start).
   */
  waitsDeparting(conversation: string, since: number): string[] {
    return this.turnWaits.departing(conversation, since).map(turnWaitMovedNote)
  }

  /** The move that ended the conversation's waits didn't happen: they're armed again, and their checks watched again. */
  waitsStayed(conversation: string, since: number): void {
    for (const wait of this.turnWaits.stayed(conversation, since))
      for (const item of wait.items) {
        if (item.kind !== "check" || wait.met[turnWaitItemKey(item)] !== undefined) continue
        void this.watchCheck(conversation, item).then((watching) => {
          if (!watching) this.turnWaits.met(wait.id, item, `the ${item.tier} check ended while this Thread was moving; app_check with tier "${item.tier}" reads how`)
        })
      }
  }

  /** A pull request's state as a wait arms on it; nothing when it can't be read now, which refuses nothing. */
  private async readPullOnce(item: Extract<TurnWaitItem, { kind: "pull" }>, conversation: string): Promise<PullReading | null | undefined> {
    const read = this.deps.readPull
    const ref = pullRef(item.pull)
    if (!read || !ref) return undefined
    const cwd = this.deps.live.session(conversation)?.cwd || homedir()
    try {
      return await read({ ...(ref.repository && { repository: ref.repository }), number: ref.number, cwd })
    } catch {
      return undefined
    }
  }

  /**
   * A turn wait's note into the conversation that waited, as Mako's words under the request it fired with: a Fin's
   * through `deliver` as a pull request's note goes, a Thread's own straight into its queue. `later` when the
   * conversation can't take it now: its next turn's end, or the next start, sends it (`TurnWaits.retry`, `start`).
   */
  private async deliverWait(wait: TurnWait): Promise<"taken" | "later"> {
    const due = wait.fired
    if (!due) return "taken"
    let fired = due
    // The Shiver check-in says how the Shiver stands as it's due, only once one of them has been quiet past QUIET_MS:
    // a Shiver still showing work is armed again at the same step, a turn under way ends by arming the next, and a Shiver
    // that finished has reported.
    if (wait.armedBy === "mako") {
      const shiver = this.shiverAtWork(wait.conversation)
      const reported = this.shiverReportedSince(wait.conversation, wait.createdAt)
      const quiet = !reported && shiver.some((fin) => fin.quietMs !== undefined && fin.quietMs >= (this.deps.quietMs ?? QUIET_MS))
      const busy = this.deps.live.atWork(wait.conversation)
      if (!shiver.length || busy || !quiet) {
        const why = !shiver.length ? "no Fin at work" : busy ? "at work" : reported ? "a Fin reported" : "the Shiver shows work"
        hostLog("waits", "Shiver check-in passed quietly", { wait: wait.id, conversation: wait.conversation, why })
        if (shiver.length && !busy) this.armShiver(wait.conversation, `${SHIVER_WAIT_KEY}\0${wait.id}\0again`, reported ? 0 : wait.crewStep ?? 0)
        return "taken"
      }
      fired = { ...due, text: shiverWaitNote(shiver, stoodFor, shiverWaitSeconds(wait.crewStep ?? 0)) }
    }
    const child = this.childOfConversation(wait.conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    // A Fin stopped or archived since its wait fired never takes Mako's note (`sendInto`): held for the next start, it
    // was tried at every start for good, and would have arrived days late if the person ever opened it again. A stop
    // ends a Fin's waits (`threadStopped`); one that fired around the stop ends the same way.
    if (edge && (edgeStopped(edge) || this.deps.archived?.(wait.conversation))) {
      const by = this.deps.archived?.(wait.conversation) || edge.closedReason === "the person archived it" ? "archive" : "stop"
      this.turnWaits.cancel(wait.id, by)
      hostLog("agents", "turn wait note dropped", { wait: wait.id, why: `its ${FIN_WORD} was ${by === "archive" ? "archived" : "stopped"}` })
      return "taken"
    }
    if (edge) {
      const sent = await this.deliver(edge, fired.request, fired.text, [], TURN_WAIT_ACTOR, "queue", true)
      if ("refused" in sent) {
        hostLog("agents", "turn wait note held", { wait: wait.id, refused: sent.refused })
        return "later"
      }
      return "taken"
    }
    const live = this.deps.live
    if (!live.session(wait.conversation) || this.deps.archived?.(wait.conversation)) return "later"
    if (live.held(wait.conversation)?.requests.some((request) => request.id === fired.request)) return "taken"
    live.submit(wait.conversation, fired.request, fired.text, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
    return "taken"
  }

  /**
   * Mako's note to an agent, once under `request`, as a turn wait's goes: a Fin's through its delivery (queued after
   * its turn, never steered), any other Thread's as its next message. Throws when it can't go now, to be tried again.
   */
  async noteFromMako(conversation: string, request: string, text: string): Promise<void> {
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (edge) {
      const sent = await this.deliver(edge, request, text, [], TURN_WAIT_ACTOR, "queue", true)
      if ("refused" in sent) throw new Error(sent.why)
      return
    }
    const live = this.deps.live
    if (!live.session(conversation) || this.deps.archived?.(conversation)) throw new Error("That conversation isn't open on this host.")
    if (live.held(conversation)?.requests.some((each) => each.id === request)) return
    live.submit(conversation, request, text, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
  }

  /**
   * The host came back (`watchWake`: a resume, an unlock, or the clock jumping over a sleep): a wait whose time came
   * meanwhile fires now, once, saying it's late; the timer it armed may have slept through it.
   */
  woke(): void {
    this.turnWaits.check()
  }

  /** The person's Stop, or their archive, of a conversation's Thread ends the wait its turn armed. */
  threadStopped(conversation: string, by: "stop" | "archive"): void {
    this.turnWaits.cancelOf(conversation, by)
  }

  async wait(caller: AgentCaller, input: AgentsWaitInput): Promise<AgentsWaitResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const named = (input.children ?? []).map((child) => ({ child, edge: this.resolve(apex, child, true) }))
    const missing = named.find(({ edge }) => !edge)
    if (missing) return unknownFin(missing.child)
    const edges = named.length ? named.flatMap(({ edge }) => edge ?? []) : store.edges().children(apex.thread)
    const after = input.after ?? 0
    const collect = () => edges.flatMap((edge) => store.reportsOf(edge.child, after).map((report) => ({ edge, report })))
      .sort((a, b) => a.report.at - b.report.at)
    let found = collect()
    let timedOut = false
    if (!found.length) {
      timedOut = await new Promise<boolean>((resolve) => {
        const wake = () => {
          found = collect()
          if (!found.length) return
          done(false)
        }
        const timer = setTimeout(() => done(true), Math.max(0, Math.min(input.timeoutMs ?? WAIT_LIMIT_MS, WAIT_LIMIT_MS)))
        const done = (out: boolean) => {
          clearTimeout(timer)
          this.waiters.delete(wake)
          resolve(out)
        }
        this.waiters.add(wake)
      })
    }
    const answer = {
      reports: found.map(({ edge, report }) => ({ child: edge.child, name: edge.name, status: report.status, line: reportPhase(report) ?? report.status, at: report.at })),
      cursor: found.at(-1)?.report.at ?? after,
      timedOut,
    }
    if (found.length) return answer
    // Its window held with nothing new: reports wake the caller without it. Again and again, it's told how long.
    const reading = this.pollReading(apex, `agents_wait ${edges.map((edge) => edge.child).sort().join(",")}`, String(after), this.now())
    if (reading.since === undefined) return { ...answer, next: AFTER_WAIT_TIMEOUT }
    hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "agents_wait", repeats: reading.repeats, since: reading.since })
    return { ...answer, unchangedSince: reading.since, next: unchangedNext("agents_wait", reading.since, edges.filter((edge) => { const kind = this.stateOf(edge).kind; return kind === "working" || kind === "starting" || kind === "queued" }).map((edge) => edge.name), FINS_WAKE) }
  }

  /** The host's Fins and budgets, for Diagnostics. */
  diagnostics(): AgentsDiagnostics {
    const store = this.store()
    if (!store) return { fins: 0, running: 0, followed: 0, queued: 0, notices: 0, budget: this.budget, trees: [], routes: { ...this.routes }, answers: { ...this.answerCounts } }
    const edges = store.edges()
    const roots = new Set([...edges.all.map((edge) => this.rootOf(edge.parent)), ...store.queuedSpawns().map((spawn) => spawn.tree), ...[...this.starts.values()].flatMap((start) => (start.launching ? [start.launching.tree] : []))])
    const trees = [...roots].map((apex) => { const { running, started } = this.treeCounts(apex); return { apex, running, started } })
    return {
      fins: edges.all.length,
      running: trees.reduce((sum, tree) => sum + tree.running, 0),
      followed: this.runs.following(),
      queued: store.queuedSpawns().length,
      notices: this.wakes.pending(),
      budget: this.budget,
      trees,
      routes: { ...this.routes },
      answers: { ...this.answerCounts },
    }
  }

  dispose(): void {
    this.places?.dispose()
    this.mailbox?.dispose()
    for (const episode of this.limits.values()) clearTimeout(episode.timer)
    this.limits.clear()
    for (const timer of this.noticeEnds.values()) clearTimeout(timer)
    this.noticeEnds.clear()
    this.stopped = true
    this.quiet.stop()
    this.collisions.stop()
    for (const { timer } of this.cutChecks.values()) clearTimeout(timer)
    this.cutChecks.clear()
    this.stopRoomWatch()
    this.stopFinishedSweep()
    this.stopPullWatch()
    this.turnWaits.stop()
    for (const cancel of this.unanswered.values()) cancel()
    this.unanswered.clear()
    for (const held of this.undecided.values()) held.cancel()
    this.undecided.clear()
    this.runs.dispose()
    this.wakes.dispose()
    for (const wake of this.waiters) wake()
    for (const hold of this.holds) hold.end()
  }

  // ── Other places ──

  /**
   * `mako:agents-capabilities`: what this device offers as a place for Fins, so a caller checks before it places one.
   * A stand-in for the runtime link's `advertise` frame, whose `slots` these are (`AgentsCapabilities`): once that
   * lands, the probe carries the harnesses and the version too, room is read from it alone, and this call goes.
   */
  capabilities(): AgentsCapabilities {
    const limit = this.placeLimit(HERE)
    const of = limit.place === "device" ? limit.atOnce : FIN_LIMIT
    const used = this.full(HERE) ? of : Math.min(of, this.working(HERE) + this.waitingForRoom(HERE))
    const cloud = this.cloudStanding()
    return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used, of }, harnesses: [...this.deps.harnesses()], ...(cloud && { cloud }), ...(this.deps.verifySource && { committedSource: 1 as const, projectSource: 1 as const }), ...(this.deps.projectCheckoutOf && { projectCheckout: 1 as const }), ...(this.deps.deviceMoves && { moves: this.deps.deviceMoves }) }
  }

  /**
   * `mako:agents-place`: a Fin started here for an Apex on another device, as this device starts its own. Its op is
   * the Apex's (`start:{apexSession}:{clientKey}`), so a repeat answers the same Fin. Its access is at most the
   * Apex's and this device's ceiling for such Fins; its folder is a worktree of this device's checkout of the
   * project's remote, cloned when it has none; and its edge names its Apex there (`ThreadParent.remote`), so its
   * reports go to that device's runtime, or to the account where its Apex's device keeps a record of it
   * (`RemoteParent.account`).
   */
  async place(input: AgentsPlaceInput, relayed = false): Promise<AgentsPlaced | AgentRefused> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    if (input.version !== ORCHESTRATION_VERSION)
      return { refused: "unsupported", why: `This device speaks version ${ORCHESTRATION_VERSION} of placing ${FIN_WORD}s and the caller version ${input.version}. Update Mako on ${input.version > ORCHESTRATION_VERSION ? "this device" : "the caller's"}.` }
    const caller: ApexCaller = { kind: "apex", device: input.parent.device, thread: input.parent.thread, session: input.parent.session, ...(input.parent.conversation && { conversation: input.parent.conversation }), access: input.parent.access, ...(input.parent.records === true && { records: true as const }) }
    // A cloud Apex's start, relayed by the account (`relayedCloud`): its device is the account's word.
    if (relayed) this.relayedCallers.add(caller)
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.op !== `start:${apex.session}:${input.clientKey}`) return { refused: "conflict", why: "A placed start's op is start:{its lead's Session}:{its clientKey}." }
    let source: CommittedFinSource | undefined
    if (input.workspace.source) {
      try { source = checkedFinSource(input.workspace.source) }
      catch { return this.refuse(input.op, "conflict", "The Fin's committed source manifest is invalid.") }
      if (!input.workspace.folder || input.workspace.remote !== undefined || input.workspace.branch !== undefined || input.workspace.base !== undefined)
        return this.refuse(input.op, "conflict", "Committed source requires its prepared folder, without another remote, branch or base.")
    }
    const kept = store.edges().byOp(input.op)
    if (kept) {
      if (kept.parent !== apex.thread || kept.parentSession !== apex.session || kept.remote?.device !== caller.device ||
          !this.visibleToParent(apex, kept))
        return this.refuse(input.op, "conflict", "That placement belongs to another parent.")
      return kept.source?.sha256 === source?.sha256 ? this.placedAnswer(kept, true) : this.refuse(input.op, "conflict", "That placement already has a different source.")
    }
    // An older save can restore the journal without the incoming edge or the run's limits.
    // The journal proves the start was used. It cannot authorize another brief or a new parent.
    if (store.journalPlacement(namedUuid(input.op)))
      return this.refuse(input.op, "conflict", "The original start has a conversation here, but its parent record is missing. Check the reports already received by the parent.")
    // Its Apex stopped it before it got here (`cancel`): whenever it arrives, it doesn't run.
    const stopped = `${capitalized(STARTED_IT)} stopped this start before it reached this device, so it doesn't run here.`
    if (store.startCancelled(input.op)) return this.refuse(input.op, "conflict", stopped)
    // A Fin of an API run's tree: this device must be one its key names that accepts API runs, and the Fin is bound
    // before its harness runs (`launch`), so it and every Fin under it go only where the key allows. Its lead is the
    // person's own Thread on its device, which only that turn's work was bound for, so nothing is kept for it here.
    let ceiling = this.placedCeiling()
    let runAccess: { key: string } | undefined
    if (input.bound !== undefined) {
      const claimed = ApiRunBoundSchema.safeParse(input.bound).data
      if (!claimed) return this.refuse(input.op, "conflict", "The API run's binding that came with this start can't be read, so it doesn't start here.")
      const checked = await this.checkedBound(input.parent, claimed)
      if ("refused" in checked) return this.refuse(input.op, "place-unavailable", `${checked.refused}, so a ${FIN_WORD} of the API run (key "${claimed.name}") doesn't start here.`)
      const bound = checked.bound
      const here = await this.apiRunRefusedHere(bound)
      if (here) return this.refuse(input.op, "place-unavailable", `${capitalized(here)}, so a ${FIN_WORD} of the API run (key "${bound.name}") doesn't start here.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""}`)
      // Kept by the start's op, so a start that waits for room here, even past a restart, launches bound.
      store.keepApiRun(placingKey(input.op), bound)
      // The run's own access, as the account says it, in place of this device's ceiling for the person's own Fins.
      if (checked.access) {
        ceiling = checked.access
        runAccess = { key: bound.name }
        // Its lead places it at that access: `admitOnce` resolves the lead again (`apexAway`).
        this.boundCallers.set(caller, checked.access)
      }
    }
    // Its lead's model, held to this device's catalog when its model is decided (`tuningOf`).
    const lead = input.lead && SessionSettingsSchema.safeParse(input.lead.settings).data
    if (input.lead && lead?.model) this.leadTunings.set(caller, { harness: input.lead.harness, settings: lead })
    const asked = childAccess(input.parent.access, input.access)
    if (!asked) return this.refuse(input.op, "access", `A ${FIN_WORD} runs at most at its lead's access: its lead is on ${input.parent.access}, so ${input.access} is refused.`)
    const access = childAccess(ceiling, asked) ?? ceiling
    let folder = input.workspace.folder
    if (source) {
      if (!this.deps.verifySource) return this.refuse(input.op, "unsupported", "This host cannot verify committed Fin sources.")
      try { folder = await this.deps.verifySource(folder!, source) }
      catch { return this.refuse(input.op, "conflict", "The prepared checkout does not match the Fin's committed source.") }
    }
    const project = folder || input.workspace.remote ? undefined : PlaceProjectSchema.safeParse(input.workspace.project).data
    if (project) {
      if (!project.members.every((member) => cloneableRemote(member.remote)))
        return this.refuse(input.op, "place-unavailable", `A repository of ${project.name} has a remote that's a folder on another computer, so it can't be cloned here.`)
      const found = this.deps.projectCheckoutOf ? await this.deps.projectCheckoutOf(project).catch((error) => ({ refused: errorMessage({ error }) })) : { refused: "this device keeps no projects folder to clone it into" }
      if ("refused" in found) return this.refuse(input.op, "place-unavailable", `This device has no folder of ${project.name} and couldn't set one up: ${found.refused}`)
      folder = found.folder
    }
    if (!folder) {
      const remote = input.workspace.remote
      if (!remote) return this.refuse(input.op, "place-unavailable", `A ${FIN_WORD} placed here works in a checkout of its project, and its lead named no remote or project folder to clone.`)
      const found = this.deps.checkoutOf ? await this.deps.checkoutOf(remote).catch((error) => ({ refused: errorMessage({ error }) })) : { refused: "this device keeps no projects folder to clone it into" }
      if ("refused" in found) return this.refuse(input.op, "place-unavailable", `This device has no checkout of ${remote} and couldn't make one: ${found.refused}`)
      folder = found.folder
    }
    if (store.startCancelled(input.op)) return this.refuse(input.op, "conflict", stopped)
    // The person's own instruction files, on a cloud machine: under its home before the Fin's harness starts.
    const home = input.home && this.deps.carryHome ? GlobalInstructionFilesSchema.safeParse(input.home).data : undefined
    if (home?.length) await this.deps.carryHome!(home).catch((error) => hostWarn("agents", "a placed Fin's instruction files couldn't be written", { op: input.op, error: errorMessage({ error }) }))
    const started = await this.admitOnce(caller, {
      brief: input.brief,
      name: input.name,
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness: input.harness,
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access,
      // Its own worktree of this device's checkout, as a local Fin's; a folder made for it (a cloud Thread's clone) is its own already.
      ...(!input.workspace.folder && { workspace: { ...(input.workspace.branch && { branch: input.workspace.branch }), ...(input.workspace.base && { base: input.workspace.base }) } }),
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      clientKey: input.clientKey,
      cwd: folder,
    }, source && input.workspace.folder ? { source, root: input.workspace.folder } : undefined, placedRules(input.rules))
    if ("refused" in started) return started
    const edge = started.child ? store.edges().of(started.child) : undefined
    if (!edge) return { refused: "budget", why: started.why ?? "This device has no room for it now." }
    if (edge.source?.sha256 !== source?.sha256) return this.refuse(input.op, "conflict", "That placement already has a different source.")
    const lowered = access === asked ? undefined : runAccess ? `It runs on ${access} here: the API run (key "${runAccess.key}") runs at ${ceiling}.` : `It runs on ${access} here: this device holds ${FIN_WORD}s started from other devices to ${ceiling}.`
    return this.placedAnswer(edge, started.deduped === true, [lowered, started.note].filter(Boolean).join(" "))
  }

  private placedAnswer(edge: ThreadParent, deduped: boolean, note?: string): AgentsPlaced {
    const store = this.store()!
    const reading = this.childReading(edge)
    const conversation = this.conversationOf(edge.child)
    const session = store.thread(edge.child)?.sessions[0]
    const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model
    const said = note || edge.tuned?.note
    return {
      child: edge.child,
      name: edge.name,
      ...(session && { session }),
      ...(conversation && { conversation }),
      harness: this.harnessOf(edge),
      access: edge.asked.access ?? "ask",
      state: this.stateOf(edge).kind,
      ...(runsOn && { runsOn }),
      ...(reading.model && { model: reading.model }),
      ...(reading.runsOn && { words: reading.runsOn }),
      ...(said && { note: said }),
      ...(deduped && { deduped: true as const }),
      ...(edge.source && { sourceSha256: edge.source.sha256 }),
    }
  }

  /**
   * `mako:agents-cancel`: an Apex on another device stopped a start it sent here without knowing how it went. The
   * stop is kept first, by the start's op, so the start is refused whenever it arrives; then the Fin that start made,
   * if it made one, is stopped as any stop stops it, and answered. A start under way here ends without a Fin.
   */
  async cancel(input: AgentsCancelInput, relayed = false): Promise<AgentsCancelled> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    if (input.version !== ORCHESTRATION_VERSION)
      return { refused: "unsupported", why: `This device speaks version ${ORCHESTRATION_VERSION} of placing ${FIN_WORD}s and the caller version ${input.version}. Update Mako on ${input.version > ORCHESTRATION_VERSION ? "this device" : "the caller's"}.` }
    const caller: ApexCaller = { kind: "apex", device: input.parent.device, thread: input.parent.thread, session: input.parent.session, ...(input.parent.conversation && { conversation: input.parent.conversation }), access: input.parent.access }
    if (relayed) this.relayedCallers.add(caller)
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (!input.op.startsWith(`start:${apex.session}:`)) return { refused: "conflict", why: "A stop names its lead's own start: start:{its lead's Session}:{its clientKey}." }
    store.cancelStart(input.op, this.now())
    const why = input.reason ?? `${STARTED_IT} stopped it`
    const under = this.starts.get(input.op)
    if (under) {
      this.cancelRecord(under)
      await under.answer.catch(() => undefined)
    }
    const edge = store.edges().byOp(input.op)
    if (!edge) {
      hostLog("agents", "start cancelled", { op: input.op, started: false })
      return { cancelled: true }
    }
    if (edge.parent !== apex.thread || edge.remote?.device !== caller.device) return { refused: "conflict", why: `That start made a ${FIN_WORD} here for another Thread.` }
    await this.end(edge, why)
    hostLog("agents", "start cancelled", { op: input.op, child: edge.child, started: true })
    return { cancelled: true, fin: this.placedAnswer(store.edges().of(edge.child) ?? edge, true) }
  }

  /**
   * `mako:agents-notice`: a report of a Fin this device placed elsewhere, straight from the Fin's device or from the
   * account, which held it for the Apex's Session and says who sent it (`from`). It's kept once by its report's ID, so
   * a repeat is the same notice; one from an owner older than the newest heard is refused (`stale-owner`); and it
   * wakes its Apex through the same digest as a Fin's here (`noticeOf`).
   *
   * `account` is the Thread the account itself acts on in this call (`accountCall`), read from how the call reached
   * this host and never from the notice. `from` is the account's word only then: from any other caller it's what a
   * device, or anything that calls as one, wrote itself, so it's refused. What the account delivers is held to the
   * start that made the Fin before anything is kept or looked up by its report's ID (`deliveredAmiss`): one machine
   * can post another Fin's child and notice ID under its own start, and only this device knows which start made which
   * Fin. Taken by its ID first, the impostor's would be heard and the Fin's own, after it, a repeat.
   */
  async notice(input: AgentsNoticeCall, account?: string): Promise<AgentsNoticed> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open on this device.` }
    // A moved Apex's Fins whose records came with it, kept once its Thread is here: before their reports are looked up.
    this.adoptArriving()
    const from = input.from
    const amiss = noticeFormAmiss(input, account)
    if (amiss) {
      hostWarn("agents", "notice refused", { notice: input.id, child: input.child, why: amiss })
      return { refused: "conflict", why: "A notice comes from its Fin's device under its start's op, or from the account with who sent it, and never as both." }
    }
    // The start a notice is under: the sender's own word from its device, the account's word when it delivers.
    const op = from ? from.op : input.op
    const known = () => (from?.op !== undefined ? store.edges().byOp(from.op) : store.edges().of(input.child))
    // A Fin that reports at once can outrun its own start's answer: the notice waits for that start to settle here.
    // One whose start's answer never came (lost on the way, or this host died with it under way) is this device's
    // word that the Fin is there: its start is asked again now, under its op, and answers that Fin.
    if (op !== undefined && !known()) {
      // Its Apex stopped that start: its device plainly answers now, so the stop goes, and the Fin is kept as stopped.
      if (this.queuedAway(op)?.away?.stop) await this.cancelAway(op)
      else if (!this.starts.has(op) && store.queuedSpawns().some((spawn) => spawn.away && spawn.op === op)) await this.askRooms()
      await this.starts.get(op)?.answer.catch(() => undefined)
    }
    let edge = known()
    if (edge?.placed?.moving && from?.place.kind === "cloud" && edge.placed.moving.thread === from.place.thread &&
        edge.child === input.child && edge.parentSession === input.parent.session && edge.parent === input.parent.thread)
      edge = store.keepPlaced(edge.child, { target: { kind: "cloud", thread: from.place.thread }, moving: undefined })
    const unknown: AgentsNoticed = { refused: "unknown-child", why: `This device placed no ${FIN_WORD} with that Thread under that lead: its start's answer may not have reached it yet.` }
    if (from) {
      // A start this device knows nothing of may yet answer. A child it knows under another start never will.
      if (!edge && !store.edges().of(input.child)) return unknown
      // A Fin here that posted while its Apex was on its way here (`keepReunited`): the report is this device's own,
      // and goes to the Apex here if nothing took it yet.
      if (edge && !edge.placed && !edge.remote && edge.child === input.child && edge.parent === input.parent.thread) {
        const id = ReportSchema.safeParse(input.report).data?.id
        const own = id === undefined ? undefined : store.undeliveredReports().find(({ report }) => report.child === edge.child && report.id === id)
        if (own && own.report.status !== "progress") this.noticeOf(edge, own.report, own.wake, "off-the-call")
        if (own || store.reportsOf(edge.child).some((report) => report.id === id)) return { heard: true, deduped: true }
      }
      const wrong = edge ? deliveredAmiss(edge, input, from) : "another start made that Fin"
      if (wrong) {
        hostWarn("agents", "notice refused", { notice: input.id, child: input.child, seq: from.seq, place: from.place.kind, why: wrong })
        return { refused: "conflict", why: `The account delivered a notice that isn't this ${FIN_WORD}'s own: ${wrong}.` }
      }
    }
    if (!edge?.placed || edge.parent !== input.parent.thread) return unknown
    const report = ReportSchema.safeParse(input.report)
    if (!report.success || report.data.child !== edge.child || input.id !== `notice:${edge.child}:${report.data.id}`)
      return { refused: "conflict", why: "A notice is notice:{child}:{reportId}, carrying that report of that child." }
    const kept = this.keepReport(edge, report.data)
    if ("refused" in kept) return kept
    // When it was last heard of, by this device's clock: what its idle time counts from, whatever its device's clock says.
    if (!kept.deduped) store.keepPlaced(edge.child, { heardAt: this.now() })
    // How it stands is its device's word as it sent this, never the report's: an earlier turn's report ends no later turn.
    this.standingHeard(edge.child, input.standing, from?.place)
    hostLog("agents", "notice taken", { notice: input.id, child: edge.child, status: report.data.status, ownerGeneration: report.data.ownerGeneration, ...(kept.deduped && { deduped: true }), ...(from && { seq: from.seq }) })
    if (!from) this.recordLost(edge.child)
    else this.recordHeld(edge.child)
    // A Fin there reported, so its place may have room now: what waits for it asks.
    if (!kept.deduped) void this.askRooms()
    return { heard: true, ...(kept.deduped && { deduped: true as const }) }
  }

  /**
   * This device is back on its account (its link opened, or its host started): each place holding Fins it placed is
   * asked once how they stand, which is kept (`listAway`). What a Fin posted to the account while this device was off
   * comes by itself, as this device's link says it takes notices; the ask is still made of every place, since how a
   * Fin stands with nothing to report is in no notice, and a place from before the account held notices, or whose Fin
   * the account has no record of, sends what it kept only once it hears this device again. A cloud Thread's machine
   * asleep isn't woken to be asked. The stops this device kept for places it couldn't reach go too, each Fin it placed
   * is put on record with the account or taken off it as its edge stands (`recordPlaced`), and what Fins here kept for
   * the account goes.
   */
  knock(): void {
    const store = this.store()
    this.mailbox?.flush()
    if (!store || !this.places || this.stopped) return
    this.places.linked()
    if (store.edges().all.some((edge) => edge.remote?.source)) void this.deps.tree?.loadConsent?.().then(() => this.places?.linked())
    this.retryStops()
    const placed = store.edges().all.filter((edge) => edge.placed)
    for (const edge of placed) this.recordPlaced(edge.child, "now")
    void this.reconcilePlaced(placed, true)
  }

  /**
   * The account's record of a Fin this device placed elsewhere follows the Fin's edge here: kept while its delegation
   * is open, and ended once it's closed: stopped, by its Apex, the person or an archive, or closed as finished
   * (`closeFinished`). A Fin opened again (sent on, or heard from) is put on record again. The edge says whether the account has it (`Placed.recorded`),
   * written once the account answered, so a host that restarts asks only for what's still owed. An ask not done (this
   * device isn't listed as the owner of its Apex's Session yet, the account can't be reached, or it keeps no records)
   * is made again when this device is back on its account and when the Fin is next heard of, no sooner than
   * `RECORD_RETRY_MS` after the last; until it's done the Fin's notices come from its device itself.
   */
  private recordPlaced(child: string, when?: "now"): void {
    const tree = this.deps.tree
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!tree || !store || !edge?.placed || this.stopped || !tree.open()) return
    // Kept while its delegation is open and the Fin has been at work within `FINISHED_CLOSE_MS`; ended once it's
    // closed (stopped, or closed as finished) or idle that long (`placedIdle`).
    const keep = edge.closedAt === undefined && !this.placedIdle(edge)
    const op = edge.op
    if (keep === (edge.placed.recorded === true) || this.recording.has(op)) return
    if (when !== "now" && this.now() - (this.recordAsked.get(op) ?? -Infinity) < RECORD_RETRY_MS) return
    const target = edge.placed.target
    const record = TreeEdgeSchema.safeParse({ op, apex: { thread: edge.parent, session: edge.parentSession }, child, place: target.kind === "device" ? { kind: "device", device: target.device } : { kind: "cloud", thread: target.thread } })
    // A start with no start's form (an edge from before starts had one) names no Session the account could hold it to.
    if (!record.success) return
    // A record ended because its Fin was stopped is one its Fin's next post never brings back; one that finished is.
    const ask: TreeEdgeAsk = keep ? { ask: "keep", edge: record.data } : { ask: "end", op, why: edgeStopped(edge) ? "stopped" : "finished" }
    this.recordAsked.set(op, this.now())
    const asked = tree.edge(ask).then(
      (answer) => {
        if (answer === "unserved") return hostLog("agents", "Fin's record not asked", { op, child, ask: ask.ask, why: "the account keeps no records of Fins" })
        if (!answer.ok) return hostWarn("agents", "Fin's record refused", { op, child, ask: ask.ask, refused: answer.reason, why: treeEdgeRefusalText(answer.reason) })
        this.recordAsked.delete(op)
        store.keepPlaced(child, { recorded: keep ? true : undefined })
        hostLog("agents", keep ? "Fin on record with the account" : "Fin's record ended", { op, child, place: edge.asked.place ?? "" })
      },
      (error: Error) => hostLog("agents", "Fin's record not asked", { op, child, ask: ask.ask, why: errorMessage({ error }) }),
    ).finally(() => {
      this.recording.delete(op)
      // Its edge may have closed or opened while the account was asked.
      this.recordPlaced(child)
    })
    this.recording.set(op, asked)
  }

  /**
   * A Fin this device has on record with the account sent a notice from its own device: its device found no record
   * there (it lapsed while this device was away, `TREE_EDGE_LEASE_MS`), or it's a build that never posts to the
   * account. Either way the record is asked for again, at most once a `RECORD_REASK_MS`, so the Fin's next notices go
   * through the account and the two devices needn't be on at once again.
   */
  private recordLost(child: string): void {
    const edge = this.store()?.edges().of(child)
    if (!edge?.placed?.recorded || edge.closedAt !== undefined || !this.deps.tree?.open()) return
    if (this.now() - (this.recordReasked.get(edge.op) ?? -Infinity) < RECORD_REASK_MS) return
    this.recordReasked.set(edge.op, this.now())
    hostLog("agents", "Fin's record asked for again", { op: edge.op, child, why: "its notice came from its device, not the account" })
    this.store()?.keepPlaced(child, { recorded: undefined })
    this.recordPlaced(child, "now")
  }

  /**
   * Whether a Fin this device placed elsewhere is idle past `FINISHED_CLOSE_MS`, as far as this device knows: its device
   * said it isn't at work, and nothing this device saw of it is newer than that (`placedLast`). Its
   * record ends then, whatever it still asks, since it reports again only once something sets it to work, which keeps
   * it again: its Apex's message or answer here, or its next notice (`recordHeld`, `recordLost`). So a tree keeps
   * records only for the Fins it started or heard from within that time, and those still at work.
   */
  private placedIdle(edge: ThreadParent): boolean {
    if (!edge.placed || edge.placed.working) return false
    return this.now() - this.placedLast(edge) >= FINISHED_CLOSE_MS
  }

  /**
   * The last this device saw of a Fin it placed elsewhere, by its own clock alone: its start, its last report taken
   * (`Placed.heardAt`) and its last opening. A report's own time is its device's clock and counts for nothing here.
   */
  private placedLast(edge: ThreadParent): number {
    return Math.max(edge.createdAt, edge.placed?.heardAt ?? 0, edge.resumed?.at ?? 0)
  }

  /**
   * The account delivered a notice of a Fin: it may have brought the Fin's record back itself, from the Fin's own post
   * after the record ended as finished or lapsed (`TreeNotices.revive`), with neither device asking this one; or it
   * may be delivering what was held under a record that's ending. Which, this device can't tell from the delivery, so
   * it says nothing of the record and asks again as the edge stands now (`recordPlaced`): a report opens a Fin closed as
   * finished and is news of it, which keeps the record; one this device would end has nothing kept for it, and a
   * record brought back for it lapses in its time.
   */
  private recordHeld(child: string): void {
    const edge = this.store()?.edges().of(child)
    if (!edge?.placed || edge.placed.recorded) return
    this.recordPlaced(child, "now")
  }


  // ── Starting ──

  /**
   * Starts a Fin for its record: its name, taken now beside every other record's of its Apex and every written edge,
   * is the record's until the record settles, so two launching side by side never take one.
   */
  private async launch(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult> {
    if (queued.away) return this.launchAway(op, queued, start)
    const store = this.store()!
    const { lead: apex, input, tier, harness } = queued
    const began = performance.now()
    const others = [...this.starts.values()].flatMap((other) => (other !== start && other.thread === apex.thread && other.name ? [other.name] : []))
    const name = uniqueName(input.name ?? input.title ?? input.brief.objective, new Set([...store.edges().children(apex.thread).map((edge) => edge.name), ...others]))
    start.name = name
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    if (!cwd) return this.refuse(op, "unavailable", "There's no folder to start it in: name one, or start it from a Thread that has one.")
    const conversationId = namedUuid(op)
    const parent: ChildStart = {
      parent: ThreadIdSchema.parse(apex.thread),
      parentSession: SessionIdSchema.parse(apex.session),
      name,
      role: input.role ?? "worker",
      origin: "started",
      ...(apex.source && { source: apex.source }),
      asked: {
        brief: input.brief,
        harness,
        ...(input.model && { model: input.model }),
        ...(input.reasoning && { reasoning: input.reasoning }),
        ...(input.fast !== undefined && { fast: input.fast }),
        ...(input.rule !== undefined && { rule: input.rule }),
        access: tier,
        ...(input.place && { place: input.place }),
        ...(input.workspace && { workspace: input.workspace }),
        ...(input.mode && { mode: input.mode }),
        ...(input.wake && { wake: input.wake }),
        ...(input.touches?.length && { touches: input.touches }),
        ...(input.proceed && { proceed: input.proceed }),
      },
      op,
      startedBy: { kind: "agent", session: SessionIdSchema.parse(apex.session) },
      // Its Apex is on another device: its notices go to that device's runtime, or to the account where that device
      // keeps a record of it, and never to a conversation here.
      ...(apex.away && { remote: { device: apex.away.device, ...(apex.away.conversation && { conversation: apex.away.conversation }), access: apex.away.access, ...(apex.away.records && { account: true as const }), ...(apex.away.rules && { rules: apex.away.rules }) } }),
    }
    const decided = queued.tuned ?? await this.tuningOf(apex, harness, input)
    if ("refused" in decided) return this.refuse(op, "unknown-model", decided.refused)
    parent.tuned = { source: decided.source, ...(decided.settings?.model && decided.words && { model: decided.settings.model, words: decided.words }), ...(decided.note && { note: decided.note }), ...(decided.rerouted && { rerouted: decided.rerouted }), ...(decided.rule && { rule: decided.rule }) }
    const tuning = decided.settings
    const workspace = input.workspace
    // A worktree is made from commits: what the checkout it's made from has changed of the instructions is named in the brief.
    const edits = workspace ? await this.deps.instructionEdits?.(cwd).catch(() => undefined) : undefined
    const attached = this.threadRefs(apex, input.context)
    if ("refused" in attached) return this.refuse(op, attached.refused, attached.why)
    // An API run's work is bound before its harness runs: the binding a placed start carried, or its lead's.
    const bound = store.apiRun(placingKey(op)) ?? this.bindingOf(apex)
    const options: LiveStartOptions = {
      conversationId,
      ...(bound && { apiRun: bound }),
      ...(decided.rerouted?.to?.why === "account" && { account: decided.rerouted.to.account }),
      // A lead Fin starts Fins too: it reads the person's rules with its brief.
      initialRequest: { id: namedUuid(`${op}\nbrief`), ...await this.withContext([briefText(input.brief, name, input.role, edits), ...(input.role === LEAD_ROLE ? [this.policyLines().join("\n")] : [])].filter(Boolean).join("\n\n"), attached), attachments: [] },
      title: input.title ?? name,
      modeId: childMode(this.deps.modes(harness), tier)?.id ?? accessModeId(tier),
      ...(tuning && { tuning }),
      ...(workspace && {
        worktree: true,
        // A branch is taken if it's there, else made from base (`AgentsStartInput.workspace`).
        ...(workspace.branch ? { worktreeStart: { kind: "branch" as const, branch: workspace.branch, make: { ...(workspace.base && { from: workspace.base }) } } } : workspace.base ? { worktreeStart: { kind: "from" as const, ref: workspace.base } } : {}),
      }),
      parent,
    }
    if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    this.starting.add(op)
    this.forget(apex.thread)
    try {
      if (apex.source) {
        if (!apex.sourceRoot || !this.deps.verifySource || await this.deps.verifySource(apex.sourceRoot, apex.source) !== cwd)
          throw new Error("The Fin's committed source is no longer prepared.")
        if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
      }
      // Workspace preparation can yield while an earlier result is superseded.
      if (input.requires) {
        const stand = this.afterStand(queued)
        if (stand.held || stand.refused || stand.pending.length) return this.refuse(op, "conflict", stand.refused ?? "The required evidence changed before launch. Check the latest report and retry.")
      }
      await this.deps.startLive(harness, cwd, options)
    } catch (error) {
      if (!store.edges().byOp(op)) {
        this.starting.delete(op)
        this.forget(apex.thread)
        if (start.cancelled) return this.refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
        return this.refuse(op, "unavailable", `It didn't start: ${errorMessage({ error })}`)
      }
      hostWarn("agents", "a start reply failed after its Fin was recorded", { op, error: errorMessage({ error }) })
    } finally {
      this.starting.delete(op)
    }
    const edge = store.edges().byOp(op)
    if (!edge) return this.refuse(op, "unavailable", `Its Thread was made without its edge; it was not started as a ${FIN_WORD}.`)
    // Stopped while its edge was being written: it ends now, as a stop would have.
    if (start.cancelled) {
      if (!edge.resumed && !edgeStopped(edge)) await this.end(edge, `${STARTED_IT} stopped it before it started`)
      return this.started(edge, apex, false)
    }
    this.conversations.set(edge.child, conversationId)
    this.childOf.set(conversationId, edge.child)
    hostLog("agents", "start admitted", { op, child: edge.child, harness, access: tier, ms: Math.round(performance.now() - began) })
    this.childMoved(edge, false)
    return this.started(edge, apex, false)
  }

  /**
   * What a Fin runs on (`resolveFinTuning`): what the spawn named, held to its
   * harness's catalog, else what the person uses there. The Apex's own model
   * counts only on the Apex's harness. Its folder doesn't change the catalog,
   * so the Apex's is read.
   */
  private async tuningOf(apex: Apex, harness: string, input: Pick<AgentsStartInput, "cwd" | "model" | "reasoning" | "fast">, ruled?: Ruled): Promise<Tuned | { refused: string }> {
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const choices: FinChoices = (cwd && await this.deps.finChoices?.(harness, cwd).catch((error) => {
      hostWarn("agents", "a Fin's catalog couldn't be read; its choice isn't held to it", { harness, error: errorMessage({ error }) })
      return undefined
    })) || { models: [] }
    // An Apex elsewhere counts as one here does: by its harness and model there, as its placed start said them.
    const lead = this.leadTuning(apex)
    const apexSettings = lead?.harness === harness ? lead.settings : undefined
    const decided = resolveFinTuning({
      label: this.deps.harnessLabel(harness),
      models: choices.models,
      asked: { ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) },
      // A rule's model is for its own harness: one named instead, or a harness at its limit, runs on its own choices.
      ...(ruled?.target.settings && ruled.target.harness === harness && { rule: { who: ruled.who, settings: ruled.target.settings } }),
      ...(choices.chosen && { chosen: choices.chosen }),
      ...(apexSettings && { apex: apexSettings }),
      ...(choices.used && { used: choices.used }),
      ...(choices.recommended && { recommended: choices.recommended }),
    })
    if ("refused" in decided) return decided
    const note = decided.notes.join(" ")
    hostLog("agents", "a Fin's model decided", { harness, source: decided.source, ...(decided.settings?.model && { model: decided.settings.model }), ...(note && { passedOver: true }) })
    const words = finTuningWords(choices.models, decided.settings)
    return { ...(decided.settings && { settings: decided.settings }), ...(words && { words }), source: decided.source, ...(note && { note }) }
  }

  /**
   * What a Fin's start says when `harness`'s account in use is at its limit: it starts there anyway and waits for the
   * reset, and its tree's notice offers the person the click to another account, model or harness. Mako never picks
   * one by itself, at a start or mid-run (`docs/multiple-accounts.md`). Undefined with room, or a limit that can't be
   * read in `LIMIT_READ_MS`.
   */
  private async heldStart(harness: string): Promise<string | undefined> {
    const limit = await this.limitOf(harness)
    if (!limit) return undefined
    const label = this.deps.harnessLabel(harness)
    const until = limit.until ?? undefined
    hostLog("agents", "a Fin starts on an account at its limit; it waits for the reset or the person", { harness, ...(until !== undefined && { until }) })
    const instead = limit.instead ? ` ${limit.instead}, another ${label} account, has room: the person can move it there with one click in its tree's notice.` : " The person can move it with one click in its tree's notice."
    return `${this.spentWords(harness, limit)}, so this ${FIN_WORD} waits for ${until === undefined ? "room" : "the reset"} before it runs.${instead}`
  }

  /**
   * Where a Fin asked on `allowed` runs when `asked` offers no mode at or below
   * it, as Cursor offers only full: a start that named no harness, model or
   * rule goes to the person's next harness that offers `allowed`; otherwise,
   * or with none, it runs on `asked`'s least mode above `allowed` within its
   * Apex's own access (`modeWithin`). The start's note says which. Refused
   * only when every mode of the harness is wider than the Apex's own.
   */
  private async fitAccess(apex: Apex, asked: string, allowed: AccessTier, own: AccessTier, input: Pick<AgentsStartInput, "cwd" | "harness" | "model">, ruled: Ruled | undefined): Promise<{ harness: string; tier: AccessTier; note?: string } | { refused: string }> {
    const modes = this.deps.modes(asked)
    if (childMode(modes, allowed)) return { harness: asked, tier: allowed }
    const label = this.deps.harnessLabel(asked)
    const offers = offered(modes)
    if (input.harness === undefined && input.model === undefined && !ruled) {
      const next = await this.nextHarness(asked, allowed, input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined))
      if (next) {
        hostLog("agents", "a Fin's harness runs above its access; it starts on the next", { from: asked, to: next, access: allowed })
        return { harness: next, tier: allowed, note: `${label} runs only on ${offers}, above the ${allowed} it was asked on, so it runs on ${this.deps.harnessLabel(next)}, the person's next harness, on ${allowed}.` }
      }
    }
    const wider = modeWithin(modes, allowed, own)
    if (wider) {
      hostLog("agents", "a Fin's harness runs above its access; it runs on the harness's nearest", { harness: asked, asked: allowed, access: wider.tier })
      return { harness: asked, tier: wider.tier, note: `${label} runs only on ${offers}, so it runs on ${wider.tier} rather than the ${allowed} it was asked on, within this Thread's own ${own}.` }
    }
    return { refused: `${label} runs on ${offers}, each above ${allowed} and above this Thread's own ${own}, so a ${FIN_WORD} there would have more access than you. Name a harness that runs on ${allowed}, or leave harness out for the person's next one.` }
  }

  /** Why a cloud machine doesn't run `harness`, as its definition declares; undefined when one does, or nothing declares it. */
  private cloudKept(harness: string): Extract<CloudPlacement, { kind: "unavailable" }> | undefined {
    const placement = this.deps.cloud?.(harness)
    return placement?.kind === "unavailable" ? placement : undefined
  }

  /** The person's harness nearest `from` that runs in the cloud and is here (and among `offered`, when the cloud says what it runs). */
  private async nearestCloud(from: string, offered?: readonly string[]): Promise<string | undefined> {
    const live = this.deps.harnesses()
    const order = [...((await this.deps.harnessOrder?.().catch(() => undefined)) ?? []), ...live]
    return nearestCloudHarness(order, (harness) => this.deps.cloud?.(harness), from, (harness) => live.includes(harness) && (!offered || offered.includes(harness)))
  }

  /** The refusal of `harness` for the cloud: why, then the nearest that runs there, or a device. */
  private cloudWords(harness: string, keeps: Extract<CloudPlacement, { kind: "unavailable" }>, nearest: string | undefined, device?: string): string {
    return harnessCloudRefusal(this.deps.harnessLabel(harness), keeps, nearest ? { harness: nearest, label: this.deps.harnessLabel(nearest) } : undefined, device)
  }

  /** The harnesses here a cloud machine runs, and those it doesn't: what `agents_status` and `mako:agents-capabilities` say. */
  private cloudStanding(): { runs: string[]; not?: string[] } | undefined {
    if (!this.deps.cloud) return undefined
    const live = this.deps.harnesses()
    const runs = live.filter((harness) => runsInCloud(this.deps.cloud!(harness)))
    const not = live.filter((harness) => !runs.includes(harness))
    return { runs, ...(not.length && { not }) }
  }

  /** The first harness after `from` in the person's order that a Fin at `tier` can run on now. */
  private async nextHarness(from: string, tier: AccessTier, cwd: string | undefined): Promise<string | undefined> {
    const live = this.deps.harnesses()
    const order = (await this.deps.harnessOrder?.().catch(() => undefined)) ?? live
    for (const harness of [...order, ...live]) {
      if (harness === from || !live.includes(harness) || !childMode(this.deps.modes(harness), tier)) continue
      const signedIn = cwd ? ((await this.deps.finChoices?.(harness, cwd).catch(() => undefined))?.models.length ?? 0) > 0 : true
      if (signedIn && !(await this.limitOf(harness))) return harness
    }
    return undefined
  }

  private async limitOf(harness: string): Promise<HarnessLimit | undefined> {
    if (!this.deps.limited) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), LIMIT_READ_MS) })
    try {
      return await Promise.race([this.deps.limited(harness).catch((error) => {
        hostWarn("agents", "a harness's limit couldn't be read; it's taken as having room", { harness, error: errorMessage({ error }) })
        return undefined
      }), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** The model a conversation runs on now: the person's last choice in it, else what its harness reported, else what it started with. */
  private settingsOf(conversation: string): SessionSettings | undefined {
    const snapshot = this.deps.live.snapshot(conversation)
    return snapshot ? settingsIn(snapshot) : undefined
  }

  /**
   * Starts what waits, oldest first: each once the Fins it starts after finished, while its tree's budget and the
   * person's limit have room. One a Fin it was to start after didn't finish for is its Apex's to decide (`tellHeld`).
   */
  private async drain(): Promise<void> {
    const store = this.store()
    // Nothing waiting goes until the places the last host left are counted (`resume`).
    if (!store || this.stopped || !this.starts.isRecovered) return
    // An end during a drain is looked at by another, after it: a Fin that was to start after it doesn't wait for the watch.
    if (this.draining) return void (this.drainAgain = true)
    this.draining = true
    try {
      // A cut turn whose time came has waited longest for a place: it goes ahead of what's queued, if there's room yet.
      if (this.wakingForRoom.size) {
        this.wakingForRoom.clear()
        this.deps.live.wakeDue()
      }
      this.restarts.drain((conversation) => {
        const child = this.childOfConversation(conversation)
        const edge = child && store.edges().of(child)
        return Boolean(edge && this.full(HERE) === undefined && this.treeCounts(this.rootOf(edge.parent)).running < this.budget.running)
      }, () => this.working(HERE) > 0)
      // Each place's own room: a device's count, or the cloud's plan and spend.
      // Counted once as the drain begins, plus what it starts: a Fin it launched isn't counted again as it comes up.
      const filled = new Map<string, number>()
      const working = new Map<string, number>()
      let totalStarted = 0
      const everywhere = this.workingEverywhere()
      for (const spawn of this.servedSpawns(store.queuedSpawns())) {
        if (this.starts.has(spawn.op)) continue
        // Its Fin started, and a host that died before taking it off the queue left it: it holds no place, and whether
        // this build can read the row, there's nothing to say of it. Its edge is the start.
        if (store.edges().byOp(spawn.op)) {
          this.changeQueue((held) => held.unqueueSpawn(spawn.op))
          continue
        }
        const queued = parseQueued(spawn)
        if (!queued) {
          this.tellUnreadable(spawn.op, spawn.record)
          continue
        }
        if (queued.refused) {
          this.tellHeld(spawn.op, queued, { refused: queued.refused })
          continue
        }
        // Its Apex stopped it, and the stop waits for its place to answer (`cancelAway`): it never starts.
        if (queued.away?.stop) continue
        // A stopped Fin's own Fins wait for it to resume (`reopen`): a stop doesn't go on starting work under it.
        if (this.apexStopped(queued.lead.thread)) continue
        if (queued.after?.length) {
          const stand = this.afterStand(queued)
          // Once a gated start has failed, a resumed producer cannot revive it while the notice is still in flight.
          const refused = stand.refused ?? (queued.input.requires && stand.held ? `${stand.held.name} ${stand.held.outcome}. Review its result and retry with a fresh key.` : undefined)
          if (refused) {
            this.changeQueue(held => held.keepQueuedSpawn(spawn.op, JSON.stringify({ ...queued, refused } satisfies QueuedStart)))
            this.tellHeld(spawn.op, queued, { refused })
            continue
          }
          if (stand.held) this.tellHeld(spawn.op, queued, stand.held)
          if (stand.held || stand.pending.length) continue
        }
        const counts = this.treeCounts(spawn.tree)
        if (counts.running >= this.budget.running) continue
        // First come, first started: once a place is full, a later spawn of another tree doesn't go ahead of this one there.
        const where = placeOf(queued.input.place)
        const started = filled.get(where) ?? 0
        if (!working.has(where)) working.set(where, this.working(where))
        // Another device's room is its own word: one not asked since this host started waits until it is (`askRooms`).
        if (queued.away && queued.away.target.kind !== "cloud" && !this.places?.room(where)) continue
        if (this.overCeiling(everywhere + totalStarted) ?? this.awayFull(where, started) ?? (queued.away ? undefined : placeFull(this.placeLimit(where), working.get(where)! + started))) continue
        totalStarted += 1
        filled.set(where, started + 1)
        hostLog("agents", "start released", { op: spawn.op, waitedMs: this.now() - spawn.at, ...(queued.after?.length && { after: queued.after.map((ref) => ref.name).join(" ") }) })
        // Each starts on its own record: one whose harness is slow to come up holds its place, never the queue behind it.
        const start = this.record(spawn.op, queued.lead.thread, queued.input.name ?? queued.input.title)
        start.requires = queued.input.requires
        start.launching = { where, tree: spawn.tree }
        start.answer = this.launch(spawn.op, queued, start)
        void start.answer
          .then((answer) => ("refused" in answer ? (queued.away && (answer.refused === "budget" || this.lostPlacings.delete(spawn.op)) ? FILLED : answer.why) : undefined), (error: Error) => `It didn't start: ${errorMessage({ error })}`)
          .then((refused) => {
            // A host shutting down leaves the row as it stands: the next host takes it from the store.
            if (this.stopped) return void this.retire(start)
            // Its place filled between that device's word and its start there, or that device didn't answer: it waits on
            // as it was, until that device says it has room.
            if (refused === FILLED) return void this.retire(start)
            // Stopped with its start on its way: its row is the stop's now, and goes with its place's answer.
            if (this.queuedAway(spawn.op)?.away?.stop) return void this.retire(start)
            // One its Apex stopped is gone; one that couldn't start stays, saying why, until its Apex has heard (`tellHeld`).
            if (refused && !start.cancelled && store.queuedSpawns().some((each) => each.op === spawn.op)) {
              hostWarn("agents", "a queued start couldn't start; its Apex is told", { op: spawn.op, why: refused })
              this.changeQueue((held) => held.keepQueuedSpawn(spawn.op, JSON.stringify({ ...queued, refused: refused.slice(0, 2000) } satisfies QueuedStart)))
            } else this.changeQueue((held) => held.unqueueSpawn(spawn.op))
            // Its Apex hears it start or say why it couldn't; those still held moved up the line, their places, not their kind.
            // Its row is settled first, so the drain its place wakes sees it as it now stands.
            this.retire(start)
          })
      }
    } catch (error) {
      hostWarn("agents", "queued starts could not be released; they wait for the next end", { error: errorMessage({ error }) })
    } finally {
      this.draining = false
      this.queueRefresh()
      if (this.drainAgain) {
        this.drainAgain = false
        void this.drain()
      }
    }
  }

  /**
   * Queued starts in the order they're served (`inServiceOrder`): Now first (the person wrote to that Apex within
   * `NOW_MS`), then what a Now start waits on (lifted to Soon, one way), then the rest; fairly across Apexes within a
   * class, and by age within an Apex. Nothing an agent says changes a class.
   */
  private servedSpawns(spawns: readonly QueuedSpawn[]): QueuedSpawn[] {
    const now = this.now()
    const read = new Map(spawns.map((spawn) => [spawn.op, parseQueued(spawn)] as const))
    const classes = new Map<string, PriorityClass>()
    for (const spawn of spawns) {
      const queued = read.get(spawn.op)
      const conversation = queued ? this.conversationOf(queued.lead.thread) : undefined
      classes.set(spawn.op, priorityOf({ personAt: conversation ? personWroteAt(this.deps.live.held(conversation)?.requests) : undefined, first: this.firsts.has(spawn.op) }, now))
    }
    for (const spawn of spawns) {
      if (classes.get(spawn.op) !== "now") continue
      for (const ref of read.get(spawn.op)?.after ?? []) if (ref.op && classes.get(ref.op) === "background") classes.set(ref.op, "soon")
    }
    return inServiceOrder(spawns, (spawn) => ({ priority: classes.get(spawn.op) ?? "background", group: spawn.tree, at: spawn.at }))
  }

  /**
   * A conversation's class and the Apex it serves, for a shared thing it waits on (`contracts/leases.ts`): Now while
   * the person wrote to it within `NOW_MS`, Soon for a Fin whose Apex is Now, else Background; its group is its tree.
   */
  leaseOf(conversation: string): { priority: PriorityClass; group: string } | undefined {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return undefined
    const now = this.now()
    const edge = store.edges().of(thread)
    const apex = edge ? this.conversationOf(edge.parent) : undefined
    const apexAt = apex ? personWroteAt(this.deps.live.held(apex)?.requests) : undefined
    return { priority: priorityOf({ personAt: personWroteAt(this.deps.live.held(conversation)?.requests), lifted: apexAt !== undefined && now - apexAt <= NOW_MS, first: this.firsts.has(thread) }, now), group: this.rootOf(thread) }
  }

  /**
   * "Do this first", the person's alone (design §21): a Fin of `conversation`'s roster, queued or at work, is served
   * as Now (its start before every other waiting one, and the next build slot or land) until its work ends. No agent
   * reaches this: there's no tool for it. False when the row is no Fin of that Apex's here.
   */
  first(conversation: string, nativeId: string): boolean {
    const store = this.store()
    const agent = this.roster(conversation).find((each) => each.nativeId === nativeId)
    const child = agent?.child
    if (!store || !child) return false
    const edge = store.edges().of(child.thread)
    const apex = store.journalPlacement(conversation)?.thread
    // A queued one is its start's op: its row's Thread is a placeholder until it starts.
    const key = edge ? edge.child : apex ? this.heldFor(apex).find((held) => held.placeholder.child === child.thread)?.op : undefined
    if (!key) return false
    this.firsts.add(key)
    hostLog("agents", "do this first", { conversation, key, queued: !edge })
    void this.drain()
    return true
  }

  private started(edge: ThreadParent, apex: Apex, deduped: boolean): AgentsStarted {
    const state = this.stateOf(edge)
    const counts = this.treeCounts(this.rootOf(apex.thread))
    const conversation = this.conversationOf(edge.child)
    const reading = this.childReading(edge)
    const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model
    return {
      child: edge.child,
      name: edge.name,
      ...(conversation && { conversation }),
      state: state.kind,
      ...(runsOn && { runsOn }),
      ...(edge.tuned?.note && { note: edge.tuned.note }),
      ...(edge.tuned?.rule && { rule: ruleWords(edge.tuned.rule) }),
      ...(edge.tuned?.rerouted && { limited: { harness: edge.tuned.rerouted.from, ...(edge.tuned.rerouted.until !== undefined && { until: edge.tuned.rerouted.until }), ...(edge.tuned.rerouted.instead && { instead: edge.tuned.rerouted.instead }) } }),
      ...(edge.tuned?.rerouted?.line && { moved: edge.tuned.rerouted.line }),
      tree: this.treeAnswer(counts),
      ...this.placeWords(this.rootOf(apex.thread)),
      ...(edge.placed && edge.asked.place && { place: edge.asked.place }),
      ...(deduped && { deduped: true as const }),
      next: afterStart(edge.asked.wake ?? "decisions"),
    }
  }

  /** This device's Fins at work against its number as `tree` reads them, and its load while it's busy, as every start's answer carries them. */
  private placeWords(tree: string): Pick<AgentsStarted, "atOnce" | "mac"> {
    return {
      atOnce: this.deviceRoom(tree),
      ...this.mac?.busy && { mac: localWords(`This Mac is busy (${this.mac.why}): it starts anyway, so run builds and test suites one at a time.`) },
    }
  }

  private queuedAnswer(op: string, apex: Apex, deduped: boolean): AgentsStarted {
    const store = this.store()!
    const tree = this.rootOf(apex.thread)
    const served = this.servedSpawns(store.queuedSpawns())
    const queue = served.filter((spawn) => spawn.tree === tree)
    const queued = parseQueued(queue.find((spawn) => spawn.op === op))
    const counts = this.treeCounts(tree)
    const forRoom = queued?.why === "place-full"
    const where = placeOf(queued?.input.place)
    const forTheLimit = served.filter((spawn) => { const other = parseQueued(spawn); return other?.why === "place-full" && placeOf(other.input.place) === where })
    const ahead = Math.max(0, (forRoom ? forTheLimit : queue).findIndex((spawn) => spawn.op === op))
    const stand = queued?.after?.length ? this.afterStand(queued) : undefined
    const pending = stand?.pending ?? []
    return {
      name: queued?.input.name ?? queued?.input.title ?? "queued",
      state: "queued",
      why: queued?.refused ?? stand?.refused ?? stand?.evidence ?? (stand?.held
        ? `It won't start: ${stand.held.name} ${stand.held.outcome === "stopped" ? "was stopped" : "failed"}, and you're told to decide.`
        : pending.length
          ? `It starts once ${pending.join(", ")} ${pending.length === 1 ? "finishes" : "finish"}; if one fails or is stopped it doesn't start, and you're woken to decide.`
          : forRoom
            ? `${capitalized(this.full(where, 0, tree) ?? "A place is free now")}; it starts when one ends (${ahead} ahead).`
            : queued?.away && !queued.why
              ? `${placeName(queued.away.target)} hasn't answered its start yet: it's asked again under the same key once it does, and never started twice.`
              : `This tree runs ${counts.running} of its ${this.budget.running} at once; it starts when one ends (${ahead} ahead).`),
      ...(pending.length && { after: pending }),
      tree: this.treeAnswer(counts),
      ...this.placeWords(tree),
      ...(deduped && { deduped: true as const }),
      next: afterStart(queued?.input.wake ?? "decisions"),
    }
  }

  // ── A wait ──

  /**
   * Holds a `wait` start's answer for at most `window` ms: until its Fin's
   * result, a question it asks, or the window's or the Apex's turn's end.
   * While it holds, the Fin's reports answer it instead of waking the Apex,
   * and once it lets go they wake the Apex (`reportRoute`), the result
   * settled-only. A repeat of the start answers the result again.
   */
  private hold(child: string, window: number): Promise<StartWaited> {
    const now = this.outcomeOf(child)
    if (now || window <= 0) return Promise.resolve(this.answered(child, now ?? { outcome: "pending" }))
    const edge = this.store()!.edges().of(child)
    const apex = edge && (this.conversationOfSession(edge.parentSession) ?? this.conversationOf(edge.parent))
    return new Promise((resolve) => {
      const done = (outcome: StartWaited) => {
        clearTimeout(timer)
        this.holds.delete(hold)
        resolve(this.answered(child, outcome))
      }
      const hold: Hold = {
        child,
        ...(apex && { apex }),
        check: () => {
          const outcome = this.outcomeOf(child)
          if (outcome) done(outcome)
        },
        end: () => done({ outcome: "pending" }),
      }
      const timer = setTimeout(() => hold.end(), window)
      this.holds.add(hold)
    })
  }

  /** Where a waited-for Fin stands: its result, a question it waits on, or nothing yet. */
  private outcomeOf(child: string): StartWaited | undefined {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge) return { outcome: "result", report: { status: "failed", summary: "Its Thread is gone from this device." } }
    const last = store.reportsOf(child, 0).filter((report) => report.status !== "progress").at(-1)
    if (last && (last.status === "done" || last.status === "failed")) return { outcome: "result", report: waitedReport(last) }
    const state = this.stateOf(edge)
    if (state.kind === "blocked") {
      const asking = last && (last.status === "blocked" || last.status === "needs-input") ? waitedReport(last) : undefined
      return { outcome: "question", question: state.question, answers: state.on === "lead" ? "you" : "the person", ...(asking && { report: asking }) }
    }
    // A turn's end writes its report just after it shows as ended; only a closed delegation ends without one.
    if (state.kind === "ended" && edgeStopped(edge)) return { outcome: "result", report: { status: "failed", summary: `It was stopped${state.reason ? `: ${state.reason}` : "."}` } }
    return undefined
  }

  /** A wait's answer carried the report: the Apex heard it, so a wake waiting with it is taken back. */
  private answered(child: string, outcome: StartWaited): StartWaited {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge || outcome.outcome === "pending") return outcome
    const report = store.reportsOf(child, 0).filter((candidate) => candidate.status !== "progress").at(-1)
    if (!report || (outcome.outcome === "question" && !outcome.report)) return outcome
    const conversation = this.frontOf(edge.parent, edge.parentSession)
    if (conversation) this.wakes.withdraw(conversation, `notice:${child}:${report.id}`)
    store.markReportsDelivered([report.id], this.now())
    return outcome
  }

  private refuse(op: string, refused: AgentRefused["refused"], why: string): AgentRefused {
    hostLog("agents", "start refused", { op, refused, why })
    return { refused, why }
  }

  // ── Ends and reports ──

  /** A Fin's turn ended: its end, once, as its last report, unless it reported since the turn began or it goes on elsewhere. */
  private turnEnded(edge: ThreadParent, conversation: string, request: string): void {
    const reply = this.deps.live.turnReply(conversation, request)
    const ended = reply?.request
    if (!ended || (ended.status !== "completed" && ended.status !== "failed" && ended.status !== "interrupted")) return
    // A turn cut short continues, by Mako's continuation or the next host's (`LeftTurn.always`), or its Apex hears it didn't.
    if (ended.signIn) {
      this.stopAwaiting(edge.child)
      return this.childMoved(edge, false)
    }
    if (ended.status === "interrupted" && ended.interruption?.reason !== "stopped") return this.watchCut(conversation)
    this.limitMove(edge, conversation, ended)
    if (this.deps.live.snapshot(conversation)?.requests.some(request => request.status === "held" && request.retry?.cause === "rate-limited" && request.continues?.auto && request.continues.requestId === ended.id)) {
      this.stopAwaiting(edge.child)
      return this.childMoved(edge, false)
    }
    if (ended.status === "completed" && this.store()!.finTurn(edge.child)) this.store()!.clearFinTurn(edge.child)
    this.turnReported(edge, conversation, request, ended, reply)
  }

  /** The end of a Fin's turn as its report: what `turnEnded` writes once nothing more goes on in it. */
  private turnReported(edge: ThreadParent, conversation: string, request: string, ended: LiveRequest, reply: TurnReply, ask = true): void {
    const store = this.store()!
    // A turn Mako's ask to report started is read with the turn it asked about: what either said counts, and that turn's
    // words are its reply (`reportAskOf`). Its end is the report: nobody asks twice.
    const asked = this.reportAskOf(conversation, ended)
    const from = asked ?? ended
    if (this.stopAsked.delete(ended.id)) ask = false
    // What it said this turn stands, unless its last word was progress on nothing that will wake it: then the turn's end
    // is said, and its Apex hears it. A Fin that said "ready for your review" as progress and ended its turn woke nobody
    // (loop-holds on #810, 2026-11-15).
    const said = store.reportsOf(edge.child, (from.createdAt ?? 0) - 1).filter((report) => !report.implicit).at(-1)
    // A turn that armed a wake paused here. Its text may be a promise or empty. Neither is a result for
    // dependents, even if the wake fired and queued its note before the turn ended.
    const wait = ended.status === "completed" && (!said || said.status === "progress") ? store.turnWaitFrom(conversation, request) : undefined
    if (wait) {
      if (said) return this.childMoved(edge, false)
      return void this.keepReport(edge, {
        id: `report:${edge.child}:${request}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: wait.description,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
    }
    // Acknowledging a direct note or a single answer does not finish the work behind a timer or
    // another unanswered blocking question. An explicit result still stands.
    if (ended.status === "completed" && !said && from.preserveQuestions) {
      const waiting = store.armedTurnWaitOf(conversation)?.originRequest || this.pendingReports(edge).some(report => report.status === "blocked" || report.status === "needs-input")
      if (waiting) return this.childMoved(edge, false)
    }
    // A result or a question said this turn stands. So does progress on what will wake it.
    if (said && !(ended.status === "completed" && this.progressLeftUnwatched(said, conversation))) return this.childMoved(edge, false)
    const waits = ended.status === "completed" ? this.waitsOn(edge.child, conversation) : undefined
    if (waits) {
      const work = this.heldWork(conversation)
      this.awaiting.set(edge.child, { conversation, request, ...(work && { work }) })
      // Work nothing says the end of is believed for `HELD_WORK_CEILING_MS`: past it, its end is looked at again.
      this.ceilings.get(edge.child)?.()
      this.ceilings.delete(edge.child)
      if (work) this.ceilings.set(edge.child, this.later(HELD_WORK_CEILING_MS + 1_000, () => {
        this.ceilings.delete(edge.child)
        const now = this.store()?.edges().of(edge.child)
        if (now && this.awaiting.get(edge.child)?.request === request) this.checkAwaiting(now)
      }))
      hostLog("agents", "turn ended waiting", { op: edge.op, child: edge.child, on: waits })
      return this.childMoved(edge, false)
    }
    this.stopAwaiting(edge.child)
    // Its word on where it stands: what it said this turn, else, for a turn Mako's own note started (a pull request's
    // outcome, a wait that fired), the progress it said before that and hasn't followed with a result. fin-models, woken
    // by #868's failed check, pushed a fix and ended its turn saying it would report when CI settled (2026-11-16): the
    // wait had fired, nothing watched the new run, and its end was written "done".
    const latest = store.reportsOf(edge.child).at(-1)
    const woken = from.actor?.kind === "service"
    const word = said ?? (woken && latest && !latest.implicit && latest.status === "progress" ? latest : undefined)
    // The turn it was asked about leads: a turn that only answered the ask adds nothing its Apex needs.
    const text = (asked ? this.deps.live.turnReply(conversation, asked.id)?.text.trim() ?? "" : "") || reply.text.trim() || (said && ended.status === "completed" ? said.summary.trim() : "")
    if (ended.status === "completed" && ended.notification) return this.childMoved(edge, false)
    // Before its end is written for it, the Fin is asked once to report: its harness asked already where it asks before
    // a turn ends (`finStop`), else Mako's note does, as its next turn.
    if (ask && this.deps.reportAsks !== false && ended.status === "completed" && !asked && this.askToReport(edge, conversation, ended)) return
    // A Fin whose word is progress hasn't said it's done, and nothing it waits on will wake it: its turn ended without a
    // result, and it reads so wherever it's listed, never "done". Its Apex hears so at once, with its last words, and
    // sends it on or takes the reply; nobody is asked, so nothing reaches the person's Inbox. A turn that said nothing at all, over progress from before it, stays a failure,
    // as below: it answered nothing.
    if (ended.status === "completed" && word?.status === "progress" && (said || reply.text.trim())) {
      return void this.keepReport(edge, {
        id: `report:${edge.child}:${request}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        unfinished: true,
        summary: unfinishedSummary(text || word.summary),
        ...(word.artifacts?.length && { artifacts: word.artifacts }),
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
    }
    const done = ended.status === "completed" && text.length > 0
    this.keepReport(edge, {
      id: `report:${edge.child}:${request}`,
      child: ThreadIdSchema.parse(edge.child),
      status: done ? "done" : "failed",
      summary: (ended.error || text || (ended.status === "completed" ? "Its turn ended without reporting a result." : "Its turn ended before it finished.")).slice(0, 16_000),
      // What its progress said it waits on that nothing here watches (the person, other words) is why it stopped.
      ...(said?.waitingOn?.length && { waitingOn: said.waitingOn }),
      ...(said?.artifacts?.length && { artifacts: said.artifacts }),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /**
   * Whether `request` is Mako's ask to report (`askToReport`) and the Fin has since said a result or a question (from a
   * shell, or while the ask waited): an ask held across a restart, or behind other work, is moot then, and its handoff
   * drops it. Progress answers nothing: the ask was made because the progress it had said was all it said.
   */
  private reportAskAnswered(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean {
    const child = this.childOfConversation(conversation)
    if (!child || !this.reportAskOf(conversation, request)) return false
    const asked = ((this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []).find((each) => each.id === request.id)
    if (asked?.createdAt === undefined) return false
    return (this.store()?.reportsOf(child, asked.createdAt - 1) ?? []).some((report) => !report.implicit && report.status !== "progress")
  }

  /**
   * Asks a Fin whose completed turn left no report that stands, and nothing that wakes it, to report: Mako's note
   * (`FIN_REPORT_ASK`), once, under an ID of that turn's own (`reportAskId`), queued as its next turn in the same step
   * as the turn's end, so it never reads as finished between them, a restart keeps it and a repeat joins it. Its end is
   * the report then. False when it isn't asked, and its end is written now: a wait the turn armed, which wakes it, a
   * message already waiting to be its next turn, or a conversation archived or gone from this host.
   */
  private askToReport(edge: ThreadParent, conversation: string, ended: LiveRequest): boolean {
    if (this.store()!.armedTurnWaits().some((wait) => wait.conversation === conversation)) return false
    // A message already waiting for it is its next turn, which has its own end: an ask would only queue behind it.
    if ((this.deps.live.held(conversation)?.requests ?? []).some((each) => each.status === "queued" || each.status === "held")) return false
    const id = reportAskId(ended.id)
    if (this.deps.live.held(conversation)?.requests.some((each) => each.id === id)) return true
    if (this.deps.archived?.(conversation) || !this.deps.live.session(conversation)) return false
    // Queued here, in the same step as the turn's end, so the Fin never reads as finished between the two.
    this.deps.live.submit(conversation, id, FIN_REPORT_ASK, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
    hostLog("agents", "fin asked to report", { op: edge.op, child: edge.child, request: ended.id, by: "note" })
    this.childMoved(edge, false)
    return true
  }

  /** The turn a turn of Mako's ask to report asked about (`askToReport`), or undefined for any other turn. */
  private reportAskOf(conversation: string, ended: Pick<LiveRequest, "id" | "actor">): LiveRequest | undefined {
    if (!isTurnWaitNote(ended)) return undefined
    const requests = (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []
    return requests.find((each) => each.id !== ended.id && reportAskId(each.id) === ended.id)
  }

  /**
   * A Fin's harness asks before its turn ends whether it may (Claude Code's Stop hook): the words that send it back to
   * report (`FIN_STOP_ASK`), once a turn, when the turn so far holds no report that stands and nothing wakes it, as
   * `turnReported` reads them. Undefined lets the turn end: not a Fin, stopped, placed, a turn of a notification, one
   * asked already, a report that stands, or work, a wait or a digest that wakes it. Its end is then its report, never
   * asked again by Mako's note.
   */
  finStop(conversation: string): string | undefined {
    const store = this.store()
    const child = this.childOfConversation(conversation)
    const edge = child ? store?.edges().of(child) : undefined
    if (this.deps.reportAsks === false || !store || !edge || edgeStopped(edge) || edge.placed) return undefined
    const running = ((this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []).filter((request) => request.status === "dispatching").at(-1)
    if (!running || running.notification || this.stopAsked.has(running.id) || this.reportAskOf(conversation, running)) return undefined
    const said = store.reportsOf(edge.child, (running.createdAt ?? 0) - 1).filter((report) => !report.implicit).at(-1)
    if (said && !this.progressLeftUnwatched(said, conversation)) return undefined
    if (this.waitsOn(edge.child, conversation) || store.turnWaitFrom(conversation, running.id) || store.armedTurnWaitOf(conversation)) return undefined
    // Asked as its turn ends, the session still reads as running: what its harness holds is read as at the turn's end.
    const held = this.deps.live.held(conversation)
    if (held && pendingWake({ ...held.session, status: "ready" }, held.nativeAgents, this.now())) return undefined
    this.stopAsked.add(running.id)
    hostLog("agents", "fin asked to report", { op: edge.op, child: edge.child, request: running.id, by: "stop" })
    return FIN_STOP_ASK
  }

  /**
   * Whether a report made in a turn leaves its end unheard: progress that hands nothing on and names no wait something
   * will end. A pull request the watch reads, a wait the turn armed (`turn_waits`) or a Fin of its own at work wakes it
   * again, so that progress stays quiet; a wait on the person or in other words wakes nothing, so its Apex hears it.
   */
  private progressLeftUnwatched(report: Report, conversation: string): boolean {
    // One that handed work on or first named a wait on someone else woke its Apex already: its turn's end says nothing new.
    if (report.status !== "progress" || report.handoff || report.awaits) return false
    // Nor does one naming again, in other words or later, a wait on someone else that an earlier progress since the last
    // result or question woke its Apex for (`awaits`), when it names nothing new.
    const reports = this.store()!.reportsOf(report.child)
    let from = reports.length
    while (from > 0 && reports[from - 1]!.status === "progress") from -= 1
    const since = reports.slice(from)
    if (since.some((each) => each.awaits) && othersOnly(since.filter((each) => each.id !== report.id).flatMap((each) => each.waitingOn ?? []), report.waitingOn)) return false
    if (this.deps.readPull && report.waitingOn?.some((item) => waitedPull(item) !== undefined)) return false
    return !this.store()!.armedTurnWaits().some((wait) => wait.conversation === conversation)
  }

  /**
   * The questions from its Apex (`agents_send`'s `expects: "answer"`) this Fin's harness took that it still owes an answer (`docs/delivery-queue.md`, rule 17),
   * oldest first, each with when it was taken and how many of the Fin's turns have ended since without answering it. A
   * reply owed opens only once its harness takes the message, as a turn or a steer, so a report from before can't
   * answer it; its brief, a `reply: none` message, an answer to the Fin's own question, and Mako's own words owe none. Any report
   * after it settles it but progress: progress only when it hands work on, waits on someone else, or names it in
   * `answers`. Only turns its model answered count (`completed`), so a turn a limit or a failure cut draws no reminder.
   * Read from the journal and the store, never kept, so a restart reads it the same.
   */
  private owedOf(edge: ThreadParent, conversation: string): { request: LiveRequest; at: number; turns: number }[] {
    const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
    const store = this.store()
    if (!snapshot || !store) return []
    const { requests } = snapshot
    const actions = snapshot.control?.actions ?? []
    const answers = store.answerRequests(edge.child)
    const reports = store.reportsOf(edge.child)
    const owed: { request: LiveRequest; at: number; turns: number }[] = []
    for (const request of requests) {
      // Only a question its Apex said it expects an answer to: a task's answer is its result, which has its own route.
      if (request.expects !== "answer" || request.actor?.kind !== "agent" || request.digest || request.continues || request.goal || answers.has(request.id) || isBrief(request.text)) continue
      if (store.sessionPlacement(request.actor.session)?.thread !== edge.parent) continue
      const taken = takenAs(request, requests, actions)
      if (!taken) continue
      if (answeredBy(reports, request.id, taken.at)) continue
      const turns = answeredTurns(requests, taken)
      owed.push({ request, at: taken.at, turns })
    }
    return owed
  }

  /**
   * How many of its Apex's questions a Fin still owes an answer past their reminder: its Apex was told, so its list
   * shows the Fin whatever changed (`needsApex`). Read from what its Apex was told, the digests in the Apex's own queue
   * (`Notice.unanswered`), and the Fin's reports in the store, so a Fin unloaded or hibernated since, as one that owes an
   * answer usually is, still counts, and no journal is read in.
   */
  private owesApex(edge: ThreadParent): number {
    const apex = this.frontOf(edge.parent, edge.parentSession)
    const requests = (apex ? this.deps.live.held(apex) : undefined)?.requests ?? []
    const told = new Map<string, number>()
    for (const request of requests)
      for (const notice of request.digest?.notices ?? [])
        if (notice.unanswered && notice.report.child === edge.child) told.set(notice.unanswered.request, notice.unanswered.at)
    if (!told.size) return 0
    const reports = this.reportsOf(edge.child).marks
    return [...told].filter(([request, at]) => !answeredBy(reports, request, at)).length
  }

  /**
   * A Fin's reminder, once, on the turn after the first of its turns that ended without answering a message its Apex
   * sent: by the request's ID, which `agents_report`'s `answers` takes when progress is its answer.
   */
  private owedReminder(conversation: string): string[] {
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge || edge.closedAt) return []
    return this.owedOf(edge, conversation).filter((owed) => owed.turns === 1).map((owed) => {
      const line = noteLine(agentWords(owed.request.text)?.body ?? owed.request.text, 160)
      return `You haven't answered your lead's message of ${new Date(owed.at).toISOString().slice(11, 16)} UTC (request ${owed.request.id}): "${line}". Answer it in this turn's report; when progress is your answer, agents_report with answers: ["${owed.request.id}"].`
    })
  }

  /**
   * After a Fin's turn ends: a message it still owes a reply after two of its turns (the second carried the reminder,
   * `frontDoor`) is said once to its Apex, in its digest, under its request's own notice ID, so the queue's receipt
   * (`carried`) keeps it once across a restart.
   */
  private owedAfterTurn(edge: ThreadParent, conversation: string): void {
    const apex = this.frontOf(edge.parent, edge.parentSession)
    if (!apex) return
    for (const owed of this.owedOf(edge, conversation)) {
      if (owed.turns !== 2) continue
      const words = agentWords(owed.request.text)
      const line = noteLine(words?.body ?? owed.request.text, 160)
      const report: Report = {
        id: `owed:${owed.request.id}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: `It hasn't answered your message: "${line}"`,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      }
      this.wakes.notice(apex, this.rootOf(edge.parent), {
        id: `notice:owed:${owed.request.id}`, report, label: `"${edge.name}" (${this.deps.harnessLabel(this.harnessOf(edge))})`,
        fin: { name: edge.name, harness: this.harnessOf(edge) }, from: this.store()!.thread(edge.child)?.sessions[0] ?? edge.parentSession,
        unanswered: { request: owed.request.id, at: owed.at, turns: owed.turns, line },
      })
      hostLog("agents", "a reply owed went unanswered", { op: edge.op, request: owed.request.id, turns: owed.turns })
    }
  }

  /**
   * A Fin's request that waits out its account's usage limit (held with its `retry`: the continuation Mako made of a
   * turn the limit cut, or a message its harness refused) waits: Mako never moves it by itself. Its tree's one notice
   * says when the reset is and offers the person's click to another account, model or harness (`holdLimit`). Never a
   * turn the person sent in its Thread, which is theirs.
   */
  private limitMove(edge: ThreadParent, conversation: string, ended?: LiveRequest): void {
    if (!this.moves || !edge.asked.access || edge.closedAt !== undefined || (edge.run && !edge.run.ended)) return
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const wait = requests.find((request) => waitsOnLimit(request) && (ended ? request.continues?.requestId === ended.id : request.continues === undefined))
    if (!wait || this.moving.has(wait.id)) return
    const origin = wait.continues ? requests.find((request) => request.id === wait.continues!.requestId) : wait
    if (!origin || origin.actor?.kind === "person") return
    this.holdLimit(edge, conversation, wait)
  }

  /**
   * A top-level Thread at a limit waits, whatever waits in it: the person's message, its Fins' digest or its own cut
   * turn. Its composer says when it goes and offers the person's click elsewhere (`limitPlaces`); Mako never moves it.
   * A finished turn clears what a move kept of the one before.
   */
  private apexLimit(conversation: string, ended?: string): void {
    const requests = this.deps.live.held(conversation)?.requests
    const store = this.store()
    if (!store || !requests) return
    const thread = store.journalPlacement(conversation)?.thread
    if (!thread || store.edges().of(thread)) return
    if (requests.some(waitsOnLimit)) return
    if (ended && requests.find((request) => request.id === ended)?.status === "completed" && store.finTurn(thread)) store.clearFinTurn(thread)
  }

  /**
   * Whether the state a move was decided on still holds: a Fin open and Mako's to drive (not stopped, not released to a
   * process), this host's claim on it, and what it was decided for: the wait still waiting on its limit, as a person who
   * took it away and started a turn has decided otherwise, or a Thread with nothing waiting still at rest. Read again
   * right before what the move does, whatever that is.
   */
  private stillDecided(conversation: string, thread: string, claimed: string, wait?: string): boolean {
    const store = this.store()!
    const edge = store.edges().of(thread)
    const claim = store.finTurn(thread)?.moving
    if (edge && (edge.closedAt !== undefined || (edge.run && edge.run.ended === undefined))) return false
    if (claim?.owner !== this.generation || claim.wait !== claimed) return false
    if (!wait) return !this.inTurn(conversation)
    const row = this.deps.live.held(conversation)?.requests.find((request) => request.id === wait)
    return row !== undefined && waitsOnLimit(row)
  }

  /**
   * The person's click at a limit, through `continueOn`: the place they chose (`chosen`), the edge that says it, and the
   * waiting request carried there first with the move's words. Mako never decides one by itself. An Apex keeps the words
   * of anything but its own continuation.
   */
  private async moveOn(mover: Mover, conversation: string, harness: string, spent: Spent, waiting: { wait: LiveRequest; since: number | undefined }, report: () => void, chosen: { place: string; valid(): boolean }): Promise<boolean | undefined> {
    const { thread, edge, apex, tier } = mover
    const { limit, visited } = spent
    const wait = waiting.wait
    const moves = this.moves!
    const store = this.store()!
    const claimed = store.finTurn(thread)?.moving?.wait
    // Owned before anything is waited for: a Stop with no row to pause leaves only this.
    const mark = this.deps.live.stopMark(conversation)
    const stoppedSince = () => this.deps.live.stopMark(conversation) !== mark
    let moved = false
    try {
      const pinned = this.deps.live.pinnedAccount(conversation, harness)
      const accounts = await moves.accounts(harness, pinned, true)
      const from = accounts.find((account) => account.name === pinned) ?? accounts.find((account) => account.active)
      // The harness's own word for the limit, the words it refused with, or the account's reading has to say it ran out.
      if (!limit && wait.retry?.cause !== "rate-limited" && !from?.spent) return
      const session = this.deps.live.session(conversation)
      const model = this.settingsOf(conversation)?.model
      const place: FinPlace = { harness, ...(from && { account: from.name }), ...(model && { model }) }
      const order = await moves.order({ from: place, when: "mid-run", tier, ...(session?.cwd && { cwd: session.cwd }), visited, accounts })
      const now = this.now()
      const until = limit?.resetsAt ?? wait.retry?.until ?? from?.spent?.until ?? undefined
      const label = (name: string) => this.deps.harnessLabel(name)
      const step = order.steps.find(step => stepKey(step) === chosen.place)
      if (!step || !chosen.valid()) return
      const window = from && await moves.window(harness, from.name, model, until)
      const move: FinMove = { step, from: { harness, ...(from && { account: from.label }) }, ...(until !== undefined && { until }), ...(window && { window }) }
      const where = movedWords(move, label, now).to.slice(CONTINUED_ON.length)
      const words = switchedWords(move, label, now)
      const line = `${words.to}: ${words.why}`
      // The person's click: theirs, as any move they make is.
      const actor: Actor | undefined = undefined
      const target = await this.targetOf(step, apex, tier, session?.cwd)
      // What Mako says of the move goes on what's its to word: a Fin's waiting message, or a continuation of anyone's.
      // Never a digest, which is its Fins' reports, whatever failed under it.
      let said: string | undefined
      if (!wait.digest && (edge || wait.continues)) {
        const checkout = session?.cwd ? await checkoutSince(session.cwd, waiting.since ?? now) : []
        const text = finMovedText({ from: from ? `${label(harness)} (${from.label})` : label(harness), to: words.to, why: words.why, session: step.why === "harness" ? "handed-over" : "same", checkout })
        // A message the harness never took goes on with its own words beneath the move's.
        said = wait.continues ? text : `${text}\n\n${wait.text}`
      }
      // It goes as any Thread does, yielding to a Stop. Nothing says it moved until it has: a Stop or a person taking
      // the wait back leaves no trace of it.
      const decided = () => claimed !== undefined && !stoppedSince() && chosen.valid() && this.stillDecided(conversation, thread, claimed, wait.id)
      let worded = false
      const retire = (why: string): undefined => {
        // Only what the move wrote is its to take back: words edited since stand.
        if (said !== undefined && worded) this.deps.live.rewordWaiting(conversation, wait.id, said, wait.text, wait.displayText)
        moved = store.finishFinMove(thread, this.generation, "retired")
        hostLog("agents", "a move was retired", { thread, harness, why })
        report()
      }
      if (decided() && said !== undefined) worded = this.deps.live.rewordWaiting(conversation, wait.id, wait.text, said)
      if (!decided() || (said !== undefined && !worded)) return retire("what it was decided on no longer holds")
      const id = namedUuid(`moved:${claimed}:${stepKey(step)}`)
      const first = edge || wait.continues ? wait.id : undefined
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id, to: target, ...(first && { first }), unlessStopped: true } }, actor, decided)
      if (this.stopped) return
      if (!snapshot) return retire("what it was decided on no longer holds")
      const switching = snapshot.control?.transfers.some((transfer) => transfer.input.id === id && unsettled(transfer))
      const settled = switching ? await this.deps.live.switchSettled(id) : undefined
      if (this.stopped) return
      if (settled && settled.state.kind !== "accepted") return retire(settled.state.kind === "failed" ? settled.state.error : settled.state.kind)
      const rerouted = edge && (store.rerouteEdge(edge.child, { from: harness, ...(until !== undefined && { until }), ...(from && { account: from.label }), ...(window && { window }), to: step, at: now, line }) ?? edge)
      moved = store.finishFinMove(thread, this.generation, { visited: [placeKey(place), stepKey(step)] })
      // The way back, offered once the place it left has room: at its reset, or at the first reading with room.
      this.keepBack(thread, { harness, ...(step.why === "account" && from && { account: from.name }), ...(model && { model }), words: backWords(step, harness, from, label), to: stepKey(step), until: until ?? now })
      if (edge) this.movedNotes.set(edge.parent, [...(this.movedNotes.get(edge.parent) ?? []), `"${edge.name}" ${line.charAt(0).toLowerCase()}${line.slice(1)}.`])
      // Its Apex's transcript says it too, where the person reads the Shiver, as a line of its own.
      const apexConversation = edge && this.frontOf(edge.parent, edge.parentSession)
      if (edge && apexConversation) {
        const said = membershipLine({ kind: "moved", fin: store.thread(edge.child)?.title ?? edge.name, to: words.to, why: words.why })
        this.deps.live.recordNote(apexConversation, said.label, said.detail)
      }
      // The tree's line says an Apex's move, and more: its own line only when that line has been said already.
      if (!this.noteMove(mover, { harness, ...(from && { account: from.label }), ...(until !== undefined && { until }), ...(window && { window }) }, where) || edge) this.deps.live.recordNote(conversation, words.to, words.why)
      hostLog("agents", "a Thread at its limit goes on where the person chose", { thread, from: harness, why: step.why, to: step.harness })
      if (edge) {
        this.forget(edge.parent)
        this.childMoved(rerouted!, false)
      }
      return moved || undefined
    } catch (error) {
      hostWarn("agents", "a Thread couldn't go on after its account ran out; it waits as before", { thread, error: errorMessage({ error }) })
    } finally {
      // A host closing leaves its claim: the next one's gives way to it.
      if (!this.stopped && !moved) {
        store.finishFinMove(thread, this.generation)
        report()
      }
    }
  }

  /**
   * A Fin that waits for its plan's reset: under wait or ask (`RunOut`), or when the move Mako made for it under
   * continue didn't land. Its tree's one notice for the episode says when the reset is, that it goes on by itself then,
   * and the next place a press takes it to now (`LimitNoticeRow`): that press is the person's whole answer. Once per
   * Fin and wait.
   */
  private holdLimit(edge: ThreadParent, conversation: string, wait: LiveRequest): void {
    const key = `${edge.child}:${wait.id}`
    const harness = this.deps.live.session(conversation)?.harness
    if (!harness || this.limitAsked.has(key)) return
    if (this.limitAsked.size > 512) this.limitAsked.clear()
    this.limitAsked.add(key)
    const pinned = this.deps.live.pinnedAccount(conversation, harness)
    const model = this.settingsOf(conversation)?.model
    const moves = this.moves!
    void moves.accounts(harness, pinned, true).then(async (accounts) => {
      const from = accounts.find((account) => account.name === pinned) ?? accounts.find((account) => account.active)
      const until = wait.retry?.until ?? from?.spent?.until ?? undefined
      const window = from && await moves.window(harness, from.name, model, until)
      if (!this.stopped) this.noteLimit(edge.child, { harness, ...(from && { account: from.label }), ...(until !== undefined && { until }), ...(window && { window }) }, undefined, false, true)
    })
  }

  /**
   * A limit touched Fin `fin` of a tree: the tree's one notice gathers it (`NOTICE_GATHER_MS`), then says what ran out,
   * until when, what moved where and what waits. A moved Fin says nothing of its own; `to` is where it went, none for
   * one with nowhere to go. One notice per account and reset (`episodeId`). Kept as it happens, in the same step as
   * the move: a host that stops while it gathers leaves it to the next (`resume`).
   */
  private noteLimit(fin: string, limit: NotedLimit, to?: string, apex = false, held = false): boolean {
    const store = this.store()
    if (!store) return false
    const { harness, account, until, window } = limit
    const root = this.rootOf(fin)
    const now = this.now()
    // The episode's notice whichever reading of its reset came first: the Fins' from words, the Apex's to the millisecond.
    const id = this.limits.get(root)?.id ?? episodeId(store.limitNoticesOf(root), limit, now)
    const first = { id, fin, harness, line: "", at: now, ...(until !== undefined && { until }), gathering: { ...(account && { account }), ...(window && { window }), moved: [], stopped: 0 } }
    if (!store.gatherLimitNotice(root, first, to, apex, held)) {
      // Said already, and put away when nothing waited on it: a Fin that waits now brings it back, with the reset.
      if (held && store.standLimitNotice(root, id)) this.noticeChanged(store.edges().of(store.limitNotice(root)?.fin ?? fin))
      return false
    }
    this.gatherNotice(root, id)
    return true
  }

  /** A limit's mark on the tree's notice from `mover`: an Apex's, which has no roster entry of its own, on its first Fin's. False when the notice was said already. */
  private noteMove(mover: Mover, limit: NotedLimit, to?: string): boolean {
    if (mover.edge) return this.noteLimit(mover.edge.child, limit, to)
    const carrier = this.store()?.edges().children(mover.thread)[0]
    return carrier ? this.noteLimit(carrier.child, limit, to, true) : false
  }

  private gatherNotice(root: string, id: string): void {
    if (this.limits.has(root)) return
    const timer = setTimeout(() => this.sayLimit(root, id), NOTICE_GATHER_MS)
    timer.unref()
    this.limits.set(root, { id, timer })
  }

  private sayLimit(root: string, id: string): void {
    this.limits.delete(root)
    const store = this.store()
    if (!store || this.stopped) return
    const notice = store.limitNotices().find((each) => each.root === root && each.notice.id === id)?.notice
    if (!notice?.gathering) return
    const { harness, until, fin, gathering: { account, window, moved, stopped, apex, paused } } = notice
    const now = this.now()
    const conversation = this.conversationOf(root)
    // The Fins that wait, from the list the notice's rows draw (`noticeWaits`), so its line and its rows count the same.
    const waits = conversation ? this.episodeWaits(conversation, root, notice).length : 0
    // What's on its way and what's held in a digest that hasn't gone, which already counts as delivered.
    const held = (conversation ? this.deps.live.held(conversation)?.requests ?? [] : []).filter((request) => request.status === "queued" || request.status === "held").flatMap((request) => request.digest?.notices ?? [])
    const waiting = store.undeliveredReports().filter(({ report }) => report.status !== "progress" && this.rootOf(report.child) === root).length + held.filter((notice) => notice.report.status !== "progress").length
    const words = limitNoticeWords({ harness, ...(account && { account }), ...(until !== undefined && { until }), ...(window && { window }), ...(apex && { apex }), moved, stopped, ...(waits && { paused: waits }), waiting }, (name) => this.deps.harnessLabel(name), now)
    const line = limitNoticeLine(words)
    if (!store.sayLimitNotice(root, id, line)) return
    // `moved` counts Fins: an Apex's own move is `apex`, so one that moved alone logs moved=0.
    hostLog("agents", "a limit's notice", { root, harness, moved: moved.length, ...(apex && { apex }), stopped, paused: paused ?? 0 })
    // One a host came back to past its reset is no news: it's kept as said, so the episode isn't said again.
    if (conversation && (until === undefined || until > now)) this.deps.live.recordNote(conversation, words.ran, words.did)
    // What moved or stopped is that line alone: nothing waits for the person to see it. A Fin that waits keeps it up.
    if (!paused && !stopped && !(conversation && this.noticeWaits(conversation, id).length)) store.seeLimitNotice(root, id)
    // Its end first: a reset that falls between them leaves no timer to say so.
    this.endNotice(root)
    this.noticeChanged(store.edges().of(fin))
  }

  /** A tree's notice ends at its reset: every surface hears it as they hear "Got it", a quiet Thread's too. */
  private endNotice(root: string): void {
    clearTimeout(this.noticeEnds.get(root))
    this.noticeEnds.delete(root)
    const notice = this.standingNotice(root)
    if (notice?.until !== undefined) this.waitOutNotice(root, notice, notice.until)
  }

  /**
   * Until `notice`'s reset. A timer can fire a moment early, so one that finds the notice standing waits on for this
   * notice: read for the tree instead, it could already be past, and that read would end the wait with nothing told.
   */
  private waitOutNotice(root: string, notice: LimitNotice, until: number): void {
    const timer = setTimeout(() => {
      this.noticeEnds.delete(root)
      if (this.standingNotice(root)?.id === notice.id) return this.waitOutNotice(root, notice, until)
      this.noticeChanged(this.store()?.edges().of(notice.fin))
      this.endNotice(root)
    }, Math.min(Math.max(until - this.now(), 1), LONGEST_TIMER_MS))
    timer.unref()
    this.noticeEnds.set(root, timer)
  }

  /** The notice on `edge`'s entry came or went: every surface reads the entry again. */
  private noticeChanged(edge: ThreadParent | undefined): void {
    this.asksMoved(edge)
    if (!edge) return
    this.entries.delete(edge.child)
    this.forget(edge.parent)
    this.childMoved(edge, false)
  }

  /** The next step of an order, as a move's target: a harness takes the model and mode the Thread would start on there. */
  private async targetOf(step: FallbackStep, apex: Apex, tier: AccessTier, cwd: string | undefined): Promise<ThreadTarget> {
    if (step.why !== "harness") return { harness: step.harness, ...(step.why === "account" && { account: step.account }), ...(step.why === "connection" && { tuning: { model: step.model } }) }
    const tuned = await this.tuningOf(apex, step.harness, { ...(cwd && { cwd }) })
    const mode = childMode(this.deps.modes(step.harness), tier)
    return { harness: step.harness, ...(!("refused" in tuned) && tuned.settings && { tuning: tuned.settings }), ...(mode && { modeId: mode.id }) }
  }

  /**
   * Where a Thread held by a limit could go on, for its card: the first place the person could click to, as older
   * windows ask for it. Mako moves nothing by itself; `limitPlaces` lists them all.
   */
  async nextPlace(conversation: string, notice?: string): Promise<{ label: string; harness: string; target: ThreadTarget; choice?: LimitNoticeChoice; back?: FinBack } | undefined> {
    if (notice !== undefined) {
      const held = this.noticeWaits(conversation, notice)
      for (const item of held) {
        const next = (await this.placesFor(item.conversation, item.edge.asked.access!, this.store()!.finTurn(item.edge.child)?.visited ?? []))?.places[0]
        if (next) return { label: next.label, harness: next.step.harness, target: await next.target(), choice: { notice, place: stepKey(next.step),
          waits: [item, ...held.filter(other => other !== item)].slice(0, 64).map(({ edge, wait }) => ({ thread: edge.child, request: wait.id })) } }
      }
      return undefined
    }
    const found = await this.threadPlaces(conversation)
    const next = found?.places[0]
    return next && found ? { label: next.label, harness: next.step.harness, target: await next.target(), back: next.back } : undefined
  }

  /**
   * Every place the person could click to from a limit, best first (`fallbackOrder`): their other accounts of the
   * harness, their model connections, their next harnesses. For a Thread's own wait, or, with `notice`, for a tree's
   * notice, with each Fin waiting on it so one can go alone or all together (`LimitNoticeChoice`). Null when nothing
   * waits on a limit there.
   */
  async limitPlaces(conversation: string, notice?: string): Promise<LimitPlaces | null> {
    if (notice !== undefined) {
      const held = this.noticeWaits(conversation, notice)
      const first = held[0]
      if (!first) return null
      const found = await this.placesFor(first.conversation, first.edge.asked.access!, this.store()!.finTurn(first.edge.child)?.visited ?? [])
      if (!found) return null
      return { ...placesWords(found), waits: held.slice(0, 64).map(({ edge, wait }) => ({ thread: edge.child, request: wait.id, name: this.store()!.thread(edge.child)?.title ?? edge.name })) }
    }
    const found = await this.threadPlaces(conversation)
    return found ? placesWords(found) : null
  }

  /** A top-level Thread's places from its own wait: none for a Fin, whose wait is its tree's notice's. */
  private async threadPlaces(conversation: string): Promise<HeldPlaces | undefined> {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed || store.edges().of(placed.thread)) return undefined
    return this.placesFor(conversation, this.tierOfConversation(conversation) ?? "ask", [])
  }

  /** The places `conversation`'s wait on a limit could go on to, read now, each with its target and its way back. */
  private async placesFor(conversation: string, tier: AccessTier, visited: readonly string[]): Promise<HeldPlaces | undefined> {
    const moves = this.moves
    const placed = this.store()?.journalPlacement(conversation)
    const session = this.deps.live.session(conversation)
    const wait = this.deps.live.held(conversation)?.requests.find(waitsOnLimit)
    if (!moves || !placed || !session || !wait) return undefined
    const pinned = this.deps.live.pinnedAccount(conversation, session.harness)
    const accounts = await moves.accounts(session.harness, pinned, true)
    const from = accounts.find(account => account.name === pinned) ?? accounts.find(account => account.active)
    const model = this.settingsOf(conversation)?.model
    const place: FinPlace = { harness: session.harness, ...(from && { account: from.name }), ...(model && { model }) }
    const order = await moves.order({ from: place, when: "mid-run", tier, ...(session.cwd && { cwd: session.cwd }), visited, accounts })
    const apex: Apex = { session: placed.session, thread: placed.thread, conversation }
    const label = (name: string) => this.deps.harnessLabel(name)
    const until = wait.retry?.until ?? from?.spent?.until ?? undefined
    const window = from && await moves.window(session.harness, from.name, model, until)
    const now = this.now()
    return {
      harness: session.harness, label: label(session.harness), ...(from && { from }), ...(until !== undefined && { until }), ...(window && { window }),
      places: order.steps.map(step => {
        const move: FinMove = { step, from: { harness: session.harness, ...(from && { account: from.label }) }, ...(until !== undefined && { until }), ...(window && { window }) }
        return {
          step, label: movedWords(move, label, now).to.slice(CONTINUED_ON.length), words: switchedWords(move, label, now),
          back: { harness: session.harness, ...(step.why === "account" && from && { account: from.name }), ...(model && { model }), words: backWords(step, session.harness, from, label), to: stepKey(step), until: until ?? now },
          target: () => this.targetOf(step, apex, tier, session.cwd),
        }
      }),
    }
  }

  /**
   * The Wait menu of a tree's limit notice, for one of its waiting Fins or all of them: when their held work goes, at the
   * reset, in an hour, tomorrow morning or a time the person picks (`LimitWaitUntil`). `choice` is the notice and the
   * exact waits it showed, each re-verified as `continueNext` does, so a press never retimes newer work. Each wait keeps
   * the person's time (`retimed`), never before the reset and never sooner than chosen, early room back included; a later
   * choice replaces it. A Thread's own wait is retimed by its queued message's "at" edit (`QueuedPromptEdit`), which
   * keeps the time the same way (`retimeLimitWait`). `id` is the press: the same one again does nothing more. False when
   * none of those waits stands any more.
   */
  waitUntil(conversation: string, id: string, until: LimitWaitUntil, choice: LimitWaitChoice): boolean {
    if (until.kind === "at" && !(until.at > this.now())) return false
    const done = this.waitChoices.get(id)
    if (done !== undefined) return done
    let retimed = false
    for (const item of this.noticeWaits(conversation, choice.notice)) {
      if (!choice.waits.some(wait => wait.thread === item.edge.child && wait.request === item.wait.id)) continue
      retimed = this.deps.live.retimeLimitWait(item.conversation, until, new Set([item.wait.id])).length > 0 || retimed
    }
    this.waitChoices.set(id, retimed)
    if (this.waitChoices.size > 256) this.waitChoices.delete(this.waitChoices.keys().next().value!)
    return retimed
  }

  /** An explicit press re-verifies the shown place and exact waits; it never adopts a newer request after a retry. */
  async continueNext(conversation: string, id: string, choice?: LimitNoticeChoice): Promise<boolean> {
    if (choice) {
      const store = this.store()
      if (!store || !this.moves) return false
      const held = this.noticeWaits(conversation, choice.notice)
      let moved = false
      for (const item of held) {
        if (!choice.waits.some(wait => wait.thread === item.edge.child && wait.request === item.wait.id) || this.moving.has(item.wait.id)) continue
        const valid = () => this.noticeWaits(conversation, choice.notice).some(current => current.edge.op === item.edge.op && current.edge.parent === item.edge.parent && current.edge.child === item.edge.child && current.wait.id === item.wait.id && current.mark === item.mark)
        if (!valid()) continue
        const claim = `person:${id}:${item.wait.id}`
        const turn = store.claimFinMove(item.edge.child, claim, this.generation, this.now())
        if (!turn) continue
        this.moving.add(item.wait.id)
        const apex: Apex = { session: item.edge.parentSession, thread: item.edge.parent, ...(this.conversationOf(item.edge.parent) && { conversation: this.conversationOf(item.edge.parent)! }) }
        try {
          const result = await this.moveOn({ thread: item.edge.child, edge: item.edge, apex, tier: item.edge.asked.access! }, item.conversation,
            this.deps.live.session(item.conversation)!.harness, { limit: undefined, visited: turn.visited },
            { wait: item.wait, since: item.wait.createdAt }, () => {}, { place: choice.place, valid })
          moved = result === true || moved
        } finally { this.moving.delete(item.wait.id) }
      }
      if (moved && !this.noticeWaits(conversation, choice.notice).length) {
        const placed = store.journalPlacement(conversation)
        const notice = placed && this.standingNotice(placed.thread)
        if (placed && notice?.id === choice.notice && store.seeLimitNotice(placed.thread, choice.notice)) this.noticeChanged(store.edges().of(notice.fin))
      }
      return moved
    }
    return this.continueAt(conversation, id)
  }

  /**
   * The person's click on a Thread held by a limit: "Continue on work", or another of the places `limitPlaces` lists
   * (`place`, a `stepKey`; none, the first). It goes there with its whole conversation and what waits goes with it; the
   * transcript says so ("Continued on work@example.com: you chose it when personal@example.com ran out"), and once the place it left has room it's
   * offered back (`backPlace`), never taken back by itself.
   */
  async continueAt(conversation: string, id: string, place?: string): Promise<boolean> {
    const mark = this.deps.live.stopMark(conversation)
    const found = await this.threadPlaces(conversation)
    const next = found && (place === undefined ? found.places[0] : found.places.find(each => stepKey(each.step) === place))
    if (!next || this.deps.live.stopMark(conversation) !== mark) return false
    const went = (await this.deps.continueOn(conversation, { kind: "move", move: { id, to: await next.target() } }, undefined, () => this.deps.live.stopMark(conversation) === mark)) !== undefined
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (!went || !thread) return went
    this.keepBack(thread, next.back)
    this.deps.live.recordNote(conversation, next.words.to, next.words.why)
    hostLog("agents", "a Thread at its limit goes on where the person chose", { thread, why: next.step.why, to: next.step.harness })
    return true
  }

  /**
   * The person moving a Thread to another of its harness's accounts, between turns, limit or not: from the model
   * picker, the line before sending, or extra usage. It stays there (`docs/multiple-accounts.md`): its binding is pinned
   * to `account`, and its session goes on natively where the harness can (`AccountContinuation`), else in a new one with
   * the conversation handed over. The transcript says "Running on work".
   */
  async switchAccount(conversation: string, id: string, account: string): Promise<boolean> {
    const session = this.deps.live.session(conversation)
    const moves = this.moves
    if (!session || !moves || this.inTurn(conversation)) return false
    const accounts = await moves.accounts(session.harness, this.deps.live.pinnedAccount(conversation, session.harness))
    const to = accounts.find(each => each.name === account)
    if (!to || to.unusable) return false
    const from = accounts.find(each => each.name === this.deps.live.pinnedAccount(conversation, session.harness)) ?? accounts.find(each => each.active)
    if (from?.name === account) return false
    const mark = this.deps.live.stopMark(conversation)
    const went = (await this.deps.continueOn(conversation, { kind: "move", move: { id, to: { harness: session.harness, account } } }, undefined, () => this.deps.live.stopMark(conversation) === mark && !this.inTurn(conversation))) !== undefined
    if (!went) return false
    const label = this.deps.harnessLabel(session.harness)
    this.deps.live.recordNote(conversation, `Running on ${to.label}`, from ? `you moved it from ${from.label}` : `you moved it from ${label}'s account`)
    hostLog("agents", "the person moved a Thread to another account", { conversation, harness: session.harness })
    return true
  }

  /**
   * Before a message goes: whether `harness`'s account (`account`, else the one selected) is out of usage now, until
   * when, and another of its accounts with room, as the composer's line says it ("personal is out until 5:00 PM · Start
   * on work"). Null with room, or when its reading can't say.
   */
  async accountRoom(harness: string, account?: string): Promise<AccountRoom | null> {
    const moves = this.moves
    if (!moves) return null
    const accounts = await moves.accounts(harness, account, true)
    const from = (account !== undefined ? accounts.find(each => each.name === account) : undefined) ?? accounts.find(each => each.active)
    if (!from?.spent) return null
    const instead = accounts.find(each => each !== from && !each.spent && !each.unread && !each.unusable)
    return { account: from.name, label: from.label, until: from.spent.until, ...(instead && { instead: { name: instead.name, label: instead.label } }) }
  }

  // ── Back at the reset ──

  /**
   * The person moved `thread` off a place at its limit: where it may go back to once that place has room. A second move
   * keeps the first way back, the place it started on, with where it is now. Nothing takes it back by itself
   * (`docs/multiple-accounts.md`): its composer offers it ("Back to personal") between turns.
   */
  private keepBack(thread: string, back: FinBack): void {
    const store = this.store()
    if (!store) return
    const kept = store.finTurn(thread)?.back
    store.setFinBack(thread, kept ? { ...kept, to: back.to } : back)
  }

  private dropBack(thread: string, why: string): void {
    this.store()?.setFinBack(thread, undefined)
    hostLog("agents", "a Thread stays where its limit sent it", { thread, why })
  }

  /**
   * Whether `thread` can go back where its limit moved it from, now: between turns, still where the limit sent it
   * (anywhere else, the person moved it since), and that place has room: its reset passed and its reading isn't at its
   * limit again, or, with no reset known, its reading shows room. A finished Fin stays where it ended. Undefined while
   * it can't yet; a reason the way back is gone is said by dropping it.
   */
  private async backNow(thread: string): Promise<{ back: FinBack; conversation: string; edge?: ThreadParent } | undefined> {
    const store = this.store()
    const moves = this.moves
    const back = store?.finTurn(thread)?.back
    if (!store || !moves || !back || this.stopped) return undefined
    const edge = store.edges().of(thread)
    if (edge && (edge.closedAt !== undefined || closedFinished(edge))) return void this.dropBack(thread, "it finished")
    const conversation = this.conversationOf(thread)
    const session = conversation && this.deps.live.session(conversation)
    if (!conversation || !session) return undefined
    const [harness, account] = back.to.split(/[:@]/)
    const pinned = this.deps.live.pinnedAccount(conversation, session.harness)
    if (session.harness !== harness || (back.to.includes(":") && pinned !== undefined && pinned !== account)) return void this.dropBack(thread, "the person moved it since")
    if (back.until > this.now() || this.inTurn(conversation)) return undefined
    const accounts = await moves.accounts(back.harness, back.account, true)
    const there = accounts.find((each) => each.name === back.account) ?? accounts.find((each) => each.active)
    // A reading at its limit again waits for its reset; one naming none, or one that can't be read, for a reading with room.
    const spent = there ? there.spent : await this.limitOf(back.harness)
    if (spent && (spent.until === null || spent.until > this.now())) {
      if (spent.until !== null) store.setFinBack(thread, { ...back, until: spent.until })
      return undefined
    }
    if (there?.unread) return undefined
    return { back, conversation, ...(edge && { edge }) }
  }

  /** The person's click back: the Thread goes where its limit moved it from, and its transcript says "Back on personal". */
  private async moveBack(thread: string, { back, conversation, edge }: { back: FinBack; conversation: string; edge?: ThreadParent }): Promise<boolean> {
    const key = `back:${thread}`
    if (this.moving.has(key)) return false
    this.moving.add(key)
    try {
      const session = this.deps.live.session(conversation)
      const tier = edge?.asked.access ?? this.tierOfConversation(conversation) ?? "ask"
      const mode = session?.harness !== back.harness ? childMode(this.deps.modes(back.harness), tier) : undefined
      const to: ThreadTarget = { harness: back.harness, ...(back.account && { account: back.account }), ...(back.model && { tuning: { model: back.model } }), ...(mode && { modeId: mode.id }) }
      const mark = this.deps.live.stopMark(conversation)
      const id = namedUuid(`back:${thread}:${back.until}`)
      const decided = () => !this.inTurn(conversation) && this.deps.live.stopMark(conversation) === mark
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id, to } }, undefined, decided)
      if (!snapshot || this.stopped) return false
      const switching = snapshot.control?.transfers.some((transfer) => transfer.input.id === id && unsettled(transfer))
      const settled = switching ? await this.deps.live.switchSettled(id) : undefined
      if (this.stopped || (settled && settled.state.kind !== "accepted")) return false
      const store = this.store()!
      store.setFinBack(thread, undefined)
      this.deps.live.recordNote(conversation, `Back on ${back.words}`, "you moved it back: it has room again", true)
      if (edge) {
        const rerouted = store.rerouteEdge(edge.child, undefined) ?? edge
        this.movedNotes.set(edge.parent, [...(this.movedNotes.get(edge.parent) ?? []), `"${edge.name}" is back on ${back.words}: it has room again.`])
        this.forget(edge.parent)
        this.childMoved(rerouted, false)
      }
      hostLog("agents", "a Thread went back where its limit moved it from", { thread, to: back.harness })
      return true
    } catch (error) {
      hostWarn("agents", "a Thread couldn't go back after its limit reset; it stays", { thread, error: errorMessage({ error }) })
      return false
    } finally {
      this.moving.delete(key)
    }
  }

  /**
   * Where a Thread the person moved off a limit can go back to, for its composer's line ("Back to personal"): with the
   * time it's due, which once passed means the place has room now. Under every setting: nothing goes back by itself.
   */
  async backPlace(conversation: string): Promise<{ label: string; at: number } | undefined> {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const back = thread ? this.store()!.finTurn(thread)?.back : undefined
    if (!thread || !back) return undefined
    if (back.until > this.now()) return { label: back.words, at: back.until }
    return (await this.backNow(thread)) ? { label: back.words, at: back.until } : undefined
  }

  /** The person's "Back to Claude": `backNow`'s checks, made again now. */
  async goBackNow(conversation: string): Promise<boolean> {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const ready = thread ? await this.backNow(thread) : undefined
    return thread && ready ? this.moveBack(thread, ready) : false
  }

  /**
   * What a Fin whose turn ended still waits on, in words: its own Fins at
   * work or waiting, their reports still on their way to it, or the move into
   * its worktree it asked for, after which it carries on there. Its turn's end
   * isn't its result while any holds.
   */
  private waitsOn(thread: ThreadId, conversation: string): string | undefined {
    const own = this.store()!.edges().children(thread).filter((child) => !child.closedAt && WAITED_ON.has(this.stateOf(child).kind))
    const parts: string[] = []
    if (own.length === 1) parts.push(`its ${FIN_WORD} ${own[0]!.name}`)
    else if (own.length) parts.push(`its ${own.length} ${FIN_WORD}s (${own.map((child) => child.name).join(", ")})`)
    if (!own.length && this.wakes.waits(conversation)) parts.push(`what its ${FIN_WORD}s reported, which comes to it next`)
    if (this.deps.movePending?.(conversation)) parts.push("its move into its own worktree")
    const work = this.heldWork(conversation)
    if (work) parts.push(work)
    return parts.length ? parts.join(" and ") : undefined
  }

  /**
   * What a Fin's harness still holds that wakes it when it settles (`pendingWake`): "a monitor it left running", "2
   * commands it left running". Its harness starts the Fin's next turn then, as Claude Code does for a background command
   * or a Monitor's event, so a turn that ended on it hasn't finished.
   */
  private heldWork(conversation: string): string | undefined {
    const held = this.deps.live.held(conversation)
    const work = held ? pendingWake(held.session, held.nativeAgents, this.now()) : null
    return work ? `${backgroundWorkText(work)} it left running` : undefined
  }

  /**
   * A Fin whose turn ended waiting: once it waits on nothing, isn't at work
   * and has no digest coming, that turn's reply is its result. One its Fins'
   * reports wake reports when that turn ends instead.
   */
  private checkAwaiting(edge: ThreadParent): void {
    const held = this.awaiting.get(edge.child)
    if (!held || edge.closedAt !== undefined) return
    if (this.ready(held.conversation) !== "idle" || this.wakes.waits(held.conversation) || this.waitsOn(edge.child, held.conversation)) {
      // Its work is back, or a turn runs: the wait for a wake counts again from the next end it's seen with none.
      delete held.quiet
      this.graces.get(edge.child)?.()
      this.graces.delete(edge.child)
      return
    }
    const snapshot = this.deps.live.held(held.conversation)
    const newest = snapshot?.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
    // Its harness says the work ended before it starts the turn that work wakes (`WAKE_GRACE_MS`): while that turn may
    // still come, with the process there to start it and nothing past the ceiling, nothing is said yet.
    if (held.work && !held.woke && newest?.id === held.request && providerHolds(snapshot?.session) && !staleWork(snapshot?.nativeAgents, this.now()).length) {
      const grace = this.deps.wakeGraceMs ?? WAKE_GRACE_MS
      held.quiet ??= this.now()
      const left = held.quiet + grace - this.now()
      if (left > 0) {
        if (!this.graces.has(edge.child)) this.graces.set(edge.child, this.later(left, () => {
          this.graces.delete(edge.child)
          const now = this.store()?.edges().of(edge.child)
          if (now && this.awaiting.get(edge.child) === held) this.checkAwaiting(now)
        }))
        return
      }
    }
    this.stopAwaiting(edge.child)
    if (held.work && newest?.id !== held.request) {
      // A turn its harness started on that work (a Monitor's event, a command settling) came after it: that turn's end
      // is its word, as `turnEnded` reads it.
      if (newest && (newest.status === "completed" || newest.status === "failed" || newest.status === "interrupted")) this.turnEnded(edge, held.conversation, newest.id)
      return
    }
    // Its harness's process ended while what it waited on still ran: that work ended with it, and nothing wakes it now.
    if (held.work && !providerHolds(snapshot?.session) && snapshot?.session.connection !== "hibernated") {
      const why = snapshot?.session.error
      this.keepReport(edge, {
        id: `report:${edge.child}:${held.request}:work-ended`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        summary: `Its ${this.deps.harnessLabel(snapshot!.session.harness)} process ended while it waited on ${held.work}${why ? ` (${why})` : ""}, so that work ended with it and nothing will wake it. A message resumes it.`,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
      return
    }
    // That work ended without its harness starting a turn on it (Claude dropped a Monitor that timed out, or one TaskStop
    // ended, saying nothing), or nothing was heard of it past the ceiling: nothing will wake it. It ended without a result.
    if (held.work && !held.woke) {
      const stale = staleWork(snapshot?.nativeAgents, this.now()).length > 0
      const why = stale
        ? `Nothing was heard of ${held.work} in ${HELD_WORK_CEILING_MS / 3_600_000} hours, so Mako no longer counts on it.`
        : `${held.work.charAt(0).toUpperCase()}${held.work.slice(1)} ended without waking it.`
      const said = this.deps.live.turnReply(held.conversation, held.request)?.text ?? ""
      this.keepReport(edge, {
        id: `report:${edge.child}:${held.request}:work-ended`,
        child: ThreadIdSchema.parse(edge.child),
        status: "failed",
        unfinished: true,
        summary: `${why} ${unfinishedSummary(said)}`.slice(0, 16_000),
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      })
      return
    }
    this.turnEnded(edge, held.conversation, held.request)
  }

  /** A run Mako stopped outlived its kill: its Fin's row says so (`stuckWords`), and it keeps its place. */
  private runStuck(edge: ThreadParent): void {
    this.childMoved(this.store()?.edges().of(edge.child) ?? edge, false)
  }

  /**
   * A Fin's turn may have been cut short: once Mako's own continuation would
   * have been scheduled (`STRANDED_AFTER_MS`), a cut turn nothing picks up
   * becomes a question for its Apex (`reportCut`). Looked at once per cut.
   *
   * While Mako's own continuation of it is on its way (a reconnect whose native turn is still being verified, or queued
   * for its next try after a check that couldn't finish yet, `NativeVerificationPendingError`), nothing is asked: the
   * wait counts from when that continuation settled without going on. Counted from the cut, the question was once
   * written while a verification still ran past the wait, and the turn then went on: the question was dropped as
   * stale (`AgentWakes.notice`), a stored report its Apex never heard.
   */
  private watchCut(conversation: string): void {
    // Read from memory, or from its journal's summary: a host starting with a hundred Fins on disk read each in to learn it,
    // and the residency budget had let most go again since `resumeInSlices` read them, so each came back on the loop.
    if (this.stopped || !this.deps.live.turnCut(conversation)) return
    const snapshot = this.deps.live.snapshot(conversation)
    const last = snapshot?.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
    if (!snapshot || (last?.status !== "interrupted" && last?.status !== "uncertain") || !last.interruption || last.interruption.reason === "stopped" || last.interruption.reason === "steered") return
    const continuing = continuationUnsettled(snapshot, last.id)
    const armed = this.cutChecks.get(conversation)
    // Armed as things stand: its wait goes on. A continuation that settled since the look was set starts the wait anew,
    // from now (a snapshot moves as it settles, `moved`); one that set out since makes the look wait for it.
    if (armed && armed.continuing === continuing) return
    if (armed) clearTimeout(armed.timer)
    const timer = setTimeout(() => {
      this.cutChecks.delete(conversation)
      // Still on its way: looked at again, so a continuation that settled without a snapshot moving is still noticed.
      if (continuing) this.watchCut(conversation)
      else this.checkCut(conversation)
    }, STRANDED_AFTER_MS)
    timer.unref()
    this.cutChecks.set(conversation, { timer, continuing })
  }

  private checkCut(conversation: string): void {
    if (this.restarts.has(conversation)) return
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge || edge.closedAt !== undefined || !this.deps.live.snapshot(conversation)) return
    // What Mako continues itself is continued before anyone is asked: a crash's cut whose continuation wasn't admitted
    // when this host took the Fin up (its conversation not read in yet, or refused for that moment) is asked for again
    // here, under the same request, so one admitted since changes nothing. Asked only after, the question was once
    // written for a turn that then went on, and no digest ever carried it (`current`): a stored report its Apex never
    // heard.
    this.continueCrashed(conversation, { op: edge.op })
    const snapshot = this.deps.live.snapshot(conversation)
    if (!snapshot) return
    const cut = strandedTurn(snapshot.requests)
    if (!cut) return
    // A continuation on its way through a reconnect is a transfer until it commits, not yet a request: the cut is
    // looked at again once it has settled, and the wait before the question counts from then (`watchCut`).
    if (continuationUnsettled(snapshot, cut.id)) return this.watchCut(conversation)
    this.reportCut(edge, snapshot.requests, cut)
  }

  /**
   * A Fin's cut turn nothing will continue: its Apex hears what cut it, why
   * it isn't going on, and what it had in flight, as a question it answers
   * with one call (`CUT_ANSWERS`): continue it, stop it, or its own words.
   */
  private reportCut(edge: ThreadParent, requests: readonly LiveRequest[], cut: LiveRequest): void {
    const interruption = cut.interruption!
    const why = continuationsSpent(requests, cut, this.now())
      ? `Mako continued it ${RESTART_CHAIN} times in a row and each was cut short too, so it stopped trying.`
      : interruption.reason === "signed-out"
        ? "It can go on once its harness is signed in again."
        : "Mako doesn't continue a turn cut that way on its own."
    const flight = (interruption.calls ?? []).filter((call) => call.result === "none").map((call) => call.title)
    const did = [
      flight.length ? `It had ${flight.length === 1 ? "a call" : `${flight.length} calls`} in flight: ${flight.slice(0, 4).join("; ")}${flight.length > 4 ? "; …" : ""}.` : "",
      interruption.stopped?.length ? `The cut stopped what it left running: ${interruption.stopped.slice(0, 4).join("; ")}.` : "",
    ].filter(Boolean).join(" ")
    this.keepReport(edge, {
      id: cutReportId(edge.child, cut.id),
      child: ThreadIdSchema.parse(edge.child),
      status: "blocked",
      summary: `Its turn was cut short: ${CUT_BY[interruption.reason]}. ${why}${did ? ` ${did}` : ""}`,
      question: "Its turn was cut short. Continue it, give it other words, or stop it?",
      options: [...CUT_OPTIONS],
      recommended: 0,
      action: "Decide whether its cut turn goes on.",
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /** The cut a question its Apex passed to the person came from: the newest cut question before it, if the Fin said nothing between. */
  private cutPassed(edge: ThreadParent): string | undefined {
    const reports = this.store()!.reportsOf(edge.child, 0)
    const passed = reports.at(-1)
    const before = reports.at(-2)
    return passed?.for === "person" && before ? (cutOf(edge.child, before.id) && before.id) : undefined
  }

  /**
   * The Apex's answer to a cut turn's question: continue it where it was cut
   * (a followed run's session resumed here), stop it, or give it other words
   * as its next message.
   */
  private async answerCut(by: Answerer, edge: ThreadParent, op: string, cut: string, words: string): Promise<AgentsAnswered | AgentRefused> {
    const done = (delivery?: FinDelivery): AgentsAnswered => ({ child: edge.child, name: edge.name, answered: "report", ...(delivery && { delivery }) })
    const actor: Actor | undefined = by.kind === "apex" ? { kind: "agent", session: SessionIdSchema.parse(by.apex.session) } : undefined
    if (sameWords(words, CUT_STOP)) {
      await this.end(edge, by.kind === "apex" ? `${STARTED_IT} stopped it after its turn was cut short` : "the person stopped it after its turn was cut short")
      return done()
    }
    if (!sameWords(words, CUT_CONTINUE)) {
      const sent = await this.deliver(edge, namedUuid(op), actor ? `${fromAgent(YOUR_LEAD)}\n${words}` : words, [], actor, "queue")
      return "refused" in sent ? sent : done(sent.delivery)
    }
    if (cut.startsWith("run:")) {
      // Two answers at once read as one: the first takes it, and what a Stop or the engine's end did meanwhile stands.
      if (this.cutsAnswering.has(cut)) return { refused: "conflict", why: `${edge.name}'s cut turn is being continued.` }
      this.cutsAnswering.add(cut)
      try {
        const run = edge.run
        const path = run?.nativeId ? this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId }) : undefined
        const ref = path ? this.deps.catalog.ref(path) : undefined
        // Since its session was last written, when it last worked: its end is only when a host found it gone.
        const written = Date.parse(ref?.updatedAt ?? "")
        const note = await cutAccount(ref?.cwd, Number.isFinite(written) ? written : run?.startedAt ?? run?.ended?.at ?? this.now(), "provider-exited", this.now())
        if (this.stopped || this.store()?.edges().of(edge.child)?.closedAt !== undefined) return { refused: "conflict", why: `${edge.name} was stopped while its cut turn was answered.` }
        // Its session resumes here (`takeOver`), the continuation its first message.
        const sent = await this.deliver(edge, namedUuid(op), `${continueTurnPrompt("provider-exited", "mako")}${note ? `\n\n${note}` : ""}`, [], actor, "queue")
        if ("refused" in sent) return sent
        hostLog("agents", "cut turn continued", { op: edge.op, run: true, by: by.kind })
        return done(sent.delivery)
      } finally {
        this.cutsAnswering.delete(cut)
      }
    }
    const conversation = this.conversationOf(edge.child)
    const request = conversation ? this.deps.live.snapshot(conversation)?.requests.find((each) => each.id === cut) : undefined
    if (!conversation || !request?.interruption) return { refused: "conflict", why: `${edge.name}'s cut turn isn't in its conversation here anymore: agents_send gives it a message.` }
    if (!strandedTurn(this.deps.live.snapshot(conversation)!.requests)) return { refused: "conflict", why: `${edge.name}'s cut turn was already picked up.` }
    const brief = cutBrief(edge.op, request)
    try {
      this.deps.live.continueTurn(conversation, { requestId: namedUuid(op), reason: request.interruption.reason, continues: cut, ...(brief ? { brief } : { since: request.interruption.at }), actor: actor ?? { kind: "service", name: "auto-continue" } })
    } catch (error) {
      return { refused: "unavailable", why: `${edge.name}'s turn couldn't be continued: ${errorMessage({ error })}` }
    }
    hostLog("agents", "cut turn continued", { op: edge.op, request: cut, by: by.kind })
    return done("turn")
  }

  /** A followed run ended: its end is its last report, unless it reported while it ran; held notices go to its next turn. */
  private runEnded(edge: ThreadParent, ended: RunEnd): void {
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: ended.kind })
    const run = edge.run!
    const store = this.store()
    const reported = store?.reportsOf(edge.child, run.startedAt - 1).some((report) => !report.implicit) ?? true
    // A run that ended without saying how, as one a quit, a crash or a shutdown ended does, is cut short: its Apex decides.
    if (store && !reported && ended.kind === "unknown")
      this.keepReport(edge, {
        id: cutReportId(edge.child, `run:${run.startedAt}`),
        child: ThreadIdSchema.parse(edge.child),
        status: "blocked",
        summary: `Its run was cut short: ${ended.detail ?? "its process ended without saying how it went."} Mako doesn't start it again on its own; continuing it resumes its session here.`,
        question: "Its run was cut short. Continue it, give it other words, or stop it?",
        options: [...CUT_OPTIONS],
        recommended: 0,
        action: "Decide whether its cut run goes on.",
        implicit: true,
        ownerGeneration: this.generation,
        at: ended.at,
      })
    else if (store && ended.kind !== "stopped" && !reported)
      this.keepReport(edge, {
        id: `report:${edge.child}:run:${run.startedAt}`,
        child: ThreadIdSchema.parse(edge.child),
        status: ended.kind === "done" ? "done" : "failed",
        summary: ended.detail ?? (ended.kind === "done" ? "It finished." : "It ended without saying how it went."),
        implicit: true,
        ownerGeneration: this.generation,
        at: ended.at,
      })
    void this.release(edge)
    void this.drain()
  }

  /** `heard`: its Apex knows already (a sibling's ask of the same cause told it), so it's kept delivered and wakes no one. */
  private keepReport(reporting: ThreadParent, report: Report, heard = false): { report: Report; deduped: boolean } | AgentRefused {
    // Its own report is the Fin at work; one Mako writes for it (a cut turn, a silent turn's end) isn't.
    if (!report.implicit) this.quiet.activity(reporting.child)
    const store = this.store()!
    // A new report of a Fin closed as finished is news of an open one: the edge opens first, so the report is kept and
    // heard as any, and its six hours start from this report. A repeat of one it kept opens nothing.
    const standing = store.edges().of(reporting.child)
    const edge = standing && closedFinished(standing) && !store.hasReport(report.id) ? this.reopen(standing, "a report") : reporting
    let kept: ReturnType<ThreadStore["keepReport"]>
    try {
      kept = store.keepReport(report)
    } catch (error) {
      return { refused: "conflict", why: `That report's key was used for another report: ${errorMessage({ error })}` }
    }
    if ("stale" in kept) {
      hostLog("agents", "report refused", { op: edge.op, report: report.id, refused: "stale-owner" })
      return { refused: "stale-owner", why: "A newer owner of this Thread already reported; this one's report is refused." }
    }
    if (kept.deduped) return kept
    hostLog("agents", "report", { op: edge.op, report: report.id, status: report.status, implicit: report.implicit ?? false })
    this.reportKept(kept.report)
    this.keptHere.add(kept.report.id)
    this.latest.set(edge.child, kept.report)
    for (const helper of store.edges().children(edge.child)) {
      if (this.leadQuestions(helper).length) this.childMoved(helper, false)
    }
    if (report.status === "done" || report.status === "failed") this.finishedDemand.set(true)
    if (heard || quietProgress(report)) store.markReportsDelivered([report.id], this.now())
    else this.noticeOf(edge, kept.report, undefined, "off-the-call")
    this.childMoved(edge, false)
    for (const wake of this.waiters) wake()
    this.checkHolds(edge.child)
    if (report.status !== "progress") this.finMet(edge.child, `${reportWord(report)}: ${firstLine(report.summary)}`)
    this.pulls.refresh()
    this.recheckEvidence(edge.child)
    return kept
  }

  /**
   * A Fin's result (done or failed) ends the wait it armed before it: what it waited for is moot once it says it's
   * finished. Left armed, its time came minutes later and woke the Fin for nothing, whose turn was then asked to report
   * and said its result again, which woke its Apex a second time. Mako's own Shiver check-in stays: it watches the Fins
   * this one leads. Answers what the ended wait was for, which the report's result says, so a Fin that still wants it
   * arms it again.
   */
  private resultEndsWait(child: string, report: Report): string | undefined {
    if (report.status !== "done" && report.status !== "failed") return undefined
    const own = this.store()!.armedTurnWaits().filter((wait) => wait.thread === child && wait.armedBy === undefined && wait.createdAt <= report.at)
    const ended = own.flatMap((wait) => this.turnWaits.cancel(wait.id, "agent")?.cancelled ? [wait.description] : [])
    return ended.length ? ended.join("; ") : undefined
  }

  /**
   * A Fin's own newer result or question, from a later turn than a question it asked before: it went on past that
   * one, which is set aside. Within one turn each stays open, so a burst of questions, or a question and an update
   * after it, asks all of them. Progress settles nothing.
   */
  private asideByReport(edge: ThreadParent, report: Report): void {
    const pending = this.store()!.openReportAsks(edge.child)
    if (!pending.length) return
    const began = this.turnBegan(edge.child, report.at)
    if (began === undefined) return
    const older = pending.filter((open) => open.id !== report.id && open.at < began)
    this.setAside(edge, older, "reported", { after: report.id })
  }

  /**
   * When a Fin's turn that ran at `at` began: the newest message its harness was sent by then. Undefined where its
   * conversation isn't in memory or sent none, so nothing is set aside on a guess.
   */
  private turnBegan(child: string, at: number, requests = this.requestsOf(child), answers = this.store()!.answerRequests(child)): number | undefined {
    let latest: LiveRequest | undefined
    for (const request of requests ?? [])
      if (request.dispatchedAt !== undefined && request.dispatchedAt <= at && (latest?.dispatchedAt === undefined || request.dispatchedAt > latest.dispatchedAt)) latest = request
    // Reporting back on a note or an exact answer does not withdraw unrelated decisions.
    if (!latest || latest.preserveQuestions || answers.has(latest.id)) return undefined
    return latest.dispatchedAt
  }

  /** A Fin's messages as its conversation holds them in memory; never read in from disk for this. */
  private requestsOf(child: string): readonly LiveRequest[] | undefined {
    const conversation = this.conversationOf(child)
    return conversation ? this.deps.live.held(conversation)?.requests : undefined
  }

  /** A Fin's result or end meets every turn wait naming it. */
  private finMet(child: string, words: string): void {
    this.turnWaits.metWhere((item) => item.kind === "fin" && item.fin === child, words)
  }

  /** `notice:{child}:{reportId}` to the Apex's owner: this host, which has the Apex's conversation; a report its spawn asked not to hear goes nowhere but its strip. */
  private noticeOf(edge: ThreadParent, report: Report, wake?: string, read: "in-order" | "off-the-call" = "in-order"): void {
    // The report may have awaited file evidence across the transaction that moved its parent.
    edge = this.store()?.edges().of(edge.child) ?? edge
    const notice = this.noticeFor(edge, report, wake)
    if (!notice) return
    if (edge.remote?.source && this.store()?.execution(edge.parentSession)?.state !== "elsewhere") return
    // Its Apex is on another device: the report waits in the store, unheard, until that device's host takes it.
    if (edge.remote) {
      if (this.places) this.places.queued(edge.remote.device)
      else hostLog("agents", "notice waits", { notice: notice.id, device: edge.remote.device, why: "this device isn't signed in to Mako" })
      return
    }
    const route = report.retainsQuestion && this.askOn(edge, report) === "lead" ? this.decisionRoute(edge) : edge
    const conversation = this.frontOf(route.parent, route.parentSession)
    if (conversation && (read === "in-order" || this.deps.live.held(conversation))) return this.wakes.notice(conversation, this.rootOf(edge.parent), notice)
    // A report (`off-the-call`) whose Apex's conversation isn't in memory: it's read in off this call, on a reader, and
    // the notice follows. Read in here, a report read the Apex's whole journal on the loop. Kept unheard in the store
    // meanwhile, so a host that stops first sends it on its start. A starting host's notices (`resume`) go in order
    // with the rest of what it resumes: one that came after its Apex's wakes resumed was never heard.
    if (conversation) return this.wakes.noticeWhen(this.deps.live.readIn([conversation]), conversation, this.rootOf(edge.parent), notice)
    // An Apex whose turns a process Mako didn't start runs: the report waits unheard in the store until that process ends.
    const apex = this.store()!.edges().of(edge.parent)
    if (!apex?.run) return
    if (apex.run.ended) return void this.release(apex)
    hostLog("agents", "message held", { notice: notice.id, until: "its process exits" })
  }

  /** What a report is to its Apex: a notice, or nothing, and heard, when its route sends it elsewhere. */
  private noticeFor(edge: ThreadParent, report: Report, wake?: string): Notice | undefined {
    const store = this.store()!
    const route = report.for === "person" ? (report.told ? "apex" : "person") : reportRoute(edge.asked, report.status, !quietProgress(report))
    if (route !== "apex") {
      store.markReportsDelivered([report.id], this.now())
      hostLog("agents", "report kept", { op: edge.op, report: report.id, status: report.status, to: route, wake: edge.asked.wake ?? "decisions" })
      return undefined
    }
    return {
      id: `notice:${edge.child}:${report.id}`,
      report,
      label: `"${edge.name}" (${this.deps.harnessLabel(this.harnessOf(edge))})`,
      fin: { name: edge.name, harness: this.harnessOf(edge) },
      from: store.thread(edge.child)?.sessions[0] ?? edge.parentSession,
      ...(wake && { wake }),
      ...(edge.asked.mode === "wait" && (report.status === "done" || report.status === "failed") && { settledOnly: true as const }),
      ...(report.status === "done" && report.question && { decision: decisionOn(edge.asked, report) }),
      ...(report.unfinished && { ...holding(this.waitingAfter(edge)) }),
    }
  }

  /** The names of the starts queued to go after a Fin, oldest first. */
  private waitingAfter(edge: ThreadParent): string[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => {
      const queued = parseQueued(spawn)
      const after = queued?.after?.some((ref) => (ref.gate?.child ?? ref.child) === edge.child || (ref.op !== undefined && ref.op === edge.op))
      return queued && after ? [(queued.input.name ?? queued.input.title ?? "queued").slice(0, 200)] : []
    }).slice(0, 32)
  }

  /**
   * The notices of Fins here whose Apex is on another device that no such device has taken yet, oldest first
   * (`AgentPlaces`). One the account refused for good is out of it, and stays unheard (`ThreadStore.refuseNotice`).
   */
  private outbox(): OutboxNotice[] {
    const store = this.store()
    if (!store) return []
    const edges = store.edges()
    const waiting = store.undeliveredReports()
    const refused = waiting.length ? store.refusedNotices() : undefined
    return waiting.flatMap(({ report }) => {
      const edge = edges.of(report.child)
      if (edge?.remote?.source && store.execution(edge.parentSession)?.state !== "elsewhere") return []
      return edge?.remote && !quietProgress(report) && !refused?.has(report.id) && this.noticeFor(edge, report) ? [{ edge, report }] : []
    })
  }

  /** Whether a notice of a Fin here is on its way to the account: work this machine stays up for (`AgentPlaces.posting`). */
  posting(): boolean {
    return this.places?.posting() ?? false
  }

  /** This machine's link to the account is up, or its credential renewed: the notices it kept go now (`AgentPlaces.renewed`). */
  accountLinked(): void {
    this.places?.renewed()
    this.mailbox?.flush()
    // On the cloud machine an Apex moved to, the account relays its calls for its Fins on devices: a stop or a record's
    // ask that waited for it goes now.
    const store = this.store()
    if (!store || !this.places?.relays() || this.stopped) return
    this.retryStops()
    for (const edge of store.edges().all) if (edge.placed) this.recordPlaced(edge.child, "now")
  }

  /**
   * A Fin that is an Apex of its own ended its process: its conversation opens
   * on Mako's live driver, and the reports its Fins left unheard wake it there
   * as any Apex's do. They're read from the store, so a process that ended
   * while no host ran is heard from the next one.
   */
  private async release(edge: ThreadParent): Promise<void> {
    const run = edge.run
    const store = this.store()
    if (!store || !run?.nativeId || this.releasing.has(edge.child)) return
    const edges = store.edges()
    const notices = store.undeliveredReports().flatMap(({ report, wake }) => {
      const child = edges.of(report.child)
      const notice = child?.parent === edge.child && report.status !== "progress" ? this.noticeFor(child, report, wake) : undefined
      return notice ? [notice] : []
    })
    if (!notices.length) return
    const path = this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId })
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!path || !ref?.cwd) {
      hostWarn("agents", "a held message has no session to resume; it waits unheard", { child: edge.child, notices: notices.length })
      return
    }
    const conversationId = namedUuid(`resume:${edge.child}:${run.nativeId}`)
    this.releasing.add(edge.child)
    try {
      await this.deps.startLive(run.harness, ref.cwd, { conversationId, resume: run.nativeId, threadPath: path })
      hostLog("agents", "held message released", { child: edge.child, notices: notices.length, conversation: conversationId })
      for (const notice of notices) this.wakes.notice(conversationId, this.rootOf(edge.child), notice)
    } catch (error) {
      hostWarn("agents", "a held message could not start its turn; it waits for the next start", { child: edge.child, error: errorMessage({ error }) })
    } finally {
      this.releasing.delete(edge.child)
    }
  }

  /**
   * Stops a Fin, once: its running turn, or its process group. The delegation
   * closes first, with why, so the turn the stop cuts short ends as stopped
   * rather than as a failure that wakes the Apex, which asked for it.
   */
  private async end(asked: ThreadParent, why: string): Promise<boolean> {
    // One closed as finished wasn't stopped: a stop or an archive closes it in its own words, as it closes an open Fin
    // that finished, so it reads as stopped and nothing Mako sends by itself opens it.
    const edge = closedFinished(asked) ? this.store()?.reopenEdge(asked.child, this.now()) ?? asked : asked
    if (edge.placed) {
      const ended = await this.stopAway(this.apexOfEdge(edge), edge, why)
      if ("refused" in ended) hostWarn("agents", "a Fin placed elsewhere couldn't be stopped; it goes on there", { op: edge.op, refused: ended.refused, why: ended.why })
      return "stopped" in ended && ended.stopped
    }
    for (const crossing of this.crossings.get(edge.child) ?? []) crossing.stopped = true
    // What it asked waits on nobody once its work there ends: kept in its history, answerable there, out of Needs you.
    this.setAside(edge, this.store()!.openReportAsks(edge.child), why === "the person archived it" ? "archived" : "stopped")
    const conversation = this.conversationOf(edge.child)
    // Stopped already: a turn or a message still going there is what a stop now ends.
    if (edge.closedAt) {
      if (!conversation || !(await this.halt(edge, conversation))) return false
      hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why, again: true })
      this.childMoved(edge, false)
      void this.drain()
      return true
    }
    const store = this.store()!
    const closed = store.keepEdge({ ...edge, closedAt: this.now(), closedReason: stopReason(why) })
    // What waits looks again now; a Fin whose turn is still being cancelled holds its place until that's done (`occupies`).
    void this.drain()
    this.runs.stop(edge.child, why.slice(0, 2000))
    if (conversation) await this.halt(edge, conversation)
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why })
    this.finMet(edge.child, `stopped: ${why}`)
    // The Fin's own wait ends with its work.
    if (conversation) this.turnWaits.cancelOf(conversation, why === "the person archived it" ? "archive" : "stop")
    this.childMoved(closed, false)
    // Its own queued Fins now wait for it to resume.
    this.queueRefresh()
    this.pulls.refresh()
    void this.drain()
    return true
  }

  /**
   * Stops a Fin placed elsewhere, where it runs (`mako:agents-stop`): once its device says it stopped, the delegation
   * closes here too, with why. A device that can't be reached is said, and nothing closes: the stop is kept on the
   * Fin's edge and sent once that device answers (`retryStops`), unless its Apex sends the Fin on first.
   */
  private async stopAway(apex: Apex, edge: ThreadParent, why: string): Promise<{ stopped: boolean } | { pending: string } | AgentRefused> {
    const { answer, epoch } = await this.touchPlaced<Exclude<AgentsStopResult, AgentRefused>>(apex, edge, "mako:agents-stop", { child: edge.child, reason: why }, "stop")
    const store = this.store()!
    if ("refused" in answer) {
      // Its device answered that it won't: there's nothing to keep.
      if (answer.refused !== "place-unavailable" && answer.refused !== "unavailable") return { refused: answer.refused, why: answer.why }
      const name = edge.placed ? placeName(edge.placed.target) : "its device"
      // A retry while the owner is away must not rewrite the same edge and invalidate the Session inventory.
      if (!edge.placed?.stop) {
        store.keepPlaced(edge.child, { stop: { at: this.now(), why: why.slice(0, 2_000) } })
        hostLog("agents", "stop kept", { op: edge.op, child: edge.child, place: edge.asked.place ?? "", refused: answer.refused })
      }
      return { pending: `${name} can't be reached now, so ${edge.name} isn't stopped yet and may be at work there. The stop is kept: it goes once ${name} answers. ${answer.why}` }
    }
    const shut = edge.closedAt === undefined ? store.keepEdge({ ...edge, closedAt: this.now(), closedReason: stopReason(why) }) : edge
    const closed = store.keepPlaced(edge.child, { working: false, epoch, stop: undefined }) ?? shut
    hostLog("agents", "end", { op: edge.op, child: edge.child, outcome: "stopped", why, place: edge.asked.place ?? "" })
    this.forget(edge.parent)
    this.childMoved(closed, false)
    void this.drain()
    return { stopped: answer.stopped.length > 0 || edge.closedAt === undefined }
  }

  /** A stopped Fin's turn stops and its waiting messages pause, as the person's Stop pauses them; whether either was there. */
  private async halt(edge: ThreadParent, conversation: string): Promise<boolean> {
    const status = this.deps.live.session(conversation)?.status
    const turn = status === "running" || status === "starting" || Boolean(this.deps.live.held(conversation)?.requests.some((request) => request.status === "dispatching"))
    if (turn) await this.deps.live.cancel(conversation).catch((error) => hostWarn("agents", "a Fin's turn could not be stopped", { op: edge.op, error: errorMessage({ error }) }))
    let paused = 0
    try {
      paused = this.deps.live.stopHolds(conversation)
    } catch (error) {
      hostWarn("agents", "a stopped Fin's messages couldn't be paused", { op: edge.op, error: errorMessage({ error }) })
    }
    return turn || paused > 0
  }

  // ── Finished Fins ──

  /**
   * Closes every Fin that finished `FINISHED_CLOSE_MS` ago with nothing left open, and answers the Fins it closed. Until
   * this, no edge was ever closed for being finished: on 2026-11-17 the person's store held 113 open Fins, 98 of them
   * done, 61 for over a week, each in every prompt's note, every list and every start's read of its journal. Closing
   * is bookkeeping alone. The edge takes `FINISHED_CLOSE` as its reason, the Fin still reads as done or failed
   * (`childState`), and nothing is cancelled, no process is stopped, no report is written and no worktree goes here. A
   * message to it, from anyone, opens it again in the same Session (`reopen`), as a stopped Fin's does.
   *
   * A closed edge is passed over by what looks for open questions and waits, so it closes only when there are none:
   * every condition is read (`keptOpen`, `conversationHolds`) in the same step as the write, with nothing awaited
   * between. A conversation that isn't in memory is read in first, a slice at a time: only its journal says whether a
   * message still waits there.
   */
  closeFinished(): Promise<string[]> {
    this.closing ??= this.closeFinishedNow().finally(() => {
      this.closing = undefined
    })
    return this.closing
  }

  /** `closeFinished` where nobody waits for it: at a host's start and as a turn settles, while an open Fin has finished. */
  private sweepFinished(): void {
    void this.closeFinished().catch((error: Error) => hostWarn("agents", "finished Fins couldn't be closed; the next pass looks again", { error: errorMessage({ error }) }))
  }

  private async closeFinishedNow(): Promise<string[]> {
    const closed: string[] = []
    const store = this.store()
    // Not before the last host's leftovers are taken up (`resume`): until then what's pending isn't all known.
    if (!store || this.stopped || !this.starts.isRecovered || !store.writable) return closed
    this.sync()
    let facts = this.finishedFacts(store)
    let read = store.moved()
    /** What's pending as the store stands now, read again only once it moved; the moment is always now. */
    const current = () => {
      if (store.moved() === read) return void (facts = { ...facts, now: this.now() })
      this.sync()
      facts = this.finishedFacts(store)
      read = store.moved()
    }
    for (const listed of store.edges().all) {
      // What takes no read first: most Fins aren't finished, or not for long enough.
      const latest = this.latest.get(listed.child)
      if (listed.closedAt !== undefined || !latest || !this.finished(listed) || this.now() - (listed.placed ? this.placedLast(listed) : latest.at) < FINISHED_CLOSE_MS) continue
      const heldAt = this.finishedHeld.get(listed.child)
      if (heldAt !== undefined && this.now() - heldAt < FINISHED_CLOSE_MS) continue
      // One Fin a turn of the loop: looking at one may read its every report once, and a tree has many.
      await new Promise((resolve) => setImmediate(resolve))
      if (this.stopped) break
      current()
      const standing = store.edges().of(listed.child)
      if (!standing || this.keptOpen(standing, facts)) continue
      const cold = this.conversationsOfThread(listed.child).filter((conversation) => this.deps.live.session(conversation) && !this.deps.live.held(conversation))
      if (cold.length) {
        if (!(await this.deps.live.readIn(cold, "read in a Thread's Fins")) || this.stopped) break
        // Whatever came while they were read counts: the store and the engine are read again from here.
        current()
      }
      const edge = store.edges().of(listed.child)
      if (!edge || this.keptOpen(edge, facts)) continue
      if (this.conversationHolds(edge, facts.now)) {
        this.finishedHeld.set(edge.child, facts.now)
        continue
      }
      this.finishedHeld.delete(edge.child)
      const shut = store.keepEdge({ ...edge, closedAt: facts.now, closedReason: FINISHED_CLOSE })
      // Another host's stop came first: its reason stands.
      if (!closedFinished(shut)) continue
      closed.push(shut.child)
      hostLog("agents", "closed as finished", { op: shut.op, child: shut.child, finishedFor: facts.now - (this.latest.get(shut.child)?.at ?? facts.now) })
      this.forget(shut.parent)
      this.childMoved(shut, false)
      current()
    }
    // A placed Fin's record ends once it's idle past the close, whether or not its edge could close.
    for (const edge of store.edges().all) if (edge.placed?.recorded && edge.closedAt === undefined && this.placedIdle(edge)) this.recordPlaced(edge.child)
    // The job comes back only while an open Fin has finished, or will be found to have, or a placed Fin is on record.
    this.finishedDemand.set(!this.stopped && store.edges().all.some((edge) => edge.closedAt === undefined && (this.finished(edge) || edge.placed?.recorded === true)))
    return closed
  }

  /**
   * Why a Fin's edge is open now, as the sweep reads it without reading anything in; undefined for one it would close,
   * or that isn't a Fin here. For Diagnostics, the log and a test's failure, never for a decision: `closeFinished` reads
   * it all again as it closes.
   */
  keptOpenBy(child: string): string | undefined {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge) return undefined
    this.sync()
    const facts = this.finishedFacts(store)
    return this.keptOpen(edge, facts) ?? this.conversationHolds(edge, facts.now)
  }

  /** Whether a Fin's last report says it finished: done, or failed asking nothing. Its edge closes on nothing less. */
  private finished(edge: ThreadParent): boolean {
    const latest = this.latest.get(edge.child)
    return latest !== undefined && (latest.status === "done" || (latest.status === "failed" && !latest.question?.trim()))
  }

  /** What one pass reads of the store once for every Fin it looks at: who something still waits on, or for. */
  private finishedFacts(store: ThreadStore): FinishedFacts {
    const pending = new Set<string>()
    for (const { report } of store.undeliveredReports()) pending.add(report.child)
    for (const kept of store.undeliveredAnswers()) pending.add(kept.child)
    for (const kept of store.undeliveredPullWakes()) pending.add(kept.child)
    const awaited = new Set<string>()
    const unread = new Set<string>()
    for (const spawn of store.queuedSpawns()) {
      const queued = parseQueued(spawn)
      // A start this build can't read may name any Fin of its tree: none of them closes while it waits.
      if (!queued) {
        unread.add(spawn.tree)
        continue
      }
      awaited.add(queued.lead.thread)
      for (const ref of queued.after ?? []) {
        if (ref.gate) awaited.add(ref.gate.child)
        if (ref.child) awaited.add(ref.child)
        if (ref.op) awaited.add(ref.op)
      }
    }
    for (const wait of store.armedTurnWaits()) {
      awaited.add(wait.thread)
      for (const item of wait.items) if (item.kind === "fin") awaited.add(item.fin)
    }
    return { store, now: this.now(), actions: store.pendingActionThreads(), pending, awaited, unread }
  }

  /**
   * Why a Fin's edge stays open, or undefined when it finished `FINISHED_CLOSE_MS` ago and nothing waits on it or for
   * it, as far as the store and this engine say; its conversation's own queue is `conversationHolds`'s to say. Each
   * line is one thing a closed edge would hide or strand: a question, an action, an answer owed either way, a report
   * its Apex hasn't taken, a start that waits on it, Fins of its own, a wait Mako watches.
   */
  private keptOpen(edge: ThreadParent, facts: FinishedFacts): string | undefined {
    const { store, now } = facts
    const child = edge.child
    if (edge.closedAt !== undefined) return "closed already"
    // What a Fin placed here owes is its Apex's device's to know: that device closes it, and this one keeps its edge.
    if (edge.remote) return "its lead is on another device"
    // A Fin this device placed elsewhere closes here as one here does, by what its device said last: idle (`working`),
    // with no stop or start of it still owed to its device. Its record with the account ends with it
    // (`recordPlaced`), so a tree's open placed Fins, and their records, are what it started or heard from within
    // `FINISHED_CLOSE_MS` and what still works or asks. Whatever reaches it opens it again, its next report included.
    if (edge.placed && (edge.placed.working || edge.placed.stop || this.queuedAway(edge.op))) return "its device hasn't said it's idle"
    const latest = this.latest.get(child)
    if (!latest || !this.finished(edge)) return "not finished"
    // A placed Fin's by when this device took its report, never by its device's clock.
    if (now - (edge.placed ? this.placedLast(edge) : latest.at) < FINISHED_CLOSE_MS) return "finished too recently"
    // Opened again by a message: its time starts over, whatever its last report's age.
    if (edge.resumed && now - edge.resumed.at < FINISHED_CLOSE_MS) return "opened again too recently"
    // Named whether or not this host reads pull requests: a host that does must find the wait open.
    if (latest.status !== "failed" && latest.waitingOn?.some((item) => item.kind === "pull-request")) return "waits on a pull request"
    if (edge.run && (!edge.run.ended || this.runs.isTerminating(child) || this.runs.reading(child)?.working)) return "its run goes on"
    if (this.starting.has(edge.op) || this.starts.has(edge.op)) return "starting"
    const state = this.stateOf(edge)
    if (state.kind !== "ended" || state.decision || (state.outcome !== "done" && state.outcome !== "failed")) return "not finished as it reads now"
    if (store.openReportAsks(child).length) return "an open question"
    if (facts.actions.has(child)) return "an open action"
    if (facts.pending.has(child)) return "a report, an answer or a pull request's outcome undelivered"
    if (facts.awaited.has(child) || facts.awaited.has(edge.op) || facts.unread.has(this.rootOf(child))) return "a start or a wait names it"
    if (store.edges().children(child).some((own) => own.closedAt === undefined)) return "open Fins of its own"
    for (const start of this.starts.values()) if (start.thread === child) return "a start of its own under way"
    for (const hold of this.holds) if (hold.child === child) return "a start holds for its result"
    if (this.awaiting.has(child) || this.crossings.has(child) || this.unanswered.has(child) || this.undecided.has(child) || this.cutsAnswering.has(child) || this.releasing.has(child))
      return "the engine waits on it"
    const answer = this.answersHeld.get(child)
    if (answer && !answer.delivered) return "an answer on its way"
    if (store.finTurn(child)) return "a move under way"
    if (store.limitNotice(this.rootOf(child))?.fin === child) return "a limit's notice stands on it"
    if (this.owesApex(edge)) return "owes its lead an answer"
    // Its result in a digest its Apex hasn't taken, or a steer unanswered: heard by the store, not yet by the Apex.
    if (this.wakes.steered(`notice:${child}:${latest.id}`)) return "its lead hasn't taken its result"
    const apex = this.frontOf(edge.parent, edge.parentSession)
    if (apex && !this.deps.live.held(apex) && this.deps.live.leftUnsettled(apex)) return "its lead's queue isn't read in"
    const waiting = apex ? this.deps.live.held(apex)?.requests ?? [] : []
    if (waiting.some((request) => (request.status === "queued" || request.status === "held") && request.digest?.notices.some((notice) => notice.report.child === child)))
      return "its lead hasn't taken its result"
    return undefined
  }

  /**
   * Why a Fin's own conversations keep its edge open, or undefined when every one is in memory, idle and empty-handed:
   * no turn, no message queued, held or being sent, nothing asked, no work its harness left running, no cut turn, no
   * wait. One this host can't read keeps it open: what it can't see it doesn't close.
   */
  private conversationHolds(edge: ThreadParent, now: number): string | undefined {
    const store = this.store()
    const live = this.deps.live
    const conversations = this.conversationsOfThread(edge.child)
    // A run Mako never drove has no conversation here: its process's end, on this device, is all there is of it.
    // A Fin this device placed elsewhere has its conversation on its own device, which said it's idle (`keptOpen`).
    if (!conversations.length) return edge.placed || (edge.run?.ended && edge.run.device === store?.deviceId) ? undefined : "no conversation on this host"
    for (const conversation of conversations) {
      if (this.deps.archived?.(conversation)) return "archived"
      const held = live.session(conversation) ? live.held(conversation) : undefined
      if (!held) return "a conversation this host hasn't read in"
      if (live.atWork(conversation) || live.switching(conversation)) return "at work"
      if (held.requests.some((request) => request.status === "queued" || request.status === "held" || request.status === "dispatching")) return "a message waits in its queue"
      if (held.permissions.length || live.waitingOn(conversation) || live.pendingAsk(conversation)) return "it asks"
      if (pendingWake(held.session, held.nativeAgents, now)) return "work its harness left running"
      const last = held.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
      if (last && (last.status === "interrupted" || last.status === "uncertain")) return "a turn cut short"
      if (this.cutChecks.has(conversation)) return "a cut turn being looked at"
      if (store?.armedTurnWaitOf(conversation)) return "an armed wait"
      if (this.deps.movePending?.(conversation)) return "a move into its worktree"
      // A question its Apex asked that no report of its has answered, whether or not its Apex was told yet (`owedOf`).
      if (held.requests.some((request) => request.expects === "answer") && this.owedOf(edge, conversation).length) return "a question its lead asked, unanswered"
    }
    return undefined
  }

  // ── What a Fin shows ──

  /** A Fin's reading, with the quiet stretch `QuietWatch` holds now, while it holds, and the file it shares with another (`FinCollisions`). */
  private childReading(edge: ThreadParent): ChildThread {
    const read = this.liveReading(edge)
    // Its Thread's own name (the title it was started under, or the person's) whatever runs it, and whether or not its
    // conversation is loaded yet: a host's start reads its Fins before it opens their conversations.
    const named = this.store()?.thread(edge.child)?.title
    const reading = named && named !== read.title ? { ...read, title: named } : read
    const since = reading.working ? this.quiet.quietSince(edge.child) : undefined
    const told = since === undefined ? undefined : this.quietSteps.get(edge.child)
    const sharing = this.sharingOf(edge)
    if (since === undefined && !sharing) return reading
    return {
      ...reading,
      ...(since !== undefined && { quiet: { since, ...(told?.since === since && told.step && { step: told.step }), ...(told?.since === since && told.running && { running: true as const }) } }),
      ...(sharing && { sharing }),
    }
  }

  /** What the Fin's Thread shows now, from whatever runs its current turn: one source at a time. */
  private liveReading(edge: ThreadParent): ChildThread {
    if (edge.placed) return this.placedReading(edge)
    const run = edge.run
    const conversation = this.askingConversation(edge.child)
    // A run Mako stopped is read from its process until that has exited (`AgentRuns.isTerminating`), whatever reads after it.
    if (run && (!run.ended || !conversation || this.runs.isTerminating(edge.child))) return this.runs.reading(edge.child) ?? { source: "followed", harness: run.harness }
    if (!conversation) return { source: "live", ...(this.starting.has(edge.op) && { starting: "launching" as const }) }
    const live = this.deps.live
    const session = live.session(conversation)
    if (!session) return { source: "live" }
    const held = live.held(conversation)
    // A request sent and not yet answered is work, before its harness says it runs; one nothing will send isn't.
    const busy = live.atWork(conversation)
    const messageHold = !busy && this.messageHold(conversation)
    const waiting = this.personWaiting(conversation) ?? (messageHold ? { for: "needs-you" as const, line: messageHold } : undefined)
    const last = held?.requests.filter((request) => request.status !== "queued" && request.status !== "held").at(-1)
    // A provider reset keeps logical work pending without taking an execution place.
    const reset = !busy && !waiting ? held?.requests.find(request => request.status === "held" && request.pause !== "stop" && request.retry?.cause === "rate-limited" && request.continues?.auto) : undefined
    const resetWait = reset?.retry && `${this.deps.harnessLabel(session.harness)}'s usage limit to reset at ${resetWords(reset.retry.until ?? reset.retry.at, this.now())}`
    const signedInWait = !busy && !waiting && held && signInResuming(signInPause(held.requests), held.requests)
      ? `${this.deps.harnessLabel(session.harness)} to resume after sign-in when an execution place opens` : undefined
    // A turn that ended on its own Fins' work or its move is still at work, on that.
    const ownerWait = !busy && !waiting && held && nextInLine(held.requests, session.status === "failed")?.ownerCheck
      ? "your account" : undefined
    const waits = ownerWait || resetWait || signedInWait || (!busy && !waiting && last?.status === "completed" ? this.waitsOn(edge.child, conversation) : undefined)
    const working = busy || waits !== undefined
    const workSince = waits ? held?.activityAt : last && (last.dispatchedAt ?? last.createdAt)
    const thread = this.store()?.thread(edge.child)
    const title = thread?.title ?? session.title
    // A reading is taken of every Fin there is, on every look: it holds to what memory has, and never reads a journal in.
    const settings = held ? settingsIn(held) : session.settings
    const model = settings?.model
    const catalog = this.deps.catalogOf?.(session.harness)
    // The catalog held newest may be another folder's, which doesn't list a model only this Fin's project does: its
    // words as its own folder's catalog said them when its model was decided stand in while it runs on that model.
    const runsOn = (catalog && finTuningWords(catalog, settings)) || (model && edge.tuned?.model === model ? edge.tuned.words : undefined)
    return {
      source: "live",
      conversation,
      // The newest Session or an older one with a question can own this journal. Both arrays use membership order.
      session: thread?.sessions[this.sessionsOf(edge.child).findIndex((journals) => journals.includes(conversation))],
      ...(session.nativeId && { nativeId: session.nativeId }),
      ...(session.nativePath && { path: session.nativePath }),
      ...(title && { title }),
      harness: session.harness,
      ...(model && { model }),
      ...(runsOn && { runsOn }),
      ...((session.status === "starting" || this.starting.has(edge.op)) && { starting: "launching" as const }),
      ...(working && { working }),
      ...(working && workSince !== undefined && { workSince }),
      ...(working && last && { workInputs: inputsOf(last.id, held?.control?.actions) }),
      ...(waits ? { step: ownerWait ? "Waiting to hear from your account" : `Waiting for ${waits}`, awaiting: waits } : working && held && { step: lastStep(held.blocks.slice(-24), session.harness) }),
      ...(waiting && { waiting: this.waitingOf(edge, waiting.line, live.pendingAsk(conversation)) }),
      ...(!working && last?.status === "failed" && { ended: { outcome: "failed" as const, ...(last.error && { reason: last.error }), at: turnFailedAt(last, held?.activityAt, edge.createdAt) } }),
      ...(!working && last?.status === "interrupted" && last.interruption?.reason === "stopped" && { ended: { outcome: "stopped" as const, at: last.interruption.at } }),
      startedAt: edge.createdAt,
      ...(held?.activityAt && { updatedAt: held.activityAt }),
    }
  }

  /**
   * A Fin placed elsewhere, read from what this device keeps of it (`Placed.working`): at work from its start, and
   * from each message and answer of its Apex's that reached it, until its device says it isn't. Its device's word
   * comes with each notice and whenever it's asked (`agents_list`, `agents_read`, an admission, this device's return).
   */
  private placedReading(edge: ThreadParent): ChildThread {
    const latest = this.latest.get(edge.child)
    const working = edge.closedAt === undefined && edge.placed?.working === true
    const session = SessionIdSchema.safeParse(edge.placed?.session)
    // What it runs on as its place answered, else what its Apex asked: a record from before kept only the ask.
    const model = edge.placed?.model ?? edge.asked.model
    return {
      source: "placed",
      ...(session.success && { session: session.data }),
      ...(edge.asked.harness && { harness: edge.asked.harness }),
      ...(model && { model }),
      ...(edge.placed?.runsOn && { runsOn: edge.placed.runsOn }),
      ...(working && { working, step: `On ${edge.placed ? placeName(edge.placed.target) : "another device"}` }),
      startedAt: edge.createdAt,
      ...(latest && { updatedAt: latest.at }),
    }
  }

  /** What a Fin's harness waits on, as its state says it: whose it is (the line says why when it's the person's) and what answers it. */
  private waitingOf(edge: ThreadParent, line: string, pending: PendingAsk | undefined): NonNullable<ChildThread["waiting"]> {
    const ask = pending ? nativeAsk(pending) : undefined
    const why = this.personsBecause(edge, ask, line)
    // What waits on the person for something no answer of its Apex's gives (needs-you: its subagent waiting on them,
    // say) is theirs.
    const on = !ask ? "person" : !why ? "lead" : ask.kind === "approval" ? "approval" : "person"
    return { question: why ? `${closed(line)} ${theirsLine(ask, why)}` : line, on, ...(ask && { ask }) }
  }

  /**
   * Why a Fin's ask `line` is the person's, or undefined when it's its Apex's
   * alone: an Apex answers within its own access (a question on any, an
   * approval on full access), unless its spawn asked to hear only its result,
   * it left the ask to the person, or it hasn't answered in time.
   */
  private personsBecause(edge: ThreadParent, ask: FinAsk | undefined, line: string): string | undefined {
    if (personOnly(ask)) return "only the person gives it"
    if (reportRoute(edge.asked, "blocked") !== "apex") return `${STARTED_IT} hears only ${edge.asked.wake === "never" ? "what it reads" : "its result"}`
    if (this.passed(edge, ask)) return `${STARTED_IT} left it to you`
    if (this.belowFull(edge, ask)) return `${STARTED_IT} isn't on full access`
    const escalated = this.escalated.get(edge.child)
    return escalated?.line === line ? escalated.why : undefined
  }

  /**
   * Whether another open Fin of the same Apex waits on the person for `cause` and has told its Apex so: twelve Fins
   * blocked on one key wake their Apex once, and the person answers them together from one Inbox row.
   */
  private causeTold(edge: ThreadParent, cause: string | undefined): boolean {
    if (!cause) return false
    return this.store()!.edges().children(edge.parent).some((sibling) => {
      if (sibling.child === edge.child || sibling.closedAt !== undefined || this.latest.get(sibling.child)?.for !== "person") return false
      const conversation = this.answeringConversation(sibling.child)
      const provide = conversation === undefined ? undefined : this.deps.live.pendingAsk(conversation)?.provide
      return provide !== undefined && variablesCause(provide) === cause
    })
  }

  private passed(edge: ThreadParent, ask: FinAsk | undefined): boolean {
    return Boolean(ask && this.latest.get(edge.child)?.id === passedId(edge.child, ask.id))
  }

  /** The Apex's tier when `ask` is an approval and the Apex isn't on full access, so can't answer it. */
  private belowFull(edge: ThreadParent, ask: FinAsk | undefined): AccessTier | undefined {
    if (ask?.kind !== "approval") return undefined
    const parent = this.frontOf(edge.parent, edge.parentSession)
    // An Apex on another device answers at the access it placed the Fin with, as this device bounded it.
    const tier = edge.remote?.access ?? (parent ? this.tierOfConversation(parent) : undefined) ?? "ask"
    return tier === "full" ? undefined : tier
  }

  private stateOf(edge: ThreadParent): ChildState {
    this.sync()
    return childState(edge, this.childReading(edge), this.journalOf(edge.child))
  }

  /** A notice of a harness ask speaks only while the ask does: the digest, state and current report share that rule. */
  private latestOf(child: string): Report | undefined {
    const report = this.latest.get(child)
    return report?.implicit && report.status === "blocked" && !this.current({ report }) ? undefined : report
  }

  private journalOf(child: string): ChildJournal {
    const latest = this.latestOf(child)
    const store = this.store()
    const kept = (latest ? store?.answerOf(latest.id) : undefined) ?? this.answersHeld.get(child)
    const aside = latest ? store?.asideOf(latest.id) : undefined
    const asides = store?.asidesOf(child).filter((each) => each.person).slice(-SET_ASIDE_LIMIT)
      .map((each): SetAsideAsk => ({ question: each.question, words: asideWords(each.why), at: each.at, ask: each.asked }))
    return { ...(latest && { latest }), ...(kept && { answered: { by: kept.by, answer: kept.answer, ask: kept.ask, request: kept.request, at: kept.at, ...(kept.op === kept.request && { routine: true as const }), ...(kept.delivered && { delivered: true as const }) } }), ...(aside && { aside }), ...(asides?.length && { asides }) }
  }

  /**
   * Sets a Fin's open questions aside unanswered (`AskAside`): it went on past them, so they leave Needs you, the
   * counts, the Inbox and any escalation, and stay in its history, where an answer still reaches it as a message. One
   * answered or already set aside keeps what it has. Returns those it set aside now.
   */
  private setAside(edge: ThreadParent, reports: readonly Report[], why: AsideReason, how: { by?: "lead" | "person"; after?: string } = {}): AskAside[] {
    const store = this.store()
    if (!store || !reports.length) return []
    const at = this.now()
    const set = store.setAsksAside(reports.map((report): AskAside => ({
      ask: report.id, child: ThreadIdSchema.parse(edge.child), why, ...(how.by && { by: how.by }), ...(how.after && { after: how.after.slice(0, 600) }),
      question: (report.question?.trim() || reportPhase(report) || "It asked for a decision.").slice(0, 4_000), asked: reportAsk(report),
      ...(this.askOn(edge, report) === "person" && { person: true as const }), at,
    })))
    if (!set.length) return set
    hostLog("agents", "asks set aside", { op: edge.op, child: edge.child, why, asks: set.map((aside) => aside.ask).join(" "), ...(how.after && { after: how.after }) })
    this.childMoved(edge, false)
    this.recheckEvidence(edge.child)
    return set
  }

  /** Whose a report's question is: the person's when it was in their Needs you, else its Apex's. */
  private askOn(edge: ThreadParent, report: Report): "lead" | "person" {
    if (report.status === "done") return decisionOn(edge.asked, report)
    return report.for === "person" || reportRoute(edge.asked, report.status) !== "apex" ? "person" : "lead"
  }

  /** The owner, active binding and dispatched turn fence work that can cross a replacement. Queuing a note changes none of them. */
  private attemptOf(edge: ThreadParent): string {
    const conversation = this.conversationOf(edge.child)
    const held = conversation && this.deps.live.held(conversation)
    let turn: string | undefined
    if (held) {
      for (let i = held.requests.length - 1; i >= 0; i--) {
        const request = held.requests[i]!
        if (request.status === "queued" || request.status === "held" || request.status === "canceled") continue
        turn = request.id
        break
      }
    }
    return namedUuid(JSON.stringify([this.generation, edge.op, edge.createdAt, edge.child, edge.parent, edge.parentSession, edge.placed?.epoch, edge.resumed?.at,
      conversation, conversation && this.deps.live.stopMark(conversation), held && held.control?.activeBindingId, turn]))
  }

  private entryOf(edge: ThreadParent, read?: { reading: ChildThread; journal: ChildJournal }): NativeAgent {
    this.sync()
    const held = this.entries.get(edge.child)
    // A notice past its reset leaves what's held whatever's next to say so: the Inbox and a phone read it from here.
    if (held && (!held.child?.limitNotice || sameLimitNotice(held.child.limitNotice, this.noticeOn(edge)))) return held
    const journal = read?.journal ?? this.journalOf(edge.child)
    // Only the roster projects this decision into Needs you. The report and its original authority stay intact.
    const latest = journal.latest
    const inbox = latest?.retainsQuestion && this.decisionRoute(edge) !== edge
      ? { ...journal, latest: { ...latest, for: "person" as const } } : journal
    const made = childEntry(edge, read?.reading ?? this.childReading(edge), inbox)
    if (made.stoppable && made.child) made.child.stopId = this.attemptOf(edge)
    const notice = this.noticeOn(edge)
    // Only the owning host can answer retained reports. A placed Fin is opened on its own device.
    const questions = edge.placed || closedFinished(edge) ? [] : this.otherPersonQuestions(edge, openAsk(childStateOf(made)))
    const entry = made.child && (notice || questions.length)
      ? { ...made, child: { ...made.child, ...(notice && { limitNotice: notice }), ...(questions.length && { questions }) } }
      : made
    this.entries.set(edge.child, entry)
    return entry
  }

  /** A Fin's entry moved: its Apex's conversations hear it, and a decision it waits on reaches its Apex once. */
  private childMoved(edge: ThreadParent, progressOnly: boolean): void {
    if (this.stopped) return
    this.sync()
    if (edge.placed) this.recordPlaced(edge.child)
    // Every batch of a working Fin comes here, so the Fin is read once for what it asks and for its entry. Only a batch
    // that changes what it asks drops its Apexes' kept walks.
    const moved = { reading: this.childReading(edge), journal: this.journalOf(edge.child) }
    const asks = this.askKey(edge, childState(edge, moved.reading, moved.journal))
    if (this.askKeys.get(edge.child) !== asks) {
      this.askKeys.set(edge.child, asks)
      this.asksMoved(edge)
    }
    if (this.store()?.edges().internalRuns.some((internal) => internal.child === edge.child)) {
      this.occupying.delete(edge.child)
      for (const conversation of this.conversationsOfThread(edge.parent)) {
        this.wakes.refresh(conversation)
        this.deps.live.childrenChanged(conversation, false)
      }
      void this.drain()
      return
    }
    // A place it let go of is the next waiting Fin's at once, whether or not how it reads changed: a Fin shown stopped
    // lets go only when its harness or its process has actually stopped (`occupies`).
    const holds = this.occupies(edge)
    const held = this.occupying.has(edge.child)
    // A Fin taking a place, here or elsewhere, is a reason to read the room: its next look turns it off once none is.
    if (holds) this.roomDemand.set(true)
    if (holds) this.occupying.add(edge.child)
    else this.occupying.delete(edge.child)
    const released = held && !holds
    // Its Apex is on another device, and it stands otherwise than that device last heard, with nothing new to report
    // (its turn ended after a report it made itself, or someone here sent it on): its last report says so again.
    if (edge.remote && (!edge.remote.source || this.store()?.execution(edge.parentSession)?.state === "elsewhere") && holds !== held && this.standingSaid.get(edge.child) !== holds) this.restate(edge)
    const kept = this.entries.get(edge.child)
    // Against what its Apex's conversations last heard (`told`), never what's held, which a reader since may have made.
    const before = this.told.get(edge.child) ?? kept
    this.entries.delete(edge.child)
    const made = this.entryOf(edge, moved)
    // The entry held stands while it says the same: the roster holds that very one.
    const entry = kept && sameChildEntry(kept, made) ? kept : made
    this.entries.set(edge.child, entry)
    if (entry !== kept) {
      // Its one entry takes its place in the roster held, whose other entries stand as they were: read again, each of
      // an Apex's 226 was looked up for every step of any one of them.
      const roster = this.rosters.get(edge.parent)
      const at = roster && kept ? roster.agents.indexOf(kept) : -1
      if (roster && at >= 0) {
        const agents = roster.agents.slice()
        agents[at] = entry
        this.rosters.set(edge.parent, { agents, noticed: kept?.child?.limitNotice || entry.child?.limitNotice ? agents.filter((agent) => agent.child?.limitNotice) : roster.noticed })
      } else this.rosters.delete(edge.parent)
    }
    if (before && sameChildEntry(before, entry)) {
      if (released) void this.drain()
      return
    }
    this.told.set(edge.child, entry)
    const kindChanged = !before || before.state.kind !== entry.state.kind || before.stoppable !== entry.stoppable
    for (const conversation of this.finReaders(edge.parent)) this.deps.live.childrenChanged(conversation, progressOnly && !kindChanged)
    // A digest still unsent is in memory, whose queue keeps it there: one only on disk holds none, and isn't read in.
    if (kindChanged) for (const conversation of this.conversationsOfThread(edge.parent)) if (this.deps.live.held(conversation)) this.wakes.refresh(conversation)
    this.askApex(edge)
    this.watchDecision(edge)
    // Done with the person's decision, then set aside or answered, is "ended" throughout: its group says it's done.
    if (kindChanged || !before || childGroup(childStateOf(before)) !== childGroup(childStateOf(entry))) this.checkInsPast(edge.parent)
    if (kindChanged) {
      this.checkHolds(edge.child)
      // A Fin waiting on its own Fins reads from them: its entry follows, and its result may be in.
      const above = this.store()?.edges().of(edge.parent)
      if (above) {
        this.childMoved(above, false)
        this.checkAwaiting(above)
      }
    }
    // A result can arrive while the Fin is idle or blocked. It releases no slot, but a queued
    // dependent can start now, even if the result wakes nobody.
    const completed = entry.state.kind === "completed" && before?.state.kind !== "completed"
    if (released || completed || (before && before.state.kind === "working" && entry.state.kind !== "working")) void this.drain()
  }

  private checkHolds(child: string): void {
    for (const hold of this.holds) if (hold.child === child) hold.check()
  }

  /**
   * A Fin's harness waits on a question or an approval: the Apex hears it as
   * `blocked`, keyed by what it waits on, told whether it may answer. One it
   * may answer that it leaves for `APEX_ANSWER_MS` goes to the person too
   * (`escalate`), so no ask sits on an Apex busy with a long turn of its own.
   */
  private askApex(edge: ThreadParent): void {
    // Its harness's own ask, which an answer reaches: what only waits on the person (needs-you) no Apex answers, and its
    // row says it's theirs (`waitingOf`).
    const conversation = this.answeringConversation(edge.child)
    const waiting = conversation ? this.deps.live.waitingOn(conversation) : undefined
    if (!conversation || !waiting) {
      this.asked.delete(edge.child)
      this.unwatch(edge.child)
      return
    }
    if (this.asked.get(edge.child) === waiting.line) return
    this.asked.set(edge.child, waiting.line)
    this.unwatch(edge.child)
    const pending = this.deps.live.pendingAsk(conversation)
    const ask = pending ? nativeAsk(pending) : undefined
    const why = this.personsBecause(edge, ask, waiting.line)
    hostLog("agents", "ask routed", { op: edge.op, child: edge.child, ask: ask?.kind ?? waiting.for, to: why ? "person" : "apex" })
    const asked = {
      child: ThreadIdSchema.parse(edge.child),
      status: "blocked" as const,
      summary: `It waits: ${waiting.line}`,
      ...(ask?.options && { options: ask.options }),
      implicit: true as const,
      ownerGeneration: this.generation,
    }
    if (why) {
      // What only the person gives (a proposal, a value) is theirs whatever the Apex's access: it hears so, once.
      const own = personOnly(ask)
      const tier = own ? undefined : this.belowFull(edge, ask)
      if ((tier || own) && reportRoute(edge.asked, "blocked") === "apex" && !this.passed(edge, ask))
        this.keepReport(edge, { ...asked, id: personsId(edge.child, waiting.line), question: tier ? personsApproval(waiting.line, tier) : personsOwn(waiting.line), for: "person", told: true, at: this.now() }, this.causeTold(edge, ask?.provide && variablesCause(ask.provide)))
      return
    }
    this.keepReport(edge, { ...asked, id: `report:${edge.child}:waiting:${namedUuid(waiting.line)}`, question: apexAsk(waiting.line, ask?.kind === "approval"), at: this.now() })
    const line = waiting.line
    this.unanswered.set(edge.child, this.later(this.deps.apexAnswerMs ?? APEX_ANSWER_MS, () => this.escalate(edge.child, line, ask)))
  }

  private unwatch(child: string): void {
    this.unanswered.get(child)?.()
    this.unanswered.delete(child)
    this.escalated.delete(child)
  }

  /**
   * The live engine stamped activity in a conversation: its output, a step, a turn beginning. A Fin's quiet starts again
   * (`QuietWatch`); any other conversation's costs a set lookup. Called on every stamp, so it reads no store row twice.
   */
  active(conversation: string): void {
    if (this.stopped || this.notFins.has(conversation)) return
    const child = this.childOfConversation(conversation)
    if (!child) {
      this.notFins.add(conversation)
      return
    }
    this.quiet.activity(child)
  }

  /**
   * Whether a Fin's quiet means anything: it reads as working on Mako's live driver, by the same `atWork` its row reads,
   * and waits on nothing that explains a pause (the person's answer, its own Fins, its move, a usage limit). A Fin
   * placed elsewhere or run by a process Mako follows is its own host's or process's to watch.
   */
  private quietWorking(child: string): boolean {
    const edge = this.store()?.edges().of(child)
    if (!edge || edge.closedAt !== undefined || edge.placed || (edge.run && !edge.run.ended)) return false
    const conversation = this.askingConversation(child)
    if (!conversation || !this.deps.live.atWork(conversation)) return false
    if (this.personWaiting(conversation) !== undefined || this.messageHold(conversation)) return false
    const reading = this.childReading(edge)
    // One whose last word handed its Apex a wait on someone else is waiting, not quiet.
    return reading.working === true && reading.awaiting === undefined && reading.waiting === undefined && !this.latest.get(child)?.awaits
  }

  /**
   * A working Fin was quiet `QUIET_MS` since `since`: its Apex hears it once, in its digest, with its last step and
   * whether that still runs, so it decides (read it, ask it, stop it, or leave a long command be). Not a report: kept
   * nowhere, it changes how the Fin reads in nothing. A Fin whose spawn asked to be heard only on results, or never,
   * isn't named.
   */
  private tellQuiet(child: string, since: number): void {
    const edge = this.store()?.edges().of(child)
    if (!edge || edge.closedAt !== undefined || edge.remote) return
    const wake = edge.asked.wake ?? "decisions"
    const conversation = this.askingConversation(child)
    const held = conversation ? this.deps.live.held(conversation) : undefined
    const blocks = held?.blocks.slice(-24) ?? []
    const harness = this.harnessOf(edge)
    const step = lastStep(blocks, harness)
    const tool = [...blocks].reverse().find((block) => block.type === "tool")
    const running = tool?.type === "tool" && (tool.status === "pending" || tool.status === "running") && blocks.at(-1) === tool
    const forMs = this.now() - since
    this.quietSteps.set(child, { since, ...(step && { step: step.slice(0, 400) }), ...(running && { running: true as const }) })
    // Its row reads quiet now, whoever its notice goes to.
    this.childMoved(edge, true)
    hostLog("agents", "fin quiet", { op: edge.op, forMs, ...(step && { step }), ...(running && { running }), told: wake === "decisions" })
    if (wake !== "decisions") return
    const front = this.frontOf(edge.parent, edge.parentSession)
    if (!front) return
    const quiet = { since, forMs, ...(step && { step: step.slice(0, 400) }), ...(running && { running: true as const }) }
    const report: Report = {
      id: `${QUIET_PREFIX}${child}:${since}`,
      child: ThreadIdSchema.parse(child),
      status: "progress",
      summary: quietLine(quiet),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(front, this.rootOf(edge.parent), {
      id: `notice:${report.id}`,
      report,
      label: `"${edge.name}" (${this.deps.harnessLabel(harness)})`,
      fin: { name: edge.name, harness },
      from: this.store()?.thread(edge.child)?.sessions[0] ?? edge.parentSession,
      quiet,
    })
  }

  /** A quiet stretch ended: the Fin did something, or left work. Its row reads as it is again. */
  private quietChanged(child: string): void {
    this.quietSteps.delete(child)
    if (this.stopped) return
    const edge = this.store()?.edges().of(child)
    if (edge) this.childMoved(edge, true)
  }

  /**
   * A finished call said what it did (`mako:tool-effects`, what attribution's journal takes as that call's evidence): the
   * files it states it wrote are stamped for its Thread (`FinCollisions`). Called for every finished call of every
   * conversation, so one that wrote nothing costs a walk of its effects, and one in no Shiver two lookups more.
   */
  wrote(conversation: string, call: ToolEffects): void {
    if (this.stopped || call.status !== "completed") return
    const paths = statedWrites(call.effects)
    if (!paths.length) return
    const thread = this.childOfConversation(conversation) ?? this.store()?.journalPlacement(conversation)?.thread
    if (!thread) return
    this.collisions.wrote(thread, paths)
    const edge = this.store()?.edges().of(thread)
    // Only a Fin that named its touches is audited against them, so only its writes are kept: at most FIN_WRITES_PATHS
    // each, for the FIN_WRITES_KEPT Fins that wrote last.
    if (!edge || edge.closedAt !== undefined || !edge.asked.touches?.length) return
    const held = this.finWrites.get(thread) ?? new Set<string>()
    for (const path of paths) {
      if (held.size >= FIN_WRITES_PATHS) break
      held.add(path)
    }
    this.finWrites.delete(thread)
    this.finWrites.set(thread, held)
    if (this.finWrites.size > FIN_WRITES_KEPT) this.finWrites.delete(this.finWrites.keys().next().value!)
    this.checkScopeDrift(edge, paths)
  }

  /** Repo-relative path for `path` in `root`, mapping any Mako worktree back to its main checkout. */
  private repoRelativePath(path: string, root: string): string | undefined {
    const worktrees = this.store()?.worktrees() ?? []
    const inMain = (candidate: string): string => {
      const tree = worktrees.find((worktree) => within(worktree.path, candidate))
      return !tree ? candidate : candidate === tree.path ? tree.repoRoot : under(tree.repoRoot, insideOf(tree.path, candidate))
    }
    const mainRoot = inMain(root)
    const mainPath = inMain(path)
    return mainPath === mainRoot ? "" : within(mainRoot, mainPath) ? insideOf(mainRoot, mainPath) : undefined
  }

  /** Repo-relative files a Fin edited, combining live `statedWrites` and optional worktree git status. */
  private async editedFilesOf(edge: ThreadParent): Promise<string[]> {
    const conversation = this.conversationOf(edge.child)
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    const found = new Set<string>()
    if (cwd) {
      for (const abs of this.finWrites.get(edge.child) ?? []) {
        const rel = this.repoRelativePath(abs, cwd)
        if (rel) found.add(rel)
      }
      const extra = await this.deps.changedFiles?.(edge.child, cwd).catch(() => undefined)
      for (const file of extra ?? []) {
        const normalized = touchPath(file)
        if (normalized) found.add(normalized)
      }
    }
    return [...found]
  }

  /** Edited repo-relative paths that do not meet `edge.asked.touches`. */
  private outsideTouchesOf(edge: ThreadParent, edited: readonly string[]): string[] {
    const conversation = this.conversationOf(edge.child)
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    const declared = (edge.asked.touches ?? []).flatMap((touch) => {
      const rel = touch.startsWith("/") && cwd ? this.repoRelativePath(touch, cwd) : touchPath(touch)
      return rel === undefined ? [] : [rel]
    })
    if (!declared.length) return []
    return edited.filter((file) => !meetings([file], declared).length)
  }

  /**
   * Real-time soft scope-drift watcher: alerts `edge`'s lead once per pair if `edge` edits files outside its own
   * declared `touches` that fall inside another active Fin's declared `touches` (same-Shiver or cross-Apex, across
   * worktrees). Never hard-blocks edits and ignores files no other Fin owns to avoid lockfile/barrel noise.
   */
  private checkScopeDrift(edge: ThreadParent, writtenPaths: readonly string[]): void {
    const store = this.store()
    if (!store || !edge.asked.touches?.length) return
    const conversation = this.conversationOf(edge.child)
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    if (!cwd) return
    const edited = writtenPaths.flatMap((path) => {
      const rel = this.repoRelativePath(path, cwd)
      return rel ? [rel] : []
    })
    const outside = this.outsideTouchesOf(edge, edited)
    if (!outside.length) return
    const front = this.frontOf(edge.parent, edge.parentSession)
    if (!front) return
    if ((edge.asked.wake ?? "decisions") !== "decisions") return
    for (const other of store.edges().all) {
      if (other.child === edge.child || other.closedAt !== undefined || other.placed || !other.asked.touches?.length) continue
      const state = this.stateOf(other)
      if (state.kind !== "starting" && state.kind !== "working" && state.kind !== "blocked" && state.kind !== "queued") continue
      const theirConv = this.conversationOf(other.child)
      const theirCwd = theirConv ? this.deps.live.session(theirConv)?.cwd : undefined
      if (!theirCwd || this.repoRelativePath(theirCwd, cwd) === undefined) continue
      const base = this.repoRelativePath(theirCwd, cwd)!
      const theirs = other.asked.touches.flatMap((touch) => {
        const rel = touch.startsWith("/") ? this.repoRelativePath(touch, cwd) : touchPath(touch)
        return rel === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${rel}` : rel]
      })
      const hit = meetings(outside, theirs)
      if (!hit.length) continue
      const key = `${edge.child}:${other.child}`
      if (this.scopeDrifted.has(key)) continue
      this.scopeDrifted.add(key)
      const otherLabel = other.parent === edge.parent
        ? `fin:${other.name}`
        : `${store.apex(this.rootOf(other.parent))?.name ?? "another Thread"}'s fin:${other.name}`
      const shown = hit.slice(0, COLLIDE_FILES)
      const scopeDrift = { with: otherLabel, files: shown, more: hit.length - shown.length }
      const report: Report = {
        id: `scope-drift:${edge.child}:${other.child}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: scopeDriftLine(scopeDrift),
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      }
      hostLog("agents", "fin scope drift into active fin touches", { fin: edge.name, other: other.name, files: hit.length })
      this.wakes.notice(front, this.rootOf(edge.parent), {
        id: `notice:${report.id}`,
        report,
        label: `"${edge.name}" (${this.deps.harnessLabel(this.harnessOf(edge))})`,
        fin: { name: edge.name, harness: this.harnessOf(edge) },
        from: store.thread(edge.child)?.sessions[0] ?? edge.parentSession,
        scopeDrift,
      })
    }
  }

  /**
   * Who a Thread may collide with: its open Fins, and as a Fin its Apex and that Apex's other open Fins, here. A change
   * counts from the later of the two starts, so what an Apex wrote before it started a Fin, or a Fin before its
   * sibling was started, is the base the other began from. A Fin placed elsewhere writes in another checkout.
   */
  private mates(thread: string): Mate[] {
    const edges = this.store()?.edges()
    if (!edges) return []
    const here = (edge: ThreadParent) => edge.closedAt === undefined && !edge.placed && !edge.remote
    const mates = edges.children(thread).filter(here).map((edge): Mate => ({ thread: edge.child, since: edge.createdAt }))
    const own = edges.of(thread)
    if (!own || !here(own)) return mates
    mates.push({ thread: own.parent, since: own.createdAt })
    for (const edge of edges.children(own.parent)) if (edge.child !== thread && here(edge)) mates.push({ thread: edge.child, since: Math.max(own.createdAt, edge.createdAt) })
    return mates
  }

  /**
   * The Apex two colliding Threads share while both are open, and which of them are its Fins: the one that leads the
   * other (`fin` alone), or the parent of both. Undefined once either Fin was stopped or closed.
   */
  private sharedApex(a: string, b: string): { apex: string; fin: ThreadParent; other?: ThreadParent } | undefined {
    const edges = this.store()?.edges()
    const [one, other] = [edges?.of(a), edges?.of(b)]
    const open = (edge: ThreadParent) => edge.closedAt === undefined
    if (one?.parent === b) return open(one) ? { apex: b, fin: one } : undefined
    if (other?.parent === a) return open(other) ? { apex: a, fin: other } : undefined
    return one && other && one.parent === other.parent && open(one) && open(other) ? { apex: one.parent, fin: one, other } : undefined
  }

  /**
   * Two Threads of one Shiver each changed `files` in one folder: both rows say so, and their Apex hears it once a pair,
   * as Mako's own notice (never held, `asksNothing`) under the pair's ID, so the receipt its queue keeps (`carried`) says
   * it once across a restart. Files the pair shares after that ride the Apex's next digest and wake nobody. Neither Fin
   * is told: each would stop for the other. A pair whose spawns asked to be heard only on results, or never, isn't said.
   */
  private tellCollision(a: string, b: string, files: readonly string[], first: boolean): void {
    const shared = this.sharedApex(a, b)
    if (!shared || this.stopped) return
    const { apex, fin, other } = shared
    this.childMoved(fin, true)
    if (other) this.childMoved(other, true)
    hostLog("agents", "fins collided", { op: fin.op, ...(other && { with: other.op }), files: files.length, first })
    if ((fin.asked.wake ?? "decisions") !== "decisions" && (other?.asked.wake ?? "decisions") !== "decisions") return
    const front = this.frontOf(apex, fin.parentSession)
    if (!front) return
    const label = (edge: ThreadParent) => `"${edge.name}" (${this.deps.harnessLabel(this.harnessOf(edge))})`
    const collision = { mate: other?.child ?? apex, ...(other && { with: label(other) }), ...this.collidedIn(files, this.deps.live.session(front)?.cwd) }
    if (!first) {
      this.movedNotes.set(apex, [...(this.movedNotes.get(apex) ?? []), `${label(fin)} ${collisionLine(collision, true)}`])
      return
    }
    const report: Report = {
      id: `${COLLIDE_PREFIX}${a}:${b}`,
      child: ThreadIdSchema.parse(fin.child),
      status: "progress",
      summary: collisionLine(collision),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(front, this.rootOf(apex), {
      id: `notice:${report.id}`,
      report,
      label: label(fin),
      fin: { name: fin.name, harness: this.harnessOf(fin) },
      from: this.store()?.thread(fin.child)?.sessions[0] ?? fin.parentSession,
      collision,
    })
  }

  /** A collision's first files as its Apex's folder holds them, and how many more there are. */
  private collidedIn(files: readonly string[], folder: string | undefined) {
    const shown = files.slice(0, COLLIDE_FILES).map((file) => (folder && file !== folder && within(folder, file) ? insideOf(folder, file) : file))
    return { files: shown, more: files.length - shown.length }
  }

  /** What a Fin's row says of the newest pair it's in whose other Thread is still open (`sharingWords`). */
  private sharingOf(edge: ThreadParent): string | undefined {
    const pairs = this.collisions.of(edge.child)
    for (let index = pairs.length - 1; index >= 0; index -= 1) {
      const pair = pairs[index]!
      const mate = pair.a === edge.child ? pair.b : pair.a
      if (!this.sharedApex(edge.child, mate)) continue
      const named = mate === edge.parent ? undefined : this.store()?.edges().of(mate)?.name
      return sharingWords({ ...(named && { with: named }), files: pair.files.slice(-1), more: pair.files.length - 1 })
    }
    return undefined
  }

  private later(ms: number, run: () => void): () => void {
    if (this.deps.later) return this.deps.later(ms, run)
    const timer = setTimeout(run, ms)
    timer.unref()
    return () => clearTimeout(timer)
  }

  /**
   * A Fin that finished with a decision its Apex makes: one the Apex leaves
   * for `APEX_ANSWER_MS` goes to the person too, as an ask its harness asks
   * does (`escalate`). The minute is the Apex's to answer in, so it starts
   * when the Apex hears the decision (`decisionHeardAt`), never when the Fin
   * reported it: an Apex mid-turn on a harness that hears a digest only at
   * its turn's end can't answer what it hasn't been sent. Until then the
   * decision waits at most `DECISION_HEARD_BY_MS` from its report, and then
   * goes to the person as before. Watched from its report, so a host that
   * starts with one open watches it again, with the same times: both are read
   * from what's kept.
   */
  private watchDecision(edge: ThreadParent): void {
    const state = this.stateOf(edge)
    // Inherited decisions already appear in the Inbox. A timer must not replace their original IDs.
    const pending = this.decisionRoute(edge).parent === edge.parent ? this.leadQuestions(edge)[0] : undefined
    const report = pending?.id ?? (!this.latestOf(edge.child)?.retainsQuestion && state.kind === "ended" && state.decision?.on === "lead" ? state.decision.ask?.id : undefined)
    const held = this.undecided.get(edge.child)
    if (!report) {
      held?.cancel()
      this.undecided.delete(edge.child)
      return
    }
    const heard = this.decisionHeardAt(edge, report)
    // Watched already: armed again only as it's first heard, when the wait to be heard becomes the minute to answer.
    if (held?.report === report && (held.heard || heard === undefined)) return
    held?.cancel()
    this.undecided.delete(edge.child)
    const window = this.deps.apexAnswerMs ?? APEX_ANSWER_MS
    const now = this.now()
    const reported = pending?.at ?? this.latest.get(edge.child)?.at ?? now
    const delay = heard === undefined
      ? Math.max(0, reported + (this.deps.focusMs ?? FOCUS_MS) + window - now)
      // A question kept by its ID keeps its due time across a restart; one from before those IDs has its minute again, as it had.
      : pending ? Math.max(0, heard + window - now) : window
    this.undecided.set(edge.child, { report, heard: heard !== undefined, cancel: this.later(delay, () => this.escalateDecision(edge.child, report)) })
  }

  /**
   * When its Apex's harness took a Fin's decision: the handoff of the digest that carries its notice, or of the turn
   * that digest was folded into; for one steered into a running turn, or heard another way (a `wait` start's answer),
   * when the store marked it heard. Undefined while it waits in the Apex's queue, while a steer carrying it is
   * unanswered, while its Apex's conversation isn't in memory, and while nobody has heard it: the Apex couldn't have
   * answered it yet. Read from the Apex's queue and the store, so it's the same after a restart.
   */
  private decisionHeardAt(edge: ThreadParent, report: string): number | undefined {
    const id = `notice:${edge.child}:${report}`
    if (this.wakes.steered(id)) return undefined
    const apex = this.frontOf(edge.parent, edge.parentSession)
    const requests = apex ? this.deps.live.held(apex)?.requests : undefined
    if (!requests) return undefined
    const carriers = requests.filter((request) => (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((notice) => notice.id === id))
    // No digest carries it: it went as a steer, or was heard without one, and the store's receipt says when.
    if (!carriers.length) return this.store()?.reportDeliveredAt(report)
    let heard: number | undefined
    for (const carrier of carriers) {
      const sent = carrier.joinedInto === undefined ? carrier : requests.find((each) => each.id === carrier.joinedInto) ?? carrier
      if (!handedOver(sent)) continue
      const at = sent.dispatchedAt ?? sent.digest?.sentAt ?? this.now()
      if (heard === undefined || at < heard) heard = at
    }
    return heard
  }

  /** Something their Apex's harness took may have carried these Fins' decisions: each is looked at again (`watchDecision`). */
  private decisionsHeard(children: readonly string[]): void {
    for (const child of children) {
      const edge = this.store()?.edges().of(child)
      if (edge) this.watchDecision(edge)
    }
  }

  /** Its Apex left a Fin's decision `APEX_ANSWER_MS` after hearing it, or didn't hear it in `DECISION_HEARD_BY_MS`: the person is asked too, and the Apex told so, as a done report of the same decision. */
  private escalateDecision(child: string, id: string): void {
    if (this.undecided.get(child)?.report === id) this.undecided.delete(child)
    const store = this.store()
    const edge = store?.edges().of(child)
    if (this.stopped || !store || !edge || edge.closedAt !== undefined) return
    const state = this.stateOf(edge)
    if (this.decisionRoute(edge).parent !== edge.parent) return
    const retained = this.leadQuestions(edge).find(report => report.id === id)
    const from = retained ?? this.latest.get(child)
    if (!retained && from?.retainsQuestion) return
    if (!retained && (state.kind !== "ended" || state.decision?.on !== "lead" || state.decision.ask?.id !== id || from?.id !== id)) return
    if (!from) return
    const front = this.frontOf(edge.parent, edge.parentSession)
    const busy = front !== undefined && this.ready(front) === "queue"
    hostLog("agents", "decision escalated", { op: edge.op, child, after: this.deps.apexAnswerMs ?? APEX_ANSWER_MS, busy, heard: this.decisionHeardAt(edge, id) !== undefined })
    if (front && this.wakes.withdraw(front, `notice:${child}:${id}`)) store.markReportsDelivered([id], this.now())
    this.keepReport(edge, { ...from, id: personsId(child, id), for: "person", told: true, ...(from.retainsQuestion && { supersedes: [id] }), ownerGeneration: this.generation, at: this.now() })
  }

  /**
   * The Apex left its Fin's ask `line` unanswered past `APEX_ANSWER_MS`: the
   * person is asked too, through every surface that reads the Fin's state
   * (the Inbox, a notification, the phone), and the Apex hears that they
   * were, and that it may still answer. A digest still waiting with the
   * first notice gives way to this one.
   */
  private escalate(child: string, line: string, ask: FinAsk | undefined): void {
    this.unanswered.delete(child)
    if (this.stopped || this.asked.get(child) !== line) return
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge || edge.closedAt !== undefined) return
    const ms = this.deps.apexAnswerMs ?? APEX_ANSWER_MS
    const within = waitWords(ms)
    const front = this.frontOf(edge.parent, edge.parentSession)
    const busy = front !== undefined && this.ready(front) === "queue"
    this.escalated.set(child, { line, why: `${STARTED_IT} ${busy ? "is mid-turn and " : ""}didn't answer within ${within}` })
    hostLog("agents", "ask escalated", { op: edge.op, child, after: ms, busy })
    const first = `report:${child}:waiting:${namedUuid(line)}`
    if (front && this.wakes.withdraw(front, `notice:${child}:${first}`)) store.markReportsDelivered([first], this.now())
    this.keepReport(edge, {
      id: personsId(child, line),
      child: ThreadIdSchema.parse(child),
      status: "blocked",
      summary: `It waits: ${line}`,
      question: apexAsk(line, ask?.kind === "approval", `you ${busy ? "are mid-turn and " : ""}didn't answer within ${within}`),
      ...(ask?.options && { options: ask.options }),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /** Seconds since a Fin last did anything (`idleFor`): its transcript's last activity, else its last report or end. */
  private idleOf(edge: ThreadParent, state: ChildState, reading: ChildThread): number | undefined {
    const at = reading.updatedAt ?? this.latest.get(edge.child)?.at ?? reading.ended?.at ?? edge.closedAt ?? edge.createdAt
    return idleFor(state, at, this.now())
  }

  /** A Fin's open pull requests from what this host holds: its worktree branches' as last read, and its reports' (`finPullRequests`). */
  private openPRsOf(edge: ThreadParent): FinPullRequest[] {
    const store = this.store()!
    const held = this.deps.heldPulls
      ? store.worktrees().filter((worktree) => worktree.thread === edge.child).flatMap((worktree) => this.deps.heldPulls!(worktree.repoRoot, worktree.branch))
      : []
    const reports = this.reportsOf(edge.child)
    const key = JSON.stringify(held)
    if (reports.open?.held !== key) reports.open = { held: key, found: finPullRequests(held, reports.pulls) }
    return reports.open.found
  }

  /**
   * What a Fin's reports say (`ReportsHeld`), from what's held while its newest report is the one the store has, and
   * read from the store otherwise: a Fin with no new report costs no read and no parse.
   */
  private reportsOf(child: string): ReportsHeld {
    this.sync()
    const latest = this.latest.get(child)?.id
    const held = this.reportsHeld.get(child)
    if (held && held.last === latest) return held
    const reports = this.store()?.reportsOf(child, 0) ?? []
    const read: ReportsHeld = { last: reports.at(-1)?.id, pulls: reports.flatMap((report) => (report.artifacts?.some((artifact) => artifact.kind === "pull-request") ? [{ artifacts: report.artifacts }] : [])), marks: reports.map(reportMark) }
    this.reportsHeld.set(child, read)
    return read
  }

  /**
   * A report was kept, by this host or another: what's held of its Fin's reports takes it in when it follows the one
   * held last, and is dropped otherwise, to be read again when next asked for. Called before `latest` moves to it.
   */
  private reportKept(report: Report): void {
    const held = this.reportsHeld.get(report.child)
    if (!held) return
    if (held.last === report.id) return
    if (held.last !== this.latest.get(report.child)?.id) return void this.reportsHeld.delete(report.child)
    held.last = report.id
    held.marks.push(reportMark(report))
    if (report.artifacts?.some((artifact) => artifact.kind === "pull-request")) {
      held.pulls.push({ artifacts: report.artifacts })
      delete held.open
    }
  }

  /**
   * A Fin `foldList` drops whatever the budget, as its row's change mark would read it; undefined for one that's
   * listed. One closed as finished (`closeFinished`: ended six hours and more, nothing open), and one that ended over
   * `LIST_ENDED_FOR_MS` ago with nothing open: no question, no decision, no action it reported or holds, no wait. Read
   * from what the engine holds, so a tree's old Fins cost a list no row each. `scope: all` asks this of none.
   */
  private unlisted(edge: ThreadParent, now: number, actions: ReadonlySet<string>): ChangeFacts | undefined {
    // A Fin placed elsewhere is listed by its device's word, which takes this row's place (`listPlaced`).
    if (edge.placed) return undefined
    const state = this.stateOf(edge)
    if (state.kind !== "ended" || state.decision || waitingWords(state.waitingOn)) return undefined
    if (actions.has(edge.child) || this.pendingReports(edge).length) return undefined
    const latest = this.latestOf(edge.child)
    if (!closedFinished(edge)) {
      const idle = this.idleOf(edge, state, this.childReading(edge))
      // The later of when it went quiet and its last report, as the fold reads a row (`lastMoved`): a report since wakes it.
      const quiet = idle === undefined ? undefined : now - idle * 1000
      const moved = quiet === undefined ? latest?.at ?? edge.createdAt : Math.max(quiet, latest?.at ?? quiet)
      if (now - moved <= LIST_ENDED_FOR_MS) return undefined
    }
    const pulls = this.openPRsOf(edge)
    return { state, ...(latest && { report: { status: latest.status, at: latest.at } }), ...(pulls.length && { pulls }), questions: 0, actions: 0, owes: this.owesApex(edge) }
  }

  private strip(edge: ThreadParent, under?: string, actions?: ReadonlySet<string>): AgentStrip {
    const reading = this.childReading(edge)
    const latest = this.latestOf(edge.child)
    const state = this.stateOf(edge)
    const waiting = state.kind === "idle" && state.waitingOn?.length
      ? waitingStateWords(state.waitingOn, state.since, this.now())
      : (state.kind === "blocked" || state.kind === "ended") && waitingWords(state.waitingOn)
    const idle = this.idleOf(edge, state, reading)
    const pulls = this.openPRsOf(edge)
    const pendingQuestions = this.pendingReports(edge).length
    // Only a Fin a pending action names, as its reporter or its owner, has any to count.
    const acts = (actions ?? this.store()!.pendingActionThreads()).has(edge.child)
    const pendingActions = acts ? this.pendingActions(edge.parent, edge.child).total : 0
    const custodyActions = acts ? this.store()!.reportCustody(edge.child).total : 0
    const owes = this.owesApex(edge)
    return {
      child: edge.child,
      name: edge.name,
      ...(under && { under }),
      harness: reading.harness ?? this.harnessOf(edge),
      ...((reading.model ?? edge.asked.model) && { model: reading.model ?? edge.asked.model }),
      ...(reading.runsOn && { runsOn: finTuningLine(reading.runsOn) }),
      ...(edge.tuned?.rule && { rule: ruleWords(edge.tuned.rule) }),
      ...(edge.tuned?.rerouted?.line && { moved: edge.tuned.rerouted.line }),
      origin: edge.origin,
      state,
      ...(reading.title && { title: reading.title }),
      ...(reading.toolUses && { toolUses: reading.toolUses }),
      ...(latest && { report: { status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: latest.unfinished ? latest.summary.split("\n", 1)[0]!.slice(0, 400) : reportPhase(latest) ?? latest.status, at: latest.at } }),
      ...(pendingQuestions && { pendingQuestions }),
      ...(pendingActions && { pendingActions }),
      ...(custodyActions && { custodyActions }),
      ...(owes && { owes }),
      ...(waiting && { waiting }),
      ...(idle !== undefined && { idleFor: idle }),
      ...(pulls.length && { openPRs: pulls }),
      ...(edge.placed && edge.asked.place && { place: edge.asked.place }),
      startedAt: edge.createdAt,
    }
  }

  private reportText(edge: ThreadParent, state: ChildState, selected?: Report) {
    const latest = selected ?? this.latestOf(edge.child)
    if (!latest) return { text: `${this.latest.has(edge.child) ? "No current report" : "No report yet"}. It is ${state.kind}${state.kind === "working" && state.step ? `: ${state.step}` : ""}.` }
    const implicit = latest.status === "progress" ? " (its turn armed a wait)" : " (its turn ended without a report; this is its last reply)"
    const lines = [`${latest.status}${latest.implicit ? implicit : ""}:`, latest.summary]
    if (latest.question) lines.push(`Question: ${latest.question}`)
    if (latest.options?.length) lines.push(`Options: ${latest.options.map((option) => `${option.label}${option.detail ? ` (${option.detail})` : ""}`).join(" · ")}`)
    const waiting = waitingWords(latest.waitingOn)
    if (waiting) lines.push(waiting)
    // Reserve the hashes until we know how much of the report the caller can see.
    const artifacts = latest.artifacts?.some(item => item.sha256) ? latest.artifacts : undefined
    if (!artifacts) lines.push(...reportedArtifacts(latest.artifacts ?? []))
    const pending = this.pendingReports(edge)
    if (pending.length) {
      lines.push("Pending report questions (reading does not resolve them):")
      for (const report of pending.slice(0, 8)) lines.push(`ask ${report.id} · ${decisionOn(edge.asked, report) === "lead" ? "you" : "person"}: ${report.question!.replace(/\s+/g, " ").slice(0, 400)}`)
      if (pending.length > 8) lines.push(`${pending.length - 8} more; agents_read afterAsk: ${pending[7]!.id} pages their exact IDs.`)
    }
    return { text: lines.join("\n"), artifacts }
  }

  private async transcript(edge: ThreadParent): Promise<string> {
    const reading = this.childReading(edge)
    const entries = reading.source === "followed"
      ? await this.runs.tail(edge.child, READ_ENTRIES)
      : reading.path ? (await this.deps.catalog.page(reading.path, undefined, READ_ENTRIES).catch(() => null))?.entries ?? [] : []
    if (!entries.length) return "Its transcript has nothing this device can read yet."
    return entries.map(entryLine).filter(Boolean).join("\n")
  }

  // ── Who and where ──

  /** A routed Fin still belongs to the same Session, under the same device grant. */
  private visibleToParent(apex: Apex, edge: ThreadParent): boolean {
    if (!apex.away) return true
    if (edge.remote?.source) {
      const store = this.store()
      if (!store?.thread(edge.child)?.sessions.every((session) => store.execution(session)?.state === "here")) return false
      const execution = store.execution(edge.parentSession)
      if (this.deps.tree?.source?.() !== edge.remote.source.account || edge.parentSession !== apex.session || execution?.state !== "elsewhere") return false
      // A direct move names the account device separately from its store. After a cloud take, movedOn
      // records the account device itself, at a newer generation than the machine that ran the parent.
      if (edge.remote.device.startsWith("t-") && execution.owner.kind === "device")
        return !apex.away.relayed && execution.owner.device === apex.away.device
      return edge.remote.device === apex.away.device
    }
    return apex.away.relayed ? edge.parentSession === apex.session : edge.remote?.device === apex.away.device
  }

  private apexOf(caller: AgentCaller): Apex | AgentRefused {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: `${FIN_WORD}s need the Thread store, which didn't open.` }
    // A moved Apex's Fins whose records came before its Thread did: kept now it's here, before its first call finds none.
    this.adoptArriving()
    if (caller.kind === "apex") return this.apexAway(caller)
    if (caller.kind !== "agent")
      return { refused: "no-parent", why: `Only a Thread's agent leads ${FIN_WORD}s: call it from a Thread's mako tools, or from its shell, where MAKO_SESSION_ID names it.` }
    const session = SessionIdSchema.safeParse(caller.session)
    const placed = session.success ? store.sessionPlacement(session.data) : undefined
    if (!placed) return { refused: "no-parent", why: "No Thread has that Session." }
    if (store.execution(placed.session)?.state !== "here")
      return { refused: "conflict", why: "This Thread is moving. Manage its Fins where the Thread arrives." }
    const conversation = this.conversationOfSession(placed.session)
    return { session: placed.session, thread: placed.thread, ...(conversation && { conversation }) }
  }

  /**
   * An Apex on another device, calling for the Fins it placed here: its access is at most this device's ceiling for
   * such Fins, and hearing from it says its device is back, so the notices that waited for it go now.
   */
  private apexAway(caller: ApexCaller): Apex | AgentRefused {
    const thread = ThreadIdSchema.safeParse(caller.thread)
    const session = SessionIdSchema.safeParse(caller.session)
    // Relayed by the account for an Apex in the cloud: its device is where the account says it called from, not one of
    // the account's devices, and its notices go through the account already.
    const relayed = this.relayedCallers.has(caller)
    if (!thread.success || !session.success || (!relayed && !z.string().uuid().safeParse(caller.device).success))
      return { refused: "no-parent", why: `A lead on another device names its device, Thread and Session by their IDs.` }
    const ceiling = this.boundCallers.get(caller) ?? this.placedCeiling()
    const lead = this.leadTunings.get(caller)
    if (!relayed) this.places?.heard(caller.device)
    return {
      session: session.data,
      thread: thread.data,
      away: { device: caller.device, access: childAccess(ceiling, caller.access) ?? ceiling, ...(caller.conversation && { conversation: caller.conversation }), ...(caller.forwards !== undefined && { forwards: caller.forwards }), ...(caller.epoch !== undefined && { epoch: caller.epoch }), ...(caller.records && { records: true as const }), ...(relayed && { relayed: true as const }), ...(lead && { lead }) },
    }
  }

  private leadToPlace(apex: Apex): Pick<AgentsPlaceInput, "lead"> {
    const lead = this.leadTuning(apex)
    return lead ? { lead } : {}
  }

  /** An Apex's harness and model now: its live conversation's here, or what its placed start said of it elsewhere. */
  private leadTuning(apex: Apex): LeadTuning | undefined {
    if (apex.away) return apex.away.lead
    const harness = apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined
    const settings = harness && apex.conversation ? this.settingsOf(apex.conversation) : undefined
    return harness && settings?.model ? { harness, settings } : undefined
  }

  /** This Apex as another place hears it call for a Fin it placed there (`ApexCaller`). */
  private async callerOf(apex: Apex, forwards?: string, epoch?: number): Promise<ApexCaller | AgentRefused> {
    // A cloud machine has no device of its own: the account relays its calls, and says where they came from itself.
    const device = this.places?.relays() ? "" : await this.places?.self()
    if (device === undefined) return { refused: "unavailable", why: `This device isn't signed in to Mako now, so it can't reach the ${FIN_WORD}s it placed elsewhere.` }
    return { kind: "apex", device, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.tierOf(apex), ...(forwards !== undefined && { forwards }), ...(epoch !== undefined && { epoch }) }
  }

  /**
   * How a Fin here stands as its device sends a notice of `report`: whether it holds a place, and the newest of its
   * Apex's messages it has heard. One that asks through its harness waits on the answer, whatever its turn shows as
   * the ask is made.
   */
  private standingOf(edge: ThreadParent, report: Report): NonNullable<AgentsNoticeInput["standing"]> {
    const asks = report.implicit === true && (report.status === "blocked" || report.status === "needs-input")
    const working = !asks && this.occupies(edge)
    this.standingSaid.set(edge.child, working)
    return { heard: edge.remote?.heard ?? 1, working, ...this.saidNow() }
  }

  /**
   * This host's next word on a Fin here, in the order every device sorts its words by: its generation, which a host
   * that restarts takes afresh and higher, then its count of sayings in this life.
   */
  private saidNow(): SaidMark {
    this.standingSeq += 1
    return { owner: this.generation, seq: this.standingSeq }
  }

  /** An Apex on another device sets its Fin here to work, or stops it: its device knows that from its own call, so it isn't said back (`restate`). */
  private toldBy(apex: Apex, edge: ThreadParent, working: boolean): void {
    if (apex.away && edge.remote) this.standingSaid.set(edge.child, working)
  }

  /** A Fin here stands otherwise than its Apex's device last heard: its last report goes again, saying how (`AgentPlaces.restate`). */
  private restate(edge: ThreadParent): void {
    const report = this.latest.get(edge.child)
    if (report && !quietProgress(report) && !this.store()?.refusedNotices().has(report.id) && this.noticeFor(edge, report)) this.places?.restate({ edge, report })
  }

  /** A message, an answer or a stop of an Apex on another device reached its Fin here: the count it came with is the newest this Fin heard (`RemoteParent.heard`). */
  private heardFrom(apex: Apex, edge: ThreadParent): void {
    if (apex.away?.epoch !== undefined && edge.remote) this.store()!.keepHeard(edge.child, apex.away.epoch)
  }

  /** One of this Apex's operations on a Fin it placed, answered by the Fin's device (`AgentPlaces.ask`). */
  private async askPlace<Answer extends object>(apex: Apex, edge: ThreadParent, channel: string, input: PlacedAsk, what: string, forwards?: string, epoch?: number): Promise<Answer | AwayRefused> {
    const caller = await this.callerOf(edge.placed?.routed ? { ...apex, session: edge.parentSession } : apex, forwards, epoch)
    if ("refused" in caller) return caller
    if (!this.places || !edge.placed) return { refused: "unavailable", why: `${edge.name} isn't placed anywhere this device can reach.` }
    let target = edge.placed.target
    if (edge.placed.moving) {
      const route = { ...edge.placed.moving, child: edge.child, op: edge.op }
      const location = await this.deps.tree?.location?.(route)
      if (!location || location === "pending") return { refused: "unavailable", why: "Mako is confirming where " + edge.name + " runs. Check its status again before sending work." }
      const store = this.store()
      const current = store?.edges().of(edge.child)
      if (!current?.placed || current.op !== edge.op || current.closedAt !== edge.closedAt)
        return { refused: "unavailable", why: "The Fin changed while it was moving. Check its status again." }
      if (location === "cloud" && current.placed.moving?.move === route.move)
        store?.keepPlaced(edge.child, { target: { kind: "cloud", thread: route.thread }, moving: undefined })
      target = location === "cloud" ? { kind: "cloud", thread: route.thread } : current.placed.target
    }
    const passive = target.kind === "cloud" && (channel === "mako:agents-list" || channel === "mako:agents-read")
    return this.places.ask<Answer>(target, channel, caller, input, what, passive, edge.child)
  }

  /** The Apex of a Fin, from its edge: the Session that started it, and that Session's conversation here. */
  private apexOfEdge(edge: ThreadParent): Apex {
    const conversation = this.conversationOfSession(edge.parentSession)
    return { session: edge.parentSession, thread: edge.parent, ...(conversation && { conversation }) }
  }

  /** Another Fin of the caller's Apex: Fins of one Shiver message each other directly. */
  private siblingIn(caller: Apex, to: string): { own: ThreadParent; edge: ThreadParent } | undefined {
    const store = this.store()!
    const own = store.edges().of(caller.thread)
    if (!own) return undefined
    const edge = store.edges().children(own.parent).find((each) => each.child !== caller.thread && (each.child === to || each.name === finName(to)))
    return edge ? { own, edge } : undefined
  }

  /**
   * A Fin's message to a sibling in its Shiver: its own words, never the person's, queued after the
   * sibling's turn or steered into it, with the restraint a message to another Thread has (`APEX_SENDS_PER_HOUR` to
   * one an hour, no interrupt, no forward). A stopped sibling stays stopped: only its Apex or the person resumes it.
   * Its Apex hears of it in its next note from the sibling's own reports, as of any work.
   */
  private async sendToSibling(sender: Apex, own: ThreadParent, sibling: ThreadParent, input: AgentsSendInput, began: number): Promise<AgentsSendResult> {
    const op = `send:${sender.session}:${input.clientKey}`
    const kept = this.sent.get(op)
    if (kept) return kept.child === sibling.child ? { ...kept, deduped: true } : { refused: "conflict", why: "This send key already addressed another Fin." }
    const name = `fin:${sibling.name}`
    if (input.forward) return this.refuse(op, "conflict", `forward passes the person's message on, which only your lead has: write what ${name} needs as text.`)
    if (input.deliver === "interrupt") return this.refuse(op, "conflict", `Another ${FIN_WORD}'s turn is its own to end: queue (the default), or steer when what it's doing now is wrong.`)
    const words = input.text?.trim()
    if (!words) return this.refuse(op, "conflict", "A message needs text.")
    if (edgeStopped(sibling)) return this.refuse(op, "access", `${name} is stopped: only your lead or the person sends it on. Report what it should do to your lead with agents_report (handoff).`)
    if (sibling.placed) return this.refuse(op, "unsupported", `${name} runs on another device: hand the work to your lead with agents_report (handoff).`)
    const store = this.store()!
    const now = this.now()
    const request = namedUuid(op)
    const counted = store.finSendsSince({ request, sender: own.child, thread: sibling.child, at: now, since: now - HOUR_MS })
    if (!counted.existed && counted.recent.length >= APEX_SENDS_PER_HOUR) {
      const minutes = Math.max(1, Math.ceil((counted.recent[0]! + HOUR_MS - now) / 60_000))
      return this.refuse(op, "rate-limited", `${name} had ${APEX_SENDS_PER_HOUR} messages from you in the last hour; the next can go in ${minutes} min. If it can't wait, report it to your lead.`)
    }
    store.addFinMessage({ request, sender: own.child, thread: sibling.child, at: now })
    const text = `${fromAgent(`fin:${own.name}, another ${FIN_WORD} of your ${SHIVER_WORD}`)}\n${words}\n\n[mako · answer only what it asks, in one message to fin:${own.name} if it needs one; report your own work to your lead as always.]`
    const sent = await this.deliver(sibling, request, text, [], { kind: "agent", session: SessionIdSchema.parse(sender.session) }, input.deliver ?? "queue", false, input.reply === "none" ? { notification: true } : {})
    if ("refused" in sent) return this.refuse(op, sent.refused, sent.why)
    const answer: AgentsSent = { child: sibling.child, name: sibling.name, request, ...sent }
    this.sent.set(op, answer)
    hostLog("agents", "send sibling", { op, from: own.child, to: sibling.child, request, delivery: sent.delivery, ms: Math.round(performance.now() - began) })
    return answer
  }

  /** Another open Fin of `edge`'s Apex, by its name, `fin:<name>` or its Thread. */
  private siblingOf(edge: ThreadParent, ref: string): ThreadParent | undefined {
    const name = finName(ref)
    return this.store()!.edges().children(edge.parent).find((other) => other.child !== edge.child && !edgeStopped(other) && (other.child === ref || other.name === name))
  }

  /**
   * Another Fin of `edge`'s Apex a report hands work to in its words: only as `fin:<name>`, the explicit form. A bare
   * name or a Thread is a mention ("waiting on loop-holds' PR"), not a handoff.
   */
  private siblingNamed(edge: ThreadParent, text: string): ThreadParent | undefined {
    const words = text.toLowerCase()
    return this.store()!.edges().children(edge.parent).find((other) => {
      if (other.child === edge.child || edgeStopped(other)) return false
      const said = `fin:${other.name.toLowerCase()}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      return new RegExp(`(^|[^a-z0-9_-])${said}($|[^a-z0-9_-])`).test(words)
    })
  }

  /** A Fin by its name, `fin:<name>` (`child:<name>` before the names) or its Thread: the Apex's own, or with `deep` a descendant's. */
  private resolve(apex: Apex, ref: string, deep: boolean): ThreadParent | undefined {
    const store = this.store()!
    const name = finName(ref)
    const look = (parent: string, depth: number): ThreadParent | undefined => {
      // An Apex on another device has only the Fins that device placed here; one in the cloud, relayed by the account,
      // those its Session placed, wherever it ran then.
      const children = store.edges().children(parent).filter((edge) => depth > 0 || this.visibleToParent(apex, edge))
      const found = children.find((edge) => edge.child === ref || edge.name === name)
      if (found || !deep || depth > 64) return found
      for (const edge of children) {
        const below = look(edge.child, depth + 1)
        if (below) return below
      }
      return undefined
    }
    return look(apex.thread, 0)
  }

  private tierOf(apex: Apex): AccessTier {
    if (apex.away) return apex.away.access
    return (apex.conversation ? this.tierOfConversation(apex.conversation) : undefined) ?? "ask"
  }

  private tierOfConversation(conversation: string): AccessTier | undefined {
    return sessionAccessTier(this.deps.live.session(conversation))
  }

  /** The harness a Fin is on now: an automatic move's, which leaves what it was asked for as it was. */
  private harnessOf(edge: ThreadParent): string {
    const running = edge.run && !edge.run.ended ? edge.run.harness : undefined
    return running ?? edge.tuned?.rerouted?.to?.harness ?? edge.asked.harness ?? edge.run?.harness ?? "unknown"
  }

  /**
   * The Threads `context` names as `thread:<harness>:<id>` refs, each what a person's picker would have written, or a
   * refusal naming the one that isn't known or isn't this caller's to attach (`reachOf`). A ref goes as it is: a
   * reference the catalog can't place says so in its item, as a chip's does.
   */
  private threadRefs(apex: Apex, context: readonly AgentContextInput[] | undefined): readonly string[] | AgentRefused {
    if (!context?.length) return []
    const reach = this.reachOf(apex)
    const refs: string[] = []
    for (const { thread } of context) {
      const found = this.threadRef(apex, thread)
      if (found && "refused" in found) return found
      const ref = found?.ref
      if (!ref) return { refused: "unknown-thread", why: `${thread} isn't a Thread here: name it by a thread:<harness>:<id> ref, a Thread's handle or ID, or a ${FIN_WORD}'s name. agents_list with scope threads finds one.` }
      if (!reach(ref)) return { refused: "access", why: `${thread} is outside this ${FIN_WORD}'s reach: it attaches Threads of its own tree and those it holds by reference. Its lead can hand one down with context.` }
      refs.push(ref)
    }
    return refs
  }

  /**
   * What this caller may attach or find, the one check for both, since what's attached can be read and exported
   * (`thread_history`). The person's picker offers everything to the Apex they talk to, whose every attach shows as a
   * chip in its Thread. A Fin below reaches its own tree and what it holds by reference, so a Thread comes down only as
   * an Apex deliberately hands it on. This scopes what agents are offered and can ask Mako for; it isn't a sandbox. A
   * Fin's shell runs as the person, so `mako send` reaches the host as them, and a chip written that way is theirs.
   * Keys are the harness and the ids a ref can carry, so spellings of one session match.
   */
  private reachOf(apex: Apex): (ref: string) => boolean {
    const store = this.store()!
    if (!store.edges().of(apex.thread)) return () => true
    // Each harness's rows, once: a list is capped after it's filtered, so one of everything can hide all of a harness.
    const listed = new Map<string, { rows: ThreadRef[]; byId: Map<string, ThreadRef[]> }>()
    const listOf = (harness: string) => {
      const held = listed.get(harness)
      if (held) return held
      const rows = this.deps.references?.list({ harness }) ?? []
      const list = { rows, byId: referenceIndex(rows) }
      listed.set(harness, list)
      return list
    }
    const keysOf = (ref: string): string[] => {
      const token = parseThreadToken(ref)
      if (!token) return []
      const { rows, byId } = listOf(token.harness)
      const row = findThreadReference(byId.get(token.id) ?? rows, token.harness, token.id)
      return [token.id, ...(row ? [row.nativeId, threadReferenceId(row)] : [])].map((id) => `${token.harness}\0${id}`)
    }
    const tree = treeEdges(store.edges(), apex.thread)
    const family = [apex.thread, tree[0]?.parent, ...tree.map((edge) => edge.child)].flatMap((thread) => (thread ? this.refsOfThread(ThreadIdSchema.parse(thread)) : []))
    const held = heldReferences(this.conversationsOfThread(apex.thread).flatMap((conversation) => this.deps.live.snapshot(conversation)?.requests ?? []))
    const reached = new Set([...family, ...held.map((reference) => reference.ref)].flatMap(keysOf))
    return (ref) => keysOf(ref).some((key) => reached.has(key))
  }

  /**
   * A ref as written, or the ref of a Thread by its ID or its handle, or of a Fin of the caller's tree by its name: a
   * Fin's name first, so one that reads as a handle names the Fin. A handle several Threads share is refused with them.
   */
  private threadRef(apex: Apex, named: string): { ref: string } | AgentRefused | undefined {
    const bare = named.trim().replace(/^@/, "")
    if (parseThreadToken(bare)) return { ref: bare }
    const store = this.store()!
    const name = finName(bare)
    const known = treeEdges(store.edges(), apex.thread).find((edge) => edge.child === bare || edge.name === name)?.child ?? ThreadIdSchema.safeParse(bare).data
    const handled = known ? undefined : this.threadByHandle(bare, "unknown-thread")
    if (handled && "refused" in handled) return handled
    const thread = known ?? handled?.thread
    const ref = thread && store.thread(thread) ? this.refOfThread(thread) : undefined
    return ref === undefined ? undefined : { ref }
  }

  /** A Thread's ref: its newest session its harness keeps; `thread_history` reads every session of the Thread from any. */
  private refOfThread(thread: ThreadId): string | undefined {
    const natives = this.nativesOf(thread)
    const session = [...natives].reverse().find((native) => this.deps.catalog.nativePath({ harness: native.harness, nativeId: native.nativeId })) ?? natives.at(-1)
    return session && threadToken(session.harness, session.nativeId).slice(1)
  }

  private refsOfThread(thread: ThreadId): string[] {
    return this.nativesOf(thread).map((native) => threadToken(native.harness, native.nativeId).slice(1))
  }

  /**
   * The native sessions a Thread ran in, oldest first, from what's listed: a Fin's reach walks every Thread of its
   * tree, and reading each conversation in for this read 74 journals back at once.
   */
  private nativesOf(thread: ThreadId): { harness: string; nativeId: string }[] {
    const conversation = this.conversationOf(thread)
    const bindings = conversation ? this.deps.live.nativeIds(conversation).map(({ provider, nativeId }) => ({ harness: provider, nativeId })) : []
    if (bindings.length) return bindings
    const store = this.store()!
    return (store.thread(thread)?.sessions ?? []).flatMap((session) => store.sessionContents(session).natives.flatMap(({ path }) => {
      const row = this.deps.catalog.ref(path)
      return row ? [{ harness: row.harness, nativeId: row.nativeId }] : []
    }))
  }

  /**
   * An agent's words as a message, with the Threads `refs` names attached in the one format a person's chip writes and
   * stored as its grants. Its words go through the format too, so a block it spelled out is text, and draws as text.
   */
  private async withContext(words: string, refs: readonly string[]): Promise<{ text: string; grants?: string[] }> {
    const references = this.deps.references
    const items = refs.length && references
      ? await referenceItems(refs, (harness, id) => findThreadReference(references.list({ harness }), harness, id), (threads) => Promise.all(threads.map((thread) => references.transcriptArtifact(thread.path))))
      : []
    const grants = items.flatMap((item) => (item.attrs.ref ? [item.attrs.ref] : []))
    return { text: writeMessage({ body: words, items }), ...(grants.length > 0 && { grants }) }
  }

  /** What an `@` picker offers this caller (`reachOf`): by a Thread's ID or a Fin's name, else the conversations whose titles hold the words, newest first. */
  private threadsMatching(apex: Apex, query: string | undefined): AgentsThreads {
    const references = this.deps.references
    const reach = this.reachOf(apex)
    const rows = references?.list({}) ?? []
    const refOf = (row: ThreadRef) => threadToken(row.harness, threadReferenceId(row)).slice(1)
    const one = query ? this.threadRef(apex, query) : undefined
    const named = one && !("refused" in one) ? one.ref : undefined
    if (named) {
      const token = parseThreadToken(named)
      const exact = token ? findThreadReference(rows, token.harness, token.id) : undefined
      return { threads: reach(named) ? [{ ref: named, harness: token?.harness ?? "", ...(exact?.title && { title: exact.title }), ...(exact?.updatedAt && { updatedAt: exact.updatedAt }) }] : [] }
    }
    const words = query?.trim().toLowerCase()
    const found = (words ? rows.filter((row) => row.title?.toLowerCase().includes(words)) : rows).filter((row) => reach(refOf(row))).slice(0, THREADS_LISTED)
    return { threads: found.map((row) => ({ ref: refOf(row), harness: row.harness, ...(row.title && { title: row.title }), ...(row.updatedAt && { updatedAt: row.updatedAt }) })) }
  }

  /** Whether a turn runs in it, or a message is on its way to its harness: nothing moves under either. */
  private inTurn(conversation: string): boolean {
    const status = this.deps.live.session(conversation)?.status
    return status === "running" || status === "starting" || Boolean(this.deps.live.held(conversation)?.requests.some((request) => request.status === "dispatching"))
  }

  /**
   * `agents_move`: the same Thread goes on on another harness, through the one operation (`continueOn`), under the
   * rules a start of it there would meet. Nothing is asked of the harness it leaves. It carries the message that waits
   * for its harness, if one does; a Stop's holds stay, so a stopped Fin stays stopped and goes on there when resumed.
   */
  async move(caller: AgentCaller, input: AgentsMoveInput): Promise<AgentsMoveResult> {
    const apex = this.apexOf(caller)
    if ("refused" in apex) return apex
    if (Boolean(input.all) === Boolean(input.child)) return { refused: "conflict", why: `Name one ${FIN_WORD} with child, or pass all: true.` }
    const op = `move:${apex.session}:${input.clientKey}`
    const kept = this.moveOps.get(op)
    if (kept) {
      const answer = await kept
      return "refused" in answer ? answer : { ...answer, deduped: true }
    }
    const moving = this.moveAll(apex, input, op)
    this.moveOps.set(op, moving)
    const answer = await moving
    if ("refused" in answer) this.moveOps.delete(op)
    return answer
  }

  private async moveAll(apex: Apex, input: AgentsMoveInput, op: string): Promise<AgentsMoveResult> {
    // A Fin placed elsewhere moves there, by that device's harnesses, accounts and rules (`moveAway`).
    const named = input.all ? undefined : this.resolve(apex, input.child!, true)
    // A Fin in the cloud, or every Fin of a host that is a cloud machine, moves only to a harness that runs there.
    const keeps = this.cloudKept(input.harness)
    if (keeps && (named?.placed?.target.kind === "cloud" || !this.deps.harnesses().includes(input.harness))) {
      const nearest = await this.nearestCloud(input.harness)
      return this.refuse(op, "unknown-harness", this.cloudWords(input.harness, keeps, nearest, "leaving it on the harness it runs on"))
    }
    if (named?.placed) {
      const one = await this.moveAway(apex, named, input)
      return "refused" in one ? this.refuse(op, one.refused, one.why) : { moved: [one] }
    }
    if (!this.deps.harnesses().includes(input.harness))
      return this.refuse(op, "unknown-harness", `No harness named ${input.harness} runs here: ${this.deps.harnesses().join(", ")}.`)
    // Owned from here, before anything is waited for: a Stop, a stop of the Fin or a turn that comes meanwhile declines it.
    const edges = input.all ? this.store()!.edges().children(apex.thread) : [named].flatMap((edge) => edge ?? [])
    const intents = new Map(edges.map((edge) => [edge.child, this.intentOf(edge)]))
    const limit = await this.limitOf(input.harness)
    if (limit) {
      const instead = limit.instead ? ` ${limit.instead}, another ${this.deps.harnessLabel(input.harness)} account, has room: the person can switch to it in Settings › Accounts.` : ""
      return this.refuse(op, "limited", `${this.spentWords(input.harness, limit)}, so a ${FIN_WORD} moved there would stop at once.${instead} Name another harness, or move it after the reset.`)
    }
    if (!input.all) {
      const edge = edges[0]
      if (!edge) return unknownFin(input.child!)
      const one = await this.moveOne(apex, edge, input, op, intents.get(edge.child)!)
      return "refused" in one ? this.refuse(op, one.refused, one.why) : { moved: [one] }
    }
    const each = await Promise.all(edges.map(async (edge) => ({ edge, moved: await this.moveOne(apex, edge, input, op, intents.get(edge.child)!) })))
    const moved: AgentMoved[] = []
    const left: AgentNotMoved[] = []
    for (const one of each) {
      if ("refused" in one.moved) left.push({ name: one.edge.name, refused: one.moved.refused, why: one.moved.why })
      else moved.push(one.moved)
    }
    return { moved, ...(left.length && { left }) } satisfies AgentsMoved
  }

  /** What a move of `edge` is decided on, read as it's asked for: true while no Stop has come since and no turn runs. */
  private intentOf(edge: ThreadParent): () => boolean {
    const conversation = this.conversationOf(edge.child)
    const closed = edge.closedAt
    const mark = conversation ? this.deps.live.stopMark(conversation) : 0
    return () => {
      const now = this.conversationOf(edge.child)
      return this.store()!.edges().of(edge.child)?.closedAt === closed && (!conversation || this.deps.live.stopMark(conversation) === mark) && !(now && this.inTurn(now))
    }
  }

  /**
   * `agents_move` for a Fin placed elsewhere: its device moves it through its own `continueOn`, under the same key, and
   * this device's record of what it was asked follows once it's there.
   */
  private async moveAway(apex: Apex, edge: ThreadParent, input: AgentsMoveInput): Promise<AgentMoved | AgentRefused> {
    // An API run's tree moves a Fin only where a start of it could go now: a place its key names that accepts API runs.
    const unreachable = edge.placed ? await this.apiRunRefusal(edge.child, edge.placed.target) : undefined
    if (unreachable) return { refused: "place-unavailable", why: `${edge.name} doesn't move: ${unreachable} It stays as it is; agents_stop stops it.` }
    const one = { ...input }
    delete one.all
    const answer = await this.askPlace<AgentsMoved>(apex, edge, "mako:agents-move", { ...one, child: edge.child }, "move")
    if ("refused" in answer) return answer
    const left = answer.left?.[0]
    const moved = answer.moved[0]
    if (!moved) return left ? { refused: left.refused, why: left.why } : { refused: "unavailable", why: `${edge.name} didn't move: its device said nothing of it.` }
    if (moved.state !== "here") {
      const kept = this.store()!.moveEdge(edge.child, { harness: moved.harness, ...(edge.asked.access && { access: edge.asked.access }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, undefined)
      this.forget(edge.parent)
      this.childMoved(kept ?? edge, false)
    }
    return moved
  }

  private async moveOne(apex: Apex, edge: ThreadParent, input: AgentsMoveInput, op: string, wanted: () => boolean): Promise<AgentMoved | AgentRefused> {
    const { name } = edge
    if (edge.placed) return this.moveAway(apex, edge, input)
    // A Fin of an API run's tree here, asked by its lead here or on another device: its key must still reach this device.
    const bound = this.apiRunOf(edge.child)
    const here = bound && (await this.apiRunRefusedHere(bound))
    if (bound && here) return { refused: "place-unavailable", why: `${name} doesn't move: ${here} now, so a ${FIN_WORD} of the API run (key "${bound.name}") goes on nowhere here.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""} agents_stop stops it.` }
    if (edge.run && !edge.run.ended) return { refused: "conflict", why: `${name} runs in a process your shell started: agents_stop stops it, and then it can move.` }
    const taken = edge.run && !this.conversationOf(edge.child) ? await this.takeOver(edge) : undefined
    if (taken && "refused" in taken) return taken
    const conversation = this.conversationOf(edge.child)
    const session = conversation ? this.deps.live.session(conversation) : undefined
    if (!conversation || !session) return { refused: "unavailable", why: `${name}'s conversation isn't on this device.` }
    if (this.deps.archived?.(conversation)) return { refused: "conflict", why: `${name} was archived, which ends its work for good: the person can restore it, and then it can move.` }
    const from = session.harness
    const label = this.deps.harnessLabel(input.harness)
    const retunes = input.model !== undefined || input.reasoning !== undefined || input.fast !== undefined
    if (from === input.harness && !retunes) return { child: edge.child, name, from, harness: from, state: "here", hears: `${name} is on ${label} already.` }
    if (from === input.harness) return this.retune(apex, edge, conversation, input, op, wanted)
    if (this.inTurn(conversation)) return { refused: "conflict", why: `${name} is at work on ${this.deps.harnessLabel(from)}: it can move once its turn ends, or agents_stop stops it now.` }
    const own = this.tierOf(apex)
    const allowed = childAccess(own, edge.asked.access) ?? own
    const asked = { harness: input.harness, ...(session.cwd && { cwd: session.cwd }) }
    const fit = await this.fitAccess(apex, input.harness, allowed, own, asked, undefined)
    if ("refused" in fit) return { refused: "access", why: fit.refused }
    const mode = childMode(this.deps.modes(input.harness), fit.tier)
    if (!mode) return { refused: "access", why: `${label} runs on ${offered(this.deps.modes(input.harness))}, each above ${fit.tier}, the most this ${FIN_WORD} may have. Move it to another harness.` }
    const decided = await this.tuningOf(apex, input.harness, { ...asked, ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) })
    if ("refused" in decided) return { refused: "unknown-model", why: decided.refused }
    const moveId = namedUuid(`${op}\n${edge.child}`)
    const note = [fit.note, decided.note].filter(Boolean).join(" ")
    let snapshot: LiveSnapshot | undefined
    try {
      snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id: moveId, to: { harness: input.harness, modeId: mode.id, ...(decided.settings && { tuning: decided.settings }) } } }, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, wanted)
    } catch (error) {
      return { refused: "unavailable", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${errorMessage({ error })}` }
    }
    if (!snapshot) return { refused: "conflict", why: `${name} stayed on ${this.deps.harnessLabel(from)}: a Stop or a turn came before it moved. Ask again to move it.` }
    const waiting = snapshot.requests.filter((request) => request.status === "queued" || holdOf(request)?.kind === "retry" || holdOf(request)?.kind === "sign-in").length
    const settled = this.deps.live.switchSettled(moveId)
    const landed = (at: ContextTransfer) => {
      if (at.state.kind !== "accepted") return
      const moved = this.store()!.moveEdge(edge.child, { harness: input.harness, access: mode.tier, ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, { source: decided.source, ...(note && { note }) })
      hostLog("agents", "moved", { op, child: edge.child, from, to: input.harness })
      this.forget(edge.parent)
      // Its Apex moved it on: it goes on there from the move's context, past what it asked here.
      this.setAside(moved ?? edge, this.store()!.openReportAsks(edge.child), "moved", { after: moveId })
      this.childMoved(moved ?? edge, false)
    }
    const outcome = await settledWithin(settled, MOVE_WAIT_MS)
    if (outcome?.state.kind === "failed" || outcome?.state.kind === "uncertain")
      return { refused: "unavailable", why: `${name} stayed on ${this.deps.harnessLabel(from)}: ${outcome.state.error}` }
    if (!outcome) void settled.then((late) => {
      if (late.state.kind === "accepted") return landed(late)
      this.keepReport(edge, { id: `report:${edge.child}:move:${moveId}`, child: ThreadIdSchema.parse(edge.child), status: "failed", summary: `${name} didn't move to ${label}: ${late.state.kind === "failed" || late.state.kind === "uncertain" ? late.state.error : "its move ended before it went"}. It stays on ${this.deps.harnessLabel(from)}.`, implicit: true, ownerGeneration: this.generation, at: this.now() })
    })
    else landed(outcome)
    const stopped = edgeStopped(this.store()!.edges().of(edge.child))
    const hears = stopped ? `${name} stays stopped: nothing runs until you message it, and what its stop paused goes there then.`
      : waiting ? `${name} takes what waited for it there now, with its whole conversation.`
        : `${name} runs nothing until your next message, which goes there with its whole conversation.`
    const runsOn = decided.settings?.model
    return { child: edge.child, name, from, harness: input.harness, state: outcome ? "moved" : "moving", ...(runsOn && { runsOn }), ...(note && { note }), hears }
  }

  /**
   * `agents_move` to the harness a Fin is on, naming a model, reasoning or fast: it stays in its session there and runs
   * on that from its next turn (`LiveConversations.moveOn`'s retune), the choice held to the harness's catalog as a
   * start's is. Its edge says what it runs on now.
   */
  private async retune(apex: Apex, edge: ThreadParent, conversation: string, input: AgentsMoveInput, op: string, wanted: () => boolean): Promise<AgentMoved | AgentRefused> {
    const { name } = edge
    const harness = input.harness
    const label = this.deps.harnessLabel(harness)
    const cwd = this.deps.live.session(conversation)?.cwd
    const decided = await this.tuningOf(apex, harness, { ...(cwd && { cwd }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) })
    if ("refused" in decided) return { refused: "unknown-model", why: decided.refused }
    if (!decided.settings) return { refused: "unknown-model", why: `${label} offers no model choice to change ${name} to.` }
    const moveId = namedUuid(`${op}\n${edge.child}`)
    try {
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id: moveId, to: { harness, tuning: decided.settings } } }, { kind: "agent", session: SessionIdSchema.parse(apex.session) }, wanted)
      if (!snapshot) return { refused: "conflict", why: `${name} stays as it was: a Stop or a turn came before it changed. Ask again once its turn ends.` }
    } catch (error) {
      return { refused: "unavailable", why: `${name} stays as it was on ${label}: ${errorMessage({ error })}` }
    }
    const moved = this.store()!.moveEdge(edge.child, { harness, ...(edge.asked.access && { access: edge.asked.access }), ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) }, { source: decided.source, ...(decided.note && { note: decided.note }) })
    hostLog("agents", "retuned", { op, child: edge.child, harness, model: decided.settings.model ?? "" })
    this.forget(edge.parent)
    this.childMoved(moved ?? edge, false)
    const runsOn = decided.settings.model
    return {
      child: edge.child, name, from: harness, harness, state: "moved", ...(runsOn && { runsOn }), ...(decided.note && { note: decided.note }),
      hears: `${name} stays in its ${label} session and runs on ${runsOn ?? "the new choice"} from its next turn.`,
    }
  }

  /** A harness's account at its limit, in the words a start's refusal and a move's both say it. */
  private spentWords(harness: string, limit: HarnessLimit): string {
    const until = limit.until ?? undefined
    return `${this.deps.harnessLabel(harness)} is at its limit on ${limit.account}${until === undefined ? "" : ` until ${resetWords(until, this.now())}`}`
  }

  /**
   * The Thread whose row this device lists for `thread` in the account: itself, or for a Fin listed inside its lead's
   * Thread here (`listedUnderApex`), the nearest lead up its tree that has a row of its own. One placed here from
   * another place's Apex has its own row (`ThreadParent.remote`), so it stands for itself.
   */
  private listedThreadOf(thread: string): string {
    const edges = this.store()?.edges()
    const seen = new Set<string>()
    let at = thread
    for (let edge = edges?.of(at); listedUnderApex(edge) && !seen.has(edge.parent); edge = edges?.of(at)) {
      seen.add(at)
      at = edge.parent
    }
    return at
  }

  private rootOf(thread: string): string {
    return this.store()?.ancestors(thread).at(-1) ?? thread
  }

  /**
   * What binds a Thread's tree to a public API run's key (`@mako/protocol/device-runs`): the binding of the Thread or of
   * the nearest of its leads, here or the Apex on another device a Fin placed here came from (`ThreadStore.apiRun`).
   * Undefined for a tree that's the person's own, which their own consent on each place governs.
   */
  private apiRunOf(thread: string): ApiRunBound | undefined {
    const store = this.store()
    return store ? boundTreeOf(store, thread) : undefined
  }

  /**
   * Why an API run's tree may not put a Fin at `target`, in words; undefined where it may, or for any other tree. A
   * device's word on "Accept API runs" is read fresh from the account's list: one it can't read is refused.
   */
  private async apiRunRefusal(thread: string, target: PlaceTarget): Promise<string | undefined> {
    return this.apiRunRefusalFor(this.apiRunOf(thread), target)
  }

  private async apiRunRefusalFor(bound: ApiRunBound | undefined, target: PlaceTarget | { kind: "device"; device: string; name: string } | { kind: "cloud" }): Promise<string | undefined> {
    if (!bound) return undefined
    if (target.kind === "cloud") return apiRunUnreachable(bound, { kind: "cloud" })
    const device = (await this.deps.away?.devices().catch(() => undefined))?.find((each) => each.id === target.device)
    // Named as the account lists the device: an Apex elsewhere comes with its own name, not its device's.
    return apiRunUnreachable(bound, { kind: "device", id: target.device, name: device?.name ?? target.name, ...(device?.apiRuns !== undefined && { apiRuns: device.apiRuns }) })
  }

  /**
   * The most access a Fin started here from elsewhere may have: on a cloud machine (whose calls for its Fins the account
   * relays), its lead's, for the account made the machine for that Fin alone; on a device, its ceiling (`PLACED_CEILING`).
   */
  private placedCeiling(): AccessTier {
    return this.deps.placedCeiling?.() ?? (this.places?.relays() ? "full" : PLACED_CEILING)
  }

  /**
   * The binding a placed Fin's start brought, as this host holds it to: on a device, what the account's runs say binds
   * its lead's tree, with the run's own access, whatever the start claimed; elsewhere (a cloud machine, which only the
   * account reaches), the binding as it came, with no access of its own. A clause where it can't be held to one.
   */
  private async checkedBound(lead: { device: string; thread: string }, claimed: ApiRunBound): Promise<{ bound: ApiRunBound; access?: AccessTier } | { refused: string }> {
    if (!this.deps.apiRunBound) return { bound: claimed }
    let held: { bound: ApiRunBound; access: AccessTier } | null | undefined
    try {
      // A lead outside any run's tree whose turn answers work a run handed it (the person's Apex) names that run.
      held = await this.deps.apiRunBound({ device: lead.device, thread: lead.thread, ...(claimed.handed && { handed: { key: claimed.key, mail: claimed.handed } }) })
    } catch (error) {
      hostWarn("agents", "a placed Fin's API run binding couldn't be checked with the account", { error: errorMessage({ error }) })
      return { refused: "This device couldn't check the API run with the account" }
    }
    if (held === null) return { refused: "The account has no API run with that lead" }
    // A gateway from before the check raises nothing: the binding as it came, at this device's ceiling.
    return held ?? { bound: claimed }
  }

  /**
   * Why work an API run's tree hands to another Thread on this device doesn't go: the key doesn't name this device, or
   * it doesn't accept API runs now. Undefined where it goes.
   */
  async apiRunHandRefusal(bound: ApiRunBound, name: string): Promise<string | undefined> {
    const here = await this.apiRunRefusedHere(bound)
    return here && `${name} runs on this device, and ${here}.${here === NOT_ACCEPTING_HERE ? ACCEPT_HINT : ""}`
  }

  /** Why this device takes no Fin of `bound`'s tree, as a clause; undefined where it does, or where this host isn't a device. */
  private async apiRunRefusedHere(bound: ApiRunBound): Promise<string | undefined> {
    if (!this.deps.apiRunHere) return undefined
    const here = await this.deps.apiRunHere().catch(() => undefined)
    if (!here) return "this device couldn't read its own record in the account"
    if (!bound.places.includes(`device:${here.id}`)) return "this device isn't one the API run's key names"
    return here.apiRuns === true ? undefined : NOT_ACCEPTING_HERE
  }

  /** What an API run's tree carries with a Fin it places elsewhere (`AgentsPlaceInput.bound`): its own binding. */
  private boundToPlace(apex: Apex, op: string): { bound?: ApiRunBound } {
    const bound = this.store()?.apiRun(placingKey(op)) ?? this.bindingOf(apex)
    return bound ? { bound } : {}
  }

  /**
   * The binding a lead's starts are held to: its tree's (`apiRunOf`); else, while its turn answers a message an API
   * run's tree sent it (`ApexMessage.bound`), that run's, so the work it hands on lands only where the key allows and
   * carries the binding; else, for a start another device placed here for such a tree, the binding that came with it.
   * Undefined for the person's own work.
   */
  private bindingOf(apex: Apex): ApiRunBound | undefined {
    const own = this.apiRunOf(apex.thread)
    if (own || apex.away || !apex.conversation) return own
    const store = this.store()
    if (!store) return undefined
    for (const request of this.deps.live.held(apex.conversation)?.requests ?? []) {
      if (request.status !== "dispatching") continue
      // A turn a key asked of this Thread (`mako:api-run-continue`): held to the key by its own request.
      const asked = store.apiRun(turnKey(request.id))
      if (asked) return { ...asked, handed: request.id }
      const ask = store.apexMessagesAnsweredBy(request.id).find((each) => each.bound)
      // Marked handed by its message: a device asked to start one of its Fins asks the account by the run's key and that
      // message (`checkedBound`), which the account ties to this turn alone.
      if (ask?.bound) return { ...ask.bound, handed: ask.mail?.id ?? ask.request }
    }
    return undefined
  }

  /** How a tree stands against its budgets: Threads at work now, and Threads it started. */
  /** This Mac's load now, every tree's working Fins counted; undefined without a reading of it. */
  private async readMac(): Promise<MacLoad | undefined> {
    const reading = await this.deps.capacity?.read().catch((error: Error) => {
      hostWarn("agents", "this Mac's load couldn't be read; a start says nothing of it", { error: errorMessage({ error }) })
      return undefined
    })
    this.mac = reading ? macLoad(reading, this.working(HERE)) : undefined
    return this.mac
  }

  /**
   * The person's Fins at work in one place, every tree's, with the queued starts launching there; on this device, with
   * the operations it lends too, so its own Fins and another place's borrowed work share one pool.
   */
  private working(where: string): number {
    return this.finsWorking(where) + (where === HERE ? (this.deps.lent?.() ?? 0) : 0)
  }

  private finsWorking(where: string): number {
    return (this.store()?.edges().all ?? []).filter((edge) => placeOf(edge.asked.place) === where && this.occupies(edge)).length + this.unwritten((launch) => launch.where === where)
  }

  /** This device's own Fins at work, without what it lends: what its advertisement says its own work holds. */
  workingHere(): number {
    return this.finsWorking(HERE)
  }

  /** Queued starts launching that have no edge yet, so nothing else counts them. */
  private unwritten(which: (launch: { where: string; tree: string }) => boolean): number {
    const edges = this.store()?.edges()
    let count = 0
    for (const start of this.starts.values()) if (start.launching && which(start.launching) && !edges?.byOp(start.op)) count += 1
    return count
  }

  /** A place has more room: its capacity rose, or the person raised a number. What waits goes now. */
  capacityChanged(): void {
    void this.drain()
  }

  /** Let ordinary Threads resume immediately. A Fin here must reacquire its place, even after a host exit. */
  deferRestart(conversation: string, resume: () => void, kind: "turn" | "paused" = "turn"): boolean {
    const child = this.childOfConversation(conversation)
    const edge = child && this.store()?.edges().of(child)
    if (!edge || edge.placed || placeOf(edge.asked.place) !== HERE) return false
    const { child: thread, op } = edge
    const mark = this.deps.live.stopMark(conversation)
    const current = () => {
      const held = this.store()?.edges().of(thread)
      return !this.stopped && held?.op === op && held.closedAt === undefined && !held.placed &&
        this.deps.live.stopMark(conversation) === mark && !this.deps.archived?.(conversation)
    }
    this.restarts.hold(conversation, current, kind, resume)
    this.roomDemand.set(true)
    return true
  }

  /**
   * Whether a Fin's turn a usage limit cut may go on: its place went while it waited, so it takes one again by the same
   * limits as a start. With no room it stays held, and the next place to free is its (`drain`).
   */
  mayWake(conversation: string): boolean {
    const child = this.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return true
    const room = this.full(placeOf(edge.asked.place)) === undefined && this.treeCounts(this.rootOf(edge.parent)).running < this.budget.running
    if (!room) this.wakingForRoom.add(conversation)
    return room
  }

  /** What a place's Fins at once are held to: a device's own count, or the cloud's plan and spend (`placeFull`). */
  private placeLimit(where: string): FinPlaceLimit {
    return where === "cloud" ? { place: "cloud", ...this.deps.cloudLimits?.() } : this.deviceLimit()
  }

  /** This device's number of Fins at once as it stands now, read once for an answer: it moves between reads (`FinCapacity`). */
  private deviceLimit(): Extract<FinPlaceLimit, { place: "device" }> {
    const lowered = this.deps.finLowered?.()
    return { place: "device", atOnce: this.deps.finLimit?.() ?? FIN_LIMIT, ...(lowered && { lowered }) }
  }

  /**
   * This device's Fins at work against its number (`DeviceRoom`), read once for an answer: `agents_status`, a start's
   * answer and a refused or queued start's words all say this, so what they say at one moment agrees. `tree`: the
   * asker's, whose own Fins here aren't counted as other Threads'.
   */
  private deviceRoom(tree?: string, limit = this.deviceLimit()): DeviceRoom {
    const parts = this.deviceParts(tree)
    const working = this.working(HERE)
    const why = deviceRoomWhy(working, limit, parts)
    return { working, of: limit.atOnce, ...parts, ...(why && { why }) }
  }

  /** Of this device's Fins at work: those outside `tree`, and what it runs for another place. */
  private deviceParts(tree: string | undefined): DeviceParts {
    const lent = this.deps.lent?.() ?? 0
    const others = tree === undefined ? 0 : (this.store()?.edges().all ?? []).filter((edge) => placeOf(edge.asked.place) === HERE && this.occupies(edge) && this.rootOf(edge.parent) !== tree).length +
      this.unwritten((launch) => launch.where === HERE && launch.tree !== tree)
    return { ...(others && { others }), ...(lent && { lent }) }
  }

  /** Why a place takes no more now, with `more` already starting there; undefined while it has room. `tree`: the asker's, for its words. */
  private full(where: string, more = 0, tree?: string): string | undefined {
    return this.overCeiling(this.workingEverywhere() + more) ?? this.awayFull(where, more) ?? (this.places?.room(where) ? undefined
      : placeFull(this.placeLimit(where), this.working(where) + more, where === HERE ? this.deviceParts(tree) : {}))
  }

  /**
   * Why another device takes no more now, by what it last said of itself (`AgentsCapabilities.slots`): its own Fins
   * and other Apexes' count there, which this device can't see, so its word is the count. What this device is placing
   * there now, and `more`, come off it. Undefined while it has room, and for a place that was never asked.
   */
  private awayFull(where: string, more = 0): string | undefined {
    const room = where === HERE ? undefined : this.places?.room(where)
    if (!room) return undefined
    const free = room.slots.of - room.slots.used - this.unwritten((launch) => launch.where === where) - more
    return free > 0 ? undefined : `the ${room.slots.of} ${FIN_WORD}s ${where.slice("device:".length)} runs at once are at work`
  }

  /** The places queued starts wait for room in, asked again what they have: one that gained room starts what waits. */
  private async askRooms(): Promise<void> {
    const places = this.places
    if (!places) return
    this.retryStops()
    const waiting = new Map<string, PlaceTarget>()
    for (const spawn of this.store()?.queuedSpawns() ?? []) {
      const queued = parseQueued(spawn)
      // What waits for room there, and what was on its way there when its device, or this host, stopped answering.
      if (queued?.away && !queued.away.stop && !queued.refused && !this.starts.has(spawn.op)) waiting.set(placeOf(queued.input.place), queued.away.target)
    }
    const cloudWaits = [...waiting.values()].some((target) => target.kind === "cloud")
    for (const [where, target] of waiting) if (target.kind === "cloud") waiting.delete(where)
    if (cloudWaits) void this.drain()
    if (!waiting.size) return
    const had = new Set([...waiting.keys()].filter((where) => places.room(where) && this.awayFull(where) === undefined))
    await Promise.all([...waiting].map(([where, target]) => places.capabilities(target, where)))
    if ([...waiting.keys()].some((where) => !had.has(where) && places.room(where) && this.awayFull(where) === undefined)) void this.drain()
  }

  /** The places a start may name that have room now, as a refused start offers them: " The cloud has room: pass place: cloud." */
  /**
   * Where a start that named no place goes when this device has no room for it: the first place, by facts and in this
   * order, that has the harness and room and is online. Here first, while it has room; then another of the person's
   * devices, the one with the most room first, as each says of itself (`mako:agents-capabilities`, which also says it's
   * online); then the cloud, once cloud Fins are open. This is scheduling, not judgment, so code decides it: the Apex
   * names a place only for a need. Undefined while here has room; `facts` when nothing else fits, for the refusal.
   */
  private async placeByFacts(apex: Apex, input: AgentsStartInput): Promise<{ place: string; because: string } | { facts: string } | undefined> {
    const full = this.full(HERE)
    if (!full && this.waitingForRoom(HERE) === 0) return undefined
    // A host that reaches no other place has nothing to weigh: its refusal says only what's here.
    if (!this.deps.away && !this.deps.cloudFins) return undefined
    const places = this.places
    const harness = input.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    const facts: string[] = []
    const fits: Array<{ place: string; free: number; name: string }> = []
    const self = places ? await places.self().catch(() => undefined) : undefined
    // Another device works in its own checkout of the project's Git remote, or, for a project folder of several
    // repositories with no origin of its own, in its own folder of that project if it sets those up (`awayCheckout`).
    // With neither, no device fits, whatever its room: Mako never chooses a place only to refuse it as unavailable.
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const remote = cwd ? await this.deps.remoteOf?.(cwd).catch(() => undefined) : undefined
    const weighs = Boolean(places && self && this.deps.away)
    const source: FolderSource | undefined = weighs && !remote && cwd ? await this.deps.folderSource?.(cwd).catch(() => undefined) ?? { kind: "none", why: "no-remote" } : undefined
    const project = source?.kind === "project" && cloneableMembers(source) !== undefined
    const devices = weighs && (remote || project) ? await this.deps.away!.devices().catch(() => []) : []
    if (weighs && !remote && !project) {
      const line = source && unclonableLine("another device", source)
      facts.push(`other devices: ${line ? line.charAt(0).toLowerCase() + line.slice(1, -1) : "this project has no Git remote (origin) for them to check out"}`)
    }
    // An API run's tree weighs only the places its key allows that accept API runs: it's never put anywhere else.
    const bound = this.bindingOf(apex)
    await Promise.all(devices.filter((device) => device.id !== self).map(async (device) => {
      const where = `device:${device.name}`
      if (bound && apiRunUnreachable(bound, { kind: "device", id: device.id, name: device.name, ...(device.apiRuns !== undefined && { apiRuns: device.apiRuns }) })) return void facts.push(`${device.name}: not one of this API run's places`)
      const read = await places!.capabilities({ kind: "device", device: device.id, name: device.name }, where).catch(() => undefined)
      if (!read || "refused" in read) return void facts.push(`${device.name}: offline`)
      if (!remote && read.projectCheckout !== 1) return void facts.push(`${device.name}: needs Mako's update to work in a project folder of several repositories`)
      const free = read.slots.of - read.slots.used - this.unwritten((launch) => launch.where === where)
      if (harness && !read.harnesses.includes(harness)) return void facts.push(`${device.name}: no ${this.deps.harnessLabel(harness)} signed in`)
      if (free <= 0 || this.full(where)) return void facts.push(`${device.name}: full (${read.slots.used} of ${read.slots.of})`)
      fits.push({ place: where, free, name: device.name })
    }))
    fits.sort((a, b) => b.free - a.free || a.name.localeCompare(b.name))
    const best = fits[0]
    if (best) return { place: best.place, because: `on ${best.name}: here is full (${full ?? "others wait for room"}), and ${best.name} had room for ${best.free} more` }
    // The cloud only for a harness that runs there: one that doesn't is never sent there by the facts.
    const keeps = harness ? this.cloudKept(harness) : undefined
    const cloudBound = bound ? apiRunUnreachable(bound, { kind: "cloud" }) : undefined
    if (cloudBound) facts.push("cloud: not one of this API run's places")
    if (this.deps.cloudFins && !keeps && !cloudBound && !this.full("cloud")) return { place: "cloud", because: `in the cloud: here is full (${full ?? "others wait for room"}) and no other device of the person's had room` }
    const cloud = this.deps.cloudFins ? this.deps.cloudLimits?.() : undefined
    if (!cloudBound) facts.push(!this.deps.cloudFins ? "cloud: not open to Fins here" : keeps && harness ? `cloud: ${cloudUnavailableLine(this.deps.harnessLabel(harness))}` : cloud?.unavailable ? `cloud: ${CLOUD_CLOSED[cloud.unavailable]}` : "cloud: full")
    return { facts: facts.join("; ") }
  }

  private elsewhere(where: string): string {
    const open = (this.deps.places?.() ?? [HERE]).filter((place) => place !== where && !this.full(place))
    if (!open.length) return ""
    const named = open.map((place) => (place === HERE ? "this device" : place === "cloud" ? "the cloud" : place.slice("device:".length)))
    return ` ${upper(named.join(" and "))} ${open.length === 1 ? "has" : "have"} room: pass place: ${open.join(" or ")}.`
  }

  /** The person's ceiling across every place, when `working` Fins fill it. */
  private overCeiling(working: number): string | undefined {
    const ceiling = this.deps.finCeiling?.()
    return ceiling !== undefined && working >= ceiling ? `${working} of the person's ${ceiling} ${FIN_WORD}s at once across every place are at work` : undefined
  }

  /**
   * Whether the room watch has anything to read the room for: a Fin here at work (`atWork`), a start launching
   * without its edge yet, or one queued for a place. A Fin taking a place turns it on (`childMoved`), as does a start.
   */
  private roomNeeded(atWork: boolean): boolean {
    return atWork || this.restarts.size > 0 || this.unwritten(() => true) > 0 || (this.store()?.queuedSpawns().length ?? 0) > 0
  }

  private workingEverywhere(): number {
    return (this.store()?.edges().all ?? []).filter((edge) => this.occupies(edge)).length + this.unwritten(() => true)
  }

  /**
   * This device's Fins at work and their harnesses, for its capacity; with `sample`, each by its conversation too, so
   * what they cost is read. Only the periodic look samples: a start reads the machine, not every Fin's processes.
   */
  private async observe(sample = false): Promise<void> {
    if (sample) void this.askRooms()
    const mix: Record<string, number> = {}
    const fins: FinAtWork[] = []
    for (const edge of this.store()?.edges().all ?? []) {
      if (placeOf(edge.asked.place) !== HERE || !this.occupies(edge)) continue
      const conversation = this.conversationOf(edge.child)
      const at = conversation ? this.bindingAtWork(conversation, this.harnessOf(edge)) : undefined
      const harness = at?.harness ?? this.harnessOf(edge)
      mix[harness] = (mix[harness] ?? 0) + 1
      if (at) fins.push(at)
    }
    const working = Object.values(mix).reduce((sum, count) => sum + count, 0)
    // The look that finds nothing at work and nothing waiting is the last until something is: its reading of none
    // still goes to the capacity below, so the mix isn't left at the last Fin's.
    this.roomDemand.set(this.roomNeeded(working > 0))
    if (this.deps.observeCapacity) await this.deps.observeCapacity(working, mix, sample ? fins : undefined).catch((error: Error) =>
      hostWarn("agents", "this device's capacity couldn't be read; it keeps its last", { error: errorMessage({ error }) }))
    if (sample && this.restarts.size && !this.stopped) {
      this.restarts.observed()
      void this.drain()
    }
  }

  /**
   * Whose processes a Fin's conversation runs on now: its active binding, by the ID its harness's processes are owned
   * by, on that binding's harness. A switch of harness moves both, so a Fin is measured as the harness it runs on now.
   */
  private bindingAtWork(conversation: string, harness: string): FinAtWork {
    const control = this.deps.live.snapshot(conversation)?.control
    const binding = control?.bindings.find((each) => each.id === control.activeBindingId)
    return { conversation: binding?.id ?? conversation, harness: binding?.provider ?? harness }
  }

  /** A Fin at work holds a place against the budgets; one only waiting for its own Fins or its move holds none, or they'd wait for it. */
  /**
   * Whether a Fin holds a place: by its run's own life, never by how it reads. From its launch until its harness has
   * finished, or finished cancelling, it holds one; a Fin shown stopped whose turn is still being cancelled still does.
   * One only waiting for its own Fins or its move, or on a question, holds none, or its Fins would wait for it.
   */
  private occupies(edge: ThreadParent): boolean {
    if (this.starting.has(edge.op)) return true
    // Closed as finished, it holds no place: nothing ran there as it closed, and what next reaches it opens it first.
    if (closedFinished(edge)) return false
    // The same answer `childReading` gives, without building what a Fin shows: the room watch, every admission and
    // every report ask it of each edge there is (260 on the person's Mac on 2026-11-12), and building each one's step,
    // model and title held the host's loop for hundreds of milliseconds at a time.
    if (edge.placed) return this.placedReading(edge).working === true
    const run = edge.run
    const conversation = this.askingConversation(edge.child)
    if (run && (!run.ended || !conversation || this.runs.isTerminating(edge.child))) {
      const reading = this.runs.reading(edge.child)
      return Boolean(reading?.starting) || (reading?.working === true && reading.awaiting === undefined && reading.waiting === undefined)
    }
    if (!conversation) return false
    const session = this.deps.live.session(conversation)
    if (!session) return false
    if (session.status === "starting") return true
    // Not at work, it reads as working only while it waits on its own Fins or its move, which holds no place.
    return this.deps.live.atWork(conversation) && this.personWaiting(conversation) === undefined
  }

  /** Spawns waiting for room in a place, every tree's; with none named, in every place. */
  private waitingForRoom(where?: string): number {
    return this.store()?.queuedSpawns().filter((spawn) => {
      const queued = parseQueued(spawn)
      return queued?.why === "place-full" && (where === undefined || placeOf(queued.input.place) === where)
    }).length ?? 0
  }

  /**
   * How a tree stands against its budgets: Threads at work now, and Threads it started, each start counted once
   * whether it's a written edge, a queue row, or a record under way between them (`StartRecord`).
   */
  private treeCounts(root: string): TreeCounts {
    const store = this.store()
    if (!store) return { running: 0, started: 0, startedHour: 0 }
    let running = 0
    // Each start once, at the first time it was asked for: queued, then given its edge, or launching now.
    const started = new Map<string, number>()
    const at = (op: string, time: number) => started.set(op, Math.min(started.get(op) ?? time, time))
    const now = this.now()
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of store.edges().children(parent)) {
        at(edge.op, edge.createdAt)
        if (this.occupies(edge)) running += 1
        visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    for (const spawn of store.queuedSpawns()) if (spawn.tree === root) at(spawn.op, spawn.at)
    for (const start of this.starts.values()) if (start.launching?.tree === root) at(start.op, now)
    // A spawn still waiting holds its place in the window, however long it waits: it hasn't started yet.
    const waiting = new Set(store.queuedSpawns().filter((spawn) => spawn.tree === root && !store.edges().byOp(spawn.op)).map((spawn) => spawn.op))
    const within = (windowMs: number, limit: number) => {
      const recent = [...started].filter(([op, time]) => time > now - windowMs || waiting.has(op))
      // One more fits once all but limit - 1 of them have left: the start that many places from the oldest frees it.
      const aging = recent.filter(([op]) => !waiting.has(op)).map(([, time]) => time).sort((left, right) => left - right)
      const freeing = aging[recent.length - limit]
      return { count: recent.length, ...(freeing !== undefined && { frees: freeing + windowMs }) }
    }
    const short = within(this.budget.windowMs, this.budget.started)
    const hour = within(HOUR_MS, this.budget.hourly)
    return {
      running: running + this.unwritten((launch) => launch.tree === root),
      started: short.count,
      ...(short.frees !== undefined && { frees: short.frees }),
      startedHour: hour.count,
      ...(hour.frees !== undefined && { freesHour: hour.frees }),
    }
  }

  /**
   * A tree's Fins at any depth that show as working with no turn running, so they hold no place (`occupies`): a lead
   * waiting on its own Fins, a Fin waiting on a wait it armed, a command it left running, its move, or a question to
   * its lead. They're alive and not at work, so a status counts them apart from `running` rather than leaving them
   * unsaid. One waiting out a usage limit's reset isn't among them: a status counts it queued, as it waits to run.
   */
  private treeWaiting(root: string): number {
    const store = this.store()
    if (!store) return 0
    const now = this.now()
    let waiting = 0
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of store.edges().children(parent)) {
        if (!this.occupies(edge) && childGroup(this.stateOf(edge)) === "working" && !this.limitWaitOf(this.conversationOf(edge.child), this.harnessOf(edge), now)) waiting += 1
        visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    return waiting
  }

  /** A tree's counts as an answer says them, against its budget. */
  private treeAnswer(counts: TreeCounts): AgentsStarted["tree"] {
    return { running: counts.running, started: counts.started, startedHour: counts.startedHour, of: { ...this.budget } }
  }

  /** The words refusing a start for its tree's start rate, of whichever window is full and frees last; undefined while both have room. */
  private rateRefusal(counts: TreeCounts): string | undefined {
    const full = [
      ...(counts.startedHour >= this.budget.hourly ? [{ windowMs: HOUR_MS, started: counts.startedHour, frees: counts.freesHour }] : []),
      ...(counts.started >= this.budget.started ? [{ windowMs: this.budget.windowMs, started: counts.started, frees: counts.frees }] : []),
    ].sort((left, right) => (right.frees ?? Infinity) - (left.frees ?? Infinity))[0]
    return full && startRateWords(full, full.started, full.frees, this.now())
  }


  /**
   * A window of `client` shows `conversation`, visible and focused, or no longer does (`mako:thread-watched`): while
   * someone watches an Apex's Thread its Fins' results reach it within the burst's window (`ThreadViewers`).
   */
  threadWatched(client: string, conversation: string, watched: boolean): void {
    this.viewers.set(client, conversation, watched)
    this.deps.live.idleChanged?.(conversation)
  }

  watchedUntil(conversation: string): number | undefined {
    return this.viewers.until(conversation)
  }

  /**
   * Why the Apex `conversation` needs this result now (`ResultNeed`), so it isn't held for the Fins still at work: a
   * wait it armed ends with it, the Fin answers a message the Apex sent it, or the person watches the Apex's Thread.
   * Each read from what Mako keeps (the wait, the Fin's journal, a window's word), never from what a reply says.
   */
  resultNeed(conversation: string, notice: Notice): ResultNeed | undefined {
    if (this.waitEnds(conversation, notice.report)) return "its wait ends"
    if (this.answersApex(notice.report)) return "it answers the Apex"
    if (this.viewers.watched(conversation)) return "the person is looking"
    return undefined
  }

  /**
   * Whether a turn wait of the Apex ends with this result: an armed one naming its Fin with nothing else it waits for
   * still to come (any, or all with the rest met), or one this very result met and fired. The second is the report
   * whose Apex's conversation had to be read in first, so its wait was met before its notice came (`noticeOf`), and the
   * wait's note is on its way or went already. A wait one of the Fin's earlier results met is neither.
   */
  private waitEnds(conversation: string, report: Report): boolean {
    const waits = this.store()?.turnWaitsOf(conversation) ?? []
    return waits.some((wait) => {
      const item = wait.items.find((each) => each.kind === "fin" && each.fin === report.child)
      if (!item) return false
      if (wait.state === "armed") return wait.returnWhen !== "all" || wait.items.every((each) => each === item || wait.met[turnWaitItemKey(each)] !== undefined)
      const met = wait.met[turnWaitItemKey(item)]
      return wait.state === "fired" && met !== undefined && met.at >= report.at
    })
  }

  /**
   * Whether this result answers a message its Apex sent the Fin (`agents_send`, whatever it expects): the Fin's
   * harness took one since its last result, or the report names one in `answers`. Its brief is none: every Fin has
   * one, and its result is what a hold is for. Read from the Fin's journal and the store, so a restart reads it the same.
   * The person's message to a Fin is no Apex's: their own message to the Apex already sends what's held (`foldQueued`).
   */
  private answersApex(report: Report): boolean {
    if (report.answers?.length) return true
    const store = this.store()
    const edge = store?.edges().of(report.child)
    const conversation = edge ? this.conversationOf(edge.child) : undefined
    // In memory only: a Fin that just reported is, and one that isn't would be a journal read on the loop for a notice.
    const snapshot = conversation ? this.deps.live.held(conversation) : undefined
    if (!store || !edge || !snapshot) return false
    const since = store.reportsOf(edge.child)
      .filter((each) => each.id !== report.id && each.at <= report.at && (each.status === "done" || each.status === "failed"))
      .reduce((latest, each) => Math.max(latest, each.at), Number.NEGATIVE_INFINITY)
    const actions = snapshot.control?.actions ?? []
    return snapshot.requests.some((request) => {
      if (request.actor?.kind !== "agent" || request.digest || request.continues || request.goal || isBrief(request.text)) return false
      if (store.sessionPlacement(request.actor.session)?.thread !== edge.parent) return false
      const taken = takenAs(request, snapshot.requests, actions)
      return taken !== undefined && taken.at > since && taken.at <= report.at
    })
  }

  /**
   * Whether a Fin of the Apex `conversation` other than `but` is working, starting, or queued and able to start: the
   * ones a result that asks nothing is held for (`AgentWakes`). A start that waits on a Fin that failed never goes.
   */
  private finsAtWork(conversation: string, but?: string): boolean {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return false
    if (store.edges().children(thread).some((edge) => {
      if (edge.child === but || edge.closedAt !== undefined) return false
      const kind = this.stateOf(edge).kind
      if (kind === "working" || kind === "starting") return true
      // One whose turn was cut short, by Mako's own exit too, isn't through: Mako continues it, or its Apex is asked
      // (`watchCut`). Read as at rest, the host's exit would send what its Apex's queue holds for it.
      const own = kind === "idle" ? this.conversationOf(edge.child) : undefined
      return own !== undefined && this.deps.live.turnCut(own)
    })) return true
    return this.heldFor(thread).some(({ queued }) => !queued.held && !queued.refused)
  }

  /** The digest's last line, for the parent `conversation`. */
  private counts(conversation: string): string {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread ? this.childCounts(thread) : ""
  }

  /** A Fin's move rides the next digest, said once: it never wakes its Apex by itself. From here it's that digest's. */
  private takeMoved(conversation: string): string[] {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const moved = (thread && this.movedNotes.get(thread)) || []
    if (thread) this.movedNotes.delete(thread)
    return moved
  }

  private giveMoved(conversation: string, lines: readonly string[]): void {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (thread) this.movedNotes.set(thread, [...lines, ...this.movedNotes.get(thread) ?? []])
  }

  private childCounts(thread: string): string {
    const store = this.store()
    if (!store) return ""
    const tally = new Map<string, number>()
    for (const edge of store.edges().children(thread)) {
      const kind = this.stateOf(edge).kind
      tally.set(kind, (tally.get(kind) ?? 0) + 1)
    }
    const queued = this.queuedOf(thread).length
    const parts = [`${tally.get("working") ?? 0} working`]
    if (tally.get("starting")) parts.push(`${tally.get("starting")} starting`)
    if (queued) parts.push(`${queued} queued`)
    if (tally.get("blocked")) parts.push(`${tally.get("blocked")} blocked`)
    if (tally.get("idle")) parts.push(`${tally.get("idle")} idle`)
    parts.push(`${tally.get("ended") ?? 0} ended`)
    return `${parts.join(", ")}.`
  }

  /** Spawns held for a parent, as roster entries that say why. */
  private queuedOf(thread: string): NativeAgent[] {
    return this.heldFor(thread).map(({ placeholder, queued }) => {
      const entry = childEntry(placeholder, { source: "live", queued }, {})
      if (entry.child) entry.child.stopId = this.attemptOf(placeholder)
      return entry
    })
  }

  /**
   * Spawns held for a parent, with why each waits and how many wait ahead of it. One projection, by op: a row is a
   * Fin's entry until its edge is written, then the edge is, so a Fin never shows twice while its launch answers. The
   * placeholder's `child` is the waiting entry's own ID, for agents_read and agents_stop; the Fin's Thread gets its own
   * ID once it starts.
   */
  private heldFor(thread: string): Array<{ op: string; placeholder: ThreadParent; queued: { reason: QueueReason; ahead: number; after?: string[]; evidence?: string; held?: string; refused?: string; apexStopped?: true } }> {
    const store = this.store()
    if (!store) return []
    const waiting = store.queuedSpawns().filter((spawn) => !store.edges().byOp(spawn.op))
    // In the order they're served, so "N ahead" counts what really goes first.
    const spawns = waiting.length > 1 ? this.servedSpawns(waiting) : waiting
    return spawns.flatMap((spawn, at) => {
      const queued = parseQueued(spawn)
      if (queued?.lead.thread !== thread) return []
      // A start for another device with nothing to wait for but that device's answer is on its way there.
      // One its Apex stopped waits only for its device to answer the stop.
      const reason: QueueReason = queued.away?.stop ? "device-offline" : queued.why ?? (queued.away && !queued.after?.length ? "device-offline" : "tree-running")
      const ahead = spawns.slice(0, at).filter((other) => (reason === "place-full" ? parseQueued(other)?.why === "place-full" : other.tree === spawn.tree)).length
      const stand = queued.after?.length ? this.afterStand(queued) : undefined
      const placeholder: ThreadParent = {
        child: ThreadIdSchema.parse(namedUuid(spawn.op)),
        parent: ThreadIdSchema.parse(thread),
        parentSession: SessionIdSchema.parse(queued.lead.session),
        name: queued.input.name ?? queued.input.title ?? "queued",
        role: queued.input.role ?? "worker",
        origin: "started",
        asked: { brief: queued.input.brief, harness: queued.harness },
        op: spawn.op,
        startedBy: { kind: "agent", session: SessionIdSchema.parse(queued.lead.session) },
        createdAt: spawn.at,
      }
      const apexStopped = this.apexStopped(thread)
      return [{ op: spawn.op, placeholder, queued: { reason, ahead, ...(stand?.pending.length && { after: stand.pending }), ...(stand?.evidence && { evidence: stand.evidence }), ...(stand?.held && { held: stand.held.name }), ...(queued.refused && { refused: queued.refused }), ...(apexStopped && { apexStopped }) } }]
    })
  }

  /** A held spawn of the Apex's, by name or by its waiting entry's ID (`heldFor`). */
  private heldNamed(apex: Apex, ref: string): { op: string; placeholder: ThreadParent; queued: { reason: QueueReason; ahead: number; after?: string[]; evidence?: string; held?: string; refused?: string; apexStopped?: true } } | undefined {
    const name = finName(ref)
    return this.heldFor(apex.thread).find(({ placeholder }) => placeholder.child === ref || placeholder.name === name)
  }

  /**
   * Every change to the queue goes through here: a spawn held, rewritten or dropped. It's applied, then every Apex
   * whose waiting Fins moved hears it (`queueRefresh`), so no path can leave another Apex's line stale.
   */
  private changeQueue(change: (store: ThreadStore) => void): void {
    const store = this.store()
    if (!store) return
    change(store)
    this.queueRefresh()
  }

  /**
   * Each Apex's waiting Fins as they stand now (`heldFor`), against what its conversations last heard: one whose
   * entries changed (one joined or left, or its place in line moved) has its roster read again and its conversations
   * told, as they are when an edge moves. Also after an edge is written, which takes its row out of the projection.
   */
  private queueRefresh(): void {
    if (this.stopped) return
    const now = new Map<string, string>()
    for (const thread of new Set([...this.holdingThreads(), ...this.queueHeard.keys()]))
      now.set(thread, JSON.stringify(this.heldFor(thread).map(({ op, queued }) => [op, queued])))
    for (const [thread, entries] of now) {
      if (this.queueHeard.get(thread) === entries) continue
      const kinds = (text: string | undefined) => (text ? JSON.parse(text).length : 0)
      // Only places in line moved: the same Fins wait, so it's progress, not a change of kind.
      const progressOnly = this.queueHeard.has(thread) && kinds(this.queueHeard.get(thread)) === kinds(entries)
      if (entries === "[]") this.queueHeard.delete(thread)
      else this.queueHeard.set(thread, entries)
      this.forget(thread)
      for (const conversation of this.finReaders(thread)) this.deps.live.childrenChanged(conversation, progressOnly)
    }
  }

  /** Every parent with a spawn held now. */
  private holdingThreads(): string[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => parseQueued(spawn)?.lead.thread ?? [])
  }

  /** Whether this Apex is a Fin that was stopped, and not resumed since. */
  private apexStopped(thread: string): boolean {
    return edgeStopped(this.store()?.edges().of(thread))
  }

  private ready(conversation: string): ParentReady {
    const session = this.deps.live.session(conversation)
    if (!session) return "gone"
    // A stopped Fin hears its own Fins' news once it's resumed (`reopen`), not as turns of a Fin its Apex paused.
    const child = this.childOfConversation(conversation)
    // One closed as finished isn't paused: news of its own Fins goes to it, and opens it again as its harness takes it.
    if (child && edgeStopped(this.store()?.edges().of(child))) return "paused"
    if (!this.deps.live.atWork(conversation)) return "idle"
    return this.deps.live.steersAtStep(conversation) ? "steer" : "queue"
  }

  /** A queued digest itself into the Apex's running turn (`steer-queued`): taken from the queue once, or left where it was. */
  private steerQueuedDigest(conversation: string, id: string, request: string, text: string): Promise<boolean> | false {
    const running = this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching")
    if (!running) return false
    this.digestSteers.add(id)
    return this.deps.live.act(conversation, { kind: "steer-queued", id, requestId: running.id, queuedRequestId: request, text, attachments: [] }, "native").then(
      (action) => action.state.kind === "accepted" || action.state.kind === "completed",
      (error) => {
        hostWarn("agents", "a digest could not join the running turn", { conversation, error: errorMessage({ error }) })
        return false
      }).finally(() => this.digestSteers.delete(id))
  }

  private steer(conversation: string, id: string, text: string): Promise<boolean> | false {
    const running = this.deps.live.held(conversation)?.requests.find((request) => request.status === "dispatching")
    if (!running) return false
    this.digestSteers.add(id)
    return this.deps.live.act(conversation, { kind: "steer", id, requestId: running.id, text, attachments: [] }, "native").then(
      (action) => {
        const took = action.state.kind === "accepted" || action.state.kind === "completed"
        if (!took) hostWarn("agents", "a digest wasn't taken by the running turn", { conversation, state: action.state.kind })
        return took
      },
      (error) => {
        hostWarn("agents", "a digest could not join the running turn", { conversation, error: errorMessage({ error }) })
        return false
      }).finally(() => this.digestSteers.delete(id))
  }

  /**
   * A message into a child's Thread: an idle one takes it as its next turn, and a working one as `want` says, after its
   * turn, into it, or by stopping it first. The same Thread whether it's at work, idle or done, so a finished child
   * takes a follow-up where its work is. `hears` says when the child hears it, as the child's own harness takes a
   * message, whatever harness the sender runs on.
   */
  private async deliver(stopped: ThreadParent, request: string, text: string, attachments: PromptAttachment[], actor: Actor | undefined, want: FinDeliver, automatic = false, attaching: Attaching = {}): Promise<Delivered | AgentRefused> {
    if (stopped.placed)
      return { refused: "unavailable", why: `${stopped.name} runs on ${placeName(stopped.placed.target)}: its lead reaches it with agents_send and agents_answer, and the person writes to it in its own Thread there.` }
    const conversation = this.conversationOf(stopped.child)
    const warm = conversation && this.deps.live.session(conversation)?.connection === "connected"
    const crossing: Crossing = { stopped: false }
    const crossings = this.crossings.get(stopped.child) ?? new Set()
    this.crossings.set(stopped.child, crossings.add(crossing))
    try {
      const sent = await this.sendInto(stopped, request, text, attachments, actor, want, crossing, automatic, attaching)
      if ("refused" in sent) return sent
      const transfer = conversation ? this.deps.live.held(conversation)?.control?.transfers.find(item => item.input.id === request) : undefined
      const fresh = transfer?.state.kind === "accepted" && transfer.state.manifest.includesBase
      const continuity = sent.continuity ?? (fresh ? "fresh" : sent.deduped ? undefined : sent.delivery === "queued" && !warm ? "pending" : warm ? "reuse" : "reopen")
      const hears = fresh ? `A fresh session received the transcript and message for ${stopped.name}.` : sent.hears
      return { ...sent, ...(continuity && { continuity }), hears: hears + (crossing.worktree ? ` ${crossing.worktree}` : "") }
    } finally {
      crossings.delete(crossing)
      if (!crossings.size) this.crossings.delete(stopped.child)
    }
  }

  private async sendInto(stopped: ThreadParent, request: string, text: string, attachments: PromptAttachment[], actor: Actor | undefined, want: FinDeliver, crossing: Crossing, automatic: boolean, attaching: Attaching): Promise<Delivered | AgentRefused> {
    const before = this.conversationOf(stopped.child)
    const repeat = before && this.deliveryReceipt(before, stopped.name, request)
    if (repeat) return repeat
    const binding = before && this.deps.live.held(before)?.control?.activeBindingId
    if (before && this.deps.archived?.(before))
      return { refused: "conflict", why: `${stopped.name} was archived, which ends its work for good: start a new ${FIN_WORD} with agents_start, or the person can restore it, after which a message resumes it.` }
    // What Mako sends by itself never undoes a stop, nor stops a run to get in: it goes only to a Fin Mako drives now.
    // One closed as finished wasn't stopped by anyone: Mako's own note opens it again, as any message does.
    if (automatic && (edgeStopped(stopped) || (stopped.run && (!stopped.run.ended || !before))))
      return { refused: "unavailable", why: `${stopped.name} is stopped or runs outside Mako.` }
    // From here the message goes as a Fin at rest's next turn unless something below refuses it: a provider that
    // sleeps wakes while its words are gathered (the checkout's account, attached Threads). A run that must be taken
    // over first, a Stop that crossed, a Fin at work, a hold ahead of the message and a folder that's gone (its
    // worktree is made again below, and the message says how that went) wake nothing.
    const wokeAhead = before !== undefined && !crossing.stopped && !(stopped.run && !stopped.run.ended) && !this.deps.live.atWork(before) && !this.messageHold(before) &&
      this.deps.live.expect?.(before) === "waking"
    const resumed = automatic ? undefined : await this.resumeAccount(stopped)
    const edge = automatic && !closedFinished(stopped) ? stopped : this.reopen(stopped, "a message")
    const taken = !automatic && edge.run && (!edge.run.ended || !this.conversationOf(edge.child)) ? await this.takeOver(edge) : undefined
    if (taken && "refused" in taken) return taken
    // Its worktree, retired once it had finished, is made again before anything is queued for it, so its session
    // resumes where it began, on its branch. It reads how that went beneath the message, and its sender in the receipt:
    // one that couldn't be made again never holds a message back.
    const remade = before ? await this.remadeWorktree(before, edge) : undefined
    if (remade) crossing.worktree = worktreeRemadeWords(edge.name, remade)
    const words = [text, resumed, taken?.cut ? HANDED_OVER_NOTE : undefined, remade && worktreeRemadeText(remade)].filter(Boolean).join("\n\n")
    // What an agent writes is its words: only what `reachOf` passed goes as an item. A person's words are the window's.
    const written = actor?.kind === "agent" && !attaching.passedOn ? await this.withContext(words, attaching.refs ?? []) : { text: words, ...(attaching.passedOn?.length && { grants: attaching.passedOn }) }
    const message = written.text
    const marks = { ...(attaching.preserveQuestions && { preserveQuestions: true as const }), ...(written.grants && { grants: written.grants }), ...(attaching.notification && { notification: attaching.notification }), ...(attaching.expects && { expects: attaching.expects }) }
    const conversation = this.conversationOf(edge.child)
    // A Fin reopening its session, as the next host relaunches one an exit cut, takes a message once that settles.
    if (conversation && !(await this.switchSettled(conversation)))
      return { refused: "unavailable", why: `${edge.name} is still reopening its session; send it again in a moment.` }
    const stands = conversation ? this.ready(conversation) : "gone"
    // The wake begun above reads as a session starting, which is work to every other reader. It is this message's own
    // way in, not a turn ahead of it: with nothing sent or queued there meanwhile, the Fin is at rest as it was.
    const ready = wokeAhead && conversation === before && (stands === "steer" || stands === "queue") &&
      !(this.deps.live.held(conversation)?.requests ?? []).some((asked) => asked.status === "dispatching" || asked.status === "queued")
      ? "idle" : stands
    if (!conversation || ready === "gone") return { refused: "unavailable", why: `${edge.name}'s conversation isn't on this device.` }
    const name = edge.name
    const held = this.deliveryReceipt(conversation, name, request)
    if (held) return held
    const current = this.store()?.edges().of(edge.child)
    if (!current || current.op !== edge.op || current.parent !== edge.parent ||
      (!taken && before && (conversation !== before || (binding && binding !== this.deps.live.held(conversation)?.control?.activeBindingId))))
      return { refused: "conflict", why: "This Fin moved while preparing the message. Check its current state before sending." }
    // Preparing the Fin may have yielded while the parent changed hands. Only its original owner can enqueue this note.
    if (attaching.directFrom) {
      const owner = this.store()?.execution(attaching.directFrom.session)
      if (owner?.state !== "here" || owner.generation !== attaching.directFrom.generation)
        return { refused: "conflict", why: "The Thread moved. Check the Fin before writing again." }
    }
    if (attaching.closes?.length) this.closesSent.set(request, attaching.closes)
    const queue = (why?: string): Delivered => {
      this.deps.live.submit(conversation, request, message, attachments, undefined, undefined, undefined, actor, marks)
      // A Stop's pause is the person's or the Apex's to lift, never Mako's own message's.
      if (!automatic) this.resumeFin(conversation, request)
      return this.queuedDelivery(conversation, name, ready, why)
    }
    // A Stop that came while this was on its way, before there was a queue to reach, holds it as it holds any message.
    if (crossing.stopped) {
      this.deps.live.submit(conversation, request, message, attachments, undefined, undefined, undefined, actor, { ...marks, pause: "stop" })
      return { delivery: "queued", hears: `${name} was stopped as this reached it: it waits, held, and goes when ${name} is resumed.` }
    }
    if (taken) {
      const queued = queue()
      if (this.messageHold(conversation) || !this.deps.live.atWork(conversation)) return queued
      return { delivery: "turn", hears: `${taken.cut ? `Mako stopped ${name}'s run and resumed` : "Mako resumed"} its session here; ${name} takes it as its next turn.` }
    }
    if (ready === "idle") return this.reopening(conversation, name, request, queue())
    if (want === "interrupt") {
      if (!this.deps.live.interrupt(conversation, request, message, attachments, actor, written.grants, attaching.notification))
        return queue(`it had no turn running to stop, and something was already queued ahead of this.`)
      this.resumeFin(conversation, request)
      return { delivery: "interrupt", hears: `Mako stopped ${name}'s turn; this message starts its next one, ahead of anything queued for it.` }
    }
    if (want === "queue") return this.reopening(conversation, name, request, queue())
    const queued = queue()
    const steered = await this.steerInto(conversation, name, request, message, attachments)
    return "why" in steered ? { ...queued, hears: `${name} hears it when its current turn ends, as its next message: ${steered.why}` } : steered
  }

  /** A transfer may have been recorded before a turn exists. Never submit it a second time. */
  private deliveryReceipt(conversation: string, name: string, request: string): Delivered | AgentRefused | undefined {
    const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
    const turn = sentAs(snapshot?.requests ?? [], request)
    const transfer = snapshot?.control?.transfers.find(item => item.input.id === request)
    // Steering cancels the queue row when it takes ownership. Its own receipt is authoritative.
    const steer = snapshot?.control?.actions?.find(item => item.input.kind === "steer-queued" && item.input.queuedRequestId === request)
    if (steer?.state.kind === "accepted" || steer?.state.kind === "completed")
      return { delivery: "steer", continuity: "reuse", hears: `${name} already took it in a running turn.`, deduped: true }
    if (steer && steer.state.kind !== "not-accepted" && steer.state.kind !== "failed")
      return { ...unconfirmedDelivery(name), delivery: "steer", deduped: true }
    if (!turn && !transfer) return undefined
    if (turn?.status === "uncertain" || transfer?.state.kind === "uncertain")
      return { ...unconfirmedDelivery(name), deduped: true }
    if (turn?.status === "failed" || transfer?.state.kind === "failed" || turn?.status === "canceled")
      return { refused: "unavailable", why: `The previous message to ${name} failed or was canceled. Check its report before starting a new request.` }
    if (!turn || turn.status === "queued" || turn.status === "held")
      return { ...this.queuedDelivery(conversation, name, this.ready(conversation)), delivery: "queued", continuity: "pending", deduped: true }
    return { delivery: "turn", hears: `${name} already has it.`, deduped: true }
  }

  /**
   * A message to a Fin with no session open here reopens it: a wake of its native session, or a transfer that resumes
   * it or hands a new one the conversation (`LiveConversations.submit`). It's taken only once that session opens and
   * the message goes, so the answer waits for that, at most `SWITCH_WAIT_MS`: one whose session couldn't open is
   * refused with why, and one still opening says so. Neither is ever said as taken. A Fin whose session is open
   * answers at once, as it did.
   */
  private async reopening(conversation: string, name: string, request: string, delivered: Delivered): Promise<Delivered | AgentRefused> {
    const transferOf = () => this.deps.live.held(conversation)?.control?.transfers.find((each) => each.input.id === request)
    const requestOf = () => this.deps.live.held(conversation)?.requests.find((each) => each.id === request)
    const opening = () => {
      const transfer = transferOf()
      if (transfer) return transfer.state.kind === "queued" || transfer.state.kind === "preparing"
      const session = this.deps.live.session(conversation)
      return requestOf()?.status === "queued" && (session?.status === "starting" || session?.connection === "starting" || session?.connection === "hibernated")
    }
    if (!opening() && !transferOf() && requestOf()?.status !== "uncertain") return delivered
    const deadline = Date.now() + SWITCH_WAIT_MS
    while (opening() && Date.now() < deadline && !this.stopped) await new Promise((resolve) => setTimeout(resolve, 25))
    const transfer = transferOf()
    const asked = requestOf()
    if (transfer?.state.kind === "uncertain" || asked?.status === "uncertain")
      return unconfirmedDelivery(name)
    const failed = transfer?.state.kind === "failed" ? transfer.state.error
      : !transfer && asked?.status === "failed" ? asked.error ?? this.deps.live.session(conversation)?.error ?? "its session didn't open."
        : undefined
    if (failed !== undefined) {
      hostWarn("agents", "a message didn't reach its Fin: its session couldn't be opened", { conversation, request, error: failed })
      return { refused: "unavailable", why: `${name} didn't get this: Mako couldn't open its session. ${failed}` }
    }
    if (opening())
      return { delivery: "queued", hears: `Mako is still opening ${name}'s session: ${name} takes this as its next turn once it opens. agents_read says whether it did.` }
    // A cause that clears by itself (`transientCause`): the message waits, saved, and goes again at its time.
    const retry = transfer?.retry ?? asked?.retry
    if (retry && (transfer ? transfer.state.kind === "queued" : asked?.status === "held"))
      return { delivery: "queued", hears: `Mako couldn't open ${name}'s session yet (${retry.reason}). This is saved and goes again by itself at ${new Date(retry.at).toISOString()}; agents_read says whether it did.` }
    if (transfer?.state.kind === "accepted" || (asked && asked.status !== "queued" && asked.status !== "held"))
      return { delivery: "turn", hears: `Mako opened ${name}'s session again; ${name} takes it as its next turn.` }
    return this.queuedDelivery(conversation, name, this.ready(conversation))
  }

  /** What became of the worktree Mako had retired from under a Fin, made again now for a message to it; undefined when it had none retired. */
  private async remadeWorktree(conversation: string, edge: ThreadParent): Promise<WorktreeRestored | undefined> {
    try {
      return await this.deps.restoreWorktree?.(conversation)
    } catch (error) {
      hostWarn("agents", "a Fin's retired worktree couldn't be looked at; its message goes on", { op: edge.op, error: errorMessage({ error }) })
      return undefined
    }
  }

  /** Waits, at most `SWITCH_WAIT_MS`, for a conversation's provider switch or reopening to settle; false if it hasn't. */
  private async switchSettled(conversation: string): Promise<boolean> {
    const deadline = Date.now() + SWITCH_WAIT_MS
    while (this.deps.live.switching(conversation)) {
      if (Date.now() > deadline || this.stopped) return false
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return true
  }

  /**
   * What a stopped or failed Fin reads beneath the message that resumes it
   * (`finResumedText`): when and why it stopped, and what moved in its
   * checkout and on the branch it goes into since. Undefined for a Fin that
   * didn't end that way.
   */
  private async resumeAccount(edge: ThreadParent): Promise<string | undefined> {
    const state = this.stateOf(edge)
    if (state.kind !== "ended" || (state.outcome !== "stopped" && state.outcome !== "failed")) return undefined
    const reading = this.childReading(edge)
    const at = (state.outcome === "stopped" ? edge.closedAt : this.latest.get(edge.child)?.at) ?? reading.ended?.at ?? edge.closedAt ?? edge.createdAt
    const conversation = this.conversationOf(edge.child)
    const path = reading.path ?? (edge.run?.nativeId ? this.deps.catalog.nativePath({ harness: edge.run.harness, nativeId: edge.run.nativeId }) : undefined)
    const cwd = (conversation ? this.deps.live.session(conversation)?.cwd : undefined) ?? (path ? this.deps.catalog.ref(path)?.cwd : undefined)
    const [checkout, branches] = cwd ? await Promise.all([checkoutSince(cwd, at), branchSince(cwd, at)]) : [[], []]
    return finResumedText({ how: state.outcome, at, ...(state.reason && { reason: state.reason }), now: this.now(), checkout, branches })
  }

  /**
   * Stopping a Fin pauses it: whatever next reaches it (`why`) opens its
   * delegation again, in the same Session, so its turns report and wake its
   * Apex as before. The edge as it stands after.
   */
  private reopen(edge: ThreadParent, why: string): ThreadParent {
    if (edge.closedAt === undefined) return edge
    const store = this.store()!
    const open = store.reopenEdge(edge.child, this.now()) ?? edge
    hostLog("agents", closedFinished(edge) ? "opened again after it finished" : "resumed after stop", { op: edge.op, child: edge.child, by: why, stoppedFor: this.now() - edge.closedAt })
    this.finishedHeld.delete(edge.child)
    this.forget(edge.parent)
    // An open Fin never stands under one closed as finished: its Apex, a Fin too, is open while any of its Fins is, as
    // it was before either closed, so it hears their reports and reads as waiting on them.
    const above = store.edges().of(edge.parent)
    if (above && closedFinished(above)) this.reopen(above, `its ${FIN_WORD} ${edge.name} opened again`)
    this.childMoved(open, false)
    // Its own queued Fins waited for it.
    this.queueRefresh()
    void this.drain()
    return open
  }

  /**
   * A message reached a Fin (`first`): what its stop or an exit paused goes
   * on behind it, its Apex's messages and its own Fins' digests, since
   * nobody presses Resume on a Fin's queue; a paused one first in line would
   * hold every message behind it. Then the digests that waited for a stopped
   * Fin to resume (`ready`).
   */
  private resumeFin(conversation: string, first: string): void {
    const paused = (this.deps.live.held(conversation)?.requests ?? []).filter((request) =>
      holdOf(request)?.kind === "paused" && (request.actor?.kind === "agent" || makoSent(request)))
    if (paused.length) {
      try {
        this.deps.live.resumeHeld(conversation, paused.map((request) => request.id), first)
        hostLog("agents", "resumed", { conversation, first, requests: paused.length })
      } catch (error) {
        hostWarn("agents", "a Fin's paused messages wait for Resume", { conversation, error: errorMessage({ error }) })
      }
    }
    this.wakes.settled(conversation)
  }

  /**
   * A Fin whose turns a process Mako didn't start runs, or ran: a message goes
   * on in its own Session on Mako's live driver, which drives it from then on.
   * A run still going is stopped first, since a headless run takes nothing
   * until it exits; its last step may be cut short (`cut`), which the message
   * tells it. Later messages steer or queue as any Fin's do.
   */
  private async takeOver(edge: ThreadParent): Promise<{ cut: boolean } | AgentRefused> {
    const run = edge.run!
    const store = this.store()!
    const path = run.nativeId ? this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId }) : undefined
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!run.nativeId || !path || !ref?.cwd) return { refused: "unavailable", why: `${edge.name}'s session isn't on this device yet, so no message can reach it.` }
    if (!this.deps.harnesses().includes(run.harness))
      return { refused: "unavailable", why: `${this.deps.harnessLabel(run.harness)} has no live driver here to resume ${edge.name}'s session with a message: its report reaches you when it ends.` }
    if (run.ended && this.runs.reading(edge.child)?.working)
      return { refused: "unavailable", why: `${edge.name}'s session is being written by a process Mako lost track of, so it can't be resumed here: link that process with agents_link, or try again once it's quiet.` }
    let cut = false
    if (!run.ended) {
      if (run.device !== store.deviceId || !run.process) return { refused: "unavailable", why: `${edge.name} runs in a process on another device, which takes no message until it exits.` }
      if (!(await this.runs.handOver(edge.child))) return { refused: "unavailable", why: `${edge.name}'s process didn't stop, so its session can't take a message yet.` }
      cut = true
    }
    const conversationId = namedUuid(`resume:${edge.child}:${run.nativeId}`)
    const apex = this.frontOf(edge.parent, edge.parentSession)
    const mode = childMode(this.deps.modes(run.harness), (apex ? this.tierOfConversation(apex) : undefined) ?? "ask")
    try {
      await this.deps.startLive(run.harness, ref.cwd, { conversationId, resume: run.nativeId, threadPath: path, ...(mode && { modeId: mode.id }) })
    } catch (error) {
      return { refused: "unavailable", why: `${edge.name}'s session didn't open here${cut ? " after its run was stopped" : ""}: ${errorMessage({ error })}` }
    }
    this.conversations.set(edge.child, conversationId)
    this.childOf.set(conversationId, edge.child)
    hostLog("agents", "run taken over", { op: edge.op, child: edge.child, harness: run.harness, cut, conversation: conversationId })
    return { cut }
  }

  /**
   * Steers a message already queued for a working child (`steer-queued`, as the window steers a queued message) into
   * its running turn. Refused, then or later, it stays where it was queued, so what was sent after it still comes
   * after; taken, it leaves the queue; never confirmed, it isn't sent again. A harness can hold a steer until what runs
   * returns (Cursor, its subagent): the call answers after `STEER_WAIT_MS` and `STEER_ANSWER_MS` at most, before that.
   * `why` when it never went into the turn, so it waits for the turn's end.
   */
  private async steerInto(conversation: string, name: string, request: string, text: string, attachments: PromptAttachment[]): Promise<Delivered | { why: string }> {
    const steering = this.deps.live.steering(conversation)
    const harness = this.deps.harnessLabel(this.deps.live.session(conversation)?.harness ?? "unknown")
    if (!steering) return { why: `${harness} takes no message into a running turn.` }
    const deadline = Date.now() + STEER_WAIT_MS
    const turn = () => this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching" && asked.nativeRun)
    // A turn just handed to its harness has no run yet while its session still reads ready: wait for it too, rather than
    // queue a steer that arrived as the turn began (land-2's 911d68d2, 2026-11-16).
    const starting = () => this.deps.live.session(conversation)?.status !== "ready" || Boolean(this.deps.live.held(conversation)?.requests.some((asked) => asked.status === "dispatching"))
    while (!turn() && Date.now() < deadline && starting()) await new Promise((resolve) => setTimeout(resolve, 50))
    const running = turn()
    // Its own message went with the turn that just began, folded into the one before it (`foldQueued`): it's heard.
    const wentWith = (): Delivered | undefined => {
      const carrier = sentAs(this.deps.live.held(conversation)?.requests ?? [], request)
      return carrier && carrier.id !== request && carrier.status !== "queued" && carrier.status !== "held"
        ? { delivery: "turn", hears: `${name} takes it in the turn that just began, with the message before it.` }
        : undefined
    }
    if (!running) return wentWith() ?? { why: "its turn hadn't started yet." }
    const already = wentWith()
    if (already) return already
    const action = Promise.resolve().then(() => this.deps.live.act(conversation, { kind: "steer-queued", id: namedUuid(`steer:${request}`), requestId: running.id, queuedRequestId: request, text, attachments }, "native"))
    const answered = await Promise.race([
      action.then((taken) => taken.state, (error) => ({ kind: "refused" as const, reason: errorMessage({ error }) })),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()) + STEER_ANSWER_MS)),
    ])
    const unconfirmed = (reason: string): Delivered => ({ delivery: "steer", continuity: "uncertain", hears: `${harness} didn't confirm ${name} took it (${reason}); Mako won't send it again, so look for it in ${name}'s next report before sending it once more.` })
    if (!answered)
      return { delivery: "steer", hears: `${harness} holds it until what ${name} is running now returns, then ${name} hears it${steering.answersOnEnd ? "; if its turn ends first, it goes as its next message" : ""}.` }
    if (answered.kind === "refused") {
      const folded = wentWith()
      if (folded) return folded
      // Refused before its harness heard it, it's still queued; one whose action took it from the queue has an unknown outcome.
      const status = this.deps.live.held(conversation)?.requests.find((asked) => asked.id === request)?.status
      return status === "queued" || status === "held" ? { why: `it couldn't go into its running turn (${answered.reason})` } : unconfirmed(answered.reason)
    }
    if (answered.kind === "not-accepted")
      return { delivery: "queued", hears: `${harness} didn't take it into ${name}'s running turn, so ${name} hears it when that turn ends, as its next message.` }
    if (answered.kind === "uncertain" || answered.kind === "failed") return wentWith() ?? unconfirmed(answered.reason)
    return { delivery: "steer", hears: `${name} hears it ${steering.hears} (${harness}).` }
  }

  /** The message the Apex's turn answers: its newest from the person, with what came with it. */
  private personsMessage(apex: Apex): LiveRequest | undefined {
    const requests = apex.conversation ? this.deps.live.held(apex.conversation)?.requests ?? [] : []
    const own = requests.filter((request) => !request.actor || request.actor.kind === "person")
    return own.find((request) => request.status === "dispatching") ?? own.at(-1)
  }

  /** A Fin's Apex as it stands, and the other open Fins it started, as its front-door note names them: no transcript is read. */
  private shiverOf(fin: Apex, ended: boolean): AgentsShiver | AgentRefused {
    const store = this.store()!
    const edge = store.edges().of(fin.thread)
    if (!edge) return { refused: "no-parent", why: `This Thread has no lead: scope shiver is for a ${FIN_WORD}. Leave scope out for this Thread's own ${FIN_WORD}s.` }
    this.sync()
    const conversation = this.frontOf(edge.parent, edge.parentSession)
    const session = conversation ? this.deps.live.session(conversation) : undefined
    const ready = conversation ? this.ready(conversation) : "gone"
    const working = ready === "steer" || ready === "queue"
    const held = working && conversation ? this.deps.live.held(conversation) : undefined
    const step = held && session ? lastStep(held.blocks.slice(-24), session.harness) : undefined
    const title = session?.title ?? store.thread(ThreadIdSchema.parse(edge.parent))?.title
    const above = store.edges().of(edge.parent)
    const mates = store.edges().children(edge.parent).filter((other) => other.child !== edge.child && !other.closedAt).map((other) => shiverMate(this.frontDoorChild(other, true)))
    return {
      you: edge.name,
      apex: {
        ...(title && { title }),
        ...(session && { harness: this.deps.harnessLabel(session.harness) }),
        working,
        ...(step && { step }),
        ...(above && { asked: noteLine(above.asked.brief.objective, 160) }),
      },
      ...(ended ? { shiver: mates } : foldShiver(mates, this.now())),
    }
  }

  /**
   * The person's Apexes, here and then elsewhere, from typed state; reading one never wakes it. Each says what it
   * handles and what stands behind it: its Fins and what another would touch. A Thread that only leads Fins isn't
   * listed: it's no peer of others, and the person names it when one should write to it (`thread:<handle>`).
   */
  private apexesOf(caller: Apex): AgentsApexes {
    const store = this.store()!
    const here = this.topThreads(caller).filter((top) => store.apex(top.thread) !== undefined).map((top) => this.otherApex(top, caller))
    const away = this.elsewhereApexes(caller).map((apex) => this.awayApex(caller, apex))
    return { apexes: [...here, ...away] }
  }

  /** An Apex on another host as `scope: apexes` lists it: what it handles, where it runs, and what of yours it holds. */
  private awayApex(caller: Apex, apex: AccountApex): OtherApex {
    const held = this.store()!.mailOut().filter((kept) => kept.to === apex.session && kept.id.startsWith(`m:${caller.session}:`)).length
    return {
      thread: apex.thread,
      handle: threadHandle(apex.thread, apex.folder),
      name: apex.name,
      ...peerLines(apex.description),
      place: placeWords(apex),
      ...(apex.quietSince !== undefined && { quiet: `quiet ${agoWords(this.now() - apex.quietSince)}: its mail waits for it` }),
      ...(held && { held }),
      working: apex.working === true,
      ...(apex.folder && { folder: apex.folder }),
    }
  }

  /**
   * Every top-level Thread of the person's on this host but the caller's own tree's: no Thread above it, a
   * conversation here that isn't archived or run from another device, read from the listing and the store, so one this
   * host hasn't read in since it started is one too. The conversation that speaks for each is its front (`frontOf`).
   */
  private topThreads(caller: Apex): OtherApexRef[] {
    const store = this.store()!
    this.sync()
    const edges = store.edges()
    const own = this.rootOf(caller.thread)
    const found = new Map<string, string | undefined>()
    for (const summary of this.deps.live.listed()) {
      const id = summary.session.id
      const thread = store.journalPlacement(id)?.thread
      if (!thread || thread === own || edges.of(thread) || summary.elsewhere !== undefined || this.deps.archived?.(id)) continue
      if (!found.get(thread)) found.set(thread, summary.session.title)
    }
    return [...found].flatMap(([thread, said]) => {
      const record = store.thread(ThreadIdSchema.parse(thread))
      const first = record?.sessions[0]
      const conversation = first && this.frontOf(thread, first)
      if (!conversation || this.deps.archived?.(conversation)) return []
      const title = record.title ?? said
      return [{ thread, conversation, ...(title && { title }) }]
    })
  }

  /**
   * Another top-level Thread by its Thread, its title or its handle (`topThreads`): a title before a handle, so
   * one that reads as a handle still names its own Thread. A title two share is refused with their handles, and a
   * handle several Threads share with each a character longer.
   */
  private otherApexNamed(caller: Apex, ref: string): OtherApexRef | AgentRefused {
    const others = this.topThreads(caller)
    const words = ref.trim().toLowerCase()
    const found = others.filter((other) => other.thread === ref.trim() || other.title?.trim().toLowerCase() === words)
    if (found.length === 1) return found[0]!
    if (found.length) return { refused: "unknown-apex", why: `${found.length} Threads are titled ${ref}: name one by its handle: ${found.map((other) => `${this.store()!.apex(other.thread) ? APEX_PREFIX : THREAD_PREFIX}${this.handleOf(other.thread)}`).join(", ")}.` }
    const handled = this.threadByHandle(ref, "unknown-apex")
    if (handled && "refused" in handled) return handled
    const thread = handled?.thread ?? ThreadIdSchema.safeParse(ref.trim()).data
    const named = thread && others.find((other) => other.thread === thread)
    if (named) return named
    // A Thread it does name, which isn't one to message: a Fin, whose Apex is; or the caller's own tree.
    const above = thread && this.store()!.edges().of(thread)
    if (above) return { refused: "unknown-apex", why: `${ref} is a ${FIN_WORD} of ${above.parent}, which speaks for it: message that Thread, at the top of its tree, instead. Nothing was sent.` }
    if (thread && this.rootOf(thread) === this.rootOf(caller.thread)) return { refused: "unknown-apex", why: `${ref} is this Thread's own. Nothing was sent.` }
    // The Apexes here, as `scope: apexes` lists them: an ordinary Thread is named only by whoever knows it.
    const apexes = others.filter((other) => this.store()!.apex(other.thread))
      .map((other) => `${APEX_PREFIX}${this.handleOf(other.thread)}${other.title ? ` ("${noteLine(other.title, 60)}")` : ""}`).join(", ")
    return { refused: "unknown-apex", why: `No other top-level Thread of the person's here is ${ref}${apexes ? `; their ${APEX_WORD}es here are ${apexes}` : ""}. Name one by its handle, title or Thread ID.` }
  }

  /**
   * A Thread's handle as an agent reads and writes it (`threadHandle`): its project's word, from the folder its
   * conversation works in or the project its worktree was made from, and as many characters of its code as name it
   * alone among the person's Threads here, so a handle copied from a list finds one Thread.
   */
  private handleOf(thread: string, length?: number): string {
    const store = this.store()!
    const conversation = this.conversationOf(thread)
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    return threadHandle(thread, projectFolder(store.worktrees(), cwd) ?? cwd, length ?? store.handleLength(thread))
  }

  /**
   * The Thread a typed handle names (`ThreadStore.threadByHandle`); a refusal naming those that share what was typed,
   * each by a handle that finds it alone; or undefined when it isn't a handle or no Thread has it.
   */
  private threadByHandle(typed: string, refused: AgentRefused["refused"]): { thread: ThreadId } | AgentRefused | undefined {
    const found = this.store()!.threadByHandle(typed)
    if (found?.kind === "found") return { thread: ThreadIdSchema.parse(found.thread) }
    if (found?.kind !== "ambiguous") return undefined
    const named = found.threads.map(({ thread, length }) => {
      const title = this.store()!.thread(ThreadIdSchema.parse(thread))?.title
      return `${this.handleOf(thread, length)}${title ? ` ("${noteLine(title, 60)}")` : ""}`
    })
    return { refused, why: `${found.threads.length + found.more} Threads share the handle ${typed.trim()}: ${named.join(", ")}${found.more ? ` and ${found.more} more` : ""}. Name one with more of its characters.` }
  }

  private otherApex(other: OtherApexRef, caller?: Pick<Apex, "thread">): OtherApex {
    const store = this.store()!
    const { thread, conversation } = other
    const session = this.deps.live.session(conversation)
    const ready = this.ready(conversation)
    const working = ready === "steer" || ready === "queue"
    const held = working ? this.deps.live.held(conversation) : undefined
    const step = held && session ? lastStep(held.blocks.slice(-24), session.harness) : undefined
    const branch = store.worktrees().find((worktree) => worktree.thread === thread)?.branch
    const open = store.edges().children(thread).filter((edge) => !edge.closedAt).map((edge) => ({ edge, state: this.stateOf(edge) }))
      .sort((a, b) => CHILD_GROUPS.indexOf(childGroup(a.state)) - CHILD_GROUPS.indexOf(childGroup(b.state)))
    const fins = open.slice(0, APEX_DIGEST_FINS).map(({ edge, state }) => {
      const idle = this.idleOf(edge, state, this.childReading(edge))
      const pulls = this.openPRsOf(edge)
      return { name: edge.name, line: this.digestLine(edge, state), ...(idle !== undefined && { idleFor: idle }), ...(pulls.length && { openPRs: pulls }) }
    })
    const said = this.lastReply(conversation)
    const profile = store.apex(thread)
    const mine = caller ? store.owedApexMessages().filter((message) => message.thread === thread && message.sender.thread === caller.thread) : []
    const unread = mine.filter((message) => message.mail?.kind === "fyi").length
    const owes = mine.filter((message) => message.mail?.kind !== "fyi" && !message.reply && !message.notification).length
    return {
      thread,
      handle: this.handleOf(thread),
      ...(profile && { name: profile.name, ...peerLines(apexDescription(profile)) }),
      place: "here",
      ...(unread && { held: unread }),
      ...(owes && { owes }),
      ...(other.title && { title: other.title }),
      ...(session && { harness: this.deps.harnessLabel(session.harness) }),
      working,
      ...(step && { step }),
      ...(session?.cwd && { folder: session.cwd }),
      ...(branch && { branch }),
      fins: rollup(this.roster(conversation)),
      digest: { fins, ...(open.length > fins.length && { more: open.length - fins.length }), ...(said && { said }) },
    }
  }

  /** A Fin in another Apex's digest: its open decision, its last report, or before one, its state. */
  private digestLine(edge: ThreadParent, state: ChildState): string {
    const waiting = state.kind === "idle" && state.waitingOn?.length
      ? waitingStateWords(state.waitingOn, state.since, this.now())
      : (state.kind === "blocked" || state.kind === "ended") && waitingWords(state.waitingOn)
    const line = this.digestWords(edge, state)
    return waiting ? `${line} · ${waiting}` : line
  }

  private digestWords(edge: ThreadParent, state: ChildState): string {
    if (state.kind === "ended" && state.decision) {
      const words = decisionWords(state.decision).replace(/\s+/g, " ")
      return words.length > 240 ? `${words.slice(0, 239).trimEnd()}…` : words
    }
    const latest = this.latestOf(edge.child)
    if (latest) return `${latest.status}: ${noteLine(reportPhase(latest) ?? latest.status, 160)}`
    const line = childLine(state)
    return line ? `${state.kind}: ${noteLine(line, 160)}` : state.kind
  }

  /** The first paragraph of what a conversation's agent said as its last finished turn ended. */
  private lastReply(conversation: string): string | undefined {
    const last = this.deps.live.held(conversation)?.requests.filter((request) => request.status === "completed").at(-1)
    const text = last ? this.deps.live.turnReply(conversation, last.id)?.text.trim() : undefined
    return text ? firstParagraph(text) : undefined
  }

  /**
   * The turn that answers another Apex's message ended: its reply goes to that Apex once, as a wake of its own. The
   * turn is the message's own, the one it was steered into, or one that continues either. A turn the host's own stop
   * cut is no answer: its continuation's end is. What it said is kept with the message before the sender is woken
   * (`keepApexReply`), and the message is settled once that wake is in the sender's queue (`apexHeard`), so a host
   * that stops anywhere between sends one wake and no second.
   */
  private apexReplied(conversation: string, request: string): void {
    const store = this.store()
    // A host that can't write the store can't keep a reply, so it sends none: the one that can sends it once.
    if (!store?.writable) return
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const turns = [request]
    for (let turn = requests.find((asked) => asked.id === request)?.continues; turn && !turns.includes(turn.requestId); turn = requests.find((asked) => asked.id === turn!.requestId)?.continues)
      turns.push(turn.requestId)
    const asks = turns.flatMap((id) => store.apexMessagesAnsweredBy(id)).filter((ask) => ask.conversation === conversation)
    if (!asks.length) return
    const reply = this.deps.live.turnReply(conversation, request)
    const ended = reply?.request
    if (ended?.status === "interrupted" && (ended.interruption?.reason === "host-quit" || ended.interruption?.reason === "host-crashed")) return
    const text = reply?.text.trim()
    const done = ended?.status === "completed" && Boolean(text)
    const said = ended?.error || text || "Its turn ended without reporting a result."
    const from = store.journalPlacement(conversation)?.session
    for (const ask of asks) {
      // Owed none: sent with `reply: none` and answered by a turn that completed, or its Thread has no Session to speak as.
      if (!from || (ask.notification && ended?.status === "completed")) {
        this.apexHeard(ask.request)
        continue
      }
      const kept = store.keepApexReply(ask.request, { status: done ? "done" : "failed", summary: said.slice(0, 16_000), from, at: this.now() })
      if (kept) this.apexReplyNotice(kept)
      hostLog("agents", "apex replied", { conversation, request: ask.request, to: ask.sender.thread, done })
    }
  }

  /**
   * A kept reply as its sender's wake, under the notice its message names, so a digest that carries it already is its
   * receipt (`AgentWakes.notice`). A sender whose conversation isn't in memory is read in first, off this call; kept
   * unheard meanwhile, a host that stops first sends it on its start, in order with the rest of what it resumes.
   */
  private apexReplyNotice(ask: ApexMessage, read: "in-order" | "off-the-call" = "off-the-call"): void {
    const reply = ask.reply
    // Mail from another host's Apex: its reply goes back through the account, settled once the account has it.
    if (ask.mail?.remote) return void this.mailReply(ask).catch((error) => hostWarn("apex-mail", "reply not sent; the outbox keeps it", { request: ask.request, error: errorMessage({ error }) }))
    const front = this.frontOf(ask.sender.thread, ask.sender.session)
    if (!reply || !front) return
    const notice: Notice = {
      id: `notice:${REPLY_PREFIX}${ask.conversation}:${ask.request}`,
      report: { id: `${REPLY_PREFIX}${ask.conversation}:${ask.request}`, child: ask.thread, status: reply.status, summary: reply.summary, ownerGeneration: this.generation, at: reply.at },
      label: ask.label,
      fin: ask.fin,
      from: reply.from,
      reply: true,
    }
    if (read === "in-order" || this.deps.live.held(front)) return this.wakes.notice(front, this.rootOf(ask.sender.thread), notice)
    this.wakes.noticeWhen(this.deps.live.readIn([front]), front, this.rootOf(ask.sender.thread), notice)
  }

  /** A message to another Apex is settled: its reply is in its sender's queue, or it's owed none. */
  private apexHeard(request: string): void {
    const store = this.store()
    if (!store?.writable) return
    const now = this.now()
    store.settleApexMessage(request, now)
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
  }

  /**
   * What the last host left of messages to other Threads: a reply kept and not yet in its sender's queue goes once; a
   * message whose answering turn ended as that host stopped, before its reply was kept, replies now; and one whose
   * answering turn a crash cut goes on, as an Apex's does (`continueCrashed`), so a plain Thread's waits for no Continue.
   */
  private resumeApexMessages(store: ThreadStore): void {
    if (!store.writable) return
    const now = this.now()
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
    for (const ask of store.owedApexMessages()) {
      if (ask.reply) {
        this.apexReplyNotice(ask, "in-order")
        continue
      }
      const requests = this.deps.live.snapshot(ask.conversation)?.requests ?? []
      let turn = requests.find((asked) => asked.id === (ask.steered ?? ask.request))
      for (let next = turn; next; next = requests.find((asked) => asked.continues?.requestId === next!.id)) turn = next
      if (turn?.status === "completed" || turn?.status === "failed") this.apexReplied(ask.conversation, turn.id)
      else if (turn && answersAnotherThread(store, ask.conversation, requests, turn.id)) this.continueCrashed(ask.conversation, { apex: ask.thread })
    }
  }

  /**
   * A Fin as its Apex's front-door note names it: what it was asked, where it stands and what it said last; with
   * `facts`, as the Shiver view reads it, how long it has been idle and its open pull requests too. `acting`: the
   * Threads a pending action names, read once by a note of many Fins.
   */
  private frontDoorChild(edge: ThreadParent, facts = false, acting?: ReadonlySet<string>): FrontDoorChild {
    const latest = this.latestOf(edge.child)
    const conversation = this.conversationOf(edge.child)
    const direct = conversation
      ? this.deps.live.held(conversation)?.requests.filter((request) => request.actor?.kind === "person" && request.createdAt !== undefined).at(-1)
      : undefined
    const state = this.stateOf(edge)
    const idle = facts ? this.idleOf(edge, state, this.childReading(edge)) : undefined
    const held = this.openPRsOf(edge)
    const pulls = facts ? held : []
    // Read as `agents_list` reads its row (`stripChange`), so the two marks agree.
    const changedAt = this.changes.at(edge.child, {
      state, ...(state.kind === "working" && { awaiting: this.childReading(edge).awaiting }),
      ...(latest && { report: { status: latest.status, at: latest.at } }), ...(held.length && { pulls: held }),
      // Only a Fin a pending action names has any to count (`strip`).
      questions: this.pendingReports(edge).length, actions: (acting ?? this.store()!.pendingActionThreads()).has(edge.child) ? this.pendingActions(edge.parent, edge.child).total : 0, owes: this.owesApex(edge),
    }, this.changes.tick(this.now()))
    return {
      name: edge.name,
      changedAt,
      harness: this.deps.harnessLabel(this.harnessOf(edge)),
      state,
      ...(idle !== undefined && { idleFor: idle }),
      ...(pulls.length && { openPRs: pulls }),
      topic: noteLine(edge.asked.brief.objective, 160),
      ...(edge.asked.workspace?.branch && { branch: edge.asked.workspace.branch }),
      ...(latest && { report: { status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: noteLine(latest.unfinished ? latest.summary : reportPhase(latest) ?? latest.status, 160), at: latest.at } }),
      ...(direct && { direct: { line: noteLine(direct.displayText ?? direct.text, 120), at: direct.createdAt! } }),
    }
  }

  /**
   * Where a Thread hears its children (`docs/one-conversation.md`, "Who owns Fins"). A plain Thread is one conversation
   * and owns the Fins it started: they report to the Session that started them, never to another tab of an older build's
   * Thread. An Apex is one identity over its conversations: its newest leads the whole tree, and earlier ones are
   * history, never woken. Before either is known, the Session the person last wrote in. One Session answers, so two
   * never act as the Apex at once.
   */
  private frontOf(thread: string, started: string): string | undefined {
    const store = this.store()
    if (store?.apex(thread)) {
      const live = store.liveSession(thread)
      const conversation = live && this.conversationOfSession(live)
      if (conversation) return conversation
    } else {
      const own = this.conversationOfSession(started)
      if (own) return own
    }
    let front: { conversation: string; at: number } | undefined
    for (const conversation of this.conversationsOfThread(thread)) {
      const asked = this.deps.live.held(conversation)?.requests.filter((request) => (!request.actor || request.actor.kind === "person") && request.createdAt !== undefined).at(-1)
      if (asked && (!front || asked.createdAt! > front.at)) front = { conversation, at: asked.createdAt! }
    }
    return front?.conversation ?? this.conversationOfSession(started) ?? this.conversationOf(thread)
  }

  /**
   * A conversation of the `marker` Session on the same harness that is still starting, or hasn't named its native
   * session, may own this one: its shell can't have run anything yet.
   */
  private conversationOwns(ref: Pick<ThreadRef, "harness" | "nativeId" | "sessionId">, marker?: string): boolean {
    if (this.deps.live.connectedSession(ref.harness, ref.nativeId) !== null) return true
    if (ref.sessionId !== undefined && (this.store()?.conversationsOf(ref.sessionId).length ?? 0) > 0) return true
    return marker !== undefined && (this.store()?.conversationsOf(marker) ?? []).some((conversation) => {
      const session = this.deps.live.session(conversation)
      return session?.harness === ref.harness && (session.nativeId === undefined || session.connection === "starting")
    })
  }

  private conversationOfSession(session: string): string | undefined {
    return this.store()?.conversationsOf(session).at(-1)
  }

  /** The conversation that drives a Thread's turns here: its newest Session's. */
  private conversationOf(thread: string): string | undefined {
    const known = this.conversations.get(thread)
    if (known) return known
    const sessions = this.sessionsOf(thread)
    for (let index = sessions.length - 1; index >= 0; index -= 1) {
      // A Session's newest journal, as `conversationOfSession` reads it.
      const conversation = sessions[index]!.at(-1)
      if (!conversation) continue
      this.conversations.set(thread, conversation)
      // Only a Fin's: a top-level Thread's conversation named here once read as a Fin's (`childOfConversation`).
      if (this.store()?.edges().of(thread)) this.childOf.set(conversation, thread)
      return conversation
    }
    return undefined
  }

  /**
   * A Thread's conversations, Session by Session in its order: every Fin's read together in one look at the store, and
   * held until it moves (`ThreadStore.threadConversations`), since a roster and the list read each Fin's on every look.
   */
  private sessionsOf(thread: string): string[][] {
    const store = this.store()
    if (!store) return []
    return store.threadConversations([thread], () => store.edges().all.map((edge) => edge.child)).get(thread) ?? []
  }

  /**
   * The conversation a Fin's standing is read from: of its Thread's Sessions, the newest one whose harness asks (an
   * approval or a question, which an answer reaches), else the newest otherwise waiting on the person (needs-you, by
   * `personWaiting`), else its newest (`conversationOf`). A Fin read its newest Session alone, so an approval in an older
   * tab, beside a newer one left idle, was never its Apex's or the person's to see. What waits is held in memory
   * (`waitingOn`, `workOf`), so nothing is read in to find it.
   */
  private askingConversation(thread: string): string | undefined {
    return this.answeringConversation(thread) ?? this.newestOf(thread, (conversation) => this.personWaiting(conversation) !== undefined) ?? this.conversationOf(thread)
  }

  /**
   * The conversation a Fin's harness's own ask waits in for its answer (`request`, or any): the newest of its Thread's
   * Sessions holding one. What only waits on the person (needs-you) holds none, so it never hides an older one's ask.
   */
  private answeringConversation(thread: string, request?: string): string | undefined {
    return this.newestOf(thread, (conversation) => {
      const pending = this.deps.live.pendingAsk(conversation)
      return pending !== undefined && (request === undefined || pending.request === request)
    })
  }

  /** Of a Thread's Sessions, newest first, the first conversation `picked` takes. */
  private newestOf(thread: string, picked: (conversation: string) => boolean): string | undefined {
    const sessions = this.sessionsOf(thread)
    for (let index = sessions.length - 1; index >= 0; index -= 1)
      for (const conversation of sessions[index]!)
        if (picked(conversation)) return conversation
    return undefined
  }

  /** What a conversation waits on the person for, by the rule its row says it with (`personWaiting`). */
  private personWaiting(conversation: string): Waiting | undefined {
    return personWaiting(this.deps.live.waitingOn(conversation), this.deps.live.workOf(conversation)?.status)
  }

  /** Saving a request confirms its place in the queue; only the live owner says whether a turn can go. */
  private queuedDelivery(conversation: string, name: string, ready: ParentReady, why?: string): Delivered {
    const held = this.messageHold(conversation)
    if (held) return { delivery: "queued", hears: `${name}'s message is saved, but ${held}` }
    if (!this.deps.live.atWork(conversation))
      return { delivery: "queued", hears: `${name}'s message is saved; its session hasn't started the next turn.${why ? ` ${why}` : ""}` }
    return ready === "idle"
      ? { delivery: "turn", hears: `${name} takes it now, as its next turn.` }
      : { delivery: "queued", hears: `${name} hears it when its current turn ends, as its next message${why ? `: ${why}` : "."}` }
  }

  /** A person's hold ahead of unsent work: a saved message is not a turn, nor the Fin's old completed task. */
  private messageHold(conversation: string): string | undefined {
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const signIn = signInPause(requests)
    const resuming = signInResuming(signIn, requests)
    // The accepted cut itself is pending work even when no later message was queued.
    if (signIn && !resuming) {
      if (signIn.hold.ready) return "its work is paused. Resume it in its Thread when you want it to continue."
      return signIn.hold.verification !== undefined && !requests.some(request => request.signIn && request.pause === "stop")
        ? "its account is signed out. Sign in once in Settings; held work resumes automatically."
        : "its account is signed out. Sign in and Resume in its Thread."
    }
    for (const request of requests) {
      if (request.status === "queued") return undefined
      const hold = holdOf(request)
      if (!hold || !keepsLine(hold)) continue
      if (hold.kind === "edit") return "a message is paused for editing. Resume it in its Thread."
      if (hold.kind === "sign-in" && resuming) return undefined
      if (hold.kind === "paused") return "a message is paused. Resume it in its Thread."
      return undefined
    }
    return undefined
  }

  /**
   * The conversations a Thread's Fins go to as they move: its newest Session's, by the store's order of its Sessions.
   * Every move went to every Session, and one let go of was read back from its journal for it and held while its Fins
   * worked: on 2026-11-07, with progress going to the newest alone (#517), a window was still sent 62 whole rosters in
   * ten minutes for each of 13 Sessions besides the newest, 157 of the 226 MiB of rosters it took. A window draws a
   * Thread's Fins, and counts what each of its Sessions waits on, from its newest Session by the same order
   * (`threadChildren`, `conversationWork`), and one read in takes its Fins as they are then.
   */
  private finReaders(thread: string): string[] {
    const store = this.store()
    const sessions = store?.thread(ThreadIdSchema.parse(thread))?.sessions ?? []
    return sessions.length ? (store?.conversationsOf(sessions[sessions.length - 1]!) ?? []) : []
  }

  /** Whether the conversation hears its Thread's Fins move (`finReaders`): only then do they hold it in memory. */
  showsFins(conversation: string): boolean {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread !== undefined && this.finReaders(thread).includes(conversation)
  }

  private conversationsOfThread(thread: string): string[] {
    const store = this.store()
    return (store?.thread(ThreadIdSchema.parse(thread))?.sessions ?? []).flatMap((session) => store?.conversationsOf(session) ?? [])
  }

  private childOfConversation(conversation: string): string | undefined {
    const known = this.childOf.get(conversation)
    if (known) return known
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (!thread || !this.store()?.edges().of(thread)) return undefined
    this.childOf.set(conversation, thread)
    return thread
  }

  /** Takes in what other hosts wrote: a commit drops every entry, read again from the store as it's asked for. */
  /**
   * Takes in what the store holds that this host's entries are built on. Edges that changed rebuild everything; any
   * other commit (another Mako's, a title, this host's own report) takes the reports and answers kept since, and only
   * the Fins they're of read again, with the rosters above them. Rebuilt on every commit, a day's 226 Fins were read
   * again on every report and every list, seconds of the loop on a store other Makos commit to all day.
   */
  private sync(): void {
    const store = this.store()
    if (!store) return
    const moved = store.moved()
    if (moved === this.syncedAt) return
    this.syncedAt = moved
    const edges = store.edges()
    if (edges !== this.seen) {
      this.seen = edges
      this.notFins.clear()
      this.keptMark = store.keptMark()
      // Read whole from here: nothing kept before this mark comes back, and what's held of each Fin's reports is
      // checked against its newest as it's asked for (`reportsOf`).
      this.keptHere.clear()
      this.latest = store.latestReports()
      this.answersHeld = store.latestAnswers()
      this.entries.clear()
      this.rosters.clear()
      return
    }
    const since = store.keptSince(this.keptMark)
    this.keptMark = since.mark
    if (since.lost) {
      // Title changes were pruned past this mark before they were read: what any Fin shows may have changed.
      this.keptHere.clear()
      this.latest = store.latestReports()
      this.answersHeld = store.latestAnswers()
      this.entries.clear()
      this.rosters.clear()
      return
    }
    // A Fin renamed, or its Session given another journal, shows that in its entry: read again, with the rosters above,
    // and the conversation it's read from found again.
    const changed = new Set<string>(since.threads)
    for (const thread of since.threads) this.conversations.delete(thread)
    for (const report of since.reports) {
      if (!this.keptHere.delete(report.id)) this.reportKept(report)
      this.latest.set(report.child, report)
      changed.add(report.child)
    }
    // An answer's delivery is marked on its row in place, so answers are read again whole; there are few.
    const answers = store.latestAnswers()
    for (const child of new Set([...answers.keys(), ...this.answersHeld.keys()]))
      if (JSON.stringify(answers.get(child)) !== JSON.stringify(this.answersHeld.get(child))) changed.add(child)
    this.answersHeld = answers
    for (const child of changed) {
      this.entries.delete(child)
      for (let edge = edges.of(child), hops = 0; edge && hops < 64; edge = edges.of(edge.parent), hops += 1) {
        this.rosters.delete(edge.parent)
        this.entries.delete(edge.parent)
      }
    }
  }

  private forget(thread: string): void {
    this.rosters.delete(thread)
  }

  /** A spawn left the queue without starting: its Apex's roster drops it. */
  private unqueued(op: string): void {
    this.changeQueue((store) => store.unqueueSpawn(op))
  }



  /**
   * Names the request that will tell an Apex of this queued start, on its row, before it's sent: a notice has no report
   * row to keep that, and a host that dies before `dropHeld` must find the same request, not tell it again in a new one.
   */
  private heldIn(op: string, request: string): void {
    const store = this.store()
    const spawn = store?.queuedSpawns().find((queued) => queued.op === op)
    if (spawn) store?.keepQueuedSpawn(op, JSON.stringify({ ...JSON.parse(spawn.record), wake: request }))
  }

  /** Its Apex heard that a Fin it was to start after didn't finish (`tellHeld`): it's the Apex's to start again. */
  private dropHeld(op: string): void {
    const spawn = this.store()?.queuedSpawns().find((queued) => queued.op === op)
    if (!spawn) return
    const queued = parseQueued(spawn)
    hostLog("agents", "end", { op, outcome: "stopped", queued: true, why: !queued ? "its record couldn't be read" : queued.refused ? "it couldn't start" : "a Fin it was to start after didn't finish" })
    this.unqueued(op)
  }

  private store(): ThreadStore | undefined {
    return this.deps.store()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** A stop's reason as its edge keeps it. `FINISHED_CLOSE` is Mako's alone to write: a stop that says those very words is still a stop. */
function stopReason(why: string): string {
  const reason = why.slice(0, 2000)
  return reason === FINISHED_CLOSE ? `${reason.slice(0, 1990)} (stopped)` : reason
}

function startRecord(op: string, thread: string, name?: string): StartRecord {
  return { op, thread, ...(name && { asked: name }), cancelled: false, answer: Promise.resolve({ refused: "unavailable", why: "" }) }
}

// The scheduler, roster and pull watch inspect the same queue many times per commit. The store
// replaces its row objects on a write, so only decoding is shared. Evidence is always checked live.
const decodedStarts = new WeakMap<QueuedSpawn, QueuedStart>()
function parseQueued(spawn: QueuedSpawn | undefined): QueuedStart | undefined {
  if (!spawn) return undefined
  const held = decodedStarts.get(spawn)
  if (held) return held
  try {
    const parsed = QueuedStartSchema.parse(JSON.parse(spawn.record))
    if (parsed.input.requires && !parsed.after?.some(ref => ref.gate)) return undefined
    decodedStarts.set(spawn, parsed)
    return parsed
  } catch {
    return undefined
  }
}

/**
 * What a conversation runs with now: the last model asked of its active binding, else what that binding's session says.
 * A request that ran on another binding says nothing of it: after a move it's the source's model, not this one.
 */
export function settingsIn(snapshot: Pick<LiveSnapshot, "requests"> & { session: Pick<LiveSnapshot["session"], "settings">; control?: Pick<NonNullable<LiveSnapshot["control"]>, "activeBindingId" | "bindings"> }): SessionSettings | undefined {
  const active = snapshot.control?.activeBindingId
  const here = (request: LiveRequest) => !active || (request.nativeRun?.bindingId ?? request.targetBindingId ?? active) === active
  const chosen = snapshot.requests.filter((request) => request.tuning?.model && here(request)).at(-1)?.tuning
  const binding = snapshot.control?.bindings.find((candidate) => candidate.id === active)
  return chosen ?? snapshot.session.settings ?? binding?.tuning
}

function queuedLead(record: string): z.infer<typeof QueuedLeadSchema> | undefined {
  try {
    return QueuedLeadSchema.parse(JSON.parse(record))
  } catch {
    return undefined
  }
}

/** Consecutive reports retaining the same dependency and condition share its first registration, in durable store order. */
function pullWaitReports(reports: Report[], key: string): Report[] {
  const latest = reports.at(-1)
  const current = latest?.status !== "failed" && latest?.waitingOn?.flatMap((item) => waitedPull(item) ?? []).find((pull) => pull.key === key)
  if (!current) return []
  let first = reports.length - 1
  while (first >= 0) {
    const report = reports[first]!
    const retained = report.status !== "failed" && report.waitingOn?.some((item) => {
      const pull = waitedPull(item)
      return pull?.key === key && pull.until === current.until
    })
    if (!retained) break
    first -= 1
  }
  return reports.slice(first + 1)
}

/** A pull request a report waits on, by repository and number; undefined for another kind or an invalid reference. */
/** A listed Fin waiting on its Apex: a question or action open, blocked, or ended with a decision. */
function needsApex(strip: AgentStrip): boolean {
  const { state } = strip
  return Boolean(strip.pendingQuestions || strip.pendingActions || strip.custodyActions || strip.owes) || state.kind === "blocked" || (state.kind === "ended" && state.decision !== undefined)
}

/** A report's mark (`ReportMark`): what's kept of it once it's read. */
function reportMark(report: Report): ReportMark {
  return { at: report.at, status: report.status, ...(report.handoff && { handoff: report.handoff }), ...(report.awaits && { awaits: report.awaits }), ...(report.answers && { answers: report.answers }) }
}

/** What a listed Fin's change mark reads of its row (`FinChanges`). */
function stripChange(strip: AgentStrip): ChangeFacts {
  return { state: strip.state, unconfirmed: strip.unconfirmed, ...(strip.report && { report: { status: strip.report.status, at: strip.report.at } }), ...(strip.openPRs && { pulls: strip.openPRs }), questions: strip.pendingQuestions ?? 0, actions: strip.pendingActions ?? 0, owes: strip.owes ?? 0 }
}

/**
 * Whether a Fin's reports since it took its Apex's question `request` at `at` answer it: any but progress, or progress
 * that hands work on, waits on someone else, or names it in `answers` (`docs/delivery-queue.md` rule 17).
 */
function answeredBy(reports: readonly ReportMark[], request: string, at: number): boolean {
  return reports.some((report) => report.at >= at && (report.status !== "progress" || report.handoff || report.awaits || report.answers?.includes(request)))
}

/**
 * How many of a Fin's turns its model answered since it took a message (`taken`): the turn it went in and those after,
 * each `completed`. One a limit, a failure or a stop cut owes nothing it couldn't answer, so it doesn't count toward a
 * reminder or its Apex's line.
 */
export function answeredTurns(requests: readonly LiveRequest[], taken: { at: number; into: string }): number {
  return requests.filter((each) => each.status === "completed" && (each.id === taken.into || (each.dispatchedAt ?? -1) >= taken.at)).length
}

/**
 * When a Fin's harness took `request`, and the turn it went in: its own turn once handed over, the turn it was folded into
 * (`joinedInto`) once that was, or the running turn a steer of it reached (`steer-queued`, accepted). Undefined while
 * it hasn't been taken.
 */
function takenAs(request: LiveRequest, requests: readonly LiveRequest[], actions: readonly LiveAction[]): { at: number; into: string } | undefined {
  if (request.status === "canceled") {
    if (request.joinedInto !== undefined) {
      const carrier = requests.find((each) => each.id === request.joinedInto)
      return carrier && handedOver(carrier) ? { at: carrier.dispatchedAt ?? carrier.createdAt ?? 0, into: carrier.id } : undefined
    }
    const steer = actions.find((action) => action.input.kind === "steer-queued" && action.input.queuedRequestId === request.id && action.state.kind === "accepted")
    return steer?.input.kind === "steer-queued" ? { at: steer.createdAt, into: steer.input.requestId } : undefined
  }
  return handedOver(request) ? { at: request.dispatchedAt ?? request.createdAt ?? 0, into: request.id } : undefined
}

function unconfirmedDelivery(name: string): Delivered {
  return { delivery: "queued", continuity: "uncertain", hears: `Delivery to ${name} is unconfirmed. Check its report. Mako will not send it again.` }
}

/** The message a request ID went as: the one it was folded into when it went (`LiveRequest.joined`), else its own. */
function sentAs(requests: readonly LiveRequest[], id: string): LiveRequest | undefined {
  return requests.find((request) => request.joined?.some((joined) => joined.id === id)) ?? requests.find((request) => request.id === id)
}

function waitedPull(item: WaitingOn): { key: string; repository?: string; number: number; until?: PullWaitUntil } | undefined {
  if (item.kind !== "pull-request") return undefined
  const ref = pullRef(item.ref)
  const repository = item.repository ?? ref?.repository
  const number = item.number ?? ref?.number
  if (number === undefined) return undefined
  return { key: pullKey({ number, ...(repository && { repository }) }), ...(repository && { repository }), number, ...(item.until && { until: item.until }) }
}

function waitingItem(item: WaitingOn): WaitingOn {
  if (item.kind === "other") return { kind: "other", text: item.text.slice(0, 200) }
  if (item.kind === "person") return { kind: "person", what: item.what.slice(0, 200) }
  const ref = item.ref.slice(0, 400)
  const pull = pullRef(ref)
  return { kind: "pull-request", ref, ...(pull?.repository && { repository: pull.repository }), ...(pull && { number: pull.number }), ...(item.until && { until: item.until }) }
}

function waitedReport(report: Report): WaitedReport {
  return { status: report.status, ...(report.unfinished && { unfinished: true as const }), summary: report.summary, ...(report.artifacts?.length && { artifacts: report.artifacts }), ...(report.question && { question: report.question }), ...(report.decides && { decides: report.decides }) }
}

/** Who answers a Fin's ask: its Apex, within its access, or the person, whose ask it is. */
type Answerer = { kind: "apex"; apex: Apex } | { kind: "person"; selected?: string }

/** The tiers a harness's modes run on, in words: "full", "ask, edits, full". */
function offered(modes: readonly LiveSessionMode[] | undefined): string {
  return (modes ?? []).flatMap((mode) => mode.access ? [mode.access] : []).join(", ")
}

/** The report that tells an Apex its Fin's ask `line` is the person's too. */
function personsId(child: string, line: string): string {
  return `report:${child}:to-person:${namedUuid(line)}`
}

/** A wait in words: "a minute", "2 minutes", "30 seconds". */
function waitWords(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000)
    return minutes === 1 ? "a minute" : `${minutes} minutes`
  }
  const seconds = Math.max(1, Math.round(ms / 1000))
  return seconds === 1 ? "a second" : `${seconds} seconds`
}

/** How an Apex answers a cut turn's question (`reportCut`); any other words go to the Fin as its next message. */
const CUT_CONTINUE = "Continue"
const CUT_STOP = "Stop"
const CUT_OPTIONS = [
  { label: CUT_CONTINUE, detail: "Mako continues its turn where it was cut, telling it what moved in its checkout and on its branch since." },
  { label: CUT_STOP, detail: "It pauses, its Thread and work kept; a message resumes it." },
] as const

/** The question a cut turn, or a followed run's unexplained end (`run:<startedAt>`), is to its Apex: one per cut. */
function cutReportId(child: string, cut: string): string {
  return `report:${child}:cut:${cut}`
}

/** Whether Mako's continuation of the cut turn `cut` is still on its way: a reconnect not yet committed or failed (`unsettled`). */
function continuationUnsettled(snapshot: Pick<LiveSnapshot, "control">, cut: string): boolean {
  return snapshot.control?.transfers.some((transfer) => transfer.continues?.requestId === cut && unsettled(transfer)) ?? false
}

/** The cut a cut turn's question names, from its id: a request, or `run:<startedAt>`. */
function cutOf(child: string, reportId: string): string | undefined {
  const prefix = `report:${child}:cut:`
  return reportId.startsWith(prefix) ? reportId.slice(prefix.length) : undefined
}

/** The report that leaves an ask to the person, one per ask. */
function passedId(child: string, ask: string): string {
  return `report:${child}:person:${namedUuid(ask)}`
}

function sameWords(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/** What only the person answers, whatever its Apex's access: a proposal approved where it's shown, a value they type. */
function personOnly(ask: FinAsk | undefined): boolean {
  return Boolean(ask?.review || ask?.provide)
}

/** A line ended as a sentence, so another can follow it: "Approve: npm test" becomes "Approve: npm test." */
function closed(line: string): string {
  const trimmed = line.trimEnd()
  return /[.?!:]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/**
 * Why an ask is the person's, said to them in a plain sentence after its line: "Only you can approve this." for what no
 * Apex gives, else whose it would have been and why it isn't ("It's yours to answer, since the Thread that started it
 * isn't on full access."). It once read "(yours to answer: only the person gives it)", which the person found clumsy.
 */
function theirsLine(ask: FinAsk | undefined, why: string): string {
  if (personOnly(ask)) return ask?.review ? "Only you can approve this." : "Only you can provide this."
  return `It's yours to answer, since ${why}.`
}

/** A harness's ask as a Fin's: an approval's options, or its one open question's. */
function nativeAsk(pending: PendingAsk): FinAsk {
  const options = pending.kind === "approval"
    ? pending.options.map((option) => ({ label: option.name.slice(0, 200) }))
    : pending.questions.length === 1
      ? pending.questions[0]!.options.map((option) => ({ label: option.label.slice(0, 200), ...(option.description && { detail: option.description.slice(0, 600) }) }))
      : []
  return { kind: pending.kind, id: pending.request, ...(options.length && { options: options.filter((option) => option.label).slice(0, ASK_OPTIONS) }), ...(pending.named && { named: true as const }), ...(pending.review && { review: pending.review }), ...(pending.provide && { provide: pending.provide }) }
}

/**
 * An answer as its harness takes it: an approval's option (one named by its
 * label, else its allow-once or refuse-once by `allow`), or the one open
 * question's answer, an option's value when it names one.
 */
function permissionAnswer(pending: PendingAsk, input: Pick<AgentsAnswerInput, "answer" | "allow">): LivePermissionResponse | AgentRefused {
  const words = input.answer?.trim()
  if (pending.kind === "approval") {
    const named = words ? pending.options.find((option) => sameWords(option.name, words)) : undefined
    const by = (kind: "allow" | "reject") => pending.options.find((option) => option.kind === `${kind}_once`) ?? pending.options.find((option) => option.kind?.startsWith(kind))
    const option = named ?? (input.allow === undefined ? undefined : by(input.allow ? "allow" : "reject"))
    if (!option) return { refused: "conflict", why: `It asks for an approval: say allow: true or false, or name one of its options: ${pending.options.map((each) => each.name).join(", ")}.` }
    const feedback = !named && input.allow === false && words && pending.feedbackOption === option.optionId ? words : undefined
    return { kind: "choice", optionId: option.optionId, ...(feedback && { feedback }) }
  }
  if (pending.questions.length !== 1)
    return { refused: "conflict", why: `It asks ${pending.questions.length} questions at once, which only its Thread answers: leave them to the person with person: true.` }
  const question = pending.questions[0]!
  if (!words) return { refused: "conflict", why: "Its question needs an answer: one of its options by its label, or your own words." }
  const picked = question.options.find((option) => sameWords(option.label, words))
  if (!picked && question.options.length && !question.allowOther)
    return { refused: "conflict", why: `Its question takes one of its options: ${question.options.map((option) => option.label).join(", ")}.` }
  return { kind: "answers", answers: { [question.id]: [picked ? picked.value ?? picked.label : words] } }
}

function unknownFin(ref: string): AgentRefused {
  return { refused: "unknown-child", why: `No ${FIN_WORD} of this Thread is named ${ref}. agents_list shows them.` }
}

/**
 * Why a notice isn't in a form this host takes from this caller, in words for the log; undefined when it is. `account`
 * is the Thread the account itself acts on in the call (`accountCall`): only its delivery says `from`, and its
 * delivery says nothing else.
 */
function noticeFormAmiss(input: AgentsNoticeCall, account: string | undefined): string | undefined {
  if (!input.from) {
    if (account !== undefined) return "the account delivers a notice that says who sent it"
    return input.op === undefined ? "a notice names its start, or who sent it" : undefined
  }
  if (account === undefined) return "only the account says who sent a notice"
  if (input.op !== undefined) return "a delivered notice names no op"
  if (account !== input.parent.thread) return "the account acted on another Thread than the notice's Apex's"
  if (!TreeNoticeDeliverySchema.safeParse(input).success) return "it isn't a delivery as the account makes one"
  if (input.from.place.kind === "cloud" && !input.from.op) return "a cloud delivery needs its original start"
  return undefined
}

/**
 * Why a notice the account delivered isn't the Fin's own, in words for the log; undefined when it is. `edge` is the
 * one the account's start names (`from.op`), or the child's for a device's notice with no start on record. It must be
 * a Fin this device placed, the very child the notice and its report name, under the notice's own ID, of the Apex the
 * notice names, and sent from where this device put it: the cloud Thread, or the device.
 */
function deliveredAmiss(edge: ThreadParent, input: AgentsNoticeCall, from: AgentsNoticeFrom): string | undefined {
  if (!edge.placed) return "that start's Fin wasn't placed elsewhere by this device"
  if (edge.child !== input.child || input.report.child !== input.child) return "that start made another Fin"
  if (input.id !== `notice:${edge.child}:${input.report.id}`) return "its ID isn't that report's of that Fin"
  if (edge.parent !== input.parent.thread || edge.parentSession !== input.parent.session) return "that Fin has another Apex"
  const target = edge.placed.target
  const there = target.kind === "cloud" ? from.place.kind === "cloud" && from.place.thread === target.thread : from.place.kind === "device" && from.place.device === target.device
  return there ? undefined : "it was sent from another place than the Fin's"
}

/** A Fin as another Fin of its Apex reads it: the person's words to it directly stay its own. */
function shiverMate(fin: FrontDoorChild): ShiverMate {
  return { name: fin.name, harness: fin.harness, state: fin.state, topic: fin.topic, ...(fin.branch && { branch: fin.branch }), ...(fin.report && { report: fin.report }), ...(fin.idleFor !== undefined && { idleFor: fin.idleFor }), ...(fin.openPRs && { openPRs: fin.openPRs }) }
}

/** Words on one line of a note: the first sentence, cut at `max` characters. */
/**
 * The line a message from its Apex carries to a Fin whose questions it closes (`Agents.send`): which, and that one this
 * doesn't settle is asked again. Words for the agent only.
 */
function closesNote(reports: readonly Report[]): string {
  const asked = reports.map((report) => `"${noteLine(report.question ?? "", 200)}"`).join("; ")
  const one = reports.length === 1
  return `[mako] This message closes your open question${one ? "" : "s"} ${asked}. If it doesn't settle ${one ? "it" : "one"} and you still need an answer, ask again with agents_report.`
}

/** A target is already bounded by the report schema. Shortening it could point at a different revision. */
function actionReference(value: string): string {
  return /\s/.test(value) ? JSON.stringify(value) : value
}

function noteLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(flat)?.[1] ?? flat
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence
}

function entryLine(entry: Entry): string {
  if (entry.type === "user") return `user: ${entry.text}`
  if (entry.type === "text") return `agent: ${entry.text}`
  if (entry.type === "tool") return `tool: ${entry.title ?? entry.name}`
  return ""
}

/** The title a message from `sender` is headed with: its Thread's, its conversation's, or its ID. */
function senderTitleOf(store: ThreadStore, live: Live, sender: Apex): string {
  return store.thread(ThreadIdSchema.parse(sender.thread))?.title ?? (sender.conversation && live.session(sender.conversation)?.title) ?? `Thread ${sender.thread}`
}

/**
 * An ask's deadline from what the sender wrote: an ISO time, or a span from now (`2h`, `30m`, `1d`). Undefined when it
 * named none (the recipient reads the default, `APEX_ASK_BY_MS`); `invalid` for one that isn't either, is past, or is
 * further than `APEX_ASK_BY_MAX_MS`.
 */
function askBy(by: string | undefined, now: number): number | undefined | "invalid" {
  if (by === undefined || !by.trim()) return undefined
  const span = /^\s*(\d+(?:\.\d+)?)\s*(m|min|h|d)\s*$/i.exec(by)
  const unit = span ? SPAN_MS.get(span[2]!.toLowerCase()) : undefined
  const at = span && unit !== undefined ? now + Number(span[1]) * unit : Date.parse(by)
  if (!Number.isFinite(at) || at <= now || at - now > APEX_ASK_BY_MAX_MS) return "invalid"
  return Math.round(at)
}

/** A span's unit, as an ask's `by` writes it. */
const SPAN_MS = new Map([["m", 60_000], ["min", 60_000], ["h", 3_600_000], ["d", 86_400_000]])

/** The message a send follows, as the chain reads it: its sender and its chain (a chain of its own for one from before kinds). */
function causeOf(cause: ApexMessage): Pick<ApexMail, "chain" | "from"> {
  return { chain: cause.mail?.chain ?? { root: cause.mail?.id ?? cause.request, hop: 0, path: [] }, from: { session: cause.sender.session, thread: cause.sender.thread, name: cause.mail?.from.name ?? cause.label.slice(0, 60) } }
}

/**
 * The guardrails a send meets before it goes, here or through the account: a task past `APEX_MAIL_HOPS` Apexes, and a
 * handoff back to one it came from. The account holds the same rules (`admitApexMail`); saying them here first means
 * a message kept for a later post is never refused after its sender was told it went.
 */
function chainGuard(kind: ApexMailKind, chain: ApexMailChain, target: string | undefined, name: string, nameOf: (session: string) => string): AgentRefused | undefined {
  if ((kind === "ask" || kind === "handoff") && chain.hop >= APEX_MAIL_HOPS)
    return { refused: "loop", why: mailRefusedWords("loop", name, undefined, chain.path.map(nameOf)) }
  if (kind === "handoff" && target !== undefined && chain.path.includes(target)) return { refused: "handback", why: mailRefusedWords("handback", name, undefined, []) }
  return undefined
}

/** The line under a local message's header saying its kind, when it's more than an ask. */
function kindNote(kind: ApexMailKind, task: string | undefined, by: number | undefined, now: number): string {
  const due = by !== undefined ? ` It's needed within ${Math.max(1, Math.round((by - now) / 60_000))} min.` : ""
  if (kind === "handoff") return `\n[mako · It hands you a task${task ? ` (${task})` : ""}: it's yours if your description covers it; do it or start a Fin for it, and say in your reply what you'll do. If it isn't yours, say so and why: handing it back is the person's call.]`
  if (kind === "answer") return "\n[mako · This answers what you asked. Don't reply to it.]"
  return due ? `\n[mako ·${due}]` : ""
}

/** The refusal kind an agent reads for the account's reason. */
function mailRefusal(reason: ApexMailRefusal): AgentRefused["refused"] {
  switch (reason) {
    case "rate":
    case "asks":
    case "full": return "rate-limited"
    case "loop": return "loop"
    case "handback": return "handback"
    case "gone": return "unknown-apex"
    case "forbidden": return "access"
    case "team": return "unsupported"
    case "conflict":
    case "invalid":
    case "too-large": return "conflict"
  }
}

/**
 * What an Apex handles as its peers read it: its description's first line, and the lines that say what it covers and
 * what it doesn't, each as written; anything else it says goes with the line, so nothing the person wrote is lost.
 */
function peerLines(description: string | undefined): Pick<OtherApex, "line" | "covers" | "not"> {
  const parts = descriptionParts(description)
  if (!parts) return {}
  const rest = (parts.more ?? "").split("\n").map((line) => line.trim()).filter(Boolean)
  const after = (label: RegExp) => rest.filter((line) => label.test(line)).map((line) => line.replace(label, "").trim()).join(" ")
  const covers = after(/^covers:\s*/i)
  const not = after(/^not:\s*/i)
  const said = rest.filter((line) => !/^(covers|not):/i.test(line)).join(" ")
  return { line: said ? `${parts.line} ${said}` : parts.line, ...(covers && { covers }), ...(not && { not }) }
}

/** Whether a Fin reports to its Apex through the account, wherever the Apex runs: one in the cloud, or one elsewhere the account keeps a record of. */
function reportsThroughAccount(edge: ThreadParent): boolean {
  return edge.placed !== undefined && (edge.placed.target.kind === "cloud" || edge.placed.recorded === true)
}

/** Why the cloud takes no Fin now, as a placement's facts say it (`CloudFinLimits.unavailable`). */
const CLOUD_CLOSED = {
  "no-cloud": "this account has no cloud plan",
  policy: "closed to Fins by the account",
  usage: "today's cloud spend is used up",
  price: "no price for a Fin there yet",
  unresolved: "its room couldn't be read",
  unavailable: "its room couldn't be read",
} as const

/** A start as its caller asked it, without the reason only Mako fills in. */
/** A Thread's places from a limit as `placesFor` reads them: each with its words, its target and its way back. */
interface HeldPlaces {
  harness: string
  label: string
  from?: FallbackAccount
  until?: number
  /** The limit `from` is out on ("5-hour limit"), where its reading or cooldown names it. */
  window?: string
  places: { step: FallbackStep; label: string; words: MovedWords; back: FinBack; target(): Promise<ThreadTarget> }[]
}

/** The places as the wire says them (`LimitPlaces`). */
function placesWords(found: HeldPlaces): LimitPlaces {
  return {
    harness: found.harness, ...(found.from && { from: found.from.label }), ...(found.until !== undefined && { until: found.until }), ...(found.window && { window: found.window }),
    places: found.places.map(({ step, label }) => ({ place: stepKey(step), label, why: step.why, harness: step.harness, ...(step.why === "account" && { account: step.account }) })),
  }
}

/** A click at a limit in the Thread's words: "Continued on work@example.com" and who chose it, and why (`movedWords`). */
function switchedWords(move: FinMove, label: (harness: string) => string, now: number): MovedWords {
  return movedWords(move, label, now)
}

/** What "Back to …" names: the account it left on its harness, or the harness it left. */
function backWords(step: FallbackStep, harness: string, from: FallbackAccount | undefined, label: (harness: string) => string): string {
  if (!from || step.why === "harness") return label(harness)
  return step.why === "account" ? from.label : `${label(harness)} (${from.label})`
}

function withoutPlacedBecause(input: AgentsStartInput): AgentsStartInput {
  if (input.placedBecause === undefined) return input
  const asked = { ...input }
  delete asked.placedBecause
  return asked
}
