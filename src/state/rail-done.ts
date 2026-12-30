import { toast } from "sonner"
import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { preferenceScope } from "@/state/preference"
import { markPending, threadMarksStore, writeMarks } from "@/state/thread-marks"

interface Row {
  key: string
  thread?: string
  archived?: boolean
  archiveBlocked?: boolean
  doneCandidate?: DoneCandidate
}

export interface DoneCandidate {
  key: string
  thread: string
  activity: number
  scope: ReturnType<typeof preferenceScope.get>
}

// The rail supplies its latest grouping and clocks. Read them only on selection or action.
let activityOf: ((key: string, thread: string) => number | undefined) | undefined
export function offerDone(read: NonNullable<typeof activityOf>): () => void {
  activityOf = read
  return () => {
    if (activityOf === read) activityOf = undefined
  }
}

export function doneCandidate({ key, thread, archived, archiveBlocked }: Row): DoneCandidate | undefined {
  if (!thread || archived || archiveBlocked || markPending(thread)) return
  const mark = threadMarksStore.get().byThread[thread]
  if (mark?.status || mark?.unreadAt != null) return
  const activity = activityOf?.(key, thread)
  if (activity && Number.isFinite(activity)) return { key, thread, activity, scope: preferenceScope.get() }
}

export function eligibleDone(picked: readonly Row[], offered: ReadonlyMap<string, Row>): DoneCandidate[] {
  const unique = new Map<string, DoneCandidate>()
  for (const { doneCandidate: before } of picked) {
    if (!before || before.scope !== preferenceScope.get()) continue
    const row = offered.get(before.key)
    const current = row && doneCandidate(row)
    if (current?.thread === before.thread && current.activity === before.activity) unique.set(before.thread, before)
  }
  return [...unique.values()]
}

function stillOurs(entry: ThreadMarkEntry): boolean {
  const current = threadMarksStore.get().byThread[entry.thread]
  return entry.status === "done" && entry.by === "person" && entry.statusAt !== null &&
    current?.status === entry.status && current.by === entry.by && current.statusAt === entry.statusAt &&
    !!entry.doneRequest && current.doneRequest === entry.doneRequest &&
    current.unreadAt == null && !markPending(entry.thread)
}

export async function finishPicked(rows: readonly DoneCandidate[], total: number): Promise<void> {
  const scope = preferenceScope.get()
  const receipts = await writeMarks(rows.map(row => row.thread), { status: "done" }, false)
  if (scope !== preferenceScope.get()) return
  const confirmed = new Map(receipts.filter(stillOurs).map(entry => [entry.thread, entry]))
  const count = confirmed.size
  const skipped = total - rows.length
  const unknown = rows.length - count
  const description = [skipped && `${skipped} skipped`, unknown && `${unknown} unconfirmed`].filter(Boolean).join(" · ")
  toast(count ? `${count} Thread${count === 1 ? "" : "s"} marked as done` : "No completions confirmed", {
    description: description || undefined,
    duration: ACTION_TOAST_MS,
    action: count ? {
      label: "Undo",
      onClick: async () => {
        if (scope !== preferenceScope.get()) return
        const ids = rows.flatMap(({ key, thread, activity }) => {
          const receipt = confirmed.get(thread)
          return receipt && stillOurs(receipt) && activityOf?.(key, thread) === activity ? [thread] : []
        })
        const reopened = await writeMarks(ids, { status: null }, false)
        const restored = reopened.filter(entry => entry.status === null).length
        if (scope === preferenceScope.get() && restored !== count) toast(`${restored} of ${count} reopened`, { description: "Review the remaining Threads before reopening them." })
      },
    } : undefined,
  })
}
