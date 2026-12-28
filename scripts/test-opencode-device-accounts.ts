import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { finLogin } from "@mako/host/contracts/fin-tuning"
import { memorySecrets } from "@mako/host/base/secrets"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { deviceAccounts } from "@mako/host/harnesses/device-accounts"
import { openCodeRequestedModel } from "@mako/host/harnesses/opencode/catalog"
import { openCodeShellEnvironment } from "@mako/host/harnesses/opencode/pool"
import { openCodeAccounts } from "@mako/host/harnesses/opencode/zen"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

const home = await mkdtemp(join(tmpdir(), "opencode-device-"))
const saved = process.env
process.env = { HOME: home, XDG_DATA_HOME: home, PATH: saved.PATH }
function device(name: string) {
  const root = new AccountRoot(join(home, name))
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  const capability = openCodeAccounts(new NativeStores(false), root, memorySecrets())
  registry.register(capability)
  const accounts = new HarnessAccounts(registry, root)
  return { accounts, root, capability, sync: deviceAccounts(accounts, registry, "enrolled", () => true) }
}

try {
  const terminal = join(home, "opencode")
  await mkdir(terminal)
  const legacy = join(terminal, "auth.json")
  const file = JSON.stringify({ opencode: { type: "api", key: randomUUID() } })
  await writeFile(legacy, file)
  const owner = device("owner")
  const peer = device("peer")
  assert.equal(peer.capability.keyRequiresSelection, true, "Zen cannot replace a terminal provider by default")
  assert.equal((await owner.sync.list()).length, 0)
  const path = join(terminal, "opencode.db")
  const database = new DatabaseSync(path)
  database.exec("CREATE TABLE credential (integration_id TEXT, active INTEGER, value TEXT)")
  const insert = database.prepare("INSERT INTO credential VALUES (?, 1, ?)")
  insert.run("openai", JSON.stringify({ type: "oauth", access: randomUUID(), refresh: randomUUID() }))
  insert.run("opencode", JSON.stringify({ type: "key", key: randomUUID() }))
  database.close()
  const before = await readFile(path)
  assert.equal((await owner.sync.list()).length, 0)
  assert.equal((await owner.capability.accountUsage("default")).status, "unavailable", "one provider cannot speak for both")
  const key = randomUUID()
  await owner.accounts.addApiKey("opencode", key)
  const entries = await owner.sync.list()
  assert.equal(entries.length, 1)
  const entry = entries[0]!
  assert.equal(entry.kind, "key")
  assert.deepEqual(Object.keys(entry.signIn.payload), ["savedApiKey"])
  assert.ok(!JSON.stringify(await owner.capability.listAccounts(null)).includes(key))
  const row = (await owner.accounts.list()).find(account => account.source === "mako")
  assert.ok(row)
  const name = row.name
  const choice = finLogin(row)
  assert.ok(choice)
  const oldId = createHash("sha256").update(JSON.stringify(["opencode", "key", key])).digest("hex")
  assert.ok(entry.id === oldId, "the sealed entry must pass the older receiver’s digest check")
  assert.ok(!JSON.stringify([await owner.accounts.catalog(), choice, entry.account]).includes(oldId))
  assert.ok(entry.account.startsWith("shared.") && entry.account.endsWith("." + name))
  const prior = [{ ...entry, account: name }]
  for (const account of ["shared.", "shared.wrong." + name, entry.account + ".extra", "shared." + randomUUID() + ".default"]) {
    assert.equal(await peer.sync.apply([{ ...entry, account }]), false)
  }
  assert.equal(await peer.sync.apply([{ ...entry, id: randomUUID() }]), false)
  assert.equal(await peer.accounts.finLoginName("opencode", choice), undefined)
  const overrides: Record<string, string>[] = [{ provider: "openai" }, { path }, { server: "https://example.com" }]
  for (const extra of overrides) {
    assert.equal(await peer.sync.apply([{ ...entry, signIn: { ...entry.signIn, payload: { ...entry.signIn.payload, ...extra } } }]), false)
  }
  // An older owner publishes a digest. It cannot authorize a saved choice until the new owner proves continuity.
  assert.ok(await peer.sync.apply(prior))
  await peer.accounts.select("opencode", name)
  assert.equal(await peer.accounts.finLoginName("opencode", choice), undefined)
  assert.ok(await peer.sync.apply(entries))
  for (const snapshot of [entries, prior, entries]) {
    assert.equal(await peer.sync.apply(snapshot), false, "upgrading and downgrading must preserve the mirror in place")
    assert.equal(await peer.accounts.finLoginName("opencode", choice), name)
    assert.equal(await peer.root.readSelection("opencode"), name)
    assert.ok(!JSON.stringify(await peer.accounts.catalog()).includes(oldId))
  }
  assert.equal((await peer.sync.list()).length, 0)
  await assert.rejects(peer.accounts.select("opencode", "openai"))
  const base = { OPENCODE_DB: path, OPENCODE_AUTH_CONTENT: file, OPENCODE_API_KEY: randomUUID() }
  const live = await peer.accounts.launch("opencode", base, { holder: { kind: "run" } })
  assert.ok(live.hold)
  assert.ok(live.env.OPENCODE_API_KEY === key)
  assert.ok(!live.env.OPENCODE_AUTH_CONTENT)
  assert.ok(live.env.OPENCODE_DB && live.env.OPENCODE_DB !== path)
  assert.ok(live.env.XDG_DATA_HOME !== home)
  assert.ok(!JSON.stringify(openCodeShellEnvironment(process.execPath, live.env)).includes(key))
  const catalog = { models: [], zenOnly: true as const }
  assert.throws(() => openCodeRequestedModel(catalog, { model: "openai/example" }, undefined), /Zen/)
  assert.equal(openCodeRequestedModel(catalog, { model: "opencode/example" }, undefined).providerID, "opencode")
  const managed = new DatabaseSync(live.env.OPENCODE_DB)
  managed.exec("CREATE TABLE credential (integration_id TEXT); INSERT INTO credential VALUES ('opencode')")
  managed.close()
  await assert.rejects(peer.accounts.launch("opencode", base), /own login/)
  assert.ok(await peer.sync.apply([]))
  assert.equal(await peer.accounts.finLoginName("opencode", choice), undefined)
  await assert.rejects(peer.accounts.launch("opencode", base), /being removed/)
  live.hold.release()
  await peer.accounts.completePendingRemovals()
  await assert.rejects(peer.accounts.launch("opencode", base), /missing/)
  assert.ok((await readFile(live.env.OPENCODE_DB)).length > 0)
  assert.ok(await peer.sync.apply(prior), "a restored legacy publication can reclaim the same key’s reserved slot")
  assert.equal(await peer.root.readSelection("opencode"), name)
  assert.equal(await peer.accounts.finLoginName("opencode", choice), name)
  assert.ok(await peer.sync.apply([]))
  await peer.accounts.select("opencode", null)
  assert.ok((await peer.accounts.env("opencode", base)).OPENCODE_API_KEY === base.OPENCODE_API_KEY)
  assert.ok((await readFile(path)).equals(before))
  assert.ok((await readFile(legacy, "utf8")) === file)
  // An ID cannot be reused after withdrawal, even on a fresh host with no memory of the first publication.
  const restarted = device("peer")
  const replacement = randomUUID()
  assert.equal(await restarted.sync.apply([{ ...entry, signIn: { ...entry.signIn, payload: { savedApiKey: replacement } } }]), false)
  assert.equal(await restarted.accounts.finLoginName("opencode", choice), undefined)
  const keys = owner.capability.cloudSignIn
  assert.ok(keys?.keySignIn)
  const read = keys.keySignIn.bind(keys)
  const stale = mock.method(keys, "keySignIn", async (account: string) => {
    const priorKey = await read(account)
    await owner.capability.addApiKey!(name, replacement)
    return priorKey
  }, { times: 1 })
  assert.equal(await owner.accounts.finLoginName("opencode", choice), undefined, "a stale read cannot approve a replacement")
  stale.mock.restore()
  assert.equal(await owner.accounts.finLoginName("opencode", choice), undefined)
  const changed = await owner.sync.list()
  assert.ok(changed.length === 1 && changed[0]?.id !== entry.id)
  assert.equal(await restarted.sync.apply([{ ...changed[0]!, account: entry.account }]), false, "a valid new digest cannot reuse the old login ID")
  assert.ok(await restarted.sync.apply(changed))
  assert.equal(await restarted.accounts.finLoginName("opencode", choice), undefined)
  const binding = join(owner.root.path, ".device-logins", oldId)
  await rm(binding)
  await mkdir(binding)
  await owner.capability.addApiKey!(name, key)
  await assert.rejects(owner.sync.list(), { message: "The saved login could not be identified." })
  console.log("OpenCode device keys, terminal isolation, selection and held withdrawal passed")
} finally {
  process.env = saved
  await rm(home, { recursive: true, force: true })
}
