import { useEffect, useState } from "react"
import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { shallowEqual } from "@/state/store"

/** A Thread a limit moved, now that its plan reset: the way back, offered between turns (wait or ask). */
export interface LimitBack {
  label: string
  busy: boolean
  go(): void
}

/**
 * Under wait or ask (`RunOut`), a Thread the person moved on at a limit is offered back once its plan resets, and only
 * between turns; under continue the host takes it back by itself. Read again when the Thread's harness or turn changes.
 */
export function useLimitBack(): LimitBack | null {
  const live = useAcp((state) => {
    const current = activeLiveAcp(state)
    return current && !current.copy ? { key: current.key, harness: current.harness, running: current.session.status === "running" } : null
  }, shallowEqual)
  const key = live?.key
  const running = live?.running ?? false
  const [found, setFound] = useState<{ key: string; label: string; at: number }>()
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!key || running || !hasBridge()) return
    let current = true
    void getMako().agentsBackPlace(key).then((back) => {
      if (current) setFound(back ? { key, ...back } : undefined)
    }, () => undefined)
    return () => { current = false }
  }, [key, live?.harness, running])
  const at = found && found.key === key ? found.at : undefined
  useEffect(() => {
    if (at === undefined || at <= now) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(at - now + 50, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [at, now])
  if (!key || running || !found || found.key !== key || found.at > now) return null
  return {
    label: found.label,
    busy,
    go: () => {
      setBusy(true)
      void getMako().agentsGoBack(key).then((went) => {
        if (went) setFound(undefined)
        else toast("This Thread can't go back there now")
      }, (error: Error) => toast.error("This Thread didn't move", { description: error.message })).finally(() => setBusy(false))
    },
  }
}
