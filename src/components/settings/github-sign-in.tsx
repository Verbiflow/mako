import { CheckIcon, CopyIcon } from "lucide-react"
import { Action, ListCard, SettingRow } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { githubConnect } from "@/state/github-connect"
import { localWords } from "@mako/protocol/computer-words"
import { useGitHubSignIn } from "./use-github-sign-in"

/**
 * GitHub on this Mac: who `gh` is signed in as, or one button that signs it in (`useGitHubSignIn`).
 */
export function GitHubOnThisMac() {
  const { status, step, signedIn, accountLogin, start, install, fromAccount, cancel, copied } = useGitHubSignIn()
  const description = signedIn
    ? localWords(`Signed in as @${status?.login ?? "you"}. Pull requests, pushes and clones on this Mac use it.`)
    : step.kind === "failed"
      ? step.reason
      : status?.installed === false
        ? step.kind === "installing"
          ? localWords("Installing the GitHub CLI…")
          : localWords("Mako uses the GitHub CLI's sign-in. Install it here, then sign in.")
        : step.kind === "code"
          ? localWords("Enter this code on the GitHub page that opened. It's copied already.")
          : accountLogin
            ? localWords(`Your account has GitHub as @${accountLogin}: use it here, or sign in as someone else.`)
            : localWords("Sign in once and Mako opens pull requests, pushes and clones as you.")
  return (
    <section className="flex flex-col gap-3" data-github-on-this-mac>
      <h3 className="text-ui font-medium">{localWords("GitHub on this Mac")}</h3>
      <ListCard>
        <SettingRow title={signedIn ? "Connected" : "Not connected"} description={description}>
          {signedIn ? null : status?.installed === false ? (
            <Action size="xs" tone="solid" disabled={step.kind === "installing"} onClick={() => void install()}>
              {step.kind === "installing" ? <Spinner className="size-3" /> : null}
              {step.kind === "installing" ? "Installing…" : step.kind === "failed" ? "Try again" : "Install GitHub CLI"}
            </Action>
          ) : step.kind === "code" ? (
            <div className="flex items-center gap-2">
              <code className="font-mono text-ui tracking-wider">{step.code}</code>
              <Action
                size="xs"
                tone="tonal"
                aria-label={localWords("Copy the code")}
                onClick={() => copied(step.code)}
              >
                {step.copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              </Action>
              <Action size="xs" tone="tonal" onClick={() => void githubConnect.openPage(step.url)}>
                Open GitHub
              </Action>
              <Spinner className="size-3.5 text-faint" />
              <Action size="xs" tone="tonal" onClick={() => void cancel()}>
                Cancel
              </Action>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {accountLogin ? (
                <Action size="xs" tone="solid" disabled={step.kind === "starting"} onClick={() => void fromAccount()}>
                  {step.kind === "starting" ? <Spinner className="size-3" /> : null}
                  {`Use @${accountLogin}`}
                </Action>
              ) : null}
              <Action size="xs" tone={accountLogin ? "tonal" : "solid"} disabled={step.kind === "starting"} onClick={() => void start()}>
                {step.kind === "starting" && !accountLogin ? <Spinner className="size-3" /> : null}
                {step.kind === "failed" ? "Try again" : "Sign in to GitHub"}
              </Action>
            </div>
          )}
        </SettingRow>
      </ListCard>
    </section>
  )
}
