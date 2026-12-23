import { ROUTE_KEPT_MS, ROUTE_MIN_WORDS, type RouteAnswer } from "@mako/host/contracts/routing"

/**
 * What the router's answer does to a new Thread's draft (`ApexRouteNote`): whether to ask, and whether the "To" chip
 * goes on or comes off. Apart from the component, so `test-apex-route-note.ts` checks the rules without a window.
 */

/**
 * How long a draft stays still before it's routed. At 600 ms a pause between words or clauses asked again, about one
 * utility-model call every few words; at 1.5 s a draft is asked once the person stops to think or is done
 * (`scripts/bench-apex-route-pause.ts`). Words already answered show their chip at once (`KeptRoutes`).
 */
export const ROUTE_STILL_MS = 1_500

/** A draft is worth asking about once it has six words and one of the person's Apexes says what it handles. */
export function routeWanted(text: string, apexes: readonly { conversation?: string; description?: string }[]): boolean {
  return text.trim().split(/\s+/).length >= ROUTE_MIN_WORDS && apexes.some((apex) => apex.conversation && apex.description)
}

/** Whether the draft's chip comes off (`unaddress`), and whether the router's Apex then goes on (`address`). */
interface ChipStep {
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


/** The most answers a window keeps for drafts it routed. */
const ROUTES_KEPT = 50

/** Words as the host's router keys its answers: the folder, then the words in lower case with single spaces. */
function routeKey(folder: string | undefined, text: string): string {
  return `${folder ?? ""}\n${text.trim().toLowerCase().replace(/\s+/g, " ")}`
}

/**
 * The answers a window showed for drafts, kept as long as the host keeps them (`ROUTE_KEPT_MS`), so words typed again
 * show their chip at once instead of after the pause. Only `clear` and `likely` are kept: the answers that show
 * something, never a doubt that a slow or missing model also reads as.
 */
export class KeptRoutes {
  readonly #kept = new Map<string, { at: number; route: RouteAnswer }>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  get(folder: string | undefined, text: string): RouteAnswer | undefined {
    const key = routeKey(folder, text)
    const kept = this.#kept.get(key)
    if (!kept) return undefined
    if (this.#now() - kept.at < ROUTE_KEPT_MS) return kept.route
    this.#kept.delete(key)
    return undefined
  }

  keep(folder: string | undefined, text: string, route: RouteAnswer): void {
    if (route.level !== "clear" && route.level !== "likely") return
    const key = routeKey(folder, text)
    this.#kept.delete(key)
    this.#kept.set(key, { at: this.#now(), route })
    for (const oldest of this.#kept.keys()) {
      if (this.#kept.size <= ROUTES_KEPT) break
      this.#kept.delete(oldest)
    }
  }
}

/** A draft as it was typed: what it said from `at` on, until the next moment. */
export interface DraftMoment {
  at: number
  text: string
}

/**
 * The words a composer asks the router about as a draft is typed, by `ApexRouteNote`'s rule: the draft has stayed
 * the same for `stillMs` and is worth asking (`wanted`), and the window kept no answer for those words (`known`). A
 * draft's last moment stays still. The bench and the test read this; the component runs the same rule with a timer.
 */
export function draftAsks(moments: readonly DraftMoment[], stillMs: number, wanted: (text: string) => boolean, known: (text: string) => boolean = () => false): string[] {
  return moments.flatMap((moment, at) => {
    const next = moments[at + 1]
    const still = next ? next.at - moment.at : Number.POSITIVE_INFINITY
    return still >= stillMs && wanted(moment.text) && !known(moment.text) ? [moment.text] : []
  })
}
