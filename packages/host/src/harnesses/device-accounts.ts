import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { CloudSignInChain } from "../contracts/cloud-sign-ins.js"
import type { HarnessAccount } from "../contracts/accounts.js"
import type { SelectableAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { apiKeyAccountName, isApiKeyAccount } from "./api-key-accounts.js"
import { chainFingerprint, type CloudSignInPayload } from "./cloud-sign-in.js"

/** Host only. A device can receive a whole pair. Never use this as a machine sign-in. */
export interface DeviceAccount extends CloudSignInChain {
  harness: string
  name: string
  id: string
  kind: "chain" | "key" | "native"
}

export interface DeviceAccountAdapter {
  /** Use local metadata where the Settings list would also start a process or ask a server. */
  list?(): Promise<HarnessAccount[]>
  read(name: string): Promise<CloudSignInChain | null>
  identity(payload: CloudSignInPayload): { kind: DeviceAccount["kind"]; principal: string } | null
  create(name: string, signIn: CloudSignInChain): Promise<void>
  /** Where to write a newer pair for this exact account. */
  env?(name: string): NodeJS.ProcessEnv
}

function savedKey(payload: CloudSignInPayload): string | null {
  const key = payload.savedApiKey
  return typeof key === "string" && key.length <= 4096 && /^[^\s\0]+$/.test(key) ? key : null
}

function identify(capability: SelectableAccountCapability, name: string, signIn: CloudSignInChain): DeviceAccount | null {
  const { payload, label } = signIn
  const key = capability.cloudSignIn?.keySignIn && savedKey(payload)
  const identity = key ? { kind: "key" as const, principal: key } : capability.deviceAccounts?.identity(payload)
  if (!identity?.principal) return null
  const harness = capability.provider
  const { kind, principal } = identity
  const id = createHash("sha256").update(JSON.stringify([harness, kind, principal])).digest("hex")
  return { harness, name, id, kind, payload, label }
}

async function read(capability: SelectableAccountCapability, row: HarnessAccount): Promise<DeviceAccount | null> {
  const { name } = row
  const signIn = isApiKeyAccount(name) && capability.cloudSignIn?.keySignIn
    ? await capability.cloudSignIn.keySignIn(name)
    : await capability.deviceAccounts?.read(name)
  return signIn ? identify(capability, name, { payload: signIn.payload, label: signIn.label ?? row.email ?? null }) : null
}

async function rows(capability: SelectableAccountCapability): Promise<HarnessAccount[]> {
  return capability.deviceAccounts?.list?.() ?? capability.listAccounts(null)
}

function removing(accounts: HarnessAccounts, harness: string, name: string): boolean {
  return existsSync(join(accounts.root.removing(harness), name + ".json"))
}

export async function exportDeviceAccounts(accounts: HarnessAccounts): Promise<DeviceAccount[]> {
  const result: DeviceAccount[] = []
  for (const capability of accounts.capabilities.list()) {
    if (capability.mode !== "selectable" || !(capability.deviceAccounts || capability.cloudSignIn?.keySignIn)) continue
    for (const row of await rows(capability).catch(() => [])) {
      if (row.source !== "mako" || row.signedOut || row.missing || removing(accounts, capability.provider, row.name)) continue
      // An unreadable store must not hide a different account or quote credentials in a parser error.
      const account = await read(capability, row).catch(() => null)
      if (account && !result.some(other => other.id === account.id)) result.push(account)
    }
  }
  return result
}

/** A name is a local pin. Keep it when free, but never use it to decide whose credential to replace. */
export async function importDeviceAccount(
  accounts: HarnessAccounts, incoming: DeviceAccount, current: () => boolean, expected?: string,
): Promise<string | null> {
  const { harness, id, kind, payload, label } = incoming
  const capability = accounts.capabilities.get(harness)
  if (!current() || capability?.mode !== "selectable") return null
  const verified = identify(capability, incoming.name, incoming)
  if (!verified || verified.id !== id || verified.kind !== kind) return null
  return accounts.changing(harness, null, async () => {
    const adapter = capability.deviceAccounts
    const listed = await rows(capability)
    for (const row of listed) {
      const local = await read(capability, row)
      if (local?.id !== id) continue
      if (!current() || removing(accounts, harness, row.name)) return null
      if (expected === undefined) return row.name
      const mirror = capability.cloudSignIn?.mirror
      const token = mirror?.token(local.payload)
      if (!mirror || !adapter?.env || !token || chainFingerprint(token) !== expected) return null
      const env = adapter.env(row.name)
      const write = () => current() ? mirror.write(env, { label, payload }, expected, !!mirror.hold) : Promise.resolve(false)
      return (await (mirror.hold ? mirror.hold(env, write, 2_000) : write())) ? row.name : null
    }
    if (expected !== undefined) return null
    const selected = await accounts.root.readSelection(harness)
    const free = (name: string) => name !== selected && !listed.some(row => row.name === name)
      && !existsSync(accounts.root.dir(harness, name)) && !removing(accounts, harness, name)
    const safe = kind === "key" ? isApiKeyAccount(incoming.name) : /^account-[a-f0-9]{8}$/.test(incoming.name)
    const name = safe && free(incoming.name) ? incoming.name : kind === "key" ? apiKeyAccountName() : "account-" + randomUUID().slice(0, 8)
    if (!free(name) || !current()) return null
    const key = savedKey(payload)
    if (kind === "key" && key && capability.addApiKey && capability.cloudSignIn?.keySignIn) await capability.addApiKey(name, key)
    else if (adapter) await adapter.create(name, { label, payload })
    else return null
    return name
  }).catch(() => null)
}
