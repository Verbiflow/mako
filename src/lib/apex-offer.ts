/**
 * When "Part of <Apex>?" may stand over a Thread's composer, and when its File it there takes a click
 * (`PartOfApexLine`). Filing makes the Thread one of the Apex's Fins and takes its row out of the list, so the line
 * must never be where a click or a send meant for the composer lands: it isn't there while a turn runs, nor for the rest
 * of a visit in which the person sent, and once it appears its button waits a moment before it files anything.
 */

/** How long the line's button waits after it appears: a click aimed at what stood there before lands on nothing. */
export const OFFER_ARM_MS = 1_500

/**
 * Whether the offer shows: there is one, no turn runs, and the person hasn't sent in this visit (`engaged` names the
 * Thread they last sent in or watched a turn run in). Talking in a Thread is the wrong moment to file it.
 */
export function offerShown(input: { offered: boolean; thread: string | undefined; running: boolean; engaged: string | undefined }): boolean {
  return input.offered && input.thread !== undefined && !input.running && input.engaged !== input.thread
}

/** Whether a click on the line's button files: only once it has stood still on screen for `OFFER_ARM_MS`. */
export function offerArmed(shownAt: number | undefined, now: number): boolean {
  return shownAt !== undefined && now - shownAt >= OFFER_ARM_MS
}

/** The toast after filing: where the Thread went, and where to find it now that it's out of the list. */
export function filedWords(apex: string) {
  return { title: `Filed under ${apex}`, description: `It's one of ${apex}'s Fins now: open ${apex} to find it.` }
}
