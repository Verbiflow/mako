import { DESK_HOST, DESK_SCHEME, PAGE_SCHEME, deskPreviewFile } from "./desk-url.js"

/** A page's signed URL as a window's frame loads it, on `PAGE_SCHEME`; anything else as it is. */
export function pageFrameUrl(value: string): string {
  if (!URL.canParse(value)) return value
  const url = new URL(value)
  const desk = url.protocol === `${DESK_SCHEME}:` && url.host === DESK_HOST ? deskPreviewFile(value) : null
  const signed = desk ? new URL(desk) : url
  if (signed.protocol !== "mako-file:" || signed.host !== "asset") return value
  signed.searchParams.delete("client")
  return `${PAGE_SCHEME}://asset${signed.pathname}${signed.search}`
}
