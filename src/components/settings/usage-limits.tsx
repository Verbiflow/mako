import { useMemo } from "react"
import { AccountLimits } from "@/components/identity/account-usage"
import { PoolMeter } from "@/components/usage/pool-meter"
import { accountIdentity } from "@/lib/account-identity"
import { useMinuteClock } from "@/lib/minute-clock"
import { poolWindows, shortLabel, type PoolAccount } from "@/lib/usage-pool"
import { openAccountRow } from "@/state/account-row"
import { usageKey, useAccounts, type AccountGroup } from "@/state/accounts"
import { shallowEqual } from "@/state/store"

/**
 * Settings › Usage's plan limits: each harness's windows read across every account it can run on, a figure for each
 * (`PoolMeter`), then its accounts, each with what's beside its windows (balances, a reading's age, an error and its
 * fix). Code of the Settings dialog's own, so none of it is in the desk's start.
 */
export function PlanLimitMeters() {
  return <AccountLimits density="page" pool={(group) => <HarnessPool group={group} />} />
}

/** One harness's windows, pooled. Nothing while no account of it has a window read. */
export function HarnessPool({ group }: { group: AccountGroup }) {
  const now = useMinuteClock()
  const readings = useAccounts((state) => group.accounts.map((account) => state.usage[usageKey(account.harness, account.name)]), shallowEqual)
  const { accounts, pools } = useMemo(() => {
    const accounts: PoolAccount[] = group.accounts.flatMap((account, index) => {
      const usage = readings[index]
      if (account.missing || account.signedOut || usage?.status !== "ok" || !usage.windows.length) return []
      return [{
        key: usageKey(account.harness, account.name),
        label: accountIdentity(account),
        ...((usage.plan ?? account.plan) && { plan: usage.plan ?? account.plan }),
        windows: usage.windows,
        ...(usage.readAt !== undefined && { readAt: usage.readAt }),
        ...(account.active && group.accounts.length > 1 && { active: true }),
      }]
    })
    return { accounts, pools: poolWindows(accounts, now) }
  }, [group.accounts, readings, now])
  if (!pools.length) return null
  const pooled = Math.max(...pools.map((pool) => pool.segments.length))
  const manage = () => openAccountRow(group.provider.provider)
  return (
    <div className="flex flex-col gap-6 bg-shell/55 px-4 py-4" data-harness-pool={group.provider.provider}>
      {pools.map((pool) => (
        <PoolMeter key={pool.key} pool={pool} now={now} manage={manage} named={pool.segments.length === 1 && pooled > 1 ? shortLabel(pool.segments[0]!.account, accounts) : undefined} />
      ))}
    </div>
  )
}
