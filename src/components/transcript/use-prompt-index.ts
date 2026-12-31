import { useEffect } from "react"
import { useAcpConversation } from "@/state/acp-state"
import { promptWindow, promptIndexes, wantPromptIndex } from "@/state/prompt-index"
import { createHook, shallowEqual } from "@/state/store"

const usePromptIndexes = createHook(promptIndexes)

/** Only a mounted transcript keeps retrying a failed read. A repair has its own signal from the owner. */
export function usePromptIndex(id: string | undefined) {
  const view = useAcpConversation(id, conversation => {
    const window = promptWindow(conversation)
    return { epoch: conversation?.epoch, token: window?.token, ...window?.start }
  }, shallowEqual)
  const saved = usePromptIndexes(state => id ? state.held[id] : undefined)
  const held = saved?.epoch === view.epoch && saved?.token === view.token ? saved : undefined
  useEffect(() => {
    if (!id || !view.token || held?.repairing || held?.refused) return
    if (!held?.retryAt || held.retryAt <= Date.now()) return wantPromptIndex(id)
    const timer = setTimeout(() => wantPromptIndex(id), held.retryAt - Date.now())
    return () => clearTimeout(timer)
  }, [id, view, held])
  return { index: held?.index, refused: held?.refused, epoch: view.epoch }
}
