import { createContext } from "react"

/**
 * A viewer that closes by a swipe down (the phone's full-screen viewer): a fitted picture in it follows a finger pulled
 * down, and `dismiss` closes it once let go far or fast enough (`ZoomHost.pull`). Elsewhere a fitted picture stays put.
 */
export const ZoomPullContext = createContext<{ moved(progress: number): void; dismiss(): void } | null>(null)
