import { useEffect } from "react"
import type { ComposerNotice } from "@/extend/notices"
import { checkpointsNoticeCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { useDrafts } from "@/state/drafts"
import { handOff, useHandOff } from "@/state/handoff"

/**
 * Above the composer, never while the person is writing (its draft has text): what this Mac's cloud checkpoints mean
 * the first time one is kept, with Keep on and Turn off; and, for the Thread on screen, that an unpushed commit holds
 * a secret, so the Thread keeps none, with the project's switch. Both come from the host's hand-off settings, read once
 * on idle and then heard as they change; the first goes once it's answered, the second once the commit drops the file
 * or the project is turned off. Their words are a piece of their own (`checkpoints-notice-words.tsx`).
 */
export function useCheckpointsNotice({ draftKey }: { draftKey: string }): ComposerNotice | null {
  const settings = useHandOff((state) => state.settings)
  const thread = useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" ? active.threadId : undefined
  })
  const writing = useDrafts((state) => state.drafts.some((draft) => draft.key === draftKey && draft.text.trim() !== ""))
  const words = checkpointsNoticeCode.use()
  useEffect(() => {
    if (handOff.loadedSettings()) return
    // Read by then (the host's word, or another reader): not read again over it.
    const load = () => {
      if (!handOff.loadedSettings()) void handOff.loadSettings()
    }
    if (globalThis.requestIdleCallback) globalThis.requestIdleCallback(load, { timeout: 5_000 })
    else setTimeout(load, 1_000)
  }, [])
  const held = thread ? settings?.checkpointsHeld?.find((each) => each.thread === thread) : undefined
  if (writing || (!held && !settings?.checkpointsNotice)) return null
  if (!words) {
    void checkpointsNoticeCode.read().catch(() => undefined)
    return null
  }
  if (held) return words.heldNotice(held.path, () => void handOff.change({ project: { folder: held.project, checkpoints: false } }))
  return words.firstNotice(() => void handOff.change({ noticed: true }), () => void handOff.change({ checkpoints: false, noticed: true }))
}
