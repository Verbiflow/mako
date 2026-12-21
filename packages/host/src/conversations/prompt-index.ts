import type { Entry } from "@mako/sessions/entries"
import { inSlices, type Steps } from "@mako/sessions/slices"
import type { ThreadPage } from "@mako/sessions"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import type { LiveHistoryCursor, PromptPlace } from "../contracts/live-history.js"
import { boundedJson, type HistoryBlocks } from "../contracts/history-pages.js"
import { nativeHistoryRevision } from "../contracts/native-history.js"
import { basePrompt, baseRequestNames, livePrompt, opensQuestion, promptBefore, promptWords, type PromptIndex, type PromptIndexEntry, type PromptWords } from "../contracts/prompt-index.js"
import { ColdJournal } from "./live-journal.js"

/** Conversations whose journal prompts are kept between reads: the few a person reads, with room for the rail's. */
const CONVERSATIONS_KEPT = 64
/** Native histories whose earlier prompts are kept between reads. */
const NATIVE_KEPT = 16
/** How many blocks a step looks at before `inSlices` may let other work run. */
const STEP = 256

/** What one conversation's journal was found to hold: its prompts among the blocks from `covered` up to `scanned`. */
interface Scanned {
  covered: number
  scanned: number
  prompts: PromptIndexEntry[]
}

/** The prompts of a native history before `start`, as read at `revision`. */
interface NativeEarlier {
  revision: string
  start: number
  entries: { index: number; entry: Entry }[]
}

/** Where a reader reads a native history: a page of it, `limit` entries ending before `before`. */
export type NativePage = (path: string, before?: number, limit?: number) => Promise<ThreadPage | null>
export type NativeEntry = (path: string, id: string) => Promise<Entry | null>

/**
 * Every prompt of a conversation, for the turn navigator (`contracts/prompt-index.ts`), kept as it's read so a long
 * Thread is looked at once: a later read checks the prompts it found still stand where they were (a rewound journal
 * drops the ones past its end) and reads only the blocks written since. A journal no host holds in memory is read
 * through its turn index (`turn_index`, written in the transaction that writes each block), so only its prompts' own
 * rows are read, never a walk of its blocks.
 */
export class PromptIndexes {
  readonly #live = new Map<string, Scanned>()
  readonly #native = new Map<string, NativeEarlier>()
  readonly #nativePage?: NativePage
  readonly #nativeEntry?: NativeEntry

  constructor(nativePage?: NativePage, nativeEntry?: NativeEntry) {
    this.#nativePage = nativePage
    this.#nativeEntry = nativeEntry
  }

  /** Conversation `id`'s prompts before `before`, from the view captured as `token`. */
  async index(id: string, token: string, snapshot: LiveSnapshot, blocks: HistoryBlocks, before?: LiveHistoryCursor): Promise<PromptIndex> {
    const covered = snapshot.baseCoveredBlocks ?? 0
    const base = snapshot.base
    const prompts: PromptIndexEntry[] = []
    let complete = true
    if (base) {
      const earlier = base.start > 0 ? await this.#earlier(base) : []
      if (!earlier) complete = false
      const names = baseRequestNames(snapshot, [...(earlier ?? []).map((item) => item.entry), ...base.entries])
      for (const { index, entry } of earlier ?? [])
        if (opensQuestion(entry)) prompts.push(basePrompt(entry, index, covered, names))
      for (const [offset, entry] of base.entries.entries())
        if (opensQuestion(entry)) prompts.push(basePrompt(entry, base.start + offset, covered, names))
    }
    const baseEnd = base ? base.start + base.entries.length : 0
    for (const prompt of await inSlices(this.#journal(id, blocks, covered)))
      prompts.push(prompt.from.base === baseEnd ? prompt : boundedJson({ ...prompt, from: { blocks: prompt.from.blocks, base: baseEnd } }))
    return { token, prompts: before ? prompts.filter((prompt) => promptBefore(prompt.from, before)) : prompts, ...before && { before }, complete }
  }

  /** One prompt's whole words, from the view or, for a native entry before what the view holds, from its record. */
  async words(snapshot: LiveSnapshot, blocks: HistoryBlocks, at: PromptPlace): Promise<PromptWords> {
    if (at.side === "live") {
      const words = promptWords(blocks.at(at.index))
      if (!words) throw new Error("That prompt is no longer in this conversation.")
      return words
    }
    const base = snapshot.base
    const held = base?.entries[at.index - base.start]
    if (held && (at.id === undefined || held.id === at.id)) {
      const words = promptWords(held)
      if (words) return words
    }
    if (base && at.id && this.#nativeEntry) {
      const words = promptWords(await this.#nativeEntry(base.ref.path, at.id) ?? undefined)
      if (words) return words
    }
    throw new Error("That prompt is no longer in this conversation.")
  }

  /** Conversation `id` is gone: what was kept of it goes too. */
  forget(id: string): void {
    this.#live.delete(id)
  }

  *#journal(id: string, blocks: HistoryBlocks, covered: number): Steps<PromptIndexEntry[]> {
    let held = this.#live.get(id)
    if (held && (held.covered !== covered || held.scanned > blocks.length || !(yield* stands(held.prompts, blocks)))) held = undefined
    const prompts = held ? held.prompts.slice() : []
    const from = held?.scanned ?? covered
    if (blocks instanceof ColdJournal) {
      for (const [step, { index }] of blocks.promptRows(from).entries()) {
        const entry = blocks.at(index)
        if (opensQuestion(entry)) prompts.push(livePrompt(entry, index, 0))
        if (step % STEP === STEP - 1) yield
      }
    } else {
      for (let index = from; index < blocks.length; index++) {
        const entry = blocks.at(index)
        if (opensQuestion(entry)) prompts.push(livePrompt(entry, index, 0))
        if (index % STEP === STEP - 1) yield
      }
    }
    this.#live.delete(id)
    this.#live.set(id, { covered, scanned: blocks.length, prompts })
    if (this.#live.size > CONVERSATIONS_KEPT) this.#live.delete(this.#live.keys().next().value!)
    return prompts
  }

  /** The native history's entries before what `base` holds, read at its revision; undefined when they can't be read. */
  async #earlier(base: NonNullable<LiveSnapshot["base"]>): Promise<{ index: number; entry: Entry }[] | undefined> {
    const path = base.ref.path
    const revision = nativeHistoryRevision(base)
    const held = this.#native.get(path)
    if (held && held.revision === revision && held.start >= base.start) return held.entries.filter((item) => item.index < base.start)
    if (!this.#nativePage) return undefined
    const page = await this.#nativePage(path, base.start, base.start).catch(() => null)
    if (!page || page.start !== 0 || page.entries.length !== base.start || nativeHistoryRevision(page) !== revision) return undefined
    const entries = page.entries.flatMap((entry, index) => entry.type === "user" ? [{ index, entry }] : [])
    this.#native.delete(path)
    this.#native.set(path, { revision, start: base.start, entries })
    if (this.#native.size > NATIVE_KEPT) this.#native.delete(this.#native.keys().next().value!)
    return entries
  }
}

/** Whether each prompt found before is still a prompt at its place: a journal can be rewound or a block rewritten. */
function* stands(prompts: readonly PromptIndexEntry[], blocks: HistoryBlocks): Steps<boolean> {
  const rows = blocks instanceof ColdJournal ? new Map(blocks.promptRows(0).map((row) => [row.index, row.request])) : undefined
  for (const [step, prompt] of prompts.entries()) {
    if (prompt.place.side !== "live") return false
    if (rows) {
      if (!rows.has(prompt.place.index) || (rows.get(prompt.place.index) ?? undefined) !== prompt.requestId) return false
    } else {
      const entry = blocks.at(prompt.place.index)
      if (entry?.type !== "user" || entry.steeringFor || entry.requestId !== prompt.requestId || entry.at !== prompt.at) return false
    }
    if (step % STEP === STEP - 1) yield
  }
  return true
}
