import {
  modelByIdentity,
  optionDefault,
  resolveSessionSettings,
  type ModelIssue,
  type SessionSettings,
  type SettingValue,
  type SettingsPreference,
  type SessionModel,
} from "@mako/sessions/settings"
import type { HarnessProfile, ThreadRef } from "@/lib/types"
import { accountsStore } from "@/state/accounts"
import { composerDraftKey } from "@/state/run-place"
import { startAccountFor } from "@/state/start-account"
import { prefsStore, setPref } from "@/state/prefs"
import { profileUnread, providerStore, providerProfileKey, providers } from "@/state/providers"
import { threadsStore } from "@/state/thread-store"
import {
  acpForThread,
  acpStore,
  activeAcp,
  replyAgent,
  type AcpConversation,
} from "@/state/acp-state"
import { store } from "@/state/session"

export type ComposerTarget = { harness: string; cwd: string } & (
  | { kind: "new" }
  | { kind: "thread"; path: string }
  | { kind: "live"; id: string; elsewhere?: string }
)

export function settingsTargetKey(target: ComposerTarget): string {
  return JSON.stringify([
    target.harness,
    target.kind,
    target.kind === "thread"
      ? target.path
      : target.kind === "live"
        ? target.id
        : target.cwd,
  ])
}

export function threadSettingsTarget(ref: ThreadRef): ComposerTarget {
  return {
    kind: "thread",
    path: ref.path,
    harness: ref.harness,
    cwd: ref.cwd ?? "",
  }
}

export function liveSettingsTarget(
  conversation: AcpConversation
): ComposerTarget {
  const binding = conversation.control?.bindings.find((item) => item.id === conversation.replyBindingId)
  const harness = replyAgent(conversation)
  return resolveSettingsTarget({
    harness,
    live: { id: conversation.key, harness, cwd: conversation.cwd, path: binding?.path ?? conversation.threadPath, elsewhere: conversation.elsewhere },
  })
}

export function currentSettingsTarget(
  harness = threadsStore.get().composerHarness
): ComposerTarget {
  const state = threadsStore.get()
  const ref = state.opening?.ref ?? state.viewing?.ref
  const live = ref
    ? acpForThread(acpStore.get(), ref)
    : activeAcp(acpStore.get())
  if (live?.replyBindingId) {
    const target = liveSettingsTarget(live)
    if (target.harness === harness) return target
  }
  return resolveSettingsTarget({
    harness,
    ref,
    live: live
      ? {
          id: live.key,
          harness: live.harness,
          cwd: live.cwd,
          path: live.threadPath,
          elsewhere: live.elsewhere,
          settingsTarget:
            live.kind === "starting" ? live.settingsTarget : undefined,
        }
      : undefined,
    workspace: store.get().meta?.cwd,
  })
}

/**
 * The target a new tab's composer resolves to once the tab is on screen, with no conversation behind it: what a choice
 * made for it before it shows (plan mode off, for a build) is set on.
 */
export function newTabSettingsTarget(harness: string): ComposerTarget {
  return resolveSettingsTarget({ harness, workspace: store.get().meta?.cwd })
}

export function resolveSettingsTarget(input: {
  harness: string
  ref?: ThreadRef
  live?: {
    id?: string
    harness?: string
    cwd?: string
    path?: string
    elsewhere?: string
    /** The target a starting conversation was sent with, until the provider reports its session. */
    settingsTarget?: ComposerTarget
  }
  workspace?: string
}): ComposerTarget {
  const { harness, ref, live, workspace } = input
  if (live?.harness === harness && live.id) {
    // A conversation that is still starting has no session settings of its
    // own. Resolving it as an existing session would drop the provider
    // default and the saved preference the send was built from, and the
    // model control would read "unavailable" until the provider answered.
    // The send target it carries is exactly what the user was shown.
    if (live.settingsTarget?.harness === harness) return live.settingsTarget
    // A remote path names a folder on the owner. Never key preferences or local discovery by that path.
    if (live.elsewhere) return { kind: "live", id: live.id, harness, cwd: "", elsewhere: live.elsewhere }
    return live.path
      ? { kind: "thread", path: live.path, harness, cwd: live.cwd ?? "" }
      : { kind: "live", id: live.id, harness, cwd: live.cwd ?? "" }
  }
  if (ref?.harness === harness) return threadSettingsTarget(ref)
  return { kind: "new", harness, cwd: ref?.cwd ?? live?.cwd ?? workspace ?? "" }
}

/**
 * The catalog the composer reads its model from: the folder's own reading once it lands, and until then the
 * harness's newest held one (`profiles`, every harness's snapshot read at the window's start and updated by any
 * folder's reading), as the picker's rows read it. The folder's read waits on a busy host, and on a whole discovery
 * when nothing is held for that folder, and the chip said "Loading model…" all that time over a model the window
 * already knew. A send still validates against the folder's own (`settingsForSend`).
 */
export function composerProfile(own: HarnessProfile | undefined, held: HarnessProfile | undefined): HarnessProfile | undefined {
  return profileUnread(own) ? (held ?? own) : own
}

/**
 * What the model control says when nothing resolves. Only a failed profile is
 * "unavailable"; a session that has not reported its model yet is loading,
 * and a finished conversation without one simply never recorded it.
 */
export function composerModelLabel(input: {
  target: ComposerTarget
  profile?: HarnessProfile
  error?: string
  /** The session is starting or answering, so its report is still on the way. */
  reporting: boolean
}): string {
  const { profile } = input
  if (input.error) return "Model unavailable"
  if (!profile || profileUnread(profile)) return "Loading model…"
  if (!profile.available) return "Model unavailable"
  if (input.target.kind === "new") return "Choose a model"
  return input.reporting ? "Loading model…" : "Model not recorded"
}

export function settingsSession(
  target: ComposerTarget
): SessionSettings | undefined {
  if (target.kind === "new") return undefined
  const threads = threadsStore.get()
  const conversation = settingsConversation(target)
  const binding = conversation?.control?.bindings.find((item) => item.provider === target.harness &&
    (target.kind === "thread" ? item.path === target.path : item.id === conversation.replyBindingId))
  const reported = binding && binding.id !== conversation?.control?.activeBindingId ? binding.tuning
    : conversation?.kind === "live" && conversation.harness === target.harness ? conversation.session.settings : undefined
  if (conversation?.elsewhere) return reported
  const ref =
    target.kind === "thread"
      ? threads.opening?.ref.path === target.path
        ? threads.opening.ref
        : threads.viewing?.ref.path === target.path
          ? threads.viewing.ref
          : threads.threads.find((entry) => entry.path === target.path)
      : conversation?.kind === "live"
        ? threads.threads.find(
            (entry) =>
              entry.harness === target.harness &&
              entry.nativeId === conversation.session.nativeId
          )
        : undefined
  return observedSessionSettings(
    ref,
    reported,
    providerStore.get().contexts[composerProfileKey(target)]
      ?.models
  )
}

/** Native observations fill gaps only while both snapshots name the same model. */
export function observedSessionSettings(
  ref: Pick<ThreadRef, "model" | "settings"> | undefined,
  live: SessionSettings | undefined,
  models: readonly SessionModel[] = []
): SessionSettings {
  const native = ref?.settings ?? (ref?.model ? { model: ref.model } : {})
  if (!live) return native
  const liveModel = modelByIdentity(models, live.model)?.id ?? live.model
  const nativeModel = modelByIdentity(models, native.model)?.id ?? native.model
  if (liveModel && nativeModel && liveModel !== nativeModel) return live
  return { ...native, ...live, options: { ...native.options, ...live.options } }
}

export function settingsConversation(
  target: ComposerTarget
): AcpConversation | undefined {
  if (target.kind === "new") return undefined
  return target.kind === "live"
    ? acpStore.get().conversations[target.id]
    : (acpForThread(acpStore.get(), { path: target.path }) ?? undefined)
}

/** Only a pin different from the default needs a separate catalog. */
export function composerAccount(target: ComposerTarget): string | undefined {
  const conversation = settingsConversation(target)
  if (conversation?.elsewhere) return undefined
  const control = conversation?.control
  const name = target.kind === "new" ? startAccountFor(target.harness, composerDraftKey(target.cwd))?.name
    : control?.bindings.find((binding) => binding.id === control.activeBindingId && binding.provider === target.harness)?.account
  // An unresolved pin is still a pin. A missing account must never fall through to the default catalog.
  return accountsStore.get().accounts.some((entry) => entry.harness === target.harness && entry.active && !entry.missing && entry.name === name) ? undefined : name
}

function composerProfileKey(target: ComposerTarget): string {
  return providerProfileKey(target.harness, target.cwd, composerAccount(target))
}

/** Only the name and the labels for explicitly chosen values travel between accounts. The picker and send
 * still resolve against the selected account alone, including its defaults, options and refusals. */
export function composerModelSummary(identity: string | undefined, catalog: HarnessProfile | undefined) {
  const model = modelByIdentity(catalog?.models ?? [], identity)
  return { label: model?.label, options: model?.options ?? [] }
}

interface ComposerSettingsInput {
  target: ComposerTarget
  profile?: HarnessProfile
  overrides?: SessionSettings
  preference?: SettingsPreference
  session?: SessionSettings
  live?: { options?: HarnessProfile["models"][number]["options"] }
}

/** Both display and dispatch consume the same live capabilities and precedence. */
export function resolveComposerSettingsInput(input: ComposerSettingsInput) {
  const { target, profile, session, live } = input
  const models: SessionModel[] = (profile?.models ?? []).map((model) => {
    if (!live || profile?.transport !== "acp") return model
    // The running session reports which of the current model's options it
    // can change; one it does not report is fixed for this session. Another
    // model's options are not fixed: choosing that model switches the
    // session to it and its options are applied with the switch, so they
    // stay editable and the catalog describes them until the provider
    // reports the new model's own.
    const sameModel =
      modelByIdentity(profile.models, session?.model)?.id === model.id
    if (!sameModel) return model
    const options = model.options.map((option) => {
      const reported = live.options?.find((entry) => entry.id === option.id)
      if (reported)
        return {
          ...reported,
          role: reported.role ?? option.role,
          change: undefined,
        }
      return {
        ...option,
        disabledReason: `${option.label} cannot be changed in this running session.`,
      }
    })
    return { ...model, options }
  })
  const resolved = resolveSessionSettings({
    models,
    context: target.kind === "new" ? "new" : "existing",
    phase: live ? "turn" : "launch",
    overrides: input.overrides,
    preference: input.preference,
    defaults: target.kind === "live" && target.elsewhere ? undefined : profile?.settings,
    session,
  })
  const model = modelByIdentity(models, resolved.settings.model)
  return { resolved, model, options: model?.options ?? [] }
}

export function composerSettingsInput(target: ComposerTarget, profile?: HarnessProfile) {
  const prefs = prefsStore.get()
  const conversation = settingsConversation(target)
  return resolveComposerSettingsInput({
    target,
    profile:
      profile ??
      providerStore.get().contexts[
        composerProfileKey(target)
      ],
    overrides: prefs.settingsOverrides[settingsTargetKey(target)],
    preference: prefs.providerSettings[target.harness],
    session: settingsSession(target),
    live:
      conversation?.kind === "live" && conversation.harness === target.harness
        ? { options: conversation.session.configOptions }
        : undefined,
  })
}

export function resolveComposerSettings(
  target: ComposerTarget,
  profile?: HarnessProfile
) {
  return composerSettingsInput(target, profile).resolved
}

/** The name of the model a send to `target` would use; one outside the catalog goes by its id. */
export function composerModelName(target: ComposerTarget): string | undefined {
  const { model, resolved } = composerSettingsInput(target)
  return model?.label ?? resolved.settings.model
}

/** Snapshot the user's intent before awaiting discovery. */
export async function settingsForSend(
  target: ComposerTarget
): Promise<SessionSettings> {
  if (target.kind === "live" && target.elsewhere) {
    // Leave the owner's exact model and tuning intact unless the person explicitly edited them.
    if (!prefsStore.get().settingsOverrides[settingsTargetKey(target)]) return settingsSession(target) ?? {}
  } else {
    const cached = providerStore.get().contexts[composerProfileKey(target)]
    // The host validates the final selection, even when the picker still shows an expired list.
    if (!cached?.available || !cached.models.length) void providers.load(target.harness, false, target.cwd, composerAccount(target)).catch(() => {})
  }
  const { resolved } = composerSettingsInput(target)
  if (resolved.issues.length)
    throw new Error(resolved.issues.map((issue) => issue.message).join(" "))
  // Access is `modeId` / `currentMode`, never a provider config option. Copying
  // it into `options.mode` sent Cursor `access:full` where it only accepts
  // agent/plan/ask, so the turn never started.
  return resolved.settings
}

const MODEL_MEMORY_LIMIT = 256

function modelMemoryIdentity(target: ComposerTarget, identity: string): string {
  const models = providerStore.get().contexts[composerProfileKey(target)]?.models ?? []
  const model = modelByIdentity(models, identity)
  // Variants carry different option values and must keep separate memories.
  return model?.variants?.some((variant) => variant.id === identity) ? identity : model?.id ?? identity
}

function modelMemoryKey(target: ComposerTarget, model: string): string {
  return JSON.stringify([settingsTargetKey(target), model])
}

function modelDefaultKey(harness: string, model: string): string {
  return JSON.stringify([harness, model])
}

function rememberModelSettings(target: ComposerTarget, settings: SessionSettings): void {
  if (!settings.model || !settings.options || !Object.keys(settings.options).length) return
  const identity = modelMemoryIdentity(target, settings.model)
  const memory = { ...prefsStore.get().modelSettings }
  const keys = [modelMemoryKey(target, identity)]
  if (target.kind === "new") keys.push(modelDefaultKey(target.harness, identity))
  for (const key of keys) {
    delete memory[key]
    memory[key] = { model: identity, options: settings.options }
  }
  setPref("modelSettings", Object.fromEntries(Object.entries(memory).slice(-MODEL_MEMORY_LIMIT)))
}

function saveOverrides(
  target: ComposerTarget,
  settings: SessionSettings
): void {
  rememberModelSettings(target, settings)
  // A pick for one conversation stays with it; only Settings › Models
  // changes what every new conversation starts on.
  setPref("settingsOverrides", {
    ...prefsStore.get().settingsOverrides,
    [settingsTargetKey(target)]: settings,
  })
}

export function chooseComposerModel(
  target: ComposerTarget,
  model: string
): void {
  const preference = prefsStore.get().providerSettings[target.harness]
  const previous = prefsStore.get().settingsOverrides[settingsTargetKey(target)] ??
    (target.kind === "new" && preference?.source === "saved" ? preference.settings : undefined)
  if (previous) rememberModelSettings(target, previous)
  const memory = prefsStore.get().modelSettings
  const identity = modelMemoryIdentity(target, model)
  const remembered = memory[modelMemoryKey(target, identity)] ??
    (target.kind === "new" ? memory[modelDefaultKey(target.harness, identity)] : undefined)
  // Only explicit choices are restored. Provider defaults and native observations
  // remain the resolver's responsibility; incompatible edits remain visible as issues.
  saveOverrides(target, { ...remembered, model })
}

export function chooseComposerOption(
  target: ComposerTarget,
  id: string,
  value: SettingValue
): void {
  const key = settingsTargetKey(target)
  const previous = prefsStore.get().settingsOverrides[key] ?? {}
  // Keep the effective model with an option edit so changing threads cannot rebind it.
  const model = resolveComposerSettings(target).settings.model
  saveOverrides(target, {
    ...previous,
    model,
    options: { ...previous.options, [id]: value },
  })
}

/**
 * Walk the provider's own values for a role — `reasoning` for effort, `speed`
 * for the fast lane — and land on the next one. Options the provider did not
 * report, or reports as fixed for this session, are not cycled.
 */
export function cycleComposerRole(role: "reasoning" | "speed"): string | null {
  const target = currentSettingsTarget()
  const { options, resolved } = composerSettingsInput(target)
  const option = options.find(
    (entry) => entry.role === role && entry.disabledReason === undefined
  )
  if (!option) return null
  const current =
    resolved.settings.options?.[option.id] ?? optionDefault(option)
  if (option.kind === "boolean") {
    chooseComposerOption(target, option.id, current !== true)
    return current !== true ? "on" : "off"
  }
  const values = option.values.map((choice) => choice.value)
  if (values.length === 0) return null
  // Select values are strings; a boolean current (a misplaced speed value)
  // stringifies to "true"/"false", which is what providers like Codex use.
  const index = values.indexOf(
    current === undefined ? "" : String(current)
  )
  const next = values[(index + 1) % values.length]!
  chooseComposerOption(target, option.id, next)
  return (
    option.values.find((choice) => choice.value === next)?.label ?? next
  )
}

/** A model's reasoning setting that can be changed here: its levels in the provider's order, lowest first. */
function reasoningLevels(model: SessionModel | undefined): { id: string; values: SettingValue[]; start: SettingValue | undefined } | undefined {
  const option = model?.options.find((entry) => entry.role === "reasoning" && entry.disabledReason === undefined)
  if (!option) return undefined
  const values: SettingValue[] = option.kind === "boolean" ? [false, true] : option.kind === "select" ? option.values.map((choice) => choice.value) : []
  return values.length > 1 ? { id: option.id, values, start: optionDefault(option) } : undefined
}

/**
 * The model picker's ←/→ on a model's row: that model's reasoning one level down (`-1`) or up (`1`) on `target`. A
 * model `target` doesn't run yet becomes its model first, then steps from the level it starts on. True when the model
 * or its level changed; false when nothing could (the model has no levels to change, or none that way), so the key is
 * left to the menu.
 */
export function stepComposerReasoning(target: ComposerTarget, model: string, step: -1 | 1, profile?: HarnessProfile): boolean {
  const before = composerSettingsInput(target, profile)
  const switching = before.model?.id !== model
  if (switching) {
    const catalog = profile ?? providerStore.get().contexts[composerProfileKey(target)] ?? providerStore.get().profiles[target.harness]
    if (!reasoningLevels(modelByIdentity(catalog?.models ?? [], model))) return false
    chooseComposerModel(target, model)
  }
  const { model: running, resolved } = switching ? composerSettingsInput(target, profile) : before
  const levels = reasoningLevels(running)
  if (!levels) return switching
  const current = resolved.settings.options?.[levels.id] ?? levels.start
  const at = levels.values.findIndex((value) => String(value) === String(current))
  const next = levels.values[at === -1 ? (step > 0 ? 0 : levels.values.length - 1) : at + step]
  if (next === undefined) return switching
  chooseComposerOption(target, levels.id, next)
  return true
}

/**
 * What a new conversation in `harness` starts on, as Settings shows it: the
 * provider's defaults under the saved preference, with no workspace's
 * pending composer choice mixed in.
 */
export function harnessDefaults(
  harness: string,
  profile: HarnessProfile | undefined,
  preference: SettingsPreference | undefined
) {
  return resolveComposerSettingsInput({
    target: { kind: "new", harness, cwd: "" },
    profile,
    preference,
  })
}

/** True when `settings` start a new conversation exactly as Mako's recommendation for `harness` does. */
function isRecommendedDefault(harness: string, profile: HarnessProfile | undefined, settings: SessionSettings): boolean {
  const recommended = harnessDefaults(harness, profile, undefined).resolved.settings
  const chosen = harnessDefaults(harness, profile, { source: "saved", settings }).resolved.settings
  if (recommended.model !== chosen.model) return false
  const ids = new Set([...Object.keys(recommended.options ?? {}), ...Object.keys(chosen.options ?? {})])
  return [...ids].every((id) => recommended.options?.[id] === chosen.options?.[id])
}

/**
 * Save a harness's defaults for new conversations. A composer choice made
 * for a new conversation in some workspace would outrank them there, so
 * those pending choices are dropped for this harness. Choosing exactly the
 * recommendation saves nothing, so the harness keeps following it as Mako
 * moves to newer models.
 */
export function saveHarnessDefaults(
  harness: string,
  settings: SessionSettings,
  profile?: HarnessProfile
): void {
  if (profile && isRecommendedDefault(harness, profile, settings)) {
    rememberModelSettings({ kind: "new", harness, cwd: "" }, settings)
    resetHarnessDefaults(harness)
    return
  }
  rememberModelSettings({ kind: "new", harness, cwd: "" }, settings)
  setPref("providerSettings", {
    ...prefsStore.get().providerSettings,
    [harness]: { source: "saved", settings },
  })
  const overrides = Object.fromEntries(
    Object.entries(prefsStore.get().settingsOverrides).filter(
      ([key]) => !isNewTargetKey(key, harness)
    )
  )
  setPref("settingsOverrides", overrides)
}

/** Go back to Mako's defaults for new conversations in `harness`. */
export function resetHarnessDefaults(harness: string): void {
  const preferences = { ...prefsStore.get().providerSettings }
  delete preferences[harness]
  setPref("providerSettings", preferences)
  setPref("settingsOverrides", Object.fromEntries(
    Object.entries(prefsStore.get().settingsOverrides).filter(([key]) => !isNewTargetKey(key, harness))
  ))
}

function isNewTargetKey(key: string, harness: string): boolean {
  try {
    const parsed: unknown = JSON.parse(key)
    return Array.isArray(parsed) && parsed[0] === harness && parsed[1] === "new"
  } catch {
    return false
  }
}

export function resetComposerSettings(target: ComposerTarget): void {
  const scope = JSON.stringify([settingsTargetKey(target)]).slice(0, -1) + ","
  const harnessScope = JSON.stringify([target.harness]).slice(0, -1) + ","
  const memory = Object.fromEntries(Object.entries(prefsStore.get().modelSettings).filter(([key]) => {
    return !key.startsWith(scope) && !(target.kind === "new" && key.startsWith(harnessScope))
  }))
  setPref("modelSettings", memory)
  const overrides = { ...prefsStore.get().settingsOverrides }
  delete overrides[settingsTargetKey(target)]
  setPref("settingsOverrides", overrides)
  if (target.kind === "new") {
    const preferences = { ...prefsStore.get().providerSettings }
    delete preferences[target.harness]
    setPref("providerSettings", preferences)
  }
}

/**
 * Moves off a model that can't start onto the one it was covering: a saved
 * default goes back to Mako's, a choice made here is replaced.
 */
export function replaceUnusableModel(target: ComposerTarget, issue: ModelIssue): void {
  if (!issue.instead) return
  if (issue.source === "saved") resetHarnessDefaults(target.harness)
  else chooseComposerModel(target, issue.instead)
}

/** Remove only acknowledged edits. A later edit remains pending. */
export function acknowledgeComposerSettings(
  conversation: AcpConversation
): void {
  if (conversation.kind !== "live" || !conversation.session.settings) return
  const target = liveSettingsTarget(conversation)
  const key = settingsTargetKey(target)
  const pending = prefsStore.get().settingsOverrides[key]
  if (!pending) return
  const observed = conversation.session.settings
  const models =
    providerStore.get().contexts[composerProfileKey(target)]
      ?.models ?? []
  const pendingModel = modelByIdentity(models, pending.model)
  const sameModel =
    pending.model === observed.model ||
    Boolean(
      pendingModel &&
      pendingModel.id === modelByIdentity(models, observed.model)?.id
    )
  if (pending.model && !sameModel) return
  if (
    Object.entries(pending.options ?? {}).some(
      ([id, value]) => observed.options?.[id] !== value
    )
  )
    return
  const overrides = { ...prefsStore.get().settingsOverrides }
  delete overrides[key]
  setPref("settingsOverrides", overrides)
}
