/**
 * How an idle host's timers are counted (`check-host-headless.mjs` holds them to budgets): by the place that made
 * each, so a source counts once each time it fires. The loop's watch is the exception. While named work is open it
 * checks the loop every 20 ms (`EventLoopWatch.check`), so its re-arms measure how long that work ran, not something
 * polling. They are counted as time the host spent working instead: on a slow runner one job's 0.5 s read as 26
 * timers and failed the gate (run 48678330603), and a core that took 10 s to load read as 178 (run 48642165331).
 */

/** The watch's next check while named work is still open. */
export const WATCH_RECHECK = /EventLoopWatch\.check\b/
/** How often the watch checks the loop while named work is open, when the host didn't say (`/health`'s eventLoop). */
const WATCH_RESOLUTION_MS = 20

/**
 * An idle window's timers by source: `perSecond` counts every site but the watch's re-arms; `workingS` is how long named
 * work was open, from the host's own count of the watch's checks when it gave one, else from the re-arms.
 */
export function idleTimers(idle) {
  const timers = Object.entries(idle.timers)
  const sources = timers.filter(([site]) => !WATCH_RECHECK.test(site))
  const rechecks = timers.filter(([site]) => WATCH_RECHECK.test(site)).reduce((total, [, count]) => total + count, 0)
  const fired = sources.reduce((total, [, count]) => total + count, 0)
  return {
    sources,
    perSecond: fired / idle.seconds,
    rechecks,
    workingS: idle.watch?.workingS ?? Math.round((rechecks * WATCH_RESOLUTION_MS) / 100) / 10,
    resolutionMs: idle.watch?.resolutionMs ?? WATCH_RESOLUTION_MS,
  }
}
