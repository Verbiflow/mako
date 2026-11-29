import type { LiveRequest } from "./live-conversations.js"

/*
 * One vocabulary for what's shared: the device's room for Fins, its build slots, a base to land on. Each keeps its own
 * lease where it always was, and each says the same four things: who holds it, for how long at most, when it goes, and
 * who waits, served by priority class, then fairly across Apexes, then by age. Waiting is a state that names the holder,
 * never an error.
 *
 * Priority comes from the person and from facts, never from an agent's own claim: there is no field an agent sets.
 */

/**
 * `now`: the person is waiting on it (they wrote to that Thread within `NOW_MS`). `soon`: work that Now work waits on
 * (one way: it never lifts anything to Now). `background`: everything else, all Apex-to-Apex work and every Fin an Apex
 * starts on its own included.
 */
export type PriorityClass = "now" | "soon" | "background"

/** How long after the person's message a Thread's work counts as Now: they're at the screen, waiting. */
export const NOW_MS = 10 * 60_000

/** When the person last wrote to a conversation, from its requests: theirs carry no actor or a person actor. */
export function personWroteAt(requests: readonly Pick<LiveRequest, "actor" | "createdAt">[] | undefined): number | undefined {
  let at: number | undefined
  for (const request of requests ?? [])
    if ((!request.actor || request.actor.kind === "person") && request.createdAt !== undefined && (at === undefined || request.createdAt > at)) at = request.createdAt
  return at
}

/**
 * A Thread's class from facts alone: Now while the person wrote to it within `NOW_MS`; Soon for work a Now Thread
 * waits on (`lifted`); else Background.
 */
export function priorityOf(facts: { personAt?: number; lifted?: boolean; first?: boolean }, now: number): PriorityClass {
  // The person's "Do this first" on a Fin, or their own message within `NOW_MS`.
  if (facts.first || (facts.personAt !== undefined && now - facts.personAt <= NOW_MS)) return "now"
  return facts.lifted ? "soon" : "background"
}

/** One waiting item as the order reads it: its class, the Apex it serves (its tree's root) and when it began to wait. */
export interface Waiting {
  priority: PriorityClass
  group: string
  at: number
}

/**
 * `items` in the order they're served: by class, Now first; within a class, round robin across groups (Apexes), the
 * group that has waited longest first, so one Apex's thirty can't starve another's two; within a group, by age. Stable.
 */
export function inServiceOrder<T>(items: readonly T[], read: (item: T) => Waiting): T[] {
  const out: T[] = []
  for (const priority of ["now", "soon", "background"] as const) {
    const groups = new Map<string, T[]>()
    for (const item of items) {
      const waiting = read(item)
      if (waiting.priority !== priority) continue
      const list = groups.get(waiting.group) ?? []
      list.push(item)
      groups.set(waiting.group, list)
    }
    for (const list of groups.values()) list.sort((a, b) => read(a).at - read(b).at)
    const queues = [...groups.values()].sort((a, b) => read(a[0]!).at - read(b[0]!).at)
    while (queues.some((queue) => queue.length)) for (const queue of queues) if (queue.length) out.push(queue.shift()!)
  }
  return out
}

/** Who holds a shared thing, as a waiting state names them. */
export interface LeaseHolder {
  /** As the person reads it: "Backend", "the full check of fin:deploy's Thread". */
  label: string
  since: number
}

/** "the full check of Backend, since 10:04 UTC": one holder as a wait names it. */
export function holdWords(holder: LeaseHolder): string {
  return `${holder.label}, since ${new Date(holder.since).toISOString().slice(11, 16)} UTC`
}

/** "Waits for a build slot: the full check of Backend has it (since 10:04 UTC)". */
export function waitWords(resource: string, holders: readonly LeaseHolder[]): string {
  if (!holders.length) return `Waits for ${resource}`
  const first = [...holders].sort((a, b) => a.since - b.since)[0]!
  const since = new Date(first.since).toISOString().slice(11, 16)
  const more = holders.length > 1 ? ` and ${holders.length - 1} more` : ""
  return `Waits for ${resource}: ${first.label}${more} ${holders.length > 1 ? "have" : "has"} it (since ${since} UTC)`
}
