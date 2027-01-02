import { childStateOf, endedUnfinished, finGroup, openAsk, personQuestions, type ChildGroup, type OpenAsk } from "@mako/host/contracts/children"
import type { ChildState } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"

export type ShiverRow =
  | { kind: "heading"; section: "live"; group: "needs" | "working" | "idle"; count: number }
  | { kind: "child"; agent: NativeAgent; group: ChildGroup; questions?: readonly OpenAsk[] }
  | { kind: "settled"; done: number; idle: number; open: boolean }

export function shiverRowKey(row: ShiverRow): string {
  if (row.kind === "heading") return `heading:${row.section}:${row.group}`
  if (row.kind === "settled") return "settled"
  return `child:${row.agent.nativeId}`
}

/** Runtime decides which Fins are active. Delivery decides which inactive ones still need attention. */
export function buildRows(children: readonly NativeAgent[], settledOpen: boolean): ShiverRow[] {
  const needs: ShiverRow[] = []
  const active: ShiverRow[] = []
  const open: ShiverRow[] = []
  const settled: ShiverRow[] = []
  let idle = 0
  for (const agent of children) {
    const state = childStateOf(agent)
    const group = finGroup(agent)
    const row = { kind: "child", agent, group } as const
    if (group === "needs") needs.push({ ...row, questions: personQuestions(agent) })
    else if (group === "working" || group === "queued") active.push(row)
    else if (group === "failed" || endedUnfinished(state) || openAsk(state) || waitsOutside(state) || agent.child?.landing || agent.child?.delivery) open.push(row)
    else {
      if (group === "idle") idle++
      settled.push(row)
    }
  }
  const rows: ShiverRow[] = []
  for (const [group, items] of [["needs", needs], ["working", active], ["idle", open]] as const) {
    if (items.length) rows.push({ kind: "heading", group, section: "live", count: items.length }, ...items)
  }
  if (settled.length) rows.push({ kind: "settled", done: settled.length - idle, idle, open: settledOpen })
  if (settledOpen) rows.push(...settled)
  return rows
}

/** An idle Fin waiting on what its report named, such as a pull request's checks, which Mako wakes it on: listed, never folded. */
export function waitsOutside(state: ChildState): boolean {
  return state.kind === "idle" && Boolean(state.waitingOn?.length)
}

/** Use the visible range, excluding the rows drawn ahead of a scroll. */
export function openWorkIndex(rows: readonly ShiverRow[]): number {
  return rows.findIndex(row => row.kind === "heading" && row.group === "idle")
}

export function workJump(heading: number, visible: { startIndex: number; endIndex: number } | null) {
  if (!visible) return
  if (heading <= 0) return
  if (visible.endIndex <= heading || visible.startIndex > heading + 1) return { index: heading, label: "Open work" }
  if (visible.startIndex > 0) return { index: 0, label: "Back to top" }
}
