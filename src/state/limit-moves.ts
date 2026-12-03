import { toast } from "sonner"
import type { LimitNoticeChoice, LimitPlaces, LimitWaitChoice, LimitWaitUntil } from "@mako/host/contracts/agents"
import { getMako, hasBridge } from "@/lib/bridge"

/*
 * The person's moves from a limit (`docs/multiple-accounts.md`): where a held Thread or tree can go on, and the click
 * that sends it there or keeps it waiting. Only the views that offer them (the composer's limit line, a tree's notice,
 * the Inbox's row) read these, so they stay out of the desk's start set (`scripts/check-desk-start-set.mjs`).
 */

/** Every place the person can click to from a limit, best first, with what's out and until when; a tree's with its waiting Fins. */
export async function limitPlaces(conversation: string, notice?: string): Promise<LimitPlaces | undefined> {
  if (!hasBridge()) return undefined
  return getMako().agentsLimitPlaces(conversation, notice).then((places) => places ?? undefined, () => undefined)
}

/** The person pressed a tree's card. False when it didn't go, with a toast that says so. */
export async function continueNext(conversation: string, choice?: LimitNoticeChoice, request: string = crypto.randomUUID()): Promise<boolean> {
  try {
    const went = await getMako().agentsContinueNext(conversation, request, choice)
    if (!went) toast("This Thread can't go on there now")
    return went
  } catch (error) {
    toast.error("This Thread didn't move", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}

/** The person's click on a Thread a limit holds: it goes on at `place` (`LimitPlace.place`). False, with a toast, when it didn't. */
export async function continueAt(conversation: string, place: string, request: string = crypto.randomUUID()): Promise<boolean> {
  try {
    const went = await getMako().agentsContinueAt(conversation, request, place)
    if (!went) toast("This Thread can't go on there now")
    return went
  } catch (error) {
    toast.error("This Thread didn't move", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}

/**
 * The person's Wait on a tree's notice: its waiting Fins (one, or all it showed) go at the reset, or not before their
 * time. False, with a toast, when it didn't take.
 */
export async function waitUntil(conversation: string, until: LimitWaitUntil, choice: LimitWaitChoice, request: string = crypto.randomUUID()): Promise<boolean> {
  try {
    const took = await getMako().agentsWaitUntil(conversation, request, until, choice)
    if (!took) toast("That wait has moved on")
    return took
  } catch (error) {
    toast.error("That time wasn't kept", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}
