import { useId, useState } from "react"
import { AutomationFormView, DefinitionChange } from "@/components/automations/automation-form-view"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { cn } from "@/lib/utils"
import { useAutomations } from "@/state/automations"

const answer = "pressable inline-flex h-7 min-w-18 items-center justify-center px-3 text-ui font-medium transition-colors duration-100 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-ring"

const CONFIRM = { on: "Approve and turn on", run: "Approve and run", save: "Approve and save" } as const

/**
 * The review `reviewChange` opens: what turning on, Run now or a save would approve, against what the person approved
 * before, part by part; never approved, the whole definition. Mounted once in Automations, where every such press is,
 * and opened at the press (Turn on, Run now, Save) that asked.
 */
export function AutomationReviewHost() {
  const live = useAutomations((state) => state.review)
  const bodyId = useId()
  // Answering clears the request at once; the closing popover keeps showing what was asked.
  const [shown, setShown] = useState(live)
  if (live && live !== shown) setShown(live)
  const review = live ?? shown
  const first = review?.before === undefined
  return (
    <AnchoredPopover open={Boolean(live)} onOpenChange={(open) => { if (!open) live?.answer(false) }} anchor={review?.anchor} align="end" className="max-h-[min(80vh,720px)] w-[min(640px,calc(100vw-24px))]" aria-describedby={bodyId} data-automation-review={review?.action} data-corners="square">
      <div className="px-4 pt-3.5">
        <AnchoredTitle>{first ? `Approve ${review?.name ?? "it"} before it runs` : `${review?.name ?? "It"} changed since you approved it`}</AnchoredTitle>
        <p id={bodyId} className="mt-0.5 text-ui leading-relaxed text-muted-foreground">
          {first
            ? "Nothing runs until you approve what it says. This is all of it."
            : "Its file says something else now than what you approved (a pull, an agent's edit, or an edit outside Mako). Approving runs what it says now:"}
        </p>
      </div>
      <div className="mx-4 mt-3 min-h-0 flex-1 overflow-y-auto bg-shell/55 px-1.5 py-3">
        {review ? (first ? <AutomationFormView after={review.after} /> : <DefinitionChange change="update" before={review.before} after={review.after} />) : null}
      </div>
      <div className="mt-1 flex justify-end gap-2 px-4 py-3">
        <button type="button" data-review-cancel="" onClick={() => live?.answer(false)} className={cn(answer, "text-foreground/85 hover:text-foreground bg-fill-hover hover:bg-fill-selected")}>
          Cancel
        </button>
        <button type="button" data-review-approve="" onClick={() => live?.answer(true)} className={cn(answer, "bg-primary text-primary-foreground hover:opacity-90")}>
          {review ? CONFIRM[review.action] : "Approve"}
        </button>
      </div>
    </AnchoredPopover>
  )
}
