import "./test-usage-events.ts"
import assert from "node:assert/strict"
import { providerTextEvidence } from "@mako/host/contracts/provider-failure"
import { mock } from "node:test"
import { type UsageWindow } from "@mako/host/contracts/accounts"
import { bindingWindow, hasReset, limitOffer, mergeWindows, nextReset, spentUntil, unreadUsage, USAGE_SHOWN_MS } from "@mako/host/contracts/account-usage"
import { cooledDown, cooldownReading, COOLDOWN_STEPS_MS, scopeCovers, type Refusal } from "@mako/host/contracts/limit-cooldown"
import { AccountCooldowns, roomShown } from "@mako/host/harnesses/account-cooldowns"
import { codexUpdatedWindows, parseCodexRateLimits, parseResetOutcome } from "@mako/host/harnesses/codex/rate-limits"
import { resetCreditRequest } from "@mako/host/harnesses/codex/accounts"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { finLogin, finLoginName, savedFinLogin } from "@mako/host/contracts/fin-tuning"
import { placeHarnesses } from "@mako/host/harnesses/place-harnesses"
import { AccountRoot, portableIdentity } from "@mako/host/harnesses/accounts-common"
import type { AccountUsage, HarnessAccount } from "@mako/host/contracts/accounts"
import { CODE_REVIEW_SCOPE, parseChatGptUsage } from "@mako/host/harnesses/chatgpt-usage"
import { UsageViewers } from "@mako/host/harnesses/usage-viewers"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { spendWatch } from "@mako/host/usage/index"
import { digestFollowsReadings, UsageDigestUpload } from "@mako/host/usage/account-digest"
import { usageSummary } from "@mako/host/usage/summary"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { HostJobs, type JobDemand } from "@mako/host/base/host-jobs"
import { claudeRateLimitWindow, parseClaudeUsage } from "@mako/host/harnesses/claude/accounts"
import {
  parseCursorGrants,
  parseCursorPeriodUsage,
  parseCursorPlan,
} from "@mako/host/harnesses/cursor/accounts"
import {
  devinCredential,
  parseDevinStatus,
} from "@mako/host/harnesses/devin/accounts"
import {
  parseGrokAccounts,
  parseGrokBilling,
} from "@mako/host/harnesses/grok/accounts"
import { parseOpenCodeAccounts } from "@mako/host/harnesses/opencode/accounts"
import { normalizeOpenCodeModels } from "@mako/sessions/model-catalog"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const { accounts } = providerHost

const now = Date.parse("2026-09-30T12:00:00Z")

// ChatGPT's usage API names windows by position. A Pro plan can report a
// single weekly window and no five-hour one; credits ride alongside.
const weeklyOnly = parseChatGptUsage(
  JSON.stringify({
    plan_type: "pro",
    rate_limit: {
      primary_window: {
        used_percent: 23,
        limit_window_seconds: 604_800,
        reset_after_seconds: 3_600,
        reset_at: 1_791_189_980,
      },
      secondary_window: null,
    },
    additional_rate_limits: null,
    code_review_rate_limit: null,
    credits: { has_credits: true, unlimited: false, balance: "62494.05" },
  }),
  now
)
assert.deepEqual(weeklyOnly, {
  status: "ok",
  plan: "pro",
  windows: [
    { usedPercent: 23, windowMinutes: 10_080, resetsAt: 1_791_189_980_000 },
  ],
  balances: [{ label: "Credits", remaining: 62_494.05, unit: "credits", prepaid: true }],
})

const twoWindows = parseChatGptUsage(
  JSON.stringify({
    rate_limit: {
      primary_window: { used_percent: 15, limit_window_seconds: 604_800, reset_after_seconds: 60 },
      secondary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_after_seconds: 30 },
    },
    additional_rate_limits: [
      {
        limit_name: "GPT-6 Astra",
        rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 604_800 } },
      },
    ],
    credits: { has_credits: true, unlimited: true, balance: "1" },
  }),
  now
)
assert.deepEqual(
  twoWindows.windows.map((window) => [window.windowMinutes, window.usedPercent, window.scope]),
  [
    [300, 40, undefined],
    [10_080, 15, undefined],
    [10_080, 5, "GPT-6 Astra"],
  ],
  "windows sort by length, a scoped cap after the general one"
)
assert.equal(twoWindows.windows[0]?.resetsAt, now + 30_000)
assert.equal(twoWindows.balances, undefined, "unlimited credits are not a balance")

const fiveHour: UsageWindow = { usedPercent: 40, windowMinutes: 300, resetsAt: 1 }
const week: UsageWindow = { usedPercent: 96, windowMinutes: 10_080, resetsAt: 2 }
assert.equal(bindingWindow([fiveHour, week]), week, "the most spent window binds")
assert.equal(bindingWindow([]), null)

// Claude: one field per window, null when a plan has no such cap; extra
// usage is reported in cents.
const claude = parseClaudeUsage(
  JSON.stringify({
    five_hour: { utilization: 42, resets_at: "2026-09-30T14:13:00Z" },
    seven_day: { utilization: 18, resets_at: "2026-10-03T16:32:00Z" },
    seven_day_opus: { utilization: 81, resets_at: "2026-10-03T16:32:00Z" },
    seven_day_sonnet: null,
    extra_usage: { is_enabled: true, monthly_limit: 5_000, used_credits: 1_240, utilization: 24.8 },
  })
)
assert.deepEqual(
  claude.windows.map((window) => [usageLabel(window), window.usedPercent]),
  [["300", 42], ["10080", 18], ["10080:Opus", 81]]
)
assert.equal(claude.windows[0]?.resetsAt, Date.parse("2026-09-30T14:13:00Z"))
assert.deepEqual(claude.balances, [
  { label: "Extra usage", remaining: 37.6, total: 50, unit: "usd" },
])
assert.equal(
  parseClaudeUsage(JSON.stringify({ extra_usage: { is_enabled: false } })).balances,
  undefined
)

// Claude 0.3.335's `/usage` adds `utilization_precise`, the share to a tenth: used for room where it's below the limit,
// never to say a window is spent, which only `utilization` does.
assert.deepEqual(
  parseClaudeUsage(
    JSON.stringify({
      five_hour: { utilization: 90, utilization_precise: 90.6, resets_at: null },
      seven_day: { utilization: 100, utilization_precise: 99.8, resets_at: null },
      seven_day_opus: { utilization: 40, utilization_precise: null, resets_at: null },
    })
  ).windows.map((window) => window.usedPercent),
  [90.6, 100, 40]
)

// A model's weekly cap reported only in `limits` (the live API on
// 2026-10-13: "Fable", with the per-model fields null); one that has its own
// field is not read twice, and the session and weekly entries add nothing.
const scoped = parseClaudeUsage(
  JSON.stringify({
    five_hour: { utilization: 94, resets_at: "2026-10-13T10:20:00.429087+00:00" },
    seven_day: { utilization: 32, resets_at: "2026-10-13T21:00:00.429116+00:00" },
    seven_day_opus: { utilization: 81, resets_at: "2026-10-13T21:00:00Z" },
    seven_day_sonnet: null,
    limits: [
      { kind: "session", group: "session", percent: 94, resets_at: "2026-10-13T10:20:00.429087+00:00", scope: null },
      { kind: "weekly_all", group: "weekly", percent: 32, resets_at: "2026-10-13T21:00:00.429116+00:00", scope: null },
      { kind: "weekly_scoped", group: "weekly", percent: 9, resets_at: "2026-10-13T21:00:00.429370+00:00", scope: { model: { id: null, display_name: "Fable" }, surface: null } },
      { kind: "weekly_scoped", group: "weekly", percent: 81, resets_at: "2026-10-13T21:00:00Z", scope: { model: { id: null, display_name: "Opus" }, surface: null } },
      { kind: "weekly_scoped", group: "weekly", percent: 5, resets_at: null, scope: { model: null, surface: "chat" } },
    ],
  })
)
assert.deepEqual(
  scoped.windows.map((window) => [usageLabel(window), window.usedPercent]),
  [["300", 94], ["10080", 32], ["10080:Opus", 81], ["10080:Fable", 9]]
)
assert.equal(scoped.windows[3]?.resetsAt, Date.parse("2026-10-13T21:00:00.429370+00:00"))
assert.deepEqual(parseClaudeUsage(JSON.stringify({ limits: "unexpected" })).windows, [])

// Cursor: Connect JSON with int64 strings; money in cents.
const cursorPeriod = parseCursorPeriodUsage(
  JSON.stringify({
    billingCycleStart: "1788863914000",
    billingCycleEnd: "1791455914000",
    planUsage: { remaining: 1_260, limit: 2_000, totalPercentUsed: 37 },
    spendLimitUsage: { pooledLimit: "2000", pooledUsed: 0, pooledRemaining: "2000", limitType: "team" },
  })
)
assert.deepEqual(cursorPeriod, {
  window: { usedPercent: 37, windowMinutes: 43_200, resetsAt: 1_791_455_914_000 },
  onDemand: { label: "On-demand", remaining: 20, total: 20, unit: "usd" },
})
assert.equal(parseCursorPlan(JSON.stringify({ planInfo: { planName: "Team" } })), "Team")
assert.deepEqual(
  parseCursorGrants(
    JSON.stringify({
      activeGrants: [
        { totalCents: "500000", remainingCents: "373031", expiresAtMs: String(now + 1), grantType: "promo" },
        { totalCents: "1000", remainingCents: "1000", expiresAtMs: String(now - 1), grantType: "promo" },
      ],
    }),
    now
  ),
  { label: "Promotional credit", remaining: 3_730.31, total: 5_000, unit: "usd" },
  "expired grants are not spendable"
)

// Grok: one credit percentage over the current period.
assert.deepEqual(
  parseGrokBilling({
    config: {
      creditUsagePercent: 2,
      currentPeriod: {
        type: "USAGE_PERIOD_TYPE_WEEKLY",
        start: "2026-09-25T03:43:58.836813+00:00",
        end: "2026-10-02T03:43:58.836813+00:00",
      },
      onDemandCap: { val: 0 },
    },
    subscription_tier: "X Premium+",
  }),
  {
    status: "ok",
    windows: [
      { usedPercent: 2, windowMinutes: 10_080, resetsAt: Date.parse("2026-10-02T03:43:58.836Z") },
    ],
    plan: "X Premium+",
  }
)
const grokSecrets = { key: "grok-key-fixture", refresh_token: "grok-refresh-fixture" }
const grokAccounts = parseGrokAccounts(
  JSON.stringify({
    "https://auth.x.ai::client": { ...grokSecrets, email: "grok@example.com", user_id: "user-fixture" },
  }),
  "/fixture/.grok/auth.json"
)
assert.deepEqual(grokAccounts, [
  {
    harness: "grok",
    name: "default",
    email: "grok@example.com",
    identity: "xai:user-fixture:",
    portableIdentity: portableIdentity("grok", "user-fixture", null),
    dir: "/fixture/.grok/auth.json",
    active: true,
    source: "cli",
  },
])
const teamOnly = parseGrokAccounts(JSON.stringify({ issuer: { email: "team@example.com", team_id: "group" } }), "/fixture")[0]!
assert.equal(finLogin(teamOnly), undefined, "a team cannot identify the person")
const multiple = parseGrokAccounts(JSON.stringify({ first: { email: "a@example.com", user_id: "a" }, second: { email: "b@example.com", user_id: "b" } }), "/fixture")
assert.equal(finLogin(multiple[0]!), undefined, "an ambiguous login cannot travel")
const grokChoice = finLogin(grokAccounts[0]!)!
assert.match(grokChoice, /^login:[a-f0-9]{64}$/)
assert.equal(finLoginName(grokAccounts, grokChoice), "default")
assert.equal(finLoginName([...grokAccounts, ...grokAccounts], grokChoice), undefined)
for (const source of ["adc", "/Users/someone/config/credentials.json"]) {
  const platform: HarnessAccount = {
    harness: "antigravity", name: "project", label: "Project", active: true, dir: "",
    kind: "agent-platform", identity: "agent-platform:project:region:" + source,
  }
  assert.equal(finLogin(platform), undefined, "a project and its credential source never name a portable login")
  assert.equal(savedFinLogin("login:" + platform.identity), "login:", "a legacy identity cannot travel to the destination")
  const wire = placeHarnesses({
    harnesses: ["antigravity"], updates: {}, profiles: [], signsIn: false,
    accounts: { providers: [{ provider: "antigravity", label: "Antigravity", mode: "selectable", loginCommand: "" }], accounts: [platform] },
  })
  assert.deepEqual(wire.harnesses[0]?.accounts, [{ name: "project", label: "Project", active: true }])
}
for (const secret of Object.values(grokSecrets))
  assert.equal(JSON.stringify(grokAccounts).includes(secret), false)

// Devin: remaining percentages, unix-second resets, overage in micro-dollars.
const devinToml = [
  'windsurf_api_key = "devin-key-fixture"',
  'api_server_url = "https://server.example.com"',
  'devin_api_url = "https://api.example.com"',
].join("\n")
assert.equal(devinCredential(devinToml, "windsurf_api_key"), "devin-key-fixture")
assert.equal(devinCredential(devinToml, "api_server_url"), "https://server.example.com")
assert.equal(devinCredential(devinToml, "missing"), undefined)
const devin = parseDevinStatus(
  JSON.stringify({
    userStatus: {
      email: "devin@example.com",
      planStatus: {
        dailyQuotaRemainingPercent: 36,
        weeklyQuotaRemainingPercent: 82,
        overageBalanceMicros: "39495900",
        dailyQuotaResetAtUnix: "1790841600",
        weeklyQuotaResetAtUnix: "1791100800",
        planInfo: { planName: "Teams" },
      },
    },
  })
)
assert.deepEqual(devin, {
  email: "devin@example.com",
  usage: {
    status: "ok",
    windows: [
      { usedPercent: 64, windowMinutes: 1_440, resetsAt: 1_790_841_600_000 },
      { usedPercent: 18, windowMinutes: 10_080, resetsAt: 1_791_100_800_000 },
    ],
    plan: "Teams",
    balances: [{ label: "Extra usage", remaining: 39.4959, unit: "usd" }],
  },
})
assert.deepEqual(
  parseDevinStatus(
    JSON.stringify({
      userStatus: {
        planStatus: {
          dailyQuotaRemainingPercent: 100,
          weeklyQuotaRemainingPercent: 100,
          planInfo: { hideWeeklyQuota: true },
        },
      },
    })
  ).usage.windows.map((window) => window.windowMinutes),
  [1_440],
  "a hidden weekly quota is not shown"
)

// A turn ending drops a harness's cached readings, at most every twenty seconds.
assert.equal(accounts.usage.spent("codex"), true)
assert.equal(accounts.usage.spent("codex"), false)
assert.equal(accounts.usage.spent("not-a-provider"), false)

// A turn that ends inside the throttle is read when it ends, once for however many came between: the last turn of a
// run moves the meter, not the next run's first.
{
  let later = 0
  const trailing = () => { later += 1 }
  // The clock and timers are the test's: on a loaded machine a real 40 ms throttle passes between two lines.
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-29T12:00:00Z") })
  try {
    assert.equal(accounts.usage.spent("cursor", 20_000, trailing), true)
    for (let turn = 0; turn < 5; turn += 1) {
      mock.timers.tick(1_000)
      assert.equal(accounts.usage.spent("cursor", 20_000, trailing), false)
    }
    mock.timers.tick(15_000)
    assert.equal(later, 1, "the turns inside the throttle are read once as it ends")
    assert.equal(accounts.usage.spent("cursor", 20_000, trailing), false, "and that read starts the next throttle")
    mock.timers.tick(20_000)
    assert.equal(later, 2)
    mock.timers.tick(60_000)
    assert.equal(later, 2, "with no turn since, nothing more")
  } finally {
    mock.timers.reset()
  }
  // A throttle's timer that fires a millisecond before `Date.now()` says the throttle ended (#1339, which Node's real
  // timers do about 1 time in 100): the turn inside it is still read, once, when the last millisecond has passed. The
  // clock is the test's and the timers are caught here, so the early fire happens every run.
  {
    const start = Date.parse("2030-01-01T00:00:00Z")
    const timers: { run: () => void, ms: number }[] = []
    const realSetTimeout = globalThis.setTimeout
    // SAFETY: a stand-in that keeps what the throttle asks to run; the code under test only reads `unref` off it.
    globalThis.setTimeout = ((run: () => void, ms: number) => { timers.push({ run, ms }); return { unref() {} } }) as never
    mock.timers.enable({ apis: ["Date"], now: start })
    try {
      let early = 0
      assert.equal(accounts.usage.spent("cursor", 40, () => { early += 1 }), true)
      mock.timers.setTime(start + 10)
      assert.equal(accounts.usage.spent("cursor", 40, () => { early += 1 }), false, "a turn inside the throttle waits")
      assert.deepEqual(timers.map((timer) => timer.ms), [30], "for the rest of the throttle")
      mock.timers.setTime(start + 39)
      timers.shift()!.run()
      assert.equal(early, 0, "a timer that fires a millisecond early reads nothing yet")
      assert.deepEqual(timers.map((timer) => timer.ms), [1], "and waits out the millisecond left")
      mock.timers.setTime(start + 40)
      timers.shift()!.run()
      assert.equal(early, 1, "then the turn is read, once")
      assert.equal(timers.length, 0, "with nothing more to wait for")
    } finally {
      mock.timers.reset()
      globalThis.setTimeout = realSetTimeout
    }
  }
  // On real timers, which can fire a millisecond before `Date.now()` says the throttle ended (#1339): every use inside
  // the throttle is still read, once, however early its timer fires.
  let read = 0
  for (let run = 0; run < 60; run += 1) {
    const before = read
    // Both uses happen together even if the process is descheduled between calls.
    // Restore the real clock before the trailing timer can fire.
    const login = `timing-${run}`
    mock.timers.enable({ apis: ["Date"], now: Date.now() })
    try {
      assert.equal(accounts.usage.spent("grok", 5, undefined, login), true)
      assert.equal(accounts.usage.spent("grok", 5, () => { read += 1 }, login), false)
    } finally {
      mock.timers.reset()
    }
    for (const deadline = performance.now() + 1_000; read === before; await new Promise((resolve) => setTimeout(resolve, 1)))
      assert.ok(performance.now() < deadline, `run ${run}: the use inside the throttle was read when it ended`)
  }
  assert.equal(read, 60, "each run's trailing read, once")
  const ended: unknown[] = []
  let allowed = false
  const watch = spendWatch(() => "codex", (_harness, _throttle, read) => { if (!allowed) read?.(); return allowed }, undefined, (event) => ended.push(event))
  watch({ type: "live-batch", batch: { id: "t", revision: 1, updates: [], sessionChanges: { status: "running" } } })
  assert.equal(watch({ type: "live-batch", batch: { id: "t", revision: 2, updates: [], sessionChanges: { status: "ready" } } }), undefined)
  assert.deepEqual(ended, [{ type: "account-usage-spent", harness: "codex" }], "a throttled turn's read is said when it comes")
  allowed = true
}

function usageLabel(window: UsageWindow): string {
  return window.scope ? `${window.windowMinutes}:${window.scope}` : String(window.windowMinutes)
}

const jwtHeader = Buffer.from(JSON.stringify({ alg: "none" })).toString(
  "base64url"
)
const jwtPayload = Buffer.from(
  JSON.stringify({
    "https://api.openai.com/profile": { email: "fixture@example.com" },
    "https://api.openai.com/auth": { chatgpt_account_id: "account-fixture" },
  })
).toString("base64url")
const accessToken = `${jwtHeader}.${jwtPayload}.fixture-signature`
const secrets = {
  accessToken,
  refreshToken: "refresh-secret-fixture",
  apiKey: "api-secret-fixture",
}
const discovered = parseOpenCodeAccounts(
  JSON.stringify({
    openai: {
      type: "oauth",
      access: secrets.accessToken,
      refresh: secrets.refreshToken,
      expires: 9_999_999_999_999,
      accountId: "stored-account-fallback",
    },
    anthropic: { type: "api", key: secrets.apiKey },
  }),
  "/fixture/opencode/auth.json"
)

assert.deepEqual(discovered, [
  {
    harness: "opencode",
    name: "openai",
    providerId: "openai",
    authType: "oauth",
    email: "fixture@example.com",
    accountId: "account-fixture",
    identity: "openai:account-fixture",
    dir: "/fixture/opencode/auth.json",
    active: true,
    source: "model-provider",
  },
  {
    harness: "opencode",
    name: "anthropic",
    providerId: "anthropic",
    authType: "api",
    dir: "/fixture/opencode/auth.json",
    active: true,
    source: "model-provider",
  },
])
const serialized = JSON.stringify(discovered)
for (const secret of Object.values(secrets)) {
  assert.equal(serialized.includes(secret), false)
}
for (const secretField of ["access", "refresh", "key", "token", "expires"]) {
  assert.equal(serialized.includes(`"${secretField}"`), false)
}
assert.equal(serialized.includes("stored-account-fallback"), false)

const openCodeCatalog = normalizeOpenCodeModels([
  { providerID: "openai", id: "gpt-5.4", name: "GPT-5.4" },
  {
    providerID: "opencode",
    id: "x-preview-f-free",
    name: "Ox Alpha Free (Unlimited)",
  },
])
assert.equal(openCodeCatalog.defaultModel, undefined)
assert.deepEqual(openCodeCatalog.models.map((model) => model.id), [
  "openai/gpt-5.4",
  "opencode/x-preview-f-free",
])

const childEnv = await accounts.env("opencode", {
  PATH: "/fixture/bin",
  MAKO_CUA_SOCKET: "/fixture/cua.sock",
  MAKO_DATA_ROOT: "/fixture/Application Support/mako",
  MAKO_WEB_SOCKET: "/fixture/mako-host/host.sock",
  MAKO_HOST_EXECUTABLE: "/fixture/Mako.app/Contents/MacOS/Mako",
  MAKO_AGENT_VIEWS: "1",
  MAKO_PROFILE: "dev",
})
assert.equal(childEnv.PATH, "/fixture/bin")
assert.equal(childEnv.MAKO_CUA_SOCKET, undefined)
// The host's own launch variables stay with the host: an agent that runs
// `npm run dev` from a provider process must start or attach to the dev
// profile, not the host that spawned it.
for (const key of ["MAKO_DATA_ROOT", "MAKO_WEB_SOCKET", "MAKO_HOST_EXECUTABLE", "MAKO_AGENT_VIEWS", "MAKO_PROFILE"])
  assert.equal(childEnv[key], undefined, `${key} leaked into a provider process`)

// Observed providers keep their own single login and inherit ordinary
// process values while Mako runtime secrets stay isolated.
const cursorEnv = await accounts.env("cursor", {
  PATH: "/fixture/bin",
  CURSOR_API_KEY: "provider-owned-fixture",
  MAKO_CUA_SOCKET: "/fixture/cua.sock",
})
assert.deepEqual(cursorEnv, {
  PATH: "/fixture/bin",
  CURSOR_API_KEY: "provider-owned-fixture",
})
assert.deepEqual((await accounts.launch("cursor", { PATH: "/fixture/bin" }, { trackCredential: false })).account, { name: "default" })

// Codex answers for itself through its app-server.
{
  const read = parseCodexRateLimits({
    rateLimits: { limitId: "codex", primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1 } },
    rateLimitsByLimitId: {
      codex: {
        limitId: "codex",
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_900_000_000 },
        secondary: { usedPercent: 64, windowDurationMins: 10_080, resetsAt: 1_900_300_000 },
        credits: { hasCredits: true, unlimited: false, balance: "120.5" },
        planType: "pro",
      },
      spark: {
        limitId: "spark", limitName: "Spark",
        primary: { usedPercent: 3, windowDurationMins: 10_080, resetsAt: null },
      },
    },
    rateLimitResetCredits: {
      availableCount: 2,
      credits: [
        { id: "RateLimitResetCredit_later", resetType: "codexRateLimits", status: "available", expiresAt: 1_901_000_000, title: "Full reset", description: "One free rate limit reset." },
        { id: "RateLimitResetCredit_soon", resetType: "codexRateLimits", status: "available", expiresAt: 1_900_500_000, title: "Full reset" },
        { id: "RateLimitResetCredit_spent", resetType: "codexRateLimits", status: "redeemed", expiresAt: 1_800_000_000 },
      ],
    },
  })
  assert.deepEqual(read, {
    status: "ok",
    plan: "pro",
    windows: [
      { usedPercent: 12, windowMinutes: 300, resetsAt: 1_900_000_000_000 },
      { usedPercent: 64, windowMinutes: 10_080, resetsAt: 1_900_300_000_000 },
      { usedPercent: 3, windowMinutes: 10_080, resetsAt: null, scope: "Spark" },
    ],
    balances: [{ label: "Credits", remaining: 120.5, unit: "credits", prepaid: true }],
    resetCredits: {
      available: 2,
      expiresAt: 1_900_500_000_000,
      options: [{ id: "RateLimitResetCredit_soon", kind: "full", label: "Full reset", available: 2, expiresAt: 1_900_500_000_000 }],
    },
  }, "the general limit comes from its own id, a model's cap is scoped, credits are prepaid, and a kind spends its soonest-expiring credit")
  assert.deepEqual(resetCreditRequest("attempt-1"), { idempotencyKey: "attempt-1" }, "no credit named: Codex spends its next")
  assert.deepEqual(resetCreditRequest("attempt-1", "RateLimitResetCredit_soon"), { idempotencyKey: "attempt-1", creditId: "RateLimitResetCredit_soon" })
  assert.equal(parseCodexRateLimits({ rateLimits: "nope" }).status, "error")
  assert.deepEqual(codexUpdatedWindows({ rateLimits: { limitId: "codex", primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_900_000_000 } } }),
    [{ usedPercent: 40, windowMinutes: 300, resetsAt: 1_900_000_000_000 }])
  assert.deepEqual(codexUpdatedWindows({}), [])
  assert.equal(parseResetOutcome({ outcome: "nothingToReset" }), "nothing-to-reset")
  assert.equal(parseResetOutcome({ outcome: "alreadyRedeemed" }), "already-used")
  assert.equal(parseResetOutcome({ outcome: "somethingNew" }), null)
}

// Claude's streamed limits land on the windows its usage reading draws.
assert.deepEqual(claudeRateLimitWindow({ status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.815, resetsAt: 1_900_000_000 }),
  { usedPercent: 81.5, windowMinutes: 10_080, resetsAt: 1_900_000_000_000, scope: "Opus" })
assert.equal(claudeRateLimitWindow({ status: "allowed", rateLimitType: "overage", utilization: 0.5 }), null)
assert.equal(claudeRateLimitWindow({ status: "allowed", rateLimitType: "five_hour" }), null)
// Past its five-hour window on extra usage: the window is spent and the account is billing extra, whatever fraction the event gave.
assert.deepEqual(claudeRateLimitWindow({ status: "allowed_warning", rateLimitType: "five_hour", isUsingOverage: true, resetsAt: 1_900_000_000 }),
  { usedPercent: 100, windowMinutes: 300, resetsAt: 1_900_000_000_000, overage: true })

// A reading stops being true at its soonest reset; a live update amends only the windows it names.
{
  const now = 1_000_000
  const reading: AccountUsage = {
    status: "ok",
    windows: [
      { usedPercent: 90, windowMinutes: 300, resetsAt: now + 60_000 },
      { usedPercent: 40, windowMinutes: 10_080, resetsAt: now + 600_000 },
      { usedPercent: 10, windowMinutes: 10_080, resetsAt: now - 1, scope: "Opus" },
    ],
  }
  assert.equal(nextReset(reading, now), now + 60_000)
  assert.equal(hasReset(reading, now), true)
  assert.equal(hasReset({ status: "ok", windows: [] }, now), false)
  const merged = mergeWindows(reading, [{ usedPercent: 95, windowMinutes: 300, resetsAt: now + 60_000 }], now)
  assert.deepEqual(merged?.status === "ok" && merged.windows.map((window) => window.usedPercent), [95, 40, 10])
  assert.equal(mergeWindows({ status: "stale-token" }, [{ usedPercent: 5, windowMinutes: 300, resetsAt: null }], now), undefined,
    "a lone window never stands in for a whole reading")
}

// The cache: shared reads, expiry at a reset, the last good reading through a failure, a new login, a live amendment.
{
  const grok = providerHost.accountCapabilities.get("grok")
  assert.ok(grok)
  let calls = 0
  let credential = "first-credential"
  const revision = mock.method(grok, "credentialRevision", async () => credential)
  let next: () => AccountUsage = () => ({ status: "ok", windows: [] })
  const read = mock.method(grok, "accountUsage", async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 5))
    return next()
  })
  let identity = "first@example.com"
  const lists = providerHost.accountCapabilities.list().map((capability) =>
    mock.method(capability, "listAccounts", async () => capability === grok
      ? [{ harness: "grok", name: "default", email: identity, dir: "", active: true, source: "cli" as const }]
      : []))
  try {
    const soon = Date.now() + 80
    next = () => ({ status: "ok", windows: [{ usedPercent: 97, windowMinutes: 1_440, resetsAt: soon }] })
    const [a, b] = await Promise.all([accounts.usage.read("grok", "default"), accounts.usage.read("grok", "default")])
    assert.equal(calls, 1, "readers asking at once share one request")
    assert.equal(a, b)
    assert.ok(a.status === "ok" && a.readAt !== undefined, "a good reading carries when it was taken")
    await accounts.usage.read("grok", "default")
    assert.equal(calls, 1, "a fresh reading is served from the cache")
    await new Promise((resolve) => setTimeout(resolve, 100))
    next = () => ({ status: "error", detail: "HTTP 429" })
    const kept = await accounts.usage.read("grok", "default")
    assert.equal(calls, 2, "a window that reset makes the reading expire")
    assert.equal(kept.status, "error", "a reading whose window reset is not kept through a failure")

    next = () => ({ status: "ok", windows: [{ usedPercent: 30, windowMinutes: 1_440, resetsAt: Date.now() + 3_600_000 }] })
    accounts.usage.spent("grok", 0)
    const good = await accounts.usage.read("grok", "default")
    next = () => ({ status: "error", detail: "HTTP 429" })
    accounts.usage.spent("grok", 0)
    assert.equal(await accounts.usage.read("grok", "default"), good, "a failed refresh keeps the last good reading")

    await accounts.list()
    identity = "second@example.com"
    await accounts.list()
    next = () => ({ status: "ok", windows: [{ usedPercent: 1, windowMinutes: 1_440, resetsAt: Date.now() + 3_600_000 }] })
    const fresh = await accounts.usage.read("grok", "default")
    assert.ok(fresh.status === "ok" && fresh.windows[0]?.usedPercent === 1, "a different login under the same name reads afresh")

    const heard: AccountUsage[] = []
    const stop = accounts.usage.onChange((harness, name, usage) => { if (harness === "grok" && name === "default") heard.push(usage) })
    const before = calls
    accounts.usage.observe("grok", "default", (previous) => mergeWindows(previous, [{ usedPercent: 55, windowMinutes: 1_440, resetsAt: Date.now() + 3_600_000 }], Date.now()))
    stop()
    assert.equal(calls, before, "a live reading needs no request")
    const amended = await accounts.usage.read("grok", "default")
    assert.ok(amended.status === "ok" && amended.windows[0]?.usedPercent === 55)
    assert.equal(heard[0], amended, "listeners hear the amended reading")
    credential = "rotated-credential"
    next = () => ({ status: "error", detail: "HTTP 429" })
    const rotated = await accounts.usage.read("grok", "default")
    assert.equal(rotated.status, "error", "same-email credential rotation cannot reuse the previous login's last-good usage")
    assert.equal(calls, before + 1, "credential revision invalidates a fresh usage cache without listing accounts")
  } finally {
    revision.mock.restore()
    read.mock.restore()
    for (const list of lists) list.mock.restore()
  }
}

// A rotation during an endpoint request cannot overwrite a newer login's cache.
{
  const capability = providerHost.accountCapabilities.get("grok")!
  let current = "inflight-old"
  const revision = mock.method(capability, "credentialRevision", async () => current)
  const entered = Promise.withResolvers<void>()
  const obsolete = Promise.withResolvers<AccountUsage>()
  let calls = 0
  const read = mock.method(capability, "accountUsage", async () => {
    calls++
    if (calls === 1) { entered.resolve(); return obsolete.promise }
    return { status: "ok" as const, windows: [{ usedPercent: 12, windowMinutes: 60, resetsAt: Date.now() + 60_000 }] }
  })
  try {
    const old = accounts.usage.read("grok", "default")
    await entered.promise
    current = "inflight-new"
    const latest = await accounts.usage.read("grok", "default")
    obsolete.resolve({ status: "error", detail: "Obsolete request failed" })
    assert.equal((await old).status, "error", "an obsolete response cannot borrow a different login's good usage")
    assert.equal(await accounts.usage.read("grok", "default"), latest, "an obsolete response cannot invalidate the newer revision")
    assert.equal(calls, 2)
  } finally { read.mock.restore(); revision.mock.restore() }
}

// At a plan limit: another account with room is offered, never taken; a harness with one account is never read for it.
{
  const now = Date.now()
  const window = (usedPercent: number): UsageWindow => ({ usedPercent, windowMinutes: 300, resetsAt: now + 3_600_000 })
  const ok = (usedPercent: number, windows = [window(usedPercent)]): AccountUsage => ({ status: "ok", windows })
  // The plan that ran out on 2026-11-05 had one account: its limit is said before it, with nothing to switch to.
  const sole = limitOffer("codex", [{ name: "a", active: true, usage: ok(95) }], now)
  assert.equal(sole?.because, "near-limit", "one account, still warned")
  assert.equal(sole?.to, undefined, "with nothing to switch to")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(50) }], now), null, "one account with room says nothing")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(95) }], now, true), null, "and a refusal is the limit's notice's to say")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(50) }, { name: "b", usage: ok(0) }], now), null, "room left, no offer")
  assert.deepEqual(limitOffer("codex", [{ name: "a", email: "a@x", active: true, usage: ok(95) }, { name: "b", usage: ok(80) }, { name: "c", email: "c@x", usage: ok(12) }], now), {
    harness: "codex", because: "near-limit", from: { name: "a", email: "a@x", window: window(95) }, to: { name: "c", email: "c@x", window: window(12) },
  })
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(95) }, { name: "b", usage: ok(75) }], now)?.to, undefined, "an account nearly as spent is no way out")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(95) }, { name: "b", usage: { status: "error" } }], now)?.to, undefined, "an unread account may be as spent")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(10) }, { name: "b", usage: ok(5) }], now, true)?.because, "refused", "a refused turn offers whatever the reading says")
  assert.equal(limitOffer("codex", [{ name: "a", active: true, usage: ok(95, [{ ...window(95), resetsAt: now - 1 }]) }, { name: "b", usage: ok(5) }], now), null, "a window past its reset has emptied")
  // Claude billing extra usage past a spent window: the offer says so, and names the account with room.
  const extra = limitOffer("claude", [{ name: "personal", active: true, usage: ok(100, [{ ...window(100), overage: true }]) }, { name: "work", usage: ok(20) }], now)
  assert.equal(extra?.because, "overage", "an account on extra usage offers the one with room")
  assert.equal(extra?.to?.name, "work")

  const capability = providerHost.accountCapabilities.get("devin")!
  const listed: HarnessAccount[] = [{ harness: "devin", name: "default", dir: "", active: true, source: "cli" }]
  const list = mock.method(capability, "listAccounts", async () => listed)
  const reads: string[] = []
  const percent = new Map([["default", 96], ["spare", 8]])
  const read = mock.method(capability, "accountUsage", async (name: string) => { reads.push(name); return ok(percent.get(name) ?? 0) })
  try {
    percent.set("default", 50)
    assert.equal(await accounts.limitOffer("devin"), null, "one account with room: nothing said")
    assert.deepEqual(reads, ["default"], "one account: read for a warning")
    assert.equal(await accounts.limitOffer("devin"), null)
    assert.deepEqual(reads, ["default"], "and at most every ten minutes, whatever turns end")
    percent.set("default", 96)
    accounts.usage.forget("devin", "default")
    reads.length = 0
    listed.push({ harness: "devin", name: "spare", dir: "", active: false, source: "mako", email: "spare@x" })
    const offer = await accounts.limitOffer("devin")
    assert.equal(offer?.to?.name, "spare")
    assert.equal(offer?.from.window?.usedPercent, 96)
    assert.equal(await accounts.limitOffer("devin"), null, "an offer near a limit comes once an hour")
    percent.set("default", 20)
    accounts.usage.forget("devin", "default")
    assert.equal((await accounts.limitOffer("devin", true))?.because, "refused", "a refused turn always asks")
    assert.match(await accounts.switchSuggestion("devin") ?? "throttled", /throttled/)
  } finally {
    list.mock.restore()
    read.mock.restore()
    accounts.usage.forget("devin", "default")
    accounts.usage.forget("devin", "spare")
  }

  // A warning with nothing to offer comes once per limit window: not hourly, and not again from a host rebuilt.
  {
    let at = Date.now()
    const clockOn = mock.method(Date, "now", () => at)
    const home = mkdtempSync(join(tmpdir(), "mako-warned-"))
    const host = () => new HarnessAccounts(providerHost.accountCapabilities, new AccountRoot(home))
    const warning = host()
    const sole = mock.method(capability, "listAccounts", async () => [{ harness: "devin", name: "default", dir: "", active: true, source: "cli" }] satisfies HarnessAccount[])
    let reset = at + 24 * 3_600_000
    const usage = mock.method(capability, "accountUsage", async () => ok(96, [{ usedPercent: 96, windowMinutes: 300, resetsAt: reset }]))
    try {
      const first = await warning.limitOffer("devin")
      assert.ok(first && !first.to, "warned, with nothing to offer")
      assert.ok(readFileSync(warning.root.warned("devin"), "utf8"), "kept where another host reads it")
      at += 61 * 60_000
      warning.usage.forget("devin", "default")
      assert.equal(await warning.limitOffer("devin"), null, "the same 96% and the same reset an hour on: nothing new")
      assert.equal(await host().limitOffer("devin"), null, "nor from a host rebuilt")
      at += 2 * 3_600_000
      reset += 90_000
      warning.usage.forget("devin", "default")
      assert.equal(await warning.limitOffer("devin"), null, "a reset that drifts between reads is the same window")
      at = reset + 3_600_000
      reset = at + 24 * 3_600_000
      warning.usage.forget("devin", "default")
      assert.ok(await warning.limitOffer("devin"), "the next window is news")
    } finally {
      usage.mock.restore()
      sole.mock.restore()
      clockOn.mock.restore()
      rmSync(home, { recursive: true, force: true })
    }
  }
}

// Limits spent where Mako can't see: a background read reuses a fresh reading, keeps the shown one through a failure, and tells only of a change.
{
  const capability = providerHost.accountCapabilities.get("claude")!
  assert.ok(capability.usedElsewhere, "Claude's limits are spent on the web too")
  const told: number[] = []
  const stop = accounts.usage.onChange((harness, _name, usage) => { if (harness === "claude" && usage.status === "ok") told.push(usage.windows[0]?.usedPercent ?? -1) })
  const revision = mock.method(capability, "credentialRevision", async () => "fixture")
  let calls = 0
  let next: AccountUsage = { status: "ok", windows: [{ usedPercent: 30, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }] }
  const reader = async () => { calls++; return next }
  try {
    accounts.usage.forget("claude", "default")
    assert.equal((await accounts.usage.readElsewhere("claude", "default", reader)).status, "ok")
    assert.deepEqual(told, [30])
    await accounts.usage.readElsewhere("claude", "default", reader)
    assert.equal(calls, 1, "a fresh reading costs no request")
    accounts.usage.spent("claude", 0)
    next = { status: "error", detail: "HTTP 429" }
    assert.equal((await accounts.usage.readElsewhere("claude", "default", reader)).status, "error")
    assert.deepEqual(told, [30], "a failed background read tells no one and blanks nothing")
    const resetsAt = Date.now() + 3_600_000
    next = { status: "ok", windows: [{ usedPercent: 45, windowMinutes: 300, resetsAt }] }
    await accounts.usage.readElsewhere("claude", "default", reader)
    accounts.usage.spent("claude", 0)
    await accounts.usage.readElsewhere("claude", "default", reader)
    assert.deepEqual(told, [30, 45], "a moved reading is told once; the same reading again tells no one")
  } finally {
    stop()
    revision.mock.restore()
    accounts.usage.forget("claude", "default")
  }

  // The watch: each harness on its own interval, twice as long after each failure, up to an hour, only while a window listens.
  let tick: (() => void | Promise<void>) | undefined
  let needs: readonly JobDemand[] = []
  const jobs: Pick<HostJobs, "every"> = { every: (_name, _everyMs, run, options) => { tick = run; needs = options?.needs ?? []; return () => {} } }
  const failing = mock.method(capability.usedElsewhere!, "read", async () => ({ status: "error", detail: "HTTP 503" }))
  const clock = mock.method(Date, "now", () => 1_000_000)
  try {
    accounts.watchElsewhere(jobs, [new HostJobs().demand("a client is subscribed")])
    assert.deepEqual(needs.map((demand) => demand.name), ["a client is subscribed"])
    await tick!()
    assert.equal(failing.mock.callCount(), 1)
    clock.mock.mockImplementation(() => 1_000_000 + capability.usedElsewhere!.everyMs + 1)
    await tick!()
    assert.equal(failing.mock.callCount(), 1, "after a failure, waits twice the interval")
    clock.mock.mockImplementation(() => 1_000_000 + 2 * capability.usedElsewhere!.everyMs + 1)
    await tick!()
    assert.equal(failing.mock.callCount(), 2)
  } finally {
    clock.mock.restore()
    failing.mock.restore()
    accounts.usage.forget("claude", "default")
  }
}

// Codex's plan is spent from ChatGPT and its own CLI too: its definition declares the read elsewhere (one request to
// ChatGPT's usage endpoint), the contract reads it from there, and the watch reads Codex beside Claude. That read
// amends the full one: the reset credits only Codex's app-server reads stand, and the code review window it never
// shows stays out.
{
  const capability = providerHost.accountCapabilities.get("codex")!
  assert.ok(capability.usedElsewhere, "Codex declares its limits spent elsewhere")
  assert.equal(capability.usedElsewhere.everyMs, 5 * 60_000)
  assert.equal(providerHost.harnesses.get("codex")?.contract.limitsRead.state, "implemented", "the contract reads it from the definition")
  assert.equal(providerHost.harnesses.get("claude")?.contract.limitsRead.state, "implemented")
  assert.equal(providerHost.harnesses.get("antigravity")?.contract.limitsRead.state, "default")
  assert.match(JSON.stringify(providerHost.harnesses.get("antigravity")?.contract.limitsRead), /every 5 min: Each read of its limits starts agy/)
  assert.equal((await capability.usedElsewhere.read("key.00000000-0000-0000-0000-000000000000")).status, "unavailable", "an API key has no plan to read")

  const revision = mock.method(capability, "credentialRevision", async () => "fixture")
  const resetsAt = Date.now() + 3_600_000
  const full = mock.method(capability, "accountUsage", async () => ({ status: "ok", plan: "pro", windows: [{ usedPercent: 20, windowMinutes: 300, resetsAt }], resetCredits: { available: 2, expiresAt: resetsAt + 86_400_000 } }) satisfies AccountUsage)
  const cheaper = mock.method(capability.usedElsewhere, "read", async () => ({ status: "ok", plan: "pro", windows: [{ usedPercent: 35, windowMinutes: 300, resetsAt }] }) satisfies AccountUsage)
  try {
    accounts.usage.forget("codex", "default")
    await accounts.usage.read("codex", "default")
    accounts.usage.spent("codex", 0)
    const amended = await accounts.usage.readElsewhere("codex", "default", capability.usedElsewhere.read)
    assert.equal(amended.status === "ok" && amended.windows[0]?.usedPercent, 35, "the windows are the read elsewhere's")
    assert.deepEqual(amended.status === "ok" && amended.resetCredits, { available: 2, expiresAt: resetsAt + 86_400_000 }, "what it can't read stands")
  } finally {
    full.mock.restore()
    cheaper.mock.restore()
    revision.mock.restore()
    accounts.usage.forget("codex", "default")
  }

  let tick: (() => void | Promise<void>) | undefined
  const jobs: Pick<HostJobs, "every"> = { every: (_name, _everyMs, run) => { tick = run; return () => {} } }
  const asked: string[] = []
  const readers = ["claude", "codex"].map((harness) => {
    const elsewhere = providerHost.accountCapabilities.get(harness)!.usedElsewhere!
    return mock.method(elsewhere, "read", async () => { asked.push(harness); return { status: "error", detail: "HTTP 503" } })
  })
  try {
    accounts.watchElsewhere(jobs, [new HostJobs().demand("a client is subscribed")])
    await tick!()
    assert.deepEqual(asked.sort(), ["claude", "codex"], "one watch reads every harness that declares it, Codex too")
  } finally {
    for (const reader of readers) reader.mock.restore()
    accounts.usage.forget("claude", "default")
    accounts.usage.forget("codex", "default")
  }
  assert.equal(parseChatGptUsage(JSON.stringify({ rate_limit: null, code_review_rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 604_800 } } }), now).windows[0]?.scope, CODE_REVIEW_SCOPE)
}

// A usage surface shown in some window: one job for every window reads the accounts in use at once as the first look
// begins, then about each minute, a harness whose read is dear at its own pace and one with a cheaper reader through
// it, tells every window each read, and holds no timer once no window shows one, whether a window said so, hid, or
// went without a word.
{
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
  const even = mock.method(Math, "random", () => 0.5)
  const home = mkdtempSync(join(tmpdir(), "mako-usage-shown-"))
  const reads: string[] = []
  const reading = (): AccountUsage => ({ status: "ok", windows: [{ usedPercent: 10, windowMinutes: 10_080, resetsAt: Date.now() + 7 * 86_400_000 }] })
  const fake = (provider: string, extra: Pick<ProviderAccountCapability, "shownReads" | "usedElsewhere"> = {}): ProviderAccountCapability => ({
    provider, mode: "observed", label: provider, loginCommand: `${provider} login`,
    listAccounts: async (): Promise<HarnessAccount[]> => [
      { harness: provider, name: "default", dir: "", active: true, source: "cli" },
      { harness: provider, name: "other", dir: "", active: false, source: "mako" },
    ],
    accountEnv: async (_selection, base) => ({ ...base }),
    selectedAccount: () => ({ name: "default" }),
    credentialRevision: async () => "fixture",
    accountUsage: async (name) => { reads.push(`${provider}:${name}`); return reading() },
    ...extra,
  })
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  registry.register(fake("plain"))
  registry.register(fake("dear", { shownReads: { everyMs: 5 * 60_000, reason: "Each read starts it." } }))
  registry.register(fake("cheap", { usedElsewhere: { everyMs: 5 * 60_000, reason: "Spent on the web too.", read: async () => { reads.push("cheap:elsewhere"); return reading() } } }))
  const jobs = new HostJobs()
  const shown = jobs.demand("a usage surface is shown")
  const viewers = new UsageViewers(shown)
  const harnessAccounts = new HarnessAccounts(registry, new AccountRoot(home))
  const told: string[] = []
  harnessAccounts.usage.onChange((harness) => told.push(harness))
  const job = () => jobs.list().find((each) => each.name === "account-usage-shown")!
  // A minute of the clock, and the reads it starts let finish.
  const minute = async () => {
    mock.timers.tick(USAGE_SHOWN_MS)
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
  }
  const round = () => reads.splice(0).sort()
  // The clock as far as a look's first reads: the job's at-once turn, and the reads it starts let finish.
  const settle = async () => {
    mock.timers.tick(0)
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
  }
  let rounds = 0
  harnessAccounts.onShownRound(() => rounds++)
  try {
    harnessAccounts.watchShown(jobs, viewers, shown)
    assert.equal(job().paused, true, "nobody looks: no timer")
    await minute()
    assert.deepEqual(round(), [])

    viewers.set("web:desk", true)
    assert.equal(job().paused, false)
    await settle()
    assert.deepEqual(round(), ["cheap:elsewhere", "dear:default", "plain:default"], "as the look begins, the accounts in use and only they")
    assert.deepEqual(told.splice(0).sort(), ["cheap", "dear", "plain"], "every window hears each")
    assert.equal(rounds, 1, "the round is told once its reads are done")
    viewers.set("web:desk", true)
    viewers.set("web:browser", true)
    await settle()
    assert.deepEqual(round(), [], "another look while one holds reads nothing more")
    viewers.set("web:browser", false)
    await minute()
    assert.deepEqual(round(), ["cheap:elsewhere", "plain:default"], "a minute on, a dear read waits its pace")
    for (const at of [2, 3, 4]) {
      viewers.set("web:desk", true)
      await minute()
      assert.deepEqual(round(), ["cheap:elsewhere", "plain:default"], `minute ${at}: a dear read waits its pace`)
    }
    viewers.set("web:desk", true)
    await minute()
    assert.deepEqual(round(), ["cheap:elsewhere", "dear:default", "plain:default"], "five minutes after its last, the dear one too")

    viewers.set("web:desk", false)
    assert.equal(job().paused, true, "hidden or closed: the timer goes")
    await minute()
    await minute()
    assert.deepEqual(round(), [], "and nothing is read")

    viewers.set("web:browser", true)
    await settle()
    assert.deepEqual(round(), ["cheap:elsewhere", "plain:default"], "a look begun again reads at once, a dear one only past its pace")
    const before = rounds
    viewers.set("web:desk", true)
    viewers.set("web:desk", false)
    await minute()
    assert.equal(round().length > 0, true, "one window hiding leaves another's look")
    assert.equal(rounds > before, true)
    await minute()
    round()
    await minute()
    assert.deepEqual(round(), [], "a window gone without a word lapses within its lease")
    assert.equal(job().paused, true)
  } finally {
    jobs.stop()
    even.mock.restore()
    mock.timers.reset()
    rmSync(home, { recursive: true, force: true })
  }
}

// Another device's Settings › Usage, looking through the gateway: the host reads its accounts within a second of the
// word, not at the job's minute, and the account hears the fresh reading straight after the round, not at the half
// minute, so the screen's read 6 s after its word finds it. Each read takes 400 ms here.
{
  const LOOK = 2_000_000
  const home = mkdtempSync(join(tmpdir(), "mako-usage-looked-"))
  const reads: number[] = []
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  registry.register({
    provider: "plain", mode: "observed", label: "plain", loginCommand: "plain login",
    listAccounts: async (): Promise<HarnessAccount[]> => [{ harness: "plain", name: "default", dir: "", active: true, source: "cli" }],
    accountEnv: async (_selection, base) => ({ ...base }),
    selectedAccount: () => ({ name: "default" }),
    credentialRevision: async () => "fixture",
    accountUsage: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      reads.push(Date.now())
      return { status: "ok", windows: [{ usedPercent: 10, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }] }
    },
  })
  const jobs = new HostJobs()
  const shown = jobs.demand("a usage surface is shown")
  const viewers = new UsageViewers(shown)
  const harnessAccounts = new HarnessAccounts(registry, new AccountRoot(home))
  const sent: Array<{ at: number; readAt: number[] }> = []
  // An empty ledger's summary, read before the clock is mocked: the hours aren't what this holds.
  const summary = await usageSummary([], join(home, "user"), join(home, "home"), undefined, { now: LOOK, env: {} })
  const upload = new UsageDigestUpload({
    read: async () => summary,
    limits: () => harnessAccounts.usage.held(),
    destination: () => ({
      name: "Studio Mac", since: 0,
      send: async (digest) => { sent.push({ at: Date.now(), readAt: digest.limits.map((limit) => limit.readAt) }); return "sent" },
    }),
  })
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: LOOK })
  const even = mock.method(Math, "random", () => 0.5)
  digestFollowsReadings(upload, { onChange: (listener) => harnessAccounts.usage.onChange(listener), onShownRound: (listener) => harnessAccounts.onShownRound(listener) }, viewers)
  const flush = async () => { for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve)) }
  const step = async (ms: number) => {
    for (let at = 0; at < ms; at += 100) {
      mock.timers.tick(100)
      await flush()
    }
  }
  try {
    harnessAccounts.watchShown(jobs, viewers, shown)
    viewers.set("gateway:client:phone", true)
    await flush()
    await step(1_000)
    assert.equal(reads.length, 1, "read within a second of the phone's word")
    assert.ok(reads[0]! - LOOK <= 1_000, `read ${reads[0]! - LOOK} ms after the word`)
    assert.equal(sent.length, 1, "and the account told once, straight after")
    assert.deepEqual(sent[0]!.readAt, [reads[0]], "with the fresh reading")
    assert.ok(sent[0]!.at - reads[0]! <= 100, `sent ${sent[0]!.at - reads[0]!} ms after the read`)
    await step(10_000)
    assert.equal(sent.length, 1, "the look's own settle sends nothing more: the round took its place")
    viewers.set("gateway:client:phone", true)
    await step(5_000)
    assert.equal(reads.length, 1, "the phone's word again within the minute reads nothing more")
    await step(USAGE_SHOWN_MS)
    assert.equal(reads.length, 2, "and the minute's read goes on")
    assert.equal(sent.at(-1)!.readAt[0], reads[1], "each told straight after")
  } finally {
    upload.close()
    jobs.stop()
    even.mock.restore()
    mock.timers.reset()
    rmSync(home, { recursive: true, force: true })
  }
}

// The reset credit's request and answers, held to the schema Codex 0.159.3 generates (`codex app-server
// generate-json-schema`), so the button's shape is proven without spending a real credit.
{
  const fixtures = join(import.meta.dirname, "fixtures", "codex-reset-credit")
  const params = JSON.parse(readFileSync(join(fixtures, "ConsumeAccountRateLimitResetCreditParams.json"), "utf8"))
  const response = JSON.parse(readFileSync(join(fixtures, "ConsumeAccountRateLimitResetCreditResponse.json"), "utf8"))
  const sent = resetCreditRequest("attempt-1", "RateLimitResetCredit_soon")
  for (const key of params.required) assert.ok(key in sent, `the request carries ${key}`)
  for (const key of Object.keys(sent)) assert.ok(key in params.properties, `${key} is a field Codex reads`)
  const outcomes: string[] = response.definitions.ConsumeAccountRateLimitResetCreditOutcome.oneOf.flatMap((entry: { enum: string[] }) => entry.enum)
  assert.deepEqual(outcomes.sort(), ["alreadyRedeemed", "noCredit", "nothingToReset", "reset"])
  for (const outcome of outcomes) assert.notEqual(parseResetOutcome({ outcome }), null, `${outcome} is an answer Mako knows`)
}

// A sole terminal login still names the provider whose limit was read, even beside a saved Zen key.
{
  const capability = providerHost.accountCapabilities.get("opencode")!
  assert.equal(capability.mode, "selectable")
  const logins: HarnessAccount[] = [
    { harness: "opencode", name: "default", providerId: "anthropic", dir: "", active: true, source: "model-provider" },
    { harness: "opencode", name: "saved", label: "Zen", dir: "", active: false, source: "mako" },
  ]
  const spentWindow: AccountUsage = { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }] }
  const list = mock.method(capability, "listAccounts", async () => logins)
  const read = mock.method(capability, "accountUsage", async (name: string) => name === "default" ? spentWindow : { status: "unavailable" } satisfies AccountUsage)
  try {
    assert.equal((await accounts.limited("opencode"))?.account, "Anthropic login")
    assert.ok((await accounts.standing("opencode")).every(login => login.active === (login.name === "default")))
  } finally {
    list.mock.restore()
    read.mock.restore()
    for (const login of logins) accounts.usage.forget("opencode", login.name)
  }
}

// Every live turn's end is heard, with whether the harness refused it on a limit or the plan; spend reads stay throttled.
{
  const ended: [string, boolean][] = []
  let allowed = true
  const watch = spendWatch(() => "codex", () => allowed, (harness, refused) => ended.push([harness, refused]))
  const batch = (status: LiveSessionState["status"], error?: string): HostEvent => {
    const sessionChanges: Partial<LiveSessionState> = { status }
    if (error) Object.assign(sessionChanges, { error, failureEvidence: providerTextEvidence(error) })
    return { type: "live-batch", batch: { id: "c", revision: 1, updates: [], sessionChanges } }
  }
  watch(batch("running"))
  assert.deepEqual(watch(batch("failed", "You've hit your usage limit. Upgrade to Pro or try again at 4pm.")), { type: "account-usage-spent", harness: "codex" })
  watch(batch("running"))
  allowed = false
  assert.equal(watch(batch("ready")), undefined, "a throttled read sends nothing")
  watch(batch("running"))
  watch(batch("failed", "Payment required: insufficient credits"))
  watch(batch("running"))
  watch(batch("failed", "ECONNRESET"))
  watch(batch("running"))
  watch({ type: "live-batch", batch: { id: "c", revision: 1, updates: [], sessionChanges: { status: "failed", error: "You've hit your usage limit." } } })
  watch(batch("running"))
  watch(batch("failed", "429 Too Many Requests"))
  assert.deepEqual(ended, [["codex", true], ["codex", false], ["codex", true], ["codex", false], ["codex", false], ["codex", false]], "unmarked host prose is not an account-limit refusal, and a throttle offers no other account")
}

// A window scoped to a model stops only that model; an account billed by the key has room; a reading that failed doesn't.
{
  const now = Date.now()
  const reset = now + 3_600_000
  const opus: AccountUsage = { status: "ok", windows: [{ usedPercent: 40, windowMinutes: 300, resetsAt: reset }, { usedPercent: 100, windowMinutes: 10_080, resetsAt: reset, scope: "Opus" }] }
  assert.equal(spentUntil(opus, now), undefined, "Claude's weekly Opus cap doesn't take the account out")
  assert.deepEqual(spentUntil(opus, now, "claude-opus-4-5"), { until: reset }, "it stops Opus")
  assert.equal(spentUntil(opus, now, "claude-sonnet-4-5"), undefined, "not Sonnet")
  assert.equal(scopeCovers("GPT-5.3-Codex-Spark", "gpt-5.3-codex-spark"), true)
  assert.equal(scopeCovers("Gemini 3 Pro · Requests per minute", "gemini-3-pro-preview"), true, "an agy group names its models; the bucket's name after it doesn't")
  assert.equal(scopeCovers("Code review", "gpt-5.5"), false, "a feature's window stops no model")
  assert.equal(unreadUsage({ status: "unavailable", detail: "Usage is billed to your API key." }), false, "a key has no plan to read, so room")
  assert.equal(unreadUsage({ status: "error" }), true, "a failed reading may be as spent")
  const ok = (usedPercent: number): AccountUsage => ({ status: "ok", windows: [{ usedPercent, windowMinutes: 300, resetsAt: reset }] })
  assert.equal(limitOffer("antigravity", [{ name: "default", active: true, usage: ok(100) }, { name: "key.a", usage: { status: "unavailable" } }], now, true)?.to?.name, "key.a", "refused, a key account is offered")
  assert.equal(limitOffer("antigravity", [{ name: "default", active: true, usage: ok(95) }, { name: "key.a", usage: { status: "unavailable" } }], now)?.to, undefined, "near a limit, a key isn't pushed")
  assert.equal(limitOffer("antigravity", [{ name: "default", active: true, usage: ok(100) }, { name: "b", usage: ok(10) }, { name: "key.a", usage: { status: "unavailable" } }], now, true)?.to?.name, "b", "an account read to have room comes first")
}

// The cooldown: a known reset wins, no reset steps back one step a window, a set wait never shortens, evidence of room ends it.
{
  const now = 1_000_000
  const refusal = (at: number, patch: Partial<Refusal> = {}): Refusal => ({ harness: "codex", account: "personal", scope: "account", kind: "plan", at, ...patch })
  const first = cooledDown(undefined, refusal(now))
  assert.deepEqual([first.step, first.next - now], [1, COOLDOWN_STEPS_MS[0]], "no reset: a minute")
  assert.equal(cooledDown(first, refusal(now + 10_000)).step, 1, "a second Thread refused inside the window is the same step")
  const second = cooledDown(first, refusal(first.next))
  assert.deepEqual([second.step, second.next - first.next], [2, COOLDOWN_STEPS_MS[1]], "the next window steps on")
  const reset = now + 3 * 3_600_000
  const known = cooledDown(second, refusal(now + 20_000, { resetsAt: reset }))
  assert.deepEqual([known.until, known.next], [reset, reset], "a known reset wins")
  assert.equal(cooledDown(known, refusal(now + 30_000, { resetsAt: now + 3_600_000 })).until, reset, "an earlier time never shortens it")
  assert.equal(cooledDown(known, refusal(reset + 1, { resetsAt: reset + 86_400_000 })).until, reset + 86_400_000, "past it, a later reset is taken")
  assert.deepEqual(cooldownReading(known, now), { state: "out", until: reset })
  assert.deepEqual(cooldownReading(first, now), { state: "checking", next: first.next })
  const throttled = cooledDown(undefined, refusal(now, { kind: "throttle" }))
  assert.deepEqual([throttled.step, cooldownReading(throttled, now)], [0, undefined], "a throttle doesn't step or take the account out")
  // A reading ends it only when newer than the refusal and showing room back against what it showed then.
  const usage = (usedPercent: number, readAt: number): Extract<AccountUsage, { status: "ok" }> => ({ status: "ok", readAt, windows: [{ usedPercent, windowMinutes: 300, resetsAt: reset }] })
  const sawSpent = cooledDown(undefined, refusal(now, { resetsAt: reset, seen: { spent: true, resets: [reset] } }))
  assert.equal(roomShown(sawSpent, usage(40, now - 1), now), false, "a reading from before the refusal says nothing")
  assert.equal(roomShown(sawSpent, usage(100, now + 1), now + 1), false, "still spent")
  assert.equal(roomShown(sawSpent, usage(40, now + 1), now + 1), true, "below its limit where it showed it spent: room back")
  const lagged = cooledDown(undefined, refusal(now, { seen: { spent: false, resets: [reset] } }))
  assert.equal(roomShown(lagged, usage(98, now + 1), now + 1), false, "a reading that showed room the harness refused still lags it")
  assert.equal(roomShown(lagged, usage(3, reset + 1), reset + 1), true, "past the reset it named, it's room")

  // Kept on disk for every Thread on the account; a turn that ran, or a reading with room, ends it and is heard.
  const home = mkdtempSync(join(tmpdir(), "mako-cooldowns-"))
  try {
    const root = new AccountRoot(home)
    const readers: ((harness: string, name: string, usage: Extract<AccountUsage, { status: "ok" }>) => void)[] = []
    const cooldowns = new AccountCooldowns(root, { onReading: (reader) => { readers.push(reader); return () => undefined } })
    const room: string[] = []
    cooldowns.onRoom((harness, account, model) => room.push(`${harness}:${account}:${model ?? ""}`))
    const at = Date.now()
    const spent: AccountUsage = { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: at + 3_600_000 }] }
    await cooldowns.refused("codex", "personal", { message: "You've hit your usage limit" }, spent, at)
    assert.equal((await cooldowns.holding("codex", "personal", undefined, at + 1))?.until, at + 3_600_000, "the reading's reset, for a refusal whose words name none")
    assert.equal((await new AccountCooldowns(root).holding("codex", "personal", undefined, at + 1))?.until, at + 3_600_000, "a restarted host reads it")
    assert.equal((await new AccountCooldowns(root).holding("codex", "personal", undefined, at + 1))?.window, "5-hour limit", "and which limit it is, as the reading at the refusal named it")
    await cooldowns.refused("codex", "personal", { message: "429 Too Many Requests" }, undefined, at)
    const opusReading: AccountUsage = { status: "ok", windows: [{ usedPercent: 20, windowMinutes: 300, resetsAt: at + 3_600_000 }, { usedPercent: 100, windowMinutes: 10_080, resetsAt: at + 86_400_000, scope: "Opus" }] }
    await cooldowns.refused("claude", "work", { message: "You've hit your Opus limit", model: "claude-opus-4-5" }, opusReading, at)
    assert.equal(await cooldowns.holding("claude", "work", "claude-sonnet-4-5", at + 1), undefined, "a model's limit holds only that model")
    assert.equal((await cooldowns.holding("claude", "work", "claude-opus-4-5", at + 1))?.window, "Opus limit", "a model's limit by its model")
    for (const reader of readers) reader("codex", "personal", { status: "ok", readAt: Date.now() + 1, windows: [{ usedPercent: 10, windowMinutes: 300, resetsAt: at + 3_600_000 }] })
    // The listeners are told once the ended cooldown is saved: a write, which a busy runner took longer than 50 ms for.
    for (const deadline = Date.now() + 5_000; !room.length && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(await cooldowns.holding("codex", "personal", undefined, Date.now()), undefined, "a reading with room ends it")
    assert.deepEqual(room, ["codex:personal:"], "and is heard")
    assert.equal(await cooldowns.cleared("claude", "work", "claude-opus-4-5"), true, "a turn that ran on the model ends its cooldown")
    assert.deepEqual(room, ["codex:personal:", "claude:work:claude-opus-4-5"])
    assert.equal(await cooldowns.cleared("claude", "work", "claude-opus-4-5"), false, "once")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

console.log(
  "Account discovery, usage parsing for every harness, child environment isolation, offers at a plan limit, reads of limits spent elsewhere, and refused turns heard passed"
)
