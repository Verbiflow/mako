import { useCallback, useEffect, useRef, type RefCallback } from "react"
import { PinchOpen } from "@/lib/zoom-pan"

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
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("gesturestart", gesture)
    element.addEventListener("gesturechange", gesture)
    return () => {
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("gesturestart", gesture)
      element.removeEventListener("gesturechange", gesture)
    }
  }, [])
}

