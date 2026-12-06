import type { Capability, HarnessUsage, LiveSessionUsage } from "@/lib/types"
import { descriptorFor } from "@/state/descriptors"
import { useThreads } from "@/state/threads"

// What the context meter (`context-meter.tsx`) and its popover (`usage-details.tsx`, code of its own) both read of a
// conversation's usage.

export type Tone = "neutral" | "caution" | "negative"

export function toneOf(fraction: number): Tone {
  if (fraction >= 0.9) return "negative"
  if (fraction >= 0.75) return "caution"
  return "neutral"
}

/** What the meter can show, from what the harness declares it reports (`HarnessUsage`), never from what has arrived so far. */
export function useDeclaredUsage(harness: string | undefined): HarnessUsage | undefined {
  return useThreads((state) => (harness ? descriptorFor(state, harness)?.usage : undefined))
}

export const reports = (capability: Capability) => capability.state === "implemented"

/** The fill, once a harness that reports it has: `undefined` before its first reading and after a compaction it didn't measure. */
export function fractionOf(usage: LiveSessionUsage): number | undefined {
  return usage.used !== undefined && usage.size ? usage.used / usage.size : undefined
}

/** A compaction the harness didn't measure: what it held before, until the next reply measures again. */
export function compactedFrom(usage: LiveSessionUsage): number | undefined {
  return usage.used === undefined ? usage.compactedFrom : undefined
}
