import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { createHook, createStore } from "@/state/store"

/** One thing the action touches, named exactly, with what becomes of it. */
export interface ConfirmSubject {
  kind: "folder" | "branch" | "app" | "session" | "file"
  name: string
  /** Tells apart subjects that share a name, such as two sessions with one title. */
  id?: string
  /** A word or two: "Deleted", "Kept", "3 commits". */
  detail?: string
  /** The detail says it goes away. */
  lost?: boolean
}

export interface ConfirmRequest {
  title: string
  body: string
  /** The confirming button's label: the action itself, never "OK". */
  confirm: string
  /** Negative for an action that deletes something. */
  tone?: "negative" | "default"
  icon?: "remove" | "merge" | "stop"
  subjects?: readonly ConfirmSubject[]
  /** Subjects past the shown ones, counted in a last row. */
  more?: number
  /** A quieter line under the subjects: what else goes with them. */
  note?: string
}

interface ConfirmState {
  /** `anchor`: the control pressed to ask, where the confirmation opens (`pressedAnchor`). */
  request: (ConfirmRequest & { anchor: Element | PressedPlace | null; answer: (confirmed: boolean) => void }) | null
}

export const confirmStore = createStore<ConfirmState>({ request: null })
export const useConfirm = createHook(confirmStore)

/**
 * Ask before an action that can't be taken back, at the control that started it: "Stop sharing? [Stop] [Cancel]"
 * right there, not a dialog over the desk. A second request answers the first with no.
 */
export function confirmAction(request: ConfirmRequest): Promise<boolean> {
  const anchor = pressedAnchor()
  confirmStore.get().request?.answer(false)
  return new Promise((resolve) => {
    const answer = (confirmed: boolean) => {
      if (confirmStore.get().request?.answer === answer) confirmStore.set({ request: null })
      resolve(confirmed)
    }
    confirmStore.set({ request: { ...request, anchor, answer } })
  })
}
