import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { AttachmentContent } from "@mako/sessions"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { INLINE_OUTPUT_BYTES } from "../contracts/git-workspace-search.js"
import { PEER_PAGE_BYTES } from "../contracts/live-history.js"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import { assetDigest, PEER_IMAGE } from "../contracts/retained-image.js"
import { storedName } from "./live-assets.js"
import { GATEWAY_CLIENT, hostClient, personalDevice } from "../base/host-client.js"

const BlockRow = z.lazy(() => z.object({ value: z.string() }))
export const RASTER = /^image\/(?:png|jpeg|gif|webp)$/

/**
 * Whether this call comes through the gateway from none of the person's devices: a shared page's viewer, a machine.
 * It reads no file of this computer, so what it is shown carries its pictures' bytes.
 */
export function readsNoFile(client = hostClient()): boolean {
  return client.startsWith(GATEWAY_CLIENT) && !personalDevice(client)
}

/** A copied file keeps its originalPath. Only inline results have this retained shape. */
function retainedImage({ name, mimeType, source }: AttachmentContent) {
  if (!RASTER.test(mimeType) || source.kind !== "file" || source.originalPath !== undefined) return
  const path = source.path
  const digest = assetDigest(path)
  if (digest && path.split(/[/\\]/).at(-1) === `${digest}-${storedName(name)}`) return { path, mimeType, digest }
}

export function* toolImages(entry: Entry) {
  if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished) return
  for (const attachment of entry.attachments ?? []) {
    const image = retainedImage(attachment)
    if (image) yield image
  }
}

/**
 * A desktop preview can use the journal file only for the same call, attachment slot and bytes, and only where the file
 * is here: a journal moved or restored without its assets keeps the record's inline copy.
 */
export function retainedPreview(entry: Entry, block: Entry | undefined): Entry {
  if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished || !entry.attachments?.length ||
      block?.type !== "tool" || block.status !== "completed" || block.unfinished || !entry.id || entry.id !== block.id ||
      entry.attachments.length !== block.attachments?.length) return entry
  const retained = block.attachments
  let changed = false
  const attachments = entry.attachments.map((attachment, index) => {
    const { source, mimeType } = attachment
    if (source.kind !== "inline" || source.data.length > Math.ceil(INLINE_OUTPUT_BYTES / 3) * 4) return attachment
    const kept = retained[index]
    const image = retainedImage(kept)
    if (!image || image.mimeType !== mimeType || createHash("sha256").update(source.data, "base64").digest("hex") !== image.digest)
      return attachment
    // The name says the bytes' hash; the size says the file is here and whole, as the record's copy is.
    if (statSync(image.path, { throwIfNoEntry: false })?.size !== Buffer.byteLength(source.data, "base64")) return attachment
    changed = true
    return kept
  })
  return changed ? { ...entry, attachments } : entry
}

/**
 * The images `retainedPreview` took from `block` into `entry`: each slot, and the file it reads. Only the block's own
 * retained file, named by its bytes' hash, is ever read for a reader.
 */
function retainedSlots(entry: Entry, block: Entry | undefined): { index: number; path: string; digest: string }[] {
  if (entry.type !== "tool" || !entry.attachments?.length || block?.type !== "tool" || !entry.id || entry.id !== block.id ||
      entry.attachments.length !== block.attachments?.length) return []
  const retained = block.attachments
  return entry.attachments.flatMap((attachment, index) => {
    const image = retainedImage(attachment)
    const kept = retained[index]!.source
    return image && kept.kind === "file" && kept.path === image.path ? [{ index, path: image.path, digest: image.digest }] : []
  })
}

/** `bytes` as an inline source, when they are what the file is named by; else none, and the file reference stays. */
function inlineSource(bytes: Buffer | undefined, digest: string) {
  if (!bytes || bytes.length > INLINE_OUTPUT_BYTES || createHash("sha256").update(bytes).digest("hex") !== digest) return
  return { kind: "inline" as const, data: bytes.toString("base64") }
}

function withSources(entry: Entry, sources: ReadonlyMap<number, AttachmentContent["source"]>): Entry {
  if (entry.type !== "tool" || !entry.attachments || !sources.size) return entry
  return { ...entry, attachments: entry.attachments.map((attachment, index) => {
    const source = sources.get(index)
    return source ? { ...attachment, source } : attachment
  }) }
}

function readOrNone(path: string): Buffer | undefined {
  try {
    return readFileSync(path)
  } catch {
    return undefined
  }
}

/**
 * `entry` with each image `retainedPreview` took from `block` given back inline: the journal file's bytes, checked
 * against the hash it is named by, which the record's inline copy had. What a reader that reads no file of this
 * computer is shown (a shared page's viewer). A file that can't be read, or reads otherwise, stays as it is.
 */
export function inlinedPreview(entry: Entry, block: Entry | undefined): Entry {
  const sources = new Map<number, AttachmentContent["source"]>()
  for (const { index, path, digest } of retainedSlots(entry, block)) {
    const source = inlineSource(readOrNone(path), digest)
    if (source) sources.set(index, source)
  }
  return withSources(entry, sources)
}

/** `inlinedPreview`, its files read one at a time off the loop: a whole history's images, for one reader. */
export async function readInlinedPreview(entry: Entry, block: Entry | undefined): Promise<Entry> {
  const sources = new Map<number, AttachmentContent["source"]>()
  for (const { index, path, digest } of retainedSlots(entry, block)) {
    const source = inlineSource(await readFile(path).catch(() => undefined), digest)
    if (source) sources.set(index, source)
  }
  return withSources(entry, sources)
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
      const mime = match(held[i])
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
