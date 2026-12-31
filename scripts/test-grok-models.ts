import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { syncBuiltinESMExports } from "node:module"
import os, { tmpdir } from "node:os"
import { memorySecrets } from "@mako/host/base/secrets"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { apiKeyRevision, cloudKeyPayload, withApiKeyAccounts } from "@mako/host/harnesses/api-key-accounts"
import { grokAccountCapability, grokKeyEnvironment } from "@mako/host/harnesses/grok/accounts"
import { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import type { ProviderProfileLoader } from "@mako/host/harnesses/profile-loader"
import { ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { join } from "node:path"
import { mock } from "node:test"
import { DiscoveryProcesses, type DiscoveryOptions } from "@mako/host/harnesses/discovery-process"
import { grokProfileLoader } from "@mako/host/harnesses/grok/profile"
import { normalizeGrokModels } from "@mako/sessions/model-catalog"

const listed = "* third-party (default)\n- third-party-fast\n- third-party"
const catalog = normalizeGrokModels(listed, { models: {
  hidden: { info: { name: "Hidden" } },
  "third-party": { info: {
    reasoning_effort: "retired",
    reasoning_efforts: [{ value: "low" }, { value: "low" }],
  } },
} })
assert.deepEqual(catalog.models.map(model => model.id), ["third-party", "third-party-fast"])
assert.deepEqual(catalog.settings, { model: "third-party", options: {} })
const effort = catalog.models[0].options[0]
assert.equal(effort.kind, "select")
assert.deepEqual(effort.values, [{ value: "low", label: "Low" }])
assert.deepEqual(catalog.models[1].options, [])

const home = await mkdtemp(join(tmpdir(), "grok-models-"))
try {
  const env = { GROK_HOME: home, PATH: home }
  const auth = join(home, "auth.json")
  await writeFile(join(home, process.platform === "win32" ? "grok.exe" : "grok"), "", { mode: 0o700 })
  const processes = new DiscoveryProcesses()
  const loader = grokProfileLoader(processes)
  const load = (folder: string, signal = new AbortController().signal) => loader.load(env, folder, { signal })
  assert.equal(loader.label, "Grok Build")
  assert.notEqual(loader.cacheKey(env), loader.cacheKey({ ...env, GROK_AUTH_PATH: join(home, "other") }))
  assert.notEqual(loader.cacheKey(env), loader.cacheKey({ ...env, GROK_MODELS_BASE_URL: "https://example.com" }))
  let output = "* grok-4.7 (default)"
  let calls = 0
  let running: AbortSignal | undefined
  let started = Promise.withResolvers<void>()
  let answer = Promise.withResolvers<void>()
  mock.method(processes, "run", async (options: DiscoveryOptions) => {
    assert.deepEqual(options.args, ["models"])
    running = options.signal
    calls++
    started.resolve()
    await answer.promise
    return output
  })
  const cacheKey = loader.cacheKey
  for (const cancel of ["first", "second"]) {
    const before = calls
    started = Promise.withResolvers<void>()
    answer = Promise.withResolvers<void>()
    const owner = new AbortController()
    const joiner = new AbortController()
    const first = load("one", owner.signal)
    await started.promise
    const joined = Promise.withResolvers<void>()
    const barrier = mock.method(loader, "cacheKey", (base: NodeJS.ProcessEnv) => {
      joined.resolve()
      return cacheKey(base)
    })
    const second = load("two", joiner.signal)
    await joined.promise
    barrier.mock.restore()
    const departing = cancel === "first" ? first : second
    const survivor = cancel === "first" ? second : first
    const reason = new Error("Folder closed")
    const left = assert.rejects(departing, reason)
    if (cancel === "first") owner.abort(reason)
    else joiner.abort(reason)
    // The canceled caller must settle while the CLI is still blocked.
    await left
    assert.equal(running?.aborted, false)
    answer.resolve()
    assert.equal((await survivor).models[0].id, "grok-4.7")
    assert.equal(calls, before + 1)
  }
  await load("one")
  assert.equal(calls, 3)
  started = Promise.withResolvers<void>()
  answer = Promise.withResolvers<void>()
  const pending = load("one")
  await started.promise
  await writeFile(auth, "{}")
  answer.resolve()
  await assert.rejects(pending, /settings changed/)
  const previous = await loader.signIn?.stamp(env)
  await writeFile(join(home, "config.toml"), "[models]")
  assert.notEqual(previous, await loader.signIn?.stamp(env))
  started = Promise.withResolvers<void>()
  answer = Promise.withResolvers<void>()
  const owner = new AbortController()
  const canceled = load("one", owner.signal)
  await started.promise
  owner.abort()
  assert.equal(running?.aborted, true)
  const release = answer
  answer = Promise.withResolvers<void>()
  answer.resolve()
  await load("one")
  release.resolve()
  await assert.rejects(canceled, { name: "AbortError" })
  output = "unrecognized listing"
  await assert.rejects(load("one"), /no models/)
  await writeFile(join(home, "models_cache.json"), JSON.stringify({ models: {
    "third-party": { info: { reasoning_efforts: "malformed" } },
    "third-party-fast": { info: { name: "Fast" } },
  } }))
  output = listed
  assert.deepEqual((await load("one")).models.map(model => model.label), ["third-party", "Fast"])
  // Exercise the actual account wrapper, machine install and host cache without a device sign-in.
  mock.method(os, "homedir", () => home)
  syncBuiltinESMExports()
  const original = process.env
  process.env = { ...env, HOME: home }
  const root = new AccountRoot(join(home, "accounts"))
  const capabilities = new ProviderRegistry<ProviderAccountCapability>()
  const capability = withApiKeyAccounts(grokAccountCapability(root, processes), root, memorySecrets(), grokKeyEnvironment)
  capabilities.register(capability)
  const accounts = new HarnessAccounts(capabilities, root)
  const profiles = new ProviderRegistry<ProviderProfileLoader>()
  profiles.register(loader)
  const cache = join(home, "profiles.json")
  const host = new HarnessProfiles({ accounts, profiles }, new ProviderProfileCache(cache))
  try {
    const read = async (id: string) => {
      output = "* " + id + " (default)"
      assert.equal((await host.get("grok", true)).models[0]?.id, id)
    }
    const saved = randomUUID()
    await accounts.addApiKey("grok", saved)
    const name = await root.readSelection("grok")
    assert.ok(name && capability.addApiKey && capability.cloudSignIn)
    await read("stored")
    const launch = await accounts.launch("grok", process.env, { trackCredential: false })
    const revision = apiKeyRevision(launch.env)
    assert.ok(revision)
    assert.equal(Object.values(launch.env).includes(revision), false)
    const serialized = await readFile(cache, "utf8")
    assert.equal(serialized.includes(saved) || serialized.includes(revision), false)
    const warm = calls
    await read("stored")
    assert.equal(calls, warm)
    await capability.addApiKey(name, randomUUID())
    await read("replaced")
    await accounts.addApiKey("grok", randomUUID())
    assert.notEqual(await root.readSelection("grok"), name)
    await read("new-account")
    await root.writeSelection("grok", null)
    const place = { home, secrets: join(home, "machine") }
    const initial = cloudKeyPayload(randomUUID())
    await capability.cloudSignIn.install(initial, place)
    await read("machine")
    const installed = calls
    await capability.cloudSignIn.install(initial, place)
    await read("machine")
    assert.equal(calls, installed)
    await capability.cloudSignIn.install(cloudKeyPayload(randomUUID()), place)
    await read("rotated")
    output = "* refreshed (default)"
    await host.refresh("grok")
    await read("refreshed")
    await capability.cloudSignIn.install(cloudKeyPayload(randomUUID()), place)
    output = "unrecognized listing"
    await host.refresh("grok")
    assert.deepEqual((await host.get("grok")).models, [], "a failed refresh cannot borrow the previous key's list")
  } finally {
    await host.stop()
    process.env = original
    mock.restoreAll()
    syncBuiltinESMExports()
  }
  console.log("PASS Grok Build catalog, independent cancellation, saved and machine key rotation")
} finally {
  await rm(home, { recursive: true, force: true })
}
