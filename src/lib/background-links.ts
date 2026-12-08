import { createContext, useContext } from "react"
import type { BackgroundAct } from "@mako/sessions/background-calls"
import type { ToolCall } from "@/extend/slots"
import type { NativeAgent } from "@/lib/types"

/**
 * Work that outlives a call, drawn one way whatever the harness: a command left running is the one row of the call
 * that started it, named by its command, and every later read, input or stop of it folds into that row; an agent's
 * waits and messages fold into its card. Which call folds where is read by the background work code
 * (`background-work.ts`, read where the transcript is drawn); until it's here, every call is its own row.
 */
export interface BackgroundLinks {
  /** Each call drawn inside an earlier call's row, to that row's call. */
  into: ReadonlyMap<string, string>
  /** What later calls did to each row's work, in order. */
  acts: ReadonlyMap<string, readonly FoldedAct[]>
  /** Each row's handle, and what each call that acts names, by call. */
  handles: ReadonlyMap<string, string>
  /** What a call that folds into a row is named by where it's drawn alone (the live step): that row's command or agent. */
  names: ReadonlyMap<string, string>
  /** Native spawns Mako's routing refused (`spawnRefusal`): they didn't fail, their work goes to Fins. */
  refused: ReadonlySet<string>
  /** Calls that list every background task (`command`) or agent, which their rows say in words: "Listed background tasks". */
  lists: ReadonlyMap<string, "command" | "agent">
  /** The roster's entry for the work each call started, where it lists it: what its row's standing reads. */
  entries: ReadonlyMap<string, NativeAgent>
  /**
   * Stops that failed only because their work had already finished (`BackgroundRole.over`): what they asked for was
   * so, and nobody has anything to do about it, so their rows say it calmly, never as a failure.
   */
  over: ReadonlySet<string>
}

export interface FoldedAct {
  act: BackgroundAct
  call: ToolCall
}

export const NO_LINKS: BackgroundLinks = { into: new Map(), acts: new Map(), handles: new Map(), names: new Map(), refused: new Set(), entries: new Map(), lists: new Map(), over: new Set() }
export const BackgroundLinksContext = createContext<BackgroundLinks>(NO_LINKS)
export const useBackgroundLinks = () => useContext(BackgroundLinksContext)
