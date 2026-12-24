import type { Foreground } from "../base/foreground.js"
import { hostLog, hostWarn } from "../base/host-log.js"

/**
 * Takes up what the last host left: the turns its exit cut short (`continueRestarted`), then its Fins
 * (`resumeFins`). Not before the first window's desk is answered (`Foreground.firstDeskAnswered`): read in beside it,
 * a person-sized profile's Fins held that boot back 5 s. Never behind every hold of the foreground (`idle`): each
 * harness launch waits for this (`HarnessAccounts.gateLaunches`) while it holds the foreground itself, and a cloud
 * machine holds it until its first harness has started, so each waited for the other until a cap ran out. A fresh
 * cloud machine's first harness started 120 s late, and a desktop's launch made before this ran waited up to 60 s.
 */
export function takeUpLeft(foreground: Pick<Foreground, "firstDeskAnswered">, work: { continueRestarted: () => Promise<void>; resumeFins?: (() => Promise<void>) | undefined }): Promise<void> {
  return (async () => {
    await foreground.firstDeskAnswered()
    const began = performance.now()
    await work.continueRestarted()
    const continued = performance.now()
    await work.resumeFins?.()
    hostLog("agents", "what the last host left taken up", { continuedMs: Math.round(continued - began), resumedMs: Math.round(performance.now() - continued) })
  })().catch((error: Error) => hostWarn("agents", "what the last host left wasn't taken up", { error: error.message }))
}
