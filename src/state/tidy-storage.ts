import { useEffect, useState } from "react"
import type { TidyStorage } from "@mako/host/contracts/storage"
import { localScratchAvailable } from "@/state/done-scratch"
import { readStorage } from "@/state/storage"
import { usePreferenceScope } from "@/state/preference"

export function useLocalTidyStorage(inbox = false, run?: number) {
  const scope = usePreferenceScope()
  const [read, setRead] = useState<{ scope: typeof scope; report?: TidyStorage }>()
  useEffect(() => {
    if (!localScratchAvailable()) return
    let active = true
    void readStorage(false).then(({ tidy }) => {
      if (!active) return
      const report = tidy && (tidy.worktreeCheck || tidy.threads.length || tidy.caches.length || tidy.checkouts?.length) ? tidy : undefined
      setRead({ scope, report: inbox && report && !report.choice?.inbox && !report.attention?.inbox ? { ...report, choice: undefined, attention: undefined } : report })
    }, () => undefined)
    return () => { active = false }
  }, [scope, inbox, run])
  return read?.scope === scope ? read.report : undefined
}
