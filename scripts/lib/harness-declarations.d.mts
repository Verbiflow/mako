import type { HarnessRunsAs, ModelEndpoint } from "@mako/host/harnesses/sealed-launch"

export function harnessRunsAs(): ReadonlyMap<string, HarnessRunsAs>
export function harnessModelEndpoints(): ReadonlyMap<string, ModelEndpoint>
