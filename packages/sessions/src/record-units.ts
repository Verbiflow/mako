import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { z } from "zod"
import { plainRecordPath } from "./record-files.js"
import type { RecordLines, SessionRecords } from "./harness-records.js"
import { qualify } from "./record-roots.js"
import { isCarriedRoot } from "./record-carried.js"
import { STREAMS_ROOT } from "./record-streams.js"

/**
 * A unit as the record store's index names it, read by capture and restore alike: its row and role, its versions'
 * kinds, where its session's roots were, and what its key says of it (a harness's file, a file Mako carries, a
 * session's lines in a shared file).
 */

export const UnitRoleSchema = z.enum(["file", "row", "schema", "lines"])
export const VersionKindSchema = z.enum(["append", "replace", "delete"])
export type UnitRole = z.infer<typeof UnitRoleSchema>
export type VersionKind = z.infer<typeof VersionKindSchema>

export const Blob = z.instanceof(Uint8Array)

/** Where a session's records were when it was last captured: the machine's home, each root's folder, and the columns of each database that name a path in a root. */
export const SessionLayoutSchema = z.lazy(() => z.object({
  home: z.string(),
  roots: z.record(z.string(), z.string()),
  paths: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
}))

export type SessionLayout = z.infer<typeof SessionLayoutSchema>
export const SessionRowSchema = z.lazy(() => z.object({ id: z.number(), layout: z.string().nullable() }))

export const UnitRowSchema = z.object({
  id: z.number(), key: z.string(), role: UnitRoleSchema, head: z.number(),
  seen_path: z.string().nullable(), seen_identity: z.string().nullable(), seen_mtime: z.number().nullable(), seen_bytes: z.number().nullable(),
  /** JSON: every plain path the harness may file it at (`RecordPlace.places`). */
  places: z.string().nullable(),
})

export type UnitRow = z.infer<typeof UnitRowSchema>
export const UnitHeadSchema = z.lazy(() => z.object({ id: z.number(), key: z.string(), role: UnitRoleSchema, head: z.number(), kind: VersionKindSchema, size: z.number(), digest: Blob.nullable() }))
export const FingerprintSchema = z.lazy(() => z.object({ fingerprint: z.string() }))
export const SessionAtSchema = z.object({ harness: z.string(), nativeId: z.string() })
export const IdSchema = z.lazy(() => z.object({ id: z.number() }))
export const PlacesSchema = z.lazy(() => z.array(z.string()))
export const TableNameSchema = z.lazy(() => z.object({ name: z.string() }))
export const KeySchema = z.lazy(() => z.object({ key: z.string() }))

// Keys

/** A file's unit key: the one its harness gives it wherever it files it, else its plain path as the store names it. */
export function fileUnitKey(records: Pick<SessionRecords, "place" | "roots">, path: string): string {
  const plain = plainRecordPath(qualify(records.roots, path))
  return records.place?.(plain)?.key ?? plain
}

export function carriedFile(path: string): boolean {
  const colon = path.indexOf(":")
  return colon > 0 && isCarriedRoot(path.slice(0, colon))
}

export function makoFile(path: string): boolean {
  return path.startsWith(`${STREAMS_ROOT}:`) || carriedFile(path)
}

/** Where a file unit may be now, in every encoding: where it was last seen, then every place its harness files it. */
export function placements(seenPath: string, places: string | null): string[] {
  const filed = places ? PlacesSchema.parse(JSON.parse(places)) : []
  return [...new Set([plainRecordPath(seenPath), ...filed])].flatMap((place) => [place, `${place}.zst`])
}

export function linesUnitKey(name: string, lines: Pick<RecordLines, "field" | "value">): string {
  return `${name}\tlines\t${JSON.stringify({ [lines.field]: lines.value })}`
}

/** The lines of a JSON Lines file whose `field` is `value`, each as its own bytes and a newline, in the file's order. */
export async function linesOf(path: string, { field, value }: Pick<RecordLines, "field" | "value">): Promise<Buffer> {
  const matching = z.object({ [field]: z.literal(value) })
  const needle = Buffer.from(JSON.stringify(value))
  const found: Buffer[] = []
  let rest: Buffer = Buffer.alloc(0)
  const take = (line: Buffer) => {
    if (!line.includes(needle)) return
    try {
      if (matching.safeParse(JSON.parse(line.toString("utf8"))).success) found.push(line, NEWLINE)
    } catch {
      // A line the harness is still writing, or one that isn't JSON, is no session's.
    }
  }
  for await (const piece of createReadStream(path)) {
    const bytes: Buffer = rest.length ? Buffer.concat([rest, piece]) : piece
    let start = 0
    for (let end = bytes.indexOf(0x0a, start); end !== -1; end = bytes.indexOf(0x0a, start)) {
      take(bytes.subarray(start, end))
      start = end + 1
    }
    rest = Buffer.from(bytes.subarray(start))
  }
  return Buffer.concat(found)
}

const NEWLINE = Buffer.from("\n")
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest()

export async function collect(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const part of source) parts.push(part)
  return Buffer.concat(parts)
}

/** A transcript the harness only ever appends to, so a capture can take just the new bytes. */
export const appendsOnly = (path: string) => /\.(?:jsonl|ndjson)$/.test(plainRecordPath(path))

export interface Head {
  unit: number
  seq: number
  kind: VersionKind
  size: number
  digest: Buffer | null
  tail: Buffer | null
}

/** The mark (`marks`) that keeps every version that wrote the session (`SessionWriters`), as its versions' `writer` columns say. */
export const WRITERS = "writers"
