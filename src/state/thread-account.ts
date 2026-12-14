import { activeLiveAcp, useAcp } from "@/state/acp"
import { useAccounts, type ProviderAccount } from "@/state/accounts"
import { shallowEqual } from "@/state/store"

/**
 * The account a harness runs on for the Thread in view (`docs/multiple-accounts.md`, Stay put): the account its
 * binding is pinned to, else the one Settings selects, which is also where a new Thread starts. `conversation` is set
 * when a live Thread of the harness is in view, so a pick moves that Thread rather than every one.
 */
export interface ThreadAccount {
  /** The live Thread of the harness in view, whose account a pick moves. */
  conversation?: string
  elsewhere?: string
  account?: ProviderAccount
  /** The account is the Thread's pin rather than the selection. */
  pinned: boolean
}

export function useThreadAccount(harness: string): ThreadAccount {
  const live = useAcp((state) => {
    const current = activeLiveAcp(state)
    if (!current || current.harness !== harness) return null
    if (current.copy && !current.elsewhere) return null
    const control = current.control
    const pinned = current.elsewhere ? undefined : control?.bindings.find((binding) => binding.id === control.activeBindingId)?.account
    return { key: current.key, elsewhere: current.elsewhere, pinned }
  }, shallowEqual)
  const account = useAccounts((state) => {
    if (live?.elsewhere) return undefined
    const named = live?.pinned
    return state.accounts.find((entry) => entry.harness === harness && !entry.missing && (named ? entry.name === named : entry.active))
  })
  return { ...(live && { conversation: live.key, elsewhere: live.elsewhere }), ...(account && { account }), pinned: Boolean(live?.pinned) }
}
