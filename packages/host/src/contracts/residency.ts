import type { ThreadPage } from "@mako/sessions"
import type { ModelOption } from "@mako/sessions/settings"
import type { ConversationControl } from "./conversation-control.js"
import type { LiveRequest } from "./live-conversations.js"
import type { Entry } from "@mako/sessions/entries"

/**
 * How the host and each window decide which conversations stay in memory.
 *
 * A conversation's transcript is durable elsewhere (the host's journal, the
 * host for a window), so letting one go costs only the read that brings it
 * back, and that read grows with its size. The rule:
 *
 * - Pinned conversations always stay: whatever is running, waiting on the
 *   person, mid-operation or on screen. Their weight still counts.
 * - The `recent` most recently used of the rest stay whatever they weigh,
 *   so going back and forth between a few is instant.
 * - The others stay, most recently used first, while the total fits in
 *   `bytes`; one that does not fit goes, and a smaller older one may still
 *   stay in the room it leaves.
 *
 * Since a reload costs about what it frees, least-recently-used by bytes is
 * also the cheapest rule to be wrong with (GreedyDual-Size with cost
 * proportional to size reduces to it). Under budget nothing goes: memory
 * nobody else needs is not worth a reload.
 */
export interface ResidencyBudget {
  bytes: number
  recent: number
  /**
   * The host's alone: one of the rest unused this long goes under budget too, to its listing's line. A few hundred
   * conversations read in as the host starts and never looked at again held their content and a connection each.
   */
  idleMs?: number
}

export interface ResidencyCandidate {
  id: string
  /** When anything last read or changed it; only the order matters. */
  usedAt: number
  weight: number
  pinned: boolean
}

export interface ResidencyPlan {
  evict: string[]
  /** What stays, pinned included, by `liveContentWeight`. */
  kept: number
  pinned: number
}

export function residencyPlan(candidates: readonly ResidencyCandidate[], budget: ResidencyBudget, now?: number): ResidencyPlan {
  const idleBefore = budget.idleMs !== undefined && now !== undefined ? now - budget.idleMs : -Infinity
  let kept = 0
  let pinned = 0
  const loose: ResidencyCandidate[] = []
  for (const candidate of candidates) {
    if (!candidate.pinned) loose.push(candidate)
    else {
      kept += candidate.weight
      pinned += candidate.weight
    }
  }
  loose.sort((left, right) => right.usedAt - left.usedAt)
  const evict: string[] = []
  loose.forEach((candidate, index) => {
    if (index < budget.recent || (candidate.usedAt >= idleBefore && kept + candidate.weight <= budget.bytes)) kept += candidate.weight
    else evict.push(candidate.id)
  })
  return { evict, kept, pinned }
}

/** What a conversation holds that grows with it. */
export interface LiveContent {
  blocks: readonly Entry[]
  base?: ThreadPage | null
  requests?: readonly LiveRequest[]
  control?: ConversationControl
  /** Devin's model choices alone are 113KB. */
  configOptions?: readonly ModelOption[]
}

/** What holding `content`'s own arrays and their items costs, whoever else holds the items. */
function overhead(content: LiveContent): number {
  return 1024 + 8 * (content.blocks.length + (content.base?.entries.length ?? 0) + (content.requests?.length ?? 0))
}

/** What `ContentWeights` measures: each kept once by whoever holds it. */
export type Measured = Entry | LiveRequest | ConversationControl | readonly ModelOption[]

/**
 * About how many bytes content keeps alive: twice its JSON length, a
 * stand-in for the strings plus the objects holding them. Blocks, entries
 * and requests are immutable and shared from one revision to the next, so
 * each is measured once by the store that holds them; a later call walks
 * only what changed.
 */
export class ContentWeights {
  readonly #measured = new WeakMap<Measured, number>()
  /**
   * What an entry weighs when its JSON doesn't say: the host's paged entries
   * (`paged-entries.ts`), whose content is read from their journal's row only
   * when asked, so measuring one by its JSON would read it back.
   */
  readonly #held?: (value: Measured) => number | undefined

  constructor(held?: (value: Measured) => number | undefined) {
    this.#held = held
  }

  /**
   * A capture cache supplies `shared` to count immutable payload once across
   * views; `share` adds a view's objects to it once it decides to keep it.
   */
  of(content: LiveContent, shared?: Set<object>): number {
    let bytes = overhead(content)
    const weight = (value: Measured) => (shared?.has(value) ? 0 : this.#measure(value))
    for (const block of content.blocks) bytes += weight(block)
    for (const entry of content.base?.entries ?? []) bytes += weight(entry)
    for (const request of content.requests ?? []) bytes += weight(request)
    if (content.control) bytes += weight(content.control)
    if (content.configOptions) bytes += weight(content.configOptions)
    return bytes
  }

  /** Counts `content` in `shared` without measuring it: what a view shares with it then weighs nothing. */
  share(content: LiveContent, shared: Set<object>): void {
    for (const block of content.blocks) shared.add(block)
    for (const entry of content.base?.entries ?? []) shared.add(entry)
    for (const request of content.requests ?? []) shared.add(request)
    if (content.control) shared.add(content.control)
    if (content.configOptions) shared.add(content.configOptions)
  }

  /**
   * What `content` keeps alive beyond `held`, compared by position: a block or entry that is the same object at the
   * same index in `held` weighs nothing. A new revision shares its arrays' items with the last one, so this is a walk
   * of pointer comparisons, cheap enough for every capture. It can only overstate what `of` with a shared set says:
   * an item that moved to another index is counted.
   */
  beyond(content: LiveContent, held: LiveContent | undefined): number {
    let bytes = overhead(content)
    bytes += this.#beyond(content.blocks, held?.blocks)
    bytes += this.#beyond(content.base?.entries ?? [], held?.base?.entries)
    bytes += this.#beyond(content.requests ?? [], held?.requests)
    if (content.control && content.control !== held?.control) bytes += this.#measure(content.control)
    if (content.configOptions && content.configOptions !== held?.configOptions) bytes += this.#measure(content.configOptions)
    return bytes
  }

  #beyond(items: readonly Measured[], held: readonly Measured[] | undefined): number {
    if (items === held) return 0
    let bytes = 0
    for (let index = 0; index < items.length; index++) if (items[index] !== held?.[index]) bytes += this.#measure(items[index]!)
    return bytes
  }

  /** What one entry weighs, measured once while it is the same object: twice its JSON length. */
  entry(value: Entry): number {
    return this.#measure(value)
  }

  #measure(value: Measured): number {
    const held = this.#held?.(value)
    if (held !== undefined) return held
    let bytes = this.#measured.get(value)
    if (bytes === undefined) {
      bytes = JSON.stringify(value).length * 2
      this.#measured.set(value, bytes)
    }
    return bytes
  }
}
