import type { UsageLimitReading } from "@mako/protocol/account-usage"
import { accountLimitWords } from "@/lib/account-usage-words"
import { copyAge } from "@/lib/format"

/** A report belongs to the place that read it. Its age starts at the provider read, even after a refresh. */
export function LimitReport({ source, reading, now }: {
  source: string
  reading: Pick<UsageLimitReading, "harness" | "readAt" | "windows">
  now: number
}) {
  return (
    <span className="block text-label leading-snug text-faint tabular-nums" data-limit-report>
      <span className="flex min-w-0 gap-1">
        <span className="truncate" title={source}>Reported by {source}</span>
        <span className="shrink-0">· {copyAge(reading.readAt, now)}</span>
      </span>
      {accountLimitWords({ ...reading, account: source }, now)}
    </span>
  )
}
