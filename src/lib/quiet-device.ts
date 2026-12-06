import type { QuietWhy } from "@mako/protocol/thread-listing"
import { formatDay } from "@/lib/format"

/**
 * A device the account hasn't heard from, whose Session is read from the copy it keeps there, in one line: the same
 * words on every screen that reads one, the web's strip above the transcript and a Mac window's notice over its
 * composer. "Studio is asleep or offline" · "seen 2h ago", and the copy's age only where the account listed the Session
 * as moving after the copy was written, so the copy misses what it did since: "copy from 3h ago". Without a word of when
 * it was last seen (a call to it refused before the list said it's quiet), the copy's age says what's on screen.
 */
export function quietLine({ name, why, seenAt, copyAt, activityAt, now = Date.now() }: { name: string; why?: QuietWhy; seenAt?: number; copyAt?: number; activityAt?: number; now?: number }): QuietLine {
  const parts: string[] = []
  if (seenAt !== undefined) parts.push(`seen ${ago(seenAt, now)}`)
  if (copyAt !== undefined && (seenAt === undefined || (activityAt !== undefined && copyAt < activityAt))) parts.push(`copy from ${ago(copyAt, now)}`)
  return { title: quietTitle(name, why), fix: quietFix(name, why), ...(parts.length > 0 && { description: parts.join(" · ") }) }
}

/**
 * What a quiet device is, by what it said as it went (`QuietDevice.why`): asleep, Mako closed there, or signed out of
 * Mako. One that said nothing dropped (asleep without saying, off, or its network gone), which only it can tell apart.
 */
export function quietTitle(name: string, why?: QuietWhy): string {
  if (why === "sleep") return `${name} is asleep`
  if (why === "quit") return `Mako is closed on ${name}`
  if (why === "sign-out") return `${name} is signed out of Mako`
  return `${name} ${QUIET_WORDS}`
}

/**
 * The one thing that brings a quiet device back, done on it: open Mako there, sign it in, or wake it by hand. Where
 * another of the account's devices is awake on its network, a surface shows Wake in this line's place
 * (`@/lib/wake-device`). Once it's back, every screen says so by itself.
 */
export function quietFix(name: string, why?: QuietWhy): string {
  if (why === "sleep") return `Wake ${name}: press a key or open its lid. Mako reconnects by itself.`
  if (why === "quit") return `Open Mako on ${name}.`
  if (why === "sign-out") return `Sign in to Mako on ${name} with this account.`
  return `Wake ${name} or check its network; Mako reconnects by itself.`
}

/** A quiet device's line: what it is ("Studio is asleep", "Mako is closed on Studio"), what brings it back, then since when and the copy's age, where said. */
export interface QuietLine {
  title: string
  /** What brings it back (`quietFix`). */
  fix: string
  description?: string
}

/** What a quiet device is, after its name: a line short of room shortens the name, never these. */
export const QUIET_WORDS = "is asleep or offline"

/** "a moment ago", as the diagnosis says it, "12m ago", "3h ago", "2d ago", then the day: never in the future, a clock ahead of this one notwithstanding. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - Math.min(at, now)) / 60_000)
  if (minutes < 1) return "a moment ago"
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d ago`
  return `on ${formatDay(at)}`
}
