import type { CrashReport } from "@mako/host/contracts/crash-report"
import type { ProviderResidencySnapshot } from "@mako/host/contracts/provider-residency"
import type { AgentsDiagnostics } from "@mako/host/contracts/agents"
import type { NativeRoutingReading } from "@mako/host/contracts/native-routing"
import type { SessionReaderHistory } from "@mako/host/contracts/session-reader"
import type { SyncReadings } from "@mako/host/contracts/sync-readings"
import type { SyncAreasReading } from "@mako/host/contracts/sync-areas"
import type { MakoFootprint } from "@mako/host/contracts/mako-footprint"
import type { ContinueReading } from "@mako/host/contracts/cloud-continues"
import type { UnreadReport } from "@mako/host/contracts/unread-records"
import { getMako, hasBridge } from "@/lib/bridge"

export const diagnostics = {
  /** Whether this window has a desktop to report to: the failure watcher asks before the state layer has loaded. */
  available(): boolean {
    return hasBridge()
  },

  list(): Promise<CrashReport[]> {
    return getMako().crashes()
  },

  directory(): Promise<string> {
    return getMako().crashesDir()
  },

  hostLogPath(): Promise<string> {
    return getMako().hostLogPath()
  },

  /** Each time the reader behind the session list stopped or started, and where it logs. */
  sessionReader(): Promise<SessionReaderHistory> {
    return getMako().sessionReaderHistory()
  },

  providerResidency(): Promise<ProviderResidencySnapshot> {
    return getMako().providerResidency()
  },

  /** The Threads other Threads started on this host, and each tree against its budgets. */
  agents(): Promise<AgentsDiagnostics | null> {
    return getMako().agentsDiagnostics()
  },

  /** Where each harness stands on an Apex's native spawns. */
  nativeRouting(): Promise<NativeRoutingReading[]> {
    return getMako().nativeRouting()
  },

  /** How this Mac follows its other devices' work, and how long it takes to arrive. */
  syncReadings(): Promise<SyncReadings> {
    return getMako().syncReadings()
  },

  /** Each sync area's last outcome, from the host's registry. */
  syncAreas(): Promise<SyncAreasReading> {
    return getMako().syncAreas()
  },

  /** Reads the account's list again now, when nothing else will (a "read-again" fix); resolves as that read ends. */
  threadListReadAgain(): Promise<void> {
    return getMako().threadListReadAgain()
  },

  /** What Mako's own processes and file watching cost this Mac now. */
  footprint(): Promise<MakoFootprint> {
    return getMako().makoFootprint()
  },

  /** Each Continue in the cloud this Mac pressed or its account's list says, the latest first. */
  continueReadings(): Promise<ContinueReading[]> {
    return getMako().continueReadings()
  },

  /** Records Mako couldn't read, saved and live, by harness version. */
  unreadRecords(): Promise<UnreadReport> {
    return getMako().unreadRecords()
  },

  clear(): Promise<void> {
    return getMako().clearCrashes()
  },

  report(
    kind: "renderer-error" | "renderer-rejection",
    payload: { message: string; stack?: string; source?: string }
  ): Promise<void> {
    return getMako().reportCrash(kind, payload)
  },
}
