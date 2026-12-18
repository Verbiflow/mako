import { contextBridge, ipcRenderer } from "electron"
import type { CardAsk, PERMISSION_CARD_CHANNEL } from "@mako/host/contracts/permission-card"

const CHANNEL: typeof PERMISSION_CARD_CHANNEL = "mako:permission-card"

/** The permission card page's one way to the main process (`src/permission-card/page.ts`, `permission-card-electron.ts`). */
contextBridge.exposeInMainWorld("makoPermissionCardHost", {
  ask: (ask: CardAsk) => ipcRenderer.send(CHANNEL, ask),
})
