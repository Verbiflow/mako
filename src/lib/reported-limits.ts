import type { AccountUsageAnswer, UsageLimitReading, UsagePlace } from "@mako/protocol/account-usage"

// Match the host's ceiling for keeping the last successful reading after a failed refresh.
const MAX_AGE_MS = 30 * 60_000

/** A report from one place. The display label can't identify a login or establish current access to it. */
interface ReportedLimit {
  place: Pick<UsagePlace, "id" | "kind"> & { name: string }
  harness: string
  label: string
  readAt: number
  windows: UsageLimitReading["windows"]
}

/**
 * Only for the account summary. Capture the viewer's access generation before requesting a digest.
 * Discard it on disconnect or enrollment change and pass no snapshot after a failed request.
 * Spend totals can still use the original answer. No report is eligible to fill a login's meter.
 */
export function reportedLimits(
  snapshot: { answer: AccountUsageAnswer; access: symbol } | undefined,
  current: symbol | undefined,
  now: number,
): ReportedLimit[] {
  if (!current || snapshot?.access !== current || !Number.isFinite(now)) return []
  const reports: ReportedLimit[] = []
  for (const { id, kind, digest } of snapshot.answer.places) {
    if (digest.at > now) continue
    for (const { harness, account, readAt, windows } of digest.limits) {
      if (readAt > digest.at || now - readAt >= MAX_AGE_MS) continue
      const live = windows.filter(window => window.resetsAt === null || window.resetsAt > now)
      if (!live.length) continue
      reports.push({ place: { id, kind, name: digest.name }, harness, label: account, readAt, windows: live })
    }
  }
  return reports
}
