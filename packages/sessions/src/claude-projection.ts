import type { SDKAssistantMessage, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import { attachmentFromUrl, type AttachmentContent, type ToolDetail } from "./content.js"
import type { LiveUpdate } from "./live-content.js"
import { messageEvent } from "./events.js"
import { claudeApiErrorEvent, claudeLocalCommand } from "./providers/claude-events.js"
import { claudeReviewReport } from "./review.js"
import { ReportedJson, reportedEffects } from "./tool-effect-reading.js"
import { todoDetails } from "./tool-plan.js"
import { mediaDetails } from "./turn-media.js"

function reviewDetails(input: string): ToolDetail[] | undefined {
  const report = claudeReviewReport(input)
  return report && [{ type: "review", ...report }]
}

const MAX_TOOL = 32 * 1024
const MAX_INLINE = 8 * 1024 * 1024
interface BlockSlot {
  index: number
  type: string
  toolId?: string
  finalized: boolean
}

/** An image or document block, in a prompt, a reply or a tool's result. */
interface ClaudeAttachmentBlock {
  type: "image" | "document"
  title?: string | null
  source: { type: string; media_type?: string; data?: string; url?: string; text?: string }
}

export function claudeAttachment(block: ClaudeAttachmentBlock): AttachmentContent {
  const { source } = block
  const name = block.title ?? block.type
  const mimeType = source.media_type ?? "application/octet-stream"
  if (source.url !== undefined) return attachmentFromUrl(name, mimeType, source.url)
  const data = source.data !== undefined
    ? source.type === "text" ? Buffer.from(source.data).toString("base64") : source.data
    : source.text !== undefined ? Buffer.from(source.text).toString("base64") : undefined
  if (data === undefined)
    return { type: "attachment", name, mimeType, source: { kind: "unavailable", reason: "The provider did not retain attachment bytes or a readable URL" } }
  if (data.length > MAX_INLINE)
    return { type: "attachment", name, mimeType, source: { kind: "unavailable", reason: "The attachment exceeds the preview limit" } }
  return { type: "attachment", name, mimeType, source: { kind: "inline", data } }
}

const PlanInputSchema = z.lazy(() => z.object({ plan: z.string().trim().min(1) }))
/** A `Read`'s file, which names the image it returned. */
const ReadInputSchema = z.lazy(() => z.object({ file_path: z.string().min(1) }))
/**
 * The MCP result's `_meta` Claude Code passes its SDK host beside a tool's
 * result and keeps in its transcript as `mcpMeta` (`savedMessage` reads it
 * into the same field); never the model's. Most results carry none, which
 * reads as `undefined` rather than failing a `safeParse`.
 */
const McpMetaSchema = z.lazy(() => z.object({ mcp_meta: z.object({ _meta: z.json() }).loose() }).optional().catch(undefined))

/** The file a `Read` call's input names. */
function readPath(input: string): string | undefined {
  try {
    return ReadInputSchema.safeParse(JSON.parse(input)).data?.file_path
  } catch {
    return undefined
  }
}

/**
 * What a slash command Claude Code ran itself printed (`/goal`): Claude Code
 * 2.1.283 streams it as a synthetic reply carrying the output it writes to
 * its transcript as a `local_command` line, under that line's uuid.
 */
const LocalCommandReplySchema = z.lazy(() => z.object({ local_command_source: z.string() }))
type ClaudeToolCall = Pick<Extract<SDKAssistantMessage["message"]["content"][number], { type: "tool_use" }>, "name" | "input" | "id">

export function claudeProposedPlan({ name, input, id }: ClaudeToolCall): LiveUpdate[] {
  if (name !== "ExitPlanMode") return []
  const parsed = PlanInputSchema.safeParse(input)
  return parsed.success ? [{ kind: "proposed-plan", id, text: parsed.data.plan, status: "proposed", replace: true }] : []
}

/**
 * The messages Claude withdrew: a fallback reply names the refused messages
 * it replaces, and the fallback notice at the turn's end lists them all.
 */
export function claudeRetracted(message: SDKMessage): readonly string[] {
  if (message.type === "assistant") return message.supersedes ?? []
  if (message.type === "system" && message.subtype === "model_refusal_fallback") return message.retracted_message_uuids ?? []
  return []
}

/**
 * Claude's messages as live updates: the one decoding of what Claude said
 * and did. The live session projects the SDK's messages; the store reader
 * projects its transcript's lines, which are the same messages saved.
 */
export class ClaudeProjection {
  private readonly streams = new Map<string, string>()
  private readonly blocks = new Map<string, BlockSlot[]>()
  private readonly finalized = new Set<string>()
  private readonly tools = new Map<string, { id: string; input: string }>()
  /** Each call's tool and whole input, by call id, for the effects its result completes. */
  private readonly calls = new Map<string, { name: string; input: string }>()
  /** The folder Claude runs in: its `init` live, each line's own saved (`at`). */
  private cwd?: string
  /** The blocks each SDK message put in the transcript, by the message's uuid, for Claude to retract. */
  private readonly sources = new Map<string, string[]>()
  /**
   * Blocks streamed this turn by API message id, until that message arrives
   * whole. A refused reply can stop mid-stream and never arrive: it then has
   * no uuid, and this is the only record of what it drew.
   */
  private readonly unfinished = new Map<string, Set<string>>()

  /** The folder `at` last named: what a decoder begun mid-turn starts from (`TurnPoint.state`). */
  get folder(): string | undefined {
    return this.cwd
  }

  /** The folder the session ran in when the next message was written; saved history sets it from each line. */
  at(cwd: string | undefined): void {
    if (cwd) this.cwd = cwd
  }

  reset(): void {
    this.streams.clear()
    this.blocks.clear()
    this.finalized.clear()
    this.tools.clear()
    this.sources.clear()
    this.unfinished.clear()
  }

  /**
   * Claude retried a refused reply on a fallback model and withdrew what the
   * refused one had sent: those messages' blocks leave the transcript, and
   * so does any reply that only streamed before it was refused. Call before
   * projecting `message`, whose own stream is never withdrawn.
   */
  withdraw(message: SDKMessage): LiveUpdate[] {
    const refusal =
      (message.type === "assistant" && message.supersedes !== undefined) ||
      (message.type === "system" && message.subtype === "model_refusal_fallback")
    if (!refusal) return []
    const own = message.type === "assistant" ? message.message.id : undefined
    const streamed = [...this.unfinished]
      .filter(([id]) => id !== own)
      .flatMap(([id, blocks]) => {
        this.unfinished.delete(id)
        return [...blocks]
      })
    return this.retract(claudeRetracted(message), streamed)
  }

  /** Unknown or already withdrawn uuids change nothing. */
  retract(uuids: readonly string[], streamed: readonly string[] = []): LiveUpdate[] {
    const ids = uuids.flatMap((uuid) => {
      const blocks = this.sources.get(uuid) ?? []
      this.sources.delete(uuid)
      return blocks
    })
    ids.push(...streamed.filter((id) => !ids.includes(id)))
    return ids.length ? [{ kind: "retract", ids }] : []
  }

  private streamed(message: string, id: string): void {
    let blocks = this.unfinished.get(message)
    if (!blocks) {
      blocks = new Set()
      this.unfinished.set(message, blocks)
      if (this.unfinished.size > 64)
        this.unfinished.delete(this.unfinished.keys().next().value ?? "")
    }
    blocks.add(id)
  }

  private remember(uuid: string, updates: LiveUpdate[]): LiveUpdate[] {
    const ids = updates.flatMap((update) =>
      (update.kind === "text" || update.kind === "thinking" || update.kind === "tool" || update.kind === "tool-update") && update.id ? [update.id] : [])
    if (ids.length === 0) return updates
    this.sources.set(uuid, ids)
    if (this.sources.size > 4096) this.sources.delete(this.sources.keys().next().value ?? "")
    return updates
  }

  private slots(id: string): BlockSlot[] {
    let slots = this.blocks.get(id)
    if (!slots) {
      slots = []
      this.blocks.set(id, slots)
      if (this.blocks.size > 1024)
        this.blocks.delete(this.blocks.keys().next().value ?? "")
    }
    return slots
  }

  project(message: SDKMessage): LiveUpdate[] {
    // Nested agent content belongs to that agent. Its parent tool result remains
    // in this transcript; flattening the nested stream creates a false answer.
    if (
      (message.type === "assistant" ||
        message.type === "user" ||
        message.type === "stream_event") &&
      message.parent_tool_use_id
    )
      return []
    if (message.type === "stream_event") {
      const parent = message.parent_tool_use_id ?? "main"
      const event = message.event
      if (event.type === "message_start") {
        this.streams.set(parent, event.message.id)
        if (this.streams.size > 1024)
          this.streams.delete(this.streams.keys().next().value ?? "")
        return []
      }
      const stream = this.streams.get(parent)
      if (!stream || !("index" in event)) return []
      const id = `${stream}:${event.index}`
      if (event.type === "content_block_start") {
        const slots = this.slots(stream)
        if (slots.length < 4096)
          slots.push({
            index: event.index,
            type: event.content_block.type,
            toolId:
              event.content_block.type === "tool_use"
                ? event.content_block.id
                : undefined,
            finalized: false,
          })
      }
      if (
        event.type === "content_block_start" &&
        event.content_block.type === "tool_use"
      ) {
        const tool = event.content_block
        this.streamed(stream, tool.id)
        this.tools.set(id, { id: tool.id, input: "" })
        if (this.tools.size > 4096)
          this.tools.delete(this.tools.keys().next().value ?? "")
        return [
          {
            kind: "tool",
            id: tool.id,
            title: tool.name,
            name: tool.name,
            status: "running",
          },
        ]
      }
      if (event.type !== "content_block_delta") return []
      if (event.delta.type === "text_delta") {
        this.streamed(stream, id)
        return [{ kind: "text", id, text: event.delta.text }]
      }
      if (event.delta.type === "thinking_delta") {
        this.streamed(stream, id)
        return [{ kind: "thinking", id, text: event.delta.thinking }]
      }
      if (event.delta.type === "input_json_delta") {
        const tool = this.tools.get(id)
        if (!tool || tool.input.length >= MAX_TOOL) return []
        const kept = event.delta.partial_json.slice(0, MAX_TOOL - tool.input.length)
        tool.input += kept
        return [{ kind: "tool-update", id: tool.id, inputAppend: kept }]
      }
      return []
    }
    if (message.type === "system" && message.subtype === "init") {
      this.at(message.cwd)
      return []
    }
    if (message.type === "result") {
      // A stream still unfinished here was abandoned (`aborted_streaming`: a
      // steer or a stop landed while it streamed). Claude never ran or saved
      // it, so it leaves the transcript as it never entered Claude's own.
      const abandoned = [...this.unfinished.values()].flatMap((blocks) => [...blocks])
      this.unfinished.clear()
      return abandoned.length ? [{ kind: "retract", ids: abandoned }] : []
    }
    if (message.type === "assistant") {
      this.unfinished.delete(message.message.id)
      if (this.finalized.has(message.uuid)) return []
      this.finalized.add(message.uuid)
      if (this.finalized.size > 4096)
        this.finalized.delete(this.finalized.values().next().value ?? "")
      const text = (): string => message.message.content.map((block) => block.type === "text" ? block.text : "").join("")
      if (message.error) return [{ kind: "event", ...claudeApiErrorEvent(message.error, text()), source: { harness: "claude", record: message.uuid } }]
      // Claude Code composes this filler itself for a turn with nothing to answer.
      if (message.message.model === "<synthetic>" && text().trim() === "No response requested.") return []
      // A command's output is the notice its transcript draws, not a reply. Parsed only where it's named: a failed parse on every reply builds an error each time.
      const local = Object.hasOwn(message, "local_command_source") ? LocalCommandReplySchema.safeParse(message).data : undefined
      if (local) {
        const printed = claudeLocalCommand(local.local_command_source)
        if (printed.kind !== "output" || !printed.output) return []
        const notice = messageEvent("Notice", printed.output, printed.failed ? "warning" : undefined)
        return [{ kind: "event", ...notice, source: { harness: "claude", record: message.uuid } }]
      }
      const slots = this.slots(message.message.id)
      return this.remember(message.uuid, message.message.content.flatMap((block): LiveUpdate[] => {
        let slot = slots.find(
          (candidate) =>
            !candidate.finalized &&
            candidate.type === block.type &&
            (block.type !== "tool_use" || candidate.toolId === block.id)
        )
        if (!slot) {
          slot = {
            index: (slots.at(-1)?.index ?? -1) + 1,
            type: block.type,
            finalized: false,
          }
          if (slots.length < 4096) slots.push(slot)
        }
        slot.finalized = true
        const id = `${message.message.id}:${slot.index}`
        if (block.type === "text")
          return [{ kind: "text", id, text: block.text, replace: true }]
        if (block.type === "thinking")
          return [{ kind: "thinking", id, text: block.thinking, replace: true }]
        if (block.type === "tool_use") {
          const input = JSON.stringify(block.input)
          this.calls.set(block.id, { name: block.name, input })
          if (this.calls.size > 4096) this.calls.delete(this.calls.keys().next().value ?? "")
          const details = block.name === "TodoWrite" ? todoDetails(input) : block.name === "ReportFindings" ? reviewDetails(input) : undefined
          return [
            { kind: "tool", id: block.id, title: block.name, name: block.name, status: "running", input, ...details && { details } },
            ...claudeProposedPlan(block),
          ]
        }
        return []
      }))
    }
    if (message.type === "user" && Array.isArray(message.message.content)) {
      // Claude writes one result a message; its structured result (`tool_use_result`) is that call's.
      const single = message.message.content.filter((block) => block.type === "tool_result").length === 1
      const results = message.message.content.flatMap((block): LiveUpdate[] => {
        if (block.type !== "tool_result") return []
        const text: string[] = []
        const attachments: AttachmentContent[] = []
        if (Array.isArray(block.content)) {
          for (const part of block.content) {
            if (part.type === "text") text.push(part.text)
            else if (part.type === "image" || part.type === "document") attachments.push(claudeAttachment(part))
          }
        } else if (block.content) text.push(block.content)
        const output = text.join("\n")
        const update: LiveUpdate = {
          kind: "tool-update",
          id: block.tool_use_id,
          status: block.is_error ? "failed" : "completed",
          output,
          attachments,
        }
        const call = this.calls.get(block.tool_use_id)
        if (single) {
          const details = mediaDetails(McpMetaSchema.parse(message)?.mcp_meta._meta)
          if (details.length) update.details = details
        }
        if (call) {
          this.calls.delete(block.tool_use_id)
          // Claude names an image `Read` returned "image"; it is the file it read.
          const read = call.name === "Read" ? readPath(call.input) : undefined
          const name = read?.split("/").at(-1)
          if (name) for (const [index, attachment] of attachments.entries()) if (attachment.name === "image") attachments[index] = { ...attachment, name }
          const result = single ? ReportedJson.safeParse(message.tool_use_result).data : undefined
          const effects = reportedEffects({ harness: "claude", ...call, output, result, cwd: this.cwd })
          if (effects.length) update.effects = effects
        }
        return [update]
      })
      return message.uuid ? this.remember(message.uuid, results) : results
    }
    return []
  }
}
