import type { TidyProposal } from "@mako/host/contracts/tidy"
import { reviewTidyBatch, type TidyAction, type TidyResult } from "@/lib/tidy-review"
import { getMako, hasBridge } from "@/lib/bridge"
import { preferenceScope } from "@/state/preference"
import { applyThreadMarks, markPending, threadMarksStore, useThreadMarks, type ThreadMarksState } from "@/state/thread-marks"

function proposals({ byThread }: ThreadMarksState): readonly TidyProposal[] {
  return Object.values(byThread).flatMap(entry => entry.tidy && !entry.status && entry.unreadAt === null ? [entry.tidy] : [])
    .sort((a, b) => b.createdAt - a.createdAt || a.thread.localeCompare(b.thread))
}

export function useTidyProposals(): readonly TidyProposal[] {
  return useThreadMarks(proposals)
}

/** The owner broadcasts the resulting mark. A lost reply never becomes consent or a second click. */
export async function reviewTidy(rows: readonly TidyProposal[], action: TidyAction, deselected: readonly TidyProposal[] = []): Promise<TidyResult> {
  const scope = preferenceScope.get()
  const requests = new Map<string, string>()
  const result = await reviewTidyBatch(rows, action, deselected, async (row, choice) => {
    const { thread, id } = row
    if (!hasBridge() || preferenceScope.get() !== scope || markPending(thread)) return false
    const before = threadMarksStore.get().byThread[thread]
    if (choice !== "undo" && before?.tidy?.id !== id) return false
    const entry = await getMako().markThread(crypto.randomUUID(), thread, { review: { id, action: choice } })
    if (preferenceScope.get() !== scope || entry.thread !== thread || entry.tidy) return false
    if (choice === "approve") {
      if (entry.status !== "done" || entry.by !== "person" || !entry.doneRequest) return false
      requests.set(thread, entry.doneRequest)
    } else if (entry.status !== null) return false
    // A remote owner's listing can lag behind its reply. Never replace an intervening mark.
    if (!markPending(thread) && before === threadMarksStore.get().byThread[thread] &&
        (choice !== "undo" || (before?.doneRequest && before.doneRequest === requests.get(thread))))
      applyThreadMarks([entry])
    return true
  })
  return { ...result, requests }
}
