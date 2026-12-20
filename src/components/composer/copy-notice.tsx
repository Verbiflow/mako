import { LockIcon, MapPinOffIcon, MoonIcon, RefreshCwIcon } from "lucide-react"
import type { ComposerNotice } from "@/extend/notices"
import { copyAge } from "@/lib/format"
import { quietLine } from "@/lib/quiet-device"
import { useWake, wakingWords } from "@/lib/wake-state"
import { refreshOnOpen } from "@/state/live-recovery"
import { awaitingPeerHistory, refreshingCopy, type LiveAcpConversation } from "@/state/acp-state"
import { activeAcp, useAcp } from "@/state/acp"
import { shallowEqual } from "@/state/store"

/** The composer's placeholder while what it sends waits in the account (another device's copy on screen, named above it). */
export const WAITING_PLACEHOLDER = "Queue a message for when it reconnects"

/** A returning owner must confirm the Session before another send. A roster alone has no account queue. */
export function draftOnlyCopy(live: LiveAcpConversation): boolean {
  if (live.readRefusal || awaitingPeerHistory(live)) return true
  return Boolean(live.copy && (refreshingCopy(live) || !live.sessionId || (live.parent && !live.accountListed)))
}

/**
 * Without a live page, offer text alone. Only a confirmed offline Session can queue that text.
 * A first read, a refusal or a reconnect keeps it as a draft.
 */
export function useReadingCopy(): string | null {
  return useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" && (active.copy || draftOnlyCopy(active)) ? (active.elsewhere ?? "Its computer") : null
  })
}

/**
 * Above the composer, while the conversation on screen is another device's, read from the copy that device keeps in
 * the account because it's off: what it is (asleep, Mako closed there, signed out, or asleep or offline where it said
 * nothing), the one thing that brings it back, and since when, the copy's age where it misses something (`quietLine`);
 * and in its detail that a message sent now waits in the account and runs there once it's back. Gone once the device
 * answers again, since its next snapshot carries no copy.
 */
export function useCopyNotice(): ComposerNotice | null {
  const copy = useCopyLine()
  const blocked = useAcp(state => {
    const live = activeAcp(state)
    if (live?.kind === "live" && live.readRefusal)
      return { id: live.key, device: live.elsewhere ?? "Its computer", reason: live.readRefusal }
  }, shallowEqual)
  // Wake, where another of the account's devices is awake on its network (`useWake`): the line's one action.
  const wake = useWake(copy && !copy.refresh ? { name: copy.device, quiet: true } : undefined)
  if (blocked) {
    const { id, device, reason } = blocked
    const sharing = reason === "sharing"
    return {
      id: "device-copy",
      tone: "attention",
      // A refusal is an answer, not a wait: its mark differs from the refresh one so the two never read alike.
      icon: sharing ? <LockIcon className="text-muted-foreground" /> : <MapPinOffIcon className="text-muted-foreground" />,
      title: sharing ? `${device} isn’t sharing this Thread` : "The devices disagree about where this Thread runs",
      description: sharing ? `Open it on ${device}.` : "Check its location, then refresh.",
      detail: <p>{sharing
        ? `Open this Thread on ${device}. For an older Session, review it in Settings › Devices & sync › Sessions on this computer there. Refresh here once it’s shared.`
        : "Open the Thread on its current device, then refresh here. Your draft stays here."}</p>,
      actions: [{ label: "Refresh", onClick: () => refreshOnOpen(id) }],
      data: { "data-read-refusal": reason },
    }
  }
  if (!copy) return null
  const { device, line } = copy
  const history = copy.missing ? "History is unavailable here." : `You're reading a copy from ${copyAge(copy.at)}.`
  if (copy.refresh) {
    const id = copy.refresh
    return {
      id: "device-copy",
      tone: "info",
      icon: <RefreshCwIcon className="text-muted-foreground" />,
      title: line.title,
      description: line.fix,
      detail: <p>{history} {line.fix}</p>,
      actions: [{ label: "Refresh", onClick: () => refreshOnOpen(id) }],
      data: { "data-copy-notice": true },
    }
  }
  const sending = copy.draft ?? "Text messages wait in your account until the Session can take them."
  const fix = wake.kind === "waking" ? wakingWords(wake) : wake.kind === "failed" ? `${wake.why} ${wake.fix}` : line.fix
  return {
    id: "device-copy",
    tone: wake.kind === "waking" ? "progress" : "info",
    icon: <MoonIcon className="text-muted-foreground" />,
    title: line.title,
    keepTitle: true,
    // Put the missing history and what to do about it before any timestamps that may be cut short.
    description: [copy.earlier, copy.hint ?? fix, copy.when].filter(Boolean).join(" · "),
    detail: <p>{[fix, copy.earlier, history, sending].filter(Boolean).join(" ")}</p>,
    ...((wake.kind === "ready" || wake.kind === "failed") && { actions: [{ label: wake.kind === "ready" ? `Wake ${device}` : "Wake again", onClick: wake.wake, primary: true, title: wake.kind === "ready" ? `Sent from ${wake.by}, on its network` : undefined }] }),
    data: { "data-copy-notice": true, "data-wake": wake.kind },
  }
}

/**
 * The conversation on screen read from its device's copy, that device being off: the device's name, the copy's time,
 * and its quiet line (`quietLine`: what it is, what brings it back, since when). Undefined while it's live. The desk's
 * notice and the phone's composer say it from this, in the same words.
 */
export function useCopyLine() {
  const copy = useAcp((state) => {
    const active = activeAcp(state)
    if (active?.kind !== "live" || !active.copy) return undefined
    return {
      at: active.copy.at, preview: active.copy.preview, partial: active.copy.partial, missing: !active.copy.partial && !active.base && !active.blocks.length,
      refresh: refreshingCopy(active) ? active.key : undefined,
      draftOnly: draftOnlyCopy(active), where: active.elsewhere, seenAt: active.quietSince, activityAt: active.movedAt, why: active.quietWhy,
    }
  }, shallowEqual)
  if (!copy) return undefined
  const device = copy.where ?? "Its computer"
  const line = copy.refresh
    ? { title: copy.preview ? `Updating saved copy from ${device}` : `Waiting for this Thread on ${device}`, fix: "Your draft stays here.", description: undefined }
    : quietLine({ name: device, ...(!copy.missing && { copyAt: copy.at }), ...(copy.why && { why: copy.why }), ...(copy.seenAt !== undefined && { seenAt: copy.seenAt }), ...(copy.activityAt !== undefined && { activityAt: copy.activityAt }) })
  const earlier = copy.partial ? `Earlier messages are on ${device}.` : undefined
  const draft = copy.refresh ? line.fix : copy.draftOnly ? `Keep a draft here and send it when ${device} reconnects.` : undefined
  const hint = draft ?? (copy.missing ? "History is unavailable here. You can still queue text." : undefined)
  const when = line.description
  if (earlier || hint) line.description = [earlier, hint, line.description].filter(Boolean).join(" · ")
  return { device, at: copy.at, refresh: copy.refresh, line, missing: copy.missing, draftOnly: copy.draftOnly, earlier, draft, hint, when }
}
