import { memo, useId, type CSSProperties, type ReactNode } from "react"
import { observePhaseLockedAnimation } from "@/lib/visible-animation"
import { cn } from "@/lib/utils"
import { liveMarkWord, type LiveMarkKind, type LiveMarkState, type LiveMotion } from "@/lib/live-mark-state"

const FIN = "M4.97 5.01C14.94 6.3 20.86 13.77 27.77 26.99L4.97 26.99C8.16 22.52 10.88 13.84 4.97 5.01Z"
/** The app icon's lit lower face: the part of the fin below the diagonal from its leading edge to its trailing tip. */
const FACE = "M4.97 26.99L27.77 26.99L8.3 14.6C8.2 18.6 6.9 23.2 4.97 26.99Z"

const MOVING: ReadonlySet<LiveMarkState> = new Set(["working", "background", "starting", "needs", "lead"])
/** Work in progress: light crosses the fin itself, the one sign that reads at 20 px across a list. */
const GLINTS: ReadonlySet<LiveMarkState> = new Set(["working", "background", "starting"])

/**
 * Who and how, as Mako's own fin (`MakoMark`'s path): a Thread is the two-tone fin of the app icon, a Fin the plain
 * fin, and the harness it runs on (`children`, its glyph) a small square badge in the corner. The fin itself moves
 * with what it does, one calm gesture a state, as a character would rather than a spinner beside it:
 *
 * - working: a glint of the brand's sea crosses the fin itself, the sign that reads at 20 px down a list, and by
 *   `motion` thinking it bobs, writing it glides side to side, running a tool it braces in two steps;
 *   `background` (its turn done, work it waits on still running) bobs and glints at half speed, dimmer;
 * - needs you: it turns the attention hue over a waterline that breathes, never below 40%;
 * - asking its Apex: it drifts, dimmed; queued: faint and still; starting: it fades in and out;
 * - failed: it lists over in negative; an answer to read: still, with the unread sphere at its shoulder;
 * - idle and open elsewhere: still and dimmed.
 *
 * The motion is `transform` and `opacity` on HTML boxes only, so the compositor runs it with no style or layout pass
 * and no React render; each moving layer runs on the shared clock and rests off screen
 * (`observePhaseLockedAnimation`), keyed by state and motion so a change starts in step with every other mark. `lit`
 * is the open Thread: its face takes the brand's sea, the pane's one accent moment. `cut` is the colour behind the
 * mark, which the badge and the dot are cut out of.
 */
export function LiveMark({
  state,
  kind = "thread",
  motion = "thinking",
  lit,
  fresh,
  cut,
  size,
  label,
  className,
  children,
}: {
  state: LiveMarkState
  kind?: LiveMarkKind
  /** What a working agent is doing, for the gesture it makes. */
  motion?: LiveMotion
  lit?: boolean
  /** An answer seconds old: its dot arrives instead of being painted still. */
  fresh?: boolean
  cut?: string
  /** The mark's box in px; the fin and badge scale with it. 20 by default. */
  size?: number
  /** What the mark says to a screen reader, when the state's own word isn't enough ("Working in Cursor"). */
  label?: string
  className?: string
  /** The harness's glyph, drawn as the corner badge. */
  children?: ReactNode
}) {
  // SAFETY: custom properties pass through React's style as named; CSSProperties lists only the standard ones.
  const style = { ...(size && { "--lm-size": `${size}px` }), ...(cut && { "--lm-cut": cut }) } as CSSProperties
  const moving = MOVING.has(state)
  const gesture = state === "working" ? motion : state
  return (
    <span
      role="img"
      aria-label={label ?? liveMarkWord(state)}
      data-live-mark={state}
      data-motion={state === "working" ? motion : undefined}
      data-kind={kind}
      data-lit={lit || undefined}
      className={cn("live-mark", className)}
      style={style}
    >
      {state === "needs" || (kind === "thread" && (state === "working" || state === "background")) ? (
        <span key={`water:${state}`} aria-hidden ref={state === "needs" ? observePhaseLockedAnimation : undefined} className="live-mark-water" />
      ) : null}
      <span key={`body:${gesture}`} aria-hidden ref={moving ? observePhaseLockedAnimation : undefined} className="live-mark-body">
        <svg viewBox="2 2 28 28" aria-hidden>
          <path d={FIN} fill="currentColor" />
          {kind === "thread" ? <path d={FACE} className="live-mark-face" /> : null}
        </svg>
        {GLINTS.has(state) ? <Glint ms={glintMs(state, motion)} /> : null}
      </span>
      {children ? (
        <span aria-hidden className="live-mark-badge">
          {children}
        </span>
      ) : null}
      {state === "unread" ? (
        <span aria-hidden className="live-mark-dot">
          <span className="review-dot" data-new={fresh || undefined} />
        </span>
      ) : null}
    </span>
  )
}


/** How long the light takes to cross and rest, by state or a working agent's motion: a whole number of 30 fps steps. */
function glintMs(state: LiveMarkState, motion: LiveMotion): number {
  if (state === "background") return 4_000
  if (state === "starting") return 1_600
  return motion === "writing" ? 1_400 : 2_000
}
const STEPS_PER_S = 30
/** The band's width, a share of the fin's, and its run: from 110% of its width before the fin to 200% past it. */
const BAND = 0.55
const BAND_FROM = -1.1
const BAND_TO = 2
/** The share of each loop the band is crossing; it rests past the fin for the rest. */
const CROSSING = 0.65
const VIEW = 28

/** CSS's `cubic-bezier(0.45, 0, 0.25, 1)` at `x`, the crossing's ease, solved by bisection. */
function crossingEase(x: number): number {
  const at = (t: number, a: number, b: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
  let low = 0
  let high = 1
  for (let round = 0; round < 24; round += 1) {
    const mid = (low + high) / 2
    if (at(mid, 0.45, 0.25) < x) low = mid
    else high = mid
  }
  return at((low + high) / 2, 0, 1)
}

/** Where the band's left edge is, in the fin's units, at each step of a loop of `frames` steps; null while it's past. */
function bandPlaces(frames: number): (number | null)[] {
  return Array.from({ length: frames }, (_, step) => {
    const into = step / frames
    if (into >= CROSSING) return null
    const left = (BAND_FROM + (BAND_TO - BAND_FROM) * crossingEase(into / CROSSING)) * BAND * VIEW
    return left + BAND * VIEW <= 0 || left >= VIEW ? null : left
  })
}

/**
 * Light crossing the fin: a band of the brand's sea (`--fin-glint`), clipped to the fin's outline, drawn once for every
 * step of its loop side by side on one strip, which moves a step at a time behind a plain rectangular clip. Nothing is
 * masked and nothing repaints: the compositor only moves the strip. The band was an HTML box under a CSS mask of the
 * fin, which made every working mark a masked layer; with the rail's list masked too, a working Apex held 186 MB more
 * in the GPU process (541 against 355, `npm run audit:desk -- --phases layers`). Clipped in the mark's SVG and moved
 * there, it held as much and repainted the rail 100 times a second.
 */
const Glint = memo(function Glint({ ms }: { ms: number }) {
  const id = useId().replace(/[^\w-]/g, "")
  const frames = Math.round((ms / 1000) * STEPS_PER_S)
  // SAFETY: custom properties pass through React's style as named; CSSProperties lists only the standard ones.
  const style = { "--glint-steps": frames, animationDuration: `${ms}ms` } as CSSProperties
  return (
    <span aria-hidden className="live-mark-glint">
      <svg className="live-mark-glint-strip" viewBox={`2 2 ${VIEW * frames} ${VIEW}`} style={{ ...style, width: `${frames * 100}%` }}>
        <defs>
          <clipPath id={`${id}-fin`}>
            <path d={FIN} />
          </clipPath>
          {/* The old band's 100deg gradient, across a band 55% of the fin wide and 120% of it high. */}
          <linearGradient id={`${id}-band`} gradientUnits="userSpaceOnUse" x1="-0.64" y1="14.17" x2="20.04" y2="17.83">
            <stop offset="0" className="live-mark-glint-edge" />
            <stop offset="0.42" className="live-mark-glint-sea" />
            <stop offset="0.52" className="live-mark-glint-crest" />
            <stop offset="0.62" className="live-mark-glint-sea" />
            <stop offset="1" className="live-mark-glint-edge" />
          </linearGradient>
        </defs>
        {bandPlaces(frames).map((left, step) =>
          left === null ? null : (
            <g key={step} transform={`translate(${VIEW * step} 0)`}>
              <g clipPath={`url(#${id}-fin)`}>
                <rect x="2" y="-0.8" width={BAND * VIEW} height={VIEW * 1.2} transform={`translate(${left.toFixed(2)} 0)`} fill={`url(#${id}-band)`} />
              </g>
            </g>
          )
        )}
      </svg>
    </span>
  )
})
