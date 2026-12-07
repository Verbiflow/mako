/**
 * The characters a chip shows as in the composer. Apart from `draft-view.ts`, which is the composer's: the desk's start
 * names referenced conversations (`thread-references.ts`) and needs only these.
 */

const LABEL_LIMIT = 48

/**
 * The characters a chip shows as in the composer: `@`, which its mark covers,
 * then its words, cut to one short line.
 */
export function chipLabel(words: string): string {
  const flat = words.replace(/\s+/g, " ").trim() || "Untitled"
  return `@${flat.length > LABEL_LIMIT ? `${flat.slice(0, LABEL_LIMIT - 1).trimEnd()}…` : flat}`
}

/** The characters a referenced conversation shows as in the composer. */
export function threadLabel(title: string | undefined): string {
  const flat = (title ?? "").replace(/\s+/g, " ").trim() || "Untitled conversation"
  return `@${flat.length > LABEL_LIMIT ? `${flat.slice(0, LABEL_LIMIT - 1).trimEnd()}…` : flat}`
}
