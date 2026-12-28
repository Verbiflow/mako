import { createHash, randomUUID } from "node:crypto"
import { z } from "zod"
import type { DeviceSignInsRead, DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import { childProcessEnv } from "../base/child-environment.js"
import { stableJsonText } from "../contracts/automations.js"
import type { CloudSignInsState } from "../contracts/cloud-sign-ins.js"
import type { JsonValue } from "../contracts/json.js"
import type { ProviderAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { chainFingerprint } from "./cloud-sign-in.js"
import type { DeviceAccount } from "./device-accounts.js"
import type { ProviderRegistry } from "./registry.js"

export const Receipts = z.lazy(() => z.array(z.object({
  enrollment: z.string(), harness: z.string(), account: z.string(), id: z.string(),
  grant: z.uuid(), credential: z.string(), fingerprint: z.string(), access: z.string(), previous: z.string().optional(),
})))
type Receipt = z.infer<typeof Receipts>[number]
type Rows = NonNullable<CloudSignInsState["offlineRenewals"]>
type Entries = DeviceSignInsWrite["entries"]
type Transfers = NonNullable<DeviceSignInsWrite["renewals"]>
const digest = (value: JsonValue) => createHash("sha256").update(stableJsonText(value)).digest("hex")

/** A choice is for exactly one local credential. Only random handles cross the renderer bridge. */
export class OfflineRenewals {
  receipts: Receipt[] = []
  rows: Rows = []
  #choices = new Map<string, Receipt>()

  reset() {
    this.rows = []
    this.#choices.clear()
  }

  choose(enrollment: string, approval: string, enabled: boolean) {
    const receipt = this.#choices.get(approval)
    if (!receipt || receipt.enrollment !== enrollment) return false
    const active = this.receipts.includes(receipt)
    if (active === enabled) return false
    if (enabled) this.receipts.push(receipt)
    else this.receipts = this.receipts.filter(row => row !== receipt)
    this.reset()
    return true
  }

  owns(harness: string, fingerprint: string) {
    return this.receipts.some(row => row.harness === harness && row.fingerprint === fingerprint)
  }

  async prepare(
    enrollment: string, local: DeviceAccount[], held: DeviceSignInsRead,
    accounts: HarnessAccounts, capabilities: ProviderRegistry<ProviderAccountCapability>,
    available: (harness: string, fingerprint: string) => boolean, current: () => boolean, save: () => Promise<void>,
  ) {
    const renewals: Transfers = []
    const entries: Entries = []
    const choices = new Map<string, Receipt>()
    const rows: Rows = []
    const visible = new Set<Receipt>()
    const show = (receipt: Receipt, enabled: boolean, reconnect = false) => {
      const { harness, account } = receipt
      const prior = [...this.#choices].find(([, old]) => old === receipt || (old.harness === harness && old.account === account && old.credential === receipt.credential && old.access === receipt.access && old.enrollment === enrollment && old.id === receipt.id))
      const approval = prior?.[0] ?? randomUUID()
      choices.set(approval, receipt)
      rows.push({ harness, account, approval, enabled, reconnect })
    }
    if (!held.renewals && this.receipts.some(row => row.enrollment === enrollment)) throw new Error("Renewal support unavailable")
    for (const { harness, account, id, kind, signIn } of local) {
      const valid = !signIn.expiresAt || Date.parse(signIn.expiresAt) > Date.now()
      const index = entries.length
      if (valid) entries.push({ account, id, kind, signIn })
      if (!held.renewals || kind !== "chain" || !/^account-[a-f0-9]{8}$/.test(account)) continue
      const capability = capabilities.get(harness)
      const adapter = capability?.mode === "selectable" && capability.deviceAccounts
      const cloud = capability?.cloudSignIn
      if (!adapter || !adapter.writeAccess || !cloud?.chain || !cloud.mirror || adapter.offlineEligible?.(signIn.payload) === false) continue
      const write = adapter.writeAccess.bind(adapter)
      const env = await capability.accountEnv(account, childProcessEnv(process.env))
      const chain = await cloud.chain(env)
      if (!chain) continue
      const token = cloud.mirror.token(chain.payload)
      const access = digest(signIn.payload)
      // A re-login between the list and chain reads must not attach a new grant to stale access.
      const fresh = await adapter.read(account)
      if (!fresh || digest(adapter.identity(fresh.payload)?.payload ?? null) !== access) throw new Error("The local credential changed")
      const receipt = this.receipts.find(row => row.enrollment === enrollment && row.harness === harness && row.account === account && row.id === id)
      const probes = capability.usageProbes
      if (!receipt) {
        if (!valid || !token || !signIn.expiresAt) continue
        const fingerprint = chainFingerprint(token)
        if (!await probes?.held(fingerprint) && !probes?.refreshing(fingerprint) && available(harness, fingerprint))
          show({ enrollment, harness, account, id, fingerprint, credential: digest(token), access, grant: randomUUID() }, false)
        continue
      }
      if (access !== receipt.access && access !== receipt.previous) continue
      const { grant, fingerprint } = receipt
      const remote = held.renewals.find(row => row.grant === grant)
      if (token && (digest(token) !== receipt.credential || await probes?.held(fingerprint) || probes?.refreshing(fingerprint))) continue
      if (!current()) throw new Error("Sharing changed")
      if (!remote) {
        if (!token || !valid || !available(harness, fingerprint)) continue
        renewals.push({ index, grant, stage: token })
      } else {
        const next = remote.entry
        if (next.id !== id || next.account !== account || next.signIn.harness !== harness || next.kind !== kind || (token && remote.state !== "staged")) continue
        const identity = adapter.identity(next.signIn.payload)
        if (!identity || identity.kind !== kind || identity.expiresAt !== next.signIn.expiresAt || digest([harness, kind, identity.principal]) !== id) continue
        const updated = digest(identity.payload)
        if (token || access !== updated) {
          // Save both sides of the CAS. A crash before or after the native write can resume from either.
          receipt.previous = access
          receipt.access = updated
          await save()
          const written = await accounts.changing(harness, account, async () => current() && write(account, chain, { ...next.signIn, payload: identity.payload }))
          if (!written) throw new Error("The local credential changed")
          delete receipt.previous
          await save()
        }
        entries[index] = { ...next, signIn: { ...next.signIn, payload: identity.payload } }
        renewals.push({ index, grant })
      }
      visible.add(receipt)
      show(receipt, true, remote?.state === "held")
    }
    if (!current()) throw new Error("Sharing changed")
    const keep = this.receipts.filter(row => row.enrollment !== enrollment || visible.has(row))
    if (keep.length !== this.receipts.length) {
      this.receipts = keep
      await save()
    }
    this.#choices = choices
    this.rows = rows
    return { entries, renewals }
  }
}
