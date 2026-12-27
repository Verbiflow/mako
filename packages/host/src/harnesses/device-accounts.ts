import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { stableJsonText } from "../contracts/automations.js"
import { CloudSignInSchema, type CloudSignIn } from "../contracts/cloud-sign-ins.js"
import type { HarnessAccount } from "../contracts/accounts.js"
import type { ProviderAccountCapability, SelectableAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { readOptionalFile } from "./accounts-common.js"
import { apiKeyAccountName, isApiKeyAccount } from "./api-key-accounts.js"
import type { CloudSignInExport, CloudSignInPayload } from "./cloud-sign-in.js"
import type { ProviderRegistry } from "./registry.js"

export interface DeviceAccount {
  harness: string
  account: string
  id: string
  kind: "chain" | "key" | "native"
  signIn: CloudSignIn
}

export interface DeviceAccounts {
  list(): Promise<DeviceAccount[]>
  apply(entries: DeviceAccount[]): Promise<boolean>
  isImported(harness: string, account: string): Promise<boolean>
}

export interface DeviceAccountAdapter {
  /** Use local metadata where the Settings list would start a process or ask a server. */
  list?(): Promise<HarnessAccount[]>
  read(name: string): Promise<CloudSignInExport | null>
  identity(payload: CloudSignInPayload): { kind: DeviceAccount["kind"]; principal: string } | null
  create(name: string, signIn: CloudSignInExport): Promise<void>
  update?(name: string, signIn: CloudSignInExport): Promise<void>
}

const digest = (value: unknown) => createHash("sha256").update(stableJsonText(value)).digest("hex")
const accountName = /^account-[a-f0-9]{8}$/
const Origin = z.object({
  account: z.string().refine(name => accountName.test(name) || isApiKeyAccount(name)),
  scope: z.string(),
  id: z.string(),
  written: z.string(),
  previous: z.string().optional(),
})
type Origin = z.infer<typeof Origin>

function savedKey(payload: CloudSignInPayload): string | null {
  const key = payload.savedApiKey
  return typeof key === "string" && key.length <= 4096 && /^[^\s\0]+$/.test(key) ? key : null
}

function identify(capability: SelectableAccountCapability, account: string, signIn: CloudSignIn): DeviceAccount | null {
  const { payload } = signIn
  const key = capability.cloudSignIn?.keySignIn && savedKey(payload)
  const identity = key ? { kind: "key" as const, principal: key } : capability.deviceAccounts?.identity(payload)
  if (!identity?.principal) return null
  const harness = capability.provider
  const { kind, principal } = identity
  const id = digest([harness, kind, principal])
  return { harness, account, id, kind, signIn }
}

async function read(capability: SelectableAccountCapability, row: HarnessAccount): Promise<DeviceAccount | null> {
  const { name } = row
  const value = isApiKeyAccount(name) && capability.cloudSignIn?.keySignIn
    ? await capability.cloudSignIn.keySignIn(name)
    : await capability.deviceAccounts?.read(name)
  if (!value) return null
  const signIn = CloudSignInSchema.parse({ ...value, harness: capability.provider, label: value.label ?? row.email ?? null })
  return identify(capability, name, signIn)
}

async function rows(capability: SelectableAccountCapability): Promise<HarnessAccount[]> {
  return capability.deviceAccounts?.list?.() ?? capability.listAccounts(null)
}

export function deviceAccounts(
  accounts: HarnessAccounts, capabilities: ProviderRegistry<ProviderAccountCapability>, scope: string, current: () => boolean,
): DeviceAccounts {
  const refreshed = new Map<string, number>()
  const root = accounts.root
  const path = (harness: string) => join(root.path, ".device-imports", harness + ".json")
  const origins = async (harness: string) => {
    const raw = await readOptionalFile(path(harness))
    return raw === null ? [] : Origin.array().parse(JSON.parse(raw))
  }
  const removing = (harness: string, name: string) => existsSync(join(root.removing(harness), name + ".json"))
  const selectable = () => capabilities.list().filter((c): c is SelectableAccountCapability =>
    c.mode === "selectable" && !!(c.deviceAccounts || c.cloudSignIn?.keySignIn))
  const ensureCurrent = () => {
    if (!current()) throw new Error("The device enrollment changed.")
  }

  async function list(): Promise<DeviceAccount[]> {
    const result: DeviceAccount[] = []
    for (const capability of selectable()) {
      const harness = capability.provider
      const local = () => root.withMutation(harness, async () => {
        ensureCurrent()
        const imports = await origins(harness)
        const entries: DeviceAccount[] = []
        for (const row of await rows(capability)) {
          if (row.source !== "mako" || row.signedOut || row.missing || removing(harness, row.name) || imports.some(item => item.account === row.name)) continue
          const entry = await read(capability, row)
          if (!entry || entries.some(other => other.id === entry.id)) continue
          if (entry.account === "default") entry.account = "saved-" + entry.id.slice(0, 16)
          entries.push(entry)
        }
        return entries
      })
      const entries = await local()
      const due = entries.filter(entry => entry.kind === "chain" && entry.signIn.expiresAt && Date.parse(entry.signIn.expiresAt) - Date.now() < 600_000
        && Date.now() - (refreshed.get(entry.id) ?? 0) > 300_000)
      for (const entry of due) {
        ensureCurrent()
        refreshed.set(entry.id, Date.now())
        if (capability.refreshForExport) await capability.refreshForExport(entry.account).catch(() => undefined)
        else await accounts.usage.read(harness, entry.account)
      }
      result.push(...(due.length ? await local() : entries))
    }
    ensureCurrent()
    return result
  }

  async function reconcile(capability: SelectableAccountCapability, incoming: DeviceAccount[]): Promise<boolean> {
    const harness = capability.provider
    const adapter = capability.deviceAccounts
    const owned = await origins(harness)
    if (!incoming.length && !owned.length) return false
    const listed = await rows(capability)
    const wanted = new Map(incoming.map(entry => [entry.id, entry]))
    const selected = await root.readSelection(harness)
    const free = (name: string) => name !== selected && !listed.some(row => row.name === name)
      && !owned.some(origin => origin.account === name) && !existsSync(root.dir(harness, name)) && !removing(harness, name)
    const save = () => publishFile(path(harness), JSON.stringify(owned), { mode: 0o600, dirMode: 0o700 })
    let changed = false
    const local = new Map<string, DeviceAccount>()
    for (const row of listed) {
      const entry = await read(capability, row)
      if (entry) local.set(row.name, entry)
    }
    // A row that was renewed or replaced here belongs to the person. A remote withdrawal must leave it alone.
    for (const origin of [...owned]) {
      const name = origin.account
      const here = local.get(name)
      const next = origin.scope === scope ? wanted.get(origin.id) : undefined
      const stamp = here && digest(here.signIn.payload)
      if (here && here.id === origin.id && (origin.written === stamp || origin.previous === stamp)) {
        if (next) {
          wanted.delete(origin.id)
          if (!adapter?.update || stamp === digest(next.signIn.payload)) continue
          origin.previous = stamp
          origin.written = digest(next.signIn.payload)
          await save()
          ensureCurrent()
          await adapter.update(name, next.signIn)
          delete origin.previous
          await save()
          accounts.usage.forget(harness, name)
          changed = true
          continue
        }
        ensureCurrent()
        await capability.removeAccount(name)
        accounts.usage.forget(harness, name)
        local.delete(name)
        changed = true
      }
      owned.splice(owned.indexOf(origin), 1)
      await save()
    }
    for (const entry of wanted.values()) {
      if ([...local.values()].some(other => other.id === entry.id)) continue
      const safe = entry.kind === "key" ? isApiKeyAccount(entry.account) : accountName.test(entry.account)
      const name = safe && free(entry.account) ? entry.account : entry.kind === "key" ? apiKeyAccountName() : "account-" + randomUUID().slice(0, 8)
      if (!free(name)) throw new Error("A device account name was taken.")
      // Record ownership before creating a visible profile, including across a crash between these writes.
      owned.push({ scope, account: name, id: entry.id, written: digest(entry.signIn.payload) })
      await save()
      ensureCurrent()
      const key = savedKey(entry.signIn.payload)
      if (entry.kind === "key" && key && capability.addApiKey && capability.cloudSignIn?.keySignIn) await capability.addApiKey(name, key)
      else if (adapter) await adapter.create(name, entry.signIn)
      else throw new Error("This harness cannot import the sign-in.")
      changed = true
    }
    return changed
  }

  return {
    list,
    async isImported(harness, account) {
      return !!capabilities.get(harness) && (await origins(harness)).some(item => item.account === account)
    },
    async apply(entries) {
      ensureCurrent()
      const providers = selectable()
      for (const entry of entries) {
        const capability = providers.find(provider => provider.provider === entry.harness)
        if (!capability) continue
        const verified = identify(capability, entry.account, CloudSignInSchema.parse(entry.signIn))
        if (entry.harness !== entry.signIn.harness || !verified || verified.id !== entry.id || verified.kind !== entry.kind)
          throw new Error("A device account has an invalid sign-in.")
      }
      let changed = false
      for (const capability of providers) {
        const incoming = entries.filter(entry => entry.harness === capability.provider)
        if (!incoming.length && !(await origins(capability.provider)).length) continue
        if (await accounts.changing(capability.provider, null, () => reconcile(capability, incoming))) changed = true
      }
      ensureCurrent()
      return changed
    },
  }
}
