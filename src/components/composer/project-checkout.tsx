import { claimOpen } from "@/state/screen-origin"
import { peerReadRefusal } from "@mako/host/contracts/host-connection"
import { hostWords } from "@/lib/mend"
import { PROJECT_GITHUB_VERIFICATION_REQUIRED, PROJECT_PATH_TOO_LONG, PROJECT_SIGNER_UNLISTED, PROJECT_SPACE_NEEDED, type ProjectPreview } from "@mako/host/contracts/synced-project"
import { openSettings } from "@/lib/open-settings"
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
    // Placing the project here waits on the host: the Thread it opens is the person's while they opened nothing since.
    const by = claimOpen()
    setBusy(true)
    explain("")
    try {
      const next = await actions.projectHere(by, choice, preview)
      if (next) review(next)
    } catch (error) {
      review(undefined)
      const words = hostWords(error)
      const refusal = peerReadRefusal(words)
      const local = [PROJECT_PATH_TOO_LONG, PROJECT_SPACE_NEEDED].find(message => words.endsWith(message))
      if (preview?.github && (words === PROJECT_SIGNER_UNLISTED || words === PROJECT_GITHUB_VERIFICATION_REQUIRED)) explain(words)
      else if (local) explain(local)
      else if (refusal === "sharing") explain(`Check that this Thread is shared on ${choice.name}, then reopen the project.`)
      else if (refusal === "placement") explain("Reopen the project to check which device runs this Thread.")
      else explain(preview ? "Couldn’t open all repositories. Check Git access or choose a local folder." :
        `Couldn’t verify this project on ${choice.name}. Check the connection and each repository’s GitHub origin.`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="border-t p-2 text-ui">
      {choice && !preview && <Action disabled={busy} onClick={() => void here()}>Start here…</Action>}
      {!preview && <Action disabled={busy} onClick={() => void actions.startHere(claimOpen())}><FolderOpenIcon />Choose a local folder…</Action>}
      {problem === PROJECT_SIGNER_UNLISTED || problem === PROJECT_GITHUB_VERIFICATION_REQUIRED ? (
        <div className="mt-3 space-y-2">
          <p role="alert">{problem === PROJECT_GITHUB_VERIFICATION_REQUIRED
            ? "To open this project, sign in to Mako with GitHub on this computer or pair it with a trusted device."
            : "Pair this computer with a trusted device to open this private project."}</p>
          <Action size="xs" onClick={() => openSettings("account#trusted-devices")}>Review trusted devices</Action>
        </div>
      ) : problem && <p role="alert" className="mt-3 text-ui">{problem}</p>}
      {choice && preview && account?.status === "signed-in" && preview.device === account.device.id && (
        <div className="mt-4 space-y-3 text-ui">
          <p>Use the existing checkout on {account.device.name} as it is, or clone the default branch if none matches. This starts a new Thread. Unpushed commits and edits stay on {choice.name}.</p>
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
