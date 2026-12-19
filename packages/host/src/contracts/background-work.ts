import type { LiveSessionState } from "./providers-acp.js"
import { isActiveNativeAgent, isBackgroundProcess, isBusyAgentWork, isBusyNativeAgent, isBusyProviderWork, isProviderWork, type NativeAgent, type NativeAgentRoster, type NativeWork } from "./native-agents.js"
import { childGroup, childStateOf } from "./children.js"

/**
 * What a session still runs after its turn ended: the work the provider
 * keeps going on its own (commands, monitors, subagents, workflows) and
 * that wakes it again when it settles. It is its own state, neither a
 * running turn nor a finished one.
 *
 * Two sources meet here. The roster names each piece of work it observed;
 * `backgroundTasks` is the provider's own count, a level some harnesses
 * report without naming anything (Codex's terminal list, Grok's task
 * list) and the one that cannot wedge on a missed end. The count is the
 * larger of the two, and `unnamed` is what the count holds that the roster
 * does not name.
 */
export interface BackgroundWork {
  /** How many things the session waits on. */
  count: number
  /** The roster's active, non-ambient entries, oldest first. */
  named: readonly NativeAgent[]
  /** Counted by the provider but not named in the roster. */
  unnamed: number
}

type WorkSession = Pick<LiveSessionState, "status" | "connection" | "backgroundTasks">

/**
 * Active work the roster names that counts as activity: ambient watchers never do, and a Fin only while `rollup`
 * counts it as at work (working, queued or asking the person). An idle Fin is open, not running: counting it once
 * read "Waiting on 4 agents" beside a composer saying "3 Fins working".
 */
export function activeWork(roster: NativeAgentRoster | undefined): NativeAgent[] {
  return (roster?.agents ?? []).filter((agent) => isBusyNativeAgent(agent) && (!agent.child || finAtWork(agent)))
}

function finAtWork(agent: NativeAgent): boolean {
  const group = childGroup(childStateOf(agent))
  return group === "working" || group === "needs" || group === "queued"
}

/**
 * The work a session waits on between turns, or null when there is none
 * or a turn is running (a running turn is "working", whatever else runs).
 * A closed, disconnected or hibernated session's provider holds nothing:
 * its process, and the work it held, is gone. Its background agents are
 * Mako's own processes, which go on.
 */
export function backgroundWork(session: WorkSession | undefined, roster: NativeAgentRoster | undefined): BackgroundWork | null {
  if (!session || session.status === "running" || session.status === "starting") return null
  const held = session.status !== "closed" && session.connection !== "disconnected" && session.connection !== "hibernated"
  const named = held ? activeWork(roster) : activeWork(roster).filter((agent) => !isProviderWork(agent))
  const count = Math.max(held ? session.backgroundTasks ?? 0 : 0, named.length)
  if (!count) return null
  return { count, named, unnamed: count - named.length }
}

/**
 * Whether a session's provider process is there to hold work: not closed, failed, disconnected or hibernated. Its
 * background commands and watchers live in that process, so they end with it.
 */
export function providerHolds(session: WorkSession | undefined): boolean {
  return session !== undefined && session.status !== "closed" && session.status !== "failed" && session.connection !== "disconnected" && session.connection !== "hibernated"
}

/**
 * How long an entry the roster still shows at work is believed without word of it: past this from its start, it no
 * longer keeps a Fin waiting or its session awake. Claude can drop a Monitor that timed out, or that TaskStop ended,
 * with no event saying so; believed forever, its Fin read "Waiting for a monitor" and its session never slept, so
 * nothing ever said the work had ended. Its own timeout isn't on the entry (Claude's Monitor input isn't read), so this
 * is one ceiling, past a working day.
 */
export const HELD_WORK_CEILING_MS = 6 * 60 * 60_000

/**
 * How long a Fin whose held work ended is given for the turn its harness starts on that end, before Mako says nothing
 * woke it. A harness says the work ended before it starts that turn: Claude Code's `task_notification` comes ahead of
 * the wake turn's `init`, and an ACP harness (Devin, Grok) or OpenCode shows a turn only once its model's first words
 * stream. Judged at the end itself, a Fin on 2026-11-28 read as failed 3 ms before Claude's wake turn began, which
 * went on to report done. Past this, a harness that hasn't started a turn won't: Claude dropped a Monitor saying
 * nothing, or the harness doesn't wake on that work at all.
 */
export const WAKE_GRACE_MS = 2 * 60_000

/** Provider work the roster shows active, believed at `now` (`HELD_WORK_CEILING_MS`); every one without a time. */
export function heldWork(roster: NativeAgentRoster | undefined, now?: number): NativeAgent[] {
  return (roster?.agents ?? []).filter((agent) => isActiveNativeAgent(agent) && isProviderWork(agent) && !pastCeiling(agent, now))
}

/** Provider work the roster still shows active past `HELD_WORK_CEILING_MS`: no longer believed. */
export function staleWork(roster: NativeAgentRoster | undefined, now: number): NativeAgent[] {
  return (roster?.agents ?? []).filter((agent) => isActiveNativeAgent(agent) && isProviderWork(agent) && pastCeiling(agent, now))
}

function pastCeiling(agent: NativeAgent, now: number | undefined): boolean {
  return now !== undefined && now - (agent.startedAt ?? agent.observedAt) > HELD_WORK_CEILING_MS
}

/**
 * What a session's provider still holds that wakes it again when it settles: its background work (`backgroundWork`)
 * and the watchers it armed, such as Claude Code's Monitor, which `backgroundWork` leaves out as ambient and which
 * Claude's own level doesn't count either. A Fin that ended its turn on these is still at work on them, and a session
 * holding them isn't put to sleep: closing its process ends them, and then nothing would wake it. A Fin started from it
 * is a Thread of its own, waited on as one, never here. Null when the provider holds nothing, isn't there to hold it,
 * or runs a turn. An entry past `HELD_WORK_CEILING_MS` at `now` isn't held.
 */
export function pendingWake(session: WorkSession | undefined, roster: NativeAgentRoster | undefined, now?: number): BackgroundWork | null {
  if (!session || session.status === "running" || session.status === "starting" || !providerHolds(session)) return null
  const named = heldWork(roster, now)
  const count = Math.max(session.backgroundTasks ?? 0, named.length)
  return count ? { count, named, unnamed: count - named.length } : null
}

/**
 * The processes a session's ended turn left running, when they are all it holds: its harness's commands, monitors and
 * schedules (`isBackgroundProcess`), and what its level counts beyond the roster's names, which can only be more of them
 * once no agent of its is at work. A dev server an agent started is the common one: the person may be using it for
 * hours, and the Thread isn't at work while it runs. Null while a turn runs, while an agent of its works, while its
 * provider isn't there to hold anything, or when it holds nothing. A Fin is a Thread of its own and counts nowhere here.
 */
export function backgroundProcesses(session: WorkSession | undefined, roster: NativeAgentRoster | undefined): BackgroundWork | null {
  if (!session || session.status === "running" || session.status === "starting" || !providerHolds(session)) return null
  const agents = roster?.agents ?? []
  if (agents.some(isBusyAgentWork)) return null
  const named = agents.filter((agent) => isBusyProviderWork(agent) && isBackgroundProcess(agent))
  const count = Math.max(session.backgroundTasks ?? 0, named.length)
  return count ? { count, named, unnamed: count - named.length } : null
}

/** Whether background work is processes alone (`isBackgroundProcess`): no subagent, workflow or Fin at work among it. */
export function onlyProcesses(work: BackgroundWork): boolean {
  return work.named.every((agent) => !agent.child && isBackgroundProcess(agent))
}

/** One process as the person knows it: what it runs, as its harness titles it, else its command line. */
export function processLabel(agent: Pick<NativeAgent, "title" | "detail">): string {
  return (agent.title || agent.detail || "A background command").replace(/\s+/g, " ").trim().slice(0, 200)
}

/** "npm run dev", "npm run dev and 1 more", or "2 background processes" when none is named. */
export function processesText(work: BackgroundWork): string {
  const [first] = work.named
  if (!first) return work.count === 1 ? "A background process" : `${work.count} background processes`
  const more = work.count - 1
  return more ? `${processLabel(first)} and ${more} more` : processLabel(first)
}

const NOUNS = {
  fin: ["Fin", "Fins"],
  agent: ["agent", "agents"],
  workflow: ["workflow", "workflows"],
  command: ["command", "commands"],
  monitor: ["monitor", "monitors"],
  task: ["task", "tasks"],
} satisfies Record<NativeWork | "fin", [string, string]>

/** "2 commands and an agent", "3 Fins", or "3 background tasks" when the kinds are mixed past two or unnamed. */
export function backgroundWorkText(work: BackgroundWork): string {
  const counts = new Map<NativeWork | "fin", number>()
  for (const agent of work.named) {
    const kind = agent.child ? "fin" : (agent.work ?? "agent")
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  if (work.unnamed || counts.size > 2 || counts.size === 0)
    return `${work.count} background ${work.count === 1 ? "task" : "tasks"}`
  return [...counts].map(([kind, count]) => `${count === 1 ? (kind === "agent" ? "an" : kind === "fin" ? "1" : "a") : count} ${NOUNS[kind][count === 1 ? 0 : 1]}`).join(" and ")
}

/** Field-wise equality for selectors, so a progress note does not re-render a row's mark. */
export function sameBackgroundCount(left: BackgroundWork | null, right: BackgroundWork | null): boolean {
  return (left?.count ?? 0) === (right?.count ?? 0)
}
