import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"
import type { ThreadFold } from "@/lib/thread-fold"
import type { ProjectRow, RailTimes } from "@/lib/thread-folders"
import { acpForThread, threadChildren, type AcpState } from "@/state/acp-state"
import { threadRollup } from "@/state/fin-rollup"
import { threadStatus, type ThreadStatus } from "@/state/thread-status"
import { QUIET_WEEK, restsInRail, type Choice, type SettleRow } from "@/state/rail-settle"

interface Row {
  key: string
  thread: string | undefined
  row: ProjectRow
  at: string
}

// The rail order can be held still under the pointer. Read the actual clock and every
// Session, including one whose unread answer isn't the folded row's leading status.
function quietActivity(row: ProjectRow, state: AcpState, statuses?: Readonly<Record<string, ThreadStatus>>): number | undefined {
  const live = "path" in row ? acpForThread(state, row) : state.conversations[row.key]
  if (live && (live.kind === "starting" || live.permission || live.waitingOn || live.waitingFor || live.turnWait ||
    live.control?.questions?.length || (!live.hydrated && live.hasSessionQuestions) || live.readRefusal ||
    live.quietSince !== undefined || live.copy || live.sending || live.canceling || live.pendingPrompts?.length ||
    live.queued.length || (live.session.status === "failed" && !live.failureSeen) || live.session.status === "running" || live.session.status === "starting" ||
    live.requests?.at(-1)?.status === "uncertain" || live.session.connection === "disconnected")) return
  if ("path" in row) {
    let reviewed = 0
    const status = statuses ? statuses[row.path] : threadStatus(row)
    if (status) {
      if (status.kind === "review" && !status.unread) reviewed = status.at
      else if (status.kind !== "idle") return
    }
    return Math.max(reviewed, Date.parse(row.updatedAt ?? row.startedAt ?? "") || 0, live?.promptedAt ?? 0)
  }
  if (row.status !== "ready" || row.openElsewhere || row.quietSince !== undefined || row.waitingOn || row.processes) return
  return Math.max(row.createdAt, row.movedAt ?? 0, live?.promptedAt ?? row.promptedAt ?? 0)
}

export function restActivity({ key, thread, row }: Row, state: AcpState, fold: ThreadFold, times: RailTimes, statuses?: Readonly<Record<string, ThreadStatus>>): number | undefined {
  let activity = times.get(key)?.at ?? 0
  if (thread) {
    const counts = threadRollup(state, thread)
    if (counts.total !== counts.done) return
    for (const child of threadChildren(state, thread)) activity = Math.max(activity, child.settledAt ?? child.since ?? 0)
  }
  const members = fold.byLead.get(key)?.members
  if (members) {
    for (const member of members) {
      const at = quietActivity(member.kind === "native" ? member.ref : member.presence, state)
      if (at === undefined) return
      activity = Math.max(activity, at)
    }
  } else {
    const at = quietActivity(row, state, statuses)
    if (at === undefined) return
    activity = Math.max(activity, at)
  }
  return activity || undefined
}

export function railResting(
  rows: readonly Row[], pins: readonly string[], marks: Readonly<Record<string, ThreadMarkEntry>>,
  now: number, choices: ReadonlyMap<string, Choice>,
  limit: number, expanded: boolean, activityOf: (row: Row) => number | undefined
) {
  const pinned = new Set(pins)
  const cutoff = new Date(now - QUIET_WEEK).toISOString()
  const visible = new Map<string, SettleRow>()
  let settledKeys = ""
  let open = 0
  for (const item of rows) {
    const { key, thread } = item
    const kept = thread ? choices.get(thread) : undefined
    // An unshown recent row cannot fold automatically, even if its live clock is newer.
    if (open >= limit && !kept && item.at >= cutoff) continue
    const mark = thread && marks[thread]
    const activity = pinned.has(key) || (mark && (mark.status || mark.unreadAt != null)) ? undefined : activityOf(item)
    const at = Date.parse(item.at)
    const settled = activity !== undefined && restsInRail(at, activity, now, kept)
    if (settled) settledKeys += key + "\n"
    else open++
    if (thread && activity !== undefined && (settled ? expanded : open <= limit)) visible.set(thread, { key, thread, activity, settled })
  }
  return { settledKeys, visible }
}

export function sameResting(a: ReturnType<typeof railResting>, b: ReturnType<typeof railResting>): boolean {
  if (a.settledKeys !== b.settledKeys || a.visible.size !== b.visible.size) return false
  for (const [thread, row] of a.visible) {
    const other = b.visible.get(thread)
    if (row.key !== other?.key || row.activity !== other.activity || row.settled !== other.settled) return false
  }
  return true
}
