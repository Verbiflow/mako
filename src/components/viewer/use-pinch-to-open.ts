import { useCallback, useEffect, useRef, type RefCallback } from "react"
import { PinchOpen } from "@/lib/pinch-open"

/** Safari's pinch, which no other browser sends and the DOM's types don't name: its scale since it began, and where. */
export interface SafariGestureEvent extends UIEvent {
  readonly scale: number
  readonly clientX: number
  readonly clientY: number
}

declare global {
  interface HTMLElementEventMap {
    gesturestart: SafariGestureEvent
    gesturechange: SafariGestureEvent
    gestureend: SafariGestureEvent
  }
}

/**
 * A pinch out on a picture that opens a viewer rather than zooming in place (a thumbnail in the transcript, a
 * picture in a reply card) opens it, as a pinch on a thumbnail does in Photos (`PinchOpen` gathers it); a pinch in,
 * or a ctrl-wheel the person meant for the page, does nothing, and neither ever zooms the page.
 *
 * A trackpad pinches by ctrl-wheels, Safari by its gesture events, and two fingers on a phone by touches: Chrome on a
 * phone sends neither of the others, so the touches are read here too. The picture takes no pinch of the page's own
 * (`touch-action: pan-x pan-y`, which still lets one finger scroll the page past it).
 */
export function usePinchToOpen(open: (() => void) | undefined): RefCallback<HTMLElement> {
  const opening = useRef(open)
  useEffect(() => {
    opening.current = open
  })
  return useCallback((element: HTMLElement | null) => {
    if (!element) return
    const pinch = new PinchOpen()
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !opening.current) return
      event.preventDefault()
      if (pinch.wheel(event.deltaY, event.deltaMode, event.timeStamp, element.clientHeight || innerHeight)) opening.current()
    }
    const gesture = (event: SafariGestureEvent) => {
      if (!opening.current) return
      event.preventDefault()
      if (event.type === "gesturechange" && pinch.gesture(event.scale)) opening.current()
    }
    // Two fingers' spread when the second came down; zero while fewer than two are down, or once this pinch opened.
    let spread = 0
    const touches = (event: TouchEvent) => {
      const [a, b] = [event.touches[0], event.touches[1]]
      if (!opening.current || event.touches.length !== 2 || !a || !b) {
        if (event.touches.length < 2) spread = 0
        return
      }
      // Two fingers on the picture are the picture's: the page neither zooms nor scrolls under them.
      if (event.cancelable) event.preventDefault()
      const distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
      if (event.type === "touchstart") spread = distance
      else if (spread && pinch.gesture(distance / spread)) {
        spread = 0
        opening.current()
      }
    }
    element.style.touchAction = "pan-x pan-y"
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("gesturestart", gesture)
    element.addEventListener("gesturechange", gesture)
    for (const name of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) element.addEventListener(name, touches, { passive: false })
    return () => {
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("gesturestart", gesture)
      element.removeEventListener("gesturechange", gesture)
      for (const name of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) element.removeEventListener(name, touches)
    }
  }, [])
}

