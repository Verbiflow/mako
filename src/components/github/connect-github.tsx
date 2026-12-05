import { CheckIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import type { GitHubCloudAccount } from "@mako/host/contracts/github-sign-in"
import { useConnectGitHub, type GitHubCloud } from "@/state/github-cloud"
import { localWords } from "@mako/protocol/computer-words"

/** Where GitHub's device page is, as its button names it: the page itself, not "GitHub". */
const pageName = (url: string) => url.replace(/^https:\/\//, "")

/**
 * Connect GitHub, the one action that fixes "Mako doesn't know your GitHub account": pressed, a Mac's own `gh` sign-in
 * says who the person is at once; otherwise the code to enter on GitHub, with Copy and open, while Mako waits for
 * GitHub to say it's done. The same on the desk, in a browser and on a phone (`touch` sizes it for a finger).
 */
export function ConnectGitHub({ client, connected, touch, quiet }: { client: GitHubCloud; connected?: (github: GitHubCloudAccount | null) => void; touch?: boolean; quiet?: boolean }) {
  const { step, connect, copyAndOpen, cancel } = useConnectGitHub(client, connected)
  const size = touch ? "sm" : "xs"
  const tone = quiet ? "ghost" : "solid"
  if (step.kind === "connected")
    return (
      <span data-connect-github="connected" className="flex items-center gap-1 text-label text-muted-foreground">
        <CheckIcon className="size-3" />
        {step.login ? localWords(`Connected as @${step.login}`) : localWords("Connected")}
      </span>
    )
  if (step.kind === "code")
    return (
      <span data-connect-github="code" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-label text-muted-foreground">
        <span className="shrink-0">{localWords("Enter")}</span>
        <code data-connect-github-code className="shrink-0 font-mono tracking-wider text-foreground">
          {step.userCode}
        </code>
        <Action size={size} tone={step.opened ? "tonal" : tone} onClick={() => void copyAndOpen()}>
          {localWords(`Copy and open ${pageName(step.verificationUri)}`)}
        </Action>
        <Spinner className="size-3 shrink-0 text-faint" aria-label={localWords("Waiting for GitHub")} />
        <Action size={size} tone="ghost" onClick={cancel}>
          Cancel
        </Action>
      </span>
    )
  return (
    <span data-connect-github={step.kind} className="flex min-w-0 items-center gap-1.5">
      {step.kind === "failed" ? (
        <span className="min-w-0 truncate text-label text-muted-foreground" title={step.message}>
          {step.message}
        </span>
      ) : null}
      <Action size={size} tone={tone} disabled={step.kind === "starting"} onClick={() => void connect()}>
        {step.kind === "starting" ? <Spinner className="size-3" /> : null}
        {step.kind === "failed" ? localWords("Try again") : localWords("Connect GitHub")}
      </Action>
    </span>
  )
}
