import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { GROK_AUTH_ENV, grokAccountCapability, grokKeyEnvironment } from "@mako/host/harnesses/grok/accounts"
import { describeConnection } from "@mako/host/harnesses/connection-capability"
import {
  createGrokConnection,
  grokConnectionState,
} from "@mako/host/harnesses/grok/connection"
import { grokProfileLoader } from "@mako/host/harnesses/grok/profile"
import { DiscoveryProcesses, type DiscoveryOptions } from "@mako/host/harnesses/discovery-process"
import { grokUpdateEnvironment } from "@mako/host/harnesses/grok/index"
import { resolveExecutable } from "@mako/host/base/executable"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { ProviderConnectionState } from "@mako/host/contracts/provider-connection"

const processes = new DiscoveryProcesses()
const grokConnection = (options: Parameters<typeof createGrokConnection>[2]) =>
  createGrokConnection(processes, grokProfileLoader(processes), options)

assert.deepEqual(
  grokConnectionState({
    protocolVersion: 1,
    authMethods: [{ id: "grok.com", name: "Grok" }],
  }),
  { status: "signed-out" }
)
assert.deepEqual(
  grokConnectionState({
    protocolVersion: 1,
    authMethods: [{ id: "cached_token", name: "Cached" }],
  }),
  { status: "signed-in", source: "cli" }
)
assert.deepEqual(
  grokConnectionState({
    protocolVersion: 1,
    authMethods: [{ id: "xai.api_key", name: "Key" }],
  }),
  { status: "signed-in", source: "env" }
)
assert.equal(
  grokConnectionState({
    protocolVersion: 1,
    _meta: { defaultAuthMethodId: "oidc" },
    authMethods: [{ id: "cached_token", name: "Cached" }],
  }).status,
  "signed-out",
  "respect the provider's chosen auth method"
)
let state: ProviderConnectionState = { status: "signed-out" }
const commands: string[][] = []
let verified = 0
let changed = 0
const checked = (env: NodeJS.ProcessEnv) => {
  assert.equal(env.GROK_AUTH_PATH, "selected")
  for (const name of GROK_AUTH_ENV) assert.ok(!(name in env))
}
const capability = grokConnection({
  env: () => ({ GROK_AUTH_PATH: "selected", XAI_API_KEY: "ambient" }),
  read: async env => {
    checked(env)
    return state
  },
  run: async (args, env) => {
    checked(env)
    commands.push(args)
    state =
      args[0] === "login"
        ? { status: "signed-in", source: "cli" }
        : { status: "signed-out" }
  },
  verifyModels: async env => {
    checked(env)
    verified++
  },
})
assert.equal(capability.label, "Grok Build")
capability.onChange?.(() => {
  changed++
})
assert.equal((await capability.status()).status, "signed-out")
assert.equal(
  (await capability.act({ kind: "sign-in-browser" })).status,
  "signed-in"
)
assert.equal(verified, 1)
assert.equal(changed, 1)
assert.deepEqual(commands, [["login", "--oauth"]])
await capability.act({ kind: "sign-out" })
assert.equal((await capability.status()).status, "signed-out")
assert.equal(changed, 2)
assert.deepEqual(commands[1], ["logout"])
await assert.rejects(
  capability.act({ kind: "sign-in-key", apiKey: "fixture" }),
  /CLI configuration/
)
const rejected = grokConnection({
  read: async () => ({ status: "signed-out" }),
  run: async () => {},
})
await assert.rejects(
  rejected.act({ kind: "sign-in-browser" }),
  /could not be verified/
)
const unavailable = grokConnection({
  read: async () => {
    throw new Error("Offline")
  },
})
assert.equal(
  (await unavailable.status()).status,
  "unavailable",
  "a failed probe must not claim the user signed out"
)
// Intercept discovery before it spawns. A billing read must run as the same account as a turn.
const home = await mkdtemp(join(tmpdir(), "mako-grok-accounts-"))
const original = process.env
try {
  const root = new AccountRoot(home)
  const discovery = new DiscoveryProcesses()
  const probes: NodeJS.ProcessEnv[] = []
  const profile = grokProfileLoader(discovery)
  const modelQueries: NodeJS.ProcessEnv[] = []
  mock.method(discovery, "run", async ({ env, args }: DiscoveryOptions) => {
    if (args[0] === "models") {
      modelQueries.push(env)
      return "* model (default)"
    }
    probes.push(env)
    throw new Error("stop before spawn")
  })
  const accounts = grokAccountCapability(root, discovery)
  const own = join(home, "own.json")
  const work = join(root.dir("grok", "work"), "auth.json")
  await mkdir(root.dir("grok", "work"), { recursive: true })
  await writeFile(join(home, process.platform === "win32" ? "grok.exe" : "grok"), "", { mode: 0o700 })
  process.env = { HOME: home, PATH: home, GROK_HOME: join(home, ".grok"), GROK_AUTH_PATH: own }
  for (const key of GROK_AUTH_ENV) process.env[key] = "fixture"
  for (const [name, path] of [["default", own], ["work", work]] as const) {
    await writeFile(path, JSON.stringify({ login: { email: name + "@example.com" } }))
    const turn = await accounts.accountEnv(name, process.env)
    await accounts.accountUsage(name)
    const billing = probes.at(-1)
    assert.ok(billing)
    const result = await profile.load(turn, home, { signal: new AbortController().signal })
    assert.equal(result.models[0]?.id, "model")
    const query = modelQueries.at(-1)
    assert.ok(query)
    for (const env of [turn, billing, query]) {
      assert.equal(env.GROK_AUTH_PATH, path)
      assert.equal(env.GROK_HOME, join(home, ".grok"))
      for (const key of GROK_AUTH_ENV) assert.ok(!(key in env), key)
    }
  }
  assert.equal(probes.length, 2)
  const dir = root.dir("grok", "key")
  const keyed = await grokKeyEnvironment("selected", process.env, dir)
  assert.equal(keyed.GROK_AUTH_PATH, join(dir, "auth.json"))
  assert.equal(keyed.GROK_HOME, join(home, ".grok"))
  assert.ok(keyed.XAI_API_KEY === "selected")
  await profile.load(keyed, home, { signal: new AbortController().signal })
  assert.equal(modelQueries.length, 3)
  assert.ok(modelQueries.at(-1)?.XAI_API_KEY === "selected")
  for (const key of GROK_AUTH_ENV) {
    assert.ok(process.env[key] === "fixture")
    if (key !== "XAI_API_KEY") assert.ok(!(key in keyed), key)
  }
  await rm(work)
  await assert.rejects(accounts.accountEnv("work", process.env), /signed out/)
  assert.equal((await accounts.accountUsage("work")).status, "missing-credentials")
  assert.equal(probes.length, 2, "a signed-out account never probes the default")
} finally {
  process.env = original
  await rm(home, { recursive: true, force: true })
}

if (process.argv.includes("--live")) {
  const env = { HOME: process.env.HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }
  const repaired = grokUpdateEnvironment(env)
  assert.equal(repaired.npm_config_allow_scripts, "@xai-official/grok")
  const npm = resolveExecutable("npm", repaired)
  assert.ok(npm)
  const grok = resolveExecutable("grok", repaired)
  assert.ok(grok)
  const result = await promisify(execFile)(
    grok,
    ["update", "--check", "--json"],
    { env: repaired, timeout: 20_000 }
  )
  const { z } = await import("zod")
  const checked = z
    .object({
      error: z.string().nullable(),
      latestVersion: z.string().nullable(),
    })
    .parse(JSON.parse(result.stdout))
  assert.equal(checked.error, null)
  assert.ok(checked.latestVersion)
  const live = grokConnection({ env: () => repaired })
  assert.notEqual((await live.status(true)).status, "unavailable")
}
console.log(
  "Grok connection: provider-owned browser login, fresh verification, logout, explicit failure and desktop updater environment hold"
)

const failedStatus = await describeConnection({
  ...capability,
  status: async () => {
    throw new Error("probe failed")
  },
  secureStorage: async () => {
    throw new Error("locked")
  },
})
assert.equal(failedStatus.state.status, "unavailable")
assert.equal(failedStatus.secureStorage, false)
