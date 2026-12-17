import type { FrozenBox, FrozenFrame } from "@mako/host/contracts/element-picks"
import type { ContextInput, ElementDetail } from "./context-detail"

export type PinTarget = FrozenBox & { tag: string }
export interface FrozenPin {
  id: string
  frame: string
  target: PinTarget
  image: Blob
  note: string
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

/** The editor previews these very files. The frame, local IDs and page content never become fields. */
export function pinInputs(frame: FrozenFrame, pins: readonly FrozenPin[]): Array<ContextInput & { image: File; detail: ElementDetail }> {
  return pins.map((pin, index) => {
    if (pin.frame !== frame.id || !pin.note.trim() || pin.note.length > 2000 || !pin.image.size || pin.image.type !== "image/png" || pinProblem(frame, pin.target, pins.slice(0, index)))
      throw new Error("This pin doesn’t belong to the frame.")
    const { tag, x, y, width, height } = pin.target
    const label = `Pin ${index + 1} · ${tag}`
    return {
      label,
      image: new File([pin.image], `pin-${index + 1}.png`, { type: "image/png" }),
      detail: {
        kind: "element", title: `Frozen view · ${frame.width} × ${frame.height}`, url: "", selector: null,
        tag, name: label, comment: pin.note.trim(), html: "", styles: "",
        box: { x: Math.round(frame.x + x), y: Math.round(frame.y + y), width, height },
      },
    }
  })
}
