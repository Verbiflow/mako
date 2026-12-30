import { mapLimit } from "@mako/protocol/map-limit"
import type { TidyProposal, TidyReview } from "@mako/host/contracts/tidy"

export type TidyAction = Exclude<TidyReview["action"], "undo">
export interface TidyResult {
  requests?: ReadonlyMap<string, string>
  confirmed: number
  unconfirmed: number
  unconfirmedIds: ReadonlySet<string>
  undo?: () => Promise<number>
}

/** Both desks count only owner acknowledgements and offer Undo for confirmed approvals alone. */
export async function reviewTidyBatch(
  rows: readonly TidyProposal[],
  action: TidyAction,
  deselected: readonly TidyProposal[],
  dispatch: (row: TidyProposal, choice: TidyReview["action"]) => Promise<boolean>,
): Promise<TidyResult> {
  const decisions = new Map(rows.map(row => [row.thread, row]))
  if (action === "approve") for (const row of deselected) decisions.set(row.thread, row)
  const skipped = new Set(deselected.map(row => row.thread))
  const done: TidyProposal[] = []
  async function send(row: TidyProposal, choice: TidyReview["action"]): Promise<boolean> {
    try {
      return await dispatch(row, choice)
    } catch {
      return false
    }
  }
  let confirmed = 0
  const unconfirmedIds = new Set<string>()
  await mapLimit([...decisions.values()], 4, async row => {
    const choice = action === "approve" && skipped.has(row.thread) ? "dismiss" : action
    if (!await send(row, choice)) unconfirmedIds.add(row.id)
    else if (choice === action) {
      confirmed++
      if (choice === "approve") done.push(row)
    }
  })
  const result: TidyResult = { confirmed, unconfirmed: unconfirmedIds.size, unconfirmedIds }
  if (done.length) result.undo = async () => {
    const reopened = await mapLimit(done, 4, row => send(row, "undo"))
    return reopened.filter(Boolean).length
  }
  return result
}
