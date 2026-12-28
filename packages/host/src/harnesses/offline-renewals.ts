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
  confirmed: z.boolean().optional(), withdrawing: z.boolean().optional(), reconnect: z.boolean().optional(),
  priorAccess: z.array(z.string()).optional(),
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
  #choices = new Map<string, Receipt>()

  reset() {
    this.#choices.clear()
  }

  rows(enrollment: string): Rows {
    // Rebuild even before the first successful GET after a restart. A network error
    // cannot make an outstanding choice disappear or turn it into a confirmation.
    for (const receipt of this.receipts) {
      if (receipt.enrollment === enrollment && ![...this.#choices.values()].includes(receipt))
        this.#choices.set(randomUUID(), receipt)
    }
    const rows: Rows = []
    for (const [approval, receipt] of this.#choices) {
      if (receipt.enrollment !== enrollment) continue
      const { harness, account, confirmed, withdrawing, reconnect } = receipt
      const pending = withdrawing ? "disable" : !confirmed && this.receipts.includes(receipt) ? "enable" : undefined
      rows.push({ harness, account, approval, enabled: !!confirmed, reconnect: !!reconnect, ...(pending && { pending }) })
    }
    return rows
  }

  choose(enrollment: string, approval: string, enabled: boolean) {
    const receipt = this.#choices.get(approval)
    if (!receipt || receipt.enrollment !== enrollment || receipt.withdrawing || this.receipts.includes(receipt) === enabled) return false
    if (enabled) this.receipts.push(receipt)
    else receipt.withdrawing = true
    return true
  }

  /** Called only after a complete replacement was acknowledged or its revision was observed. */
  confirmed(enrollment: string, renewals: Transfers) {
    let changed = false
    this.receipts = this.receipts.filter(receipt => {
      if (receipt.enrollment !== enrollment) return true
      const transfer = renewals.find(row => row.grant === receipt.grant)
      if (transfer) {
        if (!transfer.stage && !receipt.confirmed) {
          receipt.confirmed = true
          changed = true
        }
        return true
      }
      changed = true
      for (const [approval, choice] of this.#choices) if (choice === receipt) this.#choices.delete(approval)
      return false
    })
    return changed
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
    const visible = new Set<Receipt>()
    const show = (receipt: Receipt) => {
      const { harness, account } = receipt
      const prior = [...this.#choices].find(([, old]) => old === receipt || (old.harness === harness && old.account === account && old.credential === receipt.credential && old.access === receipt.access && old.enrollment === enrollment && old.id === receipt.id))
      const approval = prior?.[0] ?? randomUUID()
      choices.set(approval, receipt)
    }
    if (!held.renewals && this.receipts.some(row => row.enrollment === enrollment)) throw new Error("Renewal support unavailable")
    if (held.renewals?.some(remote => !this.receipts.some(row => row.enrollment === enrollment && row.grant === remote.grant)))
      throw new Error("Unrecognized renewal grant")
    let changed = false
    for (const receipt of this.receipts) {
      if (receipt.enrollment !== enrollment) continue
      const remote = held.renewals?.find(row => row.grant === receipt.grant)
      if (remote && remote.state !== "staged") {
        const reconnect = remote.state === "held"
        if (!receipt.confirmed || receipt.reconnect !== reconnect) changed = true
        receipt.confirmed = true
        receipt.reconnect = reconnect
      }
    }
    if (changed) await save()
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
      if (!chain) throw new Error("The local credential changed")
      const token = cloud.mirror.token(chain.payload)
      const access = digest(signIn.payload)
      // A re-login between the list and chain reads must not attach a new grant to stale access.
      const fresh = await adapter.read(account)
      if (!fresh || digest(adapter.identity(fresh.payload)?.payload ?? null) !== access) throw new Error("The local credential changed")
      const receipt = this.receipts.find(row => row.enrollment === enrollment && row.harness === harness && row.account === account)
      const probes = capability.usageProbes
      if (!receipt) {
        if (!valid || !token || !signIn.expiresAt) continue
        const fingerprint = chainFingerprint(token)
        if (!await probes?.held(fingerprint) && !probes?.refreshing(fingerprint) && available(harness, fingerprint))
          show({ enrollment, harness, account, id, fingerprint, credential: digest(token), access, grant: randomUUID() })
        continue
      }
      if (receipt.withdrawing || receipt.id !== id) continue
      const { grant, fingerprint } = receipt
      const remote = held.renewals.find(row => row.grant === grant)
      if (token && digest(token) !== receipt.credential) continue
      // A restored copy of the exact grant belongs to its existing service owner.
      // Never interpret its older access as a new login or an implicit withdrawal.
      const restored = token && remote && remote.state !== "staged"
      const known = restored || access === receipt.access || access === receipt.previous || receipt.priorAccess?.includes(access)
      if (!known && (token || !remote)) continue
      if (!current()) throw new Error("Sharing changed")
      if (!remote) {
        if (!token || !valid || await probes?.held(fingerprint) || probes?.refreshing(fingerprint) || !available(harness, fingerprint)) continue
        renewals.push({ index, grant, stage: token })
      } else {
        const next = remote.entry
        if (next.id !== id || next.account !== account || next.signIn.harness !== harness || next.kind !== kind) throw new Error("Renewal grant changed")
        const identity = adapter.identity(next.signIn.payload)
        if (!identity || identity.kind !== kind || identity.expiresAt !== next.signIn.expiresAt || digest([harness, kind, identity.principal]) !== id) throw new Error("Renewal identity changed")
        const updated = digest(identity.payload)
        // Older receipts cannot prove every access-only backup. Keep the active
        // owner's entry without overwriting an unrecognized local login.
        if (!known && remote.state === "staged") throw new Error("The local credential changed")
        if (known && updated !== access && valid && signIn.expiresAt && !(Date.parse(next.signIn.expiresAt ?? "") >= Date.parse(signIn.expiresAt)))
          throw new Error("The service returned older access")
        const move = async () => {
          if (!known || (!token && access === updated)) return
          // Keep the grant's proven versions across later advances, including a
          // previous write interrupted before its receipt was cleaned up.
          const prior = new Set(receipt.priorAccess)
          prior.add(receipt.access)
          if (receipt.previous) prior.add(receipt.previous)
          prior.delete(updated)
          // Bound the settings file. Older backups keep the service owner but
          // need fresh proof before this device can replace their access.
          receipt.priorAccess = [...prior].slice(-128)
          receipt.previous = access
          receipt.access = updated
          await save()
          const written = await accounts.changing(harness, account, async () => current() && write(account, chain, { ...next.signIn, payload: identity.payload }))
          if (!written) throw new Error("The local credential changed")
          accounts.catalogChanged(harness, account)
          delete receipt.previous
          await save()
        }
        if (probes) await probes.transfer(fingerprint, grant, move)
        else await move()
        entries[index] = { ...next, signIn: { ...next.signIn, payload: identity.payload } }
        renewals.push({ index, grant })
      }
      visible.add(receipt)
      show(receipt)
    }
    if (!current()) throw new Error("Sharing changed")
    let withdrawing = false
    for (const receipt of this.receipts) {
      if (receipt.enrollment !== enrollment || visible.has(receipt)) continue
      if (!receipt.withdrawing) {
        receipt.withdrawing = true
        withdrawing = true
      }
      show(receipt)
    }
    this.#choices = choices
    if (withdrawing) await save()
    // Omission keeps the legacy shape. An explicit empty list means a negotiated
    // withdrawal of the last grant, never an incomplete read or failed preparation.
    const replace = renewals.length || held.renewals?.length
    return { entries, ...(replace && { renewals }) }
  }
}
