import { createHash } from "node:crypto"
import { dialog, type BrowserWindow, type WebFrameMain } from "electron"
import { hostWarn } from "@mako/host/base/host-log"
import { isDeskDocument } from "./desk-scheme.js"

/** Only generated bundle coordinates leave this module. Even a function name can come from a document. */
function locations(stack: string): string | undefined {
  const frames: string[] = []
  for (const line of stack.slice(0, 8192).split("\n")) {
    const match = /^\s*at (?:[^()]*\()?mako-app:\/\/desk\/assets\/([\w.-]{1,160}\.js):([1-9]\d{0,7}):([1-9]\d{0,7})\)?$/.exec(line)
    if (!match) continue
    const chunk = createHash("sha256").update(match[1]).digest("hex").slice(0, 12)
    frames.push(`${chunk}:${match[2]}:${match[3]}`)
    if (frames.length === 8) break
  }
  return frames.length ? frames.join(",") : undefined
}

type Frame = Pick<WebFrameMain, "isDestroyed" | "detached" | "url" | "collectJavaScriptCallStack">
const pending = new WeakSet<Frame>()

/** An idle frame may never answer. A timeout ends our wait but cannot cancel Electron's request. */
export async function deskStack(frame: Frame): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const live = () => !frame.isDestroyed() && !frame.detached && isDeskDocument(frame.url)
    if (!live() || pending.has(frame)) return
    const stack = frame.collectJavaScriptCallStack().finally(() => pending.delete(frame))
    pending.add(frame)
    const result = await Promise.race([
      stack,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 500) }),
    ])
    if (result && live()) return locations(result)
  } catch {
    // Never forward an exception or a rejected stack to the log or crash reporter.
  } finally {
    clearTimeout(timer)
  }
}

/** A frame can disappear or recover while this module loads or while Electron collects its stack. */
export async function logHang(window: BrowserWindow, pid: number, current: () => boolean): Promise<void> {
  if (!current()) return
  const frames = await deskStack(window.webContents.mainFrame)
  if (frames && current()) hostWarn("renderer", "hang stack", { window: window.id, pid, frames })
}

export async function confirmReload(window: BrowserWindow, directory: string): Promise<boolean> {
  const result = await dialog.showMessageBox(window, {
    type: "error",
    message: "This window crashed again",
    detail: `Mako stopped reloading this window. Reloading does not restart your agents. Local reports are in ${directory}.`,
    buttons: ["Keep window open", "Reload window"],
    defaultId: 0,
    cancelId: 0,
  })
  return result.response === 1
}
