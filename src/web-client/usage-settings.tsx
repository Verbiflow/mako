import { useEffect, useState } from "react"
import { AccountUsageAnswerSchema, ACCOUNT_USAGE_PATH, latestLimits, placeTotals, usageWindowSince, type AccountUsageAnswer } from "@mako/protocol/account-usage"
import { errorMessage } from "@mako/host/contracts/error-message"
import { formatTokens, formatUsd } from "@/lib/format"
import { accountLimitWords, ACCOUNT_SINCE } from "@/lib/account-usage-words"
import { GatewayError } from "./gateway"
import { useWebClient } from "./client"
import { WebHarnessIcon } from "./harness-icon"
import { webHarnessLabel } from "./labels"
import { Group, Row } from "./settings-rows"

type Read = { kind: "asking" } | { kind: "read"; answer: AccountUsageAnswer; at: number } | { kind: "none"; at: number } | { kind: "failed"; why: string }

/**
 * Settings › Usage on the phone and in the browser: the plans and spend of every place of the account, from the account
 * itself with every Mac asleep: the same rows as the desk's Settings › Usage, "Across your account".
 */
export function UsageSettings() {
  const client = useWebClient()
  const [read, setRead] = useState<Read>({ kind: "asking" })
  useEffect(() => {
    let current = true
    client.gateway.rest("GET", ACCOUNT_USAGE_PATH).then(
      (body) => current && setRead({ kind: "read", answer: AccountUsageAnswerSchema.parse(body), at: Date.now() }),
      (error) => current && setRead(error instanceof GatewayError && error.status === 404 ? { kind: "none", at: Date.now() } : { kind: "failed", why: errorMessage({ error }) })
    )
    return () => {
      current = false
    }
  }, [client])
  if (read.kind === "asking") return <Group title="Usage"><Row label="Reading your account's usage…" /></Group>
  if (read.kind === "failed") return <Group title="Usage"><Row label="Usage couldn't be read" detail={read.why} /></Group>
  const answer = read.kind === "read" ? read.answer : { places: [] }
  const now = read.at
  const limits = latestLimits(answer)
  const places = placeTotals(answer, usageWindowSince("month", now), now + 1)
  return (
    <>
      <Group title="Plan limits" footer="As the computer that last used each account read them.">
        {limits.length
          ? limits.map((reading) => (
            <div key={`${reading.harness}:${reading.account}`} data-usage-limit={reading.harness}>
              <Row icon={<WebHarnessIcon harness={reading.harness} className="size-4" />} label={`${webHarnessLabel(reading.harness)} · ${reading.account}`} detail={accountLimitWords(reading, now)} />
            </div>
          ))
          : <Row label="No plan limits read yet" detail="They appear once a computer of yours runs an agent." />}
      </Group>
      <Group title="Spend" footer={`Every computer and cloud machine of your account, ${ACCOUNT_SINCE.month}, at API prices; ≈ marks Mako's estimate. No figure here is a bill.`}>
        {places.length
          ? places.map((place) => (
            <div key={place.id} data-usage-place={place.kind}>
              <Row label={place.name} detail={`${formatTokens(place.tokens)} tokens · ${place.sources.map((source) => source.source).join(", ")}`} end={<span className="text-ui tabular-nums">{`${place.estimated > 0 ? "≈ " : ""}${formatUsd(place.cost)}`}</span>} />
            </div>
          ))
          : <Row label={`Nothing spent ${ACCOUNT_SINCE.month}`} />}
      </Group>
    </>
  )
}
