import { z } from "zod"
import type { Actor, ClientSessionOverSockets, Json } from "@mako/protocol"
import { hostCorrelation } from "../base/host-client.js"
import { safeCorrelation } from "../contracts/correlation.js"
import { sendWithRepeats } from "../contracts/gateway-host-calls.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import { gatewayHostCalls, OperationLog } from "../transport/index.js"
import type { CloudAccount } from "../usage/index.js"
import type { PlaceLink } from "./agent-places.js"
import { agentCallDigest, agentCallParts, GRANTED_AGENT_CHANNELS, withAuth } from "../contracts/agent-call-trust.js"
import type { CarriedAuth } from "@mako/protocol/device-trust"

/** What signs this device's call on another device under the grant it gave (control's `DeviceTrustHost.callerAuth`). */
export type DeviceCallSigner = (device: string, call: { thread: string; apex?: string; action: string; digest: string }) => Promise<CarriedAuth | undefined>

const DEVICE_CALL_ARGS = z.json().array()

/**
 * A host call's arguments to another device, read before they go as the gateway carries them (`hostCallInput`, JSON):
 * a property left undefined is dropped, as JSON drops it, and what JSON can't hold (a BigInt, a cycle) throws here
 * rather than on the way. A move's hand-over names its Thread's record, whose unset fields are undefined.
 */
export function deviceCallArgs(args: readonly unknown[]): Json[] {
  return DEVICE_CALL_ARGS.parse(args.map((arg) => (arg === undefined ? arg : JSON.parse(JSON.stringify(arg)))))
}

/** The kinds of device that run Threads: a browser or a command line is a client, never a place. */
const RUNS_THREADS: ReadonlySet<string> = new Set(["desktop", "runtime"])

/**
 * `PlaceLink` through the Mako account this host is signed in to: the account's devices that run Threads, and a host
 * call to one's runtime (`d-<device>`) or to a cloud Thread's machine, as this device, the way its windows' calls to
 * another device's conversations go. One connection is kept, and made again when this device signs in anew.
 */
export function placeLink(account: () => Pick<CloudAccount, "deviceId" | "devices" | "session"> | undefined, sign?: DeviceCallSigner): PlaceLink & { close(): void } {
  const log = new OperationLog("agent-places")
  let held: { deviceId: string; session: ClientSessionOverSockets } | undefined
  const connected = async () => {
    const cloud = account()
    const deviceId = await cloud?.deviceId()
    if (!cloud || !deviceId) throw new Error("This device isn't signed in to Mako.")
    if (held?.deviceId !== deviceId) {
      held?.session.close()
      held = { deviceId, session: cloud.session() }
    }
    return held
  }
  return {
    self: async () => account()?.deviceId(),
    devices: async () => {
      const listed = await account()?.devices?.()
      return (listed?.devices ?? []).filter((device) => device.kind === undefined || RUNS_THREADS.has(device.kind)).map((device) => ({ id: device.id, name: device.name, ...(device.platform && { platform: device.platform }), ...(device.apiRuns !== undefined && { apiRuns: device.apiRuns }) }))
    },
    call: async (target, channel, given, how) => {
      const correlationId = safeCorrelation(hostCorrelation()) ?? crypto.randomUUID()
      const { session, deviceId } = await connected().catch((error: Error) => {
        log.warn("place connection unavailable", { correlationId, stage: "connect", target: target.kind, outcome: "not-applied" })
        throw error
      })
      // A call that acts on the device it reaches carries what that device checks its grant by, signed for it alone.
      let args = given
      const parts = sign && target.kind === "device" && GRANTED_AGENT_CHANNELS.has(channel) ? agentCallParts(given) : undefined
      if (parts && sign && target.kind === "device") {
        const auth = await sign(target.device, { thread: parts.thread, apex: parts.thread, action: channel, digest: await agentCallDigest(channel, parts.bare) }).catch(() => undefined)
        if (auth) args = withAuth(parts, auth)
        else log.info("place call has no signature", { correlationId, stage: "sign", target: target.kind, outcome: "unsigned" })
      }
      const actor: Actor = { kind: "client", client: "desktop", deviceId }
      const runtime = target.kind === "device" ? `d-${target.device}` : undefined
      const passive = how?.passive === true
      const send = gatewayHostCalls(session, runtime ? { runtimeId: runtime, actor, ...(passive && { passive }) } : { threadId: target.kind === "cloud" ? target.thread : "", actor, ...(passive && { passive }) }).call(channel, args, correlationId)
      return decodeRuntimeValue(await sendWithRepeats(channel, send, { ...(runtime ? { runtime } : target.kind === "cloud" && { threadId: target.thread }), ...(passive && { passive }), correlationId, log }))
    },
    close: () => {
      held?.session.close()
      held = undefined
    },
  }
}
