/**
 * A Fin's report in one line, as a run's public events carry it (`run-events.ts`) and the host's own lists do
 * (`firstParagraph`). On its own so the host's start doesn't load the run events with it.
 */

/**
 * A Fin's report as a run's public events give it: its summary's first paragraph
 * (`firstParagraph`); for none, how it ended.
 */
export function digestLine(summary: string, status: string): string {
  if (!summary.trim()) return status === "done" ? "it finished." : "it failed."
  return firstParagraph(summary)
}

/** Words in one line: the first paragraph past any heading, at most `DIGEST_LINE_CHARS`, and how much more there is. */
export function firstParagraph(text: string): string {
  const summary = text.trim()
  const paragraphs = paragraphsOf(summary)
  const first = (paragraphs[0] ?? summary).replace(/\s+/g, " ")
  if (paragraphs.length <= 1 && first.length <= DIGEST_LINE_CHARS) return first
  const shown = first.length > DIGEST_LINE_CHARS ? `${first.slice(0, DIGEST_LINE_CHARS - 1).trimEnd()}…` : first
  return `${shown} (+${Math.max(1, summary.length - shown.length).toLocaleString("en-US")} chars)`
}

/** The most of a report's first paragraph its line carries. */
export const DIGEST_LINE_CHARS = 480

function paragraphsOf(summary: string): string[] {
  return summary.trim().split(/\n\s*\n/).map((paragraph) => paragraph.split("\n").filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line)).join("\n").trim()).filter(Boolean)
}
