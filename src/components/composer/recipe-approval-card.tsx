import { useState } from "react"
import { TerminalSquareIcon } from "lucide-react"
import { toast } from "sonner"
import { AskCard, AskChoice } from "@/components/composer/ask-stepper"
import { causeText } from "@/lib/mend"
import { threadAppDriver, type RecipeApprovalView } from "@/state/thread-app"

/**
 * A committed recipe's card above the composer (`recipe-approval-slot.tsx`): every command it would run, what it sets
 * and copies, and Approve, its one answer. Code of its own, read once a Thread on screen has one waiting.
 */
export function RecipeApproval({ cwd, approval }: { cwd: string; approval: RecipeApprovalView }) {
  const [busy, setBusy] = useState(false)
  const title = approval.changed ? "This project's recipe changed since you approved it" : "This project's recipe wants to run commands"
  const approve = () => {
    const driver = threadAppDriver()
    if (!driver?.approveRecipe || busy) return
    setBusy(true)
    driver.approveRecipe(cwd, approval).catch((error) => {
      toast.error(causeText(error))
      setBusy(false)
    })
  }
  return (
    <AskCard
      askKey={`recipe-approval:${approval.project}:${approval.fingerprint}`}
      summary={title}
      later={false}
      busy={busy}
      data-recipe-approval={approval.fingerprint}
      head={
        <>
          <TerminalSquareIcon aria-hidden className="size-3.5 shrink-0 text-attention" />
          <span className="min-w-0 truncate">{title}</span>
        </>
      }
    >
      <p className="max-w-prose text-label text-muted-foreground">
        {`Anyone who can push to the repository can change ${approval.file}. Mako runs none of it, installs included, until you approve these commands; an edit asks again.`}
      </p>
      <dl data-recipe-commands className="grid max-h-28 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 overflow-y-auto bg-fill-hover px-3 py-2 text-label">
        {approval.commands.map((entry, index) => (
          <div key={`${entry.label}:${index}`} className="contents">
            <dt className="text-muted-foreground">{entry.label}</dt>
            <dd className="font-mono [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">{entry.command}</dd>
          </div>
        ))}
        {approval.values.length ? (
          <div className="contents">
            <dt className="text-muted-foreground">sets</dt>
            <dd className="font-mono [overflow-wrap:anywhere] text-foreground">{approval.values.join("  ")}</dd>
          </div>
        ) : null}
        {approval.carry?.length ? (
          <div className="contents">
            <dt className="text-muted-foreground">copies</dt>
            <dd className="font-mono [overflow-wrap:anywhere] text-foreground">{approval.carry.join("  ")}</dd>
          </div>
        ) : null}
      </dl>
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <AskChoice n={1} tone="primary" data-recipe-approve disabled={busy} onClick={approve}>
          Approve
        </AskChoice>
      </div>
    </AskCard>
  )
}
