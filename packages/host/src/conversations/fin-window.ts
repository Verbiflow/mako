import type { SessionPublication } from "../threads/index.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { LISTED_FINS, type ListedFin, type ReportedSession } from "@mako/protocol/thread-listing"
import { childStateOf, listedFins } from "../contracts/children.js"
import type { NativeAgent } from "../contracts/native-agents.js"
import { liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import { syncTier } from "./sync-window.js"

/** A Fin can work again long after it started. Keep that evidence on the owner, separate from the compact wire roster. */
export type FinActivity = { thread: string; at: number; busy: boolean; decision: boolean }
const activity = new WeakMap<ReportedSession, readonly FinActivity[]>()

function reading(thread: string, state: ListedFin["state"], at: number): FinActivity {
  const busy = state.kind === "queued" || state.kind === "starting" || state.kind === "working" || state.kind === "blocked"
  const decision = state.kind === "ended" && state.decision?.on === "person"
  return { thread, busy, decision, at: state.kind === "idle" ? Math.max(at, state.since ?? 0) : at }
}

export function finActivity(row: ReportedSession): readonly FinActivity[] | undefined {
  return activity.get(row) ?? row.fins?.map(fin => reading(fin.thread, fin.state, Date.parse(fin.startedAt)))
}

/**
 * Whether an Apex's roster here may name `thread` among its Fins on the account's list and to other devices' readers:
 * a Fin this account vouches for here, or one its Session here placed on another of its devices (`placed`).
 */
export function namesFin(published: Pick<SessionPublication, "threads" | "placed">, thread: string): boolean {
  return published.threads.has(thread) || published.placed?.has(thread) === true
}

export function hasOwnerRoster(row: ReportedSession): boolean {
  return activity.has(row)
}

export function rememberFins(row: ReportedSession, fins: readonly FinActivity[]): void {
  activity.set(row, fins)
}

export function ownerFins(
  agents: readonly NativeAgent[], allowed: Pick<SessionPublication, "threads" | "placed"> | undefined, hidden: ReadonlySet<string>,
  lastMoved: (conversation: string) => number | undefined
) {
  const eligible: { agent: NativeAgent; work: FinActivity }[] = []
  for (const agent of agents) {
    const child = agent.child
    if (!child || (allowed && !namesFin(allowed, child.thread))) continue
    if (hidden.size && liveArchiveKeys({
      session: { id: child.conversation ?? "", harness: agent.provider, nativeId: child.nativeId },
      nativePaths: child.path ? [child.path] : [],
    }).some(key => hidden.has(key))) continue
    const journal = child.conversation ? lastMoved(child.conversation) : undefined
    const at = Math.max(agent.startedAt ?? 0, agent.observedAt, agent.settledAt ?? 0, journal ?? 0)
    eligible.push({ agent, work: reading(child.thread, childStateOf(agent), at) })
  }
  // Reserve space for questions and running work, then the latest results. The selected entries still go in rail order.
  if (eligible.length > LISTED_FINS) {
    const rank = ({ agent, work }: (typeof eligible)[number]) => {
      const state = childStateOf(agent)
      return work.decision || (state.kind === "blocked" && state.on !== "lead") ? 2 : work.busy ? 1 : 0
    }
    eligible.sort((a, b) => rank(b) - rank(a) || b.work.at - a.work.at)
  }
  return { listed: listedFins(eligible.slice(0, LISTED_FINS).map(item => item.agent)), work: eligible.map(item => item.work) }
}

export function keepsParent(row: ReportedSession, now: number): boolean {
  return !!row.apex || !!finActivity(row)?.some(fin => fin.decision || syncTier(fin.at, fin.busy, now) !== undefined)
}

/** A review admits a Session, never the Fins it names. Apply the same rule to the
 * captured page and subsequent updates without changing the owner's local view. */
export function publishedWork<T extends Pick<LiveSnapshot, "control" | "nativeAgents" | "fins" | "children">>(
  value: T, published: SessionPublication,
): T {
  const { nativeAgents, control, fins } = value
  const agents = nativeAgents?.agents.filter(agent => !agent.child || namesFin(published, agent.child.thread))
  const listed = fins?.filter(fin => namesFin(published, fin.thread))
  const questions = control?.questions?.filter(question => !question.retired && !question.dismissed &&
    question.native.questions.some(item => !question.answered?.includes(item.id)))
  const fewer = agents?.length !== nativeAgents?.agents.length || listed?.length !== fins?.length
  if (!fewer && questions?.length === control?.questions?.length) return value
  return {
    ...value,
    ...fewer && { children: undefined, fins: listed, nativeAgents: nativeAgents && agents && { ...nativeAgents, agents } },
    ...control && { control: { ...control, questions } },
  }
}
