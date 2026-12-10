import type { BackgroundId } from "@mako/host/contracts/appearance"
import { useBackground } from "@/state/appearance"

/** The backgrounds made of the engraving, frosted into its haze behind the window; the rest are glows. */
const HAZED: ReadonlySet<BackgroundId> = new Set(["engraving", "moonlit", "tide"])

/**
 * What glass chrome shows through it: the background behind the whole window, frosted and still. It's drawn frosted
 * rather than blurred live (no `backdrop-filter`): the engraving is a 192-pixel density map of itself
 * (`mako-ocean-haze.webp`) stretched over the window, and the other backgrounds are gradients already soft. Nothing in
 * it moves, so it's painted once, on a change of look, and never again; the moving scene stays an empty Thread's,
 * under the workbench, where it rests as it always has. The title bar, the rail and the right sidebar are clear over
 * it (`[data-chrome]`, `themeCss`); the workbench stays opaque, so the transcript is never read over it.
 */
export function WindowBackdrop() {
  const { background, glass } = useBackground((state) => state)
  return glass ? (
    <div className="window-backdrop" data-background={background} aria-hidden="true">
      <span className="window-backdrop-sky" />
      <span className="window-backdrop-art" data-haze={HAZED.has(background) || undefined} />
    </div>
  ) : null
}
