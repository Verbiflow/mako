import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { agySignInDirectory } from "@mako/sessions"
import { HostJobs } from "@mako/host/base/host-jobs"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountRoot, markLoginPending } from "@mako/host/harnesses/accounts-common"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { claudeAccountCapability } from "@mako/host/harnesses/claude/accounts"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { grokAccountCapability } from "@mako/host/harnesses/grok/accounts"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { ProbeDeferred, UsageProbes } from "@mako/host/harnesses/usage-probes"

const home = await mkdtemp(join(tmpdir(), "mako-renewals-"))
const root = new AccountRoot(home)
const jobs = new HostJobs()
const original = process.env
const platform = process.platform
const expiry = Math.floor(Date.now() / 1000) * 1000 + 3600_000
let now = expiry - 3600_000
mock.method(Date, "now", () => now)
try {
  // File stores only. No system credential backend, executable, usage endpoint or model.
  Object.defineProperty(process, "platform", { value: "linux", configurable: true })
  process.env = { HOME: home, GEMINI_HOME: join(home, "gemini"), PATH: "" }
  const processes = new DiscoveryProcesses()
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  const accounts = new HarnessAccounts(registry, root)
  const claude = claudeAccountCapability(root)
  const codex = codexAccountCapability(root, processes)
  const grok = grokAccountCapability(root, processes)
  const agy = antigravityAccounts(root, memorySecrets())
  const starts: string[] = []
  const save = async (provider: string, name: string, end: number, renewable = true) => {
    const dir = root.dir(provider, name)
    await mkdir(dir, { recursive: true })
    const grant = renewable ? randomUUID() : undefined
    const access = randomUUID()
    const date = new Date(end).toISOString()
    if (provider === "claude") return writeFile(join(dir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: access, refreshToken: grant, expiresAt: end },
    }))
    if (provider === "antigravity") {
      const folder = join(home, "gemini", agySignInDirectory(name))
      await mkdir(folder, { recursive: true })
      return writeFile(join(folder, "antigravity-oauth-token"), JSON.stringify({
        auth_method: "consumer", id_token_email: "a@example.com", token: { access_token: access, refresh_token: grant, expiry: date },
      }))
    }
    const jwt = "fixture." + Buffer.from(JSON.stringify({ exp: end / 1000, sub: access })).toString("base64url") + ".example"
    return writeFile(join(dir, "auth.json"), JSON.stringify(provider === "codex"
      ? { tokens: { account_id: "team", access_token: jwt, refresh_token: grant } }
      : { login: { oidc_issuer: "https://auth.x.ai", key: access, refresh_token: grant, expires_at: date } }))
  }
  for (const capability of [claude, codex, grok, agy]) {
    const { provider } = capability
    capability.refreshForExport = async name => {
      starts.push(provider + "/" + name)
      await save(provider, name, now + 3600_000)
    }
    registry.register(capability)
    await root.writeSelection(provider, "personal")
    await save(provider, "inactive", expiry)
    await save(provider, "copy", now - 1000, false)
    await save(provider, "pending", now - 1000)
    await markLoginPending(root.dir(provider, "pending"))
  }
  await save("antigravity", "platform", now - 1000)
  await writeFile(join(root.dir("antigravity", "platform"), "kind.json"),
    JSON.stringify({ kind: "agent-platform", project: "example", location: "global" }))
  await save("codex", "removing", now - 1000)
  await mkdir(root.removing("codex"), { recursive: true })
  await writeFile(join(root.removing("codex"), "removing.json"), "{}")
  const clock = accounts.renewals
  const every = mock.method(jobs, "every", () => () => {})
  const soon = mock.method(jobs, "soon", () => {})
  const wake = clock.watch(jobs)
  const [job, interval, tick, options] = every.mock.calls[0].arguments
  assert.ok(tick)
  assert.equal(interval, 30_000)
  assert.deepEqual(options, { firstAfterMs: 0 })
  wake()
  assert.deepEqual(soon.mock.calls[0].arguments, [job, 0])
  now = expiry - 600_001
  await tick()
  assert.equal(starts.length, 0)
  now++
  await Promise.all([tick(), clock.renew(codex, "inactive")])
  assert.deepEqual(starts, ["codex/inactive"])
  assert.ok(grok.usageProbes)
  grok.usageProbes.mayRefresh = () => false
  now = expiry - 300_000
  await tick()
  assert.deepEqual(starts, ["codex/inactive", "claude/inactive"])
  now = expiry - 60_000
  await tick()
  assert.equal(starts.at(-1), "antigravity/inactive")
  now = expiry + 1
  grok.usageProbes.mayRefresh = () => true
  await new HarnessAccounts(registry, root).renewals.check()
  assert.deepEqual(starts, ["codex/inactive", "claude/inactive", "antigravity/inactive", "grok/inactive"])
  for (const capability of [claude, codex, grok, agy]) {
    const pair = await capability.renewal?.inspect("inactive")
    assert.ok(pair && pair.expiresAt > now)
    assert.equal(await root.readSelection(capability.provider), "personal")
  }
  console.log("ok  startup, wake, exact expiry leads, cloud ownership, access-only copies, pending logins and overdue restart")

  for (const capability of [claude, grok, agy]) {
    await save(capability.provider, "held", now - 1000)
    const pair = await capability.renewal?.inspect("held")
    const owner = capability.usageProbes
    assert.ok(pair && owner)
    await owner.read("held", pair.revision, pair.fingerprint, async () => null)
    assert.equal((await capability.accountUsage("held")).status, "missing-credentials")
    await save(capability.provider, "held", now + 3600_000)
    const late = await capability.renewal?.inspect("held")
    assert.ok(late && !await owner.held(late.fingerprint))
    assert.ok(await owner.held(pair.fingerprint))
  }
  console.log("ok  expired local holds request this login, late native replacements leave old grants fenced")

  const probes = new UsageProbes("fixture", root)
  let calls = 0
  const uncertain = async () => { calls++; throw new Error("Interrupted") }
  const probe = (p: UsageProbes) => p.read("local", "first", "shared", uncertain)
  await Promise.all([probe(probes), probe(probes)])
  now += 86_400_000
  const restarted = new UsageProbes("fixture", root)
  await probe(restarted)
  assert.equal(calls, 1)
  assert.ok(await restarted.held("shared"))
  assert.ok(await restarted.needsSignIn("shared"))
  await restarted.prepare("local", "first", "startup", async () => {
    assert.equal(await probes.held("startup"), false)
    throw new Error("Handshake failed")
  })
  assert.ok(await restarted.held("startup"))
  assert.equal(await restarted.needsSignIn("startup"), false)
  now += 30_000
  assert.equal(await probes.held("startup"), false)
  await restarted.prepare("local", "first", "startup", async claim => {
    assert.ok(await claim())
    assert.ok(await probes.held("startup"))
    assert.equal(await probes.needsSignIn("startup"), false)
    throw new Error("Lost response")
  })
  assert.ok(await probes.needsSignIn("startup"))
  probes.mayRefresh = () => false
  assert.equal(await probes.needsSignIn("startup"), false)
  const refused = async () => { calls++; return { status: "stale-token" as const } }
  await restarted.read("local", "next", "replacement", refused)
  await restarted.read("local", "next", "replacement", refused)
  assert.equal(calls, 2)
  assert.equal(await restarted.recovery("replacement"), "refused")
  assert.equal(await restarted.recovery("startup"), "uncertain")
  assert.match((await restarted.signIn("replacement"))?.detail ?? "", /refused/)
  assert.match((await restarted.signIn("startup"))?.detail ?? "", /confirm/)
  const expired = { revision: "expired", fingerprint: "cached", expiresAt: now - 1 }
  const cached = await restarted.nativeUsage("local", expired, async claim => {
    assert.ok(await claim())
    return { status: "ok", windows: [] }
  }, async () => expired)
  assert.equal(cached?.status, "missing-credentials")
  assert.equal(await probes.held("cached"), true)
  let originalPair = true
  await restarted.read("local", "before", "rotated", async () => {
    originalPair = false
    return { status: "ok", windows: [] }
  }, async () => originalPair)
  assert.ok(await probes.held("rotated"), "a successful rotation must fence the old grant on disk")
  assert.equal(await restarted.recovery("rotated"), "replaced")
  await probes.read("copy", "before", "rotated", refused)
  assert.equal(calls, 2)
  await restarted.prepare("local", "before", "abandoned", async claim => {
    assert.ok(await claim())
    probes.mayRefresh = () => true
    await probes.read("copy", "before", "abandoned", refused)
    now += 120_000
    assert.equal(await probes.needsSignIn("abandoned"), false)
    return null
  })
  assert.ok(await probes.needsSignIn("abandoned"))
  await restarted.prepare("local", "before", "handoff", async claim => {
    restarted.mayRefresh = () => false
    assert.equal(await claim(), false)
    return null
  })
  assert.equal(await probes.held("handoff"), false)
  restarted.mayRefresh = () => true
  await restarted.read("local", "before", "taken", async () => {
    restarted.mayRefresh = () => false
    return { status: "ok", windows: [] }
  })
  assert.equal(await probes.held("taken"), true)
  assert.equal(await restarted.needsSignIn("taken"), false)
  restarted.mayRefresh = () => true
  let moves = 0
  const move = async () => { moves++ }
  const grant = randomUUID()
  await restarted.transfer("offline", grant, move)
  await probes.transfer("offline", grant, move)
  await assert.rejects(probes.transfer("offline", randomUUID(), move), /another owner/)
  await assert.rejects(probes.transfer("taken", grant, move), /another owner/)
  assert.equal(moves, 2)
  assert.equal(await probes.recovery("offline"), "transferred")
  const retry = now + 120_000
  const deferred = () => restarted.read("local", "last", "busy", async () => { calls++; throw new ProbeDeferred(retry) })
  await deferred()
  now = retry - 1
  await deferred()
  assert.equal(calls, 3)
  now++
  await deferred()
  assert.equal(calls, 4)
  now += 59_999
  await deferred()
  assert.equal(calls, 4)
  now++
  await deferred()
  assert.equal(calls, 5)
  console.log("ok  lost replies survive restart, refused grants wait for sign-in and safe deferrals respect provider time and backoff")
} finally {
  jobs.stop()
  mock.restoreAll()
  Object.defineProperty(process, "platform", { value: platform, configurable: true })
  process.env = original
  await rm(home, { recursive: true, force: true })
}
