import { LISTED_FINS } from "@mako/protocol/thread-listing"
import { groupWords, rollup, rollupChip, rollupLabel, rosterChildren } from "@mako/host/contracts/children"
import { isActiveNativeAgent } from "@mako/host/contracts/native-agents"
import { activeLiveAcp } from "@/state/acp"
import { conversationWork, rosterConversation, threadChildren, useRailAcp, type AcpState, type AcpConversation } from "@/state/acp-state"
import { apexViewStore, threadRollup } from "@/state/apex-fins"
import { isMadeApex } from "@/state/apexes"

/**
 * The conversation whose Fins are read and how they stand: the Thread's one rollup, or a Session's own roster. It's the
 * one on screen unless one is named, and a Fin on screen in place reads the roster of the Thread that started it, as
 * the Agents panel does; an open Fin no longer on screen is no reason to read another Thread's.
 */
export function rosterOnScreen(state: AcpState, conversation?: string) {
  const shown = conversation ? state.conversations[conversation] : activeLiveAcp(state)
  const live = shown?.kind === "live" ? shown : undefined
  const inPlace = apexViewStore.get().open
  const thread = inPlace && inPlace.child === live?.threadId ? inPlace.apex : live?.threadId
  const counts = thread ? threadRollup(state, thread) : rollup(rosterChildren(live?.nativeAgents))
  return { live, counts, thread }
}

/** A copy or a disconnected owner can still show work. Only a live owner can act on it. */
export function agentAccess(live: AcpConversation | undefined): "local" | "remote" | "read-only" {
  if (live?.kind !== "live" || live.copy || live.quietSince !== undefined || live.session.connection === "disconnected") return "read-only"
  if (live.elsewhere === undefined) return "local"
  return live.hydrated ? "remote" : "read-only"
}

/** Fin actions belong to the Session supplying the roster. A compact list has neither permissions nor answer IDs. */
export function overviewSource(state: AcpState, thread?: string, conversation?: string) {
  const current = conversation ? state.conversations[conversation] : undefined
  const source = (thread ? rosterConversation(state, thread) : undefined) ?? current
  const access = agentAccess(source)
  const listed = access !== "local" && !rosterChildren(source?.nativeAgents).length
  return {
    remote: source?.elsewhere !== undefined,
    action: listed || access === "read-only" ? undefined : source?.key,
    rows: thread ? threadChildren(state, thread).length : rosterChildren(source?.nativeAgents).length,
    capped: listed && source?.fins?.length === LISTED_FINS,
  }
}

/**
 * The Thread on screen whose right rail opens on the Overview, and whose Agents row is named so: one with Fins, the
 * Thread of a Fin opened in place, or an Apex the person made; undefined for any other Thread.
 */
export function apexOnScreen(state: AcpState, conversation?: string): string | undefined {
  const { counts, thread } = rosterOnScreen(state, conversation)
  // A made Apex has its Overview before its first Fin: its plan, its rules and what needs the person.
  return counts.total > 0 || isMadeApex(thread) ? thread : undefined
}

/** What the Agents surface is called now: Overview for a Thread with Fins or an Apex (`apexOnScreen`), else Agents. */
export function useAgentsLabel(conversation?: string): string {
  return useRailAcp((state) => (apexOnScreen(state, conversation) ? OVERVIEW_LABEL : AGENTS_LABEL))
}
export const OVERVIEW_LABEL = "Overview"
export const AGENTS_LABEL = "Agents"

/** Agents has its row while there is anyone to show: a quiet Session has no use for it, and the composer's chip says the same. */
export function agentsOffered(state: AcpState, conversation?: string): boolean {
  const { live, counts, thread } = rosterOnScreen(state, conversation)
  // Its provider's own work, or its Thread's Fins, whichever of its Sessions is on screen (`conversationRoster`).
  return counts.total > 0 || Boolean(live?.nativeAgents?.agents.some((agent) => !agent.child)) || isMadeApex(thread)
}

export function useAgentsOffered(conversation?: string): boolean {
  // The rail's store: a roster, a status and the conversation on screen are facts it says, and no token moves one.
  return useRailAcp((state) => agentsOffered(state, conversation))
}

/**
 * What the right rail's Agents row reads at its end (`AgentsReading`), of the roster `rosterOnScreen` reads: who needs
 * the person, how its Fins stand, and what of the Session's own still runs.
 */
export function agentsRowReading(state: AcpState, conversation?: string) {
  const { live, counts } = rosterOnScreen(state, conversation)
  return {
    needs: counts.needs,
    chip: counts.total ? rollupChip(counts) : "",
    running: (live?.nativeAgents?.agents ?? []).filter((agent) => isActiveNativeAgent(agent) && !agent.ambient && !agent.child).length,
  }
}

/** Its words, which are the tab's name: who needs the person (in the attention hue), else how the Fins stand, else what runs. */
export function agentsRowWords(reading: { needs: number; chip: string; running: number }): { words: string; count?: string; attention?: true } | undefined {
  if (reading.needs) return { words: `${reading.needs} ${groupWords("needs", reading.needs)}`, count: String(reading.needs), attention: true }
  const words = reading.chip || (reading.running ? `${reading.running} running` : "")
  return words ? { words, ...(reading.running && { count: String(reading.running) }) } : undefined
}

/**
 * What the composer's Agents chip reads (`AgentsToggle`) of the conversation on screen: its provider's own work, and
 * its Fins as its Thread's one rollup says them (`threadRollup`), whichever of the Thread's Sessions is on screen, as
 * the Shiver card, the pips and the phone read them.
 */
export function agentsChipReading(state: AcpState) {
  const live = activeLiveAcp(state)
  const work = (live?.nativeAgents?.agents ?? []).filter((agent) => !agent.child)
  const children = live?.threadId ? threadRollup(state, live.threadId) : rollup(rosterChildren(live?.nativeAgents))
  const running = work.filter((agent) => isActiveNativeAgent(agent) && !agent.ambient)
  return {
    total: work.length + children.total,
    fins: children.total ? rollupChip(children) : "",
    finsLabel: children.total ? rollupLabel(children) : "",
    finsTotal: children.total,
    needs: children.needs,
    running: running.length,
    // The harnesses at work, as one string so a step elsewhere in the roster re-renders nothing.
    harnesses: [...new Set(running.filter((agent) => (agent.work ?? "agent") === "agent").map((agent) => agent.provider))].slice(0, SHOWN_MARKS).join(" "),
    waiting: Boolean(live && conversationWork(state, live)),
  }
}

/** Harness marks the chip shows at most, overlapped. */
export const SHOWN_MARKS = 3
