import type { SharedSlot } from "./scoped-usage.js"
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { stableJsonText } from "../contracts/automations.js"
import { CloudSignInSchema, type CloudSignIn, type CloudSignInChain } from "../contracts/cloud-sign-ins.js"
import type { JsonValue } from "../contracts/json.js"
import type { HarnessAccount } from "../contracts/accounts.js"
import type { ProviderAccountCapability, SelectableAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { loginPending, readOptionalFile, type AccountRoot } from "./accounts-common.js"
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
  list(mayRefresh?: (entry: DeviceAccount) => boolean | Promise<boolean>, includeExpired?: boolean, published?: (entry: DeviceAccount, slot: SharedSlot) => void): Promise<DeviceAccount[]>
  clearForeign?(): Promise<boolean>
  apply(entries: DeviceAccount[], imported?: (index: number, slot: SharedSlot) => void): Promise<boolean>
  isImported(harness: string, account: string): Promise<boolean>
}

type LocalSignIn = CloudSignInExport & { renewalFingerprint?: string }

export interface DeviceAccountAdapter {
  /** Use local metadata where the Settings list would start a process or ask a server. */
  list?(): Promise<HarnessAccount[]>
  /** A rotating grant without a public subject can prove continuity locally with its renewal fingerprint. */
  opaque?: DeviceAccount["kind"]
  /** Only a default backed by the actual saved credential can resolve a shared choice. */
  savedDefault?(): Promise<boolean>
  read(name: string): Promise<LocalSignIn | null>
  identity(payload: CloudSignInPayload): { kind: DeviceAccount["kind"]; principal: string; portableIdentity?: string; proof?: string; payload: CloudSignInPayload; expiresAt: string | null } | null
  /** Fields a renewal actually replaces when profile metadata lives separately. */
  access?(payload: CloudSignInPayload): JsonValue
  create(name: string, signIn: CloudSignInExport): Promise<void>
  /** Additional identity requirements before handing renewal to another owner. */
  offlineEligible?(payload: CloudSignInPayload): boolean
  /** Under the caller's account lease, take the native lock and replace only the exact source login. */
  writeAccess?(name: string, expected: CloudSignInChain, next: CloudSignInExport): Promise<boolean>
  update?(name: string, signIn: CloudSignInExport): Promise<void>
}

const digest = (value: JsonValue) => createHash("sha256").update(stableJsonText(value)).digest("hex")
const accountName = /^account-[a-f0-9]{8}$/
const LoginId = z.lazy(() => z.uuidv4())
const Origins = z.lazy(() => z.array(z.object({
  account: z.string().refine(name => accountName.test(name) || isApiKeyAccount(name)),
  scope: z.string(),
  id: z.string(),
  login: LoginId.optional(),
  written: z.string().optional(),
  previous: z.string().optional(),
})))

function originsPath(root: AccountRoot, harness: string) {
  return join(root.path, ".device-imports", harness + ".json")
}

export async function deviceOrigins(root: AccountRoot, harness: string) {
  const raw = await readOptionalFile(originsPath(root, harness))
  return raw === null ? [] : Origins.parse(JSON.parse(raw))
}

/** The account lease prevents a new import or removal during the native compare and write. */
export async function writableSource(root: AccountRoot, provider: string, name: string): Promise<boolean> {
  if (name === "default" || isApiKeyAccount(name)) return false
  const dir = root.dir(provider, name)
  return existsSync(dir) && !loginPending(dir)
    && !existsSync(join(root.removing(provider), name + ".json"))
    && !(await deviceOrigins(root, provider)).some(origin => origin.account === name && origin.written)
}

function savedKey(payload: CloudSignInPayload): string | null {
  const key = CloudKeyPayloadSchema.safeParse(payload).data?.savedApiKey
  return key && !/[\s\0]/.test(key) ? key : null
}

// The legacy digest belongs only to the sealed credential exchange. Fin preferences use the random login ID.
interface LocalEntry extends DeviceAccount {
  index?: number
  login?: string
  renewalFingerprint?: string
}

async function bindOnce(path: string, value: string): Promise<string> {
  const existing = await readOptionalFile(path)
  if (existing !== null) return existing
  try {
    await publishFile(path, value, { mode: 0o600, dirMode: 0o700, exclusive: true })
    return value
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    return (await readOptionalFile(path)) ?? ""
  }
}

function opaque(capability: SelectableAccountCapability, entry: DeviceAccount) {
  return entry.kind !== "chain" || capability.deviceAccounts?.opaque === "chain"
}

// Even after withdrawal or restart a peer cannot bind the same ID to a different key.
async function bound(root: AccountRoot, login: string, id: string) {
  return await bindOnce(join(root.path, ".device-logins", login), id) === id
}

async function sourceLogin(root: AccountRoot, entry: LocalEntry) {
  const binding = entry.kind === "chain" ? digest([entry.id, entry.renewalFingerprint ?? entry.signIn.payload]) : entry.id
  // Filesystem errors include the path, whose private lookup key must stay out of logs.
  const login = LoginId.parse(await bindOnce(join(root.path, ".device-logins", binding), randomUUID()).catch(() => {
    throw new Error("The saved login could not be identified.")
  }))
  if (!await bound(root, login, entry.id)) throw new Error("The shared login changed.")
  return login
}

// Old receivers validate the digest, then allocate a local slot for an unfamiliar name. A slot hint
// lets newer receivers keep the original name where safe. Neither receiver launches the synthetic name.
const sharedPrefix = "shared."
function publicationName(entry: DeviceAccount, login: string) {
  const hint = accountName.test(entry.account) || isApiKeyAccount(entry.account) ? entry.account : "saved"
  return sharedPrefix + login + "." + hint
}

async function sharedEntry(root: AccountRoot, entry: DeviceAccount): Promise<LocalEntry | null> {
  const separator = entry.account.indexOf(".", sharedPrefix.length)
  if (separator < 0) return null
  const login = entry.account.slice(sharedPrefix.length, separator)
  const local = { ...entry, account: entry.account.slice(separator + 1), login }
  if (!LoginId.safeParse(login).success || publicationName(local, login) !== entry.account) return null
  return await bound(root, login, entry.id) ? local : null
}

export async function identifyDeviceLogins(root: AccountRoot, capability: SelectableAccountCapability, rows: HarnessAccount[], purpose: "catalog" | "fin") {
  const adapter = capability.deviceAccounts
  const candidates = rows.filter(row => !row.portableIdentity && !row.missing && !row.signedOut &&
    (row.source === "mako" ? isApiKeyAccount(row.name) || adapter?.opaque : row.name === "default" && adapter?.savedDefault))
  if (!candidates.length) return
  const origins = await deviceOrigins(root, capability.provider)
  // An unreadable credential must only disable its own choice.
  await Promise.allSettled(candidates.map(async row => {
    if (row.name === "default" && !await adapter?.savedDefault?.()) return
    const entry = await read(capability, row)
    if (!entry || !opaque(capability, entry) || (entry.signIn.expiresAt && Date.parse(entry.signIn.expiresAt) <= Date.now())) return
    const origin = origins.find(item => item.account === row.name && item.written)
    if (origin && (origin.id !== entry.id || origin.written !== stampOf(capability, entry))) return
    const login = origin ? origin.login : await sourceLogin(root, entry)
    if (!login) return
    // A key can be replaced while the first read or its provenance is in flight. Only a
    // launch needs this second read. Catalog refreshes remain a single pass.
    if (purpose === "fin") {
      const current = await read(capability, row)
      if (!current || current.id !== entry.id || current.renewalFingerprint !== entry.renewalFingerprint
        || stampOf(capability, current) !== stampOf(capability, entry)) return
      if (row.name === "default" && !await adapter?.savedDefault?.()) return
      if (origin && !(await deviceOrigins(root, capability.provider)).some(item => item.account === row.name
        && item.scope === origin.scope && item.login === login && item.written === origin.written)) return
    }
    row.portableIdentity = digest(["device-login", entry.harness, login])
  }))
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

function sharedSlot(capability: SelectableAccountCapability, entry: LocalEntry, name: string): SharedSlot | undefined {
  if (isApiKeyAccount(name)) return
  const identity = capability.deviceAccounts?.identity(entry.signIn.payload)
  const portableIdentity = entry.login ? digest(["device-login", entry.harness, entry.login]) : identity?.portableIdentity
  const proof = entry.login ? identity?.proof : identity?.portableIdentity
  if (!portableIdentity || !proof) return
  return { name, harness: entry.harness, portableIdentity, proof, expiresAt: entry.signIn.expiresAt ? Date.parse(entry.signIn.expiresAt) : Infinity }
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

async function read(capability: SelectableAccountCapability, row: Pick<HarnessAccount, "name" | "email">): Promise<LocalEntry | null> {
  try {
    const { name } = row
    const value: LocalSignIn | null | undefined = isApiKeyAccount(name) && capability.cloudSignIn?.keySignIn
      ? await capability.cloudSignIn.keySignIn(name)
      : await capability.deviceAccounts?.read(name)
    if (!value) return null
    const signIn = CloudSignInSchema.parse({ payload: value.payload, expiresAt: value.expiresAt, harness: capability.provider, label: value.label ?? row.email ?? null })
    const entry: LocalEntry | null = identify(capability, name, signIn)
    if (entry && value.renewalFingerprint) entry.renewalFingerprint = value.renewalFingerprint
    return entry
  } catch {
    // An invalid credential file can appear verbatim in a parser error.
    throw new Error("A device sign-in could not be read.")
  }
}

export function deviceAccounts(
  accounts: HarnessAccounts, capabilities: ProviderRegistry<ProviderAccountCapability>, scope: string, current: () => boolean,
): DeviceAccounts {
  const root = accounts.root
  const path = (harness: string) => originsPath(root, harness)
  const origins = (harness: string) => deviceOrigins(root, harness)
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

  async function list(mayRefresh?: (entry: DeviceAccount) => boolean | Promise<boolean>, includeExpired = false, published?: (entry: DeviceAccount, slot: SharedSlot) => void): Promise<DeviceAccount[]> {
    if (scope === "signed-out") return []
    const result: DeviceAccount[] = []
    for (const capability of selectable()) {
      const harness = capability.provider
      const local = () => root.withMutation(harness, async () => {
        ensureCurrent()
        const imports = await origins(harness)
        const entries: LocalEntry[] = []
        for (const row of await rows(capability)) {
          if (row.source !== "mako" || row.signedOut || row.missing || removing(harness, row.name) || imports.some(item => item.account === row.name && item.written)) continue
          const entry = await read(capability, row)
          if (!entry) continue
          const login = opaque(capability, entry) ? await sourceLogin(root, entry) : undefined
          if (entries.some(other => other.id === entry.id && other.login === login)) continue
          entries.push({ harness, account: entry.account, id: entry.id, kind: entry.kind, signIn: entry.signIn, login })
        }
        return entries
      })
      const entries = await local()
      let renewed = false
      for (const entry of entries) {
        if (!capability.renewal || entry.kind !== "chain" || !entry.signIn.expiresAt || Date.parse(entry.signIn.expiresAt) - Date.now() > capability.renewal.leadMs) continue
        if (await mayRefresh?.(entry) === false) continue
        ensureCurrent()
        renewed = true
        await accounts.renewals.renew(capability, entry.account)
      }
      // The provider may have refreshed even after an ambiguous result. Publish only what its store now says.
      const fresh = renewed ? await local() : entries
      for (const entry of fresh) {
        if (!includeExpired && entry.signIn.expiresAt && Date.parse(entry.signIn.expiresAt) <= Date.now()) continue
        // Renewal above needs the actual local slot. Only the publication uses the synthetic name.
        const account = entry.login ? publicationName(entry, entry.login) : entry.account
        const outgoing = { harness, account, id: entry.id, kind: entry.kind, signIn: entry.signIn }
        result.push(outgoing)
        const slot = published && sharedSlot(capability, entry, entry.account)
        if (slot) published(outgoing, slot)
      }
    }
    ensureCurrent()
    return result
  }

  async function reconcile(capability: SelectableAccountCapability, incoming: LocalEntry[], foreignOnly = false, imported?: (index: number, slot: SharedSlot) => void): Promise<boolean> {
    const harness = capability.provider
    const adapter = capability.deviceAccounts
    const owned = await origins(harness)
    if (!incoming.length && !owned.length) return false
    ensureCurrent()
    const listed = await rows(capability)
    const wanted = new Map<string, LocalEntry>()
    for (const entry of incoming) {
      const prior = wanted.get(entry.login ?? entry.id)
      const expiry = entry.signIn.expiresAt ? Date.parse(entry.signIn.expiresAt) : Infinity
      if (expiry <= Date.now() || (prior && (!prior.signIn.expiresAt || Date.parse(prior.signIn.expiresAt) >= expiry))) continue
      wanted.set(entry.login ?? entry.id, entry)
    }
    const accepted = (entry: LocalEntry, name: string) => {
      if (!imported || entry.index === undefined || incoming.some(other => other !== entry && (other.login ?? other.id) === (entry.login ?? entry.id))) return
      const slot = sharedSlot(capability, entry, name)
      if (slot) imported(entry.index, slot)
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
      const absent = !here && !listed.some(row => row.name === name)
      const stamp = here && stampOf(capability, here)
      if (here && stamp && here.id === origin.id && (origin.written === stamp || origin.previous === stamp)) {
        let next = origin.scope === scope ? wanted.get(origin.login ?? origin.id) : undefined
        // A build change can add or remove the UUID. Preserve the slot and any proven choice only
        // for the exact same credential. A shared email cannot connect two rotating grants.
        if (!next && origin.scope === scope) {
          const matches = [...wanted.values()].filter(entry => entry.id === origin.id && (!origin.login || !entry.login)
            && (entry.kind !== "chain" || stampOf(capability, entry) === stamp))
          if (matches.length === 1) next = matches[0]
        }
        if (next && !removing(harness, name)) {
          wanted.delete(next.login ?? next.id)
          if (next.login && !origin.login) {
            origin.login = next.login
            await save()
            changed = true
          }
          if (stamp === stampOf(capability, next)) {
            if (origin.written === stamp && origin.login === next.login) accepted(next, name)
            continue
          }
          if (!adapter?.update) continue
          if (next.signIn.expiresAt && here.signIn.expiresAt && Date.parse(next.signIn.expiresAt) < Date.parse(here.signIn.expiresAt)) continue
          origin.previous = stamp
          origin.written = stampOf(capability, next)
          await save()
          ensureCurrent()
          await adapter.update(name, next.signIn)
          delete origin.previous
          await save()
          accounts.catalogChanged(harness, name)
          if (origin.login === next.login) accepted(next, name)
          changed = true
          continue
        }
        ensureCurrent()
        if (await accounts.withdrawImport(capability, name, digest([here.id, stamp]))) {
          accounts.catalogChanged(harness, name)
          changed = true
        }
        if (removing(harness, name)) {
          wanted.delete(origin.login ?? origin.id)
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
      const sameAccess = (other: DeviceAccount) => stampOf(capability, other) === stampOf(capability, entry)
      if ([...local.values()].some(other => other.id === entry.id && (!entry.login || entry.kind !== "chain" || sameAccess(other)))) continue
      const safe = entry.kind === "key" ? isApiKeyAccount(entry.account) : accountName.test(entry.account)
      // For static credentials the legacy digest already proves the exact key, even after a
      // withdrawal. A rotating grant needs its UUID too before it can reclaim a pinned slot.
      const reservation = owned.find(item => item.id === entry.id && item.scope === scope && !item.written
        && (item.login === entry.login || (entry.kind !== "chain" && (!item.login || !entry.login))))
      const preferred = reservation?.account ?? (safe ? entry.account : undefined)
      const name = preferred && free(preferred, reservation) ? preferred : entry.kind === "key" ? apiKeyAccountName() : "account-" + randomUUID().slice(0, 8)
      if (!free(name, reservation)) throw new Error("A device account name was taken.")
      // Record ownership before creating a visible profile, including across a crash between these writes.
      if (reservation) owned.splice(owned.indexOf(reservation), 1)
      owned.push({ scope, account: name, id: entry.id, login: entry.login ?? reservation?.login, written: stampOf(capability, entry) })
      await save()
      ensureCurrent()
      const key = savedKey(entry.signIn.payload)
      if (entry.kind === "key" && key && capability.addApiKey && capability.cloudSignIn?.keySignIn) await capability.addApiKey(name, key)
      else if (adapter) await adapter.create(name, entry.signIn)
      else throw new Error("This harness cannot import the sign-in.")
      accounts.catalogChanged(harness, name)
      accepted(entry, name)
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
    async apply(entries, imported) {
      ensureCurrent()
      if (scope === "signed-out" && entries.length) throw new Error("This device has signed out.")
      const providers = selectable()
      const valid: LocalEntry[] = []
      for (const [index, entry] of entries.entries()) {
        const capability = providers.find(provider => provider.provider === entry.harness)
        if (!capability || entry.harness !== entry.signIn.harness) continue
        let verified: DeviceAccount | null
        try {
          verified = identify(capability, entry.account, CloudSignInSchema.parse(entry.signIn))
          if (!verified || verified.id !== entry.id || verified.kind !== entry.kind || digest(verified.signIn.payload) !== digest(entry.signIn.payload)) continue
        } catch {
          // A peer's malformed credential must neither block withdrawals nor reach the logs.
          continue
        }
        // A storage error must abort the snapshot instead of withdrawing a valid import.
        if (verified.account.startsWith(sharedPrefix)) {
          if (!opaque(capability, verified)) continue
          const shared = await sharedEntry(root, verified)
          if (shared) valid.push({ ...shared, index })
        } else valid.push({ ...verified, index })
      }
      let changed = false
      for (const capability of providers) {
        const incoming = valid.filter(entry => entry.harness === capability.provider)
        if (!incoming.length && !(await origins(capability.provider)).length) continue
        if (await accounts.changing(capability.provider, null, () => reconcile(capability, incoming, false, imported), true)) changed = true
      }
      ensureCurrent()
      return changed
    },
  }
}
