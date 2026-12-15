import { withoutMakoFraming } from "@mako/sessions"
import { scrubSecrets } from "@mako/sessions/process-log"
import { MAKO_SERVER_INSTRUCTIONS, POLICY, primerBlocks, uncheckedCalls } from "../contracts/primer.js"
import { SHOW_MEDIA_LINE } from "@mako/sessions/turn-media"
import {
  MODEL_TRACE_LIMITS,
  trimmedMark,
  type ModelTrace,
  type ModelTraceTurn,
  type TraceDelivered,
  type TraceLayer,
} from "../contracts/model-trace.js"

/**
 * The shared half of the "what the model saw" trace: a harness's reader turns its own records into `RecordedTurns`
 * (`ModelTraceCapability` on its live driver), and this module picks the asked turn, names Mako's blocks in the layers,
 * and hides, scrubs and cuts the result. Nothing here knows a harness.
 */

/** One turn as a harness's reader found it in its records. */
export interface RecordedTurn {
  /** Every id the record keeps for the prompt that opened it: its own, and the one Mako gave it. */
  ids: string[]
  at?: number
  /** The prompt's words, Mako's note taken off. */
  words: string
  trace: Pick<ModelTrace, "layers" | "delivered" | "compactions" | "truncations" | "responses">
}

/** What a harness's reader found in a session's records. */
export interface RecordedTurns {
  /** What it read, in words, with the file. */
  source: string
  turns: RecordedTurn[]
  /** What this record in particular doesn't hold, beyond what the harness never records (an older build's). */
  unknowable?: string[]
}

/** A prompt's time is the record's; the window's may be when Mako sent it, a few seconds earlier. */
const SAME_PROMPT_MS = 120_000

/** A clock alone cannot identify a prompt. A missing turn must never borrow another turn's trace. */
export function pickTurn(turns: readonly RecordedTurn[], want: ModelTraceTurn): RecordedTurn | undefined {
  const identified = turns.filter((turn) => turn.ids.some((id) => want.ids.includes(id)))
  if (identified.length === 1) return identified[0]
  if (!want.words?.trim()) return undefined
  const words = normalize(want.words)
  const matches = (identified.length ? identified : turns).filter((turn) => {
    if (want.at !== undefined && (turn.at === undefined || Math.abs(turn.at - want.at) > SAME_PROMPT_MS)) return false
    const recorded = normalize(turn.words)
    // The desk sends at most the first 400 characters. Shorter prompts must match in full.
    return recorded === words || (want.words?.length === 400 && recorded.startsWith(words))
  })
  if (matches.length < 2) return matches[0]
  if (want.at === undefined) return undefined
  const distance = (turn: RecordedTurn) => Math.abs(turn.at! - want.at!)
  matches.sort((left, right) => distance(left) - distance(right))
  return distance(matches[0]!) < distance(matches[1]!) ? matches[0] : undefined
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/** A prompt as delivered, Mako's note split off the words as every reader of history takes it off. */
export function deliveredOf(kind: TraceDelivered["kind"], text: string, at?: number): TraceDelivered {
  const words = withoutMakoFraming(text)
  const note = text.length > words.length ? text.slice(0, text.length - words.length).trimEnd() : undefined
  return { kind, ...at !== undefined && { at }, ...note && { note }, words }
}

/** Mako's blocks as any launch words them: every role and recipe state, the server's words and the refusals' stand-in. */
function makoBlocks(): Array<{ id: string; text: string }> {
  const blocks = new Map<string, string>()
  for (const role of ["thread", "lead"] as const)
    for (const noRecipe of [false, true])
      for (const computer of [true, false])
        for (const block of primerBlocks({ role, noRecipe, computer })) blocks.set(block.text, block.id)
  blocks.set(MAKO_SERVER_INSTRUCTIONS, "server")
  for (const computer of [true, false]) blocks.set(uncheckedCalls(computer), "unchecked")
  blocks.set(SHOW_MEDIA_LINE, "show-media")
  blocks.set(POLICY, "policy")
  return [...blocks].map(([text, id]) => ({ id, text })).sort((left, right) => right.text.length - left.text.length)
}

/**
 * The layers with Mako's own words named: a harness layer that holds one of Mako's blocks whole is cut around it, and
 * a stretch that is part of one (an entry a harness took a block apart into) is named for it. What Mako labels itself
 * (`<mako_01>`) a harness's reader names already.
 */
export function namedLayers(layers: readonly TraceLayer[]): TraceLayer[] {
  const blocks = makoBlocks()
  return layers.flatMap((layer) => {
    if (layer.by !== "harness") return [layer]
    const part = blocks.find((block) => layer.text.trim().length >= 80 && block.text.includes(layer.text.trim()))
    if (part) return [{ ...layer, by: "mako" as const, label: `Mako's ${part.id} block` }]
    return cutAround(layer, blocks)
  })
}

function cutAround(layer: TraceLayer, blocks: ReadonlyArray<{ id: string; text: string }>): TraceLayer[] {
  for (const block of blocks) {
    const at = layer.text.indexOf(block.text)
    if (at < 0) continue
    const before = layer.text.slice(0, at)
    const after = layer.text.slice(at + block.text.length)
    return [
      ...before.trim() ? cutAround({ ...layer, text: before }, blocks) : [],
      { ...layer, by: "mako", label: `Mako's ${block.id} block`, text: block.text },
      ...after.trim() ? cutAround({ ...layer, text: after }, blocks) : [],
    ]
  }
  return [layer]
}

/**
 * The trace as it may leave the host: every value this computer holds hidden as its name (`hide`, the held-redaction
 * path), credentials in headers and assignments scrubbed, each text cut to `MODEL_TRACE_LIMITS.text` and the whole to
 * `MODEL_TRACE_LIMITS.total`, each cut marked and counted. Hidden first, so a cut never leaves part of a value.
 */
export function finishTrace(trace: ModelTrace, hide: <T>(value: T) => T, limits: { text: number; total: number } = MODEL_TRACE_LIMITS): ModelTrace {
  let left = limits.total
  let cut = 0
  const fit = (text: string): string => {
    const clean = scrubSecrets(text)
    const room = Math.max(0, Math.min(limits.text, left))
    left -= Math.min(clean.length, room)
    if (clean.length <= room) return clean
    cut += clean.length - room
    return `${clean.slice(0, room)}${trimmedMark(clean.length - room)}`
  }
  const hidden = hide(trace)
  const fitted: ModelTrace = {
    ...hidden,
    // The words the person and Mako sent first: they're what a reader of steering came for.
    delivered: hidden.delivered.map((each) => ({ ...each, ...each.note !== undefined && { note: fit(each.note) }, words: fit(each.words) })),
    compactions: hidden.compactions.map((each) => ({
      ...each,
      ...each.summary !== undefined && { summary: fit(each.summary) },
      ...each.trigger !== undefined && { trigger: fit(each.trigger) },
      ...each.summaryUnknown !== undefined && { summaryUnknown: fit(each.summaryUnknown) },
    })),
    layers: hidden.layers.map((layer) => ({ ...layer, text: fit(layer.text), label: scrubSecrets(layer.label) })),
    truncations: hidden.truncations.map((each) => ({ what: fit(each.what), detail: fit(each.detail) })),
    responses: hidden.responses.map((each) => ({
      ...each,
      ...each.model !== undefined && { model: fit(each.model) },
      ...each.id !== undefined && { id: fit(each.id) },
      ...each.stop !== undefined && { stop: fit(each.stop) },
      details: each.details.map(([name, value]): [string, string] => [fit(name), fit(value)]),
    })),
  }
  return cut ? { ...fitted, trimmed: { characters: cut } } : fitted
}
