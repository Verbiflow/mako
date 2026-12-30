import type { AgentsReadCall, ReportSelection, SelectedReport } from "../contracts/agent-tools.js"
import type { AgentRefused, Report, ThreadParent } from "../contracts/agents.js"
import type { ThreadStore } from "../threads/index.js"

/** Never split a surrogate pair, even when a one-unit window starts on an emoji. */
function boundary(text: string, at: number): number {
  const code = text.charCodeAt(at)
  return code >= 0xdc00 && code <= 0xdfff && text.charCodeAt(at - 1) >= 0xd800 && text.charCodeAt(at - 1) <= 0xdbff ? at - 1 : at
}

function project(report: Report, { field = "summary", start = 0, find }: NonNullable<AgentsReadCall["select"]>, size: number): SelectedReport {
  const row = { child: report.child, report: report.id, status: report.status, implicit: report.implicit, unfinished: report.unfinished }
  if (field === "status") return { ...row, complete: true }
  const text = report[field]
  if (text === undefined) return { ...row, missing: true, complete: true }
  const length = text.length
  const from = boundary(text, start < 0 ? Math.max(0, length + start) : Math.min(length, start))
  const at = find === undefined ? from : text.indexOf(find, from)
  if (at < 0) return { ...row, length, start: from, text: "", found: false, complete: true }
  const end = boundary(text, Math.min(length, at + size))
  const next = find === undefined ? end : text.indexOf(find, at + 1)
  const more = next >= 0 && next < length
  return { ...row, length, start: at, text: text.slice(at, end), ...(find !== undefined && { found: true }),
    complete: !more, ...(more && { next }) }
}

/** A projection reads immutable report fields only. Pending questions and settlement stay on the ordinary read. */
export function selectReports(input: AgentsReadCall, resolve: (child: string) => ThreadParent | undefined, store: Pick<ThreadStore, "reportOf">): ReportSelection {
  const { child, report, select, maxChars = 256, ...other } = input
  if (!select || !report || Object.values(other).some(value => value !== undefined))
    return { refused: "conflict", why: "Use select with child, report and optional maxChars alone." }
  const { also = [], start = 0, find } = select
  if (also.length > 7 || !Number.isSafeInteger(start) || !Number.isInteger(maxChars) || maxChars < 2 || maxChars > 2048 ||
      (find !== undefined && (!find.length || find.length > maxChars || Buffer.from(find).toString() !== find)))
    return { refused: "conflict", why: "Use up to 7 additional pairs, integer start and maxChars 2–2048. A nonempty literal must fit the window." }
  const results: (SelectedReport | AgentRefused)[] = []
  let room = 24_000
  const read = (ref: string, id: string): SelectedReport | AgentRefused => {
    if (!ref || ref.length > 512 || !id || id.length > 600) return { refused: "conflict", why: "Use an exact Fin and report reference." }
    const edge = resolve(ref)
    if (!edge) return { refused: "unknown-child", why: "No such Fin in your tree." }
    if (edge.placed || edge.remote) return { refused: "unsupported", why: "Use the ordinary read to check the owning device." }
    const stored = store.reportOf(edge.child, id)
    return stored ? project(stored, select, maxChars) : { refused: "conflict", why: "No such report on this Fin." }
  }
  for (const pair of [{ child, report }, ...also]) {
    const row = read(pair.child, pair.report)
    room -= Buffer.byteLength(JSON.stringify(row)) + 1
    if (room < 0) return { results, nextIndex: results.length }
    results.push(row)
  }
  return { results }
}
