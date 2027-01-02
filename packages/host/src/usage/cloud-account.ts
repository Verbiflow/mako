import { gatewayHostCalls } from "../contracts/gateway-host-calls.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import { projectApexPath, ProjectApexRequestSchema, ProjectApexReplySchema, type ProjectApexRequest } from "@mako/protocol/project-apex"
import { projectAccountPath, ProjectReplySchema, type ProjectExchange } from "@mako/protocol/project-exchange"
import { notebookPath, NotebookAnswerSchema, type NotebookChange } from "@mako/protocol/automation-notebooks"
import { DisplayWatches } from "./display-watches.js"
import { deviceSignInsPath, DeviceSignInsReadSchema, type DeviceSignInsRead, type DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import { RETAINED_HISTORY_PATH, RetainedAnswerSchema, type RetainedRequest } from "@mako/protocol/retained-history"
import { DESKTOP_GIT_READ, DESKTOP_PROJECT_READ, DesktopGitReadSchema, DesktopProjectRequestSchema } from "@mako/protocol/desktop-git"
import { desktopGitRead, type DesktopGitInput, type DesktopGitSigner } from "./desktop-git.js"
import { THREAD_INDEX_PATH, THREAD_INDEX_SEARCH_PATH, ThreadIndexQuerySchema, ThreadIndexReceiptSchema, ThreadIndexResultsSchema, ThreadIndexWriteSchema, type ThreadIndexQuery, type ThreadIndexReceipt, type ThreadIndexResults, type ThreadIndexWrite } from "@mako/protocol/thread-index"
import { HISTORY_COMPLETE_HEADER, HISTORY_DESKTOP_HEADER, HISTORY_DESKTOP_PATH, ArchiveResultsSchema, type ArchiveQuery, SESSION_HISTORY_PATH, HistoryReceiptSchema, HistoryResultsSchema, type HistoryHeads, type HistoryReceipt, type HistoryQuery, type HistoryResults, type HistoryWrite } from "@mako/protocol/session-history"
import { WakeFactsSchema, type WakeFacts } from "@mako/protocol/wake"
import { API_RUN_BOUND_PATH, API_RUN_HANDED_PATH, API_RUN_LOG_GENERATION, ApiRunBoundAnswerSchema, ApiRunBoundAskSchema, ApiRunHandedAnswerSchema, ApiRunHandedSchema, type ApiRunBoundAnswer, type ApiRunBoundAsk, type ApiRunHanded, type ApiRunHandedAnswer } from "@mako/protocol/device-runs"
import { DEVICE_TRUST_PATH, DeviceTrustSchema, TrustPostAnswerSchema, type DeviceTrust, type TrustPostAnswer } from "@mako/protocol/device-trust"
import { SETUP_BUILD_PATHS, SetupLogSchema, SetupStatusSchema, type SetupRepository, type SetupStatus } from "@mako/protocol/setup-builds"
import { LAND_LEASE_PATH, LandLeaseAnswerSchema, LandLeaseAskSchema, type LandLeaseAnswer, type LandLeaseAsk } from "@mako/protocol/land-lease"
import { type ExternalClaim, type ExternalDecision, AccountPullsSchema, AUTOMATIONS_PATH, AUTOMATIONS_RUNS_VERSION, CloudClaimSchema, CloudHookSchema, CloudRunSchema, PullClaimAnswerSchema, PULLS_PATH, StandingSwitchesSchema, StandingSwitchSchema, SWITCHES_PATH, type AutomationSwitch, type StandingSwitch, type AccountPull, type PullClaimAnswer, type CloudAutomation, type CloudClaim, type CloudHook, type CloudRun, type PullClaim, type ReportedPull } from "@mako/protocol/automations-cloud"
import { ACCOUNT_USAGE_PATH, AccountUsageAnswerSchema, type AccountUsageAnswer } from "@mako/protocol/account-usage"
import type { UsageDestination } from "./account-digest.js"
import { keepAwakePath, MACHINE_TIME_PATH, MachineTimeSchema, threadDesktopPath, ThreadDesktopSchema, threadMachinePath, ThreadMachineSchema, type KeepAwakeRequest, type MachineTime, type ThreadDesktop, type ThreadMachine } from "@mako/protocol/machine-time"
import { CLOUD_FIN_START_PATH, CLOUD_FINS_PATH, CloudFinAnswerSchema, type CloudFinPlace, CloudFinPlacedSchema, CloudFinStatusSchema, type CloudFinStart, type CloudFinStatus } from "@mako/protocol/cloud-fins"
import { APEX_MAIL_PATH, ApexMailAnswerSchema, type ApexMailAnswer } from "@mako/protocol/apex-mail"
import { TREE_EVIDENCE_PATH, TreeEvidenceAskSchema, TreeEvidenceSchema, type TreeEvidenceAsk, TREE_EDGES_PATH, TREE_NOTICES_PATH, TreeEdgeAnswerSchema, TreeEdgeAskSchema, TreeNoticeAnswerSchema, type TreeEdgeAnswer, type TreeEdgeAsk, type TreeNoticeAnswer } from "@mako/protocol/tree-notices"
import { SOURCE_PROJECT_PATH, SourceProjectReceiptSchema, type SourceProjectCommand } from "@mako/protocol/source-project"
import { HistoryBases, OperationLog, type RouteCounts } from "../transport/index.js"
import { namesCloudPlace, sessionsAt } from "../contracts/cloud-folder.js"
import { safeCorrelation } from "../contracts/correlation.js"
import { hostCorrelation } from "../base/host-client.js"
import { LogFold } from "../base/log-fold.js"
import { heavy } from "../base/heavy-packages.js"
import type { ProjectVariableOwner } from "../contracts/project-variables.js"
import { AdmissionRefusedError, CloudRecoveryError, OwnerUnavailableError } from "../contracts/host-connection.js"
import { isRecoveryProblem } from "../contracts/host-operations.js"
import { hostStopping, stoppingSignal } from "../base/host-stopping.js"
import { fileSpan } from "../base/file-span.js"
import { timedByProgress, type AnswerEnd } from "../base/answer-progress.js"
import { X509Certificate, createHash, randomBytes, randomUUID } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { basename, join } from "node:path"
import { AccountEventSchema, accountStream, type AccountEvent } from "@mako/protocol/account-events"
import { ACCESS_CHOICES_PATH, AccessChoicesAnswerSchema, type AccessChoices as AccountAccessChoices, type AccessChoicesAnswer } from "@mako/protocol/access-choices"
import type { PreferencesAccount } from "../contracts/preferences.js"
import { PREFERENCES_PATH, PreferencesAnswerSchema, type Preferences } from "@mako/protocol/preferences"
import { CORRELATION_HEADER } from "@mako/protocol/gateway-http"
import { SessionListingsSchema, type SessionListings } from "@mako/protocol/thread-listing"
import { sameWaiting, WaitingInputSchema, WaitingMessageSchema, type WaitingInput, type WaitingMessage } from "@mako/protocol/waiting"
import type { SessionPublishing } from "./machine-runtime.js"
import { ContinueStateSchema, type ContinueState } from "@mako/protocol/continues"
import { SHARES_PATH, managedShares, ShareListSchema, ManagedShareSchema, OutputListingSchema, OutputShareStartSchema, type ManagedShare, type OutputShareStart, ShareListingSchema, sharePath, type ShareAudience, type ShareListing } from "@mako/protocol/shares"
import { OUTPUTS_PATH, OUTPUT_MAX_BYTES, OUTPUT_HISTORY, OutputSeriesSchema, OutputRevisionSchema, OutputReceiptSchema, type OutputWrite, artifactBlobPath, artifactKeepQuery, ArtifactKeepSchema, ArtifactRecordAnswerSchema, threadArtifactsPath, type ArtifactKeep, type ArtifactManifest, type ArtifactRecordAnswer } from "@mako/protocol/run-artifacts"
import type { ArtifactBlobBody, ArtifactBlobRequest } from "../contracts/artifact-blobs.js"
import { checkpointPolicyPath, CheckpointPolicySchema, DeviceCheckpointAnswerSchema, deviceCheckpointBundlePath, DeviceCheckpointListSchema, deviceCheckpointPath, deviceCheckpointsPath, type DeviceCheckpoint, type DeviceCheckpointAnswer, type DeviceCheckpointList } from "@mako/protocol/device-checkpoints"
import { OwnerAnswerSchema, OwnerAskSchema, QuietAnswerSchema, QuietNoteSchema, type OwnerAnswer, type OwnerAsk, type QuietAnswer, type QuietNote } from "@mako/protocol/handoff"
import { ThreadTakingSchema, type ThreadTaking } from "@mako/protocol/thread-taking"
import { MOVE_ANSWER_WAIT_MS, MoveAnswerSchema, MoveHandOverRequestSchema, MoveHandOverStateSchema, ReturnReleaseRequestSchema, ReturnStateSchema, type MoveAnswer, type MoveCheckpoint, type MoveHandOverRequest, type MoveHandOverState, type ReturnDeparture, type ReturnState } from "@mako/protocol/moves"
import type { RecordsLink } from "@mako/sessions/record-sync"
import type { Agent, Response as CloudResponse } from "undici"
import { z } from "zod"
import { ArtifactSchema, BORROW_PATHS, PROJECTLESS_READER, BorrowAnswerSchema, GrantSchema, type Artifact, LeaseEventSchema, LeaseSchema, SourceAnswerSchema, SourceAskSchema, type BorrowAnswer, type Grant, type Lease, type Progress, type SourceAnswer, type Stream } from "@mako/protocol/borrow"
import type { BorrowSnapshot } from "../contracts/setup.js"
import {
  LIVE_FORM,
  clientEndpointPath,
  type ClientEndpoint,
  type ClientSessionOverSockets,
  type ConnectionCredential,
  type EventFrame,
  ProblemSchema as GatewayProblemSchema,
  type Problem,
  clientSessionOverSockets,
  type RuntimeLink,
  RuntimeRefusedError,
  type Advertisement,
  type GoingQuietReason,
  type RuntimeOptions,
  type ServedRuntime,
  RuntimeThreads,
  type LocalSeqStore,
  type OwedEventStore,
  type Payload,
  type ThreadClaim,
  WireError,
  decodeGatewayClientFrame,
  COPY_WATCH_PARAM, COPY_WATCH_VERSION, encodeClientFrame,
  problemType,
  renewal,
  renewAtMs,
  runtimeLinkOverSocket,
  subprotocols,
  PROBE_ANSWER_MS,
  SILENT_WHILE_WORKING_MS,
  CLOUD_ENTITLEMENT,
  servesDeviceRuntime,
  QUIET_PROJECT_LINK_VERSION,
  QUIET_OTHERS_LINK_VERSION,
  QUIET_PROJECT_FROM_LINK_VERSION,
  TREE_NOTICES_LINK_VERSION,
  APEX_MAIL_LINK_VERSION,
  APEX_TREE_MOVE_LINK_VERSION,
  APEX_CLOUD_CONTROL_LINK_VERSION,
  portTunnelPath,
  measuresPath,
  standsAt,
  connectingWithin,
} from "@mako/protocol"
import {
  CloudBrowserSessionSchema,
  CloudDeviceSchema,
  CloudPersonSchema,
  type CloudAccount,
  type CloudAccountState,
  type CloudBrowserSession,
  type CloudDevice,
  type CloudPerson,
  type CloudSignedOutNotice,
} from "../contracts/cloud-account.js"
import {
  CloudKeptSignInSchema,
  CloudShareOutcomeSchema,
  CloudSharedChainSchema,
  CloudSignInListingSchema,
  CloudAccountListingSchema,
  CloudWantedAccountSchema,
  type CloudAccountListing,
  type CloudWantedAccount,
  type CloudKeptSignIn,
  type CloudShareOutcome,
  type CloudSharedChain,
  type CloudSignIn,
  type CloudSignInChain,
  type CloudSignInHarness,
  type CloudSignInListing,
} from "../contracts/cloud-sign-ins.js"
import type { TakenKey } from "../contracts/cloud-sign-ins.js"
import { accountRulesPath, AccountRulesAnswerSchema, type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { accountHomePath, AccountHomeAnswerSchema, type AccountHome, type AccountHomeAnswer } from "@mako/protocol/account-home"
import type { AccountSkill, AccountSkillList } from "../contracts/account-skills.js"
import { clipReason, CloudRepositorySchema, type CloudRepository, type GitHubAccessAnswer } from "../contracts/cloud-threads.js"
import type { BaseStanding } from "../contracts/cloud-turn-on.js"
import { CloudCarriedFileSchema, type CloudCarriedFile } from "../contracts/cloud-carried-files.js"
import { VARIABLES_PATHS, VariablePutAnswerSchema, VariableRemoveAnswerSchema, VariablesAnswerSchema, VariablesLocalAnswerSchema, VariablesTakenSchema, type VariableListing, type VariablePut, type VariableScope, type VariablesAnswer, type VariablesTaken } from "@mako/protocol/variables"
import { GitHubTokenAnswerSchema, GitHubTokenListingSchema, type GitHubTokenListing } from "../contracts/github-person.js"
import { CLOUD_ACCESS_UNAVAILABLE, CloudAccessAnswerSchema, CloudAccessTestSchema, CloudConnectionInputSchema, CloudConnectionSchema, type CloudAccessAnswer, type CloudAccessTest, type CloudConnection, type CloudConnectionInput } from "../contracts/cloud-access.js"
import { GitHubAuthorshipSchema, type CommitAuthor, type GitHubAuthorship } from "../contracts/github-authorship.js"
import { ApiKeyCreatedSchema, ApiKeyCreateSchema, ApiKeyListSchema, KEYS_PATH, type ApiKey, type ApiKeyCreate, type ApiKeyCreated } from "@mako/protocol/public-api"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { SignInHoldersSchema, type SignInHolders } from "../contracts/sign-in-holders.js"
import type { CloudRoute, DiagnosticEvents } from "../contracts/telemetry.js"
import { CloudHarnessesSchema, type CloudHarnesses } from "../contracts/cloud-harnesses.js"
import { errorMessage } from "../base/error-message.js"
import { SecretLocked, type LegacyFiles, type SecretRecord, type Secrets } from "../base/secrets.js"
import { accountEventClock, type AccountEventClock, type AccountEventCursors, type AccountEventScope } from "./account-event-cursor.js"
import { RequestTraces } from "./request-trace.js"
import { SocketArrivals } from "./socket-arrivals.js"
import { CloudLink, PING_MS, QUIET_HOLD_MS, type CloudLinkAttachment, type CloudLinkEnding, type CloudLinkOptions, type CloudLinkState } from "./cloud-link.js"
import { localWords } from "@mako/protocol/computer-words"
import { answeredFailure, CloudAccountError, FAILURE_WORDS, retryAfterMs, SignedOut } from "./cloud-failure.js"
import { DIRECT_LIVE_FORM, DirectRouteGroup, type DirectRoute, type DirectRouteState } from "@mako/protocol/direct-routes"
import { Agent as HttpsAgent } from "node:https"
import { rootCertificates } from "node:tls"
import type WebSocketClient from "ws"
import { askDirectRoutes } from "../contracts/direct-routes.js"
import { GitHubCloudAccountAnswerSchema, GitHubDevicePollSchema, GitHubDeviceStartSchema, type GitHubCloudAccount, type GitHubDisconnect, type GitHubDisconnectResult, type GitHubDevicePoll, type GitHubDeviceStart } from "../contracts/github-sign-in.js"

/** The account's pull request records, each read on its own so one this build can't read is passed over. */
const OutputHistorySchema = z.lazy(() => z.array(OutputRevisionSchema).max(OUTPUT_HISTORY))
const OutputNumberSchema = z.number().int().positive()
const PullsPageSchema = z.lazy(() => z.object({ pulls: z.array(z.unknown()) }).loose())

/** How long a browser sign-in may take; the cloud's sign-in request lasts as long. */
const SIGN_IN_MS = 10 * 60_000
/**
 * How long a call waits for the cloud's answer to begin (its status and headers) once it went out on a connection.
 * Before that it waits as long as a new connection's handshakes take on the path (`connectingWithin`), never less than
 * this. One deadline from the call's start failed every call that needed a new connection seconds from the cloud: at
 * 3 s each way TCP and TLS take 12 s, and the answer comes 6 s later.
 */
const REQUEST_MS = 15_000
/** The longest a new connection's handshakes are given, past undici's own 10 s, which a 12 s handshake outlasts. */
const CONNECT_MOST_MS = connectingWithin(undefined)
/**
 * How long an answer's body may go without a byte arriving. A body that keeps arriving is read to its end however long
 * it takes, so the account's list of a few hundred Threads reads on a slow link (64 kbit/s, or seconds each way) where
 * one deadline over headers and body failed it every time.
 */
const ANSWER_STALL_MS = 15_000
/**
 * The slowest an answer's body is read at: its time waiting on the network may reach a minute, and as long again as
 * its bytes take at 1 KB a second. A server trickling a byte at a time, each within `ANSWER_STALL_MS`, fails within
 * about a minute. The slowest moving list measured (5,000 rows, 5.8 MB, at 64 kbit/s: about 8 KB a second, 12
 * minutes) earns eight times the time it needs, so no slow link is cut however large its answer. A ceiling from the
 * length the answer gives can't serve: the cloud's edge compresses JSON and then says none.
 */
const ANSWER_SLOWEST = { graceMs: 60_000, bytesPerSecond: 1_000 }
/**
 * What a caller is told of an answer whose body stopped arriving, or that nobody began to read within a stall's time
 * of its headers (`timedByProgress`): as unreachable as no answer, not a refusal, so a caller that asks again on the
 * cloud's return (the account's list) does. What it stalled on stays in the call's line, not in these words.
 */
export const ANSWER_CUT = {
  stalled: () => new CloudAccountError("The Mako cloud's answer stopped arriving.", "unreachable"),
  unread: () => new CloudAccountError("The Mako cloud's answer wasn't read in time.", "unreachable"),
}
const NETWORK_BURST_MS = 200
/** Freshness for background refreshes; the last account reading survives this deadline. */
export const CLOUD_FIN_LIMITS_MS = 30_000
/**
 * A reading from a cloud that says `fins-changed` is read again on that word; past it only this often, since its cents
 * move with time and no word: those of what runs every ten minutes while something runs, the rest every hour, and a
 * new day's at its start.
 */
const FIN_LIMITS_RUNNING_MS = 10 * 60_000
const FIN_LIMITS_IDLE_MS = 60 * 60_000

/**
 * A call that gave up before it went out: its own deadline (a `TimeoutError`), or undici's for a connection that didn't
 * open (`UND_ERR_CONNECT_TIMEOUT`, the same 23 s at the most a round trip is taken to be).
 */
function connectTimedOut(error: Error): boolean {
  return error.name === "TimeoutError" || (error.cause instanceof Error && "code" in error.cause && error.cause.code === "UND_ERR_CONNECT_TIMEOUT")
}

/**
 * An answer whose status is all its caller needs, let go at once: a body nobody reads holds its connection until its
 * answer's unread timer lets it go (`timedByProgress`), and on a slow link the next call would wait for a new one.
 */
function letGo(response: CloudResponse): void {
  void response.body?.cancel().catch(() => undefined)
}

function finAdmission(route: CloudRoute): boolean {
  return route === "cloud.fins.reserve" || route === "cloud.fins.start"
}

/** When a reading is read again: soon from a cloud that doesn't say its changes, otherwise as `FIN_LIMITS_*_MS` say. */
function finLimitsRefreshAt(status: CloudFinStatus, now: number): number {
  if (status.revision === undefined) return now + CLOUD_FIN_LIMITS_MS
  const nextDay = (Math.floor(now / 86_400_000) + 1) * 86_400_000
  return Math.min(now + (status.runningSandboxes > 0 ? FIN_LIMITS_RUNNING_MS : FIN_LIMITS_IDLE_MS), nextDay)
}
/** The slowest upload a move waits for before giving up: 100 KB a second. */
const UPLOAD_BYTES_PER_MS = 100
/**
 * A call to the cloud: JSON in and out, never redirected, bounded in time. `answerMs`: how long its answer may take to
 * begin once it went out on a connection.
 */
type CloudRequest = { method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"; headers: Record<string, string>; body?: string | Readable | ReadableStream<Uint8Array>; duplex?: "half"; redirect: "error"; answerMs: number; reads?: true }

/**
 * A POST's body that only asks, such as a page of history or a search: the call reads and changes nothing, so it can be
 * sent twice, as a GET is (`#fetch`). Sent as POST only because what it asks doesn't fit a URL.
 */
class Question {
  readonly json: JsonValue
  constructor(json: JsonValue) {
    this.json = json
  }
}

/**
 * A file's bytes as a request's body, such as a move's checkpoint: read afresh for each attempt, its length given.
 * `sent`, told how many bytes have gone into the request so far, as they go. `start`: a span of the file from there,
 * such as one part of an artifact, with `headers` of its own.
 */
class FileBody {
  readonly file: string
  readonly bytes: number
  readonly sent: ((bytes: number) => void) | undefined
  /** A span of the file (an artifact's part), read only as the request takes it (`fileSpan`), with headers of its own. */
  readonly span: { start: number; headers: Record<string, string> } | undefined
  constructor(file: string, bytes: number, sent?: (bytes: number) => void, span?: { start: number; headers?: Record<string, string> }) {
    this.file = file
    this.bytes = bytes
    this.sent = sent
    this.span = span && { start: span.start, headers: span.headers ?? {} }
  }
}

/** A file's bytes as they're read into a request, counted to `sent`. */
async function* countedFile(file: string, sent: (bytes: number) => void): AsyncGenerator<Buffer> {
  let total = 0
  for await (const chunk of createReadStream(file)) {
    // SAFETY: a file stream with no encoding yields Buffers.
    const bytes = chunk as Buffer
    total += bytes.length
    sent(total)
    yield bytes
  }
}

/** A call to the cloud slower than this is logged, though it succeeded. */
const SLOW_REQUEST_MS = 2_000
/** The public client a device with no browser signs in as (RFC 8628), which the cloud enrols as a runtime. */
const DEVICE_CLIENT = "mako-runtime"
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
/** RFC 8628 §3.5: a poll answered `slow_down` waits this much longer from then on. */
const SLOW_DOWN_SECONDS = 5
const REMOVED: CloudSignedOutNotice = {
  kind: "removed",
  message: localWords("This Mac was removed from your Mako account. Sign in to connect it again."),
}
const REUSED: CloudSignedOutNotice = {
  kind: "reused",
  message: localWords("This Mac's sign-in was used from somewhere else, so Mako signed it out to keep your account safe. Sign in again, then check Devices for any you don't know."),
}

const ConnectionSchema = z.lazy(() => z.object({ token: z.string().min(1), expiresAt: z.number() }))
/** A number a stream's object may have given out but never kept, which it says in its place (`{"type":"lost"}`). */
const LostEventSchema = z.lazy(() => z.object({ type: z.literal("lost") }).loose())
const EnrollmentSchema = z.object({
  device: CloudDeviceSchema,
  credential: z.string().regex(/^mako_dc_[\w-]{43}$/),
  connection: ConnectionSchema,
  account: CloudPersonSchema,
})
/** `credential`: a successor to this Mac's credential, once it's due to rotate; the old one works until it's used. */
const RefreshSchema = EnrollmentSchema.omit({ credential: true }).extend({ credential: z.string().regex(/^mako_dc_[\w-]{43}$/).optional() })
/** RFC 8628 §3.2: the codes a device shows its person, and how often it may ask whether they confirmed. */
const DeviceAuthorizationSchema = z.lazy(() => z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.url(),
  verification_uri_complete: z.url().optional(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive().optional(),
}))
/** RFC 8628 §3.5's answer once the person confirmed: the refresh token is the device's credential, as a browser sign-in's is. */
const DeviceTokenSchema = z.lazy(() => z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().nonnegative(),
  refresh_token: z.string().regex(/^mako_dc_[\w-]{43}$/),
  device: CloudDeviceSchema,
  account: CloudPersonSchema,
}))
const OAuthErrorSchema = z.lazy(() => z.object({ error: z.string(), error_description: z.string().optional() }))
/** What a device signing in with a code shows its person, who confirms it on another device. */
export type DeviceCode = {
  code: string
  /** Where to confirm it; `verificationUriComplete` carries the code, so opening it is enough. */
  verificationUri: string
  verificationUriComplete: string
  expiresAt: string
}
const DevicesSchema = z.lazy(() => z.object({ devices: z.array(CloudDeviceSchema), current: z.string() }))
/** A page of the account's runs, each read alone (`CloudRunSchema`) so one this build can't read isn't the page's end. */
const RunsPageSchema = z.lazy(() => z.object({ runs: z.array(z.unknown()).max(5000), next: z.number().int().nonnegative() }))
/** What the account says of its registrations: only why one no longer fires (a GitHub trigger whose access went) is read here. */
const AutomationIssuesSchema = z.lazy(() => z.object({ automations: z.array(z.object({ project: z.string(), id: z.string(), issue: z.string().max(1000).optional() }).loose()).max(1000) }).loose())
/** Where on GitHub its person gives the cloud access to a repository: a GitHub page, or nothing. */
const InstallSchema = z.url({ protocol: /^https$/, hostname: /^github\.com$/ }).optional().catch(undefined)
/** Read leniently: a state this build doesn't know reads as the cloud not saying. */
const BaseStandingSchema = z.lazy(() => z.union([
  z.object({ state: z.literal("ready"), madeAt: z.string() }),
  z.object({ state: z.literal("making"), since: z.string() }),
  z.object({ state: z.literal("waiting"), message: z.string().optional(), retryAt: z.string().optional(), reason: z.literal("no-access").optional().catch(undefined), install: InstallSchema }),
  z.object({ state: z.literal("failed"), message: z.string(), reason: z.literal("no-access").optional().catch(undefined), install: InstallSchema }),
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("unknown") }),
]).catch({ state: "unknown" as const }))
const BaseStandingsSchema = z.lazy(() => z.object({ bases: z.array(z.object({ repository: CloudRepositorySchema, standing: BaseStandingSchema })) }))
/** What the account says of a Session's waiting messages after a change to one. */
const WaitingAnswerSchema = z.lazy(() => z.object({ messages: z.array(WaitingMessageSchema) }))
/**
 * The account's answers that refuse a claim on a waiting message: this Mac doesn't own its Session (403), it's on its
 * way to the cloud (409), or the message isn't waiting any more (409, from accounts that say so; 404 from none yet).
 */
const WAITING_REFUSALS = [403, 404, 409]
/**
 * The account's answer to this Mac's claim on a message that waited for one of its Sessions: granted, it's this Mac's to
 * run, once; refused, it never runs here.
 */
export type WaitingClaim = { granted: true } | { granted: false; status: number; why: string }
const BrowserSessionsSchema = z.lazy(() => z.object({ sessions: z.array(CloudBrowserSessionSchema) }))
const EndedSchema = z.lazy(() => z.object({ ended: z.number().int().nonnegative() }))
/**
 * What the cloud answers a Thread made or made again with; only whether its machine is ready is read.
 * `ended`: a Thread standing by that the cloud ended unused; the device stands by with a new one.
 */
const CreatedThreadSchema = z.lazy(() => z.object({ ready: z.boolean().optional(), ended: z.boolean().optional() }).loose())
const ProblemSchema = z.lazy(() => z.object({ title: z.string(), detail: z.string().optional() }).partial())

/** Every frame is text; a binary message isn't one. */
const TextSchema = z.string()

const StoredSchema = z.lazy(() => z.object({
  version: z.literal(1),
  /** The cloud it was issued by; another cloud's credential is never sent anywhere. */
  cloud: z.string(),
  credential: z.string(),
  device: CloudDeviceSchema,
  account: CloudPersonSchema,
  /** The last event of the account's stream this device heard; it follows on from there when it connects again. */
  seen: z.number().int().nonnegative().optional(),
}))
type Stored = z.infer<typeof StoredSchema>

/** A restarted stream keeps its cursor through a token rotation, but never through a different enrollment. */
function eventScope(stored: Stored): AccountEventScope {
  return { cloud: stored.cloud, account: stored.account.id, device: stored.device.id, createdAt: stored.device.createdAt }
}

function hasEventScope(stored: Stored, scope: AccountEventScope): boolean {
  return stored.cloud === scope.cloud && stored.account.id === scope.account && stored.device.id === scope.device && stored.device.createdAt === scope.createdAt
}

/** A sign-out the cloud hasn't heard of yet: the device's credential, kept sealed only to remove the device there. */
const UnfinishedSignOutSchema = z.lazy(() => z.object({ version: z.literal(1), cloud: z.string(), credential: z.string(), device: z.string() }))
type UnfinishedSignOut = z.infer<typeof UnfinishedSignOutSchema>
/** An unfinished sign-out is asked again this often while it lasts, and at every start and wake. */
const SIGN_OUT_RETRY_MS = 60_000
/**
 * The last account event heard is kept at most this long after it's heard, with every other heard meanwhile: a
 * keychain write for each event held each one back from delivery. The stream is said again after the kept one, and an
 * event heard twice changes nothing, so a restart within it only hears a few again.
 */
const SEEN_SAVE_MS = 2_000
/** Old binaries read the inline cursor: one compatibility save per hour, plus clean shutdown. */
const INLINE_SEEN_MS = 60 * 60_000
/** A rollback checkpoint must not turn a contended borrowing lock into a slow quit. */
const QUIT_INLINE_MS = 2_000

/** The record a host's sign-in is kept under; each data root signs in as its own device. */
export function cloudSignInName(dataRoot: string): string {
  const host = basename(dataRoot).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64)
  return `cloud/${host || "host"}`
}

/** Where older builds sealed the sign-in: `cloud-account` in the data root. */
export function cloudLegacyFiles(dataRoot: string): LegacyFiles {
  return {
    path: (kind, name) => (kind === "mako-sign-in" && name === cloudSignInName(dataRoot) ? join(dataRoot, "cloud-account") : null),
    names: async () => [],
  }
}

/**
 * Where this Mac's runtime keeps the numbers and owed events of the API run logs it writes (`RunLogStore`), and which
 * of them it owes anything as it starts, so they go at its first enrolment.
 */
export type RuntimeOutbox = { numbers: LocalSeqStore; owed: OwedEventStore; held(): ThreadClaim[] }

/** A file a lent session made, as its lease lists it (the contract's `Artifact`): by name, hash and size, never contents. */
const BorrowArtifactSchema = ArtifactSchema
export type BorrowArtifact = Artifact

/** How this Mac serves the host to the cloud as a runtime: the host's own dispatcher, behind the protocol. */
export type CloudRuntime = {
  serve(link: RuntimeLink, options: { runtimeId: string; credential: ConnectionCredential; threads: RuntimeThreads; watch?: RuntimeOptions["watch"]; lending?: RuntimeOptions["lending"] }): Promise<ServedRuntime>
}

/** How a cloud Thread is made: ahead of its first message (`prepare`), and the harness that message is for. */
export interface CloudThreadMaking {
  prepare?: boolean
  harness?: string
  /** For a Thread moving from this Mac: its folder here, where its machine clones the repository, so its sessions resume as they are. */
  folder?: string
  /** Kept ready for a Thread of this Mac's that may move: records and checkpoints go to it, and its machine starts only with the move. */
  standby?: boolean
  /**
   * With `standby`: the Thread of this Mac's it stands by for (its local `ThreadId`, as a going-away's note names it), so
   * the account continuing that Thread while this Mac is quiet trusts this cloud Thread, at its own folder and
   * repository, even where the Thread's Sessions list neither (a project folder's main checkout). A gateway before it
   * ignores it.
   */
  standsByFor?: string
  /** A move to one of the person's own machines (its slots) rather than the cloud's: that device's ID. */
  placeOn?: string
  /** Its machine boots with a desktop (`CloudPlacement.desktop`). A gateway before it ignores it. */
  desktop?: true
}

export type CloudAccountOptions = {
  /** `MAKO_CLOUD_URL`: https, or http on this Mac's loopback. */
  url: string | undefined
  /** False: every call to another device goes through the gateway, never a direct route (`MAKO_DIRECT_ROUTES=0`, a fixture desk). */
  direct?: boolean
  /** Counts the time on each route to the account's other devices, and what went over it. */
  routeCounts?: Pick<RouteCounts, "session">
  /** Resolves when the OS listener is unavailable or stops. */
  watchNetwork?: (changed: () => void, signal: AbortSignal) => Promise<void>
  /** Where the device credential is kept: a `mako-sign-in` record, one per data root. */
  secrets: Secrets
  secretName: string
  /** Non-secret stream checkpoints; advancing one never replaces the device credential or its borrowing grant. */
  eventCursors: AccountEventCursors
  /** The owner of cursor persistence deadlines; connection timing stays independent. */
  eventClock?: AccountEventClock
  openExternal: (url: string) => Promise<void>
  /** How this Mac names itself on the account's device list. */
  device: () => Promise<{ name: string; platform: string; appVersion: string }>
  /** A fixture desk reaches nothing beyond this Mac, so it signs in only to a cloud on loopback. */
  fixture?: boolean
  onPreferencesAccount?: (account: PreferencesAccount | undefined) => void
  onFinLimitsChanged?: () => void
  onProjectReadChanged?: () => void
  onChange: (account: CloudAccount) => void
  /** Whether local work is waiting for an authoritative account ownership answer. */
  waitingForAccount?: () => boolean
  log?: (message: string, fields?: Record<string, string | number | boolean>) => void
  /** Every call to the cloud, as its answer begins (or as it fails without one), for error reports. */
  onRequest?: (call: DiagnosticEvents["cloud.request"]) => void
  /** An answer's body that stalled or broke off, after its call was reported (`onRequest`). */
  onAnswer?: (body: DiagnosticEvents["cloud.answer"]) => void
  /**
   * How much faster than the product's own a test's answers' bodies are timed (their stall, and the slowest they're read
   * at): the same clocks, scaled, so a test proves them without waiting a minute. 1 outside tests.
   */
  answerScale?: number
  /** With the cloud entitlement, this Mac is reachable from the cloud as a runtime, `d-<device>`. */
  runtime?: CloudRuntime
  /** Where its runtime's API run logs outlive the link and the process (`RuntimeOutbox`); without it, nothing does. */
  outbox?: RuntimeOutbox
  /** What tells the account's list of this Mac's Sessions over that runtime's link, and relays what's watched. */
  sessions?: SessionPublishing | undefined
  /**
   * What this Mac lends under borrowing's leases: its advertisement (`Advertiser`), said as its runtime's link enrols;
   * what the link says it lends (`RuntimeOptions.lending`); and the enrolment itself, after which it reads its leases.
   */
  lending?: { advertisement(): Advertisement | undefined; frames: NonNullable<RuntimeOptions["lending"]>; enrolled(): void }
  /** A connection down this long shows as offline; a shorter blip isn't shown. For tests. */
  offlineAfterMs?: number
  /** How long a call waits for its answer (`REQUEST_MS`). For tests. */
  requestMs?: number
  /** A certificate the cloud's HTTPS is trusted with besides the system's roots: a test's cloud over TLS. */
  cloudCertificate?: string
  /**
   * False for a command that signs in, reads or signs out and exits (`mako-host join`): no link to the account or as
   * its runtime opens, so it never stands beside a host's own.
   */
  links?: boolean
  /**
   * Something happened to the account's devices (its stream, `account:<id>`): heard live, or on connecting again
   * after it happened. `mine`: about this Mac. A device that joined before this Mac did isn't news to it.
   */
  onAccountEvent?: (heard: { seq: number; at: string; event: AccountEvent; mine: boolean }) => void
  /**
   * The account's stream skipped a number, or said one was lost: what the missing event said is unknown, so what lists
   * the account reads it whole again rather than hold a list that may be wrong.
   */
  onAccountGap?: (gap: { after: number; seq: number; why: "skipped" | "lost" }) => void
  /**
   * The account's link opened, at a start or again after it dropped: what the account said meanwhile follows on its
   * stream, with nothing to say when that's all of it, so what must know the list as it stands reads it whole.
   */
  onAccountLinked?: () => void
  /** The cloud answered the account's link's heartbeat: it's up, and a call that failed may go now. */
  onAccountAnswered?: () => void
  /** This device's runtime is enrolled on a new link: from now its account's other devices' calls reach it again. */
  onRuntimeLinked?: () => void
}

/** What the cloud says of a machine's GitHub access to a repository (`githubAccess`): `install` fixes `not-installed`. */
const GitHubAccessAnswerSchema = z.lazy(() => z.object({
  state: z.enum(["granted", "not-installed", "denied", "no-github", "none"]),
  install: z.string().regex(/^https:\/\/github\.com\//).optional(),
}))

/** The account's skills as a device reads them (`GET …/skills`). */
const SkillListSchema = z.lazy(() => z.object({ skills: z.array(z.object({ name: z.string(), description: z.string(), hash: z.string(), files: z.array(z.object({ path: z.string(), sha256: z.string(), bytes: z.number() })) })), revision: z.number().int() }))

/** The person's GitHub token as a desktop takes it (`POST …/github-token/take`). */
const TakenGitHubTokenSchema = z.lazy(() => z.object({ token: z.string().min(1), login: z.string().min(1) }))


/** A saved key the account gives a desktop to keep (`POST …/sign-ins/:harness/take`): a key account's key alone. */
const TakenKeySchema = z.lazy(() => z.object({
  payload: z.union([
    z.object({ savedApiKey: z.string().min(1).max(4096) }).strict(),
    z.object({ apiKey: z.string().min(1).max(4096), expiresAt: z.string().optional(), email: z.string().optional() }).strict(),
    z.object({ credentials: z.string().min(1).max(16_384) }).strict(),
  ]),
}))

/** The account's switch to move a quiet device's Threads to the cloud by itself (`/v1/handoff/auto-continue`). */
const AutoContinueSchema = z.lazy(() => z.object({ on: z.boolean() }))

/** The account was signed out or switched under a call: no failure of the cloud's (`SignedOut`). */
class Removed extends SignedOut {}

type SignIn = {
  server: Server
  url: string
  startedAt: string
  timer: NodeJS.Timeout
  done: Promise<void>
  /** The first good callback's enrolment; a reloaded tab waits on the same one. */
  enrolment?: Promise<boolean>
}

/** Keep adjacent requests on the same connection without leaving idle discovery running. */
const DIRECT_CALL_IDLE_MS = 10_000
type DirectCalls = {
  session: ClientSessionOverSockets
  connected: boolean
  ready: Promise<boolean>
  resolve: (available: boolean) => void
  users: number
  timer?: ReturnType<typeof setTimeout>
}

/** A token and when to renew it, by this Mac's clock: a skewed clock mustn't make every token look expired. */
type HeldToken = { token: string; renewAt: number }

/**
 * The host's side of a Mako account. A browser sign-in hands this Mac a device credential
 * (RFC 8252: the cloud redirects to a loopback address with a one-time code, bound to this
 * process by PKCE). The credential is kept encrypted and buys a connection token every few
 * minutes; the token opens a WebSocket to the account, renewed in place before it expires
 * (`renew`, `@mako/protocol`). The cloud closes it the moment this device is removed anywhere,
 * and this Mac signs out. With the cloud entitlement, a second link serves this Mac's host to
 * the cloud as its runtime, the same way. Each link comes back by itself (`cloud-link.ts`),
 * and a reconnect over in seconds is never shown.
 */
export class CloudAccounts {
  readonly #requestLines = new LogFold()
  readonly #options: CloudAccountOptions
  readonly #cloud: URL | undefined
  readonly #unavailable: string | undefined
  #finLimitsEpoch = 0
  #finLimitsAttempt: { epoch: number; at: number } | undefined
  /** The revision the account said last, and the epoch of the read asked for it. */
  #finLimitsAsked: { epoch: number; revision: number } | undefined
  #finLimitsPending: { epoch: number; task: Promise<CloudFinStatus | null>; again?: Promise<CloudFinStatus | null> } | undefined
  #finLimits: { account: string; refreshAt: number; status: CloudFinStatus } | undefined
  #state: CloudAccountState = { status: "signed-out" }
  #stored: Stored | undefined
  #enrollment: AccountEventScope | undefined
  /**
   * The enrollment a sign-out under way is removing, from its start until it has forgotten the account: the cloud
   * removes the device on its asking, so an answer that comes for it meanwhile is the sign-out's, not the cloud's.
   */
  #leaving: AccountEventScope | undefined
  /** A wake hint only. Each clone reads its own approval from the service. */
  #projectRead?: { id: string; verified: boolean }
  /** The last event of the account's stream this device heard: kept with `#stored` when it's next written. */
  #seen: number | undefined
  #seenSave: (() => void) | undefined
  #inlineSave: (() => void) | undefined
  readonly #eventClock: AccountEventClock
  #inlineAt: number | undefined
  readonly #inlineStop = new AbortController()
  #persisted: Stored | undefined
  /** Latest normal credential save accepted in memory or on disk, never an older checkpoint snapshot. */
  #checkpointSource: Stored | undefined
  /** Every write of the sign-in to the keychain, one after another, so a later one never lands under an earlier one. */
  #writes: Promise<unknown> = Promise.resolve()
  /**
   * Every sidecar cursor write, one after another. Apart from `#writes`: a keychain write may wait up to 30 s for another
   * host's borrowing lock, and events heard meanwhile are still remembered.
   */
  #cursorWrites: Promise<unknown> = Promise.resolve()
  /** A sign-out the cloud hasn't heard of, held in memory when there's no keychain to keep it in. */
  #unfinished: UnfinishedSignOut | undefined
  #finishing: NodeJS.Timeout | undefined
  #signIn: SignIn | undefined
  /** A sign-in with a code is under way (`join`). */
  #joining = false
  #token: HeldToken | undefined
  #tokenRequest: Promise<string> | undefined
  /**
   * How long the last request that was given a connection token took (a refresh, an enrolment or a code's poll), and
   * when: a round trip to the cloud and what the request cost besides. None once the network changes or the Mac wakes
   * (`#checkLinks`), as a link's own round trip is measured afresh then.
   */
  #tokenTime: { ms: number; at: number } | undefined
  /**
   * When a call to the cloud began whose new connection didn't open within what the path's measure then gave it: every
   * measure taken before is of a path that has since slowed, and times no dial (`dialRoundTrip`). The links themselves
   * are left alone, their own heartbeats watching them, and a measure taken since (a link's next pong) counts.
   */
  #measuresFrom = 0
  /** When the links were last told the path may have changed: a token asked for before then timed the old path. */
  #pathAt = 0
  #networkWatch: AbortController | undefined
  #networkBurst: NodeJS.Timeout | undefined
  #networkQuietUntil = 0
  readonly displays = new DisplayWatches()
  #accountLink: CloudLink | undefined
  #runtimeLink: CloudLink | undefined
  /**
   * The Threads this Mac's runtime runs and what it owes each, across its links: claimed again when a link comes back,
   * which resends what the last one left unacknowledged. Made again at a sign-out, with only the run logs still owed.
   */
  #threads: RuntimeThreads
  /**
   * The link version this Mac's runtime link last agreed with the gateway, kept after the link drops (a Mac going away
   * often has none by then); none before its first enrolment, and again once signed out.
   */
  #agreed: number | undefined
  /** Whether the gateway of that link continues a Thread at a machine's folders (`takesCloudPlace`). */
  #cloudPlace = false
  /** The runtime link this Mac serves on now, and what serves there: where its Sessions are reported. */
  #served: { link: RuntimeLink; served: ServedRuntime } | undefined
  readonly #sessions = new Set<ClientSessionOverSockets>()
  /** The sessions that reach other devices directly where they can, told when one is removed (`removed`). */
  #routes = new DirectRouteGroup()
  readonly #directCalls = new Map<string, DirectCalls>()
  /** The newest pages this device has read of other devices' conversations, which their next pages are packed against. */
  readonly #historyBases = new HistoryBases()
  /**
   * Calls to the cloud go through a pool of this Mac's own, replaced at every wake: Node's timers stop while the Mac
   * sleeps, so a pooled connection the network dropped meanwhile still looks fresh, and a call put on it waits out
   * TCP's retransmissions (seconds) before it's refused and retried on a new one.
   */
  #pool?: Agent
  #freshRefresh = false
  /** How far each call got, for the log line of one that fails or is slow. */
  readonly #traces = new RequestTraces(CORRELATION_HEADER)
  /**
   * What reaches each of this host's cloud connections below its messages, for its links' probes and its gateway
   * sessions' checks (`SocketArrivals`).
   */
  readonly #arrivals = new SocketArrivals()
  #closed = false
  #closing: Promise<void> | undefined
  #ready: Promise<void>

  constructor(options: CloudAccountOptions) {
    this.#options = options
    this.#threads = this.#runtimeThreads()
    this.#eventClock = options.eventClock ?? accountEventClock()
    const parsed = parseCloud(options.url, options.fixture === true)
    this.#cloud = parsed.url
    this.#unavailable = parsed.problem
    if (this.#unavailable) this.#state = { status: "unavailable", message: this.#unavailable }
    this.#ready = this.#cloud ? this.#resume() : Promise.resolve()
  }

  account(): CloudAccount {
    return { cloud: this.#cloud ? this.#cloud.host : null, state: this.#state }
  }

  /** The runtime's Threads as it starts or signs out: none but the API run logs it still owes anything. */
  #runtimeThreads(): RuntimeThreads {
    const outbox = this.#options.outbox
    const log = this.#options.log
    return new RuntimeThreads({
      ...(outbox && { numbers: outbox.numbers, owed: outbox.owed, claims: outbox.held() }),
      ...(log && { log: (message: string, fields: Record<string, string | number | boolean | undefined>) => log(message, Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined))) }),
      onLost: (threadId, count) => log?.("a Thread's events waited too long on this Mac's runtime and were given up", { threadId, count }),
    })
  }

  /**
   * One of an API run's events into its log (`@mako/protocol/device-runs`' `apiRunLog`): held on this runtime from the
   * first, under the generation the account made it with, and sent on the link up now or kept for the next. False
   * where this Mac serves no runtime.
   */
  runLogEmit(log: string, event: Payload, correlationId: string | undefined, compact: Payload | undefined): boolean {
    if (!this.#options.runtime) return false
    if (this.#threads.generation(log) === undefined) this.#threads.assign(log, API_RUN_LOG_GENERATION)
    return this.#threads.emit(log, event, correlationId, compact) !== undefined
  }

  /** Stops claiming an API run's log owed nothing (`RuntimeThreads.release`). */
  runLogRelease(log: string): boolean {
    return this.#threads.release(log)
  }

  /** Settles once a saved sign-in has been read back, so the first answer isn't a false "signed out". */
  async ready(): Promise<CloudAccount> {
    await this.#ready
    return this.account()
  }

  /** Opens the browser at the cloud's sign-in page; a second call while one is open reopens the same page. */
  async signIn(): Promise<CloudAccount> {
    const cloud = this.#require()
    await this.#ready
    if (this.#state.status === "signed-in") return this.account()
    if (this.#joining) throw new CloudAccountError("A sign-in with a code is already under way.")
    if (this.#signIn) {
      await this.#options.openExternal(this.#signIn.url)
      return this.account()
    }
    const verifier = base64url(randomBytes(32))
    const state = base64url(randomBytes(16))
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    // SAFETY: a server listening on a TCP host and port reports an AddressInfo, never a pipe path.
    const { port } = server.address() as AddressInfo
    const device = await this.#options.device()
    const name = device.name.trim().slice(0, 80) || "Mac"
    const page = new URL("/sign-in", cloud)
    page.search = new URLSearchParams({
      redirect_uri: `http://127.0.0.1:${port}/callback`,
      state,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      device_kind: "desktop",
      device_name: name,
      platform: device.platform.slice(0, 40),
      app_version: device.appVersion.slice(0, 40),
    }).toString()
    let finish!: () => void
    const done = new Promise<void>((resolve) => (finish = resolve))
    const startedAt = new Date().toISOString()
    const timer = setTimeout(() => this.#endSignIn({ kind: "timed-out", message: "The sign-in took too long. Try again." }), SIGN_IN_MS)
    const signIn: SignIn = { server, url: page.toString(), startedAt, timer, done }
    this.#signIn = signIn
    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`)
      if (url.pathname !== "/callback" || request.method !== "GET") {
        response.writeHead(404).end()
        return
      }
      const returned = url.searchParams.get("state")
      const code = url.searchParams.get("code")
      const back = (result: "done" | "failed") => {
        const target = new URL("/sign-in/done", cloud)
        if (result === "failed") target.searchParams.set("result", "failed")
        response.writeHead(303, { location: target.toString(), "cache-control": "no-store", connection: "close" }).end()
      }
      // Another tab, or a page guessing the port, can't finish someone else's sign-in.
      if (returned !== state || !code || this.#signIn !== signIn) {
        back("failed")
        return
      }
      signIn.enrolment ??= this.#enroll(code, verifier).then(
        () => {
          this.#endSignIn(undefined, { graceful: true })
          finish()
          return true
        },
        (error) => {
          this.#options.log?.("cloud sign-in didn't finish", { error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) })
          this.#endSignIn({ kind: "failed", message: messageOf(error, "Signing in didn't finish. Try again.") }, { graceful: true })
          finish()
          return false
        }
      )
      void signIn.enrolment.then((ok) => back(ok ? "done" : "failed"))
    })
    this.#set({ status: "signing-in", url: signIn.url, startedAt })
    this.#options.log?.("cloud sign-in started", { port })
    await this.#options.openExternal(signIn.url)
    return this.account()
  }

  /** Resolves when the sign-in in progress ends, however it ends. */
  async waitSignIn(): Promise<CloudAccount> {
    await this.#signIn?.done
    return this.account()
  }

  cancelSignIn(): CloudAccount {
    if (this.#signIn) this.#endSignIn()
    return this.account()
  }

  /**
   * Signs in with a code, for a device with no browser of its own (RFC 8628's device grant, as `mako-runtime`, which
   * the cloud enrols as a runtime): `show` is given the code and where to confirm it, then the cloud is asked at the
   * interval it set, longer each time it says to slow down, until the person confirms, refuses, or the code expires.
   * Confirmed, the device keeps the same sign-in as a browser's: its credential, rotating, and its links. Aborted, it
   * stops asking and stays signed out.
   */
  async join(show: (code: DeviceCode) => void, signal?: AbortSignal): Promise<CloudAccount> {
    const cloud = this.#require()
    await this.#ready
    if (this.#state.status === "signed-in") return this.account()
    if (this.#signIn || this.#joining) throw new CloudAccountError("A sign-in is already under way.")
    this.#joining = true
    try {
      const device = await this.#options.device()
      const asked = await this.#fetch("devices.code", new URL("/oauth/device/code", cloud), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          client_id: DEVICE_CLIENT,
          device_name: device.name.trim().slice(0, 80) || "Device",
          platform: device.platform.slice(0, 40),
          app_version: device.appVersion.slice(0, 40),
        }).toString(),
        redirect: "error",
        answerMs: REQUEST_MS,
      })
      if (!asked.ok) throw new CloudAccountError(await oauthProblem(asked, "The Mako cloud didn't give a sign-in code."))
      const grant = DeviceAuthorizationSchema.parse(await asked.json())
      const deadline = Date.now() + grant.expires_in * 1000
      const shown: DeviceCode = {
        code: grant.user_code,
        verificationUri: grant.verification_uri,
        verificationUriComplete: grant.verification_uri_complete ?? grant.verification_uri,
        expiresAt: new Date(deadline).toISOString(),
      }
      this.#set({ status: "signing-in", url: shown.verificationUriComplete, startedAt: new Date().toISOString(), code: shown.code })
      this.#options.log?.("cloud sign-in with a code started", { expiresIn: grant.expires_in })
      show(shown)
      let interval = grant.interval ?? SLOW_DOWN_SECONDS
      for (;;) {
        await delay(interval * 1000, undefined, { signal: stoppingSignal(signal) })
        if (Date.now() >= deadline) return this.#joinEnded({ kind: "timed-out", message: "The code expired before it was confirmed. Join again for a new one." })
        const asked = performance.now()
        const polled = await this.#fetch("devices.code-token", new URL("/oauth/token", cloud), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({ grant_type: DEVICE_CODE_GRANT, device_code: grant.device_code, client_id: DEVICE_CLIENT }).toString(),
          redirect: "error",
          answerMs: REQUEST_MS,
        }).catch((error: Error) => {
          // The network, or the cloud not answering: the code still stands, so the next poll asks again.
          this.#options.log?.("cloud sign-in code not checked; asking again", { error: errorMessage({ error }) })
          return undefined
        })
        if (!polled) continue
        if (polled.ok) {
          this.#tokenAnswered(asked)
          const token = DeviceTokenSchema.parse(await polled.json())
          await this.#signedIn({
            credential: token.refresh_token,
            device: token.device,
            account: token.account,
            connection: { token: token.access_token, expiresAt: Math.floor(Date.now() / 1000) + token.expires_in },
          })
          return this.account()
        }
        const refusal = OAuthErrorSchema.safeParse(await polled.json().catch(() => undefined))
        const error = refusal.success ? refusal.data.error : undefined
        if (error === "authorization_pending" || polled.status >= 500) continue
        if (error === "slow_down") {
          interval += SLOW_DOWN_SECONDS
          continue
        }
        if (error === "access_denied") return this.#joinEnded({ kind: "failed", message: "The sign-in was refused on the other device." })
        if (error === "expired_token") return this.#joinEnded({ kind: "timed-out", message: "The code expired before it was confirmed. Join again for a new one." })
        return this.#joinEnded({ kind: "failed", message: refusal.data?.error_description ?? "The Mako cloud refused the sign-in." })
      }
    } catch (error) {
      if (this.#state.status === "signing-in") this.#set({ status: "signed-out" })
      throw error
    } finally {
      this.#joining = false
    }
  }

  #joinEnded(notice: CloudSignedOutNotice): CloudAccount {
    this.#options.log?.("cloud sign-in with a code ended", { kind: notice.kind })
    this.#set({ status: "signed-out", notice })
    return this.account()
  }

  /**
   * The account's Sessions as every device lists them, and the account stream's number they were read at: this Mac
   * follows the stream after it, and misses nothing between.
   */
  async sessionListings(): Promise<SessionListings> {
    return this.#answer("sessions.list", await this.#call("sessions.list", "GET", "/v1/sessions"), SessionListingsSchema)
  }

  async retainedHistory(request: RetainedRequest) {
    const response = await this.#call("sessions.retained", "POST", RETAINED_HISTORY_PATH, request, false, [404])
    return response.status === 404 ? undefined : RetainedAnswerSchema.parse(await response.json())
  }

  async archivePage(query: ArchiveQuery) {
    const response = await this.#call("sessions.list", "POST", HISTORY_DESKTOP_PATH, new Question(query), false, [404])
    return response.status === 404 ? undefined : ArchiveResultsSchema.parse(await response.json())
  }

  async historyHeads(check: HistoryHeads) {
    const response = await this.#call("sessions.list", "POST", SESSION_HISTORY_PATH + "/heads", new Question(check), false, [404])
    if (response.status === 404) return
    const complete = response.headers.get(HISTORY_COMPLETE_HEADER)
    return {
      ...HistoryReceiptSchema.parse(await response.json()), desktop: response.headers.get(HISTORY_DESKTOP_HEADER) === "1",
      ...complete !== null && { complete: complete === "1" },
    }
  }

  async publishHistory(page: HistoryWrite): Promise<HistoryReceipt> {
    const response = await this.#call("sessions.list", "PUT", SESSION_HISTORY_PATH, page)
    return HistoryReceiptSchema.parse(await response.json())
  }

  /** This device's Threads for the account's index (`@mako/protocol/thread-index`); undefined from a cloud without it. */
  async publishThreadIndex(page: ThreadIndexWrite): Promise<ThreadIndexReceipt | undefined> {
    const response = await this.#call("sessions.list", "PUT", THREAD_INDEX_PATH, ThreadIndexWriteSchema.parse(page), false, [404])
    return response.status === 404 ? undefined : ThreadIndexReceiptSchema.parse(await response.json())
  }

  /** A page of every device's Threads, newest first, by words or narrowed; undefined from a cloud without the index. */
  async threadIndexPage(query: ThreadIndexQuery): Promise<ThreadIndexResults | undefined> {
    const response = await this.#call("sessions.list", "POST", THREAD_INDEX_SEARCH_PATH, new Question(ThreadIndexQuerySchema.parse(query)), false, [404])
    return response.status === 404 ? undefined : ThreadIndexResultsSchema.parse(await response.json())
  }

  async historyPage(query: HistoryQuery): Promise<HistoryResults | undefined> {
    const response = await this.#call("sessions.list", "POST", SESSION_HISTORY_PATH, new Question(query), false, [404])
    return response.status === 404 ? undefined : HistoryResultsSchema.parse(await response.json())
  }

  /** A message for a Session whose owner is off, kept by the account until its owner takes it (`waiting.ts`). */
  async waitMessage(session: string, id: string, input: WaitingInput): Promise<WaitingMessage[]> {
    const sent = WaitingInputSchema.parse(input)
    const enrollment = this.#enrollment
    if (!enrollment) throw new AdmissionRefusedError("Sign in to Mako to queue a message.")
    try {
      const answer = await this.#call("messages.wait", "PUT", `/v1/sessions/${encodeURIComponent(session)}/waiting/${encodeURIComponent(id)}`, sent, false, WAITING_REFUSALS)
      if (!answer.ok) throw new AdmissionRefusedError(await problemOf(answer, "This Session can’t accept a waiting message."))
      const { messages } = WaitingAnswerSchema.parse(await answer.json())
      // An ID already taken also answers successfully, with nothing waiting. Only the owner's receipt settles it then.
      if (enrollment === this.#enrollment && messages.some(message => message.id === id && message.session === session &&
          message.from === enrollment.device && sameWaiting(message, sent))) return messages
    } catch (error) {
      if (error instanceof AdmissionRefusedError) throw error
    }
    // A missing or unreadable reply may follow a durable write. Keep the outbox in receipt-only recovery.
    throw new OwnerUnavailableError(true, input.conversation)
  }

  /** A waiting message's words, changed while they're still `expectedText`. */
  async editWaiting(session: string, id: string, expectedText: string, text: string): Promise<WaitingMessage[]> {
    const answer = await this.#call("messages.edit", "POST", `/v1/sessions/${encodeURIComponent(session)}/waiting/${encodeURIComponent(id)}/edit`, { expectedText, text })
    return WaitingAnswerSchema.parse(await answer.json()).messages
  }

  /** A waiting message taken back. */
  async unwaitMessage(session: string, id: string): Promise<WaitingMessage[]> {
    const answer = await this.#call("messages.unwait", "DELETE", `/v1/sessions/${encodeURIComponent(session)}/waiting/${encodeURIComponent(id)}`)
    return WaitingAnswerSchema.parse(await answer.json()).messages
  }

  /**
   * This Mac claims a message that waited for one of its Sessions, to run it as a request of the Session under the same
   * ID: the account's answer is the one claim on it (`WaitingClaim`). A refusal is the account's word; anything else
   * (the network, the cloud failing) leaves the owner checking its durable intake.
   */
  async claimWaiting(session: string, id: string): Promise<WaitingClaim> {
    const answer = await this.#call("messages.taken", "POST", `/v1/sessions/${encodeURIComponent(session)}/waiting/${encodeURIComponent(id)}/taken`, {}, false, WAITING_REFUSALS)
    if (!answer.ok) return { granted: false, status: answer.status, why: await problemOf(answer, "The account refused it.") }
    const { messages } = WaitingAnswerSchema.parse(await answer.json())
    if (messages.some(message => message.session !== session || message.id === id))
      throw new Error("The account did not confirm the waiting claim.")
    return { granted: true }
  }

  /**
   * A watched conversation's update went out on the runtime link: one silent a while is asked whether it's alive, so a
   * stalled link the watchers wait on is replaced in seconds.
   */
  liveSent(): void {
    this.#runtimeLink?.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
  }

  /** Tells the account's list what changed of this Mac's Sessions, on the runtime link it serves now (none while signed out). */
  reportSessions(): void {
    this.#options.sessions?.report(this.#served)
  }

  /**
   * The harness versions the cloud's machines run: the record of the image it makes them from. Null from a cloud that
   * doesn't say (one older than saying it, or one that names no image).
   */
  async cloudHarnesses(): Promise<CloudHarnesses | null> {
    const response = await this.#call("cloud.harnesses", "GET", "/v1/cloud/harnesses", undefined, false, [404])
    return response.status === 404 ? null : CloudHarnessesSchema.parse(await response.json())
  }

  /**
   * What the account's broker holds for this person: its standing grants, live leases, lease log since `since`, and the
   * asks waiting on this device as a source, each parsed by the open contract. Null from a cloud without a broker yet.
   */
  async borrowSnapshot(since: number): Promise<BorrowSnapshot | null> {
    const read = async <Answer extends z.ZodType>(path: string, answer: Answer): Promise<z.infer<Answer> | null> => {
      const response = await this.#call("borrow.read", "GET", path, undefined, false, [404])
      return response.status === 404 ? null : answer.parse(await response.json())
    }
    const [grants, leases, events, asks] = await Promise.all([
      read(BORROW_PATHS.grants, z.object({ grants: z.array(GrantSchema) })),
      read("/v1/borrow/leases", z.object({ leases: z.array(LeaseSchema) })),
      read(`${BORROW_PATHS.events}?since=${since}`, z.object({ events: z.array(LeaseEventSchema) })),
      read("/v1/borrow/asks", z.object({ asks: z.array(SourceAskSchema) })),
    ])
    if (!grants || !leases || !events) return null
    const at = Date.now()
    return { grants: grants.grants, leases: leases.leases, events: events.events, asks: (asks?.asks ?? []).map((ask) => ({ ask, at })) }
  }

  /** This device's answer, as a source, to an ask the account's broker holds for it. */
  async answerBorrowAsk(ask: string, answer: SourceAnswer): Promise<BorrowAnswer | undefined> {
    const response = await this.#call("borrow.answer", "POST", `/v1/borrow/asks/${encodeURIComponent(ask)}`, SourceAnswerSchema.parse(answer))
    return z.object({ answer: BorrowAnswerSchema }).safeParse(await response.json().catch(() => undefined)).data?.answer
  }

  /** The account's live leases, as its broker lists them; null from a cloud without a broker. */
  async borrowLeases(): Promise<Lease[] | null> {
    const response = await this.#call("borrow.read", "GET", "/v1/borrow/leases", undefined, false, [404])
    return response.status === 404 ? null : z.object({ leases: z.array(LeaseSchema) }).parse(await response.json()).leases
  }

  /** The person ends a session lease, from any of their devices (Setup's Stop on what's lent): its device stops it. */
  async cancelBorrowLease(lease: string): Promise<void> {
    letGo(await this.#call("borrow.cancel", "POST", `${BORROW_PATHS.lease(lease)}/cancel`))
  }

  /**
   * A file a session this Mac serves made (a recording, a large picture), given to its lease: the cloud seals it, keeps
   * it as content-addressed pieces, and lists it on the lease by name, hash and size for its borrower alone.
   */
  async putBorrowArtifact(lease: string, name: string, file: string, bytes: number): Promise<BorrowArtifact> {
    const response = await this.#call("borrow.artifact", "POST", `${BORROW_PATHS.lease(lease)}/artifacts?name=${encodeURIComponent(name)}`, new FileBody(file, bytes))
    return BorrowArtifactSchema.parse(await response.json())
  }

  /** The grants that stand at the account's broker; null from a cloud that has none. */
  async borrowGrants(): Promise<Grant[] | null> {
    const response = await this.#call("borrow.read", "GET", BORROW_PATHS.grants, undefined, false, [404])
    return response.status === 404 ? null : z.object({ grants: z.array(GrantSchema) }).parse(await response.json()).grants
  }

  /** The person's revoke of a grant the account's broker holds: every lease under it ends. */
  async revokeBorrowGrant(grant: string): Promise<void> {
    letGo(await this.#call("borrow.revoke", "DELETE", `${BORROW_PATHS.grants}/${encodeURIComponent(grant)}`))
  }

  /** Keep the same enrollment from before the ledger read through delivery, even across token rotation. */
  usageDestination(): UsageDestination | undefined {
    if (!this.#stored || this.#closed) return undefined
    const scope = this.#enrollment
    if (!scope) return undefined
    const since = Date.parse(scope.createdAt)
    if (!Number.isFinite(since)) return undefined
    return {
      name: this.#stored.device.name,
      since,
      send: async (digest, beforeDispatch) => {
        if (this.#gone(scope) || this.#closed) return "unserved"
        const response = await this.#call("usage.put", "PUT", ACCOUNT_USAGE_PATH, digest, false, [404], undefined, scope, beforeDispatch)
        return response.status === 404 ? "unserved" : "sent"
      },
    }
  }

  /** A read started under another enrollment can no longer fill this window. */
  async accountUsage(): Promise<AccountUsageAnswer | null> {
    await this.#ready
    const scope = this.#enrollment
    if (!scope || this.#gone(scope)) return null
    const response = await this.#call("usage.read", "GET", ACCOUNT_USAGE_PATH + "?limits=2", undefined, false, [404], undefined, scope)
    const answer = response.status === 404 ? null : AccountUsageAnswerSchema.parse(await response.json())
    return this.#gone(scope) || this.#closed ? null : answer
  }

  /** The account's cloud machine time by Thread over the last week; null from a cloud that doesn't keep it, or signed out. */
  async machineTime(): Promise<MachineTime | null> {
    await this.#ready
    if (this.#state.status !== "signed-in") return null
    const response = await this.#call("machine-time.read", "GET", MACHINE_TIME_PATH, undefined, false, [404])
    return response.status === 404 ? null : MachineTimeSchema.parse(await response.json())
  }

  /** A cloud Thread's machine as the cloud knows it now; null from a cloud that doesn't say. Wakes nothing. */
  async threadMachine(cloudThread: string): Promise<ThreadMachine | null> {
    const response = await this.#call("thread-machine.read", "GET", threadMachinePath(cloudThread), undefined, false, [404])
    return response.status === 404 ? null : ThreadMachineSchema.parse(await response.json())
  }

  /** Keeps a cloud Thread's machine awake until `until`, or no longer (null); answers its machine as it stands then. */
  async keepAwake(cloudThread: string, until: number | null): Promise<ThreadMachine> {
    const response = await this.#call("thread-machine.keep-awake", "PUT", keepAwakePath(cloudThread), { until } satisfies KeepAwakeRequest)
    return ThreadMachineSchema.parse(await response.json())
  }

  /**
   * Whether a cloud Thread's agents may have a desktop, read (`on` undefined) or set; null from a cloud that keeps no
   * such switch yet.
   */
  async threadDesktop(cloudThread: string, on?: boolean): Promise<ThreadDesktop | null> {
    const response = on === undefined
      ? await this.#call("thread-desktop.read", "GET", threadDesktopPath(cloudThread), undefined, false, [404])
      : await this.#call("thread-desktop.set", "PUT", threadDesktopPath(cloudThread), { on } satisfies ThreadDesktop, false, [404])
    return response.status === 404 ? null : ThreadDesktopSchema.parse(await response.json())
  }

  /** The person's access choice per harness, as the account keeps them; null from a cloud that doesn't keep them yet. */
  async accessChoices(): Promise<AccessChoicesAnswer | null> {
    const response = await this.#call("access.read", "GET", ACCESS_CHOICES_PATH, undefined, false, [404])
    return response.status === 404 ? null : AccessChoicesAnswerSchema.parse(await response.json())
  }

  /** Makes `choices` the account's, or with `fill` only where it has none yet; all of them after, or null as above. */
  async chooseAccess(choices: AccountAccessChoices, fill: boolean): Promise<AccessChoicesAnswer | null> {
    const response = await this.#call("access.choose", "PATCH", ACCESS_CHOICES_PATH, { choices, ...fill && { fill } }, false, [404])
    return response.status === 404 ? null : AccessChoicesAnswerSchema.parse(await response.json())
  }

  /** Background refresh only: explicit account/link/job work calls this, never a Settings read. */
  async cloudFinLimits(dueWithinMs = 0): Promise<CloudFinStatus | null> {
    await this.#ready
    const account = this.#state.status === "signed-in" ? this.#state.account.id : undefined
    if (!account) return null
    const epoch = this.#finLimitsEpoch
    if (this.#finLimitsPending?.epoch === epoch) return this.#finLimitsPending.again ?? this.#finLimitsPending.task
    const held = this.heldCloudFinLimits()
    if (held && (this.#finLimits?.refreshAt ?? 0) > Date.now() + dueWithinMs) return held
    if (this.#finLimitsAttempt?.epoch === epoch && Date.now() - this.#finLimitsAttempt.at < CLOUD_FIN_LIMITS_MS) return held ?? null
    this.#finLimitsAttempt = { epoch, at: Date.now() }
    // Reserve the single flight before the transport callback can run.
    const task = Promise.resolve().then(async () => {
      try {
        const response = await this.#call("cloud.fins.read", "GET", CLOUD_FINS_PATH, undefined, false, [404])
        const status = response.status === 404 ? null : CloudFinStatusSchema.parse(await response.json())
        if (epoch !== this.#finLimitsEpoch || this.#closed || this.#finLimitsPending?.again || this.#state.status !== "signed-in" || this.#state.account.id !== account) return null
        this.#finLimits = status ? { account, refreshAt: finLimitsRefreshAt(status, Date.now()), status } : undefined
        if (status) this.#finLimitsAttempt = undefined
        this.#options.onFinLimitsChanged?.()
        return status
      } catch (error) {
        if (epoch === this.#finLimitsEpoch) {
          this.#options.log?.("cloud Fin limits could not be read", { outcome: "failed" })
        }
        throw error
      } finally {
        if (this.#finLimitsPending?.epoch === epoch && !this.#finLimitsPending.again) this.#finLimitsPending = undefined
      }
    })
    this.#finLimitsPending = { epoch, task }
    return task
  }

  /**
   * The account's stream said its Fin limits changed (`fins-changed`), or may have said so unheard (a gap, a new link):
   * read again now unless the reading held is already at `revision`.
   */
  heardFinLimits(revision?: number): void {
    const held = this.heldCloudFinLimits()
    if (held?.revision !== undefined && revision !== undefined && revision <= held.revision) return
    // A read already asked for after this revision was said reads it: the same word twice reads once.
    if (revision !== undefined && this.#finLimitsAsked?.epoch === this.#finLimitsEpoch && revision <= this.#finLimitsAsked.revision) return
    if (this.#finLimits) this.#finLimits.refreshAt = 0
    const epoch = this.#finLimitsEpoch
    if (revision !== undefined) this.#finLimitsAsked = { epoch, revision }
    const pending = this.#finLimitsPending
    if (pending?.epoch === epoch) {
      // Replaying a backlog can announce thousands of revisions before one read returns.
      // Discard its stale answer and take one fresh reading after it settles, even if it failed.
      if (pending.again) return
      pending.again = pending.task.catch(() => null).then(() => {
        if (this.#finLimitsPending === pending) this.#finLimitsPending = undefined
        if (this.#closed || this.#finLimitsEpoch !== epoch) return null
        this.#finLimitsAttempt = undefined
        return this.cloudFinLimits()
      })
      void pending.again.catch(() => {})
      return
    }
    this.#finLimitsAttempt = undefined
    void this.cloudFinLimits().catch(() => {})
  }

  /**
   * The held reading for what decides with it (a Fin's placement, Settings › Models), read again behind it once it's due:
   * the job that reads ahead runs only while a client watches, and Fins are placed while none does, past midnight UTC
   * too, when the day's spend starts over. A reading still fresh, or one on its way, asks nothing more.
   */
  currentCloudFinLimits(): CloudFinStatus | undefined {
    const held = this.heldCloudFinLimits()
    if (!held || (this.#finLimits?.refreshAt ?? 0) <= Date.now()) void this.cloudFinLimits().catch(() => {})
    return held
  }

  heldCloudFinLimits(): CloudFinStatus | undefined {
    return this.#state.status === "signed-in" && this.#finLimits?.account === this.#state.account.id ? this.#finLimits.status : undefined
  }

  async reserveCloudFin(input: CloudFinStart) {
    const response = await this.#call("cloud.fins.reserve", "POST", `${CLOUD_FINS_PATH}/reserve`, input)
    return this.#finReply(response, CloudFinAnswerSchema)
  }

  async startCloudFin(input: CloudFinPlace) {
    const response = await this.#call("cloud.fins.start", "POST", CLOUD_FIN_START_PATH, input)
    return this.#finReply(response, CloudFinPlacedSchema)
  }

  /** A success status alone cannot prove whether admission ran. Preserve an explicit refusal as an answer. */
  async #finReply<T>(response: CloudResponse, schema: z.ZodType<T>): Promise<T> {
    this.#invalidateFinLimits()
    const answer = schema.safeParse(await response.json().catch(() => undefined))
    if (!answer.success) throw new CloudRecoveryError(true)
    return answer.data
  }

  async cancelCloudFin(input: CloudFinStart) {
    const response = await this.#call("cloud.fins.cancel", "POST", `${CLOUD_FINS_PATH}/cancel`, input)
    this.#invalidateFinLimits()
    return CloudFinAnswerSchema.parse(await response.json())
  }

  #invalidateFinLimits(): void {
    this.#finLimitsEpoch += 1
    if (this.#finLimits) this.#finLimits.refreshAt = 0
    this.#finLimitsAttempt = undefined
    this.#options.onFinLimitsChanged?.()
  }

  /** Bind both the request and its one token retry to the enrollment that owns the edits. */
  #enrolled(stored: Stored): void {
    this.#stored = stored
    const scope = eventScope(stored)
    this.#enrollment = scope
    this.#projectRead = undefined
    const ask = async (preferences: Preferences | undefined, correlationId?: string) => {
      const response = preferences
        ? await this.#call("preferences.write", "PATCH", PREFERENCES_PATH, { preferences }, false, [404], correlationId, scope)
        : await this.#call("preferences.read", "GET", PREFERENCES_PATH, undefined, false, [404], correlationId, scope)
      if (response.status === 404) return undefined
      const answer = PreferencesAnswerSchema.parse(await response.json())
      return this.#enrollment === scope ? { account: scope.account, ...answer } : undefined
    }
    this.#options.onPreferencesAccount?.({ account: scope.account, origin: scope.cloud, read: (correlationId) => ask(undefined, correlationId), write: ask })
  }

  /** One automation registered with the account (`PUT /v1/automations`): 200, or 409 with why it wasn't. */
  async registerAutomation(automation: CloudAutomation): Promise<{ ok: true } | { conflict: string }> {
    const response = await this.#call("automations.register", "PUT", automation.address ? `${AUTOMATIONS_PATH}/external` : AUTOMATIONS_PATH, automation, false, [404, 409])
    return !response.ok ? { conflict: await problemOf(response, "The cloud account wouldn't register it.") } : { ok: true }
  }

  /** What the account no longer fires of its registrations, and why (`GET /v1/automations`): a GitHub trigger whose access went. */
  async automationIssues(): Promise<Array<{ project: string; id: string; issue: string }>> {
    const listed = AutomationIssuesSchema.parse(await (await this.#call("automations.list", "GET", AUTOMATIONS_PATH)).json())
    return listed.automations.flatMap(({ project, id, issue }) => (issue ? [{ project, id, issue }] : []))
  }

  /** Every automation's one switch, for all the account's devices; undefined from an account that keeps none (404). */
  async automationSwitches(): Promise<StandingSwitch[] | undefined> {
    const response = await this.#call("automations.switches", "GET", SWITCHES_PATH, undefined, false, [404])
    return response.status === 404 ? undefined : StandingSwitchesSchema.parse(await response.json()).switches
  }

  /** Tells the account a switch: the one that stands after it, this one or a later decision made elsewhere. */
  async setAutomationSwitch(decided: AutomationSwitch): Promise<StandingSwitch> {
    return StandingSwitchSchema.parse(await (await this.#call("automations.switch", "PUT", SWITCHES_PATH, decided)).json())
  }

  /** One automation taken back; one the account doesn't hold (404) is taken back already. */
  async unregisterAutomation(project: string, id: string): Promise<void> {
    letGo(await this.#call("automations.unregister", "DELETE", `${AUTOMATIONS_PATH}/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`, undefined, false, [404]))
  }

  /**
   * The account's automation runs changed after `after`, oldest change first, as this build reads them
   * (`AUTOMATIONS_RUNS_VERSION`). A run this build can't read (a status from a later account) is passed over, never
   * the whole page.
   */
  async automationRuns(after: number): Promise<{ runs: CloudRun[]; next: number }> {
    const page = RunsPageSchema.parse(await (await this.#call("automations.runs", "GET", `${AUTOMATIONS_PATH}/runs?after=${after}&v=${AUTOMATIONS_RUNS_VERSION}`)).json())
    return { runs: page.runs.flatMap((run) => CloudRunSchema.safeParse(run).data ?? []), next: page.next }
  }

  /** Claims an occurrence before this Mac runs it: this Mac's (200), or the run that holds it (409). */
  async claimAutomationRun(input: { project: string; id: string; occurrence: string; cause: CloudRun["cause"]; external?: ExternalClaim }): Promise<CloudClaim> {
    return CloudClaimSchema.parse(await (await this.#call("automations.claim", "POST", `${AUTOMATIONS_PATH}/claim`, input, false, [409])).json())
  }

  /** A conditional decision. A conflict never authorizes another attempt on a newer request. */
  async externalDecision(input: ExternalDecision): Promise<CloudRun | undefined> {
    const response = await this.#call("automations.external", "POST", `${AUTOMATIONS_PATH}/external/decision`, input, false, [409])
    return response.ok ? CloudRunSchema.parse(await response.json()) : undefined
  }

  /** Declines an occurrence offered to this Mac, saying why. */
  async declineAutomationRun(input: { project: string; id: string; occurrence: string; why: string }): Promise<void> {
    letGo(await this.#call("automations.decline", "POST", `${AUTOMATIONS_PATH}/decline`, input, false, [404]))
  }

  /**
   * The pull requests the person's Threads opened, as the account keeps them for Fix failing checks; none from an
   * account that doesn't keep them (404). A record this build can't read is passed over.
   */
  async automationPulls(): Promise<AccountPull[]> {
    const response = await this.#call("automations.pulls", "GET", PULLS_PATH, undefined, false, [404])
    if (response.status === 404) return []
    const page = PullsPageSchema.parse(await response.json())
    return page.pulls.flatMap((pull) => AccountPullsSchema.safeParse({ pulls: [pull] }).data?.pulls ?? [])
  }

  /** This device's pull requests, and what it read of others, reported to the account. */
  async reportAutomationPulls(pulls: ReportedPull[]): Promise<void> {
    letGo(await this.#call("automations.pulls.report", "PUT", PULLS_PATH, { pulls }))
  }

  /** Claims a failed head before this device handles it: this device's (200), or the run that holds it and why (409). */
  async claimAutomationPull(claim: PullClaim): Promise<PullClaimAnswer> {
    return PullClaimAnswerSchema.parse(await (await this.#call("automations.pulls.claim", "POST", `${PULLS_PATH}/claim`, claim, false, [409])).json())
  }

  /** A webhook made in the account, or its secret rotated: the secret is in this answer only. */
  async automationHook(input: { name: string; provider: "webhook" | "linear" | "sentry"; rotate?: boolean; secret?: string }): Promise<CloudHook> {
    return CloudHookSchema.parse(await (await this.#call("automations.hook", "POST", `${AUTOMATIONS_PATH}/hooks`, input)).json())
  }

  /** Which device holds each harness's sign-in or key, and what happened to them lately; an older cloud has none. */
  async signInHolders(): Promise<SignInHolders> {
    const response = await this.#call("sign-ins.holders", "GET", `${this.#accountPath()}/sign-in-holders`, undefined, false, [404])
    return response.status === 404 ? { holders: [], events: [] } : SignInHoldersSchema.parse(await response.json())
  }

  /** Takes a shared sign-in back from one of the account's devices: it's rotated, so the pair that device holds stops working. */
  async takeSignInBack(harness: CloudSignInHarness, deviceId: string): Promise<void> {
    letGo(await this.#call("sign-ins.take-back", "DELETE", `${this.#accountPath()}/cloud-sign-ins/${harness}/devices/${encodeURIComponent(deviceId)}`))
  }

  async devices(): Promise<{ devices: CloudDevice[]; current: string }> {
    return DevicesSchema.parse(await (await this.#call("devices.list", "GET", "/v1/devices")).json())
  }

  /**
   * The account's device trust (`@mako/protocol/device-trust`): the person's key list, the grants their devices gave,
   * revocations and pairings. `null` from a cloud that keeps none.
   */
  async deviceTrust(): Promise<DeviceTrust | null> {
    const response = await this.#call("devices.trust", "GET", DEVICE_TRUST_PATH, undefined, false, [404])
    return response.status === 404 ? null : DeviceTrustSchema.parse(await response.json())
  }

  /** One object for the account's device trust (an entry, a grant, a revocation, a pairing's step), and its answer. */
  async postDeviceTrust(path: string, body: JsonValue, method: "POST" | "DELETE" = "POST"): Promise<TrustPostAnswer> {
    const response = await this.#call("devices.trust-post", method, path, method === "POST" ? body : undefined, false, [400, 404, 409])
    if (response.status === 404) return { ok: false, why: "Mako's cloud doesn't keep device grants yet." }
    return TrustPostAnswerSchema.parse(await response.json())
  }

  /** The cloud this Mac is signed in to, by its origin: what every device-trust object names as its `env`. */
  cloudOrigin(): string | undefined {
    return this.#stored ? this.#cloud?.origin : undefined
  }

  /** The device that can withdraw a publication, even if its compute grant is temporarily absent. */
  signInEnrollment(): string | undefined {
    return this.#stored && JSON.stringify(eventScope(this.#stored))
  }

  /**
   * The account's store of harness sign-ins, which its cloud machines run under: why this Mac can't use it now
   * (signed out, or an account without the cloud), or undefined when it can.
   */
  async signInsBlocked(): Promise<"signed-out" | "no-cloud" | undefined> {
    await this.#ready
    if (this.#state.status !== "signed-in") return "signed-out"
    return this.#state.account.entitlements.includes(CLOUD_ENTITLEMENT) ? undefined : "no-cloud"
  }

  /** A gateway before device sharing has no such route. Its absence never means a peer signed out. */
  async deviceSignIns(known?: string, needOrigins?: boolean): Promise<DeviceSignInsRead | undefined> {
    const path = deviceSignInsPath(this.#accountId())
    const response = await this.#call("sign-ins.devices", "GET", `${path}?renewals=1&limits=2${needOrigins ? "&origins=missing" : ""}${known ? `&known=${known}` : ""}`, undefined, false, [404])
    if (response.status === 404) return undefined
    return DeviceSignInsReadSchema.parse(await response.json())
  }

  async publishDeviceSignIns(write: DeviceSignInsWrite): Promise<void> {
    letGo(await this.#call("sign-ins.publish", "PUT", deviceSignInsPath(this.#accountId()), write))
  }

  /** The sign-ins the account's store holds, and those the cloud keeps by itself, without their values. */
  async signIns(): Promise<{ signIns: CloudSignInListing[]; kept: CloudKeptSignIn[]; revision?: number; accounts?: CloudAccountListing[]; wanted?: CloudWantedAccount[]; pinned?: CloudWantedAccount[] }> {
    // `revision`: from a cloud that says each change to them on the account's stream (`sign-ins-changed`). `accounts`
    // and `wanted`: from a cloud that keeps a device's other accounts for the machines whose Thread is pinned to one.
    // `pinned`: the accounts the account's cloud Threads are pinned to, as the person's own devices started or moved them.
    const ListedSchema = z.object({
      signIns: z.array(CloudSignInListingSchema), kept: z.array(CloudKeptSignInSchema).default([]), revision: z.number().int().nonnegative().optional(),
      accounts: z.array(CloudAccountListingSchema).optional().catch(undefined), wanted: z.array(CloudWantedAccountSchema).optional().catch(undefined),
      pinned: z.array(CloudWantedAccountSchema).optional().catch(undefined),
    })
    return ListedSchema.parse(await (await this.#call("sign-ins.list", "GET", `${this.#signInsPath()}`)).json())
  }

  /** This Mac's whole sign-in, for the cloud to refresh for both: it takes it, has it, or answers with what's newer. */
  async shareSignIn(harness: CloudSignInHarness, chain: CloudSignInChain): Promise<CloudShareOutcome> {
    const response = await this.#call("sign-ins.share", "PUT", `${this.#accountPath()}/cloud-sign-ins/${harness}`, { harness, ...chain, shared: true })
    return CloudShareOutcomeSchema.parse(await response.json())
  }

  /** The whole pair of a sign-in this Mac shares, as the cloud last refreshed it; null when it keeps none for this Mac. */
  async pullSignIn(harness: CloudSignInHarness): Promise<CloudSharedChain | null> {
    const response = await this.#call("sign-ins.pull", "GET", `${this.#accountPath()}/cloud-sign-ins/${harness}/chain`, undefined, false, [404])
    return response.status === 404 ? null : CloudSharedChainSchema.parse(await response.json())
  }

  /** Asks for a shared sign-in's due refresh; the new pair comes back in the answer. Null when the cloud has none of this Mac's. */
  async refreshSignIn(harness: CloudSignInHarness): Promise<CloudSharedChain | null> {
    const response = await this.#call("sign-ins.refresh", "POST", `${this.#accountPath()}/cloud-sign-ins/${harness}/refresh`, undefined, false, [404])
    return response.status === 404 ? null : CloudSharedChainSchema.parse(await response.json())
  }

  /**
   * Takes the sign-in another device of the account shares, instead of signing the harness in again here: from now on
   * it's this Mac's too. The whole pair; null when the account shares none of that harness this Mac can take.
   */
  async joinSignIn(harness: CloudSignInHarness): Promise<CloudSharedChain | null> {
    const response = await this.#call("sign-ins.join", "POST", `${this.#accountPath()}/cloud-sign-ins/${harness}/join`, undefined, false, [404])
    return response.status === 404 ? null : CloudSharedChainSchema.parse(await response.json())
  }

  /** A saved API key another device gave the account's machines, for this Mac to keep; null when there's none. */
  async takeKeySignIn(harness: CloudSignInHarness): Promise<TakenKey | null> {
    const response = await this.#call("sign-ins.take", "POST", `${this.#signInsPath()}/${harness}/take`, undefined, false, [404])
    if (response.status === 404) return null
    const { payload } = TakenKeySchema.parse(await response.json())
    return "savedApiKey" in payload ? { kind: "saved", key: payload.savedApiKey } : { kind: "native", payload }
  }

  /** This Mac no longer keeps the sign-in: the account's other devices that hold it keep it, and the last takes it away. */
  async disconnectSignIn(harness: CloudSignInHarness): Promise<void> {
    letGo(await this.#call("sign-ins.disconnect", "DELETE", `${this.#accountPath()}/cloud-sign-ins/${harness}`))
  }

  async saveSignIn(signIn: CloudSignIn): Promise<void> {
    letGo(await this.#call("sign-ins.save", "PUT", `${this.#signInsPath()}/${signIn.harness}`, signIn))
  }

  async removeSignIn(harness: CloudSignInHarness): Promise<void> {
    letGo(await this.#call("sign-ins.remove", "DELETE", `${this.#signInsPath()}/${harness}`))
  }

  /** One of this Mac's accounts of a harness, by its name here, for the machines whose Thread is pinned to it. */
  async saveAccountSignIn(harness: CloudSignInHarness, account: string, signIn: CloudSignIn): Promise<void> {
    letGo(await this.#call("sign-ins.save-account", "PUT", `${this.#signInsPath()}/${harness}/accounts/${encodeURIComponent(account)}`, signIn))
  }

  async removeAccountSignIn(harness: CloudSignInHarness, account: string): Promise<void> {
    letGo(await this.#call("sign-ins.remove-account", "DELETE", `${this.#signInsPath()}/${harness}/accounts/${encodeURIComponent(account)}`))
  }

  /** The skills that follow the account; undefined from a cloud without them, or with no account here. */
  async skillList(): Promise<AccountSkillList | undefined> {
    if ((await this.signInsBlocked()) !== undefined) return undefined
    const response = await this.#call("skills.list", "GET", `${this.#accountPath()}/skills`, undefined, false, [404])
    return response.status === 404 ? undefined : SkillListSchema.parse(await response.json())
  }

  /** Writes the account's skills over the revision read; false when another device wrote them since. */
  async writeSkillList(skills: AccountSkill[], expected: number): Promise<boolean> {
    const response = await this.#call("skills.write", "PUT", `${this.#accountPath()}/skills`, { skills, expected }, false, [409])
    return response.status !== 409
  }

  /** A skill's file, sent as a file body is: its bytes from a file of their own, gone after. */
  async putSkillFile(sha256: string, bytes: Uint8Array): Promise<void> {
    const folder = await mkdtemp(join(tmpdir(), "mako-skill-"))
    try {
      const file = join(folder, sha256)
      await writeFile(file, bytes)
      letGo(await this.#call("skills.file-put", "PUT", `${this.#accountPath()}/skill-files/${sha256}`, new FileBody(file, bytes.length)))
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  /** A direct-only call may use an authenticated socket, never the gateway queue. */
  async #directCall<T>(runtimeId: string, signal: AbortSignal, send: (session: ClientSessionOverSockets) => Promise<T>): Promise<T> {
    if (this.#routes.hasRemoved(runtimeId)) throw new Error("Direct route unavailable")
    const selected = this.#routes.selected(runtimeId)
    const held = this.#directCalls.get(runtimeId)
    if (selected && !held?.connected) return send({ ...selected, call: selected.callDirect })
    let entry = held
    if (!entry) {
      let resolve!: DirectCalls["resolve"]
      const ready = new Promise<boolean>(done => { resolve = done })
      const session = this.session((id, state) => {
        if (runtimeId !== id) return
        const active = this.#directCalls.get(id)
        if (!active || active.ready !== ready) return
        active.connected = state.via === "direct"
        if (state.via === "gateway" && state.why === "asking") return
        resolve(active.connected)
        // A second session may already be direct. Retire only this opening, even while sends drain.
        if (!active.connected) this.#releaseDirect(id, active)
      }, runtimeId)
      entry = { session, ready, resolve, connected: false, users: 0 }
      this.#directCalls.set(runtimeId, entry)
    }
    entry.users++
    clearTimeout(entry.timer)
    let stop!: () => void
    const cancelled = new Promise<false>(done => { stop = () => done(false) })
    signal.addEventListener("abort", stop, { once: true })
    try {
      signal.throwIfAborted()
      if (!await Promise.race([entry.ready, cancelled]) || !entry.connected) throw new Error("Direct route unavailable")
      signal.throwIfAborted()
      return await send(entry.session)
    } finally {
      signal.removeEventListener("abort", stop)
      if (!--entry.users && this.#directCalls.get(runtimeId) === entry) {
        if (!entry.connected) this.#releaseDirect(runtimeId, entry)
        else {
          const idle = entry
          entry.timer = setTimeout(() => this.#releaseDirect(runtimeId, idle), DIRECT_CALL_IDLE_MS)
          entry.timer.unref()
        }
      }
    }
  }

  #releaseDirect(runtimeId: string, entry: DirectCalls): void {
    if (this.#directCalls.get(runtimeId) !== entry) return
    this.#directCalls.delete(runtimeId)
    clearTimeout(entry.timer)
    entry.connected = false
    entry.resolve(false)
    entry.session.close()
  }

  projectAccount() {
    const scope = this.#enrollment
    if (!scope || this.#gone(scope) || this.#closed) return
    const scopeCurrent = () => this.#enrollment === scope && !this.#gone(scope) && !this.#closed
    return {
      owner: JSON.stringify([this.cloudOrigin(), scope.account]),
      device: scope.device,
      current: scopeCurrent,
      listings: async () => (await this.sessionListings()).sessions,
      direct: async (device: string, args: readonly unknown[], current: () => boolean) => {
        if (this.#options.direct === false) throw new Error("Direct routes disabled")
        const runtimeId = "d-" + device
        const signal = AbortSignal.timeout(20_000)
        if (!current() || !scopeCurrent()) throw new Error("Direct route unavailable")
        return this.#directCall(runtimeId, signal, async session => {
          if (!current() || !scopeCurrent()) throw new Error("Direct route unavailable")
          const actor = { kind: "client" as const, client: "desktop" as const, deviceId: scope.device }
          const call = gatewayHostCalls(session, { runtimeId, actor, passive: true }).call("mako:project-peer", args)
          return decodeRuntimeValue(await call(1, signal))
        })
      },
      apex: async (ask: ProjectApexRequest) => {
        const response = await this.#call("project.coordinate", "POST", projectApexPath(scope.account), ProjectApexRequestSchema.parse(ask), false, [], undefined, scope)
        const reply = ProjectApexReplySchema.parse(await response.json())
        this.#checkEnrollment(scope)
        if (this.#closed) throw new Removed()
        return reply
      },
      exchange: async (ask: ProjectExchange) => {
        const response = await this.#call("project.coordinate", "POST", projectAccountPath(scope.account), ask, false, [], undefined, scope)
        const reply = ProjectReplySchema.parse(await response.json())
        this.#checkEnrollment(scope)
        if (this.#closed) throw new Removed()
        return reply
      },
    }
  }

  /** A notebook exchange stays bound to its original desktop enrollment. */
  notebookAccount() {
    const scope = this.#enrollment
    if (!scope || this.#gone(scope) || this.#closed) return
    const check = () => {
      this.#checkEnrollment(scope)
      if (this.#closed) throw new Removed()
    }
    return {
      owner: JSON.stringify([scope.cloud, scope.account]),
      enrollment: JSON.stringify([scope.device, scope.createdAt]),
      check,
      exchange: async (key: string, change?: NotebookChange, current?: () => void) => {
        check()
        const response = await this.#call("automations.notebook", change ? "PUT" : "GET", notebookPath(scope.account, key), change, false, [], undefined, scope, current)
        const answer = NotebookAnswerSchema.parse(await response.json())
        check()
        return answer
      },
    }
  }

  /** The owner of local rule files and the device that may send their edits. */
  rulesScope(): AccountEventScope | undefined {
    return this.#stored && !this.#closed ? eventScope(this.#stored) : undefined
  }

  /** The person's rules and lessons that follow the account; undefined from a cloud without them, or with no account here. */
  async accountRules(): Promise<AccountRulesAnswer | undefined> {
    const scope = this.rulesScope()
    if (!scope || (await this.signInsBlocked()) !== undefined || !this.#stored || !hasEventScope(this.#stored, scope)) return undefined
    const response = await this.#call("rules.read", "GET", accountRulesPath(this.#accountId()), undefined, false, [404])
    return response.status === 404 ? undefined : AccountRulesAnswerSchema.parse(await response.json())
  }

  /** Writes the entries this device changed; the account keeps each that's later than its own, and answers them all. */
  async writeAccountRules(rules: AccountRules): Promise<AccountRulesAnswer> {
    return AccountRulesAnswerSchema.parse(await (await this.#call("rules.write", "PATCH", accountRulesPath(this.#accountId()), { rules })).json())
  }

  /** Keeps the person's own instruction files in the account for cloud Threads (`@mako/protocol/account-home`). */
  async keepHomeInstructions(home: AccountHome): Promise<AccountHomeAnswer> {
    return AccountHomeAnswerSchema.parse(await (await this.#call("home-instructions.keep", "PUT", accountHomePath(this.#accountId()), home)).json())
  }

  /** Deletes the account's copy; answers that none is kept. */
  async dropHomeInstructions(): Promise<AccountHomeAnswer> {
    return AccountHomeAnswerSchema.parse(await (await this.#call("home-instructions.drop", "DELETE", accountHomePath(this.#accountId()))).json())
  }

  async skillFile(sha256: string): Promise<Uint8Array> {
    const response = await this.#call("skills.file", "GET", `${this.#accountPath()}/skill-files/${sha256}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  /** The person's GitHub token, for this Mac's own gh and Git; null when the account keeps none it can take. */
  async takeGitHubToken(): Promise<{ token: string; login: string } | null> {
    if ((await this.signInsBlocked()) !== undefined) return null
    const response = await this.#call("github-token.take", "POST", `${this.#accountPath()}/github-token/take`, undefined, false, [404])
    return response.status === 404 ? null : TakenGitHubTokenSchema.parse(await response.json())
  }

  async githubToken(): Promise<GitHubTokenListing | null> {
    const response = await this.#call("github-token.read", "GET", `${this.#accountPath()}/github-token`)
    return GitHubTokenAnswerSchema.parse(await response.json()).token
  }

  /**
   * Turns it on, or replaces the token: the cloud checks it with GitHub (who it belongs to, and that it reaches
   * `repository`, `owner/name`, when one is in view) and keeps it encrypted for the account's cloud machines. This Mac
   * keeps nothing of it. A refusal is GitHub's reason in words.
   */
  async saveGitHubToken(token: string, repository?: string): Promise<GitHubTokenListing> {
    const response = await this.#call("github-token.save", "PUT", `${this.#accountPath()}/github-token`, { token, ...repository && { repository } })
    return GitHubTokenListingSchema.parse(await response.json())
  }

  /**
   * Connect GitHub for the cloud: a gh sign-in's token, sent once, which the account checks with GitHub and keeps only
   * whose it is (`GitHubCloudAccount`), so Mako's GitHub App gives cloud Threads what that GitHub user can read.
   */
  async connectGitHub(token: string): Promise<GitHubCloudAccount> {
    if (this.#state.status !== "signed-in" || !this.#state.account.entitlements.includes("cloud"))
      throw new CloudAccountError("Use Connect GitHub in Git on a paired desktop.")
    const response = await this.#call("github-account.connect", "PUT", `${this.#accountPath()}/github-account`, { token })
    const github = GitHubCloudAccountAnswerSchema.parse(await response.json()).github
    if (!github) throw new Error(localWords("Mako Cloud didn't link a GitHub account"))
    return github
  }

  /** Who the account's cloud Threads are on GitHub; null when Mako knows no GitHub account of the person's. */
  async githubAccount(scope?: AccountEventScope): Promise<GitHubCloudAccount | null> {
    return (await this.#githubIdentity(scope, !scope))?.github ?? null
  }

  async #githubIdentity(scope: AccountEventScope | undefined, observe: boolean) {
    const enrollment = this.#enrollment
    const response = await this.#call("github-account.read", "GET", `${this.#accountPath()}/github-account`, undefined, false, [404], undefined, scope)
    const answer = response.status === 404 ? undefined : GitHubCloudAccountAnswerSchema.parse(await response.json())
    // A gateway before desktop linking would send a Free user to a cloud-only flow.
    if (!scope && !answer?.github && !answer?.deviceLink && this.#state.status === "signed-in" && !this.#state.account.entitlements.includes("cloud"))
      throw new CloudAccountError("GitHub linking isn't available on this desktop.")
    if (observe && enrollment && this.#enrollment === enrollment) {
      const previous = this.#projectRead
      const id = answer?.github?.id
      this.#projectRead = id && answer?.projectRead !== undefined ? { id, verified: answer.projectRead } : undefined
      if (this.#projectRead?.verified && (!previous?.verified || previous.id !== id)) this.#options.onProjectReadChanged?.()
    }
    return answer
  }

  desktopGitRead(input: DesktopGitInput, sign: DesktopGitSigner, allowed: () => Promise<boolean>): Promise<boolean> {
    const scope = this.#enrollment
    if (!scope || scope.account !== input.account || scope.device !== input.device) return Promise.resolve(false)
    const current = () => !this.#closed && this.#enrollment === scope && this.#state.status === "signed-in"
    let verified: boolean | undefined
    let project = false
    return desktopGitRead(input, {
      current: async () => await allowed() && current() && !input.signal?.aborted,
      identity: async () => {
        const answer = await this.#githubIdentity(scope, !!input.confirm)
        verified = answer?.projectRead
        return project && !verified ? undefined : answer?.github?.id
      },
      sign: selection => sign(selection, input.confirm ? {
        verified, current, eligible: () => this.#projectRead?.id === selection.githubId && this.#projectRead.verified,
      } : undefined),
      spend: async (grant, key) => {
        // Pick one route before dispatch. Neither a refusal nor an unknown outcome can use the other.
        project = !!key
        if (key && (!input.confirm || !verified || this.#projectRead?.id !== grant.githubId || !this.#projectRead.verified)) return
        const path = this.#accountPath()
        const response = key
          ? await this.#call("github-access.project-read", "POST", path + DESKTOP_PROJECT_READ,
            DesktopProjectRequestSchema.parse({ grant, key }), true, "any", undefined, scope)
          : await this.#call("github-access.desktop-read", "POST", path + DESKTOP_GIT_READ, grant, true, "any", undefined, scope)
        return response.status === 200 ? DesktopGitReadSchema.safeParse(await response.json()).data : undefined
      },
    })
  }

  /** Never fall back to an unconditional DELETE. A newer link may have replaced the one the person saw. */
  async githubDisconnect(expected: GitHubDisconnect): Promise<GitHubDisconnectResult> {
    const scope = this.#enrollment
    const { account, device, createdAt, id, linkedAt } = expected
    if (!scope || account !== scope.account || device !== scope.device || createdAt !== scope.createdAt ||
      this.#state.status !== "signed-in" || this.#state.account.entitlements.includes("cloud")) return "changed"
    const linked = await this.githubAccount(scope)
    if (linked?.source !== "linked" || linked.id !== id || linked.linkedAt !== linkedAt) return "changed"
    const response = await this.#call("github-account.disconnect", "POST", `${this.#accountPath()}/github-account/disconnect`,
      { device, id, linkedAt }, true, [403, 404, 409], undefined, scope)
    if (response.status === 204) {
      if (scope === this.#enrollment) this.#projectRead = undefined
      return "disconnected"
    }
    return response.status === 409 ? "changed" : "unavailable"
  }

  /** Begins Connect GitHub through Mako's GitHub App's device flow: the code the person enters on GitHub. */
  async githubDeviceStart(): Promise<GitHubDeviceStart> {
    const purpose = this.#state.status === "signed-in" && !this.#state.account.entitlements.includes("cloud") ? "?purpose=project-sync" : ""
    return GitHubDeviceStartSchema.parse(await (await this.#call("github-account.device", "POST", `${this.#accountPath()}/github-account/device${purpose}`)).json())
  }

  /** How a device flow stands; the account asks GitHub no more often than GitHub said. */
  async githubDevicePoll(flow: string): Promise<GitHubDevicePoll> {
    const scope = this.#enrollment
    const response = await this.#call("github-account.device-poll", "POST", `${this.#accountPath()}/github-account/device/${encodeURIComponent(flow)}`, undefined, false, [403, 404])
    if (!response.ok) return { state: "gone" }
    const result = GitHubDevicePollSchema.parse(await response.json())
    if (result.state === "linked" && result.github && scope && scope === this.#enrollment &&
        this.#projectRead?.id === result.github.id && !this.#projectRead.verified)
      await this.#githubIdentity(scope, true).catch(() => undefined)
    return result
  }

  async githubDeviceCancel(flow: string): Promise<void> {
    letGo(await this.#call("github-account.device-cancel", "DELETE", `${this.#accountPath()}/github-account/device/${encodeURIComponent(flow)}`))
  }

  /** Turns it off: the account removes the token, and each cloud machine its copy before its next pull request. */
  async removeGitHubToken(): Promise<void> {
    letGo(await this.#call("github-token.remove", "DELETE", `${this.#accountPath()}/github-token`))
  }

  /**
   * The account's cloud access (`cloud-access.ts`): its issuer and every connection. A cloud that doesn't know the
   * route yet issues no cloud logins, which is said as such and not as a failure.
   */
  async cloudAccess(): Promise<CloudAccessAnswer> {
    const response = await this.#call("cloud-access.read", "GET", `${this.#accountPath()}/cloud-access`, undefined, false, [404])
    return response.status === 404 ? CLOUD_ACCESS_UNAVAILABLE : CloudAccessAnswerSchema.parse(await response.json())
  }

  /** Connects a cloud for the account, or the Threads its scope names; the cloud's refusal is said in its words. */
  async connectCloudAccess(target: CloudConnectionInput): Promise<CloudConnection> {
    const response = await this.#call("cloud-access.connect", "POST", `${this.#accountPath()}/cloud-access`, { target: CloudConnectionInputSchema.parse(target) })
    return CloudConnectionSchema.parse(await response.json())
  }

  /** Changes one connection in place: its role or identity, and who may use it. */
  async saveCloudAccess(id: string, target: CloudConnectionInput): Promise<CloudConnection> {
    const response = await this.#call("cloud-access.save", "PUT", `${this.#accountPath()}/cloud-access/${encodeURIComponent(id)}`, { target: CloudConnectionInputSchema.parse(target) })
    return CloudConnectionSchema.parse(await response.json())
  }

  /** Removes one connection: new tokens stop within minutes, and what a machine already holds lapses within the hour. */
  async removeCloudAccess(id: string): Promise<void> {
    letGo(await this.#call("cloud-access.remove", "DELETE", `${this.#accountPath()}/cloud-access/${encodeURIComponent(id)}`))
  }

  /**
   * Signs in to the cloud once as a test Thread would (of `repository`, a project of the person's, when named), and
   * says who it was or the cloud's refusal.
   */
  async testCloudAccess(id: string, repository?: string): Promise<CloudAccessTest> {
    const body: Record<string, string> = {}
    if (repository) body.repository = CloudRepositorySchema.parse({ url: repository }).url
    const response = await this.#call("cloud-access.test", "POST", `${this.#accountPath()}/cloud-access/${encodeURIComponent(id)}/test`, body)
    return CloudAccessTestSchema.parse(await response.json())
  }

  /**
   * Who the account's cloud commits and pull requests are authored as (`github-authorship.ts`), and what that means for
   * pull requests now; null from a cloud that doesn't keep it yet.
   */
  async githubAuthorship(): Promise<GitHubAuthorship | null> {
    const response = await this.#call("github-authorship.read", "GET", `${this.#accountPath()}/github-authorship`, undefined, false, [404])
    return response.status === 404 ? null : GitHubAuthorshipSchema.parse(await response.json())
  }

  /** Chooses it for the account; running cloud machines hear it within their minute. */
  async saveGitHubAuthorship(as: CommitAuthor): Promise<GitHubAuthorship> {
    const response = await this.#call("github-authorship.save", "PUT", `${this.#accountPath()}/github-authorship`, { as })
    return GitHubAuthorshipSchema.parse(await response.json())
  }

  /**
   * Whether a cloud machine of the account could clone `repository` (`https://github.com/<owner>/<name>`), asked
   * before a move boots anything; undefined from a cloud that can't say yet. Never a token.
   */
  async githubAccess(repository: string): Promise<GitHubAccessAnswer | undefined> {
    const response = await this.#call("github-access.read", "GET", `${this.#accountPath()}/github-access?repository=${encodeURIComponent(repository)}`, undefined, false, [404])
    if (response.status === 404) return undefined
    const { state, install } = GitHubAccessAnswerSchema.parse(await response.json())
    return { state, ...install && { install } }
  }

  /** A project's carried files the account's store keeps (`?repository=`), listed without their values. */
  async carriedFiles(repository: string): Promise<CloudCarriedFile[]> {
    const response = await this.#call("carried-files.list", "GET", `${this.#accountPath()}/carried-files?repository=${encodeURIComponent(repository)}`)
    return z.object({ files: z.array(CloudCarriedFileSchema) }).parse(await response.json()).files
  }

  /** One of a project's carried files, sealed by the cloud and kept for the project's cloud Threads; answers its new listing. */
  async putCarriedFile(repository: string, file: { path: string; data: Buffer; names: string[] }): Promise<CloudCarriedFile> {
    const response = await this.#call("carried-files.put", "PUT", `${this.#accountPath()}/carried-files?repository=${encodeURIComponent(repository)}`, { path: file.path, data: file.data.toString("base64"), names: file.names })
    return CloudCarriedFileSchema.parse(await response.json())
  }

  /** One of a project's carried files removed from the cloud, or with no `path` all of them; answers the paths removed. */
  async removeCarriedFiles(repository: string, path?: string): Promise<string[]> {
    const query = `repository=${encodeURIComponent(repository)}${path === undefined ? "" : `&path=${encodeURIComponent(path)}`}`
    const response = await this.#call("carried-files.remove", "DELETE", `${this.#accountPath()}/carried-files?${query}`)
    return z.object({ removed: z.array(z.string()) }).parse(await response.json()).removed
  }

  /** Even a successful reply belongs to the original enrollment, including while reading its body. */
  async #variableRequest(route: Extract<CloudRoute, `variables.${string}`>, method: CloudRequest["method"], path: string, body?: JsonValue) {
    const scope = this.#enrollment
    if (!scope) throw new CloudAccountError("Check your sign-in first.")
    const response = await this.#call(route, method, path, body, false, route === "variables.list" ? [404] : [])
    const answer = response.status === 404 ? undefined : await response.json()
    this.#checkEnrollment(scope)
    return answer
  }

  /**
   * The environment variables a project's Threads get (`@mako/protocol/variables`): the person's own, the project's
   * (`repository`) and a Thread's (`thread`), each by name, scope, writer and time, never a value. Undefined from a
   * cloud that keeps none.
   */
  async variables(repository: string | undefined, thread?: string): Promise<VariablesAnswer | undefined> {
    const query = new URLSearchParams()
    if (repository) query.set("repository", repository)
    if (thread) query.set("thread", thread)
    const answer = await this.#variableRequest("variables.list", "GET", `${VARIABLES_PATHS.list(this.#accountId())}${query.size ? `?${query}` : ""}`)
    return answer === undefined ? undefined : VariablesAnswerSchema.parse(answer)
  }

  /** Writes one variable, new or replacing; answered with its listing. The value goes up once and never comes back. */
  async putVariable(put: VariablePut, owner: ProjectVariableOwner | undefined): Promise<VariableListing> {
    if (!owner || owner.account !== this.#stored?.account.id || owner.device !== this.#stored.device.id)
      throw new CloudAccountError("Check your sign-in before saving.")
    return VariablePutAnswerSchema.parse(await this.#variableRequest("variables.put", "PUT", VARIABLES_PATHS.list(owner.account), put)).variable
  }

  /** Deletes one variable at its scope; whether there was one. */
  async removeVariable(name: string, scope: VariableScope, where: { repository?: string; thread?: string }): Promise<boolean> {
    const query = new URLSearchParams({ name, scope })
    if (where.repository) query.set("repository", where.repository)
    if (where.thread) query.set("thread", where.thread)
    const answer = await this.#variableRequest("variables.remove", "DELETE", `${VARIABLES_PATHS.list(this.#accountId())}?${query}`)
    return VariableRemoveAnswerSchema.parse(answer).removed
  }

  /** This Mac takes (or stops taking) a project's variables for its own Threads; the devices that do now. */
  async variablesHere(repository: string, on: boolean): Promise<string[]> {
    const answer = await this.#variableRequest("variables.local", "PUT", VARIABLES_PATHS.local(this.#accountId()), { repository, on })
    return VariablesLocalAnswerSchema.parse(answer).devices
  }

  /**
   * The values of a project's variables for one of this Mac's own Threads of it, which only a Mac turned on for the
   * project gets: kept in the host's memory and given to the processes it starts, never shown, logged or answered.
   */
  async takeVariables(repository: string, thread?: string): Promise<VariablesTaken> {
    const answer = await this.#variableRequest("variables.take", "POST", VARIABLES_PATHS.take(this.#accountId()), thread ? { repository, thread } : { repository })
    return VariablesTakenSchema.parse(answer)
  }

  /**
   * A cloud Thread in this account, its machine working in a clone of `repository`. Made again under the same ID, it's
   * the same Thread. `prepare`: made ahead of its first message as the person writes it, and asked again while they
   * do; `ready` says whether its machine runs with its runtime connected. `harness`: the one its first message is for,
   * whose start its machine runs ahead as it boots.
   */
  async createThread(threadId: string, repository: CloudRepository, options: CloudThreadMaking = {}): Promise<{ ready: boolean; ended?: true }> {
    const body: JsonObject = { threadId, home: "cloud", repository }
    if (options.prepare) body.prepare = true
    if (options.harness) body.harness = options.harness
    if (options.folder) body.folder = options.folder
    if (options.standby) body.standby = true
    if (options.standby && options.standsByFor) body.standsByFor = options.standsByFor
    if (options.placeOn) body.placeOn = options.placeOn
    if (options.desktop) body.desktop = true
    const response = await this.#call(options.prepare ? "threads.prepare" : options.standby ? "threads.standby" : "threads.create", "POST", "/v1/threads", body)
    const answer = CreatedThreadSchema.safeParse(await response.json().catch(() => undefined))
    return { ready: answer.success && answer.data.ready === true, ...answer.success && answer.data.ended === true && { ended: true as const } }
  }

  /**
   * A move's checkpoint (or its carry, a bundle kept the same way), sent to the cloud Thread's records once: one the
   * account already has is answered without sending its bytes. The cloud keeps it only if its bytes are the ones its
   * hash names.
   */
  async sendCheckpoint(threadId: string, checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void): Promise<{ sent: boolean }> {
    return this.#sendCheckpointAt(`/v1/threads/${encodeURIComponent(threadId)}/records/checkpoints/${checkpoint.sha256}`, checkpoint, file, sent)
  }

  /**
   * A checkpoint kept beside this device's originals by its hash, as a cloud move's is beside its cloud Thread's
   * records: a cold Thread's worktree as it stood (`cold-worktrees.ts`), or a move's to another device, which reads it
   * from there. Only this device writes there; any device of the account reads it.
   */
  async sendDeviceCheckpoint(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void): Promise<{ sent: boolean }> {
    return this.#sendCheckpointAt(await this.#deviceCheckpointPath(checkpoint.sha256), checkpoint, file, sent)
  }

  /**
   * A cloud checkpoint's bundle (`@mako/protocol/device-checkpoints`), sent once by its hash: one the account holds
   * already is answered without its bytes. The account seals it at rest and keeps it only if its bytes are the ones the
   * hash names.
   */
  async sendCloudCheckpointBundle(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string): Promise<{ sent: boolean }> {
    return this.#sendCheckpointAt(deviceCheckpointBundlePath(await this.#ownDevice(), checkpoint.sha256), checkpoint, file, undefined, "checkpoints.bundle")
  }

  async outputHistory(series: string) {
    const response = await this.#call("artifacts.keep", "GET", `${OUTPUTS_PATH}/${OutputSeriesSchema.parse(series)}`)
    return OutputHistorySchema.parse(await response.json())
  }

  async outputRead(series: string, revision: number): Promise<string> {
    const response = await this.#call("artifacts.blob", "GET", `${OUTPUTS_PATH}/${OutputSeriesSchema.parse(series)}/${OutputNumberSchema.parse(revision)}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > OUTPUT_MAX_BYTES || createHash("sha256").update(bytes).digest("hex") !== response.headers.get("x-output-sha256"))
      throw new Error("The output did not match its receipt.")
    return bytes.toString("base64")
  }

  async outputKeep(write: OutputWrite) {
    const response = await this.#call("artifacts.record", "PUT", OUTPUTS_PATH, write)
    return OutputReceiptSchema.parse(await response.json())
  }

  /**
   * Whether one of this device's Threads keeps what its turns make (`@mako/protocol/run-artifacts`); `parent`, the
   * Thread that started it if it's a Fin, whose run its artifacts belong to.
   */
  async artifactKeep(thread: string, parent?: string): Promise<ArtifactKeep> {
    const response = await this.#call("artifacts.keep", "GET", `${threadArtifactsPath(thread)}/keep${artifactKeepQuery(thread, parent)}`, undefined, false, [404])
    // A cloud from before artifacts keeps none.
    if (response.status === 404) return { keep: false, used: { bytes: 0, files: 0 } }
    return ArtifactKeepSchema.parse(await response.json())
  }

  /** The account's shared Threads, live and lately stopped, newest first (`@mako/protocol/shares`). */
  async shares(): Promise<ManagedShare[]> {
    return managedShares(ShareListSchema.parse(await (await this.#call("shares.list", "GET", SHARES_PATH)).json()))
  }

  async shareOutput(start: OutputShareStart) {
    const request = OutputShareStartSchema.parse(start)
    return OutputListingSchema.parse(await (await this.#call("shares.output", "POST", SHARES_PATH, request)).json())
  }

  /**
   * A link anyone can open to watch one of the account's conversations, read-only and live: its live share if it has
   * one, else a new one. The account keeps what its turns make from now on, so the viewer sees it.
   */
  async shareThread(conversation: string, audience?: ShareAudience): Promise<ShareListing> {
    return ShareListingSchema.parse(await (await this.#call("shares.create", "POST", SHARES_PATH, { conversation, ...(audience && { audience }) })).json())
  }

  /** Who may open a share now: anyone with its link, or the people it names. Its link stays the same. */
  async changeShare(token: string, audience: ShareAudience): Promise<ShareListing> {
    return ShareListingSchema.parse(await (await this.#call("shares.change", "PATCH", sharePath(token), { audience })).json())
  }

  /** A share stopped: its link, its live view and its artifacts' URLs end at once. One stopped already stays stopped. */
  async stopShare(token: string): Promise<ManagedShare> {
    return ManagedShareSchema.parse(await (await this.#call("shares.stop", "DELETE", sharePath(token))).json())
  }

  /** The account's API keys (`@mako/protocol/public-api`), newest first, each with when it was last used; never a secret. */
  async apiKeys(): Promise<ApiKey[]> {
    return ApiKeyListSchema.parse(await (await this.#call("api-keys.list", "GET", KEYS_PATH)).json()).data
  }

  /**
   * Makes a key as the person, on this Mac. Its secret and webhook secret are in this answer alone: the account keeps
   * only their hashes, and this Mac keeps nothing of them, so the window that asked is the one place they're shown.
   */
  async makeApiKey(create: ApiKeyCreate): Promise<ApiKeyCreated> {
    const body = ApiKeyCreateSchema.parse(create)
    return ApiKeyCreatedSchema.parse(await (await this.#call("api-keys.make", "POST", KEYS_PATH, body)).json())
  }

  /** Revokes a key at once. One the account no longer has was revoked already, which is the end this asks for. */
  async revokeApiKey(id: string): Promise<void> {
    letGo(await this.#call("api-keys.revoke", "DELETE", `${KEYS_PATH}/${encodeURIComponent(id)}`, undefined, false, [404]))
  }

  /**
   * One request on the blob of a file a turn made (`ArtifactBlobRequest`): asked whether it's held, sent whole, or sent
   * in parts. Each is the same sent again, so a store's passing failure is tried again.
   */
  async artifactBlob(sha256: string, method: Parameters<ArtifactBlobRequest>[0], path: string, body?: ArtifactBlobBody): Promise<CloudResponse> {
    const sent = !body ? undefined : "json" in body ? { bytes: body.json.bytes } : new FileBody(body.file, body.bytes, undefined, { start: body.start, ...(body.headers && { headers: body.headers }) })
    const scope = this.#enrollment
    return this.#againOn5xx(() => this.#call("artifacts.blob", method, `${artifactBlobPath(sha256)}${path}`, sent, false, "any", undefined, scope))
  }

  /** A turn's manifest, once its files are sent: what the account keeps, lacks and skipped. */
  async recordArtifacts(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer> {
    const response = await this.#call("artifacts.record", "POST", threadArtifactsPath(manifest.thread), manifest)
    return ArtifactRecordAnswerSchema.parse(await response.json())
  }

  /** A Thread's newest cloud checkpoint, once its bundles are sent: kept, or refused naming a bundle the account lacks. */
  async keepCloudCheckpoint(record: DeviceCheckpoint): Promise<DeviceCheckpointAnswer> {
    const response = await this.#call("checkpoints.keep", "PUT", deviceCheckpointPath(await this.#ownDevice(), record.thread), record, false, [409])
    const answer = DeviceCheckpointAnswerSchema.safeParse(await response.json().catch(() => undefined))
    if (response.status === 409 && !answer.success) throw new CloudAccountError(await problemOf(response, "The Mako cloud refused that checkpoint."))
    if (!answer.success) throw new CloudAccountError("The Mako cloud's answer wasn't a checkpoint's.")
    return answer.data
  }

  /** This device keeps no cloud checkpoint of `thread` any more. */
  async dropCloudCheckpoint(thread: string): Promise<void> {
    letGo(await this.#call("checkpoints.drop", "DELETE", deviceCheckpointPath(await this.#ownDevice(), thread)))
  }

  /** Every Thread this device keeps a cloud checkpoint of, its newest record each; none from a cloud before the list. */
  async listCloudCheckpoints(): Promise<DeviceCheckpointList> {
    const response = await this.#call("checkpoints.list", "GET", deviceCheckpointsPath(await this.#ownDevice()), undefined, false, [404])
    if (response.status === 404) return { threads: [] }
    return DeviceCheckpointListSchema.parse(await response.json())
  }

  /** Whether this account keeps cloud checkpoints of idle Threads unless its person said; undefined from a cloud before them. */
  async checkpointPolicy(): Promise<boolean | undefined> {
    // Naming its safeguards: the account answers its default on only to a device that keeps them.
    const response = await this.#call("checkpoints.policy", "GET", checkpointPolicyPath(), undefined, false, [404])
    if (response.status === 404) return undefined
    return CheckpointPolicySchema.parse(await response.json()).default
  }

  /** The account's switch to move a quiet device's Threads to the cloud by itself; undefined from a cloud before it. */
  async autoContinue(): Promise<boolean | undefined> {
    const response = await this.#call("handoff.auto", "GET", "/v1/handoff/auto-continue", undefined, false, [404])
    if (response.status === 404) return undefined
    return AutoContinueSchema.parse(await response.json()).on
  }

  async setAutoContinue(on: boolean): Promise<boolean> {
    const response = await this.#call("handoff.auto", "PUT", "/v1/handoff/auto-continue", { on })
    return AutoContinueSchema.parse(await response.json()).on
  }

  async #ownDevice(): Promise<string> {
    const deviceId = await this.deviceId()
    if (!deviceId) throw new CloudAccountError(localWords("This Mac isn't connected to the Mako cloud."))
    return deviceId
  }

  /** The size of a checkpoint kept beside this device's originals, as the account answers it; null when it has none. */
  async deviceCheckpointBytes(sha256: string): Promise<number | null> {
    const held = await this.#againOn5xx(async () => this.#call("moves.checkpoint", "HEAD", await this.#deviceCheckpointPath(sha256), undefined, false, "any"))
    if (held.status === 404) return null
    if (held.status !== 200) throw new CloudAccountError(await problemOf(held, "The Mako cloud refused that."))
    const length = Number(held.headers.get("content-length") ?? Number.NaN)
    if (!Number.isSafeInteger(length)) throw new CloudAccountError("The Mako cloud didn't say the checkpoint's size.")
    return length
  }

  /** A checkpoint kept beside this device's originals, read whole into `file`; its bytes are checked where it's applied. */
  async readDeviceCheckpoint(sha256: string, file: string): Promise<void> {
    const response = await this.#call("moves.checkpoint-read", "GET", await this.#deviceCheckpointPath(sha256))
    if (!response.body) throw new CloudAccountError("The cloud sent no checkpoint.")
    await pipeline(Readable.fromWeb(response.body), createWriteStream(file))
  }

  async #deviceCheckpointPath(sha256: string): Promise<string> {
    const deviceId = await this.deviceId()
    if (!deviceId) throw new CloudAccountError(localWords("This Mac isn't connected to the Mako cloud."))
    return `/v1/devices/${encodeURIComponent(deviceId)}/originals/checkpoints/${sha256}`
  }

  async #sendCheckpointAt(path: string, checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void, route: CloudRoute = "moves.checkpoint"): Promise<{ sent: boolean }> {
    // Kept by its hash, so asking or sending again is the same: a store's passing failure (a 5xx, as the record store's "internal
    // error" once failed a released move, 2026-11-30) is tried again before the move is given up.
    const held = await this.#againOn5xx(() => this.#call(route, "HEAD", path, undefined, false, "any"))
    if (held.status === 200) return { sent: false }
    if (held.status !== 404) throw new CloudAccountError(await problemOf(held, "The Mako cloud refused that."))
    const put = await this.#againOn5xx(() => this.#call(route, "PUT", path, new FileBody(file, checkpoint.bytes, sent), false, "any"))
    if (!put.ok) throw new CloudAccountError(await problemOf(put, "The Mako cloud refused that."))
    return { sent: true }
  }

  /** A call whose repeat is the same, made again after a 5xx: three more times at most, half a second, one and two apart. */
  async #againOn5xx(call: () => Promise<CloudResponse>): Promise<CloudResponse> {
    for (const waitMs of [500, 1_000, 2_000]) {
      const response = await call()
      if (response.status < 500) return response
      await response.arrayBuffer().catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    }
    return call()
  }

  /** The cloud's promise never to take a move, or its claim if that came first. */
  async refuseMove(threadId: string, move: string, reason: string): Promise<MoveAnswer> {
    // Within what the cloud takes, or a refusal that can never be heard leaves the move unsettled for good.
    const response = await this.#call("moves.refuse", "POST", `/v1/threads/${encodeURIComponent(threadId)}/moves/${move}/refuse`, { reason: clipReason(reason) })
    return MoveAnswerSchema.parse(await response.json())
  }

  /** A checkpoint kept beside a cloud Thread's records, read whole into `file`; its bytes are checked where it's applied. */
  async readCheckpoint(threadId: string, sha256: string, file: string): Promise<void> {
    const response = await this.#call("moves.checkpoint-read", "GET", `/v1/threads/${encodeURIComponent(threadId)}/records/checkpoints/${sha256}`)
    if (!response.body) throw new CloudAccountError("The cloud sent no checkpoint.")
    await pipeline(Readable.fromWeb(response.body), createWriteStream(file))
  }

  /**
   * A cloud Thread's return to this Mac begun: from now it takes no work but its machine's departure. `to: "archive"`:
   * its person archives it, from this Mac, whichever device it came from; refused, saying why, while it works or moves.
   */
  async beginReturn(threadId: string, move: string, to?: "archive"): Promise<ReturnState> {
    return this.#returnStep("returns.begin", threadId, move, "", to ? { to } : {})
  }

  /** A return to the archive, released or with nothing to pack, archived: the cloud ends its machine and keeps its records. */
  async archiveReturn(threadId: string, move: string): Promise<ReturnState> {
    return this.#returnStep("returns.archive", threadId, move, "/archive", {})
  }

  /** The cloud Thread recorded released, with what its machine packed: nothing runs it in the cloud from now. */
  async releaseReturn(threadId: string, move: string, departure: ReturnDeparture): Promise<ReturnState> {
    return this.#returnStep("returns.release", threadId, move, "/release", ReturnReleaseRequestSchema.parse({ departure }))
  }

  /** A return given up before its release: the Thread goes on in the cloud as it was. */
  async cancelReturn(threadId: string, move: string, reason: string): Promise<ReturnState> {
    return this.#returnStep("returns.cancel", threadId, move, "/cancel", { reason: clipReason(reason) })
  }

  /** A released Thread this Mac couldn't take, given back: its machine runs it again. */
  async giveBackReturn(threadId: string, move: string, reason: string): Promise<ReturnState> {
    return this.#returnStep("returns.give-back", threadId, move, "/give-back", { reason: clipReason(reason) })
  }

  /** The return done: this Mac took the Thread, and the cloud ends its machine. */
  async finishReturn(threadId: string, move: string): Promise<ReturnState> {
    return this.#returnStep("returns.done", threadId, move, "/done", {})
  }

  /** What the cloud recorded for a return, if anything; undefined while it hasn't. */
  async returnState(threadId: string, move: string): Promise<ReturnState | undefined> {
    const response = await this.#call("returns.state", "GET", `/v1/threads/${encodeURIComponent(threadId)}/returns/${move}`, undefined, false, [404])
    return response.status === 404 ? undefined : ReturnStateSchema.parse(await response.json())
  }

  /**
   * What this device needs to take a cloud Thread another device moved there, or one that began there
   * (`ThreadTakingSchema`); undefined from a cloud that doesn't say, which the account's list stands in for.
   */
  async threadTaking(threadId: string): Promise<ThreadTaking | undefined> {
    const response = await this.#call("returns.taking", "GET", `/v1/threads/${encodeURIComponent(threadId)}/taking`, undefined, false, [404])
    return response.status === 404 ? undefined : ThreadTakingSchema.parse(await response.json())
  }

  /** One step of a return; a step the record has gone past is answered with the record, which the caller reads. */
  async #returnStep(route: CloudRoute, threadId: string, move: string, step: string, body: JsonValue): Promise<ReturnState> {
    const response = await this.#call(route, "POST", `/v1/threads/${encodeURIComponent(threadId)}/returns/${move}${step}`, body, false, [409])
    const answer: unknown = await response.json()
    if (response.status === 409) {
      const record = z.object({ record: ReturnStateSchema }).safeParse(answer)
      if (!record.success) throw new CloudAccountError(problemWords(ProblemSchema.safeParse(answer).data, "The cloud refused that step of the return."))
      return record.data.record
    }
    return ReturnStateSchema.parse(answer)
  }

  /** What the cloud answered a move, if it answered; undefined while it hasn't. */
  async moveAnswer(threadId: string, move: string, waitMs = 0): Promise<MoveAnswer | undefined> {
    // Held open at the cloud until there's an answer, within this call's own time.
    const wait = Math.min(waitMs, MOVE_ANSWER_WAIT_MS, REQUEST_MS - 3_000)
    const response = await this.#call("moves.answer", "GET", `/v1/threads/${encodeURIComponent(threadId)}/moves/${move}${wait > 0 ? `?wait=${wait}` : ""}`, undefined, false, [404])
    return response.status === 404 ? undefined : MoveAnswerSchema.parse(await response.json())
  }

  /** A continue of one of this Mac's Sessions the account carries (`CloudAccountMethods.continueState`). */
  async continueState(session: string, op: string, options: { carryOn?: boolean } = {}): Promise<ContinueState | undefined> {
    const path = `/v1/sessions/${encodeURIComponent(session)}/continue/${encodeURIComponent(op)}`
    const response = options.carryOn
      ? await this.#call("continues.carry-on", "POST", path, {}, false, [404])
      : await this.#call("continues.state", "GET", path, undefined, false, [404])
    return response.status === 404 ? undefined : ContinueStateSchema.parse(await response.json())
  }

  /**
   * One ask of the account's continue routes for a press made here (`carryContinue`), sent under the correlation ID the
   * press keeps: its status and its JSON, a refusal's included, which the press reads.
   */
  async askContinue(route: "continues.offer" | "continues.press" | "continues.follow", method: "GET" | "POST", path: string, correlationId: string): Promise<{ status: number; body: unknown }> {
    const response = await this.#call(route, method, path, method === "POST" ? {} : undefined, false, "any", correlationId)
    return { status: response.status, body: await response.json().catch(() => undefined) }
  }

  /**
   * A move handed to the cloud to carry through, once this Mac sent what only it has and released the Thread
   * (`MoveHandOverRequest`): how it stands there. Posted again, the first stands.
   */
  async handOverMove(threadId: string, move: string, request: MoveHandOverRequest): Promise<MoveHandOverState> {
    // The handoff goes as JSON carries it: a field left undefined isn't sent.
    const body = MoveHandOverRequestSchema.parse({ ...request, claim: { ...request.claim, handoff: JSON.parse(JSON.stringify(request.claim.handoff)) } })
    const response = await this.#call("moves.hand-over", "POST", `/v1/threads/${encodeURIComponent(threadId)}/moves/${move}/hand-over`, body)
    return MoveHandOverStateSchema.parse(await response.json())
  }

  /**
   * Where a device's session records are kept in the account: this Mac's own, which it keeps in step with its listed
   * Sessions, or another device's, which this Mac reads a Session's copy from while that device is off.
   */
  async deviceRecords(deviceId: string): Promise<RecordsLink> {
    const base = new URL(`/v1/devices/${encodeURIComponent(deviceId)}/records`, this.#require()).toString()
    return this.#recordsLink(base)
  }

  /**
   * Where a device's originals are kept in the account: the records of its Sessions in the sync window, as their
   * harnesses wrote them, beside its copies but apart from them, so reading a copy never pulls records.
   */
  async deviceOriginals(deviceId: string): Promise<RecordsLink> {
    const base = new URL(`/v1/devices/${encodeURIComponent(deviceId)}/originals`, this.#require()).toString()
    return this.#recordsLink(base)
  }

  /** A records link at `base` under this Mac's connection token, with when the token is due for renewal (`renewAtMs`). */
  async #recordsLink(base: string): Promise<RecordsLink> {
    const token = await this.#connectionToken()
    const renewAt = this.#token?.token === token ? this.#token.renewAt : undefined
    return { id: base, base, authorization: `Bearer ${token}`, ...renewAt !== undefined && { renewAt } }
  }

  /** Where a cloud Thread's session records are kept, as this Mac's device reaches them, for sending a move's. */
  async threadRecords(threadId: string): Promise<RecordsLink> {
    const base = new URL(`/v1/threads/${encodeURIComponent(threadId)}/records`, this.#require()).toString()
    return this.#recordsLink(base)
  }

  /**
   * Project bases for the account's repositories, asked for ahead of their first cloud Thread: each is made in the
   * background, and a Thread whose base isn't ready yet clones as before.
   */
  async askBases(repositories: CloudRepository[]): Promise<void> {
    letGo(await this.#call("bases.ask", "POST", "/v1/bases", { repositories }))
  }

  /**
   * A project's cloud snapshot setup: how its snapshot stands and its builds, a build's log, a build made again with the
   * setup published now, or a test build from a branch or commit. Null from a cloud that keeps no setup builds.
   */
  async setupStatus(repository: SetupRepository): Promise<SetupStatus | null> {
    const response = await this.#call("setup.status", "POST", SETUP_BUILD_PATHS.status, { repository }, false, [404])
    if (response.status === 404) return null
    return SetupStatusSchema.parse(await response.json())
  }

  async setupLog(repository: SetupRepository, build: string): Promise<string> {
    const response = await this.#call("setup.log", "POST", SETUP_BUILD_PATHS.log, { repository, build })
    return SetupLogSchema.parse(await response.json()).log
  }

  async setupRebuild(repository: SetupRepository): Promise<SetupStatus> {
    const response = await this.#call("setup.rebuild", "POST", SETUP_BUILD_PATHS.rebuild, { repository })
    return SetupStatusSchema.parse(await response.json())
  }

  async setupTest(repository: SetupRepository, ref: string): Promise<SetupStatus> {
    const response = await this.#call("setup.test", "POST", SETUP_BUILD_PATHS.test, { repository, ref })
    return SetupStatusSchema.parse(await response.json())
  }

  /**
   * Says whether the person is at this Mac (`cloud-attention.ts`): a notice for them waits in the account while they
   * are. A gateway from before notices doesn't know the route, and is left alone.
   */
  async attend(attending: boolean): Promise<void> {
    letGo(await this.#call("attention.put", "PUT", "/v1/attention", { attending }, false, [404]))
  }

  /**
   * How the cloud stands each of these repositories' bases, read without asking for them again: one it hasn't heard of
   * reads `unknown`. Null from a cloud older than saying it.
   */
  async baseStandings(repositories: CloudRepository[]): Promise<Array<{ repository: CloudRepository; standing: BaseStanding }> | null> {
    if (!repositories.length) return []
    const response = await this.#call("bases.standing", "POST", "/v1/bases/standing", { repositories }, false, [404])
    if (response.status === 404) return null
    return BaseStandingsSchema.parse(await response.json()).bases
  }

  /**
   * Asks the cloud again what the account has, now rather than at the next connection token: an invite, or later a
   * payment, reaches this Mac at once when the person asks. The answer comes as the account's state changes.
   */
  async checkPlan(): Promise<CloudAccount> {
    await this.#ready
    if (this.#state.status !== "signed-in") return this.account()
    this.#token = undefined
    await this.#connectionToken()
    return this.account()
  }

  /**
   * This Mac is going away (`QuietNote`): each of its Threads with a turn parked, the Sessions it holds at their
   * generations, and the checkpoint the cloud acknowledged, which the account may continue it from while this Mac is
   * quiet. It releases nothing. The same note again is the same note. A gateway that takes no notes yet answers 404:
   * `unserved`, and nothing is continued. A Thread's `project` goes only to a gateway whose link last agreed
   * `QUIET_PROJECT_LINK_VERSION`, and its `others` and `projectFrom` only to one that agreed 26: one before refuses the
   * whole note, so to any other the Thread goes without them. One whose folder no machine can make names its places only
   * to one that said it continues from them (`takesCloudPlace`): to any other it goes with no checkpoint either, so it waits for this
   * Mac rather than go on in a folder this Mac's isn't. `record` is handed the very note that's about to go, as it
   * goes, before it does: what a going-away records (`CloudReadiness.noted`) is exactly what was sent, whatever version
   * the link agreed meanwhile. One that fails sends nothing.
   */
  async quiet(note: QuietNote, record?: (sent: QuietNote) => Promise<void>): Promise<QuietAnswer | "unserved"> {
    const deviceId = await this.deviceId()
    if (!deviceId) throw new CloudAccountError(localWords("This Mac isn't signed in to Mako."))
    const sent = QuietNoteSchema.parse(this.#noteFor(note))
    await record?.(sent)
    const response = await this.#call("devices.quiet", "POST", `/v1/devices/${encodeURIComponent(deviceId)}/quiet`, sent, false, [404])
    if (response.status === 404) return "unserved"
    return QuietAnswerSchema.parse(await response.json())
  }

  /** The note as this gateway takes it: a Thread's `project`, `others`, `projectFrom` and places each only where its link agreed the version that carries it. */
  #noteFor(note: QuietNote): QuietNote {
    const agreed = this.#agreed ?? 0
    const project = agreed >= QUIET_PROJECT_LINK_VERSION || !note.threads.some((thread) => thread.project !== undefined)
    const others = agreed >= QUIET_OTHERS_LINK_VERSION || !note.threads.some((thread) => thread.others !== undefined)
    // The folder `project` mirrors goes only with `project`, to a gateway that places Sessions by it.
    const from = (project && agreed >= QUIET_PROJECT_FROM_LINK_VERSION) || !note.threads.some((thread) => thread.projectFrom !== undefined)
    // Where the machine holds a folder it can't make, to a gateway that continues a Thread there.
    const places = this.takesCloudPlace() || !note.threads.some((thread) => namesCloudPlace(thread) || thread.sessions.some((session) => session.folder !== undefined))
    if (project && others && from && places) return note
    this.#options.log?.("a quiet note's project folders left out: the gateway's link hasn't agreed them", { agreed: this.#agreed ?? "none", ...(!project && { project: "left out" }), ...(!others && { others: "left out" }), ...(!from && { projectFrom: "left out" }), ...(!places && { places: "left out" }) })
    return {
      ...note,
      threads: note.threads.map((thread) => {
        const without = { ...thread }
        if (!project) delete without.project
        if (!others) delete without.others
        if (!from) delete without.projectFrom
        if (!places) without.sessions = sessionsAt(thread.sessions)
        if (!places && namesCloudPlace(thread)) for (const said of ["checkpoint", "others", "project", "projectFrom"] as const) delete without[said]
        return without
      }),
    }
  }

  /**
   * How this device could be woken from another of the account's devices (`@mako/protocol/wake`), kept by the account
   * with its record and listed with it. `unserved` from a cloud that keeps none yet.
   */
  async putWake(facts: WakeFacts): Promise<"sent" | "unserved"> {
    const deviceId = await this.deviceId()
    if (!deviceId) throw new CloudAccountError(localWords("This Mac isn't signed in to Mako."))
    const response = await this.#call("devices.wake", "PUT", `/v1/devices/${encodeURIComponent(deviceId)}/wake`, WakeFactsSchema.parse(facts), false, [404])
    return response.status === 404 ? "unserved" : "sent"
  }

  /**
   * This Mac is back, and asks who owns each Session it holds before it runs any (`OwnerAsk`): `yours`, `departed` to a
   * continue it joins, or `unknown`. Asking ends this Mac's quiet. `unserved` from a gateway that doesn't answer it yet.
   */
  async owner(ask: OwnerAsk): Promise<OwnerAnswer | "unserved"> {
    const deviceId = await this.deviceId()
    if (!deviceId) throw new CloudAccountError(localWords("This Mac isn't signed in to Mako."))
    const response = await this.#call("devices.owner", "POST", `/v1/devices/${encodeURIComponent(deviceId)}/owner`, OwnerAskSchema.parse(ask), false, [404])
    if (response.status === 404) return "unserved"
    return OwnerAnswerSchema.parse(await response.json())
  }

  /** Whether the account holds Fins' notices, as far as this Mac knows: its runtime's link last agreed `TREE_NOTICES_LINK_VERSION`. */
  holdsTreeNotices(): boolean {
    return (this.#agreed ?? 0) >= TREE_NOTICES_LINK_VERSION
  }

  /**
   * A notice of a Fin this Mac runs, posted to the account for its Apex's Session on this Mac's own credential
   * (`TREE_NOTICES_PATH`): admitted or refused at once, a `rate` refusal saying how long to wait (`retry-after`, in
   * seconds). `unserved` from a gateway with no path for a device's notices.
   */
  async postTreeNotice(notice: JsonValue): Promise<{ answer: TreeNoticeAnswer; retryAfterMs?: number } | "unserved"> {
    const response = await this.#call("tree.notice", "POST", TREE_NOTICES_PATH, notice, false, [404])
    if (response.status === 404) return "unserved"
    const seconds = Number(response.headers.get("retry-after"))
    return { answer: TreeNoticeAnswerSchema.parse(await response.json()), ...(Number.isFinite(seconds) && seconds > 0 && { retryAfterMs: Math.ceil(seconds * 1_000) }) }
  }

  /** Whether a move to the cloud carries an Apex's tree, as far as this Mac knows: its runtime's link last agreed `APEX_TREE_MOVE_LINK_VERSION`. */
  carriesTree(control = false): boolean {
    if (control) return (this.#agreed ?? 0) >= APEX_CLOUD_CONTROL_LINK_VERSION
    return (this.#agreed ?? 0) >= APEX_TREE_MOVE_LINK_VERSION
  }

  /** Whether the account continues a Thread at the folders its device names on the machine, as its gateway said when this Mac's runtime last linked (`enrolled`'s `cloudPlace`). */
  takesCloudPlace(): boolean {
    return this.#cloudPlace
  }

  /** Whether the account holds mail between Apexes, as far as this Mac knows: its runtime's link last agreed `APEX_MAIL_LINK_VERSION`. */
  holdsApexMail(): boolean {
    return (this.#agreed ?? 0) >= APEX_MAIL_LINK_VERSION
  }

  /**
   * A message from one of this Mac's Apexes to another's Session, posted to the account on this Mac's own credential
   * (`APEX_MAIL_PATH`): admitted or refused at once. `unserved` from a gateway with no path for it.
   */
  async postApexMail(mail: JsonValue): Promise<ApexMailAnswer | "unserved"> {
    const response = await this.#call("apex.mail", "POST", APEX_MAIL_PATH, mail, false, [404])
    return response.status === 404 ? "unserved" : ApexMailAnswerSchema.parse(await response.json())
  }

  /** Whether the account holds the land lease, as far as this Mac knows: its runtime's link last agreed `APEX_CLOUD_CONTROL_LINK_VERSION`. */
  holdsLandLeases(): boolean {
    return (this.#agreed ?? 0) >= APEX_CLOUD_CONTROL_LINK_VERSION
  }

  /**
   * This Mac's turn at a base across the account (`LAND_LEASE_PATH`), taken or let go on its own credential: answered at
   * once. `unserved` from a gateway with no path for it.
   */
  async landLease(ask: LandLeaseAsk): Promise<LandLeaseAnswer | "unserved"> {
    const response = await this.#call("land.lease", "POST", LAND_LEASE_PATH, LandLeaseAskSchema.parse(ask), false, [404])
    return response.status === 404 ? "unserved" : LandLeaseAnswerSchema.parse(await response.json())
  }

  /** This Mac's account, while it's signed in: what its Apexes' mail says it's sent in. */
  accountId(): string | undefined {
    return this.#stored?.account.id
  }

  /** Older gateways have no independent record to compare. */
  async treeEvidence(ask: TreeEvidenceAsk) {
    const response = await this.#call("tree.evidence", "POST", TREE_EVIDENCE_PATH, TreeEvidenceAskSchema.parse(ask), false, [404])
    return response.status === 404 ? null : TreeEvidenceSchema.parse(await response.json())
  }

  /**
   * The account's record of a Fin this Mac placed elsewhere, kept or ended (`TREE_EDGES_PATH`), which only the device
   * that owns the Fin's Apex's Session is answered. `unserved` from a gateway that keeps no records.
   */
  async treeEdge(ask: TreeEdgeAsk): Promise<TreeEdgeAnswer | "unserved"> {
    const response = await this.#call("tree.edge", "POST", TREE_EDGES_PATH, TreeEdgeAskSchema.parse(ask), false, [404])
    return response.status === 404 ? "unserved" : TreeEdgeAnswerSchema.parse(await response.json())
  }

  /**
   * What the account's runs say binds the tree of a Fin's lead (`API_RUN_BOUND_PATH`): a device's own check of the
   * binding a placed Fin's start brought. `unserved` from a gateway that keeps no API runs.
   */
  async apiRunBound(ask: ApiRunBoundAsk): Promise<ApiRunBoundAnswer | "unserved"> {
    const response = await this.#call("api-runs.bound", "POST", API_RUN_BOUND_PATH, ApiRunBoundAskSchema.parse(ask), false, [404])
    return response.status === 404 ? "unserved" : ApiRunBoundAnswerSchema.parse(await response.json())
  }

  /**
   * A Thread of an API run's tree sent work to an Apex on this device (`API_RUN_HANDED_PATH`), mail the account never
   * carried: so that message's answering turn's Fins placed elsewhere are held to the run's key. `unserved` from a
   * gateway that keeps no API runs.
   */
  async apiRunHanded(handed: ApiRunHanded): Promise<ApiRunHandedAnswer | "unserved"> {
    const response = await this.#call("api-runs.handed", "POST", API_RUN_HANDED_PATH, ApiRunHandedSchema.parse(handed), false, [404])
    return response.status === 404 ? "unserved" : ApiRunHandedAnswerSchema.parse(await response.json())
  }

  /** This Mac's device in the account, while it's signed in. */
  async deviceId(): Promise<string | undefined> {
    await this.#ready
    return !this.#closed && this.#state.status === "signed-in" ? this.#state.device.id : undefined
  }

  #signInsPath(): string {
    return `${this.#accountPath()}/sign-ins`
  }

  #accountPath(): string {
    return `/v1/accounts/${encodeURIComponent(this.#accountId())}`
  }

  #accountId(): string {
    if (!this.#stored) throw new CloudAccountError(localWords("This Mac isn't signed in to Mako."))
    return this.#stored.account.id
  }

  /** The browsers signed in to the account on the cloud's pages, the one used last first. */
  async browserSessions(): Promise<CloudBrowserSession[]> {
    return BrowserSessionsSchema.parse(await (await this.#call("browsers.list", "GET", "/v1/browser-sessions")).json()).sessions
  }

  /** One browser signed out of the account's pages at once; one already signed out counts as done. */
  async endBrowserSession(id: string): Promise<void> {
    letGo(await this.#call("browsers.end", "DELETE", `/v1/browser-sessions/${encodeURIComponent(id)}`, undefined, false, [404]))
  }

  /** Every browser signed out of the account's pages; the account's devices, this Mac included, stay signed in. */
  async endBrowserSessions(): Promise<number> {
    return EndedSchema.parse(await (await this.#call("browsers.end", "DELETE", "/v1/browser-sessions")).json()).ended
  }

  /** A trusted peer asks this host to apply its own setting. Only this host's connection writes it. */
  async setDeviceApiRuns(id: string, accept: boolean): Promise<{ accept: boolean }> {
    if (id !== await this.deviceId()) throw new CloudAccountError("Only this device can set whether it accepts API runs.")
    letGo(await this.#call("devices.api-runs", "PUT", `/v1/devices/${encodeURIComponent(id)}/api-runs`, { accept }))
    return { accept }
  }

  /** Removing this Mac is signing out; any other device of the account is cut off within seconds. */
  async removeDevice(id: string): Promise<CloudAccount> {
    if (this.#stored?.device.id === id) return this.signOut()
    letGo(await this.#call("devices.remove", "DELETE", `/v1/devices/${encodeURIComponent(id)}`))
    return this.account()
  }

  /**
   * Signs this Mac out: here at once, and in the cloud, which removes the device so its credential works nowhere. One
   * the cloud didn't hear (unreachable, or failing) is kept sealed as unfinished and asked again until the cloud has
   * removed the device, so a sign-out never leaves a working credential behind.
   */
  async signOut(): Promise<CloudAccount> {
    await this.#ready
    const stored = this.#stored
    let unfinished: UnfinishedSignOut | undefined
    const leaving = this.#enrollment
    this.#leaving = leaving
    try {
      if (stored) {
        // Said first, so the account's other devices stop waiting on this one at once, whether or not the removal lands.
        this.#goingQuiet("sign-out")
        try {
          letGo(await this.#call("devices.remove", "DELETE", `/v1/devices/${encodeURIComponent(stored.device.id)}`, undefined, false, [401, 404]))
        } catch (error) {
          this.#options.log?.("cloud sign-out didn't reach the cloud; it's finished later", { error: errorMessage({ error }) })
          unfinished = { version: 1, cloud: stored.cloud, credential: stored.credential, device: stored.device.id }
          await this.#keepUnfinished(unfinished)
        }
      }
      await this.#forget()
    } finally {
      if (this.#leaving === leaving) this.#leaving = undefined
    }
    if (unfinished) {
      this.#set({ status: "signed-out", finishing: true })
      this.#finishSignOutSoon(0)
    }
    return this.account()
  }

  async #keepUnfinished(unfinished: UnfinishedSignOut): Promise<void> {
    const { secrets, secretName } = this.#options
    if (await secrets.durable()) await secrets.write("mako-sign-in", `${secretName}.signing-out`, JSON.stringify(unfinished))
    else this.#unfinished = unfinished
  }

  /** Asks the cloud again to remove a device this Mac signed out of, after `ms`; once at a time. */
  #finishSignOutSoon(ms = SIGN_OUT_RETRY_MS): void {
    if (this.#closed || this.#finishing) return
    this.#finishing = setTimeout(() => {
      this.#finishing = undefined
      void this.#finishSignOut()
    }, ms)
    this.#finishing.unref()
  }

  /**
   * The unfinished sign-out, finished: the credential buys a token and the device is removed with it. A credential the
   * cloud no longer takes, or a device it no longer has, means it's done already. Anything else is asked again.
   */
  async #finishSignOut(): Promise<void> {
    const { secrets, secretName } = this.#options
    const record = this.#unfinished ?? (await secrets.read("mako-sign-in", `${secretName}.signing-out`).then((found) => (found ? UnfinishedSignOutSchema.parse(JSON.parse(found.value)) : undefined), () => undefined))
    if (!record || this.#closed) return
    const cloud = this.#cloud
    if (!cloud || record.cloud !== cloud.origin) return
    const done = async () => {
      this.#unfinished = undefined
      await secrets.delete("mako-sign-in", `${secretName}.signing-out`).catch(() => undefined)
      this.#options.log?.("cloud sign-out finished: the device is removed", { device: record.device })
      if (this.#state.status === "signed-out" && this.#state.finishing) this.#set({ status: "signed-out" })
    }
    try {
      const refreshed = await this.#fetch("devices.token", new URL("/v1/devices/token", cloud), {
        method: "POST",
        headers: { authorization: `Bearer ${record.credential}`, accept: "application/json" },
        redirect: "error",
        answerMs: REQUEST_MS,
      })
      if (refreshed.status === 401) {
        letGo(refreshed)
        return await done()
      }
      if (!refreshed.ok) throw new CloudAccountError(await problemOf(refreshed, "The Mako cloud didn't answer."))
      const { connection } = RefreshSchema.parse(await refreshed.json())
      const removed = await this.#fetch("devices.remove", new URL(`/v1/devices/${encodeURIComponent(record.device)}`, cloud), {
        method: "DELETE",
        headers: { authorization: `Bearer ${connection.token}`, accept: "application/json" },
        redirect: "error",
        answerMs: REQUEST_MS,
      })
      if (removed.ok || removed.status === 401 || removed.status === 404) {
        letGo(removed)
        return await done()
      }
      throw new CloudAccountError(await problemOf(removed, "The Mako cloud didn't answer."))
    } catch (error) {
      this.#options.log?.("cloud sign-out still unfinished; asking again", { error: errorMessage({ error }) })
      if (this.#state.status === "signed-out" && !this.#state.finishing && !this.#state.notice) this.#set({ status: "signed-out", finishing: true })
      this.#finishSignOutSoon()
    }
  }

  /** Where no native monitor runs, use the direct listener's existing address check. */
  addressesChanged(): void {
    if (!this.#networkWatch) this.#pathChanged()
  }

  /** A switch generates several address and route notifications. Batch from the first without extending the window. */
  #pathChanged(): void {
    if (this.#closed || !this.#accountLink || this.#networkBurst || Date.now() < this.#networkQuietUntil) return
    this.#freshRefresh = Boolean(this.#pool)
    this.#networkBurst = setTimeout(() => {
      this.#networkBurst = undefined
      this.#checkLinks("path")
    }, NETWORK_BURST_MS)
  }

  /** A viewer can lose its socket while both of this device's own links keep answering. */
  #checkLinks(reason: "path" | "network"): void {
    this.#tokenTime = undefined
    this.#pathAt = performance.now()
    this.#accountLink?.wake(reason)
    this.#runtimeLink?.wake(reason)
    for (const session of this.#sessions) session.wake()
  }

  #resetNetworkBurst(quietUntil = 0): void {
    this.#networkQuietUntil = quietUntil
    this.#freshRefresh = false
    clearTimeout(this.#networkBurst)
    this.#networkBurst = undefined
  }

  /** After sleep, reconnect now rather than at the next backoff step. */
  wake(): void {
    if (this.#state.status === "signed-out" && this.#state.finishing && this.#finishing) {
      clearTimeout(this.#finishing)
      this.#finishing = undefined
      this.#finishSignOutSoon(0)
    }
    if (this.#state.status !== "signed-in" || this.#closed) return
    const stale = this.#pool
    this.#pool = undefined
    void stale?.destroy().catch(() => undefined)
    this.#resetNetworkBurst()
    this.#checkLinks("network")
  }

  /**
   * The round trip a viewer's dial to the cloud is timed at before its connection shows its own: the longest the
   * account's links show for the path now, or, while neither does (before they open, or between a pause and their
   * first answer), what asking for the connection's token took. That request reached the same cloud just before, but it
   * also paid for its own connection and the cloud's work, so it stands in only when nothing closer does. It stands for
   * a minute, as a link's round trip does, and a wake or a network change drops it: none from then until a link
   * answers or a token is asked for afresh.
   */
  dialRoundTrip(): number | undefined {
    const from = this.#measuresFrom
    const token = this.#tokenTime && this.#tokenTime.at >= from && standsAt(this.#tokenTime.at, performance.now()) ? this.#tokenTime.ms : undefined
    return longest([this.#accountLink?.roundTrip(from), this.#runtimeLink?.roundTrip(from)]) ?? token
  }

  /** Whether the account's link is open and heard from within a ping (`CloudLink.heard`). */
  accountHeard(): boolean {
    return this.#accountLink?.heard ?? false
  }

  /**
   * The account's link tried now if it isn't heard (`CloudLink.reach`); false with no link to try, signed out. The
   * runtime's link is tried now too: the account holds this Mac quiet until its runtime is back, and an owner check
   * waiting on that would otherwise wait out the runtime's backoff (25 s and more after a while offline) and give up.
   */
  reachAccount(): Promise<boolean> {
    this.#runtimeLink?.wake()
    return this.#accountLink?.reach() ?? Promise.resolve(false)
  }

  /** Ownership work began or ended: update the account link's short probe, without changing runtime presence. */
  checkAccountWaiting(): void {
    this.#accountLink?.checkWaiting()
  }

  /**
   * This Mac is going to sleep, or shutting down: its runtime says so to the cloud while it still can, so the account's
   * other devices take it as quiet at once (`going-quiet`), and its link stays closed until the wake. A gateway too old
   * for the frame sees the link close cleanly, and the device goes quiet after the usual wait.
   */
  leaving(why: "sleep" | "quit"): void {
    if (this.#state.status !== "signed-in" || this.#closed) return
    // A cancelled sleep releases the hold at the same time as the runtime's own quiet period.
    this.#resetNetworkBurst(why === "quit" ? Infinity : Date.now() + QUIET_HOLD_MS)
    this.#goingQuiet(why)
    this.#runtimeLink?.quiet()
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#goingQuiet("quit")
    this.#closed = true
    this.#arrivals.close()
    this.#inlineSave?.()
    this.#inlineSave = undefined
    if (this.#seenSave) {
      this.#seenSave?.()
      this.#seenSave = undefined
      this.#saveSeen()
    }
    const requiredWrites = this.#writes, cursorWrites = this.#cursorWrites
    const checkpoint = this.#inlineStop
    this.#saveInline(true)
    if (this.#finishing) clearTimeout(this.#finishing)
    if (this.#signIn) this.#endSignIn()
    this.#disconnect()
    void this.#pool?.close().catch(() => undefined)
    const checkpointWrite = this.#writes
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        // Also release an hourly checkpoint already waiting for the broker when quit began.
        checkpoint.abort(new Error("The quit checkpoint's deadline passed"))
        this.#options.log?.("cloud account quit cursor checkpoint skipped; older builds may replay more events", { waitMs: QUIT_INLINE_MS })
        resolve()
      }, QUIT_INLINE_MS)
    })
    // Real credential saves and the sidecar still drain; only optional rollback checkpoints are cancelled.
    const credentialWrites = requiredWrites.then(() => Promise.race([checkpointWrite, deadline]))
    return this.#closing = Promise.all([credentialWrites, cursorWrites]).then(() => undefined).finally(() => clearTimeout(timer))
  }

  // Signing in.

  async #enroll(code: string, verifier: string): Promise<void> {
    const cloud = this.#require()
    // The enrolment brings the first connection token: what it took times the first dial, as a refresh's would.
    const asked = performance.now()
    const response = await this.#fetch("devices.enroll", new URL("/v1/devices/enroll", cloud), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ code, codeVerifier: verifier }),
      redirect: "error",
      answerMs: REQUEST_MS,
    })
    if (!response.ok) throw new CloudAccountError(await problemOf(response, "Mako couldn't finish signing in. Try again."))
    this.#tokenAnswered(asked)
    await this.#signedIn(EnrollmentSchema.parse(await response.json()))
  }

  /** A device the cloud just enrolled, by a browser's sign-in or a code: its credential kept, and its links opened. */
  async #signedIn(enrollment: z.infer<typeof EnrollmentSchema>): Promise<void> {
    const stored: Stored = { version: 1, cloud: this.#require().origin, credential: enrollment.credential, device: enrollment.device, account: enrollment.account }
    this.#seen = undefined
    this.#persisted = undefined
    this.#checkpointSource = undefined
    this.#inlineAt = undefined
    this.#inlineSave?.()
    this.#inlineSave = undefined
    const saved = await this.#save(stored)
    const kept = this.#options.fixture ? "fixture" : saved ? "keychain" : "memory"
    this.#token = hold(enrollment.connection)
    this.#enrolled(stored)
    this.#set({ status: "signed-in", account: enrollment.account, device: enrollment.device, connection: "connecting", runtime: this.#runtimeWanted(stored) ? "connecting" : "off", kept })
    this.#options.log?.("cloud signed in", { device: enrollment.device.id, kept })
    this.#connect()
  }

  /** Graceful lets the browser's last redirect finish; cancelling or timing out cuts it. */
  #endSignIn(notice?: CloudSignedOutNotice, { graceful = false } = {}): void {
    const signIn = this.#signIn
    if (!signIn) return
    this.#signIn = undefined
    clearTimeout(signIn.timer)
    signIn.server.close()
    if (!graceful) signIn.server.closeAllConnections()
    if (this.#state.status === "signing-in") this.#set(notice ? { status: "signed-out", notice } : { status: "signed-out" })
  }

  // The credential.

  async #resume(): Promise<void> {
    // A sign-out the cloud hadn't heard of when Mako last ran is finished first, whatever else this Mac does.
    void this.#finishSignOut()
    const stored = await this.#load().catch((error) => {
      this.#options.log?.("cloud sign-in couldn't be read back", { error: messageOf(error, "unknown") })
      return undefined
    })
    if (!stored || this.#closed) return
    this.#enrolled(stored)
    this.#seen = stored.seen
    this.#scheduleInline()
    this.#set({ status: "signed-in", account: stored.account, device: stored.device, connection: "connecting", runtime: this.#runtimeWanted(stored) ? "connecting" : "off", kept: "keychain" })
    this.#connect()
  }

  async #load(): Promise<Stored | undefined> {
    const { secrets, secretName } = this.#options
    let record: SecretRecord | null
    try {
      record = await secrets.read("mako-sign-in", secretName)
    } catch (error) {
      if (error instanceof SecretLocked && error.reason === "unavailable") return undefined
      throw error
    }
    if (!record) return undefined
    const stored = StoredSchema.parse(JSON.parse(record.value))
    if (stored.cloud !== this.#cloud?.origin) return undefined
    this.#persisted = stored
    this.#checkpointSource = stored
    const savedAt = Date.parse(record.savedAt)
    this.#inlineAt = stored.seen === undefined ? undefined : Number.isFinite(savedAt) ? savedAt : this.#eventClock.now()
    const cursor = await this.#options.eventCursors.read(eventScope(stored)).catch((error: Error) => {
      this.#options.log?.("cloud account event cursor not read; following from the saved credential", { error: error.message })
      return undefined
    })
    const seen = Math.max(stored.seen ?? 0, cursor ?? 0)
    return seen ? { ...stored, seen } : stored
  }

  /**
   * False when the keychain is unavailable: the credential then lives in memory, until Mako quits. Written after any
   * write before it, with the last account event heard.
   */
  #save(stored: Stored): Promise<boolean> {
    const write = this.#writes.then(async () => {
      const saved = await this.#writeCredential(stored)
      this.#checkpointSource = stored
      return saved
    })
    this.#writes = write.catch(() => undefined)
    return write
  }

  /** Called only in the write queue, including by rare legacy-cursor checkpoints. */
  async #writeCredential(stored: Stored, signal?: AbortSignal): Promise<boolean> {
    const { secrets, secretName } = this.#options
    if (!(await secrets.durable())) return false
    signal?.throwIfAborted()
    const seen = this.#seen
    const kept = seen === undefined ? stored : { ...stored, seen }
    await secrets.write("mako-sign-in", secretName, JSON.stringify(kept), signal ? { signal } : undefined)
    this.#persisted = kept
    if (seen !== undefined) this.#inlineAt = this.#eventClock.now()
    this.#scheduleInline()
    return true
  }

  /** Keep rollback readers within an hour, without replacing the grant on every stream checkpoint. */
  #scheduleInline(): void {
    this.#inlineSave?.()
    this.#inlineSave = undefined
    if (this.#closed || this.#options.links === false || !this.#stored || !this.#persisted || this.#seen === undefined || this.#seen <= (this.#persisted.seen ?? 0)) return
    const remaining = this.#inlineAt === undefined ? 0 : Math.max(0, Math.min(INLINE_SEEN_MS, this.#inlineAt + INLINE_SEEN_MS - this.#eventClock.now()))
    if (remaining === 0) return this.#saveInline()
    this.#inlineSave = this.#eventClock.after(remaining, () => { this.#inlineSave = undefined; this.#saveInline() })
  }

  #saveInline(shutdown = false): void {
    if (this.#options.links === false) return // Status inspection never owns or changes the credential.
    const scope = this.#stored && eventScope(this.#stored)
    if (!scope) return
    const signal = this.#inlineStop.signal
    const write = this.#writes.then(async () => {
      signal?.throwIfAborted()
      const current = this.#stored, persisted = this.#persisted, source = this.#checkpointSource, seen = this.#seen
      if ((!shutdown && this.#closed) || !current || !persisted || !source || seen === undefined || seen <= (persisted.seen ?? 0)) return
      // The queued request must not cross a sign-out/re-enrollment or restore a credential superseded in this queue.
      if (!hasEventScope(current, scope) || !hasEventScope(persisted, scope) || !hasEventScope(source, scope)) return
      if (!shutdown && this.#inlineAt !== undefined && this.#eventClock.now() - this.#inlineAt < INLINE_SEEN_MS) return this.#scheduleInline()
      // Bound attempts too: a failed or ambiguous save must not turn the two-second checkpoint into a retry loop.
      this.#inlineAt = this.#eventClock.now()
      try { await this.#writeCredential({ ...current, credential: source.credential }, signal) }
      finally { this.#scheduleInline() }
    })
    this.#writes = write.catch(() => undefined)
    void write.catch((error: Error) => { if (!signal?.aborted) this.#options.log?.("cloud account inline cursor not saved for older builds", { error: error.message }) })
  }

  /** Keeps the last account event heard soon, with every other heard meanwhile (`SEEN_SAVE_MS`). */
  #rememberSeen(): void {
    if (this.#seenSave) return
    this.#seenSave = this.#eventClock.after(SEEN_SAVE_MS, () => {
      this.#seenSave = undefined
      // A token refresh in flight may be keeping a new credential: this waits for it, rather than write the old one after.
      if (this.#tokenRequest) return this.#rememberSeen()
      this.#saveSeen()
    })
  }

  #saveSeen(): void {
    const stored = this.#stored
    if (!stored || this.#seen === undefined) return
    const scope = eventScope(stored), seen = this.#seen
    const write = this.#cursorWrites.then(async () => { await this.#options.eventCursors.write(scope, seen); this.#scheduleInline() })
    this.#cursorWrites = write.catch(() => undefined)
    void write.catch((error: Error) => this.#options.log?.("cloud account event not remembered as heard", { error: error.message }))
  }

  async #forget(notice?: CloudSignedOutNotice): Promise<void> {
    this.#stored = undefined
    this.displays.clear()
    this.#enrollment = undefined
    this.#projectRead = undefined
    this.#options.onPreferencesAccount?.(undefined)
    this.#seen = undefined
    this.#inlineSave?.()
    this.#inlineSave = undefined
    this.#inlineAt = undefined
    this.#seenSave?.()
    this.#seenSave = undefined
    this.#token = undefined
    this.#disconnect()
    // A write already begun lands first, so the sign-in it writes is removed after it, never brought back.
    await this.#writes
    this.#persisted = undefined
    this.#checkpointSource = undefined
    await this.#options.secrets.delete("mako-sign-in", this.#options.secretName)
    this.#set(notice ? { status: "signed-out", notice } : { status: "signed-out" })
  }

  /** The credential stopped working: removed from this account, here or on another device, or seen used elsewhere. */
  async #removed(notice: CloudSignedOutNotice = REMOVED): Promise<void> {
    if (!this.#stored) return
    this.#options.log?.("cloud device removed", { device: this.#stored.device.id, kind: notice.kind })
    await this.#forget(notice)
  }

  // Connection tokens.

  /** A connection token while this Mac is signed in, for a request that is fine without one; never throws. */
  async optionalConnectionToken(): Promise<string | undefined> {
    await this.#ready
    if (this.#state.status !== "signed-in") return undefined
    return this.#connectionToken().catch(() => undefined)
  }

  /**
   * A socket to another device's port tunnel (`port-tunnel.ts` in `@mako/protocol`) on the direct route its runtime is
   * reached on now, under this device's connection token: undefined while it's reached only through the gateway.
   */
  async portTunnelSocket(runtimeId: string): Promise<WebSocketClient | undefined> {
    await this.#ready
    if (this.#state.status !== "signed-in") return undefined
    const route = this.#routes.route(runtimeId)
    if (!route) return undefined
    const token = await this.#connectionToken()
    if (this.#routes.selected(runtimeId)?.directRoute(runtimeId) !== route) return undefined
    return directSocket(route, new URL(portTunnelPath(runtimeId), route.url), token, new AbortController().signal)
  }

  /**
   * The gateway's address for one of a device's ports (`POST /v1/previews`), on a user-content host of its own while
   * the grant lasts: the way to the port when no direct route reaches the device.
   */
  async devicePreview(deviceId: string, port: number): Promise<{ url: string; expiresAt: number }> {
    const response = await this.#call("previews.grant", "POST", "/v1/previews", { deviceId, port })
    return PreviewGrantSchema.parse(await response.json())
  }

  /** Internal selected-project publication only; not exposed as a model/UI move action. */
  async sourceProjectControl(input: SourceProjectCommand) {
    return SourceProjectReceiptSchema.parse(await (await this.#call("source-project.control", "POST", SOURCE_PROJECT_PATH, input)).json())
  }

  /**
   * Calls and subscriptions through the cloud as this device, to a Thread, a runtime or the account. Each connection
   * opens when first used, with a token from the same supply as the links, and renews it in its socket. One the cloud
   * ends for an expired token opens again on the next call; one ended because this device was removed signs it out.
   * Signing out closes every session.
   */
  session(changed?: (runtime: string, state: DirectRouteState) => void, directOnly?: string): ClientSessionOverSockets & { operationLog?: OperationLog; historyBases?: HistoryBases } {
    const cloud = this.#require()
    const counts = this.#options.routeCounts?.session()
    const sockets = clientSessionOverSockets(
      async (endpoint) => new WebSocket(sessionUrls.gateway(endpoint, cloud), subprotocols(await this.#connectionToken())),
      {
        credential: this.#credential(),
        heartbeatMs: PING_MS,
        // The gateway's frames come compressed, as the links' do: a check its answer reached is kept the same way.
        arrivals: this.#arrivals,
        // Its connections are dialed to the address its token comes from, with that token.
        roundTrip: () => this.dialRoundTrip(),
        onClosing: (_endpoint, reason) => {
          const ending = endingOf(reason)
          if (ending === "removed") void this.#removed()
          else if (ending === "expired") this.#token = undefined
        },
        ...(counts && { carried: (endpoint, frame) => { if (endpoint.kind === "runtime") counts.carried(endpoint.runtimeId, "gateway", frame) } }),
      }
    )
    const operationLog = new OperationLog("gateway-client")
    const gateway = operationLog.gateway(sockets)
    // Another device's runtime on this network or tailnet is reached directly, and through the gateway otherwise.
    // Discovery may use the gateway. A peer message must never enter its offline queue, even on a route drop.
    if (directOnly && this.#options.direct === false) throw new Error("Direct routes disabled")
    const fallback = directOnly ? { ...gateway, discoveryRtt: undefined } : gateway
    const routed = this.#options.direct === false ? undefined : this.#routes.connect(fallback, {
      learn: async (runtimeId) => {
        const deviceId = await this.deviceId()
        return deviceId ? askDirectRoutes(gateway, runtimeId, { kind: "client", client: "desktop", deviceId }) : undefined
      },
      // A host trusts a device's own certificate on its local-network route, having learned it from the device.
      usable: (route) => route.kind === "tailnet" || route.cert !== undefined,
      open: async (route, endpoint, signal) => directSocket(route, sessionUrls.direct(endpoint, route), await this.#connectionToken(), signal),
      session: { credential: this.#credential(), heartbeatMs: PING_MS },
      changed: (runtimeId, state) => {
        this.#options.log?.("another device is reached another way", { stage: "route", route: state.via, ...routeFields(state) })
        counts?.route(runtimeId, state)
        changed?.(runtimeId, state)
      },
      ...(counts && { carried: counts.carried }),
    })
    if (directOnly) routed?.directRoute(directOnly)
    const reached = directOnly && routed ? { ...routed, call: routed.callDirect } : routed ?? fallback
    // Signing out closes this one, not what its caller holds, so what goes with it ends here.
    const session: ClientSessionOverSockets = {
      ...reached,
      close: () => {
        counts?.close()
        reached.close()
      },
    }
    // The host closes the account before calls finish draining. A follower keeping its session must
    // not reopen a socket after the account has closed all the ones it owns.
    const active = () => {
      if (this.#closed) throw new CloudAccountError("The account connection is closed.")
      return session
    }
    this.#sessions.add(active())
    return {
      ...session,
      operationLog,
      historyBases: this.#historyBases,
      call: async (operation, signal) => active().call(operation, signal),
      subscribe: (request, places) => active().subscribe(request, places),
      watch: (request) => active().watch(request),
      ssh: (request) => active().ssh(request),
      close: () => {
        this.#sessions.delete(session)
        session.close()
      },
    }
  }

  /** One refresh at a time; every caller waiting on it gets the same token. */
  #connectionToken(): Promise<string> {
    if (this.#token && this.#token.renewAt > Date.now()) return Promise.resolve(this.#token.token)
    this.#tokenRequest ??= this.#refresh().finally(() => (this.#tokenRequest = undefined))
    return this.#tokenRequest
  }

  /**
   * A request for a connection token, asked at `asked`, was given one now: timed, unless the path changed since. It's
   * held to a link's round trip's bounds (`measuresPath`, `standsAt`): one that took as long as a pause measured
   * nothing. Unlike a link, which keeps its earlier measure past a stalled answer, the time before it is dropped too, so
   * a dial falls back to the most a round trip is taken to be rather than to a time from before the stall.
   */
  #tokenAnswered(asked: number): void {
    if (asked < this.#pathAt) return
    const now = performance.now()
    this.#tokenTime = measuresPath(now - asked) ? { ms: now - asked, at: now } : undefined
  }

  async #refresh(): Promise<string> {
    const stored = this.#stored
    if (!stored) throw new Removed()
    const asked = performance.now()
    const response = await this.#fetch("devices.token", new URL("/v1/devices/token", this.#require()), {
      method: "POST",
      headers: { authorization: `Bearer ${stored.credential}`, accept: "application/json" },
      redirect: "error",
      answerMs: REQUEST_MS,
    })
    if (response.status === 401) {
      const reused = /used somewhere else/.test(await problemOf(response, ""))
      if (this.#stored !== stored) throw new Removed()
      await this.#removed(reused ? REUSED : REMOVED)
      throw new Removed()
    }
    if (!response.ok) throw new CloudAccountError(await problemOf(response, "The Mako cloud didn't answer."), answeredFailure(response.status))
    this.#tokenAnswered(asked)
    const refreshed = RefreshSchema.parse(await response.json())
    let next: Stored = { ...stored, account: refreshed.account, device: refreshed.device }
    if (this.#stored !== stored || !this.#enrollment || !hasEventScope(next, this.#enrollment)) throw new Removed()
    this.#token = hold(refreshed.connection)
    if (refreshed.credential) {
      // The successor is kept before it's used, so a restart never brings back a credential the cloud retired. One
      // that can't be kept is left: the old credential works until the successor's first use, and the next refresh
      // offers another. Without a keychain both live in memory alone, and the successor is used at once.
      const rotated = { ...next, credential: refreshed.credential }
      try {
        await this.#save(rotated)
        next = rotated
      } catch (error) {
        this.#options.log?.("cloud credential successor not kept; the current one stays", { error: errorMessage({ error }) })
      }
    }
    if (this.#stored !== stored) throw new Removed()
    this.#stored = next
    if (this.#state.status === "signed-in" && (!sameJson(this.#state.account, refreshed.account) || !sameJson(this.#state.device, refreshed.device)))
      this.#set({ ...this.#state, account: refreshed.account, device: refreshed.device })
    // An upgrade, or its end, reaches this Mac with its next token: the runtime's link follows it.
    this.#syncRuntime()
    return refreshed.connection.token
  }

  /** A call for an account signed out, signing out or switched since it began: no failure of the cloud's (`SignedOut`). */
  #checkEnrollment(scope: AccountEventScope | undefined): void {
    if (scope && this.#gone(scope)) throw new SignedOut("The account changed.")
  }

  /** Whether `scope` is no longer the account's: signed out or switched, or a sign-out of it is under way (`#leaving`). */
  #gone(scope: AccountEventScope): boolean {
    return scope !== this.#enrollment || scope === this.#leaving
  }

  /**
   * A call as this Mac; a status in `answers` (any, for `"any"`) is an answer to read, not a refusal. `correlationId`:
   * the one a caller keeps, else a fresh one.
   */
  async #call(route: CloudRoute, method: CloudRequest["method"], path: string, body?: JsonValue | FileBody | Question, retried = false, answers: readonly number[] | "any" = [], correlationId?: string, original?: AccountEventScope, beforeDispatch?: () => void): Promise<CloudResponse> {
    // Bind the first dispatch and its retry before token acquisition can yield to another sign-in.
    const checkReply = route === "project.coordinate" || route === "shares.output" || route === "automations.notebook" || route.startsWith("artifacts.") || route.startsWith("variables.") || route.startsWith("github-account.") || route.startsWith("sign-ins.") || route === "rules.read" || route === "rules.write" || route === "sessions.list" || route === "sessions.retained" || route.startsWith("messages.")
    const guarded = checkReply || finAdmission(route) || route === "usage.put" || route === "usage.read"
    const scope = original ?? (guarded ? this.#enrollment : undefined)
    if (guarded && (!scope || this.#closed)) throw new Removed()
    this.#checkEnrollment(scope)
    const token = await this.#connectionToken().catch((error) => {
      throw error instanceof Removed ? new SignedOut(localWords("This Mac isn't signed in to Mako.")) : error
    })
    // A sign-out while acquiring the token invalidates it even before the first dispatch.
    if (scope && this.#token?.token !== token) throw new Removed()
    const init: CloudRequest = {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      answerMs: this.#options.requestMs ?? REQUEST_MS,
    }
    // This build reads a borrower in no project (a cloud Thread in no repository): the broker leaves none out of its answers.
    if (path.startsWith("/v1/borrow/")) init.headers[PROJECTLESS_READER.header] = PROJECTLESS_READER.value
    beforeDispatch?.()
    if (body instanceof FileBody) {
      // Bytes, such as a move's checkpoint: streamed with their length, given as long as their size needs.
      init.headers["content-type"] = "application/octet-stream"
      init.headers["content-length"] = String(body.bytes)
      if (body.span) Object.assign(init.headers, body.span.headers)
      init.body = body.span ? fileSpan(body.file, body.span.start, body.bytes) : body.sent ? Readable.from(countedFile(body.file, body.sent)) : createReadStream(body.file)
      init.duplex = "half"
      init.answerMs = REQUEST_MS + Math.ceil(body.bytes / UPLOAD_BYTES_PER_MS)
    } else if (body !== undefined) {
      init.headers["content-type"] = "application/json"
      init.body = JSON.stringify(body instanceof Question ? body.json : body)
    }
    if (body instanceof Question || ((method === "GET" || method === "HEAD") && body === undefined)) init.reads = true
    const response = await this.#fetch(route, new URL(path, this.#require()), init, correlationId, answers === "any" ? [] : answers, scope)
    // An answer dropped here is never read: its body is let go at once, so it holds no connection (a list on a slow
    // link answered after a sign-out kept its socket paused, and the pool's close waiting on it).
    if (finAdmission(route) && scope !== this.#enrollment) {
      letGo(response)
      throw new CloudRecoveryError(true)
    }
    if (checkReply && scope !== this.#enrollment) {
      letGo(response)
      throw new Removed()
    }
    // The token can lapse between being handed out and arriving; one fresh one settles it.
    if (response.status === 401 && !retried) {
      letGo(response)
      this.#checkEnrollment(scope)
      if (this.#token?.token === token) this.#token = undefined
      return this.#call(route, method, path, body, true, answers, correlationId, scope, beforeDispatch)
    }
    if (!response.ok && answers !== "any" && !answers.includes(response.status)) {
      const document = await response.json().catch(() => undefined)
      if (finAdmission(route) && (response.status === 408 || response.status >= 500)) throw new CloudRecoveryError(true)
      if (response.status === 409 && (finAdmission(route) || route === "moves.answer" || route === "moves.hand-over" || route === "moves.refuse")) {
        const problem = GatewayProblemSchema.safeParse(document).data
        if (problem && isRecoveryProblem(problem)) throw new CloudRecoveryError(problem.outcome === "unknown", problem.conversationId)
      }
      const failure = answeredFailure(response.status)
      // A busy cloud's own time to ask again is kept for whoever waits on it: an event, not a guess.
      const after = failure === "busy" ? retryAfterMs(response.headers.get("retry-after")) : undefined
      throw new CloudAccountError(problemWords(ProblemSchema.safeParse(document).data, FAILURE_WORDS[failure]), failure, after, response.status)
    }
    return response
  }

  /**
   * A call's answer, read by its schema. One this build can't read fails the call, said as its request's failure:
   * the request line alone would say it went well.
   */
  async #answer<T>(route: CloudRoute, response: CloudResponse, schema: z.ZodType<T>): Promise<T> {
    // The body is read for as long as it keeps arriving (`#fetch`); one that stops fails with its own words.
    const text = await response.text()
    let document: unknown
    try {
      document = JSON.parse(text)
    } catch {
      document = undefined
    }
    const read = schema.safeParse(document)
    if (read.success) return read.data
    const at = read.error.issues[0]?.path.join(".") ?? ""
    const said = this.#requestLines.say([route, "unreadable", response.status].join("/"))
    if (said) this.#options.log?.("cloud request", { route, stage: "answer", outcome: "failed", reason: "unreadable", status: response.status, at, repeats: said.repeats })
    throw new CloudAccountError(localWords("This version of Mako can't read the Mako cloud's answer."), "unreadable")
  }

  /**
   * The HTTP client's connections to the cloud: given as long as the slowest path's handshakes take, since a call's own
   * deadline (`#fetch`) times them by the path's round trip; and trusting the cloud's certificate where its options name
   * one besides the system's (a test's cloud over TLS).
   */
  #agentOptions() {
    const trust = this.#options.cloudCertificate
    return { connect: { timeout: CONNECT_MOST_MS, ...(trust && { ca: [...rootCertificates, trust] }) } }
  }

  /**
   * Every call to the cloud: sent under a fresh correlation ID, and reported when it ends. `expected`: the answers its
   * caller asked for (a checkpoint the cloud doesn't have yet, a move nobody answered yet), reported as ok with their status.
   */
  async #fetch(route: CloudRoute, url: URL, init: CloudRequest, correlationId: string = randomUUID(), expected: readonly number[] = [], scope?: AccountEventScope): Promise<CloudResponse> {
    const started = performance.now()
    const report = (outcome: DiagnosticEvents["cloud.request"]["outcome"], status: number | undefined, how: { reached: string }) => {
      const ms = Math.round(performance.now() - started)
      this.#options.onRequest?.({ route, outcome, ...(status !== undefined && { status }), ms, correlationId })
      // A slow answer is said too: after a wake, how long the cloud took is what tells a stalled network apart.
      const origin = safeCorrelation(hostCorrelation())
      const id = safeCorrelation(correlationId)
      // HTTP requests need distinct IDs even when one host call starts several in parallel (RequestTraces).
      const joined = origin && /^(threads|moves|returns|cloud-fins)\./.test(route)
      if (outcome !== "ok" || ms >= SLOW_REQUEST_MS || joined) {
        const said = this.#requestLines.say([route, outcome, status, ms >= SLOW_REQUEST_MS].join("/"))
        if (said) this.#options.log?.("cloud request", { route, stage: "http", outcome, ...(status !== undefined && { status }),
          elapsedMs: ms, ...how, ...(id && { correlationId: id }), ...(joined && origin !== id && { parentCorrelationId: origin }), repeats: said.repeats })
      }
    }
    const { reads, ...request } = init
    const stopping = hostStopping()?.signal
    // Until it goes out, it waits as long as a new connection's handshakes take on this path; once out, `answerMs`.
    const answering = new AbortController()
    const giveUp = (ms: number) => setTimeout(() => answering.abort(new DOMException("The Mako cloud didn't answer in time.", "TimeoutError")), ms)
    let deadline = giveUp(Math.max(request.answerMs, connectingWithin(this.dialRoundTrip())))
    let sent = false
    // The deadline, or the host stopping, bounds the wait for the answer's headers; its body is read for as long as it
    // keeps arriving.
    const signal = stoppingSignal(answering.signal)
    try {
      // A read can go twice (RFC 9110, section 9.2.2). One that went out on a kept connection and heard nothing before
      // it closed goes once more, on a new connection, as browsers do: the cloud most likely closed it as the read
      // arrived. A write is never sent twice: it may have been done before the connection closed. Its failure is said
      // as is.
      for (let again = false; ; again = true) {
        const trace = this.#traces.follow(correlationId)
        // Whether this attempt went out on a connection. The call's deadline runs from the first send: a resend keeps
        // it, so a read sent twice waits no longer for its answer than one sent once.
        let out = false
        trace.onSent = () => {
          out = true
          if (sent) return
          sent = true
          clearTimeout(deadline)
          deadline = giveUp(request.answerMs)
        }
        let response: CloudResponse
        let fresh: Agent | undefined
        let admitting = false
        try {
          const { Agent, fetch: fetchWith, Response } = await heavy.undici.load("a cloud request")
          if (this.#closed) throw new CloudAccountError("The account connection is closed.")
          this.#checkEnrollment(scope)
          // A refused dial after a switch needs a token. An idle HTTP socket can be as stranded as the
          // links themselves. Isolate this one refresh without interrupting any call already in flight.
          if (route === "devices.token" && this.#freshRefresh) {
            this.#freshRefresh = false
            fresh = new Agent(this.#agentOptions())
          }
          const dispatcher = fresh ?? (this.#pool ??= new Agent(this.#agentOptions()))
          // Authentication and local validation are complete. A dropped admission may have allocated a machine.
          admitting = finAdmission(route)
          let status = 0
          // The call was reported as its answer began, by its status: a caller that reads only that never reads the
          // body, and would be reported only when the body is let go, fifteen seconds late. A body that then stalls or
          // breaks off is its own event under the call's ID (`cloud.answer`), so a call is counted once and `failed`
          // stays a 5xx; one read whole or cancelled slowly says how long it took, which its answer's beginning didn't.
          // A body let go unread says nothing more.
          const ended = (end: AnswerEnd) => {
            const ms = Math.round(performance.now() - started)
            // A body cut because this host is stopping isn't the cloud's failure.
            if (end.how === "failed" && stopping?.aborted) return
            let outcome: "ok" | "stalled" | "failed" = "ok"
            if (end.how === "stalled" || end.how === "failed") {
              outcome = end.how
              this.#options.onAnswer?.({ route, outcome, ...(end.how === "stalled" && { stall: end.stall }), status, receivedBytes: end.received, ms, correlationId })
            } else if (end.how === "unread" || ms < SLOW_REQUEST_MS) return
            const said = this.#requestLines.say([route, "body", end.how, status].join("/"))
            const id = safeCorrelation(correlationId)
            if (said) this.#options.log?.("cloud request", { route, stage: "body", outcome, body: end.how, ...(end.how === "stalled" && { stall: end.stall }), status,
              elapsedMs: ms, bodyMs: end.elapsedMs, receivedBytes: end.received, ...(id && { correlationId: id }), repeats: said.repeats })
          }
          const scale = this.#options.answerScale ?? 1
          // The host's stop ends the body as it ends the headers: `headersBy` is let go once the headers come.
          response = await timedByProgress((cut) => fetchWith(url, { ...request, signal: stoppingSignal(cut), headers: { ...request.headers, [CORRELATION_HEADER]: correlationId }, dispatcher }), {
            headersBy: signal,
            stallMs: ANSWER_STALL_MS * scale,
            slowest: { graceMs: ANSWER_SLOWEST.graceMs * scale, bytesPerSecond: ANSWER_SLOWEST.bytesPerSecond / scale },
            rebuild: (body, from) => {
              status = from.status
              return new Response(body, { status: from.status, statusText: from.statusText, headers: from.headers })
            },
            unread: ANSWER_CUT.unread,
            stalled: ANSWER_CUT.stalled,
            ended,
          })
        } catch (error) {
          if (reads && !again && trace.unansweredOnKept && !signal.aborted && !this.#closed) {
            this.#options.log?.("cloud request", { route, stage: "http", outcome: "retry", reason: "kept-connection-closed", reached: trace.describe(),
              ...(safeCorrelation(correlationId) && { correlationId: safeCorrelation(correlationId) }) })
            continue
          }
          // A sign-out or switch since the call began is no call the cloud failed: nothing is reported of it.
          if (error instanceof SignedOut) throw error
          // How far it got: whether it ever left this Mac, and on which connection, which the cloud's log can't say.
          report("unreachable", undefined, { reached: trace.describe() })
          // A connection that didn't open within what the path's measure gave it says the measure is stale: the path
          // slowed under it. Measures taken before this call began time no more dials, so the next call is given a new
          // connection's most until one is taken afresh, rather than failing by the same measure for the minute it
          // stands. Nothing is woken: a working link on the slowed path would fail a wake's short probe and be replaced
          // for nothing.
          if (!out && error instanceof Error && connectTimedOut(error)) this.#measuresFrom = Math.max(this.#measuresFrom, started)
          if (admitting) throw new CloudRecoveryError(true)
          if (error instanceof Error && error.name === "TimeoutError") throw new CloudAccountError(`The Mako cloud didn't answer within ${Math.round((performance.now() - started) / 1000)} seconds.`, "unreachable")
          throw error
        } finally {
          trace.onSent = undefined
          void fresh?.close().catch(() => undefined)
          trace.end()
        }
        // An answer for an account signed out, or signing out, since the call began says nothing of the cloud: after this
        // Mac asked it to remove the device, a refusal is the sign-out's own. Its caller hears of the sign-out.
        if (scope && this.#gone(scope)) return response
        report(response.ok || expected.includes(response.status) ? "ok" : response.status < 500 ? "refused" : "failed", response.status, { reached: trace.describe() })
        return response
      }
    } finally {
      clearTimeout(deadline)
    }
  }

  // The live connections.

  /** The account's link, and the runtime's where the account includes it. */
  #connect(): void {
    const stored = this.#stored
    if (this.#closed || !stored || this.#options.links === false) return
    this.#accountLink ??= this.#link("account", `/v1/accounts/${encodeURIComponent(stored.account.id)}/connect?${COPY_WATCH_PARAM}=${COPY_WATCH_VERSION}`, (socket, end) => this.#attachAccount(socket, end))
    this.#accountLink.start()
    this.#syncRuntime()
    if (this.#options.watchNetwork && !this.#networkWatch) {
      const watch = new AbortController()
      this.#networkWatch = watch
      const changed = () => { if (this.#networkWatch === watch) this.#pathChanged() }
      const ended = () => { if (this.#networkWatch === watch) this.#networkWatch = undefined }
      void this.#options.watchNetwork(changed, watch.signal).then(ended, ended)
    }
  }

  /**
   * The runtime's link runs while the account includes the device network (`devices`, or the cloud, from a gateway that
   * grants no `devices` yet), and only then: an account without it never sees any of it.
   */
  #syncRuntime(): void {
    const stored = this.#stored
    const wanted = stored !== undefined && this.#runtimeWanted(stored)
    if (wanted && !this.#runtimeLink) {
      const runtimeId = `d-${stored.device.id}`
      this.#runtimeLink = this.#link("runtime", `/v1/runtimes/${runtimeId}/connect`, (socket, end) => this.#attachRuntime(runtimeId, socket, end))
      this.#runtimeLink.start()
      this.#options.log?.("cloud runtime link started", { runtimeId })
    } else if (!wanted && this.#runtimeLink) {
      this.#runtimeLink.stop()
      this.#runtimeLink = undefined
      this.#threads = this.#runtimeThreads()
      this.#options.log?.("cloud runtime link stopped")
    }
    this.#reportConnection()
  }

  #runtimeWanted(stored: Stored): boolean {
    return !this.#closed && this.#options.runtime !== undefined && this.#options.links !== false && servesDeviceRuntime(stored.account.entitlements)
  }

  #link(kind: "account" | "runtime", path: string, attach: CloudLinkOptions["attach"]): CloudLink {
    const options: CloudLinkOptions = {
      name: kind,
      url: new URL(path, this.#require()),
      token: () => this.#connectionToken(),
      refused: (token) => {
        if (this.#token?.token === token) this.#token = undefined
      },
      attach,
      removed: () => void this.#removed(),
      onState: () => this.#reportConnection(),
      signedIn: () => this.#stored !== undefined,
      arrivals: this.#arrivals,
      ...(kind === "account" && this.#options.waitingForAccount && { waiting: this.#options.waitingForAccount }),
    }
    if (this.#options.log) options.log = this.#options.log
    if (this.#options.offlineAfterMs !== undefined) options.offlineAfterMs = this.#options.offlineAfterMs
    return new CloudLink(options)
  }

  /** The token supply every link renews from: one refresh at a time, shared by them all. */
  #credential(): ConnectionCredential {
    return { token: () => this.#connectionToken(), renewInMs: () => (this.#token?.renewAt ?? 0) - Date.now() }
  }

  /**
   * The account's connection: its token renewed in place, the cloud's word when it ends it, and the account's stream
   * followed from the last event this device heard, so what happened while it was off is heard now.
   */
  #attachAccount(socket: WebSocket, end: (ending: CloudLinkEnding) => void): CloudLinkAttachment {
    const renewing = renewal(this.#credential(), (token) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(encodeClientFrame({ type: "renew", token }))
    })
    let open = true
    const enrollment = this.#enrollment
    const following = this.#stored
    if (following && socket.readyState === WebSocket.OPEN) {
      socket.send(encodeClientFrame({ type: "subscribe", stream: accountStream(following.account.id), after: this.#seen ?? 0 }))
      this.#options.onAccountLinked?.()
    }
    socket.addEventListener("message", (event) => {
      if (!open || enrollment !== this.#enrollment) return
      const text = TextSchema.safeParse(event.data)
      if (!text.success) return
      let frame
      try {
        frame = decodeGatewayClientFrame(text.data)
      } catch (error) {
        if (error instanceof WireError) return
        throw error
      }
      if (frame.type === "renewed") renewing.renewed()
      else if (frame.type === "closing") end(endingOf(frame.problem))
      else if (frame.type === "event") this.#heard(frame.event)
      else if (frame.type === "copy-ready") this.displays.ready(socket)
      else if (frame.type === "copy-changed") this.displays.changed(socket, frame.watch, frame.through)
      else if (frame.type === "pong") this.#options.onAccountAnswered?.()
    })
    return { close: () => {
      open = false
      this.displays.detach(socket)
      renewing.stop()
    } }
  }

  /**
   * One event of the account's stream: told once, in order, as it's heard, with nothing awaited before it, so the next
   * can't overtake it; then remembered as heard, soon (`SEEN_SAVE_MS`).
   */
  #heard(frame: EventFrame): void {
    const stored = this.#stored
    if (this.#closed || !stored || frame.stream !== accountStream(stored.account.id) || frame.seq <= (this.#seen ?? 0)) return
    const before = this.#seen
    this.#seen = frame.seq
    this.#rememberSeen()
    if (before !== undefined && frame.seq > before + 1) this.#options.onAccountGap?.({ after: before, seq: frame.seq, why: "skipped" })
    const decoded = frame.event.decode()
    const parsed = AccountEventSchema.safeParse(decoded)
    // A kind of event this build doesn't know is passed over, never refused; one the gateway lost is a gap.
    if (!parsed.success) {
      if (LostEventSchema.safeParse(decoded).success) this.#options.onAccountGap?.({ after: frame.seq - 1, seq: frame.seq, why: "lost" })
      return
    }
    const event = parsed.data
    const mine = event.type === "device-joined" ? event.device.id === stored.device.id : event.type === "device-removed" ? event.deviceId === stored.device.id : false
    // Another device removed or signed out: this Mac's direct connections to it end now, and it's reached only through
    // the gateway, which refuses it. Its own removal closes every session as it signs out.
    if (event.type === "device-removed" && !mine) this.#routes.removed(`d-${event.deviceId}`)
    if (event.type === "device-joined" && Date.parse(frame.at) < Date.parse(stored.device.createdAt)) return
    this.#options.onAccountEvent?.({ seq: frame.seq, at: frame.at, event, mine })
  }

  /** This Mac's runtime: the host served to the cloud, claiming again the Threads it ran when the link last ended. */
  #attachRuntime(runtimeId: string, socket: WebSocket, end: (ending: CloudLinkEnding) => void): CloudLinkAttachment {
    const runtime = this.#options.runtime
    const link = runtimeLinkOverSocket(socket)
    let served: ServedRuntime | undefined
    let closed = false
    if (runtime)
      runtime.serve(link, { runtimeId, credential: this.#credential(), threads: this.#threads, watch: (conversations, after, forms) => this.#options.sessions?.watch(link, conversations, after, forms), ...(this.#options.lending && { lending: this.#options.lending.frames }) }).then(
        (started) => {
          served = started
          if (closed) return started.close()
          this.#agreed = started.version
          this.#cloudPlace = started.cloudPlace
          this.#served = { link, served: started }
          this.#options.sessions?.linked(this.#served)
          const advertisement = this.#options.lending?.advertisement()
          if (advertisement) started.advertise(advertisement)
          this.#options.lending?.enrolled()
          this.#options.log?.("cloud runtime enrolled", { runtimeId, claims: this.#threads.claims().length, version: started.version, cloudPlace: started.cloudPlace })
          this.#options.onRuntimeLinked?.()
          void started.ended.then((problem) => {
            if (this.#served?.served === started) {
              this.#served = undefined
              this.#options.sessions?.report(undefined)
            }
            end(endingOf(problem))
          })
        },
        (error) => end(error instanceof RuntimeRefusedError ? endingOf(error.problem) : "lost")
      )
    return {
      close: () => {
        closed = true
        if (served && this.#served?.served === served) {
          this.#served = undefined
          this.#options.sessions?.report(undefined)
        }
        link.close()
      },
    }
  }

  /** Says what this Mac can serve and its room on the runtime link it serves now; false while there's none, or it's older. */
  advertise(advertisement: Advertisement): boolean {
    return this.#served?.served.advertise(advertisement) ?? false
  }

  /** Says a session this Mac serves is alive on its runtime link; false while there's none, or it's older. */
  beat(lease: string, progress?: Progress, streams?: Stream[]): boolean {
    return this.#served?.served.beat(lease, progress, streams) ?? false
  }

  /** Tells the cloud this runtime is going away on purpose, on a link that knows the frame. */
  #goingQuiet(reason: GoingQuietReason): void {
    const served = this.#served?.served
    if (!served || this.#closed) return
    if (served.goingQuiet(reason)) this.#options.log?.("cloud runtime going quiet", { reason })
  }

  /** One state for both links, the account's leading: a runtime still connecting doesn't make this Mac look offline. */
  #reportConnection(): void {
    const account = this.#accountLink?.state ?? "connecting"
    const runtime = this.#runtimeLink?.state
    const connection: CloudLinkState = account === "connected" && runtime === "offline" ? "offline" : account
    this.#connection(connection, runtime ?? "off")
  }

  #disconnect(): void {
    this.#networkWatch?.abort()
    this.#networkWatch = undefined
    this.#resetNetworkBurst()
    this.#accountLink?.stop()
    this.#accountLink = undefined
    this.#runtimeLink?.stop()
    this.#runtimeLink = undefined
    this.#threads = this.#runtimeThreads()
    this.#agreed = undefined
    this.#cloudPlace = false
    for (const [runtimeId, entry] of this.#directCalls) this.#releaseDirect(runtimeId, entry)
    for (const session of this.#sessions) session.close()
    this.#sessions.clear()
    this.#routes = new DirectRouteGroup()
  }

  // State.

  #connection(connection: CloudLinkState, runtime: CloudLinkState | "off"): void {
    if (this.#state.status === "signed-in" && (this.#state.connection !== connection || this.#state.runtime !== runtime)) this.#set({ ...this.#state, connection, runtime })
  }

  #set(state: CloudAccountState): void {
    const changed = state.status !== "signed-in" || this.#state.status !== "signed-in" || state.account.id !== this.#state.account.id || state.account.entitlements.join() !== this.#state.account.entitlements.join()
    if (changed) { this.#finLimits = undefined; this.#finLimitsEpoch += 1 }
    this.#state = state
    this.#options.onChange(this.account())
    if (changed) this.#options.onFinLimitsChanged?.()
  }

  /** The cloud's address, when this build has one; nothing is fetched to say so. */
  gateway(): URL | undefined {
    return this.#cloud ? new URL(this.#cloud) : undefined
  }

  #require(): URL {
    if (!this.#cloud) throw new CloudAccountError(this.#unavailable ?? "Mako accounts aren't available in this build.")
    return this.#cloud
  }
}

/** How the cloud ended a link: a removed device signs out; an expired token is fetched fresh; anything else reconnects. */
function endingOf(problem: Problem | undefined): CloudLinkEnding {
  if (!problem) return "lost"
  const type = problemType(problem)
  return type === "forbidden" ? "removed" : type === "unauthorized" ? "expired" : "lost"
}

function hold(connection: { token: string; expiresAt: number }): HeldToken {
  return { token: connection.token, renewAt: renewAtMs(connection.token, connection.expiresAt * 1000) }
}

type CloudTarget = { url: URL; problem?: never } | { url?: never; problem: string }

function parseCloud(value: string | undefined, fixture: boolean): CloudTarget {
  if (!value) return { problem: "Mako accounts aren't available in this build yet." }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { problem: "MAKO_CLOUD_URL isn't a URL." }
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    return { problem: localWords("MAKO_CLOUD_URL must use https, or http on this Mac.") }
  if (fixture && !loopback) return { problem: localWords("A fixture desk signs in only to a Mako cloud running on this Mac.") }
  return { url: new URL(url.origin) }
}

async function problemOf(response: CloudResponse, fallback: string): Promise<string> {
  return problemWords(ProblemSchema.safeParse(await response.json().catch(() => undefined)).data, fallback)
}

/** An OAuth refusal's words (RFC 6749 §5.2); `fallback` when the body wasn't one. */
async function oauthProblem(response: CloudResponse, fallback: string): Promise<string> {
  const refusal = OAuthErrorSchema.safeParse(await response.json().catch(() => undefined))
  return refusal.success ? (refusal.data.error_description ?? refusal.data.error) : fallback
}

/** A problem document's words; `fallback` when the body wasn't one. */
function problemWords(problem: z.infer<typeof ProblemSchema> | undefined, fallback: string): string {
  const title = problem?.title
  return title ? (problem.detail ? `${title}. ${problem.detail}` : title) : fallback
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url")
}

/** Only the cloud's own sentences and timeouts reach people; anything else becomes `fallback`. */
function messageOf(error: Error | undefined, fallback: string): string {
  return error instanceof CloudAccountError || (error instanceof SignedOut && error.message) ? error.message : error instanceof Error && error.name === "TimeoutError" ? "The Mako cloud didn't answer in time." : fallback
}

function sameJson(a: CloudPerson | CloudDevice, b: CloudPerson | CloudDevice): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The gateway's grant of a preview: its address, and when it ends. */
const PreviewGrantSchema = z.lazy(() => z.object({ url: z.string().url(), expiresAt: z.number() }))

/**
 * Where a session's connection to `endpoint` opens on each route, saying the live form its followers read and that they
 * read the owner's numbers (`NUMBERED_PARAM`), by which `CloudConversations` places a follower on either route.
 */
export const sessionUrls = {
  /** Through the gateway: in the newest form, relayed to windows that read it too. */
  gateway: (endpoint: ClientEndpoint, cloud: string | URL): URL => new URL(clientEndpointPath(endpoint, LIVE_FORM, { numbered: true }), cloud),
  /** Directly to another device: its rosters as what changed, relayed to this host's windows as they came (`DIRECT_LIVE_FORM`). */
  direct: (endpoint: ClientEndpoint, route: Pick<DirectRoute, "url">): URL => new URL(clientEndpointPath(endpoint, DIRECT_LIVE_FORM, { numbered: true }), route.url),
}

/**
 * A direct connection's socket: on a local-network route the device's own certificate, learned from the device through
 * the account, is the only one taken, whatever address answers; on a tailnet route, Tailscale's public one for its name.
 */
async function directSocket(route: DirectRoute, url: URL, token: string, signal: AbortSignal): Promise<WebSocketClient> {
  signal.throwIfAborted()
  const { WebSocket: WebSocketClient } = await heavy.ws.load("a direct route to another device")
  signal.throwIfAborted()
  if (!route.cert) return new WebSocketClient(url, subprotocols(token), { handshakeTimeout: 5_000 })
  const pinned = new X509Certificate(route.cert).fingerprint256
  // Its own certificate is the route's only trust anchor, and the one certificate it may present, at any address.
  const agent = new HttpsAgent({ ca: route.cert, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === pinned ? undefined : new Error("Not the device's certificate")) })
  return new WebSocketClient(url, subprotocols(token), { handshakeTimeout: 5_000, agent })
}

function routeFields(state: DirectRouteState): Record<string, string | number> {
  return state.via === "direct" ? { via: "direct", kind: state.kind } : { via: "gateway", why: state.why, failures: state.failures }
}

/** The longest of the round trips that stand, if any does. */
function longest(roundTrips: Array<number | undefined>): number | undefined {
  let most: number | undefined
  for (const ms of roundTrips) if (ms !== undefined && (most === undefined || ms > most)) most = ms
  return most
}
