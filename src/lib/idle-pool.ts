/**
 * A shared resource that outlives its last holder by a wait (`highlight-pool.tsx`'s workers): made on its first read,
 * held by each view that commits, and ended once nothing has held it for `idleMs`. A read that's never followed by a
 * hold (a render that suspends, or whose root goes) leaves the wait running, so what it made still ends. Apart from
 * React and the workers, so `test-idle-pool.ts` checks the lifetime with its own clock.
 */
export interface IdleTimers<Id> {
  set: (run: () => void, ms: number) => Id
  clear: (id: Id) => void
}

/** The window's own timers. */
export const TIMERS: IdleTimers<ReturnType<typeof setTimeout>> = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id),
}

export function idlePool<T, Id>(make: () => T, end: (value: T) => void, idleMs: number, timers: IdleTimers<Id>) {
  interface Shared {
    value: T
    views: number
    idle?: Id
  }
  let shared: Shared | undefined

  /** With no view holding it, it ends after `idleMs` unless one holds it first. */
  function idle(pooled: Shared) {
    if (pooled.idle !== undefined) timers.clear(pooled.idle)
    pooled.idle = timers.set(() => {
      pooled.idle = undefined
      end(pooled.value)
      if (shared === pooled) shared = undefined
    }, idleMs)
  }

  /** Made on its first read, its idle wait started as it's made: a hold that follows stops it. */
  function entry(): Shared {
    if (shared) return shared
    const made: Shared = { value: make(), views: 0 }
    shared = made
    idle(made)
    return made
  }

  /** Held by each mounted view; the last to let go starts the idle wait. */
  function hold(changed: () => void): () => void {
    const held = entry()
    if (held.idle !== undefined) timers.clear(held.idle)
    held.idle = undefined
    held.views += 1
    changed()
    return () => {
      held.views -= 1
      if (held.views === 0) idle(held)
    }
  }

  return { current: () => entry().value, hold }
}
