/**
 * How each sync area of this device stands, in one place (`mako:sync-areas`, Settings › Diagnostics › Sync): when it
 * last did its work, what waits, and what fails and why. Each area reports through the registry
 * (`@mako/host/base/sync-areas`), which writes the outcome's log line in the same call (`docs/tracing.md`).
 */

/**
 * The one action that fixes a failing area, where it doesn't fix itself. `update`: another build reads what this one
 * can't. `read-again`: nothing will read it again but a change, or the person now.
 */
export type SyncAreaFix = "update" | "read-again"

/** Where an area stands now, from its latest outcome: what a person reads first. */
type SyncAreaState = "ok" | "pending" | "held" | "failing" | "idle"

export type SyncAreaReading = {
  /** The area's id, the scope its log lines carry: `quiet-sessions`, `settings-sync`. */
  area: string
  /** What the person knows it by: "Session history", "Settings". */
  label: string
  state: SyncAreaState
  /** When it last did its work (`ok`), in ms since the epoch. */
  lastOkAt?: number
  /** When it last tried, whatever came of it. */
  lastAt?: number
  /** Its latest operation and outcome, as its log line says them. */
  last?: { op: string; outcome: string; reason?: string }
  /** How many things wait to go, as it last said. */
  pending?: number
  /**
   * Since when it fails, how many times in a row, and why (a slug, and the error's scrubbed words). `said`: what that
   * means in the area's own words, shown in place of them. `fix`: the one action that fixes it, where it doesn't fix
   * itself: `update`, a newer Mako.
   */
  failing?: { since: number; count: number; reason?: string; error?: string; said?: string; fix?: SyncAreaFix }
  /** What it waits on before it can go on (`held`). */
  held?: { reason: string; since: number }
  /** A few numbers it chose to show: rows sent, bytes, devices. */
  facts?: Record<string, number | string | boolean>
  /** Where it stands in its own words, said in place of "up to date" or "working": "In the account: 40 of 52 Threads". */
  said?: string
}

export type SyncAreasReading = { at: number; areas: SyncAreaReading[] }

const span = (ms: number) => ms < 60_000 ? "under a minute" : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`
const ago = (ms: number) => ms < 60_000 ? "just now" : `${span(ms)} ago`

/** One area in a line for Diagnostics: where it stands, when it last did its work, and what fails or waits, and why. */
export function describeSyncArea(area: SyncAreaReading, now: number): string {
  const last = area.lastOkAt === undefined ? "hasn't done its work since Mako started" : `last done ${ago(now - area.lastOkAt)}`
  const pending = area.pending ? `${area.pending} waiting` : undefined
  if (area.state === "failing" && area.failing) {
    const why = area.failing.said ?? [area.failing.reason, area.failing.error].filter(Boolean).join(": ")
    return [`failing for ${span(now - area.failing.since)}${area.failing.count > 1 ? ` (${area.failing.count} times)` : ""}${why ? `: ${why}` : ""}`, last, pending].filter(Boolean).join(" · ")
  }
  if (area.state === "held" && area.held) return [`waiting on ${area.held.reason} for ${span(now - area.held.since)}`, last, pending].filter(Boolean).join(" · ")
  if (area.state === "idle") return "nothing reported since Mako started"
  // An area's own line says what waits itself.
  if (area.said) return [area.said, last].join(" · ")
  return [area.state === "pending" ? "working" : "up to date", last, pending].filter(Boolean).join(" · ")
}
