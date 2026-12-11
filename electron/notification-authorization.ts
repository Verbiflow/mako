import { execFile } from "node:child_process"
import { access } from "node:fs/promises"
import { dirname, join } from "node:path"
import { onMac } from "@mako/host/base/platform"
import { BANNER_HELPER, parseBannerReadout, permissionFromReadout, type NotificationPermission } from "@mako/host/contracts/notifications"

/**
 * macOS notification authorization for Settings and the test banner, from the packaged app's helper beside its
 * executable, which the host reads too (`usage/mac-banners.ts`).
 */
export const HELPER_NAME = BANNER_HELPER
const HELPER_TIMEOUT_MS = 4_000

export function parseAuthorizationReadout(text: string): NotificationPermission | null {
  const readout = parseBannerReadout(text)
  return readout ? permissionFromReadout(readout) : null
}

export function helperPathFor(executable: string): string {
  return join(dirname(executable), HELPER_NAME)
}

let helperPresent: Promise<string | null> | null = null
let inFlight: Promise<NotificationPermission | null> | null = null

/**
 * Ask the helper; null when it is absent (development, other platforms) or
 * unsure. Concurrent callers share one run: every finishing agent consults
 * the readout at once.
 */
export function readNotificationAuthorization(
  executable = process.execPath
): Promise<NotificationPermission | null> {
  if (!onMac()) return Promise.resolve(null)
  helperPresent ??= access(helperPathFor(executable)).then(
    () => helperPathFor(executable),
    () => null
  )
  inFlight ??= helperPresent
    .then(
      (helper) =>
        new Promise<NotificationPermission | null>((resolve) => {
          if (!helper) {
            resolve(null)
            return
          }
          execFile(helper, [], { timeout: HELPER_TIMEOUT_MS, encoding: "utf8" }, (error, stdout) => {
            if (error) {
              resolve(null)
              return
            }
            resolve(parseAuthorizationReadout(stdout.trim()))
          })
        })
    )
    .finally(() => {
      inFlight = null
    })
  return inFlight
}
