import { useState } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { applicationDialogCode } from "@/desk/pieces"
import { useApplication } from "@/state/application"

/**
 * The update, restart and quit sheet (`application-dialog.tsx`), code of its own that the first paint never draws:
 * read on idle once the window settles (`readDeskPieces`), so it opens in the frame it's asked for, and kept drawn once
 * asked, so it closes with its own motion.
 */
export function ApplicationDialogSlot() {
  const asked = useApplication((state) => state.dialog !== null)
  const [drawn, setDrawn] = useState(false)
  if (asked && !drawn) setDrawn(true)
  if (!drawn && !asked) return null
  return <CodePiece code={applicationDialogCode} what="Update and quit">{({ ApplicationDialog }) => <ApplicationDialog />}</CodePiece>
}
