import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { DISPLAY_TTL_MS, HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { rankModels } from "../src/components/composer/model-rank.ts"

const root = await mkdtemp(join(tmpdir(), "catalog-"))
try {
  const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const id = "fixture"
  let loads = 0
  let fail = false
  host.profiles.register({
    provider: id, label: id, defaults: { work: [] }, transport: "sdk",
    cacheKey: () => "same-runtime",
    async load(env) {
      loads++
      await delay(250)
      if (fail) throw new Error("Fixture offline")
      const model = env.FIXTURE_LOGIN ?? "other"
      return { id, label: id, available: true, transport: "sdk", models: [{ id: model, label: model, options: [] }] }
    },
  })
  mock.method(host.profiles, "list", () => [host.profiles.get(id)!])
  mock.method(host.accounts, "deviceAccountReady", async () => true)
  mock.method(host.accounts, "launch", async (_id: string, _env: NodeJS.ProcessEnv, { account }: { account: string }) => ({ env: { FIXTURE_LOGIN: account } }))
  mock.method(host.accounts, "signedIn", async () => true)
  const start = () => new HarnessProfiles(host, new ProviderProfileCache(join(root, "cache.json")))
  let profiles = start()
  const measure = async (phase: string, account: string, force = false) => {
    const before = performance.now()
    const result = await profiles.get(id, force, root, account)
    console.log(phase, (performance.now() - before).toFixed(2), "ms", loads, "total discoveries")
    assert.equal(result.models[0]?.id, account)
  }
  await measure("cold", "one")
  await measure("warm", "one")
  await measure("switch first visit", "two")
  await measure("switch back", "one")
  await profiles.stop()
  profiles = start()
  await measure("restart", "two")
  const later = Date.now() + DISPLAY_TTL_MS + 1
  mock.method(Date, "now", () => later)
  fail = true
  await measure("expired on slow failure", "one")
  await measure("explicit check", "one", true)
  await profiles.stop()
  const models = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), label: `Model ${i}`, options: [] }))
  const times = Array.from({ length: 100 }, (_, i) => {
    const before = performance.now()
    assert.ok(rankModels(models, `model ${i}`).length)
    return performance.now() - before
  }).sort((a, b) => a - b)
  console.log("5000 models, search p50/p95 ms", times[49]?.toFixed(2), times[94]?.toFixed(2))
} finally {
  mock.restoreAll()
  await rm(root, { recursive: true, force: true })
}
