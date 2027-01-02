import type { AccountUsageAnswer, VerifiedUsageLimit } from "@mako/protocol/account-usage"
import type { DeviceSignInsRead, DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import { declareDevicePermissions, type PermissionTrust } from "./device-permissions.js"
import type { ThreadIndexQuery, ThreadIndexReceipt, ThreadIndexResults, ThreadIndexWrite } from "@mako/protocol/thread-index"
import { SlotsSettingSchema } from "./device-slots.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import type { RetainedRequest, RetainedAnswer } from "@mako/protocol/retained-history"
import type { GitHubDisconnect } from "../contracts/github-sign-in.js"
import type { DesktopGitInput, DesktopGitSigner } from "./desktop-git.js"
import { readArchive, tidyHistoryReads, type ArchiveSlice } from "./archive-reader.js"
import type { ArchiveItem, ArchiveQuery, ArchiveResults, HistoryHeads, HistoryQuery, HistoryReceipt, HistoryResults, HistoryWrite } from "@mako/protocol/session-history"
import type { WakeFacts } from "@mako/protocol/wake"
import type { OutputShareStart, ShareAudience } from "@mako/protocol/shares"
import type { ApiKeyCreate } from "@mako/protocol/public-api"
import { heavy } from "../base/heavy-packages.js"
import type { DeviceCheckpoint, DeviceCheckpointAnswer, DeviceCheckpointList } from "@mako/protocol/device-checkpoints"
import type { DeviceTrust, TrustPostAnswer } from "@mako/protocol/device-trust"
import type { SetupRepository, SetupStatus } from "@mako/protocol/setup-builds"
import type { LandLeaseAnswer, LandLeaseAsk } from "@mako/protocol/land-lease"
import { join } from "node:path"
import type { AutomationCloudApi, VariablesStore } from "../workspaces/index.js"
import type { CloudFinAnswer, CloudFinPlace, CloudFinPlaced, CloudFinStart, CloudFinStatus } from "@mako/protocol/cloud-fins"
import type { SourceProjectCommand, SourceProjectReceipt } from "@mako/protocol/source-project"
import type { TreeEvidence, TreeEvidenceAsk, TreeEdgeAnswer, TreeEdgeAsk, TreeNoticeAnswer } from "@mako/protocol/tree-notices"
import type { ApiRunBoundAnswer, ApiRunBoundAsk, ApiRunHanded, ApiRunHandedAnswer } from "@mako/protocol/device-runs"
import type { ApexMailAnswer } from "@mako/protocol/apex-mail"
import type { JsonValue } from "../contracts/json.js"
import type { Advertisement, LiveForm, Payload, RuntimeMediaHandler } from "@mako/protocol"
import { declareScreenViewMethods } from "./device-screens.js"
import type { ScreenInputEvent } from "../contracts/screen-view.js"
import { cloudUrl, runtimeBuild } from "../base/build-identity.js"
import { attendable, CloudAttention, macIdleSeconds } from "./cloud-attention.js"
import type { MacBanners } from "../contracts/notice-route.js"
import { FileAccountEventCursors, memoryAccountEventCursors, type AccountEventScope } from "./account-event-cursor.js"
import type { UsageDestination } from "./account-digest.js"
import type { MachineTime, ThreadDesktop, ThreadMachine } from "@mako/protocol/machine-time"
import { CLOUD_FIN_LIMITS_MS, CloudAccounts, cloudLegacyFiles, cloudSignInName, type BorrowArtifact, type CloudAccountOptions, type CloudThreadMaking, type RuntimeOutbox, type WaitingClaim } from "./cloud-account.js"
import { isAccountListEvent, type AccountListHeard } from "@mako/protocol/account-sessions"
import type { SessionListings } from "@mako/protocol/thread-listing"
import type { WaitingInput, WaitingMessage } from "@mako/protocol/waiting"
import type { AccessChoices as AccountAccessChoices, AccessChoicesAnswer } from "@mako/protocol/access-choices"
import type { AccountPreferences, PreferencesAccount } from "../contracts/preferences.js"
import type { DirectTail } from "../contracts/direct-routes.js"
import type { SessionPublishing } from "./machine-runtime.js"
import type { ContinueState } from "@mako/protocol/continues"
import type { ThreadTaking } from "@mako/protocol/thread-taking"
import type { MoveAnswer, MoveCheckpoint, MoveHandOverRequest, MoveHandOverState, ReturnDeparture, ReturnState } from "@mako/protocol/moves"
import type { RecordsLink } from "@mako/sessions/record-sync"
import type { CloudRepository, GitHubAccessAnswer } from "../contracts/cloud-threads.js"
import type { CloudCarriedFile } from "../contracts/cloud-carried-files.js"
import type { CommitAuthor, GitHubAuthorship } from "../contracts/github-authorship.js"
import type { GitHubCloudAccount } from "../contracts/github-sign-in.js"
import type { CloudConnectionInput } from "../contracts/cloud-access.js"
import type { CloudAccount as CloudAccountView, CloudDevice } from "../contracts/cloud-account.js"
import type { BaseStanding } from "../contracts/cloud-turn-on.js"
import { CloudSignInHarnessSchema } from "../contracts/cloud-sign-ins.js"
import type { AccountSkill, AccountSkillList } from "../contracts/account-skills.js"
import type { AccountRules, AccountRulesAnswer } from "@mako/protocol/account-rules"
import type { AccountHome, AccountHomeAnswer } from "@mako/protocol/account-home"
import type { TakenKey } from "../contracts/cloud-sign-ins.js"
import type { CloudAccountListing, CloudKeptSignIn, CloudShareOutcome, CloudSharedChain, CloudSignIn, CloudSignInChain, CloudSignInHarness, CloudSignInListing, CloudSignInsState, CloudWantedAccount } from "../contracts/cloud-sign-ins.js"
import type { DiagnosticEvents } from "../contracts/telemetry.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { SYNC_WINDOW_MS } from "../contracts/sync-window.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { hostLog } from "../base/host-log.js"
import type { DomainSecrets } from "../base/host-secrets.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { CloudHarnesses } from "../contracts/cloud-harnesses.js"
import type { MethodTable } from "../base/methods.js"
import { CarriedOperations, DirectRoutesHost, type DirectRoutesHostOptions, type GatewayHostOptions, type HostMethods, PortRelay, RouteCounts, hostOperationHandler, loopbackOpener, serveHostThroughGateway } from "../transport/index.js"
import { appPorts } from "./app-ports.js"
import { presentMachine, type MachineCapability } from "../base/machine.js"
import { onMac } from "../base/platform.js"
import { describeThisDevice } from "./device-description.js"
import type { BorrowAnswer, Grant, Lease, Progress, SourceAnswer, Stream } from "@mako/protocol/borrow"
import type { BorrowSnapshot } from "../contracts/setup.js"
import type { OwnerAnswer, OwnerAsk, QuietAnswer, QuietNote } from "@mako/protocol/handoff"
import { localWords } from "@mako/protocol/computer-words"
import type { ArtifactKeep, ArtifactManifest, ArtifactRecordAnswer } from "@mako/protocol/run-artifacts"
import type { ArtifactBlobBody, ArtifactBlobRequest } from "../contracts/artifact-blobs.js"

/** The account's stream skipped a number, or said one was lost: the list is read whole again (`onAccountGap`). */
type AccountListGap = { gap: { after: number; seq: number; why: "skipped" | "lost" } }
/**
 * What the account's list is told: each change, `account-changed` when this Mac signs in, out or to another account
 * (the list is another's then), a gap, and `linked` each time the account's link opens (`onAccountLinked`).
 */
export type AccountListNotice = AccountListHeard | "account-changed" | "linked" | AccountListGap

/** The account's skills as a device keeps them in step (`tools/skill-account.ts` names the same shape). */
export interface SkillAccountStore {
  list(): Promise<AccountSkillList | undefined>
  write(skills: AccountSkill[], expected: number): Promise<boolean>
  put(sha256: string, bytes: Uint8Array): Promise<void>
  get(sha256: string): Promise<Uint8Array>
}

/** The Mako account this host is signed in to, for the services that act as it. */
export interface CloudAccount {
  /** The skills that follow the account (`tools/skill-account.ts`), through this device's sign-in. */
  skills?: SkillAccountStore
  /** The person's rules and lessons that follow the account (`tools/rules-account.ts`), through this device's sign-in. */
  projectAccount?: CloudAccounts["projectAccount"]
  rules?: { scope(): AccountEventScope | undefined; read(): Promise<AccountRulesAnswer | undefined>; write(rules: AccountRules): Promise<AccountRulesAnswer> }
  /** The person's own instruction files the account keeps for cloud Threads (`@mako/protocol/account-home`). */
  homeInstructions?: { keep(home: AccountHome): Promise<AccountHomeAnswer>; drop(): Promise<AccountHomeAnswer> }
  /** Read one approved repository into a new checkout on the destination desktop. */
  desktopGitRead?(input: DesktopGitInput, allowed: () => Promise<boolean>): Promise<boolean>
  /** The person's GitHub token, for this Mac's own gh and Git; null when the account keeps none this device can take. */
  githubTokenForDevice?(): Promise<{ token: string; login: string } | null>
  /** Connect GitHub for the cloud: a gh sign-in's token, checked by the account, which keeps only whose it is. */
  connectGitHub?(token: string): Promise<GitHubCloudAccount>
  /** Internal control transport; no caller-selected URL or clone authority. */
  sourceProjectControl?(input: SourceProjectCommand): Promise<SourceProjectReceipt>
  /** A cloud machine's GitHub access to a repository, asked before a move boots anything; undefined from a cloud that can't say. */
  githubAccess?(repository: string): Promise<GitHubAccessAnswer | undefined>
  /** The account's cloud machine time by Thread over the week; null from a cloud that doesn't keep it, or signed out. */
  machineTime?(): Promise<MachineTime | null>
  /** A cloud Thread's machine as the cloud knows it now, waking nothing; null from a cloud that doesn't say. */
  threadMachine?(cloudThread: string): Promise<ThreadMachine | null>
  /** Keeps a cloud Thread's machine awake until `until`, or no longer (null). */
  keepAwake?(cloudThread: string, until: number | null): Promise<ThreadMachine>
  /** Tells the account how this device could be woken from another (`@mako/protocol/wake`); `unserved` from a cloud that keeps none. */
  putWake?(facts: WakeFacts): Promise<"sent" | "unserved">
  /** Whether a cloud Thread's agents may have a desktop, read (`on` undefined) or set; null from a cloud without the switch. */
  threadDesktop?(cloudThread: string, on?: boolean): Promise<ThreadDesktop | null>
  /** Who the account's cloud commits are authored as, with Mako's bot as its gateway names it; null from a cloud that keeps none. */
  githubAuthorship?(): Promise<GitHubAuthorship | null>
  /** A connection token while this Mac is signed in to Mako. */
  token(): Promise<string | undefined>
  /** A socket to another device's port tunnel on a direct route, or undefined while only the gateway reaches it. */
  portTunnel?(runtimeId: string): Promise<import("ws").WebSocket | undefined>
  /** The gateway's address for another device's port, for when no direct route reaches it. */
  devicePreview?(deviceId: string, port: number): Promise<{ url: string; expiresAt: number }>
  /** The cloud's address this Mac reaches, such as `https://api.example.com`; undefined in a build without one. */
  gateway(): URL | undefined
  /** The signed-in Mako account's ID, or undefined while signed out. */
  id(): Promise<string | undefined>
  /** This device's name in the account (what it joined as), or undefined while signed out. */
  deviceName?(): Promise<string | undefined>
  /**
   * Calls through the cloud as this Mac, to a Thread, another device's runtime or the account, for
   * `gatewayHostCalls`; throws in a build without a cloud. Signing out closes it.
   */
  session: CloudAccounts["session"]
  /** This Mac's device in the account, which its calls act for; undefined while signed out. */
  deviceId(): Promise<string | undefined>
  /** Why this Mac can't use the cloud now: signed out, or an account without it; undefined when it can. */
  cloudBlocked?(): Promise<"signed-out" | "no-cloud" | undefined>
  /** Says what this Mac can serve and its room on its runtime's link; false while that link isn't up. */
  advertise?(advertisement: Advertisement): boolean
  /** Says a session this Mac serves is alive on its runtime's link; false while that link isn't up, or is older. */
  beat?(lease: string, progress?: Progress, streams?: Stream[]): boolean
  /**
   * A cloud Thread in the account, its machine working in a clone of `repository`; the same Thread when made again
   * under its ID. `prepare`: made ahead of its first message, as its person writes it; `ready` once its machine is.
   * `harness`: the one its first message is for, whose start its machine runs ahead as it boots.
   */
  createThread(threadId: string, repository: CloudRepository, options?: CloudThreadMaking): Promise<{ ready: boolean; ended?: true }>
  /** Project bases for these repositories, made in the background ahead of their first cloud Thread. */
  askBases(repositories: CloudRepository[]): Promise<void>
  /** How the cloud stands these repositories' bases, without asking for them again; null from a cloud that doesn't say. */
  baseStandings?(repositories: CloudRepository[]): Promise<Array<{ repository: CloudRepository; standing: BaseStanding }> | null>
  /** A project's cloud snapshot setup (`CloudAccount.setupStatus` and the rest); `status` is null from a cloud that keeps no setup builds. */
  setupBuilds?: {
    status(repository: SetupRepository): Promise<SetupStatus | null>
    log(repository: SetupRepository, build: string): Promise<string>
    rebuild(repository: SetupRepository): Promise<SetupStatus>
    test(repository: SetupRepository, ref: string): Promise<SetupStatus>
  }
  /** This Mac's account as it stands: who, and whether it has the cloud. */
  account?(): Promise<CloudAccountView>
  /** Asks the cloud again what the account has, now: an invite (later a payment) lands at once. */
  checkPlan?(): Promise<CloudAccountView>
  /**
   * Each agent's sign-in as the last check found it (`CloudSignInSync.current`), never checked anew: a `cloud-sign-ins`
   * event says when it changes. Undefined where this Mac shares none.
   */
  signIns?(): Promise<CloudSignInsState | undefined>
  /**
   * A move's checkpoint or carry, a bundle sent to the cloud Thread once by its hash (`CloudAccounts.sendCheckpoint`);
   * `sent` hears how many of its bytes have gone, as they go.
   */
  sendCheckpoint(threadId: string, checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void): Promise<{ sent: boolean }>
  /** This Mac going away, with the Threads the account may continue meanwhile (`CloudAccounts.quiet`); `unserved` from a gateway that takes no notes yet. */
  quiet?(note: QuietNote, record?: (sent: QuietNote) => Promise<void>): Promise<QuietAnswer | "unserved">
  /** Who owns each Session this Mac holds, asked as it's back (`CloudAccounts.owner`); `unserved` from a gateway that doesn't answer it yet. */
  owner?(ask: OwnerAsk): Promise<OwnerAnswer | "unserved">
  /**
   * A move this Mac released, handed to the cloud to carry through once it sent what only it has: the cloud arrives
   * it, claims it (or refuses it), and starts it (`CloudAccounts.handOverMove`).
   */
  handOverMove(threadId: string, move: string, request: MoveHandOverRequest): Promise<MoveHandOverState>
  /** The cloud's promise never to take a move, or its claim if that came first. */
  refuseMove(threadId: string, move: string, reason: string): Promise<MoveAnswer>
  /** What the cloud answered a move; undefined while it hasn't, after holding the ask open up to `waitMs`. */
  moveAnswer(threadId: string, move: string, waitMs?: number): Promise<MoveAnswer | undefined>
  /**
   * A continue of one of this Mac's Sessions the account carries while this Mac was off (`@mako/protocol/continues`),
   * carried on from wherever it stands (`continue: true`, repeated harmlessly) or only read; undefined for none.
   */
  continueState?(session: string, op: string, options?: { carryOn?: boolean }): Promise<ContinueState | undefined>
  /** One ask of the account's continue routes for a press made here, under the correlation ID it keeps (`CloudAccounts.askContinue`). */
  askContinue?(route: "continues.offer" | "continues.press" | "continues.follow", method: "GET" | "POST", path: string, correlationId: string): Promise<{ status: number; body: unknown }>
  /** Where a cloud Thread's session records are kept, as this Mac's device reaches them. */
  threadRecords(threadId: string): Promise<RecordsLink>
  /** Where a device's session records are kept in the account (`CloudAccounts.deviceRecords`): this Mac's own, or another's to read. */
  watchDisplay?: CloudAccounts["displays"]["add"]
  deviceRecords(deviceId: string): Promise<RecordsLink>
  /** Where a device's originals are kept in the account (`CloudAccounts.deviceOriginals`): its Sessions' records, whole. */
  deviceOriginals(deviceId: string): Promise<RecordsLink>
  /** A checkpoint kept beside a cloud Thread's records, read whole into `file`. */
  readCheckpoint(threadId: string, sha256: string, file: string): Promise<void>
  /**
   * A checkpoint kept beside this device's originals (`CloudAccounts.sendDeviceCheckpoint`): a cold Thread's worktree,
   * or a move's to another device, which reads it there.
   */
  sendDeviceCheckpoint?(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string, sent?: (bytes: number) => void): Promise<{ sent: boolean }>
  /** The size the account holds for a device checkpoint's hash; null when it holds none. */
  deviceCheckpointBytes?(sha256: string): Promise<number | null>
  readDeviceCheckpoint?(sha256: string, file: string): Promise<void>
  /** A cloud checkpoint's bundle and a Thread's record of it (`@mako/protocol/device-checkpoints`, `CloudCheckpoints`). */
  sendCloudCheckpointBundle?(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string): Promise<{ sent: boolean }>
  keepCloudCheckpoint?(record: DeviceCheckpoint): Promise<DeviceCheckpointAnswer>
  /** What a Thread's turns make, kept by the account (`@mako/protocol/run-artifacts`): whether it keeps them, each file, each turn's manifest. */
  outputHistory?: CloudAccounts["outputHistory"]
  outputRead?: CloudAccounts["outputRead"]
  outputKeep?: CloudAccounts["outputKeep"]
  artifactKeep?(thread: string, parent: string | undefined): Promise<ArtifactKeep>
  artifactBlob?(sha256: string, method: Parameters<ArtifactBlobRequest>[0], path: string, body?: ArtifactBlobBody): ReturnType<ArtifactBlobRequest>
  recordArtifacts?(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer>
  dropCloudCheckpoint?(thread: string): Promise<void>
  listCloudCheckpoints?(): Promise<DeviceCheckpointList>
  /** Whether the account keeps cloud checkpoints of idle Threads unless the person said; undefined from a cloud before them. */
  checkpointPolicy?(): Promise<boolean | undefined>
  /** The account's switch to move a quiet device's Threads to the cloud by itself; undefined from a cloud before it. */
  autoContinue?(): Promise<boolean | undefined>
  setAutoContinue?(on: boolean): Promise<boolean>
  /** A cloud Thread's return to this Mac, step by step (`CloudAccounts.beginReturn` and the rest). */
  beginReturn(threadId: string, move: string, to?: "archive"): Promise<ReturnState>
  releaseReturn(threadId: string, move: string, departure: ReturnDeparture): Promise<ReturnState>
  cancelReturn(threadId: string, move: string, reason: string): Promise<ReturnState>
  giveBackReturn(threadId: string, move: string, reason: string): Promise<ReturnState>
  finishReturn(threadId: string, move: string): Promise<ReturnState>
  /** A return to the archive, archived: the cloud ends the Thread's machine and keeps its records. */
  archiveReturn(threadId: string, move: string): Promise<ReturnState>
  returnState(threadId: string, move: string): Promise<ReturnState | undefined>
  /**
   * What this device needs to take a cloud Thread it didn't move there (`ThreadTakingSchema`); undefined from a cloud
   * that doesn't say, which the account's list stands in for.
   */
  threadTaking?(threadId: string): Promise<ThreadTaking | undefined>
  /** The account's Sessions as every device lists them (`GET /v1/sessions`), and the account stream's number then. */
  sessionListings?(): Promise<SessionListings>
  retainedHistory?(request: RetainedRequest): Promise<RetainedAnswer | undefined>
  readArchive?(scope: Pick<ArchiveQuery, "account" | "device">, item: ArchiveItem): Promise<ArchiveSlice | null>
  archivePage?(query: ArchiveQuery): Promise<ArchiveResults | undefined>
  historyHeads?(check: HistoryHeads): Promise<(HistoryReceipt & { desktop?: boolean; complete?: boolean }) | undefined>
  publishHistory?(page: HistoryWrite): Promise<HistoryReceipt>
  historyPage?(query: HistoryQuery): Promise<HistoryResults | undefined>
  publishThreadIndex?(page: ThreadIndexWrite): Promise<ThreadIndexReceipt | undefined>
  threadIndexPage?(query: ThreadIndexQuery): Promise<ThreadIndexResults | undefined>
  /** Tells the account's list what changed of this host's Sessions (`SessionPublisher`); called on a tick. */
  reportSessions?(): void
  /** A watched conversation's update went out: a silent runtime link is probed (`CloudAccount.liveSent`). */
  liveSent?(): void
  /**
   * A message for a Session whose owner is off, kept by the account until its owner takes it (`waiting.ts`), under its
   * request ID: sent again, it's the same message. The Session's messages waiting, as they stand after it.
   */
  waitMessage?(session: string, id: string, input: WaitingInput): Promise<WaitingMessage[]>
  /** A waiting message's words changed, only while they're still `expectedText` and it's still waiting. */
  editWaiting?(session: string, id: string, expectedText: string, text: string): Promise<WaitingMessage[]>
  /** A waiting message taken back before its owner took it. */
  unwaitMessage?(session: string, id: string): Promise<WaitingMessage[]>
  /** This Mac's claim on a message that waited for one of its Sessions, before it runs it here (`CloudAccount.claimWaiting`). */
  claimWaiting?(session: string, id: string): Promise<WaitingClaim>
  /** An API run's event into its log on this device's runtime link (`CloudAccounts.runLogEmit`). */
  runLogEmit?(log: string, event: Payload, correlationId: string | undefined, compact: Payload | undefined): boolean
  /** Stops claiming an API run's log owed nothing (`CloudAccounts.runLogRelease`). */
  runLogRelease?(log: string): boolean
  /** The account's devices, by ID and name, and which is this one. */
  devices?(): Promise<{ devices: Array<{ id: string; name: string; kind?: string; platform?: string; lastSeenAt?: string; createdAt?: string } & Partial<Pick<CloudDevice, "link" | "wake" | "apiRuns" | "appVersion">>>; current: string }>
  /** The harness versions the cloud's machines run, or null from a cloud that doesn't say (`CloudAccounts.cloudHarnesses`). */
  cloudHarnesses?(): Promise<CloudHarnesses | null>
  moveAccounts?(): Promise<CloudAccountListing[]>
  cloudFinLimits?(): Promise<CloudFinStatus | null>
  heldCloudFinLimits?(): CloudFinStatus | undefined
  usageDestination?(): UsageDestination | undefined
  reserveCloudFin?(input: CloudFinStart): Promise<CloudFinAnswer>
  cancelCloudFin?(input: CloudFinStart): Promise<CloudFinAnswer>
  startCloudFin?(input: CloudFinPlace): Promise<CloudFinPlaced>
  /** Whether the account holds Fins' notices, as this Mac's runtime link last agreed (`CloudAccounts.holdsTreeNotices`). */
  holdsTreeNotices?(): boolean
  /** A notice of a Fin this Mac runs, posted to the account for its Apex's Session (`CloudAccounts.postTreeNotice`); `unserved` from a gateway with no path for it. */
  postTreeNotice?(notice: JsonValue): Promise<{ answer: TreeNoticeAnswer; retryAfterMs?: number } | "unserved">
  /** Whether a move to the cloud carries an Apex's tree, as this Mac's runtime link last agreed (`CloudAccounts.carriesTree`). */
  carriesTree?(control?: boolean): boolean
  /** Whether the account continues a Thread at the folders its device names on the machine, as its gateway last said (`CloudAccounts.takesCloudPlace`). */
  takesCloudPlace?(): boolean
  /** Whether the account holds mail between Apexes, as this Mac's runtime link last agreed (`CloudAccounts.holdsApexMail`). */
  holdsApexMail?(): boolean
  /** A message from one of this Mac's Apexes to another's Session (`CloudAccounts.postApexMail`); `unserved` from a gateway with no path for it. */
  postApexMail?(mail: JsonValue): Promise<ApexMailAnswer | "unserved">
  /** Whether the account holds the land lease, as this Mac's runtime link last agreed (`CloudAccounts.holdsLandLeases`). */
  holdsLandLeases?(): boolean
  /** This Mac's turn at a base across the account (`CloudAccounts.landLease`); `unserved` from a gateway with no path for it. */
  landLease?(ask: LandLeaseAsk): Promise<LandLeaseAnswer | "unserved">
  /** This Mac's account, while it's signed in. */
  accountId?(): string | undefined
  /** The signed-in device at the send gate, without waiting on a connection. */
  currentDevice?(): { origin: string; account: string; device: string; revision: number } | undefined
  /** Current local account facts for a synchronous confirmation. */
  sessionAccount?(): CloudAccountView
  /** Identifies this sign-in across token renewals, until the device leaves. */
  sessionEnrollment?(): string | undefined
  /** The account's device trust (`CloudAccounts.deviceTrust`); null from a cloud that keeps none. */
  deviceTrust?(): Promise<DeviceTrust | null>
  /** One object for the account's device trust, and its answer (`CloudAccounts.postDeviceTrust`). */
  postDeviceTrust?(path: string, body: JsonValue, method?: "POST" | "DELETE"): Promise<TrustPostAnswer>
  /** The cloud this Mac is signed in to, by its origin (`CloudAccounts.cloudOrigin`). */
  cloudOrigin?(): string | undefined
  /** Whether the placing device can verify a saved Session or outstanding update. */
  treeEvidence?(ask: TreeEvidenceAsk): Promise<TreeEvidence>
  /** The account's record of a Fin this Mac placed elsewhere, kept or ended (`CloudAccounts.treeEdge`); `unserved` from a gateway that keeps none. */
  treeEdge?(ask: TreeEdgeAsk): Promise<TreeEdgeAnswer | "unserved">
  /** What the account's runs say binds a Fin's lead's tree (`CloudAccounts.apiRunBound`); `unserved` from a gateway that keeps none. */
  apiRunBound?(ask: ApiRunBoundAsk): Promise<ApiRunBoundAnswer | "unserved">
  /** A same-device handoff from an API run's tree (`CloudAccounts.apiRunHanded`); `unserved` from a gateway that keeps none. */
  apiRunHanded?(handed: ApiRunHanded): Promise<ApiRunHandedAnswer | "unserved">
  /** The person's access choices as the account keeps them, or null from a cloud that doesn't keep them yet. */
  accessChoices?(): Promise<AccessChoicesAnswer | null>
  /** Makes `choices` the account's (with `fill`, only where it has none); all of them after, or null as above. */
  chooseAccess?(choices: AccountAccessChoices, fill: boolean): Promise<AccessChoicesAnswer | null>
  /** A project's carried files in the account's secret store, by its repository: listed, put and removed, never read. */
  carriedFiles?: {
    accountId?(): string | undefined
    list(repository: string): Promise<CloudCarriedFile[]>
    put(repository: string, file: { path: string; data: Buffer; names: string[] }): Promise<CloudCarriedFile>
    remove(repository: string, path?: string): Promise<string[]>
  }
  /** Only a device enabled for the project can take values. */
  variables?: VariablesStore
  /** The account's broker, for Setup: what it holds for this person, this device's answer to an ask, a revoke. */
  borrow?: {
    snapshot(since: number): Promise<BorrowSnapshot | null>
    /** The grants that stand there, as this device advertises by them; null from a cloud that has none. */
    grants(): Promise<Grant[] | null>
    /** This device's answer as a source, and the broker's decision on it. */
    answer(ask: string, answer: SourceAnswer): Promise<BorrowAnswer | undefined>
    revoke(grant: string): Promise<void>
    /** The account's live leases; null from a cloud without a broker. */
    leases(): Promise<Lease[] | null>
    /** The person ends a session lease: its device stops what it serves under it. */
    cancel(lease: string): Promise<void>
    /** A file a session this Mac serves made, given to its lease as a sealed artifact for its borrower alone. */
    artifact(lease: string, name: string, file: string, bytes: number): Promise<BorrowArtifact>
  }
  /** Hears what the account's list of Sessions is told (`AccountListNotice`), in the stream's order, as it comes; returns how to stop. */
  onThreadListings?(listener: (heard: AccountListNotice) => void): () => void
  /** Hears the cloud answer the account's link's heartbeat, about every 25 s while it's up; returns how to stop. */
  onAccountAnswered?(listener: () => void): () => void
  /** Hears each call to the cloud end, by route and outcome: one that answered shows its server working; returns how to stop. */
  onCloudRequest?(listener: (call: Pick<DiagnosticEvents["cloud.request"], "route" | "outcome" | "status" | "ms">) => void): () => void
  /** Hears each answer whose body stalled or broke off after its call was heard answering (`onCloudRequest`); returns how to stop. */
  onCloudAnswer?(listener: (body: Pick<DiagnosticEvents["cloud.answer"], "route" | "outcome">) => void): () => void
  /** Hears each time this device's runtime is enrolled on a new link: its account's other devices' calls reach it from then. */
  onRuntimeLinked?(listener: () => void): () => void
  /** The account's automations calls (`@mako/protocol/automations-cloud`), through this Mac's device sign-in. */
  automations?: AutomationCloudApi
  /** Hears the account say its automations' runs changed (`automations-changed`), and its link open; returns how to stop. */
  onAutomationsChanged?(listener: () => void): () => void
  /**
   * Hears the account say a project's recipe versions changed (`recipes-changed`, its repository), or that it may have
   * unheard (none: a gap, a new link, another account); returns how to stop.
   */
  onRecipesChanged?(listener: (repository?: string) => void): () => void
  /**
   * Hears the account say the person's rules or skills changed (`rules-changed`, `skills-changed`, at the revision the
   * change made), or that it may have unsaid one (no revision: a gap, a new link, another account); returns how to stop.
   */
  onFollowedChanged?(listener: (what: "rules" | "skills", revision?: number) => void): () => void
  /** Whether the account's link is open and heard from within a ping: what the account says reaches this Mac now. */
  accountHeard?(): boolean
  /** The account's link tried now if it isn't heard, rather than at its next backoff step: whether it opened (`CloudLink.reach`). */
  reachAccount?(): Promise<boolean>
  /** Ownership work began or ended: probe the account promptly only while that work waits. */
  checkAccountWaiting?(): void
  /** After the machine slept or the host was paused: the sign-in may have lapsed meanwhile. */
  wake(): void
  /** The Mac is going to sleep or shutting down: its runtime tells the cloud first (`CloudAccounts.leaving`). */
  leaving?(why: "sleep" | "quit"): void
  stop(): void | Promise<void>
}


/** The account's store of shared sign-ins in Mako Cloud, through this Mac's device sign-in. */
interface HarnessSignInStore {
  usageOwner(): string | undefined
  deviceSignIns(known?: string, needOrigins?: boolean): Promise<DeviceSignInsRead | undefined>
  publishDeviceSignIns(write: DeviceSignInsWrite): Promise<void>
  scope?(): string | undefined
  enrollment?(): string | undefined
  /** Why nothing can be sent now, or undefined when it can. */
  blocked(): Promise<CloudSignInsState["blocked"]>
  list(): Promise<{ signIns: CloudSignInListing[]; kept: CloudKeptSignIn[]; revision?: number; accounts?: CloudAccountListing[]; wanted?: CloudWantedAccount[] }>
  put(signIn: CloudSignIn): Promise<void>
  remove(harness: CloudSignInHarness): Promise<void>
  /** One of this Mac's accounts of a harness, by its name here, for the machines whose Thread is pinned to it. */
  putAccount(harness: CloudSignInHarness, account: string, signIn: CloudSignIn): Promise<void>
  removeAccount(harness: CloudSignInHarness, account: string): Promise<void>
  share(harness: CloudSignInHarness, chain: CloudSignInChain): Promise<CloudShareOutcome>
  pull(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  refresh(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  join(harness: CloudSignInHarness): Promise<CloudSharedChain | null>
  takeKey(harness: CloudSignInHarness): Promise<TakenKey | null>
  disconnect(harness: CloudSignInHarness): Promise<void>
}

/** Keeps the account's store holding this Mac's harness sign-ins, once the person has said to share them. */
interface HarnessSignInSharing {
  usageViewer?(): (answer: AccountUsageAnswer) => VerifiedUsageLimit[]
  invalidateUsage?(): void
  setOfflineRenewal(approval: string, enabled: boolean): Promise<CloudSignInsState>
  start(): void
  stop(): void
  check(): Promise<CloudSignInsState>
  /** The last check as it stands; never checks. */
  current(): Promise<CloudSignInsState>
  state(): Promise<CloudSignInsState>
  share(sharing: boolean, enrollment?: string): Promise<CloudSignInsState>
  /** Takes the account's sign-in of `harness` on this Mac, which the person had signed out of here. */
  take(harness: CloudSignInHarness): Promise<CloudSignInsState>
  /** The machine woke: take what the cloud refreshed meanwhile, before anything runs on the old. */
  wake(): void
  /** The account's stream said the sign-ins changed at `revision`, or may have unheard (none): read them again. */
  heard?(revision?: number): void
}

/**
 * What a follower that left this device's direct route is told it missed there (`mako:direct-tail`): null where nothing
 * kept reaches back so far, or the conversation is no longer published from here (unpublished or archived while its
 * tail lingered), so it isn't read from a tail it may no longer read.
 */
export function directTailAnswer(direct: Pick<DirectRoutesHost, "tail"> | undefined, sessions: Pick<SessionPublishing, "published"> | undefined, conversation: string, after: number, reads: LiveForm): DirectTail | null {
  if (sessions?.published?.(conversation) === false) return null
  return direct?.tail(conversation, after, reads) ?? null
}

/**
 * The Mako account, against the cloud `cloudUrl` names; a build without one says so and offers nothing.
 * A fixture desk signs in only to a cloud on this Mac, and is given secrets kept in memory, so its profile isn't written.
 */
export function declareCloudAccountMethods(methods: MethodTable & Pick<HostMethods, "invoke">, {
  environment,
  secrets,
  machine,
  emit,
  fixture,
  signedIn,
  signedOut,
  finLimitsChanged,
  projectReadChanged,
  request,
  answer,
  harnessSignIns,
  sessions,
  signedFiles,
  jobs,
  accessChoices,
  preferences,
  lending,
  waitingForAccount,
  watched,
  media,
  removed,
  peerRemoved,
  liveVersions,
  deviceQuiet,
  banners,
  deviceTrust,
  directRoutes,
  watchNetwork,
  runLogs,
  screenViews,
}: {
  /**
   * This device's screens as the account's other devices watch them (`ScreenViews`): their video on the direct
   * listener, and each viewer's input. None where nothing may be watched (a fixture desk, a cloud machine).
   */
  screenViews?: { media: RuntimeMediaHandler; input(device: string, session: string, events: readonly ScreenInputEvent[]): Promise<void> }
  /** Where this device's API run logs outlive its runtime's link and the process (`RunLogStore`); a fixture desk keeps none. */
  runLogs?: RuntimeOutbox
  /**
   * This device's direct routes (`transport/direct-network.ts`), on while it's signed in with its runtime: a Mac's or
   * a Linux machine's own host, never a fixture desk's nor a cloud machine's, whose only way in is the gateway. A test
   * hands in its own Tailscale and interfaces.
   */
  directRoutes?: Pick<DirectRoutesHostOptions, "tailscale" | "addresses" | "saidPort" | "fetch" | "off">
  watchNetwork?: CloudAccountOptions["watchNetwork"]
  environment: Pick<HostEnvironment, "dataRoot" | "version" | "build">
  /** Device grants here (`DeviceTrustHost`): the account's word that its trust changed, a gap, or a new link. */
  deviceTrust?: () => (PermissionTrust & { heard(revision?: number): void; desktopGit?: DesktopGitSigner }) | undefined
  secrets: DomainSecrets
  machine: MachineCapability
  emit: (event: HostEvent) => void
  fixture: boolean
  waitingForAccount?: () => boolean
  /** A device the person removed from here, after the account removed it: a machine this Mac set up is uninstalled too. */
  removed?: (deviceId: string) => void
  /** Invalidate local reading grants even without a direct network route. */
  peerRemoved?: (deviceId: string) => void
  /** Each device's Mako as it said it lately, by device, which `mako:cloud-devices` lists in place of the account's record. */
  liveVersions?: () => ReadonlyMap<string, string> | undefined
  /** Whether the account holds another device quiet: asleep, off or signed out, so on no route whatever this one tries. */
  deviceQuiet?: (deviceId: string) => boolean
  signedIn?: () => void
  signedOut?: () => void
  finLimitsChanged?: () => void
  projectReadChanged?: () => void
  request?: (call: DiagnosticEvents["cloud.request"]) => void
  answer?: (body: DiagnosticEvents["cloud.answer"]) => void
  /** Shares this Mac's harness sign-ins with the account's cloud machines; a fixture desk shares none. */
  harnessSignIns?: (options: { dataRoot: string; store: HarnessSignInStore; onChange: (signIns: CloudSignInsState) => void }) => HarnessSignInSharing
  /** What tells the account's list of this Mac's Sessions over its runtime's link (`SessionPublisher`). */
  sessions?: SessionPublishing
  /** This Mac's signed files and nothing else (`readSignedFile`): what a phone's transcript draws its media from. */
  signedFiles?: (request: Request) => Promise<Response>
  /** Mako's banner settings on this Mac (`readMacBanners`): a Mac whose banners won't show isn't one its person is at. */
  banners?: () => Promise<MacBanners | undefined>
  /** The host's recurring work: the account's word on whether the person is at this Mac runs there. */
  jobs: Pick<HostJobs, "every">
  /** On while a client watches: the account's cloud Fin limits are read for what windows show only then. */
  watched?: JobDemand
  /**
   * The person's access choices: what the account's stream says of them (`access-chosen`), and when they should be read
   * again, as this Mac signs in or to another account, or the stream may have missed an event.
   */
  accessChoices?: { heard(answer: AccessChoicesAnswer): void; again(): void }
  /**
   * The preferences that follow the person: what the account's stream says changed (`preferences-changed`), and when
   * they should be read again, as for access choices.
   */
  preferences?: { bind(account: PreferencesAccount | undefined): void; heard(answer: AccountPreferences): void; again(): void; linked(): void }
  /** What this Mac lends under borrowing's leases, as its runtime's link carries it (`CloudAccountOptions.lending`). */
  lending?: CloudAccountOptions["lending"]
  /**
   * The live streams the account's other devices watch on this Mac's link: a preview's video of a tab or an app's
   * window, encoded by the desktop app (`controlVideoMedia`). Without it, every watch ends at once.
   */
  media?: GatewayHostOptions["media"]
}): CloudAccount {
  let status: string | undefined
  /** What the sign-ins depend on in the account: who it is and whether it has the cloud. */
  let standing: string | undefined
  let usageOwner: string | undefined
  // A peer lookup must discard an answer spanning a change, even a sign-out followed by the same sign-in.
  let deviceRevision = 0
  let described: Promise<{ name: string; platform: string; appVersion: string }> | undefined
  const { dataRoot } = environment
  // What this desktop read of older Threads, kept a window after it was last opened.
  const historyReads = { folder: join(dataRoot, "history-reads"), keptFor: SYNC_WINDOW_MS }
  if (!fixture) void tidyHistoryReads(historyReads).catch(() => undefined)
  secrets.adoptLegacy(cloudLegacyFiles(dataRoot))
  // The sign-ins reach the account through `cloud`, made next, and read nothing until they start below it.
  const sync = harnessSignIns?.({
    dataRoot,
    store: {
      scope: () => standing,
      usageOwner: () => usageOwner,
      enrollment: () => cloud.signInEnrollment(),
      blocked: () => cloud.signInsBlocked(),
      list: () => cloud.signIns(),
      deviceSignIns: (known, needOrigins) => cloud.deviceSignIns(known, needOrigins),
      publishDeviceSignIns: (write) => cloud.publishDeviceSignIns(write),
      put: (signIn) => cloud.saveSignIn(signIn),
      remove: (harness) => cloud.removeSignIn(harness),
      putAccount: (harness, account, signIn) => cloud.saveAccountSignIn(harness, account, signIn),
      removeAccount: (harness, account) => cloud.removeAccountSignIn(harness, account),
      share: (harness, chain) => cloud.shareSignIn(harness, chain),
      pull: (harness) => cloud.pullSignIn(harness),
      refresh: (harness) => cloud.refreshSignIn(harness),
      join: (harness) => cloud.joinSignIn(harness),
      takeKey: (harness) => cloud.takeKeySignIn(harness),
      disconnect: (harness) => cloud.disconnectSignIn(harness),
    },
    onChange: (signIns) => emit({ type: "cloud-sign-ins", signIns }),
  })
  const threadListeners = new Set<(heard: AccountListNotice) => void>()
  const answeredListeners = new Set<() => void>()
  const requestListeners = new Set<(call: Pick<DiagnosticEvents["cloud.request"], "route" | "outcome" | "status" | "ms">) => void>()
  const answerListeners = new Set<(body: Pick<DiagnosticEvents["cloud.answer"], "route" | "outcome">) => void>()
  const automationListeners = new Set<() => void>()
  const runtimeListeners = new Set<() => void>()
  const recipeListeners = new Set<(repository?: string) => void>()
  const followedListeners = new Set<(what: "rules" | "skills", revision?: number) => void>()
  const followedUnsaid = () => {
    for (const listener of followedListeners) {
      listener("rules")
      listener("skills")
    }
  }
  /**
   * Each operation another device ran here directly, by its ID: its repeat through the gateway, after its direct
   * connection was lost, joins that run rather than running again (`CarriedOperations`).
   */
  const directOperations = new CarriedOperations()
  const handleDirect = hostOperationHandler({ route: "direct", invoke: methods.invoke.bind(methods) })
  /** The ports this device's Threads share with the account's other devices: what a tunnel or a phone may open. */
  const shared = () => appPorts((channel, args, client, history) => methods.invoke(channel, args, client, history))
  const direct = directRoutes && new DirectRoutesHost({
    ...directRoutes,
    addressesChanged: () => cloud.addressesChanged(),
    dataRoot,
    webSockets: () => heavy.ws.load("direct routes"),
    cloud: () => {
      const origin = cloud.cloudOrigin()
      return origin ? new URL(origin) : undefined
    },
    ownToken: () => cloud.optionalConnectionToken(),
    handle: (operation) => directOperations.run(operation, handleDirect),
    sink: (sink) => sessions?.direct?.(sink),
    ...(screenViews && { media: screenViews.media }),
    ports: { shared, open: loopbackOpener(async (port) => (await shared()).has(port)) },
  })
  /** Its routes follow the sign-in: on with this device's runtime, off once it's signed out or its runtime is. */
  const directFollows = (account: CloudAccountView) => {
    if (!direct) return
    const state = account.state
    if (state.status === "signed-in" && state.runtime !== "off") void direct.start({ runtimeId: `d-${state.device.id}`, account: state.account.id }).catch((error: Error) => hostLog("direct", "the direct routes didn't start", { error: error.message }))
    else void direct.stop(state.status === "signed-in" ? "no runtime" : "signed out")
  }
  const routeCounts = fixture ? undefined : new RouteCounts({ dataRoot, quiet: deviceQuiet })
  const cloud = new CloudAccounts({
    url: cloudUrl(environment),
    routeCounts,
    onPreferencesAccount: (account) => preferences?.bind(account && {
      ...account, legacy: !!environment.build.makoCloud && new URL(environment.build.makoCloud).origin === account.origin,
    }),
    direct: Boolean(directRoutes) && !directRoutes?.off,
    watchNetwork,
    secrets: secrets.secrets,
    secretName: cloudSignInName(dataRoot),
    eventCursors: fixture ? memoryAccountEventCursors() : new FileAccountEventCursors(join(dataRoot, "account-events")),
    // A host with no screen (a server, or one started for a check) has no browser to open: the sign-in page waits in
    // the account's state, which says where it is, for whoever opens it.
    openExternal: async (url) => {
      if (machine.kind === "absent") return hostLog("cloud", "no browser here; the sign-in page waits in the account's state", { reason: machine.reason })
      await presentMachine(machine).openUrl(url)
    },
    device: () => (described ??= describeThisDevice(environment.version)),
    fixture,
    onChange: (account) => {
      if (status === "signing-in" && account.state.status === "signed-in") signedIn?.()
      if (status === "signed-in" && account.state.status !== "signed-in") signedOut?.()
      status = account.state.status
      directFollows(account)
      emit({ type: "cloud-account", account })
      // A grant, a revoke, a sign-in or a sign-out changes what the sign-ins may do; read them again then,
      // or Settings keeps saying "no cloud" after the grant until something else asks.
      const next = account.state.status === "signed-in" ? `${account.state.account.id}:${account.state.device.id}:${account.state.account.entitlements.join(",")}` : account.state.status
      const changed = standing !== undefined && next !== standing
      standing = next
      const owner = account.state.status === "signed-in" && account.state.connection === "connected" ? account.state.device.id : undefined
      const lost = usageOwner && usageOwner !== owner
      usageOwner = owner
      if (changed || lost) sync?.invalidateUsage?.()
      if (changed) {
        deviceRevision++
        void sync?.check()
        for (const listener of threadListeners) listener("account-changed")
        for (const listener of recipeListeners) listener()
        followedUnsaid()
        // A grant or a revoke of the cloud changes the Fin limits with no word on the stream (a reading without the
        // cloud says nothing more until then): read them again.
        void Promise.resolve().then(() => cloud.heardFinLimits())
        accessChoices?.again()
      }
    },
    log: (message, fields) => hostLog("cloud", message, fields),
    ...(waitingForAccount && { waitingForAccount }),
    // Every window hears of the account's devices, so one that joined is said wherever this Mac is looked at. A change
    // to the account's Threads goes to what lists them, which tells windows of the conversations it changes.
    onAccountEvent: (heard) => {
      const { event } = heard
      // Another device removed or signed out: its direct connections to this one end now, not when its token runs out.
      if (event.type === "device-removed") {
        sync?.invalidateUsage?.()
        deviceRevision++
        if (!heard.mine) {
          direct?.revoke(event.deviceId)
          peerRemoved?.(event.deviceId)
        }
      }
      if (isAccountListEvent(event)) {
        for (const listener of threadListeners) listener({ seq: heard.seq, event })
        return
      }
      if (event.type === "access-chosen") {
        accessChoices?.heard({ choices: event.choices, revision: event.revision })
        return
      }
      if (event.type === "preferences-changed") {
        const account = cloud.accountId()
        if (account) preferences?.heard({ account, preferences: event.preferences, revision: event.revision })
        return
      }
      if (event.type === "automations-changed") {
        for (const listener of automationListeners) listener()
        return
      }
      // What this Mac read of the cloud's Fin limits, sign-ins and recipes is read again on the account's word, not on a timer.
      if (event.type === "fins-changed") {
        cloud.heardFinLimits(event.revision)
        return
      }
      if (event.type === "sign-ins-changed") {
        sync?.invalidateUsage?.()
        sync?.heard?.(event.revision)
        return
      }
      // A grant revoked or given, a key added or a pairing's step: read again now, so a revocation is held at once.
      if (event.type === "device-trust-changed") {
        sync?.invalidateUsage?.()
        deviceRevision++
        deviceTrust?.()?.heard(event.revision)
        return
      }
      if (event.type === "recipes-changed") {
        for (const listener of recipeListeners) listener(event.repository)
        return
      }
      if (event.type === "rules-changed" || event.type === "skills-changed") {
        for (const listener of followedListeners) listener(event.type === "rules-changed" ? "rules" : "skills", event.revision)
        return
      }
      hostLog("cloud", "account event", { seq: heard.seq, type: event.type, mine: heard.mine })
      emit({ type: "cloud-account-event", seq: heard.seq, at: heard.at, event, mine: heard.mine })
    },
    // The stream skipped a number: what lists the account reads it whole again.
    onAccountGap: (gap) => {
      sync?.invalidateUsage?.()
      deviceRevision++
      hostLog("cloud", "the account's stream skipped; its list is read again", gap)
      for (const listener of threadListeners) listener({ gap })
      accessChoices?.again()
      preferences?.again()
      cloud.heardFinLimits()
      sync?.heard?.()
      deviceTrust?.()?.heard()
      for (const listener of recipeListeners) listener()
      followedUnsaid()
    },
    onAccountLinked: () => {
      sync?.invalidateUsage?.()
      deviceRevision++
      preferences?.linked()
      deviceTrust?.()?.heard()
      // Read once as the link opens; after that, on the account's word (`fins-changed`, `sign-ins-changed`, `recipes-changed`).
      cloud.heardFinLimits()
      sync?.heard?.()
      for (const listener of recipeListeners) listener()
      followedUnsaid()
      for (const listener of threadListeners) listener("linked")
      // What the account fired or offered while its link was down is read now, not at the next poll.
      for (const listener of automationListeners) listener()
    },
    onAccountAnswered: () => {
      for (const listener of answeredListeners) listener()
    },
    onRuntimeLinked: () => {
      for (const listener of runtimeListeners) listener()
    },
    onFinLimitsChanged: () => finLimitsChanged?.(),
    onProjectReadChanged: projectReadChanged,
    onRequest: (call) => {
      request?.(call)
      for (const listener of requestListeners) listener(call)
    },
    onAnswer: (body) => {
      answer?.(body)
      for (const listener of answerListeners) listener(body)
    },
    sessions,
    ...(lending && { lending }),
    ...(runLogs && { outbox: runLogs }),
    // With the cloud entitlement, this Mac answers its account's other devices and the cloud through the same
    // dispatcher as its own windows: the same schemas, the same refusals, the same logs.
    runtime: {
      serve: (link, { runtimeId, credential, threads, watch, lending: lent }) => {
        const options: GatewayHostOptions = {
          runtimeId,
          build: runtimeBuild(environment),
          credential,
          threads,
          invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
        }
        if (watch) options.watch = watch
        if (lent) options.lending = lent
        options.carried = directOperations
        if (media) options.media = media
        // A phone opening a Thread's website reaches it through this link, and only the ports this Mac's apps serve on.
        options.ports = new PortRelay({ allowed: shared, signedFiles, webSockets: () => heavy.ws.load("a WebSocket from another device to a Thread's app") })
        return serveHostThroughGateway(link, options)
      },
    },
  })

  // While its person is at this Mac, the account holds their notices: the Mac's own banner is the one they see.
  const attention = attendable(machine, onMac())
    ? new CloudAttention({ idle: macIdleSeconds, ...(banners && { banners }), say: (attending) => cloud.attend(attending), signedIn: () => status === "signed-in", log: (message, fields) => hostLog("cloud", message, fields) })
    : undefined
  jobs.every("read the account's cloud Fin limits", CLOUD_FIN_LIMITS_MS, () => cloud.cloudFinLimits(CLOUD_FIN_LIMITS_MS).then(() => {}, () => {}), { firstAfterMs: 0, ...(watched && { needs: [watched] }) })
  attention?.start(jobs, watched)

  // Where an ask that needs the person goes from this Mac now, and why, for Settings › Notifications to say. Null where
  // the host never says its person is at it (a screenless host, Linux, Windows): its asks go as the account decides.
  methods.handle("mako:notice-route", () => attention?.route() ?? null)
  methods.handle("mako:account-usage-places", async () => {
    const verify = sync?.usageViewer?.()
    const answer = await cloud.accountUsage()
    if (!answer) return null
    const verifiedLimits = verify?.(answer)
    for (const { digest } of answer.places) delete digest.scopedLimits
    return verifiedLimits?.length ? { ...answer, verifiedLimits } : answer
  })
  methods.handle("mako:cloud-account", () => cloud.ready())
  // Another device asks, through the gateway, how else this one is reached (`@mako/protocol/direct-routes`).
  methods.handle("mako:direct-routes", () => direct?.routes() ?? { runtimeId: "", routes: [] })
  // A follower that left this device's direct route for the gateway asks what it missed there (`askDirectTail`); null
  // where nothing kept reaches back so far, and it reads the conversation again.
  methods.handle("mako:direct-tail", (conversation: string, after: number, reads: LiveForm) => directTailAnswer(direct, sessions, conversation, after, reads))
  methods.handle("mako:direct-routes-reading", () => direct?.reading() ?? { on: false, lan: [], tailnet: undefined })
  methods.handle("mako:cloud-sign-in", () => cloud.signIn())
  methods.handle("mako:cloud-sign-in-cancel", () => cloud.cancelSignIn())
  // Each device's Mako as it said it lately, where it did (`DeviceFollow`): the account keeps the one it joined with.
  methods.handle("mako:cloud-devices", async () => {
    const listed = await cloud.devices()
    const versions = liveVersions?.()
    return versions?.size ? { ...listed, devices: listed.devices.map((device) => (versions.has(device.id) ? { ...device, appVersion: versions.get(device.id)! } : device)) } : listed
  })
  methods.handle("mako:cloud-sign-in-holders", () => cloud.signInHolders())
  methods.handle("mako:cloud-sign-in-take-back", (harness: string, deviceId: string) => cloud.takeSignInBack(CloudSignInHarnessSchema.parse(harness), deviceId))
  declareScreenViewMethods(methods, cloud, () => deviceTrust?.(), screenViews)
  declareDevicePermissions(methods, cloud, () => deviceTrust?.(), async (on) =>
    SlotsSettingSchema.nullable().parse(decodeRuntimeValue(await methods.invoke("mako:machine-slots-set", [on]))))
  methods.handle("mako:cloud-device-remove", async (id: string) => {
    const account = await cloud.removeDevice(id)
    peerRemoved?.(id)
    removed?.(id)
    return account
  })
  // Shared Threads (`@mako/protocol/shares`): the account's links, made and stopped by the person, from any device.
  methods.handle("mako:shares", () => cloud.shares())
  // What the conversation's turns made before now is the host's that runs it to keep (`mako:live-keep-made`), asked by the window.
  methods.handle("mako:share-output", (start: OutputShareStart) => cloud.shareOutput(start))
  methods.handle("mako:share-thread", (conversation: string, audience?: ShareAudience) => cloud.shareThread(conversation, audience))
  methods.handle("mako:share-change", (token: string, audience: ShareAudience) => cloud.changeShare(token, audience))
  methods.handle("mako:share-stop", (token: string) => cloud.stopShare(token))
  // API keys (`@mako/protocol/public-api`): made, listed and revoked by the person. A new key's secret is in the answer to
  // the window that made it, once, and nowhere else: neither this Mac nor the account keeps it.
  methods.handle("mako:api-keys", () => cloud.apiKeys())
  methods.handle("mako:api-key-make", (create: ApiKeyCreate) => cloud.makeApiKey(create))
  methods.handle("mako:api-key-revoke", (id: string) => cloud.revokeApiKey(id))
  methods.handle("mako:cloud-browser-sessions", () => cloud.browserSessions())
  methods.handle("mako:cloud-browser-session-end", (id: string) => cloud.endBrowserSession(id))
  methods.handle("mako:cloud-browser-sessions-end", () => cloud.endBrowserSessions())
  methods.handle("mako:cloud-sign-out", () => cloud.signOut())
  // "Open pull requests as me": the account's own GitHub token, checked and kept by the cloud; this Mac sends it once and keeps none.
  methods.handle("mako:github-token", () => cloud.githubToken())
  methods.handle("mako:github-token-save", (token: string, repository?: string) => cloud.saveGitHubToken(token, repository))
  methods.handle("mako:github-token-remove", () => cloud.removeGitHubToken())
  // Cloud access: the account's cloud logins, kept by the account; this Mac reads, connects, changes, removes and tests them and keeps none.
  methods.handle("mako:cloud-access", () => cloud.cloudAccess())
  methods.handle("mako:cloud-access-connect", (target: CloudConnectionInput) => cloud.connectCloudAccess(target))
  methods.handle("mako:cloud-access-save", (id: string, target: CloudConnectionInput) => cloud.saveCloudAccess(id, target))
  methods.handle("mako:cloud-access-remove", (id: string) => cloud.removeCloudAccess(id))
  methods.handle("mako:cloud-access-test", (id: string, repository?: string) => cloud.testCloudAccess(id, repository))
  // Who cloud commits and pull requests are authored as: the person or Mako's bot, kept by the account.
  methods.handle("mako:github-authorship", () => cloud.githubAuthorship())
  methods.handle("mako:github-access", (repository: string) => cloud.githubAccess(repository))
  // Connect GitHub for the cloud through Mako's GitHub App: the code the person enters on GitHub, and how it stands.
  methods.handle("mako:github-account", () => cloud.githubAccount())
  methods.handle("mako:github-disconnect", (expected: GitHubDisconnect) => cloud.githubDisconnect(expected))
  methods.handle("mako:github-device-start", () => cloud.githubDeviceStart())
  methods.handle("mako:github-device-poll", (flow: string) => cloud.githubDevicePoll(flow))
  methods.handle("mako:github-device-cancel", (flow: string) => cloud.githubDeviceCancel(flow))
  methods.handle("mako:github-authorship-save", (as: CommitAuthor) => cloud.saveGitHubAuthorship(as))

  sync?.start()
  const unsharable = () => Promise.reject(new Error(localWords("This Mac can't share sign-ins with Mako Cloud.")))
  // A move picker only reads the last report. Opening it must never trigger a sign-in sync or adoption.
  methods.handle("mako:cloud-sign-ins", (mode?: "current") => sync ? mode === "current" ? sync.current() : sync.state() : unsharable())
  methods.handle("mako:cloud-sign-ins-offline-renewal", (approval: string, enabled: boolean) => sync?.setOfflineRenewal(approval, enabled) ?? unsharable())
  methods.handle("mako:cloud-sign-ins-share", (sharing: boolean, enrollment?: string) => sync?.share(sharing, enrollment) ?? unsharable())
  methods.handle("mako:cloud-sign-ins-take", (harness: string) => sync?.take(CloudSignInHarnessSchema.parse(harness)) ?? unsharable())
  return {
    skills: {
      list: () => cloud.skillList(),
      write: (skills, expected) => cloud.writeSkillList(skills, expected),
      put: (sha256, bytes) => cloud.putSkillFile(sha256, bytes),
      get: (sha256) => cloud.skillFile(sha256),
    },
    projectAccount: () => cloud.projectAccount(),
    rules: {
      scope: () => cloud.rulesScope(),
      read: () => cloud.accountRules(),
      write: (rules) => cloud.writeAccountRules(rules),
    },
    homeInstructions: {
      keep: (home) => cloud.keepHomeInstructions(home),
      drop: () => cloud.dropHomeInstructions(),
    },
    desktopGitRead: (input, allowed) => cloud.desktopGitRead(input, (scope, project) => deviceTrust?.()?.desktopGit?.(scope, project) ?? Promise.resolve(undefined), allowed),
    githubTokenForDevice: () => cloud.takeGitHubToken(),
    connectGitHub: (token: string) => cloud.connectGitHub(token),
    githubAuthorship: () => cloud.githubAuthorship(),
    token: () => cloud.optionalConnectionToken(),
    portTunnel: (runtimeId) => cloud.portTunnelSocket(runtimeId),
    devicePreview: (deviceId, port) => cloud.devicePreview(deviceId, port),
    gateway: () => cloud.gateway(),
    id: async () => {
      const { state } = await cloud.ready()
      return state.status === "signed-in" ? state.account.id : undefined
    },
    deviceName: async () => {
      const { state } = await cloud.ready()
      return state.status === "signed-in" ? state.device.name : undefined
    },
    session: (changed) => cloud.session(changed),
    sourceProjectControl: (input) => cloud.sourceProjectControl(input),
    deviceId: () => cloud.deviceId(),
    cloudBlocked: () => cloud.signInsBlocked(),
    createThread: (threadId, repository, options) => cloud.createThread(threadId, repository, options),
    askBases: (repositories) => cloud.askBases(repositories),
    baseStandings: (repositories) => cloud.baseStandings(repositories),
    setupBuilds: {
      status: (repository) => cloud.setupStatus(repository),
      log: (repository, build) => cloud.setupLog(repository, build),
      rebuild: (repository) => cloud.setupRebuild(repository),
      test: (repository, ref) => cloud.setupTest(repository, ref),
    },
    account: () => cloud.ready(),
    checkPlan: () => cloud.checkPlan(),
    signIns: async () => sync?.current(),
    sendCheckpoint: (threadId, checkpoint, file, sent) => cloud.sendCheckpoint(threadId, checkpoint, file, sent),
    quiet: (note, record) => cloud.quiet(note, record),
    putWake: (facts) => cloud.putWake(facts),
    owner: (ask) => cloud.owner(ask),
    handOverMove: (threadId, move, request) => cloud.handOverMove(threadId, move, request),
    refuseMove: (threadId, move, reason) => cloud.refuseMove(threadId, move, reason),
    moveAnswer: (threadId, move, waitMs) => cloud.moveAnswer(threadId, move, waitMs),
    continueState: (session, op, options) => cloud.continueState(session, op, options),
    askContinue: (route, method, path, correlationId) => cloud.askContinue(route, method, path, correlationId),
    threadRecords: (threadId) => cloud.threadRecords(threadId),
    watchDisplay: request => cloud.displays.add(request),
    deviceRecords: (deviceId) => cloud.deviceRecords(deviceId),
    deviceOriginals: (deviceId) => cloud.deviceOriginals(deviceId),
    readCheckpoint: (threadId, sha256, file) => cloud.readCheckpoint(threadId, sha256, file),
    sendDeviceCheckpoint: (checkpoint, file, sent) => cloud.sendDeviceCheckpoint(checkpoint, file, sent),
    deviceCheckpointBytes: (sha256) => cloud.deviceCheckpointBytes(sha256),
    readDeviceCheckpoint: (sha256, file) => cloud.readDeviceCheckpoint(sha256, file),
    sendCloudCheckpointBundle: (checkpoint, file) => cloud.sendCloudCheckpointBundle(checkpoint, file),
    keepCloudCheckpoint: (record) => cloud.keepCloudCheckpoint(record),
    outputHistory: (series) => cloud.outputHistory(series),
    outputRead: (series, revision) => cloud.outputRead(series, revision),
    outputKeep: (write) => cloud.outputKeep(write),
    artifactKeep: (thread, parent) => cloud.artifactKeep(thread, parent),
    artifactBlob: (sha256, method, path, body) => cloud.artifactBlob(sha256, method, path, body),
    recordArtifacts: (manifest) => cloud.recordArtifacts(manifest),
    dropCloudCheckpoint: (thread) => cloud.dropCloudCheckpoint(thread),
    listCloudCheckpoints: () => cloud.listCloudCheckpoints(),
    checkpointPolicy: () => cloud.checkpointPolicy(),
    autoContinue: () => cloud.autoContinue(),
    setAutoContinue: (on) => cloud.setAutoContinue(on),
    beginReturn: (threadId, move, to) => cloud.beginReturn(threadId, move, to),
    releaseReturn: (threadId, move, departure) => cloud.releaseReturn(threadId, move, departure),
    cancelReturn: (threadId, move, reason) => cloud.cancelReturn(threadId, move, reason),
    giveBackReturn: (threadId, move, reason) => cloud.giveBackReturn(threadId, move, reason),
    finishReturn: (threadId, move) => cloud.finishReturn(threadId, move),
    archiveReturn: (threadId, move) => cloud.archiveReturn(threadId, move),
    returnState: (threadId, move) => cloud.returnState(threadId, move),
    threadTaking: (threadId) => cloud.threadTaking(threadId),
    sessionListings: () => cloud.sessionListings(),
    retainedHistory: request => cloud.retainedHistory(request),
    readArchive: (scope, item) => readArchive(cloud, scope, item, historyReads),
    archivePage: query => cloud.archivePage(query),
    historyHeads: (check) => cloud.historyHeads(check),
    publishHistory: (page) => cloud.publishHistory(page),
    historyPage: (query) => cloud.historyPage(query),
    publishThreadIndex: (page) => cloud.publishThreadIndex(page),
    threadIndexPage: (query) => cloud.threadIndexPage(query),
    waitMessage: (session, id, input) => cloud.waitMessage(session, id, input),
    editWaiting: (session, id, expectedText, text) => cloud.editWaiting(session, id, expectedText, text),
    unwaitMessage: (session, id) => cloud.unwaitMessage(session, id),
    claimWaiting: (session, id) => cloud.claimWaiting(session, id),
    reportSessions: () => cloud.reportSessions(),
    advertise: (advertisement) => cloud.advertise(advertisement),
    beat: (lease, progress, streams) => cloud.beat(lease, progress, streams),
    liveSent: () => cloud.liveSent(),
    devices: () => cloud.devices(),
    runLogEmit: (log, event, correlationId, compact) => cloud.runLogEmit(log, event, correlationId, compact),
    runLogRelease: (log) => cloud.runLogRelease(log),
    cloudHarnesses: () => cloud.cloudHarnesses(),
    moveAccounts: async () => (await cloud.signIns()).accounts ?? [],
    cloudFinLimits: () => cloud.cloudFinLimits(),
    heldCloudFinLimits: () => cloud.currentCloudFinLimits(),
    usageDestination: () => cloud.usageDestination(),
    reserveCloudFin: (input) => cloud.reserveCloudFin(input),
    cancelCloudFin: (input) => cloud.cancelCloudFin(input),
    startCloudFin: (input) => cloud.startCloudFin(input),
    holdsTreeNotices: () => cloud.holdsTreeNotices(),
    postTreeNotice: (notice) => cloud.postTreeNotice(notice),
    treeEvidence: (ask) => cloud.treeEvidence(ask),
    treeEdge: (ask) => cloud.treeEdge(ask),
    apiRunBound: (ask) => cloud.apiRunBound(ask),
    apiRunHanded: (handed) => cloud.apiRunHanded(handed),
    holdsApexMail: () => cloud.holdsApexMail(),
    carriesTree: (control) => cloud.carriesTree(control),
    takesCloudPlace: () => cloud.takesCloudPlace(),
    postApexMail: (mail) => cloud.postApexMail(mail),
    holdsLandLeases: () => cloud.holdsLandLeases(),
    landLease: (ask) => cloud.landLease(ask),
    sessionAccount: () => cloud.account(),
    sessionEnrollment: () => cloud.signInEnrollment(),
    accountId: () => cloud.accountId(),
    currentDevice: () => {
      const { state } = cloud.account()
      const origin = cloud.cloudOrigin()
      return origin && state.status === "signed-in" ? { origin, account: state.account.id, device: state.device.id, revision: deviceRevision } : undefined
    },
    deviceTrust: () => cloud.deviceTrust(),
    postDeviceTrust: (path, body, method) => cloud.postDeviceTrust(path, body, method),
    cloudOrigin: () => cloud.cloudOrigin(),
    accessChoices: () => cloud.accessChoices(),
    chooseAccess: (choices, fill) => cloud.chooseAccess(choices, fill),
    carriedFiles: {
      accountId: () => cloud.accountId(),
      list: (repository) => cloud.carriedFiles(repository),
      put: (repository, file) => cloud.putCarriedFile(repository, file),
      remove: (repository, path) => cloud.removeCarriedFiles(repository, path),
    },
    variables: {
      accountId: () => cloud.accountId(),
      list: (repository, thread) => cloud.variables(repository, thread),
      put: (put, owner) => cloud.putVariable(put, owner),
      remove: (name, scope, where) => cloud.removeVariable(name, scope, where),
      here: (repository, on) => cloud.variablesHere(repository, on),
      take: (repository, thread) => cloud.takeVariables(repository, thread),
    },
    borrow: {
      snapshot: (since) => cloud.borrowSnapshot(since),
      grants: () => cloud.borrowGrants(),
      answer: (ask, answer) => cloud.answerBorrowAsk(ask, answer),
      revoke: (grant) => cloud.revokeBorrowGrant(grant),
      leases: () => cloud.borrowLeases(),
      cancel: (lease) => cloud.cancelBorrowLease(lease),
      artifact: (lease, name, file, bytes) => cloud.putBorrowArtifact(lease, name, file, bytes),
    },
    onThreadListings: (listener) => {
      threadListeners.add(listener)
      return () => threadListeners.delete(listener)
    },
    onAccountAnswered: (listener) => {
      answeredListeners.add(listener)
      return () => answeredListeners.delete(listener)
    },
    onCloudRequest: (listener) => {
      requestListeners.add(listener)
      return () => requestListeners.delete(listener)
    },
    onCloudAnswer: (listener) => {
      answerListeners.add(listener)
      return () => answerListeners.delete(listener)
    },
    onRuntimeLinked: (listener) => {
      runtimeListeners.add(listener)
      return () => runtimeListeners.delete(listener)
    },
    automations: {
      deviceId: () => cloud.deviceId(),
      accountId: () => cloud.accountId(),
      decide: input => cloud.externalDecision(input),
      register: (automation) => cloud.registerAutomation(automation),
      unregister: (project, id) => cloud.unregisterAutomation(project, id),
      issues: () => cloud.automationIssues(),
      switches: () => cloud.automationSwitches(),
      setSwitch: (decided) => cloud.setAutomationSwitch(decided),
      runs: (after) => cloud.automationRuns(after),
      claim: (input) => cloud.claimAutomationRun(input),
      decline: (input) => cloud.declineAutomationRun(input),
      notebook: () => cloud.notebookAccount(),
      hook: (input) => cloud.automationHook(input),
      pulls: () => cloud.automationPulls(),
      reportPulls: (pulls) => cloud.reportAutomationPulls(pulls),
      claimPull: (claim) => cloud.claimAutomationPull(claim),
    },
    onAutomationsChanged: (listener) => {
      automationListeners.add(listener)
      return () => automationListeners.delete(listener)
    },
    onRecipesChanged: (listener) => {
      recipeListeners.add(listener)
      return () => recipeListeners.delete(listener)
    },
    onFollowedChanged: (listener) => {
      followedListeners.add(listener)
      return () => followedListeners.delete(listener)
    },
    leaving: (why) => cloud.leaving(why),
    accountHeard: () => cloud.accountHeard(),
    reachAccount: () => cloud.reachAccount(),
    checkAccountWaiting: () => cloud.checkAccountWaiting(),
    wake: () => {
      sync?.invalidateUsage?.()
      cloud.wake()
      sync?.wake()
      void attention?.look()
    },
    stop: async () => {
      attention?.stop()
      sync?.stop()
      await direct?.stop("the host stops")
      await cloud.close()
      await routeCounts?.close()
    },
  }
}
