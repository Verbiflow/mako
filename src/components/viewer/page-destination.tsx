import { useLayoutEffect, useRef, useState, type ReactNode } from "react"

/**
 * Moving the iframe with appendChild would navigate it again. Browsers with
 * moveBefore can instead keep its document, scroll position and running app.
 * Its inline box stays in the transcript to hold the reader's place.
 */
export function PageDestination({ origin, children }: { origin?: string; children: ReactNode }) {
  return origin ? <RunningPage key={origin} origin={origin}>{children}</RunningPage> : children
}

function RunningPage({ origin, children }: { origin: string; children: ReactNode }) {
  const destination = useRef<HTMLDivElement>(null)
  const [unavailable, setUnavailable] = useState(false)
  useLayoutEffect(() => {
    const target = destination.current
    if (!target) return
    const home = document.getElementById(origin)
    const frame = home?.querySelector("iframe")
    const pane = target.closest("[data-pane-id]")
    if (!home || !frame || !target.moveBefore || !target.isConnected || (pane && !pane.contains(home))) {
      setUnavailable(true)
      return
    }
    target.moveBefore(frame, null)
    // A virtualized turn or a change of owner can retire the source while
    // the tab stays open. Fall back to the tab's own authorized read.
    const retire = () => {
      frame.remove()
      setUnavailable(true)
    }
    home.addEventListener("page-retired", retire)
    return () => {
      home.removeEventListener("page-retired", retire)
      if (frame.parentNode !== target) return
      if (home.isConnected && frame.isConnected) home.moveBefore(frame, null)
      else frame.remove()
    }
  }, [origin])
  if (unavailable) return children
  return <div ref={destination} data-html-frame className="size-full" />
}
