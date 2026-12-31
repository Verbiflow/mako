import { mediaTypeForPath } from "@/lib/media-types"

/**
 * Read during the paste itself, before the browser withdraws the files. Files and items
 * are two views of the same paste. A phone can expose only one or an incomplete list.
 * Never merge them by name or size. Two screenshots can share both.
 */
export function pastedImages(data: Pick<DataTransfer, "files" | "items" | "types">) {
  const image = (file: File) => (file.type || mediaTypeForPath(file.name))?.startsWith("image/") === true
  const files = Array.from(data.files ?? []).filter(image)
  const items: File[] = []
  let unreadable = 0
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue
    const file = item.getAsFile()
    if (file && image(file)) items.push(file)
    else if (!file && item.type.startsWith("image/")) unreadable++
  }
  const images = items.length > files.length ? items : files
  const missing = images.length < items.length + unreadable || (!images.length && Array.from(data.types ?? []).some((type) => type.startsWith("image/")))
  return { images, missing }
}
