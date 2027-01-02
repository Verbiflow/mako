import { AccountUsageAnswerSchema } from "@mako/protocol/account-usage"
import type { DeviceSignInsWrite } from "@mako/protocol/device-sign-ins"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { fileURLToPath } from "node:url"
import { AGY_RUNS, agySignInDirectory } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { finLogin } from "@mako/host/contracts/fin-tuning"
import { openCodeAccounts } from "@mako/host/harnesses/opencode/zen"
import { memorySecrets } from "@mako/host/base/secrets"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { apiKeyAccountName, withApiKeyAccounts } from "@mako/host/harnesses/api-key-accounts"
import { claudeAccountCapability, claudeKeyEnvironment } from "@mako/host/harnesses/claude/accounts"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { createCursorAccountCapability } from "@mako/host/harnesses/cursor/accounts"
import { CursorSdkAuth } from "@mako/host/harnesses/cursor/sdk/auth"
import { CursorCredentialStore, CursorAccountKeys } from "@mako/host/harnesses/cursor/sdk/credentials"
import { createDevinAccountCapability } from "@mako/host/harnesses/devin/accounts"
import { OfflineRenewals } from "@mako/host/harnesses/offline-renewals"
import { DeviceSignInSync } from "@mako/host/harnesses/device-sign-in-sync"
import { DeviceSignInsReadSchema } from "@mako/protocol/device-sign-ins"
import { deviceAccounts } from "@mako/host/harnesses/device-accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { grokAccountCapability, grokKeyEnvironment } from "@mako/host/harnesses/grok/accounts"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

const home = await mkdtemp(join(os.tmpdir(), "mako-device-accounts-"))
const original = { ...process.env }
const platform = process.platform
const runAs = (system: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: system, configurable: true })
mock.method(os, "homedir", () => home)
syncBuiltinESMExports()

function device(dir: string) {
  const root = new AccountRoot(join(home, dir))
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  const secrets = memorySecrets()
  const credentials = new CursorCredentialStore(secrets)
  const keys = new CursorAccountKeys(secrets)
  const auth = new CursorSdkAuth({ credentials, env: async () => ({}), openUrl: async () => {}, cliKey: async () => null })
  mock.method(auth, "status", async () => ({ state: { status: "signed-in", source: "mako" }, checkedAt: Date.now() }))
  registry.register(openCodeAccounts(new NativeStores(true), root, secrets))
  const processes = new DiscoveryProcesses()
  registry.register(withApiKeyAccounts(claudeAccountCapability(root), root, secrets, claudeKeyEnvironment))
  registry.register(codexAccountCapability(root, processes))
  registry.register(createCursorAccountCapability(auth, keys))
  registry.register(antigravityAccounts(root, secrets))
  registry.register(createDevinAccountCapability(root))
  registry.register(withApiKeyAccounts(grokAccountCapability(root, processes), root, secrets, grokKeyEnvironment))
  const accounts = new HarnessAccounts(registry, root)
  const sync = (scope = "first", current = () => true) => deviceAccounts(accounts, registry, scope, current)
  return { root, registry, keys, credentials, accounts, sync }
}

const first = "account-11111111"
const second = "account-22222222"
const profile = async (dir: string, user: string, organizationUuid: string | null = "organization") => {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: user, organizationUuid: organizationUuid ?? undefined, emailAddress: user + "@example.com" } }))
  await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: randomUUID(), refreshToken: "source-only" } }))
}
const key = () => randomUUID()
try {
  // No access to this machine's stores, even when testing Claude's macOS Keychain path.
  const standIn = fileURLToPath(new URL("./fixtures/security-stand-in.cjs", import.meta.url))
  await writeFile(join(home, "security"), `#!${process.execPath}
const fs = require("node:fs"), security = require(${JSON.stringify(standIn)}), args = security.command()
const file = require("node:path").join(__dirname, args[args.indexOf("-s")+1])
if (args[0] === "find-generic-password") {
  if (!fs.existsSync(file)) process.exit(44)
  process.stderr.write(security.report(fs.readFileSync(file,"utf8")))
} else if (args[0] === "add-generic-password") fs.writeFileSync(file, security.value(args))
else if (args[0] === "delete-generic-password") fs.rmSync(file, {force:true})
else process.exit(1)
`, { mode: 0o700 })
  process.env.PATH = home + ":" + original.PATH
  process.env.HOME = home
  for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_AUTH_PATH", "GROK_HOME", "XDG_DATA_HOME", "GEMINI_HOME", "CURSOR_API_KEY"]) delete process.env[name]
  const source = device("source")
  const destination = device("destination")
  await profile(source.root.dir("claude", first), "personal")
  await profile(source.root.dir("claude", second), "work")
  await profile(destination.root.dir("claude", first), "existing")
  await destination.root.writeSelection("claude", first)
  const saved = { version: 1 as const, method: "pasted" as const, savedAt: new Date().toISOString(), apiKey: key() }
  await source.credentials.save(saved)
  await source.keys.store(first).save({ ...saved, method: "browser", apiKey: key() })
  await destination.credentials.save({ ...saved, apiKey: key() })
  const localKey = (await destination.credentials.load())?.apiKey
  for (const provider of ["antigravity", "claude", "grok", "opencode"]) await source.accounts.addApiKey(provider, key())
  const token = (sub: string) => "test." + Buffer.from(JSON.stringify({ sub, chatgpt_account_id: "workspace" })).toString("base64url") + ".example"
  const login = (sub: string) => ({ tokens: { account_id: "workspace", access_token: token(sub), refresh_token: "source-only" } })
  for (const [name, auth] of [
    [first, login("alice")], [second, login("bob")], [apiKeyAccountName(), { OPENAI_API_KEY: key() }],
    ["account-33333333", { tokens: { account_id: "workspace", access_token: key() } }],
    ["account-44444444", { OPENAI_API_KEY: key(), tokens: { refresh_token: key() } }],
    ["account-55555555", { tokens: { access_token: token("alice"), id_token: token("bob") } }],
  ] as const) {
    const dir = source.root.dir("codex", name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "auth.json"), JSON.stringify(auth))
  }
  const devin = join(source.root.dir("devin", first), "data", "devin")
  await mkdir(devin, { recursive: true })
  await writeFile(join(devin, "credentials.toml"), 'windsurf_api_key = "' + key() + '"')
  const grok = source.root.dir("grok", first)
  await mkdir(grok, { recursive: true })
  await writeFile(join(grok, "auth.json"), JSON.stringify({ login: { oidc_issuer: "https://auth.x.ai", user_id: "person", team_id: "team", key: key(), refresh_token: "source-only", email: "work@example.com" } }))

  const sourceGemini = join(home, "gemini-source")
  const targetGemini = join(home, "gemini-target")
  for (const [name, method] of [[first, "consumer"], [second, "business"]]) {
    const folder = join(sourceGemini, agySignInDirectory(name))
    const profile = source.root.dir("antigravity", name)
    await mkdir(profile, { recursive: true })
    if (method === "business") await writeFile(join(profile, "kind.json"), JSON.stringify({ kind: "enterprise" }))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, "antigravity-oauth-token"), JSON.stringify({
      auth_method: method, id_token_email: "work@example.com", token: { access_token: key(), refresh_token: "source-only" },
    }))
  }
  process.env.GEMINI_HOME = sourceGemini
  runAs("win32")
  // Transferring renewal removes only the grant that was actually offered. A late response
  // must not overwrite a fresh login, even one for the very same principal.
  const transfer = device("transfer")
  const folder = transfer.root.dir("claude", first)
  await profile(folder, "alice", null)
  await mkdir(transfer.root.dir("codex", first), { recursive: true })
  const codexFile = join(transfer.root.dir("codex", first), "auth.json")
  await writeFile(codexFile, JSON.stringify(login("alice")))
  for (const provider of ["claude", "codex"]) {
    const capability = transfer.registry.get(provider)
    assert.ok(capability?.mode === "selectable")
    const adapter = capability.deviceAccounts
    const chain = capability.cloudSignIn?.chain
    assert.ok(adapter?.writeAccess && chain)
    const env = provider === "claude" ? { CLAUDE_CONFIG_DIR: folder } : { CODEX_HOME: transfer.root.dir(provider, first) }
    const before = await chain(env)
    const take = await adapter.read(first)
    const other = await source.registry.get(provider)?.cloudSignIn?.export(provider === "claude"
      ? { CLAUDE_CONFIG_DIR: source.root.dir(provider, second) } : { CODEX_HOME: source.root.dir(provider, second) })
    assert.ok(before && take && other)
    if (provider === "claude") {
      assert.ok(adapter.offlineEligible)
      assert.equal(adapter.offlineEligible(before.payload), false)
      const eligible = (accountUuid: string, organizationUuid: string) =>
        adapter.offlineEligible?.({ ...take.payload, account: { accountUuid, organizationUuid } })
      assert.equal(eligible(" ", "workspace"), false)
      assert.equal(eligible("alice", " "), false)
      assert.equal(eligible("alice", "workspace"), true)
    }
    assert.equal(await adapter.writeAccess(first, before, other), false)
    if (provider === "claude") await profile(folder, "alice", null)
    else await writeFile(codexFile, JSON.stringify({ tokens: { ...login("alice").tokens, refresh_token: key() } }))
    assert.equal(await adapter.writeAccess(first, before, take), false)
    const now = await chain(env)
    assert.ok(now)
    assert.ok(await adapter.writeAccess(first, now, take))
    assert.equal(await adapter.writeAccess(first, now, take), false)
    const accessOnly = await chain(env)
    assert.ok(accessOnly)
    assert.equal(capability.cloudSignIn?.mirror?.token(accessOnly.payload), null)
    assert.ok(await adapter.writeAccess(first, accessOnly, take))
    assert.equal(await adapter.writeAccess("default", accessOnly, take), false)
  }
  const entries = await source.sync().list()
  assert.equal(entries.length, 15)
  for (const entry of entries) {
    if (entry.kind !== "chain" || entry.harness === "antigravity") {
      assert.match(entry.account, /^shared\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\./)
      const capability = source.registry.get(entry.harness)
      assert.ok(capability?.mode === "selectable")
      const payload = entry.signIn.payload
      const principal = payload.savedApiKey ?? capability.deviceAccounts?.identity(payload)?.principal
      assert.ok(principal && createHash("sha256").update(JSON.stringify([entry.harness, entry.kind, principal])).digest("hex") === entry.id,
        "an older receiver can verify the sealed entry")
    }
    assert.ok(!("renewalFingerprint" in entry))
  }
  const opaque = entries.filter(entry => entry.account.startsWith("shared."))
  const grants = new OfflineRenewals()
  const prepared = await grants.prepare("first", opaque, { mine: null, revision: null, renewals: [] }, source.accounts, source.registry,
    () => true, () => true, async () => {})
  assert.equal(prepared.entries.length, opaque.length)
  assert.equal(prepared.renewals, undefined)
  assert.deepEqual(grants.rows("first"), [], "opaque shares cannot authorize offline renewal")
  const catalog = await source.accounts.list()
  assert.equal(catalog.find(item => item.harness === "opencode" && item.name === "default")?.portableIdentity, undefined)
  const choices = entries.map(entry => {
    const slot = entry.account.replace(/^shared\.[^.]+\./, "")
    const name = slot === "saved" ? "default" : slot
    const row = catalog.find(item => item.harness === entry.harness && item.name === name)
    assert.ok(row)
    const choice = finLogin(row)
    assert.ok(choice, entry.harness + " " + entry.kind + " needs a saved choice")
    return { harness: entry.harness, name, choice }
  })
  assert.equal(new Set(choices.map(item => item.choice)).size, entries.length)
  for (const harness of new Set(choices.map(item => item.harness))) {
    const scoped = await source.accounts.catalog(harness)
    for (const { name, choice } of choices.filter(item => item.harness === harness)) {
      const row = scoped.accounts.find(item => item.name === name)
      assert.ok(row && finLogin(row) === choice, harness + " lost a saved choice on scoped refresh")
    }
  }
  function choiceFor(harness: string, name: string) {
    const saved = choices.find(item => item.harness === harness && item.name === name)
    assert.ok(saved)
    return saved.choice
  }
  // The owner can report only after a second exchange confirms its original position.
  const generation = randomUUID()
  let write: DeviceSignInsWrite | undefined
  let capable = false
  let writes = 0
  const publisher = new DeviceSignInSync(source.sync(), {
    deviceSignIns: async (known, needOrigins) => ({
      mine: write?.revision ?? null, revision: generation,
      peers: !known || (capable && needOrigins) ? [] : undefined,
      origins: capable ? [] : undefined,
    }),
    publishDeviceSignIns: async next => { writes++; write = next },
  }, () => {})
  const publish = () => publisher.check(() => false, undefined, undefined, "owner")
  assert.deepEqual(await publish(), [])
  assert.deepEqual(await publish(), [], "the old gateway confirms publication without verifying usage")
  capable = true
  const confirmed = await publish()
  assert.ok(confirmed.length)
  assert.deepEqual(await publish(), confirmed, "a negotiated cache hit retains the same verified slots")
  capable = false
  assert.deepEqual(await publish(), [], "a rollback withdraws usage even at the same revision")
  capable = true
  assert.deepEqual(await publish(), confirmed)
  assert.equal(writes, 1, "negotiating origins never republishes the sign-ins")
  assert.ok(write)
  const ownerUsage = source.accounts.usage
  ownerUsage.scoped.begin()(confirmed, () => true)
  const provider = source.registry.get("claude")
  assert.ok(provider)
  const report = { status: "ok" as const, windows: [{ usedPercent: 37, windowMinutes: 300, resetsAt: null }] }
  const usageMock = mock.method(provider, "accountUsage", async () => report)
  await ownerUsage.read("claude", first)
  const [sample] = ownerUsage.scoped.held(Date.now())
  assert.ok(sample)
  assert.equal(write.entries[sample.binding.index]?.account, first)
  assert.equal(sample.binding.publication, write.revision)
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(sample))).sort(), ["binding", "harness", "readAt", "windows"])
  assert.equal((await ownerUsage.readShown("claude", first, 0, async () => ({ status: "error" })))?.status, "error")
  assert.ok(ownerUsage.heldOf("claude", first), "local fallback survives")
  assert.deepEqual(ownerUsage.scoped.held(Date.now()), [], "a failed refresh withdraws the shared reading")
  await ownerUsage.readShown("claude", first, 0, async () => report)
  assert.equal(ownerUsage.scoped.held(Date.now()).length, 1)
  await ownerUsage.readShown("claude", first, 0, async () => {
    ownerUsage.scoped.invalidate()
    ownerUsage.scoped.begin()(confirmed, () => true)
    return report
  })
  assert.deepEqual(ownerUsage.scoped.held(Date.now()), [], "a late read cannot inherit a new confirmation")
  await ownerUsage.readShown("claude", first, 0, async () => report)
  assert.deepEqual(ownerUsage.scoped.held(Date.now() + 30 * 60_000), [])
  assert.deepEqual(ownerUsage.scoped.held(Date.now()), [], "clock rollback cannot revive an expired reading")
  const identityPath = join(source.root.dir("claude", first), ".claude.json")
  const identity = await readFile(identityPath, "utf8")
  await writeFile(identityPath, identity.replace('"organization"', '"different"'))
  await ownerUsage.readShown("claude", first, 0, async () => report)
  assert.deepEqual(ownerUsage.scoped.held(Date.now()), [], "same user in a different organization")
  await writeFile(identityPath, identity)
  usageMock.mock.restore()
  const team = entries.filter(entry => entry.harness === "codex" && entry.kind === "chain")
  assert.deepEqual(team.map(entry => entry.account).sort(), [first, second])
  assert.equal(new Set(team.map(entry => entry.id)).size, 2)
  const codex = source.registry.get("codex")
  assert.ok(codex)
  const profiles = (await codex.listAccounts(null)).filter(row => row.name === first || row.name === second)
  assert.equal(new Set(profiles.map(row => row.identity)).size, 2)
  const receiver = device("malformed")
  await receiver.credentials.save(saved)
  assert.ok(await receiver.sync().apply(team))
  await receiver.root.writeSelection("codex", first)
  const revision = randomUUID()
  const peers = entries.map(({ account, id, kind, signIn }) => ({ account, id, kind, signIn })).map(entry => {
    if (entry.signIn.harness === "codex" && entry.account === first) return entry
    if (entry.signIn.harness === "cursor") return { ...entry, signIn: { ...entry.signIn, payload: { apiKey: "short" } } }
    return { ...entry, signIn: { ...entry.signIn, payload: { ...entry.signIn.payload, unexpected: true } } }
  })
  let sent = 0
  const check = new DeviceSignInSync(receiver.sync(), {
    deviceSignIns: async known => DeviceSignInsReadSchema.parse({ mine: null, revision, peers: known === revision ? undefined : peers }),
    publishDeviceSignIns: async write => { sent += write.entries.length },
  }, () => {})
  await check.check(() => false)
  await check.check(() => false)
  assert.equal(sent, 2, "bad peer entries cannot prevent publication even at the same revision")
  assert.equal(await receiver.sync().isImported("codex", second), false)
  assert.equal(await receiver.sync().isImported("codex", first), true)
  assert.equal(await receiver.root.readSelection("codex"), first)
  assert.ok((await readFile(join(receiver.root.dir("codex", first), "auth.json"), "utf8")).includes(token("alice")))
  for (const name of ["claude", "devin", "cursor", "antigravity", "grok"]) assert.equal(await receiver.sync().isImported(name, first), false)
  assert.ok(!JSON.stringify(entries).includes("source-only"))
  assert.ok(entries.every(entry => entry.account !== "default"))
  process.env.GEMINI_HOME = targetGemini
  runAs("darwin")
  const target = destination.sync()
  assert.ok(await target.apply(entries))
  assert.equal(await destination.root.readSelection("claude"), first)
  assert.equal(await destination.root.readSelection("cursor"), null)
  assert.ok(localKey === (await destination.credentials.load())?.apiKey)
  for (const { harness, name, choice } of choices) {
    const resolved = await destination.accounts.finLoginName(harness, choice)
    assert.ok(resolved && await target.isImported(harness, resolved), harness + " must resolve to the shared login")
    if (name === "default" || harness === "claude" && name === first) assert.notEqual(resolved, name)
  }
  assert.equal((await destination.keys.names()).length, 2)
  assert.ok((await destination.keys.store(first).load())?.method === "pasted")
  assert.equal((await destination.sync().list()).length, 2, "only local accounts can be sent back")
  assert.equal(await destination.sync().apply(entries), false)
  assert.ok(await target.isImported("claude", second))

  const publication = write.revision
  const shared = write.entries
  const viewer = destination.accounts.usage
  let lists = 0
  const recipient = new DeviceSignInSync(target, {
    deviceSignIns: async (known, needOrigins) => {
      const held = { mine: null, revision: generation }
      if (known && !(capable && needOrigins)) return capable ? { ...held, origins: [] } : held
      lists++
      return {
        ...held, peers: shared,
        origins: capable ? shared.map((_, index) => ({ owner: "owner", publication, index, generation })) : undefined,
      }
    },
    publishDeviceSignIns: async () => { throw new Error("Unexpected publication") },
  }, () => {})
  const receive = () => recipient.check(() => false, async () => ({ entries: [] }), undefined, "recipient")
  capable = false
  assert.deepEqual(await receive(), [])
  assert.deepEqual(await receive(), [])
  assert.equal(lists, 1, "a legacy cache hit stays short")
  capable = true
  const imported = await receive()
  assert.deepEqual(await receive(), imported)
  assert.equal(lists, 2, "the upgrade needs one full response, then resumes cache hits")
  capable = false
  assert.deepEqual(await receive(), [], "an unacknowledged cache cannot verify a peer")
  capable = true
  assert.deepEqual(await receive(), imported)
  viewer.scoped.begin()(imported, () => true)
  const account = catalog.find(row => row.harness === "claude" && row.name === first)
  const local = (await destination.accounts.catalog("claude")).accounts
  assert.ok(local.some(row => row.portableIdentity === account?.portableIdentity && row.name !== first))
  const authorizedUntil = Date.now() + 25_000
  const answer = AccountUsageAnswerSchema.parse({ places: [{ id: "owner", kind: "device", digest: {
    name: "Owner", at: Date.now(), hours: [], sources: [], limits: [], scopedLimits: [{ ...sample, validUntil: authorizedUntil }],
  } }] })
  const verify = viewer.scoped.viewer()
  const [verified] = verify(answer)
  assert.ok(verified)
  assert.equal(verified.portableIdentity, account?.portableIdentity)
  assert.equal(verified.source, "owner")
  assert.equal(verified.validUntil, authorizedUntil)
  const unconfirmed = structuredClone(answer)
  delete unconfirmed.places[0]!.digest.scopedLimits![0]!.validUntil
  assert.deepEqual(verify(unconfirmed), [])
  assert.ok(!("binding" in verified))
  assert.deepEqual(viewer.held(), [])
  for (const change of [{ owner: "other" }, { index: 127 }, { generation: randomUUID() }, { publication: randomUUID() }]) {
    const wrong = structuredClone(answer)
    Object.assign(wrong.places[0]!.digest.scopedLimits![0]!.binding, change)
    assert.deepEqual(verify(wrong), [])
  }
  const resetAnswer = structuredClone(answer)
  resetAnswer.places[0]!.digest.scopedLimits![0]!.windows[0]!.resetsAt = Date.now()
  assert.deepEqual(verify(resetAnswer), [])
  viewer.scoped.invalidate()
  viewer.scoped.begin()(imported, () => true)
  assert.deepEqual(verify(answer), [], "a late viewer answer cannot cross a reconnection")
  const activeViewer = viewer.scoped.viewer()
  assert.equal(activeViewer(answer).length, 1)
  viewer.noteIdentities(local.map(row => ({ ...row, signedOut: true })), "claude")
  assert.deepEqual(activeViewer(answer), [])
  const claude = destination.registry.get("claude")
  assert.ok(claude)
  const listed = await claude.listAccounts(first)
  assert.equal(listed.find(row => row.active)?.email, "existing@example.com")
  assert.equal(listed.find(row => row.name === second)?.email, "work@example.com")
  const launched = await claude.accountEnv(second, {})
  assert.equal(launched.CLAUDE_CONFIG_DIR, destination.root.dir("claude", second))
  const before = await claude.cloudSignIn?.export(launched)
  await profile(source.root.dir("claude", second), "work")
  process.env.GEMINI_HOME = sourceGemini
  const google = join(sourceGemini, agySignInDirectory(first), "antigravity-oauth-token")
  const signIn = (refresh: string) => writeFile(google, JSON.stringify({
    auth_method: "consumer", id_token_email: "work@example.com", token: { access_token: key(), refresh_token: refresh },
  }))
  await signIn("source-only")
  const renewed = await source.sync().list()
  process.env.GEMINI_HOME = targetGemini
  const edits: string[] = []
  const unsubscribe = destination.accounts.onCatalogChange((provider, name) => edits.push(provider + ":" + name))
  assert.ok(await target.apply(renewed))
  assert.ok(JSON.stringify(before) !== JSON.stringify(await claude.cloudSignIn?.export(launched)))
  assert.equal(await target.apply(renewed), false)
  assert.equal(await destination.accounts.finLoginName("antigravity", choiceFor("antigravity", first)), first)
  process.env.GEMINI_HOME = sourceGemini
  await signIn(key())
  assert.equal(await source.accounts.finLoginName("antigravity", choiceFor("antigravity", first)), undefined, "same email and method cannot authorize a replacement")
  process.env.GEMINI_HOME = targetGemini
  unsubscribe()
  assert.deepEqual(edits.sort(), ["antigravity:" + first, "claude:" + second], "each changed peer login needs one fresh reading")
  await assert.rejects(destination.sync("first", () => false).apply([]))
  assert.ok(await target.isImported("claude", second))
  await destination.keys.store(first).save({ ...saved, apiKey: key() })
  assert.equal(await destination.accounts.finLoginName("cursor", choiceFor("cursor", first)), undefined, "a replaced mirror cannot use its old provenance")
  await destination.root.writeSelection("claude", second)
  await assert.rejects(destination.sync("signed-out").apply(entries))
  const run = join(targetGemini, AGY_RUNS, agySignInDirectory(first), "active")
  await mkdir(run, { recursive: true })
  await writeFile(join(run, "state"), "active")
  await destination.root.writeSelection("antigravity", first)
  const active = await destination.accounts.launch("antigravity", process.env, { holder: { kind: "run" }, account: first })
  assert.ok(active.hold)
  const withdrawal = destination.sync("signed-out").apply([])
  assert.ok(await withdrawal)
  assert.equal(await destination.sync("signed-out").clearForeign?.(), false)
  await destination.accounts.completePendingRemovals()
  assert.equal(await destination.accounts.keep("antigravity", first), false)
  await assert.rejects(destination.accounts.assertLaunch("antigravity", active, first))
  await assert.rejects(destination.accounts.launch("antigravity", process.env, { account: first }), /being removed/)
  await assert.rejects(destination.accounts.launch("antigravity", process.env), /being removed/)
  assert.equal(await readFile(join(run, "state"), "utf8"), "active")
  active.hold.release()
  await destination.accounts.completePendingRemovals()
  await assert.rejects(readFile(join(run, "state")), { code: "ENOENT" })
  assert.equal(await destination.root.readSelection("antigravity"), first)
  assert.equal(await destination.root.readSelection("claude"), second, "a withdrawal never switches the selection")
  assert.equal(await target.isImported("claude", second), false)
  assert.ok((await readFile(join(destination.root.dir("claude", first), ".claude.json"), "utf8")).includes("existing"))
  assert.deepEqual(await destination.keys.names(), [first], "a locally replaced key survives")
  assert.equal(await destination.sync("signed-out").apply([]), false)
  for (const { harness, choice } of choices) assert.equal(await destination.accounts.finLoginName(harness, choice), undefined, "withdrawal left a saved choice on " + harness)
  const isolated = device("isolated")
  const pending = isolated.sync("one")
  const claudeOnly = entries.filter(entry => entry.harness === "claude" && entry.kind === "chain")
  assert.ok(await pending.apply(claudeOnly))
  assert.equal(await pending.clearForeign?.(), false)
  await isolated.root.writeSelection("claude", first)
  const offline = claudeOnly.map(entry => ({ ...entry, signIn: {
    ...entry.signIn, expiresAt: new Date(1).toISOString(),
    payload: { account: entry.signIn.payload.account, oauth: { accessToken: key(), expiresAt: 1 } },
  } }))
  assert.ok(await pending.apply(offline))
  assert.equal(await isolated.accounts.deviceAccountReady("claude", first), false, "a peer cannot renew expired access offline")
  assert.equal(await isolated.sync("one").apply(offline), false)
  assert.ok(await isolated.sync("one").apply(claudeOnly))
  assert.equal(await isolated.root.readSelection("claude"), first)
  assert.equal(await isolated.accounts.deviceAccountReady("claude", first), true, "the same pin works again when the owner reconnects")
  assert.ok(await isolated.sync("two").clearForeign?.())
  assert.equal(await pending.isImported("claude", first), false)

  // A holder on another host exits before its release callback can finish removal.
  const crashed = device("restart")
  assert.ok(await crashed.sync().apply(team))
  await crashed.root.writeSelection("codex", first)
  const otherHost = mock.method(crashed.accounts.holds, "heldElsewhere", async () => true)
  assert.ok(await crashed.sync().apply([]))
  assert.equal(await crashed.sync().apply([]), false)
  otherHost.mock.restore()
  const replaced = join(crashed.root.dir("codex", second), "auth.json")
  await writeFile(replaced, JSON.stringify(login("replacement")))
  const restarted = device("restart")
  await restarted.accounts.completePendingRemovals()
  await assert.rejects(readFile(join(restarted.root.dir("codex", first), "auth.json")), { code: "ENOENT" })
  assert.ok((await readFile(replaced, "utf8")).includes(token("replacement")))
  assert.equal(await restarted.root.readSelection("codex"), first)
  assert.equal(await restarted.sync().apply([]), false)
  assert.ok(await restarted.sync().apply(team))
  assert.ok((await readFile(join(restarted.root.dir("codex", first), "auth.json"), "utf8")).includes(token("alice")))

  // A credential owned here may need renewal even when Settings has never asked for usage.
  const owner = source.registry.get("claude")
  assert.ok(owner)
  const expired = async () => writeFile(join(source.root.dir("claude", second), ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: key(), refreshToken: "source-only", expiresAt: Date.now() - 1000 } }))
  const reconnect = device("reconnect")
  await reconnect.sync().apply(claudeOnly)
  await reconnect.root.writeSelection("claude", second)
  const held = reconnect.accounts.holds.hold("claude", second, { kind: "run" })
  await expired()
  let probes = 0
  owner.refreshForExport = async name => {
    assert.equal(name, second)
    probes++
    if (probes === 1) throw new Error("No response")
    await profile(source.root.dir("claude", name), "work")
  }
  process.env.GEMINI_HOME = sourceGemini
  const hasWork = async (mayRefresh?: () => boolean) =>
    (await source.sync().list(mayRefresh)).some(entry => entry.harness === "claude" && entry.account === second)
  assert.equal(await hasWork(() => false), false)
  assert.ok((await source.sync().list(() => false, true)).some(entry => entry.harness === "claude" && entry.account === second))
  const published = async () => (await source.sync().list(() => false)).filter(entry => entry.harness === "claude")
  assert.ok(await reconnect.sync().apply(await published()))
  assert.equal(await reconnect.accounts.deviceAccountReady("claude", second), false)
  assert.equal(await reconnect.sync().apply(await published()), false)
  held.release()
  await reconnect.accounts.completePendingRemovals()
  assert.equal(await reconnect.sync().apply(await published()), false)
  assert.equal(await reconnect.accounts.deviceAccountReady("claude", second), false)
  assert.equal(probes, 0, "the gateway already handles this login")
  assert.deepEqual(await Promise.all([hasWork(), hasWork()]), [false, false])
  assert.equal(probes, 1, "overlapping checks and an ambiguous result cannot immediately replay a renewal")
  await expired()
  assert.ok(await hasWork())
  assert.ok(await reconnect.sync().apply(await published()))
  assert.equal(await reconnect.root.readSelection("claude"), second)
  assert.ok(await reconnect.accounts.deviceAccountReady("claude", second))
  assert.equal(probes, 2, "a different credential has its own renewal and the new access is read back")
  await writeFile(join(source.root.dir("claude", second), ".credentials.json"), "{broken")
  await assert.rejects(source.sync().list(), { message: "A device sign-in could not be read." })
  console.log("Device accounts passed across isolated file and Keychain stores")
} finally {
  runAs(platform)
  process.env = original
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(home, { recursive: true, force: true })
}
