import { placedView } from "@mako/host/contracts/placed-view"
import { cloudHold, holdCloud } from "./cloud-recovery"
import { CloudRecoveryError } from "@mako/host/contracts/host-connection"
import { getMako } from "@/lib/bridge"
import { acpStore, replaceAcpConversation } from "@/state/acp-state"
import { receiveLive, goneSince, unplacedReadAnswered, unplacedReadGoesOut } from "@/state/live-door"
import { projectAcp, projectLive } from "@/state/live-projection"
import { responseText, type Exchange } from "@/lib/exchanges"
import type { LiveSnapshot } from "@/lib/types"
import { readHistoryParts, type LiveHistoryCursor, type LiveHistoryRead, type LiveHistoryAddress, type LiveHistoryPage, type LiveHistorySnapshot } from "@mako/host/contracts/live-history"
import { liveReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { readBegins } from "@/state/transcript-owner"
import type { ReleasedTurn } from "@/state/transcript-residency"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { locateShown, type ShownEntry } from "@/lib/entry-messages"
import type { EntryOriginal } from "@mako/sessions/record-original"
import { originalReading, type OriginalReading } from "@/state/thread-viewing"

/** Reassemble one explicitly requested value, validating part identity/order.
 * JSON is produced by the same typed host contract as the ordinary bridge. */
export async function readLiveValue<T>(id: string, input: LiveHistoryRead, check = false): Promise<T> {
  if (!check && cloudHold(id)) throw new CloudRecoveryError(false, id)
  const bridge = getMako()
  try { return await readHistoryParts<T>(input, (part) => bridge.liveRead(id, part)) }
  catch (error) { throw holdCloud(id, { error }) ?? error }
}

/**
 * A conversation's snapshot, over the window this one holds of it. One it holds nothing of is read at its newest page,
 * wherever a pane was last reading it: read back to that place first, a Thread once scrolled far up read all of that
 * range before it painted anything. The place is read once its newest page is on screen (`loadEarlierLive`, which a
 * transcript restoring a place asks), with `from` saying how far back.
 */
/**
 * Why this window reads a conversation's newest page, sent with the read for both hosts' logs (`docs/peer-reading.md`):
 * a person opening or retrying it, the link coming back, or what a batch said that this window couldn't merge.
 */
export type LiveReadCause =
  | "copy-changed" | "asked" | "open" | "retry" | "reconnect" | "superseded" | "stop" | "status-check" | "timed-out" | "after-read"
  | "gap" | "unplaced" | "stale" | "narrower" | "listed-again" | "listing" | "behind" | "permission"
  | "roster-unsealed" | "missed-batches" | "native-changed" | "moved" | "focus" | "inbox" | "send" | "pane"
  | "unhydrated" | "epoch" | "unread-form" | "history-changed" | "released-turns" | "base-changed" | "before-window"
  | "preview-tool" | "revision-gap"

export function readLiveSnapshot(id: string, conditional?: false | "check", from?: undefined, preview?: undefined, why?: LiveReadCause): Promise<LiveSnapshot | null>
export function readLiveSnapshot(id: string, conditional: true, from?: undefined, preview?: (page: LiveSnapshot) => boolean, why?: LiveReadCause, confirmCopy?: LiveSnapshot): Promise<LiveHistorySnapshot>
export function readLiveSnapshot(id: string, conditional: false, from: LiveHistoryCursor): Promise<LiveSnapshot | null>
export async function readLiveSnapshot(id: string, conditional: boolean | "check" = false, from?: LiveHistoryCursor, preview?: (page: LiveSnapshot) => boolean, why?: LiveReadCause, confirmCopy?: LiveSnapshot): Promise<LiveHistorySnapshot> {
  const bridge = getMako()
  const held = acpStore.get().conversations[id]
  // An older owner can name a Fin's first Session even when a different Session owns its journal.
  // The parent Thread must agree. Its snapshot names the Session that started it, while live-fin
  // names the Session whose roster we opened. Another tab of the same parent can own that roster.
  const selected = (snapshot: LiveHistorySnapshot) => {
    const view = placedView(id)
    if (view && snapshot && !("kind" in snapshot)) {
      if (!held?.elsewhere || held.sessionId !== view.session || snapshot.sessionId !== view.session ||
          snapshot.threadId !== held.threadId || snapshot.session.harness !== held.harness ||
          (snapshot.session.id !== view.conversation && snapshot.session.id !== id))
        throw new Error("This Session has changed. Open it again from its Thread.")
      return { ...snapshot, session: { ...snapshot.session, id } }
    }
    if (!held?.elsewhere || !held.parent || held.accountListed || (snapshot && "kind" in snapshot)) return snapshot
    if (!snapshot || snapshot.session.id !== id || snapshot.threadId !== held.threadId || snapshot.sessionId !== held.sessionId ||
        (snapshot.parent && snapshot.parent.thread !== held.parent.thread))
      throw new Error("This Fin’s Session changed. Open it again from its Thread.")
    return snapshot
  }
  if (Object.hasOwn(bridge, "liveRead")) {
    const opening = preview && held?.kind === "live" && held.elsewhere && !held.copy && !held.readRefusal && held.quietSince === undefined
    try {
      // An unloaded transcript keeps the owner's epoch for ordering status events.
      // Without a view to resume, open at the head so the desk can show a saved page.
      const epoch = opening && !held.hydrated && !held.history && !from ? undefined : held?.epoch
      const page = selected(await readLiveValue<LiveHistorySnapshot>(id, { kind: "snapshot", epoch,
        ...!held?.elsewhere && !placedView(id) && { pageRequests: true },
        ...opening && { opening: true },
        ...confirmCopy?.history && { confirmCopy: confirmCopy.history.token },
        ...why && { why },
        ifCurrent: conditional === true && !from && held?.hydrated && held.history && held.revision !== undefined
          ? { token: held.history.token, revision: held.revision } : undefined,
        from: from ?? (held?.history ? { blocks: held.history.blockStart, base: held.base?.start ?? 0 } : undefined),
      }, conditional === "check"))
      // An ordinary unchanged answer refers to the view on screen. Only an explicit match
      // for the pending token and version can stand in for the second full page.
      if (page && "kind" in page && confirmCopy?.history?.token === page.token &&
          confirmCopy.epoch === page.epoch && confirmCopy.revision === page.revision) return selected(confirmCopy)
      if (!opening || !page || "kind" in page || !page.copy?.preview) return page
      if (!page.copy.recovering || page.session.id !== id || page.threadId !== held.threadId ||
          page.sessionId !== held.sessionId || page.session.harness !== held.harness)
        throw new Error("This Session has changed. Open it again from its Thread.")
      if (!preview(page)) return null
      return selected(await readLiveValue<LiveHistorySnapshot>(id, { kind: "snapshot", ...why && { why } }))
    }
    catch (error) {
      // Existing hosts keep their old read API. A data/transport failure is
      // never a reason to silently retry an unbounded read.
      if (!(error instanceof Error) || !/Unknown Mako host method|requires a newer shared host/.test(error.message)) throw error
    }
  }
  if (conditional !== "check" && cloudHold(id)) throw new CloudRecoveryError(false, id)
  try { return selected(await bridge.liveSnapshot(id)) }
  catch (error) { throw holdCloud(id, { error }) ?? error }
}

const loading = new Map<string, Promise<void>>()

/** Reuse only host-proven immutable tool content; provider IDs/status alone
 * cannot prove that a later tool result has the same bytes. */
export function retainLiveDetails(snapshot: LiveSnapshot): LiveSnapshot {
  const held = acpStore.get().conversations[snapshot.session.id]
  if (!snapshot.history || held?.kind !== "live" || !held.history) return snapshot
  const live = new Map<string, Entry>()
  const saved = new Map<string, Entry>()
  for (const block of held.blocks)
    if (block.type === "tool" && block.historyVersion && !block.historyRest) live.set(block.historyVersion, block)
  for (const entry of held.base?.entries ?? [])
    if (entry.type === "tool" && entry.historyVersion && !entry.contentOmitted && !entry.attachmentsOmitted &&
        (entry.outputLength ?? 0) <= (entry.output?.length ?? 0)) saved.set(entry.historyVersion, entry)
  if (!live.size && !saved.size) return snapshot
  const blocks = snapshot.blocks.map(block => {
    const retained = block.type === "tool" && block.historyRest && block.historyVersion ? live.get(block.historyVersion) : undefined
    return retained?.type === "tool" ? retained : block
  })
  const base = snapshot.base ? { ...snapshot.base, entries: snapshot.base.entries.map(entry => {
    const retained = entry.type === "tool" && entry.historyVersion ? saved.get(entry.historyVersion) : undefined
    return retained?.type === "tool" ? retained : entry
  }) } : null
  return { ...snapshot, blocks, base }
}

type Requests = LiveSnapshot["requests"]

// The snapshot owns this immutable prefix for the life of its token.
// A replacement array from a live batch must prove its order again.
const receiptOrders = new WeakMap<string[], { positions: Map<string, number>; ordered: WeakSet<Requests> }>()

function requestPage(rows: Requests, history: NonNullable<LiveSnapshot["history"]>, page: LiveHistoryPage) {
  const receipts = history.earlierRequests
  let order = receiptOrders.get(receipts)
  if (!order) {
    order = { positions: new Map(receipts.map((id, index) => [id, index])), ordered: new WeakSet() }
    receiptOrders.set(receipts, order)
  }
  const { positions, ordered } = order
  const start = page.history.turnStart
  const end = history.turnStart
  const position = (request: Requests[number]) => positions.get(request.id) ?? receipts.length
  let requests = rows
  if (!ordered.has(rows) && rows.some((row, i) => i > 0 && position(row) < position(rows[i - 1]!))) {
    // Keep newly appended requests after the prefix in their arrival order.
    requests = rows.toSorted((a, b) => position(a) - position(b))
  }
  function boundary(turn: number): number {
    let lo = 0
    let hi = requests.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (position(requests[mid]!) < turn) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  if (start < 0 || start > end || end > receipts.length) throw new Error("Invalid history turn range.")
  const left = boundary(start)
  const right = boundary(end)
  const gap = new Map(requests.slice(left, right).map(row => [row.id, row]))
  let omittedSettled = history.omittedSettled
  for (const request of page.promptRows ?? []) {
    const index = position(request)
    if (index < start || index >= end) throw new Error("Unexpected request in earlier history.")
    if (gap.has(request.id)) continue
    gap.set(request.id, request)
    if (omittedSettled && request.changes?.state === "settled")
      omittedSettled = { count: omittedSettled.count - 1, through: omittedSettled.through - request.changes.through }
  }
  const arriving = receipts.slice(start, end).map(id => {
    const row = gap.get(id)
    if (!row) throw new Error("Missing request in earlier history.")
    return row
  })
  const merged = requests.slice(0, left).concat(arriving, requests.slice(right))
  ordered.add(merged)
  return { requests: merged, omittedSettled }
}

/** Prepend the missing content without replacing any newer request or control. */
export function prependLiveHistory<T extends Pick<LiveSnapshot, "blocks" | "base" | "history"> & { requests?: LiveSnapshot["requests"] }>(current: T, page: LiveHistoryPage): T {
  const before = current.history?.before
  if (!before || !page.history || page.history.token !== current.history?.token ||
      page.history.blockEnd !== before.blocks ||
      page.history.blockStart + page.blocks.length !== before.blocks ||
      (current.base && (!page.base || page.base.start + page.base.entries.length !== current.base.start)))
    throw new Error("The earlier history page did not match this conversation view.")
  const base = current.base && page.base ? {
    ...current.base, entries: [...page.base.entries, ...current.base.entries], start: page.base.start, hasEarlier: page.base.hasEarlier,
  } : current.base
  // A batch may already have supplied a newer row. Never replace it with the pinned one.
  let requests = current.requests
  let omittedSettled = current.history?.omittedSettled
  if (current.history?.pagedRequests && requests) {
    const merged = requestPage(requests, current.history, page)
    requests = merged.requests
    omittedSettled = merged.omittedSettled
  }
  return { ...current, base, blocks: [...page.blocks, ...current.blocks],
    ...requests && { requests },
    history: { ...current.history, omittedSettled, blockStart: page.history.blockStart, turnStart: page.history.turnStart, before: page.history.before } }
}

/** A page can begin halfway through an answer. Copy reads its missing prefix
 * from the same captured view without moving the viewport or loading tool bodies. */
export async function completeLiveAnswer(id: string | undefined, exchange: Exchange): Promise<string> {
  const release = id ? transcriptReaders.protect(liveReadingSource(id), exchange.id) : () => {}
  try { return id ? await (await import("@/state/live-recovery")).withLiveView(id, () => readCompleteLiveAnswer(id, exchange)) : responseText(exchange) }
  finally { release() }
}

async function readCompleteLiveAnswer(id: string | undefined, exchange: Exchange): Promise<string> {
  const current = id ? acpStore.get().conversations[id] : undefined
  if (exchange.prompt || current?.kind !== "live" || !current.history?.before) return responseText(exchange)
  let view = { ...current, base: current.base ?? null }
  const following = projectAcp(current).exchanges[1]?.id
  let answer = exchange
  while (!answer.prompt && view.history?.before) {
    const page = await readLiveValue<LiveHistoryPage>(current.key, { kind: "earlier", token: view.history.token, before: view.history.before, receiptPrefix: view.history.pagedRequests })
    view = prependLiveHistory(view, page)
    const exchanges = projectLive(view).exchanges
    const index = following ? exchanges.findIndex(item => item.id === following) - 1 : exchanges.length - 1
    const full = exchanges[index]
    if (!full) throw new Error("The complete answer could not be found in this history view.")
    answer = full
  }
  return responseText(answer)
}

/**
 * The bytes `entry` of live conversation `id` was read from, its record's
 * and the stream lines Mako recorded it from, read by its host from the
 * view this window holds, read again first for a live entry. A host from
 * before streams were read answers for the record alone, by the entry's id.
 */
export function readLiveOriginal(id: string, entry: ShownEntry, saved?: { path: string; id: string }): Promise<OriginalReading> {
  const live = (async () => {
    const { recaptureLive, viewSpliced, withLiveView } = await import("@/state/live-recovery")
    // A live entry may be newer than the view, as may a saved one the window took into its page since (`splicedBase`).
    if (entry.at.kind === "live" || viewSpliced(id)) await recaptureLive(id)
    return withLiveView(id, () => {
      const held = acpStore.get().conversations[id]
      if (held?.kind !== "live" || !held.history) throw new Error("This conversation's history isn't open in this window.")
      const at = entry.at.kind === "live" ? { kind: "live" as const, index: locateShown(held.blocks, held.history.blockStart, entry.at.index, entry) } : entry.at
      return readLiveValue<EntryOriginal>(id, { kind: "original", token: held.history.token, at })
    })
  })()
  return originalReading(saved ? live.catch(() => getMako().threadOriginal(saved.path, saved.id)) : live)
}

const turnLoads = new Map<string, Promise<void>>()

/** Restore exactly the released coordinates from their immutable capture.
 * Controls and later streaming bytes always remain the current state's. */
export function loadReleasedLiveTurn(id: string, turnId: string): Promise<void> {
  const key = JSON.stringify([id, turnId])
  const loading = turnLoads.get(key)
  if (loading) return loading
  const owner = acpStore.get().conversations[id]
  if (owner?.kind !== "live" || !owner.releasedTurns?.some(turn => turn.id === turnId)) return Promise.resolve()
  const work = (async () => {
    // Keep the door's retirement record through the import and any existing hydration, including unlist/relist of
    // the same Session and epoch. Equality with the eventual owner alone cannot distinguish that new incarnation.
    const since = unplacedReadGoesOut()
    const release = transcriptReaders.protect(liveReadingSource(id), turnId)
    const isCurrent = () => {
      const current = acpStore.get().conversations[id]
      return !goneSince(id, since) && current?.kind === "live" && current.epoch === owner.epoch && current.sessionId === owner.sessionId
    }
    try {
      const { recaptureLive, withLiveView } = await import("@/state/live-recovery")
      // Streaming can complete a turn after the held view was captured. A conditional refresh keeps that old view;
      // recapture it over the loaded window before reading coordinates the old view may never have held.
      if (!isCurrent()) return
      await recaptureLive(id, isCurrent)
      await withLiveView(id, async () => {
        if (!isCurrent()) return
        await restoreReleasedTurn(id, turnId)
      })
    }
    finally { release(); unplacedReadAnswered() }
  })().finally(() => turnLoads.delete(key))
  turnLoads.set(key, readBegins(id, work))
  return work
}

/**
 * A released turn read back from the view, by its range in the window's own places (`historyTurns`). Those are the
 * view's places only once the view is recaptured from what the window holds, which `loadReleasedLiveTurn` does first,
 * and that recapture is load-bearing: under a view read before a retract, the range is shifted by the blocks withdrawn, so
 * a turn holding a retract would come back with the withdrawn text and without its last block, and still pass the length
 * check below.
 */
async function restoreReleasedTurn(id: string, turnId: string): Promise<void> {
  const held = acpStore.get().conversations[id]
  const turn = held?.releasedTurns?.find(item => item.id === turnId)
  if (held?.kind !== "live" || !held.history || !turn) return
  const page = await readLiveValue<LiveHistoryPage>(id, { kind: "range", token: held.history.token,
    from: { blocks: turn.blocks.start, base: turn.base.start }, to: { blocks: turn.blocks.end, base: turn.base.end } })
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || current.epoch !== held.epoch || current.sessionId !== held.sessionId ||
      current.history?.token !== held.history.token ||
      current.releasedTurns?.find(item => item.id === turnId) !== turn) return
  if (page.history.token !== held.history.token || page.history.blockStart !== turn.blocks.start ||
      page.history.blockEnd !== turn.blocks.end || page.blocks.length !== turn.blocks.end - turn.blocks.start ||
      (turn.base.end > turn.base.start && (!page.base || page.base.start !== turn.base.start ||
        page.base.entries.length !== turn.base.end - turn.base.start)))
    throw new Error("The reloaded turn did not match this conversation view.")
  const next = restoreTurn(current, turn, page)
  receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, { ...next, projection: projectAcp(next) }))
}

function restoreTurn<T extends { blocks: Entry[]; base?: LiveSnapshot["base"]; history?: LiveSnapshot["history"]; releasedTurns?: ReleasedTurn[] }>(
  current: T, turn: ReleasedTurn, page: LiveHistoryPage): T {
  const blocks = current.blocks.slice()
  blocks.splice(turn.blocks.start - current.history!.blockStart, page.blocks.length, ...page.blocks)
  const base = current.base && page.base ? { ...current.base, entries: current.base.entries.slice() } : current.base
  if (base && page.base) base.entries.splice(turn.base.start - base.start, page.base.entries.length, ...page.base.entries)
  return { ...current, blocks, base, releasedTurns: current.releasedTurns?.filter(item => item !== turn) }
}

export function loadLiveHistoryDetail(id: string, token: string, at: LiveHistoryAddress): Promise<void> {
  const key = JSON.stringify([id, token, at])
  const held = loading.get(key)
  if (held) return held
  const work = (async () => {
    const release = transcriptReaders.protect(liveReadingSource(id), "*")
    try {
    // The row names the view its preview came from; once the window took another, the window's is the one to read.
    let read = token
    const value = await (await import("@/state/live-recovery")).withLiveView(id, async () => {
      const held = acpStore.get().conversations[id]
      read = held?.kind === "live" && held.history ? held.history.token : token
      return EntrySchema.parse(await readLiveValue<Entry>(id, { kind: "detail", token: read, at }))
    })
    const current = acpStore.get().conversations[id]
    if (current?.kind !== "live" || current.history?.token !== read) return
    if (at.kind === "live") {
      if (value.type !== "tool") return
      // The address is the call's place in the view, where the window held it when it was read. A retract since moves
      // the calls after it up the window, so another call can sit there now: the call is the one that preview still
      // names, with this id. A later tool update owns the displayed version and clears historyRest.
      const named = (block: Entry | undefined) => block?.type === "tool" && block.historyRest?.index === at.index && block.id === value.id
      const placed = at.index - current.history.blockStart
      const local = named(current.blocks[placed]) ? placed : current.blocks.findLastIndex(named)
      if (local < 0) return
      const blocks = current.blocks.slice()
      blocks[local] = value
      const next = { ...current, blocks }
      receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, { ...next, projection: projectAcp(next) }))
    } else {
      const base = current.base
      if (!base) return
      const local = base.entries.findIndex(entry => entry.id === at.id)
      if (local < 0 || base.entries[local]!.type !== value.type) return
      const entries = base.entries.slice()
      entries[local] = value
      const next = { ...current, base: { ...base, entries } }
      receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, { ...next, projection: projectAcp(next) }))
    }
    } finally { release() }
  })().finally(() => loading.delete(key))
  loading.set(key, readBegins(id, work))
  return work
}
