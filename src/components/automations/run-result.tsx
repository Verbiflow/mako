import { useEffect, useState } from "react"
import type { AutomationRun } from "@mako/host/contracts/automations"
import { Action } from "@/components/ui/kit"
import { audienceLine } from "@/components/share/share-words"
import { resultFilename, resultText } from "@/lib/automation-results"
import { runAt } from "@/lib/automation-words"
import { diffLines } from "@/lib/tool-diff"
import { cn } from "@/lib/utils"
import { downloadFile } from "@/state/download-file"
import { liveShareOf, threadShares, useShares } from "@/state/thread-shares"

function ThreadAccess({ conversation }: { conversation: string }) {
  const share = useShares(state => liveShareOf(state, conversation))
  const failed = useShares(state => state.listFailure !== null)
  const [checking, setChecking] = useState(true)
  async function check() {

    await threadShares.load()
    setChecking(false)
  }
  useEffect(() => { void check() }, [])
  if (checking) return <span>Checking Thread links…</span>
  if (failed) return <button type="button" className="underline" onClick={() => { setChecking(true); void check() }}>Check Thread links again</button>
  if (!share) return <span>No live link listed for this Thread</span>
  return <span className="text-caution">Live Thread · {audienceLine(share.audience)} can watch the conversation and its files</span>
}

function Changes({ previous, text }: { previous: AutomationRun; text: string }) {
  const before = resultText(previous)
  if (!before) return null
  return (
    <div data-result-changes>
      <p className="mb-1 text-muted-foreground">Compared with {new Date(runAt(previous)).toLocaleString()}</p>
      {before === text ? "Same result text" : diffLines(before, text).map(line => (
        <p key={line.kind + (line.oldLine ?? line.newLine)} className={cn("whitespace-pre-wrap", line.kind === "add" && "text-positive", line.kind === "remove" && "text-negative")}>
          {line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : "  "}{line.text}
        </p>
      ))}
    </div>
  )
}

export function RunResult({ run, previous }: { run: AutomationRun; previous?: AutomationRun }) {
  const [compare, setCompare] = useState(false)
  const text = resultText(run)
  if (!text) return null
  return (
    <section aria-label="Run result" data-run-result className="my-1 flex min-w-0 flex-col gap-2 bg-raised p-3 text-label leading-relaxed [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
        <span>{new Date(runAt(run)).toLocaleString()}</span>
        <span>{run.cloud ? "Account record" : "Local record"}</span>
        {run.result && <span>{run.result.status}</span>}
      </div>
      {compare && previous ? <Changes previous={previous} text={text} /> : <p className="select-text whitespace-pre-wrap">{text}</p>}
      <div className="flex flex-wrap gap-1">
        {previous && <Action tone="tonal" size="xs" data-compare-result aria-pressed={compare} onClick={() => setCompare(!compare)}>{compare ? "Show result" : "Compare with previous"}</Action>}
        <Action tone="tonal" size="xs" data-download-result onClick={() => downloadFile(new Blob([text], { type: "text/plain;charset=utf-8" }), resultFilename(run))}>Download text</Action>
      </div>
      <div className="text-faint">
        {run.thread ? <ThreadAccess key={run.thread.conversation} conversation={run.thread.conversation} /> : "No linked Thread in this record"}
      </div>
    </section>
  )
}
