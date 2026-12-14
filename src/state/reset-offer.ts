import { resetCovering, resetOptions, spentWindows } from "@mako/host/contracts/reset-credits"
import type { AccountUsage, ResetCreditOption } from "@/lib/types"
import { accounts, usageKey, useAccounts } from "@/state/accounts"
import { descriptorFor } from "@/state/descriptors"
import { useThreads } from "@/state/threads"
import { useMinuteClock } from "@/lib/minute-clock"

/** The reset a limit's card offers for the account that's out, and the click that spends it. */
export interface ResetOffer {
  option: ResetCreditOption
  /** A reset is being spent on this account or another: the button waits. */
  busy: boolean
  use(): void
}

/**
 * The reset that gives an account at its limit its room back: of those its reading holds, the cheapest that refills
 * every window it's out on (`resetCovering`), or, where its reading lags the refusal and shows none spent, a full reset.
 * None on a harness that spends no resets, or an account holding none that would do.
 */
export function resetForLimit(usage: AccountUsage | undefined, now: number, model?: string): ResetCreditOption | undefined {
  if (usage?.status !== "ok") return undefined
  const spent = spentWindows(usage, now, model)
  if (spent.length) return resetCovering(usage.resetCredits, spent)
  return resetOptions(usage.resetCredits).find((option) => option.kind === "full")
}

/** `useResetOffer`'s answer for `harness`'s account `name`, named `label` in the toasts it says. */
export function useResetOffer(harness: string | undefined, name: string | undefined, label: string): ResetOffer | null {
  const spends = useThreads((state) => harness !== undefined && descriptorFor(state, harness)?.usage.resetCredits.state === "implemented")
  const key = harness !== undefined && name !== undefined ? usageKey(harness, name) : undefined
  const usage = useAccounts((state) => key ? state.usage[key] : undefined)
  const busy = useAccounts((state) => Boolean(state.resetting))
  const now = useMinuteClock()
  if (!spends || !harness || !name) return null
  const option = resetForLimit(usage, now)
  return option ? { option, busy, use: () => void accounts.useReset(harness, name, label, option) } : null
}
