import { useCallback, useEffect, useRef, useState } from "react"

/** How long a folder takes to fold away (`duration-200` on its rows' grid), and a little past it. */
export const FOLD_MS = 250

/**
 * Whether what folds away under a header is drawn: while it's open, and for the length of its fold after it closes.
 * `fold` is called by whatever is about to open or close it. A closed folder's rows aren't in the page: with "More
 * folders" open they were several hundred rows, each with its subscriptions, drawn into no height.
 */
export function useFoldAway(closed: boolean) {
  const [folding, setFolding] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const fold = useCallback(() => {
    window.clearTimeout(timer.current)
    setFolding(true)
    timer.current = window.setTimeout(() => setFolding(false), FOLD_MS)
  }, [])
  return { drawn: !closed || folding, folding, fold }
}
