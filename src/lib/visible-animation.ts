/**
 * Only what a person can see moves, and whatever they can see of work in
 * progress moves for as long as the work runs and they might be looking. A running turn's live row, a
 * compaction under way and every loading label sweep their words (`Shimmer`),
 * and every spinner turns (`Spinner`), in every pane that shows them;
 * scrolled out of view, in a hidden window or for a reader who asked for
 * reduced motion, they would still be repainting.
 *
 * One `IntersectionObserver` serves every animated element. Each gets
 * `--visible-animation-state` (`running` or `paused`), which CSS animations
 * read as their `animation-play-state` and descendants inherit, and
 * `--visible-animation-will-change`, so a layer is promoted only while it
 * moves. An element starts paused until the observer has seen it, and
 * moves again as soon as it is back in view or its window is shown. A rule
 * reads the gate with `running` as its fallback, so an element nobody
 * observes keeps moving rather than standing still. (The orbs, painted on a
 * canvas by their worker, pause the same way in `orb-client.ts`.)
 *
 * A phase-locked element (`observePhaseLockedAnimation`) also runs on the
 * document's one clock: each time it starts moving, its animations' start is
 * set to the timeline's origin, so every such mark on screen is at the same
 * point of its loop however late it mounted, re-sorted or came back into
 * view. Every loop the gate starts moves in steps, 30 a second, on one grid
 * (`motion-steps.ts`): the compositor draws nothing for the frames between.
 */

type Animated = HTMLElement | SVGElement

interface Observed {
  element: Animated
  intersecting: boolean
  phaseLocked?: boolean
  needsFocus: boolean
}

const observed = new Map<Element, Observed>()
let observer: IntersectionObserver | null = null
let reducedMotion: MediaQueryList | null = null

/** The steps every gated animation moves on (`motion-steps.ts`), loaded with the first to move. */
let motionSteps: Promise<typeof import("./motion-steps")> | undefined

function apply(entry: Observed, running: boolean) {
  const { element } = entry
  element.style.setProperty("--visible-animation-state", running ? "running" : "paused")
  element.style.setProperty("--visible-animation-will-change", running ? "transform" : "auto")
  // Reading the animations flushes the style just set, so each is already playing when its start moves.
  if (running && entry.phaseLocked) for (const animation of element.getAnimations({ subtree: true })) animation.startTime = 0
  // In the order they're asked: every call waits on the one load.
  if (running) void (motionSteps ??= import("./motion-steps")).then((steps) => steps.moved(element, Boolean(entry.phaseLocked)))
}

/**
 * How long work keeps moving in a window that has neither focus nor the person's pointer or keys, where nothing says
 * whether it's covered: then it rests on a still frame, until either comes back. A window under another of its own
 * size still reads `visible` to Chromium on macOS, so a desk left behind a maximized editor with a Fin working drew
 * every frame all day: 12–14% of a core in the GPU process and as much again in its renderer (`npm run audit:desk --
 * --phases gpu`). The desktop app on a Mac says when its window is covered (`window-cover-electron.ts`,
 * `setWindowCovered`), and then this stand-in steps aside: a covered window rests at once, and progress indicators in view keep
 * moving however long they go without focus. Fin gestures and Shiver sweeps also require focus.
 */
const unattendedMs = 120_000
let focused = false
let attended = true
let unattendedTimer: ReturnType<typeof setTimeout> | undefined
/** Whether other windows wholly cover this one, where the desktop app says; `null` where nothing does. */
let covered: boolean | null = null

/** The person may be looking: move again, and in a window without focus, wait again for them to stop. */
function attention() {
  clearTimeout(unattendedTimer)
  const wasFocused = focused
  focused = document.hasFocus()
  unattendedTimer =
    focused || covered !== null
      ? undefined
      : setTimeout(() => {
          attended = document.hasFocus()
          updateAll()
        }, unattendedMs)
  if (!attended) {
    attended = true
    updateAll()
  } else if (wasFocused !== focused) {
    for (const entry of observed.values()) if (entry.needsFocus) update(entry)
  }
}

/**
 * Whether other windows wholly cover this one, as the desktop app reads it: covered, its motion rests at once, and
 * the unattended stand-in is off while anything is said; `null` hands back to the stand-in.
 */
export function setWindowCovered(next: boolean | null): void {
  covered = next
  attended = true
  attention()
  updateAll()
  for (const listener of coverListeners) listener()
}

const coverListeners = new Set<() => void>()

/** Whether other windows wholly cover this one as last said, and each change: for motion that keeps its own gate (`OceanScene`). */
export function windowCovered(): boolean {
  return covered === true
}

export function onWindowCovered(listener: () => void): () => void {
  coverListeners.add(listener)
  return () => coverListeners.delete(listener)
}

/** Focus, or a pointer or key in the window: the person may be looking. */
const ATTENTION_EVENTS = ["focus", "blur", "pointermove", "keydown", "wheel"] as const

function update(entry: Observed) {
  apply(entry, entry.intersecting && (!entry.needsFocus || focused) && attended && covered !== true && document.visibilityState === "visible" && !reducedMotion?.matches)
}

function updateAll() {
  for (const entry of observed.values()) update(entry)
}

/** Shown again counts as attention: whoever brought the window back is looking at it. */
function shownAgain() {
  if (document.visibilityState === "visible") attention()
  updateAll()
}

/**
 * Starts pausing `element`'s animations whenever it is off screen, its
 * window hidden or unattended, or motion reduced. Usable as a React ref callback: the
 * returned function stops observing and leaves the element paused.
 */
export function observeVisibleAnimation(element: Animated | null, phaseLocked = false): (() => void) | undefined {
  if (element === null) return undefined
  // The Fin's label and the Shiver's counts still say what is running. Gate their decoration here so a mark
  // rejoining the shared clock can't restart itself on a scroll or status change in a blurred window.
  const needsFocus = element.matches('.live-mark[data-kind="fin"] > :is(.live-mark-body, .live-mark-water), [data-shiver] :is(.shimmer-text, .shiver-bar-working)')
  const entry: Observed = { element, intersecting: false, phaseLocked, needsFocus }
  apply(entry, false)
  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
    reducedMotion.addEventListener("change", updateAll)
    document.addEventListener("visibilitychange", shownAgain)
    // Heard for as long as the page lives (adding the same listener again adds nothing): a label that mounts later
    // finds the window's attention already known.
    for (const event of ATTENTION_EVENTS) window.addEventListener(event, attention, true)
    attention()
    observer = new IntersectionObserver((records, source) => {
      if (source !== observer) return
      for (const record of records) {
        const found = observed.get(record.target)
        if (!found) continue
        found.intersecting = record.isIntersecting
        update(found)
      }
    })
  }
  observed.set(element, entry)
  observer.observe(element)
  return () => {
    if (observed.get(element) !== entry) return
    observed.delete(element)
    observer?.unobserve(element)
    apply(entry, false)
    if (observed.size > 0) return
    observer?.disconnect()
    observer = null
    reducedMotion?.removeEventListener("change", updateAll)
    reducedMotion = null
    document.removeEventListener("visibilitychange", shownAgain)
  }
}

/** `observeVisibleAnimation` on the shared clock: usable as a ref callback. */
export function observePhaseLockedAnimation(element: Animated | null): (() => void) | undefined {
  return observeVisibleAnimation(element, true)
}
