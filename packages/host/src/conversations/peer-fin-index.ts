import { z } from "zod"
import { LISTED_FINS, ListedFinSchema, type ListedFin, type ListedSession } from "@mako/protocol/thread-listing"
import { FinPath, FIN_PATH_LIMIT } from "../contracts/live-history.js"
import { CHILDREN_BINDING, NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"
import { finsAsChildren, rollup } from "../contracts/children.js"
import { compactRoster, FinStanding, listingFingerprint, OverflowProof } from "./peer-fin-overview.js"
import type { PeerLocation } from "./peer-reading-page.js"
import { busyFin } from "./fin-location.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"

const MAX_ROUTES = 2048
const id = z.string().min(1).max(512).refine((value) => !value.includes("\0") && !/[\r\n]/.test(value))
const identity = z.object({ thread: z.uuid(), session: z.uuid(), conversation: id })
const owner = identity.extend({
  account: id, device: id, generation: z.int().nonnegative(), harness: id, nativeId: id.optional(),
})
export type ReadingKey = z.infer<typeof owner> & { parent?: z.infer<typeof identity>; finPath?: FinPath; branch?: boolean }

function placement(key: ReadingKey, generation = key.generation): FinPath[number] {
  const { thread, session, conversation, harness, nativeId } = key
  return { thread, session, conversation, harness, nativeId, generation }
}

function samePlacement(hop: FinPath[number], other: FinPath[number]) {
  return hop.thread === other.thread && hop.session === other.session && hop.conversation === other.conversation &&
    hop.harness === other.harness && hop.nativeId === other.nativeId && hop.generation === other.generation
}

function samePath(left?: FinPath, right?: FinPath) {
  return left === right || !!left && !!right && left.length === right.length &&
    left.every((hop, index) => samePlacement(hop, right[index]))
}

export function nestedFin(key: ReadingKey) {
  return !!key.finPath && key.finPath.length > 2
}

const saved = owner.extend({
  parent: identity, parentHarness: id, parentNativeId: id.optional(), seen: z.number(), started: z.int().nonnegative(), activity: z.int().nonnegative().optional(),
  // The account's first hundred cannot confirm another child's continued membership after a change.
  rosterBusy: z.boolean().optional(),
  overflowAt: z.string().max(64).optional(),
  proof: OverflowProof.optional(),
  finPath: FinPath.optional(), branch: z.literal(true).optional(),
  display: FinStanding.optional(),
  listing: z.string().length(64).optional(), rootTime: z.string().max(64).optional(),
})
type Route = z.infer<typeof saved>

function displayed(route: Route, display: Route["display"]) {
  if (!display || route.started > 8_640_000_000_000_000) return
  const { state } = display
  return ListedFinSchema.safeParse({
    name: display.name, harness: route.harness, thread: route.thread, startedAt: new Date(route.started).toISOString(),
    state: state.kind === "blocked" ? { ...state, question: state.on === "approval" ? "Waiting for approval" : "Waiting for an answer" } : state,
  }).data
}

export const SavedFinRoutes = z.lazy(() => z.object({ version: z.literal(1), routes: z.array(saved).max(MAX_ROUTES) }))

export interface FinWindow {
  update(row: ReadingKey & { activity: number; revision: string; online: boolean; busy?: true }): void
  remove(key: ReadingKey): void
  suspend?(key: ReadingKey): void
}

export function sameReading(left: ReadingKey, right: ReadingKey): boolean {
  return left.account === right.account && left.device === right.device && left.generation === right.generation &&
    samePath(left.finPath, right.finPath) && left.thread === right.thread && left.session === right.session && left.conversation === right.conversation &&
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
  return nestedFin(route) ? !route.rootTime : !!route.proof && !route.overflowAt
}

function recent(route: Route): boolean {
  return (route.activity ?? route.started) >= Date.now() - SYNC_WINDOW_MS
}

// A full listing says nothing about the Fins it left out, whatever else on it moved: a working parent sends a new
// activity time each minute. Their copies wait, inaccessible, for the next complete roster. A listing with room to
// spare names every Fin, so one it omits has gone.
// No listing names a nested Fin at all. While the root stays where it was, only the Fin's own parent can answer for it.
function awaitsRoster(route: Route, account: string, row: ListedSession): boolean {
  if (!recent(route)) return false
  if (!nestedFin(route)) return sameOwner(route, account, row) && !!route.proof && row.fins?.length === LISTED_FINS
  const scope = readingOwner(account, row)
  return !!scope && route.account === account && route.device === scope.device && samePlacement(scope, route.finPath![0]) &&
    route.seen >= Date.now() - SYNC_WINDOW_MS && route.seen <= Date.now()
}

// Only a fresh complete proof of the same work can release a copy. It speaks for this Fin alone: a sibling that
// started or settled reorders the listed hundred without touching the rest. A single explicit lookup may grant a
// new route, but it cannot say the old body is still usable.
function reusable(previous: Route, next: Route, row: ListedSession): boolean {
  if (!sameReading(previous, next)) return false
  if (!suspended(previous)) return previous.listing === next.listing && previous.rootTime === next.rootTime
  if (previous.started !== next.started || previous.activity !== next.activity || previous.rosterBusy || next.rosterBusy || !recent(next)) return false
  if (nestedFin(next)) return JSON.stringify(previous.display) === JSON.stringify(next.display)
  return sameOwner(previous, next.account, row) && !!next.proof &&
    JSON.stringify(previous.proof?.display) === JSON.stringify(next.proof.display)
}

function permits(route: Route, account: string, row: ListedSession): boolean {
  if (suspended(route) || !sameOwner(route, account, row)) return false
  if (route.proof?.listing && route.proof.listing !== listingFingerprint(row)) return false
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
    // A renewed ancestor may have been written after its children. Reconcile parents first.
    for (const route of [...stored?.routes ?? []].sort((a, b) => (a.finPath?.length ?? 0) - (b.finPath?.length ?? 0)))
      this.#routes.set(route.thread, route)
  }

  stored() {
    if (this.#routes.size) return { version: 1, routes: [...this.#routes.values()] }
  }

  get(account: string, row: ListedSession, thread: string): ReadingKey | undefined {
    const route = this.#routes.get(thread)
    if (!route) return
    if (!nestedFin(route)) return permits(route, account, row) ? route : undefined
    const finPath = route.finPath!
    const scope = readingOwner(account, row)
    if (!scope || !samePlacement(scope, finPath[0])) return
    for (let i = 1; i < finPath.length; i++) {
      const hop = finPath[i]
      const parent = finPath[i - 1]
      const held = this.#routes.get(hop.thread)
      if (!held || held.account !== account || held.device !== scope.device || held.generation !== scope.generation ||
          !samePath(held.finPath, finPath.slice(0, i + 1)) || !samePlacement(placement(held, hop.generation), hop) ||
          held.parent.thread !== parent.thread || held.parent.session !== parent.session || held.parent.conversation !== parent.conversation ||
          i < finPath.length - 1 && !held.branch || held.seen < Date.now() - SYNC_WINDOW_MS || held.seen > Date.now()) return
      if (i === 1 ? !permits(held, account, row) || held.overflowAt && !held.proof
        : held.listing !== listingFingerprint(row) || held.rootTime !== row.listedAt) return
    }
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
      const fin = displayed(route, route.proof.display)
      if (fin) fins.push(fin)
    }
    if (total !== known) return
    return { until, fins, children: { ...rollup(finsAsChildren(fins)), total } }
  }

  children(parent: ReadingKey, allowed: (key: ReadingKey) => boolean) {
    const fins: ListedFin[] = []
    for (const route of this.#routes.values()) {
      if (route.parent.conversation !== parent.conversation || !nestedFin(route) || !allowed(route)) continue
      const fin = displayed(route, route.display)
      if (fin) fins.push(fin)
      if (fins.length === NATIVE_AGENT_LIMIT) break
    }
    return { fins, children: rollup(finsAsChildren(fins)) }
  }

  /** A withdrawal retires every dependent job, open view and durable body. */
  descendants(id: string): void {
    const removed: Route[] = []
    for (const route of this.#routes.values()) {
      if (route.parent.conversation !== id && !route.finPath?.some((hop, i, path) =>
          i < path.length - 1 && hop.conversation === id)) continue
      this.#routes.delete(route.thread)
      this.#window?.remove(route)
      removed.push(route)
    }
    if (removed.length) {
      this.#removed(removed.sort((a, b) => (b.finPath?.length ?? 0) - (a.finPath?.length ?? 0)))
      this.#changed()
    }
  }

  forget(parent: string, thread: string): void {
    const route = this.#routes.get(thread)
    if (!route || route.parent.conversation !== parent) return
    this.#routes.delete(thread)
    if (route.branch) this.descendants(route.conversation)
    this.#window?.remove(route)
    this.#removed([route])
    this.#changed()
  }

  /** A complete owner roster replaces the previous one. An explicit lookup replaces just its own child. */
  record(account: string, row: ListedSession, locations: readonly PeerLocation[], online: boolean, single?: string, through?: ReadingKey): void {
    const scope = readingOwner(account, row)
    if (!scope || locations.length > NATIVE_AGENT_LIMIT) return
    const source = through ?? scope
    if (through && (!through.branch || !through.finPath || through.finPath.length >= FIN_PATH_LIMIT ||
        this.get(account, row, through.thread) !== through)) return
    const next = new Map<string, Route>()
    const seen = Date.now()
    const sessions = new Set<string>()
    const conversations = new Set<string>()
    if (through) for (const held of this.#routes.values()) {
      if (held.parent.conversation === source.conversation) continue
      sessions.add(held.session)
      conversations.add(held.conversation)
    }
    for (const location of locations) {
      const { parent, agent } = location
      const child = agent.child
      if (parent.thread !== source.thread || parent.session !== source.session || agent.bindingId !== CHILDREN_BINDING ||
          !child?.conversation || !child.session || child.place !== undefined || child.thread === source.thread ||
          child.conversation === source.conversation || child.session === source.session || (single && child.thread !== single)) continue
      if (next.has(child.thread) || sessions.has(child.session) || conversations.has(child.conversation)) {
        if (through) this.descendants(through.conversation)
        return
      }
      sessions.add(child.session)
      conversations.add(child.conversation)
      const verified = agent.verified
      if (through && (!verified || through.finPath?.some(hop => hop.thread === child.thread ||
          hop.session === child.session || hop.conversation === child.conversation))) continue
      const fin = through ? undefined : listedFin(row, child.thread)
      const started = agent.startedAt ?? (fin && Date.parse(fin.startedAt))
      if (started === undefined) continue
      const activity = Math.max(started, agent.observedAt ?? 0, agent.since ?? 0, agent.settledAt ?? 0)
      const route = saved.safeParse({
        account, parentHarness: source.harness, parentNativeId: source.nativeId, device: scope.device, generation: scope.generation, parent: { ...parent, conversation: source.conversation },
        thread: child.thread, session: child.session, conversation: child.conversation, harness: agent.provider,
        nativeId: child.nativeId, started, activity, seen,
        ...(!fin && agent.busy && agent.settledAt === undefined && { rosterBusy: true }),
        ...(!fin && !through && { overflowAt: row.listedAt }),
        ...through && { display: location.display, listing: listingFingerprint(row), rootTime: row.listedAt },
      }).data
      if (!route || !through && !permits(route, account, row)) continue
      if (!single && verified && (through || verified.branch)) {
        route.finPath = [...through?.finPath ?? [placement(scope)], placement(route, verified.generation)]
        if (verified.branch && route.finPath.length < FIN_PATH_LIMIT) route.branch = true
      }
      // An ordinary live reply or a narrow lookup can refresh standing, but cannot
      // mint a new chain or discard the grant on an otherwise unchanged direct Fin.
      const previous = this.#routes.get(route.thread)
      if (!through && verified === undefined && previous?.finPath && !nestedFin(previous) &&
          sameReading({ ...previous, finPath: undefined }, route) && route.started === previous.started) {
        route.finPath = previous.finPath
        route.branch = previous.branch
      }
      next.set(route.thread, route)
    }
    if (!through && !single && row.fins?.length === LISTED_FINS && next.size > LISTED_FINS &&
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
        if (route.parent.conversation === source.conversation && !next.has(route.thread)) this.forget(source.conversation, route.thread)
    }
    for (const route of next.values()) {
      const previous = this.#routes.get(route.thread)
      // Stop at the existing budget. A wide subtree cannot evict the very proof
      // it depends on or other listed parents' direct routes.
      if (through && !previous && this.#routes.size >= MAX_ROUTES) continue
      if (through && previous && previous.parent.conversation !== through.conversation) {
        if (nestedFin(previous)) this.forget(previous.parent.conversation, previous.thread)
        continue
      }
      if (previous && (!reusable(previous, route, row) || previous.branch !== route.branch)) this.forget(previous.parent.conversation, previous.thread)
      else if (previous) {
        route.activity = Math.max(previous.activity ?? previous.started, route.activity ?? route.started)
        const unchanged = previous.overflowAt === route.overflowAt && previous.rootTime === route.rootTime && previous.started === route.started
        if (single && unchanged && previous.proof && permits(previous, account, row)) {
          route.proof = previous.proof
          route.seen = previous.seen
        }
        if (unchanged && previous.activity === route.activity && JSON.stringify(previous.display) === JSON.stringify(route.display) &&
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
      // Nothing can answer for this one until its ancestor is confirmed. Losing the ancestor retires it.
      if (account === route.account && this.#behind(route)) continue
      const row = account && parent(route)
      if (account && row && this.get(account, row, route.thread)) {
        if (!pending?.has(route.parent.conversation)) this.#publish(route, row, online(route.device))
      } else if (account && row && this.#window?.suspend && awaitsRoster(route, account, row)) this.#pause(route, paused)
      else this.forget(route.parent.conversation, route.thread)
    }
    if (paused.length) {
      this.#removed(paused.sort((a, b) => (b.finPath?.length ?? 0) - (a.finPath?.length ?? 0)))
      this.#changed()
    }
  }

  /** Close every use of a route and of the chain beneath it, keeping their copies until a roster confirms each one. */
  #pause(route: Route, paused: Route[]): void {
    if (suspended(route)) return
    delete route.overflowAt
    delete route.listing
    delete route.rootTime
    this.#window?.suspend?.(route)
    paused.push(route)
    if (route.branch) for (const child of this.#routes.values())
      if (nestedFin(child) && child.parent.conversation === route.conversation) this.#pause(child, paused)
  }

  /** Suspended behind an ancestor that is itself waiting to be confirmed. */
  #behind(route: Route): boolean {
    if (!nestedFin(route) || !suspended(route) || !recent(route)) return false
    const path = route.finPath!
    let waiting = false
    for (let i = 1; i < path.length - 1; i++) {
      const held = this.#routes.get(path[i]!.thread)
      if (!held?.branch || !samePath(held.finPath, path.slice(0, i + 1))) return false
      waiting ||= suspended(held)
    }
    return waiting
  }

  #publish(route: Route, row: ListedSession, online: boolean): void {
    if (!this.#window) return
    const fin = nestedFin(route) ? undefined : listedFin(row, route.thread)
    const activity = route.activity ?? route.started
    const busy = fin ? busyFin(fin.state) : !!route.rosterBusy
    const rosterOnly = route.branch && !busy && activity < Date.now() - SYNC_WINDOW_MS
    const revision = JSON.stringify([activity, fin?.state, busy, ...route.branch ? [row.listedAt, listingFingerprint(row)] : []])
    const last = this.#published.get(route)
    if (last?.online === online && last.revision === revision) return
    this.#published.set(route, { online, revision })
    this.#window.update({ ...route, online, activity, revision, ...(busy && { busy: true }), ...rosterOnly && { rosterOnly: true } })
  }
}
