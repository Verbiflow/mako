import { z } from "zod"

export const SnapshotBudgetSettingsSchema = z.lazy(() => z.object({
  mode: z.enum(["preview", "evict"]),
  maxBytes: z.number().int().min(1024 ** 2).max(1024 ** 5),
}).strict())
export type SnapshotBudgetSettings = z.infer<typeof SnapshotBudgetSettingsSchema>
/**
 * What the conversations' journals say of their rewind points, each a checkpoint or a project's group of them. A
 * journal, with every request that names a point, stays on this device wherever its conversation goes on.
 */
export interface SnapshotSettlement {
  /** Whether the journals could be listed: without that nothing is evicted. */
  valid: boolean
  /** Each point a turn names, with when the newest turn naming it went. */
  named: ReadonlyMap<string, number>
  /** The points a conversation still needs: an unsettled request's, and the last turn's of one at work or waiting. */
  held: ReadonlySet<string>
  /** The folders of conversations whose journal couldn't be read: which points are theirs isn't known. */
  unread: readonly string[]
  /** The conversations whose journals were read, by id, with whether each names a point. */
  read: ReadonlyMap<string, boolean>
  /** Whether every journal there was read: only then is a point none of them names one that no turn does. */
  complete: boolean
}
export interface SnapshotBudgetEntry {
  id: string
  scope: string
  createdAt: number
  bytes: number
  eligible: boolean
  reason: string
  selected: boolean
  removed?: boolean
}
export interface SnapshotBudgetReport {
  settings: SnapshotBudgetSettings
  at: number
  payloadBytes: number
  selectedBytes: number
  untrackedBytes: number
  inventoryKnown: boolean
  remainingBytes: number
  entries: SnapshotBudgetEntry[]
}
