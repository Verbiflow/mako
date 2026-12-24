import type * as HarnessList from "@mako/host/harnesses/harness-list"
import type { HarnessRunsAs, ModelEndpoint } from "@mako/host/harnesses/sealed-launch"

export function harnessList(): typeof HarnessList
export function harnessRunsAs(): ReadonlyMap<string, HarnessRunsAs>
export function harnessModelEndpoint(harness: string): ModelEndpoint | undefined
