import { useEffect, useState } from "react"
import { Action, ListCard, SettingRow } from "@/components/ui/kit"
import { ConnectGitHub } from "@/components/github/connect-github"
import type { GitHubCloudAccount, GitHubDisconnect } from "@mako/host/contracts/github-sign-in"
import { disconnectGitHub, type GitHubCloud } from "@/state/github-cloud"
import { localWords } from "@mako/protocol/computer-words"

type Desktop = Pick<GitHubDisconnect, "account" | "device" | "createdAt">
type Phase = { kind: "loading" } | { kind: "ready"; github: GitHubCloudAccount | null } | { kind: "failed" }

/**
 * Settings › Projects & Git › GitHub for cloud Threads: who Mako knows the person as on GitHub, which Mako's GitHub App checks a
 * private repository against before a cloud machine gets it. From their sign-in with GitHub, or Connect GitHub; with
 * none, Connect GitHub is the one thing here. The desktop's, a laptop browser's and a phone's alike.
 */
export function GitHubForCloud({ client, touch, desktop }: { client: GitHubCloud; touch?: boolean; desktop?: Desktop }) {
  const [removal, setRemoval] = useState<"idle" | "confirm" | "saving" | "refresh" | "unavailable">("idle")
  const [phase, setPhase] = useState<Phase>({ kind: "loading" })
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    void client.read().then(
      (github) => live && setPhase({ kind: "ready", github }),
      () => live && setPhase({ kind: "failed" }),
    )
    return () => {
      live = false
    }
  }, [client, attempt])
  const github = phase.kind === "ready" ? phase.github : null
  const linked = desktop && github?.source === "linked" && github.linkedAt
    ? { ...desktop, id: github.id, linkedAt: github.linkedAt } : undefined
  const unavailable = desktop && phase.kind === "failed"
  const confirming = removal === "confirm" || removal === "saving"
  const refresh = () => {
    setRemoval("idle")
    setPhase({ kind: "loading" })
    retry(attempt + 1)
  }
  const disconnect = async () => {
    if (!linked || removal !== "confirm") return
    setRemoval("saving")
    const result = await disconnectGitHub(linked).catch(() => undefined)
    if (result === "disconnected") refresh()
    else setRemoval(result === "unavailable" ? "unavailable" : "refresh")
  }
  const description =
    phase.kind === "loading"
      ? localWords("Reading what your account says…")
      : phase.kind === "failed"
        ? desktop
          ? localWords("Check your connection and make sure this desktop is paired, then try again.")
          : localWords("Mako Cloud didn't answer. Connect GitHub still works.")
        : desktop
          ? localWords("Trusted desktops can read the repositories you choose to sync. This won’t allow pushes or sign in the GitHub CLI.")
          : github
            ? localWords(`Cloud Threads get your private repositories as @${github.login ?? github.id} can read them, ${github.source === "sign-in" ? "from your sign-in with GitHub" : "connected with GitHub"}. Mako keeps no token of yours for it.`)
            : localWords("Mako's GitHub App gives a cloud Thread a private repository only once Mako knows your GitHub account. Connect it once; Mako keeps who you are, never a token.")
  const notice = confirming
    ? "Disconnect GitHub from this Mako account on all devices? Your Mako sign-in, local copies and GitHub CLI stay unchanged."
    : removal === "refresh"
      ? "Refresh to check which GitHub account is connected before trying again."
      : removal === "unavailable"
        ? "Disconnecting requires a paired desktop and a service that supports it."
        : description
  return (
    <section id="github-for-cloud" className="flex scroll-mt-9 flex-col gap-3" data-github-for-cloud={phase.kind === "ready" ? (github ? github.source : "none") : phase.kind}>
      <h3 className="text-ui font-medium">{localWords(desktop ? "GitHub for project sync" : "GitHub for cloud Threads")}</h3>
      <ListCard>
        <SettingRow title={github ? localWords(`@${github.login ?? github.id}`) : unavailable ? localWords("GitHub unavailable") : localWords("Not connected")} description={notice}>
          {unavailable || removal === "refresh" || removal === "unavailable" ? (
            <Action size="xs" onClick={refresh}>Refresh</Action>
          ) : confirming ? (
            <>
              <Action size="xs" tone="ghost" disabled={removal === "saving"} onClick={() => setRemoval("idle")}>Cancel</Action>
              <Action size="xs" tone="solid" disabled={removal === "saving"} onClick={() => void disconnect()}>Disconnect everywhere</Action>
            </>
          ) : linked ? (
            <Action size="xs" onClick={() => setRemoval("confirm")}>Disconnect</Action>
          ) : phase.kind !== "loading" && !github ? <ConnectGitHub client={client} touch={touch} connected={(linked) => setPhase({ kind: "ready", github: linked })} /> : null}
        </SettingRow>
      </ListCard>
    </section>
  )
}
