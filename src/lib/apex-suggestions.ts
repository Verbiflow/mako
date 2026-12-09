import { splitWords, type LeadSuggestion, type SplitSuggestion } from "@mako/host/contracts/apexes"

/**
 * What the Inbox's suggestions about Apexes say (`apex-suggestion-rows.tsx`), apart from the rows so
 * `test-apex-suggestion-words.ts` reads them without a window.
 */

/** "Make Release prep an Apex?": a Thread that keeps starting Fins, asked as a question. */
export function leadTitle(suggestion: Pick<LeadSuggestion, "title">): string {
  return `Make ${suggestion.title} an Apex?`
}

/** What it would own: the drafted description's first line, else its newest Fins. */
export function leadLine(drafted: string | undefined, suggestion: Pick<LeadSuggestion, "fins">): string {
  return drafted?.split("\n", 1)[0]?.trim() || suggestion.fins.join(" · ")
}

/** "An Apex for web?": the second project an Apex's Fins work in, which could be its own Apex. */
export function splitTitle(suggestion: Pick<SplitSuggestion, "areas">): string {
  return `An Apex for ${suggestion.areas[1]!.name}?`
}

/** "Its Fins work in mako (7) and web (4). Each could be its own Apex." */
export function splitLine(suggestion: SplitSuggestion): string {
  return `${splitWords(suggestion)}. Each could be its own Apex.`
}
