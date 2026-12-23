import { createHash } from "node:crypto"
import * as zlib from "node:zlib"
import { z } from "zod"
import type { HistoryPack, LiveHistoryChunk, LiveHistoryRead } from "../contracts/live-history.js"
import type { EncodedValue } from "../contracts/runtime-value.js"

/**
 * `mako:live-read` answers packed for a reader on another device. A desktop keeping a copy of another's busy Thread
 * read its whole newest page (about 200 KB of JSON) every ten seconds, and a window showing one read its snapshot
 * again on every gap: tens of gigabytes a day between two desktops, nearly all of it text the reader already held.
 *
 * The reader says what it holds (`HistoryPack.base`, the SHA-256 of the last newest page it read of that
 * conversation) and the owner compresses the new page with zstd using that page as the dictionary, so what crosses
 * is what changed. Without a base the frame is plain zstd. Both ends keep their bases compressed and bounded, so a
 * busy reader costs a few kilobytes a Thread. Nothing here is a cache of history: losing a base only costs one plain
 * frame.
 *
 * An owner from before this ignores the hint; a reader that never asks gets plain JSON. A packed frame says the
 * SHA-256 of its plain data, which the reader checks before anything reads it.
 */

/** Frames smaller than this go as they are: packing would save less than its own envelope. */
const PACK_FROM_BYTES = 1024
/** The most a packed frame may grow to: a frame is at most 512 Ki UTF-16 units, three bytes each. */
const UNPACKED_MOST = 4 * 1024 * 1024
/** Compressed bases kept on each side, across every conversation and reader. */
export const BASES_BYTES = 4 * 1024 * 1024
/** An owner keeps a reader's last few newest pages, since a reply can be lost and a reader can ask from an older one. */
export const OWNER_BASES_PER_KEY = 3

/** Node has zstd from 22.15; a host on an older one answers and asks plain. */
const zstd = "zstdCompressSync" in zlib && "zstdDecompressSync" in zlib

/** Whether this Node compresses against a dictionary (24.6 on). Earlier ones accept the option and ignore it. */
export const dictionaries = zstd && (() => {
  try {
    const base = Buffer.from(createHash("sha256").update("base").digest("hex").repeat(64))
    const packed = zlib.zstdCompressSync(base, { dictionary: base })
    zlib.zstdDecompressSync(packed, { dictionary: base })
    try {
      zlib.zstdDecompressSync(packed)
      return false
    } catch {
      return true
    }
  } catch {
    return false
  }
})()

export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex")

type Kept = { key: string; sha: string; packed: Buffer }

/** A kept base is compressed at level 1: on a 230 KB page a quarter of level 3's time for 6% more bytes. */
const KEPT = zstd ? { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } } : {}

/** Newest pages kept compressed, by reader and conversation, least recently used dropped first. */
export class HistoryBases {
  readonly #most: number
  readonly #perKey: number
  /** In use order: the first is the least recently used. */
  readonly #kept = new Map<string, Kept>()
  #bytes = 0

  constructor(most = BASES_BYTES, perKey = 1) {
    this.#most = most
    this.#perKey = perKey
  }

  get bytes(): number {
    return this.#bytes
  }

  /** The newest page kept under `key`, if any. */
  latest(key: string): string | undefined {
    let found: string | undefined
    for (const kept of this.#kept.values()) if (kept.key === key) found = kept.sha
    return found
  }

  get(key: string, sha: string): Buffer | undefined {
    const id = `${key}\n${sha}`
    const kept = this.#kept.get(id)
    if (!kept) return
    this.#kept.delete(id)
    this.#kept.set(id, kept)
    return zlib.zstdDecompressSync(kept.packed, { maxOutputLength: UNPACKED_MOST })
  }

  put(key: string, sha: string, data: Buffer, packed = zlib.zstdCompressSync(data, KEPT)): void {
    const id = `${key}\n${sha}`
    this.#drop(id)
    this.#kept.set(id, { key, sha, packed })
    this.#bytes += packed.length
    const same = [...this.#kept.entries()].filter(([, kept]) => kept.key === key)
    for (const [older] of same.slice(0, Math.max(0, same.length - this.#perKey))) this.#drop(older)
    for (const older of this.#kept.keys()) {
      if (this.#bytes <= this.#most) break
      this.#drop(older)
    }
  }

  clear(): void {
    this.#kept.clear()
    this.#bytes = 0
  }

  #drop(id: string): void {
    const kept = this.#kept.get(id)
    if (!kept) return
    this.#kept.delete(id)
    this.#bytes -= kept.packed.length
  }
}

/** A frame as an owner of this build answers a reader that asked for it packed. */
export type PackedHistoryChunk = LiveHistoryChunk & {
  /** `data` is base64 zstd; `sha` names its plain UTF-8, `base` the page it was compressed against. */
  packed?: { sha: string; base?: string }
}

/**
 * Which of a reader's reads of one conversation look alike: a background copy's bounded page and a window's wide
 * snapshot are different pages, so each is the other's poor base. Both ends key their bases with it.
 */
export function historyKey(reader: string, conversation: string, input: LiveHistoryRead): string {
  const flavor = input.kind === "snapshot" ? `${input.passive ?? "window"}${input.wide ? ".wide" : ""}${input.lean ? ".lean" : ""}` : input.kind
  return `${reader}\n${conversation}\n${flavor}`
}

/** A newest page is the first frame of a snapshot: what the next read of the same conversation will look like. */
const newestPage = (input: LiveHistoryRead, offset: number) => input.kind === "snapshot" && offset === 0

/** A read as its owner reads it, and how it asked its answer to cross. */
export type UnpackedRead = { input: LiveHistoryRead; pack?: HistoryPack }

export function unpackedRead(read: LiveHistoryRead): UnpackedRead {
  if (read.kind === "snapshot") {
    const { pack, ...input } = read
    return { input, ...(pack && { pack }) }
  }
  if (read.kind === "part") {
    const { pack, ...input } = read
    return { input, ...(pack && { pack }) }
  }
  return { input: read }
}

/** The owner's half: `frame` packed as `pack` asked, against a base `bases` keeps for `key` (reader and conversation). */
export function packHistoryChunk(frame: LiveHistoryChunk, input: LiveHistoryRead, pack: HistoryPack, key: string, bases: HistoryBases): PackedHistoryChunk {
  if (!zstd) return frame
  const data = Buffer.from(frame.data, "utf8")
  if (data.length < PACK_FROM_BYTES) return frame
  const newest = newestPage(input, frame.offset)
  const base = newest && dictionaries && pack.base ? bases.get(key, pack.base) : undefined
  const sha = sha256(data)
  const plain = base ? undefined : zlib.zstdCompressSync(data)
  const packed = plain ?? zlib.zstdCompressSync(data, { dictionary: base! })
  if (newest) bases.put(key, sha, data, plain)
  // Base64 costs a third again; a frame that wouldn't come out smaller goes as it is.
  if (Math.ceil(packed.length / 3) * 4 >= data.length) return frame
  return { ...frame, data: packed.toString("base64"), packed: { sha, ...(base && { base: pack.base }) } }
}

const Sha = z.string().regex(/^[a-f0-9]{64}$/)
const PackedFrameSchema = z.lazy(() => z.looseObject({ offset: z.int().nonnegative(), data: z.string(), packed: z.object({ sha: Sha, base: Sha.optional() }).optional() }))

/** What a reader asks with, and the base it named, held until the answer is read so a busy cache can't drop it first. */
export type HistoryAsk = { input: LiveHistoryRead; key: string; pack?: HistoryPack; base?: Buffer }

/** The reader's half, before sending: `input` with the hint, naming the newest page `bases` holds for `key`. */
export function askPacked(input: LiveHistoryRead, key: string, bases: HistoryBases): HistoryAsk {
  if (!zstd || input.kind !== "snapshot" && input.kind !== "part") return { input, key }
  const named = input.kind === "snapshot" && dictionaries ? bases.latest(key) : undefined
  const base = named ? bases.get(key, named) : undefined
  const pack: HistoryPack = { zstd: 1, ...(base && named && { base: named }) }
  return { input: { ...input, pack }, key, pack, ...(base && { base }) }
}

export class PackedHistoryError extends Error {}

/** The reader's half, after: the owner's answer as if it had come plain, keeping its newest page as the next base. */
export function openPacked(asked: HistoryAsk, value: EncodedValue, bases: HistoryBases): EncodedValue {
  if (value === undefined || !asked.pack) return value
  // Anything but a packed frame (a plain one, a refusal's value) goes to its caller as it came.
  const read = PackedFrameSchema.safeParse(JSON.parse(value))
  if (!read.success || !read.data.packed) return value
  const { packed, ...plain } = read.data
  const frame = read.data
  if (packed.base && (!asked.base || asked.pack.base !== packed.base))
    throw new PackedHistoryError("The owner packed this history against a page this reader didn't name.")
  let data: Buffer
  try {
    data = zlib.zstdDecompressSync(Buffer.from(frame.data, "base64"), { maxOutputLength: UNPACKED_MOST, ...(packed.base && { dictionary: asked.base! }) })
  } catch (error) {
    throw new PackedHistoryError(`The packed history couldn't be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (sha256(data) !== packed.sha) throw new PackedHistoryError("The packed history didn't match what its owner said it was.")
  if (newestPage(asked.input, frame.offset)) bases.put(asked.key, packed.sha, data)
  return JSON.stringify({ ...plain, data: data.toString("utf8") })
}
