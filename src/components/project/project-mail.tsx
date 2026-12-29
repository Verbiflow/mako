import { useState } from "react"
import { Action } from "@/components/ui/kit"
import { projectMail } from "@/state/project-coordination"
import type { ProjectMailRequest, ProjectMailView } from "@mako/host/contracts/project-coordination"

export function ProjectMail({ anchor }: { anchor: string }) {
  const [view, setView] = useState<ProjectMailView>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const run = async (request: ProjectMailRequest) => {
    setBusy(true)
    setFailed(false)
    try {
      setView(await projectMail(request))
      setFrom("")
      setTo("")
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const refresh = () => void run({ action: "read", threadId: anchor })
  const choice = (id: string) => view?.choices.find(row => row.id === id)
  const label = (id: string) => {
    const item = choice(id)
    return item ? [item.title || "Untitled thread", item.device ?? "This desktop", item.session.slice(-6)].join(" · ") : "Unavailable thread · " + id.slice(0, 8)
  }
  const paired = choice(from)?.device || choice(to)?.device
  return <details className="space-y-3 px-2 [overflow-wrap:anywhere]" onToggle={event => {
    if (event.currentTarget.open && !busy) refresh()
  }}>
    <summary className="cursor-pointer py-1 font-semibold">Thread messaging</summary>
    <p className="text-muted-foreground">Allow a full-access Thread to find another Thread and send it messages without waking it. Project memory works with messaging off.</p>
    {busy && <p role="status">Checking permissions…</p>}
    {failed && <p role="alert">Couldn’t confirm permissions. Reopen a local Thread or refresh before making another change.</p>}
    {view && <>
      {view.disconnected && <p role="status">Paired desktops are unavailable. Reconnect and refresh to include their Threads.</p>}
      {view.grants.length ? <>
        <h3 className="font-medium">Allowed on this desktop</h3>
        {view.grants.map(pair => <p key={pair.from + pair.to}>{label(pair.from)} → {label(pair.to)}</p>)}
        <Action tone="danger" disabled={busy} onClick={() => void run({ action: "revoke", threadId: anchor, revision: view.revision })}>Revoke all for this project</Action>
      </> : <p>Messaging is off for this project.</p>}
      {view.choices.length < 2 ? <p className="text-muted-foreground">Open two full-access Threads in this project or pair another desktop in Settings.</p> : <>
        <div className="grid gap-3 @lg:grid-cols-2">
          {(["From", "To"] as const).map(field => <label key={field} className="grid min-w-0 gap-1">{field}
            <select className="h-8 w-full min-w-0 bg-fill-hover px-2" disabled={busy || failed} value={field === "From" ? from : to}
              onChange={event => {
                if (field === "From") { setFrom(event.target.value); setTo("") }
                else setTo(event.target.value)
              }}>
              <option value="">Choose a Thread</option>
              {view.choices.filter(item => field === "From" || (item.id !== from && !(choice(from)?.device && item.device) &&
                !view.grants.some(pair => pair.from === from && pair.to === item.id))).map(item => <option key={item.id} value={item.id}>{label(item.id)}</option>)}
            </select>
          </label>)}
        </div>
        {paired && <p>Allow the same direction on {paired} too. Both desktops must be connected to exchange messages.</p>}
        <Action tone="solid" disabled={!from || !to || busy || failed} onClick={() => void run({ action: "allow", threadId: anchor, revision: view.revision, from, to })}>Allow one-way messaging</Action>
      </>}
    </>}
    <Action disabled={busy} onClick={refresh}>Refresh permissions</Action>
  </details>
}
