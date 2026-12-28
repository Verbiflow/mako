import { useLayoutEffect, useRef, useState } from "react"

/** Play only on direct manipulation. Restoring a draft or receiving a setting stays silent. */
export function acknowledge(node: Element | null, frames: Keyframe[], duration = 220) {
  if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return
  for (const animation of node.getAnimations()) animation.cancel()
  return node.animate(frames, { duration, easing: "cubic-bezier(.22,.8,.25,1)" })
}

/** Consume a direct pick once, against the identity actually committed by React.
 * A failed switch or a later profile refresh cannot replay an old request. */
export function usePickerFeedback(scope: string, value: string | undefined) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [pick, setPick] = useState<{ scope: string; value: string }>()
  const consumed = useRef<typeof pick>(undefined)
  useLayoutEffect(() => {
    if (!pick || consumed.current === pick) return
    consumed.current = pick
    const button = trigger.current
    if (!button || pick.scope !== scope || pick.value !== value) return
    const sweep = acknowledge(button.querySelector("[data-pick-sweep]"), [
      { transform: "scaleX(0)", opacity: 0.22 },
      { transform: "scaleX(1)", opacity: 0.13, offset: 0.62 },
      { transform: "scaleX(1)", opacity: 0 },
    ], 320)
    const mark = acknowledge(button.firstElementChild, [
      { transform: "translateX(-5px)", opacity: 0.55 },
      { transform: "translateX(1px)", opacity: 1, offset: 0.68 },
      { transform: "none" },
    ], 260)
    return () => {
      sweep?.cancel()
      mark?.cancel()
    }
  }, [pick, scope, value])
  function confirm(nextScope: string, nextValue: string) {
    if (scope !== nextScope || value !== nextValue) setPick({ scope: nextScope, value: nextValue })
  }
  return { trigger, confirm }
}
