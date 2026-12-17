import type { Json } from "@mako/protocol"
import { callDigest, CarriedAuthSchema } from "@mako/protocol/device-trust"
import { z } from "zod"
import { hostClient } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { ControlConfig } from "../control/index.js"
import type { JsonValue } from "../contracts/json.js"
import { SlotsSettingSchema, type SlotsSetting } from "./device-slots.js"

type Permission = "threads" | "api-runs"
type DeviceCaller = (device: string, channel: string, args: readonly Json[]) => Promise<Json | undefined>

// Control supplies the link after the account opens. Keep each host's link with its own method table.
const links = new WeakMap<MethodTable, () => DeviceCaller | undefined>()

export function declareMachineThreadsChoice(methods: MethodTable, call: () => DeviceCaller | undefined): void {
  links.set(methods, call)
}

export type PermissionTrust = Pick<NonNullable<ControlConfig["deviceTrust"]>["trust"], "refresh" | "callerAuth" | "check">

const CHANGE = "mako:device-permission-apply"
const SETTINGS = "device-settings"
const TRUST_REQUIRED = "To change this setting, pair both computers under Trusted devices or change it on the device itself."
const ApiRunsAnswer = z.lazy(() => z.object({ accept: z.boolean() }))

/** The target makes both writes locally. Only its desk or a signed request from another trusted desktop may ask. */
export function declareDevicePermissions(methods: MethodTable, account: {
  deviceId(): Promise<string | undefined>
  setDeviceApiRuns(device: string, accept: boolean): Promise<{ accept: boolean }>
}, trust: () => PermissionTrust | undefined, setSlots: (on: boolean) => Promise<SlotsSetting | null>): void {
  const apply = (device: string, permission: Permission, on: boolean) =>
    permission === "threads" ? setSlots(on) : account.setDeviceApiRuns(device, on)

  const change = async (device: string, permission: Permission, on: boolean) => {
    if (device === await account.deviceId()) return apply(device, permission, on)
    const caller = links.get(methods)?.()
    if (!caller) throw new Error("Sign in to Mako to reach your other devices.")
    const proof = await trust()?.callerAuth(device, { thread: SETTINGS, action: CHANGE, digest: await callDigest([permission, on]) })
    if (!proof) throw new Error(TRUST_REQUIRED)
    return caller(device, CHANGE, [device, permission, on, proof])
  }
  methods.handle("mako:device-threads-set", async (device: string, on: boolean) => SlotsSettingSchema.nullable().parse(await change(device, "threads", on)))
  methods.handle("mako:device-api-runs-set", async (device: string, accept: boolean) => ApiRunsAnswer.parse(await change(device, "api-runs", accept)))

  // This separate channel keeps older hosts from treating a signed request as a legacy unsigned write.
  methods.handle("mako:device-permission-apply", async (device: string, permission: Permission, on: boolean, proof: JsonValue) => {
    const via = /^gateway:(desktop:[^:]+)$/.exec(hostClient())?.[1]
    const verifier = trust()
    if (!via || !verifier || device !== await account.deviceId()) throw new Error(TRUST_REQUIRED)
    const carried = CarriedAuthSchema.parse(proof)
    if (!carried.auth && !carried.hybrid) throw new Error("Device settings require a signed request.")
    await verifier.refresh()
    const checked = await verifier.check({
      via, thread: SETTINGS, label: "Device settings", carried, action: CHANGE,
      needs: undefined, existingOnly: true, digest: () => callDigest([permission, on]),
    })
    if (!checked.run) throw new Error(checked.why)
    if (checked.trust !== "free" || device !== await account.deviceId()) throw new Error(TRUST_REQUIRED)
    return apply(device, permission, on)
  })
}
