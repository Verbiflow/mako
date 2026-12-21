import { hostLog } from "../base/host-log.js"
import { FIN_WORD, type AgentRefused, FINISHED_CLOSE } from "../contracts/agents.js"
import type { LiveSessionMode } from "../contracts/providers-acp.js"

export function firstLine(text: string): string {
  const line = text.trim().split("\n", 1)[0] ?? ""
  return line.length > 300 ? `${line.slice(0, 299)}…` : line
}

export function cloudWords(reason: string): string {
  const words = {
    slots: "The person's plan runs as many cloud machines at once as it allows; one frees when a cloud Fin ends.",
    spend: "Today's cloud spend and reservations reached the person's ceiling.",
    policy: "The account has no cloud plan this start can run under.",
    usage: "The account's cloud usage couldn't be confirmed, so nothing is started on it.",
    price: "The cloud's price couldn't be confirmed, so nothing is started on it.",
    unresolved: "The account has a cloud start it couldn't settle yet, so nothing more is started on it.",
    "no-cloud": "The person's plan doesn't include the cloud.",
    conflict: "The account holds this start's key for other work: start it again under another clientKey.",
    cancelled: "This start was cancelled.",
  }
  // SAFETY: `reason in words` was just checked, so it names one of the table's keys.
  return reason in words ? words[reason as keyof typeof words] : `The account refused the cloud start (${reason}).`
}

/** The starts queued for a place's room ahead of a refused one, as its words say them. */
export const waitingAhead = (waiting: number) => (waiting ? ` ${waiting} queued ${waiting === 1 ? "start waits" : "starts wait"} for room ahead of it.` : "")

/** A start that doesn't go, with why, for its caller and the log both. */
export function refuse(op: string, refused: AgentRefused["refused"], why: string): AgentRefused {
  hostLog("agents", "start refused", { op, refused, why })
  return { refused, why }
}

/** A stop's reason as its edge keeps it. `FINISHED_CLOSE` is Mako's alone to write: a stop that says those very words is still a stop. */
export function stopReason(why: string): string {
  const reason = why.slice(0, 2000)
  return reason === FINISHED_CLOSE ? `${reason.slice(0, 1990)} (stopped)` : reason
}

/** The tiers a harness's modes run on, in words: "full", "ask, edits, full". */
export function offered(modes: readonly LiveSessionMode[] | undefined): string {
  return (modes ?? []).flatMap((mode) => mode.access ? [mode.access] : []).join(", ")
}

/** A line ended as a sentence, so another can follow it: "Approve: npm test" becomes "Approve: npm test." */
export function closed(line: string): string {
  const trimmed = line.trimEnd()
  return /[.?!:]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

export function unknownFin(ref: string): AgentRefused {
  return { refused: "unknown-child", why: `No ${FIN_WORD} of this Thread is named ${ref}. agents_list shows them.` }
}
