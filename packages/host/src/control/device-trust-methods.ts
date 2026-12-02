import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import { DeviceTrustActSchema, type DeviceTrustAct } from "../contracts/device-trust.js"
import type { DeviceTrustHost } from "./device-trust.js"

/**
 * Settings › Devices' device grants (`DeviceTrustHost`): read and changed from this device's own windows alone. A call
 * from another device or the cloud reads nothing and answers nothing, so no Thread elsewhere can grant itself.
 */
export function declareDeviceTrustMethods(methods: MethodTable, trust: () => DeviceTrustHost | undefined): void {
  const own = () => {
    if (hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("Only this device's own windows read or change its device grants.")
    const held = trust()
    if (!held) throw new Error("This host keeps no device grants.")
    return held
  }
  methods.handle("mako:device-trust", () => own().view())
  methods.handle("mako:device-trust-act", (act: DeviceTrustAct) => own().act(DeviceTrustActSchema.parse(act)))
}
