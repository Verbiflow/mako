import { ROUTE_MIN_WORDS } from "@mako/host/contracts/routing"

/**
 * What the router's answer does to a new Thread's draft (`ApexRouteNote`): whether to ask, and whether the "To" chip
 * goes on or comes off. Apart from the component, so `test-apex-route-note.ts` checks the rules without a window.
 */

/** A draft is worth asking about once it has six words and one of the person's Apexes says what it handles. */
export function routeWanted(text: string, apexes: readonly { conversation?: string; description?: string }[]): boolean {
  return text.trim().split(/\s+/).length >= ROUTE_MIN_WORDS && apexes.some((apex) => apex.conversation && apex.description)
}

/** Whether the draft's chip comes off (`unaddress`), and whether the router's Apex then goes on (`address`). */
export interface ChipStep {
  unaddress: boolean
  address: boolean
}

/**
 * What a settled answer does to the draft's chip, given the Apex a `clear` answer names (`fits`, by Thread), the chip
 * the draft wears (`addressed`, `routed` set when the router put it there) and the Apex the person took off this
 * draft (`dismissed`). A chip the router set comes off once the words no longer say so; one the person chose stays.
 * The router's Apex goes on unless it's already there, the person chose one themselves, or took this one off.
 */
export function chipStep(fits: string | undefined, addressed: { thread: string; routed?: string } | undefined, dismissed: string | undefined): ChipStep {
  const unaddress = addressed?.routed !== undefined && addressed.thread !== fits
  const address = fits !== undefined && dismissed !== fits && !(addressed && (addressed.thread === fits || addressed.routed === undefined))
  return { unaddress, address }
}

