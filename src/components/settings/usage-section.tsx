import { useEffect } from "react"
import { Eyebrow, SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"
import { PlanLimitMeters } from "./usage-limits"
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
  const autoReset = usePrefs((state) => state.autoResetCredits)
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
        <PlanLimitMeters />
      </div>
      <div className="pt-4">
        <SettingRow title="Use resets at a limit" description="When an account hits a limit that won't refill for 3 hours or more, Mako uses one of its resets so work goes on, and tells you. A limit that refills sooner keeps its reset; Use a reset on the card spends one any time. Prepaid credits are spent by the agent itself past a limit; Mako never starts extra usage that's billed later.">
          <Toggle label="Use resets at a limit" on={autoReset} onChange={() => setPref("autoResetCredits", !autoReset)} />
        </SettingRow>
      </div>
    </section>
  )
}
