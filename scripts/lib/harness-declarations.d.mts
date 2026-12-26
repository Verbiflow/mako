import type * as HarnessList from "@mako/host/harnesses/harness-list"
import type { HarnessRunsAs, ModelEndpoint } from "@mako/host/harnesses/sealed-launch"

export function harnessList(): Pick<typeof HarnessList, "commandName" | "harnessNamed" | "harnessLaunchedBy" | "harnessLaunchedByFile" | "harnessOfFile"> & {
  HARNESSES: readonly { provider: HarnessList.HarnessId; runsAs: Pick<HarnessRunsAs, "executables" | "launchers" | "installs" | "scripts"> }[]
}
export function harnessHomes(): typeof import("@mako/host/harnesses/sealed-launch")
export function harnessModelEndpoint(harness: string): ModelEndpoint | undefined
