import { z } from "zod"
import type { JsonValue } from "@mako/host/contracts/json"

/** The part of a desk's store a rail open reads: which conversations it lists, and word of each change. */
export interface ListingStore {
  get: () => { conversations: Readonly<Record<string, { kind: string } | undefined>> }
  subscribe: (listener: () => void) => () => void
}

/**
 * When the desk last listed a conversation, by its own clock, when it last stopped listing it, if it did since, and
 * whether it listed it more than once.
 */
interface Listing {
  listedAt: number
  unlistedAt?: number
  again?: true
}

/** When the desk listed each conversation, and what became of that; `stop` ends the noting. */
export interface ListingTimes {
  /** When the desk last listed `id`, if it lists it now. */
  at: (id: string) => number | undefined
  /** Whether that time is from a listing after the desk had dropped `id`: a re-listing, not its first. */
  again: (id: string) => boolean
  /** What became of `id`'s listing, in words for a failure: never listed, or listed and then dropped. */
  said: (id: string) => string
  stop: () => void
}

/**
 * Notes when the desk lists each conversation, from the desk's start, so a conversation listed before anything asks
 * for it still has its time. A conversation unlisted and listed again counts from its latest listing: that is when
 * the person could open it from the rail.
 */
export function listingTimes(store: ListingStore, now: () => number): ListingTimes {
  const listings = new Map<string, Listing>()
  const note = () => {
    const { conversations } = store.get()
    for (const id of Object.keys(conversations)) {
      const known = listings.get(id)
      if (!known) listings.set(id, { listedAt: now() })
      else if (known.unlistedAt !== undefined) listings.set(id, { listedAt: now(), again: true })
    }
    for (const [id, known] of listings) if (!conversations[id] && known.unlistedAt === undefined) known.unlistedAt = now()
  }
  note()
  return {
    at: (id) => {
      const known = listings.get(id)
      return known && known.unlistedAt === undefined ? known.listedAt : undefined
    },
    again: (id) => listings.get(id)?.again === true,
    said: (id) => {
      const known = listings.get(id)
      if (!known) return "never listed it"
      return known.unlistedAt === undefined ? `listed it at ${known.listedAt}` : `listed it at ${known.listedAt}, then unlisted it at ${known.unlistedAt}, and didn't list it again`
    },
    stop: store.subscribe(note),
  }
}

/** A deadline in words: milliseconds below a second, so a short one doesn't read "0 s". */
export function within(ms: number): string {
  const whole = Math.round(ms)
  return whole < 1_000 ? `${whole} ms` : `${Math.round(whole / 1_000)} s`
}

/**
 * Resolves once `store` lists `id`; rejects, saying how it stands (`said`), if it hasn't within `withinMs`. Tried once,
 * never again.
 */
export function untilListed(store: ListingStore, id: string, withinMs: number, said: () => string, name = id): Promise<void> {
  if (store.get().conversations[id]) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`${name} (${id}): the watcher's desk ${said()} within ${within(withinMs)}`))
    }, withinMs)
    const stop = store.subscribe(() => {
      if (!store.get().conversations[id]) return
      clearTimeout(timer)
      stop()
      resolve()
    })
  })
}

/**
 * What a rail open found: when the desk listed the conversation (its clock), whether that was a re-listing after the
 * desk dropped it, and, if its read then failed or was refused, what the desk said of it. A read that gave nothing
 * without failing (held for the cloud, joined to another, older than what the stream had already drawn) is no failure.
 */
export interface RailOpened {
  listedAt: number
  relisted?: true
  failed?: string
}

/**
 * Opens `id` as from a desk's rail: once the desk lists it, which for another device's conversation on a slow link is
 * seconds after its owner created it, then `open` (shown and read). Opened before that, the read goes to a host with no
 * such conversation. The listing is waited for once, within `withinMs`; a read that fails is said, not hidden.
 */
export async function railOpen(store: ListingStore, times: ListingTimes, id: string, open: (id: string) => Promise<string | undefined>, withinMs = 60_000, name = id): Promise<RailOpened> {
  await untilListed(store, id, withinMs, () => times.said(id), name)
  const listedAt = times.at(id)
  if (listedAt === undefined) throw new Error(`no listing time noted for ${name} (${id})`)
  const failed = await open(id)
  return { listedAt, ...times.again(id) && { relisted: true as const }, ...failed !== undefined && { failed } }
}

/**
 * What a desk's read of a conversation failed with: nothing if it read it (`read` gave true), or if it gave nothing
 * without failing; otherwise what the desk says of it (`said`), a failure or a refusal.
 */
export async function readFailure(read: () => Promise<boolean>, said: () => string | undefined): Promise<string | undefined> {
  return (await read()) ? undefined : said()
}

/**
 * When `start` was asked for, on `now`'s clock: stamped before it's sent, so a wait counted from it includes the ask's
 * own trip, as a person's does from when they asked.
 */
export async function stampedBefore<T>(now: () => number, start: () => Promise<T>): Promise<number> {
  const at = now()
  await start()
  return at
}

/** How long after it was asked for a conversation was listed, in words, saying when it's from a re-listing. */
export function listedWords(name: string, listedMs: number, boundMs: number, relisted: boolean): string {
  return `${name} ${listedMs} ±${boundMs.toFixed(0)} ms${relisted ? " (from its latest listing: the desk dropped it and listed it again)" : ""}`
}

/**
 * How long after its owner created it the watcher's desk listed it, on the driver's clock: `offset` is the watcher's
 * clock less the driver's (`align`), so the watcher's time less it is the driver's.
 */
export function listedAfter(listedAt: number, offset: number, created: number): number {
  return Math.round(listedAt - offset - created)
}

/** The conversation a scorecard kind is drawn in: approvals in their own, every other kind in the main one. */
export function openedFor(kind: string): "main" | "approvals" {
  return kind === "approval" ? "approvals" : "main"
}

/** The route the watcher measures by: through the cloud, or direct to the owner. */
export type Route = "cloud" | "direct"

/** What the owner's host is asked of a route (`OwnerWatch`), as the report names it. */
export const WATCHED_READING = { cloud: "owner.watched", direct: "server.watching" } as const satisfies Record<Route, string>

export function routeWords(route: Route): string {
  return route === "direct" ? "over the direct route" : "through the cloud"
}

/** How many of its conversations the owner's host knows are watched on `route`, and the reading that says it. */
export type OwnerWatch = { route: Route; reading: string; read: () => Promise<number> }

// How many of the owner's conversations it knows are watched: through the cloud, and on its own direct listener.
const OwnerWatchedSchema = z.object({ owner: z.object({ watched: z.number() }).optional() })
const DirectWatchedSchema = z.object({ server: z.object({ watching: z.number() }).optional() })

/**
 * How many conversations the owner's host knows are watched on `route`, read by `call` (a host call on the owner, by
 * channel): through the cloud, what the cloud told it (its sync readings' `owner.watched`); over a direct route, what a
 * watcher of its own listener has now (`server.watching`), not what it keeps a while after the watcher left for the
 * cloud. None where the reading has none yet.
 */
export function ownerWatched(route: Route, call: (channel: string) => Promise<JsonValue>): OwnerWatch {
  const read = route === "direct"
    ? async () => DirectWatchedSchema.parse(await call("mako:direct-routes-reading")).server?.watching ?? 0
    : async () => OwnerWatchedSchema.parse(await call("mako:sync-readings")).owner?.watched ?? 0
  return { route, reading: WATCHED_READING[route], read }
}

/**
 * An ask that `answeredWithin` gave up on, with the time it was given: the wait decides by this, not by its own clock,
 * since a timer can fire a little before that clock reads the deadline.
 */
export class Unanswered extends Error {
  readonly withinMs: number

  constructor(withinMs: number) {
    super(`no answer within ${within(withinMs)}`)
    this.withinMs = withinMs
  }
}

/** `asking`, or an `Unanswered` rejection once `ms` pass without its answer. */
export function answeredWithin<T>(asking: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => void (timer = setTimeout(() => reject(new Unanswered(ms)), ms)))
  return Promise.race([asking, late]).finally(() => clearTimeout(timer))
}

/** Why the owner's host never knew `count` of its conversations were watched on `route`, knowing of `known`. */
function neverWatched(route: Route, what: string, known: number, count: number, withinMs: number): string {
  if (route === "cloud") return `the owner's host never knew the watcher followed ${what} through the cloud: it knew of ${known} of ${count} within ${within(withinMs)}`
  return `the direct route never won: the watcher followed ${what} through the cloud, and the owner's listener had a watcher of ${known} of ${count} within ${within(withinMs)}`
}

/**
 * Resolves once `watch` says the owner's host knows at least `count` of its conversations are watched, as it does
 * once the cloud tells it (or, over a direct route, once a watcher of its own listener has them): from then on, each of
 * its events goes to the watcher. Rejects within `withinMs`, each ask bounded by the time left, saying how many it
 * knew of. An ask given less time than the slowest one answered took, which on a far owner the last ask often is, ends
 * as the wait does, with what the owner last said: it's the wait that ran out, not the owner that stopped answering. One
 * that had a round trip and more still names the owner's host as not saying, whatever it said before.
 *
 * A host's readings carry no event, so `watch` is asked again `everyMs` after each answer. The driver asks over its
 * own channel to the device, which no cloud delay slows, so the wait ends at most `everyMs` and one ask's round trip
 * after the owner knows.
 */
export async function untilWatched(watch: OwnerWatch, count: number, withinMs: number, what: string,
  clock: { now: () => number; pause: (ms: number) => Promise<void>; bound?: <T>(asking: Promise<T>, ms: number) => Promise<T> }, everyMs = 50): Promise<number> {
  const deadline = clock.now() + withinMs
  const bound = clock.bound ?? answeredWithin
  let known: number | undefined
  let slowestMs = 0
  for (;;) {
    const asked = clock.now()
    const left = deadline - asked
    known = await bound(watch.read(), left).catch((error: Error) => {
      if (known !== undefined && error instanceof Unanswered && error.withinMs < slowestMs) throw new Error(neverWatched(watch.route, what, known, count, withinMs))
      throw new Error(`the owner's host didn't say what it knew watched ${routeWords(watch.route)} (${watch.reading}): ${error.message}`)
    })
    slowestMs = Math.max(slowestMs, clock.now() - asked)
    if (known >= count) return known
    await clock.pause(everyMs)
    if (clock.now() >= deadline) throw new Error(neverWatched(watch.route, what, known, count, withinMs))
  }
}

/** What a window's desk does to open a conversation (`opened`). */
export type OpeningDesk = {
  select: (id: string) => void
  hydrateLive: (id: string) => Promise<boolean>
  liveFailure: (id: string) => string | undefined
  lease: (id: string) => void
  scan: () => void
}

/**
 * Opens a conversation as a window opening its Thread does: selected, read, and its focus lease kept; what the desk
 * says of a read that failed or was refused, none for one that read or gave nothing without failing (`readFailure`).
 */
export function opened(desk: OpeningDesk): (id: string) => Promise<string | undefined> {
  return (id) => readFailure(async () => {
    desk.select(id)
    const read = await desk.hydrateLive(id)
    desk.lease(id)
    desk.scan()
    return read
  }, () => desk.liveFailure(id))
}
