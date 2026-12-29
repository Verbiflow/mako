import { useState } from "react"
import type { NotebookAction, NotebookReview } from "@mako/host/contracts/automations"
import { Action } from "@/components/ui/kit"
import { automations } from "@/state/automations"
import { useCloudAccount } from "@/state/cloud-account"

interface Props { project: string; id: string; fingerprint: string; readOnly?: boolean }

export function AutomationNotebook(props: Props) {
  const account = useCloudAccount(({ account }) => account?.state.status === "signed-in" ? account.state.account.id : undefined)
  return <Review key={JSON.stringify([account, props.project, props.id, props.fingerprint])} {...props} />
}

function Review({ project, id, fingerprint, readOnly }: Props) {
  const [review, setReview] = useState<NotebookReview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [confirm, setConfirm] = useState(false)
  async function choose(action: NotebookAction) {
    setBusy(true)
    setError(undefined)
    setConfirm(false)
    try {
      if (action !== "review") await automations.notebook(project, id, fingerprint, action, review?.token)
      setReview(await automations.notebook(project, id, fingerprint, "review"))
    } catch (cause) {
      setReview(undefined)
      setError(cause instanceof Error ? cause.message : "Sign in on a desktop and try again.")
    } finally {
      setBusy(false)
    }
  }
  const button = (label: string, action: NotebookAction) => <Action size="xs" data-notebook-action={action} disabled={busy} onClick={() => void choose(action)}>{label}</Action>
  const notes = (label: string, text: string) => (
    <div>
      {label} · <span data-notebook-bytes>{new TextEncoder().encode(text).length.toLocaleString()} bytes</span>
      {!readOnly && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words bg-muted p-2 font-mono">{text || "Empty"}</pre>}
    </div>
  )
  return <div data-notebook className="flex min-w-0 flex-col gap-2 text-label">
    <p className="text-muted-foreground">Account notebooks hold up to 64 KiB (65,536 UTF-8 bytes). {readOnly
      ? "Check the saved automation’s notebook size. Saving a change may require reviewing sync again."
      : "Sync is optional on each desktop. Local notes stay here unless you import them. Notes a run reads go to its model and Thread history."}</p>
    {error && <p role="alert">{error}</p>}
    {review && <>
      <p role="status">{review.status === "synced" ? "Synced" : review.status === "conflict" ? "Two edits need review" : review.status === "detached" ? "Sync paused" : "Local only"}{review.remote !== undefined && ` · Account revision ${review.revision}`}</p>
      {review.oversized ? <p>Local notes{review.localBytes !== undefined && ` (${review.localBytes.toLocaleString()} bytes)`} exceed 64 KiB and stay on this desktop. Shorten them before importing.</p> : review.local && notes("On this desktop", review.local)}
      {review.remote !== undefined && notes("In your account", review.remote)}
      {review.draft !== undefined && notes("Unpublished edit", review.draft)}
      {confirm && <p>Forget the account copy on every desktop? Local notes and Thread history remain.</p>}
    </>}
    <div className="flex flex-wrap items-center gap-2">
      {review && !readOnly && !confirm && <>
        {review.remote === undefined ? <>
          {button("Start empty", "empty")}
          {review.local && button("Import local notes", "import")}
        </> : <>
          {review.status === "conflict" ? <>
            {button("Keep account copy", "accept")}
            {review.canPublish && button("Replace with my edit", "publish")}
          </> : review.status !== "synced" && button("Use account copy", "join")}
          <Action size="xs" data-notebook-action="confirm" disabled={busy} onClick={() => setConfirm(true)}>Forget…</Action>
        </>}
        {review.status !== "local" && review.draft === undefined && button("Use local notes", "local")}
      </>}
      {confirm ? button("Forget everywhere", "forget") : button(busy ? "Checking…" : review ? "Refresh" : readOnly ? "Check notebook size" : "Review notebook sync", "review")}
      {review && <Action size="xs" tone="quiet" disabled={busy} onClick={() => { setConfirm(false); setReview(undefined) }}>Close</Action>}
    </div>
  </div>
}
