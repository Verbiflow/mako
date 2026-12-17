import type { ThreadMachineNotice } from "@mako/host/contracts/cloud-threads"
import type { CloudMachineState } from "@mako/host/contracts/thread-app"
import type { CheckoutRefreshView } from "@mako/host/contracts/checkout-refresh"
import type { CloudMachineTimeView, CloudThreadMachineView } from "@mako/host/contracts/cloud-machines"
import { createHook, createStore } from "@/state/store"

/**
 * A cloud Thread's machine as this window knows it, by the conversation it's shown for:
 * - `notices`: the cloud's word to its person, as its object says it in the Thread's stream (`cloud-machine-notice`),
 *   only when their own work is affected (changes that couldn't be kept, a Thread that can't start again). The gateway
 *   owns the truth; this mirrors the newest word, so every window and every device says the same. A person's dismissal
 *   is of that word only: a newer one shows again. A lost machine's word goes by itself once the Thread's next turn
 *   ran and ended (`turned`), since its agent went on from the save. A turn already running when the word came isn't
 *   that next turn: the word waits to see the Thread at rest first (`rested`).
 * - `machines`: asleep, waking or awake, from this Mac's host (`cloud-machine`) and the cloud's word when a window opens
 *   the machine's controls, and until when its person keeps it awake.
 * - `time`: the account's machine time by Thread over the week, read when the controls or Settings › Usage open; null
 *   from a cloud that doesn't say.
 */
interface CloudMachinesState {
  notices: Record<string, { notice: ThreadMachineNotice; dismissed?: true; rested?: true; turned?: true }>
  machines: Record<string, { state: CloudMachineState; keptAwakeUntil?: number; week?: CloudThreadMachineView["week"]; size?: CloudThreadMachineView["size"] }>
  /** A keep-awake press on its way, by conversation. */
  keeping: Record<string, true>
  /** The recipe's setup on a cloud Thread's machine, by its folder: read as its controls open, and after a run. */
  setups: Record<string, MachineSetup>
  time?: CloudMachineTimeView | null
}

/** `unread`: a machine on a Mako from before its setup was read says nothing of it. */
export type MachineSetup = { kind: "read"; view: CheckoutRefreshView; log?: string; running?: true } | { kind: "unread" }

export const cloudMachinesStore = createStore<CloudMachinesState>({ notices: {}, machines: {}, keeping: {}, setups: {} })
export const useCloudMachines = createHook(cloudMachinesStore)

export function machineNoticed(conversationIds: readonly string[], notice: ThreadMachineNotice): void {
  cloudMachinesStore.set((state) => {
    const notices = { ...state.notices }
    let changed = false
    for (const id of conversationIds) {
      const held = notices[id]
      // A replay of the stream, or a notice from before the one shown, changes nothing.
      if (held && held.notice.at >= notice.at) continue
      notices[id] = { notice }
      changed = true
    }
    return changed ? { ...state, notices } : state
  })
}

export function dismissMachineNotice(conversationId: string): void {
  cloudMachinesStore.set((state) => {
    const held = state.notices[conversationId]
    return held && !held.dismissed ? { ...state, notices: { ...state.notices, [conversationId]: { ...held, dismissed: true } } } : state
  })
}

/**
 * Its conversation runs (`running`) or rests: a lost machine's word goes once a turn after it has run and ended. A turn
 * running as the word came, which ends a moment later, isn't one: the word came of it, and went with it unread.
 */
export function machineNoticeTurned(conversationId: string, running: boolean): void {
  const held = cloudMachinesStore.get().notices[conversationId]
  if (!held || held.dismissed) return
  if (!running && held.turned) return dismissMachineNotice(conversationId)
  const next = !running ? { ...held, rested: true as const } : held.rested ? { ...held, turned: true as const } : held
  if (next.rested !== held.rested || next.turned !== held.turned) cloudMachinesStore.set((state) => ({ ...state, notices: { ...state.notices, [conversationId]: next } }))
}

/** This Mac's host heard a cloud Thread's machine fall asleep, start waking or wake (`cloud-machine`). */
export function machineHeard(conversationIds: readonly string[], machine: CloudMachineState): void {
  cloudMachinesStore.set((state) => {
    const machines = { ...state.machines }
    // Asleep, it isn't kept awake any more: the hour ran out, or it was let go.
    for (const id of conversationIds) {
      const held = machines[id]
      machines[id] = machine === "asleep" ? { state: machine, ...held?.week && { week: held.week }, ...held?.size && { size: held.size } } : { ...held, state: machine }
    }
    return { ...state, machines }
  })
}
