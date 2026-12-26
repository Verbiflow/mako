import { z } from "zod"
import { DEVICE_OPERATIONS_HEADER, MACHINE_DEVICES_LISTED, type DeviceReceipt, DeviceControlAnswerSchema, DeviceControlCallSchema, MachineDeviceSchema, type MachineDevice, deviceControlFits, machineDeviceControlPath, machineDevicesPath } from "@mako/protocol/device-control"
import { errorMessage } from "../base/error-message.js"
import { hostStopping, untilStopped } from "../base/host-stopping.js"
import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import type { JsonValue } from "../contracts/json.js"
import { MachineRunner } from "./machine-runner.js"
import { remoteCallDigest } from "./remote-call-digest.js"
import type { AccountDevice, RemoteControlDeps } from "./remote-control.js"

/*
 * A cloud Thread's machine reaching the person's devices (`@mako/protocol/device-control`, link version 38): it has no
 * device's sign-in, so on its own credential it reads the account's devices that run Threads and has the account relay
 * each control operation to one. An account with no path for either (404) is one from before: the machine says so.
 */

/** The machine's link to the account: where it is, the machine's name, and the credential it calls with. */
type MachineAccountLink = { gatewayUrl: string; machine: string; credential: string }

/** How long a call waits for the account: an operation's own deadline on the device, and the way there and back. */
const CALL_MS = 75_000

const OLDER_CLOUD = "Mako's cloud doesn't let a cloud Thread use your devices yet."

/** The kinds of device this build reads from the account's list: a Mac with its app and a machine with no window. */
const KNOWN_KINDS = ["desktop", "runtime"] as const satisfies readonly MachineDevice["kind"][]
/**
 * The account's answer, each device read on its own: one of a kind a newer account adds is left out, and the rest of
 * the list stands, so a new kind of device never stops the machine reading the account's others.
 */
const ListedSchema = z.lazy(() => z.object({ devices: z.array(z.json()).max(MACHINE_DEVICES_LISTED) }).strict())
const KnownKindSchema = z.lazy(() => z.looseObject({ kind: z.enum(KNOWN_KINDS) }))

async function callAccount(link: MachineAccountLink, path: string, init: { method: "GET" } | { method: "POST"; body: string }, signal: AbortSignal, fetching: typeof fetch): Promise<{ status: number; text: string }> {
  const lifetime = hostStopping()?.signal
  const within = AbortSignal.any([signal, AbortSignal.timeout(CALL_MS), ...(lifetime ? [lifetime] : [])])
  const url = new URL(path, link.gatewayUrl)
  const authorization = `Bearer ${link.credential}`
  const request: RequestInit = init.method === "POST"
    ? { method: "POST", headers: { authorization, "content-type": "application/json" }, body: init.body, signal: within }
    : { method: "GET", headers: { authorization, [DEVICE_OPERATIONS_HEADER]: "1" }, signal: within }
  const response = await untilStopped(fetching(url, request), within)
  return { status: response.status, text: await untilStopped(response.text(), within) }
}

/**
 * `RemoteControl`'s reach from a cloud machine: the account's devices, none of them this one (`current` names none),
 * and each operation relayed by the account, its refusals said as the device link's own would be, so the calling
 * Thread reads the same words wherever it runs.
 */
export function machineDeviceReach(link: () => MachineAccountLink | null, runner = new MachineRunner(link), fetching: typeof fetch = fetch): Pick<RemoteControlDeps, "devices" | "call" | "authorize" | "cloudToolThread"> {
  const linked = () => {
    const now = link()
    if (!now) throw new Error("This machine isn't linked to Mako's cloud yet: try again in a moment.")
    return now
  }
  return {
    // Each call signed by this machine's runner, under the grant the device gave its Thread (`MachineRunner`).
    cloudToolThread: () => runner.toolThread(),
    authorize: async (_conversationId, device, caller, command, tool) => runner.authorize(device.id, { action: String(command.action), digest: await remoteCallDigest(caller, command), tool }),
    devices: async () => {
      const called = await callAccount(linked(), machineDevicesPath(linked().machine), { method: "GET" }, new AbortController().signal, fetching)
      if (called.status === 404) throw new Error(OLDER_CLOUD)
      if (called.status !== 200) throw new Error(`Mako's cloud answered ${called.status} for your devices.`)
      const listed = ListedSchema.parse(JSON.parse(called.text)).devices.filter((device) => KnownKindSchema.safeParse(device).success)
      const devices: AccountDevice[] = listed.map((each) => MachineDeviceSchema.parse(each)).map((device) => ({
        id: device.id,
        name: device.name,
        kind: device.kind,
        ...(device.apiRuns && { apiRuns: true }),
        ...(device.operations !== undefined && { operations: device.operations }),
        ...(device.wakePeer && { wakePeer: device.wakePeer }),
        ...(device.platform && { platform: device.platform }),
        ...(device.createdAt && { createdAt: device.createdAt }),
        ...(device.lastSeenAt && { lastSeenAt: device.lastSeenAt }),
        ...(device.link && { link: device.link }),
      }))
      return { devices, current: "" }
    },
    call: async (device, _channel, args, signal): Promise<JsonValue> => {
      const [caller, command] = args
      const call = DeviceControlCallSchema.safeParse({ device: device.id, caller, command }).data
      if (!call) throw new Error("That isn't an operation a device takes.")
      const body = JSON.stringify(call)
      if (!deviceControlFits(body)) throw new Error("That operation is too large to send in one call: send a file or folder with pull or push.")
      let called: { status: number; text: string }
      try {
        called = await callAccount(linked(), machineDeviceControlPath(linked().machine), { method: "POST", body }, signal, fetching)
      } catch (error) {
        if (signal.aborted) throw error
        throw new RuntimeDisconnectedError(true, undefined, `Mako's cloud didn't answer (${errorMessage({ error })}).`)
      }
      if (called.status === 404) throw new Error(OLDER_CLOUD)
      let read: unknown
      try {
        read = JSON.parse(called.text)
      } catch {
        read = undefined
      }
      const answer = called.status === 200 ? DeviceControlAnswerSchema.safeParse(read).data : undefined
      if (!answer) throw new RuntimeDisconnectedError(true, undefined, `Mako's cloud answered ${called.status}.`)
      if (answer.ok) return answer.value ?? null
      switch (answer.reason) {
        case "offline": throw new OwnerUnavailableError(false)
        case "lost": throw new RuntimeDisconnectedError(true)
        case "unsupported": throw new Error(`${device.name}'s Mako is from before cloud Threads could use it: update Mako there.`)
        case "forbidden": throw new Error(`Your account didn't pass this on to ${device.name}${answer.why ? `: ${answer.why}` : "."}`)
        case "failed": throw new Error(answer.why ?? `${device.name} answered with a failure.`)
        default: throw new Error(answer.why ?? `Mako's cloud refused it (${answer.reason}).`)
      }
    },
  }
}

const AnsweredSchema = z.lazy(() => z.object({ state: z.literal("answered") }).strict())

/** A replacement machine only reads a disposition. It never receives the command that could issue it again. */
export async function reconcileDeviceCalls(link: MachineAccountLink, thread: string, operations: DeviceReceipt[]): Promise<DeviceReceipt[]> {
  const reach = machineDeviceReach(() => link)
  const caller = { thread, label: "Recover device operations", tier: "ask" } as const
  const signal = AbortSignal.timeout(8_000)
  return Promise.all(operations.map(async (receipt): Promise<DeviceReceipt> => {
    // A replacement lacks both the reviewed runner and the original tool inputs. Never probe or repeat that effect.
    if (receipt.state !== "unknown" || receipt.action === "mcp-call") return receipt
    const device = { id: receipt.device, name: receipt.device }
    const command = { action: "device-receipt", effect: receipt.action, id: receipt.id }
    try {
      const auth = await untilStopped(Promise.resolve(reach.authorize?.("", device, caller, command)), signal)
      signal.throwIfAborted()
      const reply = await reach.call(device, "mako:control-remote", [{ ...caller, ...auth }, command], signal)
      if (AnsweredSchema.safeParse(reply).success) return { ...receipt, state: "answered" }
    } catch {
      // Missing evidence, including a revoked grant or an offline device, always leaves the outcome unknown.
    }
    return receipt
  }))
}
