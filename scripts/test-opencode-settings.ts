import assert from "node:assert/strict"
import { mock } from "node:test"
import { withHostClient } from "@mako/host/base/host-client"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { normalizeOpenCodeModels } from "@mako/sessions/model-catalog"
import { resolveSessionSettings } from "@mako/sessions/settings"
import { openCodeRequestedModel } from "@mako/host/harnesses/opencode/catalog"
import { openCodeProfileLoader } from "@mako/host/harnesses/opencode/profile"
import { createOpenCodeDriver } from "@mako/host/harnesses/opencode/live-driver"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { admitted } from "./fixtures/admitted-start.ts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const servers = new OpenCodeServers()

// A project provider can name a model with slashes. The composer already has the full native ID,
// even when the session's catalog hasn't listed that provider yet.
const loader = openCodeProfileLoader(servers)
const project = normalizeOpenCodeModels([{ providerID: "project", id: "family/model" }])
const choice = resolveSessionSettings({
  models: project.models,
  context: "new",
  phase: "launch",
  overrides: { model: "project/family/model" },
}).settings
assert.deepEqual(choice, { model: "project/family/model" })
assert.equal(loader.nativeModelIds, true, "the session can resolve its own model without another discovery server")
for (const models of [project.models, []]) {
  assert.deepEqual(openCodeRequestedModel({ models }, choice, undefined), { providerID: "project", id: "family/model" })
}

// Exercise the host gate and the actual OpenCode native request parser with no agent or provider I/O.
const fixture = await mkdtemp(join(tmpdir(), "mako-native-choice-"))
try {
  const host = createHarnessHost(detachedHarnessContext(nativeStores, fixture))
  const profiles = new HarnessProfiles(host, new ProviderProfileCache(join(fixture, "profiles.json")))
  let discoveries = 0
  mock.method(host.accounts, "deviceAccountReady", async (_id: string, name: string) => name === "team")
  mock.method(host.accounts, "launch", async () => ({ env: { HOME: fixture }, account: { name: "default" } }))
  try {
    for (const [id, model] of [["opencode", "project/family/model"], ["claude", "custom-deployment"]] as const) {
      const installed = host.profiles.get(id)!
      assert.equal(installed.nativeModelIds, true)
      mock.method(installed, "cacheKey", () => "fixture")
      if (installed.signIn) mock.method(installed.signIn, "stamp", async () => "fixture")
      if (installed.runtimeStamp) mock.method(installed, "runtimeStamp", async () => "fixture")
      const discover = async () => {
        discoveries++
        return { id, label: id, available: true, transport: "sdk", models: [{ id: "listed", label: "Listed", options: [] }] }
      }
      mock.method(installed, "load", discover)
      if (installed.loadForSend) mock.method(installed, "loadForSend", discover)
      const before = discoveries
      const current = { nativeSessionModel: model }
      const selected = { model, options: {} }
      const resolved = await profiles.resolveLaunch(id, fixture, selected, current)
      assert.equal(resolved, selected)
      assert.equal(await profiles.resolveLaunch(id, fixture, selected, { ...current, account: "team" }), selected)
      await assert.rejects(profiles.resolveLaunch(id, fixture, selected, { ...current, account: "gone" }), /Choose another account/)
      assert.equal(discoveries, before, "unchanged native models need no second discovery")
      if (id === "opencode") {
        assert.deepEqual(openCodeRequestedModel({ models: [] }, resolved, undefined), { providerID: "project", id: "family/model" })
        assert.throws(() => openCodeRequestedModel({ models: [], zenOnly: true }, resolved, undefined), /Zen/)
      }
      // Warm the strict path with a real catalog response before checking each refusal.
      await profiles.get(id, true, fixture)
      await assert.rejects(profiles.resolveLaunch(id, fixture, selected), /Choose another model/)
      await assert.rejects(profiles.resolveLaunch(id, fixture, { model: "withdrawn" }, current), /Choose another model/)
      await assert.rejects(profiles.resolveLaunch(id, fixture, { model, options: { effort: "high" } }, current), /Choose another model/)
      await assert.rejects(profiles.resolveLaunch(id, fixture, selected, { ...current, fromDevice: true }), /Choose another model/)
      await assert.rejects(withHostClient("gateway:desktop:fixture", () => profiles.resolveLaunch(id, fixture, selected, current)), /Choose another model/)
      await assert.rejects(withHostClient("fixture", () => profiles.resolveLaunch(id, fixture, selected, current), false, undefined, { sessionProof: "fixture" }), /Choose another model/)
    }
  } finally {
    await profiles.stop()
    mock.restoreAll()
  }
} finally {
  await rm(fixture, { recursive: true, force: true })
}
console.log("Local native session models continue without discovery. New choices, pins, options and remote calls are checked.")

const variants = { low: {}, medium: {}, high: {} }
for (const defaultVariant of ["low", "high"]) {
  const catalog = normalizeOpenCodeModels([
    { id: "model", providerID: "provider", variants, defaultVariant },
  ])
  const resolved = resolveSessionSettings({
    models: catalog.models,
    context: "new",
    phase: "launch",
    overrides: { model: "provider/model" },
  })
  assert.equal(
    resolved.options.effort?.kind === "known" && resolved.options.effort.value,
    defaultVariant
  )
}
assert.equal(
  normalizeOpenCodeModels([{ id: "model", providerID: "provider", variants }])
    .models[0]?.options[0]?.current,
  undefined
)
console.log(
  "OpenCode catalog preserves declared reasoning defaults without inventing them from an unordered list"
)

if (process.argv.includes("--live")) {
  // A fresh, disposable OpenCode home: discovery must work before any cache
  // exists, and a session must open on the defaults discovery reported.
  const root = await mkdtemp(join(tmpdir(), "mako-opencode-settings-"))
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_CONFIG_CONTENT: "{}" }
  for (const name of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG_DIR"]) {
    env[name] = join(root, name)
    await mkdir(env[name]!, { recursive: true })
  }
  const driver = createOpenCodeDriver({ stores: nativeStores, servers, approvalRoot: async () => join(root, "approvals") })
  const conversationId = randomUUID()
  try {
    const started = Date.now()
    const profile = await loader.load(env, root)
    const discoveryMs = Date.now() - started
    assert.ok(profile.models.length > 0, "a fresh OpenCode home reports its models")
    assert.ok(profile.settings?.model, profile.configurationError)
    const expected = resolveSessionSettings({ models: profile.models, context: "new", phase: "launch", defaults: profile.settings })
    const session = await driver.start(root, admitted("opencode", { conversationId, emit() {}, tuning: expected.settings }, { env }))
    console.log(`OpenCode discovery (${discoveryMs} ms, ${profile.models.length} models): ${JSON.stringify(expected.settings)}; native session: ${JSON.stringify(session.settings)}`)
    assert.equal(session.settings?.model, expected.settings.model)
    assert.equal(session.settings?.options?.effort, expected.settings.options?.effort)
  } finally {
    await driver.close(conversationId)
    await rm(root, { recursive: true, force: true })
  }
}
