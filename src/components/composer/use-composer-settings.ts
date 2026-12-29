import { useEffect } from "react"
import { useThreadAccount } from "@/state/thread-account"
import { usePrefs } from "@/state/prefs"
import { acpForThread, activeAcp, useAcp } from "@/state/acp"
import { useThreads } from "@/state/thread-store"
import { useSession } from "@/state/session"
import { providerProfileKey, providers, useProviders } from "@/state/providers"
import {
  composerModelLabel,
  composerModelSummary,
  composerProfile,
  observedSessionSettings,
  resolveComposerSettingsInput,
  resolveSettingsTarget,
  settingsTargetKey,
} from "@/state/composer-settings"
import { shallowEqual } from "@/state/store"
import { scopedAcp, useConversationScope } from "@/state/conversation-scope"

/**
 * Subscribe to setting facts, never transcript blocks or streaming token
 * counts. In a chat pane without focus they are that pane's Session's.
 */
export function useComposerSettings(provider?: string) {
  const scope = useConversationScope()
  const globalRef = useThreads((state) => state.opening?.ref ?? state.viewing?.ref)
  const ref = scope ? (scope.kind === "history" ? scope.ref : undefined) : globalRef
  const scopedHarness = useAcp((state) => (scope ? scopedAcp(state, scope)?.harness : undefined))
  const harness = useThreads(
    (state) => provider ?? (scope ? (scopedHarness ?? ref?.harness ?? state.composerHarness) : state.composerHarness)
  )
  const workspace = useSession((state) => state.meta?.cwd)
  const live = useAcp((state) => {
    const conversation = scope
      ? (scopedAcp(state, scope) ?? (ref ? acpForThread(state, ref) : null))
      : ref ? acpForThread(state, ref) : activeAcp(state)
    return {
      id: conversation?.key,
      harness: conversation?.harness,
      cwd: conversation?.cwd,
      path: conversation?.threadPath,
      elsewhere: conversation?.elsewhere,
      settingsTarget:
        conversation?.kind === "starting"
          ? conversation.settingsTarget
          : undefined,
      status:
        conversation?.kind === "live" ? conversation.session.status : undefined,
      nativeId:
        conversation?.kind === "live"
          ? conversation.session.nativeId
          : undefined,
      settings:
        conversation?.kind === "live"
          ? conversation.session.settings
          : undefined,
      options:
        conversation?.kind === "live"
          ? conversation.session.configOptions
          : undefined,
      active: conversation?.kind === "live",
    }
  }, shallowEqual)
  // The conversation's own path first: one native id can name two stores
  // (a Cursor chats fork), and only the bound one holds this session.
  const nativeRef = useThreads((state) =>
    live.nativeId && !live.elsewhere
      ? (state.threads.find((entry) => entry.path === live.path) ??
        state.threads.find(
          (entry) =>
            entry.harness === harness &&
            entry.nativeId === live.nativeId &&
            entry.identity === undefined
        ))
      : undefined
  )
  const target = resolveSettingsTarget({ harness, ref, live, workspace })
  const key = settingsTargetKey(target)
  // A native reply in flight: the file gains its model with the first answer.
  const working = useThreads((state) =>
    target.kind === "thread" ? Boolean(state.working[target.path]) : false
  )
  const overrides = usePrefs((prefs) => prefs.settingsOverrides[key])
  const preference = usePrefs((prefs) => prefs.providerSettings[harness])
  const thread = useThreadAccount(harness)
  const account = thread.account?.active ? undefined : thread.pinned ?? thread.chosen
  const profileKey = providerProfileKey(harness, target.cwd, account)
  const profile = useProviders((state) =>
    composerProfile(state.contexts[profileKey], account === undefined ? state.profiles[harness] : undefined)
  )
  const refresh = () => providers.load(harness, true, target.cwd, account)
  const error = useProviders(
    (state) => state.contextErrors[profileKey]
  )

  const missingPin = account !== undefined && !profile && !error
  // One read of what the host holds for this harness and folder. The host says what changes after it; the picker
  // opening is what asks the harness again.
  useEffect(() => {
    if (!live.elsewhere && (!account || missingPin)) void providers.load(harness, false, target.cwd, account).catch(() => {})
  }, [harness, target.cwd, live.elsewhere, account, missingPin])

  const { resolved, model, options } = resolveComposerSettingsInput({
    target,
    profile,
    overrides,
    preference,
    session:
      target.kind === "new"
        ? undefined
        : live.harness === harness && live.active
          ? observedSessionSettings(
              live.elsewhere ? undefined : ref ?? nativeRef,
              live.settings,
              profile?.models
            )
          : observedSessionSettings(ref, undefined),
    live:
      live.active && live.harness === harness
        ? { options: live.options }
        : undefined,
  })
  const reporting =
    working ||
    (live.harness === harness &&
      (live.settingsTarget !== undefined ||
        live.status === "starting" ||
        live.status === "running"))
  const labels = useProviders((state) => account && !profile?.models.length ? state.profiles[harness] : undefined)
  const summary = composerModelSummary(resolved.settings.model, labels)
  const modelLabel =
    model?.label ?? summary.label ??
    (resolved.model.kind === "known" ? resolved.model.value : undefined) ??
    (live.elsewhere ? "Model not reported" : composerModelLabel({ target, profile, error, reporting }))
  return {
    target,
    /** The conversation the composer answers, live or still starting. */
    conversation: live.harness === harness ? live.id : undefined,
    profile,
    resolved,
    model,
    modelLabel,
    accountName: thread.pinned ?? thread.chosen ?? thread.account?.name,
    summaryOptions: model ? options : summary.options,
    options,
    error,
    refresh,
  }
}

export type ComposerSettingsView = ReturnType<typeof useComposerSettings>
