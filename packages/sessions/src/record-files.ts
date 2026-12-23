/**
 * A record's bytes, in whichever encoding its harness keeps them.
 *
 * A harness writes a session's record plain, and may later compress it in
 * place (Codex rewrites a rollout untouched for a week as `.jsonl.zst` and
 * restores it when the thread resumes). The file's name says its encoding.
 * Every offset and size here counts the record's plain bytes, so an offset
 * a follower, a page or a lineage span holds means the same line before and
 * after the harness compresses or restores the file.
 *
 * A plain file is read by position. A zstd file can't be: its frame has no
 * seek table, so a read from an offset decodes from the start and drops what
 * comes before. Its size comes from the frame header, which Codex always
 * writes, so listing and stat never decode.
 */

import { createReadStream, statSync, type Stats } from "node:fs"
import { open, stat, type FileHandle } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { pipeline } from "node:stream"
import { createZstdDecompress } from "node:zlib"
import { frameHeader } from "./zstd-frames.js"
import type { RecordRef } from "./entries.js"
import { encodedRecordPath, plainRecordPath, recordEncoding, type RecordEncoding } from "./record-encoding.js"

export { encodedRecordPath, oneFilePerRecord, plainRecordPath, recordEncoding, type RecordEncoding } from "./record-encoding.js"

/**
 * `file` as an entry's record names it: its plain name, relative to the
 * folder of the session's own file (its path before `#`). A view then reads
 * the same wherever the record is kept, the harness's folder or a copy Mako
 * restored, and before and after the harness compresses it.
 */
export function recordFile(sessionPath: string, file: string): string {
  return relative(dirname(ownFile(sessionPath)), plainRecordPath(file)).split(sep).join("/")
}

/** The file an entry's record is in, for the session at `sessionPath`, by its plain name. */
export function recordFilePath(sessionPath: string, record: RecordRef): string {
  const own = ownFile(sessionPath)
  if (!record.file) return own
  return isAbsolute(record.file) ? record.file : join(dirname(own), record.file)
}

/**
 * The record's file as it is now: `path` while it is a file, else the same
 * record under its other encoding, as its harness compresses or restores it
 * in place. Undefined when neither is a file.
 */
export function currentRecordPath(path: string): string | undefined {
  const other = encodedRecordPath(path, recordEncoding(path) === "plain" ? "zstd" : "plain")
  return [path, other].find((file) => statSync(file, { throwIfNoEntry: false })?.isFile())
}

/** `currentRecordPath`, off the thread: on a machine short of memory one stat has taken 7.8 s. */
export async function findRecordPath(path: string): Promise<string | undefined> {
  const isFile = (file: string) => stat(file).then((info) => info.isFile(), () => false)
  if (await isFile(path)) return path
  const other = encodedRecordPath(path, recordEncoding(path) === "plain" ? "zstd" : "plain")
  return await isFile(other) ? other : undefined
}

function ownFile(sessionPath: string): string {
  const hash = sessionPath.indexOf("#")
  return hash < 0 ? sessionPath : sessionPath.slice(0, hash)
}

const CHUNK = 512 * 1024
/** The longest zstd frame header: magic, descriptor, window, dictionary id, content size. */
const FRAME_HEADER_BYTES = 18

/** A stat of a record's file, with its size in plain bytes. */
export interface RecordStat {
  /** Plain bytes: the length every offset into the record counts against. */
  bytes: number
  mtimeMs: number
  /** The file's own identity, which a rewrite in place keeps and a replacement doesn't. */
  identity: string
  encoding: RecordEncoding
}

const MAX_REMEMBERED_SIZES = 8192

function fileIdentity(info: Stats): string {
  return `${info.dev}:${info.ino}`
}

/**
 * Compressed files' plain sizes, by the file each was read from, for a
 * scanner that stats the same files on every listing: a frame header read
 * costs about 40 µs, a stat about 1. Compressed files are written once, so a
 * size holds while the file's identity, size and mtime do.
 */
export class PlainSizes {
  private readonly known = new Map<string, { identity: string; size: number; mtimeMs: number; bytes: number }>()

  get(path: string, info: Stats): number | undefined {
    const known = this.known.get(path)
    return known && known.identity === fileIdentity(info) && known.size === info.size && known.mtimeMs === info.mtimeMs
      ? known.bytes
      : undefined
  }

  set(path: string, info: Stats, bytes: number): void {
    if (this.known.size >= MAX_REMEMBERED_SIZES) this.known.clear()
    this.known.set(path, { identity: fileIdentity(info), size: info.size, mtimeMs: info.mtimeMs, bytes })
  }
}

/** The record's stat, or null when it isn't a file. Reads a compressed file's frame header, unless `sizes` has it. */
export async function statRecord(path: string, info?: Stats, sizes?: PlainSizes): Promise<RecordStat | null> {
  const found = info ?? statSync(path, { throwIfNoEntry: false })
  if (!found?.isFile()) return null
  const encoding = recordEncoding(path)
  const identity = fileIdentity(found)
  if (encoding === "plain") return { bytes: found.size, mtimeMs: found.mtimeMs, identity, encoding }
  let bytes = sizes?.get(path, found)
  if (bytes === undefined) {
    bytes = await plainSize(path)
    sizes?.set(path, found, bytes)
  }
  return { bytes, mtimeMs: found.mtimeMs, identity, encoding }
}

/**
 * A zstd file's plain size: its frame's declared content size, else what
 * decoding it all yields. Codex compresses a rollout as one frame and
 * declares its size; a later frame after it would only extend the record,
 * which a read to the end still delivers.
 */
async function plainSize(path: string): Promise<number> {
  const handle = await open(path, "r")
  try {
    const header = Buffer.alloc(FRAME_HEADER_BYTES)
    const { bytesRead } = await handle.read(header, 0, FRAME_HEADER_BYTES, 0)
    const read = frameHeader(header.subarray(0, bytesRead))
    const declared = read.kind === "sized" ? read.size : undefined
    if (declared !== undefined) return declared
  } finally {
    await handle.close()
  }
  let size = 0
  for await (const chunk of decodedChunks(path)) size += chunk.length
  return size
}

/**
 * A zstd file's plain bytes, decoded as they're read. Joined by `pipeline`, not `pipe`: a reader that stops early
 * (an entry's original bytes, a comparison that differs) destroys the decoder, and `pipe` left the file open under it,
 * paused, for the life of the process: the sync daemon held some 900 of Codex's rollouts open after a day. `pipeline`
 * closes the file with the decoder and hands the decoder a read's error, which `pipe` dropped, leaving the read
 * waiting forever.
 */
function decodedChunks(path: string): AsyncIterable<Buffer> {
  const decoder = createZstdDecompress({ chunkSize: CHUNK })
  pipeline(createReadStream(path, { highWaterMark: CHUNK }), decoder, () => {
    // The decoder carries any error to its reader; a reader that stopped early ended it on purpose.
  })
  return decoder
}

/** A run of a record's plain bytes and the offset of its first. */
export interface RecordChunk {
  bytes: Buffer
  at: number
}

/**
 * A record's plain bytes from `from` up to `until`, in chunks. A plain file
 * is read by position through the open `handle` its caller stat'ed, so a
 * replacement mid-read can't mix two files; a compressed one is decoded from
 * its start. Stopping the iteration stops the decoding. A plain file is read
 * `piece` bytes at a time.
 */
export async function* recordChunks(
  path: string,
  from: number,
  until: number,
  handle?: FileHandle,
  piece = CHUNK
): AsyncGenerator<RecordChunk> {
  if (from >= until) return
  if (recordEncoding(path) === "plain") {
    const own = handle ?? (await open(path, "r"))
    try {
      let cursor = from
      while (cursor < until) {
        const length = Math.min(piece, until - cursor)
        const bytes = Buffer.allocUnsafe(length)
        const { bytesRead } = await own.read(bytes, 0, length, cursor)
        if (bytesRead === 0) return
        yield { bytes: bytesRead === length ? bytes : bytes.subarray(0, bytesRead), at: cursor }
        cursor += bytesRead
      }
    } finally {
      if (!handle) await own.close()
    }
    return
  }
  let at = 0
  for await (const decoded of decodedChunks(path)) {
    const end = at + decoded.length
    if (end > from) {
      const start = Math.max(0, from - at)
      const stop = Math.min(decoded.length, until - at)
      yield { bytes: decoded.subarray(start, stop), at: at + start }
    }
    at = end
    if (at >= until) return
  }
}
