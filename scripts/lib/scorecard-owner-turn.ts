import { z } from "zod"

// Whose a scorecard item's failure is (scripts/scorecard-sync.ts). An item whose turn failed on the owner drew nothing
// for the watcher to catch up on, so the card counts it apart (`ownerTurn`) rather than as the watcher's miss. Every
// other failure is the watcher's route's, and counts against it.

/** The approval a desk holds open, if any, as its `approval` ask answers. */
const AskingSchema = z.object({ id: z.string() }).loose().nullable()

/**
 * An approval the watcher never drew. When the owner never drew it either, its turn failed before asking, which is the
 * owner's, said with the turn's status. When the owner drew it, the watcher missed it.
 */
export function undrawnApproval(ownerDrew: boolean, status: string | undefined): string | undefined {
  return ownerDrew ? undefined : `never asked (${status ?? "unknown"})`
}

/**
 * An owner turn that never settled. One still asking the approval the watcher answered (`answered`, its id) is waiting
 * on that answer, which never reached it: the watcher's route lost it, so it's the watcher's miss, and `why` says so.
 * Any other is the owner's own turn failing, as is an owner that can't say what it asks.
 */
export async function unsettledTurn(asking: () => Promise<unknown>, answered: string | undefined): Promise<{ ownerTurn?: "unsettled"; why: string }> {
  if (answered === undefined) return { ownerTurn: "unsettled", why: "the owner's turn never settled" }
  const held = await asking().then((value) => AskingSchema.parse(value)?.id, (error: Error) => new Error(`the owner couldn't say what it asks: ${error.message}`))
  if (held === answered) return { why: `the owner still asks approval ${answered}: the watcher's answer never reached it` }
  return { ownerTurn: "unsettled", why: held instanceof Error ? held.message : `the owner's turn never settled after approval ${answered} reached it` }
}

/** An item as the card counts it: what the watcher drew of it, and how it ended. */
export interface Counted {
  watcherAt: Array<number | undefined>
  complete: boolean | null
  error?: string
  ownerTurn?: string
}

/**
 * How many items the watcher caught up on after a disturbance, of those whose owner turn ran, with those whose turn
 * failed on the owner said apart; none for a disturbance no item had.
 */
export function caughtUp(disturbed: readonly Counted[]): string | null {
  if (!disturbed.length) return null
  const ran = disturbed.filter((sample) => !sample.ownerTurn)
  const passed = ran.filter((sample) => sample.watcherAt.every((at) => at !== undefined) && sample.complete !== false && !sample.error).length
  const failed = disturbed.length - ran.length
  return `${passed}/${ran.length}${failed ? ` (${failed} owner turn${failed === 1 ? "" : "s"} failed)` : ""}`
}
