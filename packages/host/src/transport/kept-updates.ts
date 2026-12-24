import { COMPACT_LIVE_FORM, type LiveForm, readsLiveForm } from "@mako/protocol/live-form"

/**
 * One update of a watched conversation, numbered by its owner and kept to be sent again: its line whole (or the notice
 * in its place); in the compact live form where it has one that fits; and `formed`, its line in a newer form (a roster
 * or a history page as what changed) where its watchers read that as it came (`liveLines`, `writtenFor`). Its lines
 * alone: the event would hold every other form it has (its batch's history page among them) for as long as it's kept.
 */
export type KeptUpdate = { n: number; text: string; compact?: string; formed?: { line: string; form: LiveForm }; correlationId?: string }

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

/** What a kept update counts against a bound's bytes: each line it keeps. */
export function keptBytes(update: KeptUpdate): number {
  return update.text.length + (update.compact?.length ?? 0) + (update.formed?.line.length ?? 0)
}

/** The newest of an update's lines a reader of `reads` reads: whole when it reads no other. */
export function servedFor(update: KeptUpdate, reads: LiveForm): ServedUpdate {
  const formed: KeptUpdate["formed"] = update.formed && readsLiveForm(reads, update.formed.form) ? update.formed
    : update.compact !== undefined && readsLiveForm(reads, COMPACT_LIVE_FORM) ? { line: update.compact, form: COMPACT_LIVE_FORM }
    : undefined
  return { n: update.n, line: formed?.line ?? update.text, ...(formed && { form: formed.form }), ...(update.correlationId && { correlationId: update.correlationId }) }
}

/**
 * The owner's numbering of its conversations' updates (`n`), one count per conversation, and the last few updates of
 * each watched one. Every update of a conversation takes the next number, watched or not, so a follower can tell from
 * the last number alone whether anything went by; only a watched one's are kept, in order with no number missing, and
 * what's kept of one nobody watches any more is let go (`drop`).
 *
 * A conversation's first number here is one above `base`, the clock when the host started: a host started again numbers
 * above what it gave before, so a follower's number from before reads as older than anything kept.
 */
export class KeptUpdates {
  readonly #base: number
  readonly #numbers = new Map<string, number>()
  readonly #kept = new Map<string, { updates: KeptUpdate[]; bytes: number; given?: number }>()

  constructor(base: number) {
    this.#base = Math.max(1, Math.floor(base))
  }

  /** The number of `conversation`'s last update here, or `base` before any. */
  head(conversation: string): number {
    return this.#numbers.get(conversation) ?? this.#base
  }

  /** The next number of `conversation`'s updates. One that isn't kept leaves nothing kept before it to serve. */
  number(conversation: string): number {
    const n = this.head(conversation) + 1
    this.#numbers.set(conversation, n)
    return n
  }

  /** Keeps `conversation`'s update just numbered; the oldest go past `bound`, and what was kept after a gap is let go. */
  keep(conversation: string, update: KeptUpdate, bound: KeptBound): void {
    let kept = this.#kept.get(conversation)
    if (kept && kept.updates.length && kept.updates.at(-1)!.n !== update.n - 1) {
      this.#kept.delete(conversation)
      kept = undefined
    }
    // Nothing before it is kept: a follower further back than the update before it can't be served from here. Where it's
    // the first number this host gave the conversation, nothing came before it here to give up.
    if (!kept) this.#kept.set(conversation, (kept = { updates: [], bytes: 0, ...(update.n - 1 > this.#base && { given: update.n - 1 }) }))
    kept.updates.push(update)
    kept.bytes += keptBytes(update)
    trim(kept, bound)
  }

  /** `conversation`'s watchers need less kept (`bound`): the oldest of what's kept of it go past that. */
  bound(conversation: string, bound: KeptBound): void {
    const kept = this.#kept.get(conversation)
    if (kept) trim(kept, bound)
  }

  /** Lets go of what's kept of `conversation`, which nobody watches any more; its numbering goes on. */
  drop(conversation: string): void {
    this.#kept.delete(conversation)
  }

  /** Every conversation something is kept of. */
  conversations(): IterableIterator<string> {
    return this.#kept.keys()
  }

  /**
   * `conversation`'s kept updates after `after`, for a link whose gateway relayed up to it: `missed`, or `gone` when
   * some of what came after it is no longer kept.
   */
  after(conversation: string, after: number): { missed: KeptUpdate[]; gone: boolean } | undefined {
    const kept = this.#kept.get(conversation)
    if (!kept) return undefined
    return { missed: kept.updates.filter((update) => update.n > after), gone: kept.given !== undefined && kept.given > after }
  }

  /**
   * `conversation`'s updates after `after`, as a reader of `reads` is sent them: none when it has the last, undefined
   * when not every one is kept (it's from before what's kept, or from another numbering).
   */
  since(conversation: string, after: number, reads: LiveForm): ServedUpdate[] | undefined {
    const head = this.head(conversation)
    if (after === head) return []
    const kept = this.#kept.get(conversation)
    const first = kept?.updates[0]?.n
    if (!kept || first === undefined || after > head || after < first - 1) return undefined
    return kept.updates.slice(after - first + 1).map((update) => servedFor(update, reads))
  }

  /** How much is kept, for Diagnostics and the measure of what keeping costs. */
  readings() {
    let updates = 0
    let bytes = 0
    for (const kept of this.#kept.values()) {
      updates += kept.updates.length
      bytes += kept.bytes
    }
    return { conversations: this.#kept.size, updates, bytes }
  }
}

/** The oldest of `kept` go past `bound`; the newest stays, however large, so its follower is resumed from it. */
function trim(kept: { updates: KeptUpdate[]; bytes: number; given?: number }, bound: KeptBound): void {
  while (kept.updates.length > bound.updates || (kept.bytes > bound.bytes && kept.updates.length > 1)) {
    const given = kept.updates.shift()!
    kept.bytes -= keptBytes(given)
    kept.given = given.n
  }
}
