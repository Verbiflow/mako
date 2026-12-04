import { apexFinCallDigest, type ApexFinCall } from "@mako/protocol/apex-cloud"
import { capabilityOf, DeviceCallAuthSchema, type DeviceCallAuth, type DeviceTrust, type TrustPostAnswer } from "@mako/protocol/device-trust"
import type { Json } from "@mako/protocol"
import { agentCallDigest, agentCallParts, GRANTED_AGENT_CHANNELS } from "../contracts/agent-call-trust.js"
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
    actsAlways: () => access.actsAlways(),
    setActAlways: async (on) => void await access.setActAlways(on),
    prompt: options.prompt,
    // A checkout's host only: a proof's shorter grants and asks, and its second look at each request as a replay.
    ...(!options.packaged && Number(process.env.MAKO_DEVICE_GRANT_MS) > 0 && { grantMs: Number(process.env.MAKO_DEVICE_GRANT_MS) }),
    ...(!options.packaged && Number(process.env.MAKO_DEVICE_ASK_MS) > 0 && { askWaitMs: Number(process.env.MAKO_DEVICE_ASK_MS) }),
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
/** One agents call from elsewhere, checked and written down in the device's audit like any call from elsewhere. */
async function checkedAgentCall(parts: DeviceTrustParts, call: { via: string; thread: string; label: string; auth: DeviceCallAuth | undefined; channel: string; what: string; digest: () => Promise<string> }): Promise<{ run: true } | { run: false; refusal: string; why: string }> {
  const began = performance.now()
  const outcome = await parts.trust.check({
    via: call.via,
    thread: call.thread,
    label: call.label,
    ...(call.auth && { auth: call.auth }),
    action: call.channel,
    needs: capabilityOf(call.channel),
    digest: call.digest,
  })
  const grant = outcome.grant
  parts.access.record({
    at: new Date().toISOString(),
    from: call.via.startsWith("cloud:") ? "cloud" : "device",
    via: call.via.slice(call.via.indexOf(":") + 1),
    thread: call.thread,
    label: call.label,
    tier: "apex",
    action: call.channel.replace(/^mako:/, ""),
    what: call.what,
    outcome: outcome.run ? "done" : "refused",
    ...(!outcome.run && { why: outcome.why.slice(0, 300) }),
    ms: Math.round(performance.now() - began),
    trust: outcome.run ? outcome.trust : "refused",
    ...(outcome.refusal && { refusal: outcome.refusal }),
    ...(grant && { grant: grant.id, scope: `${grant.scope.kind === "apex" ? "Apex" : "Thread"} ${grant.scope.label}`.slice(0, 200) }),
  })
  return outcome.run ? { run: true } : { run: false, refusal: outcome.refusal, why: outcome.why }
}

/**
 * A cloud Apex's relayed call on one of its Fins here (`mako:apex-fin-call`), held to the grant this device gave it,
 * as a control call from elsewhere is, and written down in the same audit.
 */
export function relayedTrust(parts: DeviceTrustParts, call: ApexFinCall, label: string, cloudThread: string): Promise<{ run: true } | { run: false; refusal: string; why: string }> {
  return checkedAgentCall(parts, { via: `cloud:${cloudThread}`, thread: call.caller.thread, label, auth: DeviceCallAuthSchema.safeParse(call.caller.auth).data, channel: call.channel, what: `Fin ${call.child}`, digest: () => apexFinCallDigest(call) })
}

/**
 * An Apex on another of the person's devices placing or driving its Fins here (`agent-call-trust.ts`), held to the
 * grant this device gave that Apex: a refusal to answer with, or undefined to go on. A call that isn't one of those
 * that act here goes on.
 */
export async function agentCallTrust(parts: DeviceTrustParts, via: string, channel: string, args: Json[], label: (apex: string) => string): Promise<{ refused: "access"; why: string } | undefined> {
  if (!GRANTED_AGENT_CHANNELS.has(channel)) return undefined
  const read = agentCallParts(args, (value) => DeviceCallAuthSchema.safeParse(value).data)
  if (!read) return undefined
  const outcome = await checkedAgentCall(parts, { via, thread: read.thread, label: label(read.thread), auth: read.auth, channel, what: channel === "mako:agents-place" ? "placed a Fin" : "a Fin of its own", digest: () => agentCallDigest(channel, read.bare) })
  return outcome.run ? undefined : { refused: "access", why: `This device refused it (${outcome.refusal}): ${outcome.why}` }
}
