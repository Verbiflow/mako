import { rollup, rosterChildren } from "@mako/host/contracts/children"
import { activeLiveAcp } from "@/state/acp"
import { useRailAcp, type AcpState } from "@/state/acp-state"
import { apexViewStore, threadRollup } from "@/state/apex-fins"
import { isMadeApex } from "@/state/apexes"

/**
 * The conversation whose Fins are read and how they stand: the Thread's one rollup, or a Session's own roster. It's the
 * one on screen unless one is named, and a Fin on screen in place reads the roster of the Thread that started it, as
 * the Agents panel does; an open Fin no longer on screen is no reason to read another Thread's.
 */
export function rosterOnScreen(state: AcpState, conversation?: string) {
  const named = conversation ? state.conversations[conversation] : undefined
  const live = named?.kind === "live" ? named : activeLiveAcp(state)
  const inPlace = apexViewStore.get().open
  const thread = inPlace && inPlace.child === live?.threadId ? inPlace.apex : live?.threadId
  const counts = thread ? threadRollup(state, thread) : rollup(rosterChildren(live?.nativeAgents))
  return { live, counts, thread }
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
export function useAgentsOffered(conversation?: string): boolean {
  // The rail's store: a roster, a status and the conversation on screen are facts it says, and no token moves one.
  return useRailAcp((state) => {
    const { live, counts, thread } = rosterOnScreen(state, conversation)
    // Its provider's own work, or its Thread's Fins, whichever of its Sessions is on screen (`conversationRoster`).
    return counts.total > 0 || Boolean(live?.nativeAgents?.agents.some((agent) => !agent.child)) || isMadeApex(thread)
  })
}
