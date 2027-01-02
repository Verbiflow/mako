import type { BoundSlot, SharedSlot } from "./scoped-usage.js"
import type { DeviceAccount, DeviceAccounts } from "./device-accounts.js"
import { createHash, randomUUID } from "node:crypto"
import { DeviceSignInsWriteSchema, type DeviceSignInsRead, type DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"

type Entry = DeviceSignInsWrite["entries"][number]
export interface DeviceSignInStore {
  deviceSignIns(known?: string, needOrigins?: boolean): Promise<DeviceSignInsRead | undefined>
  publishDeviceSignIns(write: DeviceSignInsWrite): Promise<void>
}

/** One enrollment. The outer sign-in check serializes calls and fences dispatch and receipt on every account change. */
export class DeviceSignInSync {
  #sent?: { revision: string; fingerprint: string }
  #known?: string
  #origins?: DeviceSignInsRead["origins"]
  #peers: Entry[] = []
  readonly local: DeviceAccounts
  readonly #store: DeviceSignInStore
  readonly #changed: () => void

  constructor(local: DeviceAccounts, store: DeviceSignInStore, changed: () => void) {
    this.local = local
    this.#store = store
    this.#changed = changed
  }

  hasPeer(harness: string): boolean {
    return this.#peers.some(({ signIn }) => signIn.harness === harness)
  }

  async clear(): Promise<void> {
    this.#known = undefined
    this.#origins = undefined
    this.#peers = []
    if (await this.local.apply([])) this.#changed()
  }

  async withdraw(hasGrants = false): Promise<void> {
    const held = await this.#store.deviceSignIns("mine")
    // Also fence an in-flight first publication that hasn't reached the gateway yet.
    // The mine-only route predates negotiation. A persisted grant proves support even
    // when this response omits the capability, including after a restart.
    if (!held && hasGrants) throw new Error("Cannot confirm withdrawal")
    if (held) await this.#publish(held.mine, [], hasGrants || held.renewals ? [] : undefined)
  }

  async check(
    mayRefresh: (entry: DeviceAccount) => boolean | Promise<boolean>,
    prepare?: (local: DeviceAccount[], held: DeviceSignInsRead) => Promise<Pick<DeviceSignInsWrite, "entries" | "renewals">>,
    confirmed?: (renewals: NonNullable<DeviceSignInsWrite["renewals"]>) => Promise<void>,
    owner?: string,
  ): Promise<BoundSlot[]> {
    if (await this.local.clearForeign?.()) this.#changed()
    // A gateway upgrade need not change the sign-in revision. Ask on the ordinary
    // check and keep sending known so older gateways still return a short response.
    const held = await this.#store.deviceSignIns(this.#known, !!owner && !!this.#known && !this.#origins)
    if (!held) {
      this.#origins = undefined
      return []
    }
    if (held.peers) {
      this.#peers = held.peers
      this.#origins = held.origins?.length === held.peers.length ? held.origins : undefined
    } else {
      if (!this.#known || held.revision !== this.#known) throw new Error("Incomplete device sign-in list")
      if (held.origins?.length !== 0) this.#origins = undefined
    }
    this.#known = held.revision ?? undefined
    const slots: BoundSlot[] = []
    const published = new Map<Entry["signIn"], SharedSlot>()
    const peers = this.#peers.map(entry => ({ ...entry, harness: entry.signIn.harness }))
    if (await this.local.apply(peers, (index, slot) => {
      const binding = this.#origins?.[index]
      if (binding && binding.owner !== owner && binding.generation === held.revision)
        slots.push({ ...slot, binding, mine: false })
    })) this.#changed()
    const local = await this.local.list(mayRefresh, !!prepare, (entry, slot) => published.set(entry.signIn, slot))
    const { entries, renewals } = prepare ? await prepare(local, held) : { entries: local.map(({ account, id, kind, signIn }) => ({ account, id, kind, signIn })) }
    if (entries.length || held.mine) await this.#publish(held.mine, entries, renewals)
    await confirmed?.(renewals ?? [])
    if (renewals?.some(row => row.stage)) {
      // Confirm staging before relinquishing the native credential, even on a successful PUT.
      const staged = await this.#store.deviceSignIns(this.#known)
      if (prepare && staged?.mine === this.#sent?.revision && staged?.renewals) {
        const next = await prepare(local, staged)
        if (!next.renewals?.some(row => row.stage)) {
          await this.#publish(staged.mine, next.entries, next.renewals)
          await confirmed?.(next.renewals ?? [])
        }
      }
    }
    // Only the next GET proves both that our exact list landed and which global generation contains it.
    const { mine: publication, revision: generation } = held
    if (!owner || !this.#origins || !generation) return []
    if ((entries.length || publication) && this.#sent?.revision !== publication) return []
    if (publication) entries.forEach(({ signIn }, index) => {
      const slot = published.get(signIn)
      if (slot) slots.push({ ...slot, binding: { owner, publication, index, generation }, mine: true })
    })
    return slots
  }

  async #publish(expected: string | null, entries: Entry[], renewals?: DeviceSignInsWrite["renewals"]): Promise<void> {
    const fingerprint = createHash("sha256").update(JSON.stringify([entries, renewals])).digest("hex")
    if (this.#sent?.revision === expected && this.#sent.fingerprint === fingerprint) return
    const revision = randomUUID()
    const write = DeviceSignInsWriteSchema.parse({ revision, expected, entries, ...(renewals !== undefined && { renewals }) })
    // Save the proposed revision before dispatch. After an uncertain outcome the next read proves whether it landed.
    this.#sent = { revision, fingerprint }
    await this.#store.publishDeviceSignIns(write)
  }
}
