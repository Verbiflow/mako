import { useEffect, useRef } from "react"
import { BACKGROUNDS, type BackgroundId } from "@mako/host/contracts/appearance"
import { onWindowCovered, windowCovered } from "@/lib/visible-animation"
import { useBackground } from "@/state/appearance"
import { OceanFin } from "./ocean-fin"
import oceanEngraving from "/artwork/mako-ocean-engraving.webp?url"

/**
 * How long the water moves after the person last touched the window. Moving, it keeps the GPU
 * compositing every frame: about 15% of a core on a Mac for a scene nobody is looking at.
 */
const OCEAN_REST_MS = 30_000
const WAKING_INPUT = ["pointermove", "pointerdown", "keydown", "wheel"] as const
/** How long after the last scroll the scene waits to move again: it never moves under a scroll. */
const SCROLL_REST_MS = 600
/** A battery this low and draining is where macOS's Low Power Mode starts: a background rests there. */
const LOW_BATTERY = 0.2

/** The engraving's inks: the warm one Mako shows, a silver study, and one in the palette's accent. */
export type OceanTone = "ink" | "moon" | "tide"

interface Battery extends EventTarget {
  charging: boolean
  level: number
}

declare global {
  interface Navigator {
    /** Chromium's battery reading; Safari has none. */
    getBattery?: () => Promise<Battery>
  }
}

/** Whether the battery is low and draining, where the browser says; heard by every scene from one reading. */
let battery: Promise<Battery | undefined> | undefined
function readBattery(): Promise<Battery | undefined> {
  battery ??= navigator.getBattery?.().catch(() => undefined) ?? Promise.resolve(undefined)
  return battery
}

/**
 * What lies behind an empty Thread, as the person chose it (`contracts/appearance.ts`, `BACKGROUNDS`): today's
 * engraving, recoloured, a glow, or a background of its own. Whatever moves in one runs only on the compositor, in
 * 30 steps a second (`motion-steps.ts`), and only while the window is in front, in use, uncovered and on screen, the
 * composer doesn't have focus, nothing is scrolling or being typed, motion isn't reduced and the battery isn't low and
 * draining.
 */
export function OceanScene({
  tone,
  animated,
}: {
  tone?: OceanTone
  animated?: boolean
}) {
  const chosen = useBackground((state) => state.background)
  const background: BackgroundId = tone === "moon" ? "moonlit" : tone === "tide" ? "tide" : tone === "ink" ? "engraving" : chosen
  // The light moves unless the caller holds it, and never under macOS's Reduce motion (below).
  const motion = (animated ?? true) && BACKGROUNDS.some((each) => each.id === background && each.moves)
  const scene = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = scene.current
    if (!element) return
    const media = matchMedia("(prefers-reduced-motion: reduce)")
    let visible = false
    let resting = false
    let scrolling = false
    let saving = false
    let moving = false
    let lastInput = performance.now()
    let rest: ReturnType<typeof setTimeout> | undefined
    let scrolled: ReturnType<typeof setTimeout> | undefined
    // The composer focused, or keys just typed anywhere: the scene holds still under the words.
    let composing = false
    const composerFocused = () => document.activeElement?.closest(".composer-input") != null
    const focus = () => {
      const next = composerFocused()
      if (next === composing) return
      composing = next
      update()
    }
    const update = () => {
      const next = motion && visible && !document.hidden && !media.matches && document.hasFocus() && !resting && !scrolling && !composing && !saving && !windowCovered()
      element.toggleAttribute("data-water-moving", next)
      if (next && !moving) void import("@/lib/motion-steps").then((steps) => steps.moved(element, true, false))
      moving = next
    }
    const settle = () => {
      const left = OCEAN_REST_MS - (performance.now() - lastInput)
      if (left > 0) {
        rest = setTimeout(settle, left)
        return
      }
      rest = undefined
      resting = true
      update()
    }
    const input = () => {
      lastInput = performance.now()
      rest ??= setTimeout(settle, OCEAN_REST_MS)
      if (!resting) return
      resting = false
      update()
    }
    const scroll = () => {
      clearTimeout(scrolled)
      scrolled = setTimeout(() => {
        scrolling = false
        update()
      }, SCROLL_REST_MS)
      if (scrolling) return
      scrolling = true
      update()
    }
    let stopBattery: (() => void) | undefined
    let ended = false
    void readBattery().then((reading) => {
      if (!reading || ended) return
      const read = () => {
        saving = !reading.charging && reading.level <= LOW_BATTERY
        update()
      }
      read()
      reading.addEventListener("chargingchange", read)
      reading.addEventListener("levelchange", read)
      stopBattery = () => {
        reading.removeEventListener("chargingchange", read)
        reading.removeEventListener("levelchange", read)
      }
    })
    rest = setTimeout(settle, OCEAN_REST_MS)
    for (const name of WAKING_INPUT) window.addEventListener(name, input, { passive: true })
    window.addEventListener("scroll", scroll, { capture: true, passive: true })
    // A key is typing as much as a scroll is scrolling: the scene rests through it, and moves again once it stops.
    window.addEventListener("keydown", scroll, { capture: true, passive: true })
    document.addEventListener("focusin", focus)
    document.addEventListener("focusout", focus)
    window.addEventListener("focus", update)
    window.addEventListener("blur", update)
    const stopCovered = onWindowCovered(update)
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false
      update()
    })
    intersection.observe(element)
    media.addEventListener("change", update)
    document.addEventListener("visibilitychange", update)
    return () => {
      ended = true
      clearTimeout(rest)
      clearTimeout(scrolled)
      stopBattery?.()
      stopCovered()
      for (const name of WAKING_INPUT) window.removeEventListener(name, input)
      window.removeEventListener("scroll", scroll, { capture: true })
      window.removeEventListener("keydown", scroll, { capture: true })
      document.removeEventListener("focusin", focus)
      document.removeEventListener("focusout", focus)
      window.removeEventListener("focus", update)
      window.removeEventListener("blur", update)
      intersection.disconnect()
      media.removeEventListener("change", update)
      document.removeEventListener("visibilitychange", update)
    }
  }, [motion])
  return (
    <div ref={scene} className="ocean-scene" data-background={background} aria-hidden="true">
      <Layers background={background} />
    </div>
  )
}

/**
 * What glass chrome shows through it: the background behind the whole window, frosted and still. It's drawn frosted
 * rather than blurred live (no `backdrop-filter`): the engraving is a 192-pixel density map of itself
 * (`mako-ocean-haze.webp`) stretched over the window, and the other backgrounds are gradients already soft. Nothing in
 * it moves, so it's painted once, on a change of look, and never again; the moving scene stays an empty Thread's,
 * under the workbench, where it rests as it always has. The title bar, the rail and the right sidebar are clear over
 * it (`[data-chrome]`, `themeCss`); the workbench stays opaque, so the transcript is never read over it.
 */
/** The backgrounds made of the engraving, frosted into its haze behind the window; the rest are glows. */
const HAZED: ReadonlySet<BackgroundId> = new Set(["engraving", "moonlit", "tide"])

export function WindowBackdrop() {
  const { background, glass } = useBackground((state) => state)
  return glass ? (
    <div className="window-backdrop" data-background={background} aria-hidden="true">
      <span className="window-backdrop-sky" />
      <span className="window-backdrop-art" data-haze={HAZED.has(background) || undefined} />
    </div>
  ) : null
}

function Layers({ background }: { background: BackgroundId }) {
  if (background === "still") return <span className="ocean-glow" />
  if (background === "aurora")
    return (
      <>
        <span className="aurora-band" />
        <span className="aurora-band" data-second />
      </>
    )
  if (background === "swell")
    return (
      <>
        <span className="ocean-glow" />
        <span className="swell-lines" />
        <span className="swell-lines" data-second />
      </>
    )
  return (
    <>
      <Engraving />
      {background === "tide" ? <span className="ocean-tint" /> : null}
      <span className="ocean-grain" />
      <span className="ocean-water">
        <span className="ocean-light">
          <Engraving />
        </span>
      </span>
      <OceanFin />
    </>
  )
}

function Engraving() {
  return <img className="ocean-engraving" src={oceanEngraving} width={1536} height={1024} alt="" decoding="async" />
}
