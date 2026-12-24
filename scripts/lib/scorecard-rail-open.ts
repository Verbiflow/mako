/** The part of a desk's store a rail open reads: which conversations it lists, and word of each change. */
export interface ListingStore {
  get: () => { conversations: Readonly<Record<string, { kind: string } | undefined>> }
  subscribe: (listener: () => void) => () => void
}

/** When the desk first listed each conversation, by its own clock; `stop` ends the noting. */
export interface ListingTimes {
  at: (id: string) => number | undefined
  stop: () => void
}

/**
 * Notes when the desk first lists each conversation, from the desk's start, so a conversation listed before anything
 * asks for it still has its time. One time per conversation, read by `railOpen`.
 */
export function listingTimes(store: ListingStore, now: () => number): ListingTimes {
  const first = new Map<string, number>()
  const note = () => {
    for (const id of Object.keys(store.get().conversations)) if (!first.has(id)) first.set(id, now())
  }
  note()
  return { at: (id) => first.get(id), stop: store.subscribe(note) }
}

/** Resolves once `store` lists `id`; rejects, saying so, if it hasn't within `withinMs`. Tried once, never again. */
export function untilListed(store: ListingStore, id: string, withinMs: number): Promise<void> {
  if (store.get().conversations[id]) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`the watcher's desk never listed ${id} within ${Math.round(withinMs / 1000)} s`))
    }, withinMs)
    const stop = store.subscribe(() => {
      if (!store.get().conversations[id]) return
      clearTimeout(timer)
      stop()
      resolve()
    })
  })
}

/** What a rail open found: when the desk listed the conversation (its clock), and whether its read then succeeded. */
export interface RailOpened {
  listedAt: number
  opened: boolean
}

/**
 * Opens `id` as from a desk's rail: once the desk lists it, which for another device's conversation on a slow link is
 * seconds after its owner created it, then `open` (shown and read). Opened before that, the read goes to a host with no
 * such conversation. The listing is waited for once, within `withinMs`; a read that fails is said, not hidden.
 */
export async function railOpen(store: ListingStore, times: ListingTimes, id: string, open: (id: string) => Promise<boolean>, withinMs = 60_000): Promise<RailOpened> {
  await untilListed(store, id, withinMs)
  const listedAt = times.at(id)
  if (listedAt === undefined) throw new Error(`no listing time noted for ${id}`)
  return { listedAt, opened: await open(id) }
}
