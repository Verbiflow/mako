import { useState } from "react"
import { folderHoldWords, folderName, folderPause, type FolderHold } from "@mako/host/contracts/folder-hold"
import type { FolderRecovery } from "@mako/host/contracts/live-conversations"
import { errorMessage } from "@mako/host/contracts/error-message"
import { getMako } from "@/lib/bridge"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { useCanChooseFolder } from "@/state/session"
import { shallowEqual } from "@/state/store"

/**
 * A Thread whose messages wait for its folder (`FolderHold`), as its one line says it above the composer on the desk and
 * in the phone's dock: what's gone, and the one way back the host found for it. A disk that isn't connected brings
 * the folder back by itself, and the host sends what waited as it's mounted; a worktree is made again with Remake
 * worktree; a folder that moved is chosen where it is now (the folder chooser where this client has one, its path typed
 * where it hasn't). Nothing here is a dead end: each of them sends what waited once the folder is there.
 */
export interface FolderLine {
  conversation: string
  hold: FolderHold
  /** Messages waiting for it. */
  waiting: number
  title: string
  detail: string
  /** The one action the line exists for; none for a disk, which brings it back by itself. */
  primary?: "remake" | "choose"
  /** This client can show a folder chooser; without one (a browser), the folder's path is asked for. */
  chooser: boolean
  busy?: "remake" | "choose"
  /** What the last try said: why it couldn't, or what a worktree made again lost. */
  said?: string
  remake(): void
  /** Opens the folder chooser here, or asks for the path where there's none; `path` skips both. */
  choose(path?: string): void
}

/** The line for the Thread in view; null while nothing waits for its folder. */
export function useFolderLine(): FolderLine | null {
  const held = useAcp((state) => {
    const live = activeLiveAcp(state)
    const pause = live && !live.copy ? folderPause(live.requests ?? []) : undefined
    return live && pause ? { conversation: live.key, hold: pause.hold, waiting: pause.waiting } : null
  }, shallowEqual)
  const chooser = useCanChooseFolder()
  const [busy, setBusy] = useState<{ key: string; kind: "remake" | "choose" }>()
  const [said, setSaid] = useState<{ key: string; text: string }>()
  if (!held) return null
  const key = `${held.conversation}:${held.hold.at}:${held.hold.gone.kind}`
  const words = folderHoldWords(held.hold)
  const run = (kind: "remake" | "choose", work: () => Promise<FolderRecovery | undefined>) => {
    if (busy?.key === key) return
    setBusy({ key, kind })
    void work().then(
      (outcome) => setSaid(outcome?.kind === "failed" ? { key, text: outcome.why } : undefined),
      (error) => setSaid({ key, text: errorMessage({ error }) }),
    ).finally(() => setBusy(undefined))
  }
  const gone = held.hold.gone
  return {
    conversation: held.conversation,
    hold: held.hold,
    waiting: held.waiting,
    title: words.title,
    detail: words.detail,
    ...(gone.kind === "worktree" ? { primary: "remake" as const } : gone.kind === "moved" ? { primary: "choose" as const } : {}),
    chooser,
    ...(busy?.key === key && { busy: busy.kind }),
    ...(said?.key === key && { said: said.text }),
    remake: () => run("remake", () => getMako().liveFolderRemake(held.conversation)),
    choose: (path) => run("choose", async () => {
      const missing = gone.kind === "moved" && gone.project ? gone.project : held.hold.path
      // The folder chooser where this client has one; null when the person closed it. Undefined where there's none, a
      // browser's (which refuses the call): the folder's path on the Thread's computer is asked for instead.
      const picked = path?.trim() || !chooser ? undefined : await getMako().pickFolder(parentOf(missing)).then((folder) => folder ?? null, () => undefined)
      const folder = path?.trim() || (picked === undefined ? window.prompt(`Where is ${folderName(missing)} now? Its whole path on the computer this Thread runs on:`, parentOf(missing))?.trim() : picked)
      return folder ? getMako().liveFolderChoose(held.conversation, folder) : undefined
    }),
  }
}

/** Where the chooser opens: the folder above the one that's gone, which is likely where it moved within. */
function parentOf(path: string): string {
  const cut = path.replace(/[\\/]+$/, "").search(/[\\/][^\\/]*$/)
  return cut > 0 ? path.slice(0, cut) : path
}
