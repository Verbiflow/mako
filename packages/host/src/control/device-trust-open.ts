import { apexFinCallDigest, type ApexFinCall } from "@mako/protocol/apex-cloud"
import { capabilityOf, DeviceCallAuthSchema, type DeviceTrust, type TrustPostAnswer } from "@mako/protocol/device-trust"
import type { JsonValue } from "../contracts/json.js"
import type { Keychain } from "../base/keychain.js"
import { hostLog, type HostLogFields } from "../base/host-log.js"
import { DeviceAccess } from "./device-access.js"
import { DeviceKeys, deviceKeyHelper } from "./device-key.js"
import { DeviceTrustHost, type TrustAccount, type TrustFacts, type TrustPrompt } from "./device-trust.js"
import { pinnedPlatformKeys } from "./platform-keys.js"

/** What device grants read of this host's account (usage's `CloudAccount`): who it is, and the account's device trust. */
export interface TrustCloud {
  deviceId(): Promise<string | undefined>
  accountId?(): string | undefined
  cloudOrigin?(): string | undefined
  devices?(): Promise<{ devices: Array<{ id: string; name: string }> }>
  deviceTrust?(): Promise<DeviceTrust | null>
  postDeviceTrust?(path: string, body: JsonValue, method?: "POST" | "DELETE"): Promise<TrustPostAnswer>
}

/** This device's switch and audit for Threads elsewhere, and its grants: made as the host starts, light, before control. */
export type DeviceTrustParts = { access: DeviceAccess; trust: DeviceTrustHost }

/**
 * Device grants for this host: its key (the Secure Enclave helper on a Mac, else `keychain`, else a file), its account
 * as the person's key list and grants live there, and the native prompt when a desktop is attached.
 */
export function openDeviceTrust(options: {
  userRoot: string
  appRoot: string
  packaged: boolean
  keychain: Keychain | undefined
  account: () => TrustCloud | undefined
  prompt: TrustPrompt
  changed: () => void
}): DeviceTrustParts {
  const access = new DeviceAccess(options.userRoot)
  const log = (message: string, fields?: HostLogFields) => hostLog("device-trust", message, fields)
  const helper = deviceKeyHelper(options)
  const keys = new DeviceKeys({ userRoot: options.userRoot, ...(options.keychain && { keychain: options.keychain }), helper: () => helper }, log)
  /** This device's name as the account lists it, read once a sign-in (and again at most every few minutes when it couldn't be). */
  let named: { device: string; name: string; at: number; read: boolean } | undefined
  const account: TrustAccount = {
    facts: async (): Promise<TrustFacts | undefined> => {
      const cloud = options.account()
      if (!cloud) return undefined
      await helper
      const device = await cloud.deviceId().catch(() => undefined)
      const id = cloud.accountId?.()
      const env = cloud.cloudOrigin?.()
      if (!device || !id || !env) return undefined
      if (named?.device !== device || (!named.read && Date.now() - named.at > 5 * 60_000)) {
        const listed = await cloud.devices?.().catch(() => undefined)
        const name = listed?.devices.find((each) => each.id === device)?.name
        named = { device, name: name ?? "This device", at: Date.now(), read: name !== undefined }
      }
      return { env, account: id, device, name: named.name }
    },
    read: async () => (await options.account()?.deviceTrust?.()) ?? null,
    post: async (path, body, method) => {
      const cloud = options.account()
      return cloud?.postDeviceTrust ? cloud.postDeviceTrust(path, body, method) : { ok: false, why: "This device isn't signed in to Mako." }
    },
    devices: async () => ((await options.account()?.devices?.())?.devices ?? []).map((device) => ({ id: device.id, name: device.name })),
  }
  const trust = new DeviceTrustHost({
    userRoot: options.userRoot,
    keys,
    account,
    platform: (env) => pinnedPlatformKeys(env, !options.packaged),
    mode: () => access.protection(),
    setMode: async (mode) => void await access.setProtection(mode),
    prompt: options.prompt,
    // A checkout's host only: a proof's shorter grants, and its second look at each request as a replay.
    ...(!options.packaged && Number(process.env.MAKO_DEVICE_GRANT_MS) > 0 && { grantMs: Number(process.env.MAKO_DEVICE_GRANT_MS) }),
    ...(!options.packaged && process.env.MAKO_DEVICE_TRUST_PROOF === "1" && { replayProof: true }),
    changed: options.changed,
    log,
  })
  return { access, trust }
}

/**
 * A cloud Apex's relayed call on one of its Fins here (`mako:apex-fin-call`), held to the grant this device gave it,
 * as a control call from elsewhere is, and written down in the same audit.
 */
export async function relayedTrust(parts: DeviceTrustParts, call: ApexFinCall, label: string, cloudThread: string): Promise<{ run: true } | { run: false; refusal: string; why: string }> {
  const began = performance.now()
  const auth = DeviceCallAuthSchema.safeParse(call.caller.auth).data
  const outcome = await parts.trust.check({
    via: `cloud:${cloudThread}`,
    thread: call.caller.thread,
    label,
    ...(auth && { auth }),
    action: call.channel,
    needs: capabilityOf(call.channel),
    digest: () => apexFinCallDigest(call),
  })
  const grant = outcome.grant
  parts.access.record({
    at: new Date().toISOString(),
    from: "cloud",
    via: cloudThread,
    thread: call.caller.thread,
    label,
    tier: "apex",
    action: call.channel.replace(/^mako:/, ""),
    what: `Fin ${call.child}`,
    outcome: outcome.run ? "done" : "refused",
    ...(!outcome.run && { why: outcome.why.slice(0, 300) }),
    ms: Math.round(performance.now() - began),
    trust: outcome.run ? outcome.trust : "refused",
    ...(outcome.refusal && { refusal: outcome.refusal }),
    ...(grant && { grant: grant.id, scope: `${grant.scope.kind === "apex" ? "Apex" : "Thread"} ${grant.scope.label}`.slice(0, 200) }),
  })
  return outcome.run ? { run: true } : { run: false, refusal: outcome.refusal, why: outcome.why }
}
