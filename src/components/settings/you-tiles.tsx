import { useEffect } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { Action } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { Shimmer } from "@/components/ui/shimmer"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import { openSettings } from "@/lib/open-settings"
import { localWords } from "@mako/protocol/computer-words"
import { githubConnect } from "@/state/github-connect"
import { useGitHubSignIn } from "./use-github-sign-in"
import { GITHUB_SIGN_IN_LOCKED } from "@mako/host/contracts/git-actions"

/**
 * The top of Settings › Accounts: the two sign-ins that are the person's own rather than an agent's, side by side. The
 * Mako account (who this Mac is signed in as, its devices, whether the cloud is on) and GitHub on this Mac (who `gh` is,
 * which pull requests, pushes and clones use). Each tile has its one action; GitHub's code shows in its tile while
 * GitHub's page is open. A build with no cloud to sign in to shows GitHub alone.
 */
export function YouTiles() {
  const account = useCloudAccount((state) => state.account)
  useEffect(() => cloudAccount.load(), [])
  const mako = account && account.state.status !== "unavailable"
  return (
    <div id="you" className={mako ? "grid scroll-mt-4 gap-2 @[34rem]:grid-cols-2" : "grid scroll-mt-4 gap-2"} data-you-tiles>
      {mako ? <MakoTile /> : null}
      <GitHubTile />
    </div>
  )
}

function Tile({ mark, title, line, children, name }: { mark: string; title: string; line: React.ReactNode; children?: React.ReactNode; name: string }) {
  return (
    <div id={`you-${name}`} className="flex min-w-0 scroll-mt-4 items-center gap-3 bg-raised px-4 py-3" data-you-tile={name}>
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center bg-fill-selected text-label font-semibold text-foreground">
        {mark}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui text-foreground">{title}</span>
        <span className="block truncate text-label text-faint">{line}</span>
      </span>
      {children}
    </div>
  )
}

function MakoTile() {
  const account = useCloudAccount((state) => state.account)
  const devices = useCloudAccount((state) => state.devices?.list.length)
  const busy = useCloudAccount((state) => state.busy)
  const state = account?.state
  if (!state || state.status === "unavailable") return null
  if (state.status === "signed-in") {
    const person = state.account
    const cloud = person.entitlements.includes("cloud")
    const line = ["Mako account", devices ? `${devices} device${devices === 1 ? "" : "s"}` : null, cloud ? "cloud on" : null].filter(Boolean).join(" · ")
    return (
      <Tile name="mako" mark={(person.name || person.email).slice(0, 1).toUpperCase()} title={person.email} line={line}>
        <Action size="xs" onClick={() => openSettings("account")}>Manage</Action>
      </Tile>
    )
  }
  if (state.status === "signing-in")
    return (
      <Tile name="mako" mark="M" title={localWords("Waiting for your browser")} line="Mako account">
        <Action size="xs" disabled={busy === "cancel"} onClick={() => void cloudAccount.cancelSignIn()}>Cancel</Action>
      </Tile>
    )
  return (
    <Tile name="mako" mark="M" title="Not signed in" line={localWords("Mako account · this Mac, your phone and the cloud")}>
      <Action size="xs" tone="tonal" disabled={busy === "sign-in"} onClick={() => void cloudAccount.signIn()}>
        {busy === "sign-in" ? <Spinner className="size-3" /> : null}
        {state.notice ? "Sign in again" : "Sign in"}
      </Action>
    </Tile>
  )
}

function GitHubTile() {
  const { status, step, signedIn, accountLogin, start, install, fromAccount, cancel, copied } = useGitHubSignIn()
  const where = localWords("GitHub · pull requests, pushes and clones on this Mac")
  if (step.kind === "code")
    return (
      <Tile name="github" mark="gh" title={localWords("Enter the code on GitHub's page")} line="GitHub · it's copied already">
        <code className="font-mono text-ui tracking-wider text-foreground" data-github-code>{step.code}</code>
        <Action size="xs" aria-label={localWords("Copy the code")} onClick={() => copied(step.code)}>
          {step.copied ? <CheckIcon /> : <CopyIcon />}
        </Action>
        <Action size="xs" onClick={() => void githubConnect.openPage(step.url)}>Open GitHub</Action>
        <Action size="xs" onClick={() => void cancel()}>Cancel</Action>
      </Tile>
    )
  if (signedIn)
    return (
      <Tile name="github" mark="gh" title={`@${status?.login ?? "you"}`} line={where}>
        <Action size="xs" disabled={step.kind === "starting"} onClick={() => void start()}>
          {step.kind === "starting" ? <Spinner className="size-3" /> : null}
          Switch
        </Action>
      </Tile>
    )
  // Signed in, but gh can't read its token while the Keychain is locked: signing in again isn't the fix, unlocking is,
  // and Mako asks again by itself.
  if (status?.locked)
    return <Tile name="github" mark="gh" title={localWords("Signed in, locked in the Keychain")} line={<span title={GITHUB_SIGN_IN_LOCKED}>{localWords("Unlock this Mac and Mako will try again")}</span>} />
  if (status?.installed === false)
    return (
      <Tile name="github" mark="gh" title={step.kind === "installing" ? "Installing the GitHub CLI" : "Not connected"} line={step.kind === "failed" ? step.reason : where}>
        <Action size="xs" tone="tonal" disabled={step.kind === "installing"} onClick={() => void install()}>
          {step.kind === "installing" ? <Shimmer text="Installing…" /> : step.kind === "failed" ? "Try again" : "Install GitHub CLI"}
        </Action>
      </Tile>
    )
  return (
    <Tile name="github" mark="gh" title="Not connected" line={step.kind === "failed" ? step.reason : where}>
      {accountLogin ? (
        <Action size="xs" tone="tonal" disabled={step.kind === "starting"} onClick={() => void fromAccount()}>
          {`Use @${accountLogin}`}
        </Action>
      ) : null}
      <Action size="xs" tone={accountLogin ? "ghost" : "tonal"} disabled={step.kind === "starting"} onClick={() => void start()}>
        {step.kind === "starting" ? <Spinner className="size-3" /> : null}
        {step.kind === "failed" ? "Try again" : "Sign in"}
      </Action>
    </Tile>
  )
}
