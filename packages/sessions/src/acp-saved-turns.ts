import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { AcpUpdateDecoder, type AcpDecoderHooks, type AcpSessionPatch } from "./acp-decoder.js"
import { AcpContentBlockSchema } from "./acp-tool-details.js"
import type { AttachmentContent } from "./content.js"
import type { DecodedBlock, DecodedEntry, NativeRecordSample, TurnUsage, UnreadRecord } from "./format.js"
import { reduceLiveUpdates, type LiveUpdate } from "./live-content.js"
import { turnEntries, userEntry } from "./live-entries.js"
import type { ProviderTurnCause } from "./provider-turn.js"
import type { Entry, EntryOf, RecordRef } from "./entries.js"
import { joined } from "./entries.js"
import { EntrySink } from "./entry-sink.js"

/**
 * The saved updates the shared decoder reads, screened for every field
 * `decodeAcpUpdate` reads of their kind. The person's chunks are each
 * reader's own, since each store marks a prompt differently; usage and the
 * command list are the host's and stay out.
 */
const SavedUpdateSchema = z.lazy(() => z.discriminatedUnion("sessionUpdate", [
  z.looseObject({ sessionUpdate: z.literal("agent_message_chunk"), content: AcpContentBlockSchema }),
  z.looseObject({ sessionUpdate: z.literal("agent_thought_chunk"), content: AcpContentBlockSchema }),
  z.looseObject({ sessionUpdate: z.literal("tool_call"), toolCallId: z.string(), title: z.string().nullish(), kind: z.string().nullish(), status: z.string().nullish() }),
  z.looseObject({ sessionUpdate: z.literal("tool_call_update"), toolCallId: z.string(), title: z.string().nullish(), status: z.string().nullish() }),
  z.looseObject({ sessionUpdate: z.literal("plan"), entries: z.array(z.looseObject({ content: z.string(), status: z.string() })) }),
  z.looseObject({ sessionUpdate: z.literal("session_info_update"), title: z.string().nullish() }),
]))

/**
 * How saved history takes each `session/update` kind the ACP SDK declares;
 * a kind an SDK upgrade adds fails to compile here until it is placed.
 *
 * - `read`: by the shared decoder, through `SavedUpdateSchema`.
 * - `reader`: the person's chunks, which each store marks its own way.
 * - `host`: usage, the command list, the mode and the config options.
 * - `undrawn`: ACP's unstable plans by id, which the live decoder doesn't
 *   draw either and no harness Mako runs sends.
 */
export const ACP_SAVED_UPDATES = {
  agent_message_chunk: "read",
  agent_thought_chunk: "read",
  tool_call: "read",
  tool_call_update: "read",
  plan: "read",
  session_info_update: "read",
  user_message_chunk: "reader",
  usage_update: "host",
  available_commands_update: "host",
  current_mode_update: "host",
  config_option_update: "host",
  plan_update: "undrawn",
  plan_removed: "undrawn",
} as const satisfies Record<SessionUpdate["sessionUpdate"], "read" | "reader" | "host" | "undrawn">

const SAVED_READINGS: ReadonlyMap<string, (typeof ACP_SAVED_UPDATES)[keyof typeof ACP_SAVED_UPDATES]> = new Map(Object.entries(ACP_SAVED_UPDATES))

/**
 * Why `acpSavedNotification` refused a saved update of this kind: one the
 * screen reads but this one failed it, one ACP declares and history doesn't
 * draw, or one ACP doesn't declare. Nothing for the kinds the host and each
 * reader read themselves.
 */
export function acpSavedRefusal(kind: string): UnreadRecord["reason"] | undefined {
  const reading = SAVED_READINGS.get(kind)
  if (reading === "host" || reading === "reader") return undefined
  return reading === "read" ? "unreadable" : reading ?? "unknown"
}

export const SavedAcpUpdateSchema = z.looseObject({ sessionUpdate: z.string() })
/** A saved `session/update` as its store keeps it, before the screen; hooks read its `_meta` too. */
export type SavedAcpNotification = z.infer<typeof SavedAcpNotificationSchema>
export const SavedAcpNotificationSchema = z.lazy(() => z.looseObject({ sessionId: z.string(), update: SavedAcpUpdateSchema }))

/** A saved `session/update` the shared decoder reads, or nothing for a kind it leaves to the reader. */
export function acpSavedNotification(saved: SavedAcpNotification): SessionNotification | undefined {
  const update = SavedUpdateSchema.safeParse(saved.update)
  // SAFETY: the screen checked every field `decodeAcpUpdate` reads of this kind, and each harness's hooks parse what they read.
  return update.success ? { ...saved, update: update.data } as SessionNotification : undefined
}

/** The person's message for a turn, joined from the chunks its store split it into. */
export interface SavedPrompt {
  at?: string
  /** The id a message steered into this turn names. */
  id?: string
  steeringFor?: string
  text: string
  attachments: AttachmentContent[]
  /** The harness opened the turn itself, with this label, instead of the person. */
  opener?: ProviderTurnCause
}

/**
 * A store that kept an ACP agent's wire, read as a locator: each saved
 * update goes through the decoder the live client runs (`AcpUpdateDecoder`
 * with the harness's hooks) and the reducer the window runs
 * (`reduceLiveUpdates`), so a reopened session draws what the live one did.
 * The reader adds only what its store marks another way: the person's
 * prompts, where turns end, and the harness's own markers. A turn becomes
 * entries when it is committed, so memory holds one turn's blocks, and
 * entries already saved change only through `sink`.
 */
export class AcpSavedTurns {
  readonly sink: EntrySink
  private readonly decoder: AcpUpdateDecoder
  /** When each block was written: the update that placed it, and for a plan the one that last changed it. */
  private readonly written = new WeakMap<Entry, string | undefined>()
  /** The records each block came from: a block gathers every update that built it. */
  private readonly records = new WeakMap<Entry, RecordRef | undefined>()
  private readonly tools = new Set<string>()
  private blocks: Entry[] = []
  /** Records of the open turn the decoder couldn't draw, each after the blocks it followed. */
  private unreads: { after: number; entry: EntryOf<"unread"> }[] = []
  private pending: LiveUpdate[] = []
  private pendingAt: (string | undefined)[] = []
  private pendingRecords: (RecordRef | undefined)[] = []
  private open: SavedPrompt | undefined
  /** The records the open message was gathered from: it is placed later, while another record is read. */
  private openRecord: RecordRef | undefined
  private started = false
  private reset = false
  private unchangedCount = 0

  /**
   * One begun at a `ResumePoint` takes the id of the entry before it
   * (`after`) and whether a turn had begun before it (`started`).
   */
  constructor(hooks: AcpDecoderHooks, after?: string, started = false) {
    this.decoder = new AcpUpdateDecoder(hooks)
    this.sink = new EntrySink(after)
    this.started = started
  }

  /** Whether a turn has begun, for a reader begun at the next one. */
  get began(): boolean {
    return this.started
  }

  /** The person's message still gathering chunks. */
  get prompt(): SavedPrompt | undefined {
    return this.open
  }

  /** A follower that started mid-file saw a reply or a tool's update whose turn it never read. */
  get needsReset(): boolean {
    return this.reset
  }

  get unchanged(): number {
    return this.unchangedCount
  }

  /** A saved update, decoded into the open turn. Returns what it says about the session. */
  update(notification: SessionNotification, at: string | undefined): AcpSessionPatch[] {
    const { update } = notification
    if (update.sessionUpdate === "tool_call") this.tools.add(update.toolCallId)
    if (update.sessionUpdate === "tool_call_update" ? !this.tools.has(update.toolCallId) : !this.started && update.sessionUpdate !== "plan" && update.sessionUpdate !== "session_info_update")
      this.reset = true
    if (update.sessionUpdate !== "session_info_update") this.started = true
    const patches: AcpSessionPatch[] = []
    for (const item of this.decoder.update(notification)) {
      if (item.kind === "update") this.queue(item.update, at)
      else if (item.kind === "state") patches.push(item.patch)
      else this.unread(item.type, item.reason, item.raw)
    }
    return patches
  }

  /** Something the reader knows that the decoder doesn't, such as a marker, placed in the open turn. */
  queue(update: LiveUpdate, at: string | undefined, record = this.sink.record): void {
    this.pending.push(update)
    this.pendingAt.push(at)
    this.pendingRecords.push(record)
  }

  /**
   * Takes `update` back out of the open turn while it is still the turn's
   * last, as queued or as the event it reduced to (a snapshot reduces). A
   * reader that finds it belongs after what comes next queues it again there.
   */
  takeLast(update: LiveUpdate): boolean {
    if (this.pending.at(-1) === update) {
      this.pending.pop()
      this.pendingAt.pop()
      this.pendingRecords.pop()
      return true
    }
    if (this.pending.length || update.kind !== "event") return false
    const last = this.blocks.at(-1)
    if (last?.type !== "event" || last.label !== update.label || last.detail !== update.detail) return false
    this.blocks = this.blocks.slice(0, -1)
    return true
  }

  /** A record being read that the decoder couldn't draw, where it stands in the open turn. */
  unread(kind: string, reason: UnreadRecord["reason"], sample?: NativeRecordSample): void {
    this.close()
    this.reduce()
    this.unreads.push({ after: this.blocks.length, entry: this.sink.unreadEntry(kind, reason, sample) })
  }

  /** Opens the person's message, after the one before it, from the record being read. */
  prompted(prompt: SavedPrompt): void {
    this.close()
    this.started = true
    this.open = prompt
    this.openRecord = this.sink.record
  }

  /** Adds a chunk of the record being read to the open message. */
  gathered(text: string, attachments: readonly AttachmentContent[]): void {
    if (!this.open) return
    this.open.text += text
    this.open.attachments.push(...attachments)
    this.openRecord = joined(this.openRecord, this.sink.record)
  }

  /** Places the open message; chunks after it start another. */
  close(): void {
    const prompt = this.open
    if (!prompt) return
    this.queue(prompt.opener ? { kind: "provider-turn", ...prompt.opener } : promptUpdate(prompt), prompt.at, this.openRecord)
    this.open = undefined
    this.openRecord = undefined
  }

  /** Ends the open turn: its blocks become saved entries and the next starts empty. Returns the turn's first entry. */
  commit(usage?: TurnUsage): DecodedEntry | undefined {
    this.close()
    this.reduce()
    const entries = this.push(usage)
    this.blocks = []
    this.unreads = []
    return entries[0]
  }

  /** Rewrites the open turn's last block that `match` finds. */
  replaceLast<B extends Entry>(match: (block: Entry) => block is B, replace: (block: B) => B): boolean {
    this.reduce()
    for (let index = this.blocks.length - 1; index >= 0; index--) {
      const block = this.blocks[index]!
      if (!match(block)) continue
      const next = replace(block)
      this.written.set(next, this.written.get(block))
      this.records.set(next, joined(this.records.get(block), this.sink.record))
      this.blocks = [...this.blocks.slice(0, index), next, ...this.blocks.slice(index + 1)]
      return true
    }
    return false
  }

  /**
   * Saved entries and the open turn's, as drawn so far. The open turn goes
   * through the sink and back out, so it is drawn and named as it will be
   * once committed.
   */
  snapshot(): Entry[] {
    this.reduce()
    const position = this.sink.position
    this.push()
    // A steered message opens inside the turn, after the blocks it has so far.
    if (this.open) {
      const prompt = promptEntry(this.open)
      this.sink.recorded(prompt, this.openRecord)
      this.sink.push(prompt)
    }
    const entries = this.sink.snapshot()
    this.unchangedCount = this.sink.unchanged
    this.sink.truncate(position)
    for (const { entry } of this.unreads) this.sink.unplace(entry)
    return entries
  }

  /** Every entry, with the open turn committed. */
  done(): Entry[] {
    this.commit()
    const entries = this.sink.snapshot()
    this.unchangedCount = this.sink.unchanged
    return entries
  }

  private reduce(): void {
    if (!this.pending.length) return
    const times = this.pendingAt
    const records = this.pendingRecords
    this.blocks = reduceLiveUpdates(this.blocks, this.pending, (block, previous, update) => {
      this.written.set(block, previous && block.type !== "plan" ? this.written.get(previous) : times[update])
      this.records.set(block, joined(previous && this.records.get(previous), records[update]))
    })
    this.pending = []
    this.pendingAt = []
    this.pendingRecords = []
  }

  /**
   * Pushes the open turn's blocks as messages, each item naming the records
   * its block came from, and places its unread records among them.
   */
  private push(usage?: TurnUsage): DecodedEntry[] {
    const from = this.sink.position
    const order = new Map(this.blocks.map((block, index) => [block, index]))
    const made = new Map<DecodedEntry | DecodedBlock, number>()
    const entries = turnEntries(this.blocks, this.written, usage, (item, block) => {
      this.sink.recorded(item, this.records.get(block))
      made.set(item, order.get(block)!)
    })
    for (const entry of entries) this.sink.push(entry)
    for (const { after, entry } of this.unreads) {
      // Before the turn's first item, or after the last one made from a block before it.
      let message = entries.length ? from : from - 1
      let items = entries.length ? 0 : from > 0 ? itemsOf(this.sink.entries[from - 1]!).length : 0
      entries.forEach((saved, index) => {
        itemsOf(saved).forEach((item, at) => {
          if (made.get(item)! < after) {
            message = from + index
            items = at + 1
          }
        })
      })
      this.sink.place(entry, message, items)
    }
    return entries
  }
}

function itemsOf(message: DecodedEntry): readonly (DecodedEntry | DecodedBlock)[] {
  return message.kind === "assistant" ? message.blocks : [message]
}

function promptUpdate(prompt: SavedPrompt): LiveUpdate {
  return {
    kind: "user",
    ...prompt.id && { requestId: prompt.id },
    ...prompt.steeringFor && { steeringFor: prompt.steeringFor },
    text: prompt.text,
    ...prompt.attachments.length && { attachments: prompt.attachments },
  }
}

function promptEntry(prompt: SavedPrompt): DecodedEntry {
  // As the committed turn draws it (`turnEntries`), so a follower's open turn reads the same as a full read.
  if (prompt.opener) return { kind: "event", at: prompt.at, label: prompt.opener.reason, ...prompt.opener.cause && { cause: prompt.opener.cause }, ...prompt.opener.body && { body: prompt.opener.body }, opensTurn: true }
  return userEntry(prompt.at, prompt.id, prompt.steeringFor, prompt.text, prompt.attachments)
}
