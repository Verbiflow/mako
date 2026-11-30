import type { MachineSetup, MachineSetupInput } from "@mako/host/contracts/machine-setups"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Settings › Devices › Add a machine, over SSH, as this Mac's host runs each setup (`mako:machine-setups`, then its
 * `machine-setup` events): the store only mirrors them, so every window and the agents' `machine` tool say the same.
 * It loads with Settings and follows the events from then on, so none of it is in the desk's start.
 */
interface MachineSetupsState {
  setups: readonly MachineSetup[]
  /** A start the host couldn't take at all; a setup that ran and stopped says so in its own state. */
  refused?: string
}

export const machineSetupsStore = createStore<MachineSetupsState>({ setups: [] })
export const useMachineSetups = createHook(machineSetupsStore)

function put(setup: MachineSetup) {
  const others = machineSetupsStore.get().setups.filter((each) => each.id !== setup.id && each.ssh !== setup.ssh)
  machineSetupsStore.set({ setups: [setup, ...others] })
}

let following = false

export const machineSetups = {
  /** Reads them, and from the first read on follows each `machine-setup` event. */
  load() {
    if (!hasBridge()) return
    if (!following) {
      following = true
      getMako().onEvent((event) => {
        if (event.type === "machine-setup") put(event.setup)
      })
    }
    void getMako()
      .machineSetup("setups")
      .then((setups) => machineSetupsStore.set({ setups }))
      .catch(() => undefined)
  },
  async start(input: MachineSetupInput): Promise<MachineSetup | undefined> {
    machineSetupsStore.set({ refused: undefined })
    try {
      const setup = await getMako().machineSetup("setup-start", input)
      put(setup)
      return setup
    } catch (error) {
      machineSetupsStore.set({ refused: error instanceof Error ? error.message : String(error) })
      return undefined
    }
  },
  stop(id: string) {
    void getMako()
      .machineSetup("setup-stop", id)
      .catch(() => undefined)
  },
}
