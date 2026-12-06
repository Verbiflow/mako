import { useEffect, useState } from "react"
import type { ThreadSpend } from "@mako/host/contracts/agent-tools"
import { getMako, hasBridge } from "@/lib/bridge"

/** How often an open popover reads its Thread's Fins' spend again: they work while it's open. */
const THREAD_SPEND_EVERY_MS = 10_000

/**
 * What the Thread and its Fins spent, from the host that holds them, read as the popover opens and every
 * `THREAD_SPEND_EVERY_MS` while it stays open. From memory there, so asking is cheap and reads nothing in.
 */
export function useThreadSpend(conversationId: string, read: boolean): ThreadSpend | null {
  const [spend, setSpend] = useState<ThreadSpend | null>(null)
  useEffect(() => {
    if (!read) return
    let current = true
    const ask = () =>
      (hasBridge() ? getMako().agentsThreadSpend(conversationId) : Promise.resolve(null)).then(
        (value) => current && setSpend(value),
        () => undefined
      )
    void ask()
    const timer = setInterval(ask, THREAD_SPEND_EVERY_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [conversationId, read])
  return spend
}
