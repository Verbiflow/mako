/**
 * Chromium-only scheduling, with the fallback WebKit (Safari, every iPhone browser, a WKWebView shell) needs. Call
 * these, never `requestIdleCallback` or `scheduler.postTask` directly: an unguarded call throws on the first frame
 * there and the desk shows its error screen. The lint rule `no-restricted-globals` holds every other file to this.
 */

/** Stands in for a missing idle callback: a short task after the current one, so the work still lands after paint. */
const FALLBACK_DELAY_MS = 1

/**
 * Runs `work` when the page next has nothing to do, or by `timeout` ms. Where the engine has no idle callback it runs
 * as the next short task and gets no deadline, so work that slices itself by `deadline` stops after one slice.
 * Returns a cancel.
 */
export function whenIdle(work: (deadline?: IdleDeadline) => void, options?: { timeout?: number }): () => void {
  // Read, not tested with `in`: a test that puts a stub back can leave the name there and undefined.
  const idle: typeof requestIdleCallback | undefined = globalThis.requestIdleCallback
  if (idle !== undefined) {
    const handle = requestIdleCallback(work, options)
    return () => cancelIdleCallback(handle)
  }
  const timer = setTimeout(() => work(), FALLBACK_DELAY_MS)
  return () => clearTimeout(timer)
}

/** Whether the engine has `scheduler.postTask` (Chromium does; WebKit and Node don't). */
export const hasPostTask = (): boolean => globalThis.scheduler !== undefined

/** Queues `work` as a visible-priority task (`scheduler.postTask`), or a plain task where the engine has none. */
export function postTask(work: () => void): void {
  if (globalThis.scheduler) void globalThis.scheduler.postTask(work)
  else setTimeout(work, 0)
}
