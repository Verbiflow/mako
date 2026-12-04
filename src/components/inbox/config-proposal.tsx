import { useEffect, useState, type ReactNode } from "react"
import { CheckIcon, XIcon } from "lucide-react"
import type { ConfigProposalView, ProposalKind } from "@mako/host/contracts/config-proposals"
import { DiffLines } from "@/components/settings/authoring-plan"
import { homeRelative } from "@/lib/skill-matrix"
import { cn } from "@/lib/utils"
import { decideConfigProposal, readConfigProposal } from "@/state/config-proposals"

const BUTTON = "pressable flex h-7 items-center gap-1.5 px-2.5 text-label transition-colors disabled:opacity-50 [&_svg]:size-3"

/** Where a proposal applies, as its card's first words say it. */
function whereWords(view: ConfigProposalView): string {
  switch (view.of) {
    case "skill":
      return view.scope === "you" ? "Your skills, on every device" : "This project's skills"
    case "mcp":
      return view.scope === "you" ? `MCP server ${view.target}, for every Thread` : `MCP server ${view.target}, for this project's Threads`
    case "rule":
      return view.target.charAt(0).toUpperCase() + view.target.slice(1)
    case "hook":
      return `Hook ${view.target}, ${view.scope === "you" ? "in your settings" : "in this project's files"}`
  }
}

/** What a stale one says when its kind gave no note. */
const STALE = { skill: "the skill", mcp: "the server", rule: "these rules", hook: "the file" } as const satisfies Record<Exclude<ProposalKind, "automation">, string>

/**
 * An agent's proposal to change a skill, a server on Mako's MCP list, a rule layer or a harness's hook, beyond its own
 * Thread: where it applies, why in its words, the change line by line, and Approve or Decline, which decide the
 * proposal itself (and so settle its ask). A server's values are never on it: the names it needs, which the person gives
 * on their own card once it's in place. `fallback` is the ask's own answers until the proposal is read, or once the host
 * keeps none.
 */
export function ConfigProposalCard({ of, proposal: id, fallback, actions }: { of: Exclude<ProposalKind, "automation">; proposal: string; fallback: ReactNode; actions?: ReactNode }) {
  const [view, setView] = useState<ConfigProposalView | null | undefined>(undefined)
  const [sending, setSending] = useState<"approve" | "decline" | null>(null)
  useEffect(() => {
    let live = true
    void readConfigProposal(of, id).then((read) => { if (live) setView(read) }, () => { if (live) setView(null) })
    return () => { live = false }
  }, [of, id])
  if (!view) return fallback
  const decide = async (approve: boolean) => {
    setSending(approve ? "approve" : "decline")
    const decided = await decideConfigProposal(of, id, approve)
    if (decided) setView(decided)
    else setSending(null)
  }
  const pending = view.status === "pending"
  return (
    <div data-config-proposal={view.id} data-proposal-of={view.of} data-proposal-status={view.status} className="flex flex-col gap-2">
      <p className="text-label text-faint">
        <span className={cn("font-medium", pending ? "text-attention" : "text-muted-foreground")}>{whereWords(view)}</span>
        {view.path ? (
          <>
            <span aria-hidden> · </span>
            <span className="font-mono" title={view.path}>{homeRelative(view.path)}</span>
          </>
        ) : null}
      </p>
      {view.why ? <p className="text-ui text-muted-foreground">{view.why}</p> : null}
      <div className="bg-background">
        <DiffLines lines={view.lines} same="It already says this." />
      </div>
      {view.secrets?.length ? <p data-proposal-secrets className="text-label text-faint">It needs {view.secrets.join(", ")}: you give {view.secrets.length === 1 ? "it" : "them"} on {view.secrets.length === 1 ? "its" : "their"} own card once it's on the list, never here.</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {pending ? (
          <>
            <button type="button" data-proposal-decide="approve" disabled={sending !== null} className={cn(BUTTON, "bg-foreground text-background hover:opacity-90")} onClick={() => void decide(true)}>
              <CheckIcon />
              {view.change === "delete" ? "Remove" : "Approve"}
            </button>
            <button type="button" data-proposal-decide="decline" disabled={sending !== null} className={cn(BUTTON, "bg-fill-hover text-foreground hover:bg-fill-selected")} onClick={() => void decide(false)}>
              <XIcon />
              Decline
            </button>
          </>
        ) : (
          <span className="text-label text-faint">{view.status === "approved" ? "Approved" : view.status === "declined" ? "Declined" : view.status === "stale" ? (view.note ?? `Not applied: ${STALE[view.of]} changed since`) : "Expired"}</span>
        )}
        {actions}
      </div>
    </div>
  )
}
