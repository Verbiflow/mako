/**
 * The clock that moves every `.shimmer-text` label's crest of light, for `visible-animation.ts`, which starts and
 * stops each label's sweep on its gate. The crest's gradient position can't move on the compositor, and as a CSS
 * animation Chromium restyled and repainted it every frame though it was drawn in 30 steps a cycle: three labels
 * sweeping cost the window 55 ms a second of its main thread (`npm run audit:desk`, `idleLong`). The clock sets the
 * crest's place (`--shimmer-at`) on every label at once, waking only when its step changes: 23 times a cycle, about 10
 * a second, and not while it rests. Its steps fall on every other step of the marks' and spinners' 30 a second
 * (`MOTION_FRAME_RATE` in `visible-animation.ts`), so a crest moves in a frame the window draws for them anyway
 * rather than in one of its own.
 */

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
export function sweepWhile(element: HTMLElement | SVGElement, running: boolean) {
  clearTimeout(sweepTimer)
  if (running) sweeping.add(element)
  else sweeping.delete(element)
  if (sweeping.size) sweep()
}
