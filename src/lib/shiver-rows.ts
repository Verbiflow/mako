import { childStateOf, finGroup, openAsk, personQuestions, type ChildGroup, type OpenAsk } from "@mako/host/contracts/children"
import type { ChildState } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"

export type ShiverRow =
  | { kind: "heading"; section: "live" | "settled"; group: ChildGroup; count: number }
  | { kind: "child"; agent: NativeAgent; group: ChildGroup; question?: OpenAsk }
  | { kind: "settled"; done: number; idle: number; open: boolean }

export function shiverRowKey(row: ShiverRow): string {
  if (row.kind === "heading") return `heading:${row.section}:${row.group}`
  if (row.kind === "settled") return "settled"
  return `child:${row.agent.nativeId}:${row.question?.ask?.id ?? ""}`
}

/** Finished and idle: nothing to watch or answer, so they fold into one line the person opens when they want them. */
const SETTLED: ReadonlySet<ChildGroup> = new Set(["idle", "done"])

/**
 * What needs the person and what's live (needs you, working, queued, failed) as headed groups, then the settled ones
 * as one "24 done · 1 idle" line, their groups under it once it's open. A done Fin with a decision still open, its
 * Apex's to make, or whose pull request Mako is landing, is never folded: it stays listed under its own Done heading.
 */
export function buildRows(children: readonly NativeAgent[], settledOpen: boolean): ShiverRow[] {
  const needs: ShiverRow[] = []
  let asking = 0
  const live: ShiverRow[] = []
  const settled: ShiverRow[] = []
  const counts = { done: 0, idle: 0 }
  const headings = new Map<ShiverRow[], Extract<ShiverRow, { kind: "heading" }>>()
  for (const agent of children) {
    const state = childStateOf(agent)
    const next = finGroup(agent)
    if (next === "needs") {
      asking += 1
      for (const question of personQuestions(agent)) needs.push({ kind: "child", agent, group: next, question })
      continue
    }
    const out = SETTLED.has(next) && !openAsk(state) && !waitsOutside(state) && !agent.child?.landing ? settled : live
    if (out === settled && (next === "done" || next === "idle")) counts[next] += 1
    let heading = headings.get(out)
    if (heading?.group !== next) {
      heading = { kind: "heading", section: out === settled ? "settled" : "live", group: next, count: 0 }
      headings.set(out, heading)
      out.push(heading)
    }
    heading.count += 1
    out.push({ kind: "child", agent, group: next })
  }
  const rows: ShiverRow[] = needs.length ? [{ kind: "heading", section: "live", group: "needs", count: asking }, ...needs, ...live] : live
  if (!settled.length) return rows
  return [...rows, { kind: "settled", ...counts, open: settledOpen }, ...(settledOpen ? settled : [])]
}

/** An idle Fin waiting on what its report named, such as a pull request's checks, which Mako wakes it on: listed, never folded. */
export function waitsOutside(state: ChildState): boolean {
  return state.kind === "idle" && Boolean(state.waitingOn?.length)
}
