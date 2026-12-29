import assert from "node:assert/strict"
import { mock } from "node:test"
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
  let launched = "team"
  const watch = spendWatch(() => harness, (...args) => usage.spent(...args), undefined, undefined, () => launched)
  const batch = (status: "running" | "ready") => watch({ type: "live-batch", batch: { id: "fixture", revision: 1, updates: [], sessionChanges: { status } } })
  batch("running")
  launched = "other"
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

// An external read started before the live signal must not cause a second, older notification.
const events: AccountUsage[] = []
usage.onChange((_harness, _name, value) => events.push(value))
const pending = Promise.withResolvers<AccountUsage>()
const entered = Promise.withResolvers<void>()
usage.forget("codex", "team")
const background = usage.readElsewhere("codex", "team", () => {
  entered.resolve()
  return pending.promise
})
await entered.promise
const live = reading(90)
usage.observe("codex", "team", () => live)
pending.resolve(reading(2))
await background
assert.deepEqual(events, [live])
assert.equal(usage.heldOf("codex", "team")?.usage, live)

// Windows can stand still as the last prepaid credit is spent.
for (const remaining of [1, 0, 0]) {
  usage.spent("codex", 0, undefined, "team")
  await usage.readElsewhere("codex", "team", async () => ({
    status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: null }],
    balances: [{ label: "Credits", unit: "credits", remaining, prepaid: true }],
  }))
}
assert.equal(events.length, 3, "only the two distinct balances are news")

// A login replacement can race a read even before the endpoint request starts.
const capability = registry.get("grok")!
const revision = Promise.withResolvers<string>()
capability.credentialRevision = () => revision.promise
const delayed = usage.read("grok", "team")
usage.forget("grok", "team")
capability.credentialRevision = async () => "replacement"
const newer = await usage.read("grok", "team")
revision.resolve("fixture")
assert.equal((await delayed).status, "error")
usage.observe("grok", "team", () => reading(99), "fixture")
assert.equal(usage.heldOf("grok", "team")?.usage, newer)
assert.equal(events.at(-1), newer, "a full read also reaches other windows")

// A burst starts one trailing read for the busy login, without throttling the other login.
mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
try {
  const busy = new AccountUsageReadings(registry)
  let trailing = 0
  const refresh = () => { trailing++ }
  assert.equal(busy.spent("cursor", 20_000, refresh, "team"), true)
  for (let i = 0; i < 100; i++) assert.equal(busy.spent("cursor", 20_000, refresh, "team"), false)
  assert.equal(busy.spent("cursor", 20_000, refresh, "other"), true)
  mock.timers.tick(19_999)
  assert.equal(trailing, 0)
  mock.timers.tick(1)
  assert.equal(trailing, 1)
} finally {
  mock.timers.reset()
}
