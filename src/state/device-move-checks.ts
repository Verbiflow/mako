import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import { errorMessage } from "@mako/host/contracts/error-message"
import { getMako, hasBridge } from "@/lib/bridge"
import type { MoveTo } from "@/state/cloud-moves"
import { createHook, createStore } from "@/state/store"

/**
 * What moving an open Thread to each of the account's devices would meet there, by conversation and device, as the
 * host that runs it weighs it (`mako:thread-move-check`): asked as its place picker opens, and again after a fix.
 */
interface DeviceMoveChecksState {
  checks: Readonly<Record<string, DeviceMoveCheck>>
}

export const deviceMoveChecksStore = createStore<DeviceMoveChecksState>({ checks: {} })
export const useDeviceMoveChecks = createHook(deviceMoveChecksStore)

/** The key of one Thread's check for one device. */
export function moveCheckKey(conversation: string, device: string): string {
  return `${conversation}\0${device}`
}

/** The checks asked and not yet answered: asked again meanwhile (a picker opened twice), they're asked once. */
const asking = new Set<string>()

/** Weighs a move of the Thread of `conversation` to each of `targets` afresh: each row says "Checking" until its answer. */
export function weighDeviceMoves(conversation: string, targets: readonly MoveTo[]): void {
  const fresh = targets.filter((target) => !asking.has(moveCheckKey(conversation, target.device)))
  if (!hasBridge() || !fresh.length) return
  const checks = { ...deviceMoveChecksStore.get().checks }
  for (const target of fresh) delete checks[moveCheckKey(conversation, target.device)]
  deviceMoveChecksStore.set({ checks })
  for (const target of fresh) {
    const name = target.name ?? "That device"
    const key = moveCheckKey(conversation, target.device)
    asking.add(key)
    void getMako()
      .threadMoveCheck(conversation, { device: target.device, ...target.name && { name: target.name } })
      .catch((error: Error): DeviceMoveCheck => ({ kind: "unreachable", reason: `${name} didn't answer: ${errorMessage({ error })}` }))
      .then((check) => {
        asking.delete(key)
        deviceMoveChecksStore.set({ checks: { ...deviceMoveChecksStore.get().checks, [key]: check } })
      })
  }
}
