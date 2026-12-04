import { useEffect, useState, type ReactNode } from "react"
import { CheckIcon, XIcon } from "lucide-react"
import type { SkillProposalReading } from "@mako/host/contracts/skill-tool"
import { DiffLines } from "@/components/settings/authoring-plan"
import { homeRelative } from "@/lib/skill-matrix"
import { cn } from "@/lib/utils"
import { decideSkillProposal, readSkillProposal } from "@/state/skill-proposals"

const BUTTON = "pressable flex h-7 items-center gap-1.5 px-2.5 text-label transition-colors disabled:opacity-50 [&_svg]:size-3"

/**
 * An agent's proposal to add, change or remove a project's or the person's skill: where it goes, why in its words,
 * SKILL.md's change line by line, and Approve or Decline, which decide the proposal itself (and so settle its ask).
 * `fallback` is the ask's own answers until the proposal is read, or once the host keeps none.
 */
export function SkillProposalCard({ proposal: id, fallback, actions }: { proposal: string; fallback: ReactNode; actions?: ReactNode }) {
  const [reading, setReading] = useState<SkillProposalReading | null | undefined>(undefined)
  const [sending, setSending] = useState<"approve" | "decline" | null>(null)
  useEffect(() => {
    let live = true
    void readSkillProposal(id).then((read) => { if (live) setReading(read) }, () => { if (live) setReading(null) })
    return () => { live = false }
  }, [id])
  if (!reading) return fallback
  const { proposal, lines } = reading
  const decide = async (approve: boolean) => {
    setSending(approve ? "approve" : "decline")
    const decided = await decideSkillProposal(id, approve)
    if (decided) setReading({ proposal: decided, lines })
    else setSending(null)
  }
  const pending = proposal.status === "pending"
  return (
    <div data-skill-proposal={proposal.id} data-proposal-status={proposal.status} className="flex flex-col gap-2">
      <p className="text-label text-faint">
        <span className={cn("font-medium", pending ? "text-attention" : "text-muted-foreground")}>{proposal.scope === "you" ? "Your skills, on every device" : "This project's skills"}</span>
        <span aria-hidden> · </span>
        <span className="font-mono" title={proposal.folder}>{homeRelative(proposal.folder)}</span>
      </p>
      {proposal.why ? <p className="text-ui text-muted-foreground">{proposal.why}</p> : null}
      <div className="bg-background">
        <DiffLines lines={lines} same="SKILL.md already says this." />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {pending ? (
          <>
            <button type="button" data-skill-decide="approve" disabled={sending !== null} className={cn(BUTTON, "bg-foreground text-background hover:opacity-90")} onClick={() => void decide(true)}>
              <CheckIcon />
              {proposal.change === "delete" ? "Remove" : "Approve"}
            </button>
            <button type="button" data-skill-decide="decline" disabled={sending !== null} className={cn(BUTTON, "bg-fill-hover text-foreground hover:bg-fill-selected")} onClick={() => void decide(false)}>
              <XIcon />
              Decline
            </button>
          </>
        ) : (
          <span className="text-label text-faint">{proposal.status === "approved" ? "Approved" : proposal.status === "declined" ? "Declined" : proposal.status === "stale" ? (proposal.note ?? "Not applied: the skill changed since") : "Expired"}</span>
        )}
        {actions}
      </div>
    </div>
  )
}
