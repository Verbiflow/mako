import { activeAcp, useAcp } from "@/state/acp"
import { useRunPlace } from "@/state/run-place"
import { useThreads } from "@/state/threads"

/** Setup and sign-in belong on the computer that will run the reply. */
export function useLocalHarness(): string | null {
  const live = useAcp(state => {
    const conversation = activeAcp(state)
    return conversation?.elsewhere ? null : conversation?.harness
  })
  const device = useRunPlace(state => state.device)
  const draft = useThreads(state =>
    state.opening?.ref.harness ?? state.viewing?.ref.harness ?? (device ? null : state.composerHarness)
  )
  return live === undefined ? draft : live
}
