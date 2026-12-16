import { z } from "zod"
import { LISTED_FINS, ListedFinSchema, type ListedFin, type ListedSession } from "@mako/protocol/thread-listing"
import { CHILDREN_BINDING, NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"
import { finsAsChildren, rollup } from "../contracts/children.js"
import { compactRoster, listingFingerprint, OverflowProof } from "./peer-fin-overview.js"
import type { PeerLocation } from "./peer-reading-page.js"
import { busyFin } from "./fin-location.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"

const MAX_ROUTES = 2048
const id = z.string().min(1).max(512).refine((value) => !value.includes("\0") && !/[\r\n]/.test(value))
const identity = z.object({ thread: z.uuid(), session: z.uuid(), conversation: id })
const owner = identity.extend({
  account: id, device: id, generation: z.int().nonnegative(), harness: id, nativeId: id.optional(),
})
export type ReadingKey = z.infer<typeof owner> & { parent?: z.infer<typeof identity> }
const saved = owner.extend({
  parent: identity, parentHarness: id, parentNativeId: id.optional(), seen: z.number(), started: z.int().nonnegative(), activity: z.int().nonnegative().optional(),
  // The account's first hundred cannot confirm another child's continued membership after a change.
  rosterBusy: z.boolean().optional(),
  overflowAt: z.string().max(64).optional(),
  proof: OverflowProof.optional(),
})
type Route = z.infer<typeof saved>
export const SavedFinRoutes = z.lazy(() => z.object({ version: z.literal(1), routes: z.array(saved).max(MAX_ROUTES) }))

export interface FinWindow {
  update(row: ReadingKey & { activity: number; revision: string; online: boolean; busy?: true }): void
  remove(key: ReadingKey): void
  suspend?(key: ReadingKey): void
}

export function sameReading(left: ReadingKey, right: ReadingKey): boolean {
  return left.account === right.account && left.device === right.device && left.generation === right.generation &&
    left.thread === right.thread && left.session === right.session && left.conversation === right.conversation &&
    left.harness === right.harness && left.nativeId === right.nativeId && left.parent?.thread === right.parent?.thread &&
    left.parent?.session === right.parent?.session && left.parent?.conversation === right.parent?.conversation
}

export function readingOwner(account: string, row: ListedSession): ReadingKey | undefined {
  if (row.runsOn.kind !== "device" || row.capture || row.move) return
  return { account, device: row.runsOn.deviceId, generation: row.generation, conversation: row.conversation,
    thread: row.thread, session: row.session, harness: row.harness, nativeId: row.nativeId }
}

const compactFins = new WeakMap<ListedSession, Map<string, ListedFin>>()

// A single capped report is consulted for every member on restore and on each authorized read.
function listedFin(row: ListedSession, thread: string) {
  if (!row.fins?.length) return
  let index = compactFins.get(row)
  if (!index) {
    index = new Map(row.fins.map(fin => [fin.thread, fin]))
    compactFins.set(row, index)
  }
  return index.get(thread)
}

function sameOwner(route: Route, account: string, row: ListedSession): boolean {
  const now = Date.now()
  return route.account === account && row.runsOn.kind === "device" && route.device === row.runsOn.deviceId &&
    route.parentHarness === row.harness && route.parentNativeId === row.nativeId &&
    route.generation === row.generation && !row.move && !row.capture && row.thread === route.parent.thread &&
    row.session === route.parent.session && row.conversation === route.parent.conversation &&
    route.seen >= now - SYNC_WINDOW_MS && route.seen <= now
}

// Erase the old listing clock so even a rollback or a restart cannot authorize a suspended copy.
function suspended(route: Route): boolean {
  return !!route.proof && !route.overflowAt
}

// Only a fresh complete proof of the same work can release a copy. A single explicit lookup
// may grant a new route, but it cannot say the old body is still usable.
function reusable(previous: Route, next: Route, row: ListedSession): boolean {
  if (!sameReading(previous, next)) return false
  if (!suspended(previous)) return true
  return sameOwner(previous, next.account, row) && !!next.proof && previous.started === next.started &&
    previous.activity === next.activity && (next.activity ?? next.started) >= next.seen - SYNC_WINDOW_MS &&
    !previous.rosterBusy && !next.rosterBusy && previous.proof?.listing === next.proof.listing &&
    previous.proof?.compact === next.proof.compact && JSON.stringify(previous.proof.display) === JSON.stringify(next.proof.display)
}

function permits(route: Route, account: string, row: ListedSession): boolean {
  if (suspended(route) || !sameOwner(route, account, row)) return false
  const fin = listedFin(row, route.thread)
  return fin ? fin.harness === route.harness && fin.state.kind !== "queued" && Date.parse(fin.startedAt) === route.started
    : row.fins?.length === LISTED_FINS && row.listedAt === route.overflowAt && (!route.proof || route.proof.compact === compactRoster(row))
}

/** Only IDs from an authenticated owner belong here. A restored record is inert until reconciled with the account. */
export class PeerFinIndex {
  readonly #routes = new Map<string, Route>()
  readonly #changed: () => void
  readonly #removed: (routes: readonly ReadingKey[]) => void
  readonly #published = new WeakMap<Route, { online: boolean; revision: string }>()
  readonly #window?: FinWindow

  constructor(changed: () => void, removed: (routes: readonly ReadingKey[]) => void, window?: FinWindow) {
    this.#changed = changed
    this.#removed = removed
    this.#window = window
  }

  restore(stored: z.infer<typeof SavedFinRoutes> | undefined): void {
    for (const route of stored?.routes ?? []) this.#routes.set(route.thread, route)
  }

  stored() {
    if (this.#routes.size) return { version: 1, routes: [...this.#routes.values()] }
  }

  get(account: string, row: ListedSession, thread: string): ReadingKey | undefined {
    const route = this.#routes.get(thread)
    if (!route || !permits(route, account, row)) return
    return route
  }

  *suspended(): Iterable<ReadingKey> {
    for (const route of this.#routes.values()) if (suspended(route)) yield route
  }

  overviewParents(): Set<string> {
    const parents = new Set<string>()
    for (const route of this.#routes.values()) if (route.proof) parents.add(route.parent.conversation)
    return parents
  }

  /** Missing names or standing on older builds leave a count, never a made-up row. */
  overview(account: string, row: ListedSession, allowed: (key: ReadingKey) => boolean) {
    if (row.fins?.length !== LISTED_FINS) return
    const fins = [...row.fins]
    let until = Infinity
    let total = 0
    let known = LISTED_FINS
    for (const route of this.#routes.values()) {
      if (!route.proof || route.parent.conversation !== row.conversation) continue
      if (route.proof.compact !== compactRoster(row) || !permits(route, account, row) ||
          !allowed(route) || (total && total !== route.proof.total)) return
      total = route.proof.total
      known++
      until = Math.min(until, route.seen + SYNC_WINDOW_MS + 1)
      const display = route.proof.display
      if (!display || route.started > 8_640_000_000_000_000) continue
      const { state } = display
      const fin = ListedFinSchema.safeParse({
        name: display.name, harness: route.harness, thread: route.thread, startedAt: new Date(route.started).toISOString(),
        state: state.kind === "blocked" ? { ...state, question: state.on === "approval" ? "Waiting for approval" : "Waiting for an answer" } : state,
      }).data
      if (fin) fins.push(fin)
    }
    if (total !== known) return
    return { until, fins, children: { ...rollup(finsAsChildren(fins)), total } }
  }

  forget(parent: string, thread: string): void {
    const route = this.#routes.get(thread)
    if (!route || route.parent.conversation !== parent) return
    this.#routes.delete(thread)
    this.#window?.remove(route)
    this.#removed([route])
    this.#changed()
  }

  /** A complete owner roster replaces the previous one. An explicit lookup replaces just its own child. */
  record(account: string, row: ListedSession, locations: readonly PeerLocation[], online: boolean, single?: string): void {
    const scope = readingOwner(account, row)
    if (!scope || locations.length > NATIVE_AGENT_LIMIT) return
    const next = new Map<string, Route>()
    const seen = Date.now()
    const sessions = new Set<string>()
    const conversations = new Set<string>()
    for (const location of locations) {
      const { parent, agent } = location
      const child = agent.child
      if (parent.thread !== row.thread || parent.session !== row.session || agent.bindingId !== CHILDREN_BINDING ||
          !child?.conversation || !child.session || child.place !== undefined || child.thread === row.thread ||
          child.conversation === row.conversation || child.session === row.session || (single && child.thread !== single)) continue
      if (next.has(child.thread) || sessions.has(child.session) || conversations.has(child.conversation)) return
      sessions.add(child.session)
      conversations.add(child.conversation)
      const fin = listedFin(row, child.thread)
      const started = agent.startedAt ?? (fin && Date.parse(fin.startedAt))
      if (started === undefined) continue
      const activity = Math.max(started, agent.observedAt ?? 0, agent.since ?? 0, agent.settledAt ?? 0)
      const route = saved.safeParse({
        account, parentHarness: scope.harness, parentNativeId: scope.nativeId, device: scope.device, generation: scope.generation, parent: { ...parent, conversation: row.conversation },
        thread: child.thread, session: child.session, conversation: child.conversation, harness: agent.provider,
        nativeId: child.nativeId, started, activity, seen,
        ...(!fin && agent.busy && agent.settledAt === undefined && { rosterBusy: true }),
        ...(!fin && { overflowAt: row.listedAt }),
      }).data
      if (route && permits(route, account, row)) next.set(route.thread, route)
    }
    if (!single && row.fins?.length === LISTED_FINS && next.size > LISTED_FINS &&
        next.size === locations.length && row.fins.every(fin => next.has(fin.thread))) {
      const compact = compactRoster(row)
      const listing = listingFingerprint(row)
      for (const { agent, display } of locations) {
        const route = next.get(agent.child!.thread)!
        if (route.overflowAt) route.proof = { listing, compact, total: next.size, display }
      }
    }
    if (single) {
      if (!next.has(single)) this.forget(row.conversation, single)
    } else {
      for (const route of this.#routes.values())
        if (route.parent.conversation === row.conversation && !next.has(route.thread)) this.forget(row.conversation, route.thread)
    }
    for (const route of next.values()) {
      const previous = this.#routes.get(route.thread)
      if (previous && !reusable(previous, route, row)) this.forget(previous.parent.conversation, previous.thread)
      else if (previous) {
        route.activity = Math.max(previous.activity ?? previous.started, route.activity ?? route.started)
        const unchanged = previous.overflowAt === route.overflowAt && previous.started === route.started
        if (single && unchanged && previous.proof && permits(previous, account, row)) {
          route.proof = previous.proof
          route.seen = previous.seen
        }
        if (unchanged && previous.activity === route.activity &&
            previous.rosterBusy === route.rosterBusy) {
          // Renew the evidence sparingly, without renewing its work time or scheduling another read.
          if (route.seen - previous.seen >= 60_000 || JSON.stringify(previous.proof) !== JSON.stringify(route.proof)) {
            previous.proof = route.proof
            previous.seen = route.seen
            this.#changed()
          }
          this.#publish(previous, row, online)
          continue
        }
      }
      this.#routes.delete(route.thread)
      this.#routes.set(route.thread, route)
      if (this.#routes.size > MAX_ROUTES) {
        const first = this.#routes.values().next().value!
        this.forget(first.parent.conversation, first.thread)
      }
      this.#changed()
      this.#publish(route, row, online)
    }
  }

  reconcile(
    account: string | undefined, parent: (route: ReadingKey) => ListedSession | undefined,
    online: (device: string) => boolean, pending?: ReadonlyMap<string, ReadingKey>
  ): void {
    const paused: Route[] = []
    for (const route of this.#routes.values()) {
      const row = account && parent(route)
      if (account && row && permits(route, account, row)) {
        if (!pending?.has(route.parent.conversation)) this.#publish(route, row, online(route.device))
      } else if (account && row && this.#window?.suspend && route.proof?.listing &&
          sameOwner(route, account, row) && (route.activity ?? route.started) >= Date.now() - SYNC_WINDOW_MS &&
          route.proof.listing === listingFingerprint(row)) {
        if (suspended(route)) continue
        delete route.overflowAt
        this.#window.suspend(route)
        paused.push(route)
      } else this.forget(route.parent.conversation, route.thread)
    }
    if (paused.length) {
      this.#removed(paused)
      this.#changed()
    }
  }

  #publish(route: Route, row: ListedSession, online: boolean): void {
    if (!this.#window) return
    const fin = listedFin(row, route.thread)
    const activity = route.activity ?? route.started
    const busy = fin ? busyFin(fin.state) : !!route.rosterBusy
    const revision = JSON.stringify([activity, fin?.state, busy])
    const last = this.#published.get(route)
    if (last?.online === online && last.revision === revision) return
    this.#published.set(route, { online, revision })
    this.#window.update({ ...route, online, activity, revision, ...(busy && { busy: true }) })
  }
}
