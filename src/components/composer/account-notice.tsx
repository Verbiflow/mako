import { useEffect } from "react"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { accountReading, stopSwitches, waitText, type AccountReading } from "@/lib/account-switch"
import type { AccountUsage, LiveSessionState, UsageWindow } from "@/lib/types"
import { bindingWindow, LIMIT_NEAR_PERCENT, windowsAt, type AccountLimitOffer } from "@mako/host/contracts/account-usage"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { usageWindowName } from "@/lib/usage-window"
import { accounts, usageKey, useAccounts, type ProviderAccount } from "@/state/accounts"
import { acp, activeLiveAcp, useAcp } from "@/state/acp"
import { useLimitContinue, type LimitContinue } from "@/state/limit-continue"
import { useLimitBack, type LimitBack } from "@/state/limit-back"
import { loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { clockText } from "@/state/request-recovery"
import { shallowEqual } from "@/state/store"
import type { ComposerNotice, ComposerNoticeAction } from "@/extend/notices"

const NONE: ProviderAccount[] = []

/**
 * One line above the composer when this session isn't running as the account
 * selected for its harness. Accounts switch globally: a session keeps the
 * account it started with until its next message reopens it under the new
 * one, or until the work holding the old process ends, and the line says
 * which. When the agent reports a different identity than the account it was
 * launched with, it says so; nothing is sent until that's fixed. Silent when
 * they agree.
 *
 * A notice producer (`registerNotice`).
 */
export function useAccountSwitchNotice(): ComposerNotice | null {
  const live = useAcp((state) => {
    const current = activeLiveAcp(state)
    return current ? { harness: current.harness, session: current.session, requests: current.requests, canceling: current.canceling } : null
  }, shallowEqual)
  const harness = live?.harness
  const listed = useAccounts((state) => harness ? state.accounts.filter((account) => account.harness === harness) : NONE, shallowEqual)
  const label = useAccounts((state) => state.providers.find((provider) => provider.provider === harness && provider.mode === "selectable")?.label)
  useEffect(() => { if (harness) accounts.load() }, [harness])
  const reading = live && label ? accountReading(live, listed) : null
  if (!live || !label || !reading) return null
  const text = noticeText(reading, live.session, label)

  const actions: ComposerNoticeAction[] = []
  if (reading.kind === "waiting" && stopSwitches(reading.waitingFor))
    actions.push({ label: live.canceling ? "Stopping…" : "Stop and switch", primary: true, disabled: live.canceling, onClick: () => void acp.cancel() })
  if (reading.kind === "differs")
    actions.push({ label: "Settings", primary: true, onClick: () => window.dispatchEvent(new CustomEvent("mako:settings", { detail: "agents" })) })
  return {
    id: "account-switch",
    tone: reading.kind === "differs" ? "caution" : "info",
    icon: <HarnessIcon harness={live.harness} />,
    title: text.title,
    description: text.description,
    actions,
    data: { "data-account-notice": reading.kind },
  }
}

/** One automatic reset wait, with an optional action to move sooner. */
export function limitContinueNotice(offer: LimitContinue): ComposerNotice {
  return {
    id: "limit-continue",
    tone: "info",
    icon: <HarnessIcon harness={offer.harness} />,
    title: `${offer.resets ? "Sends" : "Tries again"} at ${clockText(offer.at)}`,
    actions: offer.to ? [
      { label: `Use ${offer.to} now`, primary: true, disabled: offer.busy, title: "This Thread goes on there with its whole conversation, and what waits goes with it", onClick: offer.go },
    ] : [],
    data: { "data-limit-continue": offer.to, "data-usage-limit-wait": String(offer.at) },
  }
}

/** A notice producer (`registerNotice`). */
export function useLimitContinueNotice(): ComposerNotice | null {
  const offer = useLimitContinue()
  return offer && limitContinueNotice(offer)
}

/** A Thread a limit moved, its plan reset: one line between turns with the way back (`useLimitBack`). */
export function limitBackNotice(back: LimitBack): ComposerNotice {
  return {
    id: "limit-back",
    tone: "info",
    title: `${back.label}'s limit reset`,
    actions: [{ label: `Back to ${back.label}`, primary: true, disabled: back.busy, title: "This Thread goes back with its whole conversation", onClick: back.go }],
    data: { "data-limit-back": back.label },
  }
}

/** A notice producer (`registerNotice`). */
export function useLimitBackNotice(): ComposerNotice | null {
  const back = useLimitBack()
  return back && limitBackNotice(back)
}

/** A notice's words: what holds, then what follows from it. */
interface NoticeWords {
  title: string
  description?: string
}

function noticeText(reading: AccountReading, session: LiveSessionState, label: string): NoticeWords {
  if (reading.kind === "differs") return { title: `${label} is signed in as ${reading.principal}, not ${reading.expected}`, description: "messages won’t send until that’s fixed" }
  if (reading.kind === "waiting") return { title: `Switches to ${reading.selected} when ${waitText(reading.waitingFor)}`, description: "your message is waiting" }
  const { running, selected, removing } = reading
  if (session.status === "running") return removing
    ? { title: `This turn runs as ${running}`, description: `Mako removes it when the turn ends; the next message uses ${selected}` }
    : { title: `This turn runs as ${running}`, description: `the next message switches to ${selected}` }
  if (session.backgroundTasks) return removing
    ? { title: `Background work runs as ${running}`, description: `Mako removes it when it finishes; a new message waits for it, then uses ${selected}` }
    : { title: `Background work runs as ${running}`, description: `a new message waits for it, then switches to ${selected}` }
  return { title: `This session runs as ${running}`, description: `your next message switches it to ${selected}` }
}

/**
 * One line above the composer when the account this harness runs on is near
 * its plan limit, or the harness just refused a turn on it, and another of
 * its accounts has room. The host decides (`AccountLimitOffer`); switching
 * is the person's click, since an account is money. Goes once the account
 * in use is no longer the one the offer is about, and once that account has
 * room again (its window reset, or its reading fell back under the near
 * line), so a warning with nothing to switch to never outlives its limit.
 *
 * A notice producer (`registerNotice`).
 */
export function useAccountLimitNotice(): ComposerNotice | null {
  const waiting = useAcp(state => {
    const live = activeLiveAcp(state)
    return Boolean(live && !live.copy && usageLimitWait(live.requests ?? []))
  })
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const offer = useAccounts((state) => harness ? state.limitOffers[harness] : undefined)
  const active = useAccounts((state) => harness ? state.accounts.find((account) => account.harness === harness && account.active)?.name : undefined)
  const label = useAccounts((state) => state.providers.find((provider) => provider.provider === harness)?.label)
  const busy = useAccounts((state) => Boolean(state.busy))
  // Read with the store, which reads the account again at its reset: the window's time is checked as the reading changes.
  const roomBack = useAccounts((state) => {
    const held = harness ? state.limitOffers[harness] : undefined
    return held?.because === "near-limit" && !stillNear(held, active !== undefined && harness ? state.usage[usageKey(harness, active)] : undefined, Date.now())
  })
  // Settings › Fins' switch, read here since nothing else loads it before Settings opens: unread, the notice says neither.
  const onward = useFinDefaults((state) => state.reading?.onRunOut)
  const unread = Boolean(offer) && onward === undefined
  useEffect(() => { if (unread) void loadFinDefaults() }, [unread])
  if (waiting || !harness || !offer || !label || (active !== undefined && active !== offer.from.name)) return null
  // A refusal stands whatever the reading says, and offers its switch; a warning goes once the room is back.
  if (roomBack) return null
  const text = limitText(offer, label, onward)
  const to = offer.to && (offer.to.email ?? offer.to.name)
  return {
    id: "account-limit",
    tone: offer.because === "refused" ? "caution" : "info",
    icon: <HarnessIcon harness={harness} />,
    title: text.title,
    description: text.description,
    actions: [
      ...(offer.to ? [{ label: `Switch to ${to}`, primary: true, disabled: busy, title: `Every ${label} session switches to ${to}`, onClick: () => void accounts.select(harness, offer.to!.name) }] : []),
      { label: "Not now", onClick: () => accounts.declineOffer(harness) },
    ],
    data: { "data-account-limit": offer.because },
  }
}

/** Whether the account the offer is about is still at or near its limit: by its latest reading, else the offer's own window. */
function stillNear(offer: AccountLimitOffer, reading: AccountUsage | undefined, now: number): boolean {
  const windows = reading?.status === "ok" ? reading.windows : offer.from.window ? [offer.from.window] : undefined
  if (!windows) return true
  return (bindingWindow(windowsAt(windows, now))?.usedPercent ?? 0) >= LIMIT_NEAR_PERCENT
}

function limitText(offer: AccountLimitOffer, label: string, onward: RunOut | undefined): NoticeWords {
  const from = offer.from.email ?? offer.from.name
  const to = offer.to && (offer.to.email ?? offer.to.name)
  const nextHarness = onward === undefined ? undefined : onward === "continue" ? "When it runs out, work goes on with your next harness" : onward === "wait" ? "When it runs out, work waits until it resets" : "When it runs out, Mako asks you"
  const room = !offer.to ? nextHarness : offer.to.window ? `${to} is at ${Math.round(offer.to.window.usedPercent)}%` : `${to} has room`
  if (offer.because === "refused") return { title: `${label} stopped the last turn on ${from}'s limits`, description: room }
  const window = offer.from.window
  return window
    ? { title: `${from} is at ${Math.round(window.usedPercent)}% of its ${limitName(window)}`, description: room }
    : { title: `${from} is near its ${label} limit`, description: room }
}

function limitName(window: UsageWindow): string {
  return usageWindowName(window).replace(/^\S/, (first) => first.toLowerCase())
}
