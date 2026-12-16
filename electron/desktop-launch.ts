import { join } from "node:path"
import type { LifecycleState } from "@mako/host/contracts/app-lifecycle"
import { DEEP_LINK_SCHEME, deepLinkInArgv } from "./desktop-deep-link.js"

/** Windows adds this switch to its Startup apps launch. A later interactive launch takes precedence. */
export const SIGN_IN = "--at-login"

export const CHECKOUT_PRODUCTION = "mako-prod"

/** Electron registers Electron.lnk for notifications under the process ID. Explorer can use that shortcut's
 * name and icon even when the window supplies an icon, so checkout windows need their own group. */
export function windowsTaskbar(root: string, executable: string, packaged: boolean, env: NodeJS.ProcessEnv) {
  const icon = join(root, "dist-electron/Mako.ico")
  const processAppId = packaged ? "dev.mako.app" : "dev.mako.app.checkout"
  // A pin has no launcher environment. Never reopen a Vite or isolated desk against the default profile.
  const local = !packaged && env.MAKO_PROD && defaultProfile(env)
  const relaunchCommand = packaged ? `"${executable}"` : local ? `"${executable}" "${root}" --${CHECKOUT_PRODUCTION}` : undefined
  return {
    icon,
    processAppId,
    details: {
      appId: packaged ? processAppId : local ? "dev.mako.app.local" : "dev.mako.app.dev",
      appIconPath: packaged ? executable : icon,
      appIconIndex: 0,
      ...(relaunchCommand && { relaunchCommand, relaunchDisplayName: "Mako" }),
    },
  }
}

export function defaultProfile(env: NodeJS.ProcessEnv): boolean {
  return !env.MAKO_PROFILE && !env.MAKO_DATA_ROOT && !env.MAKO_CLIENT_ID
}

/** An isolated desktop must not claim the installed app's sign-in item or URL scheme. */
export function installedDesktop(packaged: boolean, background: boolean, env: NodeJS.ProcessEnv): boolean {
  return packaged && !background && defaultProfile(env)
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
