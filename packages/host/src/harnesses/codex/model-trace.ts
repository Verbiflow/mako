import { z } from "zod"
import type { TraceLayer, TraceResponse } from "../../contracts/model-trace.js"
import { deliveredOf, namedLayers, type RecordedTurn, type RecordedTurns } from "../model-trace.js"
import { detail, eachRecord, maybe, timeOf, usageOf } from "../trace-records.js"

/**
 * What Codex's model saw, from its rollout. The rollout keeps the request's own items: `session_meta` the base
 * instructions, each `response_item` the developer context (Mako's entries tagged `<mako_01>`…), the tool list, the
 * project's AGENTS.md and the environment as user messages, the person's words and steers; `turn_context` the model
 * and effort; `token_usage_record` each response's usage; `compacted` what replaced the history.
 */

export const CODEX_MODEL_TRACE_UNKNOWABLE = [
  "A compaction's summary: Codex compacts on OpenAI's side and keeps the summary encrypted, so only what it kept word for word can be counted.",
  "The tools' descriptions and schemas: the rollout names each tool, not what the model was told of it.",
] as const

export const CODEX_MODEL_TRACE_VIA = "Codex's rollout: `session_meta`'s base instructions, its `response_item` developer, tool and user items, `turn_context`, `token_usage_record` and `compacted`."

const MAKO_ENTRY = /^<(mako_\d+)>/
/** Middle cuts Codex makes in a long output or context entry, saying how many tokens it took out. */
const CUT = /…(\d+) tokens truncated…/

const Text = z.string()
const Named = z.lazy(() => z.looseObject({ name: maybe(Text) }))
/** The fields of one item of the request's input that Mako reads, as the rollout keeps it. */
const ITEM_FIELDS = {
  type: maybe(Text),
  role: maybe(Text),
  id: maybe(Text),
  content: maybe(z.array(z.looseObject({ type: maybe(Text), text: maybe(Text) }))),
  tools: maybe(z.array(z.looseObject({ name: maybe(Text), tools: maybe(z.array(Named)) }))),
  output: maybe(z.union([Text, z.looseObject({ content: maybe(Text) }), z.json()])),
}
const Item = z.lazy(() => z.looseObject(ITEM_FIELDS))
type InputItem = z.output<typeof Item>
type Payload = z.output<typeof CodexLine>["payload"]

const Usage = z.lazy(() => z.looseObject({
  input_tokens: maybe(z.number()),
  output_tokens: maybe(z.number()),
  cached_input_tokens: maybe(z.number()),
  cache_write_input_tokens: maybe(z.number()),
  reasoning_output_tokens: maybe(z.number()),
}))

/** One line of the rollout: its kind, and the payload fields of each kind Mako reads. */
const CodexLine = z.lazy(() => z.looseObject({
  type: maybe(Text),
  timestamp: maybe(Text),
  payload: z.looseObject({
    ...ITEM_FIELDS,
    base_instructions: maybe(z.looseObject({ text: maybe(Text) })),
    model: maybe(Text),
    effort: maybe(Text),
    collaboration_mode: maybe(z.looseObject({ settings: maybe(z.looseObject({ reasoning_effort: maybe(Text) })) })),
    replacement_history: maybe(z.array(Item)),
    message: maybe(Text),
    latest_token_usage_record: maybe(z.looseObject({ usage: maybe(Usage) })),
    turn_id: maybe(Text),
    model_context_window: maybe(z.number()),
    duration_ms: maybe(z.number()),
    time_to_first_token_ms: maybe(z.number()),
    reason: maybe(Text),
    response_id: maybe(Text),
    usage: maybe(Usage),
  }).catch({}),
}))
interface Building extends RecordedTurn {
  model: string | undefined
  effort: string | undefined
  window: number | undefined
  /** The context items as they stood at the turn's last change. */
  context: TraceLayer[]
}

/** Reads the rollout at `path` (plain or compressed) into its turns. */
export async function readCodexModelTrace(path: string): Promise<RecordedTurns> {
  const turns: Building[] = []
  let base: TraceLayer | undefined
  /** The developer and environment items in the context now: a compaction's replacement starts it again. */
  let context: TraceLayer[] = []
  let current: Building | undefined
  let opening = false

  const onCompacted = (payload: Payload, at: number | undefined): void => {
    const replacement = payload.replacement_history ?? []
    context = replacement.flatMap(contextItem)
    if (!current) return
    current.context = [...context]
    const kept = replacement.filter((item) => item.type === "message" && (item.role === "user" || item.role === "assistant") && !contextItem(item).length).length
    const tokensBefore = payload.latest_token_usage_record?.usage?.input_tokens
    current.trace.compactions.push({
      ...at !== undefined && { at },
      ...tokensBefore !== undefined && { tokensBefore },
      tailKept: kept,
      ...payload.message
        ? { summary: payload.message }
        : { summaryUnknown: replacement.some((item) => item.type === "compaction") ? "Codex compacted on OpenAI's side: the summary came back encrypted." : "The rollout holds no summary for this compaction." },
    })
  }

  const onEvent = (payload: Payload, at: number | undefined): void => {
    if (payload.type === "task_started") {
      opening = true
      current = {
        ids: payload.turn_id ? [payload.turn_id] : [],
        ...at !== undefined && { at },
        words: "",
        model: undefined,
        effort: undefined,
        window: payload.model_context_window,
        context: [...context],
        trace: { layers: [], delivered: [], compactions: [], truncations: [], responses: [] },
      }
      turns.push(current)
      return
    }
    const last = current?.trace.responses.at(-1)
    if (!last) return
    if (payload.type === "task_complete") {
      last.stop ??= "turn complete"
      detail(last.details, "turn took ms", payload.duration_ms)
      detail(last.details, "first token after ms", payload.time_to_first_token_ms)
    } else if (payload.type === "turn_aborted") {
      last.stop = payload.reason ? `aborted: ${payload.reason}` : "aborted"
    }
  }

  const onUsage = (payload: Payload, turn: Building, at: number | undefined): void => {
    const response: TraceResponse = { ...at !== undefined && { at }, details: [] }
    if (turn.model) response.model = turn.model
    if (payload.response_id) response.id = payload.response_id
    const usage = payload.usage
    const counted = usageOf(usage && { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cached_input_tokens, cacheWrite: usage.cache_write_input_tokens, reasoning: usage.reasoning_output_tokens })
    if (counted) response.usage = counted
    detail(response.details, "effort", turn.effort)
    detail(response.details, "context window", turn.window)
    turn.trace.responses.push(response)
  }

  const onItem = (payload: Payload, at: number | undefined): void => {
    const layered = contextItem(payload)
    if (layered.length) {
      context.push(...layered)
      if (!current) return
      current.context = [...context]
      for (const layer of layered) {
        const cut = CUT.exec(layer.text)
        if (cut) current.trace.truncations.push({ what: layer.label, detail: `Codex cut ${cut[1]} tokens out of its middle.` })
      }
      return
    }
    if (!current) return
    if (payload.type === "message" && payload.role === "user") {
      const text = (payload.content ?? []).map((item) => item.text ?? (item.type === "input_image" ? "[image]" : "")).filter(Boolean).join("\n")
      const delivered = deliveredOf(opening ? "prompt" : "steer", text, at)
      current.trace.delivered.push(delivered)
      if (opening) {
        current.words = delivered.words
        if (payload.id) current.ids.push(payload.id)
        if (at !== undefined) current.at = at
      }
      opening = false
      return
    }
    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      const cut = CUT.exec(outputText(payload.output))
      if (cut) current.trace.truncations.push({ what: "A tool's output", detail: `Codex cut ${cut[1]} tokens out of its middle before the model read it.` })
    }
  }

  await eachRecord(path, CodexLine, ({ type, timestamp, payload }) => {
    const at = timeOf(timestamp)
    if (type === "session_meta") {
      const text = payload.base_instructions?.text
      if (text) base = { by: "harness", label: "Base instructions", slot: "system", text }
    } else if (type === "turn_context" && current) {
      current.model = payload.model ?? current.model
      current.effort = payload.effort ?? payload.collaboration_mode?.settings?.reasoning_effort ?? current.effort
    } else if (type === "compacted") {
      onCompacted(payload, at)
    } else if (type === "event_msg") {
      onEvent(payload, at)
    } else if (type === "token_usage_record" && current) {
      onUsage(payload, current, at)
    } else if (type === "response_item") {
      onItem(payload, at)
    }
  })

  return {
    source: `Codex's rollout, ${path}`,
    turns: turns.map((turn): RecordedTurn => ({
      ids: turn.ids,
      ...turn.at !== undefined && { at: turn.at },
      words: turn.words,
      trace: { ...turn.trace, layers: [...base ? [base] : [], ...namedLayers(turn.context)] },
    })),
  }
}

/** The layers a context item adds: Mako's developer entries, Codex's own, the project's AGENTS.md, the environment, the tool list. */
function contextItem(item: InputItem): TraceLayer[] {
  if (item.type === "additional_tools") {
    const names = (item.tools ?? []).flatMap((group) => {
      const inner = (group.tools ?? []).flatMap((each) => (each.name ? [each.name] : []))
      if (!inner.length) return group.name ? [group.name] : []
      return inner.map((each) => (group.name ? `${group.name}.${each}` : each))
    })
    return names.length ? [{ by: "tools", label: `${names.length} tools`, slot: "tools", text: names.join("\n") }] : []
  }
  if (item.type !== "message") return []
  const texts = (item.content ?? []).flatMap((part) => (part.text ? [part.text] : []))
  if (item.role === "developer") return texts.map((text): TraceLayer => {
    const mako = MAKO_ENTRY.exec(text)
    return mako ? { by: "mako", label: `Mako's entry ${mako[1]}`, slot: "developer", text } : { by: "harness", label: "Developer context", slot: "developer", text }
  })
  if (item.role !== "user") return []
  return texts.flatMap((text): TraceLayer[] => {
    if (text.startsWith("# AGENTS.md instructions")) return [{ by: "person", label: "The project's AGENTS.md", slot: "message", text }]
    if (text.startsWith("<environment_context>")) return [{ by: "harness", label: "Environment", slot: "message", text }]
    return []
  })
}

/** A tool output's words, whichever form the rollout kept it in. */
function outputText(output: InputItem["output"]): string {
  if (output === undefined || output === null) return ""
  if (!Array.isArray(output) && output instanceof Object && "content" in output && output.content !== undefined) return String(output.content)
  return output instanceof Object ? JSON.stringify(output) : String(output)
}
