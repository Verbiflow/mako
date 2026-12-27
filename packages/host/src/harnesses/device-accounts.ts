import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { stableJsonText } from "../contracts/automations.js"
import { CloudSignInSchema, type CloudSignIn } from "../contracts/cloud-sign-ins.js"
import type { JsonValue } from "../contracts/json.js"
import type { HarnessAccount } from "../contracts/accounts.js"
import type { ProviderAccountCapability, SelectableAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { readOptionalFile } from "./accounts-common.js"
import { CloudKeyPayloadSchema, apiKeyAccountName, isApiKeyAccount } from "./api-key-accounts.js"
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
  list(mayRefresh?: (entry: DeviceAccount) => boolean | Promise<boolean>): Promise<DeviceAccount[]>
  clearForeign?(): Promise<boolean>
  apply(entries: DeviceAccount[]): Promise<boolean>
  isImported(harness: string, account: string): Promise<boolean>
}

export interface DeviceAccountAdapter {
  /** Use local metadata where the Settings list would start a process or ask a server. */
  list?(): Promise<HarnessAccount[]>
  read(name: string): Promise<CloudSignInExport | null>
  identity(payload: CloudSignInPayload): { kind: DeviceAccount["kind"]; principal: string; payload: CloudSignInPayload; expiresAt: string | null } | null
  /** Fields a renewal actually replaces when profile metadata lives separately. */
  access?(payload: CloudSignInPayload): JsonValue
  create(name: string, signIn: CloudSignInExport): Promise<void>
  update?(name: string, signIn: CloudSignInExport): Promise<void>
}

const digest = (value: JsonValue) => createHash("sha256").update(stableJsonText(value)).digest("hex")
const accountName = /^account-[a-f0-9]{8}$/
const Origins = z.lazy(() => z.array(z.object({
  account: z.string().refine(name => accountName.test(name) || isApiKeyAccount(name)),
  scope: z.string(),
  id: z.string(),
  written: z.string().optional(),
  previous: z.string().optional(),
})))

/** A wake, a timer and a settings change can all ask this host for the same account at once. */
interface Renewal {
  credential: string
  retryAt: number
  delay: number
  pending?: Promise<void>
}
const renewals = new WeakMap<HarnessAccounts, Map<string, Renewal>>()

async function renew(accounts: HarnessAccounts, capability: SelectableAccountCapability, entry: DeviceAccount): Promise<void> {
  const attempts = renewals.get(accounts) ?? new Map<string, Renewal>()
  renewals.set(accounts, attempts)
  const key = entry.harness + ":" + entry.account
  const last = attempts.get(key)
  if (last?.pending) return last.pending
  const credential = digest(entry.signIn.payload)
  const same = last?.credential === credential
  if (same && Date.now() < last.retryAt) return
  // UsageProbes owns failed native starts. A successful start can still leave the same access unchanged.
  // Space out those checks too, without retrying inside the provider's five-minute failed-start hold.
  const delay = same ? Math.min(last.delay * 2, 30 * 60_000) : 5 * 60_000
  const attempt: Renewal = { credential, delay, retryAt: Date.now() + delay }
  attempts.set(key, attempt)
  const work = Promise.resolve().then(async () => {
    if (capability.refreshForExport) await capability.refreshForExport(entry.account)
    else await accounts.usage.read(entry.harness, entry.account)
  })
  attempt.pending = work.then(() => undefined, () => undefined).finally(() => {
    delete attempt.pending
    attempt.retryAt = Date.now() + delay
  })
  return attempt.pending
}

function savedKey(payload: CloudSignInPayload): string | null {
  const key = CloudKeyPayloadSchema.safeParse(payload).data?.savedApiKey
  return key && !/[\s\0]/.test(key) ? key : null
}

function identify(capability: SelectableAccountCapability, account: string, signIn: CloudSignIn): DeviceAccount | null {
  const { payload } = signIn
  const key = capability.cloudSignIn?.keySignIn && savedKey(payload)
  const identity = key ? { kind: "key" as const, principal: key, payload, expiresAt: null } : capability.deviceAccounts?.identity(payload)
  if (!identity?.principal || identity.expiresAt !== signIn.expiresAt) return null
  const harness = capability.provider
  const { kind, principal } = identity
  const id = digest([harness, kind, principal])
  return { harness, account, id, kind, signIn: { ...signIn, payload: identity.payload } }
}

function stampOf(capability: SelectableAccountCapability, entry: DeviceAccount): string {
  const { payload } = entry.signIn
  return digest(capability.deviceAccounts?.access?.(payload) ?? payload)
}

/** A delayed deletion must still be for the same access, even after a host restart. */
export async function deviceCredentialMatches(capability: SelectableAccountCapability, name: string, expected: string): Promise<boolean> {
  const entry = await read(capability, { name })
  return !!entry && digest([entry.id, stampOf(capability, entry)]) === expected
}

async function read(capability: SelectableAccountCapability, row: Pick<HarnessAccount, "name" | "email">): Promise<DeviceAccount | null> {
  try {
    const { name } = row
    const value = isApiKeyAccount(name) && capability.cloudSignIn?.keySignIn
      ? await capability.cloudSignIn.keySignIn(name)
      : await capability.deviceAccounts?.read(name)
    if (!value) return null
    const signIn = CloudSignInSchema.parse({ ...value, harness: capability.provider, label: value.label ?? row.email ?? null })
    return identify(capability, name, signIn)
  } catch {
    // An invalid credential file can appear verbatim in a parser error.
    throw new Error("A device sign-in could not be read.")
  }
}

export function deviceAccounts(
  accounts: HarnessAccounts, capabilities: ProviderRegistry<ProviderAccountCapability>, scope: string, current: () => boolean,
): DeviceAccounts {
  const root = accounts.root
  const path = (harness: string) => join(root.path, ".device-imports", harness + ".json")
  const origins = async (harness: string) => {
    const raw = await readOptionalFile(path(harness))
    return raw === null ? [] : Origins.parse(JSON.parse(raw))
  }
  const removing = (harness: string, name: string) => existsSync(join(root.removing(harness), name + ".json"))
  const selectable = () => capabilities.list().flatMap(c =>
    c.mode === "selectable" && (c.deviceAccounts || c.cloudSignIn?.keySignIn) ? [c] : [])
  const ensureCurrent = () => {
    if (!current()) throw new Error("The device enrollment changed.")
  }

  async function rows(capability: SelectableAccountCapability): Promise<HarnessAccount[]> {
    // Settings can tolerate an unreadable directory by showing fewer rows. A full replacement cannot.
    await readdir(root.provider(capability.provider)).catch(error => {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw new Error("The device account folder is unavailable.")
    })
    return capability.deviceAccounts?.list?.() ?? capability.listAccounts(null)
  }

  async function list(mayRefresh?: (entry: DeviceAccount) => boolean | Promise<boolean>): Promise<DeviceAccount[]> {
    if (scope === "signed-out") return []
    const result: DeviceAccount[] = []
    for (const capability of selectable()) {
      const harness = capability.provider
      const local = () => root.withMutation(harness, async () => {
        ensureCurrent()
        const imports = await origins(harness)
        const entries: DeviceAccount[] = []
        for (const row of await rows(capability)) {
          if (row.source !== "mako" || row.signedOut || row.missing || removing(harness, row.name) || imports.some(item => item.account === row.name && item.written)) continue
          const entry = await read(capability, row)
          if (!entry || entries.some(other => other.id === entry.id)) continue
          if (entry.account === "default") entry.account = "saved-" + entry.id.slice(0, 16)
          entries.push(entry)
        }
        return entries
      })
      const entries = await local()
      let renewed = false
      for (const entry of entries) {
        if (entry.kind !== "chain" || !entry.signIn.expiresAt || Date.parse(entry.signIn.expiresAt) - Date.now() >= 10 * 60_000) continue
        if (await mayRefresh?.(entry) === false) continue
        ensureCurrent()
        renewed = true
        await renew(accounts, capability, entry)
      }
      // The provider may have refreshed even after an ambiguous result. Publish only what its store now says.
      const fresh = renewed ? await local() : entries
      result.push(...fresh.filter(entry => !entry.signIn.expiresAt || Date.parse(entry.signIn.expiresAt) > Date.now()))
    }
    ensureCurrent()
    return result
  }

  async function reconcile(capability: SelectableAccountCapability, incoming: DeviceAccount[], foreignOnly = false): Promise<boolean> {
    const harness = capability.provider
    const adapter = capability.deviceAccounts
    const owned = await origins(harness)
    if (!incoming.length && !owned.length) return false
    ensureCurrent()
    const listed = await rows(capability)
    const wanted = new Map<string, DeviceAccount>()
    for (const entry of incoming) {
      const prior = wanted.get(entry.id)
      const expiry = entry.signIn.expiresAt ? Date.parse(entry.signIn.expiresAt) : Infinity
      if (expiry <= Date.now() || (prior && (!prior.signIn.expiresAt || Date.parse(prior.signIn.expiresAt) >= expiry))) continue
      wanted.set(entry.id, entry)
    }
    const selected = await root.readSelection(harness)
    const free = (name: string, reservation?: typeof owned[number]) => (name !== selected || reservation?.account === name)
      && !listed.some(row => row.name === name) && !owned.some(origin => origin.account === name && origin !== reservation)
      && !existsSync(root.dir(harness, name)) && !removing(harness, name)
    const save = () => {
      ensureCurrent()
      return publishFile(path(harness), JSON.stringify(owned), { mode: 0o600, dirMode: 0o700 })
    }
    let changed = false
    const local = new Map<string, DeviceAccount>()
    for (const row of listed) {
      if (!incoming.length && !owned.some(origin => origin.account === row.name && (!foreignOnly || origin.scope !== scope))) continue
      const entry = await read(capability, row)
      if (entry) local.set(row.name, entry)
    }
    // A row that was renewed or replaced here belongs to the person. A remote withdrawal must leave it alone.
    for (let index = owned.length - 1; index >= 0; index--) {
      const origin = owned[index]
      if (foreignOnly && origin.scope === scope) continue
      const name = origin.account
      const here = local.get(name)
      const next = origin.scope === scope ? wanted.get(origin.id) : undefined
      const absent = !here && !listed.some(row => row.name === name)
      const stamp = here && stampOf(capability, here)
      if (here && stamp && here.id === origin.id && (origin.written === stamp || origin.previous === stamp)) {
        if (next && !removing(harness, name)) {
          wanted.delete(origin.id)
          if (!adapter?.update || stamp === stampOf(capability, next)) continue
          if (next.signIn.expiresAt && here.signIn.expiresAt && Date.parse(next.signIn.expiresAt) < Date.parse(here.signIn.expiresAt)) continue
          origin.previous = stamp
          origin.written = stampOf(capability, next)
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
        if (await accounts.withdrawImport(capability, name, digest([here.id, stamp]))) changed = true
        if (removing(harness, name)) {
          wanted.delete(origin.id)
          continue
        }
        local.delete(name)
      } else if (!absent) {
        owned.splice(index, 1)
        await save()
        continue
      }
      // The owner omits expired grants. Reserve only the identity and name for a fresh grant in this enrollment.
      if (origin.scope === scope) {
        if (origin.written) {
          delete origin.written
          delete origin.previous
          await save()
        }
        continue
      }
      owned.splice(index, 1)
      await save()
    }
    for (const entry of wanted.values()) {
      if ([...local.values()].some(other => other.id === entry.id)) continue
      const safe = entry.kind === "key" ? isApiKeyAccount(entry.account) : accountName.test(entry.account)
      const reservation = owned.find(item => item.id === entry.id && item.scope === scope && !item.written)
      const preferred = reservation?.account ?? (safe ? entry.account : undefined)
      const name = preferred && free(preferred, reservation) ? preferred : entry.kind === "key" ? apiKeyAccountName() : "account-" + randomUUID().slice(0, 8)
      if (!free(name, reservation)) throw new Error("A device account name was taken.")
      // Record ownership before creating a visible profile, including across a crash between these writes.
      if (reservation) owned.splice(owned.indexOf(reservation), 1)
      owned.push({ scope, account: name, id: entry.id, written: stampOf(capability, entry) })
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
    async clearForeign() {
      ensureCurrent()
      let changed = false
      for (const capability of selectable()) {
        if (!(await origins(capability.provider)).some(origin => origin.scope !== scope)) continue
        if (await accounts.changing(capability.provider, null, () => reconcile(capability, [], true), true)) changed = true
      }
      return changed
    },
    async isImported(harness, account) {
      return !!capabilities.get(harness) && (await origins(harness)).some(item => item.account === account && item.written)
    },
    async apply(entries) {
      ensureCurrent()
      if (scope === "signed-out" && entries.length) throw new Error("This device has signed out.")
      const providers = selectable()
      const valid: DeviceAccount[] = []
      for (const entry of entries) {
        const capability = providers.find(provider => provider.provider === entry.harness)
        if (!capability || entry.harness !== entry.signIn.harness) continue
        try {
          const verified = identify(capability, entry.account, CloudSignInSchema.parse(entry.signIn))
          if (verified?.id === entry.id && verified.kind === entry.kind && digest(verified.signIn.payload) === digest(entry.signIn.payload))
            valid.push(verified)
        } catch {
          // A peer's malformed credential must neither block withdrawals nor reach the logs.
        }
      }
      let changed = false
      for (const capability of providers) {
        const incoming = valid.filter(entry => entry.harness === capability.provider)
        if (!incoming.length && !(await origins(capability.provider)).length) continue
        if (await accounts.changing(capability.provider, null, () => reconcile(capability, incoming), true)) changed = true
      }
      ensureCurrent()
      return changed
    },
  }
}
