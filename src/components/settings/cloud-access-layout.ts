import { createContext, use } from "react"

/**
 * How Settings › Integrations is drawn: the desktop's rows (a Mac, a laptop's browser), or a finger's (a phone or an
 * iPad), where a row's actions sit under it and a setup's fields stack.
 */
export type CloudAccessLayout = "desk" | "touch"
export const CloudAccessLayoutContext = createContext<CloudAccessLayout>("desk")
export const useCloudAccessLayout = () => use(CloudAccessLayoutContext)
