import { OutputFiles } from "./output-files"
import { accountOutputs } from "@/state/automation-outputs"
import { outputHistory, type FileVersion } from "@/lib/automation-outputs"
import { Action } from "@/components/ui/kit"
import { RunResult } from "./run-result"
import { hasResult, previousResults } from "@/lib/automation-results"
import { memo, useEffect, useState, type ReactNode } from "react"
import { ChevronRightIcon, ExternalLinkIcon, GitPullRequestIcon } from "lucide-react"
import { isUserAutomations, type AutomationOutput, type AutomationDefinition, type AutomationRun } from "@mako/host/contracts/automations"
import { LooseEndItems } from "@/components/automations/loose-end-items"
import { WaitingRunActions } from "@/components/automations/automation-placement"
import { placementWords } from "@/lib/automation-placement-words"
import { LiveMark } from "@/components/ui/live-mark"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { Skeleton } from "@/components/ui/skeleton"
import { causeWords, foldSkips, PLACED_STATUSES, runAt, runLine, runStatus, runWhenWords, whenAgo, type RunEntry, type RunTone } from "@/lib/automation-words"
import { cn } from "@/lib/utils"
import { automations, openRunThread, runsKey, useAutomations } from "@/state/automations"
import { desktop } from "@/state/desktop"

/**
 * An automation's runs, newest first, from `automationRuns` and kept current by `automation-run`: each with its
 * status, what started it, its gate's key and context, its result and pull request, and its Thread to open. Skips in
 * a row fold into one line that opens to show each.
 */
export function AutomationRuns({ project, id, harness, definition, week }: { week: ReactNode; project: string; id: string; harness?: string; definition?: Pick<AutomationDefinition, "start"> }) {
  const [account, setAccount] = useState<AutomationOutput[]>([])
  const [reading, setReading] = useState<"idle" | "loading" | "failed" | "loaded">("idle")
  async function refresh() {
    setReading("loading")
    try {
      setAccount(await accountOutputs(project, id))
      setReading("loaded")
    } catch {
      setAccount([])
      setReading("failed")
    }
  }
  const [failed, setFailed] = useState(false)
  const [resultsOnly, setResultsOnly] = useState(false)
  const recorded = useAutomations((state) => state.runs[runsKey(project, id)])
  useEffect(() => {
    void automations.loadRuns(project, id).then(ok => setFailed(!ok))
  }, [project, id])
  const runs = recorded ?? []
  if (!recorded && !failed) return <Skeleton className="h-24 w-full" />
  const tidy = isUserAutomations(project) && id === "tidy-finished-work"
  const { byRun, other } = outputHistory(runs, account)
  const previous = previousResults(runs)
  const results = runs.filter(run => hasResult(run) || byRun.has(run.occurrence))
  const visible = resultsOnly && results.length ? results : runs
  // Keep quiet skips in chronological history so they don't displace a result or a waiting run.
  const latest = visible.find(run => run.external || hasResult(run) || byRun.has(run.occurrence) || (run.status !== "gate-skipped" && run.status !== "skipped")) ?? visible[0]
  const history = visible.filter(run => run !== latest)
  return (
    <div data-automation-runs={visible.length} className="flex flex-col gap-2">
      {latest ? (
        <section key={latest.occurrence} data-latest-run aria-label="Latest activity" className="-mx-2 bg-surface/55">
          <RunRow files={byRun.get(latest.occurrence)} previous={previous.get(latest)} run={latest} harness={harness} definition={definition} />
        </section>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-label text-faint">
        <h2 className="text-ui font-semibold text-foreground">History</h2>
        {week}
        <span className="flex-1" />
        {!tidy && (
          <Action tone="quiet" size="xs" data-read-outputs disabled={reading === "loading"} onClick={() => void refresh()}>
            {reading === "loading" ? "Checking account…" : reading === "failed" ? "Retry account files" : reading === "loaded" ? "Refresh account files" : "Check account files"}
          </Action>
        )}
        {results.length > 0 && (
          <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
            <input type="checkbox" data-results-only checked={resultsOnly} onChange={event => setResultsOnly(event.target.checked)} />
            Results only ({results.length})
          </label>
        )}
      </div>
      {failed && <Action tone="quiet" size="xs" onClick={() => void automations.loadRuns(project, id).then(ok => setFailed(!ok))}>Retry loading runs</Action>}
      {!failed && !runs.length && !tidy && <p data-runs-empty className="text-ui text-faint">No runs recorded here yet.</p>}
      {reading === "failed" && <p role="alert" className="text-label text-caution">Couldn’t check account files. Reconnect and try again.</p>}
      {reading === "loaded" && <p role="status" className="text-label text-faint">{account.length ? "Recent private files in your account (" + account.length + ")" : "No files returned by this account"}</p>}
      {other.length > 0 && (
        <details className="text-label" open={!runs.length}>
          <summary className="cursor-pointer py-1 font-medium">Account files without a run here ({other.length})</summary>
          {other.map(([occurrence, files]) => (
            <div key={occurrence}>
              <span className="text-faint">{new Date(files[0]!.output.at).toLocaleString()}</span>
              <OutputFiles files={files} />
            </div>
          ))}
        </details>
      )}
      <ol className="-mx-2 flex flex-col">
        {foldSkips(history).map((entry) => (
          <li key={entry.kind === "run" ? entry.run.occurrence : `skips:${entry.runs[0]!.occurrence}`}>
            {entry.kind === "run" ? <RunRow files={byRun.get(entry.run.occurrence)} previous={previous.get(entry.run)} run={entry.run} harness={harness} definition={definition} /> : <SkipFold entry={entry} harness={harness} />}
          </li>
        ))}
      </ol>
    </div>
  )
}

const TONE_TEXT = {
  working: "text-foreground",
  positive: "text-positive",
  negative: "text-negative",
  caution: "text-caution",
  attention: "text-attention",
  faint: "text-faint",
} satisfies Record<RunTone, string>

function runMark(tone: RunTone): "working" | "failed" | "needs" | "idle" | "queued" {
  return tone === "working" ? "working" : tone === "negative" ? "failed" : tone === "attention" ? "needs" : tone === "faint" ? "queued" : "idle"
}

function RequestStatus({ request }: { request: NonNullable<AutomationRun["external"]>["request"] }) {
  const { work, reply, actor, destination, scope, service } = request
  const where = { slack: "Slack", github: "GitHub", linear: "Linear" }[service]
  const delivery = reply.state === "confirmed" ? "Reply confirmed" : reply.state === "uncertain" ? "Delivery unconfirmed" : "Reply owed"
  return (
    <p data-external-work={work} className="break-words text-label text-muted-foreground">
      {where} {scope}/{destination} · Requested by {actor} · <span className={cn(reply.state === "uncertain" && "text-caution")}>{delivery}</span>
    </p>
  )
}

const RunRow = memo(function RunRow({ run, files, previous, harness, definition }: { files?: FileVersion[]; run: AutomationRun; previous?: AutomationRun; harness?: string; definition?: Pick<AutomationDefinition, "start"> }) {
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState(false)
  const result = hasResult(run)
  const status = runStatus(run)
  const line = runLine(run)
  // A run that ran here or in the cloud after its preferred place couldn't take it says so above its result.
  const placed = PLACED_STATUSES.has(run.status) ? undefined : placementWords(run)
  const checked = run.runWhen?.verdict === "run" ? runWhenWords(run) : undefined
  const eventUrl = run.cause.kind === "event" ? run.cause.url : undefined
  const thread = run.thread
  const context = open && run.gate?.context !== undefined ? JSON.stringify(run.gate.context, null, 2) : undefined
  const details = Boolean(run.gate || run.thread?.branch || (!result && line && line.length > 90) || checked || eventUrl)
  return (
    <div data-run={run.occurrence} data-run-status={run.status} className="group/run flex flex-col">
      <div className="flex min-w-0 items-start gap-2.5 px-2 py-2 transition-colors hover:bg-fill-hover">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          {thread ? (
            <LiveMark state={runMark(status.tone)} size={18} label={status.label}>
              {harness ? <HarnessIcon harness={harness} /> : null}
            </LiveMark>
          ) : (
            <span aria-hidden className={cn("size-1.5 rounded-full", status.tone === "negative" ? "bg-negative" : status.tone === "caution" ? "bg-caution" : "bg-foreground/25")} />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className={cn("shrink-0 text-ui font-medium", TONE_TEXT[status.tone])}>{status.label}</span>
            <span className="min-w-0 truncate text-row text-muted-foreground" title={causeWords(run.cause)}>
              {causeWords(run.cause)}
            </span>
            {run.usage ? (
              <span data-run-usage={run.usage.tokens} className="ml-auto shrink-0 tabular text-row text-muted-foreground" title="Tokens its turns used">
                ~{Math.max(1, Math.round(run.usage.tokens / 1000))}k tokens
              </span>
            ) : null}
            <span className={cn("shrink-0 tabular text-row text-muted-foreground", !run.usage && "ml-auto")} title={new Date(runAt(run)).toLocaleString()}>
              {whenAgo(runAt(run))}
            </span>
          </div>
          {run.external ? <RequestStatus request={run.external.request} /> : null}
          {placed ? <p data-run-placed className="text-label text-muted-foreground">{placed}</p> : null}
          {line && !review ? <p data-run-line className={cn("text-ui leading-relaxed", status.tone === "negative" ? "text-negative/90" : status.tone === "caution" ? "text-caution" : "text-muted-foreground", !open && "line-clamp-2")}>{line}</p> : null}
          {review && <RunResult run={run} previous={previous} />}
          <OutputFiles files={files} />
          {thread && run.report?.decision !== "silent" ? <LooseEndItems run={run} /> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1 pt-0.5">
            {result && (
              <button type="button" data-review-result aria-expanded={review} onClick={() => setReview(!review)} className="pressable flex h-6 items-center px-1.5 text-label text-foreground hover:bg-fill-selected">
                {review ? "Close result" : "Review result"}
              </button>
            )}
            <WaitingRunActions run={run} definition={definition} />
            {thread ? (
              <button type="button" data-run-thread={thread.conversation} onClick={() => void openRunThread(run)} className="pressable flex h-6 items-center gap-1 px-1.5 text-label text-muted-foreground hover:bg-fill-selected hover:text-foreground">
                Open Thread
                <ChevronRightIcon className="size-3" />
              </button>
            ) : null}
            {run.result?.pullRequest ? (
              <button type="button" data-run-pull={run.result.pullRequest} onClick={() => void desktop.openUrl(run.result!.pullRequest!)} className="pressable flex h-6 items-center gap-1 px-1.5 text-label text-muted-foreground hover:bg-fill-selected hover:text-foreground">
                <GitPullRequestIcon className="size-3" />
                {pullName(run.result.pullRequest)}
              </button>
            ) : null}
            {eventUrl ? (
              <button type="button" data-run-event-link onClick={() => void desktop.openUrl(eventUrl)} className="pressable flex h-6 items-center gap-1 px-1.5 text-label text-muted-foreground hover:bg-fill-selected hover:text-foreground">
                <ExternalLinkIcon className="size-3" />
                The event
              </button>
            ) : null}
            {details ? (
              <button type="button" aria-expanded={open} data-run-details onClick={() => setOpen((value) => !value)} className="pressable flex h-6 items-center gap-1 px-1.5 text-label text-faint hover:bg-fill-selected hover:text-foreground">
                {open ? "Less" : "Details"}
              </button>
            ) : null}
          </div>
          {open ? (
            <dl data-run-more className="mt-1 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-label">
              {checked ? <Fact label="Only if" value={checked.replace(/^Checked “only if”: /, `Passed${run.runWhen?.model ? ` (${run.runWhen.model})` : ""}: `)} /> : null}
              {run.gate?.key ? <Fact label="Gate key" value={run.gate.key} mono /> : null}
              {context ? (
                <div className="col-span-2 flex flex-col gap-1">
                  <dt className="text-faint">Gate context</dt>
                  <dd>
                    <pre data-run-gate-context className="max-h-48 overflow-auto bg-raised px-2.5 py-2 font-mono text-label text-muted-foreground">{context}</pre>
                  </dd>
                </div>
              ) : null}
              {thread?.branch ? <Fact label="Branch" value={thread.branch} mono /> : null}
              {thread?.place ? <Fact label="Ran on" value={thread.place} /> : null}
              <Fact label="Occurrence" value={run.occurrence} mono />
            </dl>
          ) : null}
        </div>
      </div>
    </div>
  )
})

function Fact({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-faint">{label}</dt>
      <dd className={cn("min-w-0 wrap-anywhere text-muted-foreground", mono && "font-mono")}>{value}</dd>
    </>
  )
}

function pullName(url: string): string {
  const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url)
  return match ? `${match[1]}#${match[2]}` : "Pull request"
}

/** Skips in a row as one line: how many, the span, and why; opened, each. */
function SkipFold({ entry, harness }: { entry: Extract<RunEntry, { kind: "skips" }>; harness?: string }) {
  const [open, setOpen] = useState(false)
  const first = entry.runs[0]!
  const last = entry.runs.at(-1)!
  const status = runStatus(first)
  return (
    <div data-run-skips={entry.runs.length}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="pressable flex w-full min-w-0 items-center gap-2.5 px-2 py-1.5 text-left hover:bg-fill-hover">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span aria-hidden className="size-1.5 rounded-full bg-foreground/25" />
        </span>
        <span className="shrink-0 text-ui text-faint">
          {status.label} {entry.runs.length} times
        </span>
        <span className="min-w-0 flex-1 truncate text-label text-faint">{runLine(first) ?? ""}</span>
        <span className="shrink-0 tabular text-row text-muted-foreground">
          {whenAgo(runAt(last))} – {whenAgo(runAt(first))}
        </span>
        <ChevronRightIcon className={cn("size-3 shrink-0 text-faint transition-transform duration-150", open && "rotate-90")} />
      </button>
      {open ? (
        <div className="pl-5">
          {entry.runs.map((run) => (
            <RunRow key={run.occurrence} run={run} harness={harness} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
