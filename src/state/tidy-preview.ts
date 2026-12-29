import type { DonePreview } from "@mako/host/contracts/done-preview"
import { getMako } from "@/lib/bridge"
import { preferenceScope } from "./preference"

/** Only read checkout metadata on explicit review. The host caps each call at fifty Threads. */
export async function tidyPreview(threads: string[]) {
  const scope = preferenceScope.get()
  const result = new Map<string, DonePreview>()
  for (let start = 0; start < threads.length; start += 50) {
    if (scope !== preferenceScope.get()) break
    for (const row of await getMako().previewDone(threads.slice(start, start + 50))) result.set(row.thread, row)
  }
  return result
}
