import { useCallback, useEffect, useRef, type RefCallback } from "react"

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
 * picture in a reply card) opens it, as a pinch on a thumbnail does in Photos; a pinch in, or a ctrl-wheel the
 * person meant for the page, does nothing, and neither ever zooms the page.
 */
export function usePinchToOpen(open: (() => void) | undefined): RefCallback<HTMLElement> {
  const opening = useRef(open)
  useEffect(() => {
    opening.current = open
  })
  return useCallback((element: HTMLElement | null) => {
    if (!element) return
    let gathered = 0
    let settle: ReturnType<typeof setTimeout> | undefined
    const opened = () => {
      gathered = 0
      opening.current?.()
    }
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !opening.current) return
      event.preventDefault()
      gathered -= event.deltaMode === 0 ? event.deltaY : event.deltaY * 16
      clearTimeout(settle)
      settle = setTimeout(() => { gathered = 0 }, 240)
      if (gathered > 24) opened()
    }
    const gesture = (event: SafariGestureEvent) => {
      if (!opening.current) return
      event.preventDefault()
      if (event.type === "gesturechange" && event.scale > 1.2) opened()
    }
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("gesturestart", gesture)
    element.addEventListener("gesturechange", gesture)
    return () => {
      clearTimeout(settle)
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("gesturestart", gesture)
      element.removeEventListener("gesturechange", gesture)
    }
  }, [])
}

