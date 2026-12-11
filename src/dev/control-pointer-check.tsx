// Explicit live-view fixture. Never imported by the desk. A proof or test drives a real tab elsewhere and pushes its
// frames and the agent's pointer here (`window.makoLive`); this page shows them in the real preview card, as the
// person watching a Thread sees it.
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { ControlPreviewOverlay } from "@/components/inspector/control-preview-overlay"
import type { ControlPointer, ControlPreview } from "@/lib/types"
import { getMako } from "@/lib/bridge"
import { receiveControlActivity, zoomControlPreview } from "@/state/control-preview"
import { receiveControlPointer } from "@/state/control-pointer"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

installMockBridge()
const ID = "live"
let latest: NonNullable<ControlPreview["frame"]> | undefined
let sequence = 0
let paused = false
let operation = "observe"
const waiting = new Set<() => void>()
const bridge = getMako()
bridge.controlPreview = async (_id, _watching, _watcher, _demand, asked) => {
  // A held read: answered when a newer frame than the one the card holds comes, or after a second.
  if (asked !== undefined && asked === latest?.id)
    await new Promise<void>((resolve) => {
      const done = () => {
        waiting.delete(done)
        resolve()
      }
      waiting.add(done)
      setTimeout(done, 1_000)
    })
  return latest
    ? { activity: { conversationId: ID, kind: "browser", operation, status: "running", target: ID, updatedAt: 1 }, frame: latest, paused }
    : null
}

declare global {
  interface Window {
    makoLive: {
      frame(base64: string, capturedAt: number): void
      pointer(pointer: Omit<ControlPointer, "conversationId">): void
      zoom(on: boolean): void
      theme(name: "light" | "dark"): void
      operation(name: string): void
      pause(on: boolean): void
    }
  }
}
window.makoLive = {
  frame(base64, capturedAt) {
    latest = {
      id: `${ID}:${++sequence}`,
      image: { mimeType: "image/jpeg", bytes: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)) },
      capturedAt,
      sequence,
    }
    // Each one removes itself; a Set iterates safely past deletions.
    for (const done of waiting) done()
  },
  pointer: (pointer) => receiveControlPointer({ conversationId: ID, ...pointer }),
  zoom: (on) => zoomControlPreview(on ? ID : null),
  theme: (name) => document.documentElement.classList.toggle("light", name === "light"),
  operation(name) {
    operation = name
    receiveControlActivity({ conversationId: ID, kind: "browser", operation: name, status: "running", target: ID, updatedAt: Date.now() })
  },
  pause(on) {
    paused = on
    receiveControlActivity({ conversationId: ID, kind: "browser", operation, status: on ? "observed" : "running", target: ID, updatedAt: Date.now() })
  },
}
const container = document.getElementById("root")!
document.body.className = "bg-background text-foreground"
container.className = "h-screen w-screen p-6"
const root = createRoot(container)
receiveControlActivity({ conversationId: ID, kind: "browser", operation, status: "running", target: ID, updatedAt: 1 })
flushSync(() =>
  root.render(
    <div data-pane className="relative h-full w-full overflow-hidden bg-background [box-shadow:inset_0_0_0_0.5px_var(--hairline)]">
      <div className="absolute inset-x-10 top-10 space-y-4 text-muted-foreground">
        <div className="h-4 w-2/5 bg-muted" />
        <div className="h-4 w-3/5 bg-muted" />
        <div className="h-4 w-1/3 bg-muted" />
      </div>
      <ControlPreviewOverlay conversationId={ID} />
    </div>
  )
)
