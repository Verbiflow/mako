import { contextBridge, ipcRenderer, webUtils } from "electron"
// The bridge alone: the other contracts' schemas are values, and bundling
// them would put all of zod into every renderer's preload.
import { interruptionWords, type HostInterruption, type RecoveryHold } from "@mako/host/contracts/host-connection"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { TerminalEvent } from "@mako/host/contracts/terminal"
import { resolveDeskPreviewUrl } from "@mako/host/contracts/desk-url"
import { answerCrossesEncoded, decodeRuntimeEvent, decodeRuntimeValue } from "@mako/host/contracts/runtime-value"

// Sandboxed Electron preloads have Chromium's location even though this
// compiler project uses Node libraries rather than the full DOM library.
declare const location: { readonly href: string }

const clientId = process.argv.find((argument) => argument.startsWith("--mako-client="))?.slice("--mako-client=".length)
const api = createMakoBridge({
  nativeWindowVideo: true,
  // Main sends each answer as the host encoded it (`answerCrossesEncoded`); this decodes it, once.
  invoke: async (channel, ...args) => {
    if (!answerCrossesEncoded(channel)) return ipcRenderer.invoke(channel, ...args)
    const answer: string | undefined | HostInterruption | RecoveryHold = await ipcRenderer.invoke(channel, ...args)
    if (answer instanceof Object) {
      // A held Thread needs its typed outcome in the page. Error loses both fields across context isolation.
      if (answer.interruption === "held") throw answer
      throw new Error(interruptionWords(answer))
    }
    return decodeRuntimeValue(answer)
  },
  // Events cross as their producer's JSON text too; this decodes each once.
  onEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, payload: string) =>
      listener(decodeRuntimeEvent<HostEvent>(payload))
    ipcRenderer.on("mako:event", receive)
    return () => {
      ipcRenderer.removeListener("mako:event", receive)
    }
  },
  onTerminalEvent: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      payload: string
    ) => listener(decodeRuntimeEvent<TerminalEvent>(payload))
    ipcRenderer.on("mako:terminal-event", receive)
    return () => {
      ipcRenderer.removeListener("mako:terminal-event", receive)
    }
  },
  resolveFileUrl: (url) => {
    return resolveDeskPreviewUrl(url, location.href, clientId)
  },
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || null
    } catch {
      return null
    }
  },
})
contextBridge.exposeInMainWorld("mako", api)

// Windows draws the caption buttons over the title strip (`titleBarOverlay`); they take the renderer's theme, which
// the main process can't see, so this reports it whenever the root's `light` class changes.
interface ThemeRoot { classList: { contains(name: string): boolean } }
interface ThemeDocument { documentElement: ThemeRoot | null; addEventListener(type: "DOMContentLoaded", listener: () => void): void }
declare const document: ThemeDocument
declare class MutationObserver {
  constructor(callback: () => void)
  observe(target: ThemeRoot, options: { attributes: boolean; attributeFilter: string[] }): void
}
if (process.platform === "win32") {
  let reported: string | undefined
  const report = () => {
    const theme = document.documentElement?.classList.contains("light") ? "light" : "dark"
    if (theme === reported) return
    reported = theme
    ipcRenderer.send("mako:window-theme", theme)
  }
  document.addEventListener("DOMContentLoaded", () => {
    report()
    if (document.documentElement) new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  })
}
