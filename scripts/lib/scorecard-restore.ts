import type { LiveListing } from "@mako/host/contracts/host-events-boot"
import type { Origin } from "../../src/state/screen-origin"

/**
 * What a desk's start needs: the origin it takes as it begins (`personNow`), its listing at boot, what it holds, and
 * what it was asked to open but doesn't list yet.
 */
export interface StartingDesk {
  personNow: () => Origin
  boot: () => Promise<{ live: LiveListing[] }>
  hydrateLiveSummaries: (summaries: LiveListing[], how: { restore: Origin }) => void
  store: { get: () => { activeKey: string | null; conversations: Record<string, { kind: string; hydrated?: boolean } | undefined> }; subscribe: (listener: () => void) => () => void }
  heldOpen: () => { id: string } | undefined
}

/** How a desk's start opened the conversation it last showed: `held` when the boot didn't list it yet and a later listing opened it. */
export interface Restored {
  ms: number
  held: boolean
}

/**
 * A desk's first start on `conversation`, as a window opening on the one the app last showed (`hydrateLiveSummaries`).
 * On a slow link another device's conversation is listed here only once the account's word reaches this host, so a
 * start made as its owner creates it holds the open until the listing names it. Resolves once the desk has read it.
 * It's a first start, so its window keeps nothing of its own (`sessionStorage`). The storage it reads is stood in for
 * only while it's read, and put back as it was.
 */
export async function restoreAtStart(desk: StartingDesk, conversation: string, withinMs = 60_000, now = () => performance.now()): Promise<Restored> {
  const read = () => {
    const { activeKey, conversations } = desk.store.get()
    const held = conversations[conversation]
    return activeKey === conversation && held?.kind === "live" && held.hydrated === true
  }
  // From the start's boot read, as the scorecard has always timed it.
  const began = now()
  const by = desk.personNow()
  const live = (await desk.boot()).live
  const stores = ["localStorage", "sessionStorage"] as const
  const before = stores.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const said = new Map([["mako:last-conversation", conversation]])
  stores.forEach((name, n) => Object.defineProperty(globalThis, name, { configurable: true, value: { getItem: (key: string) => (n ? null : said.get(key) ?? null), setItem: () => {}, removeItem: () => {} } }))
  try {
    desk.hydrateLiveSummaries(live, { restore: by })
  } finally {
    stores.forEach((name, n) => {
      const was = before[n]
      if (was) Object.defineProperty(globalThis, name, was)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  const held = desk.heldOpen()?.id === conversation
  if (!read())
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop()
        reject(new Error(`the desk's start never opened ${conversation} within ${withinMs / 1000} s${held ? " of holding it for its listing" : ""}`))
      }, withinMs)
      const stop = desk.store.subscribe(() => {
        if (!read()) return
        clearTimeout(timer)
        stop()
        resolve()
      })
    })
  return { ms: now() - began, held }
}
