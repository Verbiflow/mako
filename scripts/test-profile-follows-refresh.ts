import assert from "node:assert/strict"
import { mock } from "node:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

// A harness whose discovery fails is asked whether it has a sign-in, to say what the person can do. A harness whose
// first sign-in check announces its answer as a change (Cursor's does) refreshes its own profile from inside that
// question, which replaced the very discovery the caller waited on: the picker's question, and a cloud machine's
// harness check, failed with "superseded" instead of answering that the harness isn't signed in.
const nativeStores = new NativeStores(false)
const root = await mkdtemp(join(tmpdir(), "mako-profile-follows-refresh-"))
try {
  const folder = join(root, "work")
  await mkdir(folder, { recursive: true })
  const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))
  const harness = "follow-test"
  const refusal = "API key is required. Set one, or sign in."
  let loads = 0
  let pinnedLoads = 0
  let login = "first"
  let listed = "work"
  providerHost.profiles.register({
    provider: harness,
    label: "Follow test",
    defaults: { work: [] },
    transport: "sdk",
    cacheKey: () => "signed-out",
    signIn: { where: "fixture", stamp: async () => login },
    load: async (env) => {
      if (env.FIXTURE_ACCOUNT) {
        pinnedLoads++
        const model = listed
        return { id: harness, label: "Follow test", available: true, transport: "sdk", models: [{ id: model, label: model, options: [] }], settings: { model } }
      }
      loads++
      throw new Error(refusal)
    },
  })
  mock.method(providerHost.profiles, "list", () => [providerHost.profiles.get(harness)!])
  const profiles = new HarnessProfiles(providerHost, new ProviderProfileCache(join(root, "profiles.json")))
  let checks = 0
  mock.method(providerHost.accounts, "signedIn", async (asked: string) => {
    // The first check's answer is news to whoever listens for sign-ins, and one of them refreshes this harness.
    if (asked === harness && checks++ === 0) void profiles.refresh(harness).catch(() => undefined)
    return false
  })

  const shown = await profiles.get(harness, false, folder)
  assert.equal(shown.available, false, "a signed-out harness answers that it isn't available")
  assert.equal(shown.error, refusal, "and says why")
  assert.equal(loads, 2, "the caller took the refresh's answer rather than asking the harness a third time")

  const asked = await profiles.get(harness, true, folder)
  assert.equal(asked.error, refusal, "a person asking again gets the same answer")

  // The same loader and folder, even with an identical cache key, must not leak a pin's models to the default.
  mock.method(providerHost.accounts, "deviceAccountReady", async (_harness: string, name: string) => name === "work")
  mock.method(providerHost.accounts, "launch", async (_harness: string, _base: NodeJS.ProcessEnv, { account }: { account: string }) => ({
    env: { FIXTURE_ACCOUNT: account }, account: { name: account }, selection: { kind: "selectable", name: account },
  }))
  mock.method(providerHost.accounts.root, "readSelection", async () => null)
  const events: string[] = []
  const off = profiles.onProfile(({ profile }) => events.push(profile.id))
  assert.equal((await profiles.get(harness, true, folder, "work")).models[0]?.id, "work")
  assert.equal((await profiles.resolveLaunch(harness, folder, { model: "work" }, { account: "work" }))?.model, "work")
  assert.equal((await profiles.get(harness, false, root, "work")).models[0]?.id, "work")
  assert.equal(pinnedLoads, 1, "a mounted composer in another folder reads the same account's list immediately")
  await profiles.resolveLaunch(harness, root, { model: "work" }, { account: "work" })
  assert.equal(pinnedLoads, 2, "a send still checks the folder's own settings")
  await profiles.get(harness, true, root, "work")
  assert.equal(pinnedLoads, 2, "opening immediately after the send shares its discovery")
  login = "replacement"
  listed = "replacement-model"
  const readings = await Promise.all(Array.from({ length: 10 }, () => profiles.get(harness, false, folder, "work")))
  assert.equal(pinnedLoads, 3, "concurrent reads of a replacement login share one discovery")
  assert.ok(readings.every((reading) => reading.models[0]?.id === listed), "a reused account name never shows the old login")
  await assert.rejects(profiles.resolveLaunch(harness, folder, { model: "work" }, { account: "work" }), /Choose another model/)
  await assert.rejects(profiles.resolveLaunch(harness, folder, { model: listed }, { account: "missing" }), /Choose another account/)
  assert.deepEqual(events, [], "a pin never publishes a default profile")
  assert.equal((await profiles.get(harness, false, folder)).available, false)
  await assert.rejects(profiles.get(harness, true, folder, "missing"), /signed-in account/)
  off()
  mock.restoreAll()
  mock.method(providerHost.profiles, "list", () => [providerHost.profiles.get(harness)!])
  // A refresh that keeps replacing the discovery is followed a few times, never forever.
  checks = 0
  mock.method(providerHost.accounts, "signedIn", async (asked: string) => {
    if (asked === harness) void profiles.refresh(harness).catch(() => undefined)
    return false
  })
  await assert.rejects(profiles.get(harness, true, folder), /superseded/, "an endless run of refreshes still ends")
  await profiles.stop()
  console.log("Profile follows refresh: a discovery replaced while a caller waits answers with its replacement")
} finally {
  await rm(root, { recursive: true, force: true })
}
