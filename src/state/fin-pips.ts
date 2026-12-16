import { finsWord } from "@mako/host/contracts/agents"
import { childLine, childStateOf, finGroup, orderedChildren, personQuestions, questionWords, rollupLabel, rollupLine, rosterChildren, type Rollup } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { threadAsking, threadRollup } from "@/state/fin-rollup"
import { threadChildren, useRailAcp, type AcpState } from "@/state/acp-state"
import { usePrefs } from "@/state/prefs"

/**
 * One letter per Fin, in `orderedChildren`' order: `n` needs the person, `w` working, `l` working while it asks its
 * Apex, `q` queued, `i` idle, `f` failed, `d` done. A string, so a row's selector compares it by value and repaints only when a
 * pip changes.
 */
export type Pips = string

const byChildren = new WeakMap<readonly NativeAgent[], Pips>()

function pipOf(agent: NativeAgent): string {
  const state = childStateOf(agent)
  const group = finGroup(agent)
  if (group === "working") return state.kind === "blocked" ? "l" : "w"
  return group === "needs" ? "n" : group[0]!
}

/** As the roster lists them; from its counts alone while this window holds only the host's rollup. */
export function pipsOf(children: readonly NativeAgent[], counts: Rollup): Pips {
  if (children.length < counts.total) return "n".repeat(counts.needs) + "w".repeat(counts.working) + "q".repeat(counts.queued) + "i".repeat(counts.idle) + "f".repeat(counts.failed) + "d".repeat(counts.done)
  let held = byChildren.get(children)
  if (held === undefined) {
    held = children.map(pipOf).join("")
    byChildren.set(children, held)
  }
  return held
}

export function apexPips(state: AcpState, thread: string | undefined): Pips {
  return pipsOf(threadChildren(state, thread), threadRollup(state, thread))
}

/**
 * Whether a Thread leads Fins: any it started or took, ended ones too. Its row hangs them under it, whether or not the
 * person made it an Apex (`useIsMadeApex`). A conversation not yet filed under a Thread leads those its own roster names.
 */
export function useLeadsFins(thread: string | undefined, conversation?: string): boolean {
  return useRailAcp((state) => {
    if (thread) return threadRollup(state, thread).total > 0
    const live = conversation ? state.conversations[conversation] : undefined
    return live?.kind === "live" && rosterChildren(live.nativeAgents).length > 0
  })
}

function sameEntries(left: readonly NativeAgent[], right: readonly NativeAgent[]): boolean {
  return left.length === right.length && left.every((agent, index) => agent === right[index])
}

/** The Fins of an Apex that wait on the person, oldest first: a Fin moving among the others repaints nothing here. */
export function useNeedsYouFins(thread: string | undefined): readonly NativeAgent[] {
  return useRailAcp((state) => threadAsking(state, thread), sameEntries)
}

/** What an Apex's Fins wait on the person for, as its row's second line says it: the first ask, and how many more. */
export interface ApexAsk {
  text: string
  more: number
}

export function useApexAsk(thread: string | undefined): ApexAsk | undefined {
  return apexAskOf(useNeedsYouFins(thread))
}

/** The ask an Apex's row says of `asking` (`threadAsking`): the first one's question, else its line, and how many more. */
export function apexAskOf(asking: readonly NativeAgent[]): ApexAsk | undefined {
  const first = asking[0]
  if (!first) return undefined
  const state = childStateOf(first)
  const question = personQuestions(first)[0]
  return { text: question ? questionWords(question) : childLine(state) || `${first.title} needs you`, more: asking.length - 1 }
}

/** Open Fins listed under an Apex in the rail before the rest wait behind "N more". */
export const FINS_SHOWN = 6

/**
 * The Fins an open Apex hangs under its rail row (`ApexAsks`), of all its Fins and those of them that wait on the
 * person: its open ones, those that need the person first, then at work, then the queued and the quiet, `FINS_SHOWN`
 * at most and the rest counted. Finished Fins stay listed only while they need an answer.
 */
export function apexHungFins(all: readonly NativeAgent[], asking: readonly NativeAgent[]) {
  const asks = new Set(asking.map((agent) => agent.nativeId))
  const live = orderedChildren(all.filter((agent) => asks.has(agent.nativeId) || childStateOf(agent).kind !== "ended"))
  const ordered = [...live.filter((agent) => asks.has(agent.nativeId)), ...live.filter((agent) => !asks.has(agent.nativeId))]
  const shown = ordered.slice(0, FINS_SHOWN)
  return { shown, more: ordered.length - shown.length, asks }
}

/**
 * What an Apex row says of its Fins' asks: while one waits on the person and the Apex itself isn't at work, its two
 * lines say the ask in the attention hue; on one line, its dot turns to the attention hue instead.
 */
export function useShownApexAsk(thread: string | undefined, apex: boolean, working: boolean): ApexAsk | undefined {
  const ask = useApexAsk(apex ? thread : undefined)
  return working ? undefined : ask
}

/** The pips counted as `rollup` counts their Fins: one asking its Apex is working. */
export function pipsCounts(pips: Pips): Rollup {
  const count = (letter: string) => pips.split(letter).length - 1
  return { total: pips.length, needs: count("n"), working: count("w") + count("l"), queued: count("q"), idle: count("i"), failed: count("f"), done: count("d") }
}

/** Beside the pips: how many Fins, and the done and idle ones the pips leave out. The desk's rail and the phone's list say it alike. */
export function settledWords(pips: Pips): string {
  const { done, idle, total } = pipsCounts(pips)
  if (done + idle === 0 || done + idle === total) return finsWord(total)
  return [finsWord(total), done ? `${done} done` : "", idle ? `${idle} idle` : ""].filter(Boolean).join(" · ")
}

/** An Apex's Fins as its row reads them: whether any works (the ring), their counts and those in words (the tip), and whether it's open. */
export interface ApexFins {
  working: boolean
  counts: Rollup | undefined
  label: string | undefined
  /** Where its Fins stand in a few words, needs-you first: "1 needs you · 2 working · 4 done". */
  line: string | undefined
  open: boolean
}

export function useApexFins(thread: string | undefined, apex: boolean): ApexFins {
  const pips = useRailAcp((state) => (apex ? apexPips(state, thread) : ""))
  const open = usePrefs((prefs) => Boolean(apex && thread && prefs.openApexes.includes(thread)))
  const counts = pips ? pipsCounts(pips) : undefined
  return { working: /[wl]/.test(pips), counts, label: counts ? rollupLabel(counts) : undefined, line: counts ? rollupLine(counts) : undefined, open }
}
