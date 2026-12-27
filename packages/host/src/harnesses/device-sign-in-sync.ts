import type { DeviceAccount, DeviceAccounts } from "./device-accounts.js"
import { createHash, randomUUID } from "node:crypto"
import { DeviceSignInsWriteSchema, type DeviceSignInsRead, type DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"

type Entry = DeviceSignInsWrite["entries"][number]
export interface DeviceSignInStore {
  deviceSignIns(known?: string): Promise<DeviceSignInsRead | undefined>
  publishDeviceSignIns(write: DeviceSignInsWrite): Promise<void>
}

/** One enrollment. The outer sign-in check serializes calls and fences dispatch and receipt on every account change. */
export class DeviceSignInSync {
  #sent?: { revision: string; fingerprint: string }
  #known?: string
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
    this.#peers = []
    if (await this.local.apply([])) this.#changed()
  }

  async withdraw(): Promise<void> {
    const held = await this.#store.deviceSignIns("mine")
    // Also fence an in-flight first publication that hasn't reached the gateway yet.
    if (held) await this.#publish(held.mine, [])
  }

  async check(mayRefresh: (entry: DeviceAccount) => boolean | Promise<boolean>): Promise<void> {
    if (await this.local.clearForeign?.()) this.#changed()
    const held = await this.#store.deviceSignIns(this.#known)
    if (!held) return
    if (held.peers) this.#peers = held.peers
    else if (!this.#known || held.revision !== this.#known) throw new Error("Incomplete device sign-in list")
    this.#known = held.revision ?? undefined
    if (await this.local.apply(this.#peers.map(entry => ({ ...entry, harness: entry.signIn.harness })))) this.#changed()
    const entries = (await this.local.list(mayRefresh)).map(({ account, id, kind, signIn }) => ({ account, id, kind, signIn }))
    if (entries.length || held.mine) await this.#publish(held.mine, entries)
  }

  async #publish(expected: string | null, entries: Entry[]): Promise<void> {
    const fingerprint = createHash("sha256").update(JSON.stringify(entries)).digest("hex")
    if (this.#sent?.revision === expected && this.#sent.fingerprint === fingerprint) return
    const revision = randomUUID()
    const write = DeviceSignInsWriteSchema.parse({ revision, expected, entries })
    // Save the proposed revision before dispatch. After an uncertain outcome the next read proves whether it landed.
    this.#sent = { revision, fingerprint }
    await this.#store.publishDeviceSignIns(write)
  }
}
