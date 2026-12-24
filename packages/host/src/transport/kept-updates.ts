import { COMPACT_LIVE_FORM, type LiveForm, readsLiveForm } from "@mako/protocol/live-form"

/**
 * One update of a watched conversation, numbered by its owner and kept to be sent again. While the gateway watches it:
 * its line whole (or the notice in its place), its compact line where it has one that fits, and `formed`, its line in
 * the newer form the gateway's watchers read (a roster or a history page as what changed), where they read one. While
 * only direct watchers do: the one line they were sent, in the form they all read, as a direct tail kept it before
 * (`text` whole, else `compact` or `formed`). Its lines alone: the event would hold every other form it has (its batch's
 * history page among them) for as long as it's kept.
 */
export type KeptUpdate = { n: number; text?: string; compact?: string; formed?: { line: string; form: LiveForm }; correlationId?: string }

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

/**
 * Where the numbers come from: `base`, above every number this host gave before it last started, and `reserve`, which
 * keeps on disk that numbers below `upTo` may be given, before any of them is. A host started again starts above what
 * it reserved, whatever its clock says (`numberFloor`).
 */
export type NumberFloor = { readonly base: number; reserve(upTo: number): void }

/** How many numbers each reservation covers: one write to disk for each this many updates the host numbers. */
export const NUMBERS_RESERVED = 1 << 20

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

/**
 * One conversation's numbering and what's kept of it: `head`, its last number; `from`, the number its numbering here
 * began after; and its last few updates, in order with no number missing. `given`: the last number given and not kept.
 */
type Numbered = { head: number; from: number; updates: KeptUpdate[]; bytes: number; given?: number }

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
  /** Numbers below this may be given: kept on disk before any is. */
  #reserved: number
  readonly #numbered = new Map<string, Numbered>()

  constructor(floor: NumberFloor) {
    this.#floor = floor
    this.#top = Math.max(1, Math.floor(floor.base))
    this.#reserved = this.#top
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

  /** An update of `conversation` nobody is sent: it takes a number, and nothing kept before it can be served. */
  pass(conversation: string): void {
    this.#given(this.head(conversation) + 1)
    this.#numbered.delete(conversation)
  }

  /** Keeps `conversation`'s update just numbered; the oldest go past `bound`, and what was kept after a gap is let go. */
  keep(conversation: string, update: KeptUpdate, bound: KeptBound): void {
    const numbered = this.#open(conversation)
    const last = numbered.updates.at(-1)?.n ?? numbered.from
    if (last !== update.n - 1) {
      // Something numbered here before it isn't kept: a follower further back than the update before it reads again.
      numbered.updates = []
      numbered.bytes = 0
      numbered.given = update.n - 1
    }
    numbered.updates.push(update)
    numbered.bytes += keptBytes(update)
    trim(numbered, bound)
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
   * `conversation`'s kept updates after `after`, for a link whose gateway relayed up to it: `missed`, or `gone` when
   * some of what came after it is no longer kept.
   */
  after(conversation: string, after: number): { missed: KeptUpdate[]; gone: boolean } | undefined {
    const numbered = this.#numbered.get(conversation)
    if (!numbered?.updates.length) return undefined
    return { missed: numbered.updates.filter((update) => update.n > after), gone: numbered.given !== undefined && numbered.given > after }
  }

  /**
   * `conversation`'s updates after `after`, as a reader of `reads` is sent them: none when it has the last, undefined
   * when not every one is kept in a form it reads (it's from before what's kept, or from another numbering).
   */
  since(conversation: string, after: number, reads: LiveForm): ServedUpdate[] | undefined {
    if (after === this.head(conversation)) return []
    const numbered = this.#numbered.get(conversation)
    const first = numbered?.updates[0]?.n
    if (!numbered || first === undefined || after > numbered.head || after < first - 1) return undefined
    const served: ServedUpdate[] = []
    for (const update of numbered.updates.slice(after - first + 1)) {
      const one = servedFor(update, reads)
      if (!one) return undefined
      served.push(one)
    }
    return served
  }

  /** How much is kept, for Diagnostics and the measure of what keeping costs. */
  readings(): { conversations: number; updates: number; bytes: number } {
    let updates = 0
    let bytes = 0
    for (const numbered of this.#numbered.values()) {
      updates += numbered.updates.length
      bytes += numbered.bytes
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
      this.#reserved = n + NUMBERS_RESERVED
      this.#floor.reserve(this.#reserved)
    }
    this.#top = Math.max(this.#top, n)
    return n
  }
}

/** The oldest of `kept` go past `bound`; the newest stays, however large, so its follower is resumed from it. */
function trim(kept: Numbered, bound: KeptBound): void {
  while (kept.updates.length > bound.updates || (kept.bytes > bound.bytes && kept.updates.length > 1)) {
    const given = kept.updates.shift()!
    kept.bytes -= keptBytes(given)
    kept.given = given.n
  }
}
