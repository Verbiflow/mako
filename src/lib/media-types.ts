import { Mime } from "mime/lite"
import standardTypes from "mime/types/standard.js"
import { previewTypeForPath, typeForPath } from "@mako/host/contracts/file-preview"

/**
 * A file's media type by its name, for what's attached or sent. The whole table (about 30 KB past the registered
 * types) loads in the window's first idle moment (`loadMediaTypes`, from the shell), not with the desk's first paint;
 * until it has, the types that say how a file is shown answer, which is every image, audio, video, text, JSON, XML,
 * PDF and Office type (`preview-media-types.ts`).
 */
let whole: Mime | undefined
let loading: Promise<void> | undefined

export function loadMediaTypes(): Promise<void> {
  loading ??= import("mime/types/other.js").then(({ default: otherTypes }) => {
    whole = new Mime(standardTypes, otherTypes)
  })
  return loading
}

export function mediaTypeForPath(path: string): string | undefined {
  return whole ? typeForPath(path, whole) : previewTypeForPath(path)
}
