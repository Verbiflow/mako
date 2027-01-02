import { useEffect, useMemo, useState, type ReactNode } from "react"
import { ChevronLeftIcon } from "lucide-react"
import {
  AccountUsageAnswerSchema,
  ACCOUNT_USAGE_PATH,
  placePeriods,
  placeTotals,
  usageWindowSince,
  type AccountUsageAnswer,
  type AccountUsageWindow,
} from "@mako/protocol/account-usage"
import { errorMessage } from "@mako/host/contracts/error-message"
import { USAGE_SHOWN_MS } from "@mako/host/contracts/account-usage"
import { everyWhileShown, onWindowShown } from "@/lib/window-shown"
import { formatTokens, formatUsd } from "@/lib/format"
import { ACCOUNT_SINCE } from "@/lib/account-usage-words"
import { poolWindows, shortLabel, type PoolAccount } from "@/lib/usage-pool"
import { useMinuteClock } from "@/lib/minute-clock"
import { nextUsageExpiry, reportedLimits, type ReportedLimit } from "@/lib/reported-limits"
import { planText, readingAgeText } from "@/lib/usage-window"
import { ListCard, Segmented } from "@/components/ui/kit"
import { PoolMeter } from "@/components/usage/pool-meter"
import { UsageChart } from "@/components/settings/usage-chart"
import type { UsageSeries } from "@/components/settings/usage-figures"
import { useWebClient } from "./client"
import { accountListStore, useAccountList } from "./account-list"
import { macCall } from "./start"
import { WebHarnessIcon } from "./harness-icon"
import { webHarnessLabel } from "./labels"
import { Group, Row } from "./settings-rows"

export type UsageRead = { kind: "asking" } | { kind: "read"; answer: AccountUsageAnswer; at: number; access?: symbol; epoch?: symbol; checked?: number } | { kind: "failed"; why: string }

/** How long after telling the account's hosts it looks the screen reads the account again: their round and upload. */
const LOOKED_READ_MS = 6_000

/**
 * Settings › Usage on the phone and in the browser, from the account itself with every Mac asleep: each harness's plan
 * windows as the desk's Settings › Usage draws them (`PoolMeter`), separately for each reporting place, then what every place spent over the chosen span, as a chart and a row a place (`placeTotals`).
 *
 * While it shows, it says so to every Mac of the account that's up, as a desk's window says so to its own host
 * (`mako:usage-shown` through the gateway, `UsageViewers`, the same minute and 150 s lapse): each reads the accounts
 * it uses again each minute and tells the account within seconds (`UsageDigestUpload.soon`), and this screen reads the
 * account again a few seconds after each word. Hidden or closed, it says it stopped.
 */
export function UsageSettings() {
  const client = useWebClient()
  const phase = useAccountList(state => state.phase)
  if (phase === "signed-out") return null
  return <UsageForClient key={JSON.stringify([client.account.id, client.deviceId])} live={phase === "live"} />
}

function UsageForClient({ live }: { live: boolean }) {
  const client = useWebClient()
  const [read, setRead] = useState<UsageRead>({ kind: "asking" })
  const epoch = useAccountList(state => state.usageEpoch)
  const devices = useAccountList((state) => state.devices)
  const hosts = useMemo(() => [...devices.values()].filter((device) => device.id !== client.deviceId && device.link?.up === true && !device.link.quiet).map((device) => device.id).sort().join(" "), [devices, client.deviceId])
  const { access, macs } = useMemo(() => ({ access: live ? Symbol() : undefined, macs: hosts ? hosts.split(" ") : [] }), [live, hosts])
  useEffect(() => {
    if (!access) return
    let generation = 0
    let expiry: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const request = ++generation
      const epoch = accountListStore.get().usageEpoch
      const started = performance.now()
      try {
        const body = await client.gateway.rest("GET", ACCOUNT_USAGE_PATH + "?limits=2")
        if (request !== generation) return
        const answer = AccountUsageAnswerSchema.parse(body)
        const at = Date.now()
        const received = performance.now()
        clearTimeout(expiry)
        // Expire locally even if the next visible read stalls. The spend chart keeps its own timestamp.
        function update() {
          const elapsed = performance.now()
          const now = Math.max(Date.now(), at + Math.floor(elapsed - received))
          const lease = USAGE_SHOWN_MS - (elapsed - started)
          const delay = nextUsageExpiry(answer, now, lease)
          setRead({ kind: "read", answer, at, access: delay > 0 ? access : undefined, epoch, checked: now })
          if (delay > 0) expiry = setTimeout(update, Math.ceil(delay))
        }
        update()
      } catch (error) {
        if (request !== generation) return
        clearTimeout(expiry)
        setRead(shown => shown.kind === "read"
          ? { ...shown, access: undefined }
          : { kind: "failed", why: errorMessage({ error }) })
      }
    }
    let later: ReturnType<typeof setTimeout> | undefined
    const tell = (shown: boolean) => {
      // A look wakes nothing: a Mac asleep or gone says nothing, and the screen reads what the account holds.
      for (const mac of macs) void macCall(client.gateway, client.deviceId, mac, "mako:usage-shown", [shown], { passive: true }).catch(() => undefined)
    }
    const look = () => {
      tell(true)
      clearTimeout(later)
      later = setTimeout(() => void load(), macs.length ? LOOKED_READ_MS : 0)
    }
    void load()
    tell(true)
    if (macs.length) later = setTimeout(() => void load(), LOOKED_READ_MS)
    const stopLooking = everyWhileShown(USAGE_SHOWN_MS, look)
    const unheard = onWindowShown((shown) => {
      if (!shown) {
        generation++
        clearTimeout(expiry)
        clearTimeout(later)
        setRead(shown => shown.kind === "read" ? { ...shown, access: undefined } : shown)
        tell(false)
      }
    })
    return () => {
      generation++
      clearTimeout(expiry)
      clearTimeout(later)
      stopLooking()
      unheard()
      tell(false)
    }
  }, [client, macs, access])
  return <UsageScreen read={read} access={read.kind === "read" && read.epoch === epoch ? access : undefined} />
}

/**
 * Settings › Usage under a finger: a screen of its own, titled Usage, Back to Settings (on a phone the entry before,
 * beside an iPad's list the pane's Settings again). A laptop's browser shows it as Settings' Usage section instead.
 */
export function UsagePage({ onBack }: { onBack: () => void }) {
  return (
    <UsageFrame onBack={onBack}>
      <UsageSettings />
    </UsageFrame>
  )
}

/** The Usage screen's bar and scroll, around what it shows (a fixture draws its own read in it). */
export function UsageFrame({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-shell" data-usage-page>
      <header className="web-bar flex shrink-0 items-center gap-1 px-1.5">
        <button type="button" aria-label="Back to Settings" onClick={onBack} className="web-icon-button">
          <ChevronLeftIcon className="size-6" strokeWidth={2} />
        </button>
        <h1 className="flex-1 text-ui font-semibold">Usage</h1>
      </header>
      <div className="web-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+24px)]">
        <div className="mx-auto flex max-w-[560px] flex-col gap-7 pt-3">
          {children}
        </div>
      </div>
    </div>
  )
}

const SPANS = [
  { value: "day", label: "24 hours" },
  { value: "week", label: "7 days" },
  { value: "month", label: "30 days" },
] satisfies Array<{ value: AccountUsageWindow; label: string }>

/** The desk chart's inks, a step of the text colour a source, the rest dithered (`usage-spend.tsx`). */
const INK = ["bg-foreground/80", "bg-foreground/58", "bg-foreground/42", "bg-foreground/30", "bg-foreground/20"]
const REST = "usage-dither"

/** What the account's usage read, drawn: the same whichever way it was read, so a fixture draws it too. */
export function UsageScreen({ read, access }: { read: UsageRead; access?: symbol }) {
  const clock = useMinuteClock()
  const [span, setSpan] = useState<AccountUsageWindow>("month")
  if (read.kind === "asking") return <Group title="Usage"><Row label="Reading your account's usage…" /></Group>
  if (read.kind === "failed") return <Group title="Usage"><Row label="Usage couldn't be read" detail={read.why} /></Group>
  const now = Math.max(clock, read.at, read.checked ?? 0)
  const limits = reportedLimits(read.access ? { answer: read.answer, access: read.access } : undefined, access, now)
  return (
    <>
      <PlanLimits limits={limits} now={now} empty={!read.answer.places.length} />
      <Spend answer={read.answer} now={read.at} span={span} onSpan={setSpan} />
    </>
  )
}

/** A display label cannot establish that reports from different places belong to one login. */
function PlanLimits({ limits, now, empty }: { limits: ReportedLimit[]; now: number; empty: boolean }) {
  const harnesses = useMemo(() => {
    const by = new Map<string, ReportedLimit[]>()
    for (const reading of limits) {
      const key = JSON.stringify([reading.place.kind, reading.place.id, reading.harness])
      const group = by.get(key)
      if (group) group.push(reading)
      else by.set(key, [reading])
    }
    return [...by.entries()]
  }, [limits])
  if (!harnesses.length)
    return (
      <Group title="Plan limits">
        <Row
          label={empty ? "No recent plan limits" : "Plan limits unavailable here"}
          detail="To check a login’s limits, open Settings › Usage on a computer signed in to that agent account."
        />
      </Group>
    )
  return (
    <section className="flex flex-col gap-5" aria-labelledby="phone-usage-limits" data-phone-usage-limits>
      <h2 id="phone-usage-limits" className="text-label font-medium text-faint">Plan limits</h2>
      {harnesses.map(([key, readings]) => <HarnessLimits key={key} harness={readings[0]!.harness} readings={readings} now={now} />)}
      <p className="-mt-2 text-label text-faint">Reports are grouped by computer. Check individual logins in Settings › Usage on the computer that uses them.</p>
    </section>
  )
}

function HarnessLimits({ harness, readings, now }: { harness: string; readings: ReportedLimit[]; now: number }) {
  const accounts: PoolAccount[] = readings.map((reading, index) => ({
    key: `${reading.harness}:${index}`,
    label: reading.label,
    ...(reading.plan && { plan: reading.plan }),
    windows: reading.windows,
    readAt: reading.readAt,
  }))
  const pools = poolWindows(accounts, now)
  const pooled = Math.max(0, ...pools.map((pool) => pool.segments.length))
  return (
    <div className="flex flex-col gap-2" data-usage-limit={harness}>
      <h3 className="flex items-center gap-2 text-label font-medium text-muted-foreground">
        <WebHarnessIcon harness={harness} className="size-3.5" />
        {webHarnessLabel(harness)}
        <span className="min-w-0 truncate font-normal text-faint">{readings[0]!.place.name}</span>
        {accounts.length > 1 ? <span className="font-normal text-faint">{accounts.length} reports</span> : null}
      </h3>
      <ListCard className="flex flex-col gap-6 px-4 py-4">
        {pools.map((pool) => <PoolMeter key={pool.key} pool={pool} now={now} form="phone" named={pool.segments.length === 1 && pooled > 1 ? shortLabel(pool.segments[0]!.account, accounts) : undefined} />)}
        {/* Who each account is, its plan, and how old its reading is once that matters; short of room, the plan and age
            give way before the address. */}
        <ul className="-mb-1 flex flex-col">
          {accounts.map((account) => {
            const age = readingAgeText(account.readAt, now) ?? "Read <5m ago"
            return (
              <li key={account.key} className="flex min-h-9 items-center gap-3 text-label" data-usage-account={account.label}>
                <span className="max-w-[calc(100%-4.5rem)] shrink-0 truncate text-muted-foreground">{account.label}</span>
                <span className="min-w-0 flex-1 truncate text-right text-faint tabular">{[account.plan && planText(account.plan), age].filter(Boolean).join(" · ")}</span>
              </li>
            )
          })}
        </ul>
      </ListCard>
    </div>
  )
}

/** What every place spent over the span: its total, a chart by source, and a row a place. */
function Spend({ answer, now, span, onSpan }: { answer: AccountUsageAnswer; now: number; span: AccountUsageWindow; onSpan: (span: AccountUsageWindow) => void }) {
  const places = useMemo(() => placeTotals(answer, usageWindowSince(span, now), now + 1), [answer, span, now])
  const chart = useMemo(() => placePeriods(answer, span, now), [answer, span, now])
  const total = places.reduce((sum, place) => ({ cost: sum.cost + place.cost, estimated: sum.estimated + place.estimated, tokens: sum.tokens + place.tokens }), { cost: 0, estimated: 0, tokens: 0 })
  // A series a source, most spent first; past the inks, the rest as one.
  const sources = [...new Set(places.flatMap((place) => place.sources.map((source) => source.source)))]
    .map((source) => ({ source, cost: places.reduce((sum, place) => sum + (place.sources.find((each) => each.source === source)?.cost ?? 0), 0) }))
    .sort((a, b) => b.cost - a.cost)
  const apart = sources.length > INK.length + 1 ? INK.length : sources.length
  const series: UsageSeries[] = sources.slice(0, apart).map((entry, index) => ({ key: entry.source, label: entry.source, sources: [entry.source], ink: INK[index] ?? REST }))
  const rest = sources.slice(apart)
  if (rest.length) series.push({ key: "rest", label: `${rest.length} more sources`, sources: rest.map((entry) => entry.source), ink: REST })
  return (
    <section className="flex flex-col gap-2" aria-labelledby="phone-usage-spend" data-phone-usage-spend>
      <div className="flex items-center justify-between gap-3">
        <h2 id="phone-usage-spend" className="text-label font-medium text-faint">Spend</h2>
        <Segmented label="Span" value={span} options={SPANS} onChange={onSpan} size="touch" />
      </div>
      <ListCard className="flex flex-col gap-4 px-4 py-4">
        <div className="flex flex-col">
          <span className="text-figure font-medium tabular" data-phone-usage-total>{`${total.estimated > 0 ? "≈ " : ""}${formatUsd(total.cost)}`}</span>
          <span className="text-label text-faint tabular">{formatTokens(total.tokens)} tokens {ACCOUNT_SINCE[span]}, at API prices</span>
        </div>
        {total.tokens > 0 ? <UsageChart window={chart} metric="cost" series={series} focus={null} /> : null}
        {series.length > 1 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-label text-muted-foreground" aria-label="Sources">
            {series.map((entry) => (
              <li key={entry.key} className="flex items-center gap-1.5">
                <span aria-hidden className={`size-2 shrink-0 ${entry.ink}`} />
                {entry.label}
              </li>
            ))}
          </ul>
        ) : null}
      </ListCard>
      {places.length ? (
        <ListCard className="flex flex-col px-0">
          {places.map((place) => (
            <div key={place.id} data-usage-place={place.kind}>
              <Row label={place.name} detail={`${formatTokens(place.tokens)} tokens · ${place.sources.map((source) => source.source).join(", ")}`} end={<span className="text-ui tabular-nums">{`${place.estimated > 0 ? "≈ " : ""}${formatUsd(place.cost)}`}</span>} />
            </div>
          ))}
        </ListCard>
      ) : null}
      <p className="text-label text-faint">Every computer and cloud machine of your account, at API prices; ≈ marks Mako's estimate. No figure here is a bill.</p>
    </section>
  )
}
