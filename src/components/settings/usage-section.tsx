import { useEffect } from "react"
import { Eyebrow } from "@/components/ui/kit"
import { AccountLimits } from "@/components/identity/account-usage"
import { accounts } from "@/state/accounts"
import { SpendOverview } from "./usage-spend"
import { AccountSpend } from "./usage-account"

export function UsageSection() {
  return (
    <div className="flex flex-col gap-8">
      <PlanLimits />
      <SpendOverview />
      <AccountSpend />
    </div>
  )
}

/** What each signed-in account has left, as its provider reports it. */
function PlanLimits() {
  useEffect(() => {
    accounts.load()
  }, [])
  return (
    <section aria-labelledby="usage-limits" className="@container flex flex-col gap-2">
      <Eyebrow id="usage-limits" className="px-0">
        Plan limits
      </Eyebrow>
      <p className="text-ui leading-relaxed text-faint">
        Read from each provider for every account Mako can see. While this is
        open, the accounts in use are read again every minute, or every five
        where a read starts the agent itself.
      </p>
      <div className="pt-2">
        <AccountLimits density="page" />
      </div>
    </section>
  )
}
