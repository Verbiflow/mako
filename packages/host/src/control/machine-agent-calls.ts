import { z } from "zod"
import type { Json } from "@mako/protocol"
import { GRANTED_AGENT_CHANNELS } from "../contracts/agent-call-trust.js"
import type { AgentRefused } from "../contracts/agents.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"

/*
 * A cloud machine holding an Apex's calls on the Fins it placed there. A machine is no device of the person's: it keeps
 * no grants (`device-trust-open.ts`), and a desktop's calls to a cloud Thread carry none (`placeLink` signs a call to a
 * device alone). What vouches for the caller is the account the machine belongs to. The gateway the call came through
 * is that account's, and it stamped the caller from the token it connected with (`gateway:desktop:<device>`); the
 * machine reads the account's own list of its devices on its own credential (`machineDevicesPath`). So an Apex's call
 * is held when it came from one of the account's desktops, as the account lists them, and names an Apex on that
 * desktop. Another account's desktop isn't on the list, and a desktop speaks for no Apex on another device. A browser, a
 * phone and this machine's own socket never reach here: the caller is held to the desktop's stamp first
 * (`declareAgentMethods`).
 */

/** One of the account's devices as the machine reads them (`MachineDeviceSchema`): its ID and kind are what's checked. */
export type MachineAccountDevice = { readonly id: string; readonly kind?: string | undefined }

/** An Apex's call on its Fin: the caller names the Apex's device. */
const ApexDeviceSchema = z.lazy(() => z.looseObject({ kind: z.literal("apex"), device: z.string() }))
/** A placement or its cancel: the parent names it. */
const ParentDeviceSchema = z.lazy(() => z.looseObject({ parent: z.looseObject({ device: z.string() }) }))

/** The account's devices are read again after this long, or at once when a call comes from one not on the last read. */
const DEVICES_FRESH_MS = 30_000
/** Nor more often than this, when calls come from devices not on it. */
const DEVICES_AGAIN_MS = 2_000

const DESKTOP_VIA = "desktop:"

const OTHER_DEVICE: AgentRefused = { refused: "access", why: "A Thread on another device reaches the Fins it placed here only from that device." }
const NOT_THE_ACCOUNTS: AgentRefused = { refused: "access", why: "This cloud machine's account doesn't list the device this call came from, so it acts on none of its Fins here." }

/**
 * The hold (`AgentCallTrust`) a cloud machine puts on another device's calls: `via` is what follows `gateway:` in the
 * caller's stamp, and `devices` reads the account's devices that run Threads. A call that names no Apex (a person's or
 * an agent's own) goes on, as it always has.
 */
export function machineAgentCallTrust(devices: () => Promise<readonly MachineAccountDevice[]>, now: () => number = Date.now): (via: string, channel: string, args: Json[]) => Promise<AgentRefused | undefined> {
  let held: { at: number; desktops: ReadonlySet<string> } | undefined
  let reading: Promise<ReadonlySet<string>> | undefined
  const read = (): Promise<ReadonlySet<string>> => {
    reading ??= devices().then((listed) => {
      const desktops = new Set(listed.filter((device) => device.kind === "desktop").map((device) => device.id))
      held = { at: now(), desktops }
      return desktops
    }).finally(() => (reading = undefined))
    return reading
  }
  const listed = async (device: string): Promise<boolean> => {
    const age = held ? now() - held.at : Infinity
    if (held && age < DEVICES_FRESH_MS && (held.desktops.has(device) || age < DEVICES_AGAIN_MS)) return held.desktops.has(device)
    return (await read()).has(device)
  }
  return async (via, channel, args) => {
    if (!GRANTED_AGENT_CHANNELS.has(channel)) return undefined
    const first = args[0]
    const apexDevice = ApexDeviceSchema.safeParse(first).data?.device ?? ParentDeviceSchema.safeParse(first).data?.parent.device
    if (apexDevice === undefined) return undefined
    const device = via.startsWith(DESKTOP_VIA) ? via.slice(DESKTOP_VIA.length) : undefined
    if (!device || device !== apexDevice) return OTHER_DEVICE
    try {
      return (await listed(device)) ? undefined : NOT_THE_ACCOUNTS
    } catch (error) {
      hostLog("machine-agent-calls", "the account's devices weren't read", { channel, why: errorMessage({ error }) })
      return { refused: "access", why: `This cloud machine couldn't read its account's devices to check where the call came from (${errorMessage({ error })}). Try again in a moment.` }
    }
  }
}
