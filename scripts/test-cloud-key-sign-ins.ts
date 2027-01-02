import assert from "node:assert/strict"
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { deviceAccounts } from "@mako/host/harnesses/device-accounts"
import { memorySecrets } from "@mako/host/base/secrets"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { devinCloudSignIn } from "@mako/host/harnesses/devin/accounts"
import { claudeAccountCapability, claudeKeyEnvironment } from "@mako/host/harnesses/claude/accounts"
import { withApiKeyAccounts } from "@mako/host/harnesses/api-key-accounts"
import { ExecutionAccountChanged, HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { CloudSignInSync, installCloudSignIns, type CloudSignInStore } from "@mako/host/harnesses/cloud-sign-ins"
import { MachineAccounts } from "@mako/host/harnesses/machine-accounts"
import type { CloudKeptSignIn, CloudSignIn, CloudSignInHarness, CloudSignInsState, CloudWantedAccount } from "@mako/host/contracts/cloud-sign-ins"

/**
 * An API-key sign-in, from a key account on the Mac to the harness on a cloud machine, by the one path every key-taking
 * harness shares (`withApiKeyAccounts`): Antigravity's and Claude Code's key accounts are sent as they are, a machine
 * runs the harness's default account on the key it was given, and a sign-in that goes takes the key with it. Fake
 * homes, an in-memory secret store and a stand-in for Mako Cloud; no network, no harness runs.
 */
const root = await mkdtemp(join(os.tmpdir(), "mako-key-sign-ins-"))
const mac = join(root, "mac")
const machine = { home: join(root, "machine", "home"), secrets: join(root, "machine", "secrets") }
let home = mac
mock.method(os, "homedir", () => home)
syncBuiltinESMExports()
const original = { ...process.env }
process.env.HOME = mac
// No Keychain is read: a `security` first on PATH finds nothing and notes that it was asked.
const bin = join(root, "bin")
await mkdir(bin, { recursive: true })
await writeFile(join(bin, "security"), `#!/bin/sh\necho "$1" >> ${JSON.stringify(join(root, "security-runs"))}\nexit 44\n`)
await chmod(join(bin, "security"), 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`
for (const name of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "GEMINI_HOME"]) delete process.env[name]

/** Fixture keys: what must reach the machine's harness, and appear nowhere Settings or the log can see. */
const AGY_KEY = "AIzaSy-test-fixture-antigravity-0001"
const AGY_NEXT = "AIzaSy-test-fixture-antigravity-0002"
const CLAUDE_KEY = "sk-ant-api03-test-fixture-claude-0001"

function harnessesOn(accountRoot: AccountRoot) {
  const secrets = memorySecrets()
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  registry.register(antigravityAccounts(accountRoot, secrets))
  registry.register(withApiKeyAccounts(claudeAccountCapability(accountRoot), accountRoot, secrets, claudeKeyEnvironment))
  return { registry, accounts: new HarnessAccounts(registry, accountRoot) }
}

/** Mako Cloud as the sync sees it: what each device put, and kept chains it can be asked to drop. */
function cloud() {
  const put = new Map<CloudSignInHarness, CloudSignIn>()
  const kept = new Map<CloudSignInHarness, CloudKeptSignIn>()
  /** A device's other accounts, by `harness:account`, and what machines whose Thread is pinned to one ask for. */
  const accounts = new Map<string, CloudSignIn>()
  const wanted: CloudWantedAccount[] = []
  /** The accounts the person's cloud Threads are pinned to, as their own devices started or moved them there. */
  const pinned: CloudWantedAccount[] = []
  const calls: string[] = []
  const otherDevice = new Set<string>()
  return {
    put, kept, calls, accounts, wanted, pinned, otherDevice,
    store: {
      blocked: async () => undefined,
      list: async () => ({
        signIns: [...put.values()].map((signIn) => ({ harness: signIn.harness, label: signIn.label, expiresAt: signIn.expiresAt, savedAt: "", mine: true })), kept: [...kept.values()],
        accounts: [...accounts].map(([key, signIn]) => ({ harness: signIn.harness, account: key.slice(signIn.harness.length + 1), label: signIn.label, expiresAt: signIn.expiresAt, savedAt: "", mine: !otherDevice.has(key) })),
        wanted: [...wanted],
        pinned: [...pinned],
      }),
      put: async (signIn: CloudSignIn) => { calls.push(`put ${signIn.harness}`); put.set(signIn.harness, signIn) },
      remove: async (harness: CloudSignInHarness) => { calls.push(`remove ${harness}`); put.delete(harness) },
      putAccount: async (harness: CloudSignInHarness, account: string, signIn: CloudSignIn) => { calls.push(`put ${harness}:${account}`); accounts.set(`${harness}:${account}`, signIn) },
      removeAccount: async (harness: CloudSignInHarness, account: string) => { calls.push(`remove ${harness}:${account}`); accounts.delete(`${harness}:${account}`) },
      share: async () => { throw new Error("a key is never shared as a chain") },
      pull: async () => null,
      refresh: async () => null,
      disconnect: async (harness: CloudSignInHarness) => { calls.push(`disconnect ${harness}`); kept.delete(harness) },
      join: async () => null,
      takeKey: async () => null,
    },
  }
}

const row = (state: CloudSignInsState, harness: string) => state.harnesses.find((entry) => entry.harness === harness)
const said = (state: CloudSignInsState) => JSON.stringify(state)

/** A peer's key cannot leak to a machine through selection, fallback or a pin. */
async function deviceOnlyKey() {
  const source = harnessesOn(new AccountRoot(join(root, "source")))
  const recipient = harnessesOn(new AccountRoot(join(root, "recipient")))
  await source.accounts.addApiKey("antigravity", AGY_KEY)
  const local = deviceAccounts(source.accounts, source.registry, "source", () => true)
  const peers = (await local.list()).map(({ account, kind, id, signIn }) => ({ account, kind, id, signIn }))
  assert.ok(peers.some(entry => entry.signIn.harness === "antigravity" && entry.kind === "key"))
  // The empty recipient keeps the original slot. The publication name is only for transport.
  const name = await source.accounts.root.readSelection("antigravity")
  assert.ok(name)
  const remote = cloud()
  const pin = { harness: "antigravity", account: name }
  remote.wanted.push(pin)
  remote.pinned.push(pin)
  let republished = false
  const sync = new CloudSignInSync({
    accounts: recipient.accounts, capabilities: recipient.registry, dataRoot: join(root, "peer-data"), onChange: () => {},
    store: {
      ...remote.store,
      deviceSignIns: async () => ({ mine: null, revision: null, peers }),
      publishDeviceSignIns: async () => { republished = true },
    },
  })
  try {
    await sync.share(true, (await sync.check()).enrollment)
    assert.ok(await deviceAccounts(recipient.accounts, recipient.registry, "recipient", () => true).isImported("antigravity", name))
    assert.equal(remote.put.size, 0, "unselected key fallback")
    await recipient.accounts.select("antigravity", name)
    await sync.check()
    assert.equal(remote.put.size, 0, "selected key")
    assert.equal(remote.accounts.size, 0, "machine pin")
    assert.equal(republished, false)
    console.log("ok  an imported key stays out of machine fallback, selection, pins and device re-export")
  } finally {
    sync.stop()
  }
}

/** Two enrollments with the same named slot. Only the first one opted out. */
async function withdrawals() {
  const capabilities = new ProviderRegistry<ProviderAccountCapability>()
  const accounts = new HarnessAccounts(capabilities, new AccountRoot(join(root, "withdrawal-accounts")))
  for (const interrupt of ["blocked", "list", "ordinary", "named", "kept", "signed-out", "offline", "lost", "partial", "reenable", "checking"]) {
    const dataRoot = join(root, "withdrawal", interrupt)
    const owned = new Set(["ordinary", "named", "kept"])
    let scope: string | undefined = "a"
    let blocked = false
    let first = true
    const calls: string[] = []
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const remove = async (kind: string) => {
      calls.push(`${scope}:${kind}`)
      if (first && interrupt === "partial" && kind === "named") throw new Error("not applied")
      owned.delete(kind)
      if (first && interrupt === kind) scope = "b"
      if (first && interrupt === "signed-out") scope = undefined
      if (first && interrupt === "lost" && kind === "named") throw new Error("response lost")
    }
    const store: CloudSignInStore = {
      ...cloud().store,
      scope: () => scope,
      blocked: async () => {
        if (first && interrupt === "blocked") scope = "b"
        return blocked ? "no-cloud" : undefined
      },
      list: async () => {
        calls.push(`${scope}:list`)
        if (first && interrupt === "offline") throw new Error("offline")
        if (first && (interrupt === "reenable" || interrupt === "checking")) {
          entered.resolve()
          await release.promise
        }
        if (first && interrupt === "list") scope = "b"
        return {
          signIns: [{ harness: "claude", mine: owned.has("ordinary"), label: null, expiresAt: null, savedAt: "" }],
          accounts: [{ harness: "claude", account: "work", mine: owned.has("named"), label: null, expiresAt: null, savedAt: "" }],
          kept: [{ harness: "claude", source: "shared", mine: owned.has("kept"), state: "connected", label: null, expiresAt: null, connectedAt: "", refreshedAt: null, problem: null }],
        }
      },
      remove: () => remove("ordinary"),
      removeAccount: () => remove("named"),
      disconnect: () => remove("kept"),
    }
    const open = (onChange = () => {}) => new CloudSignInSync({ accounts, capabilities, dataRoot, store, onChange })
    const resumed = Promise.withResolvers<void>()
    let sync = open(() => {
      if (!first && !blocked && scope === "a") resumed.resolve()
    })
    if (interrupt === "reenable") {
      const off = sync.share(false)
      await entered.promise
      const on = sync.share(true)
      release.resolve()
      await Promise.all([off, on])
      sync.stop()
      sync = open()
      assert.equal((await sync.check()).sharing, true)
      assert.equal(owned.size, 3, "a late list cannot withdraw a re-enabled sign-in")
      sync.stop()
      continue
    }
    if (interrupt === "checking") {
      const checking = sync.share(true)
      await entered.promise
      const off = sync.share(false)
      scope = "b"
      release.resolve()
      await checking
      await off
    } else if (["offline", "lost", "partial"].includes(interrupt)) await assert.rejects(sync.share(false), /Reconnect/)
    else await sync.share(false)
    first = false
    assert.equal((await sync.current()).sharing, false)
    const paused = calls.length
    scope = "b"
    await sync.check()
    scope = "a"
    blocked = true
    await sync.check()
    assert.equal(calls.length, paused, "neither another enrollment nor a blocked one can withdraw")
    blocked = false
    if (interrupt === "offline") sync.heard()
    else {
      sync.stop()
      sync = open(resumed.resolve)
      sync.start()
    }
    await resumed.promise
    assert.equal(owned.size, 0, interrupt)
    assert.ok(calls.every((call) => call.startsWith("a:")), interrupt)
    for (const kind of ["ordinary", "named", "kept"]) {
      const count = calls.filter((call) => call === `a:${kind}`).length
      assert.equal(count, interrupt === "partial" && kind === "named" ? 2 : 1, `${interrupt} must reconcile ${kind} against a new list`)
    }
    const done = calls.length
    sync.heard(42)
    sync.heard()
    await sync.check()
    sync.stop()
    sync = open()
    await sync.check()
    assert.equal(calls.length, done, "completed opt-out stays idle through a restart")
    sync.stop()
  }
  console.log("ok  withdrawals survive restart, recheck ownership and stop at a changed enrollment or later choice")
}

async function enrollmentConsent() {
  const { registry, accounts } = harnessesOn(new AccountRoot(join(root, "consent")))
  await accounts.addApiKey("antigravity", AGY_KEY)
  const dataRoot = join(root, "consent-data")
  let owner = "account-a/device-1"
  const published: string[] = []
  const remote = cloud()
  let compute = false
  const store: CloudSignInStore = {
    ...remote.store,
    enrollment: () => owner,
    blocked: async () => compute ? undefined : "no-cloud",
    deviceSignIns: async () => ({ mine: null, revision: null, peers: [] }),
    publishDeviceSignIns: async write => { if (write.entries.length) published.push(owner) },
  }
  const open = () => new CloudSignInSync({ accounts, capabilities: registry, dataRoot, store, onChange: () => {} })
  let sync = open()
  const initial = await sync.check()
  assert.equal(initial.deviceSharing, false)
  assert.ok(initial.enrollment)
  await sync.share(true)
  assert.equal(published.length, 0, "cloud setup cannot enable device sharing")
  await sync.share(true, initial.enrollment)
  assert.deepEqual(published, [owner], "approved without compute")
  sync.stop()
  sync = open()
  assert.equal((await sync.check()).deviceSharing, true)
  assert.equal(published.length, 2)
  compute = true
  for (owner of ["account-b/device-1", "account-a/device-2"]) {
    assert.equal((await sync.check()).sharing, false)
    assert.equal((await sync.share(true, initial.enrollment)).deviceSharing, false)
    assert.equal(remote.put.size, 0)
    assert.equal(published.length, 2)
  }
  owner = "account-a/device-1"
  await sync.share(false, initial.enrollment)
  sync.stop()
  sync = open()
  assert.equal((await sync.check()).deviceSharing, false)
  assert.equal(published.length, 2)
  sync.stop()
  const path = join(dataRoot, "cloud", "sign-ins.json")
  const shared = { enrollment: initial.enrollment, sent: {}, since: {} }
  for (const sharing of [true, false]) {
    await writeFile(path, JSON.stringify({ version: 2, sharing, shared }))
    sync = open()
    const migrated = await sync.check()
    assert.equal(migrated.sharing, sharing, "the legacy machine choice survives for this enrollment")
    assert.equal(migrated.deviceSharing, false, "legacy approval never includes device accounts")
    assert.equal(published.length, 2)
    sync.stop()
  }
  console.log("ok  sharing requires approval for this account and enrollment, including after a restart")
}

try {
  await enrollmentConsent()
  await withdrawals()
  await deviceOnlyKey()
  // The Mac: each harness's key account, saved as Settings saves a pasted key.
  const macRoot = new AccountRoot(join(mac, ".mako"))
  const { registry, accounts } = harnessesOn(macRoot)
  const fake = cloud()
  // Claude Code was signed in before, and Mako Cloud keeps that sign-in's chain for this Mac.
  fake.kept.set("claude", { harness: "claude", label: "claude@example.invalid", state: "connected", expiresAt: null, connectedAt: new Date().toISOString(), refreshedAt: null, problem: null, token: "AbCdEfGh", source: "shared", mine: true })
  let scope: string | undefined
  const sync = new CloudSignInSync({ accounts, capabilities: registry, store: {
    ...fake.store,
    scope: () => scope,
    // The first check waits for the account to finish restoring this device.
    blocked: async () => { scope ??= "account/device"; return undefined },
  }, dataRoot: join(root, "data"), onChange: () => {} })

  // Signed in to Antigravity with Google alone (no key): nothing goes, and Settings says why in one quiet line.
  await sync.check()
  let state = await sync.share(true)
  assert.ok((await sync.current()).harnesses.length)
  scope = "another/device"
  assert.equal((await sync.current()).harnesses.length, 0)
  scope = "account/another"
  assert.equal((await sync.current()).harnesses.length, 0)
  scope = "account/device"
  assert.equal(row(state, "antigravity")?.status, "signed-out")
  assert.match(row(state, "antigravity")?.note ?? "", /Gemini API key\. Cloud machines cannot use Google, Gemini Enterprise or Agent Platform sign-ins/)
  assert.ok(!fake.put.has("antigravity"))
  console.log("ok  Antigravity without a key sends nothing to a cloud machine")

  await accounts.addApiKey("antigravity", AGY_KEY)
  await accounts.addApiKey("claude", CLAUDE_KEY)
  state = await sync.check()
  for (const harness of ["antigravity", "claude"] as const) {
    assert.equal(row(state, harness)?.status, "sent", `${harness}'s key account reaches the cloud`)
    assert.equal(row(state, harness)?.label, "API key")
    assert.equal(row(state, harness)?.expiresAt, null, "a key doesn't lapse")
  }
  assert.deepEqual(fake.put.get("antigravity")?.payload, { savedApiKey: AGY_KEY })
  assert.deepEqual(fake.put.get("claude")?.payload, { savedApiKey: CLAUDE_KEY })
  assert.ok(fake.calls.includes("disconnect claude"), "the chain Mako Cloud kept for Claude's earlier sign-in goes, so machines run on the key")
  for (const key of [AGY_KEY, CLAUDE_KEY]) assert.ok(!said(state).includes(key), "Settings sees names and times, never the key")
  const puts = fake.calls.filter((call) => call.startsWith("put")).length
  await sync.check()
  assert.equal(fake.calls.filter((call) => call.startsWith("put")).length, puts, "an unchanged key isn't sent again")
  console.log("ok  a key account's key goes to the cloud as it is, for Antigravity and Claude Code alike, and a kept chain gives way")

  // The machine: its host installs what the account holds, and runs each harness's default account on its key.
  home = machine.home
  process.env.HOME = machine.home
  const machineRoot = new AccountRoot(join(machine.home, ".mako"))
  const onMachine = harnessesOn(machineRoot)
  const signIns = [...fake.put.values()]
  const installed = await installCloudSignIns(onMachine.registry, signIns, machine)
  assert.deepEqual(installed.map((entry) => [entry.harness, entry.status]).sort(), [["antigravity", "installed"], ["claude", "installed"]])
  for (const harness of ["antigravity", "claude"]) {
    const link = join(machine.home, ".mako", "cloud-keys", harness)
    assert.equal(await readlink(link), join(machine.secrets, ".mako", "cloud-keys", harness), `${harness}'s key is linked to the folder in memory`)
    assert.equal((await lstat(join(machine.secrets, ".mako", "cloud-keys", harness))).mode & 0o777, 0o600, `${harness}'s key is the host's alone`)
  }
  const agy = await onMachine.accounts.launch("antigravity", { PATH: process.env.PATH, HOME: machine.home, GOOGLE_API_KEY: "a-stray-key" }, { trackCredential: false })
  assert.equal(agy.env.GEMINI_API_KEY, AGY_KEY, "agy on the machine runs on the key the Mac's key account holds")
  assert.equal(agy.env.GOOGLE_API_KEY, undefined, "no other Google credential rides along")
  assert.ok(agy.env.MAKO_AGY_DATA_DIRECTORY, "its sessions go to a key's own data directory, as on the Mac")
  const claude = await onMachine.accounts.launch("claude", { PATH: process.env.PATH, HOME: machine.home }, { trackCredential: false })
  assert.equal(claude.env.ANTHROPIC_API_KEY, CLAUDE_KEY, "Claude Code on the machine runs on its key")
  console.log("ok  on the machine each harness's default account runs on the key it was given, kept in memory and linked from home")

  // The machine hands its sign-ins over again on every hello and after each fetch, a launch's warm start included: the
  // same key installed again mid-launch is the same credential, and the turn that launch admits goes out.
  const keyFile = (harness: string) => join(machine.secrets, ".mako", "cloud-keys", harness)
  const placed = await Promise.all(["antigravity", "claude"].map(async (harness) => (await lstat(keyFile(harness))).ino))
  const launched = await Promise.all((["antigravity", "claude"] as const).map((harness) => onMachine.accounts.launch(harness, { PATH: process.env.PATH, HOME: machine.home })))
  for (let round = 0; round < 3; round++) {
    await installCloudSignIns(onMachine.registry, signIns, machine)
    await Promise.all(launched.map((launch, index) => onMachine.accounts.assertLaunch(index === 0 ? "antigravity" : "claude", launch)))
  }
  assert.deepEqual(await Promise.all(["antigravity", "claude"].map(async (harness) => (await lstat(keyFile(harness))).ino)), placed, "an unchanged key's file isn't rewritten")
  for (const launch of launched) assert.ok(!launch.credential?.revision.includes(AGY_KEY) && !launch.credential?.revision.includes(CLAUDE_KEY), "a revision is never made of the key")
  console.log("ok  the same key installed again mid-launch leaves the file and the revision as they were, and the launch's turn goes out")

  // A new key on the Mac replaces the machine's, and its launches see the change.
  const capability = onMachine.registry.get("antigravity")!
  const before = await capability.credentialRevision("default")
  assert.ok(!before.includes(AGY_KEY), "a revision is never made of the key")
  home = mac
  process.env.HOME = mac
  const agyAccount = (await accounts.list()).find((account) => account.harness === "antigravity" && account.authType === "api")!
  await accounts.select("antigravity", null)
  await accounts.remove("antigravity", agyAccount.name)
  await accounts.addApiKey("antigravity", AGY_NEXT)
  await sync.check()
  assert.deepEqual(fake.put.get("antigravity")?.payload, { savedApiKey: AGY_NEXT })
  home = machine.home
  process.env.HOME = machine.home
  await installCloudSignIns(onMachine.registry, [...fake.put.values()], machine)
  assert.equal(await readFile(join(machine.home, ".mako", "cloud-keys", "antigravity"), "utf8"), AGY_NEXT)
  assert.notEqual(await capability.credentialRevision("default"), before, "a replaced key is a new credential, so a running agy restarts on it")
  await assert.rejects(onMachine.accounts.assertLaunch("antigravity", launched[0]!), (error) => error instanceof ExecutionAccountChanged && error.reason === "credentials",
    "a launch made on the old key is refused its next turn, and restarts on the new one")
  await onMachine.accounts.assertLaunch("claude", launched[1]!)
  console.log("ok  a key changed on the Mac replaces the machine's, as a new credential")

  // Claude Code signed in again on the Mac and shared as its own sign-in: the key goes, and its own file takes its place.
  const claudeOwn: CloudSignIn = { harness: "claude", label: "claude@example.invalid", expiresAt: null, payload: { credentials: { claudeAiOauth: { accessToken: "access-fixture", refreshToken: "", expiresAt: Date.now() + 3_600_000, scopes: ["user:inference"] } } } }
  await installCloudSignIns(onMachine.registry, [fake.put.get("antigravity")!, claudeOwn], machine)
  assert.equal(await lstat(join(machine.home, ".mako", "cloud-keys", "claude")).catch(() => null), null, "Claude's key went when its own sign-in arrived")
  assert.equal((await onMachine.accounts.launch("claude", { PATH: process.env.PATH, HOME: machine.home }, { trackCredential: false })).env.ANTHROPIC_API_KEY, undefined)

  // The account signed out of Antigravity: its key leaves the machine, and agy runs on nothing it was given.
  const after = await installCloudSignIns(onMachine.registry, [claudeOwn], machine)
  assert.ok(after.some((entry) => entry.harness === "antigravity" && entry.status === "removed"))
  assert.equal(await lstat(join(machine.secrets, ".mako", "cloud-keys", "antigravity")).catch(() => null), null)
  assert.equal((await onMachine.accounts.launch("antigravity", { PATH: process.env.PATH, HOME: machine.home }, { trackCredential: false })).env.GEMINI_API_KEY, undefined)
  console.log("ok  a harness's own sign-in replaces its key on the machine, and a sign-in the account drops takes the key with it")

  // A cloud Thread pinned to one of the Mac's accounts (here Claude's key account, by its name on the Mac): its machine
  // asks for it, Mako Cloud tells the Mac, and the Mac sends that account's own sign-in, not the one it has selected.
  home = mac
  process.env.HOME = mac
  const pinnedTo = (await accounts.list()).find((account) => account.harness === "claude" && account.authType === "api")!.name
  const unpinned = (await accounts.list()).find((account) => account.harness === "antigravity" && account.authType === "api")!.name
  // A machine asks for this Mac's Antigravity account too, which no cloud Thread is pinned to: never sent.
  fake.wanted.push({ harness: "claude", account: pinnedTo }, { harness: "claude", account: "on-another-mac" }, { harness: "antigravity", account: unpinned })
  await sync.check()
  assert.equal(fake.accounts.size, 0, "a machine's ask alone sends nothing: no cloud Thread is pinned to any of them yet")
  fake.pinned.push({ harness: "claude", account: pinnedTo }, { harness: "claude", account: "on-another-mac" })
  await sync.check()
  assert.deepEqual(fake.accounts.get(`claude:${pinnedTo}`)?.payload, { savedApiKey: CLAUDE_KEY }, "the pinned account's own sign-in goes, by its name")
  assert.ok(!fake.accounts.has("claude:on-another-mac"), "an account this Mac doesn't have is another device's to send")
  assert.ok(!fake.accounts.has(`antigravity:${unpinned}`), "an account this Mac has that no cloud Thread is pinned to isn't sent, though a machine asks for it")
  const slot = `claude:${pinnedTo}`
  const namedPuts = () => fake.calls.filter((call) => call === `put ${slot}`).length
  fake.otherDevice.add(slot)
  const publisher = registry.get("claude")!
  const listing = publisher.listAccounts.bind(publisher)
  const local = mock.method(publisher, "listAccounts", async (selected: string | null) =>
    (await listing(selected)).map((entry) => entry.name === pinnedTo ? { ...entry, email: "local@example.com" } : entry))
  const originalSlot = fake.accounts.get(slot)!
  fake.accounts.set(slot, { ...originalSlot, label: "elsewhere@example.com" })
  assert.match(row(await sync.check(), "claude")?.problem ?? "", /different sign-in/)
  assert.equal(namedPuts(), 1, "a matching local name is not a matching principal")
  local.mock.restore()
  fake.accounts.set(slot, originalSlot)
  await sync.check()
  assert.equal(namedPuts(), 1, "a peer filling the same slot must not trigger a new upload")
  fake.pinned.length = 0
  await sync.check()
  assert.ok(fake.accounts.has(slot), "the peer alone can withdraw its upload")
  fake.pinned.push({ harness: "claude", account: pinnedTo })
  fake.accounts.set(slot, { ...fake.accounts.get(slot)!, expiresAt: new Date(0).toISOString() })
  await sync.check()
  assert.equal(namedPuts(), 2, "an expired peer can be replaced")
  fake.otherDevice.delete(slot)
  fake.accounts.delete(slot)
  await sync.check()
  assert.equal(namedPuts(), 3, "a missing slot is filled even if the local sign-in has not changed")
  fake.pinned.length = 0
  await sync.check()
  assert.ok(!fake.accounts.has(`claude:${pinnedTo}`), "once no cloud Thread is pinned to it, it's taken back, though a machine still asks")
  fake.pinned.push({ harness: "claude", account: pinnedTo })
  await sync.check()
  assert.ok(fake.accounts.has(`claude:${pinnedTo}`), "pinned again, it goes again")
  fake.wanted.length = 0
  await sync.check()
  assert.ok(!fake.accounts.has(`claude:${pinnedTo}`), "once no machine asks for it, it's taken back")
  console.log("ok  the Mac sends the sign-in of an account a machine asks for by name only while a cloud Thread is pinned to it, and takes it back once none is or none asks")

  // The machine: a launch pinned to that account asks for it, waits for it, and runs on it; never on another account.
  home = machine.home
  process.env.HOME = machine.home
  const pinned = harnessesOn(machineRoot)
  const machineAccounts = new MachineAccounts()
  pinned.accounts.onMachine(machineAccounts)
  const told: CloudWantedAccount[][] = []
  machineAccounts.connect((accounts) => told.push(accounts))
  const machineEnv = { PATH: process.env.PATH, HOME: machine.home }
  const launching = pinned.accounts.launch("claude", machineEnv, { trackCredential: false, account: pinnedTo })
  while (!told.length) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(told.at(-1), [{ harness: "claude", account: pinnedTo }], "the machine asks for the account its launch is pinned to")
  const given = machineAccounts.given([claudeOwn], [{ harness: "claude", account: pinnedTo, label: "API key", expiresAt: null, payload: { savedApiKey: CLAUDE_KEY } }])
  assert.deepEqual(given.map((signIn) => signIn.payload), [{ savedApiKey: CLAUDE_KEY }], "the pinned account's sign-in takes the place of the account's one per harness")
  machineAccounts.installed(await installCloudSignIns(pinned.registry, given, machine))
  const onPinned = await launching
  assert.equal(onPinned.env.ANTHROPIC_API_KEY, CLAUDE_KEY, "and the launch runs on it")
  assert.equal(onPinned.account.name, pinnedTo, "as the account it's pinned to")
  await pinned.accounts.assertLaunch("claude", onPinned, pinnedTo)

  // Pinned to one no device has sent, with none of the account's devices there: held, in words that say where it is.
  const away = pinned.accounts.launch("claude", machineEnv, { trackCredential: false, account: "work" })
  while (told.at(-1)?.[0]?.account !== "work") await new Promise((resolve) => setTimeout(resolve, 5))
  machineAccounts.given([claudeOwn], [{ harness: "claude", account: "work", missing: true, away: true }])
  await assert.rejects(away, (error: Error) => /work's Claude Code sign-in is on your (Mac|computer), which isn't reachable now/.test(error.message), "never run on another account")
  await assert.rejects(pinned.accounts.assertLaunch("claude", onPinned, pinnedTo), /sign-in changed/)
  // Not there yet, a device there to send it: the launch waits for it a moment, then is held until it comes.
  machineAccounts.given([claudeOwn], [{ harness: "claude", account: "work", missing: true, away: false }])
  await assert.rejects(machineAccounts.pinned("claude", "work", "Claude Code", 20), /getting work's Claude Code sign-in from your (Mac|computer)/)
  console.log("ok  a machine runs a pinned Thread on that account's own sign-in, asking for it by name, and holds it while it can't")

  // The Mac's own Antigravity sign-in running on GEMINI_API_KEY goes the same way.
  home = mac
  process.env.HOME = mac
  await accounts.select("antigravity", null)
  process.env.GEMINI_API_KEY = AGY_KEY
  state = await sync.check()
  assert.equal(row(state, "antigravity")?.status, "sent")
  assert.deepEqual(fake.put.get("antigravity")?.payload, { savedApiKey: AGY_KEY })
  console.log("ok  Antigravity's own sign-in on GEMINI_API_KEY goes to the cloud as a key account's does")

  // Signed in with Google (the default account, no GEMINI_API_KEY) while a key account is kept here: the key goes, so
  // the account's machines run Antigravity signed in rather than not at all.
  delete process.env.GEMINI_API_KEY
  fake.put.delete("antigravity")
  await accounts.addApiKey("antigravity", AGY_NEXT)
  await accounts.select("antigravity", null)
  state = await sync.check()
  assert.equal(row(state, "antigravity")?.status, "sent")
  assert.deepEqual(fake.put.get("antigravity")?.payload, { savedApiKey: AGY_NEXT })
  console.log("ok  Antigravity signed in with Google still sends a key account kept here, for the cloud")
  fake.wanted.push({ harness: "claude", account: pinnedTo })
  await sync.check()
  assert.ok(fake.accounts.has(slot))
  await sync.share(false)
  assert.ok(!fake.accounts.has(slot), "turning sharing off also withdraws the named sign-in")
  sync.stop()

  // A second Mac: no Antigravity key here, and the account has one from the first. This Mac keeps it as a key account
  // of its own, and Antigravity runs on it here, the key never pasted again. One the person removes stays removed.
  {
    const second = join(root, "second-mac")
    home = second
    process.env.HOME = second
    const there = harnessesOn(new AccountRoot(join(second, ".mako")))
    const elsewhere = cloud()
    elsewhere.put.set("antigravity", { harness: "antigravity", label: "API key", expiresAt: null, payload: { savedApiKey: AGY_KEY } })
    const store = {
      ...elsewhere.store,
      list: async () => ({ signIns: [...elsewhere.put.values()].map((signIn) => ({ harness: signIn.harness, label: signIn.label, expiresAt: signIn.expiresAt, savedAt: "", mine: elsewhere.calls.includes(`put ${signIn.harness}`) })), kept: [] }),
      takeKey: async (harness: CloudSignInHarness) => { elsewhere.calls.push(`take ${harness}`); return elsewhere.put.has(harness) ? { kind: "saved" as const, key: AGY_KEY } : null },
    }
    const secondSync = new CloudSignInSync({ accounts: there.accounts, capabilities: there.registry, store, dataRoot: join(second, "data"), onChange: () => {} })
    const limited = there.registry.get("antigravity")
    assert.ok(limited?.mode === "selectable")
    limited.keyRequiresSelection = true
    await secondSync.check()
    assert.ok(!elsewhere.calls.includes("take antigravity"), "a restricted key cannot replace the terminal login")
    delete limited.keyRequiresSelection
    let taken = await secondSync.check()
    assert.ok(elsewhere.calls.includes("take antigravity"))
    assert.equal(row(taken, "antigravity")?.status, "sent")
    assert.ok(!said(taken).includes(AGY_KEY), "never in what Settings sees")
    const launch = await there.accounts.launch("antigravity", { ...process.env })
    assert.equal(launch.env.GEMINI_API_KEY, AGY_KEY, "Antigravity runs on it here")
    // The person removes it here: it isn't taken back by itself, and Settings offers it.
    await there.accounts.select("antigravity", null)
    await there.accounts.remove("antigravity", launch.account.name)
    elsewhere.calls.length = 0
    taken = await secondSync.check()
    taken = await secondSync.check()
    assert.ok(!elsewhere.calls.includes("take antigravity"), "a removal here stands")
    assert.equal(row(taken, "antigravity")?.status, "offered")
    taken = await secondSync.take("antigravity")
    assert.ok(elsewhere.calls.includes("take antigravity"), "and Use here takes it again")
    assert.equal(row(taken, "antigravity")?.status, "sent")
    secondSync.stop()
  }
  console.log("ok  a second Mac keeps the account's Antigravity key as its own and runs on it; a removal there stands")

  // The account keeps one sign-in per harness. A restart sends nothing unchanged, and a device whose sign-in is older
  // than the one another device shared never replaces it: before, each device's restart sent its own again.
  {
    const accountRoot = new AccountRoot(join(mac, ".mako-restarts"))
    const { registry, accounts } = harnessesOn(accountRoot)
    await accounts.addApiKey("antigravity", AGY_KEY)
    const dataRoot = join(root, "restart-data")
    const calls: string[] = []
    let listing: { mine: boolean; savedAt: string } | undefined
    const store: CloudSignInStore = {
      ...cloud().store,
      scope: () => "account/device",
      enrollment: () => "enrollment-1",
      list: async () => ({ signIns: listing ? [{ harness: "antigravity", label: "API key", expiresAt: null, ...listing }] : [], kept: [] }),
      put: async (signIn: CloudSignIn) => {
        calls.push(`put ${signIn.harness}`)
        listing = { mine: true, savedAt: new Date().toISOString() }
      },
      remove: async (harness: CloudSignInHarness) => { calls.push(`remove ${harness}`); listing = undefined },
    }
    const open = () => new CloudSignInSync({ accounts, capabilities: registry, store, dataRoot, onChange: () => {} })
    const puts = () => calls.filter((call) => call === "put antigravity").length
    const first = open()
    await first.share(true)
    await first.check()
    assert.equal(puts(), 1)
    first.stop()
    // A restart: the same enrollment, the same key.
    const second = open()
    await second.check()
    assert.equal(puts(), 1, "a restart doesn't send an unchanged sign-in again")
    second.stop()
    // Another device shares its own afterwards: it's the newer, and this device's restart leaves it.
    await new Promise((resolve) => setTimeout(resolve, 5))
    listing = { mine: false, savedAt: new Date().toISOString() }
    const third = open()
    const kept = await third.check()
    await third.check()
    assert.equal(puts(), 1, "an older sign-in never replaces another device's newer one")
    assert.ok(row(kept, "antigravity")?.elsewhere, "Settings says machines use another device's sign-in")
    // Signing out here doesn't take the other device's sign-in from the account.
    third.stop()
    // The key changes here: now this device's is the newer, and it goes.
    await accounts.addApiKey("antigravity", AGY_NEXT)
    const fourth = open()
    const sent = await fourth.check()
    assert.equal(puts(), 2, "a sign-in that changed here after the other device's goes")
    assert.equal(row(sent, "antigravity")?.status, "sent")
    assert.ok(!row(sent, "antigravity")?.elsewhere)
    assert.ok(!calls.includes("remove antigravity"))
    fourth.stop()
    // Two checks at once still send once.
    listing = undefined
    const fifth = open()
    await Promise.all([fifth.check(), fifth.check(), fifth.check()])
    assert.equal(puts(), 3, "a sign-in gone from the account is sent again, once")
    fifth.stop()
  }
  console.log("ok  a restart sends no unchanged sign-in, and an older one never replaces another device's newer one")

  // Devin's own sign-in is a key that doesn't rotate: a new Mac's Devin gets the account's credentials file where it
  // reads it, and only where there's none.
  {
    const data = join(root, "devin-data")
    const env = { ...process.env, XDG_DATA_HOME: data }
    const credentials = 'windsurf_api_key = "devin-test-fixture-key"\n'
    assert.equal(await devinCloudSignIn.adopt!({ credentials }, env), true)
    assert.equal(await readFile(join(data, "devin", "credentials.toml"), "utf8"), credentials)
    assert.equal((await lstat(join(data, "devin", "credentials.toml"))).mode & 0o777, 0o600)
    assert.equal(await devinCloudSignIn.adopt!({ credentials: 'windsurf_api_key = "another"\n' }, env), false, "one there already stays")
    assert.equal(await devinCloudSignIn.adopt!({ credentials: "no key here" }, { ...env, XDG_DATA_HOME: join(root, "devin-empty") }), false)
  }
  console.log("ok  Devin's credentials file from the account is written where Devin reads it, never over one there")
} finally {
  process.env = original
  await rm(root, { recursive: true, force: true })
}
