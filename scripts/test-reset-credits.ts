import assert from "node:assert/strict"
import type { AccountUsage, ResetCreditOutcome, UsageWindow } from "@mako/host/contracts/accounts"
import type { JsonValue } from "@mako/host/contracts/json"
import { spentUntil } from "@mako/host/contracts/account-usage"
import { AUTO_RESET_MIN_AHEAD_MS, autoResetFor, prepaidRoom, resetClears, resetCovering } from "@mako/host/contracts/reset-credits"
import type { Cooldown } from "@mako/host/contracts/limit-cooldown"
import { parseClaudeUsage } from "@mako/host/harnesses/claude/accounts"
import { claimClaudeReset, ClaudeResetSignedOut, ClaudeResetUnsettled, parseCedarEmber } from "@mako/host/harnesses/claude/reset-credits"
import { attemptId, followAutoResets, type AutoResetAccounts, type AutoResetUsed } from "@mako/host/harnesses/auto-reset"

const HOUR = 60 * 60_000
const now = Date.parse("2026-12-13T15:00:00Z")
const iso = (at: number) => new Date(at).toISOString()

// Claude's `cedar_ember`, as the usage API answered it on 2026-12-13 for an account whose three Fable resets were used.
const spentGrant = {
  id: "launch-2610-fable",
  label: "New model launch: one Fable reset for Max, Team Premium and Enterprise Premium",
  resets_total: 1, resets_left: 0,
  starts_at: "2026-11-09T18:00:00+00:00", ends_at: "2027-03-09T07:59:00+00:00",
  clears: ["seven_day_overage_included"], paused: false, usable_now: false, use_requires_limit: false,
  type: "full", unavailable_reason: "unavailable", gives_back_weekly: true,
}
const fable: UsageWindow = { usedPercent: 3, windowMinutes: 10_080, resetsAt: now + 50 * HOUR, scope: "Fable" }
assert.deepEqual(parseCedarEmber({ eligible: true, at_limit: false, grants: [spentGrant], next_grant_id: null, cooldown_until: null }, [fable], now), { available: 0, expiresAt: null },
  "resets all used: none offered, and said, so an earlier reading's never stands in")
assert.deepEqual(parseCedarEmber({ eligible: false, grants: [{ ...spentGrant, resets_left: 1, usable_now: true }] }, [fable], now), { available: 0, expiresAt: null }, "an ineligible account offers none")
assert.equal(parseCedarEmber(undefined, [fable], now), undefined, "a reading without the block says nothing of resets")

{
  const grants: JsonValue[] = [
    { ...spentGrant, resets_left: 1, usable_now: true },
    { ...spentGrant, id: "launch-2610-fable-6mo", resets_left: 1, usable_now: true, ends_at: "2027-01-09T07:59:00+00:00" },
    { id: "session-gift", label: "A 5-hour reset", resets_left: 2, clears: ["five_hour"], usable_now: false, use_requires_limit: true, ends_at: iso(now + 240 * HOUR) },
    { id: "weekly-gift", resets_left: 1, type: "weekly", usable_now: true },
    { id: "held-back", resets_left: 1, type: "full", usable_now: false, use_requires_limit: false },
    { id: "paused-one", resets_left: 1, type: "full", usable_now: true, paused: true },
    { id: "expired", resets_left: 1, type: "full", usable_now: true, ends_at: iso(now - HOUR) },
    { id: "Not A Valid Id!", resets_left: 1, type: "full", usable_now: true },
  ]
  const credits = parseCedarEmber({ eligible: true, at_limit: false, grants, cooldown_until: iso(now + HOUR) }, [fable], now)
  assert.deepEqual(credits, {
    available: 5,
    expiresAt: now + 240 * HOUR,
    options: [
      { id: "session-gift", kind: "session", label: "5-hour reset", description: "Refills the 5-hour limit.", available: 2, expiresAt: now + 240 * HOUR, atLimitOnly: true },
      { id: "launch-2610-fable-6mo", kind: "model", scope: "Fable", label: "Fable reset", description: "Refills the Fable limit and gives back what it used of the week. It doesn't reset the whole week.", available: 2, expiresAt: Date.parse("2027-01-09T07:59:00+00:00") },
      { id: "weekly-gift", kind: "weekly", label: "Weekly reset", description: "Refills the weekly limit.", available: 1, expiresAt: null },
    ],
    coolingUntil: now + HOUR,
  }, "grouped by kind, soonest-expiring grant first; paused, expired, held back and malformed grants left out")
  const atLimit = parseCedarEmber({ eligible: true, at_limit: true, grants: [grants[2]!] }, [], now)
  assert.equal(atLimit?.available, 0, "at a limit, a reset that still isn't usable is held back for another reason")
}

// The usage reading carries them, with prepaid usage credits apart from extra usage billed later.
{
  const reading = parseClaudeUsage(JSON.stringify({
    seven_day: { utilization: 100, resets_at: iso(now + 48 * HOUR) },
    limits: [{ kind: "weekly_scoped", percent: 3, resets_at: iso(now + 48 * HOUR), scope: { model: { display_name: "Fable" } } }],
    spend: { enabled: true, balance: { amount_minor: 2_500, exponent: 2, currency: "USD" } },
    extra_usage: { is_enabled: true, monthly_limit: 5_000, used_credits: 1_000 },
    cedar_ember: { eligible: true, grants: [{ id: "weekly-gift", resets_left: 1, type: "weekly", usable_now: true }] },
  }), now)
  assert.deepEqual(reading.balances, [
    { label: "Usage credits", remaining: 25, unit: "usd", prepaid: true },
    { label: "Extra usage", remaining: 40, total: 50, unit: "usd" },
  ])
  assert.equal(reading.resetCredits?.options?.[0]?.kind, "weekly")
  assert.equal(prepaidRoom(reading), true)
  assert.equal(spentUntil(reading, now), undefined, "prepaid credits left: the account has room past its spent week")
  const postpaid = parseClaudeUsage(JSON.stringify({
    seven_day: { utilization: 100, resets_at: iso(now + 48 * HOUR) },
    spend: { enabled: false, balance: { amount_minor: 2_500, exponent: 2 } },
    extra_usage: { is_enabled: true, monthly_limit: 5_000, used_credits: 1_000 },
  }), now)
  assert.equal(prepaidRoom(postpaid), false, "extra usage billed later never counts as room: Mako starts no charges")
  assert.deepEqual(spentUntil(postpaid, now), { until: now + 48 * HOUR })
}

// Which reset refills what, and which one Mako spends by itself.
{
  const session: UsageWindow = { usedPercent: 100, windowMinutes: 300, resetsAt: now + 4 * HOUR }
  const week: UsageWindow = { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + 50 * HOUR }
  const opus: UsageWindow = { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + 50 * HOUR, scope: "Opus" }
  assert.equal(resetClears({ kind: "session" }, session), true)
  assert.equal(resetClears({ kind: "session" }, week), false)
  assert.equal(resetClears({ kind: "weekly" }, week), true)
  assert.equal(resetClears({ kind: "weekly" }, opus), false, "a weekly reset leaves a model's own cap")
  assert.equal(resetClears({ kind: "model", scope: "opus" }, opus), true)
  assert.equal(resetClears({ kind: "model" }, opus), false, "a model's reset whose model isn't known refills nothing Mako can name")
  assert.equal(resetClears({ kind: "full" }, opus), true)
  const options = {
    available: 3,
    expiresAt: null,
    options: [
      { id: "s", kind: "session" as const, label: "5-hour reset", available: 1, expiresAt: null },
      { id: "w", kind: "weekly" as const, label: "Weekly reset", available: 1, expiresAt: null },
      { id: "f", kind: "full" as const, label: "Full reset", available: 1, expiresAt: null },
    ],
  }
  assert.equal(resetCovering(options, [session])?.id, "s", "the cheapest reset that refills it")
  assert.equal(resetCovering(options, [session, week])?.id, "f", "both spent: only a full reset refills them")
  assert.equal(resetCovering(options, [])?.id, undefined)
  const usage = (windows: UsageWindow[], extra: Partial<Extract<AccountUsage, { status: "ok" }>> = {}): AccountUsage => ({ status: "ok", windows, resetCredits: options, ...extra })
  assert.equal(autoResetFor(usage([week]), now)?.id, "w", "a week two days off: its reset is worth spending")
  assert.equal(autoResetFor(usage([session]), now)?.id, "s", "four hours off is past the cutoff")
  assert.equal(autoResetFor(usage([{ ...session, resetsAt: now + AUTO_RESET_MIN_AHEAD_MS - 60_000 }]), now), undefined,
    "a limit that refills within three hours keeps its reset")
  assert.equal(autoResetFor(usage([{ ...session, resetsAt: now + HOUR }, week]), now)?.id, "f",
    "a 5-hour window an hour off still waits on a spent week: the work waits for the later one")
  assert.equal(autoResetFor(usage([{ ...session, resetsAt: null }]), now)?.id, "s", "a limit naming no refill is far off")
  assert.equal(autoResetFor(usage([{ ...session, usedPercent: 99 }]), now), undefined, "never ahead of a limit")
  assert.equal(autoResetFor(usage([week], { resetCredits: { ...options, coolingUntil: now + 60_000 } }), now), undefined, "never while resets cool down")
  assert.equal(autoResetFor(usage([week], { balances: [{ label: "Credits", remaining: 5, unit: "credits", prepaid: true }] }), now), undefined,
    "prepaid credits carry the work: the reset is kept")
  assert.equal(autoResetFor(usage([opus]), now), undefined, "a model's cap no reset held refills: none spent")
  assert.equal(autoResetFor(usage([opus]), now, "claude-opus-4-5")?.id, "f", "for work on that model, a full reset does")
  assert.equal(attemptId("claude", "work", { id: "w", kind: "weekly" }, now + 50 * HOUR), attemptId("claude", "work", { id: "w", kind: "weekly" }, now + 50 * HOUR + 20_000),
    "a reset time that drifts between reads is the same attempt")
  assert.notEqual(attemptId("claude", "work", { id: "w", kind: "weekly" }, now + 50 * HOUR), attemptId("claude", "work", { id: "w", kind: "weekly" }, now + 218 * HOUR),
    "the next week's limit is a new attempt")
  assert.match(attemptId("codex", "default", { id: "", kind: "full" }, null), /^auto-[0-9a-f]{40}$/, "a request id Claude accepts")
}

// Claude's claim: each answer it gives, and the ones that can't say whether a reset was spent.
{
  const realFetch = globalThis.fetch
  const sent: { url: string; body: JsonValue }[] = []
  const answer = (status: number, body: JsonValue) => {
    // SAFETY: the stand-in answers every call `claimClaudeReset` makes, which is all `hostFetch` sends here.
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify(body), { status })
    }) as typeof fetch
  }
  try {
    const cases: [number, JsonValue, ResetCreditOutcome][] = [
      [200, { result: "reset" }, "reset"],
      [200, { result: "not_limited" }, "nothing-to-reset"],
      [200, { result: "already_used" }, "already-used"],
      [200, { result: "ineligible" }, "no-credit"],
      [200, { result: "cooldown" }, "busy"],
      [200, { result: "max_other" }, "busy"],
      [200, { result: "not_next_grant" }, "changed"],
      [200, { result: "unknown_grant" }, "changed"],
      [429, {}, "busy"],
    ]
    for (const [status, body, outcome] of cases) {
      answer(status, body)
      assert.equal(await claimClaudeReset("token", "org-1", "weekly-gift", "attempt-1"), outcome, JSON.stringify(body))
    }
    assert.deepEqual(sent[0], { url: "https://api.anthropic.com/api/organizations/org-1/reset_rate_limits", body: { program: "cedar_ember", grant_id: "weekly-gift", request_id: "attempt-1" } })
    for (const body of [{ result: "unavailable" }, { result: "stamp_indeterminate" }, { result: "something_new" }, null]) {
      answer(200, body)
      await assert.rejects(claimClaudeReset("token", "org-1", "weekly-gift", "attempt-1"), ClaudeResetUnsettled, "unsettled: the same attempt goes again")
    }
    answer(401, {})
    await assert.rejects(claimClaudeReset("token", "org-1", "weekly-gift", "attempt-1"), ClaudeResetSignedOut)
    answer(200, { result: "reset" })
    const before = sent.length
    assert.equal(await claimClaudeReset("token", "org-1", "Bad Grant", "attempt-1"), "changed", "a grant id Claude wouldn't take is never sent")
    await assert.rejects(claimClaudeReset("token", "org-1", "weekly-gift", "has spaces"))
    assert.equal(sent.length, before)
  } finally {
    globalThis.fetch = realFetch
  }
}

// At a refusal, Mako spends the account's reset by itself: once, with an attempt every host names alike, and only while
// the person leaves it on.
{
  const week: UsageWindow = { usedPercent: 100, windowMinutes: 10_080, resetsAt: Date.now() + 50 * HOUR }
  const reading: AccountUsage = { status: "ok", windows: [week], resetCredits: { available: 1, expiresAt: null, options: [{ id: "w", kind: "weekly", label: "Weekly reset", available: 1, expiresAt: null }] } }
  const world = (answers: (ResetCreditOutcome | Error)[], usage: AccountUsage = reading) => {
    let listener: Parameters<AutoResetAccounts["cooldowns"]["onRefused"]>[0] | undefined
    const spent: { attempt: string; credit?: string }[] = []
    const accounts: AutoResetAccounts = {
      cooldowns: { onRefused: (heard) => { listener = heard; return () => { listener = undefined } } },
      usage: { forget: () => {}, read: async () => usage },
      spendsResets: (harness) => harness !== "grok",
      useResetCredit: async (_harness, _name, attempt, credit) => {
        spent.push({ attempt, ...credit && { credit } })
        const next = answers.shift() ?? "no-credit"
        if (next instanceof Error) throw next
        return next
      },
    }
    return { accounts, spent, refuse: (cooldown: Partial<Cooldown> = {}, harness = "claude") => listener?.(harness, "work", { harness, account: "work", scope: "account", kind: "plan", since: 0, next: 0, step: 0, steppedAt: 0, refusedAt: 0, ...cooldown }, undefined) }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  let on = true
  const used: AutoResetUsed[] = []
  {
    const { accounts, spent, refuse } = world(["reset"])
    const stop = followAutoResets(accounts, { enabled: () => on, used: (event) => used.push(event), retryMs: 1 })
    refuse()
    refuse()
    await settle()
    assert.equal(spent.length, 1, "a second refusal while one spends spends nothing more")
    assert.equal(spent[0]?.credit, "w")
    assert.deepEqual(used, [{ harness: "claude", account: "work", reset: "Weekly reset", until: week.resetsAt }])
    refuse({ kind: "throttle" })
    refuse({}, "grok")
    on = false
    refuse()
    await settle()
    assert.equal(spent.length, 1, "a throttle, a harness with no resets, and the person's Off spend none")
    stop()
  }
  on = true
  {
    const { accounts, spent, refuse } = world([new ClaudeResetUnsettled("lost"), "already-used"])
    followAutoResets(accounts, { enabled: () => on, used: (event) => used.push(event), retryMs: 1 })
    refuse()
    await settle()
    assert.equal(spent.length, 2)
    assert.equal(spent[0]?.attempt, spent[1]?.attempt, "an answer lost: the same attempt again, so at most one is spent")
  }
  {
    const lagging: AccountUsage = { ...reading, windows: [{ ...week, usedPercent: 98 }] }
    const { accounts, spent, refuse } = world(["reset"], lagging)
    followAutoResets(accounts, { enabled: () => on, used: () => {}, retryMs: 1 })
    refuse({ until: week.resetsAt! + 400 })
    await settle()
    assert.equal(spent.length, 1, "a reading that lags the refusal reads its named window as spent")
  }
  {
    const soon: AccountUsage = { ...reading, windows: [{ ...week, resetsAt: Date.now() + HOUR }] }
    const { accounts, spent, refuse } = world(["reset"], soon)
    followAutoResets(accounts, { enabled: () => on, used: () => {}, retryMs: 1 })
    refuse()
    await settle()
    assert.equal(spent.length, 0, "an hour from its refill, the limit keeps its reset")
  }
}

console.log("reset credits: ok")
