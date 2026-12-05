import { cloudStartRefusal, cloudUnavailableLine, nearestCloudHarness, type CloudUnavailable } from "@mako/host/contracts/cloud-placement"
import type { HarnessDescriptor } from "@/lib/types"

/**
 * What the cloud can't take of a harness, for every cloud surface of the window (the composer's Cloud choice and its
 * line, the harness picker under Cloud, a move's popover, a send): its one line ("Cursor can't run in the cloud
 * yet"), why, and the nearest harness in the person's order that runs there, which the surface offers to switch to.
 * Read from the host's declaration of the harness (`HarnessDescriptor.cloud`), never a list of its own.
 */
export interface CloudHarnessBlock {
  harness: string
  line: string
  reason: string
  /** The person's nearest harness that runs in the cloud; absent when none does. */
  instead?: string
}

/** The block for `harness`, or undefined while the host describes it as running in the cloud (or doesn't describe it yet). */
export function cloudHarnessBlock(descriptors: readonly HarnessDescriptor[], harness: string | undefined, order: readonly string[], label: (harness: string) => string): CloudHarnessBlock | undefined {
  const cloud = descriptors.find((descriptor) => descriptor.provider === harness)?.cloud
  if (!harness || cloud?.kind !== "unavailable") return undefined
  const cloudOf = (each: string) => descriptors.find((descriptor) => descriptor.provider === each)?.cloud
  const instead = nearestCloudHarness([...order, ...descriptors.map((descriptor) => descriptor.provider)], cloudOf, harness)
  return { harness, line: cloudUnavailableLine(label(harness)), reason: cloud.reason, ...(instead && { instead }) }
}

/** The words a send refused for the cloud leaves: the line, why, and what to choose instead. */
export function cloudBlockWords(block: CloudHarnessBlock, label: (harness: string) => string): string {
  const placement: CloudUnavailable = { kind: "unavailable", lacks: "mako", reason: block.reason }
  return cloudStartRefusal(label(block.harness), placement, block.instead && label(block.instead))
}
