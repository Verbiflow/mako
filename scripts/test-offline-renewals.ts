import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DeviceSignInsRead } from "@mako/protocol/device-sign-ins"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { chainFingerprint } from "@mako/host/harnesses/cloud-sign-in"
import { CloudSignInSync } from "@mako/host/harnesses/cloud-sign-ins"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { UsageProbes } from "@mako/host/harnesses/usage-probes"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

const dataRoot = await mkdtemp(join(tmpdir(), "offline-renewal-"))
const root = new AccountRoot(dataRoot)
const account = "account-12345678"
const dir = root.dir("codex", account)
const file = join(dir, "auth.json")
const capabilities = new ProviderRegistry<ProviderAccountCapability>()
const capability = codexAccountCapability(root, new DiscoveryProcesses())
capabilities.register({ ...capability, listAccounts: async () => [{ name: account, source: "mako", dir, active: false, harness: "codex" }], refreshForExport: async () => { throw new Error("No native renewal") } })
const accounts = new HarnessAccounts(capabilities, root)
const token = (sub: string, exp: number) => "test." + Buffer.from(JSON.stringify({ sub, exp, chatgpt_account_id: "team" })).toString("base64url") + ".example"
const expiry = Math.floor(Date.now() / 1000) + 3600
const login = async (sub: string, grant = randomUUID()) => writeFile(file, JSON.stringify({ tokens: { account_id: "team", access_token: token(sub, expiry), refresh_token: grant } }))
let compatible = false
let staged = 0
let lost = true
let failRead = false
let failWrite = false
let withdrawals = 0
let legacyRenewals = false
let mine: string | null = null
let renewals: NonNullable<DeviceSignInsRead["renewals"]> = []
let enrolled = "first"
let machine = false
let reachable = false
let released = false
let peerHolds = false
let loseDisconnect = false
const machineGrant = chainFingerprint(randomUUID())
const forbidden = async (): Promise<never> => { throw new Error("Unexpected machine operation") }
const make = () => new CloudSignInSync({
  accounts, capabilities, dataRoot, onChange: () => {},
  store: {
    enrollment: () => enrolled, blocked: async () => machine ? undefined : "no-cloud",
    list: async () => {
      if (!reachable) throw new Error("Offline")
      return { signIns: [], kept: released && !peerHolds ? [] : [{
        harness: "codex", source: "shared", mine: !released, token: machineGrant, state: "connected",
        label: null, expiresAt: null, connectedAt: "", refreshedAt: null, problem: null,
      }] }
    }, put: forbidden, remove: forbidden, putAccount: forbidden, removeAccount: forbidden,
    share: forbidden, pull: forbidden, refresh: forbidden, join: forbidden, takeKey: forbidden, disconnect: async () => {
      released = true
      if (loseDisconnect) throw new Error("Lost disconnect reply")
    },
    deviceSignIns: async known => {
      if (failRead) throw new Error("Offline")
      return { mine, revision: mine, peers: [], ...(compatible && known !== "mine" && { renewals: structuredClone(renewals) }) }
    },
    publishDeviceSignIns: async write => {
      if (!compatible && write.renewals !== undefined) legacyRenewals = true
      if (failWrite) throw new Error("Not delivered")
      if (write.renewals?.length === 0) withdrawals++
      assert.equal(write.expected, mine)
      assert.ok(!JSON.stringify(write.entries).match(/"refresh_token":"[^"]+"/))
      mine = write.revision
      renewals = (write.renewals ?? []).map(({ index, grant, stage }) => {
        if (stage) staged++
        return { grant, state: stage ? "staged" : "active", entry: write.entries[index]! }
      })
      if (staged && lost) { lost = false; throw new Error("Lost response") }
    },
  },
})
let sync = make()
try {
  await mkdir(dir, { recursive: true })
  await login("first")
  const enrollment = (await sync.check()).enrollment
  assert.ok(enrollment)
  assert.equal((await sync.share(true, enrollment)).offlineRenewals, undefined)
  assert.equal(legacyRenewals, false)
  compatible = true
  const old = (await sync.check()).offlineRenewals?.[0]
  assert.ok(old && !old.enabled)
  const handedOff = randomUUID()
  await login("second", handedOff)
  await sync.setOfflineRenewal(old.approval, true)
  assert.equal(staged, 0)
  const choice = (await sync.check()).offlineRenewals?.[0]
  assert.ok(choice && !choice.enabled)
  failWrite = true
  const requested = (await sync.setOfflineRenewal(choice.approval, true)).offlineRenewals?.[0]
  assert.equal(staged, 0)
  assert.ok(requested?.pending === "enable" && !requested.enabled)
  sync.stop()
  sync = make()
  assert.equal((await sync.current()).offlineRenewals?.[0]?.pending, "enable")
  failWrite = false
  const uncertain = (await sync.check()).offlineRenewals?.[0]
  assert.ok(uncertain?.pending === "enable" && !uncertain.enabled)
  assert.equal(staged, 1)
  assert.equal(renewals[0]?.state, "staged")
  sync.stop()
  sync = make()
  const adapter = capability.deviceAccounts!
  const writeAccess = adapter.writeAccess!
  for (const afterWrite of [false, true]) {
    let interrupted = false
    adapter.writeAccess = async (...args) => {
      if (afterWrite) assert.ok(await writeAccess.call(adapter, ...args))
      interrupted = true
      throw new Error("Stopped during transfer")
    }
    try { await sync.check() }
    finally { adapter.writeAccess = writeAccess }
    assert.ok(interrupted)
    sync.stop()
    const duplicate = new UsageProbes("codex", root)
    const fingerprint = chainFingerprint(handedOff)
    assert.ok(await duplicate.held(fingerprint), "both sides of the native write must fence a second profile")
    let replayed = false
    await duplicate.read("copy", "old", fingerprint, async () => { replayed = true; return null })
    assert.equal(replayed, false)
    assert.equal(renewals[0]?.state, "staged")
    assert.equal(withdrawals, 0)
    assert.equal(staged, 1)
    sync = make()
  }
  const active = (await sync.check()).offlineRenewals?.[0]
  assert.ok(active?.enabled && !active.pending)
  assert.equal(staged, 1)
  assert.equal(renewals[0]?.state, "active")
  const current = () => readFile(file, "utf8")
  assert.ok(!(await current()).match(/"refresh_token":"[^"]+"/))
  const backup = await current()
  const changes: string[] = []
  const unsubscribe = accounts.onCatalogChange((harness, name) => changes.push(harness + "/" + name))
  const next = token("second", expiry + 3600)
  const row = renewals[0]!
  row.entry.signIn.payload = { auth: { tokens: { account_id: "team", access_token: next, refresh_token: "" } } }
  row.entry.signIn.expiresAt = new Date((expiry + 3600) * 1000).toISOString()
  // The owner stayed offline beyond its old access lifetime. It must keep the grant while
  // reconciling, even though this credential is no longer eligible for normal publication.
  const clock = mock.method(Date, "now", () => (expiry + 60) * 1000)
  try {
    await sync.check()
  } finally {
    clock.mock.restore()
  }
  assert.ok((await current()).includes(next))
  await writeFile(file, backup)
  sync.stop()
  sync = make()
  await sync.check()
  assert.equal(withdrawals, 0, "restoring access alone must not withdraw the active grant")
  assert.equal(renewals.length, 1)
  assert.ok((await current()).includes(next), "an access-only backup takes the newer service access")
  assert.deepEqual(changes, ["codex/" + account, "codex/" + account])
  await sync.check()
  assert.equal(changes.length, 2, "unchanged access sends no notification")
  const unknown = backup.replace(token("second", expiry), token("second", expiry + 30))
  assert.ok(unknown !== backup)
  await writeFile(file, unknown)
  await sync.check()
  assert.ok(await current() === unknown, "unrecognized access cannot be overwritten based only on the principal")
  assert.equal(changes.length, 2)
  assert.equal(withdrawals, 0)
  assert.equal(renewals.length, 1)
  assert.ok(JSON.stringify(renewals[0]!.entry.signIn).includes(next), "the service keeps its verified access")
  await login("second", handedOff)
  sync.stop()
  sync = make()
  await sync.check()
  assert.ok((await current()).includes(next), "an old copy of a transferred grant takes the service replacement")
  assert.equal(renewals.length, 1)
  assert.equal(withdrawals, 0)
  assert.equal(changes.length, 3, "restoring the original pair notifies once")
  const newer = structuredClone(renewals[0]!.entry.signIn)
  renewals[0]!.entry.signIn = {
    ...newer,
    payload: { auth: { tokens: { account_id: "team", access_token: token("second", expiry), refresh_token: "" } } },
    expiresAt: new Date(expiry * 1000).toISOString(),
  }
  await sync.check()
  assert.ok((await current()).includes(next), "an older service answer cannot roll back live access")
  assert.equal(withdrawals, 0)
  renewals[0]!.entry.signIn = newer
  const priorIdentity = renewals[0]!.entry.id
  renewals[0]!.entry.id = randomUUID()
  await sync.check()
  assert.equal(withdrawals, 0)
  assert.equal(renewals.length, 1)
  renewals[0]!.entry.id = priorIdentity
  renewals[0]!.state = "held"
  const held = (await sync.check()).offlineRenewals?.[0]
  assert.ok(held?.reconnect)
  assert.equal(changes.length, 3, "rejected and unchanged updates send no notifications")
  unsubscribe()
  console.log("ok  restored access follows the same grant, unverified access stays untouched and each native write notifies once")
  failRead = true
  const withdrawing = (await sync.setOfflineRenewal(held.approval, false)).offlineRenewals?.[0]
  assert.ok(withdrawing?.enabled && withdrawing.pending === "disable" && withdrawing.reconnect)
  sync.stop()
  sync = make()
  assert.equal((await sync.current()).offlineRenewals?.[0]?.pending, "disable")
  failRead = false
  failWrite = true
  const refused = (await sync.check()).offlineRenewals?.[0]
  assert.ok(refused?.enabled && refused.pending === "disable")
  assert.equal(renewals.length, 1)
  failWrite = false
  lost = true
  assert.equal((await sync.check()).offlineRenewals?.[0]?.pending, "disable")
  assert.equal(renewals.length, 0)
  assert.equal(withdrawals, 1)
  sync.stop()
  sync = make()
  assert.equal((await sync.current()).offlineRenewals?.[0]?.pending, "disable")
  assert.equal((await sync.check()).offlineRenewals, undefined)
  assert.ok(await capability.usageProbes?.held(chainFingerprint(handedOff)), "withdrawal cannot make a transferred grant reusable")
  console.log("ok  pending choices survive failed reads, failed writes, lost replies and restart")
  await login("third")
  const prior = (await sync.check()).offlineRenewals?.[0]
  assert.ok(prior)
  enrolled = "another"
  await sync.setOfflineRenewal(prior.approval, true)
  assert.equal(staged, 1)
  enrolled = "first"
  const cancelling = (await sync.check()).offlineRenewals?.[0]
  assert.ok(cancelling)
  const beforeCancel = await current()
  lost = true
  const stagedChoice = (await sync.setOfflineRenewal(cancelling.approval, true)).offlineRenewals?.[0]
  assert.ok(stagedChoice?.pending === "enable")
  assert.equal(renewals[0]?.state, "staged")
  await sync.setOfflineRenewal(stagedChoice.approval, false)
  assert.equal(renewals.length, 0)
  assert.ok(await current() === beforeCancel)
  console.log("ok  cancelling an unconfirmed transfer keeps the original source login")
  const again = (await sync.check()).offlineRenewals?.[0]
  assert.ok(again)
  assert.ok((await sync.setOfflineRenewal(again.approval, true)).offlineRenewals?.[0]?.enabled)
  const globalBefore = withdrawals
  failRead = true
  await assert.rejects(sync.share(false), /Reconnect/)
  sync.stop()
  sync = make()
  failRead = false
  await sync.check()
  assert.equal(withdrawals, globalBefore + 1, "mine-only read still withdraws known grants explicitly")
  assert.equal(renewals.length, 0)
  await sync.share(true, enrollment)
  sync.stop()
  const pending = chainFingerprint(randomUUID())
  const other = chainFingerprint(randomUUID())
  const path = join(dataRoot, "cloud", "sign-ins.json")
  const saved = JSON.parse(await readFile(path, "utf8"))
  await writeFile(path, JSON.stringify({ ...saved, offered: { codex: pending } }))
  enrolled = "first"
  sync = make()
  await sync.current()
  assert.equal(capability.usageProbes?.mayRefresh?.(pending), false)
  assert.equal(capability.usageProbes?.mayRefresh?.(other), true)
  sync.stop()
  // The preceding successful machine listing cleared the transient offer. Only the
  // fingerprint in the durable shared receipt identifies the still-owned login.
  const restoreSharedLogin = () => writeFile(path, JSON.stringify({ ...saved, inStep: { codex: { token: machineGrant, at: new Date().toISOString() } } }))
  await restoreSharedLogin()
  machine = true
  sync = make()
  await assert.rejects(sync.share(false), /Reconnect/)
  sync.stop()
  sync = make()
  await sync.check()
  assert.equal(capability.usageProbes?.mayRefresh?.(machineGrant), false)
  assert.equal(capability.usageProbes?.mayRefresh?.(other), true)
  reachable = true
  await sync.check()
  assert.ok(released)
  assert.equal(capability.usageProbes?.mayRefresh?.(machineGrant), true)
  console.log("ok  machine ownership survives offline withdrawal and restart until disconnect")
  for (const lostReply of [false, true]) {
    sync.stop()
    released = false
    peerHolds = true
    loseDisconnect = lostReply
    await restoreSharedLogin()
    sync = make()
    if (lostReply) await assert.rejects(sync.share(false), /Reconnect/)
    else await sync.share(false)
    assert.ok(released)
    sync.stop()
    sync = make()
    await sync.check()
    assert.equal(capability.usageProbes?.mayRefresh?.(machineGrant), false)
    assert.equal(capability.usageProbes?.mayRefresh?.(other), true)
    sync.stop()
    sync = make()
    await sync.current()
    assert.equal(capability.usageProbes?.mayRefresh?.(machineGrant), false)
  }
  console.log("ok  leaving a shared grant keeps renewal with the remaining holder across a lost reply and restart")
  console.log("ok  explicit grant, old gateway, replacement, lost reply, restart, owner CAS, hold, withdrawal and enrollment")
} finally {
  sync.stop()
  await rm(dataRoot, { recursive: true, force: true })
}
