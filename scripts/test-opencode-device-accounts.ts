import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
  const row = (await owner.accounts.list()).find(account => account.name === entry.account)
  assert.ok(row)
  const choice = finLogin(row)
  assert.ok(choice)
  const oldId = createHash("sha256").update(JSON.stringify(["opencode", "key", key])).digest("hex")
  assert.ok(!JSON.stringify(entries).includes(oldId) && !choice.includes(oldId))
  assert.equal(await peer.accounts.finLoginName("opencode", choice), undefined)
  const overrides: Record<string, string>[] = [{ provider: "openai" }, { path }, { server: "https://example.com" }]
  for (const extra of overrides) {
    assert.equal(await peer.sync.apply([{ ...entry, signIn: { ...entry.signIn, payload: { ...entry.signIn.payload, ...extra } } }]), false)
  }
  // An older owner publishes a digest. It cannot authorize a saved choice until the new owner proves continuity.
  assert.ok(await peer.sync.apply([{ ...entry, id: oldId }]))
  assert.equal(await peer.accounts.finLoginName("opencode", choice), undefined)
  assert.ok(await peer.sync.apply(entries))
  assert.equal(await peer.accounts.finLoginName("opencode", choice), entry.account)
  assert.equal(await peer.sync.apply(entries), false)
  assert.equal(await peer.root.readSelection("opencode"), null)
  assert.equal((await peer.sync.list()).length, 0)
  await assert.rejects(peer.accounts.select("opencode", "openai"))
  const name = entry.account
  await peer.accounts.select("opencode", name)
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
  await peer.accounts.select("opencode", null)
  assert.ok((await peer.accounts.env("opencode", base)).OPENCODE_API_KEY === base.OPENCODE_API_KEY)
  assert.ok((await readFile(path)).equals(before))
  assert.ok((await readFile(legacy, "utf8")) === file)
  // An ID cannot be reused after withdrawal, even on a fresh host with no memory of the first publication.
  const restarted = device("peer")
  const replacement = randomUUID()
  assert.equal(await restarted.sync.apply([{ ...entry, signIn: { ...entry.signIn, payload: { savedApiKey: replacement } } }]), false)
  assert.equal(await restarted.accounts.finLoginName("opencode", choice), undefined)
  await owner.capability.addApiKey!(entry.account, replacement)
  assert.equal(await owner.accounts.finLoginName("opencode", choice), undefined)
  const changed = await owner.sync.list()
  assert.ok(changed.length === 1 && changed[0]?.id !== entry.id)
  assert.ok(await restarted.sync.apply(changed))
  assert.equal(await restarted.accounts.finLoginName("opencode", choice), undefined)
  console.log("OpenCode device keys, terminal isolation, selection and held withdrawal passed")
} finally {
  process.env = saved
  await rm(home, { recursive: true, force: true })
}
