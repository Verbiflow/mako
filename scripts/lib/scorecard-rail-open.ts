/** The part of a desk's store a rail open reads: which conversations it lists, and word of each change. */
export interface ListingStore {
  get: () => { conversations: Readonly<Record<string, { kind: string } | undefined>> }
  subscribe: (listener: () => void) => () => void
}

/** When the desk last listed a conversation, by its own clock, and when it last stopped listing it, if it did since. */
interface Listing {
  listedAt: number
  unlistedAt?: number
}

/** When the desk listed each conversation, and what became of that; `stop` ends the noting. */
export interface ListingTimes {
  /** When the desk last listed `id`, if it lists it now. */
  at: (id: string) => number | undefined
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
      if (!known || known.unlistedAt !== undefined) listings.set(id, { listedAt: now() })
    }
    for (const [id, known] of listings) if (!conversations[id] && known.unlistedAt === undefined) known.unlistedAt = now()
  }
  note()
  return {
    at: (id) => {
      const known = listings.get(id)
      return known && known.unlistedAt === undefined ? known.listedAt : undefined
    },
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
  return ms < 1_000 ? `${ms} ms` : `${Math.round(ms / 1_000)} s`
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
 * What a rail open found: when the desk listed the conversation (its clock), and, if its read then failed, what the
 * desk said of it. A read that gave nothing without failing (held for the cloud, joined to another, older than what the
 * stream had already drawn) is no failure.
 */
export interface RailOpened {
  listedAt: number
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
  return failed === undefined ? { listedAt } : { listedAt, failed }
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

/** A subscription a cloud heard: from which device, to which stream. */
export interface HeardSubscribe {
  deviceId: string
  stream: string
}

/** What a rail open waits on of the scorecard's own cloud: every subscription it has heard, and word of each new one. */
export interface SubscribeLog {
  subscribes: () => readonly HeardSubscribe[]
  onSubscribe: (listener: (heard: HeardSubscribe) => void) => () => void
}

/**
 * Resolves once the cloud has heard `deviceId` subscribe to one of `streams`, as a watcher's host does once a window's
 * read makes it follow a conversation (its owner's `sessionStream`): from then on, each of the owner's events reaches it. Rejects within `withinMs`,
 * naming what never came.
 */
export function untilSubscribed(cloud: SubscribeLog, deviceId: string, streams: readonly string[], withinMs: number, what: string): Promise<void> {
  const wanted = (heard: HeardSubscribe) => heard.deviceId === deviceId && streams.includes(heard.stream)
  if (cloud.subscribes().some(wanted)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`the cloud never heard the watcher's host follow ${what} within ${within(withinMs)}`))
    }, withinMs)
    const stop = cloud.onSubscribe((heard) => {
      if (!wanted(heard)) return
      clearTimeout(timer)
      stop()
      resolve()
    })
  })
}
