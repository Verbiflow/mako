/**
 * A Home Screen icon added before the page's status bar style became `default` keeps the style it was added with:
 * iOS reads `apple-mobile-web-app-status-bar-style` once, when the icon is made, never at launch. Such an icon opens
 * the page under a translucent status bar in a view the status bar's height short of the screen (62 pt on an iPhone
 * 17, 20 pt on an SE), and the rest shows as a band no layout can reach. Changing the served page doesn't reach it,
 * and deleting and adding the icon again is a step nobody should have to know about.
 *
 * Such an icon gives itself away: it's the only standalone page on iOS with a top safe area in portrait (with the
 * `default` style the status bar sits above the page and the top inset is 0). Seen once, the page switches its
 * viewport to `viewport-fit=auto`, and iOS then gives it the whole screen below the status bar. With `auto` iOS
 * reports no bottom inset either, though the home indicator still sits over the page's foot, so the bottom inset
 * measured before the switch is kept in `--safe-bottom`, which every bar's foot reads instead of the `env()` value.
 * The icon keeps its own storage on iOS, so what was found is remembered for its next launch, switched before the
 * first paint; a new icon starts with nothing remembered and never switches.
 */

/** Remembered by this icon's own storage: the home indicator's inset, portrait, measured before the switch. */
const REMEMBERED_KEY = "mako:web:old-icon-bottom"
/** iOS gives a page its safe areas a moment after it starts; looked at again until then. */
const LOOK_FOR_MS = 1_500
/** A Face ID iPhone's home indicator inset in landscape, where the switch leaves none to measure. */
const LANDSCAPE_BOTTOM_PX = 21

/** What the page can see of where it runs. */
export interface IconReading {
  /** Opened from the Home Screen on iOS (`navigator.standalone`). */
  standalone: boolean
  portrait: boolean
  /** `env(safe-area-inset-top)`, in px. */
  insetTop: number
}

/** Whether this is an icon added under the old style: standalone on iOS, in portrait, with the page under the status bar. */
export function oldIcon(reading: IconReading): boolean {
  return reading.standalone && reading.portrait && reading.insetTop > 0
}

/** The home indicator's inset to keep after the switch, by orientation: measured in portrait, the usual one in landscape. */
export function keptBottom(portraitBottom: number, portrait: boolean): number {
  if (portrait) return portraitBottom
  return portraitBottom > 0 ? LANDSCAPE_BOTTOM_PX : 0
}

/** The page's top and bottom safe areas, in px, as `env()` gives them now. */
interface Insets {
  top: number
  bottom: number
}

function insets(): Insets {
  const probe = document.createElement("div")
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)"
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const found: Insets = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  probe.remove()
  return found
}

function isPortrait(): boolean {
  return matchMedia("(orientation: portrait)").matches
}

function standaloneOnIos(): boolean {
  // SAFETY: iOS Safari's `navigator.standalone` is a boolean, true on a page opened from the Home Screen; others lack it.
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** Lets the page have the whole screen: the viewport stops covering the safe areas, and the bars keep the kept inset. */
function takeWholeScreen(portraitBottom: number): void {
  const root = document.documentElement
  const meta = document.querySelector<HTMLMetaElement>("meta[name=viewport]")
  if (meta) meta.content = meta.content.replace(/viewport-fit=cover/, "viewport-fit=auto")
  root.setAttribute("data-old-icon", "")
  const keep = () => root.style.setProperty("--safe-bottom", `${keptBottom(portraitBottom, isPortrait())}px`)
  keep()
  matchMedia("(orientation: portrait)").addEventListener("change", keep)
}

function remembered(): number | undefined {
  try {
    const kept = localStorage.getItem(REMEMBERED_KEY)
    return kept === null ? undefined : Number(kept)
  } catch {
    return undefined
  }
}

/** Finds an icon added under the old style and gives it the whole screen. Called once, as the page starts. */
export function fillOldIcon(): void {
  if (!standaloneOnIos()) return
  const known = remembered()
  if (known !== undefined && Number.isFinite(known)) {
    takeWholeScreen(known)
    return
  }
  const started = Date.now()
  const look = () => {
    const found = insets()
    if (oldIcon({ standalone: true, portrait: isPortrait(), insetTop: found.top })) {
      try {
        localStorage.setItem(REMEMBERED_KEY, String(found.bottom))
      } catch {
        // Not remembered: the next launch finds it again, a moment later.
      }
      takeWholeScreen(found.bottom)
      return
    }
    // Insets arrive a moment after the start, and a page opened in landscape shows none until it turns.
    if (Date.now() - started < LOOK_FOR_MS) setTimeout(look, 100)
    else matchMedia("(orientation: portrait)").addEventListener("change", look, { once: true })
  }
  look()
}
