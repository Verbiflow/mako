import { useCallback, useEffect, useRef, useState } from "react"
import type { GitHubCloudAccount, GitHubConnectAnswer, GitHubDisconnect, GitHubDevicePoll, GitHubDeviceStart } from "@mako/host/contracts/github-sign-in"
import { errorMessage } from "@mako/host/contracts/error-message"
import { localWords } from "@mako/protocol/computer-words"
import { getMako } from "@/lib/bridge"

/**
 * Connect GitHub for the cloud, the same on the desktop, in a browser and on a phone: Mako's GitHub App gives a cloud
 * machine a private repository only for a GitHub user who can read it, so the account must know who the person is on
 * GitHub. Through the App's device flow the person enters a short code on GitHub's own page; on a Mac whose `gh` is
 * signed in already, that sign-in says it at once (`connectHere`). Either way the account keeps only who they are.
 */
export interface GitHubCloud {
  read(): Promise<GitHubCloudAccount | null>
  startDevice(): Promise<GitHubDeviceStart>
  pollDevice(flow: string): Promise<GitHubDevicePoll>
  cancelDevice(flow: string): Promise<void>
  /** A desktop's own `gh` sign-in, checked once by the account; absent where there's none to lend (a browser). */
  connectHere?(): Promise<GitHubConnectAnswer>
  openUrl(url: string): void
}

/** The desktop's: through this Mac's host, signed in to the account. */
export const desktopGitHubDevices: GitHubCloud = {
  read: () => getMako().githubAccount(),
  startDevice: () => getMako().githubDeviceStart(),
  pollDevice: (flow) => getMako().githubDevicePoll(flow),
  cancelDevice: (flow) => getMako().githubDeviceCancel(flow),
  openUrl: (url) => void getMako().openUrl(url),
}

export async function disconnectGitHub(expected: GitHubDisconnect) {
  return getMako().githubDisconnect(expected)
}

/** Only a cloud account can choose the local CLI shortcut. Device sync uses GitHub's approval page. */
export const desktopGitHubCloud: GitHubCloud = {
  ...desktopGitHubDevices,
  connectHere: () => getMako().githubConnect(),
}

export type ConnectStep =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "code"; flow: string; userCode: string; verificationUri: string; opened: boolean }
  | { kind: "connected"; login: string | null }
  | { kind: "failed"; message: string }

/** A refusal in the account's or GitHub's own words, without the bridge's wrapping. */
const said = (message: string) => message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")

const ENDED = {
  expired: "The code ran out before GitHub was told. Connect GitHub again for a new one.",
  denied: "GitHub said Mako wasn't let in. Connect GitHub again to try once more.",
  gone: "That code isn't waiting any more. Connect GitHub again for a new one.",
} as const satisfies Record<"expired" | "denied" | "gone", string>

/**
 * One Connect GitHub: a Mac's own `gh` sign-in first where it has one, else the App's device flow, asked how it stands
 * as often as the account says and no more. `connected` is called once it's linked.
 */
export function useConnectGitHub(client: GitHubCloud, connected?: (github: GitHubCloudAccount | null) => void) {
  const [step, setStep] = useState<ConnectStep>({ kind: "idle" })
  const run = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<string | undefined>(undefined)
  const done = useRef(connected)
  useEffect(() => {
    done.current = connected
  }, [connected])
  const stop = useCallback(() => {
    run.current++
    clearTimeout(timer.current)
    const flow = pending.current
    pending.current = undefined
    if (flow) void client.cancelDevice(flow).catch(() => undefined)
  }, [client])
  useEffect(() => stop, [stop])

  const connect = useCallback(async () => {
    const mine = ++run.current
    const finish = (github: GitHubCloudAccount | null) => {
      setStep({ kind: "connected", login: github?.login ?? null })
      done.current?.(github)
    }
    setStep({ kind: "starting" })
    let start: GitHubDeviceStart
    try {
      if (client.connectHere) {
        const here = await client.connectHere().catch(() => undefined)
        if (mine !== run.current) return
        if (here?.connected) return finish(here.github)
      }
      start = await client.startDevice()
    } catch (failure) {
      if (mine === run.current) setStep({ kind: "failed", message: said(errorMessage({ error: failure })) })
      return
    }
    if (mine !== run.current) {
      void client.cancelDevice(start.flow).catch(() => undefined)
      return
    }
    pending.current = start.flow
    setStep({ kind: "code", flow: start.flow, userCode: start.userCode, verificationUri: start.verificationUri, opened: false })
    // Asked as often as the account says, and no more: it asks GitHub at most as often as GitHub said.
    for (let waitMs = start.intervalMs; ; ) {
      await new Promise((resolve) => {
        timer.current = setTimeout(resolve, waitMs)
      })
      if (mine !== run.current) return
      const answer = Date.now() >= start.expiresAt
        ? { state: "expired" as const }
        : await client.pollDevice(start.flow).catch(() => undefined)
      if (mine !== run.current) return
      if (answer && answer.state !== "pending") pending.current = undefined
      // The network or the account didn't answer: asked again a little later, the code still stands.
      if (!answer) waitMs = Math.max(waitMs, 5_000)
      else if (answer.state === "pending") waitMs = Math.max(answer.retryInMs, 1_000)
      else if (answer.state === "linked") return finish(answer.github)
      else return setStep({ kind: "failed", message: answer.state === "failed" ? answer.said : localWords(ENDED[answer.state]) })
    }
  }, [client])
  /** Copies the code and opens GitHub's page for it, where the person pastes it. */
  const copyAndOpen = useCallback(async () => {
    if (step.kind !== "code") return
    const mine = run.current
    await navigator.clipboard?.writeText(step.userCode).catch(() => undefined)
    if (mine !== run.current || pending.current !== step.flow) return
    client.openUrl(step.verificationUri)
    setStep({ ...step, opened: true })
  }, [client, step])

  const cancel = useCallback(() => {
    stop()
    setStep({ kind: "idle" })
  }, [stop])

  return { step, connect, copyAndOpen, cancel }
}
