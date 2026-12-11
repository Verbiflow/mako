import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { DevinCallMetrics, devinStoredTokens } from "@mako/sessions/harnesses"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { TraceCompaction, TraceLayer, TraceResponse, TraceTruncation } from "../../contracts/model-trace.js"
import { deliveredOf, namedLayers, type RecordedTurn, type RecordedTurns } from "../model-trace.js"
import { detail, maybe, timeOf, usageOf } from "../trace-records.js"

/**
 * What Devin's model saw, from its CLI store. Each session is a forest of message nodes; its main chain is the
 * conversation, and Devin starts a new chain when it compacts: system messages, then a system message holding the
 * summary, whose node names the node the earlier chain ends at (`summarized_from`). So the chain is read with each
 * earlier one before it. Its system messages are the context the model got (its system prompt, the rules and skills it
 * loaded, the summary), the person's messages are what was delivered, and each answer carries its model, request id,
 * finish reason and usage. A compaction mid-turn adds the new chain's system messages the turn hadn't seen. A user message Devin wrote itself (asking for a summary, say) isn't the person's
 * (`is_user_input`), and an answer without tool calls ends its turn.
 */

const Text = z.string()
const Part = z.lazy(() => z.looseObject({ type: maybe(Text), text: maybe(Text) }))
const Message = z.lazy(() => z.looseObject({
  message_id: maybe(Text),
  role: maybe(Text),
  content: maybe(z.union([Text, z.array(Part)])),
  tool_calls: maybe(z.array(z.json())),
  metadata: maybe(z.looseObject({
    created_at: maybe(Text),
    request_id: maybe(Text),
    generation_model: maybe(Text),
    finish_reason: maybe(Text),
    is_user_input: maybe(z.boolean()),
    metrics: maybe(DevinCallMetrics),
    extensions: maybe(z.looseObject({ "devin-rs/summary": maybe(z.looseObject({ source: maybe(Text) })) })),
  })),
}))
const NodeMetadata = z.lazy(() => z.looseObject({ summarized_from: maybe(z.number()) }))
const Row = z.lazy(() => z.object({ node_id: z.number(), parent_node_id: z.number().nullable(), chat_message: Text, metadata: Text.nullable(), created_at: z.number().nullable() }))
const Json = z.lazy(() => z.json())
const Head = z.lazy(() => z.object({ main_chain_id: z.number().nullable() }))
type Node = { parent: number | null; message: z.output<typeof Message>; summarizedFrom: number | undefined; at?: number }

/** Cuts Devin marks where it left part of a text out (`[additional skills truncated; …]`). */
const CUT = /\[[^\]\n]{0,80}truncated[^\]\n]{0,200}\]/i

interface Building extends RecordedTurn {
  /** Whether its last answer ended the turn: a person's message after it opens the next. */
  ended: boolean
  /** The system messages the model saw through the turn, each once, Mako's not yet named among them. */
  seen: TraceLayer[]
}

/** Reads the session `path` names (`…/sessions.db#<session>`) from Devin's store, as `stores` opens it, into its turns. */
export function readDevinModelTrace(stores: NativeStores, path: string): Promise<RecordedTurns> {
  const at = path.lastIndexOf("#")
  const session = path.slice(at + 1).split("/")[0] ?? ""
  const source = `Devin's store, ${path.slice(0, at)}, session ${session}`
  const db = stores.open(path.slice(0, at))
  try {
    return Promise.resolve({ source, turns: turnsOf(mainChain(db, session)) })
  } finally {
    db.close()
  }
}

/** The session's main chain, oldest first, each earlier chain a compaction summarized before it. */
function mainChain(db: DatabaseSync, session: string): Node[] {
  const head = Head.safeParse(db.prepare("SELECT main_chain_id FROM sessions WHERE id = ?").get(session)).data?.main_chain_id
  const read = new Set<number>()
  const chain = (leaf: number | null | undefined): Node[] => {
    if (leaf === null || leaf === undefined || read.has(leaf)) return []
    read.add(leaf)
    const rows = db.prepare(
      `WITH RECURSIVE chain(node_id, parent_node_id, chat_message, metadata, created_at, depth) AS (
         SELECT node_id, parent_node_id, chat_message, metadata, created_at, 0 FROM message_nodes WHERE session_id = ? AND node_id = ?
         UNION ALL
         SELECT m.node_id, m.parent_node_id, m.chat_message, m.metadata, m.created_at, chain.depth + 1
         FROM message_nodes m JOIN chain ON m.node_id = chain.parent_node_id WHERE m.session_id = ?
       )
       SELECT node_id, parent_node_id, chat_message, metadata, created_at FROM chain ORDER BY depth DESC`,
    ).all(session, leaf, session)
    const nodes = rows.flatMap((row): Node[] => {
      const parsed = Row.safeParse(row).data
      const message = parsed && Message.safeParse(parseJson(parsed.chat_message)).data
      if (!parsed || !message) return []
      const at = timeOf(message.metadata?.created_at) ?? (parsed.created_at === null ? undefined : parsed.created_at * 1000)
      return [{ parent: parsed.parent_node_id, message, summarizedFrom: NodeMetadata.safeParse(parseJson(parsed.metadata)).data?.summarized_from, ...at !== undefined && { at } }]
    })
    const earlier = nodes.find((node) => node.summarizedFrom !== undefined)?.summarizedFrom
    return [...chain(earlier), ...nodes]
  }
  return chain(head)
}

function turnsOf(nodes: readonly Node[]): RecordedTurn[] {
  const turns: Building[] = []
  /** The system messages of the chain now: a new chain, after a compaction, starts them again. */
  let system: TraceLayer[] = []
  let cuts: TraceTruncation[] = []
  let pending: TraceCompaction[] = []
  /** Messages since the chain began, to count what a compaction kept word for word. */
  let since = 0
  let current: Building | undefined
  for (const node of nodes) {
    const { message } = node
    const text = textOf(message.content)
    if (node.parent === null) {
      system = []
      cuts = []
      since = 0
    }
    const summary = message.metadata?.extensions?.["devin-rs/summary"]
    if (message.role === "system" && (summary || node.summarizedFrom !== undefined)) {
      const compaction: TraceCompaction = { ...node.at !== undefined && { at: node.at }, ...summary?.source && { trigger: summary.source }, summary: text, tailKept: since }
      if (current && !current.ended) current.trace.compactions.push(compaction)
      else pending.push(compaction)
    } else if (message.role === "system") {
      const layer = layerOf(text)
      system.push(layer)
      const cut = CUT.exec(text)
      if (cut) cuts.push({ what: layer.label, detail: `Devin left part of it out: ${cut[0]}` })
      if (current && !current.ended && !current.seen.some((each) => each.text === text)) {
        current.seen.push(layer)
        current.trace.layers = namedLayers(current.seen)
      }
    } else if (message.role === "user" && message.metadata?.is_user_input === true) {
      since += 1
      if (current && !current.ended) {
        current.trace.delivered.push(deliveredOf("steer", text, node.at))
        continue
      }
      const delivered = deliveredOf("prompt", text, node.at)
      current = {
        ids: message.message_id ? [message.message_id] : [],
        ...node.at !== undefined && { at: node.at },
        words: delivered.words,
        ended: false,
        seen: [...system],
        trace: { layers: namedLayers(system), delivered: [delivered], compactions: pending, truncations: [...cuts], responses: [] },
      }
      pending = []
      turns.push(current)
    } else {
      since += 1
      if (!current) continue
      if (message.role === "assistant") {
        current.trace.responses.push(responseOf(message, node.at))
        if (!message.tool_calls?.length) current.ended = true
        continue
      }
      const cut = CUT.exec(text)
      if (cut) current.trace.truncations.push({ what: "A tool's output", detail: `Devin left part of it out: ${cut[0]}` })
    }
  }
  return turns.map((turn): RecordedTurn => ({ ids: turn.ids, ...turn.at !== undefined && { at: turn.at }, words: turn.words, trace: turn.trace }))
}

function responseOf(message: z.output<typeof Message>, at: number | undefined): TraceResponse {
  const metadata = message.metadata
  const response: TraceResponse = { ...at !== undefined && { at }, details: [] }
  if (metadata?.generation_model) response.model = metadata.generation_model
  if (metadata?.request_id) response.id = metadata.request_id
  if (metadata?.finish_reason) response.stop = metadata.finish_reason
  const usage = metadata?.metrics && usageOf(devinStoredTokens(metadata.metrics))
  if (usage) response.usage = usage
  detail(response.details, "tool calls", message.tool_calls?.length || undefined)
  return response
}

/** A system message as a layer, named by what Devin puts in it. */
function layerOf(text: string): TraceLayer {
  const named = (label: string, by: TraceLayer["by"] = "harness"): TraceLayer => ({ by, label, slot: "system", text })
  if (text.startsWith("You are Devin")) return named("Devin's system prompt")
  if (text.startsWith("Available subagent profiles")) return named("Subagent profiles")
  if (text.startsWith("<system_info>")) return named("System info")
  if (text.startsWith("<rules")) return named("The rules Devin loaded", "person")
  if (text.startsWith("<available_rules>")) return named("Rules it can read")
  if (text.startsWith("<available_skills>")) return named("Skills")
  return named("System message")
}

function textOf(content: z.output<typeof Message>["content"]): string {
  if (content === undefined) return ""
  if (!Array.isArray(content)) return String(content)
  return content.map((part) => (part.type === "image" ? "[image]" : part.text ?? "")).filter(Boolean).join("\n")
}

function parseJson(text: string | null): z.core.util.JSONType | undefined {
  if (!text) return undefined
  try {
    return Json.parse(JSON.parse(text))
  } catch {
    return undefined
  }
}
