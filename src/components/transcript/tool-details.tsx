import type { ToolDetail } from "@mako/sessions"
import { CheckIcon, CircleIcon, CircleDotIcon, ListChecksIcon } from "lucide-react"
import { Prose } from "./markdown"
import { EditPreview } from "./tool-views"
import { ReviewList } from "./review-card"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { useTranscriptSource } from "./source-context"

export function ToolDetails({details}: {details: ToolDetail[]}) {
  const source = useTranscriptSource()
  return <div className="space-y-2">{details.map((detail, index) => {
    switch (detail.type) {
      case "location": return <div key={index}><button type="button" className="pressable block max-w-full truncate py-0.5 text-left font-mono text-label text-muted-foreground underline decoration-hairline underline-offset-2 hover:text-foreground" onClick={() => void viewer.open(personNow(), detail.path, undefined, source.threadPath, source.liveId)}>{detail.path}{detail.line !== undefined ? `:${detail.line}` : ""}</button></div>
      case "plan": return <PlanSummary key={index} plan={detail} />
      case "review": return <ReviewList key={index} report={detail} />
      case "terminal": return <p key={index} className="text-ui text-faint">Provider terminal <code>{detail.terminalId}</code>. This provider has not supplied a reconnectable terminal.</p>
      case "diff": return <div key={index}><button type="button" data-diff-path className="pressable block max-w-full truncate py-0.5 text-left font-mono text-label text-muted-foreground underline decoration-hairline underline-offset-2 hover:text-foreground" onClick={() => void viewer.open(personNow(), detail.path, undefined, source.threadPath, source.liveId)}>{detail.path}</button><EditPreview before={detail.oldText ?? ""} after={detail.newText} path={detail.path} /></div>
    }
  })}</div>
}

export function PlanSummary({plan}: {plan: Extract<ToolDetail, {type: "plan"}>}) {
  const completed = plan.entries.filter((entry) => /^(?:completed|done)$/i.test(entry.status)).length
  return <div data-plan-summary className="bg-raised px-3 py-2 text-ui">
    <div className="mb-2 flex items-center gap-2 text-muted-foreground"><ListChecksIcon className="size-3.5" /><span>Plan · {completed} of {plan.entries.length} steps complete</span></div>
    <ol className="space-y-1.5">{plan.entries.map((entry, index) => <li key={index} data-plan-entry={/^(?:completed|done)$/i.test(entry.status) ? "done" : /^(?:in_progress|running)$/i.test(entry.status) ? "active" : "open"} className="flex items-start gap-2">
      {/^(?:completed|done)$/i.test(entry.status) ? <CheckIcon className="mt-1 size-3 shrink-0 text-muted-foreground" /> : /^(?:in_progress|running)$/i.test(entry.status) ? <CircleDotIcon className="mt-1 size-3 shrink-0 text-foreground" /> : <CircleIcon className="mt-1 size-3 shrink-0 text-faint" />}
      <span className="sr-only">{entry.status}: </span><Prose text={entry.content} />
    </li>)}</ol>
  </div>
}
