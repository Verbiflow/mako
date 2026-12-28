import { providerProfileKey, providers, useProviders } from "@/state/providers"
import type { HarnessProfile } from "@/lib/types"
import { useEffect } from "react"
import { finLoginName } from "@mako/host/contracts/fin-tuning"
import { useAccounts } from "@/state/accounts"

export function useFinProfile(harness: string | undefined, account: string | undefined, fallback: HarnessProfile | undefined) {
  const name = useAccounts((state) => account ? finLoginName(state.accounts.filter((entry) => entry.harness === harness), account) : undefined)
  const profile = useProviders((state) => harness && name ? state.contexts[providerProfileKey(harness, "", name)] : undefined)
  useEffect(() => {
    if (harness && name) void providers.load(harness, false, "", name).catch(() => {})
  }, [harness, name])
  return account ? profile : fallback
}
