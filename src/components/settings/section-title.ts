import { createContext } from "react"

/** The title of the Settings section on screen, which a group inside it doesn't repeat over itself. */
export const SectionTitleContext = createContext<string | undefined>(undefined)

/** The setting a link or search is revealing. Expensive parts can stay closed until asked for. */
export const SectionTargetContext = createContext<{ anchor: string; search?: string } | undefined>(undefined)
