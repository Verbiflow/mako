import { createContext } from "react"

/**
 * Runs a shell block of a transcript's conversation in its Thread's terminal. Given where the desk has terminals (the
 * desktop app's window); absent where it has none (the web client on a laptop, iPad or phone), so a block there offers
 * no Run.
 */
export const ShellRunContext = createContext<((liveId: string, command: string) => void) | undefined>(undefined)

/** Whether the prose around it is a message the person sent: their own blocks are theirs to copy, not Run. */
export const SentProseContext = createContext(false)
