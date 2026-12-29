import { providerProfileKey, providers, useProviders } from "@/state/providers"
import type { HarnessProfile } from "@/lib/types"
import { useEffect } from "react"
import { finLoginName } from "@mako/host/contracts/fin-tuning"
import { useAccounts } from "@/state/accounts"

export function useFinProfile(harness: string | undefined, account: string | undefined, fallback: HarnessProfile | undefined) {
  const name = useAccounts((state) => account ? finLoginName(state.accounts.filter((entry) => entry.harness === harness), account) : undefined)
  const missing = Boolean(account && !name)
  const key = harness && !missing ? providerProfileKey(harness, "", name) : undefined
  const pinned = useProviders((state) => key && name ? state.contexts[key] : undefined)
  const error = useProviders((state) => key ? state.contextErrors[key] : undefined)
  const unread = name && !pinned && !error
  useEffect(() => {
    if (harness && unread) void providers.load(harness, false, "", name).catch(() => {})
  }, [harness, name, unread])
  const profile = account ? pinned : fallback
  const refresh = () => {
    if (harness && !missing) void providers.load(harness, true, "", name).catch(() => {})
  }
  const failure = missing ? "Choose an available account to see its models." : error ?? profile?.error
  return { profile, failure, refresh, missing }
}
