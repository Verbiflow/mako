import { CodePiece } from "@/components/ui/code-piece"
import { screenViewCode } from "@/desk/pieces"
import { useScreenView } from "@/state/screen-view"

/**
 * Another device's screen over the whole window, live, taking this Mac's pointer, wheel and keys while it has the
 * focus (`docs/screen-view.md`). Each picture is drawn as it's decoded, never held to a pace: the view is for driving.
 */
export function ScreenViewLayer() {
  const open = useScreenView((state) => state.open)
  if (!open) return null
  return (
    <CodePiece code={screenViewCode} what="Screen view">
      {({ ScreenView }) => <ScreenView key={`${open.device}:${JSON.stringify(open.source)}`} view={open} />}
    </CodePiece>
  )
}
