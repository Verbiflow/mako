import { hostCommand } from "../base/host-command.js"
import { unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { packagedDistribution } from "../application/index.js"
import { MAKO_BUNDLE_ID, type MAKO_GRANT_SERVICES } from "../application/index.js"
import type { MakoComputerPermissions } from "../contracts/mcp-skills-integrations.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { onMac, onWindows } from "../base/platform.js"
import { linuxDesktop, type LinuxDesktop } from "@mako/control-runtime/desktop"

const execute = hostCommand

export type TccService = (typeof MAKO_GRANT_SERVICES)[number]

/**
 * What macOS's privacy settings say about this app. Electron's
 * `systemPreferences` reads them (`computer-permissions-electron.ts`), in the
 * desktop app or a host Electron runs; a host under Node asks the desktop.
 */
export interface PrivacyReadings {
  accessibility(prompt: boolean): boolean
  screen(): MakoComputerPermissions["screenRecording"]
}

/** The app the grants are for: an installed bundle keeps them across updates unless it's unsigned. */
export type GrantedApp = Pick<HostEnvironment, "packaged" | "appRoot">

/**
 * With no `readings`, nothing is known yet: the desktop app that can read them isn't attached. `desktop` is the Linux
 * desktop the person is logged into (`linuxDesktop()`), none elsewhere and on a machine with only a display.
 */
export function computerPermissions(app: GrantedApp, readings: PrivacyReadings | undefined, desktop: LinuxDesktop | undefined): MakoComputerPermissions {
  // Windows asks no app's leave to capture windows or drive UI Automation: there is nothing to grant, and the driver
  // works from the start. Its limit is integrity, not consent: a window of an elevated process ignores a process of a
  // lower one (UIPI), which the driver reports per window rather than as a grant.
  if (onWindows())
    return { supported: false, persistentAcrossUpdates: true, accessibility: true, screenRecording: "granted" }
  // A Linux desktop has no system settings to grant ahead: X11 lets any client read the screen and send input, and on
  // Wayland the portal asks the person at the first capture or input and keeps their answer (its restore token).
  // Accessibility is the AT-SPI bus every GNOME and KDE session runs, which the driver reads apps through. What KDE
  // and GNOME ask beyond that (KWin's window capture, GNOME's Shell helper) the host adds (`desktop-grants.ts`).
  if (desktop) {
    return { supported: true, persistentAcrossUpdates: true, accessibility: true, screenRecording: "granted" }
  }
  if (!onMac()) {
    return {
      supported: false,
      persistentAcrossUpdates: false,
      accessibility: false,
      screenRecording: "unknown",
    }
  }
  return {
    supported: true,
    persistentAcrossUpdates: app.packaged && packagedDistribution(app.appRoot) !== "unsigned",
    accessibility: readings?.accessibility(false) ?? false,
    screenRecording: readings?.screen() ?? "unknown",
  }
}

/** The System Settings pane that holds a grant, which the desktop's permission card stands beside (`permission-card.ts`). */
export function privacyPaneUrl(step: "accessibility" | "screen-recording"): string {
  return `x-apple.systempreferences:com.apple.preference.security?${step === "accessibility" ? "Privacy_Accessibility" : "Privacy_ScreenCapture"}`
}

/**
 * A TCC row is bound to the code requirement the app had when the row was
 * written. Ad-hoc builds carry a per-build cdhash requirement, and the move to
 * a certificate changed the requirement again, so a row written under either
 * identity survives with its toggle shown on while tccd answers every request
 * with "failed to match existing code requirement" and never prompts. A grant
 * that is not currently honoured is therefore worth nothing, whatever the pane
 * shows; drop it before asking so the request gets a fresh decision.
 *
 * Only a packaged app resets: a checkout runs as Electron.app, whose bundle
 * identifier is shared with every other Electron checkout on the machine.
 */
type Run = (
  command: string,
  args: string[]
) => Promise<{ stdout: string; stderr: string }>

export async function resetMakoGrant(
  app: Pick<GrantedApp, "packaged">,
  service: TccService,
  bundleId = MAKO_BUNDLE_ID,
  run: Run = (command, args) => execute(command, args, { timeout: 10_000 })
): Promise<boolean> {
  if (!onMac() || !app.packaged) return false
  try {
    await run("tccutil", ["reset", service, bundleId])
    return true
  } catch {
    return false
  }
}

/**
 * Electron's capturer on macOS 15+ goes through the ScreenCaptureKit picker,
 * which needs no Screen Recording grant and therefore never asks TCC: tccd
 * logs a preflight with "DB Action: None" and Mako never appears in the
 * Screen Recording list. `screencapture` makes a real request, and a child
 * of the host inherits the host's responsibility, so the row and the dialog
 * are attributed to Mako. With the grant already active it only writes a
 * throwaway image.
 */
async function requestScreenRecording(): Promise<void> {
  const file = join(tmpdir(), `mako-screen-recording-${process.pid}.png`)
  try {
    await execute("/usr/sbin/screencapture", ["-x", "-t", "png", file], {
      timeout: 15_000,
    })
  } catch {
    // The dialog is the point; a failed capture is the ungranted case.
  } finally {
    await unlink(file).catch(() => undefined)
  }
}

export async function requestComputerPermissions(
  app: GrantedApp,
  readings: PrivacyReadings,
  { focus, openUrl, bundleId }: { focus(): void; openUrl(url: string): Promise<void>; /** The running app's own; the release's when unread. */ bundleId?: string }
): Promise<MakoComputerPermissions> {
  if (!onMac()) return computerPermissions(app, readings, linuxDesktop())
  focus()
  if (!readings.accessibility(false)) {
    await resetMakoGrant(app, "Accessibility", bundleId)
    readings.accessibility(true)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const permissions = computerPermissions(app, readings, linuxDesktop())
    if (!permissions.accessibility)
      await openUrl(privacyPaneUrl("accessibility"))
    return permissions
  }
  if (readings.screen() !== "granted") {
    await resetMakoGrant(app, "ScreenCapture", bundleId)
    await requestScreenRecording()
    const permissions = computerPermissions(app, readings, linuxDesktop())
    if (permissions.screenRecording !== "granted")
      await openUrl(privacyPaneUrl("screen-recording"))
    return permissions
  }
  return computerPermissions(app, readings, linuxDesktop())
}
