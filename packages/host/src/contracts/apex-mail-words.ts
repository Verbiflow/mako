import { betweenTime, type BetweenRow } from "./apexes.js"

/** What a message from another Apex says, read back from the header its recipient's prompt carries (`mailHeader`). */
export interface MailWords {
  /** The Apex that sent it, as it goes by. */
  from: string
  handle?: string
  kind: "ask" | "answer" | "handoff" | "fyi"
  task?: string
  /** The person sent this task back to the Apex reading it, from the Apex named `from` (`mailHeader`'s `back`). */
  back?: true
  body: string
}

/** The part of a header that says the person sent the task back: their decision, past the handback rule. */
export const SENT_BACK_PART = "sent back by the person"

const KINDS = { "asks you": "ask", "answers you": "answer", "hands you a task": "handoff", "lets you know (no reply needed)": "fyi" } as const
const HEAD = /^\[mako · Apex "([^"\n]+)"(?: \(apex:([^)\n]+)\))? (asks you|answers you|hands you a task|lets you know \(no reply needed\))((?: · [^\]\n]*)?)\]\n\[mako · Thread [^\n]*\]\n*/
/** A handoff between two Threads on one host, as `Agents.sendToApex` heads it: Mako's line, the Thread's, and the task's. */
const LOCAL_HANDOFF = /^\[mako · from the Thread "([^"\n]+)" \(agent\), not the person\]\n\[mako · Thread [^\n]*\]\n\[mako · It hands you a task(?: \(([^\n]*?)\))?: [^\n]*\]\n*/

/** The words of a message from another Apex, or undefined for any other prompt. */
export function mailWords(text: string): MailWords | undefined {
  const local = LOCAL_HANDOFF.exec(text)
  if (local) return { from: local[1]!, kind: "handoff", ...(local[2] && { task: local[2] }), body: text.slice(local[0].length).trim() }
  const head = HEAD.exec(text)
  if (!head) return undefined
  // SAFETY: the pattern's third group matches only KINDS' keys.
  const kind = KINDS[head[3] as keyof typeof KINDS]
  const parts = head[4]?.split(" · ") ?? []
  const task = parts.find((part) => part.startsWith("task "))?.slice(5)
  return { from: head[1]!, ...(head[2] && { handle: head[2] }), kind, ...(task && { task }), ...(parts.includes(SENT_BACK_PART) && { back: true as const }), body: text.slice(head[0].length).trim() }
}

/** "handoff", "ask": a kind as the line names it. */
export const MAIL_KIND_WORDS = { ask: "ask", answer: "answer", handoff: "handoff", fyi: "fyi" } as const

/** The sender's line for a message it sent another Apex: "Handed off to Backend", "Asked Backend". */
export function sentTitle(kind: MailWords["kind"], name: string): string {
  switch (kind) {
    case "handoff": return `Handed off to ${name}`
    case "ask": return `Asked ${name}`
    case "answer": return `Answered ${name}`
    case "fyi": return `Told ${name}`
  }
}

/** How long, in the largest unit that fits: "2h", "3d", "5 min". */
function ago(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/**
 * Where a message an Apex sent stands, as the sender's line says it, from its Between Apexes row: held on this device
 * or by the account while the other's device is off, delivered, waiting for an answer, or answered and when.
 */
export function sentStateWords(row: Pick<BetweenRow, "state" | "answeredAt" | "kind" | "peer" | "held">, now: number): string {
  if (row.state === "answered") return `Answered${row.answeredAt ? ` ${betweenTime(row.answeredAt, now)}` : ""}`
  if (row.state === "held") {
    if (row.held?.by !== "account") return "Held on this device · it goes on its own once Mako's cloud is reachable"
    const off = row.held.cloud ? `${row.peer}'s cloud machine is asleep` : `${row.peer}'s device is off`
    return `Held · ${off}${row.held.since !== undefined ? ` (${ago(now - row.held.since)})` : ""}`
  }
  if (row.state === "owed") return row.kind === "ask" ? "Waiting for an answer" : `Delivered · ${row.peer} has it`
  return "Delivered"
}
