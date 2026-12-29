import { z } from "zod"
import type { GatewayCallTrace } from "./gateway-http.js"

/**
 * A session's records as they cross between record stores (a machine's, the gateway's, a laptop's): its units and
 * the versions one store has past what the other holds, each version naming its chunks by hash. Chunks cross apart,
 * in packs, each checked against its hash where it lands. Logical unit keys and the session's layout make a bundle
 * independent of where it was captured; a restore moves it into the destination's own folders.
 *
 * Every store takes a bundle by one rule (`planRecordImport`): a version it holds must be the one arriving, and one
 * past its head must follow it. Records that went on in two places, or that skip, are refused, never stitched.
 */

const Hex = z.string().regex(/^[0-9a-f]*$/)
/** A chunk's hash: the SHA-256 of its plain bytes, as hex. */
export const ChunkHashSchema = z.string().regex(/^[0-9a-f]{64}$/)

export const RecordVersionSchema = z.lazy(() => z.object({
  seq: z.number().int().nonnegative(),
  kind: z.enum(["append", "replace", "delete"]),
  /** When it was written, in ms, by the clock of the store that captured it. */
  at: z.number(),
  size: z.number().int().nonnegative(),
  digest: Hex.nullable(),
  tail: Hex.nullable(),
  /** Its chunks' hashes, in order, as hex laid end to end. */
  chunks: Hex.refine((chunks) => chunks.length % 64 === 0, "whole hashes"),
  detail: z.string().nullable(),
  writer: z.string().nullable(),
  writerSource: z.enum(["record", "observed"]).nullable(),
}))
export type RecordVersion = z.infer<typeof RecordVersionSchema>

export const RecordUnitSchema = z.lazy(() => z.object({
  key: z.string().min(1),
  role: z.enum(["file", "row", "schema", "lines"]),
  /** A file's path as its root names it (`claude:projects/x/s1.jsonl`), where a restore writes it; and every place its harness may file it. */
  path: z.string().nullable(),
  places: z.string().nullable(),
  /** In order; contiguous from the first `seq` past what the receiving store holds. */
  versions: z.array(RecordVersionSchema),
}))
export type RecordUnit = z.infer<typeof RecordUnitSchema>

export const RecordLayoutSchema = z.lazy(() => z.object({
  home: z.string(),
  roots: z.record(z.string(), z.string()),
  paths: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
}))
export type RecordLayout = z.infer<typeof RecordLayoutSchema>

export const RecordBundleSchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(64),
  nativeId: z.string().min(1).max(512),
  /** Where the records were when captured: the machine's home, each root's folder, and the path columns of each database. */
  layout: RecordLayoutSchema,
  /**
   * The session's marks as the sending store keeps them, but those naming only its own machine's files: which
   * databases its captures took whole (a restore writes only those), their schema and key digests, its writers and
   * listing. A mark the receiving store already keeps for the session stays as it is.
   */
  marks: z.record(z.string(), z.string()),
  units: z.array(RecordUnitSchema),
}))
export type RecordBundle = z.infer<typeof RecordBundleSchema>

/** What a store holds of a session: each unit's newest `seq`, by key. A bundle carries only what's past it. */
export const RecordHoldingsSchema = z.lazy(() => z.record(z.string(), z.number().int().min(-1)))
export type RecordHoldings = z.infer<typeof RecordHoldingsSchema>

/** The chunk hashes some versions name, each once: a whole bundle's with `bundle.units.flatMap((unit) => unit.versions)`. */
export function recordChunks(versions: readonly RecordVersion[]): string[] {
  const hashes = new Set<string>()
  for (const version of versions)
    for (let at = 0; at < version.chunks.length; at += 64) hashes.add(version.chunks.slice(at, at + 64))
  return [...hashes]
}

/** Why a store refused a bundle: a unit's version it holds differs (`diverged`), or one arrives past a gap (`gap`). */
export class RecordConflictError extends Error {
  constructor(
    readonly conflict: "diverged" | "gap",
    readonly key: string,
    readonly seq: number,
    readonly head: number
  ) {
    super(
      conflict === "diverged"
        ? `The records of ${key} went on in two places: version ${seq} differs`
        : `The records of ${key} skip from version ${head} to ${seq}; the versions between are needed first`
    )
  }
}

/** What a receiving store knows of one unit: its newest `seq`, and the kind and chunks of a version it holds. */
export type HeldUnit = { head: number; version(seq: number): { kind: RecordVersion["kind"]; chunks: string } | undefined }

/**
 * The one rule every store takes a bundle by. Versions at or below the unit's head must be the ones held (the same
 * kind and chunks); the first past it must be `head + 1`, and each after it the next. Returns what's new, in order,
 * and how many arrived already held; throws `RecordConflictError` on anything else, before a store writes anything.
 *
 * But for a unit that describes the store rather than any session (`describesStore`: a database's schema, by
 * default; a harness adds the rows of its own store's tables, such as its migration list), which the store holds
 * already: every session of that harness there shares it, so two stores that each captured it hold histories of their
 * own (a cloud machine's OpenCode made its database before any session of this Mac's arrived). That's no session going
 * on in two places, which each session's own records still catch: one that doesn't follow on from what's held is left
 * out (`kept`), and the store keeps its own. One that follows on is taken.
 */
export type RecordImportPlan = { taking: Array<{ unit: RecordUnit; version: RecordVersion }>; held: number; kept: string[] }
export function planRecordImport(bundle: RecordBundle, held: (key: string) => HeldUnit | undefined, describesStore: (unit: RecordUnit) => boolean = (unit) => unit.role === "schema"): RecordImportPlan {
  const taking: Array<{ unit: RecordUnit; version: RecordVersion }> = []
  const kept: string[] = []
  let already = 0
  for (const unit of bundle.units) {
    const known = held(unit.key)
    try {
      const planned = planUnit(unit, known)
      taking.push(...planned.taking)
      already += planned.held
    } catch (error) {
      if (!(error instanceof RecordConflictError) || !known || !describesStore(unit)) throw error
      kept.push(unit.key)
    }
  }
  return { taking, held: already, kept }
}

function planUnit(unit: RecordUnit, known: HeldUnit | undefined): Omit<RecordImportPlan, "kept"> {
  const taking: Array<{ unit: RecordUnit; version: RecordVersion }> = []
  let already = 0
  const head = known?.head ?? -1
  let next = head + 1
  for (const version of unit.versions) {
    if (version.seq < next) {
      const kept = known?.version(version.seq)
      if (!kept || kept.kind !== version.kind || kept.chunks !== version.chunks) throw new RecordConflictError("diverged", unit.key, version.seq, head)
      already += 1
      continue
    }
    if (version.seq !== next) throw new RecordConflictError("gap", unit.key, version.seq, next - 1)
    taking.push({ unit, version })
    next += 1
  }
  return { taking, held: already }
}

/**
 * Chunks travel in packs: entries laid end to end, each a header and the chunk's stored body, the layout of a record
 * store's own pack files. Header: magic `MCK1` (little-endian u32), the 32-byte hash, the codec (0 plain, 1 zstd),
 * the plain size and the stored size (little-endian u32 each).
 */
export const CHUNK_PACK_MAGIC = 0x314b434d
export const CHUNK_HEADER_BYTES = 4 + 32 + 1 + 4 + 4
/** The most a chunk's plain bytes can be: a record store cuts at 64 KiB. */
export const CHUNK_MAX_BYTES = 64 * 1024

export type PackedChunk = { hash: string; codec: 0 | 1; size: number; body: Uint8Array }

/** One pack holding `chunks`, in order. */
export function encodeChunkPack(chunks: readonly PackedChunk[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + CHUNK_HEADER_BYTES + chunk.body.length, 0)
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)
  let at = 0
  for (const chunk of chunks) {
    view.setUint32(at, CHUNK_PACK_MAGIC, true)
    bytes.set(hexBytes(chunk.hash), at + 4)
    view.setUint8(at + 36, chunk.codec)
    view.setUint32(at + 37, chunk.size, true)
    view.setUint32(at + 41, chunk.body.length, true)
    bytes.set(chunk.body, at + CHUNK_HEADER_BYTES)
    at += CHUNK_HEADER_BYTES + chunk.body.length
  }
  return bytes
}

/** Each entry of a pack with where its body sits in it; throws on a pack that isn't whole. */
export function decodeChunkPack(bytes: Uint8Array): Array<PackedChunk & { offset: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries: Array<PackedChunk & { offset: number }> = []
  let at = 0
  while (at < bytes.length) {
    if (at + CHUNK_HEADER_BYTES > bytes.length || view.getUint32(at, true) !== CHUNK_PACK_MAGIC) throw new Error(`Not a chunk pack at byte ${at}`)
    const codec = view.getUint8(at + 36)
    if (codec !== 0 && codec !== 1) throw new Error(`A chunk at byte ${at} names codec ${codec}`)
    const size = view.getUint32(at + 37, true)
    const stored = view.getUint32(at + 41, true)
    const offset = at + CHUNK_HEADER_BYTES
    if (size > CHUNK_MAX_BYTES || offset + stored > bytes.length) throw new Error(`The chunk at byte ${at} runs past its pack`)
    entries.push({ hash: bytesHex(bytes.subarray(at + 4, at + 36)), codec, size, body: bytes.subarray(offset, offset + stored), offset })
    at = offset + stored
  }
  return entries
}

function hexBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`Not a chunk hash: ${hex.slice(0, 80)}`)
  const bytes = new Uint8Array(32)
  for (let index = 0; index < 32; index++) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return bytes
}

function bytesHex(bytes: Uint8Array): string {
  let hex = ""
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0")
  return hex
}

/**
 * One push carrying its chunks: the bundle's JSON, then a pack. The receiver keeps the chunks it lacks and takes the
 * bundle in the same request, so a turn's records cost one round trip. Layout: the JSON's length (little-endian u32),
 * the JSON, the pack.
 */
export function encodeRecordPush(bundle: RecordBundle, chunks: readonly PackedChunk[]): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(bundle))
  const pack = encodeChunkPack(chunks)
  const bytes = new Uint8Array(4 + json.length + pack.length)
  new DataView(bytes.buffer).setUint32(0, json.length, true)
  bytes.set(json, 4)
  bytes.set(pack, 4 + json.length)
  return bytes
}

export type RecordPushWith = { bundle: RecordBundle; pack: Uint8Array }

/** The bundle, checked, and the pack of a push carrying its chunks; throws on one that isn't. */
export function decodeRecordPush(bytes: Uint8Array): RecordPushWith {
  if (bytes.length < 4) throw new Error("Not a push: too short")
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true)
  if (4 + length > bytes.length) throw new Error("Not a push: its bundle runs past it")
  const bundle = RecordBundleSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))))
  if (!bundle.success) throw new Error(`Not a push: ${z.prettifyError(bundle.error)}`)
  return { bundle: bundle.data, pack: bytes.subarray(4 + length) }
}

/** The most a push carrying its chunks takes: a bigger one asks which chunks are missing first. */
export const RECORD_PUSH_WITH_BYTES = 4 * 1024 * 1024

/** A session a store holds records of, as it lists them: how many versions, and the newest number it gave one. */
export const RecordSessionSchema = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), units: z.number().int(), versions: z.number().int(), through: z.number().int() }))
export type RecordSession = z.infer<typeof RecordSessionSchema>

/** The most hashes one ask names, and the most bytes one pack carries, either way. */
export const RECORD_ASK_HASHES = 4096
export const RECORD_PACK_BYTES = 16 * 1024 * 1024

/** A push's answer: what the remote took, or why it refused, said as data. */
export const RecordPushAnswerSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), versions: z.number().int(), held: z.number().int(), through: z.number().int() }),
  z.object({ ok: z.literal(false), conflict: z.enum(["diverged", "gap"]), key: z.string(), seq: z.number().int(), head: z.number().int(), message: z.string() }),
]))
export type RecordPushAnswer = z.infer<typeof RecordPushAnswerSchema>
export const RecordPulledSchema = z.lazy(() => z.object({ bundle: RecordBundleSchema, through: z.number().int().nonnegative(), more: z.boolean() }))
export type RecordPulled = z.infer<typeof RecordPulledSchema>
export const RecordHoldingsPageSchema = z.lazy(() => z.object({ holdings: RecordHoldingsSchema, next: z.string().nullable() }))

/**
 * What a session's units hold now, in one read: each unit's versions from its newest whole one (`replace`) to its
 * head, and the remote's number for the newest (`through`), which changes with every version it takes. A reader that
 * wants only a session's current bytes (a reading copy, rewritten whole every few seconds while its Session works)
 * reads this rather than pulling every version since the first: a day's copies of a busy Session are thousands.
 */
export const RecordHeadSchema = z.lazy(() => z.object({ through: z.number().int().nonnegative(), units: z.array(RecordUnitSchema) }))
export type RecordHead = z.infer<typeof RecordHeadSchema>
/** `GET …/sessions/head`'s answer: null for a session the remote holds no records of. */
export const RecordHeadAnswerSchema = z.lazy(() => z.object({ head: RecordHeadSchema.nullable() }))

/**
 * The versions a unit's bytes are now, in order: from its newest whole one (`replace`), each `append` after it. The
 * rule a record store restores a file by; empty for a unit whose newest version deleted it.
 */
export function currentVersions(versions: readonly RecordVersion[]): RecordVersion[] {
  if (!versions.length || versions.at(-1)?.kind === "delete") return []
  let from = 0
  versions.forEach((version, index) => {
    if (version.kind === "replace") from = index
  })
  return versions.slice(from).filter((version) => version.kind !== "delete")
}

/** A version's chunk hashes, in order. */
export function versionChunks(version: Pick<RecordVersion, "chunks">): string[] {
  const hashes: string[] = []
  for (let at = 0; at < version.chunks.length; at += 64) hashes.push(version.chunks.slice(at, at + 64))
  return hashes
}

/**
 * A remote record store, as a gateway serves one Thread's: the chunks it lacks, packs of them up and down, and the
 * sessions pushed and pulled by `planRecordImport`'s rule. Every call is safe to repeat: chunks are kept once, a
 * version held is passed over, and reads change nothing. A remote over the network fills in each call's `trace`
 * (`GatewayCallTrace`): its correlation ID and the tries it took.
 */
export interface RecordRemote {
  /** Names the remote in a store's cursors: one per Thread. */
  readonly id: string
  missing(hashes: string[], trace?: GatewayCallTrace): Promise<string[]>
  /** One pack up; the remote checks each chunk against its hash. */
  putChunks(pack: PackedChunk[], trace?: GatewayCallTrace): Promise<{ taken: number }>
  /** Those of `hashes` the remote holds, as many as fit one pack, in the order asked; ask again for the rest. */
  readChunks(hashes: string[], trace?: GatewayCallTrace): Promise<PackedChunk[]>
  push(bundle: RecordBundle, trace?: GatewayCallTrace): Promise<RecordPushAnswer>
  /**
   * A push with its chunks in the same request: the remote keeps those it lacks and takes the bundle. `missing` names
   * chunks the bundle needs that neither the remote nor the pack holds; send them, then `push`.
   */
  pushWith(bundle: RecordBundle, chunks: PackedChunk[], trace?: GatewayCallTrace): Promise<RecordPushAnswer | { missing: string[] }>
  holdings(harness: string, nativeId: string, after: string, trace?: GatewayCallTrace): Promise<{ holdings: RecordHoldings; next: string | null }>
  pull(harness: string, nativeId: string, after: number, trace?: GatewayCallTrace): Promise<RecordPulled | null>
  /**
   * What the session's units hold now (`RecordHead`); null when the remote holds none of it, undefined when it doesn't
   * answer this (a gateway from before it, or a session too large to answer at once), whose reader pulls instead.
   */
  head?(harness: string, nativeId: string, trace?: GatewayCallTrace): Promise<RecordHead | null | undefined>
  sessions(): Promise<RecordSession[]>
}

/** A display version belongs to the placement that drew it, even if it uploads after a move.
 * Its SHA-256 tag is an equality check only. Each end still authorizes against its own current row. */
export function copyPlacementText(account: string, device: string, row: {
  session: string; thread: string; conversation: string; generation: number; harness: string; nativeId?: string
}): string {
  return JSON.stringify(["display-v1", account, device, row.session, row.thread, row.conversation, row.generation, row.harness, row.nativeId])
}

export const CopyBindingSchema = z.lazy(() => z.object({ session: z.uuid(), tag: ChunkHashSchema }).strict())
export type CopyBinding = z.infer<typeof CopyBindingSchema>
const DisplayDetailSchema = z.lazy(() => z.object({ display: CopyBindingSchema }))

/** Older writers leave just the file path in a version's detail. */
export function copyBinding(detail: string | null): CopyBinding | undefined {
  if (!detail) return
  try {
    return DisplayDetailSchema.safeParse(JSON.parse(detail)).data?.display
  } catch {
    return undefined
  }
}
