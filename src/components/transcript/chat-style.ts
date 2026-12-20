import { createContext } from "react"
import type { ChatStyle } from "@/state/prefs"

/**
 * The look the transcript around a row is drawn in (`Prefs.chatStyle`), for the few facts only Console prints: a
 * call's time at the end of its leader. Everything else Console changes is its stylesheet's (`console.css`).
 */
export const ChatStyleContext = createContext<ChatStyle>("reader")
