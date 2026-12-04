import { KEEP_AWAKE_MS } from "@mako/protocol/machine-time"
import type { CloudThreadMachineView } from "@mako/host/contracts/cloud-machines"
import { getMako, hasBridge } from "@/lib/bridge"
import { cloudMachinesStore, type MachineSetup } from "@/state/cloud-machines"

/**
 * What a cloud Thread's machine controls ask of the host (the Cloud chip's popover, Settings › Usage's machine time),
 * apart from the store every window reads at start (`cloud-machines.ts`): loaded with the pieces that use them.
 */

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

/** A cloud Thread's Desktop switch, read (`on` undefined) or set: null where the cloud keeps none, or it couldn't be read. */
export async function threadDesktop(conversationId: string, on?: boolean): Promise<boolean | null> {
  if (!hasBridge()) return null
  const said = await getMako().cloudDesktop(conversationId, on).catch(() => null)
  return said ? said.on : null
}
