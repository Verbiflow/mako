/** What a message from another Apex says, read back from the header its recipient's prompt carries (`mailHeader`). */
export interface MailWords {
  /** The Apex that sent it, as it goes by. */
  from: string
  handle?: string
  kind: "ask" | "answer" | "handoff" | "fyi"
  task?: string
  body: string
}

const KINDS = { "asks you": "ask", "answers you": "answer", "hands you a task": "handoff", "lets you know (no reply needed)": "fyi" } as const
const HEAD = /^\[mako · Apex "([^"\n]+)"(?: \(apex:([^)\n]+)\))? (asks you|answers you|hands you a task|lets you know \(no reply needed\))((?: · [^\]\n]*)?)\]\n\[mako · Thread [^\n]*\]\n*/

/** The words of a message from another Apex, or undefined for any other prompt. */
export function mailWords(text: string): MailWords | undefined {
  const head = HEAD.exec(text)
  if (!head) return undefined
  // SAFETY: the pattern's third group matches only KINDS' keys.
  const kind = KINDS[head[3] as keyof typeof KINDS]
  const task = head[4]?.split(" · ").find((part) => part.startsWith("task "))?.slice(5)
  return { from: head[1]!, ...(head[2] && { handle: head[2] }), kind, ...(task && { task }), body: text.slice(head[0].length).trim() }
}

/** "handoff", "ask": a kind as the line names it. */
export const MAIL_KIND_WORDS = { ask: "ask", answer: "answer", handoff: "handoff", fyi: "fyi" } as const
