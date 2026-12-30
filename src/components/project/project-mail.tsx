import { useState } from "react"
import { Action, Toggle } from "@/components/ui/kit"
import { projectMail } from "@/state/project-coordination"
import type { ProjectMailRequest, ProjectMailView } from "@mako/host/contracts/project-coordination"

export function ProjectMail({ anchor }: { anchor: string }) {
  const [view, setView] = useState<ProjectMailView>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = async (request: ProjectMailRequest) => {
    setBusy(true)
    setFailed(false)
    try {
      setView(await projectMail(request))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const refresh = () => void run({ action: "read", threadId: anchor })
  return <details className="space-y-3 px-2 [overflow-wrap:anywhere]" onToggle={event => {
    if (event.currentTarget.open && !busy) refresh()
  }}>
    <summary className="cursor-pointer py-1 font-semibold">Thread messaging</summary>
    {failed ? <Action disabled={busy} onClick={refresh}>Retry loading permissions</Action> : view ? <>
      <div className="flex items-center justify-between gap-4">
        Allow messages in this project
        <Toggle label="Allow messages in this project" on={view.enabled} disabled={busy}
          onChange={() => void run({ action: view.enabled ? "revoke" : "enable", threadId: anchor, revision: view.revision })} />
      </div>
      <p className="text-muted-foreground">Full-access Threads can share findings and blockers on this computer and trusted paired desktops. Messages wait in the inbox without waking a Thread.</p>
      {view.restricted && <p>Only previously approved directions are allowed.</p>}
    </> : <p role="status">Checking permissions…</p>}
  </details>
}
