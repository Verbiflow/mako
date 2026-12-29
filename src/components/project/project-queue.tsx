import { useState } from "react"
import { ChevronRightIcon, CopyIcon } from "lucide-react"
import type { ProjectQueue } from "@mako/protocol/project-coordination"
import { projectBatches } from "@/lib/project-batches"
import { Action } from "@/components/ui/kit"
import { cn } from "@/lib/utils"

const statuses = { queued: "Queued", landed: "Landed", failed: "Failed", interaction: "Held together", blocked: "Blocked" }
const results = { pass: "Passed", fail: "Failed", conflict: "Merge conflict" }
const phases = { testing: "Testing", dispatch: "Awaiting receipt", platform: "In platform queue" }

function Revision({ value }: { value: string }) {
  const [reveal, setReveal] = useState(false)
  const [copied, setCopied] = useState(false)
  return <Action size="xs" aria-label={`Copy commit ${value}`} title={value} className="max-w-full font-mono text-label text-muted-foreground" onClick={() => {
    void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setReveal(true))
  }} onBlur={() => setCopied(false)}>
    {copied ? "Copied" : reveal ? <span className="select-all break-all whitespace-normal">{value}</span> : value.slice(0, 8)}
    <CopyIcon />
  </Action>
}

export function ProjectQueueView({ queue }: { queue: ProjectQueue }) {
  const batches = projectBatches(queue.attempts)
  const [more, setMore] = useState(false)
  const active = queue.active
  const changes = queue.changes.filter(change => change.status !== "landed")
  const landed = queue.changes.filter(change => change.status === "landed")
  const row = (change: ProjectQueue["changes"][number]) => (
    <div key={change.id} className="flex flex-wrap items-center gap-2 py-1">
      <span className="min-w-0 flex-1">{change.id}{change.pull && <span className="text-faint"> #{change.pull}</span>}</span>
      <Revision value={change.commit ?? change.head} />
      <span className={cn("text-label", ["failed", "interaction", "blocked"].includes(change.status) ? "text-attention" : "text-muted-foreground")}>
        {active?.ids.includes(change.id) ? phases[active.phase] : statuses[change.status]}
      </span>
    </div>
  )
  return <section data-project-queue className="space-y-2 px-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="font-semibold">Integration queue</h2>
      <span className="text-label text-muted-foreground">{queue.destination}</span>
    </div>
    {active && <p className="text-muted-foreground">{phases[active.phase]} · {active.ids.join(", ")} on <Revision value={active.base} />{active.candidate && <> candidate <Revision value={active.candidate} /></>}</p>}
    {changes.length ? <div>{changes.map(row)}</div> : !active && <p className="text-muted-foreground">Nothing queued.</p>}
    {(more ? batches : batches.slice(0, 3)).map(({ first, retests, interaction }) => (
      <details key={first.batch} className="group/batch bg-fill-hover px-3 py-2">
        <summary className="flex cursor-pointer list-none items-center gap-2">
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-faint group-open/batch:rotate-90" />
          <span className="min-w-0 flex-1">{interaction ? "Failed together, passed separately" : `${results[first.result]} · ${first.ids.join(", ")}`}</span>
          <span className="text-label text-muted-foreground">Batch {first.batch.slice(0, 8)}</span>
        </summary>
        <div className="mt-2 space-y-1">
          <div className="text-label text-muted-foreground">Base <Revision value={first.base} /></div>
          {[first, ...retests].map(attempt => <div key={JSON.stringify(attempt.ids)} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">{attempt.ids.join(" + ")}</span>
            {attempt.candidate && <Revision value={attempt.candidate} />}
            <span className={cn("text-label", attempt.result === "pass" ? "text-positive" : "text-attention")}>{results[attempt.result]}</span>
          </div>)}
        </div>
      </details>
    ))}
    {batches.length > 3 && <Action aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Show fewer batches" : "Show all batches"}</Action>}
    {landed.length > 0 && <details><summary className="cursor-pointer text-muted-foreground">Landed ({landed.length})</summary>{landed.map(row)}</details>}
  </section>
}
