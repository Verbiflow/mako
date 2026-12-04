import { useEffect, useState } from "react"
import { GitPullRequestIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { appInstallFor } from "@/state/cloud-github"
import { desktop } from "@/state/desktop"
import { cloudGitHubWords } from "@mako/host/contracts/git-actions"
import { GITHUB_PERSON_SETTINGS } from "@mako/host/contracts/github-person"

/**
 * A cloud Thread whose machine can't reach GitHub: the account has neither Mako's GitHub App on its repository nor the
 * person's sign-in for cloud pull requests. Both are fixed from here: Give access opens the App's install page for the
 * repository (when the account says installing it is what's missing), and Use your GitHub sign-in opens Settings ›
 * Git, where pull requests go as the person. Never `gh auth login`, which no one runs on a machine they don't sit at.
 */
export function CloudGitHubAccess({ repo }: { repo?: string }) {
  const [install, setInstall] = useState<string>()
  useEffect(() => {
    if (!repo) return
    let live = true
    void appInstallFor(repo).then((found) => {
      if (live) setInstall(found)
    })
    return () => {
      live = false
    }
  }, [repo])
  // The title says what's missing; the two actions are what fixes it, so the detail's sentence isn't said twice.
  const { title } = cloudGitHubWords(repo)
  return (
    <div data-cloud-github-access className="flex shrink-0 items-start gap-2 px-3 py-2.5">
      <GitPullRequestIcon className="mt-px size-3.5 shrink-0 text-faint" />
      <div className="min-w-0 flex-1 text-label leading-snug">
        <span className="block text-muted-foreground">{title}</span>
        <div className="mt-1 -ml-1.5 flex flex-wrap gap-1">
          {install ? (
            <Action tone="ghost" size="xs" onClick={() => void desktop.openUrl(install)}>
              Give access
            </Action>
          ) : null}
          <Action tone="ghost" size="xs" onClick={() => window.dispatchEvent(new CustomEvent("mako:settings", { detail: GITHUB_PERSON_SETTINGS }))}>
            Use your GitHub sign-in
          </Action>
        </div>
      </div>
    </div>
  )
}
