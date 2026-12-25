import { cloudHold, holdCloud } from "./cloud-recovery"
import { readLiveSnapshot } from "@/state/live-history"
import { toast } from "sonner"
import { getMako } from "@/lib/bridge"
import type { LiveSnapshot, TransferInput } from "@/lib/types"
import { describeTransferRecovery } from "@mako/host/contracts/operation-recovery"
import { acpStore } from "./acp-state"
import { applyLiveSnapshot, readLive } from "./live-recovery"
import { leaveViewerForLive } from "./thread-viewing"
import { apply, personNow, type Origin } from "./screen-origin"

/** A switch of `id`'s harness, as `by` asked it: its viewer leaves for the live conversation as that origin. */
export async function submitTransfer(by: Origin, id: string, input: TransferInput): Promise<boolean> {
  if (cloudHold(id)) return false
  try {
    await readLive(id, () => getMako().liveTransfer(id, input), (snapshot) => applyLiveSnapshot(snapshot, null))
    if (acpStore.get().activeKey === id) apply(by, () => leaveViewerForLive(input.provider))
    return true
  } catch (error) {
    if (holdCloud(id, { error }, true)) return false
    const tookIt = (snapshot: LiveSnapshot | null) => Boolean(snapshot?.control?.transfers.some((transfer) => transfer.input.id === input.id))
    const snapshot = await readLive(id, () => readLiveSnapshot(id).catch(() => null), (read) => {
      if (tookIt(read)) applyLiveSnapshot(read)
    })
    if (tookIt(snapshot)) return true
    if (cloudHold(id)) return false
    toast.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

const retrying = new Map<string, Promise<boolean>>()

/** An intentional new operation preserves the selected destination and settings. */
export function retryTransfer(id: string, transferId: string): Promise<boolean> {
  const key = `${id}:${transferId}`
  const pending = retrying.get(key)
  if (pending) return pending
  const live = acpStore.get().conversations[id]
  const transfer = live?.kind === "live" ? live.control?.transfers.find((item) => item.input.id === transferId) : undefined
  if (!transfer || !describeTransferRecovery(transfer, transfer.input.provider).retryLabel)
    return Promise.resolve(false)
  const result = submitTransfer(personNow(), id, { ...transfer.input, id: crypto.randomUUID(), ...(transfer.compaction && { recoveryOf: transfer.input.id }) })
    .finally(() => retrying.delete(key))
  retrying.set(key, result)
  return result
}
