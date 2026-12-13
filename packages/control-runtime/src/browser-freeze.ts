import { z } from "zod"
import { pageFunctionSource, surveyFrame } from "@mako/control/browser"
import type { BorrowedTab } from "./browser-service.js"
import type { FreezeStatus, FrozenFrame } from "./contracts/element-pick.js"
import { heavy } from "./heavy-packages.js"

const box = () => z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
const layout = z.lazy(() => box().extend({
  dpr: z.number().positive(), masks: z.array(box()).max(512),
  targets: z.array(box().extend({ tag: z.string().max(20) })).max(1200),
}))
const response = z.lazy(() => z.object({ result: z.object({ value: z.json() }) }))
const world = z.lazy(() => z.object({ executionContextId: z.number() }))
const tree = z.lazy(() => z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) }))

/** Redact on the host, before the image is returned even to the trusted desk. */
async function redact(data: string, view: z.infer<typeof layout>) {
  const sharp = await heavy.sharp.load("frozen review masks")
  const png = Buffer.from(data, "base64")
  const image = sharp(png, { limitInputPixels: 1600 * 1600 })
  const { width, height } = await image.metadata()
  if (!width || !height || Math.abs(width * view.height - height * view.width) > 2 * Math.max(view.width, view.height))
    throw new Error("The viewport changed.")
  if (!view.masks.length) return data
  const bytes = await image.removeAlpha().toColourspace("srgb").raw().toBuffer()
  for (const mask of view.masks) {
    const left = Math.max(0, Math.floor(mask.x * width / view.width) - 1)
    const top = Math.max(0, Math.floor(mask.y * height / view.height) - 1)
    const right = Math.min(width, Math.ceil((mask.x + mask.width) * width / view.width) + 1)
    const bottom = Math.min(height, Math.ceil((mask.y + mask.height) * height / view.height) + 1)
    for (let y = top; y < bottom; y++) bytes.fill(50, (y * width + left) * 3, (y * width + right) * 3)
  }
  return (await sharp(bytes, { raw: { width, height, channels: 3 } }).png().toBuffer()).toString("base64")
}

/** A private source check outlives capture. It must not close over image bytes. */
async function observe(tab: BorrowedTab, setup: AbortSignal) {
  const key = crypto.randomUUID()
  const target = tree.parse(await tab.send("Page.getFrameTree", {}, setup)).frameTree.frame
  const contextId = world.parse(await tab.send("Page.createIsolatedWorld", { frameId: target.id, worldName: "Mako frozen review" }, setup)).executionContextId
  const read = async (expression: string, timeout: AbortSignal) => {
    const reply = await tab.send("Runtime.evaluate", { expression, contextId, returnByValue: true }, timeout)
    return response.parse(reply).result.value
  }
  return {
    layout: async (timeout: AbortSignal) => layout.parse(await read(pageFunctionSource(surveyFrame.toString(), key), timeout)),
    check: async (lifetime: AbortSignal): Promise<FreezeStatus> => {
      if (!tab.current() || lifetime.aborted) return "gone"
      const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(3000)])
      try {
        const value = await read(`globalThis[${JSON.stringify(key)}]?.changed()`, deadline)
        if (deadline.aborted || !tab.current()) return "gone"
        return value === false ? "same" : "changed"
      } catch {
        return "gone"
      }
    },
    close: async () => {
      await read(`globalThis[${JSON.stringify(key)}]?.close(); true`, AbortSignal.timeout(1500)).catch(() => undefined)
    },
  }
}

export async function freezeFrame(tab: BorrowedTab, id: string, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  let monitor: Awaited<ReturnType<typeof observe>> | undefined
  const close = async () => {
    await monitor?.close()
    await tab.release()
  }
  try {
    monitor = await observe(tab, timeout)
    const view = await monitor.layout(timeout)
    const { width, height, x, y, targets, masks } = view
    const image = await tab.screenshot({ x: 0, y: 0, width, height }, timeout)
    if (await monitor.check(timeout) !== "same") throw new Error("The page changed during capture.")
    const png = await redact(image.data, view)
    timeout.throwIfAborted()
    if (png.length > 5_000_000) throw new Error("The frame exceeds the review budget.")
    signal.addEventListener("abort", () => void close(), { once: true })
    const frame: FrozenFrame = { id, png, width, height, x, y, targets, masks }
    // Capture has a short deadline. Later checks belong to the person's whole review.
    return { frame, check: monitor.check.bind(undefined, signal) }
  } catch (error) {
    await close()
    throw error
  }
}
