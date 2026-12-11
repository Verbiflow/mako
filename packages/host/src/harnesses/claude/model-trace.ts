import { z } from "zod"
import type { TraceCompaction, TraceLayer, TraceResponse } from "../../contracts/model-trace.js"
import { deliveredOf, namedLayers, type RecordedTurn, type RecordedTurns } from "../model-trace.js"
import { detail, eachRecord, maybe, timeOf, usageOf } from "../trace-records.js"

/**
 * What Claude Code's model saw, from its transcript. From 2.1.3xx the transcript records each request it sends: a
 * template record (`api-request-shape`) holds the system prompt's blocks and the tool list under a hash, and each
 * `api-request` names its template, its parameters, and the messages it carried (`keep` of the previous request's,
 * then `tail`). The prompt and steers are the `user` records a turn's `turnPosition` groups; a compaction is a
 * `compact_boundary` with its metadata and the summary in the `isCompactSummary` user record after it; a response is
 * its `assistant` records.
 */

export const CLAUDE_MODEL_TRACE_UNKNOWABLE = [
  "The messages of each request are counted, not shown: the transcript names them by hash, and the turn's own records stand for them.",
  "Thinking the model did is kept only as Claude Code shows it, so its signature, not its words, may be all there is.",
] as const

export const CLAUDE_MODEL_TRACE_VIA = "Claude Code's transcript: its request records (`api-request-shape` and `api-request`, 2.1.3xx on), `compact_boundary`, and its `user` and `assistant` records."

const Text = z.string()
const InnerBlock = z.lazy(() => z.looseObject({ type: maybe(Text), text: maybe(Text) }))
const Block = z.lazy(() => z.looseObject({ type: maybe(Text), text: maybe(Text), content: maybe(z.union([Text, z.array(InnerBlock)])) }))

/** A message's content as Mako reads it: a string, or blocks that may hold a tool result's own content. */
interface ContentBlock {
  type?: string | undefined
  text?: string | undefined
  content?: string | readonly ContentBlock[] | undefined
}

const Usage = z.lazy(() => z.looseObject({
  input_tokens: maybe(z.number()),
  output_tokens: maybe(z.number()),
  cache_read_input_tokens: maybe(z.number()),
  cache_creation_input_tokens: maybe(z.number()),
  service_tier: maybe(Text),
  speed: maybe(Text),
}))

const Template = z.lazy(() => z.looseObject({
  system: maybe(z.array(z.looseObject({ text: maybe(Text) }))),
  tools: maybe(z.array(z.looseObject({ name: maybe(Text) }))),
}))
type RequestTemplate = z.output<typeof Template>

const Edit = z.lazy(() => z.looseObject({ type: maybe(Text), keep: maybe(z.union([Text, z.number()])) }))
const Params = z.lazy(() => z.looseObject({
  model: maybe(Text),
  max_tokens: maybe(z.number()),
  thinking: maybe(z.looseObject({ type: maybe(Text) })),
  output_config: maybe(z.looseObject({ effort: maybe(Text) })),
  context_management: maybe(z.looseObject({ edits: maybe(z.array(Edit)) })),
}))

/** One line of the transcript: each field Mako reads, the request template's under names of its role. */
const ClaudeLine = z.lazy(() => z.looseObject({
  type: maybe(Text),
  subtype: maybe(Text),
  uuid: maybe(Text),
  promptId: maybe(Text),
  turnPromptId: maybe(Text),
  timestamp: maybe(Text),
  isSidechain: maybe(z.boolean()),
  isMeta: maybe(z.boolean()),
  isCompactSummary: maybe(z.boolean()),
  turnPosition: maybe(z.looseObject({ turnIndex: maybe(z.number()) })),
  message: maybe(z.looseObject({
    id: maybe(Text),
    model: maybe(Text),
    stop_reason: maybe(Text),
    usage: maybe(Usage),
    content: maybe(z.union([Text, z.array(Block)])),
  })),
  "shapeHash": maybe(Text),
  "shape": maybe(Template),
  id: maybe(Text),
  keep: maybe(z.number()),
  tail: maybe(z.array(z.json())),
  params: maybe(Params),
  operation: maybe(Text),
  content: maybe(Text),
  compactMetadata: maybe(z.looseObject({
    trigger: maybe(Text),
    preTokens: maybe(z.number()),
    postTokens: maybe(z.number()),
    preservedMessages: maybe(z.looseObject({ uuids: maybe(z.array(z.json())) })),
  })),
  requestRef: maybe(Text),
  requestId: maybe(Text),
  effort: maybe(Text),
}).transform(({ "shapeHash": templateId, "shape": template, ...line }) => ({ ...line, templateId, template })))
type Line = z.output<typeof ClaudeLine>
type Request = Pick<Line, "keep" | "tail" | "params">

interface Building extends RecordedTurn {
  turnIndex: number | undefined
  responses: Map<string, TraceResponse>
  requests: Map<string, Request>
  templateId: string | undefined
}

/** Reads the transcript at `path` into its turns. */
export async function readClaudeModelTrace(path: string): Promise<RecordedTurns> {
  const templates = new Map<string, RequestTemplate>()
  const turns: Building[] = []
  /** The newest compaction, which the summary after it fills in. */
  let compaction: TraceCompaction | undefined
  /** Compactions between turns, which the next turn's model reads. */
  let pending: TraceCompaction[] = []
  let closed = true
  let current: Building | undefined
  let sawRequests = false

  const open = (line: Line, words: string, at: number | undefined): void => {
    const delivered = deliveredOf("prompt", words, at)
    current = {
      ids: [line.uuid, line.promptId, line.turnPromptId].filter((id): id is string => Boolean(id)),
      ...at !== undefined && { at },
      words: delivered.words,
      turnIndex: line.turnPosition?.turnIndex,
      trace: { layers: [], delivered: [delivered], compactions: pending, truncations: [], responses: [] },
      responses: new Map(),
      requests: new Map(),
      templateId: undefined,
    }
    pending = []
    turns.push(current)
    closed = false
  }

  const onUser = (line: Line, at: number | undefined): void => {
    const content = line.message?.content
    if (line.isCompactSummary) {
      if (compaction) {
        compaction.summary = textOf(content, true)
        delete compaction.summaryUnknown
      }
      return
    }
    if (line.isMeta) return
    const results = Array.isArray(content) ? content.filter((block) => block.type === "tool_result") : []
    for (const result of results) cuts(current, textOf(result.content, true))
    const words = textOf(content, false)
    if (results.length && !words.trim()) {
      closed = false
      return
    }
    const position = line.turnPosition?.turnIndex
    const steer = current !== undefined && (position !== undefined && current.turnIndex !== undefined ? position === current.turnIndex : !closed)
    if (steer && current) current.trace.delivered.push(deliveredOf("steer", words, at))
    else open(line, words, at)
  }

  const onAssistant = (line: Line, turn: Building, at: number | undefined): void => {
    const message = line.message
    const id = message?.id ?? line.uuid ?? String(turn.responses.size)
    const known = turn.responses.get(id)
    const response: TraceResponse = known ?? { ...at !== undefined && { at }, details: [] }
    if (message?.model) response.model = message.model
    if (message?.id) response.id = message.id
    const stop = message?.stop_reason
    if (stop) response.stop = stop
    const usage = message?.usage
    const counted = usageOf(usage && { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens })
    if (counted) response.usage = counted
    if (!known) {
      detail(response.details, "request id", line.requestId)
      detail(response.details, "service tier", usage?.service_tier)
      detail(response.details, "speed", usage?.speed)
      detail(response.details, "effort", line.effort)
      const request = turn.requests.get(line.requestRef ?? "")
      if (request) requestDetails(response, request, turn)
      turn.responses.set(id, response)
    }
    if (stop === "max_tokens") turn.trace.truncations.push({ what: "The response", detail: "It stopped at its output token limit." })
    if (stop) closed = stop !== "tool_use"
  }

  const onBoundary = (line: Line, at: number | undefined): void => {
    const meta = line.compactMetadata
    compaction = {
      ...at !== undefined && { at },
      ...meta?.trigger !== undefined && { trigger: meta.trigger },
      ...meta?.preTokens !== undefined && { tokensBefore: meta.preTokens },
      ...meta?.postTokens !== undefined && { tokensAfter: meta.postTokens },
      tailKept: meta?.preservedMessages?.uuids?.length ?? 0,
      summaryUnknown: "The transcript holds no summary after this boundary.",
    }
    if (current && !closed) current.trace.compactions.push(compaction)
    else pending.push(compaction)
  }

  await eachRecord(path, ClaudeLine, (line) => {
    const at = timeOf(line.timestamp)
    if (line.type === "api-request-shape") {
      if (line.templateId && line.template) templates.set(line.templateId, line.template)
    } else if (line.type === "api-request") {
      sawRequests = true
      if (current && line.id) current.requests.set(line.id, line)
      if (current && !current.templateId) current.templateId = line.templateId
    } else if (line.type === "queue-operation") {
      if (current && line.operation === "enqueue" && line.content) current.trace.delivered.push(deliveredOf("queued", line.content, at))
    } else if (line.type === "system" && line.subtype === "compact_boundary") {
      onBoundary(line, at)
    } else if (line.type === "user" && !line.isSidechain) {
      onUser(line, at)
    } else if (line.type === "assistant" && !line.isSidechain && current) {
      onAssistant(line, current, at)
    }
  })

  const unknowable = sawRequests ? [] : ["This session's Claude Code build didn't record its requests, so its system prompt, tool list and request parameters can't be shown."]
  return {
    source: `Claude Code's transcript, ${path}`,
    turns: turns.map((turn): RecordedTurn => ({
      ids: turn.ids,
      ...turn.at !== undefined && { at: turn.at },
      words: turn.words,
      trace: { ...turn.trace, responses: [...turn.responses.values()], layers: turn.templateId ? layersOf(templates.get(turn.templateId)) : [] },
    })),
    ...unknowable.length && { unknowable },
  }
}

/** The request side of a response: what `api-request` carried. */
function requestDetails(response: TraceResponse, request: Request, turn: Building): void {
  const params = request.params
  if (request.keep !== undefined) detail(response.details, "messages in the request", request.keep + (request.tail?.length ?? 0))
  detail(response.details, "model asked for", params?.model)
  detail(response.details, "max output tokens", params?.max_tokens)
  detail(response.details, "thinking", params?.thinking?.type)
  detail(response.details, "request effort", params?.output_config?.effort)
  for (const edit of params?.context_management?.edits ?? []) {
    const words = `Claude Code asked the API to edit the context: ${edit.type ?? "an edit"}${edit.keep !== undefined ? `, keeping ${edit.keep}` : ""}.`
    if (!turn.trace.truncations.some((each) => each.detail === words)) turn.trace.truncations.push({ what: "Older tool results", detail: words })
  }
}

/** A tool's result the model read in part. */
function cuts(turn: Building | undefined, text: string): void {
  if (!turn) return
  if (text.includes("<persisted-output>"))
    turn.trace.truncations.push({ what: "A tool's output", detail: "Too large to send whole: Claude Code saved it to a file and the model read its first part." })
  else if (text.includes("[Old tool result content cleared]"))
    turn.trace.truncations.push({ what: "A tool's output", detail: "Cleared from the context: the model read a placeholder." })
}

/** The system prompt's blocks and the tool list of a recorded template, Mako's blocks named. */
function layersOf(template: RequestTemplate | undefined): TraceLayer[] {
  if (!template) return []
  const system = (template.system ?? []).flatMap((block, index): TraceLayer[] =>
    block.text ? [{ by: "harness", label: `System block ${index + 1}`, slot: "system", text: block.text }] : [])
  const tools = (template.tools ?? []).flatMap((tool) => (tool.name ? [tool.name] : []))
  return [...namedLayers(system), ...tools.length ? [{ by: "tools" as const, label: `${tools.length} tools`, slot: "tools" as const, text: tools.join("\n") }] : []]
}

/** A message's words: its string, or its text blocks with a mark for each image, and its tool results' with `results`. */
function textOf(content: string | readonly ContentBlock[] | undefined, results: boolean): string {
  if (content === undefined) return ""
  if (!Array.isArray(content)) return String(content)
  return content.map((block: ContentBlock) => {
    if (block.type === "text") return block.text ?? ""
    if (block.type === "image") return "[image]"
    if (block.type === "tool_result" && results) return textOf(block.content, true)
    return ""
  }).filter(Boolean).join("\n")
}
