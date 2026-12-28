import type { ThreadPage } from "@mako/sessions"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { WAITING_TEXT_CHARS, type WaitingMessage } from "@mako/protocol/waiting"
import { HostCallInputs } from "./host-call-inputs.js"
import type { Entry } from "@mako/sessions/entries"
import { type HistoryRequest, type HistoryValue, HistoryRecords, HistoryVersions, arrayBlocks, historyCapture, historyPage, historyRange, isPartial } from "./history-pages.js"
import { promptWords, snapshotPromptIndex, type PromptIndex } from "./prompt-index.js"
import type { LiveRequest, LiveSnapshot, LiveSummary } from "./live-conversations.js"
import { HISTORY_VIEW_EXPIRED, LiveHistoryReadSchema, type LiveHistoryChunk, type LiveHistoryCursor, type LiveHistoryRead, type PromptPlace } from "./live-history.js"

/**
 * A conversation whose device is off, read from the copy that device keeps of it in the account (`ReadingCopies`):
 * the same answers to the same calls on a Mac (`CloudConversations`) and in a browser (`WebConversations`), each
 * reading the copy its own way (`CopySource`). A copy is the conversation's history as Mako drew it and nothing at
 * work: its snapshot is all saved entries, paged as a host pages its own (`history-pages.ts`). Messages sent to it
 * wait in the account for its device (`CopyWaiting`), shown as queued requests, and the rest needs the device.
 */

/** Entries a copy's snapshot holds at first, and each earlier page read for it. */
export const COPY_PAGE = 100
/** Copy views held at once, the most recently read kept: a window or two each reading a conversation or two. */
const COPY_VIEWS = 8

/** The calls a copy answers: reading the conversation, and a message to it or one waiting changed. */
const COPY_READS = new Set(["mako:live-snapshot", "mako:live-read"])
const COPY_WAITS = new Set(["mako:live-prompt", "mako:live-edit-queued"])

/** A local choice made while reading a copy. Neither call may be forwarded to a live owner. */
export function queueOnly(channel: string, args: readonly unknown[]): boolean {
  return (channel === "mako:live-prompt" && args[5] === "queue") || (channel === "mako:live-edit-queued" && args[2] === "queue")
}

/** What a device that's off can't do, said the same everywhere: `where` names it ("Studio"). */
export const copyRefusals = {
  returned: "This Thread reconnected. Review your message before sending it.",
  changes: (where: string) => `${where} is off, so this conversation can't be changed from here until it's back.`,
  files: (where: string) => `${where} is off. A message with files can't wait for it: send it once ${where} is back, or without them.`,
  none: (where: string) => `${where} is off, and the account has no copy of this conversation yet.`,
  original: (where: string) => `${where} is off: its copy holds what Mako drew of this conversation, not the records it was read from.`,
}

/** One version of a conversation's copy, as a reader reads it: pages back from its newest. */
export interface CopySource {
  page(before: number | undefined, limit: number): Promise<CopyPage | null>
}

/** What a conversation's copy is read as: whose it is, and what waits in the account for its device. */
export interface CopyConversation {
  conversationId: string
  harness: string
  createdAt: number
  /** The conversation as its device last listed it, when it did. */
  listed?: LiveSummary
  /** What waits in the account for its device, oldest first. */
  waiting: readonly WaitingMessage[]
  /** How many times its waiting messages changed here: its snapshot's revision moves with them. */
  waitingChanges: number
}

/** The account's waiting messages for a conversation's Session, by the routes every client calls (`/v1/sessions/<id>/waiting`). */
interface CopyWaiting {
  wait(requestId: string, text: string): Promise<void>
  edit(requestId: string, expectedText: string, text: string): Promise<void>
  remove(requestId: string): Promise<void>
}

/** What a copy answers a call with: a snapshot, a read of its history, or a message now waiting. */
export type CopyAnswer = LiveSnapshot | LiveHistoryChunk | LiveRequest

/** A copy's page as a page of the conversation's history (`ThreadPage`), at `path`: its revision is the copy's records' stamp. */
export function copyThreadPage(page: CopyPage, path: string): ThreadPage {
  const { header } = page
  const ref: ThreadPage["ref"] = { harness: header.harness, nativeId: header.nativeId, path, revision: header.stamp, updatedAt: new Date(header.at).toISOString() }
  if (header.title) ref.title = header.title
  if (header.cwd) ref.cwd = header.cwd
  if (header.model) ref.model = header.model
  return { ref, entries: page.entries, start: page.start, total: page.total, hasEarlier: page.start > 0, translator: header.translator }
}

/** The conversation as its copy has it: its history, and nothing at work, since nothing runs while its device is off. */
export function copySnapshot(conversation: CopyConversation, base: ThreadPage | null): LiveSnapshot {
  const { listed } = conversation
  // Without history the listing still has a timestamp and an editable queue. A later page must replace this view.
  const at = base ? Date.parse(base.ref.updatedAt ?? "") || Date.now() : listed?.movedAt ?? conversation.createdAt
  const snapshot: LiveSnapshot = {
    session: {
      ...(listed?.session ?? { harness: conversation.harness, cwd: base?.ref.cwd ?? "", modes: [], currentMode: null, configOptions: [] }),
      id: conversation.conversationId,
      status: "ready",
      connection: "hibernated",
    },
    revision: at + conversation.waitingChanges,
    epoch: base ? `copy-${at}` : `waiting-${listed?.sessionId ?? conversation.conversationId}`,
    createdAt: listed?.createdAt ?? conversation.createdAt,
    copy: { at },
    base,
    blocks: [],
    permissions: [],
    // What waits in the account for its device, as messages queued for it.
    requests: conversation.waiting.filter(message => message.conversation === conversation.conversationId &&
      (!listed?.sessionId || message.session === listed.sessionId)).map((message): LiveRequest => {
      const request: LiveRequest = { id: message.id, text: message.text, attachments: [], status: "queued" }
      if (message.displayText) request.displayText = message.displayText
      return request
    }),
  }
  if (listed?.elsewhere) snapshot.elsewhere = listed.elsewhere
  if (listed?.rail) snapshot.rail = listed.rail
  if (listed?.order !== undefined) snapshot.order = listed.order
  if (listed?.accountListed) snapshot.accountListed = true
  if (listed?.parent) snapshot.parent = listed.parent
  if (listed?.fins) snapshot.fins = listed.fins
  if (listed?.children) snapshot.children = listed.children
  if (listed?.threadId) snapshot.threadId = listed.threadId
  if (listed?.sessionId) snapshot.sessionId = listed.sessionId
  if (base?.ref.title && !snapshot.session.title) snapshot.session.title = base.ref.title
  return snapshot
}

/** A conversation's copy as read now: its snapshot, and the version of the copy its pages come from. */
export interface CopyCapture {
  snapshot: LiveSnapshot
  source: CopySource
  /** Only the desktop account reader can bind a page to an enrollment, display and outage. Never sent. */
  proof?: {
    client: string
    version: string
    current(): boolean
    sameHead(other: LiveSnapshot): boolean
    digest(): string
  }
}

// A listing may change the selected Session or the roster without changing a single transcript entry.
function sameListing(left: LiveSnapshot, right: LiveSnapshot): boolean {
  return left.copy?.recovering === right.copy?.recovering && left.threadId === right.threadId && left.sessionId === right.sessionId &&
    left.parent?.thread === right.parent?.thread && left.parent?.session === right.parent?.session &&
    left.order === right.order && left.accountListed === right.accountListed &&
    (left.fins === right.fins || JSON.stringify(left.fins) === JSON.stringify(right.fins)) &&
    (left.children === right.children || JSON.stringify(left.children) === JSON.stringify(right.children))
}

// The head stays pinned even when paging prepends older entries to the view.
function sameCopy(view: CopyView, captured: CopyCapture): boolean {
  if (view.proof || captured.proof)
    return !!view.proof && view.proof.version === captured.proof?.version && view.proof.current() &&
      captured.proof.current() && view.proof.sameHead(captured.snapshot)
  return sameListing(view.snapshot, captured.snapshot)
}

interface CopyView {
  id: string
  snapshot: LiveSnapshot
  source: CopySource
  proof?: CopyCapture["proof"]
  pending?: { window: string; digest: string }
  used: number
  positions?: Map<string, number>
  /** The prompts of the copy's entries before its head page, read once for the prompt index. */
  earlierPrompts?: { index: number; entry: Entry }[]
}

/** How a call to a conversation whose device is off is answered, by whoever reads its copy. */
export interface CopyCall {
  conversationId: string
  /** The device, in words ("Studio"). */
  where: string
  /** Its copy as read now; null when the account has none. */
  capture: () => Promise<CopyCapture | null>
  /** The account's waiting messages for it; undefined where they can't be reached (no Session listed). */
  waiting?: CopyWaiting
  /** Its waiting messages changed here: every window reads it again. */
  retold: () => void
}

/**
 * The views windows read of conversations' copies, each pinned to the version of the copy it was captured from: an
 * earlier page, or an entry's whole, is read from that version, so a window paging back never meets a newer copy's
 * entries under its old cursor; once the copy moved on, a read names the view expired and the window reads it anew.
 */
export class CopyHistory {
  readonly #views = new Map<string, CopyView>()
  readonly #records = new HistoryRecords()
  readonly #versions = new HistoryVersions()
  readonly #inputs = new HostCallInputs()

  /**
   * A call to a conversation whose device is off: a read answered from its copy, a message or a change to one waiting
   * kept by the account for that device, and anything else refused, saying why.
   */
  async call(channel: string, args: readonly unknown[], call: CopyCall): Promise<CopyAnswer> {
    if (COPY_WAITS.has(channel)) return this.#wait(channel, args, call)
    if (!COPY_READS.has(channel)) throw new Error(copyRefusals.changes(call.where))
    if (channel === "mako:live-snapshot") return this.#capture(await this.#captured(call))
    return this.read(call.conversationId, LiveHistoryReadSchema.parse(args[1]), call)
  }

  /** Local tokens stay with their source, even while other Sessions are live. */
  holds(id: string, input: LiveHistoryRead): boolean {
    if (input.kind === "part") return this.#records.holds(id, input.record)
    return input.kind !== "snapshot" && this.#views.get(input.token)?.id === id
  }

  /** A read of a copy's history, as `mako:live-read` answers one (`LiveHistoryReader.read`). */
  async read(id: string, input: LiveHistoryRead, call: CopyCall): Promise<LiveHistoryChunk> {
    const { frame } = await this.#records.read(id, input, false, request => this.#value(id, request, call))
    return frame
  }

  async #value(id: string, input: HistoryRequest, call: CopyCall): Promise<HistoryValue> {
    if (input.kind === "snapshot") {
      const captured = await call.capture()
      if (!captured) return null
      // A change hint can cross an epoch. Confirm only the same head, requested over the same
      // window by the same client. Neither the hint nor the token bypasses capture.
      // Freeze the digest only for the pair that can use it. An ordinary read can compare
      // pinned heads directly without serializing the omitted portion of every tool.
      const window = captured.proof && input.epoch !== captured.snapshot.epoch && !input.passive &&
        (input.why === "copy-changed" || input.confirmCopy) &&
        JSON.stringify([captured.proof.client, input.epoch, input.from, input.ifCurrent])
      if (window && input.confirmCopy && input.why === "unplaced") {
        const view = this.#views.get(input.confirmCopy)
        if (view?.id === id && view.pending?.window === window && captured.snapshot.epoch &&
            sameCopy(view, captured) && view.pending.digest === captured.proof?.digest()) {
          view.pending = undefined
          this.#touch(input.confirmCopy, view)
          return { kind: "unchanged", token: input.confirmCopy, revision: captured.snapshot.revision, epoch: captured.snapshot.epoch }
        }
      }
      const held = input.ifCurrent && this.#views.get(input.ifCurrent.token)
      if (held?.id === id && input.epoch !== undefined && held.snapshot.epoch === input.epoch && captured.snapshot.epoch === input.epoch &&
        captured.snapshot.revision === input.ifCurrent?.revision && sameCopy(held, captured)) {
        this.#touch(input.ifCurrent!.token, held)
        return { kind: "unchanged", token: input.ifCurrent!.token, revision: captured.snapshot.revision, epoch: captured.snapshot.epoch }
      }
      const from = input.epoch !== undefined && input.epoch === captured.snapshot.epoch ? input.from : undefined
      return this.#capture(captured, from, window && input.why === "copy-changed" ? window : undefined)
    }
    const view = this.#views.get(input.token)
    if (!view || view.id !== id) throw new Error(HISTORY_VIEW_EXPIRED)
    this.#touch(input.token, view)
    if (input.kind === "earlier") {
      if (view.positions) {
        const slice = await this.#slice(view, input.token, input.before.base)
        return historyPage(input.token, slice, input.before, this.#versions)
      }
      await this.#reach(view, input.before.base === view.snapshot.base?.start ? input.before.base - 1 : input.before.base)
      return historyPage(input.token, view.snapshot, input.before, this.#versions)
    }
    if (input.kind === "range") {
      if (view.positions) {
        const slice = await this.#slice(view, input.token, input.to.base, input.from.base)
        return historyRange(input.token, slice, input.from, input.to, this.#versions)
      }
      await this.#reach(view, input.from.base)
      return historyRange(input.token, view.snapshot, input.from, input.to, this.#versions)
    }
    if (input.kind === "original") throw new Error(copyRefusals.original(call.where))
    if (input.kind === "prompts") return this.#prompts(view, input.token, input.before)
    if (input.kind === "prompt") {
      const words = promptWords(await this.#promptAt(view, input.token, input.at))
      if (!words) throw new Error("That prompt is no longer in this conversation.")
      return words
    }
    if (input.at.kind === "live") throw new Error("That retained history item is unavailable.")
    const held = await this.#saved(view, input.token, input.at.id)
    if (isPartial(held)) throw new Error(`The whole of this output isn't in ${call.where}'s copy: it's read there once it's back.`)
    return held.type === "tool" ? { ...held, historyVersion: this.#versions.of(held) } : held
  }

  /**
   * The prompt at `at`: in the page the view holds, among the earlier prompts its index read, or read from the copy's
   * page by its id or, a prompt the harness gave none, by its position.
   */
  async #promptAt(view: CopyView, token: string, at: PromptPlace): Promise<Entry | undefined> {
    if (at.side === "live") return view.snapshot.blocks[at.index]
    const base = view.snapshot.base
    const mine = (entry: Entry | undefined) => entry && (!at.id || entry.id === at.id) ? entry : undefined
    const held = mine(base && at.index >= base.start ? base.entries[at.index - base.start] : undefined) ??
      mine(view.earlierPrompts?.find((item) => item.index === at.index)?.entry)
    if (held) return held
    if (at.id) return this.#saved(view, token, at.id)
    const page = await view.source.page(at.index + 1, 1)
    return page?.start === at.index && page.header.stamp === base?.ref.revision ? page.entries[0] : undefined
  }

  /** Entry `entryId` of the copy's saved history, read from its page when the view no longer holds it. */
  async #saved(view: CopyView, token: string, entryId: string): Promise<Entry> {
    const base = view.snapshot.base
    const head = view.positions && base?.entries.findIndex(entry => entry.id === entryId)
    const position = view.positions?.get(entryId) ?? (head !== undefined && head >= 0 ? base!.start + head : undefined)
    const saved = position === undefined ? base : (await this.#slice(view, token, position + 1, position)).base
    const held = saved?.entries.find((entry) => entry.id === entryId)
    if (!held) throw new Error("That retained history item is unavailable.")
    return held
  }

  /**
   * The copy's prompt index: its held entries', and those of the pages before them, read once a page at a time and
   * kept as their prompts alone (`earlierPrompts`), so a long copy isn't held whole for its ticks.
   */
  async #prompts(view: CopyView, token: string, before?: LiveHistoryCursor): Promise<PromptIndex> {
    const base = view.snapshot.base
    if (!base?.hasEarlier || base.start === 0) return snapshotPromptIndex(token, view.snapshot, arrayBlocks(view.snapshot.blocks), before)
    if (!view.earlierPrompts) {
      const prompts: { index: number; entry: Entry }[] = []
      let start = base.start
      while (start > 0) {
        const page = await view.source.page(start, COPY_PAGE)
        if (!page || this.#views.get(token) !== view || page.header.stamp !== base.ref.revision || !page.entries.length ||
            page.start + page.entries.length !== start) throw new Error(HISTORY_VIEW_EXPIRED)
        for (let index = page.entries.length - 1; index >= 0; index--) {
          const entry = page.entries[index]!
          if (entry.type === "user") prompts.push({ index: page.start + index, entry })
        }
        start = page.start
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      view.earlierPrompts = prompts.reverse()
    }
    return snapshotPromptIndex(token, view.snapshot, arrayBlocks(view.snapshot.blocks), before, view.earlierPrompts)
  }

  /** A conversation's views let go: its device is back, and windows read it there. */
  released(id: string): void {
    this.#records.released(id)
    for (const [token, view] of this.#views) if (view.id === id) this.#views.delete(token)
  }

  async #captured(call: CopyCall): Promise<CopyCapture> {
    const captured = await call.capture()
    if (!captured) throw new Error(copyRefusals.none(call.where))
    return captured
  }

  /** A capture held as a view, and its newest page (back to `from`, when a window held that far) as the snapshot answered. */
  async #capture(captured: CopyCapture, from?: LiveHistoryCursor, pending?: string): Promise<LiveSnapshot> {
    const { snapshot, source } = captured
    const held = [...this.#views].find(([, view]) => view.id === snapshot.session.id && view.snapshot.epoch === snapshot.epoch && view.snapshot.revision === snapshot.revision && sameCopy(view, captured))
    const token = held?.[0] ?? crypto.randomUUID()
    const view: CopyView = held?.[1] ?? { id: snapshot.session.id, snapshot, source, proof: captured.proof, used: Date.now(),
      positions: snapshot.base?.translator === "peer" ? new Map() : undefined }
    view.pending = undefined
    this.#touch(token, view)
    for (const [stale] of [...this.#views].slice(0, Math.max(0, this.#views.size - COPY_VIEWS))) this.#views.delete(stale)
    const base = view.snapshot.base
    const current = held && view.positions && from && base && from.base < base.start
      ? await this.#slice(view, token, base.total, from.base, true) : view.snapshot
    const page = historyCapture(token, current, this.#versions, from)
    // Hash only a complete head. A tool may be hidden behind a preview or entirely
    // outside the returned page, and hashing it can cost more than sending the page twice.
    if (pending && captured.proof && base?.start === snapshot.base?.start &&
        page.base?.start === base?.start && !page.base?.entries.some(isPartial))
      view.pending = { window: pending, digest: captured.proof.digest() }
    return page
  }

  /** Peer pages support indexed reads. Keep the head and recent detail coordinates,
   * never the growing array of every page a reader has scrolled past. */
  async #slice(view: CopyView, token: string, end: number, from?: number, refresh = false): Promise<LiveSnapshot> {
    const base = view.snapshot.base
    if (!base || end > base.total || end <= (from ?? 0)) throw new Error("Invalid saved history range")
    const parts: ThreadPage["entries"][] = []
    let before = end
    let chars = 0
    do {
      const limit = Math.min(COPY_PAGE, before - (from ?? 0))
      const page = await view.source.page(before, limit)
      if (!page || this.#views.get(token) !== view || page.header.stamp !== base.ref.revision || page.total !== base.total ||
          !page.entries.length || page.entries.length > limit || page.start + page.entries.length !== before)
        throw new Error(HISTORY_VIEW_EXPIRED)
      // Keep a single range answer inside the replay budget. Ordinary earlier
      // reads always take just one stored page, however deep the cursor.
      if (from !== undefined) {
        chars += JSON.stringify(page.entries).length
        if (chars > 16 * 1024 * 1024 || end - page.start > 65_536) {
          // A refresh may return the newest suffix with its earlier cursor.
          // An explicit range must be exact or fail.
          if (refresh) break
          throw new Error("Saved history range is too large")
        }
      }
      parts.push(page.entries)
      before = page.start
      if (parts.length % 8 === 0 && from !== undefined && before > from) await new Promise(resolve => setTimeout(resolve, 0))
    } while (from !== undefined && before > from)
    const entries = parts.length === 1 ? parts[0]! : parts.reverse().flat()
    const positions = view.positions!
    for (const [index, entry] of entries.entries()) {
      if (!entry.id || entry.id.length > 512) continue
      positions.delete(entry.id)
      positions.set(entry.id, before + index)
      if (positions.size > 2048) positions.delete(positions.keys().next().value!)
    }
    return { ...view.snapshot, base: { ...base, entries, start: before, hasEarlier: before > 0 } }
  }

  /** The view's entries read back from its copy until they start at or before `index`. */
  async #reach(view: CopyView, index: number): Promise<void> {
    let base = view.snapshot.base
    while (base?.hasEarlier && base.start > Math.max(0, index)) {
      const page = await view.source.page(base.start, COPY_PAGE)
      if (!page || page.start + page.entries.length !== base.start || page.header.stamp !== base.ref.revision) throw new Error(HISTORY_VIEW_EXPIRED)
      // Another read of this page may have prepended it meanwhile.
      if (view.snapshot.base !== base) {
        base = view.snapshot.base
        continue
      }
      base = { ...base, entries: [...page.entries, ...base.entries], start: page.start, hasEarlier: page.start > 0 }
      view.pending = undefined
      view.snapshot = { ...view.snapshot, base }
    }
  }

  /**
   * A message for a conversation whose device is off: kept by the account until that device takes it, under the
   * request's own ID, so the device runs it once whichever way it hears of it. Text only: a file attached stays where
   * it was sent from. Editing or removing a queued one acts on the account's, while it still waits. Windows read the
   * conversation again, so every one shows it waiting.
   */
  async #wait(channel: string, args: readonly unknown[], call: CopyCall): Promise<LiveRequest | LiveSnapshot> {
    const { waiting, where } = call
    if (!waiting || args[0] !== call.conversationId) throw new Error(copyRefusals.changes(where))
    if (channel === "mako:live-prompt") {
      const [, requestId, text, attachments, , origin, carried] = this.#inputs.of("mako:live-prompt").parse(args)
      // A service continuation or a carried request would become a new, ordinary turn if it waited as plain text.
      if ((origin && origin !== "queue") || carried) throw new Error(copyRefusals.changes(where))
      if (text.length > WAITING_TEXT_CHARS) throw new Error(`Shorten this message to ${WAITING_TEXT_CHARS} characters to queue it.`)
      if (attachments?.length) throw new Error(copyRefusals.files(where))
      await waiting.wait(requestId, text)
      call.retold()
      const request: LiveRequest = { id: requestId, text, attachments: [], status: "queued" }
      return request
    }
    const [, edit] = this.#inputs.of("mako:live-edit-queued").parse(args)
    if (edit.change.kind === "remove") await waiting.remove(edit.requestId)
    else if (edit.change.kind === "edit") {
      if (edit.change.attachments?.length) throw new Error(copyRefusals.files(where))
      await waiting.edit(edit.requestId, edit.expectedText, edit.change.text)
    }
    // An offline edit has no exclusive lock. Opening or canceling it leaves the queue untouched.
    else return (await this.#captured(call)).snapshot
    call.retold()
    return (await this.#captured(call)).snapshot
  }

  #touch(token: string, view: CopyView): void {
    view.used = Date.now()
    this.#views.delete(token)
    this.#views.set(token, view)
  }
}
