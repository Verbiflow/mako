import { createContext } from "react"

export const ProseStreamingContext = createContext(false)
export const ProseListDepthContext = createContext(0)

/**
 * The answer an embed (`![](/tmp/shot.png)`) belongs to: the key the host keeps its copy under, and when the answer
 * landed, so the copy is the file as the answer saw it. A screenshot `/tmp` later loses still draws from it.
 */
export interface AnswerMedia {
  callId: string
  at: number
}

/** A landed answer whose embedded or linked media the host keeps (`AnswerMedia`): absent for prose that keeps none. */
export const AnswerMediaContext = createContext<AnswerMedia | undefined>(undefined)
