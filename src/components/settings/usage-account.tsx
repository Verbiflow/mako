import { useEffect, useState } from "react"
import { latestLimits, placeTotals, usageWindowSince, type AccountUsageAnswer } from "@mako/protocol/account-usage"
import { Eyebrow } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { loadAccountUsage } from "@/state/usage"
import { formatTokens, formatUsd } from "@/lib/format"
import { usePrefs } from "@/state/prefs"
import { accountLimitWords, ACCOUNT_SINCE } from "@/lib/account-usage-words"

/**
 * What every place of the person's account spent in the chosen window, and its plans as each place last read them,
 * from the account: the same rows the phone shows. This machine's own row is what it last told the account, so it may
 * trail the figures above by a few minutes.
 */
export function AccountSpend() {
  const windowId = usePrefs((prefs) => prefs.usageWindow)
  const [read, setRead] = useState<{ answer: AccountUsageAnswer | null; at: number } | undefined>(undefined)
  useEffect(() => {
    let current = true
    loadAccountUsage().then((answer) => current && setRead({ answer, at: Date.now() }), () => current && setRead({ answer: null, at: Date.now() }))
    return () => {
      current = false
    }
  }, [])
  if (!read?.answer) return null
  const { answer, at: now } = read
  const places = placeTotals(answer, usageWindowSince(windowId, now), now + 1)
  const limits = latestLimits(answer)
  if (!places.length && !limits.length) return null
  return (
    <section aria-labelledby="usage-account" className="flex flex-col gap-2" data-usage-account>
      <Eyebrow id="usage-account" className="px-0">
        Across your account
      </Eyebrow>
      <p className="text-ui leading-relaxed text-faint">
        Every computer and cloud machine of your account, as each last told it, {ACCOUNT_SINCE[windowId]}. Your phone shows the same.
      </p>
      {places.length ? (
        <ul className="flex flex-col bg-surface px-1.5 py-1 ring-1 ring-hairline" data-usage-places>
          {places.map((place) => (
            <li key={place.id} className="flex items-center gap-2 px-1.5 py-1" data-usage-place={place.kind}>
              <span className="min-w-0 truncate text-ui">{place.name}</span>
              <span className="shrink-0 text-label text-faint tabular-nums">{place.sources.map((source) => source.source).join(", ")}</span>
              <span className="flex-1" />
              <span className="shrink-0 text-label text-faint tabular-nums">{formatTokens(place.tokens)} tokens</span>
              <span className="w-24 shrink-0 text-right text-ui tabular-nums">{`${place.estimated > 0 ? "≈ " : ""}${formatUsd(place.cost)}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {limits.length ? (
        <ul className="flex flex-col bg-surface px-1.5 py-1 ring-1 ring-hairline" data-usage-account-limits>
          {limits.map((reading) => (
            <li key={`${reading.harness}:${reading.account}`} className="flex items-center gap-2 px-1.5 py-1">
              <HarnessIcon harness={reading.harness} className="size-3.5" />
              <span className="min-w-0 truncate text-ui">{reading.account}</span>
              <span className="flex-1" />
              <span className="shrink-0 text-label text-faint tabular-nums">{accountLimitWords(reading, now)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
