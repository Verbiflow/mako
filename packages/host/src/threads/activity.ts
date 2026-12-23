import type { ThreadRef } from "@mako/sessions"
import { threadIdentity } from "@mako/sessions"
import type { ExternalThreadActivity } from "../contracts/host-events-boot.js"
import type { ProviderActivitySession } from "./harnesses.js"

/**
 * A store written this recently, while a process holds it open or another
 * host holds the session, is a running turn. Cursor's and Grok's probes can
 * only say "open" (lsof sees the store, not the turn), and a turn in the
 * other Mako host has no process this one can ask; without this a reopened
 * client drew a hollow ring beside a thread that was visibly streaming.
 * The window covers a tool call of ordinary length: an agent writes nothing
 * while its shell command runs, and a 20 s window once showed a streaming
 * session as merely open every time it waited on a build.
 */
export const WRITE_ACTIVE_MS = 45_000

type ActivityRef = Pick<ThreadRef, "path" | "harness" | "nativeId" | "identity">

export interface ActivityIndex {
  byPath: Map<string, ActivityRef>
  byIdentity: Map<string, ActivityRef>
  /** Each harness's rows sorted by native id, and by native id, for a probe that names a session by part of its id. */
  byHarness: Map<string, HarnessIds>
}

interface HarnessIds {
  sorted: ActivityRef[]
  byNativeId: Map<string, ActivityRef[]>
}

export function indexActivityRefs(refs: Iterable<ThreadRef>): ActivityIndex {
  const slim: ActivityRef[] = []
  for (const ref of refs)
    slim.push({ path: ref.path, harness: ref.harness, nativeId: ref.nativeId, identity: ref.identity })
  const byHarness = new Map<string, HarnessIds>()
  for (const ref of slim) {
    let ids = byHarness.get(ref.harness)
    if (!ids) byHarness.set(ref.harness, ids = { sorted: [], byNativeId: new Map() })
    ids.sorted.push(ref)
    const same = ids.byNativeId.get(ref.nativeId)
    if (same) same.push(ref)
    else ids.byNativeId.set(ref.nativeId, [ref])
  }
  for (const ids of byHarness.values()) ids.sorted.sort((left, right) => compare(left.nativeId, right.nativeId))
  return {
    byPath: new Map(slim.map((ref) => [ref.path, ref])),
    // Keyed by the provider's identity, so a store that shares a native id
    // with another (a Cursor chats fork) does not shadow it here either.
    byIdentity: new Map(slim.map((ref) => [threadIdentity(ref), ref])),
    byHarness,
  }
}

/** Code-unit order, the order `startsWith` reads: every id a prefix starts sits in one run after the prefix's place. */
function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** The first of `sorted` whose native id isn't before `id`. */
function firstFrom(sorted: readonly ActivityRef[], id: string): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle]!.nativeId < id) low = middle + 1
    else high = middle
  }
  return low
}

function refForNativeId(
  provider: string,
  nativeId: string,
  index: ActivityIndex
): ActivityRef | undefined {
  const direct = index.byIdentity.get(`${provider}:${nativeId}`)
  if (direct) return direct
  // The one row of this harness whose id starts with `nativeId`, or that `nativeId` starts with; none if two are.
  // Looked up, not scanned: a reconcile asks this of every probed session the catalog has no identity for, and a scan
  // of every row for each held a person's host 793 ms at 6,000 rows (`bench:thread-activity`).
  const ids = index.byHarness.get(provider)
  if (!ids) return undefined
  let found: ActivityRef | undefined
  const take = (ref: ActivityRef) => {
    if (found && found !== ref) return false
    found = ref
    return true
  }
  for (let at = firstFrom(ids.sorted, nativeId); at < ids.sorted.length && ids.sorted[at]!.nativeId.startsWith(nativeId); at++)
    if (!take(ids.sorted[at]!)) return undefined
  // Rows whose id is a shorter start of `nativeId`: the one of the same length was taken above.
  for (let length = 0; length < nativeId.length; length++)
    for (const ref of ids.byNativeId.get(nativeId.slice(0, length)) ?? []) if (!take(ref)) return undefined
  return found
}

export interface ActivityInputs {
  index: ActivityIndex
  /** Each provider probe's latest snapshot. */
  probes: Iterable<[provider: string, sessions: ProviderActivitySession[]]>
  /** When each store last visibly moved; entries older than `WRITE_ACTIVE_MS` are ignored. */
  writes: ReadonlyMap<string, number>
  /** Whether another host holds the session; asked only for recently written stores. */
  heldElsewhere: (ref: ActivityRef) => boolean
  /**
   * Whether this host holds the session: one it runs. Its harness process is
   * this host's own, which a probe sees open like any other app's, so it is
   * nothing done outside this host.
   */
  heldHere: (ref: ActivityRef) => boolean
  previous: ReadonlyMap<string, ExternalThreadActivity>
  now: number
}

/**
 * What each catalogued thread is doing outside this host, keyed by path.
 * `since` is kept from `previous` while nothing about the activity changed.
 */
export function deriveActivity(inputs: ActivityInputs): Map<string, ExternalThreadActivity> {
  const { index, previous, now } = inputs
  const written = new Set<string>()
  for (const [path, at] of inputs.writes) if (now - at < WRITE_ACTIVE_MS) written.add(path)
  const next = new Map<string, ExternalThreadActivity>()
  const place = (
    path: string,
    provider: string,
    session: ProviderActivitySession,
    evidence?: "writes"
  ) => {
    const before = previous.get(path)
    const unchanged =
      before?.provider === provider &&
      before.status === session.status &&
      before.detail === session.detail &&
      before.evidence === evidence
    const activity: ExternalThreadActivity = {
      provider,
      since: unchanged ? before.since : now,
      status: session.status,
      detail: session.detail,
      evidence,
    }
    const held = next.get(path)
    if (
      !held ||
      activity.status === "needs-input" ||
      (held.status === "open" && activity.status === "active")
    )
      next.set(path, activity)
  }
  for (const [provider, sessions] of inputs.probes) {
    for (const session of sessions) {
      const ref =
        (session.path ? index.byPath.get(session.path) : undefined) ??
        (session.nativeId ? refForNativeId(provider, session.nativeId, index) : undefined)
      if (!ref || inputs.heldHere(ref)) continue
      if (session.status === "open" && written.has(ref.path))
        place(ref.path, provider, { ...session, status: "active" }, "writes")
      else place(ref.path, provider, session)
    }
  }
  // A session another host holds has no process to probe here; its writes
  // are the only word on whether it is running.
  for (const path of written) {
    if (next.has(path)) continue
    const ref = index.byPath.get(path)
    if (!ref || !inputs.heldElsewhere(ref)) continue
    place(path, ref.harness, { path, status: "active" }, "writes")
  }
  return next
}

export function sameActivity(
  left: ExternalThreadActivity | undefined,
  right: ExternalThreadActivity | undefined
): boolean {
  return (
    left?.provider === right?.provider &&
    left?.status === right?.status &&
    left?.detail === right?.detail &&
    left?.evidence === right?.evidence
  )
}
