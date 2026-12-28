/** Play only on direct manipulation. Restoring a draft or receiving a setting stays silent. */
export function acknowledge(node: Element | null, frames: Keyframe[], duration = 220) {
  if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return
  for (const animation of node.getAnimations()) animation.cancel()
  node.animate(frames, { duration, easing: "cubic-bezier(.22,.8,.25,1)" })
}
