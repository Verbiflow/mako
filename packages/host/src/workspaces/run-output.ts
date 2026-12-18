import { diagnosticLine, runExcerpt, scrubRun } from "../base/diagnostic-output.js"
import { retainedReply, type RetainBudget } from "../base/retained-output.js"

/** Leave space for the run's status and file path in the enclosing tool reply. */
export const OUTPUT_BUDGET: Required<RetainBudget> = { lines: 400, chars: 24_000 }

/** Preserve errors overwritten by a progress bar, then collapse adjacent repeats. */
export function cleanOutput(raw: string): string {
  const lines: string[] = []
  for (const line of scrubRun(raw).replace(/\r\n/g, "\n").split("\n")) {
    const clean = printable(line)
    if (!clean.includes("\r")) lines.push(clean.trimEnd())
    else {
      const parts = clean.split("\r").map((part) => part.trimEnd()).filter(Boolean)
      const last = parts.pop()
      for (const part of parts) if (diagnosticLine(part)) lines.push(part)
      lines.push(last ?? "")
    }
  }
  const kept: string[] = []
  for (let index = 0; index < lines.length; ) {
    const line = lines[index]!
    let end = index + 1
    while (end < lines.length && lines[end] === line) end += 1
    const count = end - index
    if (line || kept.length) kept.push(count > 1 && line !== "" ? `${line}  [repeated ${count} times]` : line)
    index = end
  }
  while (kept.length && kept.at(-1) === "") kept.pop()
  return kept.join("\n")
}

/** Without control characters other than tab, such as a bell or a backspace. */
function printable(line: string): string {
  return line.replace(/[^\t\r\P{Cc}]/gu, "")
}

/**
 * A run's output for a tool reply (`retainedReply`): all of it when it fits, otherwise the start, diagnostics and the end (`runExcerpt`), and the path of the whole log. Several outputs in one reply
 * share it by each taking a smaller `budget`.
 */
export function presentOutput(raw: string, log: string, budget: Required<RetainBudget> = OUTPUT_BUDGET): string {
  const text = cleanOutput(raw)
  return text ? retainedReply(text, log, { budget, excerpt: runExcerpt }) : "(no output)"
}
