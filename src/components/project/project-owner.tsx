import { NetworkIcon } from "lucide-react"
import { ProjectControl } from "./project-control"
import { useRef, useState } from "react"
import type { ProjectRelease } from "@mako/host/contracts/project-identity"
import { Action } from "@/components/ui/kit"
import { projectApexRelease } from "@/state/project-coordination"
import { localDraftKey, openLocalProjectDraft, useLocalProjectDraft } from "@/state/project-request"

export function ProjectOwner({ folder, name, account }: { folder: string; name: string; account?: string }) {
  const [localDraft, setLocalDraft] = useState<string>()
  const chat = { name, cwd: folder, account, localDraft }
  const saved = useLocalProjectDraft(chat)
  const [view, setView] = useState<ProjectRelease>()
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const busy = useRef(false)

  async function check(choice?: string) {
    if (busy.current) return
    busy.current = true
    setView(undefined)
    setFailed(false)
    setConfirming(false)
    try {
      setView(await projectApexRelease(folder, account, choice))
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
    }
  }

  return <details data-project-owner-controls className="group/control space-y-2 px-2" onToggle={event => {
    if (event.currentTarget.open) {
      void localDraftKey(folder, account).then(setLocalDraft)
      void check()
    }
  }}>
    <ProjectControl icon={NetworkIcon} label="Project Apex" />
    {saved && <Action data-open-local-draft onClick={() => void openLocalProjectDraft(chat)}>Open local draft</Action>}
    {failed ? <Action onClick={() => void check()}>Check current owner again</Action>
      : !view ? <p role="status">Checking current owner…</p>
      : view.kind === "released" ? <p role="status">Apex released. You can still open the Thread directly.</p>
      : view.kind === "unlinked" ? <p>This project has no shared Apex.</p>
      : view.kind === "elsewhere" ? <p>Open project details on the device running the Apex to release it.</p>
      : view.kind === "owner" && (confirming ? <>
        <p>Project chat will stop opening this Apex on all devices. Its Thread, files and running work will stay in place.</p>
        <div className="flex gap-2">
          <Action onClick={() => setConfirming(false)}>Cancel</Action>
          <Action onClick={() => void check(view.choice)}>Confirm release</Action>
        </div>
      </> : <Action onClick={() => setConfirming(true)}>Release Apex</Action>)}
  </details>
}
