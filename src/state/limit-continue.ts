import { useEffect, useState } from "react"
import type { LimitPlace } from "@mako/host/contracts/agents"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { editQueuedPrompt } from "@/state/acp-queue"
import { continueAt, limitPlaces } from "@/state/limit-moves"
import { shallowEqual } from "@/state/store"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { usageKey, useAccounts } from "@/state/accounts"
import { useThreadAccount } from "@/state/thread-account"
import { usageWindowName } from "@/lib/usage-window"
import type { AccountUsage } from "@/lib/types"

/**
 * A Thread a usage limit holds, as its one line above the composer says it (`docs/multiple-accounts.md`): what's out
 * and until when, the places a click takes it to (another account first), and the person's own time for it. Mako moves
 * nothing by itself; the message goes at the reset, or where and when the person says.
 */
export interface LimitLine {
  harness: string
  /** The account that's out, as the person names it ("personal"); absent where the harness lists none. */
  from?: string
  /** When it goes next: the limit's reset, a try with none known, or the person's own time. */
  at: number
  /** The limit named its reset (`until`); without one, `at` is a try ("checking again at"). */
  until?: number
  /** The limit it hit, where the account's reading says which: "5-hour limit", "weekly limit", "weekly Opus limit". */
  window?: string
  /** Only a short throttle: it goes again by itself within minutes, and the line stays quiet. */
  throttle: boolean
  /** Every place a click takes it, best first; another account of the harness leads where there is one. */
  places: readonly LimitPlace[]
  busy: boolean
  continueAt(place: string): void
  /** Waits until `at` instead (never before the reset). */
  waitUntil(at: number): void
  /** One attempt now, as Resume sends a held message. */
  tryNow(): void
}

/** The line's state for the Thread in view; null while nothing waits on a limit. */
export function useLimitLine(): LimitLine | null {
  const held = useAcp(state => {
    const live = activeLiveAcp(state)
    const wait = live && !live.copy ? usageLimitWait(live.requests ?? []) : undefined
    return live && wait ? { key: live.key, harness: live.harness, request: wait.request, at: wait.at, until: wait.until, throttle: wait.throttle } : null
  }, shallowEqual)
  const key = held?.key
  const { account } = useThreadAccount(held?.harness ?? "")
  const window = useAccounts((state) => account ? spentWindow(state.usage[usageKey(account.harness, account.name)], held?.until) : undefined)
  const waiting = held ? `${held.request.id}:${held.at}` : undefined
  const [found, setFound] = useState<{ key: string; waiting: string; from?: string; until?: number; places: readonly LimitPlace[] }>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!key || waiting === undefined) return
    let current = true
    void limitPlaces(key).then(places => {
      if (current) setFound({ key, waiting, places: places?.places ?? [], ...(places?.from && { from: places.from }), ...(places?.until !== undefined && { until: places.until }) })
    })
    return () => { current = false }
  }, [key, waiting])
  if (!held) return null
  const known = found?.key === held.key && found.waiting === waiting ? found : undefined
  const run = (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    void work().finally(() => setBusy(false))
  }
  const target = { kind: "live" as const, id: held.key }
  const until = held.until ?? known?.until
  return {
    harness: held.harness,
    ...(known?.from && { from: known.from }),
    at: held.at,
    ...(until !== undefined && { until }),
    ...(window && !held.throttle && { window }),
    throttle: held.throttle,
    places: known?.places ?? [],
    busy,
    continueAt: (place) => run(async () => { await continueAt(held.key, place) }),
    waitUntil: (at) => run(() => editQueuedPrompt(target, held.request, { kind: "at", at }).catch(() => undefined)),
    tryNow: () => run(() => editQueuedPrompt(target, held.request, { kind: "resume" }).catch(() => undefined)),
  }
}

/**
 * The account's window that's spent, as a line names it ("5-hour limit", "weekly limit"): the one whose reset is the
 * wait's, else the one that frees it last. None where the reading names no spent window, or only one model's.
 */
function spentWindow(usage: AccountUsage | undefined, until: number | undefined): string | undefined {
  if (usage?.status !== "ok") return undefined
  const spent = usage.windows.filter((window) => window.usedPercent >= 100 && window.scope === undefined)
  const window = spent.find((each) => until !== undefined && each.resetsAt !== null && Math.abs(each.resetsAt - until) < 60_000)
    ?? spent.toSorted((left, right) => (right.resetsAt ?? 0) - (left.resetsAt ?? 0))[0]
  return window && usageWindowName(window).replace(/^\S/, (first) => first.toLowerCase())
}
