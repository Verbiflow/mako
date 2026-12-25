import { DIRECT_SEQ_BASE } from "@mako/protocol/direct-routes"
import { COMPACT_LIVE_FORM, type LiveForm, readsLiveForm } from "@mako/protocol/live-form"
import { readEventLine, runtimeEventLine } from "../contracts/runtime-value.js"
import { NUMBERS_RESERVED, type NumberFloor } from "../base/update-numbers.js"
import { historyChangedNotice } from "./gateway.js"

/**
 * One update of a watched conversation, numbered by its owner and kept to be sent again. While the gateway watches it:
 * its compact line where it has one that fits, `formed`, its line in the newer form the gateway's watchers read (a
 * roster or a history page as what changed), where they read one, and its line whole (or the notice in its place)
 * only while a watcher it went to reads only that, or it has no other line they read (`unreadWhole`). While
 * only direct watchers do: the one line they were sent, in the form they all read, as a direct tail kept it before
 * (`text` whole, else `compact` or `formed`). Its lines alone: the event would hold every other form it has (its batch's
 * history page among them) for as long as it's kept. `batch` when it's one of the conversation's batches, not a move's
 * step: a notice to read the conversation again is made from one. `direct` when what direct watchers were sent isn't
 * what the gateway's are (a page holding a retained image, `relayedPage` in `session-report.ts`): kept as they were
 * sent it, it's never sent to the gateway's watchers, which a link that missed it has read the conversation again
 * instead.
 */
export type KeptUpdate = { n: number; text?: string; compact?: string; formed?: { line: string; form: LiveForm }; correlationId?: string; batch?: true; direct?: true }

/** One kept update as a reader of some live form is sent it: the newest line it reads, and that line's form above 1. */
export type ServedUpdate = { n: number; line: string; form?: LiveForm; correlationId?: string }

/**
 * How much of a conversation's updates is kept, for both routes alike: what went into a link's last moments, or wasn't
 * sent while it was down, or went by on one route while its follower was on the other. Past it, a follower further back
 * reads the conversation again instead.
 */
export type KeptBound = { updates: number; bytes: number }

/** While the gateway watches a conversation: the most its watchers are resent on a new link. */
export const GATEWAY_KEPT: KeptBound = { updates: 1_024, bytes: 512 * 1024 }

/**
 * While only direct watchers do: what a direct watcher was resumed from before updates carried the owner's numbers (a
 * `LiveTail`'s `TAIL_FRAMES` and `TAIL_BYTES`), so watching a conversation only directly holds no more than it did.
 */
export const DIRECT_KEPT: KeptBound = { updates: 512, bytes: 256 * 1024 }

export type { NumberFloor }

/** How much is kept: of how many conversations a numbering is held, and their kept updates and bytes. */
export type KeptReadings = { conversations: number; updates: number; bytes: number }

/** What a kept update counts against a bound's bytes: each line it keeps. */
export function keptBytes(update: KeptUpdate): number {
  return (update.text?.length ?? 0) + (update.compact?.length ?? 0) + (update.formed?.line.length ?? 0)
}

/** An update kept as direct watchers were sent it (`DirectSink.live`): that line alone, in its form. */
export function keptAsSent(sent: { line: string; form?: LiveForm }): Pick<KeptUpdate, "text" | "compact" | "formed"> {
  if (sent.form === undefined) return { text: sent.line }
  return sent.form === COMPACT_LIVE_FORM ? { compact: sent.line } : { formed: { line: sent.line, form: sent.form } }
}

/** The newest of an update's lines a reader of `reads` reads: none where it keeps none that reader reads. */
export function servedFor(update: KeptUpdate, reads: LiveForm): ServedUpdate | undefined {
  const formed: KeptUpdate["formed"] = update.formed && readsLiveForm(reads, update.formed.form) ? update.formed
    : update.compact !== undefined && readsLiveForm(reads, COMPACT_LIVE_FORM) ? { line: update.compact, form: COMPACT_LIVE_FORM }
    : undefined
  const line = formed?.line ?? update.text
  if (line === undefined) return undefined
  return { n: update.n, line, ...(formed && { form: formed.form }), ...(update.correlationId && { correlationId: update.correlationId }) }
}

/** An update's newest line kept, whichever form it's in. */
function lineOf(update: KeptUpdate): string | undefined {
  return update.text ?? update.compact ?? update.formed?.line
}

/**
 * One conversation's numbering and what's kept of it: `head`, its last number; `from`, the number its numbering here
 * began after; and its last few updates, each following the one before it with no update between. `given`: the last
 * number given and not kept, and `givenBatch`, the last batch not kept: its number and the notice to read the
 * conversation again at it, all a follower that missed it needs. `raised`: where the gateway said it relayed past
 * `head` (`relayed`), the head before, which the next update follows, as nothing was numbered between; `skips`, each
 * kept update that follows a number other than the one below it, and the number it follows.
 */
type Numbered = {
  head: number
  from: number
  updates: KeptUpdate[]
  bytes: number
  given?: number
  givenBatch?: { n: number; notice: string }
  raised?: number
  skips?: Map<number, number>
}

/**
 * The owner's numbering of its conversations' updates (`n`), one count per conversation, and the last few updates of
 * each watched one. A conversation is numbered while someone watches it, through the gateway or directly; once nobody
 * does, its numbering and what's kept of it go (`drop`). Its next numbering starts above every number this host gave,
 * so a follower's number from before is never taken for one that's current: it's told to read the conversation again.
 * An update nobody watches is numbered too (`pass`), so a follower back later tells that something went by.
 */
export class KeptUpdates {
  readonly #floor: NumberFloor
  /** The highest number given to any conversation's update, or a numbering began after. */
  #top: number
  /** Numbers below this may be given, as it's kept on disk; at and past it, each number given tries to keep more. */
  #reserved: number
  readonly #numbered = new Map<string, Numbered>()

  constructor(floor: NumberFloor) {
    this.#floor = floor
    this.#top = Math.max(1, Math.floor(floor.base))
    this.#reserved = floor.reserved
  }

  /** The number of `conversation`'s last update here; one above any it was given before, while nobody watches it. */
  head(conversation: string): number {
    return this.#numbered.get(conversation)?.head ?? this.#top
  }

  /** `conversation` is watched: its head, which its next update follows. */
  open(conversation: string): number {
    return this.#open(conversation).head
  }

  /** The next number of `conversation`'s updates, while it's watched. */
  number(conversation: string): number {
    const numbered = this.#open(conversation)
    numbered.head = this.#given(numbered.head + 1)
    return numbered.head
  }

  /**
   * An update of a watched `conversation` its watchers aren't sent (too large for the gateway, or of a conversation no
   * longer published): it takes a number and isn't kept, so the next update kept follows a gap, and a follower further
   * back than it is told to read the conversation again (`keep`), not resent what's kept as if nothing were missing.
   */
  skip(conversation: string): void {
    this.number(conversation)
  }

  /** An update of `conversation` nobody watches: it takes a number, and its numbering and what's kept of it go. */
  pass(conversation: string): void {
    this.#given(this.head(conversation) + 1)
    this.#numbered.delete(conversation)
  }

  /**
   * The gateway relayed `conversation` up to `n` (`watch`'s `after`), which a run before this one numbered, or another
   * host: its clock was ahead, or the reservation on disk was lost or never written. The gateway takes an update
   * numbered no higher for one it relayed already and tells no watcher, so this numbering goes on above it. Its next
   * update follows the last one given here, so a follower that has that one isn't sent to read the conversation again.
   * A number the direct route couldn't carry (`DIRECT_SEQ_BASE` plus it past the largest exact integer) is no number
   * this host gave: it's ignored.
   */
  relayed(conversation: string, n: number): void {
    if (n > Number.MAX_SAFE_INTEGER - DIRECT_SEQ_BASE) return
    const numbered = this.#numbered.get(conversation)
    if (!numbered) {
      this.#given(n)
      return
    }
    if (n <= numbered.head) return
    numbered.raised ??= numbered.head
    numbered.head = this.#given(n)
  }

  /** Keeps `conversation`'s update just numbered; the oldest go past `bound`, and what was kept after a gap is let go. */
  keep(conversation: string, update: KeptUpdate, bound: KeptBound): void {
    const numbered = this.#open(conversation)
    const last = numbered.updates.at(-1)?.n ?? numbered.from
    const follows = numbered.raised ?? update.n - 1
    delete numbered.raised
    if (last !== follows) {
      // Something numbered here before it isn't kept: a follower further back than the update before it reads again.
      const lostBatch = numbered.updates.filter((lost) => lost.batch).at(-1)
      if (lostBatch) giveUp(numbered, lostBatch)
      numbered.updates = []
      numbered.bytes = 0
      numbered.skips = undefined
      numbered.given = update.n - 1
    } else if (follows !== update.n - 1) (numbered.skips ??= new Map()).set(update.n, follows)
    numbered.updates.push(update)
    numbered.bytes += keptBytes(update)
    trim(numbered, bound)
  }

  /**
   * Every watcher of `conversation` reads `reads` and none reads only the whole form: each kept update's whole line
   * goes where it keeps another line they read. One that reads only the whole form later is told to read the
   * conversation again where it isn't kept (`since`, `servedFor`), never sent a line it can't read.
   */
  unreadWhole(conversation: string, reads: LiveForm): void {
    const numbered = this.#numbered.get(conversation)
    if (!numbered) return
    for (const update of numbered.updates) {
      if (update.text === undefined) continue
      const other = (update.formed !== undefined && readsLiveForm(reads, update.formed.form)) || (update.compact !== undefined && readsLiveForm(reads, COMPACT_LIVE_FORM))
      if (!other) continue
      numbered.bytes -= update.text.length
      delete update.text
    }
  }

  /** `conversation`'s watchers need less kept (`bound`): the oldest of what's kept of it go past that. */
  bound(conversation: string, bound: KeptBound): void {
    const numbered = this.#numbered.get(conversation)
    if (numbered) trim(numbered, bound)
  }

  /** Nobody watches `conversation` any more: its numbering and what's kept of it go. */
  drop(conversation: string): void {
    this.#numbered.delete(conversation)
  }

  /** Every conversation numbered here, which someone watches or did until now. */
  conversations(): IterableIterator<string> {
    return this.#numbered.keys()
  }

  /**
   * `conversation`'s kept updates after `after`, for a link whose gateway relayed up to it: `missed`; `gone` when some
   * of what came after it is no longer kept; and `batch`, a line of the newest batch after it, kept or the notice in
   * place of one given up, which the notice to read the conversation again is made from (none where only a move's
   * steps went by).
   */
  after(conversation: string, after: number): { missed: KeptUpdate[]; gone: boolean; batch?: string } | undefined {
    const numbered = this.#numbered.get(conversation)
    if (!numbered?.updates.length) return undefined
    const missed = numbered.updates.filter((update) => update.n > after)
    const kept = missed.filter((update) => update.batch).at(-1)
    const batch = kept ? lineOf(kept) : numbered.givenBatch && numbered.givenBatch.n > after ? numbered.givenBatch.notice : undefined
    return { missed, gone: numbered.given !== undefined && numbered.given > after, ...(batch !== undefined && { batch }) }
  }

  /**
   * `conversation`'s updates after `after`, as a reader of `reads` is sent them: none when it has the last, undefined
   * when not every one is kept in a form it reads (it's from before what's kept, or from another numbering).
   */
  since(conversation: string, after: number, reads: LiveForm): ServedUpdate[] | undefined {
    if (after === this.head(conversation)) return []
    const numbered = this.#numbered.get(conversation)
    if (!numbered || after > numbered.head) return undefined
    // It holds every update up to the one the first it lacks follows, and that one alone: any other number is from
    // before what's kept, or one never given here (a raise's, `relayed`).
    let at = numbered.updates.findIndex((update) => update.n > after)
    if (at === -1) at = numbered.updates.length
    const first = numbered.updates[0]
    const follows = at > 0 ? numbered.updates[at - 1]!.n : first ? numbered.skips?.get(first.n) ?? first.n - 1 : numbered.from
    if (after !== follows) return undefined
    const served: ServedUpdate[] = []
    for (const update of numbered.updates.slice(at)) {
      const one = servedFor(update, reads)
      if (!one) return undefined
      served.push(one)
    }
    return served
  }

  /** How much is kept, for Diagnostics and the measure of what keeping costs. */
  readings(): KeptReadings {
    let updates = 0
    let bytes = 0
    for (const numbered of this.#numbered.values()) {
      updates += numbered.updates.length
      bytes += numbered.bytes + (numbered.givenBatch?.notice.length ?? 0)
    }
    return { conversations: this.#numbered.size, updates, bytes }
  }

  /** `conversation`'s numbering, begun after the highest number given where it has none. */
  #open(conversation: string): Numbered {
    let numbered = this.#numbered.get(conversation)
    if (!numbered) this.#numbered.set(conversation, (numbered = { head: this.#top, from: this.#top, updates: [], bytes: 0 }))
    return numbered
  }

  /** `n` is given: reserved on disk first, where it's past what was. */
  #given(n: number): number {
    if (n >= this.#reserved) {
      // Past what's on disk only once it's kept there: where it can't be, the next number tries again
      // (`numberFloor`).
      const upTo = n + NUMBERS_RESERVED
      if (this.#floor.reserve(upTo)) this.#reserved = upTo
    }
    this.#top = Math.max(this.#top, n)
    return n
  }
}

/** The oldest of `kept` go past `bound`; the newest stays, however large, so its follower is resumed from it. */
function trim(kept: Numbered, bound: KeptBound): void {
  let lostBatch: KeptUpdate | undefined
  while (kept.updates.length > bound.updates || (kept.bytes > bound.bytes && kept.updates.length > 1)) {
    const given = kept.updates.shift()!
    kept.bytes -= keptBytes(given)
    kept.given = given.n
    kept.skips?.delete(given.n)
    if (given.batch) lostBatch = given
  }
  if (lostBatch) giveUp(kept, lostBatch)
}

/**
 * The batch `update` is no longer kept: the notice to read its conversation again at it stays in its place, a line of a
 * few hundred bytes whatever the batch's size, made once as it goes.
 */
function giveUp(kept: Numbered, update: KeptUpdate): void {
  const line = lineOf(update)
  const head = line === undefined ? null : readEventLine(line)
  const notice = head?.type === "live-batch" ? historyChangedNotice({ type: head.type, conversation: head.conversation, payload: head.payload }) : null
  if (notice) kept.givenBatch = { n: update.n, notice: runtimeEventLine("event", notice).slice(0, -1) }
}
