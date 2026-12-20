import { useEffect, useState } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { createHook, createStore } from "@/state/store"
import type { WebFinAsk } from "./inbox"
import type { WebThread } from "./threads"

/**
 * Asks the person put aside without answering, and asks gone old on their own. Needs you is for what a thumb can settle
 * now; an ask that's days old, or one the person has decided isn't for now, clogs it and keeps the Inbox's count up.
 *
 * Dismissing isn't answering. The agent still waits: the ask stays in its Thread, where the dock answers it, and its
 * row in the list still says it waits. It only leaves Needs you, the Inbox and their count, on this device, as what's
 * read is kept (`read-state.ts`): the account keeps no per-person marks of an ask. A dismissal is of one ask, so a new
 * ask in the same Thread shows again: a waiting Thread's ask is known by the Thread and the moment it began to wait,
 * a Fin's by its own ask.
 *
 * An ask waiting longer than a day isn't dismissed: it folds out of Needs you into one "Older · n" line under it,
 * still there to answer, and leaves the count.
 */

/** Waiting longer than this, an ask folds into Older and stops counting. */
export const STALE_AFTER_MS = 24 * 60 * 60_000
/** A dismissal is kept this long: by then its ask has been answered, or the Thread has moved on. */
const KEPT_MS = 14 * 24 * 60 * 60_000
/** Past this many, the dismissals made longest ago are forgotten. */
const KEPT = 300

/** By ask: when it was dismissed, ms. */
export type Dismissed = Readonly<Record<string, number>>
const DismissedSchema = z.record(z.string(), z.number())

/** Held under `asks`: the store merges what it's given, so a dismissal taken back must replace the whole record. */
export const dismissedStore = createStore<{ asks: Dismissed }>({ asks: {} })
export const useDismissed = createHook(dismissedStore)

let storageKey: string | undefined

/** Reads what this browser kept for `accountId`: called once as the client starts, before the list paints. */
export function loadDismissed(accountId: string, now = Date.now()): void {
  storageKey = `mako:web:dismissed:${accountId}`
  try {
    const text = localStorage.getItem(storageKey)
    const kept = text ? DismissedSchema.safeParse(JSON.parse(text)).data : undefined
    if (kept) dismissedStore.set({ asks: keptDismissals(kept, now) })
  } catch {
    // Nothing kept: every ask shows.
  }
}

/** What's worth keeping: the last two weeks' dismissals, at most `KEPT`, the newest. */
export function keptDismissals(dismissed: Dismissed, now: number): Dismissed {
  const recent = Object.entries(dismissed).filter(([, at]) => now - at < KEPT_MS)
  return Object.fromEntries(recent.toSorted((left, right) => right[1] - left[1]).slice(0, KEPT))
}

function keep(next: Dismissed): void {
  const kept = keptDismissals(next, Date.now())
  dismissedStore.set({ asks: kept })
  if (!storageKey) return
  try {
    localStorage.setItem(storageKey, JSON.stringify(kept))
  } catch {
    // Storage full: the dismissal lasts this visit.
  }
}

/**
 * When a waiting Thread began to wait: its waiting Session's last move (the Thread's own activity takes in its other
 * Sessions, which may move while this one waits), else the Thread's.
 */
export function waitingSince(thread: Pick<WebThread, "activityAt" | "sessions">): number {
  const session = thread.sessions.find((each) => each.row.state === "waiting")
  const at = session ? Date.parse(session.row.activityAt) : Number.NaN
  return Number.isFinite(at) ? at : thread.activityAt
}

/** The ask a waiting Thread holds: the Thread, and when it began to wait, so its next ask is another. */
export function threadAskKey(thread: Pick<WebThread, "id" | "activityAt" | "sessions">): string {
  return `thread:${thread.id}@${waitingSince(thread)}`
}

/** A Fin's ask: its own key names the ask. */
export function finAskKey(fin: Pick<WebFinAsk, "key">): string {
  return fin.key
}

export function dismissAsks(keys: readonly string[], now = Date.now()): void {
  if (!keys.length) return
  keep({ ...dismissedStore.get().asks, ...Object.fromEntries(keys.map((key) => [key, now])) })
}

export function undismissAsks(keys: readonly string[]): void {
  const drop = new Set(keys)
  keep(Object.fromEntries(Object.entries(dismissedStore.get().asks).filter(([key]) => !drop.has(key))))
}

const UNDO_TOAST = "web-dismiss-undo"

/** Puts asks aside here and says so, with Undo: a dismissal is never a step that can't be taken back. */
export function putAside(keys: readonly string[], said: string): void {
  if (!keys.length) return
  dismissAsks(keys)
  toast(said, { id: UNDO_TOAST, description: "Still in its Thread to answer.", action: { label: "Undo", onClick: () => undismissAsks(keys) }, duration: ACTION_TOAST_MS })
}

/** How often the clock that sorts asks into Older moves: a day's line needs no finer one. */
const ASK_CLOCK_MS = 60_000

/** The clock asks are sorted by, read as the screen mounts and once a minute after. */
export function useAskClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ASK_CLOCK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** What Needs you shows: the asks under a day old and not dismissed, and the older ones folded apart. */
export interface SortedAsks {
  fins: readonly WebFinAsk[]
  waiting: readonly WebThread[]
  older: { fins: readonly WebFinAsk[]; waiting: readonly WebThread[] }
}

/** Sorts the asks into what Needs you shows now, what's folded as older, and (left out) what was dismissed. */
export function sortAsks(input: { fins: readonly WebFinAsk[]; waiting: readonly WebThread[]; dismissed: Dismissed; now: number }): SortedAsks {
  const { dismissed, now } = input
  const fins = input.fins.filter((fin) => dismissed[finAskKey(fin)] === undefined)
  const waiting = input.waiting.filter((thread) => dismissed[threadAskKey(thread)] === undefined)
  const old = (since: number) => now - since > STALE_AFTER_MS
  return {
    fins: fins.filter((fin) => !old(fin.agent.observedAt)),
    waiting: waiting.filter((thread) => !old(waitingSince(thread))),
    older: { fins: fins.filter((fin) => old(fin.agent.observedAt)), waiting: waiting.filter((thread) => old(waitingSince(thread))) },
  }
}
