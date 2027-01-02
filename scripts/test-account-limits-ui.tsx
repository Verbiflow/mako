import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { AccountLimits } from "../src/components/identity/account-usage"
import { IdentityRow } from "../src/components/identity/identity-row"
import { accountGroups, accountsStore } from "../src/state/accounts"
import { threadsStore } from "../src/state/threads"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"
import { accountLimitWords } from "../src/lib/account-usage-words"
import { balanceText, planText, readingAgeText, resetCreditsText, usageWindowName } from "../src/lib/usage-window"
import { usagePace } from "../src/lib/usage-pace"
import { meterTone } from "../src/lib/meter-left"
import { meterReading, resetWhen, resetWords } from "../src/lib/usage-meter"
import { leftWords, meterText, paceText } from "../src/lib/usage-meter-words"
import { UsageMeter } from "../src/components/usage/usage-meter"
import { MeterBar, WindowBar, WindowResets } from "../src/components/usage/meter-bar"
import { PoolMeter, SegmentDetail } from "../src/components/usage/pool-meter"
import { PlanLimitMeters } from "../src/components/settings/usage-limits"
import { UsageFrame, UsageScreen } from "../src/web-client/usage-settings"
import { phoneUsageAnswer } from "../src/dev/phone-usage-fixture"
import { poolWindows, refillWords, shortLabel, spanWords, type PoolAccount } from "../src/lib/usage-pool"

/**
 * Plan limits read the same in the identity menu, Settings → Agents and
 * Settings → Usage because all three render these components. These checks
 * render them from a fixture store, without a host.
 */

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const now = Date.parse("2026-09-30T12:00:00Z")

assert.equal(usageWindowName({ usedPercent: 0, windowMinutes: 300, resetsAt: null }), "5-hour limit")
assert.equal(usageWindowName({ usedPercent: 0, windowMinutes: 1_440, resetsAt: null }), "Daily limit")
assert.equal(
  usageWindowName({ usedPercent: 0, windowMinutes: 10_080, resetsAt: null, scope: "Opus" }),
  "Weekly Opus limit"
)
assert.equal(usageWindowName({ usedPercent: 0, windowMinutes: 43_200, resetsAt: null }), "Monthly limit")
assert.equal(usageWindowName({ usedPercent: 0, windowMinutes: 0, resetsAt: null }), "Current period limit")

// One meter: what's left, one tone rule, the pace's gap where an even spend would leave the bar, and when it resets.
assert.deepEqual([100, 11, 10, 1, 0].map(meterTone), ["neutral", "neutral", "caution", "caution", "caution"], "one threshold everywhere: a tenth left, where the near-limit offer stands")
assert.equal(resetWhen(now - minute, now), "now")
assert.equal(resetWhen(now + 20_000, now), "in 1m", "a reset still ahead is never now")
assert.equal(resetWhen(now + 48 * minute, now), "in 48m")
assert.equal(resetWhen(now + 2 * hour + 13 * minute, now), "in 2h 13m")
assert.equal(resetWhen(now + 7 * hour, now), "in 7h")
assert.match(resetWhen(now + 3 * day, now), /^\S+ \d{1,2}:\d{2}/)
assert.match(resetWhen(now + 25 * day, now), /^\S+ \d{1,2}$/)
const ahead = meterReading({ usedPercent: 51, windowMinutes: 300, resetsAt: now + 3 * hour }, now)
assert.deepEqual([ahead.left, ahead.tone, ahead.pace?.off, ahead.paceAt], [49, "neutral", "ahead", 0.6], "ahead of pace: less left than the window's time")
assert.equal(leftWords(ahead, now), "49% left")
assert.equal(resetWords(ahead, now), "resets in 3h")
assert.equal(meterText(ahead, now), "49% left, 40% of the window passed, ahead of pace, resets in 3h")
const behind = meterReading({ usedPercent: 20, windowMinutes: 10_080, resetsAt: now + day }, now)
assert.deepEqual([behind.left, behind.pace?.off], [80, "behind"], "behind pace: a week nearly gone with most of it left")
const near = meterReading({ usedPercent: 92.4, windowMinutes: 10_080, resetsAt: now + 2 * day }, now)
assert.deepEqual([near.left, near.tone, near.out], [8, "caution", false], "near the limit: the warning hue")
const nearly = meterReading({ usedPercent: 99.8, windowMinutes: 300, resetsAt: now + hour }, now)
assert.deepEqual([nearly.left, nearly.out], [1, false], "never 0% left while the provider still says there's room")
const out = meterReading({ usedPercent: 100, windowMinutes: 300, resetsAt: now + hour }, now)
assert.deepEqual([out.left, out.out, out.tone, out.pace, out.paceAt], [0, true, "caution", undefined, undefined], "out: nothing left, no pace")
assert.match(leftWords(out, now), /^out until \d{1,2}:\d{2}/)
const unknown = meterReading({ usedPercent: 30, windowMinutes: 0, resetsAt: null }, now)
assert.deepEqual([unknown.left, unknown.pace, unknown.resetsAt, resetWords(unknown, now)], [70, undefined, null, null], "no length or reset: no gap and no reset said")
assert.equal(leftWords(meterReading({ usedPercent: 100, windowMinutes: 0, resetsAt: null }, now), now), "out")
const refilled = meterReading({ usedPercent: 100, windowMinutes: 300, resetsAt: now - minute }, now)
assert.deepEqual([refilled.left, refilled.out, refilled.refilled, resetWords(refilled, now)], [100, false, true, "just reset"], "past its reset the window is full until a new reading")

assert.equal(
  balanceText({ label: "Promotional credit", remaining: 3_730.31, total: 5_000, unit: "usd" }),
  "$3,730 of $5,000 promotional credit left"
)
assert.equal(balanceText({ label: "Extra usage", remaining: 39.5, unit: "usd" }), "$39.50 extra usage left")
assert.equal(balanceText({ label: "On-demand", remaining: 20, total: 20, unit: "usd" }), "$20 on-demand left")
assert.equal(balanceText({ label: "Credits", remaining: 62_494.05, unit: "credits" }), "62,494 credits left")
assert.equal(resetCreditsText({ available: 1, expiresAt: null }), "1 reset available")
assert.match(resetCreditsText({ available: 2, expiresAt: now + 22 * day }), /^2 resets available · first expires \S+ \d{1,2}$/)
assert.equal(readingAgeText(now - 4 * minute, now), null, "a fresh reading says nothing about its age")
assert.equal(readingAgeText(now - 12 * minute, now), "Read 12m ago")
assert.equal(readingAgeText(now - 3 * hour, now), "Read 3h ago")
// Pace: a tick where an even spend of the window would stand, and words only when use is clearly off that line.
assert.equal(usagePace({ usedPercent: 50, windowMinutes: 300, resetsAt: null }, now), undefined, "no reset to place it by")
assert.equal(usagePace({ usedPercent: 50, windowMinutes: 0, resetsAt: now + hour }, now), undefined, "no length to place it by")
assert.equal(usagePace({ usedPercent: 50, windowMinutes: 300, resetsAt: now - minute }, now), undefined, "past its reset a new reading follows")
assert.equal(usagePace({ usedPercent: 100, windowMinutes: 300, resetsAt: now + hour }, now), undefined, "a window that's out says so itself")
assert.deepEqual(usagePace({ usedPercent: 45, windowMinutes: 300, resetsAt: now + 3 * hour }, now), { elapsed: 0.4 }, "near the line: the tick alone")
assert.deepEqual(usagePace({ usedPercent: 51, windowMinutes: 300, resetsAt: now + 3 * hour }, now), { elapsed: 0.4, off: "ahead" })
assert.deepEqual(usagePace({ usedPercent: 29, windowMinutes: 300, resetsAt: now + 3 * hour }, now), { elapsed: 0.4, off: "behind" })
assert.equal(usagePace({ usedPercent: 20, windowMinutes: 10_080, resetsAt: now + day }, now)?.off, "behind", "a week nearly gone with most of it left")
assert.equal(usagePace({ usedPercent: 5, windowMinutes: 300, resetsAt: now + 6 * hour }, now)?.elapsed, 0, "a reset further off than its length: at the start")
assert.equal(paceText({ elapsed: 0.4, off: "ahead" }), "40% of the window passed, ahead of pace")
assert.equal(paceText({ elapsed: 0.4 }), "40% of the window passed")
assert.match(
  accountLimitWords({ harness: "claude", account: "me", readAt: now, windows: [{ usedPercent: 81, windowMinutes: 10_080, resetsAt: now + 3 * day }] }, now),
  /^Weekly limit · 19% left · ahead of pace · resets /,
  "the phone's and Settings › Usage's line says the binding window's pace"
)
assert.match(
  accountLimitWords({ harness: "claude", account: "me", readAt: now, windows: [{ usedPercent: 45, windowMinutes: 300, resetsAt: now + 3 * hour }] }, now),
  /^5-hour limit · 55% left · resets /,
  "on pace, nothing is added"
)

assert.equal(planText("pro"), "Pro")
assert.equal(planText("X Premium+"), "X Premium+")

// Reset credits show only on a harness that declares it spends them (Claude Code, Codex), whatever a reading carries.
threadsStore.set({ descriptors: fixtureHarnesses })
accountsStore.set({
  loadedAt: now,
  providers: [
    { provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude /login", nativeLogin: true },
    { provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login" },
    { provider: "cursor", label: "Cursor", mode: "observed", loginCommand: "cursor-agent login" },
    { provider: "devin", label: "Devin", mode: "observed", loginCommand: "devin auth login" },
  ],
  accounts: [
    { harness: "codex", name: "default", email: "codex@example.com", active: false },
    { harness: "claude", name: "default", email: "personal@example.com", active: true },
    { harness: "codex", name: "personal", email: "personal@work.dev", active: true },
    { harness: "claude", name: "work", email: "work@example.com", active: false, source: "mako" },
    { harness: "cursor", name: "default", email: "cursor@example.com", active: true, source: "cli" },
  ],
  usage: {
    "claude:default": {
      status: "ok",
      plan: "max",
      windows: [
        { usedPercent: 42, windowMinutes: 300, resetsAt: Date.now() + 2 * hour },
        { usedPercent: 81, windowMinutes: 10_080, resetsAt: Date.now() + 3 * day, scope: "Opus" },
      ],
      resetCredits: { available: 5, expiresAt: null },
    },
    "claude:work": { status: "stale-token", detail: "Usage returns after this account’s next Claude Code run" },
    "codex:personal": {
      status: "ok",
      plan: "plus",
      windows: [
        { usedPercent: 34, windowMinutes: 300, resetsAt: Date.now() + 48 * minute },
        { usedPercent: 92, windowMinutes: 10_080, resetsAt: Date.now() + 2 * day },
      ],
      resetCredits: { available: 2, expiresAt: Date.now() + 22 * day },
      readAt: Date.now() - 40 * minute,
    },
    "cursor:default": {
      status: "ok",
      plan: "Team",
      windows: [],
      balances: [{ label: "Promotional credit", remaining: 3_730.31, total: 5_000, unit: "usd" }],
      resetCredits: { available: 3, expiresAt: null },
    },
  },
})

const groups = accountGroups(accountsStore.get())
assert.deepEqual(
  groups.map((group) => [group.provider.provider, group.accounts.map((account) => account.name)]),
  [
    ["claude", ["default", "work"]],
    ["codex", ["default", "personal"]],
    ["cursor", ["default"]],
  ],
  "accounts group under their harness in provider order; a harness with no login is left out"
)
accountsStore.set((state) => ({ usage: { ...state.usage, "codex:default": { status: "error", detail: "HTTP 500" } } }))
assert.equal(accountGroups(accountsStore.get()), groups, "a usage reading does not regroup accounts")

const menu = renderToStaticMarkup(<AccountLimits density="menu" />)
const order = ["Claude Code", "Codex", "Cursor"].map((label) => menu.indexOf(`aria-label="${label} accounts"`))
assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1]!)), "one section per harness, in order")
assert.match(menu, /2 accounts/)
assert.match(menu, /role="meter" aria-label="5-hour limit"[^>]*aria-valuenow="58"/)
assert.match(menu, /aria-label="Weekly Opus limit"[^>]*aria-valuenow="19"/)
assert.match(menu, /text-foreground\/80">19% left</, "a fifth left is no warning yet")
assert.match(menu, /text-caution">8% left</, "a tenth or less is")
assert.doesNotMatch(menu, /% used|text-negative/, "every meter says what's left, and none is drawn as a failure")
assert.match(menu, />in 47m<|>in 48m</)
assert.doesNotMatch(menu, /resets Wed 9:12 A…|truncate">resets/, "the menu's reset column holds its time whole")
assert.equal((menu.match(/data-pace-at/g) ?? []).length, 4, "every window with a length and a reset has the pace's gap")
assert.doesNotMatch(menu, /data-pace-words/, "a menu's row is too narrow for the words: its tip says them")
assert.match(menu, /aria-label="Weekly Opus limit"[^>]*aria-valuetext="19% left, 57% of the window passed, ahead of pace, resets/)
assert.match(menu, /Usage returns after this account’s next Claude Code run/)
assert.match(menu, /Usage unavailable on this device[^]*>Usage unavailable</)
assert.match(menu, /\$3,730 of \$5,000 promotional credit left/)
assert.match(menu, /No usage limits reported for this plan/)
assert.match(menu, />Max</)
assert.match(menu, />2 resets available · Read 40m ago</, "the menu names the credits; their expiry is in the tooltip")
assert.match(menu, />5 resets available</, "Claude Code's resets are shown")
assert.doesNotMatch(menu, /3 resets available/, "Cursor declares no reset credits, so a reading's are not shown")
assert.match(menu, /title="2 resets available · first expires/)
assert.match(menu, />Reads after its next run</, "another login is one line in the menu")
const page = renderToStaticMarkup(<AccountLimits density="page" />)
assert.match(page, />2 resets available · first expires \S+ \d{1,2} · Read 40m ago</)
assert.match(page, />Usage returns after this account’s next Claude Code run</)
assert.match(page, />Weekly Opus limit</, "Settings names each window in full")
assert.match(page, /data-pace-words="true">ahead of pace</, "Settings says when use runs ahead of the window's time")
assert.match(page, /data-pace-words="true">behind pace</)
assert.match(menu, />Opus</, "the menu names a scoped window by its scope")
assert.match(menu, /Read 40m ago/, "a kept reading says how old it is")
assert.equal((menu.match(/>Use a reset</g) ?? []).length, 2, "a reset is offered wherever an account holds one, however full its windows")
assert.ok(menu.lastIndexOf(">Use a reset<") > menu.indexOf('aria-label="Codex accounts"'))
assert.equal((menu.match(/aria-pressed="true"/g) ?? []).length, 2, "each switchable harness marks its own active account")
assert.doesNotMatch(
  menu.slice(menu.indexOf('aria-label="Cursor accounts"')),
  /aria-pressed/,
  "a CLI-owned login is not a switch"
)

accountsStore.set((state) => {
  const { "cursor:default": _cursor, ...usage } = state.usage
  return { usage }
})
accountsStore.set((state) => ({
  usage: {
    ...state.usage,
    "claude:default": { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() - minute }] },
  },
}))
const passed = renderToStaticMarkup(<AccountLimits density="menu" />)
assert.match(passed, /aria-label="5-hour limit"[^>]*aria-valuenow="100"[^>]*aria-valuetext="100% left, just reset"/,
  "a window past its reset reads empty until the new reading arrives")
const loading = renderToStaticMarkup(<AccountLimits density="page" />)
assert.match(loading, /aria-label="Loading usage"/)

assert.doesNotMatch(renderToStaticMarkup(<IdentityRow />), /% used|at its limit/, "limits live in the menu, not beside the name")

accountsStore.set((state) => ({
  accounts: [
    ...state.accounts.map((account) => account.name === "work" ? { ...account, signedOut: true as const } : account),
    { harness: "codex", name: "gone", active: true, source: "mako", missing: true },
  ],
}))
const lapsed = renderToStaticMarkup(<AccountLimits density="page" />)
assert.match(lapsed, />Signed out</, "an expired login says so on its row")
assert.match(lapsed, /This Claude Code login expired or was signed out\./)
assert.equal((lapsed.match(/>Sign in again</g) ?? []).length, 1, "only the expired account Mako keeps offers signing in again")
assert.doesNotMatch(lapsed, /Usage returns after this account’s next Claude Code run/, "an expired login shows no stale usage")
assert.match(lapsed, />Account no longer available</, "a selected account that disappeared stays visible")
assert.match(lapsed, /New Codex sessions won’t start until you choose another account|New Codex sessions won&#x27;t start until you choose another account/)


// The meter itself, as the composer's popover stacks it and as any surface draws its bar.
const stacked = renderToStaticMarkup(<UsageMeter window={{ usedPercent: 51, windowMinutes: 300, resetsAt: now + 3 * hour }} now={now} layout="stack" />)
assert.match(stacked, /role="meter" aria-label="5-hour limit"[^>]*aria-valuenow="49"/)
assert.match(stacked, /data-pace="ahead"/)
assert.match(stacked, />49% left</)
assert.match(stacked, /data-pace-words="true">ahead of pace</)
assert.match(stacked, />resets in 3h</)
const outStack = renderToStaticMarkup(<UsageMeter window={{ usedPercent: 100, windowMinutes: 300, resetsAt: now + hour }} now={now} layout="stack" />)
assert.match(outStack, /data-out="true"/)
assert.match(outStack, /text-caution">out until /, "out says until when, in the warning hue")
assert.doesNotMatch(outStack, /data-pace-at|resets in/, "an out window has no pace, and its reset is already said")
const bar = renderToStaticMarkup(<MeterBar left={58} tone="neutral" paceAt={0.6} refill={42} size="md" />)
assert.match(bar, /data-pace-at="0.600"[^>]*class="[^"]*h-2[^"]*"[^>]*style="mask-image:linear-gradient\(to right, #000 calc\(clamp\(1px, 60%/, "the pace is a gap cut through the bar, not a line over it")
assert.match(bar, /transform:scaleX\(0.58\)/, "the fill is what's left, grown by transform")
assert.match(bar, /data-meter-refill[^>]*style="left:58%;width:42%"/, "what the next reset gives back is hatched after the fill")
assert.doesNotMatch(bar, /rounded/, "square, as every corner is")
assert.doesNotMatch(renderToStaticMarkup(<MeterBar left={100} tone="neutral" refill={30} />), /data-meter-refill/, "nothing to give back on a full bar")
// The model picker's bar, read as code of its own: the window as its meter reads it.
assert.match(renderToStaticMarkup(<WindowBar window={{ usedPercent: 92, windowMinutes: 300, resetsAt: now + 2 * hour }} now={now} />), /data-pace-at="0.400"[^]*bg-caution[^]*scaleX\(0.08\)/, "a tenth left or less in the warning hue, with the pace's gap")
assert.equal(renderToStaticMarkup(<WindowResets window={{ usedPercent: 40, windowMinutes: 300, resetsAt: now + 2 * hour + 13 * minute }} now={now} />), "resets in 2h 13m", "the picker's line says the reset as the meters do")


// A harness's accounts pooled: one segment each, in the order given, an even share each; what the next reset gives back.
const pooledAt = Date.now()
const poolOf = (key: string, label: string, windows: PoolAccount["windows"], extra: Partial<PoolAccount> = {}): PoolAccount => ({ key, label, windows, ...extra })
const pools = poolWindows([
  poolOf("claude:default", "personal@example.com", [
    { usedPercent: 42, windowMinutes: 300, resetsAt: pooledAt + 2 * hour },
    { usedPercent: 18, windowMinutes: 10_080, resetsAt: pooledAt + 3 * day },
    { usedPercent: 81, windowMinutes: 10_080, resetsAt: pooledAt + 3 * day, scope: "Opus" },
  ], { plan: "max", active: true, readAt: pooledAt - 12 * minute }),
  poolOf("claude:team", "team@example.com", [
    { usedPercent: 12, windowMinutes: 300, resetsAt: pooledAt + 4 * hour },
    { usedPercent: 100, windowMinutes: 10_080, resetsAt: pooledAt + 2 * day },
  ]),
], pooledAt)
assert.deepEqual(pools.map((pool) => [pool.name, pool.segments.length]), [["5-hour limit", 2], ["Weekly limit", 2], ["Weekly Opus limit", 1]], "shortest first, a model's own after, each with the accounts that read it")
const [fiveHour, weekly] = pools
assert.deepEqual(fiveHour!.segments.map((segment) => [segment.account.key, segment.share]), [["claude:default", 0.5], ["claude:team", 0.5]])
assert.deepEqual(fiveHour!.segments[1]!.reading.out, true, "an account whose weekly is out has nothing in its 5 hours either")
assert.equal(fiveHour!.segments[1]!.held?.windowMinutes, 10_080, "held by its weekly")
assert.equal(fiveHour!.left, 29, "the pool: 58% left on one account, none on the other held out")
assert.deepEqual([fiveHour!.next?.segment.account.key, fiveHour!.next?.restores], ["claude:default", 21], "the soonest reset that gives anything back: 42 points of half the pool")
assert.equal(refillWords(fiveHour!, pooledAt), "+21% in 2h")
assert.equal(weekly!.left, 41)
assert.equal(refillWords(weekly!, pooledAt), "+50% in 2d", "the spent weekly gives all of its half back")
assert.deepEqual([spanWords(57 * minute), spanWords(2 * hour + 13 * minute), spanWords(3 * day + 11 * hour)], ["57m", "2h 13m", "3d 11h"])
assert.equal(shortLabel(fiveHour!.segments[0]!.account, [fiveHour!.segments[0]!.account]), "personal")
assert.equal(shortLabel(poolOf("a", "me@one.example", []), [poolOf("a", "me@one.example", []), poolOf("b", "me@two.example", [])]), "me@one.example", "the whole label when the short one isn't unique")
const pooledMarkup = renderToStaticMarkup(<PoolMeter pool={fiveHour!} now={pooledAt} />)
assert.match(pooledMarkup, /data-pooled="2"/)
assert.match(pooledMarkup, /role="meter" aria-label="5-hour limit, across 2 accounts"[^>]*aria-valuenow="29"/)
assert.match(pooledMarkup, /data-pool-figure="true"[^>]*>29%</, "the figure: what's left across the pool")
assert.match(pooledMarkup, /\+21%<\/span> in 2h/, "the refill line: what the next reset gives back, and when")
assert.equal((pooledMarkup.match(/<button/g) ?? []).length, 2, "a segment each, each opening its card")
assert.equal((pooledMarkup.match(/data-meter-refill/g) ?? []).length, 1, "only the next reset's segment is hatched")
assert.match(pooledMarkup, />personal<[^]*>58% left</)
assert.match(pooledMarkup, /aria-label="team@example.com: out until /)
assert.doesNotMatch(pooledMarkup, /select|switch|Continue on/i, "a pool reads; it never switches accounts")
const card = renderToStaticMarkup(<SegmentDetail segment={fiveHour!.segments[0]!} pool={fiveHour!} now={pooledAt} manage={() => undefined} />)
assert.match(card, />personal@example.com<[^]*>Max</, "the card: the account and its plan")
assert.match(card, />5-hour limit · in use</)
assert.match(card, />Now<[^]*>58% left</)
assert.match(card, />Resets<[^]*>in 2h</)
assert.match(card, />Even pace<[^]*>40% left by now<[^]*>behind pace</)
assert.match(card, />Next reset<[^]*>\+42%[^]*\+21% of the pool</)
assert.match(card, />Read 12m ago</, "a kept reading says how old it is")
assert.match(card, /data-segment-manage[^>]*>Manage accounts</)
const heldCard = renderToStaticMarkup(<SegmentDetail segment={fiveHour!.segments[1]!} pool={fiveHour!} now={pooledAt} />)
assert.match(heldCard, />Held by<[^]*>weekly limit</)
assert.doesNotMatch(heldCard, /Manage accounts|Read \d/, "nothing to manage from a card that wasn't given it, and a fresh reading says nothing of its age")

// Settings › Usage: three Claude accounts, one signed out. The pool has the two that read; the signed-out one keeps its
// row with the fix, and no row repeats the windows the pool draws.
accountsStore.set({
  loadedAt: pooledAt,
  providers: [{ provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude /login", nativeLogin: true }],
  accounts: [
    { harness: "claude", name: "default", email: "personal@example.com", active: true },
    { harness: "claude", name: "work", email: "work@example.com", active: false, source: "mako", signedOut: true },
    { harness: "claude", name: "team", email: "team@example.com", active: false, source: "mako" },
  ],
  usage: {
    "claude:default": { status: "ok", plan: "max", windows: [{ usedPercent: 42, windowMinutes: 300, resetsAt: pooledAt + 2 * hour }], balances: [{ label: "Extra usage", remaining: 37.6, total: 50, unit: "usd" }] },
    "claude:work": { status: "missing-credentials" },
    "claude:team": { status: "ok", windows: [{ usedPercent: 12, windowMinutes: 300, resetsAt: pooledAt + 4 * hour }], readAt: pooledAt - 20 * minute },
  },
})
const settingsMarkup = renderToStaticMarkup(<PlanLimitMeters />)
assert.match(settingsMarkup, /data-harness-pool="claude"/)
assert.match(settingsMarkup, /data-pool-window="300:"[^>]*data-pool-left="73"[^>]*data-pooled="2"/, "two of the three accounts read: 58% and 88% left")
assert.match(settingsMarkup, /data-pool-segment="claude:default"/)
assert.doesNotMatch(settingsMarkup, /data-pool-segment="claude:work"/, "a signed-out account has no reading to pool")
assert.match(settingsMarkup, />Signed out</)
assert.match(settingsMarkup, /This Claude Code login expired or was signed out\.[^]*>Sign in again</, "its row keeps the one action that fixes it")
assert.match(settingsMarkup, /\$37.60 of \$50 extra usage left/, "balances stay on the account's row")
assert.match(settingsMarkup, /Read 20m ago/, "and a kept reading's age")
assert.equal((settingsMarkup.match(/data-usage-meter=/g) ?? []).length, 0, "no row repeats the windows the pool draws")


// The desk reads this device only. Even the same label on another place cannot establish a shared login.
accountsStore.set((state) => ({
  usage: {
    ...state.usage,
    "claude:default": { status: "missing-credentials" },
    "claude:work": { status: "ok", windows: [{ usedPercent: 2, windowMinutes: 300, resetsAt: pooledAt + hour }] },
    "claude:second": { status: "error" },
  },
  accounts: [...state.accounts, { harness: "claude", name: "second", active: false, email: "personal@example.com" }],
}))
const local = renderToStaticMarkup(<AccountLimits density="menu" />)
assert.match(local, /personal@example.com[^]*Check your sign-in on this device to see usage/)
assert.match(local, /work@example.com[^]*Signed out here/)
assert.doesNotMatch(local, /98% left/)
assert.match(local, /88% left[^]*Read 20m ago/)
assert.match(local, /Usage unavailable on this device[^]*>Usage unavailable</)

// The phone's Settings › Usage, from the account's digests with every Mac asleep: the same pooled meters, every window,
// pace and refill, then the span's spend as a figure, a chart and a row a place.
const access = Symbol()
const phoneRead = { kind: "read" as const, answer: phoneUsageAnswer(pooledAt), at: pooledAt, access }
const phone = renderToStaticMarkup(<UsageScreen access={access} read={phoneRead} />)
const lost = renderToStaticMarkup(<UsageScreen access={Symbol()} read={phoneRead} />)
assert.doesNotMatch(lost, /data-usage-limit=/)
// The same component serves phone and desktop browsers. No eligible import means spend alone.
// Even a misplaced scoped payload cannot identify a login here.
const spendOnly = phoneUsageAnswer(pooledAt, true)
const spendView = () => renderToStaticMarkup(<UsageScreen access={access} read={{ ...phoneRead, answer: spendOnly }} />)
const withoutReports = spendView()
spendOnly.places[0]!.digest.scopedLimits = [{
  binding: { owner: "device-studio", publication: crypto.randomUUID(), generation: crypto.randomUUID(), index: 0 },
  harness: "example", plan: "Private plan", readAt: pooledAt - 120_000, validUntil: pooledAt + 30_000,
  windows: [{ usedPercent: 22, windowMinutes: 300, resetsAt: null }],
}]
const spendText = (html: string) => html.split("data-phone-usage-spend=")[1]
assert.ok(spendText(phone))
for (const view of [lost, withoutReports, spendView(), renderToStaticMarkup(<UsageScreen access={access} read={{ ...phoneRead, access: undefined }} />)]) {
  assert.match(view, /Plan limits unavailable here[^]*Settings › Usage/)
  assert.doesNotMatch(view, /data-usage-limit=|Private plan|@example.com|signed out/i)
  assert.equal(spendText(view), spendText(phone), "withdrawal, no recipient or a failed refresh leaves all spend intact")
}
assert.doesNotMatch(phone, /work@example.com/, "expired machine readings stay out of plan reports")
assert.match(phone, /data-usage-limit="claude"[^]*2 reports/, "recent readings from one place")
assert.match(phone, /data-pool-window="300:"[^>]*data-pool-left="73"[^>]*data-pooled="2"/, "the 5-hour pool: 58 and 88")
assert.match(phone, /data-pool-window="10080:"[^>]*data-pooled="2"/)
assert.match(phone, /data-pool-window="10080:Opus"/, "a model's own window too")
assert.match(phone, /personal · ahead of pace/, "a window one account reads names it")
assert.equal((phone.match(/<button[^>]*data-pool-segment=/g) ?? []).length, 2 * (2 + 2), "every pooled account a segment in the bar and a row under it, each opening its card")
assert.match(phone, /min-h-11/, "a row a finger's height")
assert.match(phone, /data-pace-at=/, "the pace's gap")
assert.match(phone, /data-meter-refill/, "what the next reset gives back")
assert.match(phone, /team@example.com<[^]*Team · Read 12m ago/, "a reading's age once it matters")
assert.doesNotMatch(phone, /% used/)
assert.match(phone, /aria-pressed="true"[^>]*>30 days</, "the span: 30 days unless chosen")
assert.match(phone, />24 hours<[^]*>7 days</)
assert.match(phone, /data-phone-usage-total="true">≈ \$[\d,]+</, "the span's spend, marked as partly estimated")
assert.match(phone, /data-usage-chart="month"/, "the desk's own chart, from the digests")
assert.match(phone, />Studio Mac<[^]*>Cloud machines</)
// A window's rows are one grid, so the figures are a column with one right edge: the names as wide as the longest,
// the figures as wide as the widest and right-aligned, the reset whatever is left, so it gives way before a name.
assert.match(phone, /data-pool-rows="true"/)
assert.match(phone, /class="grid grid-cols-\[minmax\(0,max-content\)_auto_minmax\(0,1fr\)\] gap-x-3" data-pool-rows="true"/)
assert.match(phone, /col-span-full grid min-h-11 grid-cols-subgrid/, "each row a subgrid of its window's")
assert.match(phone, /class="justify-self-end whitespace-nowrap tabular[^"]*" data-pool-account-left="true">58% left</)
// Under a finger it's a screen of its own, titled Usage, Back to Settings.
const screen = renderToStaticMarkup(<UsageFrame onBack={() => undefined}><UsageScreen read={{ kind: "read", answer: { places: [] }, at: pooledAt }} /></UsageFrame>)
assert.match(screen, /aria-label="Back to Settings"[^]*<h1[^>]*>Usage<\/h1>/)
assert.match(screen, /No recent plan limits[^]*Settings › Usage/)
assert.doesNotMatch(screen, /data-usage-limit=|data-usage-place=|signed out/i)
assert.match(renderToStaticMarkup(<UsageScreen read={{ kind: "failed", why: "The account couldn't be reached." }} />), /Usage couldn(&#x27;|')t be read/)

console.log("Account limits render grouped by harness as one meter: what's left, the pace's gap, resets, balances, and nothing beside the name")
