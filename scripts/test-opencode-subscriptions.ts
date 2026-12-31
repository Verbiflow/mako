import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { HostJobs } from "@mako/host/base/host-jobs"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountLogins } from "@mako/host/harnesses/account-login"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { openCodeAccounts } from "@mako/host/harnesses/opencode/zen"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const home = await mkdtemp(join(tmpdir(), "subscriptions-"))
const saved = process.env
const executable = join(home, "opencode")
const terminal = join(home, "terminal.db")
process.env = { PATH: saved.PATH, HOME: home, XDG_DATA_HOME: home, OPENCODE_DB: terminal, OPENCODE_BIN_PATH: executable }
const root = new AccountRoot(home)
const registry = new ProviderRegistry<ProviderAccountCapability>()
const capability = openCodeAccounts(new NativeStores(false), root, memorySecrets())
registry.register(capability)
const accounts = new HarnessAccounts(registry, root)
const logins = new AccountLogins(accounts, new HostJobs())
const kind = { id: "openai", fields: {} }
try {
  await writeFile(executable, `#!/usr/bin/env node
const { DatabaseSync } = require("node:sqlite")
const { mkdirSync } = require("node:fs")
const { join } = require("node:path")
const env = process.env
if (process.argv.slice(2).join(" ") !== "auth login openai --standalone --method chatgpt-browser") process.exit(2)
if (env.OPENCODE_DB !== join(env.XDG_DATA_HOME, "opencode", "opencode.db")) process.exit(3)
console.log("https://example.com/sign-in")
if (env.MODE === "cancel") process.stdin.resume()
else if (env.MODE === "deny") process.exitCode = 1
else {
  mkdirSync(join(env.XDG_DATA_HOME, "opencode"))
  const db = new DatabaseSync(env.OPENCODE_DB)
  db.exec("CREATE TABLE credential (integration_id TEXT, active INTEGER, value TEXT); CREATE TABLE session (id INTEGER); INSERT INTO session VALUES (1)")
  db.prepare("INSERT INTO credential VALUES (?, 1, ?)").run(env.MODE, JSON.stringify({ type: "oauth", access: require("node:crypto").randomUUID() }))
  db.close()
}
`, { mode: 0o700 })
  const [provider] = (await accounts.catalog()).providers
  assert.equal(provider?.nativeLogin, undefined)
  assert.equal(provider?.kinds?.[0]?.id, "openai")
  await assert.rejects(logins.start("opencode"), /Choose a provider/)
  await assert.rejects(logins.start("opencode", undefined, { id: "github-copilot", fields: {} }), /doesn't sign in/)
  process.env.MODE = "cancel"
  const pending = await logins.start("opencode", undefined, kind)
  assert.equal(pending.url, "https://example.com/sign-in")
  assert.equal((await accounts.list()).length, 1)
  await logins.cancel(pending.id)
  assert.equal((await logins.wait(pending.id)).status, "cancelled")
  for (const mode of ["deny", "wrong-provider"]) {
    process.env.MODE = mode
    await assert.rejects(async () => logins.wait((await logins.start("opencode", undefined, kind)).id), /didn't finish|didn't save/)
    assert.deepEqual((await readdir(root.provider("opencode"))).filter(name => name.startsWith("account-")), [])
  }
  process.env.MODE = "openai"
  const result = await logins.wait((await logins.start("opencode", undefined, kind)).id)
  assert.ok(result.status === "added")
  assert.equal(await root.readSelection("opencode"), null)
  const row = (await accounts.list()).find(entry => entry.name === result.name)
  assert.ok(row && !row.active && row.providerId === "openai")
  await accounts.select("opencode", result.name)
  const env = await capability.accountEnv(result.name, process.env)
  assert.notEqual(env.OPENCODE_DB, terminal)
  assert.equal((await capability.accountEnv(null, process.env)).OPENCODE_DB, terminal)
  assert.equal(capability.selectedAccount(result.name, env).name, result.name)
  await assert.rejects(logins.start("opencode", result.name), /Choose a provider/)
  await accounts.select("opencode", null)
  await capability.removeAccount(result.name)
  await assert.rejects(capability.accountEnv(result.name, process.env), /Add your ChatGPT/)
  const db = new DatabaseSync(env.OPENCODE_DB!)
  assert.equal(db.prepare("SELECT * FROM credential").all().length, 0)
  assert.equal(db.prepare("SELECT * FROM session").all().length, 1)
  db.close()
  assert.ok(!(await readdir(home)).includes("terminal.db"))
  console.log("OpenCode subscription login, refusal, cancellation, selection and removal passed")
} finally {
  await logins.stop()
  process.env = saved
  await rm(home, { recursive: true, force: true })
}
