import assert from "node:assert/strict"

// The renderer state layer is React-free, but modules read `window` at load.
const savedWindow = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => key === "mako.prefs.v1" ? JSON.stringify({
      theme: "light", agentsEditRules: true, harnessDefaultsReset: true, notifyReady: false,
      providerSettings: { claude: { source: "saved", settings: { model: "other" } } },
      modelLoadout: [{ harness: "claude", model: "other" }],
    }) : null,
    setItem(key: string, value: string) { savedWindow.set(key, value) },
  },
  window: {
    mako: {},
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
    location: { search: "" },
  },
})

const {
  composerModelLabel,
  composerModelSummary,
  composerProfile,
  currentSettingsTarget,
  settingsForSend,
  settingsTargetKey,
  resolveComposerSettingsInput,
  resolveSettingsTarget,
  threadSettingsTarget,
} = await import("../src/state/composer-settings.ts")
const { beginStart } = await import("../src/state/acp-start.ts")
const { personNow } = await import("../src/state/screen-origin.ts")
const { acpStore } = await import("../src/state/acp-state.ts")
const { threadsStore } = await import("../src/state/thread-store.ts")
type HarnessProfile = import("../src/lib/types.ts").HarnessProfile
type JsonValue = import("../packages/host/src/contracts/json.ts").JsonValue
type PreferenceValues = import("@mako/host/contracts/preferences").PreferenceValues
type ThreadRef = import("../src/lib/types.ts").ThreadRef

const { prefsStore: initial } = await import("../src/state/prefs.ts")
assert.equal(initial.get().theme, "dark", "first paint cannot assume the last window's identity")
assert.equal(initial.get().agentsEditRules, false)
assert.equal(initial.get().notifyReady, false, "local settings survive migration")
assert.deepEqual(initial.get().providerSettings, {})
assert.ok(!("modelLoadout" in initial.get()))

const cwd = "/repo"
const profile: HarnessProfile = {
  id: "claude",
  label: "Claude Code",
  available: true,
  transport: "acp",
  models: [{ id: "opus", label: "Opus 5", options: [] }],
  settings: { model: "opus" },
}

function label(
  target: ReturnType<typeof resolveSettingsTarget>,
  session?: { model?: string },
  reporting = false
): string {
  const { resolved, model } = resolveComposerSettingsInput({
    target,
    profile,
    session,
  })
  return (
    model?.label ??
    (resolved.model.kind === "known" ? resolved.model.value : undefined) ??
    composerModelLabel({ target, profile, reporting })
  )
}

// A fresh composer shows the provider default before the send.
const fresh = resolveSettingsTarget({ harness: "claude", workspace: cwd })
assert.deepEqual(fresh, { kind: "new", harness: "claude", cwd })
assert.equal(label(fresh), "Opus 5")

// Sending creates a starting conversation. It carries the target the send
// resolved with, and the composer keeps resolving through that target, so the
// label cannot change between pressing Enter and the provider's first report.
threadsStore.set({ composerHarness: "claude" })
const starting = beginStart(personNow(), {
  harness: "claude",
  cwd,
  blocks: [{ type: "user", text: "hello" }],
  hiddenUserPrompt: null,
})
assert.equal(starting.settingsTarget.kind, "new")
assert.equal(acpStore.get().activeKey, starting.key)
assert.deepEqual(currentSettingsTarget("claude"), starting.settingsTarget)
const duringStart = resolveSettingsTarget({
  harness: "claude",
  live: {
    id: starting.key,
    harness: "claude",
    cwd,
    settingsTarget: starting.settingsTarget,
  },
  workspace: cwd,
})
assert.equal(duringStart, starting.settingsTarget)
assert.equal(label(duringStart), "Opus 5")

// Without that target the same conversation resolves as an existing session
// with no settings: the provider's default, not the saved choice the send was
// built from, which is the flicker this guards.
const asExisting = resolveSettingsTarget({
  harness: "claude",
  live: { id: starting.key, harness: "claude", cwd },
  workspace: cwd,
})
assert.equal(asExisting.kind, "live")
const unrecorded = resolveComposerSettingsInput({
  target: asExisting,
  profile,
  session: {},
}).resolved.model
assert.deepEqual(unrecorded, { kind: "known", value: "opus", source: "provider" })
assert.equal(
  resolveComposerSettingsInput({
    target: asExisting,
    profile: { ...profile, settings: undefined },
    session: {},
  }).resolved.model.kind,
  "unknown",
  "a profile without defaults leaves an unrecorded model unknown"
)

// The destination reports the model. A local store at the same path and the local provider's defaults have no say.
{
  const { applyLiveSnapshot, hydrateLiveSummaries } = await import("../src/state/live-recovery.ts")
  const remote: import("../src/lib/types.ts").LiveSnapshot = {
    session: { id: starting.key, harness: "claude", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    elsewhere: "build-box", elsewhereKind: "runtime", threadPath: "/same/path",
    revision: 1, createdAt: 1, blocks: [], base: null, requests: [], permissions: [],
  }
  applyLiveSnapshot(remote)
  const target = currentSettingsTarget("claude")
  assert.ok(target.kind === "live" && target.elsewhere === "build-box")
  assert.notEqual(settingsTargetKey(target), settingsTargetKey({ kind: "thread", path: "/same/path", cwd, harness: "claude" }))
  assert.equal(resolveComposerSettingsInput({ target, profile }).resolved.model.kind, "unknown")
  assert.deepEqual(await settingsForSend(target), {})
  const tuned = { model: "owner-only", options: { effort: "high" } }
  const reported = { ...remote, revision: 2, elsewhere: undefined, session: { ...remote.session, settings: tuned } }
  applyLiveSnapshot(reported)
  assert.deepEqual(await settingsForSend(currentSettingsTarget()), tuned)
  acpStore.set({ activeKey: null })
  const resumed = { model: "resumed", options: { effort: "low" } }
  hydrateLiveSummaries([{ ...reported, revision: 3, session: { ...reported.session, settings: resumed } }], "reconnect")
  assert.deepEqual(await settingsForSend(target), resumed)
}

// Device choices are independent of both the local defaults and the other device's same-named account.
{
  const { deviceStartLoadout, placeHarnessFix } = await import("../src/state/device-harness-fix.ts")
  const { chooseDeviceSetting } = await import("../src/state/device-harnesses.ts")
  const catalog = { harnesses: [{ harness: "fixture", ready: true, models: [{ id: "deep" }], accounts: [{ name: "work" }] }] }
  const reading = Promise.withResolvers<typeof catalog>()
  assert.ok(window.mako)
  Object.assign(window.mako, { deviceHarnesses: () => reading.promise })
  chooseDeviceSetting("one", "fixture", "model", "deep")
  chooseDeviceSetting("one", "fixture", "account", "work")
  const pending = deviceStartLoadout("one", "fixture")
  placeHarnessFix("one", "Desk", { kind: "defaults", choice: "account", harness: "fixture", line: "" })
  reading.resolve(catalog)
  assert.equal(await pending, undefined, "a change during preflight holds the send")
  assert.deepEqual(await deviceStartLoadout("one", "fixture"), { device: "one", tuning: { model: "deep" } })
  assert.deepEqual(await deviceStartLoadout("two", "fixture"), { device: "two", tuning: {} })
}

// A stored target from another provider is never borrowed.
const foreign = resolveSettingsTarget({
  harness: "codex",
  live: {
    id: starting.key,
    harness: "claude",
    cwd,
    settingsTarget: starting.settingsTarget,
  },
  workspace: cwd,
})
assert.deepEqual(foreign, { kind: "new", harness: "codex", cwd })

// Resuming a thread keeps resolving through that thread's own settings.
const ref: ThreadRef = {
  harness: "claude",
  nativeId: "native-1",
  path: "/sessions/one.jsonl",
  cwd,
  model: "opus",
}
const resumed = beginStart(personNow(), {
  settingsTarget: threadSettingsTarget(ref),
  harness: "claude",
  cwd,
  threadPath: ref.path,
  blocks: [],
  hiddenUserPrompt: null,
})
const resuming = resolveSettingsTarget({
  harness: "claude",
  ref,
  live: {
    id: resumed.key,
    harness: "claude",
    cwd,
    path: ref.path,
    settingsTarget: resumed.settingsTarget,
  },
})
assert.deepEqual(resuming, threadSettingsTarget(ref))
assert.equal(label(resuming, { model: ref.model }), "Opus 5")

// The fallback copy names the actual state instead of blaming the provider.
const thread = threadSettingsTarget(ref)
assert.equal(
  composerModelLabel({ target: thread, profile, reporting: true }),
  "Loading model…"
)
assert.equal(
  composerModelLabel({ target: thread, profile, reporting: false }),
  "Model not recorded"
)
assert.equal(
  composerModelLabel({ target: fresh, profile, reporting: false }),
  "Choose a model"
)
assert.equal(
  composerModelLabel({ target: thread, profile: undefined, reporting: false }),
  "Loading model…"
)
assert.equal(
  composerModelLabel({
    target: thread,
    profile: { ...profile, available: false, pending: true, models: [] },
    reporting: false,
  }),
  "Loading model…"
)
assert.equal(
  composerModelLabel({
    target: thread,
    profile: { ...profile, available: false, models: [], error: "not installed" },
    reporting: true,
  }),
  "Model unavailable"
)
assert.equal(
  composerModelLabel({
    target: fresh,
    profile,
    error: "Model settings could not be loaded",
    reporting: true,
  }),
  "Model unavailable"
)

// Until the folder's own reading lands, the chip reads the harness's held catalog: the model already known shows at
// once, never "Loading model…" for as long as the folder's read waits on the host. The folder's reading wins once it
// lands, and a folder that answered (even unavailable) is never covered by another's.
{
  const pending: HarnessProfile = { ...profile, available: false, pending: true, models: [] }
  assert.equal(composerProfile(undefined, profile), profile, "an unread folder reads the harness's held catalog")
  assert.equal(composerProfile(pending, profile), profile, "a pending folder reads the harness's held catalog")
  assert.equal(composerProfile(undefined, undefined), undefined, "nothing held anywhere stays unread")
  const own: HarnessProfile = { ...profile, models: [{ id: "sonnet", label: "Sonnet 5", options: [] }], settings: { model: "sonnet" } }
  assert.equal(composerProfile(own, profile), own, "the folder's own reading wins")
  const failed: HarnessProfile = { ...profile, available: false, models: [], error: "not installed" }
  assert.equal(composerProfile(failed, profile), failed, "a folder that answered unavailable says so")
  // A live session that has not reported its model, with the folder's read still out: the held catalog's default.
  const { resolved, model } = resolveComposerSettingsInput({ target: thread, profile: composerProfile(undefined, profile), session: {} })
  assert.equal(model?.label ?? (resolved.model.kind === "known" ? resolved.model.value : undefined), "Opus 5")
}

console.log("composer settings: starting conversations keep their send target")

// A running ACP session reports which of its current model's options it can
// change. Another model's options are not "fixed for this session": choosing
// that model switches the session, so its catalog options stay editable. The
// Cursor picker once showed Grok 4.6's effort as unchangeable while the
// session was still on Fable, which was never true.
{
  const cursor: HarnessProfile = {
    id: "cursor",
    label: "Cursor",
    available: true,
    transport: "acp",
    models: [
      {
        id: "claude-fable-5-1",
        label: "Claude Fable 5.1",
        options: [
          { kind: "select", id: "effort", label: "Effort", role: "reasoning", values: [{ value: "high", label: "High" }] },
          { kind: "select", id: "thinking", label: "Thinking", values: [{ value: "true", label: "On" }] },
        ],
      },
      {
        id: "grok-4.6",
        label: "Grok 4.6",
        options: [
          { kind: "select", id: "effort", label: "Effort", role: "reasoning", values: [{ value: "high", label: "High" }, { value: "xhigh", label: "Extra High" }] },
          { kind: "select", id: "fast", label: "Fast", role: "speed", values: [{ value: "true", label: "Fast" }, { value: "false", label: "Off" }] },
        ],
      },
    ],
    settings: { model: "claude-fable-5-1" },
  }
  const target = { kind: "live" as const, id: "live-1", harness: "cursor", cwd }
  const live = {
    options: [
      { kind: "select" as const, id: "effort", wireId: "effort", label: "Effort", role: "reasoning" as const, current: "high", values: [{ value: "high", label: "High" }] },
    ],
  }
  const session = { model: "claude-fable-5-1", options: { effort: "high", thinking: "true" } }
  const current = resolveComposerSettingsInput({ target, profile: cursor, session, live })
  assert.equal(current.model?.id, "claude-fable-5-1")
  assert.equal(current.options.find((option) => option.id === "effort")?.disabledReason, undefined)
  assert.equal(
    current.options.find((option) => option.id === "thinking")?.disabledReason,
    "Thinking cannot be changed in this running session."
  )
  const switched = resolveComposerSettingsInput({
    target,
    profile: cursor,
    session,
    live,
    overrides: { model: "grok-4.6", options: { effort: "xhigh" } },
  })
  assert.equal(switched.model?.id, "grok-4.6")
  assert.deepEqual(
    switched.options.map((option) => [option.id, option.disabledReason]),
    [["effort", undefined], ["fast", undefined]]
  )
  assert.deepEqual(switched.resolved.issues, [])
  assert.deepEqual(switched.resolved.settings, { model: "grok-4.6", options: { effort: "xhigh" } })
  assert.equal(switched.resolved.options.fast?.kind, "unknown", "an option without a default is chosen by the user, never invented")

  const { optionLabel } = await import("../src/components/composer/settings-source.ts")
  const speed = switched.options.find((option) => option.id === "fast")
  const effort = switched.options.find((option) => option.id === "effort")
  assert.ok(speed)
  assert.ok(effort?.kind === "select", "effort is offered as a choice of levels")
  assert.equal(optionLabel(speed, { kind: "unknown" }), "Speed not reported", "the control is offered; the provider has simply not said")
  assert.equal(optionLabel(effort, { kind: "known", value: "xhigh", source: "override" }), "Extra High reasoning")
  assert.equal(
    optionLabel({ ...effort, values: [{ value: "high", label: "High Effort" }] }, { kind: "known", value: "high", source: "session" }),
    "High Effort",
    "a value that already names its noun is not given a second one"
  )
  assert.equal(optionLabel(speed, { kind: "known", value: "true", source: "session" }), "Fast")
}

// The role cycle walks only the provider's own values: effort steps through
// the select's choices, speed flips its boolean, and an unreported role is
// a no-op rather than an invented toggle.
{
  const { cycleComposerRole } = await import("../src/state/composer-settings.ts")
  const { providerStore, providerProfileKey } = await import("../src/state/providers.ts")
  const { prefsStore, setPref } = await import("../src/state/prefs.ts")
  const harnessed: HarnessProfile = {
    ...profile,
    models: [
      {
        id: "opus",
        label: "Opus 5",
        options: [
          {
            id: "effort",
            label: "Effort",
            kind: "select",
            role: "reasoning",
            values: [
              { value: "low", label: "Low" },
              { value: "high", label: "High", default: true },
            ],
          },
          { id: "fast", label: "Fast", kind: "boolean", role: "speed" },
        ],
      },
    ],
  }
  providerStore.set({
    contexts: { [providerProfileKey("claude", cwd)]: harnessed },
  })
  threadsStore.set({ composerHarness: "claude", viewing: null, opening: null })
  setPref("settingsOverrides", {})
  setPref("providerSettings", {})
  assert.equal(cycleComposerRole("reasoning"), "Low")
  assert.equal(cycleComposerRole("reasoning"), "High")
  assert.equal(cycleComposerRole("reasoning"), "Low")
  const overrides = prefsStore.get().settingsOverrides
  assert.equal(
    Object.values(overrides)[0]?.options?.effort,
    "low",
    "the cycle lands as the same override the picker writes"
  )
  assert.equal(cycleComposerRole("speed"), "on")
  assert.equal(cycleComposerRole("speed"), "off")
  assert.equal(
    Object.values(prefsStore.get().settingsOverrides)[0]?.options?.fast,
    false
  )
  providerStore.set({ contexts: {} })
}
console.log("composer settings: role cycling walks only reported options")

// The list in effect over the harness order (`model-order.ts`): a harness gone is dropped, a missing default row is
// put ahead of its pins or where the order places it, and a list an older build reordered by harness alone is regrouped.
{
  const { modelOrder, savedModelOrder, entryFromWords, entryWords } = await import("../packages/host/src/contracts/model-order.ts")
  const order = ["claude", "codex", "cursor"]
  assert.deepEqual(modelOrder(undefined, order), [{ harness: "claude" }, { harness: "codex" }, { harness: "cursor" }])
  assert.deepEqual(
    modelOrder([{ harness: "gone" }, { harness: "codex", model: "gpt" }, { harness: "claude" }, { harness: "claude" }], ["codex", "claude", "cursor"]),
    [{ harness: "codex" }, { harness: "codex", model: "gpt" }, { harness: "claude" }, { harness: "cursor" }]
  )
  assert.deepEqual(
    modelOrder([{ harness: "codex" }, { harness: "claude", model: "opus" }, { harness: "claude" }], order),
    [{ harness: "claude", model: "opus" }, { harness: "claude" }, { harness: "codex" }, { harness: "cursor" }],
    "the harness order wins, and a pin may stand above its default"
  )
  assert.deepEqual(savedModelOrder(modelOrder(undefined, order), order), { harnessOrder: null, models: null })
  assert.deepEqual(savedModelOrder([{ harness: "codex" }, { harness: "claude" }], order), { harnessOrder: ["codex", "claude", "cursor"], models: null })
  assert.deepEqual(entryFromWords("opencode:anthropic/claude:1"), { harness: "opencode", model: "anthropic/claude:1" })
  assert.equal(entryWords({ harness: "claude" }), "claude")
}
console.log("composer settings: your models read over the harness order")

// Your models: each signed-in harness's default, the person's pins after them, one order; a pin lands once and never
// repeats a default, a drag moves it, ⌃⌘ takes the row in that place, and a same-harness pick writes the model the
// picker would.
{
  const { applyModelOrder, applyModelSlot, currentModelOrder, modelRows, moveModel, pinModel, unpinModel } = await import("../src/state/model-order.ts")
  const { providerStore, providerProfileKey } = await import("../src/state/providers.ts")
  const { prefsStore, setPref } = await import("../src/state/prefs.ts")
  const writes: Array<[string, unknown]> = []
  // The stub window at the top holds `mako` as a plain object; this fills in the bridge calls the list makes.
  const bridge = globalThis.window.mako
  assert.ok(bridge)
  Object.assign(bridge, {
    savedHarnessOrder: async () => [],
    saveHarnessOrder: async (order: string[]) => void writes.push(["harnessOrder", order]),
    setPreference: async (name: string, value: JsonValue | null) => {
      writes.push([name, value])
      return {}
    },
  })
  const both: HarnessProfile = { ...profile, models: [{ id: "opus", label: "Opus 5", options: [] }, { id: "sonnet", label: "Sonnet 5", options: [] }] }
  const codex: HarnessProfile = { ...profile, id: "codex", label: "Codex", models: [{ id: "gpt", label: "GPT", options: [] }], settings: { model: "gpt" } }
  providerStore.set({ profiles: { claude: both, codex }, contexts: { [providerProfileKey("claude", cwd)]: both } })
  acpStore.set({ conversations: {}, activeKey: null })
  threadsStore.set({ composerHarness: "claude", viewing: null, opening: null })
  setPref("settingsOverrides", {})
  setPref("providerSettings", {})
  applyModelOrder(undefined)
  const settle = () => new Promise((done) => setTimeout(done, 0))
  assert.deepEqual(currentModelOrder(), [{ harness: "claude" }, { harness: "codex" }], "never empty: each signed-in harness's default")
  pinModel("claude", "sonnet")
  pinModel("claude", "sonnet")
  pinModel("claude", "opus")
  await settle()
  assert.deepEqual(currentModelOrder(), [{ harness: "claude" }, { harness: "codex" }, { harness: "claude", model: "sonnet" }], "a pin lands once, and a default is never pinned")
  assert.deepEqual(writes.at(-1), ["models.order", currentModelOrder()])
  assert.deepEqual(modelRows(currentModelOrder(), providerStore.get().profiles).map((row) => row.slot), [1, 2, 3])
  moveModel(2, 0)
  await settle()
  assert.deepEqual(currentModelOrder(), [{ harness: "claude", model: "sonnet" }, { harness: "claude" }, { harness: "codex" }])
  assert.ok(writes.some(([name, value]) => name === "harnessOrder" && JSON.stringify(value) === "[]"), "Mako's own harness order is saved as none")
  moveModel(2, 0)
  await settle()
  assert.ok(writes.some(([name, value]) => name === "harnessOrder" && JSON.stringify(value) === JSON.stringify(["codex", "claude"])), "a harness counts at its first row")
  moveModel(0, 2)
  await settle()
  applyModelSlot(1)
  const { resolveComposerSettings, currentSettingsTarget } = await import("../src/state/composer-settings.ts")
  assert.equal(resolveComposerSettings(currentSettingsTarget()).settings.model, "sonnet", "a same-harness pick is the composer's model")
  assert.deepEqual(prefsStore.get().providerSettings, {}, "and only that conversation's: the harness's default is Settings' to change")
  unpinModel({ harness: "claude", model: "sonnet" })
  await settle()
  assert.equal(currentModelOrder().length, 2)
  assert.deepEqual(writes.at(-1), ["models.order", null], "with nothing pinned, the harness order alone says the list")
  providerStore.set({ contexts: {} })
}
console.log("composer settings: your models fill, pin, order and apply")

// A default chosen in Settings is kept; choosing the recommendation again
// saves nothing, so the harness follows Mako's next recommendation.
{
  const { saveHarnessDefaults } = await import("../src/state/composer-settings.ts")
  const { prefsStore, setPref } = await import("../src/state/prefs.ts")
  const reasoning = {
    id: "effort",
    label: "Effort",
    kind: "select" as const,
    role: "reasoning" as const,
    values: [{ value: "medium", label: "Medium" }, { value: "high", label: "High" }],
  }
  const recommended = {
    ...profile,
    settings: { model: "opus", options: { effort: "high" } },
    models: [{ id: "opus", label: "Opus", options: [reasoning] }, { id: "sonnet", label: "Sonnet", options: [reasoning] }],
  }
  setPref("providerSettings", {})
  saveHarnessDefaults("claude", { model: "sonnet", options: { effort: "medium" } }, recommended)
  assert.equal(prefsStore.get().providerSettings.claude?.settings.model, "sonnet", "a different model is the person's own default")
  saveHarnessDefaults("claude", { model: "opus", options: { effort: "medium" } }, recommended)
  assert.equal(prefsStore.get().providerSettings.claude?.settings.options?.effort, "medium", "so is the recommended model at another level")
  saveHarnessDefaults("claude", { model: "opus", options: { effort: "high" } }, recommended)
  assert.equal(prefsStore.get().providerSettings.claude, undefined, "the recommendation itself is not saved as the person's own")
}
console.log("composer settings: choosing the recommended default keeps following it")

// Stale pinned models remain removable, but neither shortcut nor picker may change intent using a model absent from
// the current workspace discovery.
{
  const { applyModelOrder, applyModelSlot, currentModelOrder, readyModel, rowAvailability, unpinModel } = await import("../src/state/model-order.ts")
  const { providerStore, providerProfileKey } = await import("../src/state/providers.ts")
  const { prefsStore } = await import("../src/state/prefs.ts")
  const { registeredHarnessIds } = await import("./registered-harnesses.ts")
  const settle = () => new Promise((done) => setTimeout(done, 0))
  for (const harness of registeredHarnessIds()) {
    const entry = { harness, model: "native-variant" }
    const target = { kind: "new" as const, harness, cwd: "" }
    const ready: HarnessProfile = { ...profile, id: harness, models: [{ id: "current", label: "Current model", options: [], variants: [{ id: "native-variant", label: "Native variant", values: {} }] }] }
    assert.equal(rowAvailability(entry, ready).kind, "ready")
    assert.equal(rowAvailability(entry, { ...ready, models: [], pending: true }).kind, "loading")
    assert.equal(rowAvailability(entry, { ...ready, stale: true }).kind, "ready", "a held list switches while the harness is asked again")
    assert.equal(rowAvailability(entry, { ...ready, available: false }).kind, "unavailable")
    assert.deepEqual(rowAvailability(entry, { ...ready, available: false, models: [], listingFailed: true, error: "The API did not answer." }), { kind: "unavailable", label: "native-variant", reason: "Its models didn't load. The API did not answer.", retry: true }, "signed in, a failed listing offers to ask again")
    const signedOut = rowAvailability(entry, { ...ready, available: false, error: "Not signed in" })
    assert.ok(signedOut.kind === "unavailable" && signedOut.retry === undefined, "signed out, it doesn't")
    assert.equal(rowAvailability(entry, { ...ready, configurationError: "Defaults unreported." }).kind, "ready", "a catalog that sends also switches")
    const refusing = { ...ready, models: ready.models.map((model) => ({ ...model, unavailable: "Needs an update." })) }
    assert.deepEqual(rowAvailability(entry, refusing), { kind: "unavailable", label: "Current model", reason: "Needs an update." })
    const missing = { ...ready, models: [] }
    providerStore.set({ profiles: { [harness]: ready }, contexts: { [providerProfileKey(harness, "")]: missing } })
    assert.equal(readyModel(entry, target), undefined, "workspace discovery wins over a stale global list")
    threadsStore.set({ composerHarness: harness, viewing: null, opening: null })
    applyModelOrder([entry, { harness }])
    const before = prefsStore.get().providerSettings
    applyModelSlot(1)
    assert.deepEqual(prefsStore.get().providerSettings, before, "an unavailable shortcut leaves the chosen model unchanged")
    assert.deepEqual(currentModelOrder()[0], entry, "a vanished model is not silently removed")
    providerStore.set({ contexts: { [providerProfileKey(harness, "")]: ready } })
    assert.equal(readyModel(entry, target)?.model, entry.model, "valid native variants retain their identity")
    const { chooseStartAccount, consumeStartAccount } = await import("../src/state/start-account.ts")
    const { accountsStore } = await import("../src/state/accounts.ts")
    const previous = accountsStore.get().accounts
    accountsStore.set({ accounts: [{ harness, name: "team", active: false }] })
    const team = { name: "team", label: "Team" }
    chooseStartAccount(harness, team)
    assert.equal(composerModelSummary(entry.model, ready).label, "Current model")
    assert.equal(composerModelSummary("unknown", ready).label, undefined)
    providerStore.set({ contexts: { [providerProfileKey(harness, "", "team")]: missing } })
    assert.equal(readyModel(entry, target), undefined, "a label from the default account cannot authorize a pinned choice")
    providerStore.set({ contexts: { [providerProfileKey(harness, "", "team")]: ready }, profiles: { [harness]: missing } })
    assert.equal(readyModel(entry, target)?.model, entry.model, "only the pinned account offers this model")
    accountsStore.set({ accounts: [] })
    providerStore.set({ contexts: { [providerProfileKey(harness, "", "team")]: missing }, profiles: { [harness]: ready } })
    assert.equal(readyModel(entry, target), undefined, "an unresolved account cannot borrow the default while account metadata loads")
    consumeStartAccount(harness, team)
    accountsStore.set({ accounts: previous })
    unpinModel(entry)
    await settle()
    assert.deepEqual(currentModelOrder(), [{ harness }])
  }
  providerStore.set({ profiles: {}, contexts: {} })
}
console.log("composer settings: every registered harness's pinned models refuse stale workspace models and preserve native variants")

// A remembered option the default model can't take yields to that model's
// defaults: Devin's default moved to Adaptive, which has no Fast mode, and a
// new draft carrying the old `fast` could not send.
{
  const devin: HarnessProfile = {
    ...profile,
    id: "devin",
    settings: { model: "adaptive" },
    models: [
      { id: "adaptive", label: "Adaptive", options: [] },
      { id: "swe-2", label: "SWE-2", options: [{ kind: "boolean", id: "fast", label: "Fast mode", role: "speed", current: false }] },
    ],
  }
  const target = { kind: "new" as const, harness: "devin", cwd }
  const remembered = resolveComposerSettingsInput({
    target,
    profile: devin,
    preference: { source: "saved", settings: { options: { fast: true } } },
  }).resolved
  assert.deepEqual(remembered.issues, [])
  assert.deepEqual(remembered.settings, { model: "adaptive" })
  const chosen = resolveComposerSettingsInput({
    target,
    profile: devin,
    overrides: { model: "adaptive", options: { fast: true } },
  }).resolved
  assert.equal(chosen.issues.length, 1, "a choice made in this draft still says why it can't send")
}
console.log("composer settings: remembered options the model lacks fall back to its defaults")

// A new Thread is named by the words of its first prompt, not its attachment markers.
{
  const { titleFromPrompt } = await import("../src/state/acp-start.ts")
  assert.equal(titleFromPrompt("[Attachment 1] Can you take care of this?", ["app.md"]), "Can you take care of this?")
  assert.equal(
    titleFromPrompt("Look at [Referenced conversation 1] again\n---\n[Referenced conversation 1] Fix the flaky build (codex)\nhistory…"),
    "Look at Fix the flaky build again"
  )
  assert.equal(titleFromPrompt("[Attachment 1]", ["tally-app.md"]), "tally-app.md")
  assert.equal(titleFromPrompt("", []), undefined)
}
console.log("composer settings: new Thread titles skip attachment markers")

// Explicit options belong to a model and target. Switching models must neither
// carry incompatible options forward nor erase choices when switching back.
{
  const { chooseComposerModel, chooseComposerOption, resolveComposerSettings, resetComposerSettings } =
    await import("../src/state/composer-settings.ts")
  const { providerStore, providerProfileKey } = await import("../src/state/providers.ts")
  const { prefsStore, setPref } = await import("../src/state/prefs.ts")
  const { registeredHarnessIds } = await import("./registered-harnesses.ts")
  for (const harness of registeredHarnessIds()) {
    const memoryProfile: HarnessProfile = {
      ...profile, id: harness, settings: { model: "one" },
      models: [
        { id: "one", aliases: ["native-one"], label: "One", options: [
          { id: "effort", label: "Effort", kind: "select", values: [
            { value: "low", label: "Low", default: true }, { value: "high", label: "High" },
          ] },
        ] },
        { id: "two", label: "Two", options: [
          { id: "fast", label: "Fast", kind: "boolean", current: false },
        ] },
      ],
    }
    providerStore.set({ contexts: { [providerProfileKey(harness, cwd)]: memoryProfile } })
    setPref("settingsOverrides", {})
    setPref("providerSettings", {})
    setPref("modelSettings", {})
    const draft = { kind: "new" as const, harness, cwd }
    chooseComposerModel(draft, "one")
    chooseComposerOption(draft, "effort", "high")
    chooseComposerModel(draft, "two")
    assert.deepEqual(resolveComposerSettings(draft).settings, { model: "two", options: { fast: false } })
    chooseComposerOption(draft, "fast", true)
    chooseComposerModel(draft, "native-one")
    assert.deepEqual(resolveComposerSettings(draft).settings, { model: "native-one", options: { effort: "high" } })
    chooseComposerModel(draft, "two")
    assert.equal(resolveComposerSettings(draft).settings.options?.fast, true)
    // A native observation is not copied into another session's remembered intent.
    const threadOne = { kind: "thread" as const, harness, cwd, path: "/one" }
    const threadTwo = { ...threadOne, path: "/two" }
    chooseComposerModel(threadOne, "one")
    assert.equal(resolveComposerSettings(threadOne).settings.options?.effort, "low")
    chooseComposerOption(threadOne, "effort", "high")
    chooseComposerModel(threadOne, "two")
    chooseComposerModel(threadOne, "one")
    assert.equal(resolveComposerSettings(threadOne).settings.options?.effort, "high")
    chooseComposerModel(threadTwo, "one")
    assert.equal(resolveComposerSettings(threadTwo).settings.options?.effort, "low")
    // Changed native choices remain an actionable issue rather than silent coercion.
    providerStore.set({ contexts: { [providerProfileKey(harness, cwd)]: {
      ...memoryProfile, models: [{ ...memoryProfile.models[0]!, options: [] }, memoryProfile.models[1]!],
    } } })
    assert.equal(resolveComposerSettings(threadOne).issues.length, 1)
    resetComposerSettings(threadOne)
    chooseComposerModel(threadOne, "one")
    assert.deepEqual(resolveComposerSettings(threadOne).issues, [])
    setPref("modelSettings", { ...prefsStore.get().modelSettings, "old-invalid-key": {} })
    resetComposerSettings(draft)
    assert.ok(Object.keys(prefsStore.get().modelSettings).length <= 256)
  }
  providerStore.set({ contexts: {} })
}
console.log("composer settings: per-model explicit choices restore across switches and stay scoped across the registry")

// A host event overtakes a delayed window read, then a second account has no saved choices.
{
  const { applyPreferences, loadPreferences } = await import("../src/state/account-preferences.ts")
  const { prefsStore, setPref } = await import("../src/state/prefs.ts")
  const { currentHarnessOrder } = await import("../src/state/harness-order.ts")
  const held = Promise.withResolvers<PreferenceValues>()
  const writes: string[] = []
  Object.assign(window.mako!, {
    preferences: () => held.promise,
    setPreference: async (key: string) => { writes.push(key); return { theme: "light" } },
  })
  const loading = loadPreferences()
  applyPreferences({
    theme: "light", "agents.editRules": true, harnessOrder: ["codex", "claude"],
    "models.defaults": { claude: { source: "saved", settings: { model: "one" } } },
  })
  held.resolve({})
  await loading
  assert.equal(prefsStore.get().theme, "light")
  assert.equal(prefsStore.get().providerSettings.claude?.settings.model, "one")
  assert.equal(currentHarnessOrder(["claude", "codex"])[0], "codex")
  await Promise.resolve()
  assert.ok(!savedWindow.has("mako.prefs.v1"), "the older window’s file stays intact")
  assert.deepEqual(JSON.parse(savedWindow.get("mako.prefs.v2")!).providerSettings, {})
  setPref("theme", "system")
  applyPreferences({})
  await Promise.resolve()
  assert.equal(prefsStore.get().theme, "dark")
  assert.equal(prefsStore.get().agentsEditRules, false)
  assert.deepEqual(prefsStore.get().providerSettings, {})
  assert.equal(currentHarnessOrder(["claude", "codex"])[0], "claude")
  const first = Promise.withResolvers<PreferenceValues>()
  const second = Promise.withResolvers<PreferenceValues>()
  Object.assign(window.mako!, { preferences: () => first.promise })
  const oldRead = loadPreferences()
  Object.assign(window.mako!, { preferences: () => second.promise })
  const newRead = loadPreferences()
  first.resolve({ theme: "light" })
  await oldRead
  assert.equal(prefsStore.get().theme, "dark", "the retired read cannot paint while the new one is pending")
  second.resolve({ theme: "system" })
  await newRead
  assert.equal(prefsStore.get().theme, "system")
  assert.deepEqual(writes, ["theme"], "no restored choice or reset echoed back")
}

// A failed save must not put one account's prices or pins into the next account's edit.
{
  const { applyPreferences } = await import("../src/state/account-preferences.ts")
  const { setOwnPrice } = await import("../src/state/usage-prices.ts")
  const { currentModelOrder, saveModelOrder } = await import("../src/state/model-order.ts")
  const { currentHarnessOrder } = await import("../src/state/harness-order.ts")
  const { providerStore } = await import("../src/state/providers.ts")
  providerStore.set({ profiles: { claude: profile, codex: { ...profile, id: "codex" } } })
  const pin = { harness: "codex", model: "a" }
  const rates = { input: 5, output: 6 }
  const writes = new Map<string, JsonValue>()
  let reply: PromiseWithResolvers<void>
  Object.assign(window.mako!, {
    setPreference: (name: string, value: JsonValue) => {
      writes.set(name, value)
      return reply.promise
    },
    saveHarnessOrder: () => reply.promise,
  })
  for (const prices of [{ b: rates }, undefined]) {
    applyPreferences({ "usage.prices": { a: rates }, "models.order": [pin], harnessOrder: ["codex", "claude"] })
    reply = Promise.withResolvers<void>()
    const removed = setOwnPrice("a", null)
    const unpinned = saveModelOrder([{ harness: "claude" }, { harness: "codex" }])
    applyPreferences({ "usage.prices": prices })
    reply.reject(new Error("refused"))
    await Promise.all([assert.rejects(removed, /refused/), assert.rejects(unpinned, /refused/)])
    reply = Promise.withResolvers<void>()
    reply.resolve()
    await setOwnPrice("c", rates)
    await saveModelOrder(currentModelOrder())
    assert.deepEqual({
      prices: writes.get("usage.prices"), models: writes.get("models.order"), first: currentHarnessOrder()[0],
    }, { prices: { ...prices, c: rates }, models: null, first: "claude" })
  }

  // Newer saves can finish first, including a second edit that also clears the pin.
  applyPreferences({ "models.order": [pin] })
  reply = Promise.withResolvers<void>()
  const older = reply
  const removing = saveModelOrder([{ harness: "codex" }])
  reply = Promise.withResolvers<void>()
  reply.resolve()
  await saveModelOrder([{ harness: "claude" }])
  older.reject(new Error("refused"))
  await assert.rejects(removing, /refused/)
  assert.ok(!currentModelOrder().some((row) => row.model))
  assert.equal(currentHarnessOrder()[0], "claude")

  // With no newer snapshot or edit, the refused change still rolls back.
  applyPreferences({ "models.order": [pin] })
  reply = Promise.withResolvers<void>()
  const change = saveModelOrder([{ harness: "codex" }])
  reply.reject(new Error("refused"))
  await assert.rejects(change, /refused/)
  assert.ok(currentModelOrder().some((row) => row.model === "a"))
  assert.equal(currentHarnessOrder()[0], "claude")
}

// Capture the owner before an optimistic notification can switch the desk.
{
  const { applyPreferences } = await import("../src/state/account-preferences.ts")
  const { preferenceScope } = await import("../src/state/preference.ts")
  const { setCloudSpend } = await import("../src/state/cloud-spend.ts")
  const { saveModelOrder } = await import("../src/state/model-order.ts")
  const { setOwnPrice } = await import("../src/state/usage-prices.ts")
  const { chooseProjectIconFor, repoAvatarsStore } = await import("../src/state/repo-avatars.ts")
  const { saveRoleRules } = await import("../src/state/fin-defaults.ts")
  const calls: unknown[][] = []
  Object.assign(window.mako!, {
    setPreference: async (...args: unknown[]) => { calls.push(args) },
    saveHarnessOrder: async (...args: unknown[]) => { calls.push(["harnessOrder", ...args]) },
    saveRoleRules: async () => assert.fail("the original sign-in is gone"),
  })
  applyPreferences({ localScope: "first" })
  const first = preferenceScope.get()
  await setOwnPrice("model", { input: 1, output: 2 })
  await saveModelOrder([{ harness: "codex" }, { harness: "claude" }])
  chooseProjectIconFor("project", "wave")
  assert.deepEqual(calls.map(([name, , scope]) => [name, scope]), [
    ["usage.prices", "first"], ["harnessOrder", "first"], ["models.order", "first"], ["rail.projectIcons", "first"],
  ])
  calls.length = 0
  const stop = repoAvatarsStore.subscribe(() => {
    if (preferenceScope.get() === first) applyPreferences({ localScope: "second" })
  })
  chooseProjectIconFor("project", null)
  stop()
  assert.deepEqual(repoAvatarsStore.get().chosen, {})
  assert.equal(preferenceScope.get().localScope, "second")
  await setOwnPrice("model", null, first)
  applyPreferences({ localScope: "local" })
  applyPreferences({ localScope: "first" })
  await saveRoleRules("forFins", "An earlier edit", first)
  await setCloudSpend(3550, first)
  assert.deepEqual(calls, [], "no stale optimistic write or retry, even after signing back in")
}
