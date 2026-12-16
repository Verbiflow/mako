import { stripVTControlCharacters } from "node:util"
import { scrubSecrets } from "./host-log.js"
import { hostStopping } from "./host-scope.js"
import type { Excerpter } from "./retained-output.js"

// Keep location matches separate. Hundreds of stack frames must not displace the error that introduced them.
const FAULT = /\b(?:err|error\w*|fail(?:ed|ing|ure|ures)?|panic(?:ked)?|\w{0,60}(?:error|exception)|traceback|fatal|assert(?:ion)?|cannot|unable|not found|denied|refused|timed out|timeout|killed|out of memory|SIG(?:KILL|ABRT|SEGV)|ENOENT|EADDRINUSE|EACCES|exit code [1-9][0-9]*)\b|[✗✖×]/i
const LOCATION = /\.[A-Za-z]{1,8}:\d+/
export function diagnosticLine(line: string): boolean {
  return FAULT.test(line)
}

/** Hide held values and terminal credentials before either selecting an excerpt or saving a tool reply. */
export function scrubRun(raw: string): string {
  const plain = stripVTControlCharacters(raw)
  const hidden = hostStopping()?.masked?.(plain) ?? plain
  if (!/token|password|secret|key|authorization|bearer/i.test(hidden)) return hidden
  // A scheme and its value belong together. Masking just the scheme leaves the credential unrecognizable.
  // The same text passes through the process reader and retention. Keep separators after an existing mask.
  return scrubSecrets(hidden.replace(
    /(\b[\w-]{0,96}(?:token|password|secret|api[._-]?key|access[._-]?key|authorization)["']?[ \t]*[=:][ \t]*|--(?:token|password|secret|api-key|access-key)[ \t]+)(?:(?:basic|bearer)[ \t]+)?(?:"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|…(?=[,}\]])|[^\s&"']+)/gi,
    (match: string, field: string, offset: number, input: string) => {
      // Keep only a parser's quoted punctuation. Assignments and the rest of the line still need masking.
      if (/^token[ \t]*:[ \t]*(["'])[{}()[\],.:<>=;]\1$/i.test(match) && /\bunexpected[ \t]+$/i.test(input.slice(Math.max(0, offset - 32), offset))) return match
      return field + "…"
    },
  ))
}

const GAP = "[…]"
/** The first or last part of a line. Don't leave an isolated surrogate at a cut. */
export function part(line: string, room: number, last = false): string {
  if (line.length <= room) return line
  if (room < 2) return "…"
  return last ? "…" + line.slice(1 - room).replace(/^[\uDC00-\uDFFF]/, "") : line.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "") + "…"
}

/** Extend a clipped row around a hidden cause. Join touching slices so a word at the cut stays intact. */
function withCause(line: string, head: string, tail: string, limit: number): string | undefined {
  // Look slightly into the visible edges for a diagnostic split across a cut.
  const start = Math.max(0, head.length - 80)
  const middle = line.slice(start, line.length - tail.length + 80)
  const match = FAULT.exec(middle) ?? LOCATION.exec(middle)
  if (!match) return undefined
  if (line.length <= limit) return line
  const at = start + match.index
  const room = limit - head.length - tail.length
  if (at < head.length) return part(line, head.length + room) + tail.slice(1)
  if (line.length - at <= tail.length + room) return head + line.slice(at)
  return head + part(line.slice(at), room) + tail.slice(1)
}

/**
 * A bounded diagnostic selection. Keep both ends first, then causes before locations, then context.
 * The gap and newline charges are part of the budget. A single huge line can contain all three regions.
 */
export const runExcerpt: Excerpter = (lines, budget) => {
  const log = budget.lines === undefined
  const maxLines = budget.lines ?? Number.POSITIVE_INFINITY
  const maxChars = log ? Math.min(11_500, budget.chars) : budget.chars
  const first = lines[0] ?? ""
  const last = lines.at(-1) ?? ""
  const shows = "shown are the start, matching diagnostics with context where available, and the end"
  if (maxLines < 3 || maxChars < 60) return { shows: "shown is the end", text: part(last, maxChars, true) }
  const headRoom = log ? Math.min(8_000, Math.floor(maxChars * 0.7)) : Math.floor(maxChars / 8)
  const endRoom = log ? Math.min(2_000, Math.floor(maxChars / 5)) : Math.floor(maxChars / 4)
  const selected = new Map<number, string>()
  let room = maxChars + 1
  let rows = 0
  const clipped = new Map<number, boolean>()
  // Charge only the gaps the new line creates. Joining two adjacent runs even gives one back.
  const take = (i: number, limit: number, edge?: "head" | "end") => {
    if (i < 0 || i >= lines.length || selected.has(i)) return 0
    const gaps = selected.size === 0 ? 0 : 1 - Number(selected.has(i - 1)) - Number(selected.has(i + 1))
    const extra = gaps * (GAP.length + 1) + 1
    const available = Math.min(room - extra, limit)
    if (available < 2 || rows + gaps + 1 > maxLines) return 0
    const line = lines[i]!
    if (i > 0 && i < lines.length - 1 && line.length > available && available < 80) return 0
    const fromEnd = edge === "end"
    if (edge && line.length > available) clipped.set(i, fromEnd)
    const at = !edge && line.length > available ? FAULT.exec(line)?.index ?? LOCATION.exec(line)?.index : undefined
    const snippet = at !== undefined && at > available / 2
      ? "…" + part(line.slice(at), available - 1)
      : part(line, available, fromEnd)
    rows += gaps + 1
    selected.set(i, snippet)
    room -= snippet.length + extra
    return snippet.length + 1
  }
  // The first and last line are mandatory. A second slice can still show a cause deep inside either.
  if (lines.length === 1) {
    const start = part(first, headRoom)
    const end = part(first, endRoom, true)
    const limit = Math.min(maxChars, start.length + end.length + 1_200)
    return { shows, text: withCause(first, start, end, limit) ?? start + "\n" + end }
  }
  let head = headRoom - take(0, headRoom, "head")
  let end = endRoom - take(lines.length - 1, endRoom, "end")
  for (let i = 1; head > 0 && i < Math.min(lines.length - 1, log ? headRoom : 6); i++) {
    const used = take(i, head, "head")
    if (!used) break
    head -= used
  }
  for (let i = lines.length - 2; i > 0 && end > 0 && i >= lines.length - 80; i--) {
    const used = take(i, end, "end")
    if (!used) break
    end -= used
  }
  // A clipped edge already owns its row, so the ordinary match pass would skip its hidden cause.
  for (const [i, fromEnd] of clipped) {
    if (room < 80) break
    const line = lines[i]!
    const shown = selected.get(i)!
    const allowance = Math.min(1_200, room)
    const other = part(line, Math.min(80, Math.floor(allowance / 4)), !fromEnd)
    const extended = withCause(line, fromEnd ? other : shown, fromEnd ? shown : other, shown.length + allowance)
    if (!extended) continue
    selected.set(i, extended)
    room -= extended.length - shown.length
  }
  // Prefer one of each distinct cause before more copies of a repeated failure.
  const causes = new Map<string, number>()
  const matches: number[] = []
  const locations: number[] = []
  for (let i = 1; i < lines.length - 1; i++) {
    if (selected.has(i)) continue
    const line = lines[i]!
    if (FAULT.test(line)) {
      const signature = line.slice(0, 120).replace(/\d+/g, "#")
      if (!causes.has(signature) && causes.size < 200) causes.set(signature, i)
      else if (matches.length < 400) matches.push(i)
    } else if (locations.length < 400 && LOCATION.test(line)) locations.push(i)
    if (matches.length >= 400 && causes.size >= 200) break
  }
  for (const hits of [[...causes.values()], matches, locations]) {
    for (const i of hits) take(i, Math.min(1_200, room))
    for (const distance of [1, 2]) for (const i of hits) {
      take(i - distance, 600)
      take(i + distance, 600)
    }
  }
  const shown: string[] = []
  let previous = -1
  for (const [i, line] of [...selected].sort(([a], [b]) => a - b)) {
    if (i > previous + 1) shown.push(GAP)
    shown.push(line)
    previous = i
  }
  return { text: shown.join("\n"), shows }
}
