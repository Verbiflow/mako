import type { ReactElement } from "react"
import { warmProse } from "@/lib/prose-parser-client"

/**
 * Settled prose, rendered once per text. `Markdown` is a pure function of
 * its input, and the elements it returns read references and the transcript
 * source from context when they render, so a thread switched back to or a
 * turn scrolled back into view reuses them instead of parsing again.
 *
 * What's kept is bounded by characters, because what an answer's elements
 * hold grows with its length: in a production build about 40 bytes of heap
 * a character, two thirds of it the parsed nodes `p` and `li` are handed. At
 * 6,000,000 characters the cache could hold about 230 MB of a window's heap,
 * the phone's too; 800,000 holds about 31 MB, the last few Threads' answers.
 */
const SETTLED_PROSE_ENTRIES = 600
export const SETTLED_PROSE_CHARS = 800_000
const settledProse = new Map<string, ReactElement>()
let settledProseChars = 0

/** The elements drawn for `text`, if they're kept; a read makes them the newest kept. */
export function heldSettledProse(text: string): ReactElement | undefined {
  const element = settledProse.get(text)
  if (element === undefined) return undefined
  settledProse.delete(text)
  settledProse.set(text, element)
  return element
}

/** Whether `text`'s elements are kept. Reads only. */
export function hasSettledProse(text: string): boolean {
  return settledProse.has(text)
}

/** Keeps `element` for `text`, the newest kept: in place of what `text` had, which counts no more. */
export function rememberSettledProse(text: string, element: ReactElement) {
  if (settledProse.delete(text)) settledProseChars -= text.length
  settledProse.set(text, element)
  settledProseChars += text.length
  while (
    settledProse.size > SETTLED_PROSE_ENTRIES ||
    settledProseChars > SETTLED_PROSE_CHARS
  ) {
    const oldest = settledProse.keys().next().value
    if (oldest === undefined) break
    settledProse.delete(oldest)
    settledProseChars -= oldest.length
  }
}

/**
 * Parses these settled answers ahead of their turns mounting (`warmProse`), the nearest first: the ones whose
 * elements aren't already kept from an earlier draw.
 */
export function warmSettledProse(texts: readonly string[]): void {
  warmProse(texts.filter((text) => !settledProse.has(text)))
}
