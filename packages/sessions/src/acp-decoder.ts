import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { AcpToolCalls, acpAttachment, acpShownDetails, acpToolFields, AcpToolUpdateSchema, type AcpToolFields, type AcpToolReading, type AcpToolUpdate } from "./acp-tool-details.js"
import { agentTitleFrom } from "./format.js"
import { continues, liveToolFinished, type LiveUpdate } from "./live-content.js"
import { normalizeAcpOptions, type AcpConfigOptionInput } from "./model-catalog.js"
import type { ModelOption, SessionSettings } from "./settings.js"
import { reportedEffects, type ReportedCall } from "./tool-effect-reading.js"
import type { ToolEffect } from "./tool-effects.js"
import { carryOnEvent, type TranscriptEvent } from "./events.js"
import { readPromptAttachments } from "./prompt-attachments.js"

const RawSchema = z.json().catch(null)
type Raw = z.infer<typeof RawSchema>

/** What an update says about the session: its mode, options, settings or title. */
export interface AcpSessionPatch {
  currentMode?: string
  configOptions?: ModelOption[]
  settings?: SessionSettings
  title?: string
}

/**
 * One ACP update in the vocabulary every harness shares: content, session
 * state, or a kind with no meaning here, kept with its record. Mako's live
 * client folds these into the desk's `Decoded`; a store that kept the wire
 * folds the content into saved history.
 */
export type AcpDecoded =
  | { kind: "update"; update: LiveUpdate }
  | { kind: "state"; patch: AcpSessionPatch }
  | { kind: "unknown"; type: string; reason: "unknown"; raw: Raw }

const content = (update: LiveUpdate): AcpDecoded => ({ kind: "update", update })

/** A person's words as a replay sends them back, with the files Mako named in them as attachments. */
function userWords(said: string): Extract<LiveUpdate, { kind: "user" }> {
  const { text, attachments } = readPromptAttachments(said)
  return attachments.length ? { kind: "user", text, attachments } : { kind: "user", text }
}
const state = (patch: AcpSessionPatch): AcpDecoded => ({ kind: "state", patch })
const unknown = (type: string, raw: Raw): AcpDecoded => ({ kind: "unknown", type, reason: "unknown", raw })

export type AcpToolCallUpdate = Extract<SessionUpdate, { sessionUpdate: "tool_call" }>
export type AcpToolCallChange = Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }>
export type AcpUserChunk = Extract<SessionUpdate, { sessionUpdate: "user_message_chunk" }>

/** The plan handover a harness layers on ACP's updates, opened once per session. Pure. */
export interface AcpPlanDecoder {
  update(update: SessionUpdate, sessionId: string): LiveUpdate[]
}

/**
 * What a harness's updates mean beyond ACP's own fields. Each is pure, and
 * the same hooks read the live wire and a store that saved it.
 */
export interface AcpDecoderHooks<Plans extends AcpPlanDecoder = AcpPlanDecoder> {
  /** Native tool identity supplied by provider extensions to ACP metadata. */
  toolName?(tool: AcpToolCallUpdate): string | undefined
  /** A tool the agent reports `completed` that Mako shows failed, as a shell command that exited non-zero. */
  toolFailed?(update: AcpToolCallChange): boolean
  /** What the agent's tool updates mean beyond ACP's own fields. */
  toolReading?: AcpToolReading
  /**
   * Which harness's vocabulary reads a finished call's effects, and the
   * folder a call ran in when an update names it beyond ACP's own fields.
   * Without it a call reports none.
   */
  effects?: AcpEffectsReading
  /**
   * An agent message that is the agent's own report rather than its model's words, as the marker it draws: agy sends
   * the failure its executor gave up on as an agent message. Read whole from each chunk; `undefined` keeps it text.
   */
  agentMessage?(text: string): TranscriptEvent | undefined
  /** An update the agent sends only to redraw its own display and never keeps in its store; Mako leaves it out, so a session reads the same reopened. */
  transient?(notification: SessionNotification): boolean
  /**
   * A user message the agent replays on `session/load`, as its store reader
   * reads the same record: a turn the agent started itself, a command whose
   * effect is already drawn (`null`), or a steer's typed text. `undefined`
   * keeps it the person's message as sent.
   */
  replayedUser?(update: AcpUserChunk): LiveUpdate | null | undefined
  /**
   * An update the agent sends in another shape than it did live, on
   * `session/load` or in a store that saved that replay, restated as the one
   * it sent live; `null` for one that adds nothing once restated. `calls`
   * says which calls already showed a result.
   */
  restated?(update: SessionUpdate, calls: Pick<AcpToolCalls, "hasAnswered">): SessionUpdate | null | undefined
  /**
   * The agent's plan handover: proposed plans from its updates, and on the
   * live side the request whose approval builds one. Opened once per
   * session, since a harness may number a plan's revisions.
   */
  plans?(): Plans
}

export interface AcpEffectsReading {
  harness: string
  cwd?(update: AcpToolUpdate): string | undefined
}

/**
 * What each running call's updates have said that its effects are read
 * from, merged as ACP replaces fields: its tool, its input, its latest
 * result and output, its diffs, its exit and folder. A call's effects are
 * read once, from the update that ends it, so they are the same live and
 * from a store that kept the wire, however the agent split its updates.
 */
export class AcpCallEffects {
  private readonly calls = new Map<string, ReportedCall>()
  private readonly reading: AcpEffectsReading

  constructor(reading: AcpEffectsReading) {
    this.reading = reading
  }

  /**
   * The effects of call `id` once `status` ends it; undefined while it runs.
   * A `tool_call` (`opened`) starts the call over, with its tool's `name`.
   */
  read(id: string, update: AcpToolUpdate, fields: AcpToolFields, status: string | undefined, opened?: { name: string | undefined }): ToolEffect[] | undefined {
    let call = this.calls.get(id)
    if (!call || opened) {
      call = { harness: this.reading.harness }
      this.calls.set(id, call)
      if (this.calls.size > 1024) this.calls.delete(this.calls.keys().next().value ?? "")
    }
    if (opened?.name !== undefined) call.name = opened.name
    if (fields.title !== undefined) call.title = fields.title
    if (fields.kind !== undefined) call.acpKind = fields.kind
    if (fields.input !== undefined) call.input = fields.input
    if (fields.output !== undefined) call.output = fields.output
    if (update.rawOutput !== undefined) call.result = update.rawOutput
    if (fields.exitCode !== undefined) call.exitCode = fields.exitCode
    const diffs = fields.details?.flatMap((detail) => detail.type === "diff" ? [{ path: detail.path, oldText: detail.oldText, newText: detail.newText }] : [])
    if (diffs?.length) call.diffs = diffs
    const cwd = this.reading.cwd?.(update)
    if (cwd) call.cwd = cwd
    if (status === undefined || !liveToolFinished(status)) return undefined
    this.calls.delete(id)
    return reportedEffects(call)
  }
}

/** The settings a config option list reports as chosen; `model` is kept when the list names none. */
export function acpObservedSettings(options: AcpConfigOptionInput[], model?: string): SessionSettings {
  return observedSettings(normalizeAcpOptions(options), model)
}

function observedSettings(options: ModelOption[], model: string | undefined): SessionSettings {
  const settings: SessionSettings = { model, options: {} }
  for (const option of options) {
    if (option.current === undefined) continue
    if (option.id === "model" && option.kind === "select") settings.model = option.current
    else settings.options![option.id] = option.current
  }
  return settings
}

/** What an update needs beyond itself: the session's settings and the harness's reading of a tool. */
export interface AcpUpdateContext {
  settings?: SessionSettings
  toolName?: string
  /** The harness counts this finished tool as failed though its status does not say so. */
  toolFailed?: boolean
  /** The tool was stopped though its status says `failed`: the client had cancelled its turn (`AcpUpdateDecoder.update`). */
  toolCanceled?: boolean
  toolReading?: AcpToolReading
  /** The session's running tools, so an update keeps the details or links it doesn't resend; without it an update shows only its own. */
  tools?: AcpToolCalls
  /** The session's running calls, so the update that ends one carries its effects. */
  effects?: AcpCallEffects
}

/**
 * One ACP session update in the shared vocabulary. Pure, like every
 * decoder. Usage and the command list are the host's to read, so they
 * decode to nothing here; an unknown kind is reported as its own kind.
 */
export function decodeAcpUpdate(raw: SessionUpdate, context: AcpUpdateContext = {}): AcpDecoded[] {
  let update: LiveUpdate
  switch (raw.sessionUpdate) {
    case "user_message_chunk":
      // Replayed history (session/load streams the past back). Live user
      // turns are emitted by livePrompt itself; an agent's echo of one is
      // taken by `AcpUpdateDecoder.sent` before it reaches here.
      // Files Mako named in a prompt's words (`acpPromptBlocks`) are its attachments again.
      update = raw.content.type === "text"
        ? userWords(raw.content.text)
        : { kind: "user", text: "", attachments: [acpAttachment(raw.content)] }
      if (raw.messageId) update.messageId = raw.messageId
      break
    case "agent_message_chunk":
      update = raw.content.type === "text"
        ? { kind: "text", text: raw.content.text }
        : { kind: "attachment", attachment: acpAttachment(raw.content) }
      break
    case "agent_thought_chunk":
      update = raw.content.type === "text"
        ? { kind: "thinking", text: raw.content.text }
        : { kind: "attachment", attachment: acpAttachment(raw.content) }
      break
    case "tool_call": {
      const parsed = AcpToolUpdateSchema.parse(raw)
      const fields = acpToolFields(parsed, context.toolReading)
      if (context.toolCanceled) fields.status = "canceled"
      const { details, status } = context.tools ? context.tools.read(raw.toolCallId, fields) : shownAlone(fields)
      update = {
        kind: "tool",
        id: raw.toolCallId,
        title: fields.title ?? "tool",
        name: context.toolName,
        toolKind: raw.kind,
        status: status ?? "pending",
        input: fields.input,
        output: fields.output,
        details,
        attachments: fields.attachments,
      }
      const effects = context.effects?.read(raw.toolCallId, parsed, fields, update.status, { name: context.toolName })
      if (effects?.length) update.effects = effects
      break
    }
    case "tool_call_update": {
      const parsed = AcpToolUpdateSchema.parse(raw)
      const fields = acpToolFields(parsed, context.toolReading)
      if (context.toolCanceled) fields.status = "canceled"
      const { details, status } = context.tools ? context.tools.read(raw.toolCallId, fields) : shownAlone(fields)
      update = {
        kind: "tool-update",
        id: raw.toolCallId,
        title: fields.title,
        status: context.toolFailed ? "failed" : status,
        input: fields.input,
        output: fields.output,
        details,
        attachments: fields.attachments,
      }
      const effects = context.effects?.read(raw.toolCallId, parsed, fields, update.status)
      if (effects?.length) update.effects = effects
      break
    }
    case "plan":
      update = { kind: "plan", entries: (raw.entries ?? []).map((entry) => ({ content: entry.content, status: entry.status })) }
      break
    case "current_mode_update":
      return [state({ currentMode: raw.currentModeId })]
    case "config_option_update": {
      const configOptions = normalizeAcpOptions(raw.configOptions)
      return [state({ configOptions, settings: observedSettings(configOptions, context.settings?.model) })]
    }
    case "session_info_update": {
      // A cleared title keeps the one the thread has; `updatedAt` is the agent's own bookkeeping.
      const title = agentTitleFrom(raw.title ?? undefined)
      return title ? [state({ title })] : []
    }
    // The host reads these before forwarding: the context reading and the command list.
    case "usage_update":
    case "available_commands_update":
      return []
    default:
      return [unknown(raw.sessionUpdate, null)]
  }
  return (update.kind !== "text" && update.kind !== "user") || update.text || (update.kind === "user" && update.attachments?.length)
    ? [content(update)]
    : []
}

/** An update read without its call's earlier ones: only what it carries. */
function shownAlone(fields: AcpToolFields): Pick<AcpToolFields, "details" | "status"> {
  return { details: acpShownDetails(fields), status: fields.status }
}

/**
 * One ACP session's updates in the shared vocabulary: the protocol's own,
 * read through the harness's hooks, and the harness's plan handover layered
 * on them. Pure apart from its running tools and the plan decoder's own
 * state, so the live client, the fixture runner (`npm run test:decoders`)
 * and a store that saved the wire decode the same updates the same way.
 */
export class AcpUpdateDecoder<Plans extends AcpPlanDecoder = AcpPlanDecoder> {
  protected readonly plans: Plans | undefined
  private readonly tools = new AcpToolCalls()
  private readonly effects: AcpCallEffects | undefined
  private readonly hooks: AcpDecoderHooks<Plans> | undefined
  private readonly settings: () => SessionSettings | undefined
  /** The prompt Mako last sent, and how much of it the agent has echoed back (`sent`). */
  private echo: { text: string; seen: string; attachments: number } | undefined

  constructor(hooks: AcpDecoderHooks<Plans> | undefined, settings: () => SessionSettings | undefined = () => undefined) {
    this.hooks = hooks
    this.settings = settings
    this.plans = hooks?.plans?.()
    this.effects = hooks?.effects && new AcpCallEffects(hooks.effects)
  }

  /**
   * A prompt Mako sent, which it draws itself: its text, then its
   * attachments, as `acpPromptBlocks` sends them. An agent that echoes the
   * prompt back as `user_message_chunk`s (Grok 1.0.24 after every prompt;
   * Devin to a client that groups messages) draws nothing more. Chunks are
   * taken against the text, then one for each attachment, in order, until one
   * doesn't fit; that one, and everything after, draws as it would.
   */
  sent(text: string, attachments: number): void {
    this.echo = { text, seen: "", attachments }
  }

  /** Whether `update` is the next piece of the echo of the prompt Mako sent. */
  private echoed(update: AcpUserChunk): boolean {
    const echo = this.echo
    if (!echo) return false
    const seen = update.content.type === "text" ? echo.seen + update.content.text : undefined
    if (seen !== undefined && continues(echo.text, seen)) echo.seen = seen
    else if (seen === undefined && echo.seen === echo.text && echo.attachments > 0) echo.attachments -= 1
    else {
      this.echo = undefined
      return false
    }
    if (echo.seen === echo.text && echo.attachments === 0) this.echo = undefined
    return true
  }

  /**
   * A `session/update`. An unknown kind is `session/update/<kind>`, with the notification kept.
   *
   * `stopping`: the client has cancelled the prompt the update belongs to. ACP has no status for a call stopped that
   * way, so an agent reports it `failed` (agy 1.5.16 does, for the command it was running and each call queued behind
   * it, while its store keeps them `CANCELED`). ACP lets the client mark every unfinished call of a cancelled turn
   * cancelled, so a call reported `failed` then reads `canceled`, as a stopped call does from every harness.
   */
  update(notification: SessionNotification, stopping = false): AcpDecoded[] {
    if (this.hooks?.transient?.(notification)) return []
    const restated = this.hooks?.restated?.(notification.update, this.tools)
    if (restated === null) return []
    const update = restated ?? notification.update
    if (update.sessionUpdate === "user_message_chunk") {
      if (this.echoed(update)) return []
      // Mako's own prompt that carried a turn on (a model that stopped answering, a request that failed partway), replayed as the agent keeps it.
      const carried = update.content.type === "text" ? carryOnEvent(update.content.text) : undefined
      if (carried) return [content({ kind: "event", ...carried })]
      const read = this.hooks?.replayedUser?.(update)
      if (read === null) return []
      if (read) return [content(read)]
    }
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      const marker = this.hooks?.agentMessage?.(update.content.text)
      if (marker) return [content({ kind: "event", ...marker })]
    }
    const toolName = update.sessionUpdate === "tool_call" ? this.hooks?.toolName?.(update) : undefined
    const toolFailed = update.sessionUpdate === "tool_call_update" && update.status === "completed" && this.hooks?.toolFailed?.(update)
    const toolCanceled = stopping && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && update.status === "failed"
    const out = decodeAcpUpdate(update, { settings: this.settings(), toolName, toolFailed, toolCanceled, toolReading: this.hooks?.toolReading, tools: this.tools, effects: this.effects }).map((item) =>
      item.kind === "unknown" ? unknown(`session/update/${item.type}`, RawSchema.parse(notification)) : item)
    for (const plan of this.plans?.update(update, notification.sessionId) ?? []) out.push(content(plan))
    return out
  }
}
