import { toast } from "sonner"
import { z } from "zod"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { preferenceScope } from "@/state/preference"
import { createHook, createStore } from "@/state/store"

export const QUIET_WEEK = 7 * 24 * 3600_000

// A choice belongs to the activity the person saw. Zero folds it now. Showing a Thread again gives even an
// automatically folded Thread a fresh week in the list, without changing its age or order.
const choice = z.object({ activity: z.number(), showUntil: z.number() })
export type Choice = z.infer<typeof choice>
type Choices = ReadonlyMap<string, Choice>

export function restsInRail(at: number, activity: number, now: number, kept?: Choice): boolean {
  if (!Number.isFinite(activity)) return false
  if (kept?.activity === activity) return kept.showUntil <= now
  return Math.max(at, activity) < now - QUIET_WEEK
}

function storageKey(): string | undefined {
  const { localScope, generation } = preferenceScope.get()
  return generation && localScope ? "mako.rail.settled." + localScope : undefined
}

const MAX_CHOICES = 1000
const saved = z.array(z.tuple([z.string(), choice])).max(MAX_CHOICES)
function readChoices(): Choices {
  const key = storageKey()
  if (key) {
    try {
      const raw = localStorage.getItem(key)
      if (raw) return new Map(saved.parse(JSON.parse(raw)))
    } catch {
      // A damaged record leaves the automatic rule in charge.
    }
  }
  return new Map()
}

export interface SettleRow {
  key: string
  thread: string
  activity: number
  settled: boolean
}

interface RailRest {
  current?: (row: SettleRow) => boolean
  choices: Choices
  visible: ReadonlyMap<string, SettleRow>
}

export const railRestStore = createStore<RailRest>({ choices: readChoices(), visible: new Map() })
export const useRailRest = createHook(railRestStore)
preferenceScope.subscribe(() => railRestStore.set({ choices: readChoices(), visible: new Map() }))
globalThis.window?.addEventListener?.("storage", event => {
  if (event.key === storageKey()) railRestStore.set({ choices: readChoices() })
})

export function settleCandidate(key: string, thread?: string): SettleRow | undefined {
  const row = thread ? railRestStore.get().visible.get(thread) : undefined
  return row?.key === key ? row : undefined
}

export function offerSettle(visible: RailRest["visible"], current: (row: SettleRow) => boolean): () => void {
  railRestStore.set({ visible, current })
  return () => {
    if (railRestStore.get().visible === visible) railRestStore.set({ visible: new Map(), current: undefined })
  }
}

function save(choices: Map<string, Choice>): void {
  // Bound old choices even if Threads disappear from this desk altogether.
  for (const thread of choices.keys()) {
    if (choices.size <= MAX_CHOICES) break
    choices.delete(thread)
  }
  railRestStore.set({ choices })
  const key = storageKey()
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify([...choices]))
  } catch {
    // Keep the choice in this window when storage is full.
  }
}

export const SETTLE_HINT = "On this device, fold into Settled now or after 7 quiet days. Status and files stay unchanged."
export const SHOW_THREADS_HINT = "On this device, show in Threads for another 7 quiet days. Status and files stay unchanged."

export function pickedForSettle(picked: readonly { settle?: SettleRow }[], visible: RailRest["visible"]): SettleRow[] {
  const rows: SettleRow[] = []
  for (const { settle } of picked) {
    if (!settle) continue
    const row = visible.get(settle.thread)
    if (row?.key === settle.key && row.activity === settle.activity && row.settled === settle.settled) rows.push(row)
  }
  const open = rows.filter(row => !row.settled)
  return (open.length ? open : rows).slice(0, MAX_CHOICES)
}

export function settleRows(rows: readonly SettleRow[]): void {
  const scope = preferenceScope.get()
  const { choices, visible, current } = railRestStore.get()
  const next = new Map(choices)
  const changed = new Map<string, Choice>()
  const showUntil = Date.now() + QUIET_WEEK
  for (const row of rows) {
    if (changed.size === MAX_CHOICES) break
    if (visible.get(row.thread) !== row || changed.has(row.thread) || !current?.(row)) continue
    const value = { activity: row.activity, showUntil: row.settled ? showUntil : 0 }
    next.delete(row.thread)
    next.set(row.thread, value)
    changed.set(row.thread, value)
  }
  if (!changed.size) return
  save(next)
  const count = changed.size
  const threads = `${count} Thread${count === 1 ? "" : "s"}`
  toast(rows[0]?.settled ? `${threads} back in the list` : `${threads} folded into Settled`, {
    duration: ACTION_TOAST_MS,
    action: {
      label: "Undo",
      onClick: () => {
        if (scope !== preferenceScope.get()) return
        const restored = new Map(railRestStore.get().choices)
        for (const [thread, value] of changed) {
          if (restored.get(thread) !== value) continue
          const prior = choices.get(thread)
          if (prior) restored.set(thread, prior)
          else restored.delete(thread)
        }
        save(restored)
      },
    },
  })
}
