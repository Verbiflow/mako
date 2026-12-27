import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { CloudSignInSync } from "@mako/host/harnesses/cloud-sign-ins"
import type { DeviceAccount } from "@mako/host/harnesses/device-accounts"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

type Accounts = DeviceAccount[]
const root = await mkdtemp(join(tmpdir(), "device-accounts-"))
const publications = new Map<string, DeviceSignInsWrite>()
let revision = randomUUID()
let published = 0
let lost = false
let compatible = true
let changed = () => {}
const forbidden = async (): Promise<never> => {
  throw new Error("A device attempted to use a machine endpoint")
}

function device(id: string, local: Accounts) {
  let enrolled: string | undefined = id
  let imports: Accounts = []
  const capabilities = new ProviderRegistry<ProviderAccountCapability>()
  const dataRoot = join(root, id)
  let compute = false
  let now = Date.now()
  let cleaned = false
  let due: string[] = []
  const accounts = new HarnessAccounts(capabilities, new AccountRoot(dataRoot))
  const sync = new CloudSignInSync({
    dataRoot, capabilities, accounts, onChange: () => {},
    deviceAccounts: (_scope, current) => ({
      clearForeign: async () => {
        cleaned = true
        return false
      },
      list: async (mayRefresh) => {
        due = local.filter(entry => mayRefresh?.(entry)).map(entry => entry.account)
        return local
      },
      apply: async (incoming) => {
        assert.ok(current())
        imports = incoming.filter(entry => !entry.signIn.expiresAt || Date.parse(entry.signIn.expiresAt) > now)
        return true
      },
      isImported: async (harness, account) => imports.some(row => row.harness === harness && row.account === account),
    }),
    store: {
      enrollment: () => enrolled,
      blocked: async () => enrolled ? (compute ? undefined : "no-cloud") : "signed-out",
      list: async () => ({ signIns: [], kept: [{
        harness: "claude", source: "shared", mine: true, label: null, state: "connected", expiresAt: null,
        connectedAt: "", refreshedAt: null, problem: null,
      }] }),
      put: forbidden, remove: forbidden, putAccount: forbidden, removeAccount: forbidden, share: forbidden,
      pull: forbidden, refresh: forbidden, join: forbidden, takeKey: forbidden, disconnect: forbidden,
      deviceSignIns: async (known) => {
        if (known !== "mine") assert.ok(cleaned, "previous enrollment cleaned before reading")
        cleaned = false
        changed()
        if (!compatible) return undefined
        const peers = [...publications].flatMap(([owner, write]) => owner === id ? [] : write.entries)
        return { revision, mine: publications.get(id)?.revision ?? null, peers: known === revision ? undefined : structuredClone(peers) }
      },
      publishDeviceSignIns: async (write) => {
        assert.equal(write.expected, publications.get(id)?.revision ?? null)
        publications.set(id, write)
        revision = randomUUID()
        published++
        if (lost) throw new Error("Reply lost")
      },
    },
  })
  return { sync, advance: (ms: number) => { now += ms }, due: () => due, grant: async (name: string) => {
    await accounts.root.writeSelection("claude", name)
    compute = true
  }, imports: () => imports, leave: () => { enrolled = undefined } }
}

const entry = (harness: string, kind: "chain" | "key"): Accounts[number] => ({
  id: randomUUID(), account: "account-" + randomUUID().slice(0, 8), kind, harness,
  signIn: { harness, label: null, expiresAt: null, payload: { generation: 1 } },
})
const second = entry("claude", "chain")
const local = [entry("claude", "chain"), second, entry("cursor", "key")]
const a = device("a", local)
const b = device("b", [])
try {
  lost = true
  await a.sync.check()
  lost = false
  await a.sync.check()
  await b.sync.check()
  assert.deepEqual(b.imports(), local)
  assert.equal(published, 1, "a lost acknowledgment is recovered without replay or re-export")
  assert.ok(a.due().includes(second.account))
  second.signIn.payload.generation = 2
  local.shift()
  await a.sync.check()
  compatible = false
  await b.sync.check()
  assert.equal(b.imports().length, 3, "an older gateway is not a withdrawal")
  compatible = true
  await b.sync.check()
  assert.deepEqual(b.imports(), local)
  second.signIn.expiresAt = new Date(Date.now() + 60_000).toISOString()
  await a.sync.check()
  await b.sync.check()
  assert.deepEqual(b.imports(), local)
  const beforeSleep = published
  b.advance(120_000)
  await b.sync.check()
  assert.deepEqual(b.imports(), local.slice(1), "the key still works when the offline owner's OAuth access expires")
  assert.equal(published, beforeSleep, "the receiver cannot renew the owner's session")
  second.signIn.expiresAt = new Date(Date.now() + 3600_000).toISOString()
  second.signIn.payload.generation = 3
  await a.sync.check()
  await b.sync.check()
  assert.deepEqual(b.imports(), local, "the owner's renewed access arrives after reconnect")
  await a.sync.share(false)
  await b.sync.check()
  assert.deepEqual(b.imports(), [])
  await a.sync.share(true)
  await b.sync.check()
  assert.equal(b.imports().length, 2)
  await a.grant(second.account)
  await a.sync.check()
  assert.ok(!a.due().includes(second.account), "only the existing refresh owner may rotate a shared pair")
  changed = b.leave
  await b.sync.check()
  await b.sync.check()
  assert.deepEqual(b.imports(), [])
  console.log("ok  two devices without compute share added accounts, reconcile lost replies, renewal, expiry, withdrawal and sign-out")
} finally {
  a.sync.stop()
  b.sync.stop()
  await rm(root, { recursive: true, force: true })
}
