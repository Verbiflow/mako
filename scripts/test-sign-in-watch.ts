import assert from "node:assert/strict"
import { mock } from "node:test"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { installedHarnesses } from "@mako/host/harnesses/host"
import { pinnedArtifact } from "@mako/host/harnesses/pinned-builds"
import { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { ProviderProfileCache, UNCONFIRMED_DROPPED_MS } from "@mako/host/harnesses/provider-profile-cache"
import { SIGNED_OUT_RECHECK_MS, SignInWatch } from "@mako/host/harnesses/sign-in-watch"
import { whilePluginsActivate } from "@mako/host/harnesses/opencode/catalog"
import type { HarnessProfile } from "@mako/host/contracts/providers-acp"
import type { SessionModel } from "@mako/sessions/settings"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)
const root = await mkdtemp(join(tmpdir(), "mako-sign-in-watch-"))
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const quiet = async () => { for (let turn = 0; turn < 8; turn++) await settle() }

try {
  // Installation is checked afresh even when a personal copy is on PATH throughout.
  {
    const host = createHarnessHost(detachedHarnessContext(nativeStores, root))
    const runner = host.nativeRunners.get("devin")!
    const driver = host.liveDrivers.get("devin")!
    const pin = pinnedArtifact("devin")!
    const builds = join(root, "builds")
    const version = join(builds, runner.provider, pin.version)
    const binary = join(version, pin.artifact.executable)
    const override = join(root, "personal", pin.artifact.executable)
    await mkdir(dirname(override), { recursive: true })
    await writeFile(override, "", { mode: 0o755 })
    const env = process.env
    const native = mock.method(host.nativeRunners, "list", () => [runner])
    const live = mock.method(host.liveDrivers, "list", () => [driver])
    const probe = mock.method(driver, "available")
    try {
      process.env = { HOME: root, USERPROFILE: root, PATH: dirname(override), MAKO_HARNESS_BUILDS: builds }
      const installed = () => installedHarnesses(host, root).has(runner.provider)
      assert.equal(installed(), false, "a personal install cannot stand in for a missing pinned build")
      assert.equal(probe.mock.callCount(), 1, "the live driver still gets a chance")
      await mkdir(dirname(binary), { recursive: true })
      await writeFile(binary, "", { mode: 0o755 })
      assert.equal(installed(), false, "an incomplete download is unavailable")
      await writeFile(join(version, "build.json"), "{}")
      assert.equal(installed(), true)
      assert.equal(probe.mock.callCount(), 2, "the native runner already found the build")
      await mkdir(join(builds, runner.provider, ".removed"))
      assert.equal(installed(), false, "removal is visible on the next check")
      assert.equal(probe.mock.callCount(), 3)
      process.env.DEVIN_CLI_PATH = join(root, "missing")
      assert.equal(installed(), false, "an invalid override cannot bypass removal")
      process.env.DEVIN_CLI_PATH = override
      assert.equal(installed(), true, "an explicit executable still takes precedence")
      delete process.env.DEVIN_CLI_PATH
      await rm(join(builds, runner.provider, ".removed"), { recursive: true })
      assert.equal(installed(), true, "reinstall is visible without restarting")
      native.mock.mockImplementation(() => [])
      assert.equal(installed(), true, "a live driver alone is sufficient")
    } finally {
      process.env = env
      probe.mock.restore()
      live.mock.restore()
      native.mock.restore()
    }
  }
  // ── Cache keys: the same account under another host's environment is the same key, for every harness.
  {
    const host = createHarnessHost(detachedHarnessContext(nativeStores))
    const again = createHarnessHost(detachedHarnessContext(nativeStores))
    const bin = join(root, "bin")
    await mkdir(bin, { recursive: true })
    const agy = join(bin, "agy")
    await writeFile(agy, "#!/bin/sh\n")
    await chmod(agy, 0o755)
    const base: NodeJS.ProcessEnv = { HOME: "/Users/someone", PATH: bin, CODEX_HOME: "/Users/someone/.codex", CLAUDE_CONFIG_DIR: "/Users/someone/.claude" }
    // What differs between two hosts of one person: their own variables, a terminal's, a PATH that finds the same agy.
    const another: NodeJS.ProcessEnv = { ...base, PATH: `${join(root, "elsewhere")}:${bin}`, TERM: "xterm-256color", SHLVL: "3", MAKO_THREAD_PORT: "24990", OLDPWD: "/tmp" }
    const harnesses = host.profiles.list().map((loader) => loader.provider).sort()
    assert.deepEqual(harnesses, ["antigravity", "claude", "codex", "cursor", "devin", "grok", "opencode"])
    for (const loader of host.profiles.list()) {
      assert.equal(loader.cacheKey(base), loader.cacheKey(another), `${loader.provider}'s key names its account, not the host's environment`)
      assert.equal(loader.cacheKey(base), again.profiles.get(loader.provider)!.cacheKey(base), `${loader.provider}'s key is the same in another host process`)
      assert.ok(loader.signIn, `${loader.provider} says where it keeps a sign-in`)
    }
    const claude = host.profiles.get("claude")!
    assert.notEqual(claude.cacheKey(base), claude.cacheKey({ ...base, CLAUDE_CONFIG_DIR: "/Users/someone/.claude-work" }), "a Claude account's own config folder is its own key")
    assert.notEqual(claude.cacheKey(base), claude.cacheKey({ ...base, ANTHROPIC_BASE_URL: "https://gateway.example.com" }), "and so is another endpoint")
    assert.notEqual(claude.cacheKey(base), claude.cacheKey({ ...base, CLAUDE_CODE_USE_BEDROCK: "1" }))
    const keyed = { ...base, ANTHROPIC_API_KEY: "sk-placeholder-one" }
    assert.equal(claude.cacheKey(keyed), claude.cacheKey({ ...base, ANTHROPIC_API_KEY: "sk-placeholder-two" }), "a key is named by whether it is set")
    assert.notEqual(claude.cacheKey(keyed), claude.cacheKey(base))
    const antigravity = host.profiles.get("antigravity")!
    const gemini = { ...base, GEMINI_API_KEY: "placeholder-key" }
    assert.equal(antigravity.cacheKey(gemini), again.profiles.get("antigravity")!.cacheKey(gemini), "an Antigravity key account keeps its key across host starts")
    for (const loader of host.profiles.list())
      for (const secret of ["sk-placeholder-one", "placeholder-key"])
        assert.ok(!loader.cacheKey({ ...keyed, ...gemini }).includes(secret), `${loader.provider}'s key holds no secret`)
    assert.notEqual(antigravity.cacheKey(base), antigravity.cacheKey({ ...base, PATH: join(root, "elsewhere") }), "an agy found elsewhere is another runtime's list")
  }

  // ── A fake credential file per harness: a login and a logout move its stamp, and nothing else does.
  {
    const host = createHarnessHost(detachedHarnessContext(nativeStores))
    const home = join(root, "home")
    const xdg = join(root, "xdg")
    const envs = new Map<string, NodeJS.ProcessEnv>([
      ["claude", { HOME: home, CLAUDE_CONFIG_DIR: join(root, "claude") }],
      ["codex", { HOME: home, CODEX_HOME: join(root, "codex") }],
      ["cursor", { HOME: home }],
      ["devin", { HOME: home, XDG_DATA_HOME: xdg }],
      ["grok", { HOME: home, GROK_AUTH_PATH: join(root, "grok", "auth.json") }],
      ["opencode", { HOME: home, XDG_DATA_HOME: xdg }],
      ["antigravity", { HOME: home, GEMINI_HOME: join(root, "gemini") }],
    ])
    // A stand-in sign-in file each, never a credential: the watch reads only its size and time.
    const files = new Map([
      ["claude", join(root, "claude", ".credentials.json")],
      ["codex", join(root, "codex", "auth.json")],
      ["cursor", join(home, ".cursor", "sdk", "auth.json")],
      ["devin", join(xdg, "devin", "credentials.toml")],
      ["grok", join(root, "grok", "auth.json")],
      ["opencode", join(xdg, "opencode", "auth.json")],
      ["antigravity", join(root, "gemini", "antigravity-cli", "antigravity-oauth-token")],
    ])
    const envOf = (harness: string) => envs.get(harness) ?? assert.fail(`no environment for ${harness}`)
    const fileOf = (harness: string) => files.get(harness) ?? assert.fail(`no file for ${harness}`)
    const changed: string[] = []
    const rechecked: string[] = []
    let installedReads = 0
    const watch = new SignInWatch({
      loaders: () => host.profiles.list(),
      env: async (harness) => envOf(harness),
      installed: () => { installedReads++; return new Set(envs.keys()) },
      profiles: {
        signInChanged: async (harness) => { changed.push(harness) },
        recheck: async (harness, everyMs) => { assert.equal(everyMs, SIGNED_OUT_RECHECK_MS); rechecked.push(harness) },
      },
    })
    await watch.check()
    assert.deepEqual(changed, [], "the first look only notes each store")
    assert.equal(rechecked.length, 7, "and every harness is asked whether it reads signed out")
    assert.equal(installedReads, 1, "what's installed is looked for once a check, not once per harness: each look searches PATH for every program")
    for (const file of files.values()) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, "{}")
    }
    rechecked.length = 0
    await watch.check()
    assert.deepEqual(changed.sort(), [...envs.keys()].sort(), "a login in each harness's own store is noticed")
    assert.deepEqual(rechecked, [], "a harness whose sign-in moved is read again by that, not asked again")
    changed.length = 0
    await watch.check()
    assert.deepEqual(changed, [], "a store that didn't move is no change")
    await rm(fileOf("codex"))
    await rm(fileOf("grok"))
    await watch.check()
    assert.deepEqual(changed.sort(), ["codex", "grok"], "a logout that removes the file is noticed")
    changed.length = 0
    // Another account of the same harness is another key: its first stamp is only noted, as the switch reads it itself.
    envs.set("codex", { HOME: home, CODEX_HOME: join(root, "codex-work") })
    await watch.check()
    assert.deepEqual(changed, [], "a switch in Mako isn't a sign-in made elsewhere")
    const unread: string[] = []
    const unreadable = new SignInWatch({
      loaders: () => [{ ...host.profiles.get("grok")!, signIn: { where: "", stamp: async () => { throw new Error("unreadable") } } }],
      env: async () => envOf("grok"),
      installed: () => new Set(["grok"]),
      profiles: { signInChanged: async (harness) => { unread.push(harness) }, recheck: async () => {} },
    })
    await unreadable.check()
    await unreadable.check()
    assert.deepEqual(unread, [], "a store that can't be told isn't taken as changed")
    const absent = new SignInWatch({
      loaders: () => host.profiles.list(),
      env: async (harness) => envOf(harness),
      installed: () => new Set(),
      profiles: { signInChanged: async () => assert.fail("not installed"), recheck: async () => assert.fail("not installed") },
    })
    await absent.check()
  }

  // ── The host's profiles: a signed-out answer is asked again, a sign-in change isn't answered by the old list, and a
  // running session's longer list reaches the picker.
  {
    const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))
    const model = (id: string): SessionModel => ({ id, label: id, options: [] })
    let loads = 0
    let answer: () => HarnessProfile
    const signedIn: HarnessProfile = { id: "watch-test", label: "Watch test", available: true, transport: "sdk", models: [model("one")] }
    const signedOut: HarnessProfile = { id: "watch-test", label: "Watch test", available: true, transport: "sdk", models: [], signInRequired: true }
    let heard: ((cwd: string, models: readonly SessionModel[]) => void) | undefined
    providerHost.profiles.register({
      provider: "watch-test",
      label: "Watch test",
      defaults: { work: [] },
      transport: "sdk",
      cacheKey: () => "account",
      listed: (listener) => { heard = listener; return () => { heard = undefined } },
      load: async () => { loads++; return answer() },
    })
    const only = mock.method(providerHost.profiles, "list", () => [providerHost.profiles.get("watch-test")!])
    let now = Date.now()
    const clock = mock.method(Date, "now", () => now)
    const storePath = join(root, "profiles.json")
    const profiles = new HarnessProfiles(providerHost, new ProviderProfileCache(storePath))
    const folder = join(root, "work")
    await mkdir(folder, { recursive: true })
    const events: HarnessProfile[] = []
    profiles.onProfile(({ profile }) => events.push(profile))
    try {
      // Signed out: held, and asked again once a minute has passed, then less often while it stays so.
      answer = () => signedOut
      assert.equal((await profiles.get("watch-test", false, folder)).signInRequired, true)
      assert.equal(loads, 1)
      await profiles.recheck("watch-test", SIGNED_OUT_RECHECK_MS)
      await quiet()
      assert.equal(loads, 1, "a signed-out answer isn't asked again within the minute")
      now += SIGNED_OUT_RECHECK_MS
      await profiles.recheck("watch-test", SIGNED_OUT_RECHECK_MS)
      // Wait for the signed-out discovery to finish clearing its disk snapshot before advancing the clock.
      await until(() => events.length === 2)
      assert.equal(loads, 2, "it is after it")
      now += SIGNED_OUT_RECHECK_MS
      await profiles.recheck("watch-test", SIGNED_OUT_RECHECK_MS)
      await quiet()
      assert.equal(loads, 2, "one that stays signed out is asked less often")
      // Signed in from a terminal: the next ask lists the models, and every window hears them.
      answer = () => signedIn
      now += SIGNED_OUT_RECHECK_MS
      await profiles.recheck("watch-test", SIGNED_OUT_RECHECK_MS)
      await until(() => events.at(-1)?.models.length === 1)
      assert.equal(loads, 3)
      assert.deepEqual(events.at(-1)?.models, signedIn.models, "a terminal login reaches the picker without it opening")
      now += 10 * SIGNED_OUT_RECHECK_MS
      await profiles.recheck("watch-test", SIGNED_OUT_RECHECK_MS)
      await quiet()
      assert.equal(loads, 3, "a signed-in answer isn't asked again by the watch")

      // A refresh that fails keeps the last list; one after the sign-in moved doesn't, and says it isn't signed in.
      answer = () => { throw new Error("Not logged in") }
      await profiles.refresh("watch-test")
      assert.deepEqual((await profiles.get("watch-test", false, folder)).models, signedIn.models, "a failure of a signed-in account keeps its list")
      await profiles.signInChanged("watch-test")
      const after = await profiles.get("watch-test", false, folder)
      assert.equal(after.available, false, "a logout in a terminal shows the harness to set up")
      assert.deepEqual(after.models, [])
      const kept = z.object({ entries: z.record(z.string(), z.unknown()) }).parse(JSON.parse(await readFile(storePath, "utf8")))
      assert.deepEqual(Object.keys(kept.entries), [], "and the list from before is gone from the shared cache")

      // A running session lists more models than discovery read: the folder is read again, once.
      answer = () => signedIn
      now += 10 * SIGNED_OUT_RECHECK_MS
      await profiles.get("watch-test", true, folder)
      const before = loads
      heard!(folder, signedIn.models)
      await quiet()
      assert.equal(loads, before, "the same list is no reason to read again")
      answer = () => ({ ...signedIn, models: [model("one"), model("two")] })
      heard!(folder, [model("one"), model("two")])
      await until(() => loads === before + 1)
      await until(() => events.at(-1)?.models.length === 2)
      await profiles.stop()
      assert.equal(heard, undefined, "stopping lets go of the harness's listener")
    } finally {
      clock.mock.restore()
      only.mock.restore()
    }
  }

  // ── The shared cache: each harness keeps its own newest entries, and an entry unconfirmed for a month goes.
  {
    let now = Date.now()
    const clock = mock.method(Date, "now", () => now)
    const path = join(root, "evicted.json")
    const listed: HarnessProfile = { id: "codex", label: "Codex", available: true, transport: "app-server", models: [{ id: "model", label: "Model", options: [] }] }
    const cache = new ProviderProfileCache(path)
    await cache.put("codex:home:", "codex:home:", listed)
    await cache.put("devin:old:", "devin:old:", { ...listed, id: "devin" })
    now += UNCONFIRMED_DROPPED_MS
    for (let account = 0; account < 31; account++) {
      now += 1
      await cache.put(`claude:${account}:`, `claude:${account}:`, { ...listed, id: "claude" })
    }
    await cache.put("codex:home:", "codex:home:", listed)
    clock.mock.restore()
    const file = z.object({ entries: z.record(z.string(), z.unknown()) }).parse(JSON.parse(await readFile(path, "utf8")))
    const harnessOf = (key: string) => key.slice(0, key.indexOf(":"))
    assert.equal(Object.keys(file.entries).filter((key) => harnessOf(key) === "claude").length, 8, "a harness keeps its newest eight accounts")
    assert.ok("codex:home:" in file.entries, "and can't push another harness's only entry out")
    assert.ok(!("devin:old:" in file.entries), "an entry no host confirmed for a month is dropped")
  }

  // ── OpenCode: a read refused while a cold server's plugins activate is tried again, until its deadline.
  {
    const activating = Object.assign(new Error("Plugins are activating"), { _tag: "ServiceUnavailableError", service: "plugin" })
    let tries = 0
    const signal = new AbortController().signal
    assert.equal(await whilePluginsActivate(async () => { if (++tries < 3) throw activating; return "catalog" }, signal), "catalog")
    assert.equal(tries, 3, "a 503 for activating plugins is tried again")
    await assert.rejects(whilePluginsActivate(async () => { throw new Error("refused") }, signal), /refused/, "another failure isn't")
    await assert.rejects(whilePluginsActivate(async () => { throw activating }, signal, 0), /activating/, "nor one past the deadline")
  }
} finally {
  await rm(root, { recursive: true, force: true })
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000
  while (!predicate()) {
    assert.ok(performance.now() < deadline, "the expected read never came")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

console.log("Sign-in watch: every harness's cache key survives another host's environment; a login or logout in each harness's store is noticed, a signed-out answer is asked again, and a sign-in change isn't answered by the old list; a running OpenCode's longer list and activating plugins are handled; each harness keeps its own cache entries")
