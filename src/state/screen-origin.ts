/**
 * Where a change to what's on screen came from. The window makes some by itself: its start choosing what it shows,
 * its panes and focus put back after a reload, a pane closed because its Session went, a conversation it no longer
 * lists taken off screen, a Thread followed where its record moved. Those are the window's; every other change is the
 * person's. A held open (`open-when-listed.ts`) lets go only for the person's, so it is marked where the window's are
 * made, by running them in `asWindow`.
 *
 * Only the window's own bookkeeping may use it, never an action the person takes: a person's change run here would be
 * hidden from what waits on them.
 */
let depth = 0

/** One who waits on the person's changes: told as the window starts a change of its own, and as it ends. */
export interface WindowChangeWatch {
  /** Before the window's change: anything changed since the watch last looked is the person's. */
  starting: () => void
  /** After it: what's on screen now is as the window left it. */
  settled: () => void
}

const watches = new Set<WindowChangeWatch>()

/**
 * Runs `change` as the window's own. Nests: only the outermost call starts and ends it for those watching. It's for a
 * change made in one go: the scope ends at the callback's return, so a change that lands after an await is made by
 * `landing`.
 */
export function asWindow<T>(change: () => T): T {
  if (depth === 0) for (const watch of watches) watch.starting()
  depth += 1
  try {
    return change()
  } finally {
    depth -= 1
    if (depth === 0) for (const watch of watches) watch.settled()
  }
}

/** Whether the change being made now is the window's own. */
export function windowChanging(): boolean {
  return depth > 0
}

/**
 * Hears each outermost `asWindow` start and end. A store can hold its word until a batch ends, so the watcher can't
 * tell a change by when it hears of it: one made before the window's began is the person's, one made during it is
 * the window's. Returns what stops it.
 */
export function onWindowChange(watch: WindowChangeWatch): () => void {
  watches.add(watch)
  return () => void watches.delete(watch)
}

/**
 * How a change that lands after an await is made: as it began while `mine` says nothing was opened since; else as the
 * window's finishing it, so the newer ask that overtook it (one held for its listing) still stands and opens.
 */
export function landing(mine: () => boolean): <T>(change: () => T) => T {
  return (change) => (mine() ? change() : asWindow(change))
}
