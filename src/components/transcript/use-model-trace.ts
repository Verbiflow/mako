import { useCallback, useId, useSyncExternalStore } from "react"
import type { ChatMessage } from "@/lib/types"
import { usePrefs } from "@/state/prefs"
import { useTranscriptSource } from "./source-context"
import { useViewOnly } from "./view-only"

/**
 * The turns whose trace is open, by exchange and prompt. Kept outside the footer, which the transcript remounts as it
 * reads older turns or windows them, so an open trace stays open while the person reads it.
 */
const openTurns = new Set<string>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function setTurnOpen(key: string, open: boolean): void {
  if (open === openTurns.has(key)) return
  if (open) openTurns.add(key)
  else openTurns.delete(key)
  for (const listener of listeners) listener()
}

/**
 * Whether a turn's footer offers "What it saw" (originals turned on, a session behind the transcript, not view-only),
 * whether it's open, and the id its button and panel share.
 */
export function useModelTrace(exchange: string, prompt: ChatMessage | undefined) {
  const viewOnly = useViewOnly()
  const shown = usePrefs((prefs) => prefs.showOriginals)
  const source = useTranscriptSource()
  const id = useId()
  // The exchange and its prompt, not the transcript's source: a saved transcript turns live as it opens.
  const key = prompt && (source.liveId || source.threadPath) ? `${exchange}\n${prompt.id}` : undefined
  const open = useSyncExternalStore(subscribe, () => key !== undefined && openTurns.has(key), () => false)
  const setOpen = useCallback((next: boolean) => {
    if (key) setTurnOpen(key, next)
  }, [key])
  const offered = !viewOnly && shown && key !== undefined
  return { offered, open: offered && open, setOpen, id, source, prompt }
}
export type ModelTraceState = ReturnType<typeof useModelTrace>
