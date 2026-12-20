import { useEffect } from "react"

/** Taller than this, what covers the page's foot is the on-screen keyboard rather than a bar of suggestions. */
const KEYBOARD_PX = 120

/** After a field lets go, iOS may still pan the page back for a moment: the page is put back again this much later. */
const SETTLE_AFTER_BLUR_MS = 350

/** Within this of the transcript's end, a send is made "at the end": the person is following the conversation. */
export const AT_END_PX = 48

/** A finger that drags the transcript this far toward older messages puts the keyboard away. */
export const DISMISS_DRAG_PX = 10

/**
 * Whether a send puts the on-screen keyboard away. Sent at the end of the transcript, the reply is what the person
 * waits to read, and the keyboard would leave it a third of the screen; sent while reading further up, they're still
 * working, and it stays. Only an on-screen keyboard: a laptop's never goes.
 */
export function keyboardGoesAfterSend(input: { keyboardUp: boolean; fromEndPx: number }): boolean {
  return input.keyboardUp && input.fromEndPx <= AT_END_PX
}

/**
 * Whether a one-finger drag begun on the transcript puts the on-screen keyboard away: moved toward older messages (down
 * the screen). Never one begun in the composer, where a drag scrolls a long draft. Safari has no interactive dismissal
 * and a Home Screen app no Done bar, so without this the only way to put the keyboard away is a tap somewhere else.
 */
export function dragPutsKeyboardAway(input: { keyboardUp: boolean; downPx: number }): boolean {
  return input.keyboardUp && input.downPx > DISMISS_DRAG_PX
}

/**
 * How much of the page the on-screen keyboard covers: the layout viewport's height (`documentElement.clientHeight`)
 * less what's visible. Never `innerHeight`: iOS shrinks it with the visual viewport while the keyboard is up, in Safari
 * and on the Home Screen alike, so a sum built on it says no keyboard is there.
 */
export function keyboardCovers(input: { layoutPx: number; visiblePx: number }): number {
  return Math.max(0, Math.round(input.layoutPx - input.visiblePx))
}

const TRANSCRIPT = "[data-transcript-viewport]"

/**
 * After a send, in the frame after the composer emptied (so the sent message is drawn before the keyboard moves):
 * the keyboard goes when the send was made at the end (`keyboardGoesAfterSend`). The page settles as the keyboard
 * closes, as any blur does here.
 */
export function afterSend(field: HTMLElement | null): void {
  const keyboardUp = document.documentElement.hasAttribute("data-keyboard")
  const transcript = document.querySelector<HTMLElement>(TRANSCRIPT)
  const fromEndPx = transcript ? transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight : 0
  if (!field || !keyboardGoesAfterSend({ keyboardUp, fromEndPx })) return
  requestAnimationFrame(() => {
    if (document.activeElement === field) field.blur()
  })
}

/**
 * Keeps the app the height of what's visible: with the keyboard up, the visual viewport. Android resizes the page for
 * its keyboard (`interactive-widget=resizes-content`); iOS doesn't, and pans the page to the focused field instead, so
 * a composer pinned to the bottom would sit under the keyboard. The app's height follows the visual viewport
 * (`--app-height`), and while a field is focused its top follows the visual viewport's (`--app-top`), so the app sits
 * on the rectangle iOS shows and the composer rides on the keyboard on both.
 *
 * While the on-screen keyboard is up, the root says so (`data-keyboard`), for what folds away under it.
 *
 * The page is put back at its top only as a field lets go of the keyboard, and once more after iOS's own pan settles,
 * never on each of the viewport's scrolls: putting it back while the keyboard is up fights iOS's own pan, a jump on
 * every scroll of the transcript. A page pinched into a zoom is left where the person put it.
 */
export function useKeyboardInset(): void {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    let frame = 0
    let settle: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (viewport.scale > 1.01) return
        root.style.setProperty("--app-height", `${Math.round(viewport.height)}px`)
        root.style.setProperty("--app-top", `${typing() ? Math.max(0, Math.round(viewport.offsetTop)) : 0}px`)
        const keyboard = keyboardCovers({ layoutPx: root.clientHeight, visiblePx: viewport.height })
        root.style.setProperty("--keyboard", `${keyboard}px`)
        // The on-screen keyboard is up (a bar of suggestions alone is shorter): the composer folds what it can spare.
        root.toggleAttribute("data-keyboard", keyboard > KEYBOARD_PX && typing())
      })
    }
    const putBack = () => {
      if (typing() || viewport.scale > 1.01) return
      if (viewport.offsetTop > 0 || scrollY > 0) scrollTo(0, 0)
      update()
    }
    const blurred = () => {
      clearTimeout(settle)
      // Asked once focus has moved: a tap from one field to the next keeps the keyboard, and the page where iOS put it.
      requestAnimationFrame(putBack)
      settle = setTimeout(putBack, SETTLE_AFTER_BLUR_MS)
    }
    // A drag on the transcript toward older messages puts the keyboard away (`dragPutsKeyboardAway`).
    let dragFrom: number | undefined
    const touchStart = (event: TouchEvent) => {
      const at = event.target instanceof Element ? event.target : null
      dragFrom = event.touches.length === 1 && at?.closest(TRANSCRIPT) ? event.touches[0]?.clientY : undefined
    }
    const touchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY
      if (dragFrom === undefined || y === undefined) return
      if (!dragPutsKeyboardAway({ keyboardUp: root.hasAttribute("data-keyboard"), downPx: y - dragFrom })) return
      dragFrom = undefined
      const focused = document.activeElement
      if (focused instanceof HTMLElement && typing()) focused.blur()
    }
    update()
    document.addEventListener("touchstart", touchStart, { passive: true })
    document.addEventListener("touchmove", touchMove, { passive: true })
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    document.addEventListener("focusin", update)
    document.addEventListener("focusout", blurred)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settle)
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
      document.removeEventListener("focusin", update)
      document.removeEventListener("focusout", blurred)
      document.removeEventListener("touchstart", touchStart)
      document.removeEventListener("touchmove", touchMove)
    }
  }, [])
}

/** Whether a field that raises the keyboard has focus now: asked of the document, never of a flag kept on the way. */
export function typing(): boolean {
  const focused = document.activeElement
  return focused instanceof HTMLTextAreaElement || (focused instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit"].includes(focused.type)) || (focused instanceof HTMLElement && focused.isContentEditable)
}

/** How long a held keyboard waits for the field it was raised for before it lets go. */
const HOLD_KEYBOARD_MS = 3_000

/**
 * Raises the on-screen keyboard inside the tap that asked for a field which isn't drawn yet (Search, whose code loads on
 * its first press). iOS shows the keyboard only for a focus made during a tap; one made later, as a field mounts,
 * leaves it down and the person reaching up to tap the field. A stand-in field takes focus now, and when the real one
 * takes it iOS keeps the keyboard up for it. The stand-in goes once focus moves on, or after `HOLD_KEYBOARD_MS` with
 * the keyboard if nothing came. Only under a finger: a laptop has no keyboard to raise.
 */
export function holdKeyboard(): void {
  if (!matchMedia("(pointer: coarse)").matches) return
  const holder = document.createElement("input")
  holder.setAttribute("aria-hidden", "true")
  holder.tabIndex = -1
  holder.dataset.keyboardHolder = ""
  // 16px, so iOS doesn't zoom to it; at the top, so it doesn't pan the page; invisible, and never under a finger.
  holder.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;pointer-events:none;border:0;padding:0"
  document.body.append(holder)
  const done = () => {
    clearTimeout(timer)
    document.removeEventListener("focusin", moved)
    holder.remove()
  }
  const moved = (event: FocusEvent) => {
    if (event.target !== holder) done()
  }
  const timer = setTimeout(() => {
    if (document.activeElement === holder) holder.blur()
    done()
  }, HOLD_KEYBOARD_MS)
  document.addEventListener("focusin", moved)
  holder.focus({ preventScroll: true })
}
