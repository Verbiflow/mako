import type { ComponentProps } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { turnUndoCode } from "@/components/inspector/turn-undo-code"
import type { TurnUndoDialog as Undo } from "@/components/inspector/turn-undo"

/** The dialog, opened once its code is here; nothing until then, the click that asked for it already taken. */
export function TurnUndoDialog(props: ComponentProps<typeof Undo>) {
  return (
    <CodePiece code={turnUndoCode} what="Undo">
      {({ TurnUndoDialog: Dialog }) => <Dialog {...props} />}
    </CodePiece>
  )
}
