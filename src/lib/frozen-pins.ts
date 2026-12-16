import { z } from "zod"
import type { FrozenBox, FrozenFrame, PickedElement } from "@mako/host/contracts/element-picks"
import type { ContextInput, ElementDetail } from "./context-detail"

export type PinTarget = FrozenBox & { tag: string } & Partial<Pick<PickedElement, "role" | "component" | "source" | "selector">>
export interface FrozenPin {
  id: string
  frame: string
  target: PinTarget
  image: Blob
  note: string
  includeDetails?: boolean
}

export const PIN_LIMIT = 10
const area = (box: FrozenBox) => box.width * box.height

export function pinProblem(frame: FrozenFrame, target: PinTarget, pins: readonly FrozenPin[]): string | undefined {
  if (pins.length >= PIN_LIMIT) return "Remove a pin to add another."
  const { x, y, width, height } = target
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || x + width > frame.width ||
      y + height > frame.height || width < 6 || height < 6) return "Choose a larger area inside the frame."
  if (frame.masks.some((box) => x < box.x + box.width && y < box.y + box.height && x + width > box.x && y + height > box.y))
    return "This area includes hidden content. Choose a smaller area."
  if (pins.reduce((sum, pin) => sum + area(pin.target), area(target)) > area(frame) * 0.6)
    return "Choose smaller areas to keep the rest of the frame private."
  if (pins.some(({ target: box }) => box.x === x && box.y === y && box.width === width && box.height === height))
    return "This area already has a pin."
  return undefined
}

export function targetAt(targets: readonly PinTarget[], x: number, y: number) {
  let best: PinTarget | undefined
  for (const box of targets)
    if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height && (!best || area(box) <= area(best)))
      best = box
  return best
}

/** Everything is in frozen CSS pixels, even on a resized desk or a downsampled high-DPI capture. */
export async function cutPin(frame: FrozenFrame, image: HTMLImageElement, target: PinTarget, pins: readonly FrozenPin[]): Promise<FrozenPin> {
  const problem = pinProblem(frame, target, pins)
  if (problem) throw new Error(problem)
  const sx = image.naturalWidth / frame.width
  const sy = image.naturalHeight / frame.height
  const x = Math.ceil(target.x * sx)
  const y = Math.ceil(target.y * sy)
  const w = Math.floor((target.x + target.width) * sx) - x
  const h = Math.floor((target.y + target.height) * sy) - y
  if (w < 2 || h < 2 || w * h >= image.naturalWidth * image.naturalHeight)
    throw new Error("Choose a larger area inside the frame.")
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  try {
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Can’t read the frame. Freeze the page again.")
    context.drawImage(image, x, y, w, h, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"))
    if (!blob?.size) throw new Error("Couldn’t make the crop. Select the area again.")
    return { id: crypto.randomUUID(), frame: frame.id, target, image: blob, note: "" }
  } finally {
    canvas.width = canvas.height = 0
  }
}

const PinEvidence = z.object({
  role: z.string().regex(/^[a-z-]{1,40}$/).optional().catch(undefined),
  component: z.string().regex(/^[A-Za-z_$][\w$.]{0,79}$/).optional().catch(undefined),
  selector: z.string().regex(/^[\w.#:() >~-]{1,200}$/).optional().catch(undefined),
  source: z.object({
    file: z.string().regex(/^[\w.-][\w./-]{0,199}$/).refine(file => !file.split("/").includes("..")),
    line: z.int().positive().optional(),
    column: z.int().positive().optional(),
  }).optional().catch(undefined),
})

/** Evidence belongs to one target in the original capture. Never match by coordinates or look at the live page. */
export function pinDetails(frame: FrozenFrame, target: PinTarget) {
  if (target.tag === "region" || !frame.targets.includes(target)) return
  const { role, component, selector, source } = PinEvidence.parse(target)
  const details = { ...(role && { role }), ...(component && { component }), ...(selector && { selector }), ...(source && { source }) }
  return Object.keys(details).length ? details : undefined
}

/** The editor previews these very files. The frame, local IDs and page content never become fields. */
export function pinInputs(frame: FrozenFrame, pins: readonly FrozenPin[]): Array<ContextInput & { image: File; detail: ElementDetail }> {
  const ids = new Set<string>()
  return pins.map((pin, index) => {
    if (!pin.id || ids.has(pin.id) || pin.frame !== frame.id || !pin.note.trim() || pin.note.length > 2000 || !pin.image.size || pin.image.type !== "image/png" || pinProblem(frame, pin.target, pins.slice(0, index)))
      throw new Error("This pin doesn’t belong to the frame.")
    ids.add(pin.id)
    const { tag, x, y, width, height } = pin.target
    if (!/^[a-z][a-z0-9-]{0,19}$/i.test(tag) || (tag !== "region" && !frame.targets.includes(pin.target)))
      throw new Error("Choose an element in the frozen view.")
    const label = `Pin ${index + 1} · ${tag}`
    return {
      label,
      feedback: { kind: "pin", id: pin.id, frame: frame.id },
      image: new File([pin.image], `pin-${index + 1}.png`, { type: "image/png" }),
      detail: {
        kind: "element", title: `Frozen view · ${frame.width} × ${frame.height}`, url: "", selector: null,
        tag, name: label, comment: pin.note.trim(), html: "", styles: "",
        ...(pin.includeDetails && pinDetails(frame, pin.target)),
        box: { x: Math.round(frame.x + x), y: Math.round(frame.y + y), width, height },
      },
    }
  })
}
