import { SquareDashedMousePointerIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { AnchoredPopover } from "@/components/ui/anchored"
import type { ComposerControlSlotProps } from "@/extend/slots"
import { elementPicks, useElementPicks } from "@/state/element-picks"
import { useSession } from "@/state/session"
import { CodePiece } from "@/components/ui/code-piece"
import { elementPickCode } from "@/desk/pieces"
import { chunk } from "@/lib/code-chunk"

const feedbackCode = chunk(() => import("./frozen-feedback"))

/**
 * "Pick an element…" in the composer's + menu. The + menu closes and the
 * chooser opens as its own popover where the menu was, the one the palette
 * opens: a popover inside the + menu's popover drew over it, both half visible.
 */
export function ElementPickButton({ disabled, dismiss }: ComposerControlSlotProps) {
  const active = useElementPicks((state) => state.active)
  return (
    <button
      type="button"
      aria-label="Pick an element in the browser"
      className="pressable flex min-h-9 w-full items-center gap-3 px-3 py-2 text-left text-ui text-foreground hover:bg-fill-hover focus-visible:bg-fill-hover disabled:opacity-40"
      disabled={disabled}
      onClick={() => {
        dismiss?.()
        // The + menu's close moves focus; the chooser opens after it.
        requestAnimationFrame(() => elementPicks.choose(true))
      }}
    >
      {active ? (
        <Spinner className="size-4 text-muted-foreground" />
      ) : (
        <SquareDashedMousePointerIcon className="size-4 text-muted-foreground" />
      )}
      {active ? `Picking in ${active.place}…` : "Pick an element…"}
    </button>
  )
}

/**
 * The chooser the palette's "Pick an element in the browser" opens, outside
 * any composer menu. Registered once per window (on `titlebar.trailing`, where
 * it draws nothing until it opens), so the palette has one chooser to open.
 */
export function ElementPickDialog() {
  const frozen = useElementPicks((state) => state.frozen)
  const freezing = useElementPicks((state) => state.freezing)
  const choosing = useElementPicks((state) => state.choosing)
  const anchor = useElementPicks((state) => state.anchor)
  const cwd = useSession((state) => state.meta?.cwd)
  if (frozen || freezing) return (
    <CodePiece code={feedbackCode} what="Frozen feedback">
      {({ FrozenFeedback }) => <FrozenFeedback key={frozen?.frame.id} review={frozen} place={freezing} />}
    </CodePiece>
  )
  return (
    <AnchoredPopover open={choosing} onOpenChange={(open) => elementPicks.choose(open)} anchor={anchor} side="top" aria-label="Pick an element" className="w-[min(26rem,calc(100vw-24px))]">
      <CodePiece code={elementPickCode} what="The element chooser">
        {({ ElementPickChooser }) => <ElementPickChooser cwd={cwd} onChosen={() => elementPicks.choose(false)} />}
      </CodePiece>
    </AnchoredPopover>
  )
}
