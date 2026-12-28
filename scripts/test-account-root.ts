import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join, resolve } from "node:path"
import { mock } from "node:test"
import { resolveHostEnvironment } from "@mako/host/base/host-environment"
import { createProviderHost, type ProviderHost } from "@mako/host/harnesses/host"
import { CLAUDE_SHARED_ENTRIES, claudeAccountCapability } from "@mako/host/harnesses/claude/accounts"
import { ensureSharedLinks, shareEntries } from "@mako/host/harnesses/accounts-common"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { deviceAccounts } from "@mako/host/harnesses/device-accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"

/*
 * Where accounts live follows the host's user root and nothing else. The
 * installed app and a profile read the `~/.mako/accounts` the person already
 * has, as earlier builds wrote it, so nothing moves; a host isolated in a data
 * root of its own neither reads it nor contends for its lease.
 */

const home = await realpath(await mkdtemp(join(os.tmpdir(), "mako-account-root-")))
mock.method(os, "homedir", () => home)
syncBuiltinESMExports()
const processes = new DiscoveryProcesses()
const hostFor = (env: NodeJS.ProcessEnv): ProviderHost => {
  const environment = resolveHostEnvironment({ env, appRoot: resolve("."), platform: "darwin", home })
  const host = createProviderHost(environment)
  host.accountCapabilities.register(codexAccountCapability(host.accounts.root, processes))
  host.accountCapabilities.register(claudeAccountCapability(host.accounts.root))
  return host
}
try {
  // The layout an installed Mako left: a Codex account it keeps and chose, and Claude's choice in the older shared file.
  const accounts = join(home, ".mako", "accounts")
  const work = join(accounts, "codex", "work")
  await mkdir(work, { recursive: true, mode: 0o700 })
  await writeFile(join(work, "auth.json"), JSON.stringify({ tokens: { access_token: "fixture", account_id: "fixture-account" } }), { mode: 0o600 })
  await mkdir(join(accounts, "selection"), { mode: 0o700 })
  await writeFile(join(accounts, "selection", "codex.json"), JSON.stringify({ codex: "work" }), { mode: 0o600 })
  const personal = join(accounts, "claude", "personal")
  await mkdir(personal, { recursive: true, mode: 0o700 })
  await writeFile(join(accounts, "state.json"), JSON.stringify({ claude: "personal" }), { mode: 0o600 })
  await mkdir(join(home, ".codex"), { recursive: true })

  const installed = hostFor({ MAKO_PROD: "1" })
  const profile = hostFor({ MAKO_PROD: "1", MAKO_PROFILE: "work" })
  const isolated = hostFor({ MAKO_PROD: "1", MAKO_DATA_ROOT: join(home, "proof") })
  assert.equal(installed.accounts.root.path, accounts, "the installed app keeps accounts in ~/.mako/accounts, as before")
  assert.equal(profile.accounts.root.path, accounts, "a profile shares them")
  assert.equal(isolated.accounts.root.path, join(home, "proof", "accounts"), "an isolated host keeps its own in its data root")

  for (const host of [installed, profile]) {
    const launch = await host.accounts.launch("codex", {})
    assert.deepEqual(launch.selection, { kind: "selectable", name: "work" }, "the account the person chose is read where it was written")
    assert.equal(launch.env.CODEX_HOME, work, "and launches from the folder it was signed into")
    assert.equal(await host.accounts.root.readSelection("claude"), "personal", "an older shared selection file is still read")
    assert.deepEqual((await host.accounts.list()).filter((account) => account.active).map((account) => [account.harness, account.name]), [["codex", "work"], ["claude", "personal"]])
  }

  if (process.platform !== "win32") {
    const codex = codexAccountCapability(installed.accounts.root, processes)
    const dir = join(accounts, "codex", "inactive")
    await mkdir(dir)
    const executable = join(home, "stand-in")
    const calls = join(home, "calls")
    await writeFile(executable, String.raw`#!${process.execPath}
const fs = require("node:fs");
const isolated = process.env.CODEX_HOME !== ${JSON.stringify(dir)};
if (isolated && JSON.parse(fs.readFileSync(process.env.CODEX_HOME + "/auth.json")).tokens.refresh_token !== "") process.exit(1);
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { method, params, id } = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(calls)}, method + "\n");
  if (method === "initialize" && fs.existsSync(${JSON.stringify(join(dir, "startup"))})) process.exit(1);
  if (method === "initialized") return;
  if (method === "account/rateLimits/read" && fs.existsSync(${JSON.stringify(join(dir, "limits"))})) process.exit(1);
  if (method === "account/read" && !params.refreshToken) process.exit(1);
  if (method === "account/read" && fs.existsSync(${JSON.stringify(join(dir, "fail"))})) process.exit(1);
  if (method === "account/read" && fs.existsSync(${JSON.stringify(join(dir, "renew"))})) {
    const access = "fixture." + Buffer.from(JSON.stringify({ sub: "user", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url") + ".fixture";
    fs.writeFileSync(${JSON.stringify(join(dir, "auth.json"))}, JSON.stringify({ tokens: { account_id: "workspace", access_token: access, refresh_token: "new" } }));
  }
  const result = method === "account/rateLimits/read" ? { rateLimits: { primary: { usedPercent: 37 } } } : {};
  console.log(JSON.stringify({ id, result }));
});
`, { mode: 0o700 })
    const previous = process.env.CODEX_EXECUTABLE
    const fetch = globalThis.fetch
    process.env.CODEX_EXECUTABLE = executable
    globalThis.fetch = async () => new Response(null, { status: 401 })
    const save = (grant: string) => writeFile(join(dir, "auth.json"), JSON.stringify({
      tokens: { account_id: "workspace", access_token: "fixture." + Buffer.from(JSON.stringify({ sub: "user", exp: 1 })).toString("base64url") + ".fixture", refresh_token: grant },
    }))
    try {
      const probes = codex.usageProbes!
      await save("startup")
      await writeFile(join(dir, "startup"), "")
      assert.equal((await codex.accountUsage("inactive")).status, "stale-token", "startup failure does not ask for a new login")
      const early = await codex.renewal!.inspect("inactive")
      assert.ok(early && await probes.held(early.fingerprint) && !await probes.needsSignIn(early.fingerprint))
      assert.equal(await readFile(calls, "utf8"), "initialize\n")
      await rm(join(dir, "startup"))
      await rm(calls)
      await save("first")
      const [limits] = await Promise.all([codex.accountUsage("inactive"), codex.refreshForExport?.("inactive")])
      assert.equal(limits.status, "missing-credentials", "cached limits cannot prove a refresh of expired access")
      const first = await codex.renewal!.inspect("inactive")
      assert.ok(first && await probes.held(first.fingerprint))
      await codex.refreshForExport?.("inactive")
      const start = "initialize\ninitialized\naccount/read\n"
      const success = start + "account/rateLimits/read\n"
      assert.equal(await readFile(calls, "utf8"), success, "one renewal and no turn")
      await save("interrupted")
      await writeFile(join(dir, "fail"), "")
      globalThis.fetch = async () => { throw new Error("Offline") }
      assert.equal((await codex.accountUsage("inactive")).status, "missing-credentials")
      await codex.refreshForExport?.("inactive")
      const held = await codex.renewal!.inspect("inactive")
      assert.ok(held && await probes.needsSignIn(held.fingerprint))
      const sync = deviceAccounts(installed.accounts, installed.accountCapabilities, "fixture", () => true)
      const published = async () => (await sync.list()).find(entry => entry.harness === "codex" && entry.account === "inactive")
      assert.equal(await published(), undefined, "expired access stays local")
      assert.equal((await codexAccountCapability(profile.accounts.root, processes).accountUsage("inactive")).status, "missing-credentials")
      globalThis.fetch = async () => new Response(null, { status: 401 })
      await save("")
      assert.equal((await codex.accountUsage("inactive")).status, "missing-credentials")
      assert.equal(await readFile(calls, "utf8"), success + start, "neither a failed pair nor an access-only import starts another process")
      await rm(join(dir, "fail"))
      await save("first")
      assert.equal((await codex.accountUsage("inactive")).status, "missing-credentials")
      assert.equal(await readFile(calls, "utf8"), success + start, "restoring the first expired pair cannot refresh it again")
      await save("second")
      const staging = join(accounts, "codex", ".login-inactive")
      await mkdir(staging)
      await writeFile(join(staging, "auth.json"), await readFile(join(dir, "auth.json")))
      await save("interrupted")
      assert.deepEqual(await installed.accounts.finishLogin("codex", { name: "inactive", renew: true }, {}), { status: "renewed", name: "inactive" })
      assert.ok(await probes.held(held.fingerprint))
      await writeFile(join(dir, "renew"), "")
      assert.equal((await codex.accountUsage("inactive")).status, "ok")
      assert.equal(await readFile(calls, "utf8"), success + start + success, "a replacement grant is usable at once")
      await save("third")
      await writeFile(join(dir, "limits"), "")
      await installed.accounts.renewals.renew(codex, "inactive")
      const renewed = await codex.renewal?.inspect("inactive")
      assert.ok(renewed && renewed.expiresAt > Date.now())
      const replacement = await published()
      assert.ok(replacement && replacement.signIn.expiresAt === new Date(renewed.expiresAt).toISOString(), "sync picks up the new pair even after the limits request failed")
      await profile.accounts.renewals.renew(codex, "inactive")
      assert.equal(await readFile(calls, "utf8"), success + start + success.repeat(2), "another host reads the renewed access without a prompt or another start")
      assert.equal(await installed.accounts.root.readSelection("codex"), "work")
      assert.equal((await installed.accounts.launch("codex", {}, { account: "inactive" })).env.CODEX_HOME, dir)
      globalThis.fetch = async () => new Response("{}")
      assert.equal((await codex.accountUsage("inactive")).status, "ok")
      assert.equal(await probes.held(renewed.fingerprint), false, "a failed usage read cannot hold a fresh grant")
      await rm(join(dir, "limits"))
      const after = await codex.accountUsage("inactive")
      assert.equal(after.status === "ok" && after.windows[0]?.usedPercent, 37)
      assert.ok((await readFile(calls, "utf8")).endsWith("initialize\ninitialized\naccount/rateLimits/read\n".repeat(2)))
      assert.ok(!(await readdir(accounts)).some(name => name.startsWith(".codex-usage-")))
      // The stand-in always returns the same grant. Codex never opts into reusable grants.
      await save("new")
      assert.equal((await codex.accountUsage("inactive")).status, "ok")
      assert.ok(await probes.held(renewed.fingerprint))
      const count = await readFile(calls, "utf8")
      await save("new")
      await profile.accounts.renewals.renew(codex, "inactive")
      assert.equal(await readFile(calls, "utf8"), count, "an access advance alone cannot permit Codex replay")
    } finally {
      if (previous === undefined) delete process.env.CODEX_EXECUTABLE
      else process.env.CODEX_EXECUTABLE = previous
      globalThis.fetch = fetch
      await rm(dir, { recursive: true, force: true })
    }
  }

  // The isolated host sees none of it: every harness on its own login, and choosing writes only its own root.
  assert.equal(await installed.accounts.deviceAccountReady("codex", "work"), true)
  assert.equal(await isolated.accounts.deviceAccountReady("codex", "work"), false)
  assert.equal(await installed.accounts.deviceAccountReady("codex", "default"), false, "the active named account cannot stand in for a signed-out default")
  const own = await isolated.accounts.launch("codex", {})
  assert.deepEqual(own.selection, { kind: "selectable", name: null })
  assert.equal(own.env.CODEX_HOME, join(home, ".codex"), "its own login, named to Codex")
  assert.deepEqual((await isolated.accounts.list()).map((account) => [account.harness, account.name]), [["codex", "default"], ["claude", "default"]])
  // Codex lists its models whatever its login: its own login read without credentials is what says it can't run, unless
  // another provider in its config stands in for one. A key in the host's environment doesn't: no launch passes it on.
  const keys = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, CODEX_API_KEY: process.env.CODEX_API_KEY }
  delete process.env.OPENAI_API_KEY
  delete process.env.CODEX_API_KEY
  const codexDefault = async () => (await isolated.accounts.list()).find((account) => account.harness === "codex" && account.name === "default")
  try {
    assert.equal((await codexDefault())?.signedOut, true, "Codex's own login, with no credentials, is read signed out")
    process.env.OPENAI_API_KEY = "fixture-key"
    assert.equal((await codexDefault())?.signedOut, true, "a key in the environment signs no session in, so the row reads signed out")
    delete process.env.OPENAI_API_KEY
    await writeFile(join(home, ".codex", "config.toml"), 'model_provider = "ollama"\n')
    assert.equal((await codexDefault())?.signedOut, undefined, "another provider needs no OpenAI login")
    await rm(join(home, ".codex", "config.toml"))
    await writeFile(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "fixture-key" }), { mode: 0o600 })
    assert.equal((await codexDefault())?.signedOut, undefined, "and signed in once it has credentials")
    assert.equal(await installed.accounts.deviceAccountReady("codex", "default"), true)
    const pinned = await installed.accounts.launch("codex", {}, { account: "default" })
    assert.deepEqual(pinned.selection, { kind: "selectable", name: null, pinned: true })
    assert.equal(pinned.env.CODEX_HOME, join(home, ".codex"))
    await rm(join(home, ".codex", "auth.json"))
  } finally {
    for (const [name, value] of Object.entries(keys)) if (value !== undefined) process.env[name] = value
  }
  await isolated.accounts.select("codex", null)
  assert.deepEqual(JSON.parse(await readFile(join(accounts, "selection", "codex.json"), "utf8")), { codex: "work" }, "the person's choice is untouched")
  assert.deepEqual(JSON.parse(await readFile(join(home, "proof", "accounts", "selection", "codex.json"), "utf8")), { codex: null })

  // The launch lease is per root: while the person's Mako holds it, a profile waits and the isolated host doesn't.
  let releaseLease!: () => void
  const leased = new Promise<void>((resolveLeased) => {
    void installed.accounts.root.withMutation("codex", () => new Promise<void>((release) => {
      releaseLease = release
      resolveLeased()
    }))
  })
  await leased
  let profileLaunched = false
  const waiting = profile.accounts.launch("codex", {}).then(() => { profileLaunched = true })
  await isolated.accounts.launch("codex", {})
  assert.equal(profileLaunched, false, "the isolated host launched while the person's lease was held; the profile still waits for it")
  releaseLease()
  await waiting
  assert.equal(profileLaunched, true)
  console.log("Account root: the installed app and a profile read the existing ~/.mako/accounts unchanged; an isolated host reads, writes and leases only its own")

  // Every Claude account shares one session store with the CLI's own folder, whatever the machine had when it was added.
  {
    const realHome = join(home, "fresh", ".claude")
    const account = join(home, "fresh", "accounts", "work")
    await mkdir(account, { recursive: true })
    // A fresh machine: no ~/.claude at all yet. Before, nothing was linked and the CLI made a store of its own in the account.
    await shareEntries(realHome, account, CLAUDE_SHARED_ENTRIES)
    for (const store of ["projects", "file-history", "todos", "plans"]) {
      assert.ok((await lstat(join(account, store))).isSymbolicLink(), `${store} is linked on a fresh machine`)
      assert.equal(await realpath(join(account, store)), await realpath(join(realHome, store)))
    }
    assert.equal(await lstat(join(account, "settings.json")).catch(() => null), null, "a file the real home lacks is neither made nor linked")
    assert.equal(await lstat(join(account, "skills")).catch(() => null), null, "nor a folder that isn't a store")
    // The person's always-on rules reach every account, as their CLAUDE.md does.
    await mkdir(join(realHome, "rules"), { recursive: true })
    await shareEntries(realHome, account, CLAUDE_SHARED_ENTRIES)
    assert.equal(await realpath(join(account, "rules")), await realpath(join(realHome, "rules")), "~/.claude/rules is linked")

    // An account whose CLI already ran with a store of its own: its sessions join the shared store once, nothing lost.
    const older = join(home, "fresh", "accounts", "older")
    await mkdir(join(older, "projects", "-repo"), { recursive: true })
    await mkdir(join(realHome, "projects", "-repo"), { recursive: true })
    await writeFile(join(older, "projects", "-repo", "a.jsonl"), "{\"own\":1}\n")
    await writeFile(join(older, "projects", "-repo", "same.jsonl"), "same\n")
    await writeFile(join(realHome, "projects", "-repo", "same.jsonl"), "same\n")
    await writeFile(join(older, "projects", "-repo", "clash.jsonl"), "account's\n")
    await writeFile(join(realHome, "projects", "-repo", "clash.jsonl"), "shared\n")
    await mkdir(join(older, "projects", "-other"))
    await writeFile(join(older, "projects", "-other", "b.jsonl"), "b\n")
    await shareEntries(realHome, older, CLAUDE_SHARED_ENTRIES)
    assert.ok((await lstat(join(older, "projects"))).isSymbolicLink(), "its own store became a link")
    const merged = (await readdir(join(realHome, "projects", "-repo"))).sort()
    assert.deepEqual(merged.filter((name) => !name.startsWith("clash.jsonl.")), ["a.jsonl", "clash.jsonl", "same.jsonl"])
    assert.equal(await readFile(join(realHome, "projects", "-repo", "clash.jsonl"), "utf8"), "shared\n", "the shared file is never overwritten")
    const beside = merged.find((name) => name.startsWith("clash.jsonl.older-"))
    assert.ok(beside, "the account's different copy is kept beside it, named for the account")
    assert.equal(await readFile(join(realHome, "projects", "-repo", beside), "utf8"), "account's\n")
    assert.equal(await readFile(join(realHome, "projects", "-other", "b.jsonl"), "utf8"), "b\n")
    assert.deepEqual((await readdir(join(home, "fresh", "accounts", "older"))).filter((name) => name.includes("mako-merging")), [], "nothing is left set aside")

    // A dangling link (the real store moved or was deleted) is linked again, and a run with everything in place changes nothing.
    const dangling = join(home, "fresh", "accounts", "dangling")
    await mkdir(dangling, { recursive: true })
    await symlink(join(home, "gone", "projects"), join(dangling, "projects"))
    await shareEntries(realHome, dangling, CLAUDE_SHARED_ENTRIES)
    assert.equal(await realpath(join(dangling, "projects")), await realpath(join(realHome, "projects")))
    await shareEntries(realHome, dangling, CLAUDE_SHARED_ENTRIES)
    assert.equal(await realpath(join(dangling, "projects")), await realpath(join(realHome, "projects")))

    // A name alone (Codex's entries) keeps its old meaning: only what the real home has, and an entry of the account's own stays.
    const codexHome = join(home, "fresh", ".codex")
    const codexAccount = join(home, "fresh", "codex-account")
    await mkdir(join(codexAccount, "rules"), { recursive: true })
    await mkdir(join(codexHome, "rules"), { recursive: true })
    await ensureSharedLinks(codexHome, codexAccount, ["rules", "absent"])
    assert.ok((await lstat(join(codexAccount, "rules"))).isDirectory(), "a name alone never merges")
    assert.equal(await lstat(join(codexAccount, "absent")).catch(() => null), null)
    console.log("Claude's shared store: linked on a fresh machine, an account's own store merged once without overwriting, a dangling link fixed")
  }
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(home, { recursive: true, force: true })
}
