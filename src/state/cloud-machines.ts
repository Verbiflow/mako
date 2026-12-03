import type { ThreadMachineNotice } from "@mako/host/contracts/cloud-threads"
import type { CloudMachineState } from "@mako/host/contracts/thread-app"
import type { CloudMachineTimeView, CloudThreadMachineView } from "@mako/host/contracts/cloud-machines"
import type { CheckoutRefreshView } from "@mako/host/contracts/checkout-refresh"
import { KEEP_AWAKE_MS } from "@mako/protocol/machine-time"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * A cloud Thread's machine as this window knows it, by the conversation it's shown for:
 * - `notices`: the cloud's word to its person, as its object says it in the Thread's stream (`cloud-machine-notice`),
 *   only when their own work is affected (changes that couldn't be kept, a Thread that can't start again). The gateway
 *   owns the truth; this mirrors the newest word, so every window and every device says the same. A person's dismissal
 *   is of that word only: a newer one shows again. A lost machine's word goes by itself once the Thread's next turn
 *   ran and ended (`turned`), since its agent went on from the save.
 * - `machines`: asleep, waking or awake, from this Mac's host (`cloud-machine`) and the cloud's word when a window opens
 *   the machine's controls, and until when its person keeps it awake.
 * - `time`: the account's machine time by Thread over the week, read when the controls or Settings › Usage open; null
 *   from a cloud that doesn't say.
 */
interface CloudMachinesState {
  notices: Record<string, { notice: ThreadMachineNotice; dismissed?: true; turned?: true }>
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

/** Its conversation runs (`running`) or rests: a lost machine's word goes once a turn after it has run and ended. */
export function machineNoticeTurned(conversationId: string, running: boolean): void {
  const held = cloudMachinesStore.get().notices[conversationId]
  if (!held || held.dismissed) return
  if (running && !held.turned) cloudMachinesStore.set((state) => ({ ...state, notices: { ...state.notices, [conversationId]: { ...held, turned: true } } }))
  else if (!running && held.turned) dismissMachineNotice(conversationId)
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

/** The cloud's word on a machine; an answer without the week's time keeps what was read of it. */
function machineSaid(conversationId: string, said: CloudThreadMachineView): void {
  cloudMachinesStore.set((state) => {
    const held = state.machines[conversationId]
    const week = said.week ?? held?.week
    const size = said.size ?? held?.size
    return { ...state, machines: { ...state.machines, [conversationId]: { state: said.state, ...said.keptAwakeUntil !== undefined && { keptAwakeUntil: said.keptAwakeUntil }, ...week && { week }, ...size && { size } } } }
  })
}

/** The cloud's word on a cloud Thread's machine, read as its controls open. Wakes nothing. */
export async function readMachine(conversationId: string): Promise<void> {
  if (!hasBridge()) return
  const said = await getMako().cloudThreadMachine(conversationId).catch(() => undefined)
  if (said) machineSaid(conversationId, said)
}

/** Keeps a cloud Thread's machine awake for the next hour, or no longer (`hour` false). */
export async function keepAwake(conversationId: string, hour: boolean): Promise<void> {
  if (cloudMachinesStore.get().keeping[conversationId]) return
  cloudMachinesStore.set((state) => ({ ...state, keeping: { ...state.keeping, [conversationId]: true } }))
  try {
    const said = await getMako().cloudKeepAwake(conversationId, hour ? Date.now() + KEEP_AWAKE_MS : null)
    if (said) machineSaid(conversationId, said)
  } catch {
    // Not kept: the cloud's word on the machine, read again, is what the controls show.
    await readMachine(conversationId)
  } finally {
    cloudMachinesStore.set((state) => ({ ...state, keeping: Object.fromEntries(Object.entries(state.keeping).filter(([id]) => id !== conversationId)) }))
  }
}

/** The account's machine time by Thread over the week; null from a cloud that doesn't say. */
export async function readMachineTime(): Promise<void> {
  if (!hasBridge()) return
  const time = await getMako().cloudMachineTime().catch(() => undefined)
  if (time !== undefined) cloudMachinesStore.set((state) => ({ ...state, time }))
}

function setupSaid(folder: string, setup: MachineSetup): void {
  cloudMachinesStore.set((state) => ({ ...state, setups: { ...state.setups, [folder]: setup } }))
}

/** The recipe's setup on the machine whose folder is `folder`, as it last ran there; answered by the machine, never waking it for more. */
export async function readMachineSetup(folder: string): Promise<void> {
  if (!hasBridge()) return
  setupSaid(folder, await getMako().checkoutRefresh(folder).then((view): MachineSetup => ({ kind: "read", view }), (): MachineSetup => ({ kind: "unread" })))
}

/** Runs the recipe's setup on the machine again; its record, read again, says how it ended either way. */
export async function runMachineSetup(folder: string): Promise<void> {
  const held = cloudMachinesStore.get().setups[folder]
  if (held?.kind !== "read" || held.running) return
  setupSaid(folder, { kind: "read", view: held.view, running: true })
  try {
    setupSaid(folder, { kind: "read", view: await getMako().checkoutRefreshRun(folder) })
  } catch {
    await readMachineSetup(folder)
  }
}

/** The end of the last setup run's output on the machine, shown in place. */
export async function readMachineSetupLog(folder: string): Promise<void> {
  const log = await getMako().checkoutRefreshLog(folder).catch(() => "The log couldn't be read just now. Open it again in a moment.")
  const held = cloudMachinesStore.get().setups[folder]
  if (held?.kind === "read") setupSaid(folder, { ...held, log: log || "The run left no output." })
}
