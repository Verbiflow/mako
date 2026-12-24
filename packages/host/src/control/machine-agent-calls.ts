import { z } from "zod"
import type { Json } from "@mako/protocol"
import { GRANTED_AGENT_CHANNELS } from "../contracts/agent-call-trust.js"
import type { AgentRefused } from "../contracts/agents.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"
import { agentCallTrust, type DeviceTrustParts } from "./device-trust-open.js"
import { machineDeviceReach } from "./machine-devices.js"
import type { MachineRunner } from "./machine-runner.js"

/*
 * A cloud machine holding an Apex's calls on the Fins it placed there. A machine is no device of the person's: it keeps
 * no grants (`device-trust-open.ts`), and a desktop's calls to a cloud Thread carry none (`placeLink` signs a call to a
 * device alone). What vouches for the caller is the account the machine belongs to.
 *
 * The gateway the call came through is that account's, and it vouches for one thing: the device ID in the caller's
 * stamp (`gateway:<kind>:<device>`), which it took from the token the caller connected with, refusing an operation that
 * names another. The kind before it is the caller's own word: every host says `desktop` (`placeLink`), and a browser
 * signed in to the account could say it too. So nothing here trusts the kind. The machine reads the account's own list
 * of its devices on its own credential (`machineDevicesPath`), and that list is the guard: it holds only the devices
 * enrolled to run Mako's host, a Mac with its app (`desktop`) or a machine of the person's own with no window
 * (`runtime`). A browser, a terminal and another account's devices are never on it, and nor is a cloud machine, which is
 * no enrolled device. A call naming an Apex is held when the device it came from is on the list and is the device that
 * Apex is on. A phone and this machine's own socket never reach here: `declareAgentMethods` refuses an Apex's call from
 * any stamp that isn't a host's first.
 */

/** One of the account's devices as the machine reads them (`MachineDeviceSchema`): its ID and kind are what's checked. */
export type MachineAccountDevice = { readonly id: string; readonly kind?: string | undefined }

/** The hold on another device's agents calls (`AgentCallTrust`): a refusal to answer with, or undefined to go on. */
export type AgentCallHold = (via: string, channel: string, args: Json[]) => Promise<AgentRefused | undefined>

/** An Apex's call on its Fin: the caller names the Apex's device. */
const ApexDeviceSchema = z.lazy(() => z.looseObject({ kind: z.literal("apex"), device: z.string() }))
/** A placement or its cancel: the parent names it. */
const ParentDeviceSchema = z.lazy(() => z.looseObject({ parent: z.looseObject({ device: z.string() }) }))

/**
 * The kinds of the account's devices that run Mako's host, as the account lists them: a Mac with its app and a machine
 * with no window. The machine's read leaves out a device of a kind a newer account adds and keeps the rest
 * (`machineDeviceReach`); this holds the same for any list the hold is given, so such a device holds nothing.
 */
const HOST_KINDS: ReadonlySet<string> = new Set(["desktop", "runtime"])

/** The account's devices are read again after this long, or at once when a call comes from one not on the last read. */
const DEVICES_FRESH_MS = 30_000
/** Nor more often than this, when calls come from devices not on it. */
const DEVICES_AGAIN_MS = 2_000

/** The shape every host's call has (`placeLink`): checked as a shape only, never as proof of what the caller is. */
const HOST_VIA = "desktop:"

const OTHER_DEVICE: AgentRefused = { refused: "access", why: "A Thread on another device reaches the Fins it placed here only from that device." }
const NOT_THE_ACCOUNTS: AgentRefused = { refused: "access", why: "This cloud machine's account doesn't list the device this call came from, so it acts on none of its Fins here." }

/**
 * The hold a host puts on another device's agents calls, as `core-conversation-methods.ts` installs it: a device holds
 * them to the grants it gave (`agentCallTrust`); a cloud machine, which keeps none, to its account's list of its devices
 * (`machineAgentCallTrust`). A host with neither has no hold, and `declareAgentMethods` refuses every Apex's call there.
 */
export function hostAgentCallTrust(parts: {
  deviceTrust: DeviceTrustParts | undefined
  machineRunner: MachineRunner | undefined
  machineLink: Parameters<typeof machineDeviceReach>[0]
  /** How the device's grant prompt names an Apex. */
  label: (apex: string) => string
  fetching?: typeof fetch
  now?: () => number
}): AgentCallHold | undefined {
  const { deviceTrust, machineRunner } = parts
  if (deviceTrust) return (via, channel, args) => agentCallTrust(deviceTrust, via, channel, args, parts.label)
  if (!machineRunner) return undefined
  const reach = machineDeviceReach(parts.machineLink, machineRunner, parts.fetching)
  return machineAgentCallTrust(async () => (await reach.devices()).devices, parts.now)
}

/**
 * The hold (`AgentCallTrust`) a cloud machine puts on another device's calls: `via` is what follows `gateway:` in the
 * caller's stamp, and `devices` reads the account's devices that run Threads. A call that names no Apex (a person's or
 * an agent's own) goes on, as it always has. `now` is a monotonic clock, so a clock set back never lengthens how long a
 * read stands.
 */
export function machineAgentCallTrust(devices: () => Promise<readonly MachineAccountDevice[]>, now: () => number = () => performance.now()): AgentCallHold {
  let held: { at: number; hosts: ReadonlySet<string> } | undefined
  let reading: Promise<ReadonlySet<string>> | undefined
  const read = (): Promise<ReadonlySet<string>> => {
    reading ??= devices().then((listed) => {
      const hosts = new Set(listed.filter((device) => device.kind !== undefined && HOST_KINDS.has(device.kind)).map((device) => device.id))
      held = { at: now(), hosts }
      return hosts
    }).finally(() => (reading = undefined))
    return reading
  }
  const listed = async (device: string): Promise<boolean> => {
    const age = held ? now() - held.at : Infinity
    if (held && age < DEVICES_FRESH_MS && (held.hosts.has(device) || age < DEVICES_AGAIN_MS)) return held.hosts.has(device)
    return (await read()).has(device)
  }
  return async (via, channel, args) => {
    if (!GRANTED_AGENT_CHANNELS.has(channel)) return undefined
    const first = args[0]
    const apexDevice = ApexDeviceSchema.safeParse(first).data?.device ?? ParentDeviceSchema.safeParse(first).data?.parent.device
    if (apexDevice === undefined) return undefined
    const device = via.startsWith(HOST_VIA) ? via.slice(HOST_VIA.length) : undefined
    if (!device || device !== apexDevice) return OTHER_DEVICE
    try {
      return (await listed(device)) ? undefined : NOT_THE_ACCOUNTS
    } catch (error) {
      hostLog("machine-agent-calls", "the account's devices weren't read", { channel, why: errorMessage({ error }) })
      return { refused: "access", why: `This cloud machine couldn't read its account's devices to check where the call came from (${errorMessage({ error })}). Try again in a moment.` }
    }
  }
}
