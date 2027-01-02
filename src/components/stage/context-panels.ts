import { activeAcp, activeLiveAcp, useAcp } from "@/state/acp"
import { useControlPreview } from "@/state/control-preview"
import { useSetup } from "@/state/setup"

/** Whether the conversation on screen is driving a browser tab or a window right now: a dot beside its icon. */
export function useControlOffered(): boolean {
  const id = useAcp((state) => activeLiveAcp(state)?.session.id)
  return useControlPreview((state) => {
    const activity = id ? state.activities[id] : undefined
    return Boolean(activity && !activity.sourceEnded)
  })
}

/** The rail's reading for Setup: how many of the open Thread's asks wait on the person, in the attention hue. */
export function useWaitingSetup() {
  const cwd = useAcp((state) => activeAcp(state)?.cwd)
  const thread = useAcp((state) => activeAcp(state)?.threadId)
  return useSetup((state) => (cwd && thread ? (state.byFolder[cwd]?.places ?? []).flatMap((place) => place.asks).filter((ask) => ask.by.thread === thread).length : 0))
}

export function useSetupOffered(): boolean {
  return useWaitingSetup() > 0
}
