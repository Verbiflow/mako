import type { ProviderFailureEvidence } from "./provider-failure-evidence.js"
import type { PromptDelivery } from "./prompt-delivery.js"
import type { RequestRetry } from "./delivery-retry.js"
import type { Notice } from "./agents.js"
import type { ListedFin, QuietWhy, ReportedSession } from "@mako/protocol/thread-listing"
import { TRACE_PREFIX } from "@mako/protocol/live-tail"
import { ACTION_PATCH_LIVE_FORM, BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, ROSTER_LIVE_FORM, type LiveForm } from "@mako/protocol/live-form"
import type { AttentionKind, WaitingFor } from "@mako/protocol/attention"
import type {
  NativeAgent,
  NativeAgentObservation,
  NativeAgentRoster,
} from "./native-agents.js"
import type { ModelOption, SessionSettings, SettingValue } from "@mako/sessions/settings"
import type {
  ContextManifest,
  ConversationControl,
} from "./conversation-control.js"
import type { ThreadPage } from "@mako/sessions"
import type { ContinueRefusal, ListedContinue } from "@mako/protocol/continues"
import type { TreeCut } from "@mako/protocol/moves"
import type { ThreadPurposeKind } from "./thread-purposes.js"
import type { WorktreeStart } from "./thread-worktrees.js"
import type {
  LivePermissionRequest,
  PromptAttachment,
  LiveSessionState,
} from "./providers-acp.js"
import { compactLiveUpdates, expandLiveUpdates, type CompactLiveUpdate, type LiveUpdate } from "@mako/sessions/live-content"
import type { NativeActivity, NativeActivityObservation } from "./native-activity.js"
import type { RunSnapshots } from "./workspace-snapshots.js"
import type { RequestChanges } from "./turn-changes.js"
import type { TurnUndone } from "./turn-review.js"
import { PROVIDER_FAILURE_KINDS, type ProviderFailureKind } from "./provider-failure.js"
import type { LiveSessionUsage } from "./providers-acp.js"
import type { Actor } from "./thread-identity.js"
import type { NativePromptReference } from "./native-prompt-identity.js"
import type { Entry } from "@mako/sessions/entries"
import type { Rollup } from "./children.js"

/**
 * The name a start gives its new Thread, kept as the Thread's own (`ThreadStore.keepThreadTitle`): a title someone
 * chose, on a start that makes a Thread. Not a first prompt cut short (`placeholderTitle`), nor a resume, a `+` tab's
 * Session or a reopened native session's history. A Fin keeps the title its Apex gave it (`AgentsStartInput.title`),
 * which its row says after a restart as before; one given none starts under its name, and isn't named by it.
 */
export function startNamesThread(options: Pick<LiveStartOptions, "title" | "placeholderTitle" | "resume" | "session" | "threadPath" | "parent">): string | undefined {
  const title = options.title?.trim()
  if (!title || options.placeholderTitle || options.resume !== undefined || options.session !== undefined || options.threadPath !== undefined) return undefined
  if (options.parent && title === options.parent.name) return undefined
  return title
}

export interface LiveStartOptions {
  /** First send from the local project composer. Null names the signed-out profile. */
  projectApexAccount?: string | null
  initialRequest?: { id: string; text: string; attachments: PromptAttachment[]; grants?: string[] }
  conversationId: string
  resume?: string
  /**
   * What it's called. On a new Thread, a title someone chose (not `placeholderTitle`) is the Thread's own name
   * (`startNamesThread`); a resume's or a `+` tab's names only its Session.
   */
  title?: string
  /**
   * `title` is only the first prompt, cut short: it names the row until the
   * harness names its session, so a harness that would is not given it as the
   * session's name, and it isn't the Thread's name. A title someone chose leaves this out.
   */
  placeholderTitle?: boolean
  threadPath?: string
  displayPrompt?: string
  modeId?: string
  /** The access level to launch at when `modeId` is a native mode a launch-only harness enters live, such as Plan. */
  launchModeId?: string
  tuning?: SessionSettings
  /** The account its binding runs on whatever is selected: a Fin's start placed on another account (`Agents.placeFor`). */
  account?: string
  /** The Thread-store Session this conversation starts in: an empty one a window's `+` tab created. */
  session?: string
  /** Start a new Thread in its own Git worktree of `cwd`'s repository, made on this first send. */
  worktree?: boolean
  /** Where that worktree starts, when the person chose: from another branch, or on an existing branch or pull request. */
  worktreeStart?: WorktreeStart
  /** Mako starts this new Thread for a job of its own; ignored for a resume or a `+` tab. */
  purpose?: ThreadPurposeKind
  /** A goal to set once the conversation starts, in place of a first message. */
  goal?: import("./live-goals.js").StartGoal
  /** What the goal's first message gives the Thread to read, as a first message's `grants` do. */
  goalGrants?: string[]
  /** A run reserves this request before starting its goal so only that message can read the run's memory. */
  goalRequestId?: string
  /** A code review to start once the conversation starts, in place of a first message. */
  review?: import("./live-reviews.js").ReviewTarget
  /** Run this new conversation on a cloud machine instead, in a clone of the repository; `cwd` is then the machine's. */
  cloud?: import("./cloud-threads.js").CloudPlacement
  /**
   * Start this new Thread on another of the account's devices instead, by its ID: in that device's checkout of `cwd`'s
   * Git remote, cloned there when it has none (`mako:place-checkout`), and followed here as that device's.
   */
  device?: string
  /** This device already has the project. Recheck the listed Session before sending there. */
  listedProject?: ListedProjectSource
  /** A web start is pinned to the owner's listing. With a fresh Session ID it starts beside that row, otherwise in its project. */
  webSource?: WebStartSource
  /**
   * This new Thread is a child (`contracts/agents.ts`): its edge is written
   * with its Session, before its harness starts, so it's never a row of its
   * own and its first turn already has a parent to report to.
   */
  parent?: import("./agents.js").ChildStart
  /** This new Thread is a deliberate Apex (`contracts/apexes.ts`): its profile is written with its Session, before its harness starts. */
  apex?: import("./apexes.js").ApexStart
  /** A new API run's binding (`mako:api-run-start`), kept before its harness starts; ignored on a resume. */
  apiRun?: import("@mako/protocol/device-runs").ApiRunBound
}

/**
 * Why a turn stopped before the provider finished it. `stopped` is the user's
 * own Stop; the others are nobody's choice — Mako's exit or the provider's
 * own connection — and are what the transcript owns up to, with an offer to
 * continue the turn. A journal keeps a reason older builds don't know as one
 * they do, with the exact one beside it (`OLDER_READING`).
 */
export const INTERRUPTION_REASONS = [
  /** The user pressed Stop. */
  "stopped",
  /** Mako's host closed for a quit, restart or install while the turn ran. */
  "host-quit",
  /** The host died without closing; the next host found the turn still dispatching in the journal. */
  "host-crashed",
  /**
   * The provider's own connection to its backend dropped mid-turn and the
   * provider ended the turn on it (cursor-agent writes the error into the
   * transcript and reports `end_turn`). The work done so far is kept.
   */
  "connection-lost",
  /**
   * The provider's process ended mid-turn after it had accepted the prompt.
   * Its saved session holds the turn so far, so the turn resumes in a new
   * process rather than being sent again.
   */
  "provider-exited",
  /** The native summary failed; recovery continues from retained context, never by repeating the original. */
  "compaction-failed",
  /**
   * The provider's account signed out after it had accepted the prompt. The
   * turn so far stands in its session; it continues only when the user
   * resumes after signing in, never on its own.
   */
  "signed-out",
  /**
   * Mako stopped the turn to hand its Thread to another machine (the person
   * quit with agents running, or the Mac went to sleep). The turn so far
   * stands in its session, and Mako continues it where the Thread runs next:
   * in the cloud once it arrives, or here if the handoff couldn't finish.
   */
  "handed-off",
  /**
   * Mako couldn't write the conversation's journal (a full disk, a file it
   * can't write), so it stopped the turn rather than let the agent go on with
   * nothing saved. The turn so far stands in the provider's session; the
   * person continues it once Mako can save again, never Mako on its own.
   */
  "not-saved",
  /**
   * The conversation's goal spent its token budget mid-turn, so Mako stopped
   * the turn there, as the goal asked. An outcome the person chose when they
   * set the budget, not a fault; the goal is set aside and goes on only when
   * the person sets it again with more.
   */
  "goal-budget",
  /**
   * The cloud machine running the conversation was lost mid-turn (gone, crashed
   * or stuck), and Mako carried its Thread to a new machine from its last save.
   * The turn so far stands in the provider's session; what ran after the save
   * didn't finish. The new machine continues the turn once, on its own.
   */
  "machine-lost",
  /**
   * The person sent a message into the running turn on a harness that would
   * have held it until its running step returned (`SteerCapability.landing`),
   * so Mako stopped the turn and sent the message as the next one, at once.
   * The agent is told what the stopped turn left (`pendingInterruption`).
   */
  "steered",
] as const
export type InterruptionReason = (typeof INTERRUPTION_REASONS)[number]

/**
 * The reasons every build reads. Builds before `not-saved` parse a saved
 * reason against these alone and refuse the whole journal for any other, so a
 * newer reason is never saved as `reason` itself.
 */
const SAVED_REASONS = ["stopped", "host-quit", "host-crashed", "connection-lost", "provider-exited", "signed-out", "handed-off"] as const satisfies readonly InterruptionReason[]
type SavedReason = (typeof SAVED_REASONS)[number]

/**
 * What a build that predates a reason should take it for: the nearest reason
 * it knows, chosen by the build that writes it. The journal saves that one as
 * `reason` and the exact one as `exactReason`, which older builds pass over
 * and newer ones read; a reason added later must say its older reading here.
 * `not-saved` and `goal-budget` read as the person's Stop, which is how every
 * build before them recorded these stops; `machine-lost` reads as a handoff,
 * the nearest a build before it knows: Mako carried the turn to another machine;
 * `steered` reads as the person's Stop, which it was, for their message.
 */
export const OLDER_READING = { "not-saved": "stopped", "goal-budget": "stopped", "machine-lost": "handed-off", steered: "stopped", "compaction-failed": "connection-lost" } as const satisfies Record<Exclude<InterruptionReason, SavedReason>, SavedReason>

function isSavedReason(reason: InterruptionReason): reason is SavedReason {
  return SAVED_REASONS.some((saved) => saved === reason)
}

/** A reason as a journal keeps it: one every build reads, with the exact one beside it when that is newer. */
export function savedReason(reason: InterruptionReason): { reason: SavedReason; exactReason?: InterruptionReason } {
  return isSavedReason(reason) ? { reason } : { reason: OLDER_READING[reason], exactReason: reason }
}

/** The reason a journal kept: its exact one when this build knows it, else the one every build reads. */
export function readReason(reason: InterruptionReason, exactReason: string | undefined): InterruptionReason {
  return INTERRUPTION_REASONS.find((known) => known === exactReason) ?? reason
}

export interface Interruption {
  reason: InterruptionReason
  at: number
  /**
   * Mako will pick this turn up itself: the continuation is scheduled for
   * `at` (epoch ms). Present only while it is pending — cleared when the
   * continuation is submitted or when something else (a prompt of the user's,
   * a close, a host exit) makes it moot. A dropped connection or an exited
   * provider process earns this; the turn's work stands on the provider's side.
   */
  autoContinue?: { at: number }
  /**
   * The calls the agent has no account of: ones cut off without a result,
   * and ones that finished after its last step. At most
   * `MAX_INTERRUPTED_CALLS`; `moreCalls` counts the rest.
   */
  calls?: InterruptedCall[]
  moreCalls?: number
  /** When the first of `calls` started (epoch ms): what moved in the checkout since is told with them (`checkoutSince`). */
  since?: number
  /** When the next prompt told the agent about `calls` (epoch ms). It is told once. */
  told?: number
  /**
   * The calls Mako itself closed when the turn ended, by id: nothing would
   * report on them now. Each keeps what it had produced; only its status is
   * Mako's.
   */
  closed?: string[]
  /**
   * The background work the cut stopped (a host exit, a handoff), in the
   * words the agent is told when the turn continues (`continueTurnPrompt`)
   * and the turn's footer names to the person: each command line or agent
   * prompt the roster held, and how many more the harness counted. Absent
   * when nothing was left running.
   */
  stopped?: string[]
}

export const MAX_INTERRUPTED_CALLS = 12

export interface InterruptedCall {
  id: string
  title: string
  /** `none`: it never returned. `unseen`: it returned after the agent's last step. */
  result: "none" | "unseen"
  /** Where Mako saved an unseen result in full, for the agent to read. */
  file?: string
}

/**
 * What a request that carries on an earlier, cut-short turn records about
 * it. `auto` is a continuation Mako words itself, sent on its own or on the
 * user's Resume; the transcript shows it as Mako's line rather than as the
 * user's words.
 */
export interface TurnContinuation {
  requestId: string
  reason: InterruptionReason
  auto: boolean
  /**
   * The Fin's brief this continuation carries again, by its request's id: a crash cut it with nothing to say its
   * harness had it. Kept through every continuation of it, so a crash of the brief sent again sends it again too;
   * whether its words or a Continue go is decided as it's sent (`LiveDispatch`).
   */
  brief?: string
  /**
   * When the turn was cut (epoch ms): the message that continues it says what moved in its checkout since, read as it's
   * sent (`cutAccount`, `LiveDispatch`), so the read sits behind its place in the queue.
   */
  since?: number
}

/**
 * The sign-out a session's work is paused on. It belongs to the session, so
 * every request it holds carries the same marker, and it persists with them.
 * `credential` is the legacy source-equality hint for deliberate Resume.
 * Automatic recovery requires a later provider-verified login sequence,
 * independently of the execution principal a normal token renewal retains.
 */
export interface SignInHold {
  /** This sign-out generation; an older asynchronous recovery cannot release a newer one. */
  id?: string
  /** The provider's verified login sequence when it failed, including before a first launch named its account. Absent is legacy/unmanaged. */
  verification?: number
  /** A verified login already admitted recovery; the queue still waits for execution room. Never an admission credential. */
  ready?: string
  harness: string
  account: string
  credential: string
  at: number
}

/** Whether a paused session can resume: the account was signed in again, or another one chosen. */
export type SignInReadiness = "signed-out" | "ready"

/** What Resume did: `resumed` includes verified automatic recovery waiting for execution room, and an already-ended pause. */
export type SignInResume = "resumed" | "signed-out"

/** What keeps a session on its old account while a message waits to switch it. */
export const ACCOUNT_SWITCH_WAITS = ["background", "subagents", "approval", "turn", "operation"] as const
export type AccountSwitchWait = (typeof ACCOUNT_SWITCH_WAITS)[number]

/** When a held request sends itself, and the failed request it repeats. */
export interface RequestWake {
  at: number
  after: string
  /** A digest held for the rest of an all-wait (`HOLD_RESULTS_MS`): when its first result was held, which `at` counts from. */
  since?: number
}

/** At most this many messages go with one (`LiveRequest.joined`); the rest go in a turn of their own. */
export const JOINED_MAX = 32
/** Nor past this many characters of words in all. */
export const JOINED_CHARS = 64_000

/** Who wrote a part of a folded message, as its separator says it. */
export type FoldedBy = "mako" | "same" | "agent" | "fins"
const FOLDED_SAID = { mako: "Mako's note", same: "the next message from the same sender", agent: "a message", fins: "your Fins' news" } satisfies Record<FoldedBy, string>

/** Who a separator's words name. */
function foldedBy(said: string | undefined): FoldedBy {
  return said === FOLDED_SAID.mako ? "mako" : said === FOLDED_SAID.same ? "same" : said === FOLDED_SAID.fins ? "fins" : "agent"
}
const FOLDED_SEPARATOR = /\n\n\[mako · (Mako's note|the next message from the same sender|a message|your Fins' news), sent (\d{4}-\d\d-\d\dT[\d:.]+Z)\]\n/g

/** The line a folded message's part goes under (`foldQueued`): who wrote it and when. */
export function foldedSeparator(by: FoldedBy, at: number): string {
  return `\n\n[mako · ${FOLDED_SAID[by]}, sent ${new Date(at).toISOString()}]\n`
}

/**
 * A message several went as (`LiveRequest.joined`), split back into its parts at their separators, each with who wrote
 * it and when: the first is the carrier's own. Undefined for words with no separator, a message that went alone. Read
 * from the words alone, so a saved transcript splits as a live one does.
 */
export function foldedParts(text: string): { by?: FoldedBy; at?: string; text: string }[] | undefined {
  const parts: { by?: FoldedBy; at?: string; text: string }[] = []
  let from = 0
  let pending: { by: FoldedBy; at: string } | undefined
  for (const found of text.matchAll(FOLDED_SEPARATOR)) {
    parts.push({ ...pending, text: text.slice(from, found.index) })
    pending = { by: foldedBy(found[1]), at: found[2] ?? "" }
    from = found.index + found[0].length
  }
  if (!pending) return undefined
  parts.push({ ...pending, text: text.slice(from) })
  return parts
}

export interface LiveRequest {
  /** A selection belongs to its originating turn. Only the immediately following eligible request can use it. */
  nextModel?: { key: string; asked: string; model: string; options?: SessionSettings["options"]; scope: string; login: string; automatic: boolean }
  modelFrom?: string
  /**
   * Who sent it, assigned by the host at admission. Absent in older journals:
   * some of their requests came from the relay or an automatic continuation,
   * and the journal cannot say which.
   */
  actor?: Actor
  /**
   * The threads the host checked and let this message attach (`ThreadReach.reachOf`), as their refs. An agent's text is never
   * read as a grant, whatever it spells out: this is what its message gives its receiver. A person's chips are theirs.
   */
  grants?: string[]
  /** Native send evidence, independent of execution outcome; absent in older journals. */
  nativeDelivery?: PromptDelivery
  /** Exact request/native-message correspondence from a declared native receipt. */
  nativePrompt?: NativePromptReference
  targetBindingId?: string
  snapshots?: RunSnapshots
  /**
   * What its turn changed, as the attribution journal counted it once the
   * turn ended (`TurnChanges`): the one record the line under the answer,
   * its file links and "changes made" read. Absent for a turn from before
   * Mako counted them, which only its checkpoints can say.
   */
  changes?: RequestChanges
  /** Its turn was undone (`TurnUndone`): when, how much, and the ref the checkout before it is kept under. */
  undone?: TurnUndone
  tuning?: SessionSettings
  /**
   * The access mode its turn was sent under (the session's `currentMode` then), kept from dispatch on: with `tuning`, the
   * record of what each turn ran with, from which every device draws where the model or access changed. Absent before
   * dispatch, for a session without modes, and in older journals.
   */
  mode?: string
  /**
   * The person's standing rules its prompt carried, by their line's name (`ROLE_RULE_LINES`), kept from dispatch on:
   * a conversation that ever read one is told when the person clears them, in every later process. Absent when it
   * carried none.
   */
  ruleLines?: string[]
  inputDigest?: string
  nativeRun?: { bindingId: string; runId: string; forkId?: string }
  id: string
  /** When the host admitted it (epoch ms); absent in journals written before it was kept. */
  createdAt?: number
  /** Admission order within this conversation, independent of queue priority and wall clocks. Absent in older journals. */
  admissionOrder?: number
  /** A direct note or a keyed report answer leaves other questions open. */
  preserveQuestions?: true
  /** An agent's informational message, whose successful turn needs no synthetic completion report. */
  notification?: true
  /**
   * An automation's run that ended silent in a Thread that isn't its own (a standing Thread's, an Apex's): its message
   * and the turn that answered it stay in the journal and the harness's own context, and are folded out of the
   * transcript the person reads (`foldQuiet`), so a quiet morning leaves nothing to see. A run in a Thread of its own is
   * archived instead.
   */
  quiet?: true
  /** A question its Apex asked that the Fin owes an answer, not only a result (`FinOwed.owedOf`, delivery rule 17). */
  expects?: "answer"
  /**
   * The messages from the same sender queued right behind this one that went with it as its one turn (`foldQueued`), in
   * order, each by its request ID and when it was admitted: their words follow its own. A repeat or a handoff naming
   * one finds this message.
   */
  joined?: { id: string; at: number }[]
  /** This message went as part of that one's turn (`joined`), so it's canceled here without being dropped. */
  joinedInto?: string
  /** When it was sent to its harness, which is when its turn began: a message can wait long after it's admitted. */
  dispatchedAt?: number
  text: string
  attachments: PromptAttachment[]
  /**
   * `dispatching` is committed in the same batch as the request's user turn
   * (unless it has no text and no attachments). Renderers rely on this: a
   * dispatched request's prompt is in the transcript even when no loaded
   * history page holds it.
   */
  status:
    | "queued"
    | "held"
    | "canceled"
    | "dispatching"
    | "completed"
    | "failed"
    | "uncertain"
    | "interrupted"
  error?: string
  /**
   * A queued request the native process refused because the account changed
   * under it. It waits, unsent, until the session can reopen under the newly
   * selected account; `waitingFor` is what still holds the old process.
   */
  accountSwitch?: { reason: "selection" | "credentials"; waitingFor: AccountSwitchWait }
  /**
   * A queued request waiting, since `since` (epoch ms), for this Mac to hear its account after it was away: it runs
   * here once the account says the Session is still this Mac's, or the wait runs out (`OwnerCheck`), and goes to the
   * cloud under its own ID when it says the Session continued there. Gone once it's sent.
   */
  ownerCheck?: { since: number }
  /**
   * A `held` request the person paused to edit it (`editQueued` `pause`): it keeps its place and waits for them,
   * whatever resumes what a stop or an exit paused. Gone once they resume, edit or remove it.
   */
  editing?: true
  /**
   * A Stop's latch on a request it found waiting or being sent: the person's Stop, or an Apex's of its Fin. Whatever
   * comes back for it later (a refusal, a retry, a time), it's held as the Stop's pause and never goes by itself,
   * across a restart too, until a deliberate resume clears the mark: Resume, or for a Fin its next message. What is
   * sent after it goes ahead. One an exit, a crash or a lost steer paused carries none and keeps its place in line.
   */
  pause?: "stop"
  /**
   * The sign-out this request waits on. A `held` request is unsent and goes
   * when the user resumes; the turn the sign-out cut short keeps its own
   * outcome and is continued, or left for review, on Resume.
   */
  signIn?: SignInHold
  /**
   * A `held` request that releases itself at `at` (epoch ms): a message the
   * person asked to send again once a usage limit resets. `after` is the
   * failed request it repeats. It waits like any held message, a Resume
   * sends it now and removing it cancels the wait; the host's held-wakes job
   * releases it when the time comes, across restarts, since the journal keeps it.
   */
  wake?: RequestWake
  /**
   * A message that didn't reach its harness for a cause that clears by itself (`RetryCause`): `held` until `at`,
   * when the held-wakes job sends it again, as often as it takes (`nextRetry`). It isn't a failure: the queue says
   * why it waits and when it goes, a Resume sends it now, and removing it cancels it. Kept once it goes, so a
   * second failure counts on from this one; gone once it's sent.
   */
  retry?: RequestRetry
  /**
   * A `held` message whose conversation's folder was gone when its start looked (`FolderHold`): it waits, unsent, until
   * the folder is there again, by whatever brings it back (a disk mounted, the worktree made again, the folder chosen
   * where it moved), and then goes by itself (`LiveFolderHolds`). Gone once it's released.
   */
  folder?: import("./folder-hold.js").FolderHold
  /** A digest of an Apex's Fins' news (`AgentWakes`): the notices it carries, which a notice arriving before it's sent joins. */
  digest?: {
    notices: Notice[]
    /** What rides with its notices and is nobody's report (a Fin's move), said once: it stays with the digest until it goes. */
    lines?: string[]
    /** When it went to the harness, for the minute's budget (`WAKES_PER_MINUTE`), which counts what was sent. */
    sentAt?: number
    /** A model answered during its turn: the only proof it was heard, as nothing else proves it either way. */
    heard?: true
    /** Past Mako's retries and no model heard it: it waits for the next turn that can run. */
    resting?: true
    /** When a resting digest tries by itself: a limit's only, once an hour for the Thread, however many reports it holds. */
    nextTry?: number
  }
  /** Present on an `interrupted` or `uncertain` request that a Stop or a host exit cut short. */
  interruption?: Interruption
  /**
   * What `error` means, decided once on the host from the provider's text.
   * Shared recovery combines this cause with nativeDelivery evidence;
   * retriability alone does not establish safe replay.
   */
  failure?: ProviderFailureKind
  failureEvidence?: ProviderFailureEvidence
  /** The page that clears this failure, where its harness named one: the failure row's one action opens it. */
  failureLink?: import("./provider-failure.js").FailureLink
  /** Where this request's spend counts from: the meter at the last turn's end (`spentThrough`), else when it was dispatched. */
  usageFrom?: UsageMark
  /**
   * What answering this request spent, as Mako measured it between the
   * harness's readings. Every harness's turns keep one; for harnesses whose
   * own store keeps no usage it is the only record.
   */
  spend?: import("./usage-ledger.js").TurnSpend
  /** Set when this request continues an interrupted turn; see `TurnContinuation`. */
  continues?: TurnContinuation
  /**
   * A message that waited here and went with its Thread to another machine (a move, a handoff), sent there under
   * the same id. It's `canceled` here: it runs there, never here.
   */
  carried?: { at: number; to: "cloud" }
  /** A message that sets, pauses, resumes or clears the goal, or the `turn`th continuation Mako's goal loop sent. */
  goal?: { step: import("./live-goals.js").GoalCommand["kind"] | "continue"; turn?: number }
  /** A code review of the target, sent the way the harness starts its review. */
  review?: import("./live-reviews.js").ReviewTarget
  /** A command the harness reads only at the start of the message: sent as written, without Mako's notes or pending context. */
  verbatim?: true
  displayText?: string
  context?: ContextManifest[]
}

/** What a way back for a missing folder did (`LiveFolderHolds`): the folder is there and what waited goes, or why not. */
export type FolderRecovery =
  /** `note`: what a worktree made again lost, said once ("installed packages and build output went with the folder"). */
  | { kind: "back"; note?: string }
  | { kind: "failed"; why: string }

export interface LiveSummary {
  /** A journaled compaction incident must recover even when no window opens its conversation. */
  hasCompactionRecovery?: boolean
  /** A sign-out holds work here, including an accepted cut with no queued messages. No transcript read needed. */
  hasSignInHold?: boolean
  /** The folder a message here waits for (`FolderHold.path`), followed from the host's start, read in or not. */
  folderHold?: string
  /** Saved session questions keep their conversation controls available after process exit. */
  hasSessionQuestions?: boolean
  /** Every native session file the conversation's bindings read, loaded or not. */
  nativePaths?: string[]
  /**
   * Every native session the conversation's bindings ran in, loaded or not: with `nativePaths`, every key a Thread's
   * archive can name it by (`liveArchiveKeys`), so the listing answers "archived?" without reading the journal in.
   */
  nativeIds?: { provider: string; nativeId: string }[]
  session: LiveSessionState
  revision: number
  /**
   * Which host generation numbered `revision`. Revisions climb within one
   * host's life and a restarted host continues from the journal, but a
   * recovering host rewrites what it reopens (interrupted requests, a dropped
   * connection) and two hosts never share a counter. A renderer holding state
   * from one epoch does not merge a batch from another onto it: it takes a
   * fresh snapshot instead.
   */
  epoch?: string
  threadPath?: string
  /**
   * Where its folder is when it isn't on this computer, in words (`a cloud machine`): a window shows its files and
   * Git as that host reads them, naming the conversation, since a path there can be another conversation's too.
   */
  elsewhere?: string
  /** The account lists this Session in its own row. A Fin opened through its parent has no such row. */
  accountListed?: true
  /**
   * The kind of the account's device `elsewhere` names (`desktop`, `runtime`), where whoever listed it knows: a
   * machine of the person's own is marked apart from a Mac. Absent for the cloud, and from a host before it.
   */
  elsewhereKind?: string
  /**
   * A cloud conversation whose machine runs on one of the person's own machines (`ListedSession.placedOn`): that
   * machine's name, which its place shows in place of the cloud's.
   */
  placedOn?: string
  /** `ListedSession.via`: the name of the API key that started its Thread. */
  via?: string
  /** `ReportedSession.order`: its Session's place among its Thread's Sessions as its owner keeps them, from a row listed from elsewhere. */
  order?: number
  /**
   * What a conversation listed from another device waits on, in a line ("Approve: npm test"), while it waits on a
   * person there: the row asks for them as a local one would.
   */
  waitingOn?: string
  /** What it waits on the person for, with `waitingOn` (`attention.ts`). */
  waitingFor?: WaitingFor
  /**
   * What the change that listed it again says, when it says something the person is told of (`attentionFact`, the
   * rule the account's notices use, under the same key): another device's Session finished, failed or started waiting.
   * Only on the listing that carries the change; never on one a window reads at its start.
   */
  attention?: { kind: AttentionKind; key: string }
  /**
   * Listed from a device the account hasn't heard from since then (`QuietDevice`): nothing on it is shown at work or
   * waiting, and a window says when it was last seen.
   */
  quietSince?: number
  /** Why that device went quiet, where it said (`QuietDevice.why`): asleep, Mako closed there, or signed out. */
  quietWhy?: QuietWhy
  /**
   * For a conversation listed from a quiet device: whether its Thread may continue in the cloud now, by every device's
   * one rule (`continueRefusal`; no `refusal` when it may), and the continue of it the account carries, if any
   * (`ListedSession.continued`). The press is the host's (`mako:thread-continue`).
   */
  cloudContinue?: ListedContinueChoice
  /**
   * When the newest page of this offline copy was saved. A partial copy starts after the owner's
   * earliest entry, even when the window has read every page available here.
   * A recovering reader has a permitted local page but no confirmed outage or delivery route.
   */
  copy?: { at: number; partial?: true; recovering?: true; preview?: true }
  createdAt: number
  /** The soonest a held request here sends itself (`LiveRequest.wake`). */
  wakeAt?: number
  /** The Thread and Session this conversation belongs to, the same IDs a catalog row carries. */
  threadId?: string
  sessionId?: string
  /**
   * The Apex's Thread over this one's, from its edge, as its catalog row says it (`ThreadRef.parent`): a Fin is shown
   * inside its Apex's Thread and never as a row of its own.
   */
  parent?: { thread: string; session: string }
  /**
   * An Apex's Fins counted (`rollup`), for a window's rail before it holds the Apex's roster: the roster, once a
   * batch brings it, says the same. Absent from a conversation with no Fins.
   */
  children?: Rollup
  /**
   * An Apex's Fins as another device's row lists them (`ListedFin`, link version 19 on), for a window that holds no
   * roster of it: `finsAsChildren` makes them the entries its roster would be, so every selector reads them the same.
   * Absent from this host's own conversations, whose roster says them.
   */
  fins?: readonly ListedFin[]
  /**
   * Its Thread's name, for a conversation listed from another device: the name the person or Mako gave the Thread
   * there, which titles the Thread's row as this Mac's own Threads' names title theirs.
   */
  threadTitle?: string
  /**
   * When a conversation listed from another device last moved (a turn, a message, an answer), in epoch milliseconds, as
   * the account's list says: its row says how long ago, as this Mac's own rows do.
   */
  movedAt?: number
  /** For a conversation listed from another device, what its owner's rail shows of it besides its state (`ListedRail`). */
  rail?: ListedRail
  /**
   * When the person last sent it a message, from any device (`personPromptedAt`), in epoch milliseconds: read from its
   * requests and steers on its own host, and from the account's list (`ReportedSession.promptedAt`) for one listed from
   * another device. The rail orders projects by it.
   */
  promptedAt?: number
}

export interface WebStartSource {
  account: string
  device?: string
  generation: number
  session: string
  thread: string
  conversation: string
  folder: string
  branch?: string
}

export interface ListedProjectSource {
  account: string
  device: string
  generation: number
  session: string
  thread: string
  conversation: string
}

/**
 * What a Session's owner's rail shows of it besides its state, as the account's list says it (link version 12 on): the
 * project it's filed under and what that project has checked out, the Thread worktree it works on, the agents it ran in
 * before, how many things its ended turn left running, which it waits on, and that another app has it open (link
 * version 14 on).
 */
export type ListedRail = Pick<ReportedSession, "project" | "worktree" | "lineage" | "background" | "openElsewhere" | "forkOf"> & { source?: ListedProjectSource }

// Live batches carry the Session's cwd. Only the owner's listing says which project and branch that checkout belongs to.
export function sameListedFolder(left: ListedRail | undefined, right: ListedRail | undefined): boolean {
  return left?.project?.folder === right?.project?.folder && left?.worktree?.branch === right?.worktree?.branch &&
    left?.source?.thread === right?.source?.thread && left?.source?.session === right?.source?.session &&
    left?.source?.conversation === right?.source?.conversation && left?.source?.device === right?.source?.device && left?.source?.generation === right?.source?.generation && left?.source?.account === right?.source?.account
}

/**
 * Whether a quiet device's Thread may continue in the cloud now (no `refusal` when it may), the tree of agents a
 * refusal for one names (`continueTreeCut`), and the continue the account carries of it.
 * `working`: the list says a turn of its Thread ran as its device went quiet, which the continue's words weigh.
 */
export type ListedContinueChoice = { refusal?: ContinueRefusal; tree?: TreeCut; continued?: ListedContinue; working?: true }

/** A native session, as the catalog reads it. */
export interface BaseSource {
  harness: string
  nativeId: string
  path: string
  /**
   * A conversation that went on in more than one session reads only part of
   * this one: its first `entries` record entries, whose ids hash to `ids`,
   * as Mako had captured them by `heldAt` (epoch ms). Read again, the session
   * gives them while it still begins so; once its harness has rewritten them,
   * the record store gives them as they were then (`ThreadPageOptions.asOf`).
   * Absent: the session whole, as its one binding goes on in it.
   */
  span?: BaseSpan
}

export interface BaseSpan {
  entries: number
  ids: string
  heldAt: number
}

/** A meter reading, as a turn's spend is measured between two. */
export type UsageMark = Pick<LiveSessionUsage, "tokens" | "cost" | "unrecorded">

export interface SpentThrough {
  bindingId: string
  usage: UsageMark
}

/**
 * Spend no request of Mako's holds: a turn the harness ran without one (on
 * a subagent's report, a finished command, a compaction), or, `after`,
 * what the session spent after its last turn before its process ended.
 */
export interface HarnessTurn {
  id: string
  kind: "turn" | "after"
  spend: import("./usage-ledger.js").TurnSpend
}

export interface LiveSnapshot extends LiveSummary {
  /** Renderer-only retained-history window; never persisted in the journal. */
  history?: import("./live-history.js").LiveHistoryWindow
  nativeAgents?: NativeAgentRoster
  /** The goal the conversation is working toward. */
  goal?: import("./live-goals.js").ConversationGoal
  control?: ConversationControl
  blocks: Entry[]
  /** Null while a base read from `baseSource` hasn't been read yet (`baseUnread`). */
  base: ThreadPage | null
  /**
   * The native session `base` is the whole history of, when that session's
   * records are in Mako's record store. The journal then keeps no copy of it
   * while the base meets every live block (`baseFromSource`); the base is
   * read again from the session when the conversation opens.
   */
  baseSource?: BaseSource
  /** Prefix of retained live blocks already represented by the native base. */
  baseCoveredBlocks?: number
  /**
   * The base's absolute entry index where the retained live blocks begin,
   * once it covers any of them: an earlier live turn's fork starts from the
   * native history before it, since the base also holds the turns after.
   */
  baseLiveStart?: number
  /**
   * How many entries before `baseLiveStart` a native fork's inherited turns
   * took from its parent's history (`mergedBase`): what its parent's stream
   * supplied, which its own record never held. Its record's live start is
   * `baseLiveStart` less this. Absent until those turns were merged.
   */
  baseSupplied?: number
  permissions: LivePermissionRequest[]
  requests: LiveRequest[]
  /** The turns Mako didn't send, and what was spent after the last turn, each with its spend; see `HarnessTurn`. */
  harnessTurns?: HarnessTurn[]
  /**
   * Where the next turn's spend counts from: the meter at the last turn's
   * end, in the process that read it. Spend between turns, a background
   * subagent working while its parent is idle, counts in the next turn,
   * Mako's or the harness's own. Held by this host only; a new process's
   * meter starts over, so it goes with the process.
   */
  spentThrough?: SpentThrough
  /**
   * When the provider last showed it was working, in host epoch milliseconds:
   * a turn starting, streamed content or tool output, a question, a child
   * agent. A running turn quiet since then is shown as quiet, never ended.
   * Held by this host only; the journal does not keep it.
   */
  activityAt?: number
  /** Held by this host only, like `activityAt`; see `NativeActivity`. */
  nativeActivity?: NativeActivity
  /** Held by this host only, like `activityAt`; see `SideConversation`. */
  side?: import("./live-side-questions.js").SideConversation
  /** The wait its agent armed for when its turn ends, as the person's waiting line reads it; absent once it isn't armed. Read from the Thread store, never kept in the journal. */
  turnWait?: import("./turn-waits.js").TurnWaitLine
  /**
   * The next prompt its empty composer offers, while the turn it follows stands (`contracts/prompt-suggestions.ts`).
   * Held by this host only, like `activityAt`: the journal does not keep it.
   */
  suggestion?: import("./prompt-suggestions.js").PromptSuggestion
  /**
   * Why the history `baseSource` names could not be read, which neither its
   * harness nor the record store had. Held by this host only: the next load
   * reads it again. Messages still go to the harness meanwhile.
   */
  historyFailure?: string
}

export interface LiveBatch {
  activityAt?: number
  /**
   * On a sampled batch (`traceOf`): when its host emitted it, by that host's clock, and a trace each hop that carries it
   * logs (`sync`), so one update can be followed from its owner through the gateway to every device, and each device
   * reads how long it took to arrive.
   */
  emittedAt?: number
  trace?: string
  /** `null` when the activity ended; absent when it did not change. */
  nativeActivity?: NativeActivity | null
  /** Absolute retained-block coordinates for consumers holding a history window. */
  changedFrom?: number
  blockCount?: number
  /** The event is an invalidation; reread through the bounded history protocol. */
  historyChanged?: boolean
  nativeAgents?: NativeAgentRoster
  /** `null` when the goal went away; absent when it did not change. */
  goal?: import("./live-goals.js").ConversationGoal | null
  /** `null` when the side conversation closed; absent when it did not change. */
  side?: import("./live-side-questions.js").SideConversation | null
  /** `null` when the wait ended (fired, cancelled); absent when it did not change. */
  turnWait?: import("./turn-waits.js").TurnWaitLine | null
  /** `null` when the suggestion went (a message sent, the turn it followed no longer the latest); absent when it did not change. */
  suggestion?: import("./prompt-suggestions.js").PromptSuggestion | null
  /** `null` when the history was read after all; absent when it did not change. */
  historyFailure?: string | null
  /** Every turn Mako didn't send, when one was added; absent when none was. */
  harnessTurns?: HarnessTurn[]
  /** `null` when the process went; absent when it did not change. */
  spentThrough?: SpentThrough | null
  control?: ConversationControl
  base?: ThreadPage | null
  baseCoveredBlocks?: number
  threadPath?: string | null
  id: string
  revision: number
  /** The host generation that numbered `revision`; see `LiveSummary.epoch`. */
  epoch?: string
  updates: LiveUpdate[]
  /** The whole session, for a receiver that holds none; see `sessionAfter`. */
  session?: LiveSessionState
  /** The session fields that changed; the rest, as a harness's commands and models, are as the receiver has them. */
  sessionChanges?: Partial<LiveSessionState>
  /** The session fields that went away. */
  sessionCleared?: (keyof LiveSessionState)[]
  /**
   * New current values for the option list the receiver holds, by option id;
   * `null` where one no longer has a value. A harness's list can carry
   * hundreds of kilobytes of model choices, and choosing a mode moves one
   * value in it.
   */
  configCurrents?: Record<string, SettingValue | null>
  permissions?: LivePermissionRequest[]
  /** Every request, when one went away or they changed order; see `requestChanges`. */
  requests?: LiveRequest[]
  /** The requests that changed or were added since the last batch, the rest kept in order; see `requestsAfter`. */
  requestChanges?: LiveRequest[]
}

/** How a batch carries `next`: only what changed while the earlier requests keep their places. */
export function requestsDelta(previous: readonly LiveRequest[], next: LiveRequest[]): Pick<LiveBatch, "requests" | "requestChanges"> {
  if (previous === next) return {}
  if (next.length < previous.length || previous.some((request, index) => next[index]!.id !== request.id)) return { requests: next }
  return { requestChanges: next.filter((request, index) => request !== previous[index]) }
}

/** The fields a session object holds, as its producers typed it. */
function sessionKeys(session: LiveSessionState): (keyof LiveSessionState)[] {
  // SAFETY: sessions are built only from typed `LiveSessionState` values, so
  // every own key is one of its fields.
  return Object.keys(session) as (keyof LiveSessionState)[]
}

function copyField<Key extends keyof LiveSessionState>(target: Partial<LiveSessionState>, source: LiveSessionState, key: Key): void {
  target[key] = source[key]
}

type SessionDelta = Pick<LiveBatch, "sessionChanges" | "sessionCleared" | "configCurrents">

/** How a batch carries `next`: only the fields whose values are not `previous`'s; see `sharedSession`. */
export function sessionDelta(previous: LiveSessionState, next: LiveSessionState): SessionDelta {
  const delta: SessionDelta = {}
  if (previous === next) return delta
  const changes: Partial<LiveSessionState> = {}
  const cleared: (keyof LiveSessionState)[] = []
  let changed = false
  for (const key of sessionKeys(next)) {
    if (next[key] === undefined) {
      if (previous[key] !== undefined) cleared.push(key)
      continue
    }
    if (next[key] === previous[key]) continue
    const currents = key === "configOptions" ? currentsMoved(previous.configOptions, next.configOptions) : undefined
    if (currents) delta.configCurrents = currents
    else { copyField(changes, next, key); changed = true }
  }
  for (const key of sessionKeys(previous))
    if (!(key in next) && previous[key] !== undefined) cleared.push(key)
  if (changed) delta.sessionChanges = changes
  if (cleared.length) delta.sessionCleared = cleared
  return delta
}

/** The current values that moved, when they are all that differs between two option lists. */
function currentsMoved(previous: readonly ModelOption[] | undefined, next: readonly ModelOption[]): Record<string, SettingValue | null> | undefined {
  if (!previous?.length || previous.length !== next.length) return undefined
  const moved: Record<string, SettingValue | null> = {}
  let any = false
  for (const [index, option] of next.entries()) {
    const held = previous[index]!
    if (held === option) continue
    if (held.id !== option.id || canonicalJson(withoutCurrent(held)) !== canonicalJson(withoutCurrent(option))) return undefined
    if (held.current === option.current) continue
    moved[option.id] = option.current ?? null
    any = true
  }
  return any ? moved : undefined
}

function withoutCurrent<Option extends ModelOption>(option: Option): Option {
  const next = { ...option }
  delete next.current
  return next
}

function withCurrent(option: ModelOption, value: SettingValue | null): ModelOption {
  if (option.kind === "boolean") return value === true || value === false ? { ...option, current: value } : withoutCurrent(option)
  return value === null || value === true || value === false ? withoutCurrent(option) : { ...option, current: value }
}

/** `options` with `currents` applied, each by option id. */
function withCurrents(options: readonly ModelOption[], currents: Record<string, SettingValue | null>): ModelOption[] {
  return options.map((option) => {
    const value = currents[option.id]
    return value === undefined ? option : withCurrent(option, value)
  })
}

/** The session after `batch`, from the one the receiver held. */
export function sessionAfter(current: LiveSessionState, batch: Pick<LiveBatch, "session" | "sessionChanges" | "sessionCleared" | "configCurrents">): LiveSessionState {
  if (batch.session) return exactFailures(batch.session)
  if (!batch.sessionChanges && !batch.sessionCleared && !batch.configCurrents) return current
  const next = { ...current, ...batch.sessionChanges && exactFailures(batch.sessionChanges) }
  if (batch.configCurrents) next.configOptions = withCurrents(next.configOptions, batch.configCurrents)
  for (const key of batch.sessionCleared ?? []) delete next[key]
  return next
}

/**
 * A request's or session's failure as this build reads it: one sent by another device's host for readers that may
 * predate its kind (`olderReadable`) carries the kind every build reads, with the exact one beside it (`exactFailure`,
 * and evidence's `exact`), which this build takes back where it knows it. Anything else is returned as it is.
 */
export function exactFailures<Value extends { failure?: ProviderFailureKind; failureEvidence?: ProviderFailureEvidence }>(value: Value): Value {
  const exactKind = "exactFailure" in value ? PROVIDER_FAILURE_KINDS.find((kind) => kind === value.exactFailure) : undefined
  const evidence = value.failureEvidence
  const exactEvidence = evidence && "exact" in evidence ? SENT_NEWER_EVIDENCE.get(JSON.stringify(evidence)) : undefined
  if (!exactKind && !exactEvidence) return value
  return { ...value, ...exactKind && { failure: exactKind }, ...exactEvidence && { failureEvidence: exactEvidence } }
}

/**
 * The evidence of kinds older builds don't know, each by its JSON as it's sent beside the reading every build knows
 * (`storedFailureEvidence`): a native refusal, a process Linux ended for memory, and a keychain that couldn't be read.
 */
const SENT_NEWER_EVIDENCE = new Map<string, ProviderFailureEvidence>(([{ kind: "model-refusal", source: "native-error" }, { kind: "out-of-memory", source: "host" }, { kind: "keychain-locked", source: "host" }, { kind: "keychain-denied", source: "host" }] as const)
  .map((exact) => [JSON.stringify({ kind: "unknown", source: "provider-error", exact }), exact]))

/** Whether `batch` changed the session at all. */
export function changesSession(batch: Pick<LiveBatch, "session" | "sessionChanges" | "sessionCleared" | "configCurrents">): boolean {
  return Boolean(batch.session || batch.sessionChanges || batch.sessionCleared || batch.configCurrents)
}

/**
 * `next` keeping `previous`'s value for every field equal in content. A
 * harness reports its whole session each time, and its commands and models
 * arrive as new arrays even when nothing in them changed.
 */
export function sharedSession(previous: LiveSessionState, next: LiveSessionState): LiveSessionState {
  let shared: LiveSessionState | undefined
  for (const key of sessionKeys(next))
    if (next[key] !== previous[key] && canonicalJson(next[key]) === canonicalJson(previous[key]))
      copyField(shared ??= { ...next }, previous, key)
  return shared ?? next
}

/** The fields a batch carries whole whenever they are a new value; see `sharedFields`. */
const WHOLE_FIELDS = ["control", "nativeAgents", "goal", "side", "turnWait", "harnessTurns", "spentThrough", "permissions", "nativeActivity"] as const
type Shared = Pick<LiveSnapshot, (typeof WHOLE_FIELDS)[number] | "requests">

function keepField<Key extends keyof Shared>(target: Shared, source: Shared, key: Key): void {
  target[key] = source[key]
}

/**
 * `next` keeping `previous`'s value for each field a batch carries whole, and
 * each request, where equal in content: a batch sends whatever isn't
 * `previous`'s, to every window and watching device. The code that changes a
 * conversation builds these anew (a control spread to note one approval, a
 * request restated for one field); on 2026-10-30 a streamed turn sent its
 * 2 KB control five times, four of them unchanged.
 */
export function sharedFields<Snapshot extends Shared>(previous: Shared, next: Snapshot): Snapshot {
  let shared: Snapshot | undefined
  for (const key of WHOLE_FIELDS)
    if (next[key] !== previous[key] && next[key] !== undefined && sameCanonical(next[key], previous[key]))
      keepField(shared ??= { ...next }, previous, key)
  if (next.requests !== previous.requests) {
    const requests = next.requests.map((request, index) => {
      const held = previous.requests[index]
      return request !== held && held?.id === request.id && sameCanonical(request, held) ? held : request
    })
    const unchanged = requests.length === previous.requests.length && requests.every((request, index) => request === previous.requests[index])
    if (unchanged || requests.some((request, index) => request !== next.requests[index]))
      (shared ??= { ...next }).requests = unchanged ? previous.requests : requests
  }
  return shared ?? next
}

/** JSON text whatever order its producer wrote each object's keys in: a list restored from storage equals the one a harness reports again. */
function canonicalJson<Value>(value: Value): string | undefined {
  return JSON.stringify(value, (_key, field) =>
    field instanceof Object && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field)
}

/**
 * Whether two values write the same `canonicalJson`, read through what they share: a list or an object whose parts are
 * the same objects is the same without writing either, and only the parts that aren't are written out. An Apex's roster
 * of 226 entries, one of them new, was written whole twice at each batch to learn that it had changed.
 */
function sameCanonical<Value>(next: Value, previous: Value): boolean {
  if (next === previous) return true
  if (Array.isArray(next) && Array.isArray(previous))
    return next.length === previous.length && next.every((each, index) => each !== undefined && previous[index] !== undefined && sameCanonical(each, previous[index]))
  if (plain(next) && plain(previous)) {
    for (const key of Object.keys(next)) if (next[key] !== undefined && !sameCanonical(next[key], previous[key])) return false
    for (const key of Object.keys(previous)) if (previous[key] !== undefined && next[key] === undefined) return false
    return true
  }
  return canonicalJson(next) === canonicalJson(previous)
}

/** An object written key by key, none of them by a `toJSON` of its own. */
function plain<Value>(value: Value): value is Value & Record<string, Value> {
  return value instanceof Object && Object.getPrototypeOf(value) === Object.prototype
}

/** The requests after `batch`, from those the receiver held; `undefined` when the batch changed none. */
export function requestsAfter(current: readonly LiveRequest[] | undefined, batch: Pick<LiveBatch, "requests" | "requestChanges">): LiveRequest[] | undefined {
  if (batch.requests) return batch.requests.map(exactFailures)
  if (!batch.requestChanges) return undefined
  const next = [...(current ?? [])]
  const index = new Map(next.map((request, at) => [request.id, at]))
  for (const request of batch.requestChanges.map(exactFailures)) {
    const at = index.get(request.id)
    if (at === undefined) next.push(request)
    else next[at] = request
  }
  return next
}

/** What changed of one object of a list kept by `id`, against the one a reader holds: the fields set anew, and those gone. */
type FieldPatch<Value extends { id: string }> = { id: string; set?: Partial<Value>; unset?: (keyof Value & string)[] }

/** `next` as what changed of `held`, when that says it in fewer characters than `next` whole. */
function fieldPatch<Value extends { id: string }>(held: Value, next: Value): FieldPatch<Value> | undefined {
  const set: Partial<Value> = {}
  const unset: (keyof Value & string)[] = []
  // SAFETY: both are values of `Value`, so each own key of either is one of its fields.
  const keys = (value: Value) => Object.keys(value) as (keyof Value & string)[]
  for (const key of keys(next))
    if (next[key] === undefined) {
      if (held[key] !== undefined) unset.push(key)
    } else if (next[key] !== held[key] && canonicalJson(next[key]) !== canonicalJson(held[key])) set[key] = next[key]
  for (const key of keys(held)) if (!(key in next) && held[key] !== undefined) unset.push(key)
  const patch: FieldPatch<Value> = { id: next.id, ...(Object.keys(set).length && { set }), ...(unset.length && { unset }) }
  return JSON.stringify(patch).length < JSON.stringify(next).length ? patch : undefined
}

/** `held` with `patch` applied. */
function patched<Value extends { id: string }>(held: Value, patch: FieldPatch<Value>): Value {
  const next = { ...held, ...patch.set }
  for (const key of patch.unset ?? []) Reflect.deleteProperty(next, key)
  return next
}

type ConversationBinding = ConversationControl["bindings"][number]

/** `next`'s bindings as what changed of `held`'s, when nothing else of the control changed and its bindings are the same ones. */
function bindingPatches(held: ConversationControl, next: ConversationControl): FieldPatch<ConversationBinding>[] | undefined {
  const { bindings: heldBindings, ...heldRest } = held
  const { bindings, ...rest } = next
  if (bindings.length !== heldBindings.length || bindings.some((binding, index) => binding.id !== heldBindings[index]!.id)) return undefined
  if (!sameCanonical(rest, heldRest)) return undefined
  const patches: FieldPatch<ConversationBinding>[] = []
  for (const [index, binding] of bindings.entries()) {
    const was = heldBindings[index]!
    if (binding === was || canonicalJson(binding) === canonicalJson(was)) continue
    const patch = fieldPatch(was, binding)
    if (!patch) return undefined
    patches.push(patch)
  }
  return patches.length ? patches : undefined
}

/**
 * A batch in the compact live form (`COMPACT_LIVE_FORM`), written for readers that read it against the conversation as
 * each holds it at the revision before (`compactLiveBatch`), and read back by `expandLiveBatch`, the one way any reader
 * reads it. Besides `LiveBatch`'s fields as they are:
 * - `updates` as `compactLiveUpdates` writes them;
 * - `requestPatches`: each changed request a reader holds, as the fields that changed; new ones stay in `requestChanges`;
 * - `bindingPatches`: the control's bindings that changed, likewise, when nothing else of the control did;
 * - no `changedFrom` when only the last block changed (it's `blockCount - 1`), and neither it nor `blockCount` when no
 *   block did;
 * - `rosterPatch`, in place of `nativeAgents`, only as a host's own windows hear it (`rosteredLiveBatch`);
 * - `actionPatch`, the control without its unchanged action prefix, only for readers of `ACTION_PATCH_LIVE_FORM`;
 * - `basePatch`, in place of `base`, only as readers of `BASE_PATCH_LIVE_FORM` hear it (`basePatchedLiveBatch`).
 */
export type CompactLiveBatch = Omit<LiveBatch, "updates"> & {
  form: typeof COMPACT_LIVE_FORM
  updates: CompactLiveUpdate[]
  requestPatches?: FieldPatch<LiveRequest>[]
  bindingPatches?: FieldPatch<ConversationBinding>[]
  rosterPatch?: RosterPatch
  basePatch?: BasePatch
  actionPatch?: { keep: number; seal: number; control: ConversationControl }
}

/**
 * What changed of a roster: each entry new or changed, whole, and the entries gone. An Apex with 81 entries sent all of
 * them for each one that moved: on 2026-11-06 that was 202 MB of a window's 203 MB in five minutes, 199 KB a batch.
 * `seal` is the whole roster it makes, every field of every entry, which its reader checks: a held roster that isn't the
 * one the host wrote this against (a conversation read back from its journal holds only its provider's entries, or one
 * entry's title moved without a batch it heard) reads as a gap, never as a wrong roster.
 */
type RosterPatch = { agents?: NativeAgent[]; gone?: string[]; limited?: boolean; seal: number }

const agentKey = (agent: NativeAgent) => `${agent.bindingId}\0${agent.nativeId}`

/** Each entry's seal, kept by the entry: an entry is never changed in place, and a roster keeps the ones that didn't move. */
type SealedEntry = NativeAgent | NonNullable<ConversationControl["actions"]>[number]
const entrySeals = new WeakMap<SealedEntry, [number, number, number]>()

/** Every field of an entry, as two independent hashes (FNV-1a and djb2) of its JSON with its keys in order, and that JSON's length. */
function entrySeal(agent: SealedEntry): [number, number, number] {
  const held = entrySeals.get(agent)
  if (held) return held
  const text = canonicalJson(agent) ?? ""
  let fnv = 0x811c9dc5, djb = 5381
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    fnv = Math.imul(fnv ^ code, 0x01000193)
    djb = (Math.imul(djb, 33) + code) | 0
  }
  const seal: [number, number, number] = [fnv >>> 0, djb >>> 0, text.length]
  entrySeals.set(agent, seal)
  return seal
}

/**
 * A roster as one number: every field of every entry, in order, and whether it reached its limit, so a held roster that
 * differs anywhere a surface reads fails it. 53 bits; only an entry that moved is hashed again.
 */
function rosterSeal(roster: NativeAgentRoster): number {
  return entriesSeal(roster.agents, roster.limited)
}

function entriesSeal(entries: readonly SealedEntry[], limited = false): number {
  let low = 0x811c9dc5 ^ (limited ? 1 : 0), high = 5381 + entries.length
  for (const agent of entries) {
    const [fnv, djb] = entrySeal(agent)
    low = Math.imul(low ^ fnv, 0x01000193)
    high = (Math.imul(high, 33) + djb) | 0
  }
  return ((high >>> 0) % 0x200000) * 0x100000000 + (low >>> 0)
}

/** `held` with `patch` applied: new entries land last. Undefined when that isn't the roster `patch` was written to make. */
export function applyRosterPatch(held: NativeAgentRoster, patch: RosterPatch): NativeAgentRoster | undefined {
  const changed = new Map((patch.agents ?? []).map((agent) => [agentKey(agent), agent]))
  const gone = new Set(patch.gone)
  const agents: NativeAgent[] = []
  for (const agent of held.agents) {
    const key = agentKey(agent)
    if (gone.has(key)) continue
    agents.push(changed.get(key) ?? agent)
    changed.delete(key)
  }
  agents.push(...changed.values())
  const roster = { ...held, agents, ...(patch.limited !== undefined && { limited: patch.limited }) }
  return rosterSeal(roster) === patch.seal ? roster : undefined
}

/** `next` as what changed of `held`, where that makes `next` exactly, order included, in fewer characters than `next` whole. */
function rosterPatch(held: NativeAgentRoster, next: NativeAgentRoster): RosterPatch | undefined {
  const inPlace = rosterPatchInPlace(held, next)
  if (inPlace !== null) return inPlace
  const heldEntries = new Map(held.agents.map((agent) => [agentKey(agent), agent]))
  const stays = new Set(next.agents.map(agentKey))
  const agents = next.agents.filter((agent) => {
    const was = heldEntries.get(agentKey(agent))
    return agent !== was && (!was || canonicalJson(agent) !== canonicalJson(was))
  })
  const gone = held.agents.map(agentKey).filter((key) => !stays.has(key))
  const patch: RosterPatch = {
    ...(agents.length && { agents }),
    ...(gone.length && { gone }),
    ...(next.limited !== held.limited && { limited: next.limited }),
    seal: rosterSeal(next),
  }
  if (applyRosterPatch(held, patch)?.agents.length !== next.agents.length) return undefined
  // The roster whole is as long as its entries, each one's length kept with its seal: written out to be measured, an
  // Apex's 226 entries were, at every step of any one of them.
  const whole = next.agents.reduce((sum, agent) => sum + entrySeal(agent)[2] + 1, '{"agents":[],"limited":false}'.length)
  return JSON.stringify(patch).length < whole ? patch : undefined
}

/**
 * `rosterPatch` for the usual move, entries changed where they stand and none come, gone or moved: found by comparing
 * the two lists place by place, with no index of either built. Null when the rosters differ any other way.
 */
function rosterPatchInPlace(held: NativeAgentRoster, next: NativeAgentRoster): RosterPatch | undefined | null {
  if (held.agents.length !== next.agents.length) return null
  const agents: NativeAgent[] = []
  for (let at = 0; at < next.agents.length; at += 1) {
    const agent = next.agents[at]!, was = held.agents[at]!
    if (agent === was) continue
    if (agentKey(agent) !== agentKey(was)) return null
    if (canonicalJson(agent) !== canonicalJson(was)) agents.push(agent)
  }
  const patch: RosterPatch = { ...(agents.length && { agents }), ...(next.limited !== held.limited && { limited: next.limited }), seal: rosterSeal(next) }
  const whole = next.agents.reduce((sum, agent) => sum + entrySeal(agent)[2] + 1, '{"agents":[],"limited":false}'.length)
  return JSON.stringify(patch).length < whole ? patch : undefined
}

/**
 * `batch` as a host's own windows hear it, where its roster goes as what changed of `held`, the one they hold at the
 * revision before; undefined where it has no roster to say so or a whole one says it better. A window that can't read it
 * reads the conversation again through its guarded snapshot path.
 */
export function rosteredLiveBatch(batch: CompactLiveBatch, held: NativeAgentRoster | undefined): CompactLiveBatch | undefined {
  const { nativeAgents, ...rest } = batch
  if (!held || !nativeAgents) return undefined
  const patch = rosterPatch(held, nativeAgents)
  return patch && { ...rest, rosterPatch: patch }
}

/**
 * What changed of a conversation's history page (`base`) against the one its reader holds at the revision before: the
 * page's own fields as they are now, the absolute index `from` which the reader keeps what it holds before, and the
 * page's entries from there on. A turn's end reads the harness's record back, and the page it makes is the one before
 * with that turn's entries added: sent whole, it was up to 512 entries to every reader on every device at each turn's
 * end, 62 KB of one, 40% of all a watcher was sent in a run of 104 batches.
 *
 * `kept` names the entries the reader keeps nearest `from` (at most `SEALED_KEPT`, last nearest), each its id hashed,
 * which the reader checks against what it holds there: a held page that isn't the one this was written against (another
 * history, or the same one at other places) fails it, and the reader reads the conversation again. It names the
 * entries rather than their every field, as a roster's seal does, since readers hold the same entries differently: a
 * window's page carries a large call's head alone, and a window lets a far turn's body go, each keeping its id. What
 * changed of an entry is found by its every field (`sameCanonical`) where the host writes this, so it's never kept.
 */
export type BasePatch = Omit<ThreadPage, "entries"> & { from: number; entries: Entry[]; kept: number[] }

/** How many of the entries a reader keeps a page patch names (`BasePatch.kept`). */
const SEALED_KEPT = 8

/** An entry's id as one number (FNV-1a): what a page patch names it by. */
function idSeal(entry: Entry): number {
  const text = entry.id ?? ""
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at += 1) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193)
  return hash >>> 0
}

/** Whether two pages are of the same history: the same harness's same session, in the same record. */
export function sameHistory(left: ThreadPage["ref"], right: ThreadPage["ref"]): boolean {
  return left.harness === right.harness && left.nativeId === right.nativeId && left.path === right.path
}

/** What of a page a batch can carry: at most `most` of its entries, each one `carries`. */
export interface BatchPageLimit {
  most: number
  carries: (entry: Entry) => boolean
}

/**
 * `next` as what changed of `held`, where it can be said so in fewer characters than `next` whole. A page that can't go
 * whole (`carried` given) is compared entry by entry by identity alone: its entries are paged, read back from the journal
 * to be compared, or there are thousands of them, which the loop can't afford to compare field by field. A refresh keeps
 * each entry it didn't change as the one held (`sharedEntries`), so what changed begins where they part; it's patched
 * only where a batch can carry what changed, counted before anything is copied.
 */
function basePatch(held: ThreadPage | null | undefined, next: ThreadPage, carried?: BatchPageLimit): BasePatch | undefined {
  if (!held || held.preview || next.preview || !sameHistory(held.ref, next.ref)) return undefined
  const heldEnd = held.start + held.entries.length
  if (next.start < held.start || next.start > heldEnd) return undefined
  const nextEnd = next.start + next.entries.length
  const end = Math.min(heldEnd, nextEnd)
  const same = carried ? (now: Entry, was: Entry) => now === was : sameCanonical<Entry>
  let from = next.start
  while (from < end && same(next.entries[from - next.start]!, held.entries[from - held.start]!)) from += 1
  if (carried && (nextEnd - from > carried.most || !next.entries.slice(from - next.start).every(carried.carries))) return undefined
  const { entries, ...page } = next
  const keptFrom = Math.max(next.start, from - SEALED_KEPT)
  const patch: BasePatch = { ...page, from, entries: entries.slice(from - next.start), kept: entries.slice(keptFrom - next.start, from - next.start).map(idSeal) }
  return carried || JSON.stringify(patch).length < JSON.stringify(next).length ? patch : undefined
}

/**
 * `held` with `patch` applied: the page from where `held` and the patched page both begin, the entries before `from`
 * the very ones `held` holds. Undefined where `held` isn't what it was written against: another history, a page that
 * doesn't reach `from`, or entries before it `kept` doesn't name.
 */
export function applyBasePatch(held: ThreadPage | null | undefined, patch: BasePatch): ThreadPage | undefined {
  if (!held || held.preview || patch.preview || !sameHistory(held.ref, patch.ref)) return undefined
  const start = Math.max(held.start, patch.start)
  if (start > patch.from || patch.from > held.start + held.entries.length) return undefined
  const keptFrom = patch.from - patch.kept.length
  if (keptFrom < patch.start) return undefined
  for (let at = Math.max(keptFrom, held.start); at < patch.from; at += 1)
    if (idSeal(held.entries[at - held.start]!) !== patch.kept[at - keptFrom]) return undefined
  const page: ThreadPage = { ...patch, start, hasEarlier: start > patch.start || patch.hasEarlier,
    entries: [...held.entries.slice(start - held.start, patch.from - held.start), ...patch.entries] }
  Reflect.deleteProperty(page, "from")
  Reflect.deleteProperty(page, "kept")
  return page
}

/**
 * `next` taken into `held`, a window's page that may begin before `next` or after it: what `held` holds before `next`
 * begins stays, and `next`'s entries from where `held` begins replace the rest, so the window keeps its own start, the
 * place its earlier pages are read back from. `from` is the first index whose entry isn't the one `held` held there.
 * Undefined where they're of other histories or `next` begins past what `held` holds.
 */
export function splicePage(held: ThreadPage, next: ThreadPage): { page: ThreadPage; from: number } | undefined {
  if (held.preview || next.preview || !sameHistory(held.ref, next.ref)) return undefined
  const heldEnd = held.start + held.entries.length
  const at = Math.max(held.start, next.start)
  if (at > heldEnd) return undefined
  const entries = [...held.entries.slice(0, at - held.start), ...next.entries.slice(at - next.start)]
  let from = at
  while (from < Math.min(heldEnd, held.start + entries.length) && entries[from - held.start] === held.entries[from - held.start]) from += 1
  return { from, page: { ...next, start: held.start, entries,
    hasEarlier: held.start < next.start ? held.hasEarlier : held.start > next.start || next.hasEarlier } }
}

/**
 * `batch` with its page as what changed of `held`, the one its readers hold at the revision before (`BasePatch`), for
 * readers of `BASE_PATCH_LIVE_FORM`; undefined where it carries no page or a whole one says it better. A reader that
 * can't read it reads the conversation again through its guarded snapshot path.
 *
 * A page too large to go whole goes as the notice that the history changed (`historyChanged`), which every reader of
 * the whole page answers by reading the conversation again. `changed` is that page: its readers of patches hear what
 * changed of it in the notice's place, where `carried` says a batch can carry the entries that changed.
 */
export function basePatchedLiveBatch(batch: CompactLiveBatch, held: ThreadPage | null | undefined,
  changed?: { page: ThreadPage; carried: BatchPageLimit }): CompactLiveBatch | undefined {
  const { base, ...rest } = batch
  if (base) {
    const patch = basePatch(held, base)
    return patch && { ...rest, basePatch: patch }
  }
  if (!changed || !batch.historyChanged) return undefined
  const patch = basePatch(held, changed.page, changed.carried)
  if (!patch) return undefined
  Reflect.deleteProperty(rest, "historyChanged")
  return { ...rest, basePatch: patch }
}

/** A held turn appends an action then changes its outcome. Keep earlier actions in the journal and send only the new suffix. */
export function actionPatchedLiveBatch(batch: CompactLiveBatch, held: ConversationControl | undefined): CompactLiveBatch | undefined {
  const actions = batch.control?.actions
  const prior = held?.actions
  if (!batch.control || !actions || !prior) return undefined
  let keep = 0
  while (keep < prior.length && keep < actions.length && prior[keep] === actions[keep]) keep++
  if (!keep) return undefined
  const { control, ...rest } = batch
  return { ...rest, actionPatch: { keep, seal: entriesSeal(actions), control: { ...control, actions: actions.slice(keep) } } }
}

/** The form a batch line is in, as each reader is sent it: what the newest of its fields says. */
export function heardForm(batch: CompactLiveBatch): LiveForm {
  if (batch.actionPatch) return ACTION_PATCH_LIVE_FORM
  return batch.basePatch ? BASE_PATCH_LIVE_FORM : batch.rosterPatch ? ROSTER_LIVE_FORM : COMPACT_LIVE_FORM
}

/** A batch as a reader hears it: whole, or in the compact form where it said it reads that. */
export type HeardLiveBatch = LiveBatch | CompactLiveBatch

export function isCompactBatch(batch: HeardLiveBatch): batch is CompactLiveBatch {
  return "form" in batch && batch.form === COMPACT_LIVE_FORM
}

/** What every reader of a conversation holds at the revision before a batch: the blocks it reduced `updates` against. */
type LiveBatchBase = { blocks: Entry[]; requests: readonly LiveRequest[]; control?: ConversationControl }

/** `batch`, as a flush writes it, in the compact live form against `before`. */
export function compactLiveBatch(batch: LiveBatch, before: LiveBatchBase): CompactLiveBatch {
  const { id, updates, changedFrom, blockCount, requestChanges, control, ...rest } = batch
  // `id` leads, so a line is read as this form's by its first characters (`readEventLine`).
  const compact: CompactLiveBatch = { id, ...rest, form: COMPACT_LIVE_FORM, updates: compactLiveUpdates(before.blocks, updates) }
  if (updates.length || changedFrom !== blockCount) {
    if (changedFrom !== undefined && (blockCount === undefined || changedFrom !== blockCount - 1)) compact.changedFrom = changedFrom
    if (blockCount !== undefined) compact.blockCount = blockCount
  }
  if (requestChanges) {
    const held = new Map(before.requests.map((request) => [request.id, request]))
    const whole: LiveRequest[] = []
    const patches: FieldPatch<LiveRequest>[] = []
    for (const request of requestChanges) {
      const was = held.get(request.id)
      const patch = was && fieldPatch(was, request)
      if (patch) patches.push(patch)
      else whole.push(request)
    }
    if (whole.length) compact.requestChanges = whole
    if (patches.length) compact.requestPatches = patches
  }
  if (control) {
    const patches = before.control && bindingPatches(before.control, control)
    if (patches) compact.bindingPatches = patches
    else compact.control = control
  }
  return compact
}

/** A compact batch as its reader read it (`expandLiveBatch`). */
type ExpandedLiveBatch = { batch: LiveBatch; unread: boolean; unheld: FieldPatch<LiveRequest>[]; unreadRoster?: RosterPatch }

/**
 * A compact batch read against what its reader holds (`held`), as the whole batch its owner wrote it from (a patched page
 * as the page from where `held`'s begins, `applyBasePatch`). What `held`
 * doesn't hold to read it against is left out and `unread`: a reader that holds the conversation reads it again; one that
 * only lists it takes the rest. `unheld` are the patches of requests `held` doesn't hold; `unreadRoster`, the change to a
 * roster it can't read, which one that only lists it reads whole, since the rail draws from it.
 */
export function expandLiveBatch(batch: CompactLiveBatch, held: { blocks: Entry[]; requests?: readonly LiveRequest[]; control?: ConversationControl; nativeAgents?: NativeAgentRoster; base?: ThreadPage | null }): ExpandedLiveBatch {
  const { updates, changedFrom, requestChanges, requestPatches, control, bindingPatches: bindings, rosterPatch: roster, basePatch: page, actionPatch, ...rest } = batch
  const expanded = expandLiveUpdates(held.blocks, updates)
  let unread = expanded === undefined
  const whole: LiveBatch = { ...rest, updates: expanded ?? [] }
  Reflect.deleteProperty(whole, "form")
  const from = changedFrom ?? (rest.blockCount === undefined ? undefined : rest.blockCount - 1)
  if (from !== undefined) whole.changedFrom = from
  const unheld: FieldPatch<LiveRequest>[] = []
  if (requestChanges || requestPatches) {
    const requests = new Map((held.requests ?? []).map((request) => [request.id, request]))
    const changes = [...(requestChanges ?? [])]
    for (const patch of requestPatches ?? []) {
      const was = requests.get(patch.id)
      if (was) changes.push(patched(was, patch))
      else unheld.push(patch)
    }
    if (changes.length) whole.requestChanges = changes
    if (unheld.length) unread = true
  }
  // A page it can't read leaves it to read the conversation again; one that only lists it holds no page.
  if (page) {
    const base = applyBasePatch(held.base, page)
    if (base) whole.base = base
    else unread = true
  }
  if (actionPatch) {
    const { keep, seal, control: next } = actionPatch
    const prior = held.control?.actions
    if (prior && Number.isInteger(keep) && keep > 0 && prior.length >= keep && next.actions) {
      const actions = prior.slice(0, keep).concat(next.actions)
      if (entriesSeal(actions) === seal) whole.control = { ...next, actions }
      else unread = true
    } else unread = true
  } else if (control) whole.control = control
  else if (bindings) {
    if (held.control && bindings.every((patch) => held.control!.bindings.some((binding) => binding.id === patch.id)))
      whole.control = { ...held.control, bindings: held.control.bindings.map((binding) => {
        const patch = bindings.find((each) => each.id === binding.id)
        return patch ? patched(binding, patch) : binding
      }) }
    else unread = true
  }
  const nativeAgents = roster && held.nativeAgents && applyRosterPatch(held.nativeAgents, roster)
  if (nativeAgents) whole.nativeAgents = nativeAgents
  else if (roster) return { batch: whole, unread: true, unheld, unreadRoster: roster }
  return { batch: whole, unread, unheld }
}

export type LiveDriverEvent =
  | { type: "live-question-answered"; id: string; answer: import("./live-questions.js").NativeQuestionAnswer }
  | { type: "live-question"; id: string; question: import("./live-questions.js").NativeQuestion }
  | { type: "live-approval-decision"; id: string; decision: import("./approval-response.js").NativeApprovalDecision }
  | { type: "live-permission-ended"; id: string; requestId: string; observationId: string; source: import("./approval-response.js").ApprovalEndSource }
  | { type: "live-action-result"; id: string; actionId: string; result: import("./live-actions.js").LiveActionResult }
  | { type: "live-agent"; id: string; agent: NativeAgentObservation }
  /** `null`: whatever the provider was doing without output has ended. */
  | { type: "live-activity"; id: string; activity: NativeActivityObservation | null }
  | { type: "live-session"; session: LiveSessionState }
  | { type: "live-update"; id: string; update: LiveUpdate }
  | { type: "live-updates"; id: string; updates: LiveUpdate[] }
  /** The harness dropped its own history from the turn whose native run id is `run` on. */
  | { type: "live-rewound"; id: string; run: string }
  /** The goal the harness is working toward; `null` when it has none. */
  | { type: "live-goal"; id: string; goal: import("./live-goals.js").GoalObservation | null }
  /** The next prompt the harness suggests after its turn (`promptSuggestions` `pushed`); the host offers it only while that turn stands. */
  | { type: "live-prompt-suggestion"; id: string; text: string }
  | { type: "live-permission"; request: LivePermissionRequest }

/**
 * How often a streaming conversation's batches go, and its window paints: once a frame (`StreamFrames`), the first of
 * a burst at once. The two share it. On 2026-10-30 batches every 33 ms against paints every 50 beat: a third of the
 * batches were painted over unseen, on every hop to every device and in the journal, and a word was painted 43 ms after
 * its model wrote it at the median, 72 at p95; on the paint's own frame each batch paints as it lands, 30 and 52.
 */
export const LIVE_FRAME_MS = 50

/**
 * How often a window on the host's own machine hears the text a conversation's next batch will carry: a paint frame.
 * The batches themselves keep `LIVE_FRAME_MS` and the long answer's pace, for the journal and every other device.
 */
export const LIVE_AHEAD_MS = 16

/**
 * The text a conversation's next batch will add to its last block, said ahead of that batch to the host's own windows
 * (`LIVE_AHEAD_MS`): all of it that waits, each time, so one that's missed costs nothing and the next says it again.
 * It is read only against the revision it names, the one the conversation's last batch made: a window that holds any
 * other draws nothing of it, and the batch that follows carries the same text for everyone.
 */
export interface LiveAhead {
  id: string
  revision: number
  epoch?: string
  more: string
}

/** One batch in this many of a conversation is traced, besides each that changes its status, approvals or requests. */
const TRACE_EVERY = 25

/**
 * The trace a batch carries, if it's one of the sampled: every `TRACE_EVERY`th, and each one that starts or ends a turn,
 * asks the person something or answers them, the moments a watcher waits for. Undefined for the rest.
 */
export function traceOf(batch: Pick<LiveBatch, "revision" | "sessionChanges" | "permissions" | "requests" | "requestChanges">, random: () => string): string | undefined {
  const moment = batch.sessionChanges?.status !== undefined || batch.permissions !== undefined || batch.requests !== undefined || batch.requestChanges !== undefined
  return moment || batch.revision % TRACE_EVERY === 0 ? `${TRACE_PREFIX}${random()}` : undefined
}

/**
 * The versions of one sent prompt: the conversation it was first sent in, then each fork made from just before it
 * (a rewind to before it, the words written again), oldest first. `at` is the one asked about. A prompt never edited
 * has one version.
 */
export interface PromptVersions {
  conversations: string[]
  at: number
}

/** A conversation's edited prompts' versions, by the request each is in it (`mako:live-prompt-versions`). */
export type PromptVersionsByRequest = Record<string, PromptVersions>

/**
 * A read of another device's conversation refused because this computer couldn't read the account's list again after
 * it missed an update (a repair). The host names the conversation to its windows once a read of the list completes
 * (`live-listed` with `ownerBack`), and a window asks again then what it was refused this way, and nothing else.
 */
export const UNREPAIRED_READ = "This computer couldn't read the account's Threads again after it missed an update, so it can't confirm this Session yet. Open it again once it's connected."

/** Whether `message` is the refusal `UNREPAIRED_READ`, as it reaches a window (after Electron's own words, if any). */
export function unrepairedRead(message: string): boolean {
  return message.endsWith(UNREPAIRED_READ)
}
