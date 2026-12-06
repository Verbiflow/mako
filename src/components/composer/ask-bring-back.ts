import { createContext } from "react"
import type { ThreadReturnOptions } from "@mako/host/contracts/cloud-threads"
import { bringBack } from "@/state/cloud-moves"

/**
 * How this form brings a Thread back once the person allows its agent's ask to come back: the desk's own window does it
 * itself; a browser goes through the sheet that picks the Mac (`web-client/desk.tsx` provides that).
 */
export const AskBringBack = createContext<(conversationId: string, options?: ThreadReturnOptions) => void>(bringBack)
