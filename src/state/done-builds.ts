import { personMayFree, type DoneBuildHeld, type DoneBuildsPass, type DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * What Done Threads' build output came to (`contracts/done-builds.ts`): each Thread's freed bytes, for the rail's
 * "N done" line, and what's still held and why, for Settings › Maintenance. Every window hears each pass as
 * `done-builds`.
 */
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

/** The person's Remove: what's held only for a reason they may waive goes, a working Thread's stays. */
export async function freeDoneBuilds(): Promise<DoneBuildsPass | null> {
  if (!hasBridge()) return null
  const pass = await getMako().freeDoneBuilds()
  applyDoneBuilds(pass.report)
  return pass
}

/** What the person's Remove would take now. */
export function removableHeld(report: DoneBuildsReport | null): DoneBuildHeld[] {
  return report?.held.filter((held) => personMayFree(held.hold)) ?? []
}

/** What the Threads in `threads` freed between them. */
export function freedBy(report: DoneBuildsReport | null, threads: ReadonlySet<string>): number {
  return report?.freed.reduce((sum, entry) => sum + (threads.has(entry.thread) ? entry.bytes : 0), 0) ?? 0
}
