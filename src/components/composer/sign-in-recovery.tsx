import { finLogin, finLoginName } from "@mako/host/contracts/fin-tuning"
import { switchThreadAccount } from "@/state/account-room"
import { usePreferenceScope } from "@/state/preference"
import { limitApproval, useAccountRouting } from "@/state/fin-defaults"
import { useEffect } from "react"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { SignInWays } from "./sign-in-ways"
import { harnessLabel } from "@/components/rail/harness-meta"
import { accountIdentity } from "@/lib/account-identity"
import { accountHealth } from "@/lib/account-health"
import { accounts, usageKey, useAccounts } from "@/state/accounts"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { signInRecovery, signInRecoveryKey, useSignInRecovery } from "@/state/sign-in-recovery"
import { shallowEqual } from "@/state/store"
import type { ComposerNotice, ComposerNoticeAction } from "@/extend/notices"
import { signInPause, type SignInPause } from "@mako/host/contracts/sign-in-hold"
import { openSettings } from "@/lib/open-settings"

/**
 * The notice above the composer while this session's work is paused because
 * its account signed out. It says what is waiting, offers the way back in
 * (Mako's own sign-in for an account it keeps, the CLI's login command for
 * the terminal's), and turns into Resume once the account is signed in
 * again or another one is chosen. A verified Settings sign-in resumes its
 * held account cohort automatically; legacy and terminal-only recovery keeps
 * the explicit Resume. The draft, transcript and scroll are left alone.
 *
 * A notice producer (`registerNotice`).
 */
export function useSignInRecoveryNotice(): ComposerNotice | null {
  const live = useAcp((state) => {
    const current = activeLiveAcp(state)
    return current ? { id: current.key, harness: current.harness, requests: current.requests, local: !current.elsewhere && !current.copy, model: current.session.settings?.model } : null
  }, shallowEqual)
  const pause = live?.requests ? signInPause(live.requests) : undefined
  const id = live?.id
  const at = pause?.hold.at
  const harness = pause?.hold.harness
  const name = pause?.hold.account
  const account = useAccounts((state) => state.accounts.find((item) => item.harness === harness && item.name === name))
  const selected = useAccounts((state) => state.accounts.find((item) => item.harness === harness && item.active && !item.missing))
  const provider = useAccounts((state) => state.providers.find((item) => item.provider === harness))
  const loadedAt = useAccounts((state) => state.loadedAt)
  const signingIn = useAccounts((state) => state.signIn?.harness === harness && state.signIn?.renew === name)
  const entry = useSignInRecovery((state) => (id && at !== undefined ? state.entries[signInRecoveryKey(id, at)] : undefined))

  const scope = usePreferenceScope()
  const routing = useAccountRouting(state => state.scope === scope ? state.enabled : scope.localScope === "local")
  const replacementState = useAccounts(state => pause ? { listed: state.accounts, usage: state.usage, cooldowns: state.cooldowns } : null, shallowEqual)
  const paused = pause !== undefined
  useEffect(() => {
    if (paused && scope.localScope && scope.localScope !== "local") void limitApproval(scope).catch(() => undefined)
  }, [paused, scope])
  useEffect(() => {
    if (paused) accounts.load()
  }, [paused])
  // A sign-in finishes elsewhere — the terminal, the browser, Settings — so
  // the notice looks again whenever Mako comes back into view or the logins change.
  useEffect(() => {
    if (id && at !== undefined) void signInRecovery.check(id, at)
  }, [id, at, loadedAt])
  useEffect(() => {
    if (!id || at === undefined) return
    const again = () => {
      if (document.visibilityState === "visible") void signInRecovery.check(id, at)
    }
    window.addEventListener("focus", again)
    document.addEventListener("visibilitychange", again)
    return () => {
      window.removeEventListener("focus", again)
      document.removeEventListener("visibilitychange", again)
    }
  }, [id, at])

  if (!live || !pause || !id || at === undefined || !harness || !name) return null
  const reading = pause.hold.ready && entry?.reading !== "resuming" ? "ready" : entry?.reading ?? "checking"
  const stillOut = !pause.hold.ready && entry?.stillOut === true
  const label = provider?.label ?? harnessLabel(harness)
  const who = account ? accountIdentity(account) : name === "default" ? "your terminal’s login" : "the previous account"
  const keptByMako = account?.source === "mako" && provider?.nativeLogin === true
  const automatic = keptByMako && (pause.hold.verification !== undefined || pause.hold.ready !== undefined) && !live.requests?.some(request => request.signIn && request.pause === "stop")
  const resume = (anyway: boolean) => void signInRecovery.resume(id, at, anyway)
  const lost = !account || account.missing || account.signedOut || account.removing
  const ready = (reading === "ready" && !lost) || pause.hold.ready !== undefined
  const switched = !automatic && ready && selected && selected.name !== name ? accountIdentity(selected) : undefined
  const detail = automatic
    ? [pause.cut?.outcome === "review" ? reviewWords(label) : "", ready ? "Held work resumes automatically as execution places become available." : "Sign in once in Settings. Mako then continues held turns and sends their queued messages automatically."].filter(Boolean).join(" ")
    : describe(pause, label, ready)
  const actions: ComposerNoticeAction[] = []
  const model = live.requests?.find(row => row.signIn && row.tuning?.model)?.tuning?.model ?? live.model
  if (routing && replacementState && live.local && !ready && model && reading !== "resuming" && provider?.mode === "selectable" &&
      pause.cut?.outcome !== "review" && !live.requests?.some(row => row.pause === "stop" || row.editing)) {
    const peers = replacementState.listed.filter(row => row.harness === harness)
    const replacement = peers.find(row => {
      const login = finLogin(row)
      const key = usageKey(harness, row.name)
      const health = accountHealth({ account: row, usage: replacementState.usage[key], cooldowns: replacementState.cooldowns[key], now: Math.max(loadedAt ?? 0, at) })
      return row.name !== name && (health.kind === "connected" || health.kind === "near") && row.source !== "model-provider" &&
        !!login && finLoginName(peers, login) === row.name
    })
    if (replacement) {
      const login = finLogin(replacement)!
      actions.push({ label: "Continue on " + accountIdentity(replacement), primary: true,
        onClick: () => void switchThreadAccount(id, replacement.name, { hold: pause.hold.id, at, harness, model, login }) })
    }
  }
  if (ready || reading === "resuming")
    actions.push({ label: automatic || reading === "resuming" ? "Resuming…" : "Resume", primary: true, disabled: automatic || reading === "resuming", onClick: () => resume(false) })
  else if (keptByMako && !account.missing && !account.removing)
    actions.push({
      label: signingIn ? "Signing in…" : "Sign in again",
      primary: !actions.length,
      disabled: signingIn,
      onClick: () => {
        void accounts.signIn(harness, name)
        openSettings("agents")
      },
    })
  return {
    id: `sign-in-recovery:${id}:${at}`,
    tone: ready ? "info" : "caution",
    priority: 0,
    icon: <HarnessIcon harness={harness} />,
    title: ready ? switched ? `${label} now runs as ${switched}` : `${label} is signed in again` : !account || account.missing ? `${label} signed out` : `${label} signed out of ${who}`,
    description: stillOut ? `Still signed out. ${detail}` : detail,
    detail: !ready && reading !== "resuming" ? (
      <SignInWays loginCommand={!keptByMako ? provider?.loginCommand : undefined} onResumeAnyway={() => resume(true)} />
    ) : undefined,
    actions,
    data: { "data-sign-in-recovery": reading },
  }
}

function describe(pause: SignInPause, label: string, ready: boolean): string {
  const waiting = pause.waiting.length
  const messages = waiting === 1 ? "1 message" : `${waiting} messages`
  const review = reviewWords(label)
  if (ready) {
    if (pause.cut?.outcome === "continue")
      return waiting ? `Resume continues the turn where it stopped, then sends ${messages}.` : "Resume continues the turn where it stopped."
    if (pause.cut?.outcome === "review") return waiting ? `Resume sends ${messages}. ${review}` : review
    return `Resume sends ${messages}.`
  }
  const cut = pause.cut?.outcome === "continue"
    ? "The turn stopped partway; its work so far is kept."
    : pause.cut?.outcome === "review" ? review : ""
  const held = waiting ? `${messages} ${waiting === 1 ? "waits" : "wait"} to send.` : ""
  return [cut, held].filter(Boolean).join(" ") || "Nothing sends until you resume."
}

function reviewWords(label: string): string {
  return `Mako can’t tell whether your last message reached ${label}, so it stays below for you to review.`
}
