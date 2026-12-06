import { GATEWAY_CLIENT } from "../base/host-client.js"
import type { JobDemand } from "../base/host-jobs.js"

/** How long a window's word that it shows a usage surface holds without being said again: two of its minutes and a half. */
export const USAGE_SHOWN_LEASE_MS = 150_000
/** A bound on the windows held, so callers naming new clients can't grow it without end. */
const MAX_VIEWERS = 128

interface Viewer {
  until: number
  /** The window's event stream when it said so, where it has one: a reload or a close ends the look at once. */
  connection?: string
}

/**
 * Who is looking at a usage surface (Settings › Usage, the identity menu, the composer meter's popover) on any window
 * of this host: the desk's, or the desk in a browser. A window says so as one opens while it shows and again each
 * minute (`USAGE_SHOWN_MS`), and says it stopped when the last closes or the window is hidden. What it said lapses
 * after `USAGE_SHOWN_LEASE_MS`, and with its window's stream, so a window gone without a word stops counting.
 *
 * `demand` is on while anyone looks: the one job that reads the accounts again (`HarnessAccounts.watchShown`) holds
 * a timer only then, however many windows look.
 */
export class UsageViewers {
  readonly #viewers = new Map<string, Viewer>()
  readonly #demand: Pick<JobDemand, "set">
  readonly #connection: (client: string) => string | undefined
  readonly #now: () => number
  readonly #remoteLooks = new Set<() => void>()

  constructor(demand: Pick<JobDemand, "set">, connection: (client: string) => string | undefined = () => undefined, now: () => number = Date.now) {
    this.#demand = demand
    this.#connection = connection
    this.#now = now
  }

  /** `client`'s window shows a usage surface, or no longer does. */
  set(client: string, shown: boolean): void {
    if (shown) {
      if (this.#viewers.size >= MAX_VIEWERS && !this.#viewers.has(client)) return
      const connection = this.#connection(client)
      this.#viewers.set(client, { until: this.#now() + USAGE_SHOWN_LEASE_MS, ...(connection && { connection }) })
      if (client.startsWith(GATEWAY_CLIENT)) for (const listener of this.#remoteLooks) listener()
    } else if (client !== "web") {
      // Anonymous readers share "web": one of them hidden says nothing of the others, whose word lapses by itself.
      this.#viewers.delete(client)
    }
    this.any()
  }

  /**
   * Whether another device of the account looks now (the phone's or a browser's Settings › Usage, through the gateway):
   * it reads what the account was told, so what this host reads should reach the account at once.
   */
  remote(): boolean {
    this.any()
    for (const client of this.#viewers.keys()) if (client.startsWith(GATEWAY_CLIENT)) return true
    return false
  }

  /** Hears each word from another device that it shows a usage surface, its first and each minute's after. */
  onRemoteLook(listener: () => void): () => void {
    this.#remoteLooks.add(listener)
    return () => this.#remoteLooks.delete(listener)
  }

  /** Whether anyone looks now, once lapsed words and closed windows are let go. */
  any(): boolean {
    const now = this.#now()
    for (const [client, viewer] of this.#viewers)
      if (now >= viewer.until || (viewer.connection !== undefined && this.#connection(client) !== viewer.connection)) this.#viewers.delete(client)
    const looking = this.#viewers.size > 0
    this.#demand.set(looking)
    return looking
  }
}
