import { z } from "zod"

/**
 * What tells the person a Session needs them, as every surface says it (`@mako/protocol/attention`): the five kinds,
 * the rule a Session's change is one of them by, and the one wording. The desktop, the web app and the account's Web
 * Push all read these, so none decides or words a notice on its own.
 */
export {
  ATTENTION_SUMMARY_FROM,
  ATTENTION_WORDS,
  asks,
  attentionHeadline,
  attentionLine,
  attentionSummary,
  foldedBody,
  needsYouWaiting,
  noticeTag,
  requestWaiting,
  type AttentionKind,
  type Waiting,
  type WaitingFor,
} from "@mako/protocol/attention"

/**
 * Desktop notifications and the app-icon badge.
 *
 * The renderer decides *what* deserves attention (it owns the attention model
 * and knows which thread is on screen); the client process only delivers.
 * One notification per subject: a new one for the same subject replaces the
 * banner instead of stacking, and dismissing a subject closes whatever it
 * still has on screen. A subject is a thread identity — a native session path,
 * a live conversation key, or a built-in tab id — never an event.
 */
export interface DesktopNotification {
  /** Unique per delivery; the click event echoes it. */
  id: string
  /** The thread this is about. Replaces an earlier banner for the same subject. */
  subject: string
  title: string
  /** macOS shows this under the title; other platforms fold it into the body. */
  subtitle?: string
  body: string
  /** Suppress the platform's own sound; the desk plays its cue instead. */
  silent: boolean
}

/**
 * What the platform did with a notification. `delivered` is "handed to the
 * operating system", which is all a client can know: macOS may still hide a
 * banner the user turned off in System Settings.
 */
export type NotificationDelivery =
  | { delivered: true }
  | { delivered: false; reason: "unsupported" | "unsigned" | "denied" | "failed" }

/**
 * `unsigned` is a checkout running as the ad-hoc Electron binary: macOS
 * refuses its banners and never prompts, so only the packaged app can notify.
 * `default` is not yet asked; the first banner (or the test one) prompts.
 */
export type NotificationPermission =
  | "granted"
  | "denied"
  | "default"
  | "unsigned"
  | "unsupported"

/** Whether a Focus is on at this Mac, which holds Mako's banners unless the person let Mako through it. */
export type MacFocus = "on" | "off" | "unknown"

/**
 * Mako's notification settings on this Mac, as macOS keeps them (`UNNotificationSettings`: its authorization, whether
 * alerts are on and their style), and whether a Focus is on (`@mako/host/usage/mac-banners`).
 */
export interface MacBanners {
  authorization: "authorized" | "provisional" | "ephemeral" | "denied" | "not-determined" | "timeout" | "unknown"
  alert: "enabled" | "disabled" | "not-supported" | "unknown"
  alertStyle: "none" | "banner" | "alert" | "unknown"
  focus: MacFocus
}

/**
 * Where an ask that needs the person goes from this Mac now, and why (`noticeRoute` in `usage/cloud-attention.ts`),
 * which Settings › Notifications says in words. Never decided silently:
 *
 * - `mac`: the person touched this Mac in the last two minutes and its banners show, so the account holds the ask for
 *   this Mac's own banner (`why: "touched"`).
 * - `phone`: the account sends it to the person's phone and browsers, because this Mac's banners won't show
 *   (`banners-off`), a Focus holds them (`focus`), or nobody has touched it lately (`away`).
 * - `mac-only`: not signed in to the cloud, so nothing else is told (`signed-out`).
 */
export type NoticeRoute = {
  to: "mac" | "phone" | "mac-only"
  why: "touched" | "away" | "banners-off" | "focus" | "signed-out"
  /** Seconds since the person last touched this Mac, when it was read. */
  idleSeconds?: number
  /** Mako's banner settings here, when the app could read them (a packaged Mac app). */
  banners?: MacBanners
}

/** The Swift helper beside a packaged Mac app's executable that reads its notification settings (`usage/mac-banners.ts`). */
export const BANNER_HELPER = "mako-notification-status"
export const BannerReadoutSchema = z.object({
  authorization: z.enum(["authorized", "provisional", "ephemeral", "denied", "not-determined", "timeout", "unknown"]),
  alert: z.enum(["enabled", "disabled", "not-supported", "unknown"]),
  alertStyle: z.enum(["none", "banner", "alert", "unknown"]).optional(),
})
export type BannerReadout = z.infer<typeof BannerReadoutSchema>

/** Authorized with no alert style is denied for the person: they left notifications on and picked "None", so nothing shows. */
export function permissionFromReadout(readout: BannerReadout): NotificationPermission | null {
  switch (readout.authorization) {
    case "authorized":
    case "provisional":
    case "ephemeral":
      return readout.alert === "disabled" || readout.alertStyle === "none" ? "denied" : "granted"
    case "denied":
      return "denied"
    case "not-determined":
      return "default"
    case "timeout":
    case "unknown":
      return null
  }
}

export function parseBannerReadout(text: string): BannerReadout | undefined {
  try {
    const parsed = BannerReadoutSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}
