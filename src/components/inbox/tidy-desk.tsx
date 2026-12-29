import { useMemo } from "react"
import { threadName } from "@mako/host/contracts/thread-names"
import { harnessLabel } from "@/lib/harness-label"
import { useRailAcp } from "@/state/acp-state"
import { useThreads } from "@/state/thread-store"
import { useThreadTitleLookup } from "@/state/thread-titles"
import { usePreferenceScope } from "@/state/preference"
import { reviewTidy, useTidyProposals } from "@/state/tidy"
import { tidyPreview } from "@/state/tidy-preview"
import { TidyReview, type ReviewRow } from "./tidy-review"

export function TidyDesk({ proposals, onOpenChange }: { proposals: ReturnType<typeof useTidyProposals>; onOpenChange?: (open: boolean) => void }) {
  const scope = usePreferenceScope()
  const titleOf = useThreadTitleLookup()
  const refs = useThreads(state => state.threads)
  const conversations = useRailAcp(state => state.conversations)
  const rows = useMemo(() => {
    const refsByThread = new Map(refs.map(ref => [ref.threadId, ref]))
    const live = new Map(Object.values(conversations).map(row => [row.threadId, row]))
    return proposals.map((proposal): ReviewRow => {
      const ref = refsByThread.get(proposal.thread)
      const conversation = live.get(proposal.thread)
      const cwd = ref?.cwd ?? conversation?.cwd
      return {
        ...proposal,
        title: threadName(titleOf(proposal.thread, ref?.path), ref ?? conversation, harnessLabel),
        project: cwd?.split(/[\\/]/).filter(Boolean).at(-1),
        device: conversation?.elsewhere ?? "This device",
        offline: conversation?.quietSince != null,
      }
    })
  }, [refs, conversations, titleOf, proposals])
  return <TidyReview key={scope.generation} rows={rows} decide={reviewTidy} preview={tidyPreview} onOpenChange={onOpenChange} />
}

export function TidyResults() {
  const proposals = useTidyProposals()
  return <TidyDesk proposals={proposals} />
}
