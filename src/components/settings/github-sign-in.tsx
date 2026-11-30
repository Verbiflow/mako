import { useEffect, useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { toast } from "sonner"
import { Action, ListCard, SettingRow } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { github, useGitHub } from "@/state/github"
import { githubConnect } from "@/state/github-connect"
import { desktopGitHubTokens, useGitHubToken } from "@/state/github-token"
import { localWords } from "@mako/protocol/computer-words"

type Step = { kind: "idle" } | { kind: "installing" } | { kind: "starting" } | { kind: "code"; code: string; url: string; copied: boolean } | { kind: "failed"; reason: string }

/**
 * GitHub on this Mac: who `gh` is signed in as, or one button that signs it in. Mako runs gh's own device sign-in, shows
 * its code, and opens GitHub's page; once GitHub confirms, pull requests, pushes and clones use that sign-in. Mako keeps
 * no token of its own.
 */
export function GitHubOnThisMac() {
  const status = useGitHub((state) => state.status)
  const [step, setStep] = useState<Step>({ kind: "idle" })
  const signedIn = status?.authenticated === true
  // The token the person gave their account for pull requests: a new Mac's gh signs in with it, nothing to enter.
  const account = useGitHubToken(desktopGitHubTokens).phase
  const accountLogin = account.kind === "ready" ? account.listing?.login : undefined
  useEffect(() => void github.ensureStatus(), [])
  const start = async () => {
    setStep({ kind: "starting" })
    try {
      const { code, url } = await githubConnect.startSignIn()
      await navigator.clipboard.writeText(code).catch(() => undefined)
      setStep({ kind: "code", code, url, copied: true })
      await githubConnect.openPage(url)
      const end = await githubConnect.signInFinished()
      if (end.signedIn) {
        setStep({ kind: "idle" })
        await github.reloadStatus()
        toast.success(localWords("GitHub is connected on this Mac"))
      } else setStep({ kind: "failed", reason: end.reason })
    } catch (error) {
      setStep({ kind: "failed", reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const install = async () => {
    setStep({ kind: "installing" })
    try {
      await githubConnect.installCli()
      setStep({ kind: "idle" })
    } catch (error) {
      setStep({ kind: "failed", reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const fromAccount = async () => {
    setStep({ kind: "starting" })
    try {
      const end = await githubConnect.signInFromAccount()
      if (end.signedIn) {
        setStep({ kind: "idle" })
        toast.success(localWords("GitHub is connected on this Mac"))
      } else setStep({ kind: "failed", reason: end.reason })
    } catch (error) {
      setStep({ kind: "failed", reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const cancel = async () => {
    await githubConnect.cancelSignIn().catch(() => undefined)
    setStep({ kind: "idle" })
  }
  const description = signedIn
    ? localWords(`Signed in as @${status.login ?? "you"}. Pull requests, pushes and clones on this Mac use it.`)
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
                tone="outline"
                aria-label={localWords("Copy the code")}
                onClick={() => void navigator.clipboard.writeText(step.code).then(() => setStep({ ...step, copied: true }))}
              >
                {step.copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              </Action>
              <Action size="xs" tone="outline" onClick={() => void githubConnect.openPage(step.url)}>
                Open GitHub
              </Action>
              <Spinner className="size-3.5 text-faint" />
              <Action size="xs" tone="outline" onClick={() => void cancel()}>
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
              <Action size="xs" tone={accountLogin ? "outline" : "solid"} disabled={step.kind === "starting"} onClick={() => void start()}>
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
