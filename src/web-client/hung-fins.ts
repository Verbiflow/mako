import { askWords, childStateOf } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { personAsks } from "@/state/fin-asks"
import { placedWaiting } from "./inbox"
import type { WebThread } from "./threads"

// What the list hangs under an Apex's row, apart from the list's components so `test-apex-row-fins.ts` reads it
// without a window.

/** A Fin's ask of the person: the whole of it for a reader, and the question alone for the few words its row has room for. */
export interface HungAsk {
  words: string
  question: string
}

/** What hangs under an Apex: its placed Fins and its own to show, what each asks the person, and how many finished. */
export interface HungFins {
  placed: readonly WebThread[]
  fins: ReadonlyArray<{ agent: NativeAgent; ask: HungAsk | undefined }>
  finished: number
}

/**
 * Folded, the Fins that wait on the person; open, every Fin still in play, those that need the person first, then the
 * finished counted. A Fin placed on another device is its own Thread's row, which says it rather than the roster.
 */
export function hungFins(roster: readonly NativeAgent[], placed: readonly WebThread[], open: boolean): HungFins {
  const asks = new Map(personAsks(roster).map((ask) => [ask.fin, ask]))
  const own = new Set(placed.map((thread) => thread.id))
  const fins = roster.filter((agent) => !own.has(agent.child?.thread ?? ""))
  const asked = (agent: NativeAgent) => asks.has(agent.child?.thread ?? "")
  const waiting = new Set(placedWaiting(placed).map((thread) => thread.id))
  const asking = fins.filter(asked)
  const live = open ? fins.filter((agent) => !asked(agent) && childStateOf(agent).kind !== "ended") : []
  return {
    placed: [...placed.filter((thread) => waiting.has(thread.id)), ...(open ? placed.filter((thread) => !waiting.has(thread.id)) : [])],
    fins: [...asking, ...live].map((agent) => {
      const ask = asks.get(agent.child?.thread ?? "")
      return { agent, ask: ask ? { words: askWords(ask), question: ask.question } : undefined }
    }),
    finished: open ? fins.filter((agent) => !asked(agent) && childStateOf(agent).kind === "ended").length : 0,
  }
}

/** The list's two sections: the Threads that lead, and the rest. */
export interface ListSections<T> {
  leading: readonly T[]
  rest: readonly T[]
}

/**
 * The list's sections by its view: with Apexes first (`apexes`), the Apexes the person made lead and every other Thread
 * follows, one that leads Fins among them; in any other view every Thread is one list.
 */
export function listSections<T extends { id: string }>(view: string, threads: readonly T[], apexes: ReadonlySet<string>): ListSections<T> {
  if (view !== "apexes") return { leading: [], rest: threads }
  return { leading: threads.filter((thread) => apexes.has(thread.id)), rest: threads.filter((thread) => !apexes.has(thread.id)) }
}
