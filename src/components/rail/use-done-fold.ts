import { useState } from "react"

/** Reopening one row leaves its siblings visible. Completing another closes the group. */
export function useDoneFold(count: number) {
  const [expanded, setExpanded] = useState(0)
  const shown = count > 0 && count <= expanded
  if (expanded && expanded !== count) setExpanded(shown ? count : 0)
  return { shown, toggle: () => setExpanded(shown ? 0 : count) }
}
