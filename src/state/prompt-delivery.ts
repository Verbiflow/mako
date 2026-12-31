import type { SessionSettings } from "@mako/sessions/settings"
import type {
  InterruptionReason,
  LiveRequest,
  LiveSessionState,
  PromptAttachment,
} from "@/lib/types"
import type { Entry } from "@mako/sessions/entries"
import type { LiveProjection } from "@/state/live-projection"
import type { OutdatedRestore } from "@mako/host/contracts/restore-plan"
import type { LiveHistoryWindow } from "@mako/host/contracts/live-history"
import { continueTurnPrompt, savedContinuation } from "@mako/host/contracts/turn-continuation"
import { goalContinuePrompt, goalStartPrompt } from "@mako/host/contracts/live-goals"
import { usageLimitSources } from "@/state/usage-limit-wait"
import { pullWakeWords } from "@mako/host/contracts/pull-waits"
import { turnWaitWords } from "@mako/host/contracts/turn-waits"
import { APEX_NOTE_PREFIX, apexNoteLine } from "@mako/host/contracts/apexes"
import { agentWords, YOUR_LEAD, YOUR_FINS, type AgentWords } from "@mako/host/contracts/children"
import { FIN_WORD, STARTED_IT } from "@mako/host/contracts/agents"
import { foldedParts } from "@mako/host/contracts/live-conversations"

export { continueTurnPrompt }

/** How a turn on screen was cut short, and whether the transcript offers to pick it up. */
export interface TurnStop {
  reason: InterruptionReason
  /** True for the newest turn when Mako, not the user, cut it short and nothing is running now. */
  continuable: boolean
  /** Mako has scheduled its own continuation of this turn; the footer says so instead of offering the button. */
  automatic: boolean
  /** The background work stopping the turn also stopped, as the agent is told of it (`Interruption.stopped`). */
  stopped?: readonly string[]
}

/**
 * A turn that ended where the person chose: their own Stop, their goal's
 * token budget, or their message steered in by stopping it. It's said quietly
 * and nothing offers to continue it; a goal at its budget goes on only when
 * it's set again with more, and a steered turn goes on as the message's.
 */
export function endedAsChosen(reason: InterruptionReason): boolean {
  return reason === "stopped" || reason === "goal-budget" || reason === "steered"
}

/**
 * The requests whose turn stopped before the provider finished, keyed by
 * request id. A user's Stop is plain `stopped`; a host exit carries its
 * recorded reason. Only the newest such turn can be continued, and only
 * while the session is idle, so two Continue offers never show at once. A
 * turn Mako is about to continue itself offers nothing meanwhile.
 */
export function turnStops(requests: readonly LiveRequest[], running: boolean, moving = false): Map<string, TurnStop> {
  const stops = new Map<string, TurnStop>()
  const newest = requests.findLast((request) => request.status !== "canceled")
  for (const request of requests) {
    const reason =
      request.status === "interrupted"
        ? request.interruption?.reason ?? "stopped"
        : request.status === "uncertain"
          ? request.interruption?.reason
          : undefined
    // A live handoff owns this interruption. Its progress strip is the only place to act until it settles.
    if (!reason || (moving && reason === "handed-off" && request === newest)) continue
    const automatic = request.interruption?.autoContinue !== undefined
    const stop: TurnStop = {
      reason,
      continuable: !running && !moving && !automatic && !request.signIn && !endedAsChosen(reason) && request === newest,
      automatic,
    }
    const stopped = request.interruption?.stopped
    if (stopped?.length) stop.stopped = stopped
    stops.set(request.id, stop)
  }
  return stops
}

/**
 * A prompt Mako wrote that opens a turn of its own: the note after an
 * agent's move onto its own branch, a step of the goal, or the review the
 * person picked, whose words are Mako's prompt or the harness's command. A
 * continuation of a turn cut short opens none: it goes on in the turn it
 * continues (`isContinuation` in `exchanges.ts`).
 */
export type MakoPrompt =
  | { kind: "moved" }
  | { kind: "goal"; step: NonNullable<LiveRequest["goal"]> }
  | { kind: "review"; target: NonNullable<LiveRequest["review"]> }
  /** A pull request the Fin waits on came to an outcome (`pullWakeNote`): its line, and the pull request's link. */
  | { kind: "pull"; line: string; url?: string }
  /** A turn's wait fired or ended (`turnWaitNote`, `turnWaitMovedNote`): its first line, and the rest. */
  | { kind: "wait"; line: string; detail?: string }
  /** Mako told a deliberate Apex who joined its Shiver (`apexNoteLine`). */
  | { kind: "apex"; line: string }

/**
 * The prompts Mako sent itself, keyed by their request id, so the transcript
 * shows them as Mako's line and not as words the user typed.
 */
export function makoPrompts(requests: readonly LiveRequest[]): Map<string, MakoPrompt> {
  const prompts = new Map<string, MakoPrompt>()
  for (const request of requests) {
    // One several went as is drawn as its parts, each by who wrote it (`foldedPromptParts`), never as its carrier's.
    if (request.joined?.length) continue
    if (request.actor?.kind === "service" && request.actor.name === "workspace") prompts.set(request.id, { kind: "moved" })
    else if (request.actor?.kind === "service" && request.actor.name === "goal" && request.goal) prompts.set(request.id, { kind: "goal", step: request.goal })
    else if (request.review) prompts.set(request.id, { kind: "review", target: request.review })
    else if (request.actor?.kind === "service" && request.actor.name === "pull-watch") {
      const pull = pullWakeWords(request.text)
      if (pull) prompts.set(request.id, { kind: "pull", ...pull })
    } else if (request.actor?.kind === "service" && request.actor.name === "apex") prompts.set(request.id, { kind: "apex", line: apexNoteLine(request.text) })
    else if (request.actor?.kind === "service" && request.actor.name === "turn-wait")
      prompts.set(request.id, { kind: "wait", ...turnWaitWords(request.text) ?? { line: request.text.trim().split("\n", 1)[0] ?? "" } })
  }
  return prompts
}

/**
 * A part of a message several went as (`LiveRequest.joined`), drawn as who wrote it: Mako's line, an agent's card, the
 * person's own message, or plain words. `at` is when a folded part was sent, as its separator says.
 */
type FoldedPromptPart = (
  | { kind: "pull"; line: string; url?: string }
  | { kind: "wait"; line: string; detail?: string }
  | { kind: "agent"; words: AgentWords; raw: string }
  | { kind: "person"; text: string }
  | { kind: "words"; text: string }
) & { at?: number }

/**
 * A message several went as, as its parts (`foldedParts`), each drawn as who wrote it: Mako's note as its line, an
 * Apex's message as its card, the person's message as theirs. The person's message is never folded into another's
 * (`foldQueued`): when it's there it carries the turn, so a first part that is neither Mako's nor an agent's is the
 * person's. Read from the words alone, so a saved transcript draws as a live one. Undefined for a message that went
 * alone.
 */
export function foldedPromptParts(text: string): FoldedPromptPart[] | undefined {
  const parts = foldedParts(text)
  if (!parts) return undefined
  return parts.map((part, index): FoldedPromptPart => {
    const words = part.text.trim()
    const sent = part.at ? Date.parse(part.at) : Number.NaN
    const at = Number.isFinite(sent) ? { at: sent } : {}
    const mako = savedMakoPrompt(words)
    if (mako?.kind === "pull" || mako?.kind === "wait") return { ...mako, ...at }
    const agent = agentWords(words)
    if (agent) return { kind: "agent", words: agent, raw: words, ...at }
    return index === 0 ? { kind: "person", text: words } : { kind: "words", text: words, ...at }
  })
}

/**
 * The conversation a request carried to the session it opened: a switch to
 * another harness, a fork that harness doesn't make itself, or a switch
 * back with the turns since. The transcript is the file the agent was given;
 * `from` names the harnesses that wrote those turns.
 */
export interface CarriedHistory {
  file: string
  from: readonly string[]
  turns?: number
  /** The harness here was older than the version that wrote the session Mako kept, so it went on from this transcript (`ContextManifest.outdated`). */
  outdated?: OutdatedRestore
}

/** The history each request carried, by request id: what the transcript draws as "Continued from …" above the person's words. */
export function carriedHistories(requests: readonly LiveRequest[]): Map<string, CarriedHistory> {
  const carried = new Map<string, CarriedHistory>()
  for (const request of requests) {
    const manifest = request.context?.find((item) => item.includesBase || item.toBlock > item.fromBlock)
    if (manifest) carried.set(request.id, { file: manifest.file, from: manifest.from ?? [], ...manifest.turns !== undefined && { turns: manifest.turns }, ...manifest.outdated && { outdated: manifest.outdated } })
  }
  return carried
}

/**
 * A goal's prompt, or a pull request's outcome Mako woke a Fin with, known by
 * its words: a store keeps no request to say who sent it. A goal's words are
 * compared whole with what `goalStartPrompt` or `goalContinuePrompt` writes
 * for the objective they carry, a wake's with `pullWakeNote`'s one line.
 * Anything else, a fragment or an edit included, is the user's.
 */
export function savedMakoPrompt(text: string): MakoPrompt | undefined {
  const pull = pullWakeWords(text)
  if (pull) return { kind: "pull", ...pull }
  const wait = turnWaitWords(text)
  if (wait) return { kind: "wait", ...wait }
  const objective = /\n<objective>\n([\s\S]*?)\n<\/objective>\n/.exec(text)?.[1]
  if (objective === undefined) return undefined
  const words = text.trim()
  if (words === goalContinuePrompt(objective)) return { kind: "goal", step: { step: "continue" } }
  if (words === goalStartPrompt(objective)) return { kind: "goal", step: { step: "set" } }
  return undefined
}

/**
 * A queued message that isn't the person's, in a line as Up next shows it: Mako's note to an Apex ("README overview
 * joined the Shiver"), a wake ("Pull request #12 merged"), or an agent's message by who wrote it ("From the Thread that started it: …",
 * "Reports from 3 Fins"). Undefined for the person's own words, which show as they wrote them and stay theirs to edit.
 */
export function queuedNotThePerson(text: string): string | undefined {
  if (text.startsWith(APEX_NOTE_PREFIX)) return apexNoteLine(text)
  const mako = savedMakoPrompt(text)
  if (mako?.kind === "pull" || mako?.kind === "wait") return mako.line
  const agent = agentWords(text)
  if (!agent) return undefined
  if (agent.reports?.length) return `Reports from ${agent.reports.length} ${FIN_WORD}${agent.reports.length === 1 ? "" : "s"}`
  const from = agent.from === YOUR_LEAD ? STARTED_IT : agent.from === YOUR_FINS ? `the ${FIN_WORD}s` : agent.from
  const line = agent.body.split("\n").find((each) => each.trim())?.trim().replace(/:$/, "")
  return line ? `From ${from}: ${line}` : `From ${from}`
}

/**
 * The words a request is named by wherever the person picks it from a list
 * (Changes' turns, a failure's notice): its own, or for a continuation,
 * which says Mako's words to the agent and not the person's, the words of
 * the turn it continued. That is the request it names (`continues`), else
 * the newest before it: Continue turn is offered only on the newest turn.
 */
export function turnWords(requests: readonly LiveRequest[], request: LiveRequest): string {
  let named: LiveRequest | undefined = request
  for (let hops = 0; named && hops <= requests.length && savedContinuation(named.text); hops++) {
    const continued: LiveRequest = named
    const at = requests.findIndex((each) => each.id === continued.id)
    named = (continued.continues && requests.find((each) => each.id === continued.continues?.requestId)) ??
      requests.slice(0, Math.max(0, at)).findLast((each) => each.status !== "canceled")
  }
  return named && !savedContinuation(named.text) ? (named.displayText ?? named.text).replace(/\s+/g, " ").trim() : ""
}

/**
 * True while the host has promised to continue the newest turn itself. The
 * session reads `failed` in that window, but the thread is not: it is about
 * to run again, so nothing announces the drop and the rail keeps the row
 * working.
 */
export function autoContinuePending(requests: readonly LiveRequest[] | undefined): boolean {
  return requests?.some((request) => request.interruption?.autoContinue !== undefined) ?? false
}

/** The footer's words for a turn Mako is about to pick up itself. */
export const AUTO_CONTINUE_NOTE = "continuing automatically"

/** Each reason's word, given the provider's display name. */
const TURN_STOP_LABELS = {
  stopped: () => "Stopped",
  "host-quit": () => "Interrupted when Mako quit",
  "host-crashed": () => "Interrupted when Mako closed unexpectedly",
  "connection-lost": (provider) => `The connection to ${provider} dropped`,
  "provider-exited": (provider) => `${provider} stopped unexpectedly`,
  "compaction-failed": () => "Continuing after compaction failed",
  "signed-out": (provider) => `${provider} signed out`,
  "handed-off": () => "Paused to move to the cloud",
  "not-saved": () => "Stopped when Mako couldn't save",
  "goal-budget": () => "Stopped at the goal's token budget",
  "machine-lost": () => "Interrupted",
  steered: () => "Stopped for your message",
} satisfies Record<InterruptionReason, (provider: string) => string>

/**
 * The footer's word for why a turn ended early. `provider` is the display
 * name of the harness that ran it; a dropped connection is that provider's
 * connection, and the label says so. A reason this build doesn't know (a
 * newer host's, relayed from the cloud) reads as an interruption.
 */
export function turnStopLabel(reason: InterruptionReason, provider: string): string {
  return Object.hasOwn(TURN_STOP_LABELS, reason) ? TURN_STOP_LABELS[reason](provider) : "Interrupted"
}

/**
 * Whether a request's turn ends on a failure row (`FailureRow`): a message
 * that failed, one whose outcome is unconfirmed with no stopped turn to say
 * so, or a turn Mako stopped because it couldn't save the conversation, which
 * says what happened, that the work stands and what to do. Every other turn
 * cut short says so in its footer (`turnStops`).
 */
export function endsOnFailureRow(request: Pick<LiveRequest, "status" | "interruption">): boolean {
  return request.status === "failed" ||
    (request.status === "uncertain" && !request.interruption) ||
    (request.status === "interrupted" && request.interruption?.reason === "not-saved")
}

/** A command or task, as the harness listed it, short enough for a footer. */
const STOPPED_SHOWN = 48

/**
 * What a stop also stopped, as the turn's footer says it: the one command by
 * name ("and stopped `npm run dev`"), or how many ("and stopped 3
 * background tasks"). The whole list is what the agent is told; `all` is
 * that list, one per line, for the line's tooltip.
 */
export function stoppedWorkWords(stopped: readonly string[]): { text: string; all: string } | undefined {
  const first = stopped[0]?.replace(/\s+/g, " ").trim()
  if (!first) return undefined
  const all = stopped.map((each) => each.replace(/\s+/g, " ").trim()).join("\n")
  if (stopped.length > 1) return { text: `and stopped ${stopped.length} background tasks`, all }
  return { text: `and stopped ${first.length > STOPPED_SHOWN ? `${first.slice(0, STOPPED_SHOWN - 1)}…` : first}`, all }
}

export interface PendingPrompt {
  bindingId?: string
  delivery?: { tuning?: SessionSettings }
  id: string
  text: string
  attachments: PromptAttachment[]
  status?: LiveRequest["status"]
  /** Set on a held message that waits for its session to be signed in again and resumed. */
  signIn?: LiveRequest["signIn"]
  /** Set on a held message that sends itself at a time: a usage limit's reset. */
  wake?: LiveRequest["wake"]
  /** Set on a held message that goes again by itself: its harness couldn't take it for now. */
  retry?: LiveRequest["retry"]
  /** Set on a held message that waits for its Thread's folder, gone when it was to start: it goes once the folder is back. */
  folder?: LiveRequest["folder"]
  /** Set on a digest of Fins' news: one `resting` goes with the next message. */
  digest?: LiveRequest["digest"]
  /** Set on a held message the person paused to edit: it keeps its place. */
  editing?: LiveRequest["editing"]
  /** Set on a held message the person's Stop paused: what they send next goes ahead of it. */
  pause?: LiveRequest["pause"]
  /** Set on a queued message waiting for this Mac to hear its account after it was away. */
  ownerCheck?: LiveRequest["ownerCheck"]
  displayText?: string
  /** Waiting for the owner, either to accept the message or confirm a prior delivery. */
  unconfirmed?: boolean
  /** A receipt can settle this message. Absence of a receipt cannot authorize another dispatch. */
  checking?: boolean
  /** The owner refused this message and sending it needs an explicit choice. */
  refused?: boolean
  waiting?: string
  /** Sent into the running turn: it shows as steering until the turn takes it, or goes as the next message. */
  steering?: true
}

interface DeliveryInput {
  session: Pick<LiveSessionState, "status">
  blocks: Entry[]
  history?: Pick<LiveHistoryWindow, "earlierRequests" | "pagedRequests">
  requests?: LiveRequest[]
  pendingPrompts?: PendingPrompt[]
  /** Read from its device's copy, that device being off: nothing starts here, so every message waits in the queue. */
  copy?: { at: number }
}
interface PromptDelivery {
  starting: PendingPrompt | null
  queued: PendingPrompt[]
}

/** The requests whose user turn the transcript holds, loaded or not. */
/** Where each user turn stands in a list of blocks, by request: kept per list, so a list is read once. */
interface UserTurns {
  at: number[]
  ids: string[]
  set: Set<string>
}
const userTurns = new WeakMap<readonly Entry[], UserTurns>()
/** The lists last read, newest last: a batch's list shares its head, block for block, with the one before it. */
const readLists: Array<readonly Entry[]> = []

/**
 * The requests whose user turn `blocks` holds. A streamed batch makes a new list whose blocks are the same objects as
 * the list before it but for its tail (`reconcile`), so the turns of the head they share are taken from that list's
 * reading and only the rest is read: a 13,000-block conversation read every block into a set for every batch.
 */
function userTurnsOf(blocks: readonly Entry[]): UserTurns {
  const kept = userTurns.get(blocks)
  if (kept) return kept
  let from = 0
  let base: UserTurns | undefined
  for (const list of readLists) {
    const read = userTurns.get(list)
    if (!read) continue
    const end = Math.min(list.length, blocks.length)
    let same = 0
    while (same < end && list[same] === blocks[same]) same++
    if (same > from) {
      from = same
      base = read
    }
  }
  const at: number[] = []
  const ids: string[] = []
  if (base) {
    for (let index = 0; index < base.at.length && base.at[index]! < from; index++) {
      at.push(base.at[index]!)
      ids.push(base.ids[index]!)
    }
  } else from = 0
  for (let index = from; index < blocks.length; index++) {
    const block = blocks[index]!
    if (block.type === "user" && block.requestId) {
      at.push(index)
      ids.push(block.requestId)
    }
  }
  const turns = { at, ids, set: new Set(ids) }
  userTurns.set(blocks, turns)
  readLists.push(blocks)
  if (readLists.length > 4) readLists.shift()
  return turns
}

function transcribedRequests(input: Pick<DeliveryInput, "blocks" | "history">): Set<string> {
  const turns = userTurnsOf(input.blocks).set
  const earlier = input.history?.earlierRequests
  if (!earlier?.length) return turns
  const ids = new Set(earlier)
  for (const id of turns) ids.add(id)
  return ids
}

/**
 * Whether the transcript holds `id`'s turn, read for that one request. The surfaces that ask (the panel, the composer,
 * the queue, the live step) ask on every streamed batch, and reading every block of a long conversation into a set for
 * each was most of what a batch cost them.
 */
function transcribes(input: Pick<DeliveryInput, "blocks" | "history">, id: string): boolean {
  if (input.history?.earlierRequests?.includes(id)) return true
  for (let index = input.blocks.length - 1; index >= 0; index--) {
    const block = input.blocks[index]!
    if (block.type === "user" && block.requestId === id) return true
  }
  return false
}

/** What of a list of requests can need recovering, kept per list: the requests stay the same list through a turn's batches. */
interface RecoveryCandidates {
  /** Each request that ends on a failure row, or is unconfirmed or interrupted, less those a later one continues. */
  candidates: LiveRequest[]
  waiting: ReadonlySet<string>
}
const recoveryCandidates = new WeakMap<readonly LiveRequest[], RecoveryCandidates>()

function candidatesOf(requests: readonly LiveRequest[]): RecoveryCandidates {
  const kept = recoveryCandidates.get(requests)
  if (kept) return kept
  const continuing = new Set(requests.filter(request => request.continues?.reason === "compaction-failed" &&
    (request.status === "queued" || request.status === "held" || request.status === "dispatching" || request.status === "completed")).map(request => request.continues!.requestId))
  const candidates = requests.filter((request) => !continuing.has(request.id) &&
    (endsOnFailureRow(request) || request.status === "uncertain" || request.status === "interrupted"))
  const made = { candidates, waiting: usageLimitSources(requests) }
  recoveryCandidates.set(requests, made)
  return made
}

export function recoverableRequests(input: Pick<DeliveryInput, "blocks" | "history" | "requests" | "copy">): LiveRequest[] {
  const { candidates, waiting } = candidatesOf(input.requests ?? NO_REQUESTS)
  if (!candidates.length) return []
  // Read only when a request needs it: most conversations hold none of these.
  let visible: Set<string> | undefined
  const shown = (id: string) => (visible ??= transcribedRequests(input)).has(id)
  // A turn the transcript shows carries its own stopped marker (`turnStops`);
  // only a stopped or unconfirmed message with no turn on screen needs a panel,
  // and a turn Mako couldn't save its failure row.
  return candidates.filter(
    (request) => (input.copy || !waiting.has(request.id)) && (
      endsOnFailureRow(request) ||
      (request.status === "uncertain" && !shown(request.id)) ||
      (request.status === "interrupted" && !shown(request.id)))
  )
}

const NO_REQUESTS: LiveRequest[] = []

/**
 * Where each recoverable request is said. One whose turn the transcript
 * holds ends that turn with its failure row (`onTurns`, by request id); a
 * stopped or crashed turn there says so in its own footer instead. One that
 * never reached the transcript (refused before it was sent) is drawn after
 * the last turn (`apart`), but only since the last answer: older ones are in
 * the saved messages list.
 */
export function recoveriesByPlace(input: Pick<DeliveryInput, "blocks" | "history" | "requests" | "copy">) {
  const recoverable = recoverableRequests(input)
  const onTurns = new Map<string, LiveRequest>()
  const apart: LiveRequest[] = []
  if (!recoverable.length) return { onTurns, apart }
  const visible = transcribedRequests(input)
  const requests = input.requests ?? []
  const answered = requests.findLastIndex((request) => request.status === "completed")
  const recent = new Set(requests.slice(answered + 1).map((request) => request.id))
  for (const request of recoverable) {
    if (!visible.has(request.id)) {
      if (recent.has(request.id)) apart.push(request)
    } else if (endsOnFailureRow(request)) onTurns.set(request.id, request)
  }
  return { onTurns, apart }
}

/**
 * Delivery receipts may precede provider startup. Only work behind a turn is a queue.
 *
 * `starting` is the one message drawn ahead of its turn: the host has not
 * written it into the transcript yet. The host writes a request's user turn
 * in the same commit that marks it dispatching, so a dispatched request is
 * never drawn here, even when the loaded history page does not reach back to
 * its prompt. While one is dispatching, every other message waits behind it.
 */
/**
 * What a list of requests says of delivery, kept per list: the composer, the queue, the live step and the panel each
 * ask on every batch, and the requests are the same list through a turn's words.
 */
const deliveries = new WeakMap<readonly LiveRequest[], { ids: Set<string>; waiting: LiveRequest[]; delivering: boolean }>()

function deliveryOf(requests: readonly LiveRequest[]) {
  const kept = deliveries.get(requests)
  if (kept) return kept
  const made = {
    ids: new Set(requests.map((request) => request.id)),
    waiting: requests.filter((request) => request.status === "queued" || request.status === "held"),
    delivering: requests.some((request) => request.status === "dispatching"),
  }
  deliveries.set(requests, made)
  return made
}

export function promptDelivery(input: DeliveryInput): PromptDelivery {
  const { ids: accepted, waiting: held, delivering } = deliveryOf(input.requests ?? NO_REQUESTS)
  const pending = input.pendingPrompts?.length ? input.pendingPrompts.filter((prompt) => !accepted.has(prompt.id) && !(input.history?.pagedRequests && input.history.earlierRequests.includes(prompt.id))) : []
  const waiting: PendingPrompt[] = pending.length ? [...held, ...pending] : held
  const canStart =
    !input.copy && (input.session.status === "ready" || input.session.status === "starting")
  const first = delivering
    ? undefined
    : canStart
      ? waiting[0]
      : input.session.status === "failed"
        ? input.pendingPrompts?.[0]
        : undefined
  // A message waiting in this device's outbox stays in the queue, where its row says why, not drawn as sent.
  const starting = first?.status === "held" || (first && "waiting" in first && first.waiting) ? undefined : first
  return {
    starting: starting && !transcribes(input, starting.id) ? starting : null,
    queued: waiting.filter((prompt) => prompt.id !== starting?.id),
  }
}

/**
 * The messages Up next lists. One from this device that the transcript already draws is there alone: a row can say a
 * turn runs before the turn itself arrives, which read as the message waiting behind its own turn.
 */
export function queuedPrompts(conversation: DeliveryInput & { projection?: LiveProjection }): PendingPrompt[] {
  const { queued } = promptDelivery(conversation)
  const { pendingPrompts, projection } = conversation
  if (!queued.length || !pendingPrompts?.length || !projection) return queued
  const sent = new Set(pendingPrompts.map((prompt) => prompt.id))
  const drawn = new Set(projection.messages.flatMap((message) => message.requestId && sent.has(message.requestId) ? [message.requestId] : []))
  return drawn.size ? queued.filter((prompt) => !drawn.has(prompt.id)) : queued
}
