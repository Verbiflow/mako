import { useEffect } from "react"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { accountReading, stopSwitches, waitText, type AccountReading } from "@/lib/account-switch"
import type { LiveSessionState } from "@/lib/types"
import { LIMIT_NEAR_PERCENT, windowsAt, type AccountLimitOffer } from "@mako/host/contracts/account-usage"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { hitWords, limitWindowName } from "@mako/host/contracts/limit-window"
import { accounts, useAccounts, type ProviderAccount } from "@/state/accounts"
import { acp, activeLiveAcp, useAcp } from "@/state/acp"
import { useLimitLine, type LimitLine } from "@/state/limit-continue"
import { switchThreadAccount, useAccountRoom, type AccountRoomLine } from "@/state/account-room"
import { askWaitAt, tomorrowMorning } from "@/state/wait-at"
import { harnessLabel } from "@/lib/harness-label"
import type { LiveAcpConversation } from "@/state/acp-state"
import { useLimitBack, type LimitBack } from "@/state/limit-back"
import { loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { limitTime } from "@/lib/account-health"
import { accountIdentity } from "@/lib/account-identity"
import { shallowEqual } from "@/state/store"
import type { ComposerNotice, ComposerNoticeAction, ComposerNoticeChoice } from "@/extend/notices"
import type { LimitPlace } from "@mako/host/contracts/agents"
import { openSettings } from "@/lib/open-settings"
import { useResetOffer, type ResetOffer } from "@/state/reset-offer"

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
  const pinned = useAcp((state) => pinnedAccount(activeLiveAcp(state)))
  const reading = live && label ? accountReading(live, listed) : null
  // A Thread pinned to its account stays there whatever Settings selects (`docs/multiple-accounts.md`, Stay put).
  if (!live || !label || !reading || (pinned !== undefined && reading.kind !== "differs")) return null
  const text = noticeText(reading, live.session, label)

  const actions: ComposerNoticeAction[] = []
  if (reading.kind === "waiting" && stopSwitches(reading.waitingFor))
    actions.push({ label: live.canceling ? "Stopping…" : "Stop and switch", primary: true, disabled: live.canceling, onClick: () => void acp.cancel() })
  if (reading.kind === "differs")
    actions.push({ label: "Settings", primary: true, onClick: () => openSettings("agents") })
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

/**
 * A Thread a usage limit holds, in one line: "personal is out until 5:00 PM" · Continue on work · Wait ▾ · ⋯
 * (`docs/multiple-accounts.md`). The click is the person's; nothing moves by itself, and the message goes at the reset
 * meanwhile. A throttle, which clears in minutes by itself, is said quietly with nothing to press.
 */
export function limitLineNotice(line: LimitLine, label: string, now = Date.now(), reset?: ResetOffer | null): ComposerNotice {
  const data = { "data-limit-line": line.throttle ? "throttle" : line.until !== undefined ? "out" : "checking", "data-usage-limit-wait": String(line.at) } as const
  if (line.throttle)
    return {
      id: "limit-continue",
      tone: "info",
      icon: <HarnessIcon harness={line.harness} />,
      title: `Trying again at ${limitTime(line.at, now)}`,
      description: `${label} is rate limited for a moment`,
      data,
    }
  const who = line.from ?? label
  const chosen = line.until !== undefined && line.at > line.until + CHOSEN_SLACK_MS
  const account = line.places.find((place) => place.why === "account")
  // With no other account, the first other place is a button of its own: nothing hides in ⋯ that the line has room for.
  const shown = account ?? line.places[0]
  const elsewhere = line.places.filter((place) => place !== shown)
  // A button names an account short ("work" for work@example.com), so the line keeps its time and click when it's
  // narrow; its tip and the line's menu say it whole.
  const placeWords = (place: LimitPlace, short = false) => place.why === "harness" ? `Use ${place.label}` : `Continue on ${short && place.why === "account" ? shortAccount(place.label) : place.label}`
  const actions: ComposerNoticeAction[] = []
  // The account's own reset leads where no other account does: it keeps the Thread where it is.
  const resetAction = reset && resetNoticeAction(reset, !account)
  if (resetAction && !account) actions.push(resetAction)
  if (shown)
    actions.push({ label: placeWords(shown, true), primary: shown === account, disabled: line.busy, title: `This Thread continues on ${shown.label} with its whole conversation, and stays there`, onClick: () => line.continueAt(shown.place) })
  if (resetAction && account) actions.push(resetAction)
  actions.push({ label: "Wait", disabled: line.busy, menu: waitChoices(line, who, now) })
  actions.push({
    label: "More ways to go on",
    more: true,
    disabled: line.busy,
    menu: [
      { label: "Try now", onSelect: line.tryNow },
      ...elsewhere.map((place) => ({ label: placeWords(place), onSelect: () => line.continueAt(place.place) })),
      { label: "Switch model or harness…", onSelect: () => window.dispatchEvent(new CustomEvent("mako:palette", { detail: { scope: "models" } })) },
      { label: "Manage accounts", onSelect: () => openSettings("agents") },
    ],
  })
  return {
    id: "limit-continue",
    tone: "info",
    icon: <HarnessIcon harness={line.harness} />,
    // The time leads and the account follows: when the line is short of room, the account's words give way, never the
    // time or the click.
    keepTitle: true,
    title: chosen ? `Sends at ${limitTime(line.at, now)}` : line.until !== undefined ? `Out until ${limitTime(line.until, now)}` : `Out · checking again at ${limitTime(line.at, now)}`,
    description: line.window ? hitWords(who, line.window) : `${who} is out of usage`,
    actions,
    data: { ...data, ...(shown && { "data-limit-continue": shown.label }) },
  }
}

/** An account's short name for a button: an email's part before the @, else the label as it is. */
function shortAccount(label: string): string {
  const at = label.indexOf("@")
  return at > 0 ? label.slice(0, at) : label
}

/** Past the reset by more than this, the message's time is the person's own choice, not the reset's. */
const CHOSEN_SLACK_MS = 2 * 60_000
const HOUR_MS = 60 * 60_000

/** "Wait ▾": until the reset (as it is), in an hour, tomorrow morning, or a time of their own; never before the reset. */
function waitChoices(line: LimitLine, who: string, now: number): ComposerNoticeChoice[] {
  const earliest = line.until
  const onReset = earliest !== undefined && line.at <= earliest + CHOSEN_SLACK_MS
  const hour = now + HOUR_MS
  const morning = tomorrowMorning(now)
  const choices: ComposerNoticeChoice[] = []
  if (earliest !== undefined) choices.push({ label: "Until the reset", hint: limitTime(earliest, now), checked: onReset, onSelect: () => line.waitUntil(earliest) })
  else choices.push({ label: "Keep checking", hint: limitTime(line.at, now), checked: true, onSelect: () => {} })
  if (earliest === undefined || hour > earliest) choices.push({ label: "In 1 hour", hint: limitTime(hour, now), onSelect: () => line.waitUntil(hour) })
  if (earliest === undefined || morning > earliest) choices.push({ label: "Tomorrow morning", hint: limitTime(morning, now), checked: !onReset && Math.abs(line.at - morning) < CHOSEN_SLACK_MS, onSelect: () => line.waitUntil(morning) })
  choices.push({
    label: "At a time…",
    onSelect: () => void askWaitAt({ title: earliest !== undefined ? `${who} is out until ${limitTime(earliest, now)}` : `${who} is out of usage`, ...(earliest !== undefined && { earliest }), initial: Math.max(line.at, now + HOUR_MS) }).then((at) => { if (at !== null) line.waitUntil(at) }),
  })
  return choices
}

/** "Use a reset": the account's own reset that refills what it's out on (`useResetOffer`), spent after the person confirms. */
function resetNoticeAction(reset: ResetOffer, primary: boolean): ComposerNoticeAction {
  return {
    label: "Use a reset",
    primary,
    disabled: reset.busy,
    title: `${reset.option.label}: ${reset.option.description ?? "refills this account's limits"} Work waiting here goes on at once.`,
    onClick: reset.use,
  }
}

/** The account a Thread in view runs on: the one it's pinned to, else the harness's account in use. */
function useThreadAccount(harness: string | undefined): string | undefined {
  const pinned = useAcp((state) => pinnedAccount(activeLiveAcp(state)))
  const selected = useAccounts((state) => harness ? state.accounts.find((account) => account.harness === harness && account.active)?.name : undefined)
  return pinned ?? selected
}

/** A notice producer (`registerNotice`). */
export function useLimitContinueNotice(): ComposerNotice | null {
  const line = useLimitLine()
  const label = useAccounts((state) => line ? state.providers.find((provider) => provider.provider === line.harness)?.label : undefined)
  const name = useThreadAccount(line?.harness)
  const reset = useResetOffer(line && !line.throttle ? line.harness : undefined, name, label ?? (line ? harnessLabel(line.harness) : ""))
  return line && limitLineNotice(line, label ?? harnessLabel(line.harness), undefined, reset)
}

/** A Thread a limit moved, once the place it left has room: one line between turns with the way back (`useLimitBack`). */
export function limitBackNotice(back: LimitBack): ComposerNotice {
  return {
    id: "limit-back",
    tone: "info",
    title: `${back.label} has room again`,
    actions: [{ label: `Back to ${back.label}`, primary: true, disabled: back.busy, title: "This Thread goes back with its whole conversation", onClick: back.go }],
    data: { "data-limit-back": back.label },
  }
}

/** A notice producer (`registerNotice`). */
export function useLimitBackNotice(): ComposerNotice | null {
  const back = useLimitBack()
  return back && limitBackNotice(back)
}

/**
 * Before a message goes: the account it would run on is out ("personal is out until 5:00 PM"), with the one click that
 * starts or moves this Thread to an account with room (`agentsAccountRoom`). A new Thread starts pinned there; an idle
 * one moves there and stays. Sending anyway holds the message for the reset.
 */
export function accountRoomNotice(room: AccountRoomLine, now = Date.now(), reset?: ResetOffer | null): ComposerNotice {
  const to = room.instead
  const resetAction = reset ? [resetNoticeAction(reset, !to)] : []
  return {
    id: "account-room",
    tone: "info",
    icon: <HarnessIcon harness={room.harness} />,
    keepTitle: true,
    title: room.until !== null ? `Out until ${limitTime(room.until, now)}` : "Out of usage",
    description: to ? `${room.label} is out of usage` : `${room.label} is out; a message sent now waits for its reset`,
    actions: [
      ...to ? [{ label: room.starting ? `Start on ${shortAccount(to.label)}` : `Continue on ${shortAccount(to.label)}`, primary: true, disabled: room.busy, title: room.starting ? "This new Thread starts there and stays there" : "This Thread goes on there with its whole conversation, and stays there", onClick: room.go }] : [],
      ...resetAction,
    ],
    data: { "data-account-room": room.starting ? "new" : "thread" },
  }
}

/** A notice producer (`registerNotice`). */
export function useAccountRoomNotice(): ComposerNotice | null {
  const room = useAccountRoom()
  const reset = useResetOffer(room?.harness, room?.account, room?.label ?? "")
  return room && accountRoomNotice(room, undefined, reset)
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
 * in use is no longer the one the offer is about, and once the window it
 * named resets, so a warning with nothing to switch to never outlives its
 * limit.
 *
 * A notice producer (`registerNotice`).
 */
export function useAccountLimitNotice(): ComposerNotice | null {
  const waiting = useAcp(state => {
    const live = activeLiveAcp(state)
    return Boolean(live && !live.copy && usageLimitWait(live.requests ?? []))
  })
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const conversation = useAcp((state) => activeLiveAcp(state)?.key)
  // A Thread pinned to its account is about that account, whatever Settings selects for new Threads.
  const pinned = useAcp((state) => pinnedAccount(activeLiveAcp(state)))
  const offer = useAccounts((state) => harness ? state.limitOffers[harness] : undefined)
  const selected = useAccounts((state) => harness ? state.accounts.find((account) => account.harness === harness && account.active)?.name : undefined)
  const active = pinned ?? selected
  const label = useAccounts((state) => state.providers.find((provider) => provider.provider === harness)?.label)
  const busy = useAccounts((state) => Boolean(state.busy))
  const reset = useResetOffer(offer?.because === "refused" ? harness : undefined, offer?.from.name, label ?? "")
  // Read with the store, which reads the account again at its reset, so the window's time is checked as that lands.
  const roomBack = useAccounts((state) => {
    const held = harness ? state.limitOffers[harness] : undefined
    return held?.because === "near-limit" && !stillNear(held, Date.now())
  })
  // Settings › Models' switch, read here since nothing else loads it before Settings opens: unread, the notice says neither.
  const onward = useFinDefaults((state) => state.reading?.onRunOut)
  const unread = Boolean(offer) && onward === undefined
  useEffect(() => { if (unread) void loadFinDefaults() }, [unread])
  if (waiting || !harness || !offer || !label || (active !== undefined && active !== offer.from.name)) return null
  // A refusal stands whatever the reading says, and offers its switch; a warning goes once the room is back.
  if (roomBack) return null
  const text = limitText(offer, label, onward)
  const to = offer.to && offerName(offer.to)
  const go = offer.to && (conversation
    ? () => void switchThreadAccount(conversation, offer.to!.name)
    : () => void accounts.select(harness, offer.to!.name))
  return {
    id: "account-limit",
    tone: offer.because === "refused" ? "caution" : "info",
    icon: <HarnessIcon harness={harness} />,
    title: text.title,
    description: text.description,
    actions: [
      ...(go ? [{ label: `Continue on ${to}`, primary: true, disabled: busy, title: conversation ? "This Thread goes on there with its whole conversation, and stays there" : `New ${label} Threads start on ${to}`, onClick: go }] : []),
      ...(reset ? [resetNoticeAction(reset, !go)] : []),
      { label: "Not now", onClick: () => accounts.declineOffer(harness) },
    ],
    data: { "data-account-limit": offer.because },
  }
}

/**
 * Whether the window the offer named is still unspent: once it resets, the limit it warned of is gone. Only the offer's
 * own window decides, since a reading on screen may be older than the offer. The accounts store reads the account again
 * at that reset, which runs this again.
 */
function stillNear(offer: AccountLimitOffer, now: number): boolean {
  const window = offer.from.window
  return !window || (windowsAt([window], now)[0]?.usedPercent ?? 0) >= LIMIT_NEAR_PERCENT
}

function limitText(offer: AccountLimitOffer, label: string, onward: RunOut | undefined): NoticeWords {
  const from = offerName(offer.from)
  const to = offer.to && offerName(offer.to)
  const nextHarness = onward === undefined ? undefined : onward === "wait" ? "When it runs out, work waits until it resets" : "When it runs out, you choose where work goes on"
  const room = !offer.to ? nextHarness : offer.to.window ? `${to} is at ${Math.round(offer.to.window.usedPercent)}%` : `${to} has room`
  if (offer.because === "refused") return { title: `${label} stopped the last turn on ${from}'s limits`, description: room }
  if (offer.because === "overage") return { title: `${from} is on extra usage`, description: room }
  const window = offer.from.window
  return window
    ? { title: `${from} is at ${Math.round(window.usedPercent)}% of its ${limitWindowName(window)}`, description: room }
    : { title: `${from} is near its ${label} limit`, description: room }
}

/** An account as a line names it (`accountIdentity`), the CLI's own login in words that read mid-sentence. */
function offerName(account: AccountLimitOffer["from"]): string {
  return account.name === "default" && !account.email && !account.label ? "your terminal's login" : accountIdentity(account)
}

/** The account a Thread's binding is pinned to, if any (`ProviderBinding.account`). */
function pinnedAccount(live: LiveAcpConversation | null): string | undefined {
  const control = live?.control
  return control?.bindings.find((binding) => binding.id === control.activeBindingId)?.account
}
