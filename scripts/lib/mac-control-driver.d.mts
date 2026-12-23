import type { DriverStamp, verifyMacDriver } from "@mako/host/control/mac-driver-install"

export interface DriverProvenance {
  version: string
  base: string
  identity: string
  patchSha256: string
  binarySha256: string
}

export interface PinnedDriver {
  manifest: { version: string; base: string; patch: string; upstreamTag: string; platforms: string[] }
  patchSha256: string
}

export interface BuiltDriver {
  root: string
  provenance: DriverProvenance
  dispose(): Promise<void>
}

export function pinnedDriver(project: string): Promise<PinnedDriver>

export function prepareShippedDriver(options: {
  project: string
  identity: string
  root?: string
  log?: (message: string) => void
  allowBuild?: boolean
  verify?: typeof verifyMacDriver
  build?: (options: { project: string; pinned: PinnedDriver; identity: string; log: (message: string) => void }) => Promise<BuiltDriver>
}): Promise<DriverStamp>
