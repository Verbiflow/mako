import { createHash } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { PEER_PAGE_BYTES } from "../contracts/live-history.js"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import { assetDigest, PEER_IMAGE } from "../contracts/retained-image.js"
import { storedName } from "./live-assets.js"

const BlockRow = z.lazy(() => z.object({ value: z.string() }))
export const RASTER = /^image\/(?:png|jpeg|gif|webp)$/

/** A completed call's inline result as LiveAssets saved it. A copied file keeps its originalPath. */
export function* toolImages(entry: Entry) {
  if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished) return
  for (const { name, mimeType, source } of entry.attachments ?? []) {
    if (!RASTER.test(mimeType) || source.kind !== "file" || source.originalPath !== undefined) continue
    const path = source.path
    const digest = assetDigest(path)
    if (digest && path.split(/[/\\]/).at(-1) === `${digest}-${storedName(name)}`) yield { path, mimeType }
  }
}

/** The copy keeps only an opaque location. Its actual grant is still scoped to the enrollment and page. */
export function imageReference(path: string) {
  return PEER_IMAGE + createHash("sha256").update(path).digest("hex")
}

/** The page supplies only an index. Check the current block again, including after a rewind.
 * A just-streamed result may precede the next page read. Look only through the newest page then. */
export function toolImageMime(root: string, id: string, path: string, index: number | undefined, held?: readonly Entry[]) {
  if (!assetDigest(path) || path !== join(root, "assets", path.split(/[/\\]/).at(-1)!)) return
  const match = (entry: Entry) => {
    for (const image of toolImages(entry)) if (image.path === path) return image.mimeType
  }
  if (held) {
    if (index !== undefined) return held[index] && match(held[index])
    for (let i = held.length - 1; i >= Math.max(0, held.length - PAGE_ITEMS); i--) {
      const mime = match(held[i]!)
      if (mime) return mime
    }
    return
  }
  // No journal replay, stream appends or search in tool text. The immutable attachment list is on the block row.
  const db = new DatabaseSync(join(root, `${id}.sqlite`), { readOnly: true })
  try {
    const rows = index === undefined
      ? db.prepare("SELECT value FROM blocks WHERE id > (SELECT max(id) FROM blocks) - ? AND octet_length(value) <= ? ORDER BY id DESC")
      : db.prepare("SELECT value FROM blocks WHERE id=? AND octet_length(value) <= ?")
    let left = PEER_PAGE_BYTES
    for (const row of rows.iterate(index ?? PAGE_ITEMS, left)) {
      const { value } = BlockRow.parse(row)
      if ((left -= Buffer.byteLength(value)) < 0) break
      if (!value.includes('"attachments"')) continue
      const mime = match(EntrySchema.parse(JSON.parse(value)))
      if (mime) return mime
    }
  } finally {
    db.close()
  }
}
