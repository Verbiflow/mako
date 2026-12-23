import { acpStore } from "@/state/acp-state"
import { unloadLive } from "@/state/live-recovery"
import { tabFor } from "@/state/session-panes"
import { viewerStore } from "@/state/viewer"
import { liveReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { historyTurns, releaseEntries } from "@/state/transcript-residency"
import { promptAuthors } from "@/state/person-prompts"
import { projectAcp } from "@/state/live-projection"
import { replaceAcpConversation } from "@/state/acp-state"
import { subscribeThreadCache, sweepThreadResidency } from "@/state/thread-viewing"
import { liveToolFinished } from "@mako/sessions/live-content"
import { ContentWeights, residencyPlan, type ResidencyBudget } from "@mako/host/contracts/residency"
import { whenIdle } from "@/lib/idle"

/**
 * What this window holds of conversations off screen; see `ResidencyBudget`.
 * The rest go back to how boot listed them and read again when opened.
 *
 * Without a bound the window kept the transcript of every conversation opened
 * since it started: a few days of long agent sessions, each tens of megabytes
 * of blocks, is a heap of gigabytes whose collection pauses land under typing.
 * The projection a shown conversation renders adds about as much again as its
 * blocks weigh, which this budget leaves room for.
 */
const WINDOW_MEMORY: ResidencyBudget = { bytes: 64 * 1024 * 1024, recent: 2 }

/**
 * What one conversation keeps of its finished turns, the one being read included. Past it, the turns read longest ago
 * go back to the host and come back as the reader nears them; what's on screen, near it, read in the last minute or
 * still at work always stays. A session that runs for hours stays the size of its last stretch.
 */
export const CONVERSATION_MEMORY = 24 * 1024 * 1024
/** The newest turns a conversation no pane reads keeps whatever it weighs: what opening it paints first. */
const UNREAD_TAIL_TURNS = 3
/** How often a conversation under the window's budget is looked at for turns past its own. */
const TRIM_MS = 5_000

/** Conversations whose transcript something on screen or in flight still reads. */
function inUse(): Set<string> {
  const keys = new Set<string>()
  for (const source of transcriptReaders.heldSources()) if (source.startsWith("live:")) keys.add(source.slice(5))
  for (const pane of viewerStore.get().panes) {
    const tab = pane.session ? tabFor(pane.session) : undefined
    if (tab?.kind === "session" && tab.presence) keys.add(tab.presence.key)
  }
  for (const conversation of Object.values(acpStore.get().conversations))
    if (
      conversation.kind === "starting" ||
      conversation.session.status === "running" ||
      conversation.session.status === "starting" ||
      conversation.permission ||
      conversation.sending ||
      conversation.pendingPrompts?.length
    )
      keys.add(conversation.key)
  return keys
}


/** Reconsider residency when content, activity, or the visible panes change. */
export function watchLiveResidency(budget = WINDOW_MEMORY, conversationBytes = CONVERSATION_MEMORY): () => void {
  /** In what order each conversation was last on screen; the one shown now is pinned instead. */
  const shownAt = new Map<string, number>()
  /** When each conversation past its own share was last looked at for turns to release. */
  const trimmedAt = new Map<string, number>()
  const weights = new ContentWeights()
  let shown = 0
  let active = acpStore.get().activeKey
  let scheduled = false
  let stopped = false
  const sweep = () => {
    scheduled = false
    if (stopped) return
    sweepThreadResidency()
    const pinned = inUse()
    if (active) pinned.add(active)
    const candidates = []
    // Each conversation is weighed once a sweep: the plan and what stays after it read the same weights, where a
    // second walk of every block of every conversation followed each streamed batch.
    const weighed = new Map<string, number>()
    for (const conversation of Object.values(acpStore.get().conversations)) {
      if (!conversation.hydrated) continue
      const weight = weights.of(conversation)
      weighed.set(conversation.key, weight)
      candidates.push({ id: conversation.key, usedAt: shownAt.get(conversation.key) ?? 0, weight, pinned: pinned.has(conversation.key) })
    }
    const evicted = new Set(residencyPlan(candidates, budget).evict)
    for (const key of evicted) unloadLive(key)
    // Whole inactive conversations go first. If their removal was insufficient, or one conversation holds more than
    // its own share, release finished cold turns inside the conversations the panes still read.
    const now = Date.now()
    const held = new Map<string, number>()
    for (const conversation of Object.values(acpStore.get().conversations)) {
      if (!conversation.hydrated) continue
      const kept = weighed.get(conversation.key)
      held.set(conversation.key, kept !== undefined && !evicted.has(conversation.key) ? kept : weights.of(conversation))
    }
    let bytes = [...held.values()].reduce((total, weight) => total + weight, 0)
    const over = bytes > budget.bytes
    const heavy = new Set([...held].filter(([key, weight]) =>
      weight > conversationBytes && now - (trimmedAt.get(key) ?? -Infinity) >= TRIM_MS).map(([key]) => key))
    for (const key of heavy) trimmedAt.set(key, now)
    if (over || heavy.size) {
      const cold = []
      for (const conversation of Object.values(acpStore.get().conversations)) {
        if (conversation.kind !== "live" || !conversation.hydrated || !conversation.history?.ranges) continue
        if (!over && !heavy.has(conversation.key)) continue
        const source = liveReadingSource(conversation.key)
        const protectedTurns = transcriptReaders.protected(source)
        if (!protectedTurns) continue
        const projection = conversation.projection ?? projectAcp(conversation)
        const operating = new Set(conversation.requests?.filter(request =>
          ["dispatching", "queued", "held"].includes(request.status)).map(request => `acp-request-${request.id}`))
        const turns = [...historyTurns(projection.exchanges, conversation.blocks, conversation.history.blockStart,
          conversation.base?.entries ?? [], conversation.base?.start ?? 0, promptAuthors(conversation.requests ?? []))]
        // A conversation at work off screen has no pane to say what's read: its newest turns stay, so opening it paints
        // at once, and its in-flight requests and unfinished calls stay below. Its finished turns before them go like
        // any other's. Skipping it whole let a Thread running for hours keep every turn it streamed meanwhile.
        if (!transcriptReaders.sources().has(source))
          for (const turn of turns.slice(-UNREAD_TAIL_TURNS)) protectedTurns.add(turn.id)
        for (const turn of turns) {
          if (protectedTurns.has(turn.id) || operating.has(turn.id) || transcriptReaders.warm(source, turn.id) ||
              conversation.blocks.slice(turn.blocks.start - conversation.history.blockStart, turn.blocks.end - conversation.history.blockStart)
                .some(block => block.type === "tool" && !liveToolFinished(block.status))) continue
          const weight = weights.of({
            blocks: conversation.blocks.slice(turn.blocks.start - conversation.history.blockStart, turn.blocks.end - conversation.history.blockStart),
            base: conversation.base ? { ...conversation.base, entries: conversation.base.entries.slice(
              turn.base.start - conversation.base.start, turn.base.end - conversation.base.start) } : null,
          })
          cold.push({ key: conversation.key, turn, weight, used: transcriptReaders.usedAt(source, turn.id) })
        }
      }
      cold.sort((left, right) => left.used - right.used || right.weight - left.weight)
      const releases = new Map<string, typeof cold>()
      for (const candidate of cold) {
        const own = held.get(candidate.key) ?? 0
        if (bytes <= budget.bytes && own <= conversationBytes) continue
        const turns = releases.get(candidate.key) ?? []
        turns.push(candidate)
        releases.set(candidate.key, turns)
        const freed = Math.max(0, candidate.weight - 1024)
        bytes -= freed
        held.set(candidate.key, own - freed)
      }
      for (const [key, turns] of releases) {
        const current = acpStore.get().conversations[key]
        if (current?.kind !== "live" || !current.history) continue
        const ranges = turns.map(item => item.turn)
        const blocks = releaseEntries(current.blocks, current.history.blockStart, ranges, "blocks")
        const base = current.base ? { ...current.base, entries: releaseEntries(current.base.entries, current.base.start, ranges, "base") } : current.base
        const next = { ...current, blocks, base, releasedTurns: [...(current.releasedTurns ?? []), ...turns.map(item => item.turn)] }
        // What it last drew (`behind`) is of the turns just let go: kept, it held every one of them still.
        replaceAcpConversation(key, { ...next, projection: projectAcp(next), behind: undefined })
      }
    }
    for (const key of shownAt.keys()) if (!acpStore.get().conversations[key]) shownAt.delete(key)
    for (const key of trimmedAt.keys()) if (!acpStore.get().conversations[key]?.hydrated) trimmedAt.delete(key)
  }
  const settle = () => {
    const next = acpStore.get().activeKey
    if (next !== active) {
      if (active) shownAt.set(active, ++shown)
      active = next
    }
    if (scheduled) return
    scheduled = true
    // When the window next has nothing to do, so a switch never pays for unloading.
    whenIdle(sweep, { timeout: 2_000 })
  }
  const unsubscribe = acpStore.subscribe(settle)
  const unsubscribePanes = viewerStore.subscribe(settle)
  const unsubscribeReaders = transcriptReaders.subscribe(settle)
  const unsubscribeHistory = subscribeThreadCache(settle)
  settle()
  return () => {
    stopped = true
    unsubscribe()
    unsubscribePanes()
    unsubscribeReaders()
    unsubscribeHistory()
  }
}
