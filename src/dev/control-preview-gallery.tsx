// Explicit design fixture: every state of the live preview card at rest, side by side, over a transcript-like pane.
// Never imported by the desk. Serve with `npm run dev:fixtures` and open
// /scripts/control-preview-gallery.html (add ?theme=light for the light look, &only=<state> for one pane, &live for a
// picture that changes every frame).
import { createRoot } from "react-dom/client"
import { ControlPreviewOverlay } from "@/components/inspector/control-preview-overlay"
import type { ControlPreview } from "@/lib/types"
import { getMako } from "@/lib/bridge"
import { receiveControlActivity } from "@/state/control-preview"
import { toolStepped } from "@/state/tool-steps"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

installMockBridge()
const query = new URLSearchParams(location.search)
document.documentElement.classList.toggle("light", query.get("theme") === "light")

/** A page with small type and fine edges, so a blurry or letterboxed paint shows. */
function page(tick: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = 1440
  canvas.height = 900
  const draw = canvas.getContext("2d")!
  draw.fillStyle = "#fbfaf7"
  draw.fillRect(0, 0, 1440, 900)
  draw.fillStyle = "#16203a"
  draw.fillRect(0, 0, 1440, 64)
  draw.fillStyle = "#fff"
  draw.font = "600 22px system-ui, sans-serif"
  draw.fillText("Acme Billing", 32, 40)
  draw.font = "16px system-ui, sans-serif"
  for (const [index, word] of ["Overview", "Invoices", "Customers", "Settings"].entries())
    draw.fillText(word, 820 + index * 140, 40)
  draw.fillStyle = "#1c1c1c"
  draw.font = "600 40px system-ui, sans-serif"
  draw.fillText("Invoices", 64, 140)
  draw.font = "16px system-ui, sans-serif"
  draw.fillStyle = "#555"
  draw.fillText("Every invoice this workspace sent in the last 30 days.", 64, 172)
  draw.fillStyle = "#e8553d"
  draw.fillRect(1196, 104, 180, 48)
  draw.fillStyle = "#fff"
  draw.font = "600 17px system-ui, sans-serif"
  draw.fillText("New invoice", 1236, 134)
  for (let row = 0; row < 12; row++) {
    const y = 220 + row * 52
    draw.fillStyle = row % 2 ? "#fff" : "#f3f1ec"
    draw.fillRect(64, y, 1312, 52)
    draw.fillStyle = "#222"
    draw.font = "15px system-ui, sans-serif"
    draw.fillText(`INV-${String(2041 + row).padStart(5, "0")}`, 88, y + 32)
    draw.fillText(["Northwind", "Globex", "Initech", "Umbrella", "Hooli", "Vandelay"][row % 6]!, 300, y + 32)
    draw.fillText(`$${(1290 + row * 317).toLocaleString("en-US")}.00`, 760, y + 32)
    draw.fillStyle = row % 3 ? "#2f8f5b" : "#b7791f"
    draw.fillText(row % 3 ? "Paid" : "Due", 1000, y + 32)
  }
  // A marker that moves, so a live picture visibly changes.
  draw.fillStyle = "#3a7bd5"
  draw.fillRect(64 + ((tick * 8) % 1240), 880, 72, 8)
  return canvas
}
async function encode(canvas: HTMLCanvasElement): Promise<NonNullable<ControlPreview["frame"]>["image"]> {
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/jpeg", 0.9))
  return { mimeType: "image/jpeg", bytes: new Uint8Array(await blob.arrayBuffer()) }
}

type State = "live" | "computer" | "paused" | "stale" | "zoomed"
const states: State[] = query.get("only") ? [query.get("only") as State] : ["live", "computer", "paused", "stale", "zoomed"]
const image = await encode(page(0))
const live = query.has("live")
let tick = 0
const reads = new Map<string, number>()
const bridge = getMako()
bridge.controlPreview = async (id) => {
  const state = id as State
  const count = (reads.get(id) ?? 0) + 1
  reads.set(id, count)
  if (state === "stale" && count > 1) throw new Error("The fixture's host is slow")
  const picture = live && state !== "paused" ? await encode(page(++tick)) : image
  return {
    activity: {
      conversationId: id,
      kind: state === "computer" ? "computer" : "browser",
      operation: state === "computer" ? "click" : "observe",
      status: state === "paused" ? "observed" : "running",
      target: id,
      updatedAt: 1,
    },
    frame: { id: `${id}:${live ? tick : 0}`, image: picture, capturedAt: Date.now() },
    paused: state === "paused",
  }
}

const root = document.getElementById("root")!
root.className = "flex flex-wrap gap-6 bg-shell p-6"
const transcript = (
  <div aria-hidden className="flex flex-col gap-3 p-6 text-body text-muted-foreground">
    <p className="text-foreground">Check that a new invoice can be created from the billing page.</p>
    <p>I’ll open the billing page in the browser, find the invoices list and create one from there.</p>
    <p>Opening the page now. The list shows twelve invoices from the last thirty days, newest first.</p>
    <p>The New invoice button is at the top right. Pressing it should open the form.</p>
  </div>
)
createRoot(root).render(
  <>
    {states.map((state) => (
      <div
        key={state}
        data-pane={state}
        style={{ width: Number(query.get("width") ?? 560), height: Number(query.get("height") ?? 420) }}
        className="relative overflow-hidden bg-background"
      >
        {transcript}
        <ControlPreviewOverlay conversationId={state} />
      </div>
    ))}
  </>
)
for (const state of states) {
  receiveControlActivity({
    conversationId: state,
    kind: state === "computer" ? "computer" : "browser",
    operation: state === "computer" ? "click" : "observe",
    status: state === "paused" ? "observed" : "running",
    target: state,
    updatedAt: 1,
  })
}
toolStepped("live", { steps: [{ call: "observe", phase: "done" }, { call: "click e3", say: "Open the New invoice form", phase: "running" }], total: 2 })
toolStepped("zoomed", { steps: [{ call: "click e3", say: "Open the New invoice form", phase: "running" }], total: 1 })
if (states.includes("zoomed")) {
  const enlarge = async () => {
    for (let tries = 0; tries < 200; tries++) {
      const button = document.querySelector<HTMLButtonElement>('[data-pane="zoomed"] [aria-label="Enlarge preview"]')
      if (button) return button.click()
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  if (!query.has("nozoom")) void enlarge()
}
document.body.dataset.galleryReady = ""
