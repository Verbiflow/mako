import { useEffect, useState } from "react"
import { toast } from "sonner"
import { github, useGitHub } from "@/state/github"
import { githubConnect } from "@/state/github-connect"
import { desktopGitHubTokens, useGitHubToken } from "@/state/github-token"
import { localWords } from "@mako/protocol/computer-words"

export type Step = { kind: "idle" } | { kind: "installing" } | { kind: "starting" } | { kind: "code"; code: string; url: string; copied: boolean } | { kind: "failed"; reason: string }

/**
 * Signing `gh` in on this Mac, as GitHub on this Mac and the Accounts page's GitHub tile both run it: Mako runs gh's own
 * device sign-in, shows its code (copied already) and opens GitHub's page; once GitHub confirms, pull requests, pushes
 * and clones use that sign-in. Mako keeps no token of its own.
 */
export function useGitHubSignIn() {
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
  const copied = (code: string) => void navigator.clipboard.writeText(code).then(() => setStep((now) => (now.kind === "code" ? { ...now, copied: true } : now)))
  return { status, step, signedIn, accountLogin, start, install, fromAccount, cancel, copied }
}

