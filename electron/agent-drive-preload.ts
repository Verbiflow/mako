import { contextBridge, ipcRenderer } from "electron"
// Types alone, and the channel's name as a literal: the page's preload carries nothing else.
import type { AGENT_DRIVE_CHANNEL, AgentDriveBarMessage } from "@mako/host/contracts/agent-drive"

const CHANNEL: typeof AGENT_DRIVE_CHANNEL = "mako:agent-drive"

/** The drive bar's one way to the main process (`src/agent-drive/page.ts`, `agent-drive-electron.ts`). */
contextBridge.exposeInMainWorld("makoAgentDriveBar", {
  say: (message: AgentDriveBarMessage) => ipcRenderer.send(CHANNEL, message),
})
