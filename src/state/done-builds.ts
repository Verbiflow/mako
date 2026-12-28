import type { DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/** Older builds recorded savings for the rail. */
export interface DoneBuildsState {
  report: DoneBuildsReport | null
}

export const doneBuildsStore = createStore<DoneBuildsState>({ report: null })
export const useDoneBuilds = createHook(doneBuildsStore)

export function applyDoneBuilds(report: DoneBuildsReport): void {
  doneBuildsStore.set({ report })
}

export async function loadDoneBuilds(): Promise<void> {
  if (!hasBridge()) return
  applyDoneBuilds(await getMako().doneBuilds())
}

/** What the Threads in `threads` freed between them. */
export function freedBy(report: DoneBuildsReport | null, threads: ReadonlySet<string>): number {
  return report?.freed.reduce((sum, entry) => sum + (threads.has(entry.thread) ? entry.bytes : 0), 0) ?? 0
}
