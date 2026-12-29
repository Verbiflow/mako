import { useEffect, useState } from "react"
import type { TidyStorage } from "@mako/host/contracts/storage"
import { localScratchAvailable } from "@/state/done-scratch"
import { readStorage } from "@/state/storage"
import { usePreferenceScope } from "@/state/preference"
import { reviewTidy, useTidyProposals } from "@/state/tidy"
import { useTidyDetails } from "@/state/tidy-details"
import { tidyPreview } from "@/state/tidy-preview"
import { TidyReview, type ReviewRow } from "./tidy-review"

export function useLocalTidyStorage(inbox = false, run?: number) {
  const scope = usePreferenceScope()
  const [read, setRead] = useState<{ scope: typeof scope; report?: TidyStorage }>()
  useEffect(() => {
    if (!localScratchAvailable()) return
    let active = true
    void readStorage(false).then(({ tidy }) => {
      if (!active) return
      const report = tidy && (tidy.threads.length || tidy.caches.length) ? tidy : undefined
      setRead({ scope, report: inbox && report && !report.choice?.inbox ? { ...report, choice: undefined } : report })
    }, () => undefined)
    return () => { active = false }
  }, [scope, inbox, run])
  return read?.scope === scope ? read.report : undefined
}

export function TidyDesk({ proposals, storage, onOpenChange }: { storage?: TidyStorage; proposals: ReturnType<typeof useTidyProposals>; onOpenChange?: (open: boolean) => void }) {
  const scope = usePreferenceScope()
  const details = useTidyDetails(proposals)
  const rows = proposals.map((proposal): ReviewRow => {
    const detail = details.get(proposal.thread)
    return {
      ...proposal,
      title: detail?.title ?? "Untitled Thread",
      project: detail?.project,
      device: detail?.device ?? "Owner unknown",
      ownerElsewhere: detail?.ownerElsewhere,
      blocked: detail?.blocked,
    }
  })
  return <TidyReview key={scope.generation} rows={rows} storage={storage} decide={reviewTidy} preview={tidyPreview} onOpenChange={onOpenChange} />
}

export function TidyResults({ run }: { run?: number }) {
  const proposals = useTidyProposals()
  const storage = useLocalTidyStorage(false, run)
  return <TidyDesk proposals={proposals} storage={storage} />
}
