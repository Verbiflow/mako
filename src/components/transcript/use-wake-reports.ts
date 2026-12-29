import { useMemo } from "react"
import type { FinReportCard } from "@mako/host/contracts/fin-reports"
import { answeredWords, childStateOf, openAsk } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { useTranscriptSource } from "@/components/transcript/source-context"
import { threadChildren, useAcpConversation, useRailAcp } from "@/state/acp-state"
import { personAsks } from "@/state/fin-asks"

/**
 * A wake's report as the person reads it, and whether the roster still holds its decision open. `waits` while it is
 * a question the person hasn't answered, which the Shiver card answers; `answered` is who answered its Fin and with
 * what ("You answered: Plain"), for as long as the roster says so: while the Fin works on the answer.
 */
export interface WakeReport {
  card: FinReportCard
  open: boolean
  waits: boolean
  answered?: string
}

const NO_REPORTS: readonly WakeReport[] = []

/**
 * A wake's reports as they stand for the person now. A decision its Apex left went to the person
 * (`escalateDecision`): the report still says its Apex decides, the roster says the person does, so it reads as
 * theirs from then on. A done Fin's decision stays `open` while the roster holds it, its Apex's or the person's.
 */
export function useWakeReports(sent: readonly FinReportCard[] | undefined): readonly WakeReport[] {
  const source = useTranscriptSource()
  const thread = useAcpConversation(sent?.length ? source.liveId : undefined, (conversation) => conversation?.threadId)
  const read = useMemo(() => wakeReader(sent), [sent])
  return useRailAcp(state => read(threadChildren(state, thread)))
}

/** Only the questions and answers a wake can show. One pass serves all the mounted wakes. */
interface Decisions {
  open: Set<string>
  asked: Set<string>
  waiting: Set<string>
  answers: Map<string, string>
}

const decisionsOf = new WeakMap<readonly NativeAgent[], Decisions>()

function decisions(children: readonly NativeAgent[]): Decisions {
  const held = decisionsOf.get(children)
  if (held) return held
  const open = new Set<string>()
  const answers = new Map<string, string>()
  for (const agent of children) {
    const fin = agent.child?.thread
    if (!fin) continue
    const state = childStateOf(agent)
    const ask = openAsk(state)
    if (ask?.done && ask.ask?.id) open.add(`${fin}:${ask.ask.id}`)
    const words = state.kind === "working" && state.answered ? answeredWords(state.answered) : undefined
    if (words) answers.set(fin, words)
  }
  const asked = new Set<string>()
  const waiting = new Set<string>()
  for (const { fin, ask } of personAsks(children)) {
    waiting.add(fin)
    if (ask.kind === "report") asked.add(`${fin}:${ask.id}`)
  }
  const result = { open, answers, asked, waiting }
  decisionsOf.set(children, result)
  return result
}

/** Keep unrelated steps from redrawing the exchange. The selector holds only this wake's reports. */
export function wakeReader(sent: readonly FinReportCard[] | undefined) {
  if (!sent?.length) return () => NO_REPORTS
  // An answer belongs to the newest question from that Fin in this wake.
  const newest = new Map(sent.flatMap(card => (card.status === "needs-input" || card.decides ? [[card.fin, card.report] as const] : [])))
  const rows = sent.map(card => ({
    card,
    escalated: card.decides === "lead" ? { ...card, decides: "person" as const } : card,
    key: `${card.fin}:${card.report}`,
    latest: newest.get(card.fin) === card.report,
  }))
  let previous: readonly WakeReport[] = NO_REPORTS
  return (children: readonly NativeAgent[]) => {
    const facts = decisions(children)
    let changed: WakeReport[] | undefined
    rows.forEach(({ card, escalated, key, latest }, index) => {
      const asked = facts.asked.has(key)
      const shown = asked ? escalated : card
      const open = facts.open.has(key)
      // An approval has its own id. Its Fin waiting on the person at all is enough.
      const waits = asked || (card.status === "blocked" && card.forPerson === true && facts.waiting.has(card.fin))
      const answered = latest ? facts.answers.get(card.fin) : undefined
      const held = previous[index]
      if (held?.card === shown && held.open === open && held.waits === waits && held.answered === answered) return
      changed ??= previous.slice()
      changed[index] = { card: shown, open, waits, ...(answered && { answered }) }
    })
    previous = changed ?? previous
    return previous
  }
}
