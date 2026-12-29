import { usePreferenceScope } from "@/state/preference"
import { reviewTidy, useTidyProposals } from "@/state/tidy"
import { useTidyDetails } from "@/state/tidy-details"
import { tidyPreview } from "@/state/tidy-preview"
import { TidyReview, type ReviewRow } from "./tidy-review"

export function TidyDesk({ proposals, onOpenChange }: { proposals: ReturnType<typeof useTidyProposals>; onOpenChange?: (open: boolean) => void }) {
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
  return <TidyReview key={scope.generation} rows={rows} decide={reviewTidy} preview={tidyPreview} onOpenChange={onOpenChange} />
}

export function TidyResults() {
  const proposals = useTidyProposals()
  return <TidyDesk proposals={proposals} />
}
