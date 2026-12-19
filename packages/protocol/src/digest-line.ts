/**
 * The line a Fin's report gets in its lead's digest, as the host writes it and a run's public events carry it
 * (`run-events.ts`). On its own so the host's start, which writes digests, doesn't load the run events with it.
 */

/**
 * A Fin's report as the line its lead's digest gives it (`finishedLine` in the host): its summary's first paragraph
 * (`firstParagraph`); for none, how it ended.
 */
export function digestLine(summary: string, status: string): string {
  if (!summary.trim()) return status === "done" ? "it finished." : "it failed."
  return firstParagraph(summary)
}

/** Words as a line of a digest carries them: the first paragraph past any heading, at most `DIGEST_LINE_CHARS`, and how much more there is. */
export function firstParagraph(text: string): string {
  const summary = text.trim()
  const paragraphs = paragraphsOf(summary)
  const first = (paragraphs[0] ?? summary).replace(/\s+/g, " ")
  if (paragraphs.length <= 1 && first.length <= DIGEST_LINE_CHARS) return first
  const shown = first.length > DIGEST_LINE_CHARS ? `${first.slice(0, DIGEST_LINE_CHARS - 1).trimEnd()}…` : first
  return `${shown} (+${Math.max(1, summary.length - shown.length).toLocaleString("en-US")} chars)`
}

/** The most of a finished report's first paragraph its digest line carries. */
export const DIGEST_LINE_CHARS = 480

function paragraphsOf(summary: string): string[] {
  return summary.trim().split(/\n\s*\n/).map((paragraph) => paragraph.split("\n").filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line)).join("\n").trim()).filter(Boolean)
}
