import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { app, BrowserWindow, Notification, shell } from "electron"
import {
  bundleIdFromPlist,
  createDesktopNotifier,
  notificationSettingsLink,
  type DesktopNotifier,
  type DesktopNotifierPlatform,
} from "./desktop-notifications.js"
import { readNotificationAuthorization } from "./notification-authorization.js"
import { nodePlatform, onMac } from "@mako/host/base/platform"

/**
 * The real platform behind `createDesktopNotifier`, for the desktop client;
 * the host has no screen and never loads it. `idleBadge` is what the dock
 * shows when nothing needs you — a dev desktop wears "DEV" there.
 *
 * A checkout runs as the ad-hoc-signed Electron.app, and macOS refuses its
 * banners outright (`failed` within 10 ms, never a prompt); only the
 * packaged, signed app can notify. The packaged app also carries the
 * `mako-notification-status` helper beside its executable, which is the one
 * truthful readout of System Settings > Notifications.
 */
export function electronDesktopNotifier(options: {
  idleBadge: string
  activate: (windowId: number, activation: { id: string; subject: string }) => void
}): DesktopNotifier {
  const platform: DesktopNotifierPlatform = {
    platform: nodePlatform(),
    signed: app.isPackaged,
    supported: () => Notification.isSupported(),
    create: (notification) => {
      const native = new Notification({
        title: notification.title,
        subtitle: notification.subtitle,
        body: notification.body,
        silent: notification.silent,
      })
      return {
        show: () => native.show(),
        close: () => native.close(),
        on: (event, listener) => {
          // Electron types each event name separately; the union needs a branch.
          if (event === "click") native.on("click", listener)
          else if (event === "close") native.on("close", listener)
          else if (event === "show") native.on("show", listener)
          else native.on("failed", listener)
        },
      }
    },
    activate: options.activate,
    setBadge: (count, label) => {
      if (onMac()) app.dock?.setBadge(label || options.idleBadge)
      else app.setBadgeCount(count)
    },
    authorization: () => readNotificationAuthorization(),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  }
  return createDesktopNotifier(platform)
}

/** Bring a window to the front the way a notification click expects. */
export function surfaceWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  if (onMac()) app.focus({ steal: true })
  window.focus()
}

/**
 * System Settings at this app's notifications, the one place a person allows banners macOS refused. The bundle id is
 * the running app's own (a review build's differs from the release's), read from the Info.plist beside its executable.
 */
export async function openNotificationSettings(): Promise<boolean> {
  const bundleId = onMac() ? await readFile(join(dirname(process.execPath), "..", "Info.plist"), "utf8").then(bundleIdFromPlist, () => null) : null
  const link = notificationSettingsLink(nodePlatform(), bundleId)
  if (!link) return false
  await shell.openExternal(link)
  return true
}
