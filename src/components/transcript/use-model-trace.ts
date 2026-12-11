import { useId, useState } from "react"
import type { ChatMessage } from "@/lib/types"
import { usePrefs } from "@/state/prefs"
import { useTranscriptSource } from "./source-context"
import { useViewOnly } from "./view-only"

/**
 * Whether a turn's footer offers "What it saw" (originals turned on, a session behind the transcript, not view-only),
 * whether it's open, and the id its button and panel share.
 */
export function useModelTrace(prompt: ChatMessage | undefined) {
  const viewOnly = useViewOnly()
  const shown = usePrefs((prefs) => prefs.showOriginals)
  const source = useTranscriptSource()
  const [open, setOpen] = useState(false)
  const id = useId()
  const offered = !viewOnly && shown && prompt !== undefined && Boolean(source.liveId || source.threadPath)
  return { offered, open: offered && open, setOpen, id, source, prompt }
}
export type ModelTraceState = ReturnType<typeof useModelTrace>
