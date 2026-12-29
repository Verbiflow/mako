import type { DonePreview } from "@mako/host/contracts/done-preview"
import { getMako } from "@/lib/bridge"
import { preferenceScope, type PreferenceScope } from "./preference"

type Read = Promise<DonePreview[]>
const pending = new WeakMap<PreferenceScope, Map<string, Read>>()

/** Reopening a review may share a walk. A receipt read must start after the corresponding approval. */
export async function tidyPreview(threads: string[], after = 0) {
  const scope = preferenceScope.get()
  const reads = pending.get(scope) ?? new Map<string, Read>()
  pending.set(scope, reads)
  const unique = [...new Set(threads)]
  const result = new Map<string, DonePreview>()
  for (let start = 0; start < unique.length; start += 50) {
    const batch = unique.slice(start, start + 50)
    const shared = new Set<Read>()
    const missing: string[] = []
    for (const thread of batch) {
      const read = reads.get(`${after}/${thread}`)
      if (read) shared.add(read)
      else missing.push(thread)
    }
    if (missing.length) {
      const read = getMako().previewDone(missing).finally(() => {
        for (const thread of missing) reads.delete(`${after}/${thread}`)
      })
      for (const thread of missing) reads.set(`${after}/${thread}`, read)
      shared.add(read)
    }
    const groups = await Promise.all(shared)
    if (scope !== preferenceScope.get()) return new Map<string, DonePreview>()
    for (const group of groups) {
      for (const row of group) if (batch.includes(row.thread)) result.set(row.thread, row)
    }
  }
  return result
}
