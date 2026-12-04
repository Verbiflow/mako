import { ASKS_STARTED_IT, finsWord, type ChildState } from "@mako/host/contracts/agents"
import { endedUnfinished, type Rollup } from "@mako/host/contracts/children"
import { harnessLabel } from "@/lib/harness-label"
import type { ThreadStatus } from "@/state/thread-status"

/**
 * Every state one live mark draws, for a Thread and a Fin alike.
 *
 * - `working`: a comet runs round the agent's glyph; `background` is the same comet at half speed and quieter, the turn
 *   done while its Fins or a watcher still run; `starting`, the same comet faint while the agent comes up.
 * - `needs`: the fin in the attention hue over a waterline that breathes, waiting on the person.
 * - `lead`: a dotted ring that drifts, a Fin asking its Apex rather than the person.
 * - `queued`: a still dashed ring, the glyph dimmed.
 * - `open`: a still hairline ring, open in another app with no turn running there.
 * - `failed` and `unread`: a dot cut out of the mark, low right in negative, high right in the text colour.
 * - `quiet`: a working Fin nothing has come of past the window: still, dimmed, settled low.
 * - `idle`: the glyph alone.
 */
/** A Thread wears the two-tone fin of the app icon; a Fin, started by an Apex, the plain fin. */
export type LiveMarkKind = "thread" | "fin"

/** What a working agent is doing, as the gesture its fin makes. */
export type LiveMotion = "thinking" | "writing" | "tool"

/**
 * The gesture for what a working agent says it's doing, read from its step or status line as every surface words it
 * (`readableStep`): a command, a read or a search is a tool; an edit, a write or an answer streaming is writing;
 * anything else, and nothing said, is thinking.
 */
export function motionOf(doing: string | undefined): LiveMotion {
  if (!doing) return "thinking"
  if (/^(Running|Reading|Searching|Finding|Listing|Shell|Script|Read|Search|Find|List|Lints|Fetch|Browse|Tool)\b/i.test(doing)) return "tool"
  if (/^(Editing|Writing|Deleting|Moving|Edit|Write|Delete|Move|Responding|Answering|Composing|Drafting)\b/i.test(doing)) return "writing"
  return "thinking"
}

export type LiveMarkState = "working" | "background" | "starting" | "needs" | "lead" | "queued" | "quiet" | "open" | "failed" | "unread" | "idle"

const WORDS = {
  working: "Working",
  background: "Waiting on background work",
  starting: "Starting",
  needs: "Needs you",
  lead: ASKS_STARTED_IT,
  queued: "Queued",
  quiet: "Quiet",
  open: "Open in another app",
  failed: "Failed",
  unread: "Answer ready to review",
  idle: "Idle",
} satisfies Record<LiveMarkState, string>

export function liveMarkWord(state: LiveMarkState): string {
  return WORDS[state]
}

/** States a row's status dot draws as its turning ring: work under way, its own or one it waits on. */
const TURNING: ReadonlySet<LiveMarkState> = new Set(["working", "background", "starting", "quiet", "lead"])

export function turningMark(state: LiveMarkState): boolean {
  return TURNING.has(state)
}

/**
 * Where an Apex's Fins at work show on its row (`apexMark`): in its status dot's own ring, or, while that dot asks for
 * the person or is hollow, as a ring beside it; nothing for a Thread with no Fins at work.
 */
export type FinsRing = "dot" | "beside" | undefined

/**
 * A row's status dot with its Fins counted in: the state it draws, what it says (its label and its row's tip), and
 * where its Fins' ring stands.
 */
export interface ApexMark {
  state: LiveMarkState
  label: string
  fins: FinsRing
}

/** "3 Fins working", "Working in Mako · 3 Fins working": an Apex's own turn, when it's one, then its Fins at work. */
function finsRingWords(own: string | undefined, working: number): string {
  const fins = `${finsWord(working)} working`
  return own ? `${own} · ${fins}` : fins
}

/**
 * One working mark to a row. An Apex whose Fins work wears one ring, in its status dot's place, never a second one
 * beside the dot's: at rest the quieter ring of a turn done while its Fins still run (`background`), and a ring of its
 * own (a turn, a start, work it waits on) says both. Its words say which: "3 Fins working", or its own state's words
 * and then theirs. An Apex waiting between turns on its Fins alone says only them, since that wait is theirs. A dot that
 * asks for the person (needs you, failed, an answer to read) or a hollow one keeps its fill, and their ring stands
 * beside it as before; its words stay its own, and the row's tip counts the Fins. `waiting` is what it waits on between
 * turns (`waitingCount`).
 */
export function apexMark(own: LiveMarkState, label: string, fins: Rollup | undefined, waiting: number | undefined): ApexMark {
  if (!fins?.working) return { state: own, label, fins: undefined }
  const state = own === "idle" ? "background" : own
  if (!turningMark(state)) return { state, label, fins: "beside" }
  // Waiting between turns on no more than its Fins (at work, asking or queued), the wait is theirs: it says only them.
  const words = own === "idle" || (waiting !== undefined && waiting <= fins.working + fins.needs + fins.queued) ? undefined : label
  return { state, label: finsRingWords(words, fins.working), fins: "dot" }
}

/** How many things a Thread waits on between turns (`apexMark`'s `waiting`), or nothing while it runs a turn or rests. */
export function waitingCount(status: ThreadStatus): number | undefined {
  return status.kind === "background" ? status.count : undefined
}

/** A Thread's status as its mark draws it. */
export function threadMarkState(status: ThreadStatus): LiveMarkState {
  switch (status.kind) {
    case "working":
    case "external-active":
      return "working"
    case "background":
      return "background"
    case "needs-permission":
      return "needs"
    case "failed":
      return "failed"
    case "review":
      return status.unread ? "unread" : "idle"
    case "external-open":
      return "open"
    case "observed":
    case "idle":
      return "idle"
  }
}

/** A Fin's state as its mark draws it. A Fin that ended well is done: its glyph alone, as an idle Thread's, unless it leaves the person a decision. */
export function finMarkState(state: ChildState): LiveMarkState {
  switch (state.kind) {
    case "queued":
      return "queued"
    case "starting":
      return "starting"
    case "working":
      return state.quiet ? "quiet" : "working"
    case "blocked":
      return state.on === "lead" ? "lead" : "needs"
    case "idle":
      return "idle"
    case "ended":
      // Ended without a result is its Apex's to send on, not a failure: quiet, as its row's words and its card are.
      if (endedUnfinished(state)) return "idle"
      return state.outcome === "failed" || state.unfinished ? "failed" : state.decision?.on === "person" ? "needs" : "idle"
  }
}

/** What a Thread's mark says to a screen reader and in its tip. */
export function threadStatusLabel(status: ThreadStatus, harness?: string): string {
  switch (status.kind) {
    case "working":
      return status.detail ?? "Working in Mako"
    case "external-active":
      return `Working in ${status.app ?? "another app"}`
    case "failed":
      return status.detail ?? "Failed"
    case "needs-permission":
      return status.detail ?? "Needs your approval"
    case "background":
      return status.count === 1 ? "Waiting on a background task" : `Waiting on ${status.count} background tasks`
    case "review":
      return status.unread ? "Answer ready to review" : harness ? harnessLabel(harness) : "Done"
    case "external-open":
      return `Open in ${harnessLabel(status.app)}; no running turn reported`
    case "observed":
      return "The session changed; running state is unconfirmed"
    case "idle":
      return harness ? harnessLabel(harness) : "Idle"
  }
}

