import { z } from "zod"
import {
  AttachmentContentSchema,
  ToolDetailSchema,
  ProposedPlanSchema,
  MAX_PROPOSED_PLAN_LENGTH,
  type AttachmentContent,
  type ToolDetail,
} from "./content.js"
import { sameNearLimit, sameSetupEvent } from "./events.js"
import { type ToolEffect } from "./tool-effects.js"
import { effects, joined, MakoCommandSchema, plan, providerTurnFields, RecordRefSchema, ReplyPhaseSchema, transcriptEventFields as transcriptEvent, unfinished, type Entry, type EntryOf } from "./entries.js"

/** A moment in epoch milliseconds, stamped by the host where it received or sent the content. */
const at = z.number().nonnegative().optional()
/**
 * The stream frames the update was decoded from (`Entry.stream`). The block
 * an update places names its frames and those of each update before it.
 */
const stream = RecordRefSchema.optional()
const providerTurn = { ...providerTurnFields, at, stream }
export const LiveUpdateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  ProposedPlanSchema.omit({ type: true }).extend({
    kind: z.literal("proposed-plan"),
    text: z.string(),
    replace: z.boolean().optional(),
    stream,
  }),
  z.object({
    kind: z.literal("user"),
    steeringFor: z.string().optional(),
    command: MakoCommandSchema.optional(),
    provider: z.string().optional(),
    requestId: z.string().optional(),
    /** When the host sent it (epoch milliseconds), stamped where it is sent so the reducer never reads a clock. */
    at,
    /** The harness's id for the message; a chunk right after one with the same id continues it. */
    messageId: z.string().optional(),
    contextFiles: z.array(z.string()).optional(),
    text: z.string(),
    attachments: z.array(AttachmentContentSchema).optional(),
    stream,
  }),
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    /** The harness's word for what the reply is (`ReplyPhase`), where it gives one: carried by its record, not its deltas. */
    phase: ReplyPhaseSchema.optional(),
    id: z.string().optional(),
    replace: z.boolean().optional(),
    stream,
  }),
  z.object({
    kind: z.literal("thinking"),
    text: z.string(),
    id: z.string().optional(),
    replace: z.boolean().optional(),
    stream,
  }),
  z.object({
    kind: z.literal("attachment"),
    attachment: AttachmentContentSchema,
    stream,
  }),
  z.object({
    kind: z.literal("tool"),
    id: z.string(),
    title: z.string(),
    /** The harness's own tool name, which `identifyTool` resolves; ACP calls it nothing. */
    name: z.string().optional(),
    /** ACP's kind for the call (`execute`, `read`), when the harness speaks ACP. */
    toolKind: z.string().optional(),
    status: z.string(),
    input: z.string().optional(),
    output: z.string().optional(),
    details: z.array(ToolDetailSchema).optional(),
    attachments: z.array(AttachmentContentSchema).optional(),
    unfinished,
    effects,
    /** When the host first saw the call; a later `tool` for the same call keeps the first. */
    at,
    /** When the host first saw it finished (`liveToolFinished`). */
    endedAt: at,
    stream,
  }),
  z.object({
    kind: z.literal("tool-update"),
    id: z.string(),
    title: z.string().optional(),
    status: z.string().optional(),
    /** The whole input; it wins over `inputAppend`. */
    input: z.string().optional(),
    /** Text that continues the input the call has. */
    inputAppend: z.string().optional(),
    /** The whole output; it wins over `outputAppend`. */
    output: z.string().optional(),
    /** Text that continues the output. */
    outputAppend: z.string().optional(),
    details: z.array(ToolDetailSchema).optional(),
    attachments: z.array(AttachmentContentSchema).optional(),
    unfinished,
    effects,
    endedAt: at,
    stream,
  }),
  z.object({ kind: z.literal("plan"), entries: plan, stream }),
  /**
   * The provider started a turn on its own; `reason` is what it reported as
   * the cause, in its words, `cause` what settled when it says, and `body`
   * what the work left to read. `at` is when the host learned of it.
   */
  z.object({ kind: z.literal("provider-turn"), ...providerTurn }),
  /**
   * A marker the provider gave the conversation (`TranscriptEvent`); a saved
   * history's `event` entry. `id` names the native event it came from: the
   * same id again in the turn replaces the marker, so a replayed or amended
   * event is drawn once. A setup marker the conversation already shows is
   * dropped, whichever turn or session start reports it again.
   * `completes`: what the harness measured later completes the marker it
   * drew under `id`, wherever it sits, in an earlier turn too (Cursor's
   * summary, measured by the next run); with no such marker in these blocks
   * (a reopened conversation shows it from the record) it draws nothing.
   */
  z.object({
    kind: z.literal("event"),
    id: z.string().optional(),
    completes: z.literal(true).optional(),
    ...transcriptEvent,
    stream,
  }),
  /** The provider withdrew content it had sent: the turn's text, thinking and tool blocks with these ids go. */
  z.object({ kind: z.literal("retract"), ids: z.array(z.string()).min(1) }),
]))
export type LiveUpdate = z.infer<typeof LiveUpdateSchema>

/**
 * Whether the host draws `update` while a conversation it already shows is
 * opening. A harness resuming its session replays the history then, which
 * the saved history already shows; only a setup notice is about this launch.
 */
export function drawnWhileOpening(update: LiveUpdate): boolean {
  return update.kind === "event" && update.setup === true
}

/** A `provider-turn` update as its entry, without the fields it left unset. */
function providerTurnBlock(update: Extract<LiveUpdate, { kind: "provider-turn" }>): Entry {
  const block: EntryOf<"provider-turn"> = { type: "provider-turn", reason: update.reason }
  if (update.cause) block.cause = update.cause
  if (update.body) block.body = update.body
  if (update.at !== undefined) block.at = update.at
  if (update.source) block.source = update.source
  return block
}

/**
 * A call has ended once its status is one of these; providers spell them
 * differently. A saved call whose record holds no result yet has none: its
 * session may still be running it.
 */
export function liveToolFinished(status: string | undefined): boolean {
  return status !== undefined && (status === "failed" || /cancel|complete|done/i.test(status))
}

/** The words a row names a call by: the harness's title, else its tool's name. */
export function toolTitle(entry: EntryOf<"tool">): string {
  return entry.title ?? entry.name ?? ""
}

/** A block that opens a turn: the user's prompt, or the cause of one the provider started itself. */
export function isTurnStart(block: Entry | undefined): boolean {
  return (
    (block?.type === "user" && !block.steeringFor) ||
    block?.type === "provider-turn"
  )
}

/**
 * Each reduction's result: the blocks it began from, by the token `sources`
 * gives them, and the first index it changed. A `WeakRef` would keep each
 * array it names, and every block only that array held, alive until the job
 * ends, so a reader folding a conversation's batches in one go held them all.
 */
const changes = new WeakMap<Entry[], { source: object; from: number }>()
const sources = new WeakMap<Entry[], object>()

/** Where a reduction left its turn's blocks found by id and by name, for the next batch reduced onto what it made. */
interface TurnIndex {
  length: number
  turnStart: number
  tools: Map<string, number>
  named: Map<string, number>
}
/**
 * Each reduction's index of its result's current turn, taken by the next reduction onto that result. A long turn's
 * scan of every block on each flush was most of a streaming conversation's reduce. Taken once: a second reduction onto
 * the same blocks indexes the turn again.
 */
const turnIndexes = new WeakMap<Entry[], TurnIndex>()

export function changedEntryStart(
  previous: Entry[],
  next: Entry[]
): number {
  if (previous === next) return next.length
  const change = changes.get(next)
  if (change !== undefined && change.source === sources.get(previous)) return change.from
  let index = 0
  while (
    index < previous.length &&
    index < next.length &&
    previous[index] === next[index]
  )
    index++
  return index
}

export function mergeLiveUpdates(
  previous: LiveUpdate | undefined,
  next: LiveUpdate
): LiveUpdate | undefined {
  if (!previous || previous.kind !== next.kind) return undefined
  if (
    (next.kind === "text" || next.kind === "thinking") &&
    (previous.kind === "text" || previous.kind === "thinking") &&
    previous.id === next.id
  ) {
    const merged: LiveUpdate = {
      ...next,
      text: next.replace ? next.text : previous.text + next.text,
      replace: next.replace || previous.replace,
    }
    const phase = next.kind === "text" && previous.kind === "text" ? next.phase ?? previous.phase : undefined
    if (phase && merged.kind === "text") merged.phase = phase
    const frames = joined(previous.stream, next.stream)
    if (frames) merged.stream = frames
    return merged
  }
  if (
    previous.kind === "tool-update" &&
    next.kind === "tool-update" &&
    previous.id === next.id
  ) {
    const input = mergeStream(previous.input, previous.inputAppend, next.input, next.inputAppend)
    const output = mergeStream(previous.output, previous.outputAppend, next.output, next.outputAppend)
    const merged: LiveUpdate = {
      ...previous,
      title: next.title ?? previous.title,
      status: next.status ?? previous.status,
      input: input.whole,
      inputAppend: input.append,
      output: output.whole,
      outputAppend: output.append,
      details: next.details ?? previous.details,
      attachments: next.attachments ?? previous.attachments,
      effects: next.effects ?? previous.effects,
      endedAt: previous.endedAt ?? next.endedAt,
    }
    if (next.unfinished) merged.unfinished = true
    const frames = joined(previous.stream, next.stream)
    if (frames) merged.stream = frames
    return merged
  }
  return undefined
}

/** One field of an update: its whole new value, or what continues the current one. */
interface FieldChange {
  whole?: string
  append?: string
}

/** Two updates to one field as one: applying the result equals applying both in turn. */
function mergeStream(
  whole: string | undefined,
  append: string | undefined,
  nextWhole: string | undefined,
  nextAppend: string | undefined
): FieldChange {
  if (nextWhole !== undefined) return { whole: nextWhole }
  if (nextAppend === undefined) return { whole, append }
  if (whole !== undefined) return { whole: whole + nextAppend }
  return { append: (append ?? "") + nextAppend }
}

/** A field's value after an update: the whole value, or the current one continued. */
function streamed(current: string | undefined, whole: string | undefined, append: string | undefined): string | undefined {
  if (whole !== undefined) return whole
  if (append === undefined) return current
  return (current ?? "") + append
}

/**
 * Whether `text` begins with `start`: what a streamed value sent whole again
 * is checked by, against all it held before. V8's `startsWith` compares one
 * character at a time, and equal-length strings compare in blocks, about 40
 * times faster on a command's output resent with every line.
 */
export function continues(text: string, start: string): boolean {
  return text.length >= start.length && text.slice(0, start.length) === start
}

/**
 * How a field travels when its whole value is sent again: nothing when it
 * is unchanged, the new end when it continues the current value, the whole
 * value otherwise.
 */
function streamForm(current: string | undefined, whole: string | undefined): { whole?: string; append?: string } | undefined {
  if (whole === undefined || current === undefined) return undefined
  if (whole === current) return {}
  if (whole.length > current.length && continues(whole, current)) return { append: whole.slice(current.length) }
  return undefined
}

/** Updates waiting for the next batch, and about how many characters they carry. */
export interface LivePending {
  updates: LiveUpdate[]
  pendingCharacters: number
}

/** A batch flushes before it holds more than this many updates or characters. */
const LIVE_BATCH_LIMITS = { updates: 128, characters: 256_000 } as const

/**
 * Adds `update` to the batch, merged into the last update when it continues
 * it. `full`: the batch must flush first, and `update` was not added.
 */
export function queueLiveUpdate(pending: LivePending, update: LiveUpdate): "queued" | "full" {
  const last = pending.updates.at(-1)
  const merged = mergeLiveUpdates(last, update)
  if (last && merged) {
    const characters = pending.pendingCharacters - liveUpdateWeight(last) + liveUpdateWeight(merged)
    if (characters <= LIVE_BATCH_LIMITS.characters) {
      pending.updates[pending.updates.length - 1] = merged
      pending.pendingCharacters = characters
      return "queued"
    }
  }
  const characters = liveUpdateWeight(update)
  if (pending.updates.length && (pending.updates.length >= LIVE_BATCH_LIMITS.updates || pending.pendingCharacters + characters > LIVE_BATCH_LIMITS.characters))
    return "full"
  pending.updates.push(update)
  pending.pendingCharacters += characters
  return "queued"
}

/** About how many characters an update adds to a batch, without serializing it. */
export function liveUpdateWeight(update: LiveUpdate): number {
  switch (update.kind) {
    case "text":
    case "thinking":
    case "proposed-plan":
      return 32 + update.text.length
    case "user":
      return 64 + update.text.length + attachmentsWeight(update.attachments)
    case "attachment":
      return 32 + attachmentWeight(update.attachment)
    case "tool":
    case "tool-update":
      return 64 + update.id.length + (update.title?.length ?? 0) +
        (update.input?.length ?? 0) + (update.output?.length ?? 0) +
        (update.kind === "tool-update" ? (update.inputAppend?.length ?? 0) + (update.outputAppend?.length ?? 0) : 0) +
        detailsWeight(update.details) + attachmentsWeight(update.attachments) + effectsWeight(update.effects)
    case "plan":
      return 32 + planWeight(update.entries)
    case "provider-turn":
      return 32 + update.reason.length + (update.body?.length ?? 0)
    case "event":
      return 64 + update.label.length + (update.detail?.length ?? 0) + (update.body?.length ?? 0)
    case "retract":
      return 32 + update.ids.reduce((sum, id) => sum + id.length + 3, 0)
  }
}

function planWeight(entries: readonly { content: string; status: string }[]): number {
  return entries.reduce((sum, entry) => sum + 32 + entry.content.length + entry.status.length, 0)
}

function detailsWeight(details: readonly ToolDetail[] | undefined): number {
  let sum = 0
  for (const detail of details ?? []) {
    switch (detail.type) {
      case "diff":
        sum += 48 + detail.path.length + (detail.oldText?.length ?? 0) + detail.newText.length
        break
      case "terminal":
        sum += 32 + detail.terminalId.length
        break
      case "location":
        sum += 48 + detail.path.length
        break
      case "plan":
        sum += 32 + planWeight(detail.entries)
        break
    }
  }
  return sum
}

function effectsWeight(effects: readonly ToolEffect[] | undefined): number {
  let sum = 0
  for (const effect of effects ?? []) {
    switch (effect.kind) {
      case "create":
      case "write":
        sum += 32 + effect.path.length + (effect.content?.length ?? 0)
        break
      case "modify":
        sum += 32 + effect.path.length + (effect.patch?.length ?? 0) + (effect.edits?.reduce((total, edit) => total + 16 + edit.old.length + edit.new.length, 0) ?? 0)
        break
      case "delete":
      case "read":
        sum += 32 + effect.path.length
        break
      case "rename":
        sum += 32 + effect.from.length + effect.to.length
        break
      case "command":
        sum += 64 + effect.command.length + (effect.cwd?.length ?? 0) + (effect.named?.reduce((total, path) => total + path.length + 3, 0) ?? 0)
        break
    }
  }
  return sum
}

function attachmentsWeight(attachments: readonly AttachmentContent[] | undefined): number {
  let sum = 0
  for (const attachment of attachments ?? []) sum += attachmentWeight(attachment)
  return sum
}

function attachmentWeight(attachment: AttachmentContent): number {
  const base = 64 + attachment.name.length + attachment.mimeType.length + (attachment.id?.length ?? 0)
  switch (attachment.source.kind) {
    case "file":
      return base + attachment.source.path.length + (attachment.source.originalPath?.length ?? 0)
    case "url":
      return base + attachment.source.url.length
    case "inline":
      return base + attachment.source.data.length
    case "unavailable":
      return base + attachment.source.reason.length
  }
}

/** What a tool block gained this batch through appends alone; see `deliverLiveUpdates`. */
export interface ToolGrowth {
  input?: string
  output?: string
}

export const ToolGrowthSchema = z.lazy(() => z.object({ input: z.string().optional(), output: z.string().optional() }))

/** The tool block after `growth`, by the rule a `tool-update` append follows. */
export function growTool(block: Extract<Entry, { type: "tool" }>, growth: ToolGrowth): Extract<Entry, { type: "tool" }> {
  return {
    ...block,
    input: streamed(block.input, undefined, growth.input),
    output: streamed(block.output, undefined, growth.output),
  }
}

/** One batch as the host delivers it; see `deliverLiveUpdates`. */
interface LiveDelivery {
  blocks: Entry[]
  /** The updates as they travel: each whole value that continues its block's is sent as the new end. */
  updates: LiveUpdate[]
  /**
   * Tool blocks, by index, whose input and output only grew by appends and
   * whose other fields stayed as they were, so storage can append too.
   */
  grown: Map<number, ToolGrowth>
  /**
   * The indexes in the blocks the batch began with of those it withdrew, ascending: a count of those blocks that stand
   * for something else, such as what a base covers, goes down by the ones under it.
   */
  withdrawn: number[]
}

/**
 * Called for each block a reduction places: `previous` is the block it
 * replaced, absent for a new one, and `update` the index of the update that
 * placed it. A saved history keeps what blocks don't carry, such as when each
 * was written, by it.
 */
type LivePlacement = (block: Entry, previous: Entry | undefined, update: number) => void

/** The host, the renderer and a store that saved the wire use the same pure projection. One allocation per delivered batch. */
export function reduceLiveUpdates(
  blocks: Entry[],
  updates: LiveUpdate[],
  placed?: LivePlacement
): Entry[] {
  return reduce(blocks, updates, undefined, placed)
}

/**
 * A batch reduced as the host delivers it. Whoever holds `blocks` reaches
 * the same result from `updates` with `reduceLiveUpdates`, so a harness that
 * sends a call's whole output again and one that streams only the new end
 * cost a receiver the same.
 */
export function deliverLiveUpdates(blocks: Entry[], updates: LiveUpdate[]): LiveDelivery {
  const delivery: LiveDelivery = { blocks, updates: [], grown: new Map(), withdrawn: [] }
  delivery.blocks = reduce(blocks, updates, { delivery, rewritten: new Set() })
  return delivery
}

/**
 * An update of the compact live form that goes on with the block a batch began with last, a text or a thinking: more of
 * its text, and its frames as more ranges of the block's own file. Only a batch's first updates are.
 */
type MoreUpdate = { kind: "more"; text: string; ranges?: [number, number][] }

/**
 * Updates as the compact live form writes them against the blocks their batch began with (`compactLiveUpdates`): the
 * first updates that go on with the last block are `more`, and a call's update names no file where the call it lands on
 * has one, whose file its frames take.
 */
export type CompactLiveUpdate = LiveUpdate | MoreUpdate

/** Whether `update` lands on the last of `blocks` and goes on with it, so a `more` can say it. */
function continuesLast(blocks: Entry[], update: LiveUpdate): update is Extract<LiveUpdate, { kind: "text" | "thinking" }> {
  if ((update.kind !== "text" && update.kind !== "thinking") || update.replace) return false
  const last = blocks.at(-1)
  if (last?.type !== update.kind || last.id !== update.id) return false
  if (update.stream && (update.stream.rows || update.stream.file !== last.stream?.file)) return false
  // Found by name, an update lands on the first block of that name in its turn.
  if (update.id === undefined) return true
  for (let index = blocks.length - 2; index >= 0 && !isTurnStart(blocks[index]); index--) {
    const block = blocks[index]!
    if (block.type === update.kind && block.id === update.id) return false
  }
  return true
}

/**
 * The call a batch's update at `index` lands on, among the blocks the batch began with, when that call names the file
 * its frames are in: found as the reduction finds it (the last of that id in the current turn), and only while no
 * update before it in the batch began a turn or withdrew blocks.
 */
function filedCall(blocks: Entry[], updates: readonly CompactLiveUpdate[], index: number, id: string): Extract<Entry, { type: "tool" }> | undefined {
  for (let before = 0; before < index; before++) {
    const kind = updates[before]!.kind
    if (kind === "user" || kind === "provider-turn" || kind === "retract") return undefined
  }
  for (let at = blocks.length - 1; at >= 0 && !isTurnStart(blocks[at]); at--) {
    const block = blocks[at]!
    if (block.type === "tool" && block.id === id) return block.stream?.file === undefined ? undefined : block
  }
  return undefined
}

/**
 * `updates` as the compact live form writes them against `blocks`, the blocks their batch began with: reduced with
 * `expandLiveUpdates` against the same blocks, they place what `updates` would. A frame whose file differs from its
 * call's is one the reduction drops (`joined`), so it isn't sent.
 */
export function compactLiveUpdates(blocks: Entry[], updates: LiveUpdate[]): CompactLiveUpdate[] {
  const compact: CompactLiveUpdate[] = []
  let leading = true
  for (const [index, update] of updates.entries()) {
    if (leading && continuesLast(blocks, update)) {
      const more: MoreUpdate = { kind: "more", text: update.text }
      if (update.stream?.ranges) more.ranges = update.stream.ranges
      compact.push(more)
      continue
    }
    leading = false
    const call = update.kind === "tool-update" && update.stream ? filedCall(blocks, updates, index, update.id) : undefined
    if (!call || update.kind !== "tool-update" || !update.stream) {
      compact.push(update)
      continue
    }
    const { stream, ...rest } = update
    if (stream.file !== call.stream!.file) compact.push(rest)
    else {
      const { file: _file, ...frames } = stream
      compact.push({ ...rest, stream: frames })
    }
  }
  return compact
}

/**
 * The updates a compact batch's `updates` say against `blocks`, the blocks its reader holds at the revision before:
 * what `compactLiveUpdates` wrote them from, for the reduction. Undefined when they don't go on from `blocks` (a `more`
 * with no text or thinking last), which a reader whose blocks are the batch's own never sees: it reads the conversation
 * again.
 */
export function expandLiveUpdates(blocks: Entry[], updates: readonly CompactLiveUpdate[]): LiveUpdate[] | undefined {
  const last = blocks.at(-1)
  const expanded: LiveUpdate[] = []
  let leading = true
  for (const [index, update] of updates.entries()) {
    if (update.kind === "more") {
      if (!leading || (last?.type !== "text" && last?.type !== "thinking")) return undefined
      const file = last.stream?.file
      expanded.push({
        kind: last.type,
        text: update.text,
        ...(last.id !== undefined && { id: last.id }),
        ...(update.ranges && { stream: { ...(file !== undefined && { file }), ranges: update.ranges } }),
      })
      continue
    }
    leading = false
    const call = update.kind === "tool-update" && update.stream && update.stream.file === undefined ? filedCall(blocks, updates, index, update.id) : undefined
    expanded.push(call && update.kind === "tool-update" ? { ...update, stream: { ...update.stream, file: call.stream!.file } } : update)
  }
  return expanded
}

interface Delivering {
  delivery: LiveDelivery
  /** Blocks stored whole this batch, which no later append can describe. */
  rewritten: Set<number>
  shifted?: boolean
}

/**
 * Adds to `withdrawn`, the indexes in the batch's first blocks it withdrew so far, those `gone` names where they now
 * stand: a block the batch began with stands before every block it added, and left of where it began by the ones
 * withdrawn before it.
 */
function withdrawnFrom(withdrawn: number[], gone: readonly number[], began: number): void {
  const before = [...withdrawn]
  let earlier = 0
  for (const index of gone) {
    let at = index + earlier
    while (earlier < before.length && before[earlier]! <= at) at = index + ++earlier
    if (at >= began) break
    withdrawn.push(at)
  }
  withdrawn.sort((a, b) => a - b)
}

/** A tool update as it travels against its block. */
interface ToolDelivery {
  update: Extract<LiveUpdate, { kind: "tool-update" }>
  /** The update only grew the block's input or output. */
  grows: boolean
}

/** The update as it travels against `block`, and whether it only grew the block. */
function toolDelivery(block: Extract<Entry, { type: "tool" }>, update: Extract<LiveUpdate, { kind: "tool-update" }>): ToolDelivery {
  const input = streamForm(block.input, update.input)
  const output = streamForm(block.output, update.output)
  const title = update.title !== undefined && update.title === block.title
  const status = update.status !== undefined && update.status === block.status
  const effects = update.effects !== undefined && sameEffects(update.effects, block.effects)
  const ended = update.endedAt !== undefined && block.endedAt !== undefined
  let sent = update
  if (input || output || title || status || effects || ended) {
    sent = { ...update }
    if (title) delete sent.title
    if (status) delete sent.status
    if (effects) delete sent.effects
    if (ended) delete sent.endedAt
    if (input) {
      delete sent.input
      if (input.append === undefined) delete sent.inputAppend
      else sent.inputAppend = input.append
    }
    if (output) {
      delete sent.output
      if (output.append === undefined) delete sent.outputAppend
      else sent.outputAppend = output.append
    }
  }
  const grows =
    sent.input === undefined &&
    sent.output === undefined &&
    sent.title === undefined &&
    sent.status === undefined &&
    sent.details === undefined &&
    sent.attachments === undefined &&
    sent.effects === undefined &&
    sent.endedAt === undefined &&
    (!sent.unfinished || block.unfinished === true)
  return { update: sent, grows }
}

/**
 * A text's whole value sent again as it travels against `block`: the end it adds, or nothing but its frames. A harness
 * whose record lands on what it streamed (Codex's message, whole once it ends) otherwise sent every answer twice.
 */
function textDelivery(block: Entry | undefined, update: Extract<LiveUpdate, { kind: "text" | "thinking" }>): LiveUpdate {
  if (block?.type !== update.kind) return update
  const form = streamForm(block.text, update.text)
  if (!form) return update
  const sent = { ...update, text: form.append ?? "" }
  delete sent.replace
  return sent
}

/** Whether a call's restated effects are the ones its block holds; the window has no `node:util`. */
function sameEffects(next: readonly ToolEffect[], current: readonly ToolEffect[] | undefined): boolean {
  return next === current || (current !== undefined && next.length === current.length && JSON.stringify(next) === JSON.stringify(current))
}

/** How an update names `block` within its turn, for those found by name. */
function nameOf(block: Entry): string | undefined {
  switch (block.type) {
    case "text":
    case "thinking":
    case "proposed-plan":
    case "event":
      return block.id === undefined ? undefined : `${block.type}:${block.id}`
    case "plan":
      return "plan"
    default:
      return undefined
  }
}

/** Whether `update`, landing after `last`, starts a turn of its own, so nothing before it is found by name any more. */
function opensTurn(update: LiveUpdate, last: Entry | undefined): boolean {
  if (update.kind === "provider-turn") return true
  if (update.kind !== "user" || update.steeringFor) return false
  return !(update.messageId && last?.type === "user" && last.messageId === update.messageId)
}

function reduce(
  blocks: Entry[],
  updates: LiveUpdate[],
  delivering: Delivering | undefined,
  placed?: LivePlacement
): Entry[] {
  if (!updates.length) return blocks
  const next = [...blocks]
  let from = blocks.length
  let current = 0
  // The current turn's blocks an update finds by name, where they sit: a
  // replayed run reduces as one batch of hundreds of thousands of updates,
  // so a scan of the turn per update was quadratic.
  const taken = turnIndexes.get(blocks)
  turnIndexes.delete(blocks)
  // Arrays are new for each reduction; one changed in place since (its length or its turn's start) is indexed again.
  const carried = taken && taken.length === blocks.length && (taken.turnStart < 0 || isTurnStart(blocks[taken.turnStart])) ? taken : undefined
  const named = carried?.named ?? new Map<string, number>()
  // A block replaced before the turn (a completed event found by a scan) joins `named` here but not in a fresh index.
  let reusable = true
  const replace = (index: number, block: Entry) => {
    const at = index < 0 ? next.length : index
    from = Math.min(from, at)
    const previous = index < 0 ? undefined : next[at]
    const update = updates[current]!
    const stream = joined(previous?.stream, update.kind === "retract" ? undefined : update.stream)
    if (stream) block.stream = stream
    placed?.(block, previous, current)
    next[at] = block
    const key = nameOf(block)
    if (key !== undefined && at <= turnStart) reusable = false
    if (key !== undefined && !named.has(key)) named.set(key, at)
  }
  const rewrite = (index: number) => {
    if (!delivering) return
    delivering.rewritten.add(index)
    delivering.delivery.grown.delete(index)
  }
  const tools = carried?.tools ?? new Map<string, number>()
  let turnStart = carried?.turnStart ?? next.length - 1
  if (!carried) while (turnStart >= 0 && !isTurnStart(next[turnStart])) turnStart--
  const reindex = () => {
    tools.clear()
    named.clear()
    for (let at = turnStart + 1; at < next.length; at++) {
      const block = next[at]!
      if (block.type === "tool") tools.set(block.id, at)
      const key = nameOf(block)
      if (key !== undefined && !named.has(key)) named.set(key, at)
    }
  }
  // The turn's blocks are indexed at the first update that may look one up. A batch that opens a turn (a prompt sent on,
  // a provider's turn) empties the index before it reads it, and indexing first cost a scan of the whole turn before:
  // 1 ms for a turn of 12,000 blocks, for each conversation a starting host sends on.
  let indexed = carried !== undefined
  const findCurrent = (key: string) => named.get(key) ?? -1
  for (; current < updates.length; current++) {
    const update = updates[current]!
    const last = next.at(-1)
    if (!indexed) {
      indexed = true
      if (!opensTurn(update, last)) reindex()
    }
    // What travels is `sent`; these blocks take `update`, the same values, so a value sent whole again stays the one
    // string the harness sent rather than the old value joined to its new end.
    let sent: LiveUpdate = update
    if (update.kind === "tool-update" && delivering) {
      const index = tools.get(update.id) ?? -1
      const block = next[index]
      if (block?.type === "tool") {
        const delivered = toolDelivery(block, update)
        sent = delivered.update
        if (!delivered.grows || delivering.shifted || delivering.rewritten.has(index)) rewrite(index)
        else if (index < blocks.length) {
          const growth = delivering.delivery.grown.get(index) ?? {}
          if (delivered.update.inputAppend !== undefined) growth.input = (growth.input ?? "") + delivered.update.inputAppend
          if (delivered.update.outputAppend !== undefined)
            growth.output = (growth.output ?? "") + delivered.update.outputAppend
          delivering.delivery.grown.set(index, growth)
        }
      }
    } else if ((update.kind === "text" || update.kind === "thinking") && update.replace && delivering) {
      const index = update.id ? findCurrent(`${update.kind}:${update.id}`) : last?.type === update.kind ? next.length - 1 : -1
      sent = textDelivery(next[index], update)
    } else if (update.kind === "tool" && delivering) rewrite(tools.get(update.id) ?? next.length)
    else if (update.kind === "retract" && delivering) {
      delivering.shifted = true
      delivering.delivery.grown.clear()
    }
    delivering?.delivery.updates.push(sent)
    switch (update.kind) {
      case "user": {
        const previous = next.at(-1)
        if (update.messageId && previous?.type === "user" && previous.messageId === update.messageId) {
          const joined = { ...previous, text: previous.text + update.text }
          if (update.attachments?.length) joined.attachments = [...previous.attachments ?? [], ...update.attachments]
          replace(next.length - 1, joined)
          break
        }
        if (!update.steeringFor) {
          tools.clear()
          named.clear()
          turnStart = next.length
        }
        const user: Entry = {
          type: "user",
          provider: update.provider,
          requestId: update.requestId,
          contextFiles: update.contextFiles,
          text: update.text,
          attachments: update.attachments,
        }
        if (update.messageId) user.messageId = update.messageId
        if (update.steeringFor) user.steeringFor = update.steeringFor
        if (update.command) user.command = update.command
        if (update.at !== undefined) user.at = update.at
        replace(-1, user)
        break
      }
      case "text":
      case "thinking": {
        const index = update.id
          ? findCurrent(`${update.kind}:${update.id}`)
          : last?.type === update.kind
            ? next.length - 1
            : -1
        const previous = next[index]
        const text =
          previous?.type === update.kind && !update.replace
            ? previous.text + update.text
            : update.text
        // A record's word for its reply outlasts the deltas that stream it again, which carry none.
        const phase = update.kind === "text" ? update.phase ?? (previous?.type === "text" ? previous.phase : undefined) : undefined
        const block: Entry = phase ? { type: "text", text, phase, id: update.id } : { type: update.kind, text, id: update.id }
        replace(index, block)
        break
      }
      case "proposed-plan": {
        const index = findCurrent(`proposed-plan:${update.id}`)
        const previous = next[index]
        const text =
          previous?.type === "proposed-plan" && !update.replace
            ? previous.text + update.text
            : update.text
        const block: Entry = {
          type: "proposed-plan",
          id: update.id,
          status: update.status,
          text: text.slice(0, MAX_PROPOSED_PLAN_LENGTH),
          truncated: Boolean(
            update.truncated ||
            text.length > MAX_PROPOSED_PLAN_LENGTH ||
            (!update.replace &&
              previous?.type === "proposed-plan" &&
              previous.truncated)
          ),
        }
        replace(index, block)
        break
      }
      case "attachment":
        replace(-1, { type: "attachment", attachment: update.attachment })
        break
      case "tool": {
        const index = tools.get(update.id) ?? -1
        const block: Entry = {
          type: "tool",
          id: update.id,
          title: update.title,
          status: update.status,
          name: update.name,
          toolKind: update.toolKind,
          input: update.input,
          output: update.output,
          details: update.details,
          attachments: update.attachments,
        }
        if (update.unfinished) block.unfinished = true
        if (update.effects) block.effects = update.effects
        const previous = next[index]
        const known = previous?.type === "tool" ? previous : undefined
        const at = known?.at ?? update.at
        const endedAt = known?.endedAt ?? update.endedAt
        if (at !== undefined) block.at = at
        if (endedAt !== undefined) block.endedAt = endedAt
        tools.set(update.id, index >= 0 ? index : next.length)
        replace(index, block)
        break
      }
      case "tool-update": {
        const index = tools.get(update.id) ?? -1
        const block = next[index]
        if (block?.type !== "tool") break
        const updated: Entry = {
          ...block,
          title: update.title ?? block.title,
          status: update.status ?? block.status,
          input: streamed(block.input, update.input, update.inputAppend),
          output: streamed(block.output, update.output, update.outputAppend),
          details: update.details ?? block.details,
          attachments: update.attachments ?? block.attachments,
        }
        if (update.unfinished) updated.unfinished = true
        if (update.effects) updated.effects = update.effects
        if (update.endedAt !== undefined && block.endedAt === undefined) updated.endedAt = update.endedAt
        replace(index, updated)
        break
      }
      case "plan": {
        const index = findCurrent("plan")
        const block: Entry = { type: "plan", entries: update.entries }
        replace(index, block)
        break
      }
      case "provider-turn":
        tools.clear()
        named.clear()
        turnStart = next.length
        replace(-1, providerTurnBlock(update))
        break
      case "event": {
        if (
          (update.setup || update.nearLimit) &&
          next.some(
            (candidate) =>
              candidate.type === "event" && (sameSetupEvent(candidate, update) || sameNearLimit(candidate, update))
          )
        )
          break
        const block: Entry = {
          type: "event",
          source: update.source,
          label: update.label,
          detail: update.detail,
          body: update.body,
          tone: update.tone,
        }
        if (update.setup) block.setup = true
        if (update.cause) block.cause = update.cause
        if (update.limit) block.limit = update.limit
        if (update.nearLimit) block.nearLimit = update.nearLimit
        if (update.retries) block.retries = update.retries
        if (update.direct) block.direct = update.direct
        if (update.id) block.id = update.id
        if (update.completes) {
          let index = next.length - 1
          while (index >= 0 && !(next[index]?.type === "event" && next[index]?.id === update.id)) index--
          if (index >= 0 && update.id !== undefined) replace(index, block)
          break
        }
        replace(update.id ? findCurrent(`event:${update.id}`) : -1, block)
        break
      }
      case "retract": {
        const ids = new Set(update.ids)
        let kept = turnStart + 1
        const gone: number[] = []
        for (let index = turnStart + 1; index < next.length; index++) {
          const block = next[index]!
          const withdrawn =
            (block.type === "text" ||
              block.type === "thinking" ||
              block.type === "tool") &&
            block.id !== undefined &&
            ids.has(block.id)
          if (withdrawn) {
            from = Math.min(from, kept)
            gone.push(index)
          } else next[kept++] = block
        }
        if (kept === next.length) break
        if (delivering) withdrawnFrom(delivering.delivery.withdrawn, gone, blocks.length)
        next.length = kept
        reindex()
        break
      }
    }
  }
  if (reusable) turnIndexes.set(from === blocks.length && next.length === blocks.length ? blocks : next, { length: next.length, turnStart, tools, named })
  if (from === blocks.length && next.length === blocks.length) return blocks
  let source = sources.get(blocks)
  if (source === undefined) sources.set(blocks, (source = {}))
  changes.set(next, { source, from })
  return next
}
