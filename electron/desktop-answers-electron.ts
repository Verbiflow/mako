import { app, shell, type BrowserWindow } from "electron"
import { electronPrivacy } from "./computer-permissions-electron.js"
import type { DesktopFrame } from "@mako/host/contracts/desktop-channel"
import type { DeskPage } from "@mako/host/control/desk-browser"
import { deskPageForWindow } from "./desk-browser-window.js"
import { askDeviceGrant } from "./device-grant-prompt.js"
import type { DesktopHandlers } from "./desktop-link.js"
import { electronWindowCapturer } from "./window-capture-electron.js"
import type { PermissionGuide } from "./permission-card-electron.js"

export interface DeskPageAnswersInput {
  /** A hidden window on the desk for agents to drive, already loading its preview. */
  agentView(previewId: string): Promise<BrowserWindow>
  /** A frame for the host about a window it drives. */
  frame(frame: DesktopFrame): void
}

export interface DeskPageAnswers {
  handlers: DesktopHandlers
  /** Close the windows made for a host that went away; it no longer drives them. */
  forget(): void
  /** A window's web contents, by the page id the host knows it by, for live video to capture. */
  contents(page: string): Electron.WebContents | undefined
}

/** The hidden desk windows agents drive, which the desktop and the agent views app both make (`desktop-link.ts`). */
export function deskPageAnswers({ agentView, frame }: DeskPageAnswersInput): DeskPageAnswers {
  const pages = new Map<string, DeskPage>()
  const windows = new Map<string, BrowserWindow>()
  return {
    handlers: {
      "desk-page-create": async ({ previewId }) => {
        const window = await agentView(previewId)
        const page = deskPageForWindow(window)
        pages.set(page.id, page)
        windows.set(page.id, window)
        page.onMessage((method, params) => frame({ kind: "page", page: page.id, message: { method, params } }))
        const state = () => frame({ kind: "page", page: page.id, state: { url: page.url(), title: page.title() } })
        window.webContents.on("did-navigate", state)
        window.webContents.on("did-navigate-in-page", state)
        window.webContents.on("page-title-updated", state)
        page.onDestroyed(() => {
          pages.delete(page.id)
          windows.delete(page.id)
          frame({ kind: "page", page: page.id, destroyed: true })
        })
        return { page: page.id, url: page.url(), title: page.title() }
      },
      "desk-page-send": ({ page, method, params }) => {
        const target = pages.get(page)
        if (!target) return Promise.reject(new Error("That window closed."))
        return target.send(method, params)
      },
      "desk-page-destroy": async ({ page }) => {
        pages.get(page)?.destroy()
        return null
      },
    },
    forget: () => {
      for (const page of pages.values()) page.destroy()
      pages.clear()
      windows.clear()
    },
    contents: (page) => {
      const window = windows.get(page)
      return window && !window.isDestroyed() ? window.webContents : undefined
    },
  }
}

/**
 * The grants' readers, loaded at the host's first ask: they reach the host's application and Git domains and the
 * control runtime, which a window never needs to open.
 */
const permissionReaders = () => Promise.all([import("@mako/host/control/computer-permissions"), import("@mako/control-runtime/desktop")])

/** What only the desktop app the person opened can answer about their Mac: Mako.app's grants and the windows on its screen. */
export function machineAnswers(focus: () => void, directory?: string): DesktopHandlers {
  const granted = { packaged: app.isPackaged, appRoot: app.getAppPath() }
  let guide: Promise<PermissionGuide> | undefined
  // On a Mac, asking for the grants shows the card beside System Settings (`permission-card-electron.ts`).
  const permissionGuide = (directory: string) => (guide ??= import("./permission-card-electron.js").then((card) => card.appPermissionGuide(directory, granted)))
  return {
    "computer-permissions": async () => {
      const [{ computerPermissions }, { linuxDesktop }] = await permissionReaders()
      return computerPermissions(granted, electronPrivacy, linuxDesktop())
    },
    "computer-permissions-request": async () => {
      const [{ computerPermissions, requestComputerPermissions }, { linuxDesktop }] = await permissionReaders()
      if (process.platform === "darwin" && directory) {
        await (await permissionGuide(directory)).guide()
        return computerPermissions(granted, electronPrivacy, linuxDesktop())
      }
      return requestComputerPermissions(granted, electronPrivacy, { focus, openUrl: (url) => shell.openExternal(url) })
    },
    "window-thumbnails": () => electronWindowCapturer.windows(),
    "window-source": ({ windowId }) => electronWindowCapturer.source(windowId),
    "window-icon": async ({ windowId }) => (await electronWindowCapturer.icon?.(windowId)) ?? null,
    "device-grant-request": (prompt) => askDeviceGrant(prompt, focus),
  }
}
