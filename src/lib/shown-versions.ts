import type { Exchange } from "@/lib/exchanges"

/** One `show` of a name: the turn and call that showed it, and which version it is. */
export interface ShownVersion {
  exchangeId: string
  call: string
  version: number
}

/** Each name `show` was given in a transcript, its shows oldest first. */
export type ShownVersions = ReadonlyMap<string, readonly ShownVersion[]>

/** What a settled turn showed by name, read once: a stream reads its transcript again every batch. */
const shownBy = new WeakMap<Exchange, readonly { name: string; call: string; version?: number }[]>()

function namedShows(exchange: Exchange): readonly { name: string; call: string; version?: number }[] {
  let found = shownBy.get(exchange)
  if (found) return found
  const shows = new Map<string, { name: string; call: string; version?: number }>()
  for (const message of exchange.response)
    for (const block of message.blocks) {
      if (block.type !== "toolResult" || !block.media) continue
      for (const candidate of block.media)
        if (candidate.evidence === "shown" && candidate.name && !shows.has(candidate.callId))
          shows.set(candidate.callId, { name: candidate.name, call: candidate.callId, ...candidate.version !== undefined && { version: candidate.version } })
    }
  found = [...shows.values()]
  shownBy.set(exchange, found)
  return found
}

/**
 * Every name `show` versioned in the transcript, with its shows in order. A show's version is the one the host stated
 * (`MediaReport.version`, counted by the Thread); a harness that kept no `_meta` leaves it to its place among the
 * name's shows here.
 */
export function shownVersions(exchanges: readonly Exchange[]): ShownVersions {
  const versions = new Map<string, ShownVersion[]>()
  for (const exchange of exchanges)
    for (const show of namedShows(exchange)) {
      const shows = versions.get(show.name) ?? []
      shows.push({ exchangeId: exchange.id, call: show.call, version: show.version ?? (shows.at(-1)?.version ?? 0) + 1 })
      versions.set(show.name, shows)
    }
  return versions
}

/** A show's version, and the newest of its name when that's a later one. */
export function versionOf(versions: ShownVersions, name: string, call: string): { version: number; newer?: ShownVersion } | undefined {
  const shows = versions.get(name)
  const at = shows?.findIndex((show) => show.call === call) ?? -1
  if (!shows || at < 0) return undefined
  const newest = shows.at(-1)!
  return { version: shows[at]!.version, ...at < shows.length - 1 && newest.version !== shows[at]!.version && { newer: newest } }
}
