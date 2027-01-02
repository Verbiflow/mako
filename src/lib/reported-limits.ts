import type { AccountUsageAnswer, UsageLimitReading, UsagePlace, VerifiedUsageLimit } from "@mako/protocol/account-usage"

// Match the host's ceiling for keeping the last successful reading after a failed refresh.
const MAX_AGE_MS = 30 * 60_000

/** A report from one place. The display label can't identify a login or establish current access to it. */
export interface ReportedLimit {
  place: Pick<UsagePlace, "id" | "kind"> & { name: string }
  harness: string
  label: string
  plan?: string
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
    for (const { harness, account, plan, readAt, windows } of digest.limits) {
      if (readAt > digest.at || now - readAt >= MAX_AGE_MS) continue
      const live = windows.filter(window => window.resetsAt === null || window.resetsAt > now)
      if (!live.length) continue
      reports.push({ place: { id, kind, name: digest.name }, harness, label: account, ...plan && { plan }, readAt, windows: live })
    }
  }
  return reports
}

/** Only a host-confirmed import can identify the local login. A second source is ambiguous. */
export function verifiedLimit(
  snapshot: { answer: AccountUsageAnswer; access: symbol } | undefined,
  current: symbol | undefined,
  account: { harness: string; portableIdentity?: string; signedOut?: boolean; missing?: boolean; removing?: boolean },
  now: number,
): VerifiedUsageLimit | undefined {
  if (!current || snapshot?.access !== current || !Number.isFinite(now) ||
      account.signedOut || account.missing || account.removing ||
      !account.portableIdentity || !/^[a-f0-9]{64}$/.test(account.portableIdentity)) return
  let match: VerifiedUsageLimit | undefined
  for (const row of snapshot.answer.verifiedLimits ?? []) {
    if (row.harness !== account.harness || row.portableIdentity !== account.portableIdentity) continue
    if (match || !row.source || !(row.readAt <= now && now - row.readAt < MAX_AGE_MS && now < row.validUntil) ||
        !row.windows.length || row.windows.some(window => window.resetsAt !== null && window.resetsAt <= now)) return
    match = row
  }
  return match
}

/** Check the same deadlines as the display selectors, without scheduling any network work. */
export function nextUsageExpiry(answer: AccountUsageAnswer, now: number, lease: number) {
  let delay = lease
  function before(end: number | null) {
    if (end !== null && end > now) delay = Math.min(delay, end - now)
  }
  function windows(limit: Pick<UsageLimitReading, "readAt" | "windows">) {
    before(limit.readAt + MAX_AGE_MS)
    for (const window of limit.windows) before(window.resetsAt)
  }
  for (const { digest } of answer.places) {
    for (const limit of digest.limits) windows(limit)
  }
  for (const limit of answer.verifiedLimits ?? []) {
    before(limit.validUntil)
    windows(limit)
  }
  return delay
}
