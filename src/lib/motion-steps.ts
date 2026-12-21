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
 * A `.shimmer-text` label's crest of light is two such loops, its window and the copy of its words inside it, both
 * transforms (`index.css`): it steps on the same grid, and the compositor runs it.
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

/** `element` started moving on its gate: its loops step. */
export function moved(element: HTMLElement | SVGElement, phaseLocked: boolean) {
  stepLoops(element, phaseLocked)
}
