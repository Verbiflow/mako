import { GitMergeIcon } from "lucide-react"
import { ProjectControl } from "./project-control"
import { useEffect, useState } from "react"
import type { StagingRequest, StagingView } from "@mako/host/contracts/project-coordination"
import { Action } from "@/components/ui/kit"
import { projectStaging } from "@/state/project-coordination"
import type { ProjectWork } from "./project-view"
import { ProjectQueueView } from "./project-queue"

export function ProjectStaging({ threads }: { threads: ProjectWork[] }) {
  const [chosen, setChosen] = useState("")
  const threadId = threads.find(row => row.id === chosen)?.id ?? threads[0]?.id
  const [open, setOpen] = useState(false)
  return <details className="group/control space-y-3 px-2 [overflow-wrap:anywhere]" onToggle={event => setOpen(event.currentTarget.open)}>
    <ProjectControl icon={GitMergeIcon} label="Local staging" />
    {open && <>
      <p className="text-muted-foreground">Stage commits in a private copy on this computer. Your branches and remotes stay unchanged.</p>
      {threads.length > 1 && <label className="block space-y-1">
        <span className="block text-label">Local full-access thread</span>
        <select value={threadId} className="h-8 w-full bg-fill-hover px-2" onChange={event => setChosen(event.target.value)}>
          {threads.map(thread => <option key={thread.id} value={thread.id}>{thread.title}</option>)}
        </select>
      </label>}
      {threadId && <StagingControls key={threadId} threadId={threadId} />}
    </>}
  </details>
}

function StagingControls({ threadId }: { threadId: string }) {
  const [view, setView] = useState<StagingView | null>()
  const [busy, setBusy] = useState(true)
  const [commit, setCommit] = useState("")
  const [error, setError] = useState(false)
  const [sent, setSent] = useState("")
  const run = async (request: StagingRequest) => {
    setBusy(true)
    setError(false)
    try {
      const next = await projectStaging(request)
      setView(next)
      if ("commit" in request) {
        setCommit("")
        if (request.action === "submit") setSent(request.commit)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const refresh = () => void run({ action: "inspect", threadId })
  const fresh = view?.phase === "new"
  const disabled = view?.phase === "disabled"
  const dispatch = view?.queue?.active?.phase === "dispatch"
  const blocked = view?.queue?.changes.some(row => row.status === "blocked")
  const valid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)
  useEffect(() => {
    void projectStaging({ action: "inspect", threadId }).then(setView, () => setError(true)).finally(() => setBusy(false))
  }, [threadId])
  return <div className="space-y-3 [&_button]:h-auto [&_button]:min-h-7 [&_button]:max-w-full [&_button]:whitespace-normal">
    {view === null && <p>Open a local project without an existing integration destination.</p>}
    {view && <>
      <p>{view.policy ? <>Staging requires a Git check and a current application result for <strong>{view.policy}</strong>.</>
        : <>Git checks only. Mako checks for merge conflicts and whitespace errors. It does not run application tests.</>}</p>
      {view.base && <p className="text-label text-muted-foreground">Starting commit <code className="select-all">{view.base}</code></p>}
      {disabled ? <p>Staging is disabled. History is kept for review.</p> : <>
        {fresh && <p>Use a standalone Git project on a trusted computer. Anyone with access to your local profile can affect staging.</p>}
        {dispatch && <p role="status">Waiting for a receipt. Check again before submitting anything else. Mako won’t repeat the write.</p>}
        {blocked && <p role="status">A change did not meet the staging policy. Check the required result for the exact candidate.</p>}
        {view.phase === "paused" && <p>Staging paused. Restore access to the project and resume checks.</p>}
        {view.original === false ? <p>Return to the original full-access Session to submit changes.</p> : <>
          {!dispatch && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault()
            if (valid && !busy && !error) void run({ action: fresh ? "enable" : "submit", threadId, context: view.context, commit })
          }}>
            <label className="min-w-0 flex-auto space-y-1">
              <span className="block text-label">{fresh ? "Starting commit" : "Source commit"}</span>
              <input value={commit} onChange={event => setCommit(event.target.value.trim())} placeholder="Full commit ID" disabled={busy}
                autoComplete="off" spellCheck={false} className="h-8 w-full min-w-0 bg-fill-hover px-2 font-mono text-label placeholder:text-faint" />
            </label>
            <Action type="submit" disabled={!valid || busy || error}>{fresh ? "Enable staging" : "Submit commit"}</Action>
          </form>}
          {sent && !view.queue?.changes.some(row => row.head === sent) && <p role="status">Submitted {sent.slice(0, 8)}. Refresh to see its receipt.</p>}
          {(dispatch || view.phase === "paused") && <Action disabled={busy || error} onClick={() => void run({ action: "resume", threadId, context: view.context })}>{dispatch ? "Check receipt" : "Resume checks"}</Action>}
        </>}
      </>}
      {view.queue && <ProjectQueueView queue={view.queue} stale={error} />}
      {!fresh && !view.queue?.changes.length && <p className="text-muted-foreground">No commits staged yet.</p>}
    </>}
    {error && <p role="status">Couldn’t confirm staging. Check the full commit ID and local full-access Session, then refresh before making another change.</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Action disabled={busy} onClick={refresh}>{busy ? "Checking…" : "Refresh staging"}</Action>
      {view && !fresh && !disabled && <details>
        <summary className="cursor-pointer text-label text-muted-foreground">Disable staging</summary>
        <p className="my-2">This permanently stops new submissions. A write already sent may finish. History stays on this computer.</p>
        <Action disabled={busy || error} onClick={() => void run({ action: "disable", threadId, context: view.context })}>Confirm disable</Action>
      </details>}
    </div>
  </div>
}
