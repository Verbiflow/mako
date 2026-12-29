import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { toast } from "sonner"
import type { AgentsRespondInput } from "@mako/host/contracts/agents"
import { askWords, childGroup, childLine, childStateOf, finAskWaiting, finLine, personQuestions, questionWords, rosterChildren } from "@mako/host/contracts/children"
import type { FinAsk, NativeAgent, NativeAgentRoster } from "@mako/host/contracts/native-agents"
import { getMako, hasBridge } from "@/lib/bridge"
import { acpStore, actionableFins, conversationRoster, type AcpState, type LiveAcpConversation } from "@/state/acp-state"

/** One of an Apex's Fins asking the person, as the Apex's roster carries it: theirs to answer from the Apex's Thread. */
export interface PersonAsk {
  fin: string
  title: string
  harness: string
  question: string
  ask: FinAsk
  /** It finished, and this is the decision its work leaves: its words read "Done · needs you: …" (`askWords`). */
  done?: true
  limit?: NonNullable<NonNullable<NativeAgent["child"]>["limitNotice"]>
}

const asksOf = new WeakMap<readonly NativeAgent[], readonly PersonAsk[]>()

/** Every ask of these Fins that's the person's, a done Fin's decision too, in the roster's order. */
export function personAsks(children: readonly NativeAgent[]): readonly PersonAsk[] {
  const held = asksOf.get(children)
  if (held) return held
  const asks: PersonAsk[] = []
  // A limit's notice follows every Fin's own question, as the host's `personAsk` orders them.
  const notices: PersonAsk[] = []
  for (const agent of children) {
    // A notice stands while work waits for the reset, and asks nothing: no "Got it", whatever an older host sends.
    const notice = agent.child?.limitNotice
    if (agent.child && notice?.waiting)
      notices.push({ fin: agent.child.thread, title: "Usage", harness: notice.harness, question: notice.line, limit: notice, ask: { kind: "report", id: notice.id, options: [] } })
    if (!agent.child) continue
    for (const open of personQuestions(agent)) {
      if (open.ask) asks.push({ fin: agent.child.thread, title: agent.title, harness: agent.provider, question: open.question, ask: open.ask, ...(open.done && { done: true as const }) })
    }
  }
  const result = notices.length ? [...asks, ...notices] : asks.length ? asks : NO_ASKS
  asksOf.set(children, result)
  return result
}

/**
 * The first of a conversation's Fins' asks that's the person's, as its Thread's mark says it: "Sheet motion: Approve:
 * npm ci". Its Thread's Fins as they stand (`conversationRoster`), whichever of its Sessions it is.
 */
export function finAskLine(state: AcpState, conversation: Pick<LiveAcpConversation, "threadId" | "nativeAgents">): string | undefined {
  const roster = conversationRoster(state, conversation)
  if (!roster) return undefined
  let held = askLines.get(roster)
  if (!held) {
    const ask = personAsks(rosterChildren(roster)).find(ask => !ask.limit?.waiting)
    held = { line: ask && finAskWaiting(ask.ask, ask.title, askWords(ask)).line }
    askLines.set(roster, held)
  }
  return held.line
}

/** A roster's line, read once: an Apex's row asks for it on every change the rail hears, over a few hundred Fins. */
const askLines = new WeakMap<NativeAgentRoster, { line: string | undefined }>()

/**
 * What a Fin opened in its Apex's Thread asks the person, over its own composer: its asks from its Apex's roster, less an
 * approval its own conversation holds (`approving`), which that conversation's own card draws already; with none to
 * answer here, the line saying what it waits on while it needs the person (`waits`).
 */
export function shownFinAsks(asks: readonly PersonAsk[], children: readonly NativeAgent[], child: string | undefined, approving: boolean) {
  const own = child ? asks.filter((ask) => ask.fin === child && !(approving && ask.ask.kind === "approval")) : NO_ASKS
  const agent = child ? children.find((entry) => entry.child?.thread === child) : undefined
  const state = agent ? childStateOf(agent) : undefined
  const waits = !own.length && !approving && state && childGroup(state) === "needs" ? childLine(state) : undefined
  return { asks: own, ...(waits && { waits }) }
}

const NO_ASKS: readonly PersonAsk[] = []

/**
 * What a Fin's rail row says under its name: what it asks, as the question alone (the fin already says it needs the
 * person, "Done · needs you" included), else its line.
 */
export function finRowLine(agent: NativeAgent): string | undefined {
  const ask = personQuestions(agent)[0]
  return ask ? questionWords(ask) : finLine(childStateOf(agent))
}

/** How the person answers: one of its options by its place, their own words, or for an approval, allow or refuse. */
export type FinAnswer = Pick<AgentsRespondInput, "option" | "answer" | "allow">

/**
 * Answers through the Apex's host, as the person's own answer, on whichever
 * device they're on. False when it didn't reach the Fin, with a toast that
 * says why: the ask moved on, or the Apex's host is out of reach.
 */
export async function answerFin(apexConversation: string, ask: PersonAsk, answer: FinAnswer): Promise<boolean> {
  if (!hasBridge()) return false
  const agent = actionableFins(acpStore.get(), apexConversation)?.find(entry => entry.child?.thread === ask.fin)
  if (!agent || !(personQuestions(agent).some(open => open.ask?.id === ask.ask.id) ||
      agent.child?.asides?.some(aside => aside.ask.id === ask.ask.id))) return false
  try {
    const answered = await getMako().agentsRespond(apexConversation, { fin: ask.fin, ask: ask.ask.id, request: crypto.randomUUID(), ...answer })
    if ("refused" in answered) {
      toast(answered.why)
      return false
    }
    return true
  } catch {
    // The host settles one answer to an ask once, so trying again can't answer it twice.
    toast.error(`${ask.title} didn't get your answer`, {
      description: "Mako couldn't reach the host of the Thread that started it, so nothing was sent.",
      duration: ACTION_TOAST_MS,
      action: { label: "Try again", onClick: () => void answerFin(apexConversation, ask, answer) },
    })
    return false
  }
}
