// Explicit regression fixture. Never imported by the desk.
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { ControlPreviewOverlay } from "@/components/inspector/control-preview-overlay"
import type { ControlPreview } from "@/lib/types"
import { getMako } from "@/lib/bridge"
import {
  controlPreviewStore,
  receiveControlActivity,
  watchControlPreview,
} from "@/state/control-preview"
import { toolStepped } from "@/state/tool-steps"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

installMockBridge()
const source = new URLSearchParams(location.search).get("source")
const canvas = document.createElement("canvas")
canvas.width = 640
canvas.height = 360
const painter = canvas.getContext("2d")!
// A page with colour, so a paused frame's treatment can be judged against a live one.
painter.fillStyle = "#f4f1ea"
painter.fillRect(0, 0, 640, 360)
painter.fillStyle = "#1f2a44"
painter.fillRect(0, 0, 640, 48)
painter.fillStyle = "#e8553d"
painter.fillRect(40, 88, 180, 44)
painter.fillStyle = "#3a7bd5"
painter.fillRect(40, 160, 560, 150)
painter.fillStyle = "#fff"
painter.font = "bold 20px sans-serif"
painter.fillText("Checkout", 92, 117)
let image: NonNullable<ControlPreview["frame"]>["image"] = {
  mimeType: "image/png",
  bytes: Uint8Array.from(atob(canvas.toDataURL().split(",")[1]!), char => char.charCodeAt(0)),
}
const bridge = getMako()
let frame = 0
// Once set, each read advances the host's source sequence by `step` frames at 60 fps.
let sequence: number | undefined
let step = 1
let sourceAt = 0
// Between turns the host answers with the last frame, paused, and no window.
let paused = false
bridge.nativeWindowVideo = Boolean(source)
bridge.controlPreviewSource = async () => source
bridge.controlPreview = async (id) => {
  // A streaming host answers a held read once its source has a newer frame: at the source's pace, in a later task.
  // Answering at once kept the watcher reading in one chain of microtasks, so the page could stop painting.
  if (sequence !== undefined) await new Promise((resolve) => setTimeout(resolve, (step * 1000) / 60))
  if (sequence !== undefined) {
    sequence += step
    sourceAt += (step * 1000) / 60
  }
  return {
    activity: {
      conversationId: id,
      kind: source && id === "one" ? "computer" : "browser",
      operation: "observe",
      status: "running",
      target: id,
      updatedAt: 1,
    },
    frame: {
      id: `${id}:${frame++}`,
      image,
      capturedAt: sequence === undefined ? Date.now() : sourceAt,
      sequence,
    },
    window: source && id === "one" && !paused ? { pid: 1, windowId: 1 } : undefined,
    paused,
  }
}
const container = document.getElementById("root")!
container.className = "p-8"
const output = document.createElement("pre")
output.id = "result"
output.textContent = "Running"
const panes = document.createElement("div")
panes.className = "flex gap-4"
// Panes first: a growing log must not scroll the overlay out of view.
container.append(panes, output)
const root = createRoot(panes)
function render(second: boolean) {
  flushSync(() =>
    root.render(
      <>
        <div
          data-pane="one"
          style={{ height: 384, width: 384 }}
          className="relative overflow-hidden border border-border"
        >
          <ControlPreviewOverlay conversationId="one" />
        </div>
        {second && (
          <div
            data-pane="two"
            style={{ height: 384, width: 384 }}
            className="relative overflow-hidden border border-border"
          >
            <ControlPreviewOverlay conversationId="two" />
          </div>
        )}
      </>
    )
  )
}
function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message)
  output.textContent += `\nPASS ${message}`
}
async function until(test: () => boolean) {
  const deadline = Date.now() + 12_000
  while (!test()) {
    if (Date.now() > deadline) {
      const state = controlPreviewStore.get()
      throw new Error(
        `Preview fixture timed out waiting for ${test.toString().slice(0, 160)}; ` +
          `cards ${panes.querySelectorAll("section").length}, hidden ${document.hidden}, ` +
          `viewport ${innerWidth}×${innerHeight}, previews [${Object.keys(state.previews).join(",")}], ` +
          `activities [${Object.keys(state.activities).join(",")}], reads ${frame}`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
async function run() {
  receiveControlActivity({
    conversationId: "one",
    kind: "browser",
    operation: "observe",
    status: "running",
    target: "one",
    updatedAt: 1,
  })
  receiveControlActivity({
    conversationId: "two",
    kind: "browser",
    operation: "observe",
    status: "running",
    target: "two",
    updatedAt: 1,
  })
  render(true)
  await until(() => panes.querySelectorAll("section").length === 2)
  for (const pane of panes.querySelectorAll("[data-pane]")) {
    const bounds = pane.getBoundingClientRect()
    const preview = pane.querySelector("section")!.getBoundingClientRect()
    check(
      preview.left >= bounds.left &&
        preview.right <= bounds.right &&
        preview.top >= bounds.top &&
        preview.bottom <= bounds.bottom,
      `Preview stays within task ${pane.getAttribute("data-pane")}`
    )
  }
  check(
    controlPreviewStore.get().previews.one?.activity.conversationId === "one" &&
      controlPreviewStore.get().previews.two?.activity.conversationId === "two",
    "Two tasks retain their own frames"
  )
  const closeInspector = watchControlPreview("one")
  closeInspector()
  check(
    Boolean(controlPreviewStore.get().previews.one),
    "Closing another consumer preserves the chat preview"
  )
  render(false)
  await until(() => !controlPreviewStore.get().previews.two)
  check(
    Boolean(controlPreviewStore.get().previews.one),
    "Closing another task preserves this task"
  )
  const pane = panes.querySelector('[data-pane="one"]')!
  const lastView = () => pane.querySelector('[role="status"][aria-label$="last view, not live"]')
  paused = true
  receiveControlActivity({ conversationId: "one", kind: "browser", operation: "observe", status: "observed", target: "one", updatedAt: 2 })
  await until(() => Boolean(lastView()))
  const pausedAt = frame
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  check(
    frame === pausedAt && !pane.querySelector(".control-preview-rim") && Boolean(pane.querySelector('canvas[role="img"]')),
    "Between turns the card keeps its last frame, marked Last view, and reads nothing"
  )
  paused = false
  receiveControlActivity({ conversationId: "one", kind: "browser", operation: "click", status: "running", target: "one", updatedAt: 3 })
  await until(() => !lastView() && frame > pausedAt && Boolean(pane.querySelector(".control-preview-rim")))
  check(panes.querySelectorAll("section").length === 1, "The next action resumes the same card in place")
  // A running call's step that says what it does is the caption over the picture, and goes with the call.
  toolStepped("one", { steps: [{ call: "observe", phase: "done" }, { call: "click e3", say: "Open the billing page", phase: "running" }], total: 2 })
  await until(() => Boolean(pane.querySelector("[data-control-preview-say]")))
  check(pane.querySelector("[data-control-preview-say]")?.textContent === "Open the billing page", "The running action's caption shows over its live view")
  check(!pane.querySelector("[data-control-preview-rate]"), "The caption stands where the frame rate would")
  toolStepped("one", null)
  await until(() => !pane.querySelector("[data-control-preview-say]"))
  check(true, "The caption goes once its call answered")
  if (source) {
    const video = panes.querySelector("video")!
    await until(() => video.videoWidth > 0)
    const time = video.currentTime
    await until(() => video.currentTime > time + 0.5)
    check(
      video.videoWidth > 0,
      "Native window video advances in the production chat preview"
    )
  }
  const settled = async () => {
    await Promise.all(pane.querySelector("section")!.getAnimations().map((animation) => animation.finished))
    return pane.querySelector("section")!.getBoundingClientRect()
  }
  const small = await settled()
  pane.querySelector<HTMLButtonElement>('[aria-label="Enlarge preview"]')!.click()
  await until(() => Boolean(pane.querySelector('[aria-label="Shrink preview"]')))
  const large = await settled()
  const paneBox = pane.getBoundingClientRect()
  check(
    large.width > small.width * 1.1 &&
      large.left >= paneBox.left && large.right <= paneBox.right &&
      large.top >= paneBox.top && large.bottom <= paneBox.bottom,
    `Enlarging grows the preview inside its task (${Math.round(small.width)} → ${Math.round(large.width)} px wide)`
  )
  check(document.activeElement === pane.querySelector("section"), "Enlarging moves focus to the enlarged card")
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  await until(() => Boolean(pane.querySelector('[aria-label="Enlarge preview"]')))
  const back = await settled()
  check(
    controlPreviewStore.get().zoomed === null && Math.abs(back.width - small.width) < 1,
    "Esc returns the preview to its corner"
  )
  check(document.activeElement === pane.querySelector('[aria-label="Enlarge preview"]'), "Shrinking gives focus back to what enlarged it")
  pane.querySelector<HTMLButtonElement>('[aria-label="Enlarge preview"]')!.click()
  await until(() => Boolean(pane.querySelector(".control-preview-scrim")))
  pane.querySelector<HTMLElement>(".control-preview-scrim")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
  await until(() => Boolean(pane.querySelector('[aria-label="Enlarge preview"]')))
  check(controlPreviewStore.get().zoomed === null, "A press outside the enlarged preview shrinks it")
  panes.querySelector<HTMLButtonElement>('[aria-label="Hide preview"]')!.click()
  // The card leaves toward its corner first; its frame goes with its watch once it has.
  await until(() => !panes.querySelector("section") && !controlPreviewStore.get().previews.one)
  check(true, "Dismissal releases the preview frame")
  check(
    Boolean(panes.querySelector("button")),
    "Dismissed preview can be reopened inside the same task"
  )
  if (!source) {
    const large = document.createElement("canvas")
    large.width = 1920
    large.height = 1080
    const draw = large.getContext("2d")!
    draw.fillStyle = "#2a6"
    draw.fillRect(0, 0, 1920, 1080)
    draw.fillStyle = "#fff"
    draw.font = "96px sans-serif"
    draw.fillText("1920 × 1080 source", 120, 540)
    const blob = await new Promise<Blob>((resolve) => large.toBlob((value) => resolve(value!), "image/jpeg", 0.9))
    image = { mimeType: "image/jpeg", bytes: new Uint8Array(await blob.arrayBuffer()) }
    const displayed = () => {
      const viewer = panes.querySelector<HTMLCanvasElement>('canvas[role="img"]')
      if (!viewer?.style.aspectRatio) return undefined
      const box = viewer.getBoundingClientRect()
      const scale = Math.min((box.width * devicePixelRatio) / 1920, (box.height * devicePixelRatio) / 1080, 1)
      return { viewer, width: Math.round(1920 * scale), height: Math.round(1080 * scale) }
    }
    const holds = () => {
      const value = displayed()
      return Boolean(value && Math.abs(value.viewer.width - value.width) <= 1 && Math.abs(value.viewer.height - value.height) <= 1)
    }
    panes.querySelector<HTMLButtonElement>("button")!.click()
    await until(holds)
    const { viewer } = displayed()!
    const width = viewer.width
    check(width < 1920, `Viewer holds its displayed device pixels (${width}×${viewer.height} at DPR ${devicePixelRatio})`)
    const reads = frame
    viewer.style.width = "50%"
    await until(() => holds() && viewer.width < width)
    check(frame === reads, `Resizing repaints the held frame at ${displayed()!.viewer.width}×${displayed()!.viewer.height} without another read`)

    const label = () => panes.querySelector<HTMLElement>("[data-control-preview-rate]")
    let updatedAt = 2
    const pulse = setInterval(() => receiveControlActivity({
      conversationId: "one",
      kind: "browser",
      operation: "observe",
      status: "running",
      target: "one",
      updatedAt: updatedAt++,
    }), 40)
    try {
      check(!label(), "A viewer at the full rate shows no rate")
      sequence = 0
      step = 2
      await until(() => label()?.textContent === "30 of 60 fps").catch((error) => {
        throw new Error(`${String(error)}; label ${label()?.textContent ?? "absent"}`)
      })
      const card = panes.querySelector("section")!.getBoundingClientRect()
      const mark = panes.querySelector('[role="status"]')!.getBoundingClientRect()
      const shown = label()!.getBoundingClientRect()
      check(
        shown.left >= card.left && shown.right <= card.right && shown.bottom <= card.bottom && shown.top >= mark.bottom,
        "A viewer painting every other source frame shows 30 of 60 fps inside the card"
      )
      step = 1
      await until(() => !label())
      check(true, "Returning to the full rate removes the label")
    } finally {
      clearInterval(pulse)
    }
  }
  output.dataset.status = "passed"
}
void run().catch((error) => {
  output.textContent += `\nFAIL ${String(error)}`
  output.dataset.status = "failed"
})
