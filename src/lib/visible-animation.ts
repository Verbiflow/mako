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
 * (`MOTION_FRAME_RATE`): the compositor draws nothing for the frames between.
 *
 * A sweep (the crest of light through a `.shimmer-text` label) moves on a
 * clock of its own (`shimmer-sweep.ts`), started and stopped on the same
 * gate.
 */

type Animated = HTMLElement | SVGElement

interface Observed {
  element: Animated
  intersecting: boolean
  phaseLocked?: boolean
}

const observed = new Map<Element, Observed>()
let observer: IntersectionObserver | null = null
let reducedMotion: MediaQueryList | null = null

/** The sweep's clock (`shimmer-sweep.ts`), loaded with the first label that sweeps: the first paint doesn't need it. */
let sweepClock: Promise<typeof import("./shimmer-sweep")> | undefined

/**
 * How many times a second a gated animation changes: a mark, a spinner or the Shiver bar moves a few pixels, and at a
 * display's 120 Hz each one had the compositor draw the window 120 times a second, 15% of a core in the GPU process
 * for a working Apex on screen (`npm run audit:desk -- --phases motion`). Stepped at 30, the frames between steps
 * change nothing, so nothing is drawn for them: 6–7%. Every loop's length (0.9 to 4.8 s) is a whole number of steps at
 * 30, and every one starts on the same grid of steps, so the marks on screen change together, in one drawn frame.
 * (What stays is the compositor waking each frame to find nothing changed: at 15 a second it cost the same, so the
 * marks keep 30.)
 */
export const MOTION_FRAME_RATE = 30
const STEP_MS = 1000 / MOTION_FRAME_RATE

/**
 * Steps `animation` at `MOTION_FRAME_RATE`, keeping its curve: the steps quantize its progress through each loop
 * (the effect's easing), and its keyframes' own easing still shapes where each step lands. A loop that already moves
 * in steps keeps its own.
 */
function stepAnimation(animation: Animation) {
  const effect = animation.effect
  if (!(effect instanceof KeyframeEffect)) return
  const { duration, easing } = effect.getTiming()
  // A length in milliseconds; `auto` (and NaN) isn't one, and has nothing to step.
  const length = Number(duration)
  if (!(length > 0) || easing?.startsWith("steps")) return
  effect.updateTiming({ easing: `steps(${Math.max(1, Math.round(length / STEP_MS))})` })
}

/** Where `animation` starts, moved onto the steps' grid (a whole number of steps from the timeline's origin) or to it. */
function alignStart(animation: Animation, phaseLocked: boolean) {
  if (phaseLocked) {
    animation.startTime = 0
    return
  }
  const now = Number(document.timeline.currentTime ?? 0)
  const start = animation.startTime === null ? now - Number(animation.currentTime ?? 0) : Number(animation.startTime)
  animation.startTime = Math.round(start / STEP_MS) * STEP_MS
}

function apply(entry: Observed, running: boolean) {
  // In the order they're asked: every call waits on the one load.
  if (entry.element.classList.contains("shimmer-text"))
    void (sweepClock ??= import("./shimmer-sweep")).then((clock) => clock.sweepWhile(entry.element, running))
  entry.element.style.setProperty("--visible-animation-state", running ? "running" : "paused")
  entry.element.style.setProperty("--visible-animation-will-change", running ? "transform" : "auto")
  if (!running) return
  // Reading the animations flushes the style just set, so each is already playing when its start moves.
  for (const animation of entry.element.getAnimations({ subtree: true })) {
    // Loops only: a transition or an entrance under way runs as it was asked to.
    if (animation.effect?.getTiming().iterations !== Infinity) continue
    stepAnimation(animation)
    alignStart(animation, Boolean(entry.phaseLocked))
  }
}

/**
 * How long work keeps moving in a window that has neither focus nor the person's pointer or keys: then it rests on a
 * still frame, until either comes back. macOS's window covered by others still reads `visible` to Chromium in
 * Electron, so a desk left behind an editor with a Fin working drew every frame all day: 12–14% of a core in the GPU
 * process and as much again in its renderer (`npm run audit:desk -- --phases gpu`).
 */
let unattendedMs = 120_000
let attended = true
let unattendedTimer: ReturnType<typeof setTimeout> | undefined

/** The person may be looking: move again, and in a window without focus, wait again for them to stop. */
function attention() {
  clearTimeout(unattendedTimer)
  unattendedTimer = document.hasFocus()
    ? undefined
    : setTimeout(() => {
        attended = document.hasFocus()
        updateAll()
      }, unattendedMs)
  if (attended) return
  attended = true
  updateAll()
}

/** How long an unattended window keeps moving, counted from now: a check's stand-in for two minutes of nobody. */
export function setUnattendedAfter(ms: number): void {
  unattendedMs = ms
  attention()
}

/** Focus, or a pointer or key in the window: the person may be looking. */
const ATTENTION_EVENTS = ["focus", "blur", "pointermove", "keydown", "wheel"] as const

function update(entry: Observed) {
  apply(entry, entry.intersecting && attended && document.visibilityState === "visible" && !reducedMotion?.matches)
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
  const entry: Observed = { element, intersecting: false, phaseLocked }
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
