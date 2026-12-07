/**
 * The steps every gated animation moves on, for `visible-animation.ts`, loaded with the first that moves: the first
 * paint doesn't need it.
 *
 * A loop (a mark, a spinner, the Shiver bar) moves a few pixels, and at a display's 120 Hz each one had the compositor
 * draw the window 120 times a second, 15% of a core in the GPU process for a working Apex on screen (`npm run
 * audit:desk -- --phases motion`). Stepped at 30, the frames between steps change nothing, so nothing is drawn for
 * them: 6–7%. Every loop's length (0.9 to 4.8 s) is a whole number of steps at 30, and every one starts on the same
 * grid of steps, so the marks on screen change together, in one drawn frame. (What stays is the compositor waking each
 * frame to find nothing changed: at 15 a second it cost the same, so the marks keep 30.)
 *
 * A `.shimmer-text` label's crest of light moves on a clock here. The crest's gradient position can't move on the
 * compositor, and as a CSS animation Chromium restyled and repainted it every frame though it was drawn in 30 steps a
 * cycle: three labels sweeping cost the window 55 ms a second of its main thread (`npm run audit:desk`, `idleLong`).
 * The clock sets the crest's place (`--shimmer-at`) on every label at once, waking only when its step changes: 23
 * times a cycle, about 10 a second, and not while it rests. Its steps fall on every other step of the loops' grid, so
 * a crest moves in a frame the window draws for them anyway rather than in one of its own.
 */

const MOTION_FRAME_RATE = 30
const STEP_MS = 1000 / MOTION_FRAME_RATE

/**
 * Steps every loop under `element` that is playing at `MOTION_FRAME_RATE`, keeping its curve: the steps quantize its
 * progress through each loop (the effect's easing), and its keyframes' own easing still shapes where each step lands.
 * One that already moves in steps keeps its own. A phase-locked loop already starts at the timeline's origin; any
 * other starts moved onto the grid. A transition or an entrance under way runs as it was asked to.
 */
function stepLoops(element: HTMLElement | SVGElement, phaseLocked: boolean) {
  for (const animation of element.getAnimations({ subtree: true })) {
    const effect = animation.effect
    // Playing only: a start set on a paused one would play it.
    if (animation.playState !== "running" || !(effect instanceof KeyframeEffect)) continue
    const { duration, easing, iterations } = effect.getTiming()
    // A length in milliseconds; `auto` (and NaN) isn't one, and has nothing to step.
    const length = Number(duration)
    if (iterations !== Infinity || !(length > 0)) continue
    if (!easing?.startsWith("steps")) effect.updateTiming({ easing: `steps(${Math.max(1, Math.round(length / STEP_MS))})` })
    if (phaseLocked) continue
    const now = Number(document.timeline.currentTime ?? 0)
    const start = animation.startTime === null ? now - Number(animation.currentTime ?? 0) : Number(animation.startTime)
    animation.startTime = Math.round(start / STEP_MS) * STEP_MS
  }
}

/** `element` started or stopped moving on its gate: its loops step, and a label's sweep starts or stops. */
export function moved(element: HTMLElement | SVGElement, running: boolean, phaseLocked: boolean) {
  if (element.classList.contains("shimmer-text")) sweepWhile(element, running)
  if (running) stepLoops(element, phaseLocked)
}

/** A sweep's cycle, in steps: the crest crosses the words in the first 21.12 of 33, then rests past them. */
const SWEEP_MS = 2_200
const SWEEP_STEP_MS = SWEEP_MS / 33
const SWEEP_ACROSS_STEPS = 21.12
/** Into a cycle, where the crest is past the words for the rest of it. */
const SWEEP_RESTS_MS = 22 * SWEEP_STEP_MS

const sweeping = new Set<HTMLElement | SVGElement>()
let sweepTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Sets every sweeping label's crest, how far across its words it is from 0 to 1 a step at a time (CSS turns it into a
 * place), then wakes just past the next step that moves it: none while it rests.
 */
function sweep() {
  const into = performance.now() % SWEEP_MS
  const at = String(Math.min(1, Math.floor(into / SWEEP_STEP_MS) / SWEEP_ACROSS_STEPS))
  for (const element of sweeping) element.style.setProperty("--shimmer-at", at)
  sweepTimer = setTimeout(sweep, (into < SWEEP_RESTS_MS ? SWEEP_STEP_MS - (into % SWEEP_STEP_MS) : SWEEP_MS - into) + 1)
}

/** Starts or stops `element`'s sweep; the clock runs while any label sweeps. */
function sweepWhile(element: HTMLElement | SVGElement, running: boolean) {
  clearTimeout(sweepTimer)
  if (running) sweeping.add(element)
  else sweeping.delete(element)
  if (sweeping.size) sweep()
}
