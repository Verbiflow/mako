import type { BigIntStats } from "node:fs"
import { open, rename, type FileHandle } from "node:fs/promises"
import { statRecord } from "./record-files.js"
import type { RewrittenFile } from "./record-store.js"

/** The most of a copy read to find its first line's end: a header is a few hundred bytes. */
const HEADER_MOST = 64 * 1024
/**
 * A copy's first line is padded with spaces to a width that holds its header and this many bytes more, in whole
 * `HEAD_BLOCK`s, and keeps that width while its header fits: the header's stamp, time and count change length as
 * their digits do, and a head as long as the one before lets the copy be written in place (`writeCopy`).
 */
const HEAD_SPARE = 64
const HEAD_BLOCK = 64
/** A head kept at its width with more spaces than this is narrowed: a long title gone shouldn't leave its room. */
const HEAD_MOST_SPACES = 1024

/**
 * A copy written: its bytes, what of the copy before it the writer kept, where there was one, and whether it was
 * written in place or is at `temporary`, for `placeCopy`.
 */
export type WrittenCopy = { bytes: number; kept: Pick<RewrittenFile, "was" | "kept"> | null; inPlace: boolean }

/** Include change time as well as modification time so restoring a file's date cannot validate old offsets. */
export function copyIdentity(info: BigIntStats): string {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/")
}

type CopyBody = AsyncIterable<readonly Uint8Array[]>
type Prefix = { identity: string; bytes: number; tail: () => CopyBody }

/**
 * Writes a reading copy's next version at `file`, its first line (`header`, JSON, padded: `copyHead`) and then each
 * slice of `body`, byte for byte what writing it from the start with that head writes, and finds what of the copy
 * before it it kept: the body's bytes up to the first that differs. The capture after it takes the chunks of those
 * from the version it holds (`RewrittenFile`), so a copy that only grew hashes only what's new. Nothing here hashes
 * the copy: its head changes every write, so a digest of the whole file hashed every byte of it again each time, and
 * the copies' store keeps none (`RecordStoreOptions.fileDigests`). The first byte that differs is found by reading the
 * copy before back and comparing: a copy just written is in the page cache, where that costs about a quarter of
 * hashing as many bytes. Digests kept of the copy before would only move the work: the new bytes are hashed to compare
 * them with those, and a cheap checksum can say two slices differ but not that they're the same.
 *
 * Where the head is as long as the one before, as a padded one nearly always is, the copy is written in place: the
 * body from its first byte that differs on, then the head, last. A write cut short leaves the head before, whose stamp is out of date, so the copy is written
 * again, and the capture, finding the file other than the writer left it, reads it whole. Otherwise the copy is
 * written whole at `temporary`, and moved over the one before.
 */
export async function writeCopy(file: string, temporary: string, header: string, body: CopyBody, prefix?: Prefix): Promise<WrittenCopy> {
  const before = await open(file, "r+").catch(() => null)
  try {
    const was = before ? await statRecord(file, await before.stat()) : null
    const beforeHead = before && was ? await headLength(before) : null
    const head = copyHead(header, beforeHead)
    const shift = beforeHead === null ? 0 : head.length - beforeHead
    const inPlace = before !== null && beforeHead !== null && shift === 0
    const out = inPlace ? before : await open(temporary, "w")
    try {
      let at = head.length
      // The first byte of the body that isn't the copy before's; null while every one so far is.
      let differs: number | null = beforeHead === null ? at : null
      if (!inPlace) await writeSlice(out, [head], 0, head.length)
      // An immutable run of the same view is already on disk only if the copy itself is unchanged.
      const reuse = inPlace && prefix && was && head.length + prefix.bytes <= was.bytes &&
        copyIdentity(await before.stat({ bigint: true })) === prefix.identity
      if (reuse) at += prefix.bytes
      for await (const parts of reuse ? prefix.tail() : body) {
        let length = 0
        for (const part of parts) length += part.byteLength
        if (differs === null && before) {
          const first = await firstDiffering(before, at - shift, parts, length)
          if (first === null) {
            if (!inPlace) await writeSlice(out, parts, at, length)
            at += length
            continue
          }
          differs = at + first
          if (inPlace) {
            await out.truncate(differs)
            await writeSlice(out, after(parts, first), differs, length - first)
            at += length
            continue
          }
        }
        await writeSlice(out, parts, at, length)
        at += length
      }
      differs ??= at
      // The body on the disk before the head that says it's current: a power loss between them leaves the head before,
      // out of date, and the copy is written again; never a current head over a body only part written. One barrier:
      // the head itself needn't be durable, as one lost is the head before. A copy written whole the same, before its move.
      if (inPlace) await out.truncate(at)
      await out.datasync()
      if (inPlace) await writeSlice(out, [head], 0, head.length)
      return { bytes: at, kept: was && beforeHead !== null ? { was, kept: { from: head.length, to: differs, shift } } : null, inPlace }
    } finally {
      if (!inPlace) await out.close()
    }
  } finally {
    await before?.close()
  }
}

/**
 * A copy's first line: `header` (its JSON, on one line) and spaces after it, and a newline, as long as `before` (the
 * head of the copy before, newline and all) where it fits without too many spaces, or else its own width
 * (`HEAD_SPARE`). Spaces after a JSON value are JSON's own whitespace: every reader's `JSON.parse` of the line, the
 * builds from before the padding's included, reads the header as it is.
 */
export function copyHead(header: string, before: number | null): Buffer {
  const json = Buffer.from(header)
  if (json.includes(0x0a)) throw new Error("A copy's header is one line")
  const least = json.length + 1
  const width = before !== null && before >= least && before - least <= HEAD_MOST_SPACES ? before : Math.ceil((least + HEAD_SPARE) / HEAD_BLOCK) * HEAD_BLOCK
  const head = Buffer.alloc(width, 0x20)
  json.copy(head)
  head[width - 1] = 0x0a
  return head
}

/** Moves a copy `writeCopy` wrote whole over the one before; a copy it wrote in place stays. */
export async function placeCopy(file: string, temporary: string, written: WrittenCopy): Promise<void> {
  if (!written.inPlace) await rename(temporary, file)
}

/** Bytes of a copy's first line, its newline included; null where it has none. */
async function headLength(handle: FileHandle): Promise<number | null> {
  const bytes = Buffer.allocUnsafe(HEADER_MOST)
  const read = await readFully(handle, bytes, 0)
  const end = bytes.subarray(0, read).indexOf(0x0a)
  return end < 0 ? null : end + 1
}

/** Where in `parts` (`length` bytes) the first byte differing from `handle`'s bytes from `from` is; null where none does. */
async function firstDiffering(handle: FileHandle, from: number, parts: readonly Uint8Array[], length: number): Promise<number | null> {
  const held = Buffer.allocUnsafe(length)
  const read = await readFully(handle, held, from)
  let offset = 0
  for (const part of parts) {
    const against = held.subarray(offset, Math.min(read, offset + part.byteLength))
    if (against.length === part.byteLength && against.equals(part)) {
      offset += part.byteLength
      continue
    }
    let index = 0
    while (index < against.length && against[index] === part[index]) index += 1
    return offset + index
  }
  return null
}

/** A short write cannot establish offsets for a later refresh. Leave the uncaptured marker in place. */
async function writeSlice(out: FileHandle, parts: readonly Uint8Array[], at: number, length: number): Promise<void> {
  if ((await out.writev(parts, at)).bytesWritten !== length) throw new Error("Incomplete copy write")
}

/** The bytes of `parts` from `offset` on. */
function after(parts: readonly Uint8Array[], offset: number): Uint8Array[] {
  const rest: Uint8Array[] = []
  let at = 0
  for (const part of parts) {
    if (at + part.byteLength > offset) rest.push(at >= offset ? part : part.subarray(offset - at))
    at += part.byteLength
  }
  return rest
}

/** Fills `into` from `position` on, as far as the file goes; the bytes read. */
async function readFully(handle: FileHandle, into: Buffer, position: number): Promise<number> {
  let read = 0
  while (read < into.length) {
    const { bytesRead } = await handle.read(into, read, into.length - read, position + read)
    if (bytesRead === 0) break
    read += bytesRead
  }
  return read
}
