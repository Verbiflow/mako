import { ScopedLimitSchema, type AccountUsageAnswer, type ScopedLimit, type UsageBinding, type VerifiedUsageLimit } from "@mako/protocol/account-usage"
import type { AccountUsage, HarnessAccount } from "../contracts/accounts.js"

export interface SharedSlot {
  harness: string
  name: string
  portableIdentity: string
  /** What the existing credential check can confirm, kept only in this process. */
  proof: string
  expiresAt: number
}

export interface BoundSlot extends SharedSlot {
  binding: UsageBinding
  mine: boolean
}

const MAX_AGE_MS = 30 * 60_000
const keyOf = (row: SharedSlot) => row.harness + ":" + row.name
const same = (a: UsageBinding, b: UsageBinding) => a.owner === b.owner && a.publication === b.publication && a.index === b.index && a.generation === b.generation

function until(row: ScopedLimit, slot: BoundSlot) {
  return Math.min(slot.expiresAt, row.readAt + MAX_AGE_MS, ...row.windows.map(window => window.resetsAt ?? Infinity))
}

/** Only sign-in reconciliation can supply slots. Neither a catalog nor a quota response creates one. */
export class ScopedUsage {
  #slots: BoundSlot[] = []
  #catalog = new Map<string, readonly HarnessAccount[]>()
  #samples = new Map<string, ScopedLimit>()
  #epoch = 0
  #current = () => false
  onLoss?: () => void

  invalidate() {
    this.#epoch++
    this.#slots = []
    this.#current = () => false
    for (const key of this.#samples.keys()) this.drop(key)
  }

  begin() {
    const epoch = this.#epoch
    return (slots: BoundSlot[], current: () => boolean) => {
      if (epoch !== this.#epoch) return
      if (!current()) return this.invalidate()
      this.#current = current
      this.#slots = slots.map(slot => this.#slots.find(old => same(old.binding, slot.binding) && keyOf(old) === keyOf(slot)
        && old.proof === slot.proof && old.portableIdentity === slot.portableIdentity && old.mine === slot.mine && old.expiresAt === slot.expiresAt) ?? { ...slot, binding: { ...slot.binding } })
      for (const [key, sample] of this.#samples) {
        if (this.owner(key)?.binding !== sample.binding) this.drop(key)
      }
    }
  }

  catalog(accounts: readonly HarnessAccount[], harness?: string) {
    if (harness === undefined) this.#catalog.clear()
    for (const provider of harness === undefined ? new Set(accounts.map(row => row.harness)) : [harness])
      this.#catalog.set(provider, accounts.filter(row => row.harness === provider))
    for (const slot of this.#slots) {
      if ((harness === undefined || slot.harness === harness) && !this.#eligible(slot)) {
        this.drop(keyOf(slot))
        this.#slots = this.#slots.filter(current => current !== slot)
      }
    }
  }

  forget(key: string) {
    this.drop(key)
    this.#slots = this.#slots.filter(slot => keyOf(slot) !== key)
    const harness = key.slice(0, key.indexOf(":"))
    const catalog = this.#catalog.get(harness)
    if (catalog) this.#catalog.set(harness, catalog.filter(row => harness + ":" + row.name !== key))
  }

  drop(key: string) {
    if (this.#samples.delete(key)) this.onLoss?.()
  }

  #eligible(slot: BoundSlot) {
    const matches = this.#catalog.get(slot.harness)?.filter(row => row.name === slot.name || row.portableIdentity === slot.portableIdentity)
    const row = matches?.length === 1 && matches[0]
    return row && row.source === "mako" && row.name === slot.name && row.portableIdentity === slot.portableIdentity
      && !row.removing && !row.missing && !row.signedOut && slot.expiresAt > Date.now()
  }

  owner(key: string) {
    const slot = this.#slots.find(row => row.mine && keyOf(row) === key)
    return slot && this.#current() && this.#eligible(slot) ? slot : undefined
  }

  settle(key: string, slot: BoundSlot | undefined, result: AccountUsage, readAt: number, before?: string, after?: string) {
    if (!slot || slot !== this.owner(key) || before !== slot.proof || after !== slot.proof || result.status !== "ok" || !result.windows.length)
      return this.drop(key)
    const row = ScopedLimitSchema.safeParse({ binding: slot.binding, harness: slot.harness, readAt, plan: result.plan, windows: result.windows })
    if (!row.success || until(row.data, slot) <= Date.now()) return this.drop(key)
    this.#samples.set(key, { ...row.data, binding: slot.binding })
  }

  held(now: number) {
    const rows: ScopedLimit[] = []
    for (const [key, sample] of this.#samples) {
      const slot = this.owner(key)
      if (!slot || slot.binding !== sample.binding || sample.readAt > now || until(sample, slot) <= now) this.drop(key)
      else rows.push(sample)
    }
    return rows
  }

  viewer() {
    const slots = this.#slots.filter(slot => !slot.mine && this.#current() && this.#eligible(slot))
    const started = Date.now()
    const elapsed = performance.now()
    const deadline = started + 60_000
    return (answer: AccountUsageAnswer): VerifiedUsageLimit[] => {
      const verified: VerifiedUsageLimit[] = []
      const now = Date.now()
      if (!this.#current() || now < started || deadline <= now || performance.now() - elapsed >= 60_000) return verified
      for (const { id, kind, digest } of answer.places) {
        if (kind !== "device" || digest.at > now) continue
        for (const sample of digest.scopedLimits ?? []) {
          const { binding, validUntil: authorizedUntil, ...reading } = sample
          if (authorizedUntil === undefined || binding.owner !== id || reading.readAt > digest.at || !reading.windows.length) continue
          const slot = slots.find(row => row.harness === reading.harness && same(row.binding, binding))
          if (!slot || !this.#slots.includes(slot) || !this.#eligible(slot)) continue
          const validUntil = Math.min(authorizedUntil, deadline, until(sample, slot))
          if (validUntil > now) verified.push({ ...reading, portableIdentity: slot.portableIdentity, source: id, validUntil })
        }
      }
      return verified
    }
  }
}
