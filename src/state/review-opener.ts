import { createStore } from "@/state/store"
import type { TurnScope } from "@/state/review-scope"

// Apart from the rest of the review's scope (`review-scope.ts`), which opens the desk's stage: a window that opens
// Review its own way (the web's) sets it without loading the desk.

/** Where Review on a turn's line opens when the window has no Changes panel of its own (the web app's). */
const openerStore = createStore<{ open: ((workspace: string, turn: TurnScope) => void) | null }>({ open: null })

/** Review opens with `open` instead of the Changes panel, until the returned function is called. */
export function openTurnReviewWith(open: (workspace: string, turn: TurnScope) => void): () => void {
  openerStore.set({ open })
  return () => {
    if (openerStore.get().open === open) openerStore.set({ open: null })
  }
}

/** The window's own way to open Review, if it set one. */
export function reviewOpener(): ((workspace: string, turn: TurnScope) => void) | null {
  return openerStore.get().open
}
