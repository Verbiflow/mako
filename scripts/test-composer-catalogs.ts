import { recordedCatalog } from "./model-catalogs"
import assert from "node:assert/strict"
import { normalizeClaudeModels, normalizeCodexModels, normalizeDevinModels, normalizeGrokModels, normalizeOpenCodeModels, normalizeAcpOptions } from "@mako/sessions/model-catalog"
import { normalizeCursorSdkModels, cursorSdkSelection } from "@mako/sessions"
import { resolveModelLaunch, resolveSessionSettings, type SessionModel } from "@mako/sessions/settings"
import { codexCollaborationMode, codexWireSettings } from "@mako/host/harnesses/codex/settings"
import { ClaudeTuningSchema } from "@mako/host/harnesses/claude/input"
import { inlineOptions } from "../src/lib/inline-options"

function controls(model: SessionModel) {
  const resolved = resolveSessionSettings({ models: [model], context: "new", phase: "launch", overrides: { model: model.id } })
  return inlineOptions(model.options, resolved.options, model)
}

const [codex] = normalizeCodexModels({ data: [{
  model: "one", supportedReasoningEfforts: ["medium", "xhigh", "max", "ultra"].map(reasoningEffort => ({ reasoningEffort })),
  defaultReasoningEffort: "xhigh", additionalSpeedTiers: ["fast", "ultrafast"],
}] }).models
assert.deepEqual(controls(codex).effort?.values.map(item => item.label), ["Medium", "Extra high", "Max", "Ultra"])
assert.equal(controls(codex).effort?.level, 1)
assert.equal(controls(codex).speedMenu?.values.length, 3)
const request = { model: codex.id, options: { effort: "ultra", serviceTier: "ultrafast", plan: true } }
assert.equal(codexWireSettings(request).serviceTier, "ultrafast")
assert.equal(codexCollaborationMode(request, undefined).collaborationMode?.settings.reasoning_effort, "ultra")

const [claude] = normalizeClaudeModels([{ value: "two", supportsEffort: true, supportedEffortLevels: ["low", "high", "max"], supportsFastMode: false }]).models
assert.equal(controls(claude).effortMenu?.level, -1)
assert.equal(controls(claude).speedMenu, undefined)
assert.equal(ClaudeTuningSchema.safeParse({ effort: "ultra" }).success, false)
assert.equal(ClaudeTuningSchema.safeParse({ effort: "max" }).success, true)

const [cursor] = normalizeCursorSdkModels([{ id: "three", displayName: "Three", parameters: [
  { id: "thought_level", values: [{ value: "a" }, { value: "b" }] },
  { id: "fast", values: [{ value: "true" }, { value: "false" }] },
] }]).models
assert.deepEqual(cursorSdkSelection({ model: cursor.id, options: { effort: "b", fast: true, plan: true } }, [cursor])?.selection.params,
  [{ id: "thought_level", value: "b" }, { id: "fast", value: "true" }])

const [grok] = normalizeGrokModels("* four", { models: { four: { info: { reasoning_effort: "s", reasoning_efforts: [{ value: "s", label: "Short" }, { value: "l", label: "Long" }] } } } }).models
assert.equal(controls(grok).effort?.values[1].label, "Long")
const [devin] = normalizeDevinModels({ families: [{ slug: "five", variants: [{ model_uid: "five-high" }, { model_uid: "five-high-fast" }, { model_uid: "five-low" }] }] }).models
assert.equal(resolveModelLaunch([devin], { model: devin.id, options: { effort: "high", fast: true } }).model, "five-high-fast")
assert.throws(() => resolveModelLaunch([devin], { model: devin.id, options: { effort: "low", fast: true } }))
const [open] = normalizeOpenCodeModels([{ providerID: "vendor", id: "six", variants: { light: {}, deep: {} } }]).models
assert.equal(controls(open).effortMenu?.values[1].value, "deep")
const [thinking] = normalizeAcpOptions([{ id: "thought_level", name: "Thinking", type: "select", currentValue: "brief", options: [{ value: "brief", name: "Brief" }, { value: "long", name: "Long" }] }])
assert.equal(thinking.wireId, "thought_level")
assert.equal(thinking.role, "reasoning")
assert.equal(controls({ id: "seven", label: "Seven", options: [thinking] }).effort?.level, 0)

const reversed = recordedCatalog("grok")!.models.find(model => model.id === "grok-4.7")!
assert.deepEqual(controls(reversed).effort?.values.map(item => item.value), ["low", "medium", "high", "xhigh"])
assert.equal(controls(reversed).effort?.level, 2)
const persistent = recordedCatalog("codex")!.models.find(model => model.id === "gpt-6.3-astra")!
assert.equal(controls(persistent).effort?.values.at(-1)?.value, "persistent")
