import { createContext } from "react"

/**
 * Whether event lines start open. Every line on the desk starts closed; a static render of what each one opens onto
 * (`scripts/test-event-cases.tsx`, which has no clicks) starts them open.
 */
export const EventLinesOpen = createContext(false)
