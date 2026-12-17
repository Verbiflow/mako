import type { ProjectPreview } from "@mako/host/contracts/synced-project"
import { useState } from "react"
import { FolderOpenIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { useCloudAccount } from "@/state/cloud-account"
import { actions } from "@/state/session"
import type { ProjectDevice } from "@/state/synced-project"

/** Only opened by the person. A preview grants no permission to copy the project. */
export function ProjectCheckout({ choice }: { choice?: ProjectDevice | undefined }) {
  const [busy, setBusy] = useState(false)
  const [preview, review] = useState<ProjectPreview>()
  const [problem, explain] = useState("")
  const account = useCloudAccount(state => state.account?.state)
  const here = async () => {
    if (!choice || busy) return
    setBusy(true)
    explain("")
    try {
      const next = await actions.projectHere(choice, preview)
      if (next) review(next)
    } catch {
      review(undefined)
      explain(preview ? "Couldn’t open all repositories. Check Git access and disk space, or choose a local folder." :
        "Couldn’t verify this project’s GitHub repositories. Start on its device or choose a local folder.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="border-t p-2 text-ui">
      {choice && !preview && <Action disabled={busy} onClick={() => void here()}>Start here…</Action>}
      {!preview && <Action disabled={busy} onClick={() => void actions.startHere()}><FolderOpenIcon />Choose a local folder…</Action>}
      {problem && <p role="alert" className="mt-3 text-ui">{problem}</p>}
      {choice && preview && account?.status === "signed-in" && preview.device === account.device.id && (
        <div className="mt-4 space-y-3 text-ui">
          <p>Use a matching checkout on {account.device.name} or clone the pushed version with local Git. Work in progress stays on {choice.name}.</p>
          <ul className="max-h-44 overflow-auto break-all text-label">
            {preview.repositories.map(({ remote, path }) => <li key={path}>{path && <span className="text-muted-foreground">{path} · </span>}{remote}</li>)}
          </ul>
          {preview.github && <p>If local Git needs access, Mako can try your linked GitHub account for read-only access to these repositories.</p>}
          <div className="flex justify-end gap-2">
            <Action disabled={busy} onClick={() => review(undefined)}>Back</Action>
            <Action disabled={busy} tone="solid" onClick={() => void here()}>{busy ? "Opening…" : "Open here"}</Action>
          </div>
        </div>
      )}
    </div>
  )
}
