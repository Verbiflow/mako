import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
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
  let started = Promise.withResolvers<void>()
  let answer = Promise.withResolvers<void>()
  mock.method(processes, "run", async (options: DiscoveryOptions) => {
    assert.deepEqual(options.args, ["models"])
    calls++
    started.resolve()
    await answer.promise
    return output
  })
  const first = load("one")
  await started.promise
  // Release the first listing only when the second request has read its sign-in stamp.
  const cacheKey = loader.cacheKey
  const barrier = mock.method(loader, "cacheKey", (base: NodeJS.ProcessEnv) => {
    answer.resolve()
    return cacheKey(base)
  })
  const second = load("two")
  assert.deepEqual(await first, await second)
  barrier.mock.restore()
  assert.equal(calls, 1)
  await load("one")
  assert.equal(calls, 2)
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
  console.log("PASS Grok Build catalog, shared discovery, account change and failure recovery")
} finally {
  await rm(home, { recursive: true, force: true })
}
