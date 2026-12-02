import { app, dialog } from "electron"
import type { DeviceGrantPrompt } from "@mako/host/contracts/desktop-channel"

/**
 * The native prompt for a Thread elsewhere's first use of this computer (`device-grant-request`): drawn by the system,
 * in front of everything, so nothing on a page or in a Thread can draw it or answer it. A name the cloud gave is said
 * as one it gave, not one this computer checked.
 */
export async function askDeviceGrant(prompt: DeviceGrantPrompt, focus: () => void): Promise<"thread" | "apex" | "deny" | "dismissed"> {
  focus()
  if (process.platform === "darwin") app.dock?.bounce("critical")
  const who = prompt.apex ? `${prompt.label} (Apex ${prompt.apex})` : prompt.label
  const buttons = ["Allow for this Thread", ...(prompt.apex ? ["Allow for this Apex for 30 days"] : []), "Don't allow"]
  const answer = await dialog.showMessageBox({
    type: "question",
    title: "Mako",
    message: `Let ${who} use ${prompt.device}?`,
    detail: [
      `${prompt.from === "cloud" ? "A Thread in the cloud" : `A Thread on ${prompt.place}`} wants to ${prompt.needs} here.`,
      prompt.verified ? "" : "Its name was given by Mako's cloud and wasn't checked by this computer.",
      "Allowing it for this Thread lasts 7 days. You can revoke it any time in Settings › Devices.",
    ].filter(Boolean).join("\n\n"),
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    noLink: true,
  })
  if (answer.response === 0) return "thread"
  if (prompt.apex && answer.response === 1) return "apex"
  return "deny"
}
