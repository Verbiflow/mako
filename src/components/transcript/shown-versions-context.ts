import { createContext } from "react"
import type { ShownVersions } from "@/lib/shown-versions"

/** The transcript's versions of what `show` named (`shownVersions`), and the timeline's jump to a turn. */
export interface ShownVersionsValue {
  versions: ShownVersions
  jump(exchangeId: string): void
}

const NONE: ShownVersionsValue = { versions: new Map(), jump: () => undefined }
export const ShownVersionsContext = createContext<ShownVersionsValue>(NONE)
