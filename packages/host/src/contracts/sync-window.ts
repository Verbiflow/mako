import { REQUEST_SKEW_MS } from "@mako/protocol/device-trust"
import { RETAINED_MS } from "@mako/protocol/retained-history"

/** The account's recent activity window includes the exact seven-day boundary. */
export { RETAINED_MS as SYNC_WINDOW_MS }

/** Preserve the original event time across relists and allow the same clock skew as a signed request. */
export function worktreeActivity(row: { activityAt: string; promptedAt?: string }) {
  return Math.max(Date.parse(row.activityAt), row.promptedAt ? Date.parse(row.promptedAt) : 0)
}

export function recentWorktree(activity: number, now: number) {
  return activity >= now - RETAINED_MS && activity <= now + REQUEST_SKEW_MS
}
