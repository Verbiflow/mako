import { z } from "zod"

/**
 * What the model saw in one turn, as far as its harness lets Mako read it: the instruction layers in its context
 * (the harness's own, Mako's OIR blocks, the person's and the project's), the words that reached it (the prompt with
 * Mako's note split off, steers and queued messages as delivered), compactions with their summary and the verbatim
 * tail kept, what was cut, and each response's metadata. A harness that can't show a part says so in `unknowable`
 * rather than Mako guessing.
 *
 * A debugging aid for steering and OIR layering (`docs/oir.md`, "Measuring steering"). It holds the context of a
 * session, so it stays on the computer that runs the session: the host refuses `mako:model-trace` to every caller but
 * this computer's own desk, hides held values in it (`HeldRedaction`) and scrubs credentials before it leaves the
 * host, and nothing writes it to a log, a snapshot, sync or the cloud.
 */

/** Who wrote a layer's words. */
export type TraceAuthor = "harness" | "mako" | "person" | "tools"

/** One stretch of the instructions in the model's context, in the order the request carries them. */
export interface TraceLayer {
  by: TraceAuthor
  /** What it is, in the harness's own terms where it has them ("system block 2", "developer message"), or Mako's block id. */
  label: string
  /** Where the request carries it: the system prompt, developer context, a message, the tool list. */
  slot: "system" | "developer" | "message" | "tools"
  text: string
}

/** Words that reached the model this turn, as delivered. */
export interface TraceDelivered {
  /** `prompt`: what opened the turn; `steer`: a message sent into the running turn; `queued`: one held for the turn's end. */
  kind: "prompt" | "steer" | "queued"
  at?: number
  /** Mako's note ahead of the words (`notedPrompt`), split off as the readers of history do; absent when none went. */
  note?: string
  words: string
}

/** A compaction in this turn: what the model reads in place of what came before. */
export interface TraceCompaction {
  at?: number
  /** Who started it, in the harness's words: `auto`, `manual`. */
  trigger?: string
  tokensBefore?: number
  tokensAfter?: number
  /** The summary as the model reads it, where the harness records it. */
  summary?: string
  /** Why the summary can't be shown, where it can't. */
  summaryUnknown?: string
  /** How many messages after the summary were kept word for word. */
  tailKept?: number
}

/** Something in the context that was cut or replaced before the model read it. */
export interface TraceTruncation {
  /** What was cut: a tool's output, an instruction entry, older tool results. */
  what: string
  detail: string
}

export interface TraceUsage {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  reasoning?: number
}

/** One model response in the turn: its metadata, and what the request that asked for it carried. */
export interface TraceResponse {
  /** The harness recorded a prepared request only. It gives no evidence of a response. */
  requestOnly?: true
  at?: number
  model?: string
  id?: string
  /** Why it stopped, in the harness's words. */
  stop?: string
  usage?: TraceUsage
  /** The rest, name and value, as the harness records it: the request's message count, its token limit, effort, tier. */
  details: Array<[string, string]>
}

export interface ModelTrace {
  harness: string
  /** What it was read from, in words. */
  source: string
  layers: TraceLayer[]
  delivered: TraceDelivered[]
  compactions: TraceCompaction[]
  truncations: TraceTruncation[]
  responses: TraceResponse[]
  /** What this harness doesn't let Mako see of the model's context, each a sentence. */
  unknowable: string[]
  /** Set when the trace was cut to fit `MODEL_TRACE_LIMITS`: how many characters were left out. */
  trimmed?: { characters: number }
}

export type ModelTraceAnswer =
  | { kind: "trace"; trace: ModelTrace }
  /** Nothing to show, and why: the harness exposes nothing, the turn isn't recorded yet, or the session runs elsewhere. */
  | { kind: "unavailable"; reason: string; unknowable: string[] }

/** Which turn to trace: the person's prompt that opened it, by every id the window holds for it and its time. */
export const ModelTraceTurnSchema = z.lazy(() => z.object({
  /** The prompt's ids: its record entry's id, its message id, its request id. */
  ids: z.array(z.string().max(200)).max(8),
  /** The prompt's time, epoch milliseconds. */
  at: z.number().optional(),
  /** The prompt's first words, for a record that keeps neither. */
  words: z.string().max(400).optional(),
}).strict())
export type ModelTraceTurn = z.infer<typeof ModelTraceTurnSchema>

/** Where the turn's session is: a live conversation, or a saved session's record. */
export const ModelTraceTargetSchema = z.lazy(() => z.union([
  z.object({ live: z.string().min(1) }).strict(),
  z.object({ path: z.string().min(1) }).strict(),
]))
export type ModelTraceTarget = z.infer<typeof ModelTraceTargetSchema>

/**
 * How big a trace may be. Each text is cut to `text` characters and the whole to `total`, each cut marked where it
 * falls (`TRIMMED_MARK`) and counted in `trimmed`, so a session with megabytes of tool output still opens at once.
 */
export const MODEL_TRACE_LIMITS = { text: 32_000, total: 400_000 } as const

/** The words a cut leaves where it falls. */
export function trimmedMark(characters: number): string {
  return `\n[trimmed: ${characters.toLocaleString("en-US")} more characters]`
}
