import { askCause, causeWords, variablesCause } from "@mako/host/contracts/ask-causes"
import { answerAgentAsk } from "@/state/agent-ask-cards"
import { projectVariablesStore } from "@/state/project-variables"
import { answerFin } from "@/state/fin-asks"
import type { AgentAskInboxItem, FinInboxItem, InboxAsk } from "@/state/inbox"

/**
 * Asks of several Threads that wait on one thing (`askCause`: a project's value), as one row answered once: each
 * Thread's ask is answered in turn, its own way (its card's, or a Fin's through its Apex). Worked out where the Inbox
 * draws its rows, so nothing of it loads before the Inbox opens; its count still says each Thread that waits.
 */
export interface CauseInboxItem {
  kind: "cause"
  key: string
  /** What they wait on: "STRIPE_KEY". */
  title: string
  harness: string
  question: string
  since: number
  cause: string
  members: ReadonlyArray<AgentAskInboxItem | FinInboxItem>
}

export type InboxRow = InboxAsk | CauseInboxItem

/** What an ask waits on that other Threads may too: an agent's ask's own, or a Fin's from what its card takes. */
function causeOf(item: InboxAsk): string | undefined {
  if (item.kind === "agent-ask") return askCause(item.ask.want)
  return item.kind === "fin" && item.ask.ask.provide ? variablesCause(item.ask.ask.provide) : undefined
}

const rowsOf = new WeakMap<readonly InboxAsk[], readonly InboxRow[]>()

/** The asks, with those of a cause two or more Threads wait on made one row where the first of them stood. */
export function byCause(asks: readonly InboxAsk[]): readonly InboxRow[] {
  const held = rowsOf.get(asks)
  if (held) return held
  const members = new Map<string, Array<AgentAskInboxItem | FinInboxItem>>()
  for (const item of asks) {
    const cause = causeOf(item)
    if (cause && (item.kind === "agent-ask" || item.kind === "fin")) members.set(cause, [...(members.get(cause) ?? []), item])
  }
  const rows: InboxRow[] = []
  for (const item of asks) {
    const cause = causeOf(item)
    const group = cause ? members.get(cause) : undefined
    if (!cause || !group || group.length < 2) rows.push(item)
    else if (group[0] === item) rows.push(causeItem(cause, group))
  }
  rowsOf.set(asks, rows)
  return rows
}

function causeItem(cause: string, members: ReadonlyArray<AgentAskInboxItem | FinInboxItem>): CauseInboxItem {
  const titles = members.map((member) => member.title)
  const named = titles.length > 3 ? `${titles.slice(0, 2).join(", ")} and ${titles.length - 2} more` : `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`
  return { kind: "cause", key: `cause:${cause}`, title: causeWords(cause), harness: members[0]!.harness, question: `${members.length} Threads wait on it: ${named}`, since: members[0]!.since, cause, members }
}

/**
 * One answer to every Thread a cause holds, each through its own way, in turn: true once each landed. One that didn't
 * stays in the row, to be answered again.
 */
export async function answerCause(item: CauseInboxItem, allow: boolean): Promise<boolean> {
  let landed = true
  const { session } = projectVariablesStore.get()
  for (const member of item.members) {
    if (session !== projectVariablesStore.get().session) return false
    landed = (member.kind === "agent-ask" ? await answerAgentAsk(member.conversation, member.ask, allow) : await answerFin(member.apex.conversation, member.ask, { allow })) && landed
  }
  return landed
}
