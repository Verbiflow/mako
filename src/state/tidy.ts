import { mapLimit } from "@mako/protocol/map-limit"
import type { TidyProposal, TidyReview } from "@mako/host/contracts/tidy"
import { getMako, hasBridge } from "@/lib/bridge"
import { preferenceScope } from "@/state/preference"
import { markPending, threadMarksStore, useThreadMarks, type ThreadMarksState } from "@/state/thread-marks"

function proposals({ byThread }: ThreadMarksState): readonly TidyProposal[] {
  return Object.values(byThread).flatMap(entry => entry.tidy && !entry.status && entry.unreadAt === null ? [entry.tidy] : [])
    .sort((a, b) => b.createdAt - a.createdAt || a.thread.localeCompare(b.thread))
}

export function useTidyProposals(): readonly TidyProposal[] {
  return useThreadMarks(proposals)
}

type Action = Exclude<TidyReview["action"], "undo">
interface Result {
  confirmed: number
  unconfirmed: number
  undo?: () => Promise<number>
}

/** The owner broadcasts the resulting mark. A lost reply never becomes consent or a second click. */
export async function reviewTidy(rows: readonly TidyProposal[], action: Action, deselected: readonly TidyProposal[] = []): Promise<Result> {
  const scope = preferenceScope.get()
  const decisions = new Map(rows.map(row => [row.thread, row]))
  if (action === "approve") for (const row of deselected) decisions.set(row.thread, row)
  const skipped = new Set(deselected.map(row => row.thread))
  const done: TidyProposal[] = []
  async function send(row: TidyProposal, choice: TidyReview["action"]): Promise<boolean> {
    const { thread, id } = row
    if (!hasBridge() || preferenceScope.get() !== scope || markPending(thread)) return false
    if (choice !== "undo" && threadMarksStore.get().byThread[thread]?.tidy?.id !== id) return false
    try {
      const entry = await getMako().markThread(crypto.randomUUID(), thread, { review: { id, action: choice } })
      if (preferenceScope.get() !== scope || entry.thread !== thread || entry.tidy) return false
      return choice === "approve" ? entry.status === "done" && entry.by === "person" : entry.status === null
    } catch {
      return false
    }
  }

  let confirmed = 0
  let unconfirmed = 0
  await mapLimit([...decisions.values()], 4, async row => {
    const choice = action === "approve" && skipped.has(row.thread) ? "dismiss" : action
    if (!await send(row, choice)) unconfirmed++
    else if (choice === action) {
      confirmed++
      if (choice === "approve") done.push(row)
    }
  })
  const result: Result = { confirmed, unconfirmed }
  if (done.length) result.undo = async () => {
    const reopened = await mapLimit(done, 4, row => send(row, "undo"))
    return reopened.filter(Boolean).length
  }
  return result
}
