import assert from "node:assert/strict"

// What the model picker says beside a model (its quota left, its price tier) and what ←/→ on its row does.

// The renderer state layer is React-free, but modules read `window` at load.
Object.assign(globalThis, {
  window: {
    mako: {},
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
    location: { search: "" },
  },
})

const { listPrice, priceTier } = await import("../packages/host/src/contracts/model-prices.ts")
const { estimateUsageCost } = await import("../packages/host/src/usage/pricing.ts")
const { accountQuota, modelPrice, modelQuota, quotaLow, quotaWords } = await import("../src/lib/model-readings.ts")
const { composerSettingsInput, stepComposerReasoning } = await import("../src/state/composer-settings.ts")
type HarnessProfile = import("../src/lib/types.ts").HarnessProfile
type AccountUsage = import("../src/lib/types.ts").AccountUsage

// One price table: the host's estimate reads the contract's list price.
assert.deepEqual(listPrice("claude-opus-5-5"), listPrice("anthropic/claude-opus-5-5-high"))
assert.equal(estimateUsageCost("claude-opus-5-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }), listPrice("claude-opus-5-5")?.input)
assert.equal(listPrice("some-local-model"), null)
// Antigravity's store names some calls' models as the picker shows them, and its orchestrator routes by their own ids.
const at = Date.UTC(2026, 11, 2)
assert.deepEqual(listPrice("Gemini 4 Neon (High)", at), listPrice("gemini-4-neon", at))
assert.deepEqual(listPrice("Gemini 3.8 Flash (Medium)", at), listPrice("gemini-3.8-flash", at))
assert.deepEqual(listPrice("gemini-pro-orchestrator-neon", at), listPrice("gemini-4-neon", at))
assert.deepEqual(listPrice("gemini-pro-orchestrator-argon", at), listPrice("gemini-4-argon", at))
assert.deepEqual(listPrice("gemini-pro-orchestrator-g1-pro", at), listPrice("gemini-4-argon", at))
assert.deepEqual(listPrice("gemini-pro-orchestrator", at), listPrice("gemini-4-carbon", at))
assert.deepEqual(listPrice("gemini-4-hydrogen-orchestrator", at), listPrice("gemini-4-hydrogen", at))
assert.deepEqual(listPrice("Claude Opus 4.6 (Thinking)", at), listPrice("claude-opus-4-6", at))
assert.equal(listPrice("gemini-pro-orchestrator-x", at), null, "an orchestrator route Mako doesn't know isn't guessed")

// The tier scale, cheapest to dearest, the same across harnesses.
assert.equal(priceTier(listPrice("claude-haiku-5-5")!), 1)
assert.equal(priceTier(listPrice("claude-sonnet-5-5")!), 2)
assert.equal(priceTier(listPrice("claude-opus-5-5")!), 3)
assert.equal(priceTier(listPrice("claude-fable-5")!), 4)
assert.equal(priceTier(listPrice("gpt-6-luna")!), 1)
assert.equal(modelPrice("unknown-model"), undefined)
assert.match(modelPrice("claude-opus-5-5")!.title, /^At API prices: \$4\.00 input, \$20 output per million tokens \(prices of \d{4}-\d{2}-\d{2}\)$/)

// Quota: the fullest window that applies; a scoped one counts only for the models it names.
const now = Date.UTC(2026, 11, 2, 12)
const hour = 3_600_000
const usage: AccountUsage = {
  status: "ok",
  windows: [
    { usedPercent: 38, windowMinutes: 300, resetsAt: now + 2 * hour },
    { usedPercent: 12, windowMinutes: 10_080, resetsAt: now + 72 * hour },
    { usedPercent: 81, windowMinutes: 10_080, resetsAt: now + 72 * hour, scope: "Opus" },
  ],
}
const opus = modelQuota(usage, { id: "claude-opus-5-5", label: "Opus 5.5" }, now)
assert.deepEqual(opus && { kind: opus.kind, percent: opus.kind === "left" ? opus.percent : -1, scope: opus.window.scope }, { kind: "left", percent: 19, scope: "Opus" })
const sonnet = modelQuota(usage, { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, now)
assert.equal(sonnet?.kind === "left" && sonnet.percent, 62)
assert.equal(quotaWords(sonnet!, now).text, "62% left")
assert.equal(quotaWords(sonnet!, now).title, "62% of the 5-hour limit left")
assert.equal(quotaLow(sonnet!), false)
// The account's own room, which a harness's list says once at its head, leaves scoped windows out.
const account = accountQuota(usage, now)
assert.deepEqual(account && { kind: account.kind, percent: account.kind === "left" ? account.percent : -1, scope: account.window.scope }, { kind: "left", percent: 62, scope: undefined })

// Spent: out until its reset, in the warning hue; past its reset it has emptied.
const spent: AccountUsage = { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: now + hour }] }
const out = modelQuota(spent, { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }, now)!
assert.equal(out.kind, "out")
assert.match(quotaWords(out, now).text, /^out until \d{1,2}:\d{2}/)
assert.equal(quotaLow(out), true)
assert.equal(modelQuota(spent, { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }, now + 2 * hour)?.kind, "left")
assert.equal(modelQuota({ status: "unavailable" }, { id: "x", label: "X" }, now), undefined)
assert.equal(modelQuota({ status: "ok", windows: [] }, { id: "x", label: "X" }, now), undefined)

// ←/→ on a row: the model's reasoning one level down or up, the model made the composer's first.
const effort = (current: string, values: string[]) => ({
  kind: "select" as const,
  id: "effort",
  label: "Reasoning",
  role: "reasoning" as const,
  current,
  values: values.map((value) => ({ value, label: value })),
})
const profile: HarnessProfile = {
  id: "claude",
  label: "Claude Code",
  available: true,
  transport: "acp",
  models: [
    { id: "opus", label: "Opus 5", options: [effort("high", ["low", "medium", "high", "max"])] },
    { id: "sonnet", label: "Sonnet 5", options: [effort("medium", ["low", "medium"])] },
    { id: "haiku", label: "Haiku 4.5", options: [] },
  ],
  settings: { model: "opus" },
}
const target = { kind: "new" as const, harness: "claude", cwd: "/repo" }
const level = () => {
  const { resolved, model } = composerSettingsInput(target, profile)
  return `${model?.id}:${String(resolved.settings.options?.effort ?? model?.options.find((option) => option.id === "effort")?.current)}`
}
assert.equal(level(), "opus:high")
assert.equal(stepComposerReasoning(target, "opus", 1, profile), true)
assert.equal(level(), "opus:max")
assert.equal(stepComposerReasoning(target, "opus", 1, profile), false, "past the top the key is the menu's")
assert.equal(level(), "opus:max")
assert.equal(stepComposerReasoning(target, "opus", -1, profile), true)
assert.equal(stepComposerReasoning(target, "opus", -1, profile), true)
assert.equal(level(), "opus:medium")

// Another model's row: it becomes the composer's model and steps from its own level.
assert.equal(stepComposerReasoning(target, "sonnet", -1, profile), true)
assert.equal(level(), "sonnet:low")
assert.equal(stepComposerReasoning(target, "sonnet", -1, profile), false, "at the bottom, ArrowLeft is the menu's (it closes a list)")
assert.equal(level(), "sonnet:low")

// A model with no reasoning levels takes no key and isn't chosen by one.
assert.equal(stepComposerReasoning(target, "haiku", 1, profile), false)
assert.equal(level(), "sonnet:low")

console.log("model readings ok")
