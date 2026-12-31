import { useMemo, useState } from "react"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import type { PromptIndexEntry } from "@mako/host/contracts/prompt-index"
import { shortPromptLabel, type Exchange } from "@/lib/exchanges"
import { indexedPromptWords, personPromptLabel, personPromptWords, type PromptAuthors } from "@/state/person-prompts"

export interface NavigatorPrompt {
  /** Its turn's id: on a loaded page the exchange's, otherwise the one its turn will have once loaded. */
  id: string
  /** One line of it, for the tick's name. */
  label: string
  /** When it was sent, where known. */
  at?: number
  /** The names of the files sent with it. */
  attachments: readonly string[]
  /** Its loaded turn, which holds its whole words; absent for a prompt only the index holds. */
  exchange?: Exchange
  /** Where the index says it lies, for a prompt on a page not loaded: read back to `from` to jump, and its whole words from its owner. */
  indexed?: PromptIndexEntry
  /** The snapshot knows the words before the index locates the turn. */
  pendingWords?: string
}

export interface Navigation {
  prompts: NavigatorPrompt[]
  /** The question the reader is in: the prompt `id` belongs to, or the last. */
  active(id: string | null): string | null
  adjacent(id: string | null, direction: -1 | 1): string | undefined
  /** The position of prompt `id` in `prompts`. */
  indexOf(id: string): number
}

type PendingPrompt = Pick<PromptIndexEntry, "key" | "requestId" | "text" | "at" | "attachments">
type EarlierPrompt = PromptIndexEntry | PendingPrompt

/** Only dispatched prompts named by the page, in transcript order. A queued request has no turn to jump to. */
export function pendingPrompts(ids: readonly string[], lookup: (id: string) => LiveRequest | undefined): PendingPrompt[] {
  const prompts: PendingPrompt[] = []
  for (const id of new Set(ids)) {
    const request = lookup(id)
    if (!request || request.quiet || request.joinedInto || request.continues) continue
    prompts.push({ key: `acp-request-${id}`, requestId: id, text: request.text, at: request.createdAt,
      attachments: request.attachments.map(file => file.name) })
  }
  return prompts
}

const NO_INDEX: readonly EarlierPrompt[] = []

/**
 * Every question of the conversation, in order: the prompt index's for the pages not loaded (`indexed`), then the
 * loaded turns'. Every row belongs to the most recent question, including the rows that have no tick of their own.
 */
export function navigatorPrompts(exchanges: readonly Exchange[], authors?: PromptAuthors, index: readonly EarlierPrompt[] = NO_INDEX): Navigation {
  const prompts: NavigatorPrompt[] = []
  const loaded = new Set(exchanges.map((exchange) => exchange.id))
  for (const entry of index) {
    if (loaded.has(entry.key)) continue
    loaded.add(entry.key)
    const words = indexedPromptWords(entry, authors)
    if (words === undefined) continue
    const label = shortPromptLabel(words)
    if (label) prompts.push({ id: entry.key, label, at: entry.at, attachments: entry.attachments ?? [],
      ..."from" in entry ? { indexed: entry } : { pendingWords: words } })
  }
  const positions = new Map<string, number>()
  for (const exchange of exchanges) {
    const label = personPromptLabel(exchange, authors)
    if (label) prompts.push({ id: exchange.id, label, at: exchange.prompt?.timestamp ?? exchange.timestamp, exchange,
      attachments: exchange.prompt?.blocks.flatMap((block) => block.type === "attachment" ? [block.name] : []) ?? [] })
    positions.set(exchange.id, prompts.length - 1)
  }
  const at = new Map(prompts.map((prompt, place) => [prompt.id, place]))
  function current(id: string | null) {
    return (id === null ? undefined : positions.get(id)) ?? prompts.length - 1
  }
  return {
    prompts,
    active: (id: string | null) => prompts[current(id)]?.id ?? null,
    adjacent(id: string | null, direction: -1 | 1) {
      const place = current(id)
      // Between questions, Previous lands on the question above and Next on the one below.
      const next = direction === -1 && id && prompts[place]?.id !== id ? place : place + direction
      return prompts[next]?.id
    },
    indexOf: (id: string) => at.get(id) ?? -1,
  }
}

/** A prompt's words as the flyout reads them: its loaded turn's whole, or the head the index holds. */
export function navigatorWords(prompt: NavigatorPrompt, authors?: PromptAuthors): string {
  if (prompt.pendingWords !== undefined) return prompt.pendingWords
  if (prompt.exchange) return personPromptWords(prompt.exchange, authors) ?? prompt.label
  return (prompt.indexed && indexedPromptWords(prompt.indexed, authors)) ?? prompt.label
}

/** Whether the flyout holds all of a prompt's words, so Copy needs no read. */
export function holdsWholeWords(prompt: NavigatorPrompt): boolean {
  if (prompt.indexed) return prompt.indexed.length <= prompt.indexed.text.length
  return prompt.exchange?.unloaded === undefined
}

/** A question's row when the column has room: its 2px tick and the space a pointer finds it by. */
const ROW = 14
/** The closest rows pack. Past it, neighbouring questions share a row, so the column keeps the conversation's shape. */
const DENSE = 4

/** One row of the column: the questions from `first` to `last`, by their place in the navigation. */
export interface NavigatorRow {
  first: number
  last: number
}

/** The navigator column's rows, and how tall each is. */
export interface NavigatorRows {
  rows: NavigatorRow[]
  pitch: number
}

/** The column's rows for `count` questions in `height` pixels. */
export function navigatorRows(count: number, height: number): NavigatorRows {
  if (count <= 0 || height <= 0) return { rows: [], pitch: ROW }
  const fit = Math.max(1, Math.floor(height / DENSE))
  if (count <= fit) return { rows: Array.from({ length: count }, (_, index) => ({ first: index, last: index })), pitch: Math.min(ROW, height / count) }
  const rows = Array.from({ length: fit }, (_, index) => ({ first: Math.floor((index * count) / fit), last: Math.floor(((index + 1) * count) / fit) - 1 }))
  return { rows, pitch: height / fit }
}

/** Streaming rebuilds exchanges around the same prompts. Keep the list, its positions and both virtualizers stable. */
export function useNavigatorPrompts(exchanges: readonly Exchange[], authors?: PromptAuthors, index?: readonly EarlierPrompt[]): Navigation {
  const [held, setHeld] = useState(exchanges)
  const turns = held === exchanges || samePrompts(held, exchanges) ? held : exchanges
  if (turns !== held) setHeld(turns)
  return useMemo(() => navigatorPrompts(turns, authors, index), [turns, authors, index])
}

function samePrompts(before: readonly Exchange[], after: readonly Exchange[]): boolean {
  return before.length === after.length && after.every((exchange, index) => {
    const held = before[index]!
    return held === exchange || (held.id === exchange.id && held.prompt === exchange.prompt &&
      held.direct === exchange.direct && held.unloaded === exchange.unloaded && held.unloadedPrompt === exchange.unloadedPrompt)
  })
}
