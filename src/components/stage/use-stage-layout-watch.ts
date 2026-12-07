import { useEffect, type RefObject } from "react"

/**
 * Watches `stage`'s layout for staying wrong (`watchStageLayout`), loaded once the desk has painted: a diagnostic the
 * first paint has no use for.
 */
export function useStageLayoutWatch(stage: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = stage.current
    if (!node) return
    let stop: (() => void) | undefined
    let gone = false
    void import("./stage-layout-watch").then(({ watchStageLayout }) => {
      if (!gone) stop = watchStageLayout(node)
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [stage])
}
