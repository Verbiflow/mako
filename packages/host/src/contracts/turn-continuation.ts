import type { DeviceReceipt } from "@mako/protocol/device-control"
import { INTERRUPTION_REASONS, type InterruptionReason, type LiveRequest } from "./live-conversations.js"
import { RESUMED_OPENS } from "./resume-account.js"
import { holdOf } from "./request-hold.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * How long Mako waits after a turn ends on a dropped connection before it
 * sends the continuation itself. Long enough for the settled turn to paint
 * and for a user already typing to send first, short enough that the thread
 * reads as one run that hiccuped rather than one that failed.
 */
export const AUTO_CONTINUE_DELAY_MS = 2_000

/** The interruptions whose work stands on the provider's side, so Mako continues them once itself. */
const AUTO_CONTINUED: ReadonlySet<InterruptionReason> = new Set(["connection-lost", "provider-exited"])

/**
 * Mako's own quit, restart or update, which the next host continues when the
 * person has not turned it off (`ConversationSettings.continueAfterRestart`).
 * After a crash, native ownership/source and any exact outcome are read before
 * a new continuation opens; an uncertain original is never replayed.
 */
const RESTART_CONTINUED: ReadonlySet<InterruptionReason> = new Set(["host-quit", "host-crashed"])

/**
 * The loop guard on continuing after a restart: at most this many
 * continuations Mako sent in a row within `RESTART_CHAIN_MS`. A Mako
 * restarted again and again (an update loop, a crash on start) ends with the
 * person's Continue turn rather than with the agent picking the turn up each time.
 */
export const RESTART_CHAIN = 3
const RESTART_CHAIN_MS = 5 * 60_000

/** How a person set Mako's conversations to behave. */
export interface ConversationSettings {
  /** Mako continues a turn its own quit, restart or update cut short once it is back (`host-quit`); on unless explicitly disabled. */
  continueAfterRestart: boolean
}

/** Who sent a continuation: Mako on its own, or the person through Continue turn. */
type ContinuationSender = "mako" | "person"

/** What cut the turn short and what to check, in the words the agent is told. */
const SITUATIONS = {
  // Every failed turn Mako picks up by itself goes with these words, whatever ended it: a dropped connection, a limit,
  // a 5xx, a model that stopped answering. So they name no cause; the note that goes before them when the turn left
  // calls to report says the one it was (`pendingInterruption`). Naming one made agy tell the person "the connection
  // dropped" after 20 minutes of Gemini answering nothing on a connection that never dropped (2026-12-07).
  "connection-lost":
    "Continue where you left off. Your previous turn ended before you finished it, and its last steps may not have been saved. Check the result of any command or edit you were in the middle of before repeating it.",
  "provider-exited":
    "Continue where you left off. Your process stopped before you finished the previous turn and has been restarted; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
  "compaction-failed":
    "Continue where you left off. Your conversation could not be compacted. Read the retained conversation and check the result of any command or edit before repeating it; the previous turn may have completed some work. Continue only what remains.",
  "signed-out":
    "Continue where you left off. Your sign-in expired before you finished the previous turn and has been renewed; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
  "host-quit": "Continue where you left off. Mako closed before you finished the previous turn; pick it up from there.",
  "host-crashed": "Continue where you left off. Mako closed unexpectedly while your previous turn was running. Read the native conversation and check the result of any command or edit before repeating it; that turn may already have finished. Continue only what remains.",
  stopped: "Continue where you left off. Mako closed before you finished the previous turn; pick it up from there.",
  "handed-off":
    "Continue where you left off. Mako stopped your work to hand this conversation to another machine; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
  "not-saved":
    "Continue where you left off. Mako stopped your previous turn because it couldn't save this conversation; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
  "goal-budget":
    "Continue where you left off. Mako stopped your previous turn when the goal reached its token budget; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
  "machine-lost":
    "Continue where you left off. Your previous turn was interrupted before it finished. Mako restored this conversation and its files from the last save. Work on another device may still be running or may already have finished. Check its state and never repeat an operation with an unknown outcome.",
  steered:
    "Continue where you left off. Mako stopped your previous turn to hand you the user's message at once; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it.",
} as const satisfies Record<InterruptionReason, string>

/**
 * A turn a handoff paused that goes on where it was, because the move didn't happen (the cloud refused it, or it ran out
 * of time): the agent is told it stayed, and no transcript draws it as a move. Read back by these words, as every
 * continuation is (`SavedContinuation.stayed`).
 */
const STAYED =
  "Continue where you left off. Mako paused your work to hand this conversation to another machine, and it stayed on this one instead; the work you did so far is in place. Check the result of any command or edit you were in the middle of before repeating it."

/** What a continuation opens with: its reason's words, or a handoff's that stayed. */
function situation(reason: InterruptionReason, stayed: boolean): string {
  return stayed && reason === "handed-off" ? STAYED : SITUATIONS[reason]
}

/** Words a reason's continuation opened with in earlier builds, which saved conversations still hold and read back. */
const FORMER_SITUATIONS = {
  "machine-lost": ["Continue where you left off. Your previous turn was interrupted before it finished, and Mako brought this conversation and its files back as they were after your last finished step: a command or edit that was still running didn't finish, and anything you left running in the background stopped. Check the state of what you were in the middle of before repeating it."],
  "connection-lost": [
    "Continue where you left off. Your connection dropped before you finished the previous turn, and its last steps may not have been saved. Check the result of any command or edit you were in the middle of before repeating it.",
  ],
} as const satisfies Partial<Record<InterruptionReason, readonly string[]>>

function formerSituations(reason: InterruptionReason): readonly string[] {
  return Object.entries(FORMER_SITUATIONS).find(([each]) => each === reason)?.[1] ?? []
}

/**
 * The sentence that says who sent it. It tells the agent nothing new was
 * asked, and it is how a saved conversation, which keeps no request, tells
 * Mako's continuation from the person's: the store holds only the words.
 */
const SENDERS = {
  mako: "Mako sent this on its own; nobody has asked for anything new.",
  person: "The person asked you to pick it up; they haven't asked for anything new.",
} as const satisfies Record<ContinuationSender, string>

const CONTINUATION_SENDERS: readonly ContinuationSender[] = ["mako", "person"]

/** At most this many of the commands a stop named, each at most `STOPPED_CHARS` long. */
const STOPPED_NAMED = 8
const STOPPED_CHARS = 200
/** What stopped the background work, for the cuts that stop it: Mako's exit ends the harness's process, a handoff stops it. */
const STOPPED_BY = { "host-quit": "Mako's exit", "handed-off": "The handoff" } as const satisfies Partial<Record<InterruptionReason, string>>
const STOPPERS: readonly string[] = [...Object.values(STOPPED_BY), "Mako"]
const STOPPED_CLOSES = ". Start again whatever of it you still need."

function stoppedOpens(by: string): string {
  return `${by} stopped what you had left running in the background: `
}

/** The sentence naming the background work a cut stopped, its commands or tasks as the harness listed them. */
function stoppedSentence(reason: InterruptionReason, stopped: readonly string[]): string {
  const named = stopped.slice(0, STOPPED_NAMED).map((each) => {
    const line = each.replace(/\s+/g, " ").trim()
    return `\`${line.length > STOPPED_CHARS ? `${line.slice(0, STOPPED_CHARS - 1)}…` : line}\``
  })
  const more = stopped.length - named.length
  const by = reason === "host-quit" || reason === "handed-off" ? STOPPED_BY[reason] : "Mako"
  return `${stoppedOpens(by)}${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}${STOPPED_CLOSES}`
}

/**
 * What is sent to pick up a turn that was cut short, worded for what cut it and who sends it. `stopped`: the work the
 * agent had left running in the background, which Mako's exit or a handoff stopped (`Interruption.stopped`), named so
 * the agent can start again what it needs.
 */
export function continueTurnPrompt(reason: InterruptionReason, sender: ContinuationSender, stopped: readonly string[] = [], how: { stayed?: boolean; operations?: DeviceReceipt[] } = {}): string {
  const opens = situation(reason, how.stayed === true)
  if (reason === "machine-lost" && how.operations?.length) {
    const calls = how.operations.map((call) => `${call.action} ${call.id} on device ${call.device} (${call.state})`).join(", ")
    return `${opens} Device calls from this turn included ${calls}. An answer confirms dispatch only. Do not reissue answered or uncertain calls. ${SENDERS[sender]}`
  }
  return stopped.length ? `${opens} ${stoppedSentence(reason, stopped)} ${SENDERS[sender]}` : `${opens} ${SENDERS[sender]}`
}

/** A continuation read back by its words: what cut the turn short, and who sent it when the words say. */
export interface SavedContinuation {
  reason: InterruptionReason
  sender?: ContinuationSender
  /** A handoff's turn that went on where it was, since the move didn't happen: nothing moved. */
  stayed?: true
}

/**
 * The continuation `text` is, read back from a saved conversation by its
 * whole words: what cut the turn short, and who sent it. Builds before
 * October 2026 sent the same words whoever sent them, so such a text has no
 * `sender`: the store can't say whether Mako or the person sent it. Older crash continuations share a quit's words and read as `host-quit`.
 */
export function savedContinuation(text: string): SavedContinuation | undefined {
  // Asked of every prompt as it streams: anything else is told apart by its opening, without copying it.
  if (!opensContinuation(text)) return undefined
  const words = withoutResumeAccount(text.trim()).trim()
  for (const each of INTERRUPTION_REASONS) {
    const reason = SITUATIONS[each] === SITUATIONS["host-quit"] ? "host-quit" : each
    for (const stayed of reason === "handed-off" ? [false, true] : [false]) {
      const read: SavedContinuation = stayed ? { reason, stayed: true } : { reason }
      for (const opens of [situation(reason, stayed), ...stayed ? [] : formerSituations(reason)]) {
        if (words === opens) return read
        for (const sender of CONTINUATION_SENDERS) {
          if (words === `${opens} ${SENDERS[sender]}`) return { ...read, sender }
          // With the background work a cut stopped named between the two: Mako's words around commands of the agent's.
          const middle = words.startsWith(`${opens} `) && words.endsWith(` ${SENDERS[sender]}`) ? words.slice(opens.length + 1, -SENDERS[sender].length - 1) : undefined
          if (reason === "machine-lost" && middle?.startsWith("Device calls from this turn included ") && middle.endsWith("Do not reissue answered or uncertain calls.")) return { ...read, sender }
          if (middle?.endsWith(STOPPED_CLOSES) && STOPPERS.some((by) => middle.startsWith(stoppedOpens(by)))) return { ...read, sender }
        }
      }
    }
  }
  return undefined
}

const CONTINUATION_OPENS = "Continue where you left off."

/** Whether `text`, past any leading space, opens as every continuation does. */
export function opensContinuation(text: string): boolean {
  if (text.startsWith(CONTINUATION_OPENS)) return true
  if (!/^\s/.test(text)) return false
  const start = text.search(/\S/)
  return start >= 0 && text.startsWith(CONTINUATION_OPENS, start)
}

/**
 * The one request Mako may continue on its own, or `undefined`.
 *
 * It is the newest request that is not canceled, it ended on a dropped
 * connection or an exited provider process, nothing is queued or running
 * behind it, and it is the user's turn rather than a continuation Mako
 * already sent: one attempt per turn, so a connection or process that keeps
 * dropping ends with the manual offer and not a loop of Mako talking to
 * itself. A request that has already been continued (by the user or by
 * Mako) is never a candidate again.
 *
 * `restarted`: the host has just started after Mako's own quit, restart or
 * update and the person chose to continue such turns, so `host-quit` is one
 * too. A continuation Mako sent may be cut by the next restart in turn; that
 * is continued while fewer than `RESTART_CHAIN` of Mako's continuations in a
 * row were cut short in the last `RESTART_CHAIN_MS`.
 */
export function autoContinueCandidate(requests: readonly LiveRequest[], restarted = false, now = Date.now()): LiveRequest | undefined {
  let newest: LiveRequest | undefined
  for (let index = requests.length - 1; index >= 0 && !newest; index -= 1) {
    const request = requests[index]
    const hold = request && holdOf(request)
    if (request && request.status !== "canceled" && !(restarted && hold?.kind === "paused" && hold.by === "mako")) newest = request
  }
  const reason = newest?.interruption?.reason
  if (!newest || (newest.status !== "interrupted" && !(restarted && newest.status === "uncertain" && reason === "host-crashed")) || newest.pause === "stop" || !reason) return undefined
  const restart = restarted && RESTART_CONTINUED.has(reason)
  if (!restart && !AUTO_CONTINUED.has(reason)) return undefined
  if (newest.continues?.auto && (!restart || chainedContinuations(requests, newest, now) >= RESTART_CHAIN)) return undefined
  if (requests.some((request) => request.continues?.requestId === newest.id)) return undefined
  return newest
}

/**
 * A Fin's turn that a host that died cut short (`host-crashed`), for the next
 * host to continue as Mako's exit's is (`LiveRestarts`): its Apex waits on it
 * and judges what it did, and nobody would press Continue turn. It's the
 * newest request that ran, nothing continued it yet, and fewer than
 * `RESTART_CHAIN` of Mako's continuations in a row were cut short.
 */
export function crashedChildTurn(requests: readonly LiveRequest[], now = Date.now()): LiveRequest | undefined {
  let ran: LiveRequest | undefined
  for (let index = requests.length - 1; index >= 0 && !ran; index -= 1) {
    const request = requests[index]!
    if (request.status !== "canceled" && request.status !== "queued" && request.status !== "held") ran = request
  }
  // A turn a Stop had reached before the crash, its end unwritten, stays stopped (`LiveRequest.pause`).
  if (ran?.interruption?.reason !== "host-crashed" || ran.pause === "stop" || ran.interruption.autoContinue) return undefined
  if (ran.continues?.auto && chainedContinuations(requests, ran, now) >= RESTART_CHAIN) return undefined
  if (requests.some((request) => request.continues?.requestId === ran.id)) return undefined
  return ran
}

/** What `cutLast` reads of a request: how it stands, and why it was cut short. */
export interface CutFacts {
  status: LiveRequest["status"]
  interruption?: { reason: InterruptionReason } | undefined
}

/** What `workTakenAt` reads of a request. */
export interface WorkFacts {
  status: LiveRequest["status"]
  createdAt?: number | undefined
  dispatchedAt?: number | undefined
  notification?: boolean | undefined
  preserveQuestions?: boolean | undefined
}

/** Whether a message gives its Fin something to report on: a note for its information or an answer to one of its questions doesn't. */
export const takesWork = (request: WorkFacts): boolean => !request.notification && !request.preserveQuestions

/**
 * When a conversation last took up work, or was sent some that still waits: its newest request that is any and neither
 * was canceled nor failed before it was sent.
 */
export function workTakenAt(requests: readonly WorkFacts[]): number | undefined {
  let newest: WorkFacts | undefined
  for (let index = requests.length - 1; index >= 0 && !newest; index -= 1) {
    const request = requests[index]!
    if (request.status !== "canceled" && takesWork(request) && !(request.status === "failed" && request.dispatchedAt === undefined)) newest = request
  }
  return newest && (newest.status === "queued" || newest.status === "held" ? newest.createdAt : newest.dispatchedAt ?? newest.createdAt)
}

/**
 * Whether the last request that ran (not queued, held or canceled) was cut short in a way its turn may be stranded by
 * (`strandedTurn`'s first test): interrupted or uncertain, for a reason that isn't a Stop or a steer. What a host
 * watches a Fin's conversation for as it starts, read from its journal's summary when it isn't in memory
 * (`LiveRecords.turnCut`), so starting never reads a journal in to learn it.
 */
export function cutLast(requests: readonly CutFacts[]): boolean {
  let ran: CutFacts | undefined
  for (let index = requests.length - 1; index >= 0 && !ran; index -= 1) {
    const request = requests[index]!
    if (request.status !== "canceled" && request.status !== "queued" && request.status !== "held") ran = request
  }
  const reason = ran?.interruption?.reason
  return (ran?.status === "interrupted" || ran?.status === "uncertain") && reason !== undefined && reason !== "stopped" && reason !== "steered"
}

/**
 * A Fin's or an Apex's turn cut short that nothing will pick up: the newest
 * request that ran, cut for a reason other than a Stop, with no continuation
 * scheduled or sent and nothing waiting behind it. Asked a while after the
 * cut (`STRANDED_AFTER_MS`), once Mako's own continuation would have been
 * scheduled. Its Apex hears of it, since nobody else is watching.
 */
export function strandedTurn(requests: readonly LiveRequest[]): LiveRequest | undefined {
  if (!cutLast(requests)) return undefined
  let ran: LiveRequest | undefined
  for (let index = requests.length - 1; index >= 0 && !ran; index -= 1) {
    const request = requests[index]!
    if (request.status !== "canceled" && request.status !== "queued" && request.status !== "held") ran = request
  }
  const interruption = ran?.interruption
  // A crash's cut reads as `uncertain` (its provider may have finished it), with its reason, as a quit's reads as `interrupted`.
  // A Stop is someone's choice, and a steer's cut has its message next.
  if (!ran || (ran.status !== "interrupted" && ran.status !== "uncertain") || !interruption || interruption.reason === "stopped" || interruption.reason === "steered" || interruption.autoContinue) return undefined
  if (requests.some((request) => request.continues?.requestId === ran.id)) return undefined
  // The account's sign-in card owns recovery; an Apex cannot sign in by answering Continue/Stop.
  if (ran.signIn) return undefined
  if (requests.some((request) => request.status === "queued" || (request.status === "held" && !request.signIn) || request.status === "dispatching")) return undefined
  return ran
}

/** How long after a turn is cut short its Apex hears that nothing continued it: past the wait before Mako's own continuation. */
export const STRANDED_AFTER_MS = AUTO_CONTINUE_DELAY_MS + 3_000

/** Whether Mako's continuations of `last` have run out: `RESTART_CHAIN` in a row cut short within `RESTART_CHAIN_MS`. */
export function continuationsSpent(requests: readonly LiveRequest[], last: LiveRequest, now = Date.now()): boolean {
  return Boolean(last.continues?.auto) && chainedContinuations(requests, last, now) >= RESTART_CHAIN
}

/** What cut a turn short, as its Apex reads it. */
export const CUT_BY = {
  stopped: "it was stopped",
  "host-quit": "Mako quit, restarted or updated",
  "host-crashed": localWords("Mako stopped without closing: a crash, a force quit, or this Mac shutting down or losing power"),
  "connection-lost": "its harness lost its connection",
  "provider-exited": "its harness's process exited",
  "signed-out": "its harness's account signed out",
  "compaction-failed": "its conversation could not be compacted",
  "handed-off": "Mako handed its Thread to another machine",
  "not-saved": "Mako couldn't save its conversation",
  "goal-budget": "its goal reached its token budget",
  "machine-lost": "the machine it ran on went away",
  steered: "a message went into it that its harness would have held, so Mako stopped it to send that next",
} as const satisfies Record<InterruptionReason, string>

/** `text` without the account of a resume (`finResumedText`) a continuation may carry beneath its words. */
function withoutResumeAccount(text: string): string {
  const at = text.indexOf(`\n\n${RESUMED_OPENS}`)
  return at < 0 ? text : text.slice(0, at)
}

/** How many of Mako's continuations lead in a row to `last`, it included, counting those cut short within `RESTART_CHAIN_MS` of `now`. */
function chainedContinuations(requests: readonly LiveRequest[], last: LiveRequest, now: number): number {
  const byId = new Map(requests.map((request) => [request.id, request]))
  const seen = new Set<string>()
  let count = 0
  for (let request: LiveRequest | undefined = last; request?.continues?.auto && !seen.has(request.id); request = byId.get(request.continues.requestId)) {
    seen.add(request.id)
    if (now - (request.interruption?.at ?? 0) <= RESTART_CHAIN_MS) count += 1
  }
  return count
}

/**
 * `requests` with `request` taken in: a Fin's brief carried again (`TurnContinuation.brief`) in the brief's own place,
 * ahead of every message waiting, as what came after the brief waits for it; anything else after them all.
 */
export function admittedInPlace<T extends Pick<LiveRequest, "status" | "continues">>(requests: readonly T[], request: T): T[] {
  const ahead = request.continues?.brief ? requests.findIndex((candidate) => candidate.status === "queued" || candidate.status === "held") : -1
  return ahead === -1 ? [...requests, request] : [...requests.slice(0, ahead), request, ...requests.slice(ahead)]
}
