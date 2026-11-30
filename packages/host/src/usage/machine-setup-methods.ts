import type { MethodTable } from "../base/methods.js"
import type { MachineSetup, MachineSetupInput } from "../contracts/machine-setups.js"
import type { MachineSetups } from "./machine-setup.js"

/**
 * Settings › Devices › Add a machine, over SSH: start a setup, read them, stop one. The same setups the agents'
 * `machine` tool starts (`conversations/machine-tool.ts`); each change is the `machine-setup` event.
 */
export function declareMachineSetupMethods(methods: MethodTable, setups: () => MachineSetups | undefined): void {
  methods.handle("mako:machine-setups", (): MachineSetup[] => setups()?.list() ?? [])
  methods.handle("mako:machine-setup-start", (input: MachineSetupInput): MachineSetup => {
    const here = setups()
    if (!here) throw new Error("Machines are set up from a Mac signed in to Mako.")
    return here.start(input)
  })
  methods.handle("mako:machine-setup-stop", (id: string): MachineSetup | null => setups()?.stop(id) ?? null)
}
