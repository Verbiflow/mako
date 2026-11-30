import assert from "node:assert/strict"
import mime from "mime"
import otherTypes from "mime/types/other.js"
import standardTypes from "mime/types/standard.js"
import { filePreviewFormat, previewTypeForPath, typeForPath } from "@mako/host/contracts/file-preview"
import { classify } from "@/lib/attachment-kind"
import { loadMediaTypes, mediaTypeForPath } from "@/lib/media-types"
import { fileMimeTypeForPath } from "@mako/host/contracts/file-mime"

/**
 * `file-preview.ts` reads media types from the registered table and the part of the rest that says a preview
 * (`preview-media-types.ts`), so the desk's start carries no whole table. Every extension either table knows takes the
 * same preview as with the whole table, and `file-mime.ts` still names every type by it.
 */
const tables: Array<Record<string, string[]>> = [standardTypes, otherTypes]
const extensions = new Set(tables.flatMap((table) => Object.values(table).flat()))
let checked = 0
const early = [...extensions].filter((extension) => { const whole = typeForPath(`f.${extension}`, mime); return whole && /^(image|audio|video|text)\//.test(whole) && mediaTypeForPath(`f.${extension}`) !== whole })
assert.deepEqual(early, [], "before the window's table loads, a media type that says a preview is already the full table's")
await loadMediaTypes()
for (const extension of extensions) {
  for (const path of [`file.${extension}`, `/a/b/FILE.${extension.toUpperCase()}`, `x.${extension}?v=1`]) {
    const whole = typeForPath(path, mime)
    assert.equal(fileMimeTypeForPath(path), whole, `${path}: the full table's type`)
    const format = filePreviewFormat(path)
    const reference = filePreviewFormat(path, whole ?? "")
    assert.equal(format, reference, `${path}: ${format} where the full table (${whole}) gives ${reference}`)
    const name = path.split(/[?#]/)[0]!.split("/").at(-1)!
    // An attachment is an image, text or bytes by the same types.
    assert.equal(classify({ name, type: "" }), classify({ name, type: whole ?? "" }) , `${name}: the same attachment kind`)
    if (whole && /^(image|audio|video|text)\//.test(whole)) assert.equal(previewTypeForPath(path), whole, `${path}: a media type the preview reads is the full table's`)
    assert.equal(mediaTypeForPath(path), whole, `${path}: the window's type, once its table loaded`)
    checked += 1
  }
}
console.log(`file preview types: ${checked} names take the same preview without the whole media type table, and keep their full type`)
