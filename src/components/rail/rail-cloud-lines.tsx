import { useEffect } from "react"
import { chunk } from "@/lib/code-chunk"
import { cloudTurnOn, useCloudTurnOn } from "@/state/cloud-turn-on"
import { syncStatus, useSyncStatus } from "@/state/sync-status"

/**
 * The rail's sync and cloud lines are drawn by Settings' own sections (`sync-section.tsx`, `cloud-turn-on.tsx`), which
 * the first paint never needs: no status is read until the host answers, and most of the time there's nothing to say.
 * The rail reads the status here and reads a section's code only when its line has something to say; Settings reads
 * the same code on idle after the first paint (`app-shell.tsx`).
 */
const syncLineCode = chunk(() => import("@/components/settings/sync-section"))
const turnOnLineCode = chunk(() => import("@/components/settings/cloud-turn-on"))

/** How often the rail reads the sync status: the host keeps it, so a read costs nothing but the call. */
const RAIL_READ_EVERY_MS = 10_000

/** Sessions this Mac couldn't sync, or a cloud it can't reach (`SyncRailLine`). */
export function SyncLine() {
  useEffect(() => syncStatus.watch(RAIL_READ_EVERY_MS), [])
  const says = useSyncStatus(({ status }) => Boolean(status && "tiers" in status && (status.failures.length > 0 || status.unreachableSince !== undefined)))
  const code = syncLineCode.use()
  if (!says) return null
  if (!code) {
    void syncLineCode.read().catch(() => undefined)
    return null
  }
  return <code.SyncRailLine />
}

/** The cloud getting ready, until its first Thread runs (`TurnOnRailLine`). */
export function TurnOnLine() {
  useEffect(() => cloudTurnOn.load(), [])
  const says = useCloudTurnOn(({ turnOn }) => turnOn?.phase === "turning-on" || turnOn?.phase === "ready")
  const code = turnOnLineCode.use()
  if (!says) return null
  if (!code) {
    void turnOnLineCode.read().catch(() => undefined)
    return null
  }
  return <code.TurnOnRailLine />
}
