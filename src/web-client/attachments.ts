import { INLINE_PROMPT_BYTES } from "@mako/host/contracts/prompt-attachments"
import { mediaTypeForPath } from "@/lib/media-types"

/** A photo is drawn to at most this many pixels on its long side: plenty for an agent to read, a fraction of the bytes. */
const LONG_SIDE = 2048
const JPEG_QUALITY = 0.85

/** A file's size, as a person reads it. */
export function fileSize(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  const [amount, unit] = bytes < 1024 ** 3 ? [bytes / 1024 ** 2, "MB"] : [bytes / 1024 ** 3, "GB"]
  return `${amount < 10 ? Number(amount.toFixed(1)) : Math.round(amount)} ${unit}`
}

export function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""))
    reader.onerror = () => reject(reader.error ?? new Error("The file couldn't be read"))
    reader.readAsDataURL(blob)
  })
}

/** A picture the browser can draw, at most `LONG_SIDE` on its long side, as JPEG; a small PNG (a screenshot) as it is. */
async function scaled(file: File): Promise<{ blob: Blob; name: string; mimeType: string }> {
  const bitmap = await createImageBitmap(file).catch(() => undefined)
  if (!bitmap) return { blob: file, name: file.name, mimeType: file.type || "application/octet-stream" }
  const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height))
  // A screenshot already small enough keeps its exact pixels, which text in it needs.
  if (scale === 1 && file.type === "image/png" && file.size * 1.37 <= INLINE_PROMPT_BYTES) {
    bitmap.close()
    return { blob: file, name: file.name, mimeType: file.type }
  }
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY))
  if (!blob) return { blob: file, name: file.name, mimeType: file.type }
  return { blob, name: file.name.replace(/\.(heic|heif|png|webp|jpe?g)$/i, "") + ".jpg", mimeType: "image/jpeg" }
}

const DRAWN = /^image\/(png|jpe?g|webp|heic|heif|avif|bmp)$/i

/** A picked file as it's sent: a photo made small, anything else exactly as it is, never read here. */
export async function smaller(file: File): Promise<{ blob: Blob; name: string; mimeType: string }> {
  return DRAWN.test(file.type) ? scaled(file) : { blob: file, name: file.name, mimeType: file.type || mediaTypeForPath(file.name) || "application/octet-stream" }
}
