import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { classifyProviderText } from "@mako/host/contracts/provider-failure"
import { antigravityCatalog } from "@mako/host/harnesses/antigravity/profile"
import { acpAnsweredRequest, acpInitialSelection, acpModeChange, acpReportedMode, acpSessionModes } from "@mako/host/harnesses/acp-access"
import { AcpPromptTurn, type AcpTurnResult } from "@mako/host/harnesses/acp-prompt-turn"
import { AcpDecoder } from "@mako/host/harnesses/acp-decoder"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { liveToolEntry } from "../packages/sessions/src/live-entries.ts"
import { workDefault } from "@mako/host/contracts/harness-defaults"
import { agyStepEntries, agyStoredCalls, AGY_STEP, AntigravityProvider, RecordStore, SessionCatalog } from "@mako/sessions"
import { resolveSessionSettings } from "@mako/sessions/settings"
import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf"
import { WIRE, WireReader } from "../packages/sessions/src/proto-wire.ts"
import { claudeRuntime } from "@mako/host/harnesses/claude/runtime"
import { OPENCODE_OLDEST } from "@mako/host/harnesses/opencode/version"
import {
  codexExecutableCandidates,
  resolveCodexExecutable,
} from "@mako/host/harnesses/codex/executable"
import assert from "node:assert/strict"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import type { SessionConfigOption, SessionNotification } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { resolveAcpConfigValue } from "@mako/host/harnesses/acp-config"
import {
  environmentForExecutable,
  resolveExecutable,
} from "@mako/host/base/executable"
import { NeededActivity, ProviderActivityEngine } from "@mako/host/threads/activity-engine"
import { CONFIRMED_EVERY_MS, ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { mock } from "node:test"
import {
  claudeProcessProbeFor,
  parseClaudeActiveSessions,
} from "@mako/host/harnesses/claude/process-probe"
import { parseCodexOpenSessionPaths } from "@mako/host/harnesses/codex/process-probe"
import { parseCursorOpenSessionPaths } from "@mako/host/harnesses/cursor/process-probe"
import {
  grokProcessProbe,
  parseGrokActiveSessions,
} from "@mako/host/harnesses/grok/process-probe"
import {
  createDevinProcessProbe,
  parseDevinProcesses,
  type DevinProcess,
} from "@mako/host/harnesses/devin/process-probe"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import {
  processIdentityMatches,
  processStartMatches,
} from "@mako/host/base/process-liveness"
import type { ProviderProcessProbe } from "@mako/host/threads/harnesses"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import type { NativeRunner } from "@mako/host/harnesses/native-runner"
import type { HarnessProfile } from "@mako/host/contracts/providers-acp"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail("Timed out waiting for provider activity")
}

assert.equal(
  processStartMatches(
    "2026-08-30T12:00:00.000Z",
    Date.parse("2026-08-30T12:00:20.000Z")
  ),
  true
)
assert.equal(
  processStartMatches(
    "2026-08-30T12:00:00.000Z",
    Date.parse("2026-08-30T12:02:00.000Z")
  ),
  false
)
assert.deepEqual(
  parseCodexOpenSessionPaths(
    "p10\nn/Users/test/.codex/sessions/one.jsonl\nn/tmp/other.jsonl\np11\nn/Users/test/.codex/sessions/two.jsonl\n",
    "/Users/test/.codex/sessions"
  ),
  [
    "/Users/test/.codex/sessions/one.jsonl",
    "/Users/test/.codex/sessions/two.jsonl",
  ]
)
assert.deepEqual(
  parseClaudeActiveSessions([
    { sessionId: "claude-one", state: "working" },
    { sessionId: "claude-idle", status: "idle" },
    { sessionId: "claude-unknown" },
    {
      sessionId: "claude-two",
      status: "waiting",
      waitingFor: "permission prompt",
    },
  ]),
  [
    { nativeId: "claude-one", status: "active", detail: undefined },
    { nativeId: "claude-idle", status: "open", detail: undefined },
    { nativeId: "claude-unknown", status: "open", detail: undefined },
    {
      nativeId: "claude-two",
      status: "needs-input",
      detail: "permission prompt",
    },
  ]
)
assert.deepEqual(
  parseCursorOpenSessionPaths(
    "p10\nn/Users/test/.cursor/chats/hash/one/store.db\nn/tmp/store.db\nn/Users/test/.cursor/acp-sessions/two/store.db\n",
    ["/Users/test/.cursor/chats", "/Users/test/.cursor/acp-sessions"]
  ),
  [
    "/Users/test/.cursor/chats/hash/one/store.db",
    "/Users/test/.cursor/acp-sessions/two/store.db",
  ]
)
assert.deepEqual(
  parseGrokActiveSessions(
    [
      { session_id: "grok-one", pid: 10 },
      { session_id: "grok-dead", pid: 11 },
    ],
    (pid) => pid === 10
  ),
  [{ nativeId: "grok-one", status: "open" }]
)
assert.deepEqual(
  parseDevinProcesses(
    "  501 Thu Oct  1 02:30:00 2026     /Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin\n" +
      "  502 Thu Oct  1 02:30:00 2026     /usr/bin/devinish\n" +
      "  503 Thu Oct  1 02:31:00 2026     devin\n"
  ),
  [
    { pid: 501, startedAt: Date.parse("Thu Oct 1 02:30:00 2026") },
    { pid: 503, startedAt: Date.parse("Thu Oct 1 02:31:00 2026") },
  ]
)
{
  const locks = await mkdtemp(join(tmpdir(), "mako-devin-locks-"))
  try {
    const now = Date.now()
    let running: DevinProcess[] = [
      { pid: 700, startedAt: now - 60_000 },
      { pid: 701, startedAt: now - 10_000 },
    ]
    let asked = 0
    const probe = createDevinProcessProbe({
      locks,
      processes: async () => (asked++, running),
    })
    const lock = async (session: string, pid: number, at: number) => {
      await writeFile(join(locks, `${session}.lock`), String(pid))
      await utimes(join(locks, `${session}.lock`), at / 1000, at / 1000)
    }
    await lock("open-one", 700, now - 30_000)
    await lock("recycled-pid", 701, now - 30_000)
    await lock("dead-pid", 999, now - 5_000)
    await lock("ancient", 700, now - 86_400_000)
    const signal = new AbortController().signal
    assert.deepEqual(
      await probe.probe(signal),
      {
        kind: "available",
        sessions: [{ nativeId: "open-one", status: "open" }],
      },
      "a lock is open only when a running devin started before writing it"
    )
    await lock("open-one", 701, now - 1_000)
    assert.deepEqual(
      await probe.probe(signal),
      {
        kind: "available",
        sessions: [{ nativeId: "open-one", status: "open" }],
      },
      "a session another devin loads is re-read when its lock changes"
    )
    running = []
    await rm(locks, { recursive: true })
    assert.deepEqual(
      await probe.probe(signal),
      { kind: "available", sessions: [] },
      "with no devin running, no lock is read"
    )
    assert.equal(asked, 3)
  } finally {
    await rm(locks, { recursive: true, force: true })
  }
}
let probeAvailable = true
let probeNeedsInput = false
const activityProbe = {
  provider: "test",
  pollIntervalMs: 5,
  staleAfterMs: 10,
  async probe() {
    return probeAvailable
      ? {
          kind: "available",
          sessions: [
            {
              nativeId: "live",
              status: probeNeedsInput ? "needs-input" : "active",
            },
          ],
        }
      : { kind: "unavailable", reason: "failed" }
  },
} satisfies ProviderProcessProbe
const activityUpdates: string[][] = []
const activityEngine = new ProviderActivityEngine([activityProbe])
activityEngine.onChange((snapshot) =>
  activityUpdates.push(
    snapshot.sessions.flatMap((session) =>
      session.nativeId ? [`${session.nativeId}:${session.status}`] : []
    )
  )
)
activityEngine.start()
await waitFor(() => activityUpdates.length === 1)
probeNeedsInput = true
await waitFor(() => activityUpdates.length === 2)
probeAvailable = false
await waitFor(() => activityUpdates.length === 3)
activityEngine.stop()
assert.deepEqual(activityUpdates, [["live:active"], ["live:needs-input"], []])

// A harness with nothing open looks again only at its idle interval, not every few milliseconds of its cadence, and a
// provider process Mako starts nudges it to look at once; once something is open it keeps its cadence.
{
  let looks = 0
  let open = false
  const quiet = new ProviderActivityEngine([{
    provider: "quiet",
    pollIntervalMs: 5,
    idlePollMs: 60_000,
    async probe() {
      looks += 1
      return { kind: "available", sessions: open ? [{ nativeId: "opened", status: "active" }] : [] }
    },
  } satisfies ProviderProcessProbe])
  const seen: string[][] = []
  quiet.onChange((snapshot) => seen.push(snapshot.sessions.map((session) => session.nativeId ?? "")))
  quiet.start()
  await waitFor(() => looks === 1)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(looks, 1, "nothing open: no look at the 5 ms cadence, only at the idle minute")
  open = true
  quiet.nudge()
  await waitFor(() => seen.length === 1)
  assert.deepEqual(seen, [["opened"]], "a nudge looks at once and finds what opened")
  const after = looks
  await waitFor(() => looks >= after + 3)
  quiet.stop()
}

// Nobody reading the answer, the harnesses aren't looked at: an idle host asked each one every half minute, which
// alone kept its probes' child running. A reader coming on looks at once, and one going rests it again with what it
// last read; whoever must know while it rests gets one look made for the ask, shared by everyone asking then.
{
  let looks = 0
  let open = false
  let wanted = false
  const engine = new ProviderActivityEngine([{
    provider: "rested",
    pollIntervalMs: 5,
    idlePollMs: 5,
    async probe() {
      looks += 1
      await new Promise((resolve) => setTimeout(resolve, 2))
      return { kind: "available", sessions: open ? [{ nativeId: "opened", status: "open" }] : [] }
    },
  } satisfies ProviderProcessProbe])
  const seen: string[][] = []
  engine.onChange((snapshot) => seen.push(snapshot.sessions.map((session) => session.nativeId ?? "")))
  const need = new NeededActivity(engine, () => wanted, 40)
  need.follow()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(looks, 0, "with no reader, no harness is looked at, not even once as the host starts")

  open = true
  assert.deepEqual(await Promise.all([need.settled(), need.settled()]), [true, true], "an ask while it rests waits for a look")
  assert.equal(looks, 1, "one look answers everyone asking together")
  assert.deepEqual(seen, [["opened"]], "and what it found is said before the ask goes on")
  assert.equal(await need.settled(), false, "an ask just after is answered by that look")
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(looks, 1, "the ask didn't start the engine")
  assert.equal(await need.settled(), true, "a later ask looks again")
  assert.equal(looks, 2)

  wanted = true
  open = false
  need.follow()
  assert.equal(await need.settled(), true, "a reader coming on looks at once, and an ask then waits for that look")
  assert.deepEqual(seen, [["opened"], []], "which says what changed while nobody looked")
  const running = looks
  await waitFor(() => looks >= running + 3)
  assert.equal(await need.settled(), false, "while it looks, an ask is answered from what it holds")

  wanted = false
  need.follow()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const rested = looks
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(looks, rested, "the last reader gone, it rests again")
  engine.stop()
}

const claudeProbeHome = await mkdtemp(join(tmpdir(), "mako-claude-probe-"))
try {
  const registry = join(claudeProbeHome, ".claude", "sessions")
  await mkdir(registry, { recursive: true })
  await writeFile(
    join(registry, `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: "claude-registry-session",
      state: "working",
    })
  )
  assert.deepEqual(
    await claudeProcessProbeFor(claudeProbeHome).probe(
      new AbortController().signal
    ),
    {
      kind: "available",
      sessions: [
        {
          nativeId: "claude-registry-session",
          status: "active",
          detail: undefined,
        },
      ],
    }
  )
  const originalPath = process.env.PATH
  const originalGrokHome = process.env.GROK_HOME
  try {
    await writeFile(
      join(registry, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: "unverifiable",
        state: "working",
        startedAt: Date.now(),
      })
    )
    process.env.PATH = registry
    process.env.GROK_HOME = registry
    await writeFile(
      join(registry, "active_sessions.json"),
      JSON.stringify([
        {
          pid: process.pid,
          session_id: "grok-unverifiable",
          opened_at: Date.now(),
        },
      ])
    )
    assert.deepEqual(
      await grokProcessProbe.probe(new AbortController().signal),
      { kind: "unavailable", reason: "failed" },
      "A missing process-query executable is not an empty Grok registry"
    )
    await rm(join(registry, "active_sessions.json"))
    await assert.rejects(
      processIdentityMatches({
        pid: process.pid,
        startedAt: Date.now(),
        signal: new AbortController().signal,
      })
    )
    assert.deepEqual(
      await claudeProcessProbeFor(claudeProbeHome).probe(
        new AbortController().signal
      ),
      { kind: "unavailable", reason: "failed" },
      "A failed identity query must not report live or idle activity"
    )
  } finally {
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
    if (originalGrokHome === undefined) delete process.env.GROK_HOME
    else process.env.GROK_HOME = originalGrokHome
  }
} finally {
  await rm(claudeProbeHome, { recursive: true, force: true })
}

const cursorModelOption = {
  type: "select",
  id: "model",
  name: "Model",
  currentValue: "claude-opus-5[thinking=true,context=300k,effort=high]",
  options: [
    {
      value: "claude-opus-5[thinking=true,context=300k,effort=high]",
      name: "claude-opus-5",
    },
  ],
} satisfies SessionConfigOption
assert.equal(
  resolveAcpConfigValue(cursorModelOption, "claude-opus-5"),
  "claude-opus-5[thinking=true,context=300k,effort=high]"
)

const executableHome = await mkdtemp(join(tmpdir(), "mako-executable-"))
try {
  const bin = join(
    executableHome,
    ".nvm",
    "versions",
    "node",
    "v24.19.0",
    "bin"
  )
  const codex = join(bin, "codex")
  await mkdir(bin, { recursive: true })
  await writeFile(codex, "#!/bin/sh\nexit 0\n")
  await chmod(codex, 0o755)
  assert.equal(
    resolveExecutable("codex", { PATH: "/usr/bin:/bin" }, executableHome),
    codex
  )
  assert.equal(
    environmentForExecutable(codex, { PATH: "/usr/bin:/bin" }).PATH,
    `${bin}:/usr/bin:/bin`
  )
} finally {
  await rm(executableHome, { recursive: true, force: true })
}

const missingCodex = { CODEX_EXECUTABLE: join(executableHome, "missing-codex") }
assert.deepEqual(codexExecutableCandidates(missingCodex), [])
assert.equal(await resolveCodexExecutable(missingCodex), null)
await assert.rejects(
  providerHost.profiles.get("codex")!.load(missingCodex),
  /selected Codex executable/
)

const cacheDir = await mkdtemp(join(tmpdir(), "mako-provider-cache-"))
const cachePath = join(cacheDir, "profiles.json")
let cacheNow = Date.now()
const cachedProfile = {
  id: "cursor",
  label: "Cursor",
  available: true,
  transport: "acp",
  models: [],
} satisfies HarnessProfile
try {
  // A model list is the account's: one entry and one snapshot for it, and a line for each folder's own defaults.
  const clock = mock.method(Date, "now", () => cacheNow)
  const account = "cursor:default:"
  const listed = { ...cachedProfile, models: [{ id: "model-one", label: "One", options: [] }], defaultModel: "model-one" } satisfies HarnessProfile
  const firstCache = new ProviderProfileCache(cachePath)
  assert.equal(await firstCache.put(account, `${account}/work/one`, { ...listed, settings: { model: "model-one" }, configuredModel: "model-one" }, "runtime-1"), true)
  for (let folder = 0; folder < 30; folder++)
    await firstCache.put(account, `${account}/work/folder-${folder}`, listed, "runtime-1")
  const restartedCache = new ProviderProfileCache(cachePath)
  assert.deepEqual(await restartedCache.get(account, `${account}/work/one`), {
    profile: { ...listed, settings: { model: "model-one" }, configuredModel: "model-one" }, savedAt: cacheNow, stamp: "runtime-1",
  }, "the next host reads the account's list with the folder's own defaults")
  assert.equal(await restartedCache.get(account, `${account}/work/never`), null, "a folder never discovered has no snapshot of its own")
  assert.deepEqual((await restartedCache.catalog(account))?.profile, listed, "and lists the account's models, without another folder's defaults")
  assert.equal(await restartedCache.get("cursor:other:", `cursor:other:/work/one`), null, "nothing of one account answers for another")
  assert.equal(await restartedCache.catalog("cursor:other:"), null)
  assert.deepEqual(await restartedCache.nearest("cursor:"), listed)
  const cacheFileSchema = z.object({
    entries: z.record(z.string(), z.unknown()),
    snapshots: z.record(z.string(), z.unknown()),
    folders: z.record(z.string(), z.unknown()),
  })
  const stored = cacheFileSchema.parse(JSON.parse(await readFile(cachePath, "utf8")))
  assert.deepEqual(Object.keys(stored.entries), [account], "thirty folders of an account are one entry")
  assert.equal(Object.keys(stored.snapshots).length, 1)
  assert.equal(Object.keys(stored.folders).length, 16, "a harness keeps its newest sixteen folders' defaults")

  // A discovery that found what is kept writes nothing; an hour on it says the list was confirmed.
  const written = async () => (await stat(cachePath)).ino
  const before = await written()
  cacheNow += 60_000
  assert.equal(await firstCache.put(account, `${account}/work/one`, { ...listed, settings: { model: "model-one" }, configuredModel: "model-one" }, "runtime-1"), false)
  assert.equal(await written(), before, "an unchanged snapshot is not written again")
  assert.equal((await new ProviderProfileCache(cachePath).catalog(account))?.savedAt, cacheNow - 60_000)
  assert.equal(await firstCache.put(account, `${account}/work/one`, { ...listed, settings: { model: "model-one" } }, "runtime-1"), true, "a folder whose defaults changed is")
  assert.equal(await firstCache.put(account, `${account}/work/one`, { ...listed, models: [] }, "runtime-1"), true, "and a list that changed")
  await firstCache.put(account, `${account}/work/one`, listed, "runtime-1")
  const confirmed = await written()
  cacheNow += CONFIRMED_EVERY_MS
  assert.equal(await firstCache.put(account, `${account}/work/one`, listed, "runtime-1"), true)
  assert.notEqual(await written(), confirmed, "an unchanged list is stamped as confirmed once an hour has passed")
  assert.equal((await new ProviderProfileCache(cachePath).catalog(account))?.savedAt, cacheNow)

  // Hosts share the file: each reads it again before it writes, and keeps what the other saved.
  const sharedPath = join(cacheDir, "shared.json")
  const left = new ProviderProfileCache(sharedPath)
  const right = new ProviderProfileCache(sharedPath)
  await left.get("codex:left:", "codex:left:/work")
  await right.get("codex:right:", "codex:right:/work")
  await left.put("codex:left:", "codex:left:/work", { ...listed, id: "codex" })
  await right.put("codex:right:", "codex:right:/work", { ...listed, id: "codex", models: [] })
  cacheNow += 1
  await left.put("codex:left:", "codex:left:/other", { ...listed, id: "codex", settings: { model: "model-one" } })
  const shared = new ProviderProfileCache(sharedPath)
  assert.deepEqual((await shared.catalog("codex:left:"))?.profile.models, listed.models, "two hosts sharing the file keep each other's entries")
  assert.deepEqual((await shared.catalog("codex:right:"))?.profile.models, [])
  assert.deepEqual((await right.catalog("codex:left:"))?.profile.models, listed.models, "and each learns the other's as it writes")

  // A cache written by an earlier build kept a whole profile per folder, and
  // by one whose profiles carried capability tags: both still load, the stale
  // tags are dropped, and the folders are folded into their account as it is
  // next saved. Fields this build does not name are written back.
  const olderPath = join(cacheDir, "older.json")
  await writeFile(olderPath, JSON.stringify({
    version: 3,
    later: { kept: true },
    entries: {
      "cursor:default:/work/old": { hash: "older", savedAt: cacheNow - 2, note: "kept" },
      "cursor:default:/work/older": { hash: "oldest", savedAt: cacheNow - 3 },
      "cursor:second:/work/old": { hash: "older", savedAt: cacheNow - 2, note: "kept" },
    },
    snapshots: {
      older: { ...listed, settings: { model: "model-one" }, capabilities: ["start", "resume-acp"] },
      oldest: { ...listed, models: [] },
    },
  }))
  const older = new ProviderProfileCache(olderPath)
  assert.deepEqual((await older.get(account, `${account}/work/old`))?.profile, { ...listed, settings: { model: "model-one" } })
  assert.deepEqual((await older.catalog(account))?.profile, listed, "an earlier build's newest folder is the account's list")
  await older.put(account, `${account}/work/new`, listed)
  const rewritten = z.object({ later: z.unknown(), entries: z.record(z.string(), z.unknown()), snapshots: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(await readFile(olderPath, "utf8")))
  assert.deepEqual(Object.keys(rewritten.entries).sort(), [account, "cursor:second:/work/old"], "the account's folders are folded into it; another account's stay")
  assert.deepEqual(rewritten.entries["cursor:second:/work/old"], { hash: "older", savedAt: cacheNow - 2, note: "kept" }, "an entry's unknown field is written back")
  assert.deepEqual(rewritten.later, { kept: true }, "and the file's")
  assert.equal(Object.keys(rewritten.snapshots).length, 2)
  clock.mock.restore()
} finally {
  await rm(cacheDir, { recursive: true, force: true })
}

const providers = providerHost.profiles.list().map((loader) => loader.provider)
assert.ok(providers.length > 0)
assert.equal(new Set(providers).size, providers.length)
// Supported families match their declarations. Cursor's runner is its SDK child in one-shot
// mode, so it has one transport and no ACP source. Cursor and Grok expose
// provider-owned sign-in.
assert.deepEqual(
  providerHost.nativeRunners.list().map((runner) => runner.provider),
  providerHost.harnesses
    .list()
    .filter((entry) => !entry.absent.nativeRunner)
    .map((entry) => entry.provider)
)
assert.equal(providerHost.liveDrivers.get("cursor")?.resume.kind, "native")
const cursorSteering = providerHost.harnesses.get("cursor")?.capabilities.steering
assert.ok(cursorSteering?.state === "implemented" && cursorSteering.lands === "interrupt", "the window learns where Cursor's steering lands from the driver")
assert.deepEqual(
  providerHost.connections.list().map((connection) => connection.provider),
  ["cursor", "grok"]
)
assert.deepEqual(
  providerHost.mcpSources.list().map((source) => source.provider),
  providerHost.harnesses
    .list()
    .filter((entry) => !entry.absent.mcp)
    .map((entry) => entry.provider)
)
assert.deepEqual(
  providerHost.skillSources.list().map((source) => source.provider),
  providerHost.harnesses
    .list()
    .filter((entry) => !entry.absent.skills)
    .map((entry) => entry.provider)
)
assert.deepEqual(
  providerHost.acpSources.list().map((source) => source.provider),
  ["grok", "devin", "antigravity"]
)
{
  // Antigravity's catalog as agy 1.5.16 lists it on `session/new` (recorded 2026-11-27): the picker names each model once,
  // `thought_level` holds the running model's levels only, and the legacy list names every model/level pair.
  const legacy = [["gemini-4-neon", ["high", "xhigh", "medium", "low"]], ["gemini-4-carbon", ["high", "medium", "low"]], ["gemini-3.1-pro", ["high", "low"]]] as const
  const label = (level: string) => ({ low: "Low", medium: "Medium", high: "High", xhigh: "XHigh" })[level] ?? level
  const session = {
    configOptions: [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "gemini-3.1-pro",
        options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "gemini-4-carbon", name: "Gemini 4 Carbon" }, { value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" }] },
      { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
      { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }, { value: "accept-edits", name: "Accept edits" }, { value: "plan", name: "Plan" }] },
    ] satisfies SessionConfigOption[],
    models: { availableModels: legacy.flatMap(([id, levels]) => levels.map((level) => ({ modelId: `${id}-${level}`, name: `${id} (${label(level)})` }))) },
  }
  const levelsOf = (catalog: ReturnType<typeof antigravityCatalog>, id: string) => {
    const option = catalog.models.find((model) => model.id === id)?.options.find((entry) => entry.id === "effort")
    return option?.kind === "select" ? option.values.map((entry) => entry.value + (entry.default ? "*" : "")) : []
  }
  const fromLegacy = antigravityCatalog(session)
  assert.deepEqual(levelsOf(fromLegacy, "gemini-4-neon"), ["low*", "medium", "high", "xhigh"], "a model's own levels, least first, starting on the least as agy does")
  assert.deepEqual(levelsOf(fromLegacy, "gemini-4-carbon"), ["low*", "medium", "high"], "Carbon has no XHigh")
  assert.deepEqual(levelsOf(fromLegacy, "gemini-3.1-pro"), ["low*", "high"], "the running model's levels, as its session reports them")
  // What agy reports once switched to each model wins over the legacy names: a level the list never named, and the
  // level the model starts on.
  const switched = antigravityCatalog(session, new Map([["gemini-4-neon", { values: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "xhigh", label: "Extra" }, { value: "max", label: "Max" }], current: "medium" }]]))
  assert.deepEqual(levelsOf(switched, "gemini-4-neon"), ["low", "medium*", "high", "xhigh", "max"])
  const neonEffort = switched.models.find((model) => model.id === "gemini-4-neon")?.options[0]
  assert.equal(neonEffort?.kind === "select" ? neonEffort.values.find((entry) => entry.value === "xhigh")?.label : undefined, "Extra", "agy's own words for a level")
  assert.deepEqual(fromLegacy.settings, { model: "gemini-3.1-pro", options: {} }, "with no default of Mako's, the agent's own selected model")
  // Mako starts Antigravity on its newest Gemini, at High, falling back to 3.1 Pro where an account lacks it.
  const profile = providerHost.profiles.list().find((loader) => loader.provider === "antigravity")!
  assert.deepEqual(profile.defaults.work, [{ model: "gemini-4-neon", options: { effort: "high" } }, { model: "gemini-3.1-pro", options: { effort: "high" } }])
  assert.deepEqual(workDefault(profile.defaults, fromLegacy.models), { model: "gemini-4-neon", options: { effort: "high" } })
  assert.deepEqual(workDefault(profile.defaults, fromLegacy.models.filter((model) => !model.id.startsWith("gemini-4"))), { model: "gemini-3.1-pro", options: { effort: "high" } })
  // A person's pick in their loadout wins over Mako's default, and the effort follows the model they picked.
  const resolved = (preference?: { model: string; options?: Record<string, string> }) =>
    resolveSessionSettings({ models: fromLegacy.models, context: "new", phase: "launch", defaults: workDefault(profile.defaults, fromLegacy.models), ...preference && { preference: { source: "saved" as const, settings: preference } } }).settings
  assert.deepEqual(resolved(), { model: "gemini-4-neon", options: { effort: "high" } })
  assert.deepEqual(resolved({ model: "gemini-4-carbon" }), { model: "gemini-4-carbon", options: { effort: "low" } }, "Carbon starts on its own default level")
  assert.deepEqual(resolved({ model: "gemini-3.1-pro", options: { effort: "high" } }), { model: "gemini-3.1-pro", options: { effort: "high" } })
  // Each Google sign-in Mako keeps is an app data dir of its own under one Gemini folder: its catalog is its own.
  const signIn = (account: string) => profile.cacheKey({ HOME: "/home", PATH: "/bin", MAKO_AGY_DATA_DIRECTORY: `mako-antigravity-account.${account}` })
  assert.notEqual(signIn("work"), signIn("personal"), "two Google sign-ins never share a cached catalog")
  assert.notEqual(signIn("work"), profile.cacheKey({ HOME: "/home", PATH: "/bin" }), "nor one with the default sign-in")
  assert.equal(signIn("work"), signIn("work"))
}
{
  // Steering: a prompt sent into a running agy turn ends the running prompt at once (`end_turn`) and carries the turn on.
  // The turn stays running until the prompt carrying it ends. The person's steer goes into it too (landing native): a
  // restart's cancel would kill the commands it left running in the background.
  assert.deepEqual(antigravityAcp.steering, { ...antigravityAcp.steering, kind: "supported", wire: "concurrent-prompt" })
  assert.equal("landing" in antigravityAcp.steering, false)
  let ended: AcpTurnResult | undefined
  const turn = new AcpPromptTurn((result) => { ended = result })
  let firstEnds!: () => void
  let steerEnds!: () => void
  const first = turn.send(() => new Promise((resolve) => { firstEnds = () => resolve({ stopReason: "end_turn" }) }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(turn.acceptsSteering, true)
  const steer = turn.send(() => new Promise((resolve) => { steerEnds = () => resolve({ stopReason: "end_turn" }) }), "steer")
  firstEnds()
  await first
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ended, undefined, "the running prompt ending for the steer doesn't end the turn")
  assert.equal(turn.acceptsSteering, true)
  steerEnds()
  await steer
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(ended, { kind: "completed", stopReason: "end_turn" })
}
{
  // A stopped turn's calls: agy 1.5.16 reports the command it was running and each call queued behind it `failed`
  // once Mako cancels the prompt (ACP has no status for it), and keeps them `CANCELED` (6) in its store. Read live
  // while the turn is stopping, they are stopped calls, as every harness shows one; a call that fails on its own stays failed.
  const session = "9f8e7d6c-1111-4222-8333-444455556666"
  const notify = (update: SessionNotification["update"]): SessionNotification => ({ sessionId: session, update })
  const command = (id: string, line: string) => ({ toolCallId: id, kind: "execute" as const, title: line, rawInput: { CommandLine: line, WaitMsBeforeAsync: 10000 } })
  const stopped = { status: "failed" as const, content: [{ type: "content" as const, content: { type: "text" as const, text: "" } }], rawOutput: { output: "" } }
  const turn = new AcpPromptTurn(() => {})
  const prompt = Promise.withResolvers<{ stopReason: "cancelled" }>()
  const running = turn.send(() => prompt.promise)
  const decoder = new AcpDecoder(antigravityAcp)
  const read = (update: SessionNotification["update"]) => decoder.update(notify(update), turn.stopping).flatMap((item) => item.kind === "update" ? [item.update] : [])
  const updates = [
    ...read({ sessionUpdate: "tool_call", ...command("call_1", "make fail"), status: "in_progress" }),
    ...read({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "failed", content: [{ type: "content", content: { type: "text", text: "make: *** No rule to make target 'fail'." } }] }),
    ...read({ sessionUpdate: "tool_call", ...command("call_2", "make status"), status: "in_progress" }),
  ]
  assert.equal(turn.stopping, false, "a running turn isn't stopping")
  turn.cancel()
  assert.equal(turn.stopping, true, "Stop, or a steer that restarts the turn, cancels it")
  updates.push(
    ...read({ sessionUpdate: "tool_call_update", toolCallId: "call_2", kind: "execute", ...stopped }),
    ...read({ sessionUpdate: "tool_call", ...command("call_3", "make logs"), ...stopped }),
  )
  prompt.resolve({ stopReason: "cancelled" })
  await running
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(turn.stopping, false, "the stopped turn has ended")
  const tools = reduceLiveUpdates([], updates).flatMap((block) => block.type === "tool" ? [block] : [])
  assert.deepEqual(tools.map((tool) => [tool.id, tool.status]), [["call_1", "failed"], ["call_2", "canceled"], ["call_3", "canceled"]])
  assert.deepEqual(tools.map((tool) => { const saved = liveToolEntry(tool); return [saved.error === true, saved.canceled === true] }), [[true, false], [false, true], [false, true]],
    "saved as the turn left them: the failed call an error, the stopped ones canceled")
  const after = new AcpDecoder(antigravityAcp).update(notify({ sessionUpdate: "tool_call", ...command("call_4", "make logs"), ...stopped }))
  assert.deepEqual(after.flatMap((item) => item.kind === "update" && item.update.kind === "tool" ? [item.update.status] : []), ["failed"], "outside a stop, failed is failed")
  // Its store says the same of both: CANCELED (6) and INTERRUPTED (12) are stopped calls, ERROR (7) a failed one.
  const step = (status: number) => {
    const writer = new BinaryWriter()
    const call = new BinaryWriter().uint32(10).string("call_9").uint32(18).string("run_command").uint32(26).string("{}").finish()
    writer.uint32(8).int32(AGY_STEP.generic).uint32(32).int32(status).uint32(42).bytes(new BinaryWriter().uint32(34).bytes(call).finish())
    return agyStepEntries(9, AGY_STEP.generic, writer.finish()).map((entry) => entry.type === "tool" ? entry.status : entry.type)
  }
  assert.deepEqual([6, 12, 7].map(step), [["cancelled"], ["cancelled"], ["failed"]])
}
{
  // Access: agy lists Default, Accept edits and Plan. Full access runs in Accept edits and Mako approves each tool's
  // request itself, at once and for as long as the session is in it, a resumed one too; a question still asks.
  const policy = antigravityAcp.access
  const modes = acpSessionModes(policy, { availableModes: antigravityAcp.nativeModes!.map(({ id, name }) => ({ id, name })) })
  assert.deepEqual(modes.map((mode) => [mode.id, mode.access, mode.enforcement]),
    [["default", "ask", "provider"], ["accept-edits", "edits", "provider"], ["plan", "plan", "provider"], ["access:full", "full", "mako"]])
  assert.deepEqual(acpModeChange(policy, modes, "access:full", null, "Antigravity", "default"), { kind: "native", modeId: "access:full", nativeModeId: "accept-edits" })
  assert.deepEqual(acpModeChange(policy, modes, "default", null, "Antigravity", "access:full"), { kind: "native", modeId: "default", nativeModeId: "default" }, "back to Ask at once")
  assert.equal(acpReportedMode(policy, "accept-edits", null, "access:full"), "access:full", "agy reporting the mode Full runs in is Full holding")
  assert.equal(acpReportedMode(policy, "default", null, "access:full"), "default", "agy leaving it is Full ending")
  assert.equal(acpReportedMode(policy, "accept-edits", null, "default"), "accept-edits")
  assert.deepEqual(acpInitialSelection(policy, modes, { availableModes: [], currentModeId: "accept-edits" }, "access:full"), { currentMode: "access:full" }, "a resumed session in Full is Full again")
  // agy 1.5.16's request for a command: Allow (allow_once) or Deny (reject_once).
  const command = { options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] }
  assert.equal(acpAnsweredRequest(policy, "access:full", command, "8078fd85-852d-40ad-adb2-cd9070e1ecc1"), "allow")
  assert.equal(acpAnsweredRequest(policy, "accept-edits", command, "8078fd85"), undefined, "Accept edits still asks for a command")
  assert.equal(acpAnsweredRequest(policy, "default", command, "8078fd85"), undefined)
  assert.equal(acpAnsweredRequest(policy, "access:full", command, "interaction_1"), undefined, "a question to the person is never answered for them")
  assert.equal(acpAnsweredRequest(policy, "access:full", { ...command, questions: [{}] }, "8078fd85"), undefined)
  const choices = { options: [{ optionId: "a", name: "Postgres", kind: "allow_once" }, { optionId: "b", name: "SQLite" }] }
  assert.equal(acpAnsweredRequest(policy, "access:full", choices, "8078fd85"), undefined, "choices that aren't allow or deny are a question")
  assert.deepEqual(antigravityAcp.mirroredUpdateFields, ["args"], "agy's copy of rawInput is no lost field")
}
{
  // Antigravity's records: a conversation's `steps` rows, protobuf in agy 1.5.16's shapes (`CortexStep`), with the
  // person's words and paths made up. A reply that only calls tools (step 15) and a generic tool's step (132) are read,
  // so a long session of tool steps leaves nothing unread.
  /** A call's arguments as agy's tools take them. */
  interface ToolArguments { Path?: string; CommandLine?: string; toolSummary?: string }
  const message = (build: (writer: BinaryWriter) => void) => {
    const writer = new BinaryWriter()
    build(writer)
    return writer.finish()
  }
  const timestamp = (seconds: number) => message((w) => w.uint32(8).int64(seconds).uint32(16).int32(5e8))
  const call = (id: string, name: string, args: ToolArguments) => message((w) => w.uint32(10).string(id).uint32(18).string(name).uint32(26).string(JSON.stringify(args)))
  const step = (kind: number, status: number, body: (writer: BinaryWriter) => void, metadata?: Uint8Array) =>
    message((w) => {
      w.uint32(8).int32(kind).uint32(32).int32(status)
      if (metadata) w.uint32(42).bytes(metadata)
      body(w)
    })
  const toolMetadata = (id: string, name: string, args: ToolArguments) => message((w) => w.uint32(10).bytes(timestamp(1795785656)).uint32(34).bytes(call(id, name, args)).uint32(66).bytes(timestamp(1795785657)))
  const generic = (args: Record<string, string>, result?: string) => message((w) => {
    for (const [key, value] of Object.entries(args)) w.uint32(10).bytes(message((entry) => entry.uint32(10).string(key).uint32(18).string(value)))
    if (result !== undefined) w.uint32(18).bytes(message((r) => r.uint32(10).string(result).uint32(26).bytes(message((render) => render.uint32(42).string("Ran")))))
  })
  const rows: Array<[number, Uint8Array]> = [
    [14, step(14, 3, (w) => w.uint32(154).bytes(message((input) => input.uint32(18).string("Why does the worker time out?"))))],
    [15, step(15, 3, (w) => w.uint32(162).bytes(message((reply) => reply.uint32(26).string("**Checking the worker** I'll read its config.").uint32(50).string("resp-1")
      .uint32(58).bytes(call("call_1", "read_file", { Path: "/work/app/worker.yaml" })).uint32(58).bytes(call("call_2", "run_command", { CommandLine: "make status" })))))],
    [132, step(132, 3, (w) => w.uint32(1122).bytes(generic({ Path: "/work/app/worker.yaml" }, "timeout: 30s\n")), toolMetadata("call_1", "read_file", { Path: "/work/app/worker.yaml" }))],
    [132, step(132, 6, (w) => w.uint32(1122).bytes(generic({ CommandLine: "make status" })), toolMetadata("call_2", "run_command", { CommandLine: "make status", toolSummary: "Status" }))],
    [132, step(132, 1, (w) => w.uint32(1122).bytes(generic({ CommandLine: "make logs" })), toolMetadata("call_3", "run_command", { CommandLine: "make logs" }))],
    [101, step(101, 3, () => {})],
    [15, step(15, 3, (w) => w.uint32(162).bytes(message((reply) => reply.uint32(10).string("The worker's timeout is 30 s.").uint32(26).string("Done reading."))))],
    [77, step(77, 3, () => {})],
  ]
  const entries = rows.flatMap(([kind, payload], idx) => agyStepEntries(idx, kind, payload))
  assert.deepEqual(entries.map((entry) => entry.type === "tool" ? `tool ${entry.name} ${entry.status}` : entry.type === "unread" ? `unread ${entry.kind} ${entry.reason}` : `${entry.type} ${"text" in entry ? entry.text : ""}`), [
    "user Why does the worker time out?",
    "thinking **Checking the worker** I'll read its config.",
    "tool read_file completed",
    "tool run_command cancelled",
    "tool run_command pending",
    "thinking Done reading.",
    "text The worker's timeout is 30 s.",
    "unread Antigravity step 77 unknown",
  ], "a reply's thinking and words, each call once by its own step, the agent's system message as nothing")
  const read = entries.find((entry) => entry.type === "tool" && entry.id === "call_1")
  assert.deepEqual(read, { type: "tool", id: "call_1", name: "read_file", status: "completed", input: JSON.stringify({ Path: "/work/app/worker.yaml" }), output: "timeout: 30s\n", details: [{ type: "location", path: "/work/app/worker.yaml" }], at: 1795785656500, endedAt: 1795785657500 }, "a call by the id the live stream gave it, with its result and the file it read, as its live call names it")
  const queued = entries.find((entry) => entry.type === "tool" && entry.id === "call_3")
  assert.equal(queued?.type === "tool" ? queued.endedAt : "missing", undefined, "a call that never ran has no end")
  assert.deepEqual(agyStepEntries(9, 15, new Uint8Array([0xff, 0xff])), [{ type: "unread", id: "agy-step-9", kind: "Antigravity step 15", reason: "unreadable" }], "a payload a newer build changed stays where it stood")
  assert.deepEqual(agyStepEntries(3, AGY_STEP.plannerResponse, step(15, 3, () => {})), [{ type: "unread", id: "agy-step-3", kind: "Antigravity step 15", reason: "unreadable" }], "a reply with nothing in it")
  {
    // A message of many repeated fields reads in time linear in them: each appended in place. Copied at each one, 64,000
    // took 6.3 s on the loop of whatever read the store.
    const repeated = new BinaryWriter().uint32(8).int32(AGY_STEP.conversationHistory)
    for (let at = 0; at < 64_000; at += 1) repeated.uint32(58).string("a".repeat(40))
    const payload = repeated.finish()
    const started = performance.now()
    agyStepEntries(1, AGY_STEP.conversationHistory, payload)
    const ms = performance.now() - started
    assert.ok(ms < 1_000, `a step of 64,000 repeated fields read in ${Math.round(ms)} ms`)
  }

  // A whole conversation as Mako reads it from disk: the person's stopped session's shape, 26 steps, nothing unread.
  const home = await mkdtemp(join(tmpdir(), "mako-agy-records-"))
  const store = join(home, "mako-antigravity-key", "conversations")
  await mkdir(store, { recursive: true })
  const nativeId = "9f8e7d6c-1111-4222-8333-444455556666"
  const db = new DatabaseSync(join(store, nativeId + ".db"))
  db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob, metadata blob)")
  const insert = db.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)")
  const kinds = [14, 15, 132, 132, 15, 132, 132, 132, 15, 132, 132, 132, 15, 132, 132, 132, 14, 15, 132, 132, 15, 132, 132, 132, 132, 132]
  kinds.forEach((kind, idx) => insert.run(idx, kind, 3, kind === 14 ? rows[0]![1] : kind === 15 ? rows[1]![1] : step(132, 3, (w) => w.uint32(1122).bytes(generic({ Path: "/work/a" }, "ok")), toolMetadata(`call_${idx}`, "read_file", { Path: "/work/a" }))))
  db.close()
  const summaries = new DatabaseSync(join(home, "mako-antigravity-key", "conversation_summaries.db"))
  summaries.exec("CREATE TABLE conversation_summaries (conversation_id text, title text, preview text, workspace_uris text, last_modified_time text, step_count integer)")
  summaries.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run(nativeId, "Worker timeouts", "", JSON.stringify(["file:///work/app"]), "2026-11-27T13:24:12Z", kinds.length)
  summaries.close()
  const provider = new AntigravityProvider(nativeStores, home)
  const session = await provider.read(join(store, nativeId + ".db"))
  assert.ok(session)
  assert.equal(session.entries.filter((entry) => entry.type === "unread").length, 0, "no unread record in a long session of tool steps")
  assert.equal(session.entries.filter((entry) => entry.type === "tool").length, kinds.filter((kind) => kind === 132).length)
  // A read-only open leaves an empty write-ahead log behind, stamped as it opened: no write, so not a change to read again.
  const dbPath = join(store, nativeId + ".db")
  const before = (await provider.stat(dbPath))!.mtimeMs
  const later = new Date(before + 60_000)
  await writeFile(dbPath + "-wal", "")
  await utimes(dbPath + "-wal", later, later)
  assert.equal((await provider.stat(dbPath))!.mtimeMs, before, "an empty log changes nothing")
  await writeFile(dbPath + "-wal", "a frame not yet checkpointed")
  await utimes(dbPath + "-wal", later, later)
  assert.equal((await provider.stat(dbPath))!.mtimeMs, later.getTime(), "a log with writes in it does")
  await rm(dbPath + "-wal")

  // A conversation under a saved key's own folder (`mako-antigravity-key.<id>`, as `agy acp --app-data-dir` keeps it),
  // in the shape of a stopped session of agy 1.5.16 (asked, replies, system messages, a cancelled tool), made up: its
  // records go into the store whole. The folder's dot once made its root's name one the store refused, so every
  // Session under a saved key stayed out of the cloud, said as "couldn't read it on this Mac".
  const profile = "mako-antigravity-key.0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
  const keyed = join(home, profile, "conversations")
  await mkdir(keyed, { recursive: true })
  const keyedId = "1b2c3d4e-5f60-4718-892a-3b4c5d6e7f80"
  const keyedDb = new DatabaseSync(join(keyed, keyedId + ".db"))
  keyedDb.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob, metadata blob)")
  const keyedRows: Array<[number, number, Uint8Array]> = [[14, 3, rows[0]![1]], [15, 3, rows[1]![1]], [132, 3, rows[2]![1]], [132, 6, rows[3]![1]], [101, 3, rows[5]![1]], [15, 3, rows[6]![1]]]
  const keyedInsert = keyedDb.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)")
  keyedRows.forEach(([kind, status, payload], idx) => keyedInsert.run(idx, kind, status, payload))
  keyedDb.close()
  const keyedSummaries = new DatabaseSync(join(home, profile, "conversation_summaries.db"))
  keyedSummaries.exec("CREATE TABLE conversation_summaries (conversation_id text, title text, preview text, workspace_uris text, last_modified_time text, step_count integer)")
  keyedSummaries.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run(keyedId, "Nightly import", "", JSON.stringify(["file:///work/app"]), "2026-11-27T13:24:12Z", keyedRows.length)
  keyedSummaries.close()
  const keyedPath = join(keyed, keyedId + ".db")
  const keyedRead = await provider.read(keyedPath)
  assert.equal(keyedRead?.entries.filter((entry) => entry.type === "unread").length, 0, "nothing unread under a saved key's folder")
  assert.deepEqual((await provider.records(keyedPath))?.roots.map((root) => root.name), ["mako-antigravity-key-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"], "its root named as the store names roots")
  const recordsPath = join(home, "mako-records")
  const catalog = new SessionCatalog([new AntigravityProvider(nativeStores, home)], { recordsPath, recordsHome: home })
  await catalog.scan()
  assert.equal(await catalog.hold(keyedPath), true, "taken into the records whole, so it can be sent")
  await catalog.stop()
  const kept = new RecordStore(recordsPath, nativeStores).units("antigravity", keyedId)
  assert.equal(kept.filter((unit) => unit.key.includes("\trow\tsteps\t")).length, keyedRows.length, "every step's row held")
  await rm(home, { recursive: true, force: true })
}
{
  // A call's model: the name it keeps, the picker's own words included, or the one its model number names.
  const varint = (value: number): number[] => value < 0x80 ? [value] : [value & 0x7f | 0x80, ...varint(value >> 7)]
  const field = (number: number, data: Uint8Array) => [...varint(number << 3 | 2), ...varint(data.length), ...data]
  const text = (number: number, value: string) => field(number, new TextEncoder().encode(value))
  const number = (id: number, value: number) => [...varint(id << 3), ...varint(value)]
  const usage = Uint8Array.from([...number(2, 1200), ...number(3, 300), ...text(11, "call-1")])
  const step = (model: number[]) => Uint8Array.from([...field(9, usage), ...field(24, Uint8Array.from(model))])
  assert.equal(agyStoredCalls(step([...number(1, 1532)]), "step")[0]?.model, "gemini-4-neon", "a step naming only its model's number")
  assert.equal(agyStoredCalls(step([...number(1, 1667), ...text(12, "model_placeholder_m26")]), "step")[0]?.model, "gemini-pro-orchestrator", "the number over a placeholder")
  assert.equal(agyStoredCalls(step([...number(1, 1532), ...text(12, "Gemini 4 Carbon (High)")]), "step")[0]?.model, "Gemini 4 Carbon (High)", "a name it keeps wins")
  assert.equal(agyStoredCalls(step([...number(1, 99_999)]), "step")[0]?.model, "", "a number Mako doesn't know names nothing")
}
{
  // A turn fails when the conversation's database gained an executor error (step 17) after it was sent; a missing,
  // unreadable or unchanged database says nothing, and never throws into the turn (`agyTurnWatch`).
  const folder = await mkdtemp(join(tmpdir(), "mako-agy-steps-"))
  const env = { HOME: folder, GEMINI_API_KEY: "test-key" }
  const watch = (locate: () => string | undefined) => antigravityAcp.watchTurn!({ locate, env, launchedAt: Date.now() })
  const facts = { output: true, command: false, modelAnswered: false }
  const path = join(folder, "conversation.db")
  assert.equal(watch(() => undefined).ended(facts), undefined, "no conversation yet")
  assert.equal(watch(() => path).ended(facts), undefined, "a database that isn't there")
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL, step_payload blob)")
  db.exec("INSERT INTO steps (idx, step_type) VALUES (0, 14), (1, 17)")
  const earlier = watch(() => path)
  assert.equal(earlier.ended(facts), undefined, "an error from an earlier prompt isn't this one's")
  db.exec("INSERT INTO steps (idx, step_type) VALUES (2, 14), (3, 15)")
  assert.equal(earlier.ended(facts), undefined, "a reply")
  const failing = watch(() => path)
  db.exec("INSERT INTO steps (idx, step_type) VALUES (4, 17)")
  const unsaid = failing.ended(facts)
  assert.equal(unsaid?.kind, "failed")
  assert.match(unsaid?.error ?? "", /executor error/, "an error step whose words the store doesn't keep still fails the turn")
  db.close()
  // Its words, where the store keeps them (24, 3, 2), are the failure's, worded so a quota reads as a limit.
  const varint = (value: number): number[] => value < 0x80 ? [value] : [value & 0x7f | 0x80, ...varint(value >> 7)]
  const field = (number: number, bytes: Uint8Array) => Uint8Array.from([...varint(number << 3 | 2), ...varint(bytes.length), ...bytes])
  const errorStep = (text: string) => field(24, field(3, field(2, new TextEncoder().encode(text))))
  const said = new DatabaseSync(join(folder, "said.db"))
  said.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL, step_payload blob)")
  const quota = watch(() => join(folder, "said.db"))
  said.prepare("INSERT INTO steps VALUES (0, 17, ?)").run(errorStep("agent executor error: generating and executing: Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: []"))
  assert.deepEqual(quota.ended(facts), { kind: "failed", error: "429 RESOURCE_EXHAUSTED: You exceeded your current quota." })
  assert.equal(classifyProviderText(quota.ended(facts)?.error).kind, "rate-limited")
  // An unverified Google account: its permission, with the page Google named as the one action.
  const VERIFY = "https://accounts.google.com/v3/signin/continue?plt=fixture&flowName=GlifWebSignIn"
  const body = JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", message: "Verify your account to continue.", details: [
    { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", metadata: { validation_url: VERIFY }, reason: "VALIDATION_REQUIRED" }] } }, null, 2)
  const unverified = watch(() => join(folder, "said.db"))
  said.prepare("INSERT INTO steps VALUES (1, 17, ?)").run(errorStep(
    `agent executor error: Verification Required\u0012PERMISSION_DENIED (code 403): Verify your account to continue.\u001aHTTP 403 Forbidden\n\n${body}\n`))
  assert.deepEqual(unverified.ended(facts), { kind: "failed", error: "403 PERMISSION_DENIED: Verify your account to continue.", failureEvidence: { kind: "permission", source: "native-error" },
    failureLink: { url: VERIFY, label: "Verify your Google account" } })
  said.close()
  await writeFile(path, "not a database")
  assert.equal(watch(() => path).ended(facts), undefined, "an unreadable database")
  await rm(folder, { recursive: true, force: true })
}
assert.equal(providerHost.liveDrivers.get("opencode")?.resume.kind, "native")
assert.equal(providerHost.liveDrivers.get("opencode")?.nativeAgents.kind, "observed")
assert.deepEqual(
  providerHost.processProbes.list().map((probe) => probe.provider),
  providerHost.harnesses
    .list()
    .filter((entry) => !entry.absent.processProbe)
    .map((entry) => entry.provider)
)
assert.equal(providerHost.nativeRunners.get("claude")?.fastMode, "supported")
assert.equal(providerHost.profiles.get("claude")?.transport, "sdk")
assert.equal(providerHost.liveDrivers.get("claude")?.steering.kind, "supported")
assert.equal(
  providerHost.liveDrivers.get("claude")?.compaction?.kind,
  "supported"
)
assert.equal(
  providerHost.liveDrivers.get("codex")?.compaction?.kind,
  "supported"
)
assert.equal(
  providerHost.liveDrivers.get("devin")?.compaction?.kind,
  "supported"
)
assert.equal(
  providerHost.liveDrivers.get("opencode")?.compaction?.kind,
  "supported"
)
assert.equal(
  providerHost.liveDrivers.get("grok")?.compaction?.kind,
  "supported"
)
assert.equal(
  providerHost.liveDrivers.get("cursor")?.compaction?.kind,
  "automatic"
)
assert.equal(providerHost.harnesses.get("cursor")?.capabilities.compaction.state, "default")
assert.deepEqual(
  providerHost.accountCapabilities
    .list()
    .map((capability) => [capability.provider, capability.mode]),
  [
    ["claude", "selectable"],
    ["codex", "selectable"],
    ["cursor", "selectable"],
    ["opencode", "observed"],
    ["grok", "selectable"],
    ["devin", "selectable"],
    ["antigravity", "selectable"],
  ]
)
assert.equal(
  (
    await providerHost.accountCapabilities
      .get("cursor")
      ?.accountEnv("default", { PATH: "/bin" })
  )?.PATH,
  "/bin",
  "the harness's own login leaves its environment as it is"
)
const accountCapability: ProviderAccountCapability =
  providerHost.accountCapabilities.get("claude")!
assert.equal(accountCapability.mode, "selectable")

const claude = providerHost.nativeRunners.get("claude")!
assert.deepEqual(
  await claude.resume("session", "continue", {
    model: "opus",
    options: { effort: "high" },
  }),
  {
    command: claudeRuntime()?.executable ?? "claude",
    args: [
      "-p",
      "--resume",
      "session",
      "--dangerously-skip-permissions",
      "--model",
      "opus",
      "--effort",
      "high",
      // Mako credits itself on agents' commits and pull requests: Claude Code adds no credit of its own.
      "--settings",
      JSON.stringify({ attribution: { commit: "", pr: "", sessionUrl: false }, includeCoAuthoredBy: false }),
    ],
    prompt: { text: "continue" },
  }
)

const codex = providerHost.nativeRunners.get("codex")!
assert.deepEqual(
  await codex.resume("session", "continue", {
    model: "gpt-5",
    options: { effort: "high", serviceTier: "fast" },
  }),
  {
    command: "codex",
    args: [
      "exec",
      "--sandbox",
      "workspace-write",
      "--skip-git-repo-check",
      "-m",
      "gpt-5",
      "-c",
      'model_reasoning_effort="high"',
      "-c",
      'service_tier="priority"',
      "resume",
      "session",
      "-",
    ],
    prompt: { text: "continue" },
  }
)

const grok = providerHost.nativeRunners.get("grok")!
assert.deepEqual(
  await grok.resume("session", "continue", { options: { effort: "high" } }),
  {
    command: "grok",
    args: [
      "--resume",
      "session",
      "--always-approve",
      "--reasoning-effort",
      "high",
    ],
    env: { _GROK_CLAUDE_MARKER_OVERRIDE: "1" },
    prompt: { text: "continue", fileFlag: "--prompt-file" },
  }
)

const devin = providerHost.nativeRunners.get("devin")!
const devinFresh = await devin.fresh("start", { model: "adaptive" })
assert.deepEqual(devinFresh.args, [
  "-p",
  "--permission-mode",
  "smart",
  "--respect-workspace-trust",
  "false",
  "--model",
  "adaptive",
])
assert.deepEqual(devinFresh.prompt, { text: "start", fileFlag: "--prompt-file" })

const openCode = providerHost.nativeRunners.get("opencode")!
// The runner's arguments, whatever is installed: it resolves an installation first, so a stand-in answers its version
// (a CI Mac has no OpenCode; this one passed only where someone had installed it).
const openCodeHome = await mkdtemp(join(tmpdir(), "mako-opencode-"))
const openCodeBin = join(openCodeHome, "opencode")
await writeFile(openCodeBin, `#!/bin/sh\necho "${OPENCODE_OLDEST}"\n`)
await chmod(openCodeBin, 0o755)
const openCodeWas = process.env.OPENCODE_BIN_PATH
process.env.OPENCODE_BIN_PATH = openCodeBin
const openCodeFresh = await Promise.resolve(openCode.fresh("start", { model: "openai/gpt" })).finally(() => {
  if (openCodeWas === undefined) delete process.env.OPENCODE_BIN_PATH
  else process.env.OPENCODE_BIN_PATH = openCodeWas
})
await rm(openCodeHome, { recursive: true, force: true })
assert.equal(openCodeFresh.args[0], "run")
assert.deepEqual(openCodeFresh.prompt, { text: "start" })
assert.ok(openCodeFresh.args.includes("openai/gpt"))

// No runner puts the person's words on its command line, which every user of the machine can read.
const SECRET = "the person's private words"
for (const [harness, runner] of [["claude", claude], ["codex", codex], ["grok", grok], ["devin", devin]] as const) {
  for (const command of [await runner.fresh(SECRET, {}), await runner.resume("session", SECRET, {})]) {
    assert.ok(!command.args.some((argument) => argument.includes(SECRET)), `${harness}'s command line carries no prompt`)
    assert.equal(command.prompt?.text, SECRET, `${harness} is handed the prompt outside its arguments`)
  }
}

const grokAcp = await providerHost.acpSources.get("grok")!.launch({
  appPath: process.cwd(),
  execPath: process.execPath,
  cwd: process.cwd(),
  tuning: { options: { effort: "high" } },
})
assert.equal(providerHost.profiles.get("grok")?.label, "Grok")
assert.equal(grokAcp?.command, "grok")
assert.deepEqual(grokAcp?.args, [
  "agent",
  "--no-leader",
  "--reasoning-effort",
  "high",
  "stdio",
])
const grokEnv: NodeJS.ProcessEnv = {}
grokAcp?.configureEnvironment(grokEnv)
assert.equal(grokEnv.GROK_DISABLE_AUTOUPDATER, "1")

assert.equal(providerHost.acpSources.get("claude"), undefined)
assert.equal(providerHost.acpSources.get("opencode"), undefined)

const registry = new ProviderRegistry<NativeRunner>()
const runner: NativeRunner = {
  provider: "fixture",
  transport: "fixture-headless",
  launchCredentials: { kind: "unavailable", reason: "Fixture credentials" },
  available: () => true,
  fastMode: "supported",
  carries: [],
  resume: () => ({ command: "fixture", args: [] }),
  fresh: () => ({ command: "fixture", args: [] }),
  describe: () => ({}),
}
const dispose = registry.register(runner)
assert.equal(registry.get("fixture"), runner)
assert.throws(() => registry.register(runner), /already registered/)
dispose()
assert.equal(registry.get("fixture"), undefined)
dispose()

// Antigravity's stored steps are read by the sessions package's own wire reader, not @bufbuild/protobuf's: the two read
// every message alike, fields, values, skips and errors, truncated ones included.
{
  assert.deepEqual(WIRE, { varint: WireType.Varint, bit64: WireType.Bit64, delimited: WireType.LengthDelimited, startGroup: WireType.StartGroup, endGroup: WireType.EndGroup, bit32: WireType.Bit32 })
  type Reader = { pos: number; len: number; tag(): [number, number]; uint64(): number | bigint | string; bytes(): Uint8Array; skip(type: number, field: number): void }
  const read = (reader: Reader) => {
    const seen: unknown[] = []
    try {
      while (reader.pos < reader.len) {
        const [field, type] = reader.tag()
        if (type === WireType.Varint) seen.push([field, Number(reader.uint64())])
        else if (type === WireType.LengthDelimited) seen.push([field, [...reader.bytes()]])
        else {
          reader.skip(type, field)
          seen.push([field, type, reader.pos])
        }
      }
    } catch (error) {
      seen.push(`threw ${error instanceof Error ? error.message : String(error)}`)
    }
    return seen
  }
  let seed = 7
  const random = (below: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % below
  const varints = [0n, 1n, 127n, 128n, 300n, 2n ** 31n, 2n ** 32n - 1n, 2n ** 49n + 3n, 2n ** 53n + 1n, 2n ** 63n + 12345n, 2n ** 64n - 1n]
  for (let message = 0; message < 400; message++) {
    const writer = new BinaryWriter()
    for (let field = 0; field < 1 + random(8); field++) {
      const number = 1 + random(40)
      switch (random(6)) {
        case 0: writer.tag(number, WireType.Varint).uint64(varints[random(varints.length)]!.toString()); break
        case 1: writer.tag(number, WireType.Varint).int32(-1 - random(1000)); break
        case 2: writer.tag(number, WireType.LengthDelimited).bytes(Uint8Array.from({ length: random(300) }, () => random(256))); break
        case 3: writer.tag(number, WireType.Bit32).fixed32(random(2 ** 31)); break
        case 4: writer.tag(number, WireType.Bit64).fixed64(BigInt(random(2 ** 31)) * 7n); break
        default: writer.tag(number, WireType.StartGroup).tag(number + 1, WireType.Varint).uint32(random(1000)).tag(number, WireType.EndGroup)
      }
    }
    const bytes = writer.finish()
    for (const cut of [bytes.length, random(bytes.length + 1)]) {
      const view = bytes.subarray(0, cut)
      assert.deepEqual(read(new WireReader(view)), read(new BinaryReader(view)), `message ${message}, cut at ${cut} of ${bytes.length}`)
    }
  }
  const unended = new BinaryWriter().tag(3, WireType.StartGroup).tag(4, WireType.EndGroup).finish()
  assert.deepEqual(read(new WireReader(unended)), read(new BinaryReader(unended)), "a group closed by another field's end tag fails alike")
  assert.deepEqual(read(new WireReader(Uint8Array.of(0))), read(new BinaryReader(Uint8Array.of(0))), "field number 0 is refused alike")
}

console.log("Provider composition and native runner checks passed")
