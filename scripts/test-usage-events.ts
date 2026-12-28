import assert from "node:assert/strict"
import type { AccountUsage } from "@mako/host/contracts/accounts"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { AccountUsageReadings } from "@mako/host/harnesses/account-usage-readings"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { spendWatch } from "@mako/host/usage/index"

const reading = (usedPercent: number): AccountUsage => ({ status: "ok", windows: [{ usedPercent, windowMinutes: 300, resetsAt: null }] })
const registry = new ProviderRegistry<ProviderAccountCapability>()
const calls: string[] = []
const harnesses = ["claude", "codex", "cursor", "grok", "antigravity", "opencode", "devin"]
for (const provider of harnesses) registry.register({
  provider, label: provider, mode: "observed", loginCommand: "fixture",
  listAccounts: async () => [],
  accountEnv: async (_, base) => base,
  selectedAccount: () => ({ name: "default" }),
  credentialRevision: async () => "fixture",
  accountUsage: async (name) => {
    calls.push(provider + ":" + name)
    return name === "key" ? { status: "unavailable" } : reading(50)
  },
})

const usage = new AccountUsageReadings(registry)
const names = ["default", "other", "team", "key"]
const start = performance.now()
for (const harness of harnesses) {
  await Promise.all(names.map(name => usage.read(harness, name)))
  calls.length = 0
  const watch = spendWatch(() => harness, (...args) => usage.spent(...args), undefined, undefined, () => "team")
  const batch = (status: "running" | "ready") => watch({ type: "live-batch", batch: { id: "fixture", revision: 1, updates: [], sessionChanges: { status } } })
  batch("running")
  const event = batch("ready")
  assert.ok(event?.type === "account-usage-spent")
  await Promise.all(names.map(name => usage.read(harness, name)))
  console.log(harness, "probes after spending", calls.length)
  assert.deepEqual(calls, [harness + ":team"])
  assert.equal(event.name, "team")
  assert.equal(usage.spent(harness, undefined, undefined, "other"), true)
  assert.equal((await usage.read(harness, "key")).status, "unavailable")
}
console.log("Seven fixtures in ms", performance.now() - start)
