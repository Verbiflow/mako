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
