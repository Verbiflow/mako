import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { hostCommand } from "../base/host-command.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { onMac } from "../base/platform.js"
import { BANNER_HELPER, parseBannerReadout, permissionFromReadout } from "../contracts/notifications.js"
import type { MacBanners, MacFocus } from "../contracts/notice-route.js"

/**
 * Whether Mako's banners on this Mac would be seen, as macOS's own settings say: the ones System Settings › Notifications
 * keeps for Mako (`UNNotificationSettings`), and whether a Focus is on. The account sends a notice to the person's phone
 * and browsers once no device says its person is at it; a Mac whose banners never show can't say so truthfully
 * (`cloud-attention.ts`).
 *
 * Electron has no API for these: `Notification.isSupported()` is always true on macOS, and a refused banner only
 * reports `failed` after `show()`. The packaged app carries `mako-notification-status`, a Swift helper built by
 * `scripts/build-notification-status.mjs`, next to the Electron executable in Contents/MacOS. It must live exactly there:
 * NSBundle resolves the bundle by walking up from the executable, and macOS 26 aborts UNUserNotificationCenter for an
 * executable outside a bundle (verified: exit 134 from /tmp, a JSON answer from Contents/MacOS). The desktop's
 * notifier reads it for Settings' permission line (`electron/notification-authorization.ts`), the host for routing.
 */

/** The helper answers in milliseconds; past this it's stuck, and the banners read unknown. */
const HELPER_TIMEOUT_MS = 4_000

/** The part of macOS's Focus assertions Mako reads: whether any assertion is in force. */
const AssertionsSchema = z.lazy(() => z.object({ data: z.array(z.object({ storeAssertionRecords: z.array(z.unknown()).optional() }).loose()) }).loose())

/**
 * A Focus on this Mac holds every app's banners that it doesn't allow, Mako's among them unless the person added it.
 * macOS keeps the Focus in force as assertions in `~/Library/DoNotDisturb/DB/Assertions.json`: one or more under
 * `storeAssertionRecords` while a Focus is on, by hand or by schedule, none once it ends. Apps get no API for it short
 * of a communication entitlement Mako doesn't have, so the file is read as it is, and anything unexpected reads unknown.
 */
export function focusFromAssertions(text: string): MacFocus {
  try {
    const parsed = AssertionsSchema.safeParse(JSON.parse(text))
    if (!parsed.success) return "unknown"
    return parsed.data.data.some((entry) => (entry.storeAssertionRecords?.length ?? 0) > 0) ? "on" : "off"
  } catch {
    return "unknown"
  }
}

/**
 * Whether a banner from Mako would show on this Mac now: false when macOS's settings or a Focus would hold it, true when
 * they'd let it through, undefined when unknown (no helper, as in a checkout, or a reading that timed out).
 */
export function bannersShow(banners: MacBanners | undefined): boolean | undefined {
  if (!banners) return undefined
  if (banners.focus === "on") return false
  const permission = permissionFromReadout(banners)
  if (permission === "granted") return true
  if (permission === "denied") return false
  // Not asked yet: macOS asks at the first banner, so the next ask may show nothing at all.
  if (permission === "default") return false
  return undefined
}

/** The helper of a packaged Mac app, beside its executable; a checkout runs unsigned, and macOS refuses its banners. */
export function bannerHelperPath(environment: Pick<HostEnvironment, "appRoot" | "packaged">): string | undefined {
  return environment.packaged ? join(dirname(dirname(environment.appRoot)), "MacOS", BANNER_HELPER) : undefined
}

export interface MacBannerReaders {
  helper(path: string): Promise<string>
  focus(): Promise<string>
  exists(path: string): Promise<boolean>
}

const realReaders: MacBannerReaders = {
  helper: async (path) => (await hostCommand(path, [], { timeout: HELPER_TIMEOUT_MS })).stdout,
  focus: () => readFile(join(homedir(), "Library", "DoNotDisturb", "DB", "Assertions.json"), "utf8"),
  exists: (path) => stat(path).then(() => true, () => false),
}

/** This Mac's banner settings for Mako and its Focus; undefined off a Mac, or where the app has no helper to ask. */
export async function readMacBanners(environment: Pick<HostEnvironment, "appRoot" | "packaged">, readers: MacBannerReaders = realReaders): Promise<MacBanners | undefined> {
  if (!onMac()) return undefined
  const helper = bannerHelperPath(environment)
  if (!helper || !(await readers.exists(helper))) return undefined
  const [readout, focus] = await Promise.all([
    readers.helper(helper).then((text) => parseBannerReadout(text.trim()), () => undefined),
    readers.focus().then(focusFromAssertions, () => "unknown" as const),
  ])
  if (!readout) return undefined
  return { authorization: readout.authorization, alert: readout.alert, alertStyle: readout.alertStyle ?? "unknown", focus }
}
