import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import { join } from "node:path"
import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { openCodeAccountCapability } from "@mako/host/harnesses/opencode/accounts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { claudeAccountCapability } from "@mako/host/harnesses/claude/accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"

const execFileAsync = promisify(execFile)
const sandbox = await mkdtemp(join(os.tmpdir(), "mako-account-routing-"))
const accounts = new AccountRoot(join(sandbox, ".mako"))
const accountDir = (provider: string, name: string) => accounts.dir(provider, name)
const codexAccounts = codexAccountCapability(accounts, new DiscoveryProcesses())
const claudeAccounts = claudeAccountCapability(accounts)
const openCodeAccounts = openCodeAccountCapability(new NativeStores(false))

mock.method(os, "homedir", () => sandbox)
syncBuiltinESMExports()
try {
  for (const capability of [codexAccounts, claudeAccounts]) {
    const base = {
      OPENAI_API_KEY: "fixture",
      ANTHROPIC_API_KEY: "fixture",
      CLAUDE_CONFIG_DIR: "/elsewhere",
      CODEX_HOME: "/elsewhere",
      PATH: "/fixture",
    }
    const overrides = capability.provider === "codex"
      ? ["OPENAI_API_KEY", "CODEX_HOME"]
      : ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"]
    const ordinary = Object.fromEntries(Object.entries(base).filter(([key]) => !overrides.includes(key)))
    // Codex is told its default home, the one Mako lists and reads, rather than left to find one from the system.
    if (capability.provider === "codex") Object.assign(ordinary, { CODEX_HOME: join(sandbox, ".codex") })
    assert.deepEqual(await capability.accountEnv(null, base), ordinary, "the default is the CLI's ordinary login, whatever the shell exported")
    await assert.rejects(
      capability.accountEnv("missing", base),
      /selected.*account/i
    )
    for (const invalid of ["../escape", "/absolute", "..", "a/b", "a\\b"])
      assert.throws(
        () => accountDir(capability.provider, invalid),
        /Invalid account name/
      )
    const directory = accountDir(capability.provider, "saved")
    await mkdir(directory, { recursive: true })
    const marker = join(directory, "existing-identity")
    await writeFile(marker, "preserve")
    assert.ok(capability.captureAccount, `${capability.provider} captures accounts`)
    await assert.rejects(capability.captureAccount("saved"), /EEXIST/)
    assert.equal(await readFile(marker, "utf8"), "preserve")
  }
  const codexDir = accountDir("codex", "ready")
  await mkdir(codexDir, { recursive: true })
  await writeFile(
    join(codexDir, "auth.json"),
    JSON.stringify({ OPENAI_API_KEY: "fixture" })
  )
  const realCodex = join(sandbox, ".codex")
  await mkdir(join(realCodex, "sessions"), { recursive: true })
  for (const name of ["state_5.sqlite", "models_cache.json", "auth.json.bak"])
    await writeFile(join(realCodex, name), "")
  const nameLine = (id: string, name: string, at: string) =>
    JSON.stringify({ id, thread_name: name, updated_at: at })
  const sharedLog = [
    nameLine("a", "shared older", "2026-09-28T10:00:00.5Z"),
    nameLine("c", "shared newer", "2026-09-28T10:00:00.5Z"),
  ]
  await writeFile(join(realCodex, "session_index.jsonl"), `${sharedLog.join("\n")}\n`)
  const ownLog = [
    nameLine("a", "own newer", "2026-09-28T10:00:00.51Z"),
    nameLine("b", "own only", "2026-09-28T09:00:00Z"),
    nameLine("c", "own older", "2026-09-28T10:00:00.41Z"),
  ]
  await writeFile(join(codexDir, "session_index.jsonl"), `${ownLog.join("\n")}\n`)
  const ownArchive = join(codexDir, "archived_sessions")
  await mkdir(ownArchive)
  await writeFile(join(ownArchive, "rollout-own.jsonl"), "{}\n")
  const codexEnv = await codexAccounts.accountEnv("ready", {
    OPENAI_API_KEY: "other",
    CODEX_HOME: join(sandbox, "elsewhere"),
  })
  assert.deepEqual(codexEnv, { CODEX_HOME: codexDir })
  for (const name of [
    "sessions",
    "archived_sessions",
    "session_index.jsonl",
    "state_5.sqlite",
  ])
    assert.equal(
      await realpath(join(codexDir, name)),
      await realpath(join(realCodex, name)),
      `${name} is shared`
    )
  for (const name of ["models_cache.json", "auth.json.bak"])
    assert.equal(existsSync(join(codexDir, name)), false, `${name} stays private`)
  assert.equal(
    await readFile(join(realCodex, "archived_sessions", "rollout-own.jsonl"), "utf8"),
    "{}\n"
  )
  assert.equal(
    await readFile(join(realCodex, "session_index.jsonl"), "utf8"),
    `${[...sharedLog, ownLog[0], ownLog[1]].join("\n")}\n`
  )
  await codexAccounts.accountEnv("ready", {})
  assert.equal(
    (await readFile(join(realCodex, "session_index.jsonl"), "utf8")).split("\n").length,
    5,
    "adopting again adds nothing"
  )
  await assert.rejects(
    codexAccounts.accountEnv("saved", {}),
    /signed out\. Sign in again/
  )
  await writeFile(join(codexDir, "auth.json"), "{}")
  await assert.rejects(
    codexAccounts.accountEnv("ready", {}),
    /login is unreadable\. Sign in again/
  )
  const claudeDir = accountDir("claude", "ready")
  await mkdir(claudeDir, { recursive: true })
  await writeFile(join(claudeDir, ".credentials.json"), "{}")
  await assert.rejects(
    claudeAccounts.accountEnv("ready", {}),
    /signed out\. Sign in again/
  )
  await writeFile(
    join(claudeDir, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "fixture" } })
  )
  assert.deepEqual(
    await claudeAccounts.accountEnv("ready", {
      ANTHROPIC_API_KEY: "other",
    }),
    { CLAUDE_CONFIG_DIR: claudeDir }
  )
  await Promise.all([
    accounts.writeSelection("codex", "ready"),
    accounts.writeSelection("claude", "saved"),
  ])
  assert.equal(await accounts.readSelection("codex"), "ready")
  assert.equal(await accounts.readSelection("claude"), "saved")
  await writeFile(join(sandbox, ".mako", "accounts", "selection", "codex.json"), "broken")
  await assert.rejects(accounts.readSelection("codex"), /selection is invalid/)
  await accounts.writeSelection("codex", null)
  assert.equal(await accounts.readSelection("codex"), null)
  const savedHomes = {
    CODEX_HOME: process.env.CODEX_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  }
  try {
    process.env.CODEX_HOME = codexDir
    process.env.CLAUDE_CONFIG_DIR = claudeDir
    process.env.XDG_DATA_HOME = join(sandbox, "xdg")
    await mkdir(join(process.env.XDG_DATA_HOME, "opencode"), {
      recursive: true,
    })
    await writeFile(
      join(process.env.XDG_DATA_HOME, "opencode", "auth.json"),
      JSON.stringify({ fixture: { type: "api", key: "fixture" } })
    )
    assert.equal(
      (await codexAccounts.listAccounts(null)).find(
        (account) => account.name === "default"
      )?.dir,
      realCodex,
      "an exported CODEX_HOME does not move the default account"
    )
    assert.equal(
      (await claudeAccounts.listAccounts(null)).find(
        (account) => account.name === "default"
      )?.dir,
      join(sandbox, ".claude"),
      "an exported CLAUDE_CONFIG_DIR does not move the default account"
    )
    assert.equal(
      (await openCodeAccounts.listAccounts(null))[0]?.providerId,
      "fixture"
    )
    for (const capability of [
      codexAccounts,
      claudeAccounts,
      openCodeAccounts,
    ]) {
      assert.ok(capability.label)
      assert.ok(capability.loginCommand)
    }
  } finally {
    for (const [key, value] of Object.entries(savedHomes)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  console.log(
    "Account routing rejects missing identities and traversal, keeps the default on the CLI's ordinary login, preserves existing captures, and shares a Codex account's archive, names and state with the real home"
  )
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(sandbox, { recursive: true, force: true })
}

// A host whose profile is a temporary folder (USERPROFILE on Windows, HOME elsewhere, as Node's homedir() reads them)
// launches the default Codex account in that folder's `.codex`, named, so Codex can't take the system's profile
// folder instead: on Windows it would, whatever USERPROFILE says, and a sealed test would run on the person's login.
const profile = await mkdtemp(join(os.tmpdir(), "mako-codex-profile-"))
try {
  const fixture = fileURLToPath(new URL("./fixtures/codex-default-home.ts", import.meta.url))
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", fixture, join(profile, ".mako")], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, HOME: profile, USERPROFILE: profile },
  })
  assert.equal(JSON.parse(stdout), join(profile, ".codex"), "the default account's CODEX_HOME is inside the host's own profile")
  assert.ok(existsSync(join(profile, ".codex")), "and exists, as Codex requires of a CODEX_HOME it's given")
  console.log("The default Codex account launches with CODEX_HOME named inside the host's profile folder")
} finally {
  await rm(profile, { recursive: true, force: true })
}

await import("./test-windows-codex-stores.js")
