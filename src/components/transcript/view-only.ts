import { createContext, use } from "react"

/**
 * A transcript drawn for someone who may only read it: a shared Thread's viewer (`web-client/share`). Nothing in it
 * acts on the conversation: no edit, rewind, fork, undo, version switch or record's original. The gateway refuses
 * every such call from a viewer anyway; this keeps them from being offered.
 */
export const ViewOnlyContext = createContext(false)

export function useViewOnly(): boolean {
  return use(ViewOnlyContext)
}
