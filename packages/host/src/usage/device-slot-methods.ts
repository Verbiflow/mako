import type { MethodTable } from "../base/methods.js"
import { accountCall } from "../base/host-client.js"
import { machineCall } from "../base/host-client.js"
import type { DeviceSlot, DeviceSlots, SlotAgent, SlotAnswer, SlotFetch, SlotOpen, SlotRef, SlotsSetting } from "./device-slots.js"

/**
 * The gateway's own name for its calls of a device's slots (`DeviceProvider`): it acts as `gateway:slots`, which
 * reaches a host as `gateway:runtime:gateway:slots` (`accountCall`). No person's device, no Thread and no machine
 * names it, so none of them opens a slot here.
 */
export const SLOTS_CALLER = "slots"

const NOT_HERE = "This machine doesn't take cloud Threads."
const NOT_THE_GATEWAY = "Only Mako's cloud opens a slot on this machine."
const NOT_THE_PERSON = "Only the person turns cloud Threads on or off on their machine."

/**
 * A device's slots, for the gateway alone (`DeviceSlots`): whether it has an agent, taking one, and each slot's
 * open, list, status, pause, resume, close and its agent's port. Each refuses where this machine takes no Threads.
 */
export function declareDeviceSlotMethods(methods: MethodTable, slots: () => DeviceSlots | undefined, changed?: () => void): void {
  const mine = (): DeviceSlots => {
    if (accountCall() !== SLOTS_CALLER) throw new Error(NOT_THE_GATEWAY)
    const here = slots()
    if (!here) throw new Error(NOT_HERE)
    return here
  }
  methods.handle("mako:machine-slot-has", (sha256: string): boolean => mine().has(sha256))
  methods.handle("mako:machine-slot-take", (agent: SlotAgent): Promise<{ sha256: string; kept: boolean }> => mine().take(agent))
  methods.handle("mako:machine-slot-open", (request: SlotOpen): Promise<DeviceSlot> => mine().open(request))
  methods.handle("mako:machine-slot-list", (deployment: string): Promise<DeviceSlot[]> => mine().list(deployment))
  methods.handle("mako:machine-slot-status", (ref: SlotRef): Promise<DeviceSlot | null> => mine().status(ref))
  methods.handle("mako:machine-slot-pause", (ref: SlotRef): Promise<DeviceSlot> => mine().pause(ref))
  methods.handle("mako:machine-slot-resume", (ref: SlotRef): Promise<DeviceSlot> => mine().resume(ref))
  methods.handle("mako:machine-slot-close", (ref: SlotRef): Promise<void> => mine().close(ref))
  methods.handle("mako:machine-slot-fetch", (request: SlotFetch): Promise<SlotAnswer> => mine().fetch(request))
  // The person's own choice, "Run cloud Threads here", from this machine or another of their devices; never the gateway's
  // or a machine's. Null where this machine runs no slots (a Mac, a machine joined before them).
  const persons = (): DeviceSlots | undefined => {
    if (accountCall() !== undefined || machineCall()) throw new Error(NOT_THE_PERSON)
    return slots()
  }
  methods.handle("mako:machine-slots-setting", (): SlotsSetting | null => persons()?.setting() ?? null)
  methods.handle("mako:machine-slots-set", async (on: boolean): Promise<SlotsSetting | null> => {
    const here = persons()
    if (!here) return null
    const setting = await here.set(on)
    changed?.()
    return setting
  })
}
