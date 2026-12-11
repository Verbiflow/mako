import type { NoticeRoute } from "@mako/host/contracts/notifications"

/**
 * What Settings › Notifications says of where an ask goes from this Mac (`NoticeRoute`), and the one thing that changes
 * it when it's a setting rather than the person's own choice. Routing is never silent: when the Mac's banners won't
 * show, the person reads that their asks go to their phone, and why.
 */
export interface NoticeRouteWords {
  line: string
  /** `allow`: macOS hasn't asked about banners yet; `settings`: System Settings turned them off; `sign-in`: no cloud. */
  action?: "allow" | "settings" | "sign-in"
}

const ELSEWHERE = "your phone and the web app"

function minutesAway(seconds: number | undefined): string {
  const minutes = seconds === undefined ? undefined : Math.floor(seconds / 60)
  return minutes === undefined || minutes < 2 ? "for a few minutes" : minutes >= 120 ? `for ${Math.floor(minutes / 60)} hours` : `for ${minutes} minutes`
}

export function noticeRouteWords(route: NoticeRoute): NoticeRouteWords {
  switch (route.why) {
    case "touched":
      return { line: `To this Mac while you use it. Once you've been away 2 minutes, to ${ELSEWHERE}.` }
    case "away":
      return { line: `To ${ELSEWHERE}: this Mac hasn't been used ${minutesAway(route.idleSeconds)}. Back at it, they come here.` }
    case "focus":
      return { line: `To ${ELSEWHERE}: a Focus is on, and it holds Mako's banners on this Mac.` }
    case "banners-off": {
      const banners = route.banners
      if (banners?.authorization === "not-determined") return { line: `To ${ELSEWHERE}, even while you use this Mac: macOS hasn't been asked to show Mako's banners yet.`, action: "allow" }
      if (banners?.alertStyle === "none") return { line: `To ${ELSEWHERE}, even while you use this Mac: Mako's alert style is None in System Settings.`, action: "settings" }
      return { line: `To ${ELSEWHERE}, even while you use this Mac: Mako's banners are off in System Settings.`, action: "settings" }
    }
    case "signed-out":
      return { line: `Only to this Mac. Sign in to Mako's cloud and they reach ${ELSEWHERE} once you're away.`, action: "sign-in" }
  }
}
