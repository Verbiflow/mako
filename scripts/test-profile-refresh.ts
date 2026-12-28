import assert from "node:assert/strict"
import type { HarnessProfile } from "@mako/host/contracts/providers-acp"
const requests: {
  provider: string
  cwd?: string
  resolve(value: HarnessProfile): void
  reject(error: Error): void
}[] = []
// Told of each ask, for `waitFor`.
let asked = () => {}
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
  window: Object.assign(new EventTarget(), {
    mako: {
      harnessTuning: (provider: string, cwd?: string) =>
        new Promise<HarnessProfile>((resolve, reject) => {
          requests.push({ provider, cwd, resolve, reject })
          asked()
        }),
    },
  }),
})
const { admitProfile, discoveryRetry, providers, providerStore, providerProfileKey } =
  await import("../src/state/providers.ts")
discoveryRetry.firstMs = 20
discoveryRetry.maxMs = 40
// Waits for the bridge to be asked, not for a clock: a runner that stalls past a polled deadline fires every overdue
// timer in one pass, earliest deadline first, and a 5 ms poll armed after the retry's 20 ms one ran first and read
// 6 asks with the 7th already due behind it (CI's gate, 6 !== 7). The budget's timer is armed after the retry it waits
// for, so it fires after it whatever the stall, and only a retry that never comes reaches it.
const waitFor = async (count: number, budgetMs: number) => {
  if (requests.length < count) await new Promise<void>((resolve) => {
    const gaveUp = setTimeout(resolve, budgetMs)
    asked = () => { if (requests.length >= count) { clearTimeout(gaveUp); resolve() } }
  })
  asked = () => {}
  assert.equal(requests.length, count)
}
const profile: HarnessProfile = {
  id: "test",
  label: "Test",
  models: [],
  available: true,
  transport: "acp",
  settings: { model: "old-account" },
}
const old = providers.load("test", false, "/work")
assert.equal(requests.length, 1)
const refresh = providers.refreshAccount("test")
assert.equal(requests.length, 2)
requests[1]!.resolve({ ...profile, settings: { model: "new-account" } })
await refresh
requests[0]!.resolve(profile)
await old
assert.equal(
  providerStore.get().contexts[providerProfileKey("test", "/work")]?.settings
    ?.model,
  "new-account"
)
await providers.load("test", false, "/work")
assert.equal(requests.length, 2, "fresh scoped config should be reused")
const another = providers.load("test", false, "/other")
assert.equal(requests.length, 3)
requests[2]!.resolve({ ...profile, settings: { model: "other-workspace" } })
await another
assert.equal(
  providerStore.get().contexts[providerProfileKey("test", "/work")]?.settings
    ?.model,
  "new-account"
)
console.log(
  "Profile refresh: account changes invalidate pending discovery; workspace settings remain isolated"
)

const failed = providers.load("test", true, "/work")
requests[3]!.reject(new Error("Provider discovery failed"))
await assert.rejects(failed, /Provider discovery failed/)
assert.equal(
  providerStore.get().contextErrors[providerProfileKey("test", "/work")],
  "Provider discovery failed"
)
const retry = providers.load("test", true, "/work")
requests[4]!.resolve(profile)
await retry
assert.equal(
  providerStore.get().contextErrors[providerProfileKey("test", "/work")],
  undefined
)

const unavailable = providers.load("test", true, "/work")
requests[5]!.resolve({
  ...profile,
  available: false,
  models: [],
  settings: undefined,
  error: "Timed out",
})
await unavailable
const retained =
  providerStore.get().contexts[providerProfileKey("test", "/work")]
assert.equal(retained?.settings?.model, profile.settings?.model)
assert.match(retained?.configurationError ?? "", /last reported/)
// The failed refresh asks again on its own; a good answer ends that.
await waitFor(7, 500)
requests[6]!.resolve(profile)
await new Promise((resolve) => setTimeout(resolve, 0))

// A new workspace answers with the account's catalog marked pending; the
// workspace's own report replaces it and a later borrowed answer never wins.
const borrowed: HarnessProfile = {
  ...profile,
  models: [{ id: "account-model", label: "Account model", options: [] }],
  settings: undefined,
  pending: true,
}
const fresh = providers.load("test", false, "/fresh")
requests[7]!.resolve(borrowed)
await fresh
const freshKey = providerProfileKey("test", "/fresh")
assert.equal(providerStore.get().contexts[freshKey]?.pending, true)
assert.equal(providerStore.get().contexts[freshKey]?.models.length, 1, "the picker has the account's models before discovery")
const again = providers.load("test", false, "/fresh")
assert.equal(requests.length, 9, "a borrowed answer does not arm the reuse window")
const landed = { ...borrowed, pending: undefined, settings: { model: "workspace-default" } }
admitProfile(landed, "/fresh")
requests[8]!.resolve(borrowed)
await again
assert.equal(providerStore.get().contexts[freshKey]?.settings?.model, "workspace-default", "a late borrowed answer never replaces the workspace's own report")
console.log("Profile refresh: a borrowed catalog is provisional and yields to the workspace's report")

// A failed discovery asks again on its own, backing off, and stops once the
// provider answers; the composer never waits for a window focus to recover.
const timedOut = providers.load("test", true, "/retry")
requests[9]!.resolve({
  ...profile,
  available: false,
  models: [],
  settings: undefined,
  error: "cursor-agent discovery timed out",
})
await timedOut
const retryKey = providerProfileKey("test", "/retry")
assert.equal(providerStore.get().contexts[retryKey]?.available, false)
await waitFor(11, 500)
assert.equal(requests[10]!.cwd, "/retry", "the retry asks for the failed workspace")
requests[10]!.resolve({ ...profile, available: false, models: [], settings: undefined, error: "still down" })
await waitFor(12, 500)
requests[11]!.resolve({ ...profile, settings: { model: "recovered" } })
await new Promise((resolve) => setTimeout(resolve, 120))
assert.equal(requests.length, 12, "a successful answer ends the retries")
assert.equal(providerStore.get().contexts[retryKey]?.settings?.model, "recovered")
console.log("Profile refresh: a failed discovery retries with backoff until it answers")

// Switching accounts keeps what the picker showed, marked stale, until the new account's list lands; the old list is
// never the new account's answer to a failure.
{
  const listed = (model: string): HarnessProfile => ({ ...profile, id: "switch", label: "Switch", models: [{ id: model, label: model, options: [] }], settings: { model } })
  const key = providerProfileKey("switch", "/work")
  const first = providers.load("switch", true, "/work")
  requests.at(-1)!.resolve(listed("old-account"))
  await first
  const asked = requests.length
  const switching = providers.refreshAccount("switch")
  assert.equal(requests.length, asked + 1, "the new account is asked at once")
  const shown = providerStore.get().contexts[key]
  assert.deepEqual(shown?.models.map((model) => model.id), ["old-account"], "the picker keeps the old account's list while it's asked")
  assert.equal(shown?.stale, true, "marked stale")
  assert.equal(shown?.pending, undefined, "not blanked to pending")
  assert.deepEqual(providerStore.get().profiles.switch?.models.map((model) => model.id), ["old-account"])
  assert.equal(providerStore.get().profiles.switch?.stale, true)
  requests.at(-1)!.resolve(listed("new-account"))
  await switching
  assert.deepEqual(providerStore.get().contexts[key]?.models.map((model) => model.id), ["new-account"], "the new account's list replaces it")
  assert.equal(providerStore.get().contexts[key]?.stale, undefined)

  const failing = providers.refreshAccount("switch")
  assert.equal(providerStore.get().contexts[key]?.stale, true)
  requests.at(-1)!.resolve({ ...profile, id: "switch", available: false, models: [], settings: undefined, error: "Not signed in" })
  await failing
  assert.equal(providerStore.get().contexts[key]?.available, false, "a new account that fails is shown failing, not as the old one's list")
  assert.equal(providerStore.get().contexts[key]?.configurationError, undefined)
}
console.log("Profile refresh: an account switch keeps the old list, marked stale, until the new one lands")

// A host that kept the last discovered settings already says so: the desk shows its words once, not with its own
// "Showing the last reported settings." after them.
{
  const key = providerProfileKey("kept", "/work")
  const kept: HarnessProfile = { ...profile, id: "kept", models: [{ id: "kept-model", label: "Kept model", options: [] }], settings: { model: "kept-model" } }
  const good = providers.load("kept", true, "/work")
  requests.at(-1)!.resolve(kept)
  await good
  const failedRefresh = providers.load("kept", true, "/work")
  const keptByHost: HarnessProfile = { ...kept, models: [{ id: "host-kept", label: "Host kept", options: [] }], settings: { model: "host-kept" } }
  requests.at(-1)!.resolve({ ...keptByHost, configurationError: "Claude Code is unavailable. Showing the last discovered settings." })
  await failedRefresh
  assert.equal(providerStore.get().contexts[key]?.configurationError, "Claude Code is unavailable. Showing the last discovered settings.", "the host's notice is shown as it said it")
  assert.equal(providerStore.get().contexts[key]?.settings?.model, "host-kept", "with the settings the host sent, not the desk's last")

  // A discovery that answered with a warning (a harness with no default model) shows its own fresh list.
  const warned = providers.load("kept", true, "/work")
  requests.at(-1)!.resolve({ ...kept, models: [...kept.models, { id: "new-model", label: "New model", options: [] }], settings: undefined, configurationError: "Choose a model for this conversation." })
  await warned
  assert.deepEqual(providerStore.get().contexts[key]?.models.map((model) => model.id), ["kept-model", "new-model"], "the fresh list replaces the last one")
  assert.equal(providerStore.get().contexts[key]?.configurationError, "Choose a model for this conversation.")
}
console.log("Profile refresh: settings the host kept are shown with its notice alone")

// The fixture leaves two failed profiles behind. Park their retries before tearing down the bridge.
Object.assign(globalThis.document, { visibilityState: "hidden" })
globalThis.document.dispatchEvent(new Event("visibilitychange"))
