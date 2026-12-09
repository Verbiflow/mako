import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { createHook, createStore } from "@/state/store"

/**
 * The person's own time for a message a limit holds ("Wait ▾ › At a time…"): one popover asks for it, at the menu's
 * row that asked, mounted once beside the confirmation (`WaitAtHost`). `earliest` is the limit's reset when it named one: a wait never ends before
 * it, so the picker starts there and refuses anything sooner.
 */
export interface WaitAtRequest {
  /** What waits, as the line says it: "personal is out until 5:00 PM". */
  title: string
  earliest?: number
  /** The time the picker opens on. */
  initial: number
  /** The control pressed to ask, where the popover opens (`pressedAnchor`). */
  anchor: Element | PressedPlace | null
  answer(at: number | null): void
}

interface WaitAtState {
  request: WaitAtRequest | null
}

export const waitAtStore = createStore<WaitAtState>({ request: null })
export const useWaitAt = createHook(waitAtStore)

/** Asks for a time; null when the person closed the popover. A second ask answers the first with null. */
export function askWaitAt(request: Omit<WaitAtRequest, "answer" | "anchor">): Promise<number | null> {
  const anchor = pressedAnchor()
  waitAtStore.get().request?.answer(null)
  return new Promise((resolve) => {
    waitAtStore.set({
      request: {
        ...request,
        anchor,
        answer: (at) => {
          waitAtStore.set({ request: null })
          resolve(at)
        },
      },
    })
  })
}

/** 9:00 AM tomorrow, where the person is: "Tomorrow morning". */
export function tomorrowMorning(now: number): number {
  const at = new Date(now)
  at.setDate(at.getDate() + 1)
  at.setHours(9, 0, 0, 0)
  return at.getTime()
}

/** A time as a `datetime-local` input holds it, in the person's zone. */
export function localInputValue(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}
