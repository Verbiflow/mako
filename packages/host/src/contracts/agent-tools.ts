import { REPORT_FOLLOW_UP_INSTRUCTIONS } from "./report-actions.js"
import type { ReportAction, ReportActionTarget, ReportActionsPage, ReportDisposition } from "./report-actions.js"
import type { AccessTier } from "./access.js"
import { type CarriedFile, type AgentsCancelInput, type AgentsCancelled, type AgentsCapabilities, type AgentsNoticed, type AgentsNoticeCall, type ApexFinRelayed, type ApexCloudFinRelayed, type ApexMailAcked, type ApexMailCall, type AgentsPlaced, type AgentsPlaceInput, APEX_WORD, decisionWords, UNFINISHED_WORDS, FIN_WORD, SHIVER_WORD, waitingStateWords, waitingWords, type FinPullRequest, type WaitingOn, type AgentCaller, type AgentRefused, type Artifact, type Brief, type ChildOrigin, type ChildRole, type ChildState, type FinDeliver, type FinDelivery, type ReportStatus, type StartMode, type WakeOn } from "./agents.js"
import { APEX_QUIET, type ChildGroup, type Rollup } from "./children.js"
import type { BillingRoute } from "./account-usage.js"
import type { BilledUnits } from "./usage-ledger.js"
import type { HostCallReplay } from "./host-call-policy.js"
import { AFTER_LIMIT, type AskOption, type FinAsk } from "./native-agents.js"
import type { FinRequirement } from "./fin-requirements.js"
import type { DeviceRoom } from "./fin-tuning.js"
import { TOUCHES_LIMIT } from "./fin-overlap.js"

/**
 * The orchestration operations, each defined once: a host call
 * `mako:agents-<verb>` (so the socket, the gateway and a cloud machine's host
 * all serve it with no code of their own), its input and result, its replay
 * class, and its MCP projection. Every door is a projection of this table: the
 * in-Thread `mako` server, `mako agents <verb>` and `mako mcp`. The MCP tool's
 * input schema is the host call's generated schema (`host-call-inputs.ts`)
 * without the inputs its door fills in, so a door can't drift from the call.
 */

/** Filled by a door, never by the model: the folder a Fin starts in when none is named. */
interface DoorFilled {
  cwd?: string
  /** Filled by Mako when it chose the place itself (`placeByFacts`), never by the model: kept on the Fin's edge for its row. */
  placedBecause?: string
}

export interface AgentsStartInput extends DoorFilled {
  brief: Brief
  /** Unique among the caller's Fins; made from the brief when absent. */
  name?: string
  /** Absent: the caller's own harness. */
  harness?: string
  account?: string
  model?: string
  reasoning?: string
  /** True for the model's fast lane (or its harness's fast sibling of it), false for its standard one. */
  fast?: boolean
  /** The number of the person's rule this Fin follows (`finPolicyNote`): its harness and model unless the spawn names them. */
  rule?: number
  /** At most the caller's tier; absent means the caller's. */
  access?: AccessTier
  /** Pin execution to this host (`here`), a named device (`device:<name>`) or the cloud (`cloud`). Omit for automatic placement. */
  place?: string
  /** Its own Git worktree of the caller's repository: on `branch` if it exists, else a new branch from `base` (default: the newest). Absent: the caller's folder. */
  workspace?: { branch?: string; base?: string }
  title?: string
  role?: ChildRole
  /** `background` (absent): the answer comes at once. `wait`: the answer holds its result if it comes within the door's window, and else its result starts the caller's next turn. */
  mode?: StartMode
  /** Which of its reports wake the caller (`reportRoute`); absent: `decisions`. */
  wake?: WakeOn
  /** A `wait`'s window, at most `WAIT_LIMIT_MS`. */
  timeoutMs?: number
  /** The caller's own Fins, by name or Thread, queued ones too, that it starts after: once each has finished. */
  after?: string[]
  /** Files on this computer that go with the brief, by path: a picture as one, any other for the Fin to open. */
  files?: string[]
  /** All must hold, in addition to ordinary completion. */
  requires?: FinRequirement[]
  /**
   * The repo-relative files or directories it will edit, at most `TOUCHES_LIMIT` of at most `TOUCH_CHARS` each: an
   * agent's start that overlaps what its other Fins at work touch or changed, or what it changed itself, is refused
   * (`overlap`). Absent for a Fin that only reads.
   */
  touches?: string[]
  /** Why a start that overlaps (`touches`) starts anyway, 1 to `PROCEED_CHARS` characters: kept on its edge and logged. */
  proceed?: string
  /** False: refused when its place has no room, instead of waiting its turn there. True: waits even for the cloud's spend or a reading of its limits. */
  queue?: boolean
  /** Threads its brief refers to, each attached to it as a person's chip attaches one: it reads them whole with thread_read. */
  context?: AgentContextInput[]
  /** The caller's own key for this spawn: a repeat with the same key answers the same Fin. */
  clientKey: string
}

/** A Thread attached to a message as the person's `@` chip attaches one: a `thread:<harness>:<id>` ref, a Thread ID or a Fin's name. */
export interface AgentContextInput {
  thread: string
}

/** A report as a `wait` answer carries it: in full, as `agents_read` gives it. */
export interface WaitedReport {
  action?: string
  followUp?: ReportAction
  status: ReportStatus
  /** Its turn ended without a result (`Report.unfinished`): send it on, or take its reply as its result. */
  unfinished?: true
  summary: string
  artifacts?: Artifact[]
  question?: string
  /** Who decides a done report's question. */
  decides?: "apex" | "person"
}

/**
 * How a `wait` start's window ended: with the Fin's result, with a question
 * it asks (`answers` says whose it is), or with neither, when its result
 * starts the caller's next turn (`settled-only`, never steered into a turn).
 */
export type StartWaited =
  | { outcome: "result"; report: WaitedReport }
  | { outcome: "question"; question: string; answers: "you" | "the person"; report?: WaitedReport }
  | { outcome: "pending" }

export interface AgentsStarted {
  /** Its Thread; absent while it's queued, when its name addresses it. */
  child?: string
  /** No place was named and this device had no room: where Mako put it instead, and why ("on studio: here is full, 9 of 9"). */
  placedBecause?: string
  name: string
  /** The Fin's conversation on this host, which `mako watch` and the window open. */
  conversation?: string
  /** How it stands as this answer is given: a repeat of a spawn whose Fin has since ended says so. */
  state: ChildState["kind"]
  /** What it waits for, when queued. */
  why?: string
  /** The Fins it starts after (`after`) that haven't finished yet, by name. */
  after?: string[]
  /** `started` counts the starts within the budget's window (`of.windowMs`) and `startedHour` within the hour, never over the tree's life. */
  tree: { running: number; started: number; startedHour?: number; of: { started: number; windowMs?: number; hourly?: number } }
  /** The person's Fins at work on this device, every tree's, and how many run on it at once (`DeviceRoom`). */
  atOnce?: DeviceRoom
  /** Set while this Mac is busy (`macLoad`): it starts anyway, and says so, so heavy work goes one at a time. */
  mac?: string
  /** A repeat of an earlier spawn: this is that spawn's Fin. */
  deduped?: true
  /** A `wait` start's outcome; a repeat of one answers its result again. */
  waited?: StartWaited
  /** What it runs on, in words, and the choice passed over for one its harness no longer lists, or its harness at its limit. */
  runsOn?: string
  note?: string
  /** What its brief lacks that has cost work before (`briefGaps`): it started all the same. */
  gaps?: string
  /** Its Apex's harness was at its limit (until `until`), so it started on the person's next harness; `instead` is another account of that harness with room. */
  limited?: { harness: string; until?: number; instead?: string }
  /** Where it went instead, and why, as its row says it (`movedLine`). */
  moved?: string
  /** The person's rule it follows, as its row says it. */
  rule?: string
  /** Where it runs, when that isn't this device: `device:<name>`, by the device's own name. */
  place?: string
  next: string
}
export type AgentsStartResult = AgentsStarted | AgentRefused

export interface AgentsLinkInput {
  /** Its harness's ID for its Session, as its transcript names it. */
  session: string
  harness: string
  /** Its process while it runs; leave it out for one that has ended. */
  pid?: number
  name?: string
  role?: ChildRole
}
export type AgentsLinkResult = { child: string; name: string; origin: ChildOrigin; deduped?: true } | AgentRefused

export interface AgentsListInput {
  /** Full by default at every door. Summary explicitly opts into PR details lost after expiry or host restart. */
  presentation?: "summary" | "full"
  /**
   * `tree` adds every descendant, each under its parent; `shiver`, from a Fin, is its Apex and the other Fins it started
   * (`AgentsShiver`); `apexes`, the person's other Apexes on this host (`AgentsApexes`); `threads`, the conversations
   * on this device an `@` picker offers, newest first (`AgentsThreads`).
   */
  scope?: "children" | "tree" | "all" | "shiver" | "apexes" | "threads" | typeof LEGACY_SHIVER_SCOPE
  /** With `threads`: words of a title, a Thread ID or a Fin's name. */
  query?: string
  /**
   * The `mark` an earlier list answered: only the Fins whose state, report, open questions or pull requests changed
   * since are listed, and the rest are counted in `unchanged`.
   */
  since?: string
  /**
   * With `children`, `tree` or `shiver`: list the Fins the default folds too (`AgentsListFolded`), those that ended or
   * sat idle over `LIST_ENDED_FOR_MS` ago with nothing open, and any past the budget.
   */
  ended?: boolean
}

/**
 * What a `children`, `tree` or `shiver` list leaves out (`foldList`, `foldShiver`): every Fin that ended or sat idle more than
 * `LIST_ENDED_FOR_MS` ago with nothing open, and past `LIST_BUDGET_CHARS` of rows, idle and ended ones, after their bulk.
 * A Fin needing attention (a question, an action, a decision, at work, waiting or blocked) is always listed, past the
 * budget if it must be. `ended: true` (or `scope: all`) lists every one. An Apex's list once held every Fin it ever
 * started: 130 of them were 105 KB, about 26,000 tokens, a call.
 */
export interface AgentsListFolded {
  /** Fins left out, by where each stands. */
  idle: number
  ended: number
  note: string
}
export const LIST_ENDED_FOR_MS = 24 * 60 * 60_000
export const LIST_BUDGET_CHARS = 16 * 1024
/** The conversations `agents_list` with `scope: threads` found, each by the ref `context` and `thread_read` take. */
export interface AgentsThreads {
  threads: { ref: string; title?: string; harness: string; updatedAt?: string }[]
}
export interface AgentStrip {
  /** When present, the state is the last one held here. The cloud did not confirm it. */
  unconfirmed?: string
  /** With `unconfirmed`: its cloud machine is asleep, so it runs no turn now; it's asked again once that machine wakes. */
  asleep?: true
  child: string
  name: string
  /** Its Apex's name for it, for a descendant listed with `scope: tree`. */
  under?: string
  harness: string
  model?: string
  /** Its model, reasoning and fast lane in words: "Opus 5.5 · High · Fast". */
  runsOn?: string
  /** The person's rule it was started by: "Rule 2 · Anything that isn't frontend". */
  rule?: string
  /** Where it went on when its harness's account ran out, and why (`movedLine`). */
  moved?: string
  origin: ChildOrigin
  state: ChildState
  title?: string
  toolUses?: number
  /** Its last report, as one line; `unfinished` when its turn ended without a result (`Report.unfinished`). */
  report?: { status: ReportStatus; unfinished?: true; line: string; at: number }
  /** Outstanding explicit report questions, independently of its latest activity. */
  pendingQuestions?: number
  pendingActions?: number
  custodyActions?: number
  /** What it waits on outside its tree, in words (`waitingWords`): "waiting on #412 checks". */
  waiting?: string
  /** Its Apex's questions it still owes an answer past their reminder, which its Apex was told of (`Agents.owedOf`). */
  owes?: number
  /** Seconds since its last activity, while it isn't working (`idleFor`). */
  idleFor?: number
  /** Its open pull requests, from what the host holds (`finPullRequests`). */
  openPRs?: FinPullRequest[]
  /** Where it runs, when that isn't this device: `device:<name>`. */
  place?: string
  /** For an Apex on another device: its device's count of what it has said of the Fin, so an older notice changes nothing after this (`Placed.said`). */
  said?: { owner: number; seq: number }
  startedAt: number
  /** When its state, report, open questions or pull requests last changed, as this host saw them (`FinChanges`), in ticks of its clock (about epoch ms). */
  changedAt?: number
}
/**
 * A Fin's view of the work it's part of (`agents_list` with `scope: shiver`):
 * its Apex as it stands now, and the other Fins that Apex started, each as
 * the front door's note names it. Typed facts the host holds, never a
 * transcript, so it costs no read of one.
 */
export interface AgentsShiver {
  /** The caller's own name among them. */
  you: string
  apex: {
    title?: string
    harness?: string
    working: boolean
    /** The last thing its transcript shows it doing, while it works. */
    step?: string
    /** What it was asked, its first sentence, when it is a Fin too. */
    asked?: string
  }
  shiver: ShiverMate[]
  folded?: AgentsListFolded
}
export type ShiverMate = Omit<FrontDoorChild, "direct">

/**
 * The person's Apexes (`agents_list` with `scope: apexes`), outside the caller's own tree: every one on this host, on
 * the person's other devices and in the cloud, each with what it handles (its description's line, Covers and Not) and
 * where it runs. Typed facts the host holds, never a transcript, and reading them never wakes or messages one.
 */
export interface AgentsApexes {
  apexes: OtherApex[]
}
export interface OtherApex {
  /** Its Thread, which `agents_send` takes as `apex:<thread>`. */
  thread: string
  /** Its handle (`threadHandle`), which `agents_send` takes as `apex:<handle>`: as many characters as name it alone here. */
  handle: string
  /** Its name, which `agents_send` takes as `apex:<name>` too. */
  name?: string
  /** What it handles: its description's first line, and its Covers and Not lines, as the person wrote them. */
  line?: string
  covers?: string
  not?: string
  /** Where it runs: here, a device's name, or the cloud; and since when that device is quiet, when it is. */
  place?: string
  quiet?: string
  /** Your messages it holds unread (an fyi, or mail not yet taken), and your asks it hasn't answered. */
  held?: number
  owes?: number
  title?: string
  harness?: string
  working: boolean
  /** The last thing its transcript shows it doing, while it works. */
  step?: string
  folder?: string
  /** Its worktree's branch, when it has one. */
  branch?: string
  /** Its Fins by where each stands for the person (`rollup`); none for one on another host, whose Fins its row there says. */
  fins?: Rollup
  /**
   * Its open Fins' last reports (or, before one, their state), what needs the person first, at most
   * `APEX_DIGEST_FINS` and how many more; and `said`, the first paragraph of its own last reply. Here only.
   */
  digest?: { fins: { name: string; line: string; idleFor?: number; openPRs?: FinPullRequest[] }[]; more?: number; said?: string }
}
/** The open Fins one Apex's digest names; the rest are counted. */
export const APEX_DIGEST_FINS = 8
/**
 * A list of an Apex's Fins: `mark` is when it was read, to pass as `since` next time; with `since`, `unchanged` counts
 * the Fins left out because nothing about them changed.
 */
export interface AgentsListed {
  children: AgentStrip[]
  tree: AgentsStarted["tree"]
  folded?: AgentsListFolded
  /** This host's own mark (its life and a tick of its clock). Absent from a host before change marks. */
  mark?: string
  unchanged?: number
  /** What to do next while its Fins are at work (`AFTER_LIST`), or that it repeats the last answer. */
  next?: string
  /** A repeat of the caller's last answer, unchanged (`PollAnswers`): seconds since it, with no Fin listed again. */
  unchangedSince?: number
}
export type AgentsListResult = AgentsListed | AgentsShiver | AgentsApexes | AgentsThreads | AgentRefused

/** Explicit summary's short-lived PR details; the engine, UI and default tool output keep full facts. */
interface AgentPullsSummary {
  open: number
  draft: number
  /** Reported references whose current open/closed state is unknown. */
  reported: number
  read: { child: string; view: "pulls"; snapshot: string }
  expiresAt: number
}
export type AgentsListModelResult = AgentsListResult | {
  children: (AgentStrip | (Omit<AgentStrip, "openPRs"> & { pulls: AgentPullsSummary }))[]
  tree: AgentsStarted["tree"]
  folded?: AgentsListFolded
}

export interface AgentsReadInput {
  /** The Fin's name or Thread ID, or start:<clientKey> to recover this Session's launch receipt. */
  child: string
  /** `outcome`: its latest result (done, failed, blocked or needs-input) and how it stands, without later progress or a transcript. */
  view?: "report" | "outcome" | "transcript" | "pulls" | "actions" | "saved"
  /** Words to find in its whole history, every harness it ran on (`thread_search` of its Thread), a page at a time; `offset` pages on. */
  search?: string
  /** With pulls: the exact snapshot returned by agents_list, held for 30 minutes or until this host restarts. */
  snapshot?: string
  /** With pulls: the next record offset returned by the preceding page; with search, the hit to start at. Zero by default. */
  offset?: number
  /** With pulls: at most 20 PR facts and 16,000 UTF-8 bytes of JSON per page. */
  limit?: number
  maxChars?: number
  /** Exact stored report ID to inspect instead of the latest narration; reading never resolves it. */
  report?: string
  /** Page pending action-only reports after this exact report ID; reading never resolves them. */
  afterAction?: string
  /** Page outstanding report questions after this exact report ID; reading never resolves them. */
  afterAsk?: string
}
interface PendingReportQuestion {
  id: string
  question: string
  on: "lead" | "person"
  action?: string
}
/** A model-facing PR detail page. Report/transcript reads and the host's full Fin facts stay unchanged. */
export interface AgentsPullsReadResult {
  child: string
  name: string
  state: ChildState
  /** JSON array of the original ordered PR facts on this page, without truncation. */
  text: string
  pulls: { snapshot: string; offset: number; total: number; next?: number }
}
export type AgentsReadResult = {
  /** Why this is a saved reading instead of a reply from the Fin. */
  unconfirmed?: string
  child: string
  name: string
  state: ChildState
  text: string
  /** All requested evidence on a queued start. State says what is still missing. */
  requires?: FinRequirement[]
  pending?: { asks: PendingReportQuestion[]; more?: number; next?: string }
  actions?: ReportActionsPage
  /** Exact selected report follow-up, including a terminal disposition; inspection changes nothing. */
  followUp?: ReportAction
  truncated?: true
  /** A transcript's end is a tail: where the whole is. */
  whole?: string
  /** What to do next while it's at work (`AFTER_READ`), or that it repeats the last answer. */
  next?: string
  /** A repeat of the caller's last answer, unchanged (`PollAnswers`): seconds since it, `text` only saying so. */
  unchangedSince?: number
} | AgentRefused

export interface AgentsReportInput {
  status: ReportStatus
  /** Its first sentence is the line your parent's digest shows. */
  summary: string
  artifacts?: Artifact[]
  question?: string
  /** Exact IDs of your own report questions this report withdraws or replaces. Progress remains quiet. */
  supersedes?: string[]
  /** The answers the question offers; each a tap for the person. */
  options?: AskOption[]
  /** The option you recommend, by its place in `options`, from 0. */
  recommended?: number
  /** What whoever answers does, in one sentence. */
  action?: string
  /** Pair action with an immutable target/version for ordinary action-only follow-through. */
  followUp?: ReportActionTarget
  /** Who decides a done report's question: `apex` (absent) or `person`. */
  decides?: "apex" | "person"
  /** What it waits on outside its tree, with a question it asks. */
  waitingOn?: WaitingOn[]
  /** Work this hands to another Fin of your Apex, by its name or Thread: a progress report with it wakes your Apex to pass it on. */
  handoff?: { to: string }
  /** Your Apex's messages this report answers, by the request ID its reminder names: a progress report with it wakes your Apex. */
  answers?: string[]
  /** One line the lead's other Fins need, kept in its shared notes. */
  note?: string
  /** A repeat with the same key is the same report. */
  clientKey: string
}
/** An automatic subscription receipt, distinct from a report merely recording what it waits on. */
export interface WaitSubscription {
  wait: WaitingOn
  state: "registered" | "claimed" | "unsupported" | "unavailable" | "inactive"
  why?: string
}
export type AgentsReportResult = { id: string; questionRef?: string; deduped?: true; /** The wait this Fin armed before its result, which the result ended: arm it again to keep it. */ waitEnded?: string; delivered: "notice" | "none"; followUp?: ReportAction; subscriptions?: WaitSubscription[]; superseded?: string[]; /** Host-owned audit: repo-relative files edited outside declared `touches` when reporting `done`. */ outsideTouches?: string[] } | AgentRefused

/** Silent exact disposition; this never sends a reply, wakes a Fin, or grants approval. */
export interface AgentsSettleInput {
  to: string
  report: string
  version: number
  target: ReportActionTarget
  disposition: ReportDisposition
  /** Stable across harness continuation/restart; reusing it with different inputs is a conflict. */
  clientKey: string
}
/** `landing`: for `land`, what Mako does from here and when the lead hears. */
export type AgentsSettleResult = { action: ReportAction; deduped?: true; landing?: string } | AgentRefused

export interface AgentsSendInput {
  /** Your own Fin's name or Thread ID; another Fin of your lead by its name; an Apex as `apex:<name, handle or Thread ID>`; or another top-level Thread as `thread:<handle>` (`apex:` still takes one too). */
  to: string
  /** Pass on the person's message this turn answers, word for word, as theirs: the host fills it in, so the call stays short. */
  forward?: boolean
  /** The sender's own words: with `forward`, what it adds beneath the person's; without, the whole message. */
  text?: string
  /** For a working Fin; `queue` when absent. */
  deliver?: FinDeliver
  /** To another Apex: what this message is. `ask` (the default) wants an answer; `handoff` gives it work that's its own; `fyi` wakes nobody. */
  kind?: "ask" | "handoff" | "fyi"
  /** The message ID this answers, from its header: an answer, sent after the turn that should have carried it. */
  re?: string
  /** A handoff's task reference, as it was given (`github:org/app#412`, `automation:<id>:<occurrence>`). */
  task?: string
  /** An ask's deadline: an ISO time, or a span from now like `2h` or `30m`. */
  by?: string
  /** Why another Apex's running turn must hear this now (`deliver: steer`). */
  why?: string
  /** An informational message: no automatic completion reply; explicit reports, questions and failures still report. */
  reply?: "none"
  /** A question it owes an answer to, not only a result: progress settles it only when it names it in `answers`. */
  expects?: "answer"
  /** Threads this message refers to, each attached as a person's chip attaches one. */
  context?: AgentContextInput[]
  /** To a Fin: one line every Fin of the same lead should have, kept in its shared notes. */
  note?: string
  /** From a lead's device alone: the Fin of its whose words these are (`Agents.reachPeer`). */
  peer?: string
  /** Only the lead host supplies the lines eligible for this placed Fin. */
  news?: { at: number; line: string }[]
  /** Files on this computer that go with the message, by path. */
  files?: string[]
  /** From a lead's device alone: those files' bytes, for a Fin that has none of its paths. */
  carried?: CarriedFile[]
  /** A repeat with the same key is the same message. */
  clientKey: string
}
export interface AgentsSent {
  /** Between hosts only. Identities from the offered window previously taken on the receiving host. */
  heardNews?: string[]
  /** How this local message reached its Fin. A fresh session carries the existing Thread's transcript. */
  continuity?: "reuse" | "reopen" | "fresh" | "pending" | "uncertain"
  child: string
  name: string
  /** The request the message is in the Fin's conversation: a redirect names it. */
  request: string
  /**
   * It started the Fin's next turn (an idle or finished Fin: the same Thread, its next turn), joined its running turn,
   * waits for that turn to end, or started the next after Mako stopped it.
   */
  delivery: FinDelivery
  /** When the Fin hears it, as its own harness takes a message: one sentence the sender reads. */
  hears: string
  /**
   * The Fin's open questions this message closes once it takes it, by report ID: it goes on from this message, so
   * they leave the person's Needs you (`AskAside`). agents_answer with one's `ask` still answers it, as a message.
   */
  closes?: string[]
  deduped?: true
}
export type AgentsSendResult = AgentsSent | AgentRefused

export interface AgentsAnswerInput {
  /** The Fin's name or Thread ID. */
  to: string
  /** Exact ask/report ID. Required when the Fin has several pending report questions. */
  ask?: string
  /** Your answer: one of its options, by its label, or your own words. Use allow alone for a yes or no. */
  answer?: string
  /** For an approval its harness asks: true allows it once, false refuses it. */
  allow?: boolean
  /** Leave the question to the person: it reaches them on every device, with its options. */
  person?: boolean
  /** A repeat with the same key is the same answer. */
  clientKey: string
}
export const ANSWER_FIELDS = "Use exactly one of answer (nonblank text), allow (true or false), or person: true."

export function validDecision(input: Pick<AgentsAnswerInput, "answer" | "allow" | "person">): boolean {
  return [input.answer, input.allow, input.person].filter(value => value !== undefined).length === 1 &&
    (!!input.answer?.trim() || input.allow === true || input.allow === false || input.person === true)
}

export interface AgentsAnswered {
  child: string
  name: string
  /** What it answered: a question in its report, its harness's question or approval; `person` when it was left to them. */
  answered: FinAsk["kind"] | "person"
  /** Exact obligation this receipt answers or hands off. */
  ask?: string
  /** How a report's answer reached it, as a message does. */
  delivery?: FinDelivery
  deduped?: true
}
export type AgentsAnswerResult = AgentsAnswered | AgentRefused

export interface AgentsStopInput {
  /** The Fin's name or Thread ID, or `all` for every Fin of the caller. */
  child: string
  reason?: string
}
/**
 * `pending`: Fins placed on a device that couldn't be reached, whose start's outcome isn't known. Each stop is kept
 * and sent once its device answers; until then nothing says it stopped.
 */
export type AgentsStopResult = { stopped: string[]; pending?: { name: string; why: string }[] } | AgentRefused

export interface AgentsWaitInput {
  /** Names or Thread IDs; absent: every Fin of the caller. */
  children?: string[]
  /** At most `WAIT_LIMIT_MS`. */
  timeoutMs?: number
  /** The cursor a previous wait returned; reports after it count. */
  after?: number
}
export type AgentsWaitResult = { reports: { child: string; name: string; status: ReportStatus; line: string; at: number }[]; cursor: number; timedOut: boolean; next?: string; unchangedSince?: number } | AgentRefused

/**
 * `agents_status`: how an Apex's work stands in one read, from what the host holds in memory (never a journal or a
 * transcript, never a provider's usage read): its Fins by where each stands and why the queued ones wait, its tree's
 * room, what the Shiver spent by model and billing route, how much each harness it runs on has left before it runs out,
 * and how full its own context is. Compact by default: only the Fins that aren't idle or done are named.
 */
export interface AgentsStatusInput {
  /** Every Fin named, each with what it spent, its model in full and its pull requests' links. */
  detail?: boolean
}

/**
 * Why a Fin isn't at work: its place's room (`slot`), its harness's usage limit to reset
 * (`limit`), its device to answer (`device`), Fins it starts after (`after`), or a start held for its Apex to decide
 * (`held`: one it was to start after failed, its start was refused, or its Apex was stopped).
 */
export const STATUS_WAITS = ["slot", "limit", "device", "after", "held"] as const
export type StatusWait = (typeof STATUS_WAITS)[number]

/** One Fin as `agents_status` names it. */
export interface StatusFin {
  name: string
  /**
   * Where it stands, as every surface groups it (`childGroup`), except that a Fin waiting out its harness's usage limit
   * is `queued` here. A cached claim of work the cloud could not confirm counts separately, and so does a cloud Fin
   * last known working whose machine is asleep (`asleep`).
   */
  state: ChildGroup | "unconfirmed" | "asleep"
  /** A queued one's reason (`StatusWait`), and what it waits on, asks or failed with, in words. */
  wait?: StatusWait
  why?: string
  /** Its harness and model: "Claude · Opus 5.5 · High". */
  on: string
  /** `device:<name>` or `cloud`; absent: this device. */
  where?: string
  /** Since it started: "40m". */
  age: string
  /** Working with nothing to show for this long (`QuietWatch`). */
  quiet?: string
  /** Its last report's status and line, and how long ago. */
  report?: string
  /** Its open pull requests: "#412", "acme/app#12 draft"; with `detail`, each one's link. */
  prs?: string[]
  /** With `detail`: what its Thread spent here, in USD at API prices, and its tokens. */
  usd?: number
  tokens?: number
}

/** What the Shiver (the Apex and every Fin under it) spent of one model on one billing route. */
export interface StatusModelSpend {
  model: string
  harness: string
  route: BillingRoute
  /** At API prices: the harness's own cost, else Mako's estimate. */
  usd: number
  tokens: number
  /** Turns of it with tokens and no price: `usd` is a floor. */
  unpriced?: number
  /** What the harness billed in units of its own (Devin's credits, ACUs), which `usd` leaves out: no dollar price is known for them. */
  billed?: BilledUnits
}

/** What the Shiver spent grouped by Fin role (`lead`, `researcher`, `worker`, `reviewer`, `verifier`, or `apex`). */
export interface StatusRoleSpend {
  role: ChildRole | "apex"
  usd: number
  tokens: number
  fins: number
}

interface StatusSpend {
  usd: number
  models: StatusModelSpend[]
  /** The same spend by the role each Thread started with: what the person's rules for roles cost. */
  byRole?: StatusRoleSpend[]
  /** The Shiver's Threads whose spend this host holds, and those it doesn't: placed on another device, or never measured here. */
  threads: number
  unread?: number
  /** That a figure is at API prices, never a bill (`STATUS_SPEND_BASIS`). */
  basis: string
}
export const STATUS_SPEND_BASIS = "At API prices; a subscription is billed by its plan, an API key by the token. `billed` is what a harness billed in its own unit (Devin's credits), outside `usd`."

/** One part of a Thread's spend: in USD at API prices, its tokens, and what its harness billed in a unit of its own. */
export interface SpendFigure {
  usd: number
  tokens: number
  /** Some of `usd` is Mako's estimate from list prices, where the harness said no cost: shown with "≈". */
  estimated?: true
  /** Turns with tokens and no price: `usd` is a floor. */
  unpriced?: number
  billed?: BilledUnits
}

/**
 * What a Thread and every Fin under it spent, for the composer meter's popover (`mako:agents-thread-spend`): the same
 * figures `agents_status` sums for a Shiver, from what memory holds and never a journal read in for it.
 */
export interface ThreadSpend extends SpendFigure {
  /** The Thread's own conversations. */
  own: SpendFigure
  /** Each of its Fins with the Fins under it (`under` of them counted), most spent first. */
  fins: (SpendFigure & { name: string; under: number })[]
  /** Everything, by model, most spent first; `estimated` where Mako priced some of it. */
  models: (StatusModelSpend & { estimated?: true })[]
  /** Fins this host doesn't hold the spend of: placed elsewhere, or out of memory with no total of their harness's. */
  unread: number
}

/** How much a harness the Shiver runs on has left, as the last reading Mako holds of its account says. */
export interface StatusHarness {
  harness: string
  account?: string
  route: BillingRoute
  /** Percent left of the window that runs out first, its length and scope ("5h", "7d Opus"), and when it resets. */
  left?: number
  window?: string
  resets?: string
  /** At its limit now. */
  out?: true
  /** How old the reading is; absent: none was taken on this host yet. */
  read?: string
  /** This tree's Fins at work on it. */
  working: number
}

/**
 * The harnesses here a cloud machine runs (`runs`) and those it doesn't (`not`), from each harness's declaration
 * (`HarnessDefinition.cloud`): only one in `runs` can be placed in the cloud.
 */
interface CloudHarnessStanding {
  runs: string[]
  not?: string[]
}

export interface AgentsStatus {
  /** Fins by where each stands: `rollup`'s counts, with a Fin waiting out a usage limit counted queued. */
  fins: Rollup & { unconfirmed?: number; asleep?: number }
  /** Pending follow-ups of your Fins or entrusted to you. Use the oldest one's read arguments in your own scope. */
  actions?: {
    total: number
    oldest: Pick<ReportAction, "report" | "owner" | "version"> & {
      agents_read: { child: string; report: string } | { child: string; view: "actions" }
    }
  }
  /** Why the queued ones wait, by reason. */
  waits?: Partial<Record<StatusWait, number>>
  /**
   * Fins at work, each counted once by one rule (`DeviceRoom`): a turn of it runs now. `tree`: every Fin under the
   * caller at any depth and place, and `waiting`, those shown working with no turn running
   * (on their own Fins, a wait, a command they left running), which hold no place. `here`: every Thread's Fins at work
   * on this device, of how many it runs at once. `fins` above counts only the caller's own Fins, by state. And once
   * Fins may start in the cloud, the account's machines running of how many its plan and spend ceiling allow.
   */
  room: { tree: { running: number; waiting?: number }; here?: DeviceRoom; machines?: { running: number; of: number }; cloud?: CloudHarnessStanding }
  /** The Fins named: compact names those that need someone, work, wait or failed; `detail`, every one. */
  list: StatusFin[]
  /** Fins left out of `list`: idle and done ones, and past `STATUS_LISTED`. */
  more?: number
  spend: StatusSpend
  harnesses: StatusHarness[]
  /** This Apex's own context: its tokens, and where its harness compacts with the percent left before then, once Mako has seen it. */
  context?: { used: number; compactsAt?: number; left?: number }
  next?: string
}
export type AgentsStatusResult = AgentsStatus | AgentRefused

/** The most Fins a compact status names; the rest are counted in `more`. */
export const STATUS_LISTED = 12

/** The same Thread goes on on another harness: one Fin, or `all` of the caller's. */
export interface AgentsMoveInput {
  /** Its name or Thread ID; absent with `all`. */
  child?: string
  /** Every Fin of the caller's that isn't at work; what can't move is listed under `left`. */
  all?: boolean
  harness: string
  account?: string
  model?: string
  reasoning?: string
  fast?: boolean
  /** The caller's own key for this move: a repeat with it is the same move. */
  clientKey: string
}
export interface AgentMoved {
  child: string
  name: string
  /** What it was on; the same as `harness` when it was already there. */
  from: string
  harness: string
  /** `moved`: it's there. `moving`: it's on its way, and a failure reports to you. `here`: it was there already. */
  state: "moved" | "moving" | "here"
  /** Its model, reasoning and fast lane in words. */
  runsOn?: string
  note?: string
  /** One sentence: what it does now. */
  hears: string
}
export interface AgentNotMoved {
  name: string
  refused: AgentRefused["refused"]
  why: string
}
export interface AgentsMoved {
  moved: AgentMoved[]
  /** With `all`: the Fins that stayed where they are, and why. */
  left?: AgentNotMoved[]
  deduped?: true
}
export type AgentsMoveResult = AgentsMoved | AgentRefused

export interface AgentOperations {
  start(caller: AgentCaller, input: AgentsStartInput): Promise<AgentsStartResult>
  move(caller: AgentCaller, input: AgentsMoveInput): Promise<AgentsMoveResult>
  link(caller: AgentCaller, input: AgentsLinkInput): Promise<AgentsLinkResult>
  list(caller: AgentCaller, input: AgentsListInput): Promise<AgentsListResult>
  read(caller: AgentCaller, input: AgentsReadInput): Promise<AgentsReadResult>
  report(caller: AgentCaller, input: AgentsReportInput): Promise<AgentsReportResult>
  send(caller: AgentCaller, input: AgentsSendInput): Promise<AgentsSendResult>
  answer(caller: AgentCaller, input: AgentsAnswerInput): Promise<AgentsAnswerResult>
  settle(caller: AgentCaller, input: AgentsSettleInput): Promise<AgentsSettleResult>
  stop(caller: AgentCaller, input: AgentsStopInput): Promise<AgentsStopResult>
  wait(caller: AgentCaller, input: AgentsWaitInput): Promise<AgentsWaitResult>
  status(caller: AgentCaller, input: AgentsStatusInput): Promise<AgentsStatusResult>
}
export type AgentVerb = keyof AgentOperations

/**
 * What one host answers another about Fins placed across devices, each a host call of its own that no door shows an
 * agent: what it offers as a place, a start for an Apex elsewhere, and a placed Fin's notice for its Apex's device.
 */
export interface PlacementOperations {
  capabilities(): AgentsCapabilities
  place(input: AgentsPlaceInput): Promise<AgentsPlaced | AgentRefused>
  /**
   * A placement admitted under the account this device is signed in to now, as its call arrives and before its grant is
   * checked, which can wait on the person: the place it returns starts the Fin under that account alone.
   */
  placing(): (input: AgentsPlaceInput) => Promise<AgentsPlaced | AgentRefused>
  /** `account`: the Thread the account itself acts on in this call, when the call is its own delivery (`accountCall`). */
  notice(input: AgentsNoticeCall, account?: string): Promise<AgentsNoticed>
  /** A message from another host's Apex the account delivers (`mako:apex-mail`); `account` as `notice`'s. */
  mail(input: ApexMailCall, account?: string): Promise<ApexMailAcked>
  /** An Apex in the cloud's operation on a Fin it placed here, relayed by the account (`mako:apex-fin-call`); `account` as `notice`'s. */
  relayed(call: ApexFinRelayed, account?: string): Promise<object>
  /** A cloud Apex's call on a Fin it placed on this cloud machine, relayed by the account (`mako:apex-cloud-fin-call`). */
  relayedCloud(call: ApexCloudFinRelayed, account?: string): Promise<object>
  cancel(input: AgentsCancelInput): Promise<AgentsCancelled>
}

/** What the MCP door shows the model of one operation. */
interface AgentToolProjection {
  name: `agents_${AgentVerb}`
  description: string
  /** One line per input, for the model; the shape itself is the host call's. */
  fields: Readonly<Record<string, string>>
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

export interface AgentToolDefinition {
  verb: AgentVerb
  channel: `mako:agents-${AgentVerb}`
  replay: HostCallReplay
  /** Inputs the door fills in; the MCP schema leaves them out. */
  filled: readonly (keyof AgentToolFilled)[]
  mcp: AgentToolProjection
  /** Values a field still takes, as from older builds' agents, each to the value it means: accepted, never advertised. */
  aliases?: Readonly<Record<string, Readonly<Record<string, string>>>>
}

/**
 * `agents_list`'s `scope: crew`, as builds before the Shiver named it: briefs and agents of those builds still send it,
 * so the host takes it as `shiver` (wire compatibility; the MCP schema leaves it out).
 */
export const LEGACY_SHIVER_SCOPE = "crew"

/** What a door knows of its caller and fills in for it. */
export interface AgentToolFilled {
  /** The folder the caller works in: a start's, unless it names one. */
  cwd?: string
  /** Whose words a message passed between devices is: no door knows one either. */
  peer?: string
  /** Only the lead host supplies the lines eligible for this placed Fin. */
  news?: { at: number; line: string }[]
  /** Files between devices: Mako reads them from the paths an agent names. */
  carried?: CarriedFile[]
  /** Mako's own reason for a place it chose (`DoorFilled.placedBecause`): no door knows one, so the model's schema leaves it out. */
  placedBecause?: string
}

/**
 * Beside it, the proof that the process was started for that Session (`SessionProofs`): a command sends it in
 * `SESSION_PROOF_HEADER`, and a call that names a Session without it is unverified. Never logged, never shown.
 */
export const SESSION_PROOF_VARIABLE = "MAKO_SESSION_PROOF"

/**
 * The longest a wait (`agents_wait`, a `wait` start) holds a call on any door:
 * half the 60 s after which Cursor's MCP client, and any client left at the
 * MCP default, ends a tool call, so the start's own launch fits too. A longer
 * one would hold the caller's turn open with nothing to show; past it, the
 * result wakes the caller instead.
 */
export const WAIT_LIMIT_MS = 30_000
const WAIT_WORDS = `${WAIT_LIMIT_MS / 1000} seconds`

/** What a background spawn's answer tells its caller to do next. */
export const AFTER_START = "End your turn after starting your Fins. Reports wake you. Never poll."

/** What a start's answer tells its caller to do next: by how it asked to hear back, and how a wait's window ended. */
export function afterStart(wake: WakeOn, waited?: StartWaited): string {
  if (waited?.outcome === "result" && waited.report.status === "done" && waited.report.question)
    return waited.report.decides === "person"
      ? "It finished, and leaves a decision that is the person's: they answer it from their Inbox. Go on with its result."
      : "It finished, and leaves the decision its report asks: answer it with agents_answer, or leave it to the person with agents_answer person: true."
  if (waited?.outcome === "result" && waited.report.unfinished) return "It ended without a result. Use agents_send to continue the work or take its reply as the result."
  if (waited?.outcome === "result") return "It finished: its report is above. Go on with it."
  if (waited?.outcome === "pending") return "It's still working. End your turn now: its result starts your next turn. Don't wait or poll."
  if (waited?.outcome === "question")
    return waited.answers === "you"
      ? "It needs a decision from you: answer it with agents_answer, or leave it to the person with agents_answer person: true. Its result starts a turn of yours once it finishes."
      : "It asks the person, who answers it in its Thread. End your turn: its result starts your next turn."
  if (wake === "finish") return "End your turn after starting your Fins. Results wake you. Questions go to the person. Never poll."
  if (wake === "never") return "Nothing it reports wakes you, and its questions go to the person: read it with agents_read when you need it."
  return AFTER_START
}

/**
 * The paragraph the `mako` server's instructions carry on every harness, with
 * the roles' words from `APEX_WORD` and `FIN_WORD`. The routing workstream
 * proposes changes to it; it's written here once. What agents most often got
 * wrong comes first, since Grok cuts server instructions at about 2,047
 * characters: a Fin's report, then work in parallel through `agents_start`,
 * then ending the turn to be woken. The follow-up rule for a Fin's reports is
 * in its brief and `agents_report`.
 */
export const ORCHESTRATION_INSTRUCTIONS = [
  `agents_*: Threads this Thread starts are its ${FIN_WORD}s, and it leads them.`,
  `If you're a ${FIN_WORD}, call \`agents_report\` when you finish, are blocked, or need a decision; finished work that leaves a decision is done with its question, options and \`decides\`. Ready for review, or waiting on your lead or the person, is done with an \`action\`, never progress: a turn ending on progress nothing will wake tells your lead it ended unfinished.`,
  "Parallel, background, cross-harness or remote work goes through `agents_start`, not your harness's own subagent tools, which are off in Mako, nor an agent CLI with nohup, which can't report or ask; behind a tool search, search for it. Separate pieces of work start in one turn, one Fin each; nothing under 15 minutes, and one feature or bug is one Fin, or yours.",
  `After background starts, end your turn unless wake is never. For a result you need now use \`mode: "wait"\`. Follow next.`,
  "For a PR call `wait`, never gh --watch (a Fin may report progress with `waitingOn` instead). End your turn if armed. If you poll gh yourself: at most once a minute per repository; after a 403/429 stop all GitHub calls until Retry-After.",
  `The person writes to this Thread: a message for a ${FIN_WORD} goes there with \`agents_send\` (\`forward: true\`) as your first call, then end your turn. Answer a ${FIN_WORD}'s question with \`agents_answer\` within your access, or \`person: true\` when it's theirs.`,
  `A ${FIN_WORD} whose harness runs out or should change moves with \`agents_move\`; never start a new one to take over.`,
  `The person's Apexes own areas (\`agents_list\` \`scope: apexes\`, which wakes nobody): read it before editing shared files or branches, and if this work is one's, say so and offer to send it. Message one only when the person asked or it alone can give or decide what you need: one message with everything, never for status or thanks.`,
  `Before planning more ${FIN_WORD}s, and when asked how the work is going, call \`agents_status\`: your ${FIN_WORD}s by state, spend, and each harness's room.`,
].join(" ")

/** A Fin as the front door's note shows it to its Apex: typed facts the host already holds, never its transcript. */
export interface FrontDoorChild {
  name: string
  /** Its harness's name, as the person reads it. */
  harness: string
  state: ChildState
  /** What it was asked, its first sentence. */
  topic: string
  branch?: string
  /** Its last report, as one line; `unfinished` when its turn ended without a result (`Report.unfinished`). */
  report?: { status: ReportStatus; unfinished?: true; line: string; at: number }
  /** The person's newest words to it directly: in its own Thread, or from its Apex's composer. */
  direct?: { line: string; at: number }
  /** Seconds since its last activity, while it isn't working (`idleFor`): the Shiver view carries it, the note doesn't. */
  idleFor?: number
  /** Its open pull requests (`finPullRequests`): the Shiver view carries them, the note doesn't. */
  openPRs?: FinPullRequest[]
  /** When its state, report, open questions or pull requests last changed, as the host saw them (`FinChanges`). */
  changedAt?: number
}

/** Fins the note lists by name; the rest are counted, and `agents_list` has them. */
export const FRONT_DOOR_LISTED = 16

/** Standing routing instructions; the live prompt sends them on the control note's reset-aware cadence. */
export const FRONT_DOOR_GUIDANCE = [
  "If the message names one of them, or corrects, reviews or checks what it did, or answers it, call agents_send {to, forward: true} first, adding only what it can't know, and end your turn. A working one takes it after its turn, unless it corrects its current work (deliver: steer).",
  "If it's for you, or about how they stand, answer from this list (agents_status adds spend and harness room). Do small work yourself. New work goes to a new one, also where it builds on what a finished one made: Mako hands that over.",
  "If it's an Apex's area (agents_list scope apexes says what each covers and doesn't), hand it to that Apex with agents_send to apex:<name> kind handoff, everything it needs in one message, and tell the person in one line, rather than doing it.",
] as const

/**
 * What an Apex hears before each message the person sends it (Mako's control
 * note, never shown as the person's words): its Fins as they stand, and how
 * to route the message. It's read from typed state, so routing costs no read
 * of any transcript and no tool call before the one that sends it on.
 */
export function frontDoorNote(fins: readonly FrontDoorChild[], now: number, includeGuidance = true, seenAt?: number): string[] {
  if (!fins.length) return []
  // Since the last note (`seenAt`), a Fin nothing changed for is named, not described again; one that waits on an
  // answer or a decision always is.
  const same = (fin: FrontDoorChild) => seenAt !== undefined && fin.changedAt !== undefined && fin.changedAt <= seenAt && routeOrder(fin.state) > 0
  const changed = fins.filter((fin) => !same(fin))
  const unchanged = fins.filter(same)
  const listed = [...changed].sort((a, b) => routeOrder(a.state) - routeOrder(b.state)).slice(0, FRONT_DOOR_LISTED)
  const more = changed.length - listed.length
  const named = unchanged.slice(0, FRONT_DOOR_LISTED).map((fin) => `fin:${fin.name} (${fin.state.kind === "ended" ? fin.state.outcome : fin.state.kind})`)
  return [
    `You lead these ${FIN_WORD}s: the person writes to you, and you decide who handles it. Your ${FIN_WORD}s now:`,
    ...listed.map((fin) => frontDoorLine(fin, now)),
    ...(more > 0 ? [`… and ${more} more (agents_list).`] : []),
    ...(unchanged.length ? [`Unchanged since the last note (${ago(seenAt!, now)}): ${named.join(", ")}${unchanged.length > named.length ? ` and ${unchanged.length - named.length} more` : ""} (agents_list has each).`] : []),
    ...(includeGuidance ? FRONT_DOOR_GUIDANCE : []),
  ]
}

/** What a Thread hears once near its harness's next compaction (`left` tokens before it), and after one (`contextNote`). */
export function contextLine(left?: number): string {
  const head = left === undefined ? "Your harness just compacted your context: what you worked out before it is now a summary." : `Your harness compacts your context in about ${Math.max(1, Math.round(left / 1000))}k tokens.`
  return `${head} Give new work that stands alone to a ${FIN_WORD}, with what's decided in its brief.`
}

function frontDoorLine(fin: FrontDoorChild, now: number): string {
  const parts = [`- fin:${fin.name} · ${fin.harness} · ${stateWords(fin.state, fin.report, now)}`, `asked: ${fin.topic}`]
  if (fin.branch) parts.push(`branch ${fin.branch}`)
  if (fin.report && fin.state.kind !== "ended") parts.push(`last report (${fin.report.status}, ${ago(fin.report.at, now)}): ${fin.report.line}`)
  if (fin.direct) parts.push(`the person wrote to it directly ${ago(fin.direct.at, now)}: "${fin.direct.line}"`)
  return parts.join(" · ")
}

function stateWords(state: ChildState, report: FrontDoorChild["report"], now: number): string {
  const words = askedWords(state, report, now)
  const waiting = (state.kind === "blocked" || state.kind === "ended") && waitingWords(state.waitingOn)
  return waiting ? `${words} · ${waiting}` : words
}

function askedWords(state: ChildState, report: FrontDoorChild["report"], now: number): string {
  switch (state.kind) {
    case "working":
      return `working${state.phase ?? state.step ? `: ${state.phase ?? state.step}` : ""}`
    case "starting":
      return "starting"
    case "queued":
      return state.refused ? `not started: ${state.refused.replace(/^It didn't start: /, "")}` : state.held ? `not started: ${state.held} didn't finish` : state.evidence ? state.evidence : state.after?.length ? `starts after ${state.after.join(", ")}` : `queued, ${state.ahead} ahead`
    case "idle":
      return state.waitingOn?.length ? waitingStateWords(state.waitingOn, state.since, now) : "idle"
    case "blocked":
      return `waits on ${state.on === "lead" ? "you (agents_answer)" : "the person"}: ${state.question}`
    case "ended":
      if (state.decision) return decisionWords(state.decision)
      return `${state.outcome === "failed" && state.unfinished ? UNFINISHED_WORDS : state.outcome}${report ? ` ${ago(report.at, now)}: ${report.line}` : state.reason ? `: ${state.reason}` : ""}`
  }
}

/** What waits first, a finished Fin's open decision too, then live work, then what's finished: what a message is most likely for comes first. */
function routeOrder(state: ChildState): number {
  return state.kind === "blocked" || (state.kind === "ended" && state.decision) ? 0 : state.kind === "working" || state.kind === "starting" ? 1 : state.kind === "queued" || state.kind === "idle" ? 2 : 3
}

export function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`
}

const START = [
  `Start a ${FIN_WORD}, an agent the person can steer, for long, independent or reading-heavy work, or a requested agent, subagent, harness or model.`,
  `Omit place for automatic placement, which may run elsewhere. Pin execution with place: "here" for this host, "device:<name>" for a named device or "cloud" for cloud. Honor the requested destination, harness, model and reasoning. For a model alone choose its maker's harness.`,
  `Give a self-contained brief, paths to edit in touches, and parallel writers separate workspace branches. To choose a local ${FIN_WORD}'s starting point, pair workspace.base with workspace.branch. Existing branches keep their tips. Quick questions and small changes are yours unless asked to delegate.`,
  `End your turn after background starts unless wake is never. Use mode wait only when you need the result now. Continue on an inline result. Still pending after ${WAIT_WORDS}: end your turn. Never poll.`,
  `Start pieces worth 15+ minutes each in one turn. Link dependencies with after, merge in order and check the whole. One feature or shared file gets one ${FIN_WORD}; new work, also what builds on it, a new one.`,
  `Never duplicate its work or run an agent CLI instead. Use agents_move to change its harness, thread_move for this Thread.`,
  APEX_QUIET,
].join(" ")

/**
 * What a Thread is in its tree, for the `agents_*` tools its `mako` server lists: a top-level Thread with no Fins
 * (`thread`), one that leads Fins (`lead`), a Fin (`fin`), or a Fin with Fins of its own, started as a lead or since
 * (`fin-lead`). Read as the server is built for a launch; a harness lists tools once and Mako never says the list
 * changed, so a role's tools hold for the whole launch, however its Thread changes meanwhile.
 */
export const AGENT_TOOL_ROLES = ["thread", "lead", "fin", "fin-lead"] as const
export type AgentToolRole = (typeof AGENT_TOOL_ROLES)[number]

/**
 * The verbs a role's listing leaves out: only one the host would refuse it for the rest of the launch. A top-level
 * Thread has nobody above it, so it never reports. Nothing else goes, since a Thread's own start or link can make it a
 * lead mid-launch: a Thread that starts its first Fin then settles, and a Fin that does answers, links, moves and
 * settles, with the tools listed when it launched. The `mako agents` command and `mako mcp` keep every verb.
 */
export const ROLE_HIDES = {
  thread: ["report"],
  lead: ["report"],
  fin: [],
  "fin-lead": [],
} as const satisfies Record<AgentToolRole, readonly AgentVerb[]>

export const AGENT_TOOLS: readonly AgentToolDefinition[] = [
  {
    verb: "start",
    channel: "mako:agents-start",
    replay: "replay",
    filled: ["cwd", "placedBecause"],
    // Models read finish as "wake me when it finishes": their Fins' questions went to the person, and they never heard.
    aliases: { wake: { finish: "finish" } },
    mcp: {
      name: "agents_start",
      description: START,
      fields: {
        brief: `objective (what and why, where things stand, inputs by path and lines, which ${FIN_WORD} owns what it meets), doneWhen (the checks that say it's done), boundaries (what not to touch, the person's standing rules), output (what its report carries), packet (goal, decisions, rejected alternatives, patterns, sourceRef: inherited by its own ${FIN_WORD}s). Name files, commits and Threads, don't paste them. Mako adds the person's message, your other ${FIN_WORD}s and the shared notes.`,
        name: `Short, unique among your ${FIN_WORD}s.`,
        harness: "A harness id: claude, codex, cursor, grok, opencode, devin or antigravity. Absent: yours. One at its limit is refused, naming what has room.",
        account: "Only when the person explicitly chose it. Exact account name on the destination harness. Never switch on a limit yourself.",
        model: "Only from the person's words or a rule, by id or name (\"opus 5.5\"). Absent: their default there.",
        reasoning: "Only a level the person said: low, medium, high, xhigh or max.",
        rule: "The number of the person's rule in Mako's note that fits; then leave harness, model, reasoning and fast out unless the person named them.",
        fast: "Only when the person asked: true for the fast lane.",
        access: "plan, chat, ask, edits, auto, full or deny, at most yours (the default).",
        place: "Omit for automatic placement. Pin with here (this host), device:<name> (named device) or cloud (requires a harness in agents_status room.cloud). Check the destination in the answer.",
        workspace: "Its own worktree on branch, made from base if new. Absent: your folder and branch, for reading or one writer. In the cloud: it starts at branch's pushed tip in each repository (push it first), or with no branch at base's, a pushed branch; absent, at your folder's committed, pushed source.",
        title: "A few words the person sees for it.",
        role: `worker (default), reviewer, verifier, researcher, or lead: a ${FIN_WORD} that starts its own.`,
        mode: "background (default): returns at once. wait: only when your next step needs its result. Never wait on work that can run while you do other things.",
        wake: "decisions (default): its result, a block or a question wakes you. never: its questions go to the person and only mode wait wakes you for its result.",
        timeoutMs: `For wait: at most ${WAIT_LIMIT_MS} (the default).`,
        requires: "Optional, all required. Each fin must be your existing local Fin and finish. decision uses an exact report ID, option label and by person (desk selection) or apex (agents_answer with ask and exact label). file matches ref and lowercase sha256 on one final file artifact. commit requires a full lowercase SHA in its final commit artifact. merge requires a github.com PR URL in its final artifacts and GitHub verification of the exact merged head. A mismatch stops this start. Use a new clientKey to retry.",
        after: `${FIN_WORD}s (at most ${AFTER_LIMIT}) that must finish first; if one fails, this doesn't start and you're woken.`,
        touches: `Repo-relative paths it will edit (at most ${TOUCHES_LIMIT}); a start that overlaps your working ${FIN_WORD}s' is refused with options.`,
        proceed: "Only after an overlap refusal: why these don't collide.",
        context: `As [{ thread }]: your ${FIN_WORD}s it goes on from, by name (Mako hands over their findings and branch), or other Threads by ref or ID.`,
        files: "Paths on this computer that go with the brief: screenshots, logs, a spec. Not to the cloud: commit those.",
        queue: "With no room it waits, then starts. false: refuse, naming where else.",
        clientKey: `Your key for this start. After a lost reply, agents_read with child start:<clientKey> before deciding.`,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
  },
  {
    verb: "link",
    channel: "mako:agents-link",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_link",
      description: `Link a shell agent Mako missed as a ${FIN_WORD} by harness and session ID. Include pid only while running. Link again if pid changes. Excludes this Thread and its ancestors.`,
      fields: { session: "Its harness's ID for its session.", harness: "Its harness.", pid: "Its process, while it runs.", name: `A short name for it: its name and title as a ${FIN_WORD}.`, role: "What it is to this Thread." },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "list",
    channel: "mako:agents-list",
    replay: "read",
    filled: [],
    aliases: { scope: { [LEGACY_SHIVER_SCOPE]: "shiver" } },
    mcp: {
      name: "agents_list",
      description: [
        `List ${FIN_WORD}s, state, last step and report. Pass more alone for the next page. After the last page, reuse mark as since with the same scope for changes. Never poll.`,
        `Check scope apexes before shared work. A ${FIN_WORD} checks shiver for overlap. Unconfirmed means last known.`,
        "Every PR fact stays inline by default unless the list overflows. Set presentation to summary for a read object for agents_read view pulls. After expiry (at most 30 minutes) the original facts cannot be recovered.",
      ].join(" "),
      fields: {
        scope: `children (default): your ${FIN_WORD}s at work, waiting or needing a decision, and those that ended or went idle in the last day; what needs you is always listed, older ones counted in folded. all: every one. tree: adds every ${FIN_WORD} below them, folded the same way. shiver (from a ${FIN_WORD}): your ${SHIVER_WORD}: your lead (the Thread that started you) and the other ${FIN_WORD}s it started, what each was asked and last reported. apexes: the person's ${APEX_WORD}es on every device and in the cloud, each with what it handles (line, covers, not), where it runs, whether it's working, and what of yours it holds unread (held) or hasn't answered (owes). threads: this device's conversations, with the refs context and thread_read take.`,
        query: `With scope threads: words of a title, a Thread ID or a ${FIN_WORD}'s name.`,
        since: "The mark an earlier list answered: only the Fins that changed since (state, report, open questions or pull requests) are listed, the rest counted in unchanged. One waiting on you is always listed. A mark from another host or an earlier host life lists every Fin.",
        ended: `With children, tree or shiver: also list the ${FIN_WORD}s that ended or went idle over a day ago, which folded counts.`,
        presentation: "full (default): every PR fact inline. summary: counts and same-Session PR pages, lost at expiresAt or a host restart; a new list can't recover the original facts. Other scopes are always full.",
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "status",
    channel: "mako:agents-status",
    replay: "read",
    filled: [],
    mcp: {
      name: "agents_status",
      description: [
        `Check ${FIN_WORD} states, waits, ${SHIVER_WORD} spend, harness limits, cloud capacity and context left.`,
        `fins counts your own ${FIN_WORD}s by state; room counts ${FIN_WORD}s whose turn runs now: tree at any depth, here every Thread's on this device.`,
        "Inspect pending work, even after completion, with agents_read using actions.oldest.agents_read.",
        `Call before planning more ${FIN_WORD}s or answering status questions. Never poll.`,
      ].join(" "),
      fields: {
        detail: `true adds every ${FIN_WORD}, models, reports, PR links and spend by ${FIN_WORD} and role. Default names up to ${STATUS_LISTED} active or failed.`,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "move",
    channel: "mako:agents-move",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_move",
      description: `Switch a ${FIN_WORD} to another account, model or harness even after failure or a limit. Pass child for one or all: true for every ${FIN_WORD} that is not working. Keeps the Thread, checkout, reports and transcript. A stopped ${FIN_WORD} stays stopped. Use agents_send to resume.`,
      fields: {
        child: `The ${FIN_WORD}'s name or Thread ID.`,
        all: `true instead of child: every ${FIN_WORD} of yours that isn't at work.`,
        harness: "A harness id, as the harness tool's read lists them. One at its limit is refused with its reset.",
        account: "Only when the person explicitly chose it. Exact account name on the destination harness. Never switch on a limit yourself.",
        model: "Only when the person named one: a model the harness lists. Absent: what the person uses there.",
        reasoning: "Only when the person said one: a level the model takes.",
        fast: "Only when the person asked for it: true for the fast lane, false for the standard one.",
        clientKey: "Your key for this move: a repeat is the same move.",
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
  },
  {
    verb: "read",
    channel: "mako:agents-read",
    replay: "read",
    filled: [],
    mcp: {
      name: "agents_read",
      description: `For a source ${FIN_WORD}'s report and follow-ups, pass child and omit view. Use view actions only for actions delegated to you, with your exact Thread ID as child. Use outcome to skip later progress, transcript to read or search to find text across Sessions. For pulls pass the agents_list read object, then pulls.next as offset. Access is checked each page. Unconfirmed reads show parent records only. For saved use the original parent Session and exact child ID. No wake or answer.`,
      fields: { child: "Its name or Thread ID, or start:<clientKey> for a launch receipt from this Session. With view actions, your own exact Thread ID only, to page delegated custody without accessing source transcripts. PR details require the exact ID in the list's read object.", view: "report (default): its last report and pending follow-ups; outcome: its latest result (done, failed, blocked or needs-input) and how it stands, without later progress; transcript; saved for the parent’s own cloud Fin records and a passive account check; pulls with the list's snapshot; or actions for your own delegated custody.", search: "Words to find in its whole history, every Session and harness it ran on, as thread_search searches its Thread; leave view out, and use offset to page on.", snapshot: "With view pulls: explicit summary's same-Session snapshot, lost at expiresAt or host restart. Unavailable snapshots refuse; relisting gives current facts, not the original array.", offset: "With pulls: the preceding page's pulls.next; with search, the hit to start at, as its More line says. Zero by default.", limit: "With pulls: integer from 1 to 20, 20 by default; each page also fits 16000 UTF-8 bytes of JSON. Records are never cut; an array with an oversized fact stays inline in the list.", maxChars: "Report, transcript and saved text use at most this many characters (default 8000).", report: "Exact stored report ID to inspect instead of latest narration. Reading never resolves its question.", afterAction: "Page pending action-only follow-ups after this exact report ID, including an already resolved cursor. Reads never resolve them.", afterAsk: "Page pending report questions after this exact report ID. Reading does not answer them." },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "report",
    channel: "mako:agents-report",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_report",
      description: `Report to the Thread that started you. Put the outcome first. Routine progress wakes nobody. For early review while checks run, use progress with handoff.to naming a sibling reviewer, or waitingOn for a pull request until review. Both notify your lead. For a command use wait and end your turn. For completed work needing review use done with an action. For a decision use done with a question, options and decides. Route ${APEX_WORD} messages through your lead. ${REPORT_FOLLOW_UP_INSTRUCTIONS}`,
      fields: {
        status: "done, failed, blocked, needs-input or progress.",
        summary: "What happened, first sentence first; where to read more.",
        artifacts: "What it made, each by ref. On a file, sha256 is the exact lowercase digest of the delivered bytes.",
        question: "blocked or needs-input: the decision you need. done: the decision your work leaves (a merge, a pick), with options.",
        decides: "With a done question: apex (default: your lead) or person, who decides it. Only for a choice that changes the outcome (design, scope, ship or not). Never to ask permission: your access mode already decides what you may do.",
        handoff: "{to}: another Fin of your lead you hand work to. Progress with it, or fin:<name> in the summary, wakes your lead to pass it on; a bare mention doesn't.",
        answers: "Request IDs (as a reminder names them) of your lead's messages this answers. Any result settles them; progress with this wakes your lead.",
        waitingOn: "Only pull-request waits (ref owner/repo#412 or its URL, until checks, review or merge) wake you. person and other only record it: nothing watches them, nor Actions runs or main-commit CI. Check subscriptions in the result; one unsupported or unavailable needs an outside notification or an owner who verifies it.",
        options: "A decision's answers: each a label of a few words and what it does (detail); the person can tap one.",
        recommended: "The option you recommend, by its place in options, from 0.",
        followUp: "With a local done/failed action-only result: {ref,version} of the action's exact immutable target. It stays pending whatever is delivered, read or reported later; not for questions or progress.",
        action: "The exact next action; a local done/failed action-only result pairs it with followUp.",
        note: `One line your lead's other ${FIN_WORD}s need (a trap, a fact, where something is). Mako passes it on.`,
        clientKey: "Your key for this report: a repeat is the same report.",
        supersedes: "Exact IDs of your own report questions this withdraws or replaces, with why in summary. Nothing else settles them; progress stays quiet.",
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "settle",
    channel: "mako:agents-settle",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_settle",
      description: "Settle one exact follow-up from agents_read. For verified work use disposition {kind:\"resolve\",evidence}. Silent: no reply to the Fin, no wake. Nothing else settles it, not even a later report or success. You keep the final say even after a Fin you dispatched it to fails or stops. Questions and approvals use agents_answer.",
      fields: { to: "Your Fin's name or Thread ID.", report: "Exact follow-up report ID from agents_read.", version: "The action's current version, not its target's; a stale one is refused.", target: "The exact {ref,version} returned for this action; it can't be retargeted.", disposition: "A kind and that kind's fields only. Done and verified: {kind:\"resolve\",evidence} (resolve, not done or completed). {kind:\"dismiss\",reason}. {kind:\"reclaim\",reason}: pending under you again. {kind:\"defer\",reason,resume}: still pending. {kind:\"supersede\",report,reason}: the exact newer report of the same Fin whose own follow-up is still pending; otherwise resolve or dismiss. {kind:\"dispatch\"|\"handoff\",to,request}: request is the ID agents_send returned for the work you sent that Fin; pending under it. {kind:\"land\",method?}: on full access, Mako merges this action's pull request at exactly its head once its checks pass, with its base merged in first where that's needed, then resolves it; otherwise it comes back to you with why. Dispatch and handoff grant no permission or merge.", clientKey: "Your key for this: an exact retry returns the first result; changed inputs are refused." },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "answer",
    channel: "mako:agents-answer",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_answer",
      description: [
        `Answer a ${FIN_WORD} question at any access. Include ask for multiple pending questions.`,
        ANSWER_FIELDS,
        "Approvals require full access.",
        "Use person: true for their decisions. One you leave alone for a minute goes to the person too. A message with agents_send closes its questions instead, and the Fin is told.",
      ].join(" "),
      fields: {
        to: `The ${FIN_WORD}'s name (fin:<name>) or Thread ID.`,
        ask: "Exact ask/report ID from agents_read pending. Required when several report questions remain; the receipt names only this question. Completing the requested review/dispatch is separate.",
        answer: "One of its options by its label, or your own words.",
        allow: "For an approval: true allows it once, false refuses it.",
        person: "true: leave it to the person instead of answering.",
        clientKey: "Reuse only for the same Fin, ask and decision.",
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "send",
    channel: "mako:agents-send",
    replay: "replay",
    filled: ["peer", "carried", "news"],
    mcp: {
      name: "agents_send",
      description: [
        `Message a ${FIN_WORD} (fin:<name>), ${APEX_WORD} (apex:<name>) or named Thread (thread:<handle>).`,
        `For your ${FIN_WORD} pass text or forward: true for the person's message. A finished one takes only corrections, reviews and checks of its change. Use deliver to redirect current work. Another ${FIN_WORD} of your lead takes it as information, on any device.`,
        "Never ask it to rebase: Mako takes its base in when it must and sends it conflicts.",
        "For others choose kind. Send everything once, never again: it can wait for the device or turn.",
        `No status checks, thanks or replies to answers. Limit 3 per hour and 12 per day per ${APEX_WORD}, 3 ${APEX_WORD}es per task.`,
      ].join(" "),
      fields: {
        to: `fin:<name> or its Thread ID, apex:<name or handle>, thread:<handle>.`,
        forward: `true: pass on the person's message this turn answers, as their words (to a ${FIN_WORD}).`,
        text: `Your own words: beneath the person's with forward, else the whole message. To an ${APEX_WORD} or a thread:, at most 4,000 characters.`,
        deliver: `For a working ${FIN_WORD}: queue (default) after its turn, steer when it changes what it's doing now, interrupt when what it's running is wrong. For an ${APEX_WORD} or a thread:, queue, or steer with why.`,
        kind: `For an ${APEX_WORD} or named Thread, ask (default), a question only it can answer, whose answer wakes you once; handoff, work its description covers and yours doesn't, with everything it needs and the task's reference; fyi, news that changes its work, waking nobody.`,
        re: "The m:… ID of a message this answers later; your turn's reply answers by itself.",
        task: "handoff: the task's reference as you were given it (github:org/app#412, automation:…).",
        by: "ask: when you need the answer, an ISO time or a span such as 2h. Absent: within 4 hours.",
        why: `For steer to an ${APEX_WORD} or named Thread, say what in its current work breaks yours.`,
        reply: "none: needs no reply; failures and questions still reach you.",
        expects: `answer: you're waiting on the ${FIN_WORD}'s reply itself, not only a result; it's reminded once if it doesn't.`,
        context: "As [{ thread }]: Threads it refers to, by ref, ID or Fin's name.",
        files: "Paths on this computer that go with the message.",
        note: `One line for every ${FIN_WORD} of this work, later ones too: a rule or a decision. Mako tells them.`,
        clientKey: "Your key for this message: a repeat sends it once.",
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "stop",
    channel: "mako:agents-stop",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_stop",
      description: `Pause a ${FIN_WORD} and its processes by child name or ID, or use child "all". Offline stops stay pending until delivery. Resume with agents_send, or redirect immediately with its interrupt delivery.`,
      fields: { child: "Its name or Thread ID, or all.", reason: "Why, for its transcript and your digest." },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "wait",
    channel: "mako:agents-wait",
    replay: "read",
    filled: [],
    mcp: {
      name: "agents_wait",
      description: `Wait up to ${WAIT_WORDS} for an existing ${FIN_WORD} report due in seconds. For new work use agents_start mode wait. For longer waits use wait and end your turn.`,
      fields: { children: `Names or Thread IDs; all your ${FIN_WORD}s when absent.`, timeoutMs: `At most ${WAIT_LIMIT_MS}.`, after: "The cursor an earlier wait returned." },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
]

