import { useEffect, useState } from "react"
import { GitPullRequestIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { ConnectGitHub } from "@/components/github/connect-github"
import { cloudAccessFor, type CloudRepositoryAccess } from "@/state/cloud-github"
import { desktopGitHubCloud } from "@/state/github-cloud"
import { desktop } from "@/state/desktop"
import { cloudGitHubWords } from "@mako/host/contracts/git-actions"
import { GITHUB_PERSON_SETTINGS } from "@mako/host/contracts/github-person"
import { localWords } from "@mako/protocol/computer-words"
import { openSettings } from "@/lib/open-settings"

/**
 * A cloud Thread whose machine can't reach GitHub, with what fixes what the account says is missing: Connect GitHub
 * alone when Mako doesn't know the person's GitHub account (Mako's GitHub App gives a repository only to a GitHub user
 * who can read it); otherwise Give access, the App's install page, where the App isn't on the repository, and Use your
 * GitHub sign-in, Settings › Projects & Git, where pull requests go as the person. Never `gh auth login`, which no one runs on a
 * machine they don't sit at.
 */
export function CloudGitHubAccess({ repo }: { repo?: string }) {
  const [access, setAccess] = useState<CloudRepositoryAccess>()
  useEffect(() => {
    if (!repo) return
    let live = true
    void cloudAccessFor(repo).then((found) => {
      if (live) setAccess(found)
    })
    return () => {
      live = false
    }
  }, [repo])
  const unknown = access?.state === "no-github"
  const install = access?.install
  // The title says what's missing; the action is what fixes it, so the detail's sentence isn't said twice.
  const { title } = cloudGitHubWords(repo)
  return (
    <div data-cloud-github-access={unknown ? "no-github" : (access?.state ?? "unread")} className="flex shrink-0 items-start gap-2 px-3 py-2.5">
      <GitPullRequestIcon className="mt-px size-3.5 shrink-0 text-faint" />
      <div className="min-w-0 flex-1 text-label leading-snug">
        <span className="block text-muted-foreground">
          {unknown ? localWords(`Mako doesn't know your GitHub account, so this cloud machine can't reach ${repo ?? "this repository"}. Connected, the machine has it within a minute.`) : title}
        </span>
        <div className="mt-1 -ml-1.5 flex flex-wrap gap-1">
          {unknown ? (
            <ConnectGitHub client={desktopGitHubCloud} quiet />
          ) : (
            <>
              {install ? (
                <Action tone="ghost" size="xs" onClick={() => void desktop.openUrl(install)}>
                  Give access
                </Action>
              ) : null}
              <Action tone="ghost" size="xs" onClick={() => openSettings(GITHUB_PERSON_SETTINGS)}>
                Use your GitHub sign-in
              </Action>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
