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

/**
 * The person's explicit opens, counted: what an ask held for its listing, or an action that lands late, checks to see
 * they opened nothing since. Only the person's move it. One the window makes (`asWindow`), an open or a covering pane
 * among them, claims nothing of theirs: counted, it would drop a held ask that nothing the person did let go of.
 */
let intent = 0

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

/**
 * Where a change to what's on screen comes from, which every change to it takes: the window's own (`WINDOW`), or the
 * person's as of when it was taken (`personNow`, `claimOpen`). A change made by the person's lands as theirs while
 * they've opened nothing since, and as the window's once they have, so an ask held for its listing since then still
 * stands. It's taken where the person acts, in the click or the sync start of an action, and carried past every await:
 * one taken after an await would claim the person's newer intent for an older action.
 */
class Origin {
  readonly #window: boolean
  #at: number
  #applying = 0

  private constructor(window: boolean, at: number) {
    this.#window = window
    this.#at = at
  }

  /** Made only here: the class's value isn't exported, so an origin comes from `WINDOW`, `personNow` or `claimOpen`. */
  static made(window: boolean): Origin {
    return new Origin(window, intent)
  }

  /** Whether a change made by this now is the person's: taken from them, and nothing opened since. */
  mine(): boolean {
    return !this.#window && this.#at === intent
  }

  /**
   * Runs `change` as where it came from. Made by the person's, it's theirs while they opened nothing since, and what it
   * opens is counted as theirs from then on, so the action's own next change is theirs too. A change it makes inside
   * one it's already making is part of that one.
   */
  apply<T>(change: () => T): T {
    if (this.#applying > 0) return change()
    if (!this.mine()) return asWindow(change)
    this.#applying += 1
    try {
      return change()
    } finally {
      this.#applying -= 1
      this.#at = intent
    }
  }
}

export type { Origin }

/** The window's own changes: its start, a reload's restore, a pane closed because its Session went. */
export const WINDOW: Origin = Origin.made(true)

/**
 * The person's change, as of now: taken in their click or the sync start of an action, never after an await. Taken
 * inside the window's own change (a reply an older build sends as it lands), it's the window's.
 */
export function personNow(): Origin {
  return Origin.made(windowChanging())
}

/**
 * The person's explicit open, claimed before its target is resolved: the intent moves now, so an ask held before it
 * lets go, and the open lands as theirs while nothing else was opened since.
 */
export function claimOpen(): Origin {
  moveIntent()
  return personNow()
}

/** Runs `change` as `by` says it came from (`Origin.apply`). */
export function apply<T>(by: Origin, change: () => T): T {
  return by.apply(change)
}

/** Whether the change being made now is the window's own. */
export function windowChanging(): boolean {
  return depth > 0
}

/** True while the person has opened nothing since this was taken. */
export function unmoved(): () => boolean {
  const at = intent
  return () => at === intent
}

/** The person opened something, or covered the conversation: what was asked before is no longer what they want. */
export function moveIntent(): void {
  if (depth === 0) intent += 1
}

/**
 * Claims the person's intent for an open, before resolving its target: true while nothing else was opened since. One
 * the window makes claims nothing, so it goes ahead only while the person opened nothing since either.
 */
export function claimIntent(): () => boolean {
  moveIntent()
  return unmoved()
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
 * window's finishing it, so the newer ask that overtook it (one held for its listing) still stands and opens. One begun
 * inside the window's own change (a reply an older build sends as it lands) is the window's whenever it lands.
 */
export function landing(mine: () => boolean): <T>(change: () => T) => T {
  const window = windowChanging()
  return (change) => (!window && mine() ? change() : asWindow(change))
}

/**
 * `landing` for an action that changes the screen once an answer it awaits comes (a fork, a capture, a transfer, a reply
 * that reopens its conversation, a tab closed): taken as it starts, so the change is the person's while they opened
 * nothing since. `scripts/check-late-landings.mjs` holds every late change in src/state to this, `asWindow` or an
 * intent check.
 */
export function landsLater(): <T>(change: () => T) => T {
  return landing(unmoved())
}
