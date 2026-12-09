import type { MessageOrigin, OriginEntry } from "@/lib/types"

/** An entry with the bytes it names: the session whose record files those are, and the live conversation that holds it. */
export interface Recorded { path?: string; live?: string; entry: OriginEntry }

/** The entries of `origins` that "Original" can open: a live conversation's, a stream-only record's, or a saved session's. */
export function recorded(origins: readonly (MessageOrigin | undefined)[], live: string | undefined): Recorded[] {
  return origins.flatMap((origin) => origin?.entries.flatMap((entry): Recorded[] => {
    const inLive = live !== undefined && entry.at !== undefined && Boolean(entry.record || entry.stream)
    // A record known only by the stream line it came in (a live record no decoder read, in Settings › Diagnostics) is read from the stream.
    const streamOnly = !inLive && !origin.path && entry.at === undefined && entry.stream !== undefined
    if (!inLive && !streamOnly && !(origin.path && entry.id && entry.record)) return []
    return [{ ...origin.path && { path: origin.path }, ...inLive && { live }, entry }]
  }) ?? [])
}

/** The file an entry's record names, as `recordFilePath` resolves it: its session's own (the path before `#`), or one beside it. */
export function recordFile({ path, entry }: Recorded): string | undefined {
  if (!path || !entry.record) return undefined
  const own = path.split("#")[0]!
  const file = entry.record.file
  if (!file) return own
  return file.startsWith("/") ? file : `${own.slice(0, own.lastIndexOf("/") + 1)}${file}`
}
