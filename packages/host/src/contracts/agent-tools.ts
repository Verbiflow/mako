import { REPORT_FOLLOW_UP_INSTRUCTIONS } from "./report-actions.js"
import type { ReportAction, ReportActionTarget, ReportActionsPage, ReportDisposition } from "./report-actions.js"
import type { AccessTier } from "./access.js"
import { type AgentsCancelInput, type AgentsCancelled, type AgentsCapabilities, type AgentsNoticed, type AgentsNoticeCall, type ApexFinRelayed, type ApexMailAcked, type ApexMailCall, type AgentsPlaced, type AgentsPlaceInput, APEX_WORD, decisionWords, UNFINISHED_WORDS, FIN_WORD, SHIVER_WORD, waitingStateWords, waitingWords, type FinPullRequest, type WaitingOn, type AgentCaller, type AgentRefused, type Artifact, type Brief, type ChildOrigin, type ChildRole, type ChildState, type FinDeliver, type FinDelivery, type ReportStatus, type StartMode, type WakeOn } from "./agents.js"
import { APEX_QUIET, type ChildGroup, type Rollup } from "./children.js"
import type { BillingRoute } from "./account-usage.js"
import type { BilledUnits } from "./usage-ledger.js"
import type { HostCallReplay } from "./host-call-policy.js"
import { AFTER_LIMIT, type AskOption, type FinAsk } from "./native-agents.js"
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
  model?: string
  reasoning?: string
  /** True for the model's fast lane (or its harness's fast sibling of it), false for its standard one. */
  fast?: boolean
  /** The number of the person's rule this Fin follows (`finPolicyNote`): its harness and model unless the spawn names them. */
  rule?: number
  /** At most the caller's tier; absent means the caller's. */
  access?: AccessTier
  /** `here`, `device:<name>` or `cloud`, from what the person said; absent means where the caller runs. */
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
  /**
   * The repo-relative files or directories it will edit, at most `TOUCHES_LIMIT` of at most `TOUCH_CHARS` each: an
   * agent's start that overlaps what its other Fins at work touch or changed, or what it changed itself, is refused
   * (`overlap`). Absent for a Fin that only reads.
   */
  touches?: string[]
  /** Why a start that overlaps (`touches`) starts anyway, 1 to `PROCEED_CHARS` characters: kept on its edge and logged. */
  proceed?: string
  /** True: past the person's limit or the tree's running budget it waits for one to end instead of being refused. */
  queue?: boolean
  /** Threads its brief refers to, each attached to it as a person's chip attaches one: it reads them whole with thread_history. */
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
  tree: { running: number; started: number; startedHour?: number; of: { running: number; started: number; windowMs?: number; hourly?: number } }
  /** The person's Fins at work on this device, every tree's, and how many run on it at once: its capacity, or their own number. */
  atOnce?: { working: number; of: number }
  /** Set while this Mac is busy (`macLoad`): it starts anyway, and says so, so heavy work goes one at a time. */
  mac?: string
  /** A repeat of an earlier spawn: this is that spawn's Fin. */
  deduped?: true
  /** A `wait` start's outcome; a repeat of one answers its result again. */
  waited?: StartWaited
  /** What it runs on, in words, and the choice passed over for one its harness no longer lists, or its harness at its limit. */
  runsOn?: string
  note?: string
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
/** The conversations `agents_list` with `scope: threads` found, each by the ref `context` and `thread_history` take. */
export interface AgentsThreads {
  threads: { ref: string; title?: string; harness: string; updatedAt?: string }[]
}
export interface AgentStrip {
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
  /** Its last report, as one line. */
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
 * The person's Apexes (`agents_list` with `scope: apexes`), outside the caller's own tree: every deliberate Apex on
 * this host, on the person's other devices and in the cloud, each with what it handles (its description's line,
 * Covers and Not) and where it runs, and each top-level Thread here that leads a Fin still open (`apexes`); of the
 * rest here, those the person wrote in last, in a line each (`others`), and how many more there are (`more`), which
 * `agents_send` reaches by handle all the same. Typed facts the host holds, never a transcript, and reading them
 * never wakes or messages one.
 */
export interface AgentsApexes {
  apexes: OtherApex[]
  others?: OtherThread[]
  more?: number
}
/** A top-level Thread leading no open Fin, as `scope: apexes` lists it: `agents_send` takes it as `apex:<handle>`. */
export interface OtherThread {
  handle: string
  title?: string
  harness?: string
  working: boolean
  folder?: string
  branch?: string
}
export interface OtherApex {
  /** Its Thread, which `agents_send` takes as `apex:<thread>`. */
  thread: string
  /** Its handle (`threadHandle`), which `agents_send` takes as `apex:<handle>`: as many characters as name it alone here. */
  handle: string
  /** A deliberate Apex's name, which `agents_send` takes as `apex:<name>` too. */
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
export interface AgentPullsSummary {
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
  /** The Fin's name or Thread ID. */
  child: string
  /** `outcome`: its latest result (done, failed, blocked or needs-input) and how it stands, without later progress or a transcript. */
  view?: "report" | "outcome" | "transcript" | "pulls" | "actions"
  /** Words to find in its whole history, every harness it ran on (`thread_history`'s search of its Thread), a page at a time; `offset` pages on. */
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
export interface PendingReportQuestion {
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
  child: string
  name: string
  state: ChildState
  text: string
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
  /** A repeat with the same key is the same report. */
  clientKey: string
}
/** An automatic subscription receipt, distinct from a report merely recording what it waits on. */
export interface WaitSubscription {
  wait: WaitingOn
  state: "registered" | "claimed" | "unsupported" | "unavailable" | "inactive"
  why?: string
}
export type AgentsReportResult = { id: string; deduped?: true; /** The wait this Fin armed before its result, which the result ended: arm it again to keep it. */ waitEnded?: string; delivered: "notice" | "none"; followUp?: ReportAction; subscriptions?: WaitSubscription[]; superseded?: string[] } | AgentRefused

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
export type AgentsSettleResult = { action: ReportAction; deduped?: true } | AgentRefused

export interface AgentsSendInput {
  /** Your own Fin's name or Thread ID, or another of the person's top-level Threads as `apex:<handle, title or Thread ID>`. or another Fin of your own Apex by its name. */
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
  /** A repeat with the same key is the same message. */
  clientKey: string
}
export interface AgentsSent {
  child: string
  name: string
  /** The request the message is in the Fin's conversation: a redirect names it. */
  request: string
  /**
   * It started the Fin's next turn (an idle or finished Fin: the same Thread, a new task), joined its running turn,
   * waits for that turn to end, or started the next after Mako stopped it.
   */
  delivery: FinDelivery
  /** When the Fin hears it, as its own harness takes a message: one sentence the sender reads. */
  hears: string
  deduped?: true
}
export type AgentsSendResult = AgentsSent | AgentRefused

export interface AgentsAnswerInput {
  /** The Fin's name or Thread ID. */
  to: string
  /** Exact ask/report ID. Required when the Fin has several pending report questions. */
  ask?: string
  /** Your answer: one of its options, by its label, or your own words. For an approval, what you say with a refusal. */
  answer?: string
  /** For an approval its harness asks: true allows it once, false refuses it. */
  allow?: boolean
  /** Leave the question to the person: it reaches them on every device, with its options. */
  person?: boolean
  /** A repeat with the same key is the same answer. */
  clientKey: string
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
 * Why a Fin isn't at work: a place's room or its tree's running budget (`slot`), its harness's usage limit to reset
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
   * is `queued` here, since nothing of it runs until the reset.
   */
  state: ChildGroup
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

export interface StatusSpend {
  usd: number
  models: StatusModelSpend[]
  /** The Shiver's Threads whose spend this host holds, and those it doesn't: placed on another device, or never measured here. */
  threads: number
  unread?: number
  /** That a figure is at API prices, never a bill (`STATUS_SPEND_BASIS`). */
  basis: string
}
export const STATUS_SPEND_BASIS = "At API prices; a subscription is billed by its plan, an API key by the token. `billed` is what a harness billed in its own unit (Devin's credits), outside `usd`."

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

export interface AgentsStatus {
  /** Fins by where each stands: `rollup`'s counts, with a Fin waiting out a usage limit counted queued. */
  fins: Rollup
  /** Why the queued ones wait, by reason. */
  waits?: Partial<Record<StatusWait, number>>
  /**
   * This tree's Fins at work of its running budget, the person's Fins at work on this device of how many run at once,
   * and, once Fins may start in the cloud, the account's machines running of how many its plan and spend ceiling allow.
   */
  room: { tree: { running: number; of: number }; here?: { working: number; of: number }; machines?: { running: number; of: number } }
  /** The Fins named: compact names those that need someone, work, wait or failed; `detail`, every one. */
  list: StatusFin[]
  /** Fins left out of `list`: idle and done ones, and past `STATUS_LISTED`. */
  more?: number
  spend: StatusSpend
  harnesses: StatusHarness[]
  /** This Apex's own context: tokens in its window, of how many, and the percent left. */
  context?: { used: number; size: number; left: number }
  next?: string
}
export type AgentsStatusResult = AgentsStatus | AgentRefused

/** The most Fins a compact status names; the rest are counted in `more`. */
export const STATUS_LISTED = 12

/** The operations an engine answers; each door calls one of these through its host call. */
/** The same Thread goes on on another harness: one Fin, or `all` of the caller's. */
export interface AgentsMoveInput {
  /** Its name or Thread ID; absent with `all`. */
  child?: string
  /** Every Fin of the caller's that isn't at work; what can't move is listed under `left`. */
  all?: boolean
  harness: string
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
  /** `account`: the Thread the account itself acts on in this call, when the call is its own delivery (`accountCall`). */
  notice(input: AgentsNoticeCall, account?: string): Promise<AgentsNoticed>
  /** A message from another host's Apex the account delivers (`mako:apex-mail`); `account` as `notice`'s. */
  mail(input: ApexMailCall, account?: string): Promise<ApexMailAcked>
  /** An Apex in the cloud's operation on a Fin it placed here, relayed by the account (`mako:apex-fin-call`); `account` as `notice`'s. */
  relayed(call: ApexFinRelayed, account?: string): Promise<object>
  cancel(input: AgentsCancelInput): Promise<AgentsCancelled>
}

/** What the MCP door shows the model of one operation. */
export interface AgentToolProjection {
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
  /** Values a field still takes from older builds' agents, each to the value it means: accepted, never advertised. */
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
  /** Mako's own reason for a place it chose (`DoorFilled.placedBecause`): no door knows one, so the model's schema leaves it out. */
  placedBecause?: string
}

/** The environment variable naming the Session whose agent started a process (`applyThreadEnvironment`): discovery's key, and a command's caller. */
export const SESSION_VARIABLE = "MAKO_SESSION_ID"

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
export const AFTER_START = "Its report wakes you. End your turn or keep working; don't wait or poll."

/** What a start's answer tells its caller to do next: by how it asked to hear back, and how a wait's window ended. */
export function afterStart(wake: WakeOn, waited?: StartWaited): string {
  if (waited?.outcome === "result" && waited.report.status === "done" && waited.report.question)
    return waited.report.decides === "person"
      ? "It finished, and leaves a decision that is the person's: they answer it from their Inbox. Go on with its result."
      : "It finished, and leaves the decision its report asks: answer it with agents_answer, or leave it to the person with agents_answer person: true."
  if (waited?.outcome === "result") return "It finished: its report is above. Go on with it."
  if (waited?.outcome === "pending") return "It's still working. End your turn now: its result starts your next turn. Don't wait or poll."
  if (waited?.outcome === "question")
    return waited.answers === "you"
      ? "It needs a decision from you: answer it with agents_answer, or leave it to the person with agents_answer person: true. Its result starts a turn of yours once it finishes."
      : "It asks the person, who answers it in its Thread. End your turn: its result starts your next turn."
  if (wake === "finish") return "Its result wakes you; its questions go to the person. End your turn or keep working; don't wait or poll."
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
  `agents_*: other Threads this Thread starts, its ${FIN_WORD}s; it is their ${APEX_WORD}.`,
  `If you're a ${FIN_WORD}, call \`agents_report\` when you finish, are blocked, or need a decision; finished work that leaves a decision is done with its question, options and \`decides\`. Ready for review, or waiting on your ${APEX_WORD} or the person, is done with an \`action\`, never progress: progress is for a turn that goes on; a turn ending on progress nothing will wake tells your ${APEX_WORD} it ended unfinished.`,
  "Parallel, background, cross-harness or remote work goes through `agents_start`, never your harness's own subagent tools, which Mako refuses, nor an agent CLI with nohup, which can't report or ask; behind a tool search, search for it. Several independent reviews, modules or repos: one Fin each, this turn; nothing under 15 minutes, and one feature or bug is one Fin, or yours. A one-file change or a question is faster in your turn.",
  `After starting, end your turn: reports wake you. Don't poll \`agents_list\` or wait in a loop; when your next step needs a ${FIN_WORD}'s result, start it with \`mode: "wait"\`.`,
  "To wait on a pull request, call `wait` on it (a Fin may report progress with `waitingOn` instead) and end your turn: Mako wakes you. Read PR and CI status with pull_request_status, never gh --watch. If you poll gh yourself: at most once a minute per repository; after a 403/429 stop all GitHub calls until Retry-After.",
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
  "If the message is for one of them (its work, its branch, what it asked or reported), call agents_send {to, forward: true} first, adding text only for what it can't know, and end your turn. A finished one takes it as its next task, in its own Thread; a working one, after its turn unless the message corrects what it's doing now (deliver: steer).",
  "If it's for you, or about how they stand, answer from this list (agents_status adds spend and each harness's room). If none fits and it's work worth a Thread, use agents_start; otherwise do it yourself.",
  "If it's another Apex's area (agents_list scope apexes says what each covers and doesn't), hand it to that Apex with agents_send to apex:<name> kind handoff, everything it needs in one message, and tell the person in one line, rather than doing it.",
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
    `You're this Thread's ${APEX_WORD}: the person writes to you, and you decide who handles it. Your ${FIN_WORD}s now:`,
    ...listed.map((fin) => frontDoorLine(fin, now)),
    ...(more > 0 ? [`… and ${more} more (agents_list).`] : []),
    ...(unchanged.length ? [`Unchanged since the last note (${ago(seenAt!, now)}): ${named.join(", ")}${unchanged.length > named.length ? ` and ${unchanged.length - named.length} more` : ""} (agents_list has each).`] : []),
    ...(includeGuidance ? FRONT_DOOR_GUIDANCE : []),
  ]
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
      return state.refused ? `not started: ${state.refused.replace(/^It didn't start: /, "")}` : state.held ? `not started: ${state.held} didn't finish` : state.after?.length ? `starts after ${state.after.join(", ")}` : `queued, ${state.ahead} ahead`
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
  `Start a ${FIN_WORD}: another Thread working for this one, on any harness, in this checkout or its own worktree, with its own model and access (at most yours).`,
  "Use it for work that outlives this turn, runs in parallel, needs another harness or model, or that the person should be able to open and steer; not for a one-file change, a question you can answer, or work that needs this conversation's context.",
  "The brief is all it knows; attach Threads it refers to with context, not paths.",
  `To replace a ${FIN_WORD} whose harness ran out or should change, use agents_move instead.`,
  "It returns at once and its reports wake you; don't wait or poll after. Use mode wait only when your next step can't go on without its result: you get it here within " + WAIT_WORDS + ", else your turn ends and the result starts your next.",
  `Split only what's independent and big: different files, no decision one needs from another, each worth 15+ minutes; start those in the same turn, with touches. after for a piece that needs another's output; same files: one ${FIN_WORD}, or stacked on its branch. One feature, bug or refactor is one ${FIN_WORD}. Merge results in after-order, check the whole, then tell the person.`,
  `Split: "Add dark mode to web, iOS and Android" → three ${FIN_WORD}s (web/, ios/, android/) in one turn, then a verifier on the three branches. Serial: "A refunds API, then refunds in the dashboard" → api/ first, the dashboard with after, since it needs the API's shape. Don't split: "Refactor the auth middleware and its call sites" → one ${FIN_WORD}: one change. Yourself: "Bump lodash and fix what breaks" in one package. Another ${APEX_WORD}'s: agents_send to apex:<handle>. Same file: two fixes in invoice.ts → one ${FIN_WORD}, or the second stacked on the first's branch.`,
  `Don't: start a ${FIN_WORD} for a one-file change; start independent pieces one per turn; split one bug; run two ${FIN_WORD}s on the same files at once; start a ${FIN_WORD} and then do its work; wait on one when you could start the others; merge in finish order when one built on another; say "done" before the combined result passed.`,
  APEX_QUIET,
  "Pass model, reasoning or fast only from a rule or the person's words (\"Codex on high\", \"the fast one\").",
  "Never run an agent CLI with nohup instead: it can't report or ask.",
].join(" ")

/**
 * What a Thread is in its tree, for the `agents_*` tools its `mako` server lists: a top-level Thread with no Fins
 * (`thread`), one with Fins (`apex`), a Fin (`fin`), or a Fin with Fins of its own, started as a lead or since
 * (`fin-apex`). Read as the server is built for a launch; a harness lists tools once and Mako never says the list
 * changed, so a role's tools hold for the whole launch, however its Thread changes meanwhile.
 */
export const AGENT_TOOL_ROLES = ["thread", "apex", "fin", "fin-apex"] as const
export type AgentToolRole = (typeof AGENT_TOOL_ROLES)[number]

/**
 * The verbs a role's listing leaves out: only one the host would refuse it for the rest of the launch. A top-level
 * Thread never gets an Apex, so it never reports. Nothing else goes, since a Thread's own start or link can make it an
 * Apex mid-launch: a Thread that starts its first Fin then settles, and a Fin that does answers, links, moves and
 * settles, with the tools listed when it launched. The `mako agents` command and `mako mcp` keep every verb.
 */
export const ROLE_HIDES = {
  thread: ["report"],
  apex: ["report"],
  fin: [],
  "fin-apex": [],
} as const satisfies Record<AgentToolRole, readonly AgentVerb[]>

export const AGENT_TOOLS: readonly AgentToolDefinition[] = [
  {
    verb: "start",
    channel: "mako:agents-start",
    replay: "replay",
    filled: ["cwd", "placedBecause"],
    mcp: {
      name: "agents_start",
      description: START,
      fields: {
        brief: "objective (what and why, with all it needs), doneWhen (the checks that say it's done), boundaries (what not to touch), output (what its report carries; absent: Outcome / PR / Needs / Cost / Lesson).",
        name: `Short, unique among your ${FIN_WORD}s; made from the brief when absent.`,
        harness: `A harness id, as the harness tool's read lists them; yours when absent. If that one's account is at its limit, the person's next harness with room, said in the answer; a named one at its limit is refused with its reset and what else they can use.`,
        model: "A rule's choice or the person's words, by id or name (\"opus 5.5\"); otherwise the defaults: leave it out for their Fins default for the harness, else your model on your harness, else their last one there. One the harness doesn't list is refused with those it does.",
        reasoning: "Only a level the person said (\"on high\"): low, medium, high, xhigh or max, as the model takes. Absent: the model's choice.",
        rule: "The number of the person's rule (in Mako's note) that fits; its harness and model apply, so leave harness, model, reasoning and fast out unless the person named them. Absent: their choice for work no rule fits.",
        fast: "Only when the person asked: true for the fast lane (quicker, pricier), false for standard.",
        access: "plan, chat, ask, edits, auto, full or deny, at most yours (the default). A harness without it runs at its nearest level below; one with none at or below is refused.",
        place: "here, device:<name> or cloud. Absent: here while this device has room; when it has none, another of the person's online devices that has the harness and room, the most room first, else the cloud once it's open to you; the answer says where and why (placedBecause). Name one only when the work needs that place: its hardware or apps (a simulator, Windows), the person's open session, or it must keep running while this device sleeps (cloud); or the person or your Fin rules said. To move this Thread's own work to the cloud, use thread_move.",
        workspace: "Its own worktree on branch (taken if it exists, else made from base), the same branch in every repository of a project folder. Absent: your folder and branch, shared with you: for reading, or one writer. A Fin that edits while you do, or on a branch of its own, needs it; a verifier reads the branches it verifies.",
        title: "A few words the person sees for it.",
        role: `worker (default), reviewer, verifier, researcher, or lead: an ${APEX_WORD} that starts its own ${FIN_WORD}s.`,
        mode: "background (default): returns at once. wait: only when your next step needs its result. Never wait on work that can run while you do other things.",
        wake: "decisions (default): its result, a block or a question wakes you. finish: only its result. never: nothing; read it with agents_read. With finish or never, its questions go to the person.",
        timeoutMs: `For wait: how long to hold here, at most ${WAIT_LIMIT_MS} (the default).`,
        after: `Your ${FIN_WORD}s (names or Threads, queued ones too, at most ${AFTER_LIMIT}) that must finish first; if one fails or is stopped this doesn't start, and you're woken to decide.`,
        touches: `The repo-relative files or directories it will edit (at most ${TOUCHES_LIMIT}); leave out for one that only reads. A start that overlaps what your working ${FIN_WORD}s touch or changed, or what you changed, is refused with its options.`,
        proceed: "Only after an overlap refusal: why these don't collide. It starts anyway, and the reason is kept on its record.",
        context: `Threads it refers to, as [{ thread }]: a thread:<harness>:<id> ref, a Thread ID or a ${FIN_WORD}'s name, attached as an @ chip and read whole with thread_history. agents_list scope threads finds refs.`,
        queue: "true: when its place (a device, the cloud plan, the person's ceiling) or this tree's running budget is full, wait for room. Absent: a full place refuses, naming where else it could run.",
        clientKey: `Your key for this start: a repeat answers the same ${FIN_WORD}.`,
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
      description: `Make an agent CLI run your shell started one of this Thread's ${FIN_WORD}s, as agents_start's are, so it reports here and the person can open it: its harness and session ID, and its pid while it runs (leave pid out for one that ended). Link it again with another pid to follow it there. Runs a shell started are usually found on their own; link one that wasn't. Refused for this Thread itself or an ${APEX_WORD} above it.`,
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
        `How this Thread's ${FIN_WORD}s stand: name, harness, state, last step and last report. Reports wake you on their own, so read this for the whole picture, never to wait. Each answer carries a mark: pass it as since next time to list only the ${FIN_WORD}s that changed.`,
        `scope apexes: the person's ${APEX_WORD}es on every device and in the cloud, each with what it handles (line, covers, not), where it runs, whether it's working, and what of yours it holds unread (held) or hasn't answered (owes). Read it before work that may be another ${APEX_WORD}'s, and before editing files or branches another may own. Reading wakes nobody.`,
        `scope shiver, from a ${FIN_WORD}: your ${SHIVER_WORD}, your ${APEX_WORD} and the other ${FIN_WORD}s it started, before work one of them may be doing. scope threads: the conversations on this device, with the refs context and thread_history take.`,
        "Pull requests: Every PR fact stays inline by default. presentation summary replaces large PR arrays with counts (open and draft are known open; reported means its current state is unknown) and a read object: pass it to agents_read with view pulls, and follow pulls.next as offset. Those pages last until expiresAt, at most 30 minutes, or a host restart, for the same Session and access; after that the original facts cannot be recovered, and a new list gives current facts. Use full for evidence you'll need later.",
      ].join(" "),
      fields: {
        scope: `children (default): your ${FIN_WORD}s at work, waiting or needing a decision, and those that ended or went idle in the last day; what needs you is always listed, older ones counted in folded. all: every one. tree: adds every ${FIN_WORD} below them, folded the same way. shiver (from a ${FIN_WORD}): your ${APEX_WORD} and the other ${FIN_WORD}s it started, what each was asked and last reported. apexes: the person's ${APEX_WORD}es everywhere, with their descriptions, and other top-level Threads here. threads: this device's conversations, with refs.`,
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
        `How your work stands, in one cheap read: your ${FIN_WORD}s by state (needs someone, working, queued with why: a slot, a usage limit's reset, a device, Fins it starts after; idle, failed, done), each named one's harness and model, where it runs, age, last report and open PRs; your tree's room and the cloud's machines; what your ${SHIVER_WORD} spent by model and billing route (subscription or API); how much each harness has left before it runs out; and your own context left.`,
        `Call it before planning more ${FIN_WORD}s (start where there's room, on a harness with headroom) and when asked how it's going. Reading wakes nobody; reports wake you, so never poll it.`,
      ].join(" "),
      fields: {
        detail: `true: every ${FIN_WORD}, idle and done ones too, each with what it spent and its PRs' links. Absent: only those that aren't idle or done, at most ${STATUS_LISTED}.`,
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
      description: `Move one of your ${FIN_WORD}s to another harness, as the person's harness switch does: the same Thread, with its name, worktree, branch, messages and reports, and its conversation carried over as a transcript. It needs nothing from the harness it leaves, so it works on a ${FIN_WORD} that's idle, failed, stopped or ended, or whose harness ran out of usage. Never start a new ${FIN_WORD} to take over from one: move it. A stopped ${FIN_WORD} stays stopped, and one with no message waiting runs nothing until you send it one.`,
      fields: {
        child: `The ${FIN_WORD}'s name or Thread ID.`,
        all: `true instead of child: every ${FIN_WORD} of yours that isn't at work.`,
        harness: "A harness id, as the harness tool's read lists them. One at its limit is refused with its reset.",
        model: "Only when the person named one: a model the harness lists. Absent: what the person uses there.",
        reasoning: "Only when the person said one: a level the model takes.",
        fast: "Only when the person asked for it: true for the fast lane, false for the standard one.",
        clientKey: "Your own key for this move: a repeat with it is the same move.",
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
      description: `One ${FIN_WORD}'s last report in full, or the end of its transcript: a quick, bounded read for when its digest line isn't enough (thread_history with its Thread ID reads it whole). view outcome: its latest result alone, without later progress. search: words anywhere in its history, a page of hits at a time. view pulls with the read object agents_list gave: the PR details a summary list left out, as a JSON array in text; follow pulls.next as offset until it's absent. Every page checks your access to the ${FIN_WORD} again; reading never changes anything and never answers a question.`,
      fields: { child: "Its name or Thread ID; with view actions, your own exact Thread ID only, to page delegated custody without accessing source transcripts. PR details require the exact ID in the list's read object.", view: "report (default): its last report; outcome: its latest result (done, failed, blocked or needs-input) and how it stands, without later progress; transcript; pulls with the list's snapshot; or actions for your own delegated custody.", search: "Words to find in its whole history, every Session and harness it ran on, as thread_history searches its Thread; leave view out, and use offset to page on.", snapshot: "With view pulls: explicit summary's same-Session snapshot, lost at expiresAt or host restart. Unavailable snapshots refuse; relisting gives current facts, not the original array.", offset: "With pulls: the preceding page's pulls.next; with search, the hit to start at, as its More line says. Zero by default.", limit: "With pulls: integer from 1 to 20, 20 by default; each page also fits 16000 UTF-8 bytes of JSON. Records are never cut; an array with an oversized fact stays inline in the list.", maxChars: "Report/transcript only: at most this many characters (default 8000).", report: "Exact stored report ID to inspect instead of latest narration. Reading never resolves its question.", afterAction: "Page pending action-only follow-ups after this exact report ID, including an already resolved cursor. Reads never resolve them.", afterAsk: "Page pending report questions after this exact report ID. Reading does not answer them." },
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
      description: `Tell your ${APEX_WORD}, the Thread that started you, how your work stands. done, failed, blocked and needs-input wake it; progress doesn't, unless it hands work to another ${FIN_WORD} (handoff, or fin:<name> in its summary). Progress is only for a turn that goes on: "ready for review", or waiting on your ${APEX_WORD} or the person, is done with an action. Its first sentence is the line your ${APEX_WORD} reads, so make it the outcome. Anything for another ${APEX_WORD} goes through yours: say it here. ${REPORT_FOLLOW_UP_INSTRUCTIONS}`,
      fields: {
        status: "done, failed, blocked, needs-input or progress.",
        summary: "What happened, first sentence first; where to read more.",
        artifacts: "What it made, each by ref.",
        question: "blocked or needs-input: the decision you need. done: the decision your work leaves (a merge, a pick), with options.",
        decides: "With a done question: apex (default) or person, who decides it. Only for a choice that changes the outcome (design, scope, ship or not). Never to ask permission: your access mode already decides what you may do.",
        handoff: "{to}: another Fin of your Apex you hand work to. Progress with it, or fin:<name> in the summary, wakes your Apex to pass it on; a bare mention doesn't.",
        answers: "Request IDs (as a reminder names them) of your Apex's messages this answers. Any result settles them; progress with this wakes your Apex.",
        waitingOn: "Only pull-request waits (ref owner/repo#412 or its URL, until checks, review or merge) wake you. person and other only record it: nothing watches them, nor Actions runs or main-commit CI. Check subscriptions in the result; one unsupported or unavailable needs an outside notification or an owner who verifies it.",
        options: "A decision's answers: each a label of a few words and what it does (detail); the person can tap one.",
        recommended: "The option you recommend, by its place in options, from 0.",
        followUp: "With a local done/failed action-only result: {ref,version} of the action's exact immutable target. It stays pending whatever is delivered, read or reported later; not for questions or progress.",
        action: "The exact next action; a local done/failed action-only result pairs it with followUp.",
        clientKey: "Your own key for this report: a repeat with it is the same report.",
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
      description: "Record your disposition of one exact report follow-up (agents_read view actions). Silent: no reply to the Fin, no wake. Nothing else settles it: not delivery, a read, a later report or success. As source Apex you keep the final say, even after a Fin you dispatched it to fails, stops or is archived. Questions and approvals use agents_answer.",
      fields: { to: "Your Fin's name or Thread ID.", report: "Exact follow-up report ID from agents_read actions.", version: "The action's current version, not its target's; a stale one is refused.", target: "The exact {ref,version} returned for this action; it can't be retargeted.", disposition: "resolve with evidence you verified; dismiss with reason; reclaim with reason (pending under you again); defer with reason and resume (still pending); supersede with the exact newer report and reason; dispatch or handoff with to and the request's receipt (pending under that Fin). Grants no permission or merge.", clientKey: "Your key for this: an exact retry returns the first result; changed inputs are refused." },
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
        `Answer what one of this Thread's ${FIN_WORD}s waits on: the question its report asks, or its harness's own question or approval. The ${FIN_WORD} goes on at once.`,
        "Answer within your own access: an approval only when this Thread is on full access, a question on any.",
        "Leave it to the person (person: true) when it's theirs to decide; it reaches them on every device with its options. One you leave unanswered for a minute goes to the person too, even if you acted on it another way: a message to the Fin isn't an answer.",
      ].join(" "),
      fields: {
        to: `The ${FIN_WORD}'s name (fin:<name>) or Thread ID.`,
        ask: "Exact ask/report ID from agents_read pending. Required when several report questions remain; the receipt names only this question. Completing the requested review/dispatch is separate.",
        answer: "One of its options by its label, or your own words. For an approval you refuse, why.",
        allow: "For an approval: true allows it once, false refuses it.",
        person: "true: leave it to the person instead of answering.",
        clientKey: "Your own key for this answer: a repeat with it is the same answer.",
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
  {
    verb: "send",
    channel: "mako:agents-send",
    replay: "replay",
    filled: [],
    mcp: {
      name: "agents_send",
      description: [
        `Message one of your ${FIN_WORD}s, or another of the person's ${APEX_WORD}es.`,
        `To a ${FIN_WORD} (fin:<name>): forward: true passes on the person's message this turn answers, word for word, so don't retype it; or write your own. An idle or finished ${FIN_WORD} takes it as its next task, in its own Thread. A working one takes it as deliver says: queue (default) after its turn; steer into the turn it's running, when the message changes what it's doing now; interrupt, stopping that turn first, when what it's running is wrong. One running in an agent CLI your shell started is stopped and resumed here with the message, its last step maybe cut short. It returns at once, saying when the ${FIN_WORD} hears it; what the ${FIN_WORD} does comes back in its reports.`,
        `To another ${APEX_WORD} (apex:<name or handle>, as agents_list scope apexes lists them, on any device or in the cloud), pick kind. handoff: work its description covers and yours doesn't; put everything it needs in text, the task's reference in task, and what you'll do meanwhile; its reply says what it took on. ask (default): a question only it can answer; its answer wakes you once; give by when it blocks you. fyi: news that changes its work, such as a merge it depends on; it wakes nobody and is read at the start of its next turn.`,
        `It hears an ask or a handoff after its current turn; steer only with why, when its current work will break yours. One whose device is asleep hears it when the device wakes, wherever the ${APEX_WORD} runs by then, and the answer says it's held: don't send it again.`,
        `One message with everything; never for status, thanks or acknowledgement, and never reply to an answer. At most 3 an hour and 12 a day to one ${APEX_WORD}, 20 an hour in all; a task passes through at most 3 ${APEX_WORD}es, then it's yours or the person's, and handing one back to the ${APEX_WORD} it came from is the person's call.`,
      ].join(" "),
      fields: {
        to: `fin:<name> or a ${FIN_WORD}'s Thread ID; or apex:<name or handle> for another ${APEX_WORD}.`,
        forward: `true: pass on the person's message this turn answers, as their words (to a ${FIN_WORD}).`,
        text: `Your own words: beneath the person's with forward, else the whole message. To an ${APEX_WORD}, at most 4,000 characters; attach longer material with context.`,
        deliver: `queue (default), steer or interrupt for a ${FIN_WORD}. For an ${APEX_WORD}: queue, or steer with why.`,
        kind: `To an ${APEX_WORD}: ask (default), handoff or fyi. A ${FIN_WORD}'s message has none.`,
        re: "The message ID from the header of the message this answers or follows (m:…): with no kind, it's the answer. Your turn's reply answers by itself; use re only to answer later.",
        task: "handoff: the task's reference as you were given it (github:org/app#412, automation:…), so ownership goes with it.",
        by: "ask: when you need the answer, an ISO time or a span such as 2h. Absent: within 4 hours.",
        why: `steer to an ${APEX_WORD}: what in its current work breaks yours, in a sentence.`,
        reply: "none: information that needs no reply; failures, questions and explicit reports still reach you.",
        expects: `answer: a question you need a ${FIN_WORD} to answer, not only a result. Its report settles it, or progress that names it in answers; else it's reminded once, then you hear it went unanswered.`,
        context: `Threads this message refers to, as [{ thread }], each a thread:<harness>:<id> ref, a Thread ID or a ${FIN_WORD}'s name: attached as the person's @ chip attaches one, and read on demand.`,
        clientKey: "Your own key for this message: a repeat with it is the same message, sent once.",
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
      description: `Stop one of this Thread's ${FIN_WORD}s, its running turn or its process and everything it started, or all of them. A stop pauses it: agents_send resumes it later in the same session, told what changed meanwhile. To stop its turn and redirect it at once, use agents_send with deliver: interrupt instead. One on a device that can't be reached comes back as pending, not stopped: the stop is kept and goes once that device answers.`,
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
      description: `Hold this call up to ${WAIT_WORDS} for a ${FIN_WORD}'s next report, for a result due within that. Which wait: a ${FIN_WORD} you're starting whose result your next step needs, agents_start mode wait; anything longer (${FIN_WORD}s, a pull request, a time), the wait tool, then end your turn; this, only for a report due in seconds. Reports wake you anyway.`,
      fields: { children: `Names or Thread IDs; all your ${FIN_WORD}s when absent.`, timeoutMs: `At most ${WAIT_LIMIT_MS}.`, after: "The cursor an earlier wait returned." },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  },
]

