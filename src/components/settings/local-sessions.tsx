import { useEffect, useState } from "react"
import type { SessionReview } from "@mako/host/contracts/sync-status"
import { Action, ListCard, ListCardRow } from "@/components/ui/kit"
import { syncStatus } from "@/state/sync-status"

type Destination = Omit<SessionReview, "sessions">

export function LocalSessions({ connected, ...destination }: Destination & { connected: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <ListCard>
      {open ? <Review destination={destination} close={() => setOpen(false)} /> : (
        <ListCardRow className="flex items-center justify-between gap-4">
          <div>
            <div className="text-ui font-medium">Local Sessions</div>
            <p className="mt-0.5 text-label text-muted-foreground">
              {connected ? "Choose which older Sessions or Sessions started while signed out belong to this account."
                : "Reconnect to review Sessions on this computer."}
            </p>
          </div>
          <Action tone="tonal" disabled={!connected} onClick={() => setOpen(true)}>Review</Action>
        </ListCardRow>
      )}
    </ListCard>
  )
}

function Review({ destination, close }: { destination: Destination; close(): void }) {
  const [saving, setSaving] = useState(false)
  const [rows, setRows] = useState<SessionReview["sessions"]>([])
  const [choices, setChoices] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState("Reading local Sessions…")
  const { account, device, cloud, email } = destination
  useEffect(() => {
    let current = true
    const unavailable = () => { if (current) setMessage("Couldn’t check this account. Reopen Review when connected.") }
    void syncStatus.reviewSessions().then(review => {
      if (!current) return
      if (!review || review.account !== account || review.device !== device || review.cloud !== cloud || review.email !== email) return unavailable()
      setRows(review.sessions)
      setMessage(review.sessions.length ? "" : "No eligible Sessions. Each Session must be inactive and have one verified local record. For a Fin, add the Session that started it first.")
    }, unavailable)
    return () => { current = false }
  }, [account, device, cloud, email])

  async function confirm() {
    setSaving(true)
    try {
      const saved = await syncStatus.confirmSessions(choices)
      setMessage(saved ? "Saved on this computer. Sync follows your account settings."
        : "The account or Sessions changed. Nothing was added. Reopen Review to check again.")
    } catch {
      setMessage("Mako couldn’t confirm whether this was saved. Reopen Review to check which Sessions are still available.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <ListCardRow className="flex flex-col gap-3 text-ui">
      <h3 className="font-medium">
        {confirming && !message ? `Add ${choices.length === 1 ? "this Session" : "these Sessions"} to your account?` : "Review local Sessions"}
      </h3>
      {message ? <p role="status" className="text-muted-foreground">{message}</p> : (
        <>
          <p className="break-words text-muted-foreground">
            {confirming ? "Only add work you own. This choice is permanent for " : "Select only your own work for "}
            <strong className="font-medium text-foreground">{email}</strong> on {cloud}.
            {confirming ? " Session details and future updates can sync. With cloud access, reading copies, captures and original harness records can upload, including private content."
              : " Unselected Sessions stay on this computer. Existing copies are kept. To add a Fin, first add the Session that started it, then reopen Review."}
          </p>
          <div className="max-h-60 overflow-y-auto">
            {rows.filter(row => !confirming || choices.includes(row.choice)).map(row => (
              <label key={row.session} className="flex items-start gap-3 py-2">
                {!confirming && <input type="checkbox" className="mt-1" checked={choices.includes(row.choice)}
                  onChange={event => setChoices(event.target.checked ? [...choices, row.choice] : choices.filter(choice => choice !== row.choice))} />}
                <span className="min-w-0 break-words">
                  <span className="block font-medium">{row.title}</span>
                  <span className="block text-label text-muted-foreground">{row.folder}</span>
                  <span className="text-label text-faint">{row.harness} · {new Date(row.createdAt).toLocaleString()} · {row.session.slice(0, 8)}</span>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <div className="flex justify-between gap-2">
        {confirming && !message && <Action tone="solid" disabled={saving} onClick={() => void confirm()}>{saving ? "Saving…" : "Add to account"}</Action>}
        <Action disabled={saving} onClick={close}>{message ? "Close" : "Cancel"}</Action>
        {!message && !confirming && <Action tone="solid" disabled={!choices.length} onClick={() => setConfirming(true)}>Review selection</Action>}
      </div>
    </ListCardRow>
  )
}
