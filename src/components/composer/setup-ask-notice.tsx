import { useEffect } from "react"
import { askNotice } from "@/lib/ask-card"
import type { ComposerNotice } from "@/extend/notices"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { acpStore, activeAcp, agentAccess, useAcp, type AcpState } from "@/state/acp-state"
import { readSetupIfOld, setupAskCard, setupStore, useAway, useSetup } from "@/state/setup"

function askingThread(state: AcpState) {
  const current = activeAcp(state)
  return current && agentAccess(current) !== "read-only" ? current : undefined
}

/**
 * Above the composer of a Thread whose agent asked for something its place lacks (a repository, a file, access, a
 * tool): the ask card every surface draws, with the same answers its Setup and the Inbox give. A notice producer
 * (`registerNotice`).
 */
export function useSetupAskNotice(): ComposerNotice | null {
  const cwd = useAcp(state => askingThread(state)?.cwd)
  const thread = useAcp(state => askingThread(state)?.threadId)
  const key = useAcp(state => state.activeKey)
  const ask = useSetup((state) => (cwd && thread ? state.byFolder[cwd]?.places.flatMap((place) => place.asks).find((entry) => entry.by.thread === thread) : undefined))
  const away = useAway(cwd ?? "")
  useEffect(() => {
    if (cwd) readSetupIfOld(cwd)
  }, [cwd])
  if (!ask || !cwd) return null
  const card = setupAskCard(cwd, ask, away)
  // Setup belongs to the project. A retained choice must still belong to the Thread on screen.
  const current = () => {
    const live = askingThread(acpStore.get())
    return live && live.key === key && live.threadId === thread && live.cwd === cwd &&
      setupStore.get().byFolder[cwd]?.places.some(place => place.asks.includes(ask))
  }
  const choices = card.choices.map(choice => ({ ...choice, choose: () => current() ? choice.choose() : Promise.resolve(false) }))
  return askNotice("setup-ask", { ...card, choices }, {
    ...(ask.by.harness && { icon: <HarnessIcon harness={ask.by.harness} /> }),
    data: { "data-setup-ask-notice": ask.id },
  })
}
