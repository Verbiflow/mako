import { useEffect } from "react"
import { placeTotals, usageWindowSince } from "@mako/protocol/account-usage"
import { Eyebrow } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { useAccountReports, useUsageReports } from "@/state/usage-reports"
import { reportedLimits } from "@/lib/reported-limits"
import { LimitReport } from "@/components/usage/limit-report"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import type { CloudMachineTimeView } from "@mako/host/contracts/cloud-machines"
import { formatTokens, formatUsd } from "@/lib/format"
import { formatSpan } from "@/lib/format-span"
import { usePrefs } from "@/state/prefs"
import { ACCOUNT_SINCE } from "@/lib/account-usage-words"

/** Changing the enrollment discards the old totals, plan labels and machine Thread titles in the same render. */
export function AccountSpend() {
  const account = useCloudAccount((state) => state.account)
  useEffect(() => cloudAccount.load(), [])
  useAccountReports("settings")
  const windowId = usePrefs((prefs) => prefs.usageWindow)
  const { read, machines, snapshot, access, now: reportTime } = useUsageReports(state => state)
  if (account?.state.status !== "signed-in") return null
  const joined = Date.parse(account.state.device.createdAt)
  const answer = read?.answer
  const now = read?.at ?? 0
  const since = usageWindowSince(windowId, now)
  const places = answer ? placeTotals(answer, since, now + 1) : []
  const limits = reportedLimits(snapshot, access, reportTime)
  const machineTime = machines && (machines.ms > 0 || machines.running > 0) ? machines : undefined
  return (
    <section aria-labelledby="usage-account" className="flex flex-col gap-2" data-usage-account>
      <Eyebrow id="usage-account" className="px-0">
        Across your account
      </Eyebrow>
      <p className="text-ui leading-relaxed text-faint">
        {read?.failed ? (answer ? "Showing the last account reading. Refreshing automatically." : "Couldn’t read account usage. Retrying automatically.")
          : !read ? "Reading account usage…"
          : !answer ? "Account usage is unavailable."
          : places.length ? `Usage reported ${ACCOUNT_SINCE[windowId]}. Updates can take a few minutes.`
          : `No spending reported ${ACCOUNT_SINCE[windowId]}.`}
        {answer && joined > since && joined <= now ? ` This computer only shares usage since it joined on ${new Date(joined).toLocaleDateString()}.` : null}
      </p>
      {places.length ? (
        <ul className="flex flex-col bg-shell/55 px-1.5 py-1" data-usage-places>
          {places.map((place) => (
            <li key={place.id} className="flex items-center gap-2 px-1.5 py-1" data-usage-place={place.kind}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui">{place.name}</span>
                <span className="block truncate text-label text-faint">{place.sources.map((source) => source.source).join(", ")}</span>
              </span>
              <span className="shrink-0 text-label text-faint tabular-nums" data-usage-reported>
                {place.kind === "machine" ? "Latest " : "Updated "}{new Date(place.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </span>
              <span className="shrink-0 text-label text-faint tabular-nums">{formatTokens(place.tokens)} tokens</span>
              <span className="w-24 shrink-0 text-right text-ui tabular-nums">{`${place.estimated > 0 ? "≈ " : ""}${formatUsd(place.cost)}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {limits.length ? (
        <ul className="flex flex-col bg-shell/55 px-1.5 py-1" data-usage-account-limits>
          {limits.map((reading, index) => (
            <li key={`${reading.place.id}:${index}`} className="flex items-center gap-2 px-1.5 py-1">
              <HarnessIcon harness={reading.harness} className="size-3.5" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui">{reading.label}</span>
                <LimitReport source={reading.place.name} reading={reading} now={reportTime} />
              </span>
            </li>
          ))}
        </ul>
      ) : answer && !read?.failed ? (
        <p className="text-ui leading-relaxed text-faint">
          No recent plan limits are available here. Check Usage on the computer that uses the login.
        </p>
      ) : null}
      {machineTime ? <MachineTime time={machineTime} /> : null}
    </section>
  )
}

/** Threads by machine time shown before the rest are summed in one line. */
const MACHINE_THREADS_SHOWN = 8

/**
 * The account's cloud machines over the week: their time together, each Thread's (the most first), and how many run now
 * against the plan's most at once, which is what "Mako Cloud is full" means for this account when it sets one.
 */
function MachineTime({ time }: { time: CloudMachineTimeView }) {
  const shown = time.threads.slice(0, MACHINE_THREADS_SHOWN)
  const rest = time.threads.slice(MACHINE_THREADS_SHOWN)
  const running = time.limit ? `${time.running} of ${time.limit} running now; past ${time.limit}, Mako Cloud is full until one finishes` : time.running ? `${time.running} running now` : "None running now"
  return (
    <div className="flex flex-col gap-1" data-usage-machine-time>
      <div className="flex items-baseline gap-2">
        <span className="text-ui">Cloud machines this week</span>
        <span className="flex-1" />
        <span className="text-ui tabular-nums" data-usage-machine-total>{formatSpan(time.ms)}</span>
      </div>
      <p className="text-label text-faint" data-usage-machine-running>
        {running} · {time.size.vcpu} CPUs and {time.size.memoryGiB} GB each
      </p>
      {shown.length ? (
        <ul className="flex flex-col bg-shell/55 px-1.5 py-1" data-usage-machine-threads>
          {shown.map((thread) => (
            <li key={thread.thread} className="flex items-center gap-2 px-1.5 py-1" data-usage-machine-thread={thread.running ? "running" : "resting"}>
              <span aria-hidden className={thread.running ? "size-1.5 shrink-0 rounded-full bg-positive" : "size-1.5 shrink-0 rounded-full bg-transparent"} />
              <span className="min-w-0 truncate text-ui">{thread.title ?? "A cloud Thread"}</span>
              <span className="flex-1" />
              <span className="shrink-0 text-label text-faint tabular-nums">{formatSpan(thread.ms)}</span>
            </li>
          ))}
          {rest.length ? (
            <li className="flex items-center gap-2 px-1.5 py-1 text-label text-faint">
              <span className="size-1.5 shrink-0" />
              <span>{rest.length === 1 ? "1 more Thread" : `${rest.length} more Threads`}</span>
              <span className="flex-1" />
              <span className="tabular-nums">{formatSpan(rest.reduce((sum, each) => sum + each.ms, 0))}</span>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  )
}
