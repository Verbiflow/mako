import type { UsageWindow } from "@/lib/types"
import { usageWindowName } from "@/lib/usage-window"
import { meterTone, type MeterTone } from "@/lib/meter-left"
import { meterReading, type MeterReading } from "@/lib/usage-meter"
import { paceOf, type UsagePace } from "@/lib/usage-pace"

/*
 * A harness's accounts read together, one window at a time: how much of the harness's room is left across every account
 * it can run on, what the next reset gives back and when. Settings › Usage and the phone draw it (`PoolMeter`) from
 * what they already hold: the desk from its accounts' readings, the phone from each account's latest digest
 * (`latestLimits`). It reads; it never picks an account. The one switch is the person's ("Continue on …").
 */

/** One account as the pool reads it. */
export interface PoolAccount {
  /** Stable across readings: the account's key. */
  key: string
  /** As the person knows it: "work@example.com". */
  label: string
  plan?: string
  /** Every window its last good reading holds; none for an account with no reading to pool. */
  windows: readonly UsageWindow[]
  /** When that reading was taken, for its age. */
  readAt?: number
  /** Mako runs new work on it now. */
  active?: boolean
}

/** One account's part of a pooled window. */
export interface PoolSegment {
  account: PoolAccount
  /** The window as read. */
  window: UsageWindow
  /** As its meter reads it, held at nothing while another window of its own is out (`heldUntil`). */
  reading: MeterReading
  /**
   * Its share of the pool, 0 to 1: even, one account one share. No harness says how big a plan is beside its others
   * (Claude reads "max" for its 5x and 20x plans alike), and a guessed size would misstate the pool.
   */
  share: number
  /** What its next reset gives back, in percent of its own window. */
  restores: number
  /** When that is: its own reset, or the reset of the window holding it. */
  restoresAt: number | null
  /** Out because another of its windows is (its weekly, say), until that window resets. */
  held?: UsageWindow
}

/** One window, pooled across a harness's accounts. */
export interface PoolWindow {
  /** The window's kind: its length and the models it's scoped to. */
  key: string
  /** "5-hour limit", "Weekly Opus limit". */
  name: string
  window: UsageWindow
  /** In the order the accounts were given, the same in every window. */
  segments: PoolSegment[]
  /** Left across the pool, 0 to 100, whole. */
  left: number
  out: boolean
  tone: MeterTone
  /** Where use stands against the windows' time, weighed like the room. */
  pace?: UsagePace
  /** Where an even pace would leave the pool's bar. */
  paceAt?: number
  /** The soonest reset that gives anything back: when, and how much of the pool. */
  next?: { at: number; restores: number; segment: PoolSegment }
}

export function windowKey(window: Pick<UsageWindow, "windowMinutes" | "scope">): string {
  return `${window.windowMinutes}:${window.scope ?? ""}`
}

/**
 * The window that holds `window` at nothing: another of the account's own, not scoped to some models, that's out with
 * its reset still ahead, freeing last. A model's own window that's out holds only that model.
 */
function holder(window: UsageWindow, windows: readonly UsageWindow[], now: number): UsageWindow | undefined {
  let held: UsageWindow | undefined
  for (const other of windows) {
    if (other === window || other.scope !== undefined || other.usedPercent < 100) continue
    if (other.resetsAt !== null && other.resetsAt <= now) continue
    if (!held || (other.resetsAt ?? Infinity) > (held.resetsAt ?? Infinity)) held = other
  }
  return held
}

function segmentOf(account: PoolAccount, window: UsageWindow, now: number): Omit<PoolSegment, "share"> {
  const own = meterReading(window, now)
  const held = own.out ? undefined : holder(window, account.windows, now)
  if (!held) return { account, window, reading: own, restores: 100 - own.left, restoresAt: own.refilled ? null : own.resetsAt }
  // Held by a spent window: nothing left until it resets. By then this window has reset too, and gives everything back,
  // or it hasn't, and gives back the room it had.
  const freed = held.resetsAt
  const restores = freed !== null && own.resetsAt !== null && own.resetsAt <= freed ? 100 : own.left
  return {
    account,
    window,
    reading: { left: 0, out: true, refilled: false, tone: meterTone(0), resetsAt: freed },
    restores,
    restoresAt: freed,
    held,
  }
}

/** Shortest window first; a model's own after the window it narrows, as each account lists them (`orderWindows`). */
function byLength(a: UsageWindow, b: UsageWindow): number {
  return a.windowMinutes - b.windowMinutes || Number(a.scope !== undefined) - Number(b.scope !== undefined) || (a.scope ?? "").localeCompare(b.scope ?? "")
}

/** Every window the accounts read, pooled, shortest first. An account without a window of that kind isn't in its pool. */
export function poolWindows(accounts: readonly PoolAccount[], now: number): PoolWindow[] {
  const kinds = new Map<string, UsageWindow>()
  for (const account of accounts)
    for (const window of account.windows) if (!kinds.has(windowKey(window))) kinds.set(windowKey(window), window)
  return [...kinds.entries()]
    .sort(([, a], [, b]) => byLength(a, b))
    .map(([key, kind]) => {
      const members = accounts.flatMap((account) => {
        const window = account.windows.find((each) => windowKey(each) === key)
        return window ? [segmentOf(account, window, now)] : []
      })
      const segments: PoolSegment[] = members.map((member) => ({ ...member, share: 1 / members.length }))
      const leftExact = segments.reduce((sum, segment) => sum + segment.reading.left * segment.share, 0)
      const out = segments.every((segment) => segment.reading.out)
      const left = out ? 0 : Math.max(1, Math.round(leftExact))
      // The pace of the pool: its spend against the windows' time, each weighed as its room is. Only windows with a
      // clock count; a held one has none of its own.
      const timed = segments.filter((segment) => segment.reading.pace !== undefined)
      const timedShare = timed.reduce((sum, segment) => sum + segment.share, 0)
      const pace = timed.length && timedShare > 0
        ? paceOf(
          timed.reduce((sum, segment) => sum + (100 - segment.reading.left) * segment.share, 0) / timedShare,
          timed.reduce((sum, segment) => sum + segment.reading.pace!.elapsed * segment.share, 0) / timedShare
        )
        : undefined
      const next = segments
        .filter((segment) => segment.restoresAt !== null && segment.restoresAt > now && segment.restores > 0)
        .sort((a, b) => a.restoresAt! - b.restoresAt!)[0]
      return {
        key,
        name: usageWindowName(kind),
        window: kind,
        segments,
        left,
        out,
        tone: meterTone(left),
        ...(pace && { pace, paceAt: 1 - pace.elapsed }),
        ...(next && { next: { at: next.restoresAt!, restores: Math.max(1, Math.round(next.restores * next.share)), segment: next } }),
      }
    })
}

/**
 * A span ahead, as the refill line says it: "57m", "2h 13m", "3d 11h". Whole minutes, two units at most: what a glance
 * needs of when.
 */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`
}

/** "+20% in 2h 13m": what the pool's next reset gives back, and when. Nothing when no reset ahead gives anything back. */
export function refillWords(pool: Pick<PoolWindow, "next">, now: number): string | null {
  return pool.next ? `+${pool.next.restores}% in ${spanWords(pool.next.at - now)}` : null
}

/**
 * What a segment names its account by under a narrow bar: the part of an email before the "@" when that's still
 * unique in the pool, else all of it.
 */
export function shortLabel(account: PoolAccount, peers: readonly PoolAccount[]): string {
  const local = (label: string) => (label.includes("@") ? label.slice(0, label.indexOf("@")) : label)
  const short = local(account.label)
  return peers.some((peer) => peer.key !== account.key && local(peer.label) === short) ? account.label : short
}
