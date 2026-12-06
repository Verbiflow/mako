import { useState } from "react"
import type { FolderHold } from "@mako/host/contracts/folder-hold"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { shallowEqual } from "@/state/store"

/**
 * A Thread whose messages wait for its folder (`FolderHold`), as its one line says it above the composer on the desk and
 * in the phone's dock. Only what's needed to know one waits is read here, in every window's first paint; the line's
 * words and its ways back (`folderNotice`, `remakeFolder`, `chooseFolder`) load once one does.
 */
export interface FolderWait {
  conversation: string
  hold: FolderHold
  /** Messages waiting for it. */
  waiting: number
  busy?: "remake" | "choose"
  /** What the last try said: why it couldn't, or what a worktree made again lost. */
  said?: string
  /** Kept for this hold only: a new hold starts with neither. */
  set(next: { busy?: "remake" | "choose"; said?: string }): void
}

/** The wait of the Thread in view; null while nothing waits for its folder. */
export function useFolderWait(): FolderWait | null {
  const held = useAcp((state) => {
    const live = activeLiveAcp(state)
    if (!live || live.copy) return null
    let hold: FolderHold | undefined
    let waiting = 0
    for (const request of live.requests ?? []) {
      if (request.status !== "held" || !request.folder) continue
      hold ??= request.folder
      waiting += 1
    }
    return hold ? { conversation: live.key, hold, waiting } : null
  }, shallowEqual)
  const [kept, keep] = useState<{ key: string; busy?: "remake" | "choose"; said?: string }>()
  if (!held) return null
  const key = `${held.conversation}:${held.hold.at}:${held.hold.gone.kind}`
  const mine = kept?.key === key ? kept : undefined
  return {
    ...held,
    ...(mine?.busy && { busy: mine.busy }),
    ...(mine?.said !== undefined && { said: mine.said }),
    set: (next) => keep({ key, ...next }),
  }
}
