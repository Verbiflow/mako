import { appendFile, mkdir, open, rename, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { recordEncoding, recordFilePath } from "@mako/sessions/record-files"
import { STREAMS_ROOT } from "@mako/sessions/record-streams"
import type { OriginalPart } from "@mako/sessions/record-original"
import type { StreamMismatch, StreamMismatchKind } from "@mako/sessions/stream-merge"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { isJsonObject, isString } from "./json-values.js"
import { hostLog } from "./host-log.js"
import { nativeDiagnosticJson } from "./native-diagnostic-json.js"
import { topic } from "./topic.js"
import { maskWritten } from "./written-mask.js"

/**
 * Where a harness's live transport and its record disagreed beyond what its
 * vocabulary declares (`stream-merge.ts`), by harness and version: the
 * comparison the decode pairs run on fixtures, run on every turn Mako's
 * conversations record. Keep a bounded sample of each kind for harness:doctor.
 * Samples can hold conversation content and stay on this machine.
 */
export const STREAM_MISMATCH_FILE = "stream-mismatches.jsonl"
export const STREAM_MISMATCH_BYTES = 2 * 1024 * 1024
export const STREAM_MISMATCH_LINE_BYTES = 64 * 1024
const MAX_PENDING = 8
const MAX_KINDS = 1024

export interface StreamMismatchKindCount {
  harness: string
  version: string
  kind: StreamMismatchKind
  type: Entry["type"]
  count: number
  firstSeen: number
}

interface MismatchReport {
  harness: string
  version: string | undefined
  conversation: string
  /** The session file the record's refs name their files from. */
  path: string
  mismatches: readonly StreamMismatch[]
}

const reports = topic<MismatchReport>("mako:stream-mismatch")

/** Report what a merge found that its harness doesn't declare; kept by whatever host follows them. */
export function retainMismatches(report: MismatchReport): void {
  if (report.mismatches.length) reports.publish(report)
}

/** What one host's merges found, and the file it keeps the first of each kind in. */
export class StreamMismatches {
  readonly path: string
  readonly #streams: string | undefined
  readonly #kinds = new Map<string, StreamMismatchKindCount>()
  readonly #sampled = new WeakSet<StreamMismatchKindCount>()
  #pending = 0
  #queue: Promise<void> = Promise.resolve()

  /** `logs` is the directory the host log is in; `streams`, the record store's folder of streams. */
  constructor(logs: string, streams?: string) {
    this.path = join(logs, STREAM_MISMATCH_FILE)
    this.#streams = streams
  }

  follow(): () => void {
    return reports.subscribe((report) => this.#retain(report))
  }

  /** Most frequent first. */
  kinds(): StreamMismatchKindCount[] {
    return [...this.#kinds.values()].sort((a, b) => b.count - a.count)
  }

  flush(): Promise<void> {
    return this.#queue
  }

  #retain(report: MismatchReport): void {
    const { path, mismatches } = report
    const harness = label(report.harness)
    const conversation = label(report.conversation)
    const version = label(report.version ?? "unknown")
    let deferred = 0
    const counted = new Map<string, number>()
    for (const mismatch of mismatches) {
      const key = `${harness}\0${version}\0${mismatch.kind}\0${mismatch.type}`
      counted.set(key, (counted.get(key) ?? 0) + 1)
      let known = this.#kinds.get(key)
      if (!known) {
        if (this.#kinds.size >= MAX_KINDS) this.#kinds.delete(this.#kinds.keys().next().value!)
        known = { harness, version, kind: mismatch.kind, type: mismatch.type, count: 0, firstSeen: Date.now() }
        this.#kinds.set(key, known)
      }
      known.count++
      if (this.#sampled.has(known)) continue
      if (this.#pending >= MAX_PENDING) {
        deferred++
        continue
      }
      this.#sampled.add(known)
      this.#enqueue(known, conversation, path.length <= 1024 ? detached(path) : undefined, side(mismatch.stream), side(mismatch.record))
    }
    hostLog("live", "stream and record disagree", {
      conversation, harness, version,
      found: [...counted].map(([key, count]) => `${key.split("\0").slice(2).join(" ")}${count > 1 ? ` x${count}` : ""}`).join(", "),
      kept: STREAM_MISMATCH_FILE,
      ...(deferred && { deferred }),
    })
  }

  // Only detached samples cross the async boundary. Even a short substring
  // in an entry can otherwise keep a whole transcript alive behind a slow disk.
  #enqueue(known: StreamMismatchKindCount, conversation: string, path: string | undefined, stream: Side, record: Side): void {
    this.#pending++
    const { harness, version, kind, type } = known
    const at = new Date().toISOString()
    this.#queue = this.#queue.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      await prepare(stream, path, this.#streams)
      await prepare(record, path, this.#streams)
      const header = { at, harness, version, conversation, kind, type }
      let line = maskWritten(nativeDiagnosticJson({ ...header, stream, record })) + "\n"
      if (Buffer.byteLength(line) > STREAM_MISMATCH_LINE_BYTES)
        line = maskWritten(nativeDiagnosticJson({ ...header, omitted: "Encoded sample exceeds the line limit." })) + "\n"
      const size = await stat(this.path).then((entry) => entry.size, () => 0)
      if (size + Buffer.byteLength(line) > STREAM_MISMATCH_BYTES) await rename(this.path, this.path + ".1")
      await appendFile(this.path, line)
    }).catch(() => {
      this.#sampled.delete(known)
    }).finally(() => { this.#pending-- })
  }
}

function detached(text: string): string {
  return Buffer.from(text, "utf16le").toString("utf16le")
}

function label(value: string): string {
  return value.length <= 256 ? detached(value) : "[omitted]"
}

interface Side {
  entries: JsonObject[]
  record: RecordRef[]
  stream: RecordRef[]
  originals: { record: OriginalPart[]; stream: OriginalPart[] }
  omitted?: { entries: number; fields: number; rows: number; ranges: number; oversizedChars: number }
}

const MAX_ENTRIES = 8
const MAX_RANGES = 8
const MAX_ORIGINAL_BYTES = 4096

function side(entries: readonly Entry[]): Side {
  const sample: Side = { entries: [], record: [], stream: [], originals: { record: [], stream: [] } }
  const omitted = { entries: Math.max(0, entries.length - MAX_ENTRIES), fields: 0, rows: 0, ranges: 0, oversizedChars: 0 }
  let chars = 4096
  let nodes = 128
  let ranges = MAX_RANGES

  // Entry objects have fixed schemas except for unread.raw and database
  // keys. Never enumerate either, even to decide how large it is.
  function copy(value: JsonValue): JsonValue | undefined {
    if (--nodes < 0) return undefined
    if (isString(value)) {
      if (value.length > chars) {
        omitted.oversizedChars += value.length
        return undefined
      }
      chars -= value.length
      return detached(value)
    }
    if (Array.isArray(value)) {
      if (value.length > nodes) return undefined
      const items: JsonValue[] = []
      for (const item of value) {
        const kept = copy(item)
        if (kept === undefined) return undefined
        items.push(kept)
      }
      return items
    }
    if (!isJsonObject(value)) return value
    const fields: JsonObject = {}
    for (const [key, item] of Object.entries(value)) {
      const kept = copy(item)
      if (kept === undefined) return undefined
      fields[key] = kept
    }
    return fields
  }

  for (const entry of entries.slice(0, MAX_ENTRIES)) {
    const bare: JsonObject = { type: entry.type }
    for (const [key, value] of Object.entries(entry)) {
      if (key === "type" || key === "record" || key === "stream" || value === undefined) continue
      const kept = key === "raw" ? undefined : copy(value)
      if (kept === undefined) omitted.fields++
      else bare[key] = kept
    }
    sample.entries.push(bare)
    for (const source of ["record", "stream"] as const) {
      const ref = entry[source]
      if (!ref) continue
      omitted.rows += ref.rows?.length ?? 0
      if (!ref.ranges?.length) continue
      const taken = (ref.file?.length ?? 0) <= 512 ? Math.min(ranges, ref.ranges.length) : 0
      omitted.ranges += ref.ranges.length - taken
      if (!taken) continue
      ranges -= taken
      sample[source].push({
        ...(ref.file !== undefined && { file: detached(ref.file) }),
        ranges: ref.ranges.slice(0, taken).map(([from, to]) => [from, to]),
      })
    }
  }
  if (Object.values(omitted).some(Boolean)) sample.omitted = omitted
  return sample
}

function streamPath(streams: string | undefined, key: string | undefined): string | undefined {
  if (!streams || !key?.startsWith(STREAMS_ROOT + ":")) return
  const parts = key.slice(STREAMS_ROOT.length + 1).split("/")
  if (parts.length !== 2 || parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) return
  return join(streams, ...parts)
}

// The interactive original reader can search stores, decompress from the
// beginning or materialize entire SQL rows. Diagnostics only seek plain files.
async function prepare(sample: Side, path: string | undefined, streams: string | undefined): Promise<void> {
  let remaining = MAX_ORIGINAL_BYTES
  for (const entry of sample.entries) {
    // Tool inputs often carry JSON inside a string, invisible to the outer replacer.
    for (const [key, value] of Object.entries(entry)) {
      if (!isString(value) || !/^\s*[[{]/.test(value)) continue
      try {
        entry[key] = scrubLine(value)
      } catch {
        if (key === "input") entry[key] = "[omitted]"
      }
    }
  }
  for (const source of ["record", "stream"] as const) {
    for (const ref of sample[source]) {
      const file = source === "stream" ? streamPath(streams, ref.file) : path && recordFilePath(path, ref)
      for (const [from, to] of ref.ranges ?? []) {
        const parts = sample.originals[source]
        const start = Math.max(0, from - 1)
        const bytes = to - start
        if (!file || recordEncoding(file) !== "plain" || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
          || from < 0 || to <= from || bytes > remaining) {
          parts.push({ kind: "missing", file: ref.file ?? "", reason: "Omitted outside the diagnostic read budget." })
          continue
        }
        remaining -= bytes
        parts.push(await readPart(file, from, to, source === "stream"))
      }
    }
  }
}

async function readPart(file: string, from: number, to: number, stream: boolean): Promise<OriginalPart> {
  const start = Math.max(0, from - 1)
  try {
    const handle = await open(file, "r")
    try {
      const buffer = Buffer.alloc(to - start)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
      if (bytesRead !== buffer.length || (from && buffer[0] !== 10)) throw new Error("Incomplete range")
      const text = buffer.toString("utf8", from - start)
      if (stream && !text.endsWith("\n")) throw new Error("Incomplete stream")
      return { kind: "range", file, from, to, text: text.split("\n").map(scrubLine).join("\n") }
    } finally {
      await handle.close()
    }
  } catch {
    return { kind: "missing", file, reason: "No complete JSON lines available." }
  }
}

// The outer JSON replacer sees only a string here, never its credential fields.
function scrubLine(line: string): string {
  if (!line.trim()) return line
  const parsed: JsonValue = JSON.parse(line)
  return nativeDiagnosticJson(parsed)
}
