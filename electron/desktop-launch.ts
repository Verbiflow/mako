import { join } from "node:path"
import type { LifecycleState } from "@mako/host/contracts/app-lifecycle"
import { DEEP_LINK_SCHEME, deepLinkInArgv } from "./desktop-deep-link.js"

/** Windows adds this switch to its Startup apps launch. A later interactive launch takes precedence. */
export const SIGN_IN = "--at-login"

/** The window reads the PNG. Explorer needs a resource outside app.asar and a visible launch even after sign-in. */
export function windowsTaskbar(root: string, executable?: string) {
  const appId = "dev.mako.app"
  return {
    appId,
    icon: join(root, executable ? "dist" : "public", "icons/app-icon.png"),
    details: executable ? {
      appId, appIconPath: executable, appIconIndex: 0,
      relaunchCommand: `"${executable}"`, relaunchDisplayName: "Mako",
    } : undefined,
  }
}

/** An isolated desktop must not claim the installed app's sign-in item or URL scheme. */
export function installedDesktop(packaged: boolean, background: boolean, env: NodeJS.ProcessEnv): boolean {
  return packaged && !background && !env.MAKO_PROFILE && !env.MAKO_DATA_ROOT && !env.MAKO_CLIENT_ID
}

export function needsLoginItem(settings: Pick<Electron.LoginItemSettings, "openAtLogin" | "executableWillLaunchAtLogin" | "launchItems">): boolean {
  // A disabled entry still belongs to the person. Writing it again can undo their Startup apps choice.
  return !settings.openAtLogin && !settings.executableWillLaunchAtLogin && settings.launchItems.length === 0
}

/** A link always opens visibly. Windows passes it after the end of the switches. */
export function desktopLaunch(argv: string[], windows: boolean) {
  const link = deepLinkInArgv(argv, windows)
  const end = argv.indexOf("--")
  const login = argv.indexOf(SIGN_IN)
  return { link, hidden: windows && !link && login >= 0 && (end < 0 || login < end) }
}

/** Restart comes back visibly and leaves behind any link that opened this process. */
export function restartArgs(argv: string[]): string[] {
  return argv.slice(1).filter(arg => arg !== SIGN_IN && !arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`))
}

export type DesktopDisconnect = "ended" | "lost" | undefined

/** Only an interrupted connection with no planned shutdown warrants starting a replacement host. */
export function menuRecovery(disconnect: DesktopDisconnect, operation: LifecycleState["operation"] | undefined, idleProfile: boolean) {
  if (!disconnect) return "wait"
  if (operation && operation.kind !== "idle" && operation.kind !== "error") return operation.action === "restart" ? "restart" : "quit"
  return disconnect === "ended" || idleProfile ? "quit" : "recover"
}
