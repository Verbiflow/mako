import { createHash } from "node:crypto"
import { closeSync, fstatSync, openSync, readFileSync, statSync, type Stats } from "node:fs"
import { open } from "node:fs/promises"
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
 * The record's copy each retained file was found to hold the bytes of, by the block's attachment it stands in for:
 * where the record holds the copy, and the copy's length and ends. Each merge reads the record afresh, so this is
 * what lets an image's hash be taken once, and not again at each refresh. It relies on records being written by
 * appending: what a harness wrote stays where it wrote it, so a copy at the same place, of the same length and with the
 * same ends, is the copy that was hashed. A copy read from elsewhere, or that differs at either end or in length, is
 * hashed again; a record rewritten in place with other bytes of that length and those ends would not be.
 */
const verifiedCopies = new WeakMap<AttachmentContent, string>()

/** Where the record holds this copy of an image, and what it is at a glance; none for an item the record doesn't place. */
function copyPlace(entry: Entry, data: string, recordFile: string | undefined): string | undefined {
  const { record } = entry
  if (!record?.ranges?.length && !record?.rows?.length) return
  return JSON.stringify([record.file ?? recordFile, record.ranges, record.rows, data.length, data.slice(0, 64), data.slice(-64)])
}

/**
 * A desktop preview can use the journal file only for the same call, attachment slot and bytes, and only where the file
 * is here: a journal moved or restored without its assets keeps the record's inline copy. `recordFile` is the record
 * the entry was read from, which names where its copy is (`verifiedCopies`).
 */
export function retainedPreview(entry: Entry, block: Entry | undefined, recordFile?: string): Entry {
  if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished || !entry.attachments?.length ||
      block?.type !== "tool" || block.status !== "completed" || block.unfinished || !entry.id || entry.id !== block.id ||
      entry.attachments.length !== block.attachments?.length) return entry
  const retained = block.attachments
  let changed = false
  const attachments = entry.attachments.map((attachment, index) => {
    const { source, mimeType } = attachment
    if (source.kind !== "inline" || source.data.length > Math.ceil(INLINE_OUTPUT_BYTES / 3) * 4) return attachment
    const kept = retained[index]!
    const image = retainedImage(kept)
    if (!image || image.mimeType !== mimeType) return attachment
    const place = copyPlace(entry, source.data, recordFile)
    if (place === undefined || verifiedCopies.get(kept) !== place) {
      if (createHash("sha256").update(source.data, "base64").digest("hex") !== image.digest) return attachment
      if (place !== undefined) verifiedCopies.set(kept, place)
    }
    // The name says the bytes' hash; the size says the file is here and whole, as the record's copy is.
    if (statSync(image.path, { throwIfNoEntry: false })?.size !== Buffer.byteLength(source.data, "base64")) return attachment
    changed = true
    return kept
  })
  return changed ? { ...entry, attachments } : entry
}

/**
 * The images `retainedPreview` took from `block` into `entry`: each slot, the block's attachment it took, and the file
 * it reads. Only the block's own retained file, named by its bytes' hash, is ever read for a reader.
 */
function retainedSlots(entry: Entry, block: Entry | undefined): { index: number; kept: AttachmentContent; path: string; digest: string }[] {
  if (entry.type !== "tool" || !entry.attachments?.length || block?.type !== "tool" || !entry.id || entry.id !== block.id ||
      entry.attachments.length !== block.attachments?.length) return []
  const retained = block.attachments
  return entry.attachments.flatMap((attachment, index) => {
    const image = retainedImage(attachment)
    const kept = retained[index]!
    return image && kept.source.kind === "file" && kept.source.path === image.path ? [{ index, kept, path: image.path, digest: image.digest }] : []
  })
}

/**
 * Each retained file as it was when its bytes were last found to be what it is named by, by the block's attachment
 * that names it. The store writes a file once and never in place, so a file that is still that one is read without
 * being hashed again at each page a reader is served.
 */
const verifiedFiles = new WeakMap<AttachmentContent, string>()

function fileIdentity({ dev, ino, size, mtimeMs }: Stats) {
  return `${dev}:${ino}:${size}:${mtimeMs}`
}

/** `bytes` as an inline source, when they are what the file is named by; else none, and the file reference stays. */
function inlineSource(kept: AttachmentContent, bytes: Buffer, stats: Stats, digest: string) {
  if (bytes.length > INLINE_OUTPUT_BYTES) return
  const identity = fileIdentity(stats)
  if (verifiedFiles.get(kept) !== identity) {
    if (createHash("sha256").update(bytes).digest("hex") !== digest) return
    verifiedFiles.set(kept, identity)
  }
  return { kind: "inline" as const, data: bytes.toString("base64") }
}

function withSources(entry: Entry, sources: ReadonlyMap<number, AttachmentContent["source"]>): Entry {
  if (entry.type !== "tool" || !entry.attachments || !sources.size) return entry
  return { ...entry, attachments: entry.attachments.map((attachment, index) => {
    const source = sources.get(index)
    return source ? { ...attachment, source } : attachment
  }) }
}

/** A retained file's bytes inline, read with what the file is as they are read; none when it can't be read or isn't them. */
function readInline(kept: AttachmentContent, path: string, digest: string) {
  let fd: number
  try {
    fd = openSync(path, "r")
  } catch {
    return
  }
  try {
    const stats = fstatSync(fd)
    return stats.size > INLINE_OUTPUT_BYTES ? undefined : inlineSource(kept, readFileSync(fd), stats, digest)
  } catch {
    return
  } finally {
    closeSync(fd)
  }
}

async function readInlineAsync(kept: AttachmentContent, path: string, digest: string) {
  const file = await open(path, "r").catch(() => undefined)
  if (!file) return
  try {
    const stats = await file.stat()
    return stats.size > INLINE_OUTPUT_BYTES ? undefined : inlineSource(kept, await file.readFile(), stats, digest)
  } catch {
    return
  } finally {
    await file.close()
  }
}

/**
 * `entry` with each image `retainedPreview` took from `block` given back inline: the journal file's bytes, checked
 * against the hash it is named by, which the record's inline copy had. What a reader that reads no file of this
 * computer is shown (a shared page's viewer). A file that can't be read, or reads otherwise, stays as it is.
 */
export function inlinedPreview(entry: Entry, block: Entry | undefined): Entry {
  const sources = new Map<number, AttachmentContent["source"]>()
  for (const { index, kept, path, digest } of retainedSlots(entry, block)) {
    const source = readInline(kept, path, digest)
    if (source) sources.set(index, source)
  }
  return withSources(entry, sources)
}

/** `inlinedPreview`, its files read one at a time off the loop: a whole history's images, for one reader. */
export async function readInlinedPreview(entry: Entry, block: Entry | undefined): Promise<Entry> {
  const sources = new Map<number, AttachmentContent["source"]>()
  for (const { index, kept, path, digest } of retainedSlots(entry, block)) {
    const source = await readInlineAsync(kept, path, digest)
    if (source) sources.set(index, source)
  }
  return withSources(entry, sources)
}

/** Whether `entry` holds a file the merge took in place of the record's inline copy of an image (`retainedPreview`). */
export function holdsRetainedFile(entry: Entry): boolean {
  return entry.type === "tool" && Boolean(entry.attachments?.some((attachment) => retainedImage(attachment)))
}

/**
 * `entry` as its record holds it, for the journal's own copy of a history: each retained file the merge put in place
 * of the record's inline copy given back inline, read from the file and checked against the hash it is named by. A
 * journal restored without its assets then still holds every image. A file that can't be read stays as it is.
 */
export function recordCopy(entry: Entry): Entry {
  if (entry.type !== "tool" || !entry.attachments?.length) return entry
  const sources = new Map<number, AttachmentContent["source"]>()
  entry.attachments.forEach((attachment, index) => {
    const image = retainedImage(attachment)
    const source = image && readInline(attachment, image.path, image.digest)
    if (source) sources.set(index, source)
  })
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
