import { useState } from "react"
import { ChevronRightIcon, CopyIcon } from "lucide-react"
import type { ProjectQueue } from "@mako/protocol/project-coordination"
import { projectBatches } from "@/lib/project-batches"
import { Action } from "@/components/ui/kit"
import { cn } from "@/lib/utils"

const statuses = { queued: "Queued", landed: "Landed", failed: "Failed", interaction: "Blocked", blocked: "Blocked" }
const results = { pass: "Passed", fail: "Failed", conflict: "Merge conflict" }
const phases = { testing: "Testing", dispatch: "Awaiting receipt", platform: "In platform queue" }

function Revision({ value }: { value: string }) {
  const [reveal, setReveal] = useState(false)
  const [copied, setCopied] = useState(false)
  if (reveal) return <code className="select-all break-all text-label">{value}</code>
  return <Action size="xs" aria-label={`Copy commit ${value}`} title={value} className="font-mono text-label text-muted-foreground" onClick={() => {
    void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setReveal(true))
  }} onBlur={() => setCopied(false)}>
    {copied ? "Copied" : value.slice(0, 8)}
    <CopyIcon />
  </Action>
}

export function ProjectQueueView({ queue, stale }: { queue: ProjectQueue; stale: boolean }) {
  const batches = projectBatches(queue.attempts)
  const { active, changes } = queue
  const byId = new Map(changes.map(change => [change.id, change]))
  const name = (id: string) => {
    const pull = byId.get(id)?.pull
    return pull ? `#${pull} · ${id}` : id.length < 3 ? `Change ${id.toUpperCase()}` : id
  }
  const held = batches.filter(({ first, interaction }) => interaction && first.ids.every(id => byId.get(id)?.status === "interaction"))
  const explained = new Set(held.flatMap(batch => batch.first.ids))
  const pending = changes.filter(change => change.status !== "landed" && !explained.has(change.id))
  const blocked = held.length || pending.some(change => ["failed", "interaction", "blocked"].includes(change.status))
  const history = batches.filter(batch => !held.includes(batch))
  if (!changes.length && !batches.length && !active) return null

  const tests = ({ first, retests }: typeof batches[number]) => (
    <div key={first.batch} className="my-2 space-y-2 bg-fill-hover p-1 @xs:p-3">
      <div className="flex flex-wrap items-center justify-between gap-1 text-label text-muted-foreground">
        <span>Batch {first.batch.slice(0, 8)}</span>
        <span>Base <Revision value={first.base} /></span>
      </div>
      {[first, ...retests].map(attempt => <div key={JSON.stringify(attempt.ids)} className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">{attempt.ids.map(name).join(" + ")}</span>
        {attempt.candidate && <Revision value={attempt.candidate} />}
        <span className={cn("text-label", attempt.result === "pass" ? "text-positive" : "text-attention")}>{results[attempt.result]}</span>
      </div>)}
    </div>
  )
  return <section data-project-queue aria-label="Integration queue" className="space-y-2 px-2 [overflow-wrap:anywhere]">
    <h2 className="font-semibold">{blocked ? "Blocked changes" : "Integration queue"} <span className="ml-1 text-label font-normal text-muted-foreground">{queue.destination}</span></h2>
    {stale && <p className="text-label text-muted-foreground">Queue status may have changed.</p>}
    {held.map(batch => <div key={batch.first.batch}>
      <p><strong className="font-medium">{new Intl.ListFormat("en").format(batch.first.ids.map(name))}</strong> passed separately but failed together.</p>
      <details className="group/tests mt-1">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 py-1 font-medium text-attention pointer-coarse:min-h-11">
          Review test results <ChevronRightIcon aria-hidden className="size-3.5 group-open/tests:rotate-90" />
        </summary>
        {tests(batch)}
      </details>
    </div>)}
    {pending.map(change => <div key={change.id} className="flex flex-wrap items-baseline justify-between gap-3">
      <span>{name(change.id)}</span>
      <span className="shrink-0 text-label text-muted-foreground">{active?.ids.includes(change.id) ? phases[active.phase] : statuses[change.status]}</span>
    </div>)}
    {!pending.length && !held.length && !active && <p className="text-muted-foreground">Nothing queued.</p>}
    <details className="group/history">
      <summary className="flex cursor-pointer list-none items-center gap-1 py-1 text-label text-muted-foreground">
        <ChevronRightIcon aria-hidden className="size-3.5 group-open/history:rotate-90" />Queue history and commits
      </summary>
      {active && <p>{phases[active.phase]} on <Revision value={active.base} />{active.candidate && <> candidate <Revision value={active.candidate} /></>}</p>}
      {changes.map(change => <div key={change.id} className="flex flex-wrap items-center gap-2 py-1">
        <span className="min-w-0 flex-1">{name(change.id)}</span>
        <Revision value={change.head} />
        {change.commit && change.commit !== change.head && <>→ <Revision value={change.commit} /></>}
        <span className="text-label text-muted-foreground">{statuses[change.status]}</span>
      </div>)}
      {history.map(tests)}
    </details>
  </section>
}
