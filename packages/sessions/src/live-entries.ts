import type { AttachmentContent } from "./content.js"
import type { TranscriptEvent } from "./events.js"
import { type DecodedBlock, type DecodedEntry, type TurnUsage } from "./format.js"
import { liveToolFinished, reduceLiveUpdates, type LiveUpdate } from "./live-content.js"
import { AGENT_PLAN_TOOL } from "./tool-identity.js"
import { normalizeToolOutput } from "./tool-output.js"
import type { Entry, RecordRef } from "./entries.js"
import { joined } from "./entries.js"
import { atOnce, type Steps } from "./slices.js"

type ToolEntry = DecodedBlock & { type: "tool" }
type AssistantEntry = Extract<DecodedEntry, { kind: "assistant" }>

/** A live tool as a saved one, clipped as every store keeps it. */
export function liveToolEntry(block: Extract<Entry, { type: "tool" }>): ToolEntry {
  const tool: ToolEntry = { type: "tool", id: block.id, name: block.name ?? block.title ?? "", input: block.input }
  // What the agent said a call does (ACP's `kind`), which names a call that has no name of its own as it did live.
  if (block.toolKind !== undefined) tool.toolKind = block.toolKind
  const output = normalizeToolOutput(block.output)
  if (output) tool.output = output
  if (block.details?.length) tool.details = block.details
  if (block.attachments?.length) tool.attachments = block.attachments
  if (block.effects?.length) tool.effects = block.effects
  if (block.status === "failed") tool.error = true
  if (/cancel/i.test(block.status ?? "")) tool.canceled = true
  if (block.unfinished) tool.unfinished = true
  // A finished tool without words still finished; with no output the window draws it pending.
  if (liveToolFinished(block.status)) tool.output ??= ""
  return tool
}

/** A live marker's words, without the fields it left unset. */
export function liveEvent(block: Extract<Entry, { type: "event" }>): TranscriptEvent {
  const event: TranscriptEvent = { label: block.label }
  if (block.detail !== undefined) event.detail = block.detail
  if (block.body !== undefined) event.body = block.body
  if (block.tone !== undefined) event.tone = block.tone
  if (block.source !== undefined) event.source = block.source
  if (block.setup) event.setup = true
  if (block.cause !== undefined) event.cause = block.cause
  if (block.limit !== undefined) event.limit = block.limit
  if (block.nearLimit !== undefined) event.nearLimit = block.nearLimit
  if (block.retries !== undefined) event.retries = block.retries
  if (block.direct !== undefined) event.direct = block.direct
  return event
}

export function userEntry(at: string | undefined, id: string | undefined, steeringFor: string | undefined, text: string, attachments: readonly AttachmentContent[] | undefined): DecodedEntry {
  return { kind: "user", ...id && { id }, at, ...steeringFor && { steeringFor }, text, ...attachments?.length && { attachments: [...attachments] } }
}

/**
 * A turn's blocks as saved entries: what the person said, what the agent
 * did, and its markers. `written` says when each block was; `made` hears
 * which block each saved item came from.
 */
export function turnEntries(
  blocks: readonly Entry[],
  written: WeakMap<Entry, string | undefined>,
  usage?: TurnUsage,
  made?: (item: DecodedEntry | DecodedBlock, block: Entry) => void
): DecodedEntry[] {
  const entries: DecodedEntry[] = []
  let assistant: AssistantEntry | undefined
  let replied: AssistantEntry | undefined
  const reply = (block: Entry): AssistantEntry => {
    if (!assistant) {
      assistant = { kind: "assistant", at: written.get(block), blocks: [] }
      entries.push(assistant)
      replied = assistant
    }
    return assistant
  }
  for (const block of blocks) {
    const at = written.get(block)
    switch (block.type) {
      case "user":
        assistant = undefined
        entries.push(userEntry(at, block.requestId, block.steeringFor, block.text, block.attachments))
        break
      case "provider-turn":
        assistant = undefined
        entries.push({
          kind: "event",
          at: at ?? (block.at === undefined ? undefined : new Date(block.at).toISOString()),
          label: block.reason,
          ...block.cause && { cause: block.cause },
          ...block.body && { body: block.body },
          ...block.source && { id: block.source.record, source: block.source },
          opensTurn: true,
        })
        break
      case "event":
        assistant = undefined
        entries.push({ kind: "event", at, ...liveEvent(block) })
        break
      case "plan":
        assistant = undefined
        entries.push({ kind: "assistant", at, blocks: [{ type: "tool", name: AGENT_PLAN_TOOL, output: "", details: [{ type: "plan", entries: block.entries }] }] })
        break
      case "text":
      case "thinking":
        reply(block).blocks.push({ type: block.type, text: block.text, ...block.id && { id: block.id } })
        break
      case "attachment":
        reply(block).blocks.push(block.attachment)
        break
      case "proposed-plan":
        reply(block).blocks.push({ type: block.type, id: block.id, text: block.text, status: block.status, ...block.truncated && { truncated: true } })
        break
      case "tool":
        reply(block).blocks.push(liveToolEntry(block))
        break
    }
    if (!made) continue
    const last = entries.at(-1)
    if (last) made(last.kind === "assistant" ? last.blocks.at(-1)! : last, block)
  }
  if (usage && replied) replied.usage = usage
  return entries
}

/**
 * One turn's live updates as saved entries, each written when `at` says
 * its update was. With `records`, the record each update came from,
 * `recorded` hears every saved item and the records of the updates that
 * built it.
 */
export function liveTurnEntries(
  updates: LiveUpdate[],
  at: readonly (string | undefined)[],
  records?: readonly (RecordRef | undefined)[],
  recorded?: (item: DecodedEntry | DecodedBlock, record: RecordRef | undefined) => void
): DecodedEntry[] {
  return atOnce(liveTurnEntrySteps(updates, at, records, recorded))
}

/** Updates reduced between yields: a replayed run's are counted in thousands, and a Fin's run is one turn. */
const UPDATES_A_STEP = 256

/** `liveTurnEntries` as `Steps`, `UPDATES_A_STEP` updates at a time: batches reduce to what one batch does. */
export function* liveTurnEntrySteps(
  updates: LiveUpdate[],
  at: readonly (string | undefined)[],
  records?: readonly (RecordRef | undefined)[],
  recorded?: (item: DecodedEntry | DecodedBlock, record: RecordRef | undefined) => void
): Steps<DecodedEntry[]> {
  const written = new WeakMap<Entry, string | undefined>()
  const sources = new WeakMap<Entry, RecordRef | undefined>()
  let blocks: Entry[] = []
  for (let from = 0; from < updates.length; from += UPDATES_A_STEP) {
    yield
    blocks = reduceLiveUpdates(blocks, updates.slice(from, from + UPDATES_A_STEP), (block, previous, update) => {
      written.set(block, previous && block.type !== "plan" ? written.get(previous) : at[from + update])
      if (records) sources.set(block, joined(previous && sources.get(previous), records[from + update]))
    })
  }
  yield
  return turnEntries(blocks, written, undefined, recorded && ((item, block) => recorded(item, sources.get(block))))
}

/** Live blocks as a saved reply's blocks. Markers, todo lists and prompts are each reader's own. */
export function liveEntryBlocks(blocks: readonly Entry[]): DecodedBlock[] {
  const saved: DecodedBlock[] = []
  for (const block of blocks) {
    switch (block.type) {
      case "text":
      case "thinking":
        if (block.text) saved.push({ type: block.type, text: block.text, ...block.id && { id: block.id } })
        break
      case "attachment":
        saved.push(block.attachment)
        break
      case "proposed-plan":
        saved.push({ type: block.type, id: block.id, text: block.text, status: block.status, ...block.truncated && { truncated: true } })
        break
      case "tool":
        saved.push(liveToolEntry(block))
        break
    }
  }
  return saved
}
