import type { ThreadRef } from "@/lib/types"
import type { AcpPresence } from "@/state/acp-presence"
import { rowThread } from "@/state/thread-groups"

/** Resolve pins after filtering and folding. A Thread's visible row can change as Sessions arrive. */
export function pinnedRowKeys(
  refs: readonly ThreadRef[],
  live: readonly AcpPresence[],
  threadOf: Readonly<Record<string, string>>,
  pins: readonly string[],
  local: string[],
): string[] {
  if (!pins.length) return local
  const wanted = new Set(pins)
  const keys = new Map<string, string>()
  for (const row of refs) {
    const thread = rowThread(row, threadOf)
    if (thread && wanted.has(thread)) keys.set(thread, row.path)
  }
  for (const row of live) {
    const thread = rowThread(row, threadOf)
    if (thread && wanted.has(thread) && !keys.has(thread)) keys.set(thread, row.key)
  }
  return [...new Set([...pins.flatMap((thread) => keys.get(thread) ?? []), ...local])]
}
