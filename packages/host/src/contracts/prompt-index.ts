import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "./live-conversations.js"
import type { LiveHistoryCursor, PromptPlace } from "./live-history.js"
import { boundedJson } from "./history-pages.js"
import { goalContinuePrompt, goalStartPrompt } from "./live-goals.js"
import { nativePromptRequestIds } from "./native-prompt-identity.js"
import { savedResumeAccount } from "./resume-account.js"
import { opensContinuation, savedContinuation } from "./turn-continuation.js"

/**
 * The prompt index: every prompt a conversation's history holds, in order, read by the window that shows it whatever
 * of the history it has loaded (`docs/transcript.md`, "The prompt index"). The turn navigator draws a tick for each,
 * so the whole conversation reads as a shape, and a tick for a prompt on a page not yet loaded reads back to `from`.
 *
 * An entry carries the head of its words (`PROMPT_HEAD` characters): more than a label holds (`PROMPT_LABEL_CHARS`, 512,
 * once its spaces are folded), so a tick reads the same before its page loads and after, and enough for the window to
 * tell the person's words from an agent's or Mako's by their opening, as it tells a loaded prompt's. Mako's goal prompts
 * are told by their whole words, so the host says so (`goal`). The whole is read on demand (`kind: "prompt"`), for Copy.
 */
export const PROMPT_HEAD = 640

export interface PromptIndexEntry {
  /** The id the window draws its turn under, as the projection names it (`acp-request-…`, `acp-user-…`, `native-user-…`). */
  key: string
  place: PromptPlace
  /** The request it was sent as, when Mako sent it. */
  requestId?: string
  /** When it was sent (epoch ms), where its history says. */
  at?: number
  /** Its words' head, at most `PROMPT_HEAD` characters. */
  text: string
  /** How long its words are whole: more than `text` holds means Copy reads the rest. */
  length: number
  /** The names of the files sent with it. */
  attachments?: string[]
  /** Its words are Mako's goal prompt, setting or continuing the conversation's goal: Mako's, unless the person sent them. */
  goal?: true
  /** The cursor a window reads back to (`LiveHistoryRead` snapshot `from`, or earlier pages) to hold this prompt. */
  from: LiveHistoryCursor
}

/**
 * The prompts of a view's history before `before` (all of them when absent), oldest first. `complete` is false when
 * part of the history couldn't be read for it (a native record whose earlier pages are gone): what it lists is still
 * in order, and the window keeps its own loaded prompts beside it.
 */
export interface PromptIndex {
  token: string
  prompts: PromptIndexEntry[]
  before?: LiveHistoryCursor
  complete: boolean
}

/** A prompt's whole words, as `kind: "prompt"` reads them. */
export interface PromptWords {
  text: string
  attachments?: string[]
}

/** Whether `entry` opens a question: a prompt that's neither a steer, nor Mako's words continuing or accounting for a turn. */
export function opensQuestion(entry: Entry | undefined): entry is Extract<Entry, { type: "user" }> {
  if (entry?.type !== "user" || entry.steeringFor) return false
  const head = entry.text.slice(0, 400)
  if (opensContinuation(head) && savedContinuation(entry.text)) return false
  return !savedResumeAccount(head)
}

function attachmentNames(entry: Extract<Entry, { type: "user" }>): string[] | undefined {
  const names = entry.attachments?.map((attachment) => attachment.name).filter(Boolean)
  return names?.length ? names : undefined
}

/** Whether `text` is Mako's prompt setting or continuing a goal, word for word (as `savedMakoPrompt` reads it). */
export function goalPrompt(text: string): boolean {
  const objective = /\n<objective>\n([\s\S]*?)\n<\/objective>\n/.exec(text)?.[1]
  if (objective === undefined) return false
  const words = text.trim()
  return words === goalStartPrompt(objective) || words === goalContinuePrompt(objective)
}

/** One prompt's entry in the index. */
export function promptEntry(entry: Extract<Entry, { type: "user" }>, key: string, place: PromptPlace, from: LiveHistoryCursor, requestId?: string): PromptIndexEntry {
  const attachments = attachmentNames(entry)
  return boundedJson({
    key, place, from,
    ...requestId && { requestId },
    ...entry.at !== undefined && { at: entry.at },
    text: entry.text.length > PROMPT_HEAD ? entry.text.slice(0, PROMPT_HEAD) : entry.text,
    length: entry.text.length,
    ...attachments && { attachments: attachments.map((name) => name.slice(0, 256)) },
    ...goalPrompt(entry.text) && { goal: true as const },
  })
}

/** A prompt's whole words. */
export function promptWords(entry: Entry | undefined): PromptWords | undefined {
  if (entry?.type !== "user") return undefined
  const attachments = attachmentNames(entry)
  return { text: entry.text, ...attachments && { attachments } }
}

/**
 * The request each of the native history's prompts was sent as, less any the history names twice: the names the
 * projection gives the same prompts (`live-projection.ts`), so an index entry's key is its loaded turn's id.
 */
export function baseRequestNames(snapshot: Pick<LiveSnapshot, "base" | "requests">, entries: Iterable<Entry>): Map<string, string> {
  if (!snapshot.base) return new Map()
  const names = nativePromptRequestIds(snapshot.base.ref, snapshot.requests)
  const seen = new Set<string>()
  for (const entry of entries) {
    if (entry.type !== "user" || entry.steeringFor || !entry.id) continue
    if (seen.has(entry.id)) names.delete(entry.id)
    seen.add(entry.id)
  }
  return names
}

/** A native history prompt's entry at absolute position `index`. */
export function basePrompt(entry: Extract<Entry, { type: "user" }>, index: number, covered: number, names: ReadonlyMap<string, string>): PromptIndexEntry {
  const requestId = (entry.id && names.get(entry.id)) || entry.requestId
  const key = requestId ? `acp-request-${requestId}` : entry.id ? `native-user-${entry.id}` : `foreign-entry-${index}`
  return promptEntry(entry, key, { side: "base", index, ...entry.id && { id: entry.id } }, { blocks: covered, base: index }, requestId)
}

/** A journal block's prompt entry at index `index`, after a native history ending at `baseEnd`. */
export function livePrompt(entry: Extract<Entry, { type: "user" }>, index: number, baseEnd: number): PromptIndexEntry {
  const key = entry.requestId ? `acp-request-${entry.requestId}` : `acp-user-${index}`
  return promptEntry(entry, key, { side: "live", index }, { blocks: index, base: baseEnd }, entry.requestId)
}

/** Whether a prompt read back to `from` lies before a window starting at `before`. */
export function promptBefore(from: LiveHistoryCursor, before: LiveHistoryCursor | undefined): boolean {
  if (!before) return true
  return from.blocks < before.blocks || (from.blocks === before.blocks && from.base < before.base)
}

/**
 * The index of a snapshot whose history is all in hand: its native history's entries, then its journal's blocks past
 * those the native history covers, as the projection draws them. A snapshot holding only the native history's newest
 * entries is complete once its reader passes the rest as `earlier` (oldest first, each with its absolute position).
 */
export function snapshotPromptIndex(token: string, snapshot: Pick<LiveSnapshot, "base" | "requests" | "baseCoveredBlocks">,
  blocks: { readonly length: number; at(index: number): Entry | undefined }, before?: LiveHistoryCursor,
  earlier?: readonly { index: number; entry: Entry }[]): PromptIndex {
  const prompts: PromptIndexEntry[] = []
  const covered = snapshot.baseCoveredBlocks ?? 0
  const base = snapshot.base
  if (base) {
    const names = baseRequestNames(snapshot, [...(earlier ?? []).map((item) => item.entry), ...base.entries])
    for (const { index, entry } of earlier ?? [])
      if (index < base.start && opensQuestion(entry)) prompts.push(basePrompt(entry, index, covered, names))
    for (const [offset, entry] of base.entries.entries())
      if (opensQuestion(entry)) prompts.push(basePrompt(entry, base.start + offset, covered, names))
  }
  const baseEnd = base ? base.start + base.entries.length : 0
  for (let index = covered; index < blocks.length; index++) {
    const entry = blocks.at(index)
    if (opensQuestion(entry)) prompts.push(livePrompt(entry, index, baseEnd))
  }
  const complete = !base || base.start === 0 || earlier !== undefined
  return { token, prompts: prompts.filter((prompt) => promptBefore(prompt.from, before)), ...before && { before }, complete }
}
