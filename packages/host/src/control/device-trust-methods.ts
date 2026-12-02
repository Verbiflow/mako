import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import { DeviceTrustActSchema, type DeviceTrustAct } from "../contracts/device-trust.js"
import type { DeviceTrustHost } from "./device-trust.js"
import type { JsonValue } from "../contracts/json.js"

/** A proof's Apex call on another device, through the account as an Apex's own call goes (`placeLink`). */
export type ProofAgentCall = (device: string, channel: "mako:agents-list" | "mako:agents-read", apex: string) => Promise<JsonValue>

/**
 * Settings › Devices' device grants (`DeviceTrustHost`): read and changed from this device's own windows alone. A call
 * from another device or the cloud reads nothing and answers nothing, so no Thread elsewhere can grant itself.
 */
export function declareDeviceTrustMethods(methods: MethodTable, trust: () => DeviceTrustHost | undefined, proofCall?: ProofAgentCall): void {
  const own = () => {
    if (hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Only this device's own windows read or change its device grants.")
    const held = trust()
    if (!held) throw new Error("This host keeps no device grants.")
    return held
  }
  methods.handle("mako:device-trust", () => own().view())
  methods.handle("mako:device-trust-act", (act: DeviceTrustAct) => own().act(DeviceTrustActSchema.parse(act)))
  // A proof's own Apex call to another device, signed and relayed as an Apex's would be: a checkout's host with
  // `MAKO_DEVICE_TRUST_PROOF` alone, never a packaged app's.
  methods.handle("mako:device-trust-proof-call", async (device: string, channel: "mako:agents-list" | "mako:agents-read", apex: string) => {
    own()
    if (!proofCall) throw new Error("Only a proof's host makes this call.")
    return proofCall(device, channel, apex)
  })
}
