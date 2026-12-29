import { acpForThread, useAcp } from "@/state/acp"
import { useAccounts } from "@/state/accounts"
import { useCloudAccount } from "@/state/cloud-account"
import { scopedAcp, useConversationScope } from "@/state/conversation-scope"
import { listedDesktop } from "@/state/listed-desktop"
import { composerDraftKey, useRunPlace } from "@/state/run-place"
import { useSession } from "@/state/session"
import { startAccountFor, useStartAccount } from "@/state/start-account"
import { shallowEqual } from "@/state/store"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { useThreads } from "@/state/thread-store"

/** Resolve the same pane and history row as useComposerSettings, even when another pane has focus. */
export function useThreadAccount(requested?: string) {
  const scope = useConversationScope()
  const viewing = useThreads((state) => state.opening?.ref ?? state.viewing?.ref)
  const ref = scope ? (scope.kind === "history" ? scope.ref : undefined) : viewing
  const composer = useThreads((state) => state.composerHarness)
  const owner = useCloudAccount((state) => state.account?.state)
  const live = useAcp((state) => {
    const current = ref ? acpForThread(state, ref) : scopedAcp(state, scope)
    if (!current) return { unavailable: Boolean(ref) || scope?.kind === "missing" }
    if (current.kind !== "live" || (requested !== undefined && current.harness !== requested) || current.copy || current.quietSince !== undefined)
      return { unavailable: true }
    const control = current.control
    const binding = control?.bindings.find((item) => item.id === control.activeBindingId)
    const context = current.session.executionContext
    const confirmed = context?.account.kind === "configured" && context.account.name === binding?.account
    return {
      conversation: current.key,
      harness: current.harness,
      waiting: Boolean(usageLimitWait(current.requests ?? [])),
      elsewhere: current.elsewhere,
      device: listedDesktop(current, owner)?.device,
      pinned: binding?.account,
      confirmation: confirmed ? context.confirmation : undefined,
      running: current.session.status === "running" || current.session.status === "starting" || Boolean(current.permission),
      unavailable: current.session.status === "closed" || Boolean(current.replyBindingId && current.replyBindingId !== control?.activeBindingId),
    }
  }, shallowEqual)
  const harness = requested ?? live.harness ?? composer
  const cwd = useSession((state) => state.meta?.cwd ?? "")
  const key = useRunPlace(place => composerDraftKey(cwd, place))
  const chosen = useStartAccount((state) => !live.conversation && !live.unavailable ? startAccountFor(harness, key, state)?.name : undefined)
  const named = live.pinned ?? chosen
  const account = useAccounts((state) => {
    if (live.elsewhere || live.unavailable) return undefined
    return state.accounts.find((entry) => entry.harness === harness && !entry.missing && (named !== undefined ? entry.name === named : entry.active))
  })
  return { ...live, harness, account, chosen }
}
