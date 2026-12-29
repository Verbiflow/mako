import type { DoneReceipt } from "@mako/host/contracts/done-preview"
import { formatBytes } from "@/lib/format"
import { getMako } from "@/lib/bridge"
import { preferenceScope } from "./preference"
import { markPending, threadMarksStore } from "./thread-marks"

export function localScratchAvailable(): boolean {
  return globalThis.window?.mako?.localWindow === true
}

export interface ScratchReview {
  line: string
  allocatedBytes?: number
  approve?: () => Promise<string>
}

const changed = "The preview changed. Refresh to check again."
const unknown = "Removal is unconfirmed. Refresh to check the result."
// A missing reply cannot turn a later read of the same generation into permission to send again.
const attempted = new Set<string>()

function outcome(receipt: DoneReceipt): string {
  if (receipt.state === "uncertain") return unknown
  if (receipt.allocatedBytes == null) return receipt.reason
  const change = receipt.freeBefore == null || receipt.freeAfter == null ? "Free space change unknown."
    : `Volume free space ${formatBytes(receipt.freeBefore)} → ${formatBytes(receipt.freeAfter)}.`
  return `${receipt.reason} Reviewed allocation ${formatBytes(receipt.allocatedBytes)}. ${change}`
}

export async function previewScratch(thread: string): Promise<ScratchReview> {
  const mark = threadMarksStore.get().byThread[thread]
  if (!localScratchAvailable() || mark?.status !== "done" || mark.statusAt === null || !mark.by || markPending(thread)) return { line: changed }
  const bridge = getMako()
  const scope = preferenceScope.get()
  const current = () => localScratchAvailable() && getMako() === bridge && preferenceScope.get() === scope &&
    threadMarksStore.get().byThread[thread] === mark && !markPending(thread)
  try {
    const rows = await bridge.previewDone([thread])
    const item = rows.length === 1 && rows[0]?.thread === thread ? rows[0].scratch : undefined
    if (!current() || !item) return { line: changed }
    const { generation, allocatedBytes, receipt } = item
    if (receipt?.state === "uncertain" || (!generation && receipt)) return { line: outcome(receipt) }
    if (!generation || !/^[a-f0-9]{64}$/.test(generation)) return { line: item.reason }
    if (attempted.has(generation)) return { line: unknown }
    if (allocatedBytes === null || !Number.isSafeInteger(allocatedBytes) || allocatedBytes <= 0)
      return { line: "Mako couldn’t measure the verified copies. Refresh to check again." }
    return {
      allocatedBytes,
      line: item.eligible ? "" : item.reason,
      async approve() {
        if (!current()) return changed
        if (attempted.has(generation)) return unknown
        attempted.add(generation)
        try {
          return outcome(await bridge.approveDoneScratch(thread, generation))
        } catch {
          return unknown
        }
      },
    }
  } catch {
    return { line: "Mako couldn’t check these files. Refresh to try again." }
  }
}
